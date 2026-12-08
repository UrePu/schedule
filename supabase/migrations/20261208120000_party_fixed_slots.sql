-- ═══════════════════════════════════════════════════════════════════════════════
-- M_Schedule · **고정팟** — "이 묶음은 매주 같은 요일 · 같은 시각" 을 규칙으로 저장한다
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- 발주 지시(2026-12-08): *"고정팟 설정 기능좀 넣어줘"*.
--
-- ───────────────────────────────────────────────────────────────────────────────
-- 역사 — 왜 이번에는 **행으로 펼치지 않고 규칙**인가
-- ───────────────────────────────────────────────────────────────────────────────
-- 2026-08-19 에 고정팟은 "체크하면 4주치를 행으로 펼침" 으로 처음 들어갔다(`runs` 라우트의
-- `repeatWeeks`). 4주가 상한이었던 이유는 **되돌리는 비용**이었다 — 규칙이 없으니 해제가
-- 곧 "펼쳐 둔 행을 한 건씩 지우기" 였다. 2026-09-28 일정 화면이 `/` 로 옮겨 가면서 새 등록
-- 창이 `repeatWeeks: 1` 로 고정돼 기능 자체가 사라졌다.
--
-- 이번에는 규칙 한 행을 저장하고, 서버가 **이번 주 + 다음 주** 창 안에서만 실제 런을
-- 만든다(materialize). 해제는 규칙에 `ended_at` 을 찍고 그 규칙이 만든 **아직 시작 전인**
-- 런만 치운다. 그래서 4주 상한의 근거였던 "되돌리는 비용" 이 사라진다.
--
-- ★ **실제 일정은 여전히 `party_runs` 행이다.** 규칙에서 매번 계산해 그리는 가상 일정이
--   아니다. 그래야 참가/불참 · 캐릭터 변경 · 클리어 연결 · 분배 · 봇 `!일정` 이 지금 그대로
--   동작하고, "이번 주만 빠진다" 는 그 주의 행을 지우는 것으로 표현된다(포인터가 이미 그 주를
--   지나갔으므로 다시 만들어지지 않는다).
--
-- ───────────────────────────────────────────────────────────────────────────────
-- 설계 규칙
-- ───────────────────────────────────────────────────────────────────────────────
--   · 주 경계는 **KST 목요일 00:00** 이다(CLAUDE.md §1). `day_offset` 은 그 경계로부터의 날 수
--     (목=0 … 수=6), `start_minute` 은 그날 KST 00:00 으로부터의 분이다. UTC 로 저장하지 않는다 —
--     "매주 목 21:00" 은 KST 벽시계의 약속이다. KST 는 서머타임이 없어 이 둘로 절대 시각이 하나로 정해진다.
--   · `last_materialized_week_key` 는 **어디까지 만들었나**를 가리키는 포인터다. 만들기 전에
--     비교-교체(`where last_materialized_week_key = <직전 값>`)로 그 주를 먼저 **점유**하고,
--     점유에 성공한 쪽만 만든다. 크론과 등록 직후 호출이 겹쳐도 한 주는 한 번만 만들어진다.
--   · **회차는 런에 저장한다**(`party_runs.fixed_occurrence_week_key` — 4라운드, 아래 2절). 해제와
--     치우기는 그 값만 본다. 시각에서 회차를 계산하던 판정은 사람이 런을 옮기면 틀렸다(D1 · N1 · R1 · R2).
--   · 한 주를 만들기 **직전에** 그 회차 키의 남은 런을 먼저 치운다(4라운드 R3). 앞선 시도가 남긴
--     반쪽 묶음과 겹쳐 409 가 나면 그 주가 "이미 다른 일정이 있어" 로 영영 빠지기 때문이다.
--   · 한 주 만들기가 실패하면 실패의 종류로 갈린다(2026-12-08 2라운드 · 4라운드):
--       - **영구 실패**(겹침 409 · 데려갈 캐릭터 없음 · 만든 사람이나 고정한 구성원이 파티에 없음 같은
--         4xx) — 포인터는 지나간 채로 **그 주만 건너뛴다.** 다음 시간에 같은 실패를 되풀이하지 않는다.
--         이 4xx 는 전부 첫 INSERT 보다 앞에서 나므로 **치우지 않는다**(치울 런이 없다 — R1).
--         건너뛴 주와 이유를 `last_skipped_week_key` · `last_skip_reason` 에 적어 `/parties` 묶음 카드가
--         말하게 한다. 이유는 **고정팟 전용 문장**이다(3라운드 N6) — 수동 등록의 "그 일정을 먼저 옮겨
--         주세요" 를 그대로 적으면, 포인터가 이미 지나가 옮겨도 다시 만들어지지 않으므로 거짓 안내다.
--       - **일시 실패**(서버 오류 · 5xx · 캐릭터 지정 조회 실패) — 그 회차 키의 런을 치우고(보스 여럿 중
--         일부만 남는 반쪽 묶음 금지) 포인터를 비교-교체로 **되돌린다**
--         (`from = 그 주`, `to = 직전 값`, 규칙이 살아 있을 때만). 다음 시간 크론이 다시 시도하고, 그
--         사이 시각이 지나면 "지난 주는 만들지 않고 넘긴다" 규칙이 끝을 낸다. 되돌리기 **결과를 보고**
--         기록한다(3라운드 N7): 되돌렸으면 "매시 다시 시도", 다른 호출이 포인터를 이미 넘겨 되돌리지
--         못했으면 "일시 오류로 이 주는 자동으로 잡지 못했습니다" — 그 주는 다시 시도되지 않는다.
--         재시도가 성공하면 기록을 비운다.
--     ⚠️ 함수가 점유와 되돌리기 사이에서 강제 종료되면(Vercel 시간 초과) 포인터만 넘어간 채로
--        남는다 — 그 주는 만들어지지 않는다. 막을 수 없어 **수용한다**(다음 주부터는 정상이다).
--     ⚠️ DB 가 통째로 끊겨 치우기 · 되돌리기 · 기록이 모두 실패하면 반쪽 묶음이 남고 그 주는 다시
--        시도되지 않는다(사전 치우기도 닿지 않는다). 남은 런은 시간표에 보이고 구성원이 지울 수 있다 —
--        **수용한다**. 되돌리기만 들어갔다면 다음 시간의 사전 치우기가 그 잔해를 회수한다.
--     ⚠️ 같은 입력이면 매번 나는 5xx(결정적 서버 오류)도 일시로 분류돼 그 회차가 지날 때까지 매시
--        다시 시도한다. 회차가 지나면 위 "지난 주는 넘긴다" 가 끝을 내므로 주가 쌓이지 않는다 —
--        **수용한다**(3라운드 N8).
--   · **규칙을 끝내는 사유는 셋뿐이다**: 파티 보관 · 묶음 보관 · 잡을 보스가 끝난 시즌 보스뿐.
--     셋 다 되돌아오지 않는 사실이다. **사람 쪽 사정은 규칙을 끝내지 않는다**(3라운드 N2) — 만든
--     사람이 파티를 떠났거나 고정한 구성원이 전부 떠난 주는 **그 주만 건너뛰고** 사유를 적는다.
--     다시 들어오면 같은 사람 id 라 다음 회차부터 이어진다. 그만두려면 구성원이 "고정 해제" 를 누른다.
--     예전(2라운드)에는 둘 다 규칙을 끝냈는데, 잠깐 나갔다 들어온 사람 · 구성원 정리 중의 한 시간이
--     규칙을 영영 없앴고 아무도 그 사실을 듣지 못했다.
--   · 주차 키 `yyyy-Www` 는 0 채움이라 **문자열 비교가 시간 순서와 같다**(`2026-W52` < `2027-W01`).
--     크론의 "아직 만들 주가 남은 규칙" 조회가 이 성질을 쓴다.
--   · 런은 **기존 `createPartyRuns` 경로로만** 만든다(검증 · 번호 · 분배 · 소요 시간이 같은 길을
--     지나야 한다). 이 파일은 그 경로가 찍을 `party_runs.fixed_slot_id` · `fixed_occurrence_week_key`
--     자리만 만든다(둘은 함께 찍힌다 — 짝 CHECK).
--   · `owner_user_id` 는 규칙을 만든 사람이다. 자동 생성은 이 사람 이름으로 `createPartyRuns` 를
--     부르므로, 이 사람이 파티에 없는 주는 만들 수 없어 **그 주를 건너뛰고** "만든 사람이 파티를
--     떠나 있습니다" 를 적는다(규칙은 살아 있다 — 다시 들어오면 이어진다). 크론은 할 일이 없는 활성
--     규칙도 매시 살아 있는지 본다(파티·묶음 보관 · 남은 보스 없음 — 앱이 `ended_at` 을 찍는다).
--     떠나기 경로는 이 표를 알 필요가 없다.
--   · 규칙이 끝날 때 **이미 만들어 둔 다음 주 런은 남긴다.** 실제로 잡힌 일정이고 구성원이 일정
--     상세에서 지울 수 있다. 사람이 누른 "고정 해제" 만 시작 전 회차를 치운다(사람이 그 뜻을 말했다).
--   · 데려갈 캐릭터는 **주마다 다시 정한다** — 등록 창과 같은 규칙(묶음 지정 → 파티 기본값 → 본캐,
--     추적 중인 것만)이다. `character_id` 는 그 해석이 안 될 때의 폴백이다.
--   · 한 묶음에 활성 규칙은 **하나**다(`party_fixed_slots_bundle_active_uidx`). 둘이면 같은 주에
--     두 벌이 잡히고, 화면은 한쪽만 보여 줘서 하나를 풀어도 다른 하나가 계속 잡는다.
--   · `participant_person_ids` 는 등록 창이 보낸 사람 id(`app_users.id` 또는 `guest_profiles.id`) 중
--     **등록 때 구성원인 사람만**이다(4라운드 R4 — 교집합이 비면 등록이 400). 배열이라 FK 를 걸 수
--     없고, 걸 필요도 없다 — 만들 때마다 **지금 파티 구성원과의 교집합**을 쓰므로 떠난 사람은 자연히
--     빠진다.
--
-- ───────────────────────────────────────────────────────────────────────────────
-- 권한 — **service_role 전용** (읽기·쓰기 모두 서버 경로)
-- ───────────────────────────────────────────────────────────────────────────────
-- 지휘 브리프는 "읽기는 그 파티 구성원(기존 party_bundles/party_runs 정책과 같은 판정 함수를
-- 재사용)" 을 요구했다. 그런데 이 저장소에는 **구성원을 판정하는 RLS 함수가 없다** — 인증 모델이
-- "서버 전용 쓰기 + RLS 전면 차단" 이라 `auth.uid()` 가 언제나 null 이다(마이그레이션 08 머리말 ·
-- DB-SCHEMA 난제 1). 기존 표들의 SELECT 정책이 하는 일은 **공개 파티 행을 anon 에 여는 것** 하나뿐이고,
-- 구성원 판정은 Route Handler 가 세션으로 한 뒤 service_role 로 읽는다(`requirePartyMembership`).
--
-- 그래서 이 표의 읽기도 같은 길을 탄다: 일정표 · `/parties` 의 묶음 카드는 Route Handler /
-- 서버 컴포넌트가 구성원 확인 뒤 service_role 로 읽는다. **anon 공개 읽기는 두지 않는다** —
--   · 공개 시간표(`v_public_party_runs`)도 공유 페이지(`/s/<token>`)도 고정팟을 그리지 않는다;
--   · 이 표에는 만든 사람 · 데려가는 캐릭터 · 참가자 id 목록이 들어 있다. 공개 파티라도 "누가 어느
--     캐릭터로 매주 간다" 를 비로그인에게 줄 이유가 없다(`run_signups.character_id` 를 공개에서 뺀
--     것과 같은 판단 — 마이그레이션 11-A-1).
-- 공개가 필요해지는 날에는 **컬럼 단위 GRANT 목록**으로 열 것(테이블 단위 grant 는 나중에 붙는
-- 컬럼을 자동으로 연다 — `share_bp` 유출의 구조).
--
-- `party_runs.fixed_slot_id` · `fixed_occurrence_week_key` 도 공개면에 열지 **않는다.** `party_runs` 는
-- 컬럼 단위 GRANT 목록을 쓰므로(마이그레이션 14-4) 새 컬럼은 **아무것도 하지 않으면 닫혀 있다** —
-- `bundle_id` 와 같은 처리다. 자기검증이 두 컬럼 모두 공개 역할에 권한이 없는지 본다.
--
-- 넥슨 API 호출 없음. **재실행 안전**(이 저장소의 불변식).
-- ═══════════════════════════════════════════════════════════════════════════════


-- #############################################################################
-- 1. 표
-- #############################################################################

create table if not exists public.party_fixed_slots (
  id                          uuid primary key default gen_random_uuid(),
  party_id                    uuid not null references public.parties(id) on delete cascade,
  bundle_id                   uuid not null references public.party_bundles(id) on delete cascade,
  owner_user_id               uuid not null references public.app_users(id) on delete cascade,
  /*
    `set null` 인 이유: 캐릭터 행이 지워져도 규칙은 남긴다. 데려갈 캐릭터는 주마다 등록 창과
    같은 규칙으로 다시 정하고(머리말), 이 값은 그 해석이 안 될 때의 **폴백**일 뿐이다.
  */
  character_id                uuid references public.characters(id) on delete set null,
  day_offset                  smallint not null,
  start_minute                smallint not null,
  boss_difficulty_ids         text[] not null,
  participant_person_ids      uuid[] not null default '{}'::uuid[],
  anchor_week_key             text not null,
  last_materialized_week_key  text not null,
  /*
    마지막으로 **만들지 못한** 주와 그 이유(사람이 읽는 우리 문장). 영구 실패면 건너뛴 사유, 일시
    실패면 "매시 다시 시도" 문장이다. 앱이 비우는 때는 다음 성공 중 둘 — 그 주를 다시 만들었다(재시도
    성공) · 그 회차 시각이 이미 지났다. 아직 앞에 있는 회차의 기록은 다른 주가 만들어져도 남긴다.
    `/parties` 묶음 카드가 이 주가 이번 주 이상일 때 경고 한 줄을 그린다. 한 칸이라 마지막 것만 남는다.
    앱은 읽은 기록을 조건으로 건 비교-교체로만 쓰고 지우며, **더 뒤 회차의 기록은 덮지 않는다**. "다시
    시도" 기록은 포인터가 아직 그 주 앞일 때만 적는다(그 사이 다른 호출이 그 주를 다시 점유했으면 그쪽의
    결과가 말한다).
  */
  last_skipped_week_key       text,
  last_skip_reason            text,
  ended_at                    timestamptz,
  created_at                  timestamptz not null default now()
);

-- `add constraint if not exists` 는 PostgreSQL 에 없다. 재실행 안전을 위해 직접 본다.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'party_fixed_slots_day_offset_range'
       and conrelid = 'public.party_fixed_slots'::regclass
  ) then
    alter table public.party_fixed_slots
      add constraint party_fixed_slots_day_offset_range
      check (day_offset between 0 and 6);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'party_fixed_slots_start_minute_range'
       and conrelid = 'public.party_fixed_slots'::regclass
  ) then
    alter table public.party_fixed_slots
      add constraint party_fixed_slots_start_minute_range
      check (start_minute between 0 and 1439);
  end if;

  -- 보스 1~24개 — `createPartyRuns` 의 상한(`MAX_PARTY_BOSSES`)과 같다.
  if not exists (
    select 1 from pg_constraint
     where conname = 'party_fixed_slots_bosses_shape'
       and conrelid = 'public.party_fixed_slots'::regclass
  ) then
    alter table public.party_fixed_slots
      add constraint party_fixed_slots_bosses_shape
      check (cardinality(boss_difficulty_ids) between 1 and 24);
  end if;

  -- 참가자 0~24명 — 등록 라우트의 `participantPersonIds.max(24)` 와 같다.
  if not exists (
    select 1 from pg_constraint
     where conname = 'party_fixed_slots_participants_shape'
       and conrelid = 'public.party_fixed_slots'::regclass
  ) then
    alter table public.party_fixed_slots
      add constraint party_fixed_slots_participants_shape
      check (cardinality(participant_person_ids) <= 24);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'party_fixed_slots_week_key_shape'
       and conrelid = 'public.party_fixed_slots'::regclass
  ) then
    alter table public.party_fixed_slots
      add constraint party_fixed_slots_week_key_shape
      check (
        anchor_week_key ~ '^[0-9]{4}-W[0-9]{2}$'
        and last_materialized_week_key ~ '^[0-9]{4}-W[0-9]{2}$'
      );
  end if;

  -- 포인터는 처음 잡은 주보다 앞설 수 없다. 0 채움 형식이라 문자열 비교가 시간 순서다.
  if not exists (
    select 1 from pg_constraint
     where conname = 'party_fixed_slots_pointer_after_anchor'
       and conrelid = 'public.party_fixed_slots'::regclass
  ) then
    alter table public.party_fixed_slots
      add constraint party_fixed_slots_pointer_after_anchor
      check (last_materialized_week_key >= anchor_week_key);
  end if;

  -- 건너뛴 주 — 비었거나 주차 키 형식.
  if not exists (
    select 1 from pg_constraint
     where conname = 'party_fixed_slots_last_skip_week_shape'
       and conrelid = 'public.party_fixed_slots'::regclass
  ) then
    alter table public.party_fixed_slots
      add constraint party_fixed_slots_last_skip_week_shape
      check (
        last_skipped_week_key is null
        or last_skipped_week_key ~ '^[0-9]{4}-W[0-9]{2}$'
      );
  end if;

  -- 건너뛴 이유 — 비었거나 1~300자. 앱이 300자로 자른다(`FIXED_SLOT_SKIP_REASON_MAX`).
  if not exists (
    select 1 from pg_constraint
     where conname = 'party_fixed_slots_last_skip_reason_length'
       and conrelid = 'public.party_fixed_slots'::regclass
  ) then
    alter table public.party_fixed_slots
      add constraint party_fixed_slots_last_skip_reason_length
      check (
        last_skip_reason is null
        or char_length(last_skip_reason) between 1 and 300
      );
  end if;

  -- 둘은 함께 차고 함께 빈다. 주만 있고 이유가 없으면 화면이 빈 경고를 그린다.
  if not exists (
    select 1 from pg_constraint
     where conname = 'party_fixed_slots_last_skip_pair'
       and conrelid = 'public.party_fixed_slots'::regclass
  ) then
    alter table public.party_fixed_slots
      add constraint party_fixed_slots_last_skip_pair
      check ((last_skipped_week_key is null) = (last_skip_reason is null));
  end if;
end
$$;

comment on table public.party_fixed_slots is
  '고정팟 규칙 — 이 묶음을 매주 같은 요일·같은 시각(KST)에 잡는다(발주 2026-12-08). '
  '실제 일정은 party_runs 행이며 서버가 이번 주 + 다음 주 창 안에서만 만든다. '
  'service_role 전용(anon/authenticated 권한 없음).';
comment on column public.party_fixed_slots.owner_user_id is
  '규칙을 만든 사람. 자동 생성은 이 사람 이름으로 createPartyRuns 를 부른다. 이 사람이 파티에 없는 주는 건너뛰고 사유를 적는다(규칙은 끝나지 않는다 — 다시 들어오면 이어진다).';
comment on column public.party_fixed_slots.character_id is
  '등록 때 데려간 캐릭터 — 폴백. 주마다 등록 창과 같은 규칙(묶음 → 파티 → 본캐, 추적 중)으로 다시 정하고, 그 해석이 안 될 때만 이 값을 쓴다.';
comment on column public.party_fixed_slots.day_offset is
  'KST 목요일 00:00(주간 초기화)로부터의 날 수. 목=0 … 수=6.';
comment on column public.party_fixed_slots.start_minute is
  '그날 KST 00:00 으로부터의 분(0~1439). 첫 보스의 시작 시각이다.';
comment on column public.party_fixed_slots.boss_difficulty_ids is
  '등록 창이 체크한 보스, 등록 순서 그대로. i 번째 보스는 시작 + 앞 보스들의 소요 시간 합에 놓인다(createPartyRuns).';
comment on column public.party_fixed_slots.participant_person_ids is
  '등록 창이 보낸 사람 id(app_users.id 또는 guest_profiles.id). 만들 때마다 지금 파티 구성원과의 교집합을 쓴다.';
comment on column public.party_fixed_slots.anchor_week_key is
  '처음 잡은 주(KST 목요일 경계 주차 키). 그 주의 런은 등록 요청이 직접 만들었다.';
comment on column public.party_fixed_slots.last_materialized_week_key is
  '어디까지 만들었나(포인터). 만들기 전에 비교-교체로 그 주를 먼저 점유한다 — 동시 호출이 한 주를 두 번 만들지 않는다. '
  '영구 실패한 주는 포인터가 지나간다(그 주만 건너뛴다). 일시 실패면 비교-교체로 직전 값으로 되돌려 다음 시간에 다시 시도한다.';
comment on column public.party_fixed_slots.last_skipped_week_key is
  '마지막으로 만들지 못한 회차의 주차 키(영구 건너뜀 또는 일시 실패). 그 주를 다시 만들었거나 그 회차 시각이 지난 뒤의 성공에서 비운다. 더 뒤 회차의 기록은 덮지 않는다(비교-교체). last_skip_reason 과 함께 차고 함께 빈다.';
comment on column public.party_fixed_slots.last_skip_reason is
  '건너뛴 이유(사람이 읽는 우리 문장, 1~300자). /parties 묶음 카드의 경고 줄이 그대로 적는다.';
comment on column public.party_fixed_slots.ended_at is
  'null = 활성. 해제 시각 또는 앱이 끝낸 시각 — 앱이 끝내는 사유는 파티 보관 · 묶음 보관 · 남은 보스가 끝난 시즌 보스뿐 셋이다 '
  '(만든 사람·구성원 이탈은 그 주만 건너뛴다). 이미 만들어 둔 다음 주 런은 남긴다(사람이 누른 해제만 시작 전 회차를 치운다).';

create index if not exists party_fixed_slots_party_idx
  on public.party_fixed_slots (party_id);
-- 크론이 활성 규칙을 포인터 순으로 읽는다(매시 — 할 일이 없는 규칙도 살아 있는지 본다).
create index if not exists party_fixed_slots_active_pointer_idx
  on public.party_fixed_slots (last_materialized_week_key)
  where ended_at is null;
/*
  ★ 한 묶음에 **활성 규칙은 하나** — 부분 유일 인덱스. `/parties` 묶음 카드와 등록 창이 묶음별
    활성 규칙을 읽는 인덱스이기도 하다. 끝난 규칙(`ended_at` 있음)은 얼마든지 쌓여도 된다 —
    풀고 다시 거는 것이 정상 흐름이다.
  ★ 앱은 런을 만들기 **전에** 같은 조건을 먼저 물어 거절한다(등록 라우트). 이 인덱스는 그 확인과
    저장 사이로 두 요청이 겹칠 때의 마지막 방어선이고, 그때 23505 를 같은 문장으로 옮긴다.
*/
create unique index if not exists party_fixed_slots_bundle_active_uidx
  on public.party_fixed_slots (bundle_id)
  where ended_at is null;
-- FK 인덱스(마이그레이션 14-2 의 기준 — 부모 삭제가 자식 전체를 훑지 않게).
create index if not exists party_fixed_slots_owner_idx
  on public.party_fixed_slots (owner_user_id);
create index if not exists party_fixed_slots_character_idx
  on public.party_fixed_slots (character_id);


-- #############################################################################
-- 2. party_runs.fixed_slot_id · fixed_occurrence_week_key — 이 런을 만든 규칙과 그 회차
-- #############################################################################
-- ★ `on delete set null` — 규칙 행이 지워져도(파티 삭제 cascade 등) 런과 그 수익은 남는다.
--   `bundle_id` 와 같은 판단이다.
-- ★ 해제된 규칙의 과거 런은 **값을 그대로 둔다.** "이 런은 고정팟으로 잡혔었다" 는 사실이며,
--   화면은 규칙의 `ended_at` 을 보고 배지를 끈다(활성 규칙에 묶인 런만 `fixedSlot` 을 싣는다).
alter table public.party_runs
  add column if not exists fixed_slot_id uuid
    references public.party_fixed_slots(id) on delete set null;

comment on column public.party_runs.fixed_slot_id is
  '이 런을 만든 고정팟 규칙(party_fixed_slots). null = 한 번만 잡은 일정 또는 규칙이 지워짐. '
  '공개면에 열지 않는다(컬럼 단위 GRANT 목록에 없다).';

/*
  ★ **회차 키 — 이 런이 어느 주의 규칙 시각으로 잡혔나**(2026-12-08 4라운드). 앱이 런을 만들 때 찍는다:
    자동 생성 = 그 주의 주차 키, 등록 창이 고정을 건 첫 주 = 규칙의 `anchor_week_key`. 해제 · 실패한
    생성의 치우기 · 만들기 직전의 사전 치우기가 **이 값만** 본다.
  ★ 왜 계산하지 않고 저장하는가: 회차를 런의 시각에서 계산하는 판정이 세 번 틀렸다 — 주차 키로 묶으면
    수 23:30 묶음이 목 00:00 에서 갈렸고(D1), 내림이면 10분 앞당긴 첫 보스가 앞 회차로 떨어졌고(N1),
    반올림 ±3.5일이면 같은 주 안에서 5일 옮긴 블록이 옆 회차로 묶여 다음 회차 생성의 치우기가 그 블록을
    지우고, 해제가 다음 주 블록을 남겼다(R1 · R2). 사람이 옮긴 시각에서 원래 회차를 되짚는 식은 어느
    폭으로 잡아도 옮긴 폭이 그보다 크면 틀린다. **사람이 런을 옮겨도 이 값은 바뀌지 않는다** — 일정
    수정 경로는 이 컬럼을 쓰지 않는다.
  ★ 짝 CHECK 는 한 방향뿐이다(`fixed_slot_id is null or 키 is not null`). 규칙 행이 지워져
    `fixed_slot_id` 가 null 로 풀려도 키는 남아도 된다 — 그 런이 어느 회차였는지는 여전히 사실이다.
  ★ `party_runs` 는 컬럼 단위 GRANT 목록을 쓰므로(마이그레이션 14-4) 이 컬럼도 **아무것도 하지 않으면
    공개면에 닫혀 있다**(아래 자기검증이 확인한다).
*/
alter table public.party_runs
  add column if not exists fixed_occurrence_week_key text;

comment on column public.party_runs.fixed_occurrence_week_key is
  '고정팟 회차 — 이 런이 어느 주(주차 키)의 규칙 시각으로 잡혔나. 앱이 만들 때 fixed_slot_id 와 함께 찍고, '
  '사람이 런을 옮겨도 바뀌지 않는다. 해제·치우기가 이 값만 본다(시각에서 회차를 계산하지 않는다). '
  'fixed_slot_id 가 있으면 반드시 있다. 공개면에 열지 않는다(컬럼 단위 GRANT 목록에 없다).';

/*
  방어용 채움 — 이 마이그레이션의 **이전 판**(회차 키 없음)이 적용된 DB 에서만 의미가 있다(라이브에는
  2026-12-08 기준 이전 판이 적용된 적 없다). 짝 CHECK 를 걸기 전에 키 없는 고정팟 런을 그 런의 주차
  키로 채운다. 수 23:30 처럼 목 00:00 을 넘는 묶음의 뒤 보스는 다음 주차로 채워지는 근사다 — 개발 DB
  에서 마이그레이션이 멈추지 않게 하는 것이 목적이다. 재실행이면 대상이 0행이다.
*/
update public.party_runs
   set fixed_occurrence_week_key = week_key
 where fixed_slot_id is not null
   and fixed_occurrence_week_key is null
   and week_key is not null;

do $$
begin
  -- 형식 — 비었거나 주차 키(`yyyy-Www`, 0 채움 — 문자열 비교가 시간 순서다).
  if not exists (
    select 1 from pg_constraint
     where conname = 'party_runs_fixed_occurrence_week_key_shape'
       and conrelid = 'public.party_runs'::regclass
  ) then
    alter table public.party_runs
      add constraint party_runs_fixed_occurrence_week_key_shape
      check (
        fixed_occurrence_week_key is null
        or fixed_occurrence_week_key ~ '^[0-9]{4}-W[0-9]{2}$'
      );
  end if;

  -- 짝 — 규칙에 묶인 런에는 회차 키가 반드시 있다(반대 방향은 요구하지 않는다 — 위 ★).
  if not exists (
    select 1 from pg_constraint
     where conname = 'party_runs_fixed_occurrence_pair'
       and conrelid = 'public.party_runs'::regclass
  ) then
    alter table public.party_runs
      add constraint party_runs_fixed_occurrence_pair
      check (fixed_slot_id is null or fixed_occurrence_week_key is not null);
  end if;
end
$$;

/*
  해제(`fixed_slot_id = 규칙 AND 키 >= 지난 주차`)와 치우기(`fixed_slot_id = 규칙 AND 키 = 그 주`)가 이
  인덱스 하나로 끝난다. 앞 열이 `fixed_slot_id` 라 FK 의 `on delete set null` 도 이것을 쓴다 — 그래서
  예전의 단일 열 인덱스(`party_runs_fixed_slot_idx`)를 대신한다.
*/
drop index if exists public.party_runs_fixed_slot_idx;
create index if not exists party_runs_fixed_slot_occurrence_idx
  on public.party_runs (fixed_slot_id, fixed_occurrence_week_key)
  where fixed_slot_id is not null;


-- #############################################################################
-- 3. RLS — service_role 전용, 공개 역할은 네 동작 모두 거부를 명시
-- #############################################################################

alter table public.party_fixed_slots enable row level security;

/*
  Supabase 는 public 스키마의 새 표에 anon/authenticated 기본 권한을 준다. 그래서 **명시적으로
  걷는다.** 화면은 이 표를 Route Handler(service_role)로만 읽는다(머리말 "권한").
*/
revoke all on table public.party_fixed_slots from anon;
revoke all on table public.party_fixed_slots from authenticated;
grant all on table public.party_fixed_slots to service_role;

drop policy if exists party_fixed_slots_no_public_select on public.party_fixed_slots;
create policy party_fixed_slots_no_public_select on public.party_fixed_slots
  as permissive for select to anon, authenticated using (false);

drop policy if exists party_fixed_slots_no_public_insert on public.party_fixed_slots;
create policy party_fixed_slots_no_public_insert on public.party_fixed_slots
  as permissive for insert to anon, authenticated with check (false);

drop policy if exists party_fixed_slots_no_public_update on public.party_fixed_slots;
create policy party_fixed_slots_no_public_update on public.party_fixed_slots
  as permissive for update to anon, authenticated using (false) with check (false);

drop policy if exists party_fixed_slots_no_public_delete on public.party_fixed_slots;
create policy party_fixed_slots_no_public_delete on public.party_fixed_slots
  as permissive for delete to anon, authenticated using (false);

drop policy if exists party_fixed_slots_service_role_all on public.party_fixed_slots;
create policy party_fixed_slots_service_role_all on public.party_fixed_slots
  as permissive for all to service_role using (true) with check (true);


-- #############################################################################
-- 4. 자기검증
-- #############################################################################

do $$
declare
  v_rls boolean;
  v_policies integer;
  v_delete_rule "char";
  v_unique_partial boolean;
begin
  select relrowsecurity into v_rls
    from pg_class where oid = 'public.party_fixed_slots'::regclass;
  if v_rls is not true then
    raise exception 'party_fixed_slots 에 RLS 가 켜져 있지 않습니다.';
  end if;

  select count(*) into v_policies
    from pg_policy where polrelid = 'public.party_fixed_slots'::regclass;
  if v_policies < 5 then
    raise exception 'party_fixed_slots 정책이 % 개뿐입니다(5개여야 합니다).', v_policies;
  end if;

  -- 공개 역할에는 읽기도 쓰기도 없어야 한다.
  if has_table_privilege('anon', 'public.party_fixed_slots', 'SELECT')
     or has_table_privilege('authenticated', 'public.party_fixed_slots', 'SELECT')
     or has_table_privilege('anon', 'public.party_fixed_slots', 'INSERT')
     or has_table_privilege('authenticated', 'public.party_fixed_slots', 'INSERT')
     or has_table_privilege('anon', 'public.party_fixed_slots', 'UPDATE')
     or has_table_privilege('authenticated', 'public.party_fixed_slots', 'UPDATE')
     or has_table_privilege('anon', 'public.party_fixed_slots', 'DELETE')
     or has_table_privilege('authenticated', 'public.party_fixed_slots', 'DELETE')
  then
    raise exception 'party_fixed_slots 에 공개 권한이 남아 있습니다.';
  end if;

  -- 컬럼 단위로 열린 것도 없어야 한다(테이블 권한을 걷어도 컬럼 GRANT 는 따로 남는다).
  if has_column_privilege('anon', 'public.party_fixed_slots', 'participant_person_ids', 'SELECT')
     or has_column_privilege('authenticated', 'public.party_fixed_slots', 'participant_person_ids', 'SELECT')
     or has_column_privilege('anon', 'public.party_fixed_slots', 'character_id', 'SELECT')
     or has_column_privilege('authenticated', 'public.party_fixed_slots', 'character_id', 'SELECT')
  then
    raise exception 'party_fixed_slots 의 컬럼이 공개 역할에 노출되었습니다.';
  end if;

  -- 새 런 컬럼은 공개면에 닫혀 있어야 한다(컬럼 단위 GRANT 목록에 없어야 한다).
  if has_column_privilege('anon', 'public.party_runs', 'fixed_slot_id', 'SELECT')
     or has_column_privilege('authenticated', 'public.party_runs', 'fixed_slot_id', 'SELECT')
  then
    raise exception 'party_runs.fixed_slot_id 가 공개 역할에 노출되었습니다 — 테이블 단위 grant 가 남아 있지 않은지 보세요.';
  end if;
  if has_column_privilege('anon', 'public.party_runs', 'fixed_occurrence_week_key', 'SELECT')
     or has_column_privilege('authenticated', 'public.party_runs', 'fixed_occurrence_week_key', 'SELECT')
     or has_column_privilege('anon', 'public.party_runs', 'fixed_occurrence_week_key', 'UPDATE')
     or has_column_privilege('authenticated', 'public.party_runs', 'fixed_occurrence_week_key', 'UPDATE')
  then
    raise exception 'party_runs.fixed_occurrence_week_key 가 공개 역할에 노출되었습니다 — 테이블 단위 grant 가 남아 있지 않은지 보세요.';
  end if;

  -- 회차 키의 형식 · 짝 CHECK 가 있고 검증된 상태여야 한다(행 시험은 party_runs 의 트리거 ·
  -- NOT NULL 열이 많아 여기서 하지 않는다 — 정의를 본다).
  if (
    select count(*) from pg_constraint
     where conrelid = 'public.party_runs'::regclass
       and contype = 'c'
       and convalidated
       and conname in (
         'party_runs_fixed_occurrence_week_key_shape',
         'party_runs_fixed_occurrence_pair'
       )
  ) <> 2 then
    raise exception 'party_runs 의 회차 키 CHECK(형식 · 짝)가 없거나 검증되지 않았습니다.';
  end if;
  if not exists (
    select 1 from pg_constraint
     where conname = 'party_runs_fixed_occurrence_pair'
       and conrelid = 'public.party_runs'::regclass
       and pg_get_constraintdef(oid) ilike '%fixed_slot_id IS NULL%fixed_occurrence_week_key IS NOT NULL%'
  ) then
    raise exception 'party_runs_fixed_occurrence_pair 의 정의가 "fixed_slot_id is null or 키 is not null" 이 아닙니다.';
  end if;

  -- 회차 조회 인덱스가 있고, 예전 단일 열 인덱스는 없어야 한다(같은 일을 두 벌로 유지하지 않는다).
  if to_regclass('public.party_runs_fixed_slot_occurrence_idx') is null then
    raise exception 'party_runs_fixed_slot_occurrence_idx 가 없습니다.';
  end if;
  if to_regclass('public.party_runs_fixed_slot_idx') is not null then
    raise exception '예전 인덱스 party_runs_fixed_slot_idx 가 남아 있습니다.';
  end if;

  -- 규칙이 지워져도 런(과 그 수익)은 남아야 한다.
  select c.confdeltype into v_delete_rule
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
   where c.conrelid = 'public.party_runs'::regclass
     and c.contype = 'f'
     and a.attname = 'fixed_slot_id';
  if v_delete_rule is distinct from 'n' then
    raise exception 'party_runs.fixed_slot_id 의 FK 가 on delete set null 이 아닙니다(%).', v_delete_rule;
  end if;

  -- 범위 제약이 실제로 막는가(롤백되는 하위 블록에서 시험한다 — 행은 남지 않는다).
  begin
    insert into public.party_fixed_slots (
      party_id, bundle_id, owner_user_id, day_offset, start_minute,
      boss_difficulty_ids, anchor_week_key, last_materialized_week_key
    ) values (
      gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 7, 0,
      array['x'], '2026-W50', '2026-W50'
    );
    raise exception 'day_offset 7 이 거부되지 않았습니다.';
  exception
    -- CHECK 는 행을 쓰는 순간 걸리고 FK 는 행 뒤 트리거라, 제약이 살아 있으면 언제나 CHECK 가 먼저다.
    when check_violation then
      null; -- 기대한 거부
    when foreign_key_violation then
      raise exception 'day_offset 7 이 CHECK 로 거부되지 않았습니다(FK 에서야 걸렸습니다).';
  end;

  -- 건너뛴 주 형식 · 이유 길이 · 짝 — 같은 방법으로 셋 다 본다.
  begin
    insert into public.party_fixed_slots (
      party_id, bundle_id, owner_user_id, day_offset, start_minute,
      boss_difficulty_ids, anchor_week_key, last_materialized_week_key,
      last_skipped_week_key, last_skip_reason
    ) values (
      gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 0, 0,
      array['x'], '2026-W50', '2026-W50', '2026-50', '사유'
    );
    raise exception '형식이 틀린 last_skipped_week_key 가 거부되지 않았습니다.';
  exception
    when check_violation then null;
    when foreign_key_violation then
      raise exception 'last_skipped_week_key 형식이 CHECK 로 거부되지 않았습니다.';
  end;

  begin
    insert into public.party_fixed_slots (
      party_id, bundle_id, owner_user_id, day_offset, start_minute,
      boss_difficulty_ids, anchor_week_key, last_materialized_week_key,
      last_skipped_week_key, last_skip_reason
    ) values (
      gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 0, 0,
      array['x'], '2026-W50', '2026-W50', '2026-W50', repeat('가', 301)
    );
    raise exception '301자 last_skip_reason 이 거부되지 않았습니다.';
  exception
    when check_violation then null;
    when foreign_key_violation then
      raise exception 'last_skip_reason 길이가 CHECK 로 거부되지 않았습니다.';
  end;

  begin
    insert into public.party_fixed_slots (
      party_id, bundle_id, owner_user_id, day_offset, start_minute,
      boss_difficulty_ids, anchor_week_key, last_materialized_week_key,
      last_skipped_week_key
    ) values (
      gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 0, 0,
      array['x'], '2026-W50', '2026-W50', '2026-W50'
    );
    raise exception '이유 없는 last_skipped_week_key 가 거부되지 않았습니다.';
  exception
    when check_violation then null;
    when foreign_key_violation then
      raise exception 'last_skip 짝이 CHECK 로 거부되지 않았습니다.';
  end;

  -- 한 묶음에 활성 규칙 하나 — 유일하고, `ended_at is null` 부분 인덱스여야 한다.
  select i.indisunique and i.indpred is not null into v_unique_partial
    from pg_index i
   where i.indexrelid = 'public.party_fixed_slots_bundle_active_uidx'::regclass;
  if v_unique_partial is not true then
    raise exception 'party_fixed_slots_bundle_active_uidx 가 부분 유일 인덱스가 아닙니다.';
  end if;

  raise notice 'party_fixed_slots 생성 완료 — service_role 전용, party_runs.fixed_slot_id(on delete set null, 비공개) · fixed_occurrence_week_key(형식 · 짝 CHECK, 비공개)';
end $$;

-- ⚠️ 민감 컬럼 가드 — CLAUDE.md §0.3. 새 마이그레이션은 **반드시** 이 호출로 끝난다.
select public.assert_no_public_sensitive_columns();
