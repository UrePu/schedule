-- =============================================================================
-- 결정석 시세 패치 (2026-10-22, 1.2.420) — 익스트림 카링 · 하드 유피테르 **맞바꿈**
--   + 그 사이 **낡은 시세로 찍힌 클리어를 다시 스냅샷**한다
-- =============================================================================
--
-- 출처: 넥슨 공식 「클라이언트 1.2.420 업데이트 안내」(2026-10-22,
--       https://maplestory.nexon.com/news/update/815). 원문 "아래 보스 결정의 판매 가격이
--       변경됩니다.":
--
--   보스(난이도)              기존              변경
--   ───────────────────────────────────────────────────────
--   카링(익스트림)       5,387,000,000  →  4,845,000,000
--   유피테르(하드)       4,845,000,000  →  5,387,000,000
--
-- ⚠️ **두 값이 서로 맞바뀐 것이다. 오타가 아니다.** 공식 원문 그대로다. 같은 숫자 두 개가
--    자리만 바꾼 모양이라 복붙 실수처럼 보이지만 고치지 마라.
--
-- 우리 시세표에는 이 변경이 없었다. 2026-09 패치 마이그레이션(`20260914140000`)의 자기검증 ④는
-- 이 둘을 2026-10-02 시점에 "그대로"라고 못박았고, 그 주장은 지금도 참이다 — 아래 새 행의
-- 효력은 그보다 뒤다(자기검증 ①이 그 시점 값을 다시 확인한다).
--
-- 같은 패치의 다른 공지(1.2.419 · 1.2.419(5) · 1.2.421 · 1.2.422)에는 결정석 판매가 변경이
-- 없었다(지휘 측 확인). 같은 1.2.420 의 익스트림 림보·발드릭스 추가는 `20261218120100` 이 받는다.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- 효력 시각 — 2026-10-22 10:00 KST (목요일 점검 종료)
-- ─────────────────────────────────────────────────────────────────────────────
-- 9월 선례와 같다: 목 00:00 리셋 직후부터 점검 전까지 잡은 클리어는 **옛 가격**으로 팔린다.
-- 그래서 2026-10-22 00:00~10:00 KST 에 찍힌 클리어는 이 파일이 **옛 가격 그대로 둔다**
-- (실측 2026-12-18: 두 보스 모두 그 창의 클리어 0건).
--
-- ─────────────────────────────────────────────────────────────────────────────
-- 1절 — 고치지 않고 **얹는다** (R3, 가격표는 이력이다)
-- ─────────────────────────────────────────────────────────────────────────────
-- 새 `effective_from` 행을 넣는다. 이 파일에는 `boss_crystal_prices` 를 대상으로 하는
-- UPDATE·DELETE 가 한 줄도 없다. 생성기 매니페스트에 이 파일을 넣고 `pnpm boss-master` 로
-- 상수를 다시 만들었다(그러지 않으면 `prebuild` 의 `boss-master:check` 가 빌드를 막는다).
--
-- ─────────────────────────────────────────────────────────────────────────────
-- 2절 — ★ 이미 **틀린 값으로** 스냅샷된 클리어를 바로잡는다
-- ─────────────────────────────────────────────────────────────────────────────
-- 지휘 측 실측(2026-12-18, 사용자 4명): 2026-10-22 10:00 KST 이후
--   · `kaling_extreme` 24건 — 전부 base 5,387,000,000 (패치 후 값은 4,845,000,000)
--   · `jupiter_hard`    7건 — 전부 base 4,845,000,000 (패치 후 값은 5,387,000,000)
-- 건수는 하드코딩하지 않는다. 클리어는 계속 쌓이므로 **조건**으로 고른다.
--
-- ★ 왜 스냅샷 규칙을 어기는 것이 아닌가.
--   "클리어 시점 값을 스냅샷해 나중 패치가 과거 수익을 다시 쓰지 못하게 한다"(§1)가 막는 것은
--   클리어 **이후에** 온 패치다. 이 클리어들은 패치 **이후에** 일어났다. 그 순간 게임이 준 값은
--   이미 새 가격이었고, 우리 표가 낡아서 틀린 값이 복사됐을 뿐이다. 스냅샷이 지키려는 것은
--   "그때의 사실"이고, 여기서 그때의 사실은 새 가격이다. 그래서 이것은 소급 변경이 아니라
--   **입력 오류의 정정**이다. 효력 시각 이전의 클리어는 한 건도 움직이지 않는다(자기검증 ③④).
--
-- ★ 방법 — **삽입 때와 같은 계산 경로**를 그대로 태운다. 숫자를 손으로 넣지 않는다.
--   금액은 BEFORE 트리거 `boss_clears_apply_state()`(최신 정의:
--   `20260817096000_clear_snapshot_integrity.sql`)만 계산한다:
--     base = current_crystal_price(보스, cleared_at) · pot = n × floor(base / n) ·
--     몫 = resolve_crystal_payout(run_id, user_id, pot, n)
--   그런데 그 트리거는 **이미 스냅샷된 클리어의 재계산**(`price_snapshotted_at := null` 로
--   유도하는 UPDATE)에서 "가격 입력(수동가 · cleared_at)이 그대로면 당시 시세 행을 그대로
--   유지한다" — 바로 이 파일이 피해 가야 하는 보존 장치다. 그 장치의 조건은 **수동가가 바뀌지
--   않았을 것**이므로, 같은 트랜잭션 안에서 두 번 UPDATE 한다:
--     ① `manual_base_price_meso := 지금 base`(값은 그대로 · 시세 행 연결만 풀린다)
--     ② `manual_base_price_meso := null`     → 수동가가 바뀌었으므로 보존을 건너뛰고
--        `current_crystal_price(보스, cleared_at)` 를 **삽입 때와 똑같이** 다시 고른다.
--   주기(`cycle`)는 두 번 다 트리거가 옛 값을 보존한다. `cleared_at` · `week_key` ·
--   `party_size` · `run_id` 는 손대지 않는다. ① 의 중간 상태는 같은 트랜잭션 밖으로 나가지 않는다.
--   `price_snapshotted_at` 은 재계산 시각으로 바뀐다 — `set_clear_party_size()` 와 같은 뜻의
--   "금액 확정" 표식이고, 출처는 `crystal_price_id` 가 새 시세 행을 가리켜 남는다.
--
-- ★ 런에 연결된 클리어는 트리거가 행마다 `resolve_crystal_payout` 으로 몫을 내고, 그 뒤
--   `recompute_run_crystal_shares(run)` 로 분배를 한 번 더 맞춘다 — `set_clear_party_size()` 가
--   인원을 고친 뒤 하는 마무리와 같다(`20260817091000_payout_shares_and_drops.sql`). 실측
--   2026-12-18 에는 대상 중 런 연결 0건이지만 조건에 기대지 않는다.
--
-- 건드리지 않는 것:
--   · `manual_base_price_meso` 가 있는 행 — 사용자 입력이 우선한다(실측 0건).
--   · 클리어가 아닌 행 — 스냅샷이 없다. 나중에 클리어되면 그때 새 가격으로 찍힌다.
--   · 효력 시각 이전 클리어(카링 익스 등) — 그때의 값이 옛 가격이다.
--
-- ★ 경쟁 차단: 1절의 새 시세 행은 커밋 전까지 다른 세션에 안 보인다. 그 사이 시간별 동기화가
--   클리어를 넣으면 **옛 가격**으로 찍히고, 2절의 대상 선정 뒤에 커밋되면 빠져나간다. 그래서
--   맨 앞에서 `boss_clears` 쓰기를 이 트랜잭션 끝까지 막는다(읽기는 막지 않는다). 기다린 쪽은
--   커밋 뒤에 새 시세로 계산한다. 몇 초다.
--   ⚠️ `lock table` 을 DO 블록 안에 둔 이유: 맨 문장으로 두면 적용 도구가 파일을 트랜잭션
--      없이 문장마다 커밋하는 경우 "LOCK TABLE can only be used in transaction blocks" 로
--      죽는다. 블록 안이면 그 경우 무해한 no-op 이고, 트랜잭션 안이면 커밋까지 잡힌다.
--   ★ 잠금이 걸리지 않는 적용 방식이어도 자기검증 ②가 "효력 이후 옛 시세 0건"을 마지막에
--     다시 센다 — 그 시점까지 커밋된 행이면 거기서 잡혀 실패로 드러난다. 그 뒤의 좁은 틈은
--     잠금만 막는다. 재실행하면 2절이 남은 행을 다시 고른다.
--
-- 재실행 안전: 1절은 on conflict do nothing, 2절은 "시세 행 연결이 지금 값과 다른 행"만
-- 고르므로 두 번째에는 0건이다.
-- =============================================================================

do $$
begin
  lock table public.boss_clears in share row exclusive mode;
end $$;

-- ── 1. 새 시세 행 ─────────────────────────────────────────────────────────────
insert into public.boss_crystal_prices (boss_difficulty_id, price_meso, effective_from, patch_label, note)
values
  -- ⚠️ 두 줄의 값이 서로 맞바뀐 것은 **의도된 것**이다. 위 머리말 참고.
  ('kaling_extreme', 4845000000, timestamptz '2026-10-22 10:00+09', '1.2.420 (2026-10-22)', '공식 공지 1.2.420 — 기존 5,387,000,000. 하드 유피테르와 값이 맞바뀐 것이며 오타가 아니다'),
  ('jupiter_hard',   5387000000, timestamptz '2026-10-22 10:00+09', '1.2.420 (2026-10-22)', '공식 공지 1.2.420 — 기존 4,845,000,000. 익스트림 카링과 값이 맞바뀐 것이며 오타가 아니다')
on conflict (boss_difficulty_id, effective_from) do nothing;

-- ── 2. 재스냅샷 ───────────────────────────────────────────────────────────────
-- 자기검증이 "움직이지 않았다"를 비교할 기준값. 두 보스의 **모든** 클리어를 적어 둔다.
drop table if exists _p1022_before;
create temp table _p1022_before as
select bc.id, bc.boss_difficulty_id, bc.user_id, bc.character_id, bc.run_id,
       bc.effective_cleared, bc.cleared_at, bc.week_key, bc.cycle, bc.party_size,
       bc.manual_base_price_meso, bc.base_price_meso, bc.pot_meso, bc.share_bp,
       bc.crystal_share_meso, bc.crystal_price_id, bc.price_snapshotted_at
  from public.boss_clears bc
 where bc.boss_difficulty_id in ('kaling_extreme', 'jupiter_hard');

-- 대상 = 효력 이후 클리어 ∧ 수동가 없음 ∧ 연결된 시세 행이 **그 시각의 시세 행이 아님**.
-- 마지막 조건이 재실행을 0건으로 만든다.
drop table if exists _p1022_targets;
create temp table _p1022_targets as
select bc.id, bc.boss_difficulty_id, bc.run_id
  from public.boss_clears bc
 cross join lateral public.current_crystal_price(bc.boss_difficulty_id, bc.cleared_at) cp
 where bc.boss_difficulty_id in ('kaling_extreme', 'jupiter_hard')
   and bc.effective_cleared
   and bc.cleared_at >= timestamptz '2026-10-22 10:00+09'
   and bc.manual_base_price_meso is null
   and bc.crystal_price_id is distinct from cp.price_id;

do $$
declare
  n_step1  integer;
  n_step2  integer;
  n_runs   integer := 0;
  n_window integer;
  r        record;
begin
  -- ① 시세 행 연결을 푼다. base 를 그대로 수동가 칸에 두므로 금액은 한 메소도 안 바뀐다.
  update public.boss_clears bc
     set manual_base_price_meso = coalesce(bc.base_price_meso, 0),
         price_snapshotted_at   = null
   where bc.id in (select t.id from _p1022_targets t);
  get diagnostics n_step1 = row_count;

  -- ② 수동가를 비운다 → 트리거가 current_crystal_price(보스, cleared_at) 로 다시 고른다.
  update public.boss_clears bc
     set manual_base_price_meso = null,
         price_snapshotted_at   = null
   where bc.id in (select t.id from _p1022_targets t);
  get diagnostics n_step2 = row_count;

  if n_step1 <> n_step2 then
    raise exception '재스냅샷 두 단계의 행 수가 다릅니다 (% vs %).', n_step1, n_step2;
  end if;

  -- 런에 걸린 클리어는 분배를 한 번 더 맞춘다(set_clear_party_size 와 같은 마무리).
  for r in select distinct t.run_id from _p1022_targets t where t.run_id is not null loop
    perform public.recompute_run_crystal_shares(r.run_id);
    n_runs := n_runs + 1;
  end loop;

  -- 보고용: 00:00~10:00 KST 창(리셋 뒤 · 점검 전)의 클리어는 옛 가격 그대로 둔다.
  select count(*) into n_window
    from public.boss_clears bc
   where bc.boss_difficulty_id in ('kaling_extreme', 'jupiter_hard')
     and bc.effective_cleared
     and bc.cleared_at >= timestamptz '2026-10-22 00:00+09'
     and bc.cleared_at <  timestamptz '2026-10-22 10:00+09';

  raise notice '[1.2.420] 재스냅샷 %건 (익스트림 카링 %건 · 하드 유피테르 %건) · 런 %개 분배 재계산 · 00~10시 창 %건은 옛 가격 유지',
    n_step2,
    (select count(*) from _p1022_targets where boss_difficulty_id = 'kaling_extreme'),
    (select count(*) from _p1022_targets where boss_difficulty_id = 'jupiter_hard'),
    n_runs,
    n_window;
end $$;

-- -----------------------------------------------------------------------------
-- 자기검증
-- -----------------------------------------------------------------------------
do $$
declare
  c_eff constant timestamptz := timestamptz '2026-10-22 10:00+09';
  v_count integer;
  v_got   bigint;
  r       record;
begin
  -- ① 시세표: 효력 시각부터 새 값, 직전·9월 패치 검증 시점(10/02)은 옛 값.
  for r in
    select * from (values
      ('kaling_extreme', 4845000000::bigint, 5387000000::bigint),
      ('jupiter_hard',   5387000000::bigint, 4845000000::bigint)
    ) as t(entry_id, after_price, before_price)
  loop
    select cp.price_meso into v_got from public.current_crystal_price(r.entry_id, c_eff) cp;
    if v_got is distinct from r.after_price then
      raise exception '% 의 효력 시점 시세가 % 입니다(기대 %).', r.entry_id, coalesce(v_got::text, 'null'), r.after_price;
    end if;

    select cp.price_meso into v_got
      from public.current_crystal_price(r.entry_id, c_eff - interval '1 second') cp;
    if v_got is distinct from r.before_price then
      raise exception '% 의 패치 직전 시세가 % 입니다(기대 % — 이력이 소급됐습니다).', r.entry_id, coalesce(v_got::text, 'null'), r.before_price;
    end if;

    select cp.price_meso into v_got
      from public.current_crystal_price(r.entry_id, timestamptz '2026-10-01 00:00+09' + interval '1 day') cp;
    if v_got is distinct from r.before_price then
      raise exception '% 의 2026-10-02 시세가 % 입니다 — 9월 패치의 자기검증 ④와 어긋납니다.', r.entry_id, coalesce(v_got::text, 'null');
    end if;
  end loop;

  /*
    ② ★ 효력 이후 두 보스 클리어 중 **옛 가격이 남은 행 0건**(수동가 제외).
       값으로 한 번, "그 시각의 시세 행을 가리키는가"로 한 번 — 둘 중 하나만 보면
       다음 패치 때 이 검사가 거짓 통과한다.
  */
  select count(*) into v_count
    from public.boss_clears bc
   where bc.effective_cleared
     and bc.cleared_at >= c_eff
     and bc.manual_base_price_meso is null
     and (   (bc.boss_difficulty_id = 'kaling_extreme' and bc.base_price_meso = 5387000000)
          or (bc.boss_difficulty_id = 'jupiter_hard'   and bc.base_price_meso = 4845000000));
  if v_count > 0 then
    raise exception '효력 이후인데 옛 시세가 남은 클리어가 %건입니다.', v_count;
  end if;

  select count(*) into v_count
    from public.boss_clears bc
   cross join lateral public.current_crystal_price(bc.boss_difficulty_id, bc.cleared_at) cp
   where bc.boss_difficulty_id in ('kaling_extreme', 'jupiter_hard')
     and bc.effective_cleared
     and bc.cleared_at >= c_eff
     and bc.manual_base_price_meso is null
     and (bc.crystal_price_id is distinct from cp.price_id
          or bc.base_price_meso is distinct from cp.price_meso);
  if v_count > 0 then
    raise exception '효력 이후 클리어 %건이 그 시각의 시세 행을 가리키지 않습니다.', v_count;
  end if;

  -- ③ ★ 효력 이전 클리어(수동가 제외)는 **옛 가격 그대로**다.
  select count(*) into v_count
    from public.boss_clears bc
   where bc.boss_difficulty_id in ('kaling_extreme', 'jupiter_hard')
     and bc.effective_cleared
     and bc.cleared_at < c_eff
     and bc.manual_base_price_meso is null
     and bc.base_price_meso is distinct from
         (case bc.boss_difficulty_id when 'kaling_extreme' then 5387000000 else 4845000000 end);
  if v_count > 0 then
    raise exception '효력 이전 클리어 %건의 시세가 옛 가격이 아닙니다(소급됐습니다).', v_count;
  end if;

  -- ④ 대상 밖의 행은 금액·스냅샷 칸이 **한 칸도** 움직이지 않았다(적용 직전 값과 비교).
  select count(*) into v_count
    from _p1022_before b
    join public.boss_clears bc on bc.id = b.id
   where b.id not in (select t.id from _p1022_targets t)
     and (   bc.base_price_meso        is distinct from b.base_price_meso
          or bc.pot_meso               is distinct from b.pot_meso
          or bc.crystal_share_meso     is distinct from b.crystal_share_meso
          or bc.share_bp               is distinct from b.share_bp
          or bc.crystal_price_id       is distinct from b.crystal_price_id
          or bc.price_snapshotted_at   is distinct from b.price_snapshotted_at
          or bc.manual_base_price_meso is distinct from b.manual_base_price_meso);
  if v_count > 0 then
    raise exception '재스냅샷 대상이 아닌 클리어 %건이 움직였습니다.', v_count;
  end if;

  -- ⑤ 대상 행은 금액만 바뀌었다 — 관측·버킷·인원·연결 칸은 그대로, 수동가는 다시 비었다.
  select count(*) into v_count
    from _p1022_before b
    join _p1022_targets t on t.id = b.id
    join public.boss_clears bc on bc.id = b.id
   where bc.cleared_at             is distinct from b.cleared_at
      or bc.week_key               is distinct from b.week_key
      or bc.cycle                  is distinct from b.cycle
      or bc.party_size             is distinct from b.party_size
      or bc.run_id                 is distinct from b.run_id
      or bc.user_id                is distinct from b.user_id
      or bc.character_id           is distinct from b.character_id
      or bc.effective_cleared      is distinct from b.effective_cleared
      or bc.manual_base_price_meso is not null;
  if v_count > 0 then
    raise exception '재스냅샷 대상 %건에서 금액 밖의 칸이 움직였습니다.', v_count;
  end if;

  /*
    ⑥ 검산(값을 쓰지 않는다): 대상 행의 pot 은 게임 규칙 n × floor(base / n) 이고,
       런 없는 행의 몫은 floor(base / n) 이다. 트리거가 낸 값이 그 식과 맞는지만 본다.
  */
  select count(*) into v_count
    from _p1022_targets t
    join public.boss_clears bc on bc.id = t.id
   where bc.pot_meso is distinct from bc.party_size * (bc.base_price_meso / bc.party_size)
      or (bc.run_id is null and bc.crystal_share_meso is distinct from bc.base_price_meso / bc.party_size);
  if v_count > 0 then
    raise exception '재스냅샷 대상 %건의 pot/몫이 게임 규칙과 맞지 않습니다.', v_count;
  end if;

  -- ⑦ 행 수는 그대로다(지우거나 만들지 않았다).
  select count(*) into v_count
    from public.boss_clears bc
   where bc.id in (select b.id from _p1022_before b);
  if v_count <> (select count(*) from _p1022_before) then
    raise exception '두 보스의 클리어 행 수가 % → %건으로 바뀌었습니다.', (select count(*) from _p1022_before), v_count;
  end if;

  raise notice '[1.2.420] 자기검증 통과 — 효력 이후 옛 시세 0건 · 효력 이전 % 건 그대로',
    (select count(*) from _p1022_before b
      where b.effective_cleared and b.cleared_at < c_eff);
end $$;

drop table if exists _p1022_before;
drop table if exists _p1022_targets;

-- 컬럼 유출 가드(§0.3). 이 파일은 객체를 만들지 않지만, 규칙은 "모든 마이그레이션"이다.
select public.assert_no_public_sensitive_columns();
