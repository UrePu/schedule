-- ═══════════════════════════════════════════════════════════════════════════════
-- M_Schedule · **익스트림 림보 · 익스트림 발드릭스**를 기록한다 — 시세는 아직 모른다
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- 출처: 넥슨 공식 「클라이언트 1.2.420 업데이트 안내」(2026-10-22,
--       https://maplestory.nexon.com/news/update/815). 원문 그대로:
--   · "보스 림보의 익스트림 모드가 추가됩니다."
--   · "보스 발드릭스의 익스트림 모드가 추가됩니다."
--   · "보스 림보의 익스트림 모드는 10월 23일(금) 오후 7시 이후 입장이 가능합니다."
--   · "보스 발드릭스의 익스트림 모드는 10월 23일(금) 오후 8시 이후 입장이 가능합니다."
--   · "스케줄러 정보 조회에서 익스트림 난이도의 림보, 발드릭스 스케줄러 정보를 조회할 수 있는
--      기능이 추가됩니다."
--
-- 실측: 라이브 `nexon_unmapped_contents` 에 `림보` extreme · `발드릭스` extreme(둘 다
-- `bossWeekly`)이 2026-10-22 부터 resolution='unknown' 으로 각 63,499회 쌓였다. 두 달 가까이
-- 동기화가 이 두 난이도를 "모르는 보스"로 버리고 있었다. 보스 그룹(`limbo` · `baldrix`)과
-- `nexon_content_name`(`림보` · `발드릭스`)은 시드에 이미 있으므로 **난이도 행만** 더한다 —
-- 해석 함수가 (content_name, difficulty) 로 찾기 때문에 그것으로 매핑이 성립한다.
--
-- ───────────────────────────────────────────────────────────────────────────────
-- 값
-- ───────────────────────────────────────────────────────────────────────────────
--   · `cycle = 'weekly'`, `counts_toward_weekly_limit = true`(열 기본값) — 일반 주간 보스다.
--     12칸을 먹는다. 면제 근거가 공지 어디에도 없다.
--   · `released = true` — 2026-10-23 부터 입장 가능.
--   · `entry_level` 림보 285 / 발드릭스 290 — 같은 보스의 노멀·하드와 같은 값(기사 기준).
--   · `max_party = 3` — ⚠️ **기사 출처의 soft bound 다**(§1.3 D5). 공지 원문은 인원을 말하지
--     않는다. 같은 보스의 노멀·하드도 3 이다. 경고용이라 실제 파티를 막지 않으며, 다르게
--     확인되면 고칠 것.
--   · 정렬값 830 / 840 — 지금까지 가장 위였던 익스트림 카링(820) 바로 위. 같은 보스 안에서
--     하드(740 / 780)보다 커야 "높은 난이도 하나만 남긴다"(`collapseToOnePlanPerBoss`)가
--     익스트림을 고른다.
--
-- ───────────────────────────────────────────────────────────────────────────────
-- ★ 결정석 시세는 **null(미상)** 이다
-- ───────────────────────────────────────────────────────────────────────────────
-- 공식 공지에도, 커뮤니티 가격표에도 이 두 난이도의 결정석 판매가가 없다. 모르는 값은
-- 모른다고 적는다(§1.3 D4) — 수익 합계에서 빠지고 "가격 미확인 N건" 으로 따로 세어진다.
-- 행을 아예 안 만들지 않고 **null 행을 명시적으로 남기는** 이유는 벨로나·메이린 때와 같다(R3):
-- 시세표는 이력이고, "그때 우리는 몰랐다" 가 기록으로 남아야 나중의 스냅샷을 설명할 수 있다.
-- 값이 확인되면 **이 행을 고치지 말고 새 `effective_from` 행으로 얹을 것** — 그 사이에 찍힌
-- 클리어는 null 을 복사해 갔고, 이 행을 고치면 그 기록의 출처가 설명되지 않는다.
--
-- ⚠️ 알려진 대가: `!숙제` 의 남은 보스와 `/boss-plans` 의 남은 시간은 "시세를 아는 보스"만
--    센다(`countsTowardRemainingTime`). 시세가 들어오기 전까지 이 두 난이도는 그 목록에서 빠지고
--    꼬리말 "가격 미확인 N건 제외" 로만 보인다. 12칸 카운터·체크리스트에는 정상으로 잡힌다.
--
-- 효력 시각은 패치 점검 종료(2026-10-22 10:00 KST)로 둔다 — 9월 시세 패치와 같은 선례다.
-- null 이라 어느 시각을 골라도 금액은 같고, 입장(10/23 19:00 · 20:00)보다 앞이라 빈틈이 없다.
--
-- 넥슨 API 호출 없음. 재실행 안전(insert 는 on conflict, update 는 같은 값, delete 는 0건).

-- ── 1. 난이도 엔트리 ─────────────────────────────────────────────────────────
-- ★ 아래 블록들의 모양(insert ... values / update ... from (values ...))은 상수 생성기가 읽는
--   앵커다(`scripts/gen-boss-master/lib/parse.ts`).
insert into public.boss_difficulties
  (id, boss_id, korean_name, difficulty, cycle, max_party, entry_level, released, nexon_difficulty, sort_order)
values
  ('limbo_extreme',   'limbo',   '익스트림 림보',     'extreme', 'weekly', 3, 285, true, 'extreme', 830),
  ('baldrix_extreme', 'baldrix', '익스트림 발드릭스', 'extreme', 'weekly', 3, 290, true, 'extreme', 840)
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

-- 줄임말 — 두 글자(2026-08-25 발주자 *"익검 이렇게 줄여"*).
update public.boss_difficulties sn
   set short_name = v.short_name
  from (values
    ('limbo_extreme',   '익림'),
    ('baldrix_extreme', '익발')
  ) as v(id, short_name)
 where sn.id = v.id;

-- 시세는 **미상**이다. 0 이 아니라 null (§1.3 D4). 확인되면 새 행으로 얹는다.
insert into public.boss_crystal_prices (boss_difficulty_id, price_meso, effective_from, patch_label, note)
values
  ('limbo_extreme',   null, timestamptz '2026-10-22 10:00+09', '1.2.420 (2026-10-22)',
   '시세 미상 — 공식 공지·커뮤니티 가격표 어디에도 없음. 확인되면 이 행을 고치지 말고 새 effective_from 행으로 얹을 것(R3).'),
  ('baldrix_extreme', null, timestamptz '2026-10-22 10:00+09', '1.2.420 (2026-10-22)',
   '시세 미상 — 공식 공지·커뮤니티 가격표 어디에도 없음. 확인되면 이 행을 고치지 말고 새 effective_from 행으로 얹을 것(R3).')
on conflict (boss_difficulty_id, effective_from) do nothing;

insert into public.boss_aliases (boss_id, boss_difficulty_id, alias, normalized_alias, source)
select v.boss_id, v.entry_id, v.alias, lower(btrim(replace(v.alias, ' ', ''))), 'nexon:1.2.420'
from (values
  ('limbo',   'limbo_extreme',   '익림보'),
  ('limbo',   'limbo_extreme',   '익림'),
  ('limbo',   'limbo_extreme',   '익스림보'),
  ('baldrix', 'baldrix_extreme', '익발드릭스'),
  ('baldrix', 'baldrix_extreme', '익발드'),
  ('baldrix', 'baldrix_extreme', '익발'),
  ('baldrix', 'baldrix_extreme', '익스발드')
) as v(boss_id, entry_id, alias)
on conflict do nothing;

-- ── 2. 미매핑 표에서 내린다 — **익스트림 두 줄만** ─────────────────────────────
-- 이름(`림보` · `발드릭스`)으로만 지우면 나중에 그 이름으로 다른 난이도가 새로 쌓였을 때
-- 그것까지 지운다. 지울 것은 이 파일이 매핑한 조합뿐이다.
delete from public.nexon_unmapped_contents
 where content_name in ('림보', '발드릭스')
   and difficulty = 'extreme';

-- ── 자기 검증 ─────────────────────────────────────────────────────────────────
do $$
declare
  r       record;
  v_id    text;
  v_count integer;
  v_price bigint;
  v_found boolean;
begin
  -- 넥슨이 주는 그대로가 새 id 로 해석되어야 한다. 기존 난이도는 그대로여야 한다.
  for r in
    select * from (values
      ('림보',     'extreme', 'limbo_extreme'),
      ('발드릭스', 'extreme', 'baldrix_extreme'),
      ('림보',     'hard',    'limbo_hard'),
      ('림보',     'normal',  'limbo_normal'),
      ('발드릭스', 'hard',    'baldrix_hard'),
      ('발드릭스', 'normal',  'baldrix_normal')
    ) as t(content_name, difficulty, expected)
  loop
    select public.nexon_resolve_boss_difficulty(r.content_name, r.difficulty, 'bossWeekly') into v_id;
    if v_id is distinct from r.expected then
      raise exception '% % 매핑 실패: % (기대 %)',
        r.content_name, r.difficulty, coalesce(v_id, '(null)'), r.expected;
    end if;
  end loop;

  if exists (select 1 from public.nexon_unmapped_contents
              where content_name in ('림보', '발드릭스') and difficulty = 'extreme') then
    raise exception '익스트림 림보/발드릭스가 아직 미매핑 표에 남아 있습니다.';
  end if;

  -- 일반 주간 보스다 — 12칸을 먹고, 출시돼 있다.
  select count(*) into v_count from public.boss_difficulties
   where id in ('limbo_extreme', 'baldrix_extreme')
     and cycle = 'weekly'
     and counts_toward_weekly_limit
     and released
     and max_party = 3;
  if v_count <> 2 then
    raise exception '익림/익발 중 %건만 weekly · 12칸 소비 · 출시 · 3인 입니다.', v_count;
  end if;

  /*
    ★ 시세는 **null(미상)** 이어야 한다. 출처 없이 숫자가 들어가면 수익이 조용히 그 값으로
      합산된다(D4). 행 자체는 있어야 한다 — "몰랐다" 가 이력에 남아야 한다.
  */
  for r in
    select * from (values ('limbo_extreme'), ('baldrix_extreme')) as t(entry_id)
  loop
    select cp.price_meso, true into v_price, v_found
      from public.current_crystal_price(r.entry_id, now()) cp;
    if v_found is distinct from true then
      raise exception '% 의 시세 행이 없습니다(null 행을 명시적으로 남겨야 함).', r.entry_id;
    end if;
    if v_price is not null then
      raise exception '% 의 시세에 출처 없는 값(%)이 들어갔습니다.', r.entry_id, v_price;
    end if;
    v_found := null;
    v_price := null;
  end loop;

  select count(*) into v_count from public.boss_aliases
   where boss_difficulty_id in ('limbo_extreme', 'baldrix_extreme');
  if v_count <> 7 then
    raise exception '익림/익발 별칭이 %건입니다(7건이어야 함 — 다른 보스와 겹쳐 빠졌을 수 있습니다).', v_count;
  end if;

  raise notice '익스트림 림보 · 익스트림 발드릭스 등록 완료 — 주간 · 12칸 소비 · 시세 미상';
end $$;

select public.assert_no_public_sensitive_columns();
