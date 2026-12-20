-- ═══════════════════════════════════════════════════════════════════════════════
-- M_Schedule · 시즌 보스 **힐데를 기록한다** — 결정석이 없고, 12칸도 먹지 않는 주간 보스
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- 출처: 넥슨 공식 「클라이언트 1.2.422 업데이트 안내 (이벤트)」(2026-12-17,
--       https://maplestory.nexon.com/news/update/819). 원문 그대로:
--   · "챌린저스 월드에서만 도전이 가능합니다."
--   · "명의당 매주 1회만 클리어할 수 있으며 처치 기록은 매주 목요일 오전 0시에 초기화됩니다."
--   · "주간 보스 처치 제한에 포함되지 않으며 혼자서만 도전할 수 있습니다."
--   · "처치 시 강렬한 힘의 결정을 획득할 수 없습니다."
--   · 입장: 노멀 270, 하드 280, 익스트림 285 레벨
--   · "힐데는 2027년 3월 17일(수) 오후 11시 59분까지만 입장할 수 있습니다."
--
-- 실측: 라이브 `nexon_unmapped_contents` 에 `시즌 보스 힐데` normal / hard / extreme ·
-- `bossWeekly` 세 행이 2026-12-17 부터 resolution='unknown' 으로 쌓이고 있었다. 매핑이
-- 없으니 동기화가 매번 "모르는 보스"로 버렸다. 이 파일이 그것을 받는다.
--
-- ───────────────────────────────────────────────────────────────────────────────
-- 공지 → 값
-- ───────────────────────────────────────────────────────────────────────────────
--   · `cycle = 'season'` — 메이린과 같은 시즌 주기. 초기화는 주간 그대로다:
--     `v_character_boss_plan_status` 의 초기화 CASE 가 season 을 ELSE(주차)로 떨어뜨린다
--     (`20260826110001_meilin_season_cycle_and_views.sql` 머리말). 그 CASE 는 손대지 않는다.
--   · `counts_toward_weekly_limit = false` — "주간 보스 처치 제한에 포함되지 않으며".
--     12칸 계산·초과 경고·시간별 동기화 건너뛰기 판정에서 모두 빠진다(CLAUDE.md §1).
--   · `max_party = 1` — "혼자서만 도전할 수 있습니다". 메이린의 3 처럼 세대에서 추정한 값이
--     아니라 **공지에 적힌 값**이다. 그래도 §1.3 D5 대로 경고용 soft bound 로만 쓰인다.
--   · `released = true` — 이미 입장 가능하다. ⚠️ 시즌 보스의 `released = false` 는 "끝났다"는
--     뜻이므로(`isRetiredBoss`) 여기서 false 로 넣으면 출시 첫날부터 은퇴한 보스가 된다.
--   · `nexon_content_name = '시즌 보스 힐데'` — 넥슨이 주는 글자 그대로(실측).
--
-- ───────────────────────────────────────────────────────────────────────────────
-- ★ 결정석 시세는 **0** 이다 — null(미상)이 아니다
-- ───────────────────────────────────────────────────────────────────────────────
-- §1.3 D4 의 `null` 은 "값을 **모른다**"는 뜻이다. 수익 합계에서 빠지고 "가격 미확인 N건"으로
-- 따로 세어진다. 힐데는 그 경우가 아니다 — 공지가 "처치 시 강렬한 힘의 결정을 획득할 수
-- 없습니다" 라고 **알려 준다.** 알려진 값은 0 이다.
--
-- null 로 넣으면 틀린 말을 두 군데서 하게 된다:
--   · 화면과 `!결정석` 이 힐데 클리어마다 "가격 미확인 1건"을 띄워, 영원히 오지 않을 값을
--     기다리게 만든다.
--   · `!숙제` · `/boss-plans` 의 남은 보스·남은 시간 모집단(`countsTowardRemainingTime`)이
--     "시세를 아는 보스"라 힐데가 목록에서 조용히 빠진다. 힐데는 실제로 시간을 쓰는 보스다.
-- 그래서 가격표 행을 **0 으로 명시적으로** 남긴다. 0 을 더해도 합계는 맞고, 줄 하나에 "0"
-- 이 어색하게 찍히는 자리는 화면·봇이 "결정석 없음"으로 적는다(가격이 정확히 0 인지로 가른다 —
-- 보스 id 로 가르지 않으므로 다음 시즌 보스에도 그대로 적용된다).
--
-- ───────────────────────────────────────────────────────────────────────────────
-- 효력 시각 — 2026-12-17 10:00 KST
-- ───────────────────────────────────────────────────────────────────────────────
-- 1.2.422 는 목요일 정기 점검으로 들어왔다. 9월 시세 패치(`20260914140000`)와 같은 선례로
-- **점검 종료 시각 10:00 KST** 를 효력 시각으로 잡는다. 힐데는 점검이 끝나야 입장할 수
-- 있었으므로 그 전에 찍힌 클리어는 없고, 시각을 몇 시간 당기거나 미뤄도 바뀌는 기록이 없다.
--
-- ───────────────────────────────────────────────────────────────────────────────
-- ⚠️ 끝나는 날 — 2027-03-18 이후 은퇴 마이그레이션이 필요하다
-- ───────────────────────────────────────────────────────────────────────────────
-- 입장은 2027-03-17(수) 23:59 에 끝난다. 그 뒤로도 `released = true` 로 두면 시간별 동기화의
-- 건너뛰기 예외(`nightly-sync.ts` `selectCandidates`)가 "아직 안 잡은 시즌 보스가 있다"고 보고
-- 12칸 찬 캐릭터를 매시 계속 부른다 — 메이린이 정확히 그랬다. 그날 `20261102120000_retire_meilin.sql`
-- 과 같은 모양(released=false · 계획 묘비 · 묶음 정리) + 생성기 매니페스트 + `pnpm boss-master` 로
-- 내린다.
--
-- ───────────────────────────────────────────────────────────────────────────────
-- ★ 새 열 `challengers_world_only` — 시간별 동기화의 12/12 면제를 챌린저스 캐릭터로 좁힌다
-- ───────────────────────────────────────────────────────────────────────────────
-- 시즌 보스는 12칸 밖이라, `selectCandidates` 는 "이번 주 아직 안 잡은 출시 시즌 보스가 있다"면
-- 12칸이 찬 캐릭터도 매시 :50 에 부른다. 그런데 힐데는 공지상 "챌린저스 월드에서만 도전이
-- 가능합니다" 이고, 메이린도 챌린저스 전용이었다(시드 `20260817094100` 주석 "챌린저스 월드 전용
-- 이벤트 보스"). 일반 월드 캐릭터는 **끝내 잡을 수 없으므로** 그 면제가 영원히 참이 된다.
--   실측(2026-12-18, 읽기 전용): 추적 66명 중 지난주 12/12 도달 38명, 그중 챌린저스 월드 0명.
--   → 잡을 수 없는 보스 하나 때문에 일반 월드 캐릭터에 최대 38 × 24 = 912콜/일.
--     (월간 계획이 남아 어차피 불리는 22명을 빼면 이 면제만으로 불리는 캐릭터는 16명 · 최대 384콜/일.)
-- 그래서 보스 마스터에 "챌린저스 월드 전용" 사실을 열로 적고, 동기화는 그 보스에 대해
-- **챌린저스 계열 월드 캐릭터에게만** 면제를 준다(`nightly-sync.ts` · `isChallengersWorld`).
-- 계획 유무로 좁히는 길은 메이린 때 닭과 달걀로 기각됐다(같은 파일 주석) — 되살리지 않는다.
--   · 메이린 2행도 true 로 적는다. 은퇴했지만 챌린저스 전용이었다는 것은 이력상 사실이다.
--   · RLS: `boss_difficulties` 의 기존 공개 읽기 정책이 행을 그대로 덮는다(새 객체가 아니라 열).
--     민감 패턴(`share` · `meso` · `hash` · `token` …)에 걸리지 않는 불리언이다.
--
-- 넥슨 API 호출 없음. 재실행 안전(insert 는 on conflict, update 는 같은 값, delete 는 0건).

-- ── 0. 열 추가 — 챌린저스 월드 전용 여부 ─────────────────────────────────────
alter table public.boss_difficulties
  add column if not exists challengers_world_only boolean not null default false;

comment on column public.boss_difficulties.challengers_world_only is
  '챌린저스 월드(챌린저스·챌린저스2·…) 캐릭터만 도전할 수 있는 보스인가. 공지가 그렇게 적은 시즌 보스만 true '
  '(힐데 1.2.422, 메이린). 시간별 동기화의 12/12 건너뛰기 면제를 챌린저스 계열 캐릭터로 좁히는 데 쓴다 — '
  '일반 월드 캐릭터는 끝내 잡을 수 없어 면제가 영원히 참이 되기 때문이다(2026-12-18 실측: 최대 912콜/일).';

-- ── 1. 보스 마스터 ───────────────────────────────────────────────────────────
-- ★ 아래 블록들의 모양(insert ... values / update ... from (values ...))은 상수 생성기가 읽는
--   앵커다(`scripts/gen-boss-master/lib/parse.ts`). 조건절로 바꾸면 생성기가 값을 못 읽는다.
insert into public.bosses (id, korean_name, generation, nexon_content_name, nexon_name_verified, sort_order)
values
  ('hilde', '힐데', 'modern', '시즌 보스 힐데', true, 910)
on conflict (id) do update set
  korean_name         = excluded.korean_name,
  generation          = excluded.generation,
  nexon_content_name  = excluded.nexon_content_name,
  nexon_name_verified = excluded.nexon_name_verified,
  sort_order          = excluded.sort_order;

-- 정렬값은 메이린(900/910)·검은 마법사(910/920) 다음 빈자리. 클수록 위·상위 난이도다.
insert into public.boss_difficulties
  (id, boss_id, korean_name, difficulty, cycle, max_party, entry_level, released, nexon_difficulty, sort_order)
values
  ('hilde_normal',  'hilde', '노멀 힐데',     'normal',  'season', 1, 270, true, 'normal',  930),
  ('hilde_hard',    'hilde', '하드 힐데',     'hard',    'season', 1, 280, true, 'hard',    940),
  ('hilde_extreme', 'hilde', '익스트림 힐데', 'extreme', 'season', 1, 285, true, 'extreme', 950)
on conflict (id) do update set
  boss_id          = excluded.boss_id,
  korean_name      = excluded.korean_name,
  difficulty       = excluded.difficulty,
  cycle            = excluded.cycle,
  max_party        = excluded.max_party,
  entry_level      = excluded.entry_level,
  released         = excluded.released,
  nexon_difficulty = excluded.nexon_difficulty,
  sort_order       = excluded.sort_order;

-- 12칸 면제 — "주간 보스 처치 제한에 포함되지 않으며".
update public.boss_difficulties wl
   set counts_toward_weekly_limit = v.counts
  from (values
    ('hilde_normal',  false),
    ('hilde_hard',    false),
    ('hilde_extreme', false)
  ) as v(id, counts)
 where wl.id = v.id;

-- 챌린저스 월드 전용 — 힐데 공지 "챌린저스 월드에서만 도전이 가능합니다", 메이린은 시드 주석
-- "챌린저스 월드 전용 이벤트 보스"(은퇴했어도 이력상 사실이다). 생성기 앵커다(머리말).
update public.boss_difficulties cw
   set challengers_world_only = v.flag
  from (values
    ('hilde_normal',  true),
    ('hilde_hard',    true),
    ('hilde_extreme', true),
    ('meilin_normal', true),
    ('meilin_hard',   true)
  ) as v(id, flag)
 where cw.id = v.id;

-- 줄임말. ⚠️ `노힐` · `하힐` 은 이미 **힐라**의 것이다 — 힐데는 세 글자로 갈라 둔다.
update public.boss_difficulties sn
   set short_name = v.short_name
  from (values
    ('hilde_normal',  '노힐데'),
    ('hilde_hard',    '하힐데'),
    ('hilde_extreme', '익힐데')
  ) as v(id, short_name)
 where sn.id = v.id;

-- 결정석 시세 **0** — 미상(null)이 아니라 "나오지 않는다"는 공지 사실이다(머리말).
insert into public.boss_crystal_prices (boss_difficulty_id, price_meso, effective_from, patch_label, note)
values
  ('hilde_normal',  0, timestamptz '2026-12-17 10:00+09', '1.2.422 (2026-12-17)',
   '결정석 없음 — 공지 "처치 시 강렬한 힘의 결정을 획득할 수 없습니다". 0 은 미상(null)이 아니라 알려진 값이다(§1.3 D4 와 구분).'),
  ('hilde_hard',    0, timestamptz '2026-12-17 10:00+09', '1.2.422 (2026-12-17)',
   '결정석 없음 — 공지 "처치 시 강렬한 힘의 결정을 획득할 수 없습니다". 0 은 미상(null)이 아니라 알려진 값이다(§1.3 D4 와 구분).'),
  ('hilde_extreme', 0, timestamptz '2026-12-17 10:00+09', '1.2.422 (2026-12-17)',
   '결정석 없음 — 공지 "처치 시 강렬한 힘의 결정을 획득할 수 없습니다". 0 은 미상(null)이 아니라 알려진 값이다(§1.3 D4 와 구분).')
on conflict (boss_difficulty_id, effective_from) do nothing;

-- 별칭. 그룹 `힐데` 는 난이도를 되묻고, 나머지는 난이도까지 특정한다.
insert into public.boss_aliases (boss_id, boss_difficulty_id, alias, normalized_alias, source)
select v.boss_id, v.entry_id, v.alias, lower(btrim(replace(v.alias, ' ', ''))), 'nexon:1.2.422'
from (values
  ('hilde', null,            '힐데'),
  ('hilde', 'hilde_normal',  '노힐데'),
  ('hilde', 'hilde_hard',    '하힐데'),
  ('hilde', 'hilde_extreme', '익힐데'),
  ('hilde', 'hilde_extreme', '익스힐데')
) as v(boss_id, entry_id, alias)
on conflict do nothing;

-- ── 2. 미매핑 표에서 내린다 ───────────────────────────────────────────────────
-- 매핑이 생겼으니 "모르는 새 보스" 경고가 남아 있으면 다음 사람이 거꾸로 읽는다.
delete from public.nexon_unmapped_contents where content_name = '시즌 보스 힐데';

-- ── 자기 검증 ─────────────────────────────────────────────────────────────────
do $$
declare
  r        record;
  v_id     text;
  v_count  integer;
  v_price  bigint;
  v_found  boolean;
begin
  /*
    ★ 넥슨이 주는 그대로가 새 id 로 해석되어야 한다 — 이 파일의 존재 이유다.
      해석 함수는 (content_name, difficulty) 로만 찾고 cycle 은 미매핑 기록용으로만 받는다.
      그래서 넥슨의 `bossWeekly` 와 우리 `season` 이 달라도 걸러지지 않는다(아래가 그 확인).
  */
  for r in
    select * from (values
      ('normal',  'hilde_normal'),
      ('hard',    'hilde_hard'),
      ('extreme', 'hilde_extreme')
    ) as t(difficulty, expected)
  loop
    select public.nexon_resolve_boss_difficulty('시즌 보스 힐데', r.difficulty, 'bossWeekly') into v_id;
    if v_id is distinct from r.expected then
      raise exception '힐데 % 매핑 실패: % (기대 %)', r.difficulty, coalesce(v_id, '(null)'), r.expected;
    end if;
  end loop;

  -- 해석이 성공하면 미매핑 표에 다시 쌓이지 않는다.
  if exists (select 1 from public.nexon_unmapped_contents where content_name = '시즌 보스 힐데') then
    raise exception '힐데가 아직 미매핑 표에 남아 있습니다.';
  end if;

  -- 공지 → 값이 그대로 들어갔는가.
  select count(*) into v_count from public.boss_difficulties
   where boss_id = 'hilde'
     and cycle = 'season'
     and not counts_toward_weekly_limit
     and released
     and max_party = 1;
  if v_count <> 3 then
    raise exception '힐데 3난이도 중 %건만 season · 12칸 면제 · 출시 · 1인 입니다.', v_count;
  end if;

  /*
    12칸 면제는 **시즌 보스에만** 있어야 한다. 주간 보스에 번지면 그 보스가 12칸 계산에서
    조용히 빠진다. (메이린 선례의 "메이린 외 면제 없음" 을 보스 이름 없이 일반화한 것.)
  */
  select count(*) into v_count from public.boss_difficulties
   where not counts_toward_weekly_limit and cycle <> 'season';
  if v_count > 0 then
    raise exception '시즌이 아닌 보스 %건이 12칸 면제로 표시됐습니다.', v_count;
  end if;

  /*
    ★ 시세는 **0** 이어야 한다 — null 이면 "미상"이 되어 수익 화면이 영원히 "가격 미확인"을
      띄운다(머리말). 효력 직전에는 행이 없어야 한다(소급 금지).
  */
  for r in
    select * from (values ('hilde_normal'), ('hilde_hard'), ('hilde_extreme')) as t(entry_id)
  loop
    select cp.price_meso, true into v_price, v_found
      from public.current_crystal_price(r.entry_id, timestamptz '2026-12-17 10:00+09') cp;
    if v_found is distinct from true or v_price is distinct from 0 then
      raise exception '% 의 시세가 0 이 아닙니다: % (행 존재 %)',
        r.entry_id, coalesce(v_price::text, 'null'), coalesce(v_found, false);
    end if;
    v_found := null;
    v_price := null;

    select cp.price_meso, true into v_price, v_found
      from public.current_crystal_price(r.entry_id, timestamptz '2026-12-17 10:00+09' - interval '1 second') cp;
    if v_found then
      raise exception '% 의 시세가 효력 시각 이전으로 소급됐습니다.', r.entry_id;
    end if;
    v_found := null;
    v_price := null;
  end loop;

  -- 줄임말이 힐라의 것을 덮지 않았는가(유일 인덱스가 막지만, 힐라 쪽 값을 직접 확인한다).
  select count(*) into v_count from public.boss_difficulties
   where (id = 'hilla_normal' and short_name = '노힐')
      or (id = 'hilla_hard'   and short_name = '하힐');
  if v_count <> 2 then
    raise exception '힐라 줄임말(노힐 · 하힐)이 움직였습니다 — %건만 남았습니다.', v_count;
  end if;

  select count(*) into v_count from public.boss_aliases where boss_id = 'hilde';
  if v_count <> 5 then
    raise exception '힐데 별칭이 %건입니다(5건이어야 함 — 다른 보스와 겹쳐 빠졌을 수 있습니다).', v_count;
  end if;

  /*
    챌린저스 월드 전용은 **정확히 이 5행**이어야 한다. 더 많으면 일반 월드 캐릭터가 그 보스의
    동기화 면제를 잃고(클리어 누락), 적으면 잡을 수 없는 보스 때문에 매시 콜을 태운다(머리말).
  */
  select count(*) into v_count from public.boss_difficulties where challengers_world_only;
  if v_count <> 5 or exists (
    select 1 from public.boss_difficulties
     where challengers_world_only
       and id not in ('hilde_normal', 'hilde_hard', 'hilde_extreme', 'meilin_normal', 'meilin_hard')
  ) then
    raise exception '챌린저스 월드 전용 행이 %건입니다 — 힐데 3 · 메이린 2, 정확히 5행이어야 합니다.', v_count;
  end if;

  raise notice '힐데 등록 완료 — 시즌 · 12칸 면제 · 1인 · 결정석 0(없음, 미상 아님) · 챌린저스 전용 5행';
end $$;

select public.assert_no_public_sensitive_columns();
