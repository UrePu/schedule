import "server-only";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 봇 명령이 읽고 쓰는 데이터
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * ★ **계산과 문구를 새로 만들지 않는다.**
 *   - 결정석 카드는 `dashboard-repo.fetchCrystalIncomeSummary()` 를 그대로 부른다.
 *     화면과 봇이 **같은 답**을 내야 한다는 것이 §2.2 의 전제다.
 *   - 일정 **생성**은 웹 시간표의 등록 창과 **같은 함수**(`schedule-repo.createPartyRuns`)
 *     를 그대로 부른다(`commands.handleBossSchedule`). 봇 전용 저장 경로를 만들면 순차
 *     배치·번호 부여·검증이 두 벌이 되고, 그러면 반드시 갈라진다.
 *   - ~~알림 한 줄은 DB 함수 `format_run_notice` 가 소유한다~~ — 2026-09-28 에 알림이
 *     통째로 사라져 **부르는 곳이 없다.** DB 함수는 남아 있지만 죽은 경로다.
 *
 * ★ **좌석 번호를 다시 매기지 않는다**(§1.4). 번호는 방에서 사람이 부르는 이름이라,
 *   우리가 재배열하면 진행 중이던 대화가 조용히 어긋난다. 이 파일은 `member_no` 를
 *   **읽기만** 한다.
 *   ⚠️ 반면 `!파티` · `!보스` 가 쓰는 파티 번호는 **저장된 값이 아니라 목록 순번**이다.
 *      근거와 고정 규칙은 `listBotParties` 머리말에 있다.
 */

import { loadLatestSnapshotsByUser } from "@/features/boss-plans/server/boss-plan-repo";
import {
  fetchCrystalIncomeSummary,
  fetchWeeklyIncome,
} from "@/features/dashboard/server/dashboard-repo";
import { monthKeyOfWeek } from "@/features/income/lib/week-range";
import {
  fetchMonthlyCrystalIncome,
  monthlyCycleTally,
  weeklyCycleTally,
} from "@/features/income/server/crystal-summary";
import type { CrystalCycleTally } from "@/features/income/types";
import { loadRunIdsClearedElsewhere } from "@/features/schedule/server/run-cycle-clears";
import {
  resolveChoreStatus,
  type ChoreStatus,
} from "@/lib/domain/chore-status";
import {
  characterBossMinutes,
  isWeeklyTimeCycle,
} from "@/lib/domain/boss-duration-distribute";
import {
  normalizePartySize,
  type CharacterBossDuration,
} from "@/lib/domain/boss-duration-estimate";
import { groupConsecutiveRuns } from "@/lib/domain/run-grouping";
import { sameBossClearKey } from "@/lib/domain/same-boss-clear";
import { crystalShareMeso } from "@/features/schedule/lib/crystal";
import type { BossCycle, BossDifficultyTier } from "@/types/domain";
import type { AdminDb } from "@/lib/supabase/admin-db";
import {
  DAY_MINUTES,
  kstDayKey,
  addKstDays,
  kstIsoWeekday,
  kstMoment,
} from "@/lib/time/kst-wallclock";
import { getWeekKey } from "@/lib/time/week";
import { weekEndOfKey } from "@/lib/time/week-key";

import type { DayScope } from "../lib/command-parse";
import { unwrap } from "./shared";

// ─────────────────────────────────────────────────────────────────────────────
// 방에 바인딩된 파티 · 이번 주 일정
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 조회할 **주차의 기준 시점**. `!일정 다음주` 는 7일 뒤 주차를 본다.
 *
 * ⚠️ **상대 날짜(오늘·내일·모레)는 그 날짜가 기준이다 — `now` 가 아니다** (2026-12-28 고침).
 *    전에는 "주 단위가 아닌 토막은 언제나 이번 주 안"이라며 `now` 를 돌려줬다. 그 전제가
 *    **수요일에 틀린다.** 수요일 저녁의 `!일정 내일` 은 목요일 = **다음 주차**인데, 이번 주차만
 *    조회한 뒤 목요일로 걸렀으니 결과가 언제나 비었다(목요일 런은 다음 주차 키에 있다).
 *    제목의 리셋 라벨(`resetLabel(weekAnchor(…))`)도 같은 값을 써서 이번 주 목요일을 가리켰다.
 *    → 그 날짜(`now + dayOffset`)를 기준으로 삼으면 주차 키와 리셋 라벨이 **함께** 맞는다.
 * ★ 요일 토막(`!일정 토`)은 그대로 `now` 다 — "이번 주 안에서 그 요일만 거른다"가 그 명령의
 *   뜻이다(아래 `matchesRange` 의 ⚠️). 목요일이 다음 주차로 넘어가는 문제는 요일 토막에는 없다:
 *   이번 주의 목요일은 이번 주 첫날이다.
 */
export function weekAnchor(scope: DayScope, now: Date): Date {
  if (scope.kind === "day") return addKstDays(now, scope.dayOffset);
  if (scope.kind !== "week" || scope.weekOffset === 0) return now;
  return addKstDays(now, 7 * scope.weekOffset);
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * `!일정` 이 보는 범위 — **절대 값**(주차 키 · 날짜 키)으로 확정한 것
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * `DayScope` 는 사람이 친 말(`내일` · `다음주` · `토`)이라 **언제 해석하느냐에 따라 뜻이 바뀐다.**
 * 봇 답장은 그 자리에서 바로 해석하니 상관없었지만, 2026-12-28 부터 `!일정` 이 공유 링크로
 * 답하면서(`commands.ts` `handleSchedule`) 해석하는 자리가 **둘**이 됐다 — 답장 시점과,
 * 카톡 크롤러가 그림을 긁는 시점. 자정을 넘겨 긁으면 `내일` 이 하루 밀린다.
 * → 그래서 답장 시점에 **한 번** 절대 값으로 고정하고(`resolveRunRange`), 조회
 *   (`fetchMyRuns`)도 그림·착지 화면도 이 값만 읽는다. 링크 토큰은 이 값을 만료 시각과
 *   scope 바이트로 싣는다(`share/server/share-token.ts`).
 *
 * - `week` — 그 주 전부. 시각 미정 런도 보인다.
 * - `day` — 그 KST 날짜 하루. 주차는 날짜에서 나온다(`runRangeWeekKey`) — 따로 들고 다니지
 *   않는 이유는 두 값이 어긋날 자리를 만들지 않기 위해서다.
 * - `weekday` — 그 주 안에서 그 요일만(ISO 1=월 … 7=일).
 */
export type RunRange =
  | { readonly kind: "week"; readonly weekKey: string }
  | { readonly kind: "day"; readonly dayKey: string }
  | { readonly kind: "weekday"; readonly weekKey: string; readonly isoWeekday: number };

/** 사람이 친 범위를 **지금 기준으로** 확정한다. 주차는 `weekAnchor` 하나가 정한다. */
export function resolveRunRange(scope: DayScope, now: Date): RunRange {
  const anchor = weekAnchor(scope, now);
  switch (scope.kind) {
    case "week":
      return { kind: "week", weekKey: getWeekKey(anchor) };
    case "day":
      return { kind: "day", dayKey: kstDayKey(anchor) };
    case "weekday":
      return {
        kind: "weekday",
        weekKey: getWeekKey(anchor),
        isoWeekday: scope.isoWeekday,
      };
  }
}

/**
 * 범위가 걸친 **주차 키**. 날짜 범위는 그 날짜 00:00 KST 가 속한 주다.
 * ★ 목요일 00:00 은 새 주의 첫 순간이라(`getWeekStart` 가 포함 경계) 목요일 날짜는 언제나
 *   그 목요일부터 시작하는 주로 간다 — 위 `weekAnchor` 의 수요일 버그가 바로 이 자리였다.
 */
export function runRangeWeekKey(range: RunRange): string {
  return range.kind === "day" ? getWeekKey(kstMoment(range.dayKey, 0)) : range.weekKey;
}

/**
 * 범위가 **끝나는 순간**(배타 경계). 주 범위·요일 범위는 그 주의 끝(다음 목요일 00:00 KST),
 * 날짜 범위는 그 날의 끝(다음 날 00:00 KST)이다.
 *
 * ★ 공유 링크의 만료가 이 값이다(`share-token.ts`). 담고 있는 범위가 지나면 그림은
 *   **지난 일정**을 말하게 되므로 링크가 닫히는 편이 낫다 — `!숙제` 링크가 주간 초기화에
 *   닫히는 것과 같은 이유다.
 */
export function runRangeEnd(range: RunRange): Date {
  return range.kind === "day"
    ? kstMoment(range.dayKey, DAY_MINUTES)
    : weekEndOfKey(range.weekKey);
}

/** 날짜 토막에 걸리는가. 시각 미정(`scheduled_at is null`)은 **주 단위에서만** 보인다. */
function matchesRange(scheduledAt: Date | null, range: RunRange): boolean {
  if (range.kind === "week") return true;
  if (scheduledAt === null) return false;

  /*
    상대 날짜(오늘·내일·모레)는 `resolveRunRange` 에서 **날짜 키로 이미 고정**돼 온다.
    여기서 `now` 를 다시 보면 해석하는 자리가 둘이 되어, 자정을 넘긴 순간 둘이 갈린다.
  */
  if (range.kind === "day") return kstDayKey(scheduledAt) === range.dayKey;
  /*
    ⚠️ **`!일정 토` 는 요일로 "거른다", `!보스 토` 는 요일로 "날짜를 고른다".** 같은 말을
       서로 다르게 해석하는 것이 아니다 — `토` → ISO 6 은 두 명령이 같은
       `parseWeekdayToken` 을 읽는다. 다른 것은 그 뒤에 각 명령이 하는 일이다: 여기서는
       **이미 조회한 주차 안**에서 그 요일만 남기고, `!보스` 는 `nextWeekdayDayKey` 로
       앞으로 오는 그 날을 만든다. 조회에는 과거가 포함되고 등록에는 포함되지 않으니
       두 동작은 어차피 같을 수 없다.
  */
  return kstIsoWeekday(scheduledAt) === range.isoWeekday;
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 내 이번 주 런 — `!일정` 은 **방이 아니라 사람**을 본다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-08-19): *"이렇게 내 정보만 딱딱 깔끔하게 뜨는거지 파티방과 상관없이.
 * 파티방 등록하는건 일정 30분전에 발생하는 알리미 (…) 필요할거같음."*
 *
 * 그전까지 `!일정` 은 **이 방에 묶인 파티**의 런에 참가자 명단을 달아 보여 줬다. 이제는
 * 발신자 **본인의 런만** 보여 주고 줄이 뒤집힌다(`보스들 : 내 캐릭터`).
 *
 * ★ 위 인용의 *"알리미"* 는 **2026-09-28 에 통째로 사라졌다**(발주 지시: *"리마인더 삭제.
 *   알림 삭제."*). 그와 함께 방↔파티 바인딩이 마지막 쓰임새를 잃었다. 즉 이 함수가
 *   그때 고른 축(방이 아니라 사람)이 지금은 **유일하게 남은 축**이다.
 *
 * 그래서 `fetchRoomRuns` · `fetchOtherRuns` 가 사라지고 이 하나가 남았다. 조회·폴백·정렬은
 * 전부 DB `user_week_runs` 가 갖는다 — 캐릭터 폴백 규칙이 `run_participant_names` 와
 * 같은 곳에 있어야 두 문구가 갈라지지 않는다.
 */
export interface MyRun {
  readonly runId: string;
  readonly partyId: string;
  readonly scheduledAt: Date | null;
  readonly durationMinutes: number | null;
  /**
   * `party_room_numbers.party_no` — **이제 사실상 언제나 `null`** 이다.
   *
   * ⚠️ 2026-09-28 에 방이 사라지면서 이 번호를 **새로 부여하는 경로가 없어졌다.** 그 표는
   *    `(channel_id, week_key)` 축이라 붙일 방이 없으면 행이 생기지 않는다. 남아 있는 것은
   *    방이 있던 시절의 옛 행뿐이므로, 이 칸을 "지금 통하는 번호"로 읽으면 안 된다.
   * ⚠️ **`!보스 <시각> <번호>` 의 번호와 다른 값이다.** 그쪽은 `listBotParties` 가 그리는
   *    **그 사람 기준 순번**이다(`listBotParties` 머리말). 두 번호를 같은 것으로 다루면
   *    엉뚱한 파티에 런이 잡힌다.
   */
  readonly partyNo: number | null;
  /**
   * 파티 이름 — **답장 헤더가 실제로 쓰는 값**(발주 지시 2026-08-21).
   *
   * 번호(`partyNo`)는 위 주석대로 죽은 값이고, 살아 있던 시절에도 방+주차 안에서만
   * 유일해서 파티가 하나뿐인 방에서는 모든 줄이 `1파티` 로 똑같이 찍혔다 — 발주 지적이
   * 그것이다(*"1파티 1파티 이렇게 나오는데"*). 읽는 사람에게 파티를 알려 주는 것은 이름이다.
   */
  readonly partyName: string;
  /** `boss_difficulties.short_name` — `익세` · `하대` · `하카` · `노유`. */
  readonly shortName: string;
  /**
   * `party_runs.boss_difficulty_id` — **공유 그림의 보스 아이콘을 고르는 열쇠**(`bossIconSrc`).
   *
   * ★ 2026-12-28 에 더했다. `!일정` 이 `!숙제` 처럼 카드 그림으로 답하게 되면서 평문에는
   *   쓸 일이 없던 이 값이 필요해졌다(`RemainingBoss.bossDifficultyId` 를 더한 것과 같은 이유).
   *   RPC(`user_week_runs`)는 건드리지 않고 묶음 id 를 읽는 그 왕복에서 함께 받는다
   *   (`loadRunColumns` — OUT 컬럼을 늘리려면 함수를 지웠다 다시 만들어야 한다).
   * ⚠️ 못 읽으면 `null` 이다. 그림은 그 자리를 줄임말(`shortName`) 칩으로 떨어뜨린다 —
   *    아이콘이 없는 보스와 같은 길이다. 일정을 못 보여 주는 것보다 낫다.
   */
  readonly bossDifficultyId: string | null;
  /**
   * ★ **묶음** — `!일정` 이 끊는 축(2026-10-16, 2단계).
   *
   * 웹 시간표와 **같은 함수**(`groupConsecutiveRuns`)가 이 값으로 끊는다. 봇만 파티로
   * 끊으면 방에서 본 덩어리와 화면의 블록 수가 달라지고, 그게 `lib/domain/run-grouping.ts`
   * 가 존재하는 이유를 정면으로 깬다. `null` 은 묶음이 지워진 과거 런이며 그때만 파티로
   * 떨어진다.
   */
  readonly bundleId: string | null;
  /** 이 런에 데려가는 캐릭터. 지정도 파티 기본값도 없으면 `null`. */
  readonly characterName: string | null;
  /**
   * **내가** 이 런을 이미 잡았는가.
   *
   * `!일정` 은 이 값이 `true` 인 런을 **목록에서 뺀다**(발주 지시 2026-08-21:
   * *"클리어된것도 보여줄필욘 없지"*). §1.1.1 이 못박은 원칙과 같다 —
   * *"할 일 목록이지 트로피 진열장이 아니다."*
   *
   * ★ 그래도 `fetchMyRuns` 는 **거르지 않고 표시만 한다.** 전부 잡은 경우와 애초에 일정이
   *   없는 경우는 사용자에게 전혀 다른 사실이라, 답장 문구를 가르려면 그 둘을 구분할 수
   *   있어야 한다. 거르는 것은 부르는 쪽의 몫이다.
   * ⚠️ **실제로 이 일정에 붙은 켜진 클리어만** 참이다. 아래 `clearedElsewhere` 와 섞지 않는다.
   */
  readonly cleared: boolean;
  /**
   * **이 일정은 아직 안 돌았는데 데려가는 캐릭터가 그 보스를 이번 주기에 이미 깼다.**
   *
   * 일정은 살아 있고 파티는 그 사람을 기다린다. 그래서 "클리어했다" 가 아니다 — 그 캐릭터로는 이
   * 일정을 깰 수 없으니 **그 사람이 할 일이 남아 있다**(캐릭터를 바꾸거나 빠지기). 판정은 웹
   * 시간표의 `characterAlreadyCleared` 와 같은 함수다(`isRunClearedElsewhere`).
   */
  readonly clearedElsewhere: boolean;
}

/**
 * 파티 id → 이름. **RPC 를 건드리지 않고 이름을 얻는 방법**이다.
 *
 * `user_week_runs` 는 이름을 돌려주지 않는데, OUT 컬럼을 늘리려면 함수를 지웠다 다시
 * 만들어야 하고(Postgres 는 `create or replace` 로 OUT 을 못 바꾼다) 그 사이 봇이 부르면
 * 죽는다. 파티 수는 한 자릿수라 왕복 하나가 훨씬 싸다.
 */
/**
 * 런 id → 묶음 id · 보스 id. **RPC 를 건드리지 않고 두 칸을 얻는 방법**이다.
 *
 * `user_week_runs` 는 `bundle_id` 도 `boss_difficulty_id` 도 돌려주지 않는데, OUT 컬럼을
 * 늘리려면 함수를 지웠다 다시 만들어야 하고(Postgres 는 `create or replace` 로 OUT 을 못
 * 바꾼다) 그 사이 봇이 부르면 죽는다 — `loadPartyNames` 가 이름에 대해 이미 같은 판단을 한
 * 자리이고, 여기서도 같은 값을 치른다(한 주 런은 많아도 수십 건이라 왕복 하나가 훨씬 싸다).
 *
 * ★ 이름이 `loadRunBundleIds` 였다(2026-10-16). 2026-12-28 에 공유 그림의 아이콘 열쇠
 *   (`boss_difficulty_id`)를 **같은 왕복**에 얹으면서 이름이 뜻과 어긋나 바꿨다 — 같은 행을
 *   두 번 읽는 왕복을 하나 더 만들 이유가 없다.
 * ★ 못 읽으면 **빈 지도**를 돌려준다. 그러면 전부 `null` 이 되어 묶기가 파티로 떨어지고
 *   (2026-10-16 **이전과 똑같은 동작**) 그림은 아이콘 대신 줄임말을 그린다 — 일정을 못
 *   보여 주는 것보다 낫다.
 */
interface RunColumns {
  readonly bundleId: string | null;
  readonly bossDifficultyId: string;
}

async function loadRunColumns(
  db: AdminDb,
  runIds: readonly string[],
): Promise<ReadonlyMap<string, RunColumns>> {
  if (runIds.length === 0) return new Map();
  const result = await db
    .from("party_runs")
    .select("id,bundle_id,boss_difficulty_id")
    .in("id", [...runIds]);
  if (result.error !== null) {
    console.warn(`[bot] 런 묶음·보스 조회 실패: ${result.error.message}`);
    return new Map();
  }
  return new Map(
    (result.data ?? []).map((row) => [
      row.id,
      { bundleId: row.bundle_id, bossDifficultyId: row.boss_difficulty_id },
    ]),
  );
}

async function loadPartyNames(
  db: AdminDb,
  partyIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (partyIds.length === 0) return new Map();
  const result = await db.from("parties").select("id,name").in("id", [...partyIds]);
  if (result.error !== null) {
    console.warn(`[bot] 파티 이름 조회 실패: ${result.error.message}`);
    return new Map();
  }
  return new Map((result.data ?? []).map((row) => [row.id, row.name]));
}

export interface FetchMyRunsOptions {
  /**
   * 일정 조회(RPC) 자체가 실패하면 **던진다.** 기본은 `false` — 빈 목록으로 접는다.
   *
   * ★ 둘로 가른 이유는 받는 쪽이 할 수 있는 일이 달라서다. 봇은 2026-08 부터 빈 목록으로 접어
   *   왔고(그 동작은 이번에 바꾸지 않는다), 공유 착지 화면·그림은 빈 목록을 받으면
   *   *"잡힌 일정이 없어요"* 라고 **틀린 말을 자신 있게** 한다. 그쪽은 던짐을 받아 오류 상태
   *   (`/s/<토큰>`)나 500(`card.png`)으로 말한다.
   * ⚠️ 곁가지 조회(파티 이름 · 묶음/보스 · 클리어)는 어느 쪽이든 **접는다** — 그것들이 빠져도
   *    일정 자체는 맞게 보인다(각 함수 머리말의 폴백).
   */
  readonly throwOnError?: boolean;
}

/**
 * 내 런을 **확정된 범위**(`RunRange`) 안에서 읽는다.
 *
 * ★ 2026-12-28 에 `(scope, now)` 대신 `range` 를 받게 됐다. 상대 범위를 여기서 해석하면
 *   봇 답장과 공유 그림이 **서로 다른 시각에** 해석해 결과가 갈린다(`RunRange` 머리말).
 *   봇은 `resolveRunRange(scope, now)` 로 한 번 고정해 넘기고, 그림·착지 화면은 토큰에서
 *   복원한 같은 값을 넘긴다.
 */
export async function fetchMyRuns(
  db: AdminDb,
  userId: string,
  range: RunRange,
  options: FetchMyRunsOptions = {},
): Promise<readonly MyRun[]> {
  /*
    주차 키는 범위가 이미 갖고 있다(`resolveRunRange` 가 `weekAnchor` 로 낸 값). 주차 경계
    자체(목 00:00)는 `getWeekKey` 가 안다 — 여기서 다시 계산하지 않는다.
  */
  const result = await db.rpc("user_week_runs", {
    p_user_id: userId,
    p_week_key: runRangeWeekKey(range),
  });
  if (result.error !== null) {
    if (options.throwOnError === true) {
      throw new Error(`[bot] 내 일정 조회 실패: ${result.error.message}`);
    }
    console.warn(`[bot] 내 일정 조회 실패: ${result.error.message}`);
    return [];
  }
  const rows = result.data ?? [];

  const runIds = [...new Set(rows.map((row) => row.run_id))];
  const [nameById, columnsByRun, clearedRunIds, clearedElsewhere] = await Promise.all([
    loadPartyNames(db, [...new Set(rows.map((row) => row.party_id))]),
    loadRunColumns(db, runIds),
    /*
      내가 잡은 런. `run_id` 는 넥슨 동기화가 붙여 준다(R5-G) — 여기서 새로 판정하지 않고
      **이미 붙어 있는 것을 읽기만** 한다. 판정이 두 벌이 되면 웹 시간표와 봇이 서로 다른
      말을 한다.
    */
    (async (): Promise<ReadonlySet<string>> => {
      if (runIds.length === 0) return new Set();
      const result = await db
        .from("boss_clears")
        .select("run_id")
        .eq("user_id", userId)
        // 사람이 해제한 행은 클리어가 아니다. 웹 시간표의 표시와 같은 기준이다.
        .eq("effective_cleared", true)
        .in("run_id", runIds);
      if (result.error !== null) {
        console.warn(`[bot] 클리어 조회 실패: ${result.error.message}`);
        // 못 읽으면 **아무것도 숨기지 않는다.** 있는 일정을 지우는 것보다 안전하다.
        return new Set();
      }
      return new Set(
        (result.data ?? []).flatMap((row) => (row.run_id === null ? [] : [row.run_id])),
      );
    })(),
    /*
      ★ 데려가는 캐릭터가 이번 주기에 그 보스를 **먼저** 깼으면 그 일정에는 클리어가 붙지 않는다.
        웹 시간표의 `characterAlreadyCleared` 와 **같은 함수**다(`server/run-cycle-clears.ts`).
      ⚠️ 클리어로 말하지 않으려고 **칸을 따로** 돌려준다(`MyRun.clearedElsewhere`).
      ⚠️ 못 읽으면 위와 같은 기조로 아무것도 숨기지 않는다.
    */
    loadRunIdsClearedElsewhere(db, userId, runIds).catch(
      (): ReadonlySet<string> => new Set(),
    ),
  ]);

  return rows
    .map((row) => ({
      runId: row.run_id,
      partyId: row.party_id,
      scheduledAt: row.scheduled_at === null ? null : new Date(row.scheduled_at),
      durationMinutes: row.duration_minutes,
      partyNo: row.party_no,
      // 이름을 못 읽으면 번호로 떨어진다 — 헤더가 비는 것보다 낫다.
      partyName:
        nameById.get(row.party_id) ??
        (row.party_no === null ? "" : `${String(row.party_no)}파티`),
      shortName: row.short_name,
      // 못 읽었으면 `null` → 그림이 아이콘 대신 줄임말 칩을 그린다(`MyRun.bossDifficultyId`).
      bossDifficultyId: columnsByRun.get(row.run_id)?.bossDifficultyId ?? null,
      // 못 읽었으면 `null` → 묶기가 파티로 떨어진다(= 적용 전 동작).
      bundleId: columnsByRun.get(row.run_id)?.bundleId ?? null,
      characterName: row.character_name,
      cleared: clearedRunIds.has(row.run_id),
      clearedElsewhere: clearedElsewhere.has(row.run_id),
    }))
    .filter((run) => matchesRange(run.scheduledAt, range));
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * `!일정` 의 세 갈래 — **목록 기준의 유일한 소유자** (2026-12-28)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * - `remaining` — **남은 일정.** 내가 안 잡았고(`!cleared`) 데려가는 캐릭터도 이번 주기에 그
 *   보스를 안 깼다(`!clearedElsewhere`). 목록·그림이 그리는 것은 이것뿐이다.
 * - `cleared` — **클리어한 일정.** 이 일정에 붙은 켜진 클리어가 있다. 목록에서 빼고 개수로만
 *   말한다(발주 지시 2026-08-21: *"클리어된것도 보여줄필욘 없지"*).
 * - `alreadyCleared` — **이미 깬 캐릭터로 잡힌 일정.** 일정은 살아 있고 파티는 그 사람을
 *   기다리는데 그 캐릭터로는 깰 수 없다. "남은 일정"도 "클리어"도 아니라 따로 경고한다.
 *
 * ★ 이 판정이 **한 함수**인 이유: 2026-12-28 부터 같은 목록을 그리는 자리가 셋이 됐다 —
 *   봇 평문(`commands.ts` `handleSchedule`, 링크를 보낼지도 이것으로 정한다), 공유 그림
 *   (`card.png`), 착지 화면(`/s/<토큰>`). 셋이 각자 `filter` 를 적으면 봇은 "남은 일정이 있다"며
 *   링크를 보냈는데 그림은 "남은 일정 없음"을 그리는 날이 온다.
 * ⚠️ 순서는 입력 그대로다(RPC 가 `scheduled_at` 오름차순으로 준다). 묶기(`groupConsecutiveRuns`)가 그
 *    순서를 전제하므로 여기서 다시 정렬하지 않는다.
 */
export interface MyRunPartition {
  readonly remaining: readonly MyRun[];
  readonly cleared: readonly MyRun[];
  readonly alreadyCleared: readonly MyRun[];
}

export function partitionMyRuns(runs: readonly MyRun[]): MyRunPartition {
  return {
    remaining: runs.filter((run) => !run.cleared && !run.clearedElsewhere),
    cleared: runs.filter((run) => run.cleared),
    alreadyCleared: runs.filter((run) => !run.cleared && run.clearedElsewhere),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 연속한 런 묶기 — 규칙은 lib/domain/run-grouping.ts 가 소유한다
// ─────────────────────────────────────────────────────────────────────────────

/*
 * ★ `RunGroup` 과 `groupRuns` 는 **`lib/domain/run-grouping.ts` 로 옮겼었다**
 *   (2026-08-19 — 대시보드의 '가장 가까운 일정' 카드가 같은 모양을 그려야 하는데,
 *   클라이언트 컴포넌트는 이 모듈을 import 할 수 없다. `AdminDb` 를 끌고 오기 때문이다).
 *   `groupRuns` 자체는 호출처가 없어져 2026-12-28 에 그 파일에서도 지웠다.
 * ★ **여기서 다시 내보내던 줄은 2026-12-28 에 지웠다.** 유일한 소비자였던 `!일정` 평문 묶음
 *   목록이 공유 그림 링크로 바뀌었다(`commands.ts` `handleSchedule` 머리말). 묶음 경계는 이제
 *   `share/server/schedule-card-view.ts` 가 `groupConsecutiveRuns` 로 직접 긋는다 — 같은 파일의
 *   같은 규칙이므로 웹 시간표 · 그림 · 착지 화면의 묶음 수가 갈라지지 않는다.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 결정석 수익
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `!결정석` 이 읽는 것.
 *
 * ★ **화면과 같은 조립기를 쓴다**(2026-08-20). 예전에는 `fetchWeeklyIncome()` 만 불러
 *   주간·월간이 합쳐진 총액 하나뿐이었고, 그래서 대시보드 카드는 주간/월간을 갈라 놓았는데
 *   봇만 합쳐 말하는 상태였다. 발주 지시로 봇도 둘로 가르게 되면서 **최대치**까지 필요해졌고,
 *   그 값들은 카드가 이미 갖고 있다. 봇이 자기 식으로 더하면 두 화면이 다른 숫자를 말하기
 *   시작한다 — 이 저장소가 이미 두 번 고친 사고다(§2.2 전제).
 */
export async function fetchCrystalSummary(userId: string, now: Date) {
  return fetchCrystalIncomeSummary(userId, getWeekKey(now));
}

/**
 * **박수 카드의 요약 줄**(`주간 N건 · X억` · `월간 N건 · X억`)이 읽는 한 칸 — 2026-12-28.
 *
 * ★ **왜 `fetchCrystalSummary` 를 부르지 않나.** 박수가 쓰는 것은 그 요약의 `weekly` 또는 `monthly`
 *   한 칸(건수 · 금액)뿐인데, 전체 요약은 체크리스트 · 캐릭터별 12칸 · 최대치까지 다섯 조회를 돌리고
 *   그중 체크리스트가 데워진 상태에서도 1.25초를 쓴다(로컬 실측, 전체 1.4~2.4초). 그 시간이 카톡
 *   미리보기의 헤더 대기(약 4~5초) 안에서 `card.png` 를 늦췄다. 여기서는 **그 칸이 나오는 조회
 *   하나만** 돌린다 — 주간은 `fetchWeeklyIncome`(0.2~0.6초), 월간은 `fetchMonthlyCrystalIncome`
 *   (0.1초).
 * ★ **숫자는 `!결정석` · 웹 카드와 같다**(아래 ⚠️ 한 갈래만 예외). 같은 조회 · 같은 인자(`getWeekKey(now)` ·
 *   `monthKeyOfWeek(그 주)`)이고, 행 → 칸 매핑도 카드 조립(`buildCrystalIncomeSummary`)과 **같은
 *   함수**(`weeklyCycleTally` · `monthlyCycleTally`)다.
 * ⚠️ 하나 다른 것: 전체 요약은 "이번 주 수익 행도 없고 계획 최대치도 없으면" 요약 자체를 `null` 로
 *    접는다(카드의 빈 상태). 주간은 그때 칸이 어차피 0 건이라 박수 줄이 똑같이 사라지지만, 월간은
 *    "계획이 하나도 없는데 이번 달 검마를 이미 잡았고 이번 주 수익은 아직 없는" 경우에 여기서는
 *    `월간 1건 · …` 이 나가고 `!결정석` 은 `아직 이번 주 기록이 없어요` 라고 한다. 박수가 말하는
 *    것은 이번 **달**의 사실이라 맞는 쪽은 이쪽이고, 계획이 0 개인 사람에게만 생기는 갈래다.
 * ⚠️ 실패는 **던진다** — 부르는 쪽(`/s/<토큰>` · `card.png`)이 `null` 로 받아 요약 줄 없이 박수만
 *    그린다(예전 `fetchCrystalSummary` 와 같은 규칙).
 */
export async function fetchClapTally(
  userId: string,
  scope: "weekly" | "monthly",
  now: Date,
): Promise<CrystalCycleTally> {
  const weekKey = getWeekKey(now);
  if (scope === "monthly") {
    return monthlyCycleTally(
      await fetchMonthlyCrystalIncome(userId, monthKeyOfWeek(weekKey)),
    );
  }
  return weeklyCycleTally(await fetchWeeklyIncome(userId, weekKey));
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 아직 안 잡은 보스 — **값이 큰 순서로**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-08-25): *"더저 - 140억치나 남았는데 순서대로 정리좀. !결정석에 합계
 * 빼고 남은거 상위 3개 보여줘"*
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 왜 합계보다 이게 쓸모 있나
 * ─────────────────────────────────────────────────────────────────────────────
 * 합계는 **이미 끝난 일**이고, 방에서 `!결정석` 을 치는 사람이 알고 싶은 것은
 * **아직 할 일**이다. "140억치나 남았다"는 그 자체로 행동을 부르지만 "428억 벌었다"는
 * 부르지 않는다. 그래서 합계 줄을 빼고 그 자리를 이 목록이 받는다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 값은 **코드 상수**에서 온다 — DB 를 다시 묻지 않는다
 * ─────────────────────────────────────────────────────────────────────────────
 * 보스 시세는 게임 패치로만 바뀌는 고정값이라 이미 생성 상수다(§2.4). 그래서 계획 행만
 * 한 번 읽고 금액은 `getBossEntryMap` + `crystalShareMeso` 로 **메모리에서** 낸다 —
 * 봇 응답 하나에 왕복을 두 번 쓰지 않는다.
 *
 * ★ 개인 수령액(`floor(솔로가 / 인원)`)으로 센다. 솔로가를 그대로 쓰면 3인 파티에서
 *   3배 부풀고, 그 숫자를 보고 "이만큼 남았네"라고 판단하게 된다(§1 · D3).
 * ★ 가격 미확인(`null`)은 **0 으로 더하지 않고 세지도 않는다**(§1.3 D4). 목록에서 빠질
 *   뿐이고, 그 사실은 `!결정석` 이 따로 말한다.
 * ★ **주간 + 시즌**을 본다. 둘 다 주간마다 초기화되므로 "이번 주에 뭘 더 돌까"의 답에
 *   함께 들어간다(2026-08-26 시즌 주기 분리). 월간은 뺀다 — 발주 지시 2026-08-25:
 *   *"월간은 빼"*.
 *   월간을 넣었더니 상위 3개가 익스트림 검은 마법사(87억 4천)로 캐릭터마다 한 줄씩
 *   차지해 **목록이 통째로 같은 보스**가 됐다. 그 보스는 한 달에 한 번이라 "이번 주에
 *   뭘 더 돌까"라는 질문의 답이 아니고, 87억이 세 줄을 먹는 바람에 정작 이번 주에 갈
 *   보스가 하나도 안 보였다. 목록이 답하는 질문은 **이번 주**의 것이다.
 *   ⚠️ 합계 줄(`남은 N건 · 금액`)도 같은 범위여야 한다 — 목록은 주간인데 합계만 월간을
 *      품으면 "3개 합쳐도 총액이 안 맞네"가 된다.
 *   일간은 원래부터 추적 범위 밖이다(2026-08-18 발주자 결정).
 * ★ **추적 중이고 넥슨 목록에 아직 있는 캐릭터만** 담는다(2026-09-22). 뷰에 그 두 컬럼이
 *   없어서 `characters` 를 임베드해 거른다 — 근거는 `fetchRemainingBosses` 본문의 주석.
 */
export interface RemainingBoss {
  readonly characterName: string;
  /**
   * `boss_difficulties.id` — **아이콘을 고르는 열쇠**다(`bossIconSrc`).
   *
   * ★ 2026-10-07 에 더했다. `!숙제` 가 카톡 미리보기 그림(`/s/<토큰>`)을 내보내게 되면서
   *   평문에는 쓸 일이 없던 이 값이 필요해졌다. 담는 자리를 여기로 둔 이유는 **목록의
   *   정렬·범위·가격 규칙이 이미 이 함수의 것**이라서다 — 그림을 만드는 쪽이 보스 id 를
   *   따로 조회하면 같은 목록을 두 번 만들게 되고, 두 목록은 언젠가 갈라진다.
   */
  readonly bossDifficultyId: string;
  /** 좁은 자리용 줄임말(`하카`). 카톡 평문에서 정식 이름은 너무 길다. */
  readonly shortName: string;
  /** `하드 카링` — 넓은 자리(웹 공유 화면)의 `title` 과 읽어 주기용. */
  readonly koreanName: string;
  /** §4 — 난이도는 **색**으로 인코딩한다. 아이콘 테두리가 이 값을 쓴다. */
  readonly difficulty: BossDifficultyTier;
  readonly shareMeso: number;
  /**
   * 그 `shareMeso` 를 **몇으로 나눈 값인지**. `v_character_boss_plan_status.default_party_size`.
   *
   * ★ 2026-10-08 에 더했다(`bossDifficultyId` 를 더한 것과 같은 방식·같은 이유 — 목록의
   *   정렬·범위·가격 규칙이 이미 이 함수의 것이라, 보는 쪽이 인원수를 따로 조회하면 같은
   *   목록을 두 번 만들게 되고 두 목록은 언젠가 갈라진다). 발주 지시 *"호버 하면 몇인인지
   *   각 얼마인지 상세정보 뜨게도 해줘"* — 공유 착지 화면(`/s/<토큰>`)이 쓴다.
   * ⚠️ **`null` 은 여기서 이미 1 로 접힌다.** 아래 `crystalShareMeso(..., row.default_party_size
   *    ?? 1)` 과 **같은 식**을 써서 담으므로, 화면이 적는 인원수는 금액을 실제로 나눈 그
   *    수와 반드시 같다. 보는 쪽에서 다시 `?? 1` 을 하게 두면 계산과 표시가 갈라질 자리가
   *    하나 더 생긴다 — 그래서 접는 일을 **여기 한 곳**에서 끝낸다.
   */
  readonly defaultPartySize: number;
  /** `weekly` 또는 `season`. 화면이 둘을 갈라 말할 수 있게 실어 보낸다. */
  readonly cycle: BossCycle;
  /**
   * 이 캐릭터가 이 보스를 한 판 도는 **어림 분**(이 줄의 인원 `defaultPartySize` 로 친 시간)
   * — `characterBossMinutes`(캐릭터 값 >
   * 캐릭터 세기 k 로 보정한 배율 추정 > 본캐 기본값). 2026-10-21 에 더했다(*"!숙제에도 대략적으로 보게 해주고 남은 시간"*).
   * 금액과 같은 이유로 여기서 싣는다 — 보는 쪽이 따로 조회하면 목록이 두 벌이 된다.
   */
  readonly durationMinutes: number;
}

export interface RemainingSummary {
  /** 값이 큰 순서. 호출자가 자르기 전의 **전부**다. */
  readonly items: readonly RemainingBoss[];
  /** 남은 것 전체의 합(가격 미확인 제외). 목록을 잘라도 이 값은 전부를 말한다. */
  readonly totalMeso: number;
  /** 가격을 몰라 합계에 못 넣은 건수. */
  readonly unknownCount: number;
  /**
   * `items` 전부의 `durationMinutes` 합 — **`items` 와 같은 모집단**이다(가격 미확인 제외).
   * 그래야 `95건 · 515억 · 약 31시간` 의 세 값이 같은 95건을 말한다
   * (`countsTowardRemainingTime` 머리말).
   */
  readonly totalMinutes: number;
}

/**
 * 어느 주기를 담는가.
 *
 * · `"weekly"`(기본) — 주간 + **시즌**. 둘 다 목요일에 초기화되므로 "이번 주에 뭘 더
 *   돌까"의 답이 같은 자리에 온다.
 * · `"monthly"` — 월간만. 실질적으로 검은 마법사다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 왜 섞지 않고 **가르는가** (2026-09-02 발주 지시)
 * ─────────────────────────────────────────────────────────────────────────────
 * *"!숙제 이거 검마 월간 제외해서 !검마 이걸로 전부 이동. !숙제는 주간만"*
 *
 * 같은 날 오전에는 한 목록에 섞었다(*"월간도 보여주게"*). 실제로 그렇게 내보내니
 * **87억짜리 익검이 상위 다섯 줄을 통째로 차지했다** — 15줄 중 3분의 1이 한 보스이고,
 * 그 보스는 이번 주에 안 해도 사라지지 않는다. 2026-08-25 에 `!결정석` 상위 3개에서
 * 월간을 뺐던 이유가 15줄에서도 그대로 재현된 것이다.
 *
 * 초기화 시계가 다른 것을 한 목록에 두면 **정렬 기준(금액)이 두 종류의 급함을 섞는다.**
 * 주간은 "이번 주 안에", 월간은 "이번 달 안에"이고, 금액만으로 줄을 세우면 언제나
 * 월간이 이긴다. 그래서 명령을 가른다 — `!숙제`(주간) · `!검마`(월간).
 */
export type RemainingBossScope = "weekly" | "monthly";

export interface RemainingBossOptions {
  /** 기본은 `"weekly"`(주간 + 시즌). 일간은 어느 쪽에도 들어오지 않는다. */
  readonly scope?: RemainingBossScope;
  /**
   * **한 캐릭터만** 본다 — `!숙제 <닉네임>` · `!검마 <닉네임>` 이 쓴다(2026-09-04).
   *
   * ★ 거르는 자리는 **여기**다. 부르는 쪽이 결과 배열을 이름으로 걸러도 같은 답이 나오지만,
   *   그러면 "누구 것을 볼 수 있는가"가 두 곳으로 흩어진다. 뷰가 이미 `character_id` 를
   *   갖고 있으니 조건 한 줄이 더 싸고, 정렬·범위·가격 규칙은 아래 본문 하나가 계속 소유한다.
   * ⚠️ 반드시 `resolveMyCharacter()` 가 돌려준 id 여야 한다. 방에서 받은 문자열을 그대로
   *   넣지 말 것 — `user_id` 조건이 남의 캐릭터를 막아 주긴 하지만, 막는 이유는 한 곳에 둔다.
   */
  readonly characterId?: string;
}

export async function fetchRemainingBosses(
  db: AdminDb,
  userId: string,
  options: RemainingBossOptions = {},
): Promise<RemainingSummary> {
  /*
    ★ **유령 캐릭터를 질의에서 뺀다** — 추적 해제(`is_tracked = false`)되거나 넥슨 목록에서
      사라진(`missing_since is not null`) 캐릭터의 계획 행이다.
      발주 신고(2026-09-22): *"더줘마 빼버렸는데 계속 나오네."*
      뷰(`v_character_boss_plan_status`)에는 그 두 컬럼이 **아예 없어서** `user_id` ·
      `is_active` · `is_cleared` 만으로 읽으면 유령의 계획 행이 그대로 들어온다. 웹
      체크리스트(`fetchWeeklyChecklist`)는 같은 뷰를 읽고도 멀쩡했던 이유는 **카드를 추적
      명단으로 먼저 만들고** 계획 행을 그 명단에 붙이기만 하기 때문이다. 명단 없이 행을
      그대로 나열하는 봇만 갈라졌다.

    ⚠️ **2026-09-04 의 전제가 깨졌다 — 지우지 않고 남겨 둔다.** 아래 `resolveMyCharacter`
      머리말이 근거로 적은 "계획 행은 동기화가 붙이는 것이라 비추적 캐릭터에는 아예 없다
      (실측 2026-09-04: 남은 297행 중 비추적 소유 0행)"가 그것이고, 그 문장 때문에
      2026-09-14 의 `missing_since` 훑기(커밋 4410824, 열다섯 곳)가 이 자리를 건너뛰었다.
      0행이었던 것은 사실이지만 영구적이지 않다 — **계획이 붙은 뒤에 추적을 해제할 수
      있고**, 그러면 행은 그대로 남는다. 실측 2026-09-22 로 비추적·사라짐 소유 **22행**
      (같은 계정 전체 64행 → 42행, 주간+시즌 58건 → 38건).

    ★ 조건은 **공통 질의**에 붙인다. `options.characterId` 경로(`!숙제 <닉네임>`)는
      `resolveMyCharacter()` 가 이미 추적·사라짐을 걸러 주지만, "누구 것을 볼 수 있는가"가
      두 곳으로 흩어지면 한쪽만 고치는 사고가 그대로 재발한다.
    ★ 왕복은 그대로 **한 번**이다. 캐릭터 id 를 먼저 읽고 `.in()` 에 넣는 2단 질의로 바꾸면
      봇 응답 하나에 왕복이 둘이 된다.
  */
  /*
    ★ **캐릭터별 소요 시간도 같은 왕복에 싣는다**(2026-10-21). 뷰에는 `duration_minutes`
      가 없고(`boss-plan-repo.readPlanExtrasByPlanId` 머리말 — 뷰를 다시 만들면 권한이
      초기화되는 큰 마이그레이션이다), 뷰에서 `character_boss_plans` 로 가는 FK 도 없다.
      그래서 이미 붙어 있는 `characters` 임베드 **안에서** 그 캐릭터의 계획 행을 한 번 더
      임베드하고, 사람이 값을 넣은 행만(`duration_minutes is not null`) 받는다 — 응답이
      작게 유지되고 보스마다 왕복하지 않는다. 값이 없는 보스는 배율 추정(k 보정)을 따른다.
  */
  const query = db
    .from("v_character_boss_plan_status")
    .select(
      "character_id,character_name,boss_difficulty_id,cycle,default_party_size,is_cleared,is_active,characters!inner(is_tracked,missing_since,character_boss_plans(boss_difficulty_id,duration_minutes,default_party_size))",
    )
    .eq("user_id", userId)
    .eq("is_active", true)
    .eq("is_cleared", false)
    .eq("characters.is_tracked", true)
    .is("characters.missing_since", null)
    .not("characters.character_boss_plans.duration_minutes", "is", null);

  const allRows = unwrap(
    await (options.characterId === undefined
      ? query
      : query.eq("character_id", options.characterId)),
    "남은 보스 조회",
  );

  /*
    ★ **보스 단위 한 줄**(R4, 2026-10-26). 같은 보스를 노멀·하드 둘 다 켜 둔 캐릭터는 한 주에
      그중 하나만 들어간다 — 둘 다 "남은 보스"로 세면 남은 금액·시간이 그 보스만큼 부푼다.
      웹 체크리스트(`collapseToOnePlanPerBoss`)와 같이 **높은 난이도 하나**만 남긴다.
      (이미 하나가 끝났으면 나머지는 뷰가 형제로 끝남 = `is_cleared` 로 이미 뺐다.)
  */
  const { getBossSortOrder } = await import("@/lib/boss-master");
  const keepByBoss = new Map<string, (typeof allRows)[number]>();
  for (const row of allRows) {
    if (row.boss_difficulty_id === null) continue;
    const key = `${String(row.character_id)}:${sameBossClearKey(row.boss_difficulty_id) ?? row.boss_difficulty_id}`;
    const current = keepByBoss.get(key);
    if (
      current === undefined ||
      current.boss_difficulty_id === null ||
      getBossSortOrder(row.boss_difficulty_id) > getBossSortOrder(current.boss_difficulty_id)
    ) {
      keepByBoss.set(key, row);
    }
  }
  const kept = new Set(keepByBoss.values());
  const rows = allRows.filter((row) => kept.has(row));

  const { getBossEntryMap } = await import("@/lib/boss-master");
  const entries = getBossEntryMap(
    rows.flatMap((row) =>
      row.boss_difficulty_id === null ? [] : [row.boss_difficulty_id],
    ),
  );

  const items: RemainingBoss[] = [];
  let totalMeso = 0;
  let unknownCount = 0;
  let totalMinutes = 0;

  for (const row of rows) {
    if (row.boss_difficulty_id === null) continue;
    const entry = entries.get(row.boss_difficulty_id);
    if (entry === undefined) continue;
    /*
      부르는 쪽이 고른 주기만 담는다(`RemainingBossScope` 머리말).
      일간은 추적 범위 밖이라 어느 쪽에도 들어오지 않는다(2026-08-18 발주자 결정).
      ⚠️ 시즌이 별도 주기가 된 2026-08-26 에 `=== "weekly"` 하나였다면 메이린이 주간
         목록에서 **조용히 사라졌을** 것이다 — 초기화가 주간이라 거기 있어야 한다.
    */
    const inScope =
      (options.scope ?? "weekly") === "monthly"
        ? entry.cycle === "monthly"
        : /* `/boss-plans` 의 남은 시간과 같은 판정(`countsTowardRemainingTime`). */
          isWeeklyTimeCycle(entry.cycle);
    if (!inScope) continue;

    /* ⚠️ 접는 식은 **한 번만 적는다.** 나누는 수와 적어 보내는 수가 같은 변수여야 한다. */
    const partySize = row.default_party_size ?? 1;
    const share = crystalShareMeso(entry.crystalPriceMeso, partySize);
    if (share === null) {
      unknownCount += 1;
      continue;
    }

    const bossId = row.boss_difficulty_id;
    /*
      ★ 그 캐릭터의 **모든** 사람 값을 넘긴다 — 한 보스 값만 넘기면 캐릭터 세기 k 를 읽을
        수 없다(`boss-duration-estimate` 머리말 3절). 임베드가 이미 그 캐릭터의 null 아닌
        행 전부를 싣고 온다(`/boss-plans` · 서버 `loadCharacterBossMinutes` 와 같은 모집단).
    */
    const characterMinutes: Record<string, CharacterBossDuration> = {};
    for (const plan of row.characters.character_boss_plans) {
      if (plan.duration_minutes !== null) {
        // 그 분은 그 줄의 인원으로 친 시간이다(estimate 머리말 3절) — 인원을 함께 싣는다.
        characterMinutes[plan.boss_difficulty_id] = {
          minutes: plan.duration_minutes,
          partySize: normalizePartySize(plan.default_party_size),
        };
      }
    }
    // 이 줄의 인원(`partySize`, 결정석을 나눈 그 수)으로 친 시간이다.
    const durationMinutes = characterBossMinutes(bossId, characterMinutes, partySize);

    items.push({
      characterName: row.character_name ?? "?",
      bossDifficultyId: bossId,
      shortName: entry.shortName,
      koreanName: entry.koreanName,
      difficulty: entry.difficulty,
      shareMeso: share,
      defaultPartySize: partySize,
      cycle: entry.cycle,
      durationMinutes,
    });
    totalMeso += share;
    totalMinutes += durationMinutes;
  }

  /*
    값이 같으면 **캐릭터 이름**으로 가른다. 정렬이 흔들리면 같은 명령을 두 번 쳤을 때
    순서가 달라 보이고, 그건 "숫자가 바뀌었나?" 라는 헛의심을 부른다.
  */
  items.sort(
    (a, b) =>
      b.shareMeso - a.shareMeso ||
      a.characterName.localeCompare(b.characterName, "ko") ||
      a.shortName.localeCompare(b.shortName, "ko"),
  );

  return { items, totalMeso, unknownCount, totalMinutes };
}

// ─────────────────────────────────────────────────────────────────────────────
// 한 캐릭터짜리 조회 — `!숙제 <닉네임>` · `!검마 <닉네임>` 이 읽는다 (2026-09-04)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 방에서 받은 닉네임 → **내 캐릭터**.
 *
 * ★ **범위는 발신자 본인 캐릭터뿐이다.** `user_id` 를 걸어 읽으므로 남의 닉네임은 애초에
 *   후보에 오르지 않는다. 남을 조회하는 경로는 만들지 않는다 — 프라이버시 판정이 필요한
 *   별건이고, 여기서 슬쩍 열면 그 판정이 아무 데서도 이뤄지지 않은 채 열린 것이 된다.
 * ★ **고를 수 있는 것은 추적 캐릭터뿐이다.** 계획 행(`character_boss_plans`)은 동기화가
 *   붙이는 것이라 추적하지 않는 캐릭터에는 아예 없고(실측 2026-09-04: 남은 297행 중
 *   비추적 소유 0행), 최대치 뷰도 `characters.is_tracked` 로 조인한다. 추적을 안 건 채로
 *   골라 주면 "찾았는데 남은 것도 최대도 0" 이라는 설명 못 할 화면이 나온다.
 *   ⚠️ **괄호 안의 전제는 2026-09-22 에 깨졌다**(문장은 왜 틀렸는지 알 수 있게 남겨 둔다).
 *      0행이었던 것은 맞지만 영구적이지 않다 — 동기화가 계획 행을 붙인 **뒤에 추적을
 *      해제하면** 행은 그대로 남는다. 실측 2026-09-22: 비추적·사라짐 소유 **22행**.
 *      그래서 `fetchRemainingBosses` 는 뷰에 없는 `is_tracked` · `missing_since` 를
 *      `characters` 임베드로 직접 걸러야 했다. 이 함수 자체는 영향이 없다 — 여기서 고르는
 *      길은 아래 `reason` 표대로 비추적·사라짐을 이미 각각 다른 답으로 가른다.
 * ★ **그래도 비추적 캐릭터를 함께 읽는다**(2026-09-07). 추적으로 거른 채 조회하면
 *   *실존하지만 추적 안 함*과 *그런 캐릭터 없음*이 구분되지 않아 한 문장으로 접힌다.
 *   어떤 사용자는 캐릭터 304개 중 9개만 추적하므로 **비추적 쪽이 훨씬 흔하고**, 그때
 *   할 일은 오타 고치기가 아니라 **웹에서 추적에 추가하기**다. 한 번 더 읽는 비용은
 *   같은 표의 같은 인덱스라 사실상 없다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 못 찾았을 때 **원인 셋을 접지 않는다** (CLAUDE.md §2.1.2)
 * ─────────────────────────────────────────────────────────────────────────────
 * §2.1.2 가 못박은 규칙 그대로다 — *"어느 원인인지와 무엇을 하면 되는지를 말하라"*.
 * 셋은 사용자가 **할 일이 서로 다르다.**
 *
 * | `reason` | 무슨 일이 있었나 | 사용자가 할 일 |
 * |---|---|---|
 * | `ambiguous` | 앞글자에 **여럿이 걸렸다**(`더` → 더저·더줘마) | 더 길게 친다 |
 * | `untracked` | 실존하지만 **추적 목록 밖** | 웹에서 추적에 추가한다 |
 * | `missing`   | 추적 중이지만 **넥슨 목록에서 사라졌다**(리프·삭제) | 웹에서 추적을 해제한다 |
 * | `unknown`   | 정말로 그런 캐릭터가 없다 | 이름을 다시 본다 |
 *
 * `ambiguous` 를 "못 찾았어요"로 답하면 사용자는 **오타로 읽고 같은 것을 다시 친다** —
 * 우리는 찾았는데 말을 안 한 것이라 최악의 문장이다.
 */
export interface CharacterLookupHit {
  readonly found: true;
  readonly characterId: string;
  readonly characterName: string;
}

/** 못 찾은 이유. 문구와 `tag` 를 이 값으로 가른다. */
export type CharacterLookupMissReason =
  | "ambiguous"
  | "untracked"
  | "missing"
  | "unknown";

export interface CharacterLookupMiss {
  readonly found: false;
  readonly reason: CharacterLookupMissReason;
  /**
   * `reason` 이 이 배열의 뜻을 정한다 — 호출부가 후보와 예시를 헷갈리지 않게.
   *
   * · `ambiguous` → **실제로 걸린 후보들**(전부. 길면 부르는 쪽이 접는다)
   * · `untracked` → **추적 밖에서 걸린 그 캐릭터(들)의 실제 이름**
   * · `missing`   → **넥슨 목록에서 사라진 그 캐릭터(들)의 실제 이름**
   * · `unknown`   → 그냥 **예시**로 쓸 내 추적 캐릭터 이름(본캐·레벨 순 앞에서 몇 개)
   */
  readonly names: readonly string[];
}

export type CharacterLookup = CharacterLookupHit | CharacterLookupMiss;

/** 카톡에서 친 이름은 공백·대소문자가 흔들린다. 비교 전에 둘 다 같은 모양으로 만든다. */
function normalizeNickname(value: string): string {
  return value.replace(/\s+/gu, "").toLowerCase();
}

/** 예시로 보여 줄 이름 개수. 넷이면 "아, 이런 식으로 치면 되는구나"에 충분하다. */
const CHARACTER_SAMPLE_MAX = 4;

export async function resolveMyCharacter(
  db: AdminDb,
  userId: string,
  nickname: string,
): Promise<CharacterLookup> {
  const rows = unwrap(
    await db
      .from("characters")
      .select("id,character_name,is_main,character_level,is_tracked,missing_since")
      .eq("user_id", userId)
      .order("is_main", { ascending: false })
      .order("character_level", { ascending: false }),
    "내 캐릭터 조회",
  );

  type Row = (typeof rows)[number];
  /*
    [선택] 고를 수 있는 것은 **사라지지 않은 추적 캐릭터**뿐이다(2026-09-14). 유령을
    고르게 두면 `!숙제` 가 영영 갱신되지 않는 옛 스냅샷을 현재처럼 읽어 주고, 웹의
    `/boss-status` 에서는 이미 빠진 캐릭터라 방과 웹이 서로 다른 말을 하게 된다.
    ⚠️ 그래도 **아래에서 따로 읽는다**. 후보에서 빼기만 하면 "그런 캐릭터 없음"으로 접혀
       사용자가 오타로 읽는다 — `untracked` 를 가른 것과 정확히 같은 이유이고, 여기서
       필요한 행동은 이름 고치기가 아니라 **웹에서 추적 해제**다.
  */
  const tracked = rows.filter(
    (row) => row.is_tracked && row.missing_since === null,
  );
  const samples = tracked
    .slice(0, CHARACTER_SAMPLE_MAX)
    .map((row) => row.character_name);

  const needle = normalizeNickname(nickname);
  if (needle === "") return { found: false, reason: "unknown", names: samples };

  /*
    정확일치가 있으면 그것만, 없으면 앞글자 일치를 본다(`!숙제 메검` → `메검메`).
    ⚠️ **정확일치도 배열로 받는다.** `normalizeNickname` 이 소문자화까지 하므로 대소문자만
       다른 두 캐릭터가 생기면 `find` 는 정렬 첫 번째를 **조용히** 골라 버린다. 메이플은
       월드가 다르면 같은 이름이 가능하다(실측 현재 0건). 모호할 때 침묵하지 않는다는
       규칙은 두 경로에 똑같이 걸려야 한다.
  */
  const match = (list: readonly Row[]): readonly Row[] => {
    const exact = list.filter(
      (row) => normalizeNickname(row.character_name) === needle,
    );
    if (exact.length > 0) return exact;
    return list.filter((row) =>
      normalizeNickname(row.character_name).startsWith(needle),
    );
  };

  const hits = match(tracked);
  const first = hits[0];
  if (hits.length === 1 && first !== undefined) {
    return {
      found: true,
      characterId: first.id,
      characterName: first.character_name,
    };
  }
  if (hits.length > 1) {
    return {
      found: false,
      reason: "ambiguous",
      names: hits.map((row) => row.character_name),
    };
  }

  const offRoster = match(rows.filter((row) => !row.is_tracked));
  if (offRoster.length > 0) {
    return {
      found: false,
      reason: "untracked",
      names: offRoster.map((row) => row.character_name),
    };
  }

  // 추적은 켜져 있는데 넥슨 목록에서 사라진 캐릭터. `untracked` 뒤에 보는 이유는 이쪽이
  // 훨씬 드물어서다 — 흔한 원인을 먼저 말하는 편이 오답률이 낮다.
  const vanished = match(
    rows.filter((row) => row.is_tracked && row.missing_since !== null),
  );
  if (vanished.length > 0) {
    return {
      found: false,
      reason: "missing",
      names: vanished.map((row) => row.character_name),
    };
  }

  return { found: false, reason: "unknown", names: samples };
}

/**
 * 한 캐릭터의 **이번 주(달) 계획 전액** — "최대 얼마".
 *
 * ★ **여기서 계산하지 않는다.** `v_weekly_plan_potential_by_character` 가 이미
 *   12칸 정렬·초과 제외·가격 미확인 분리까지 소유하고, 웹 수익 화면도 같은 뷰를 읽는다
 *   (`features/income/components/crystal-income-summary.tsx` 머리말). TS 에서 다시 더하면
 *   방과 화면이 서로 다른 "최대"를 말하게 된다.
 * ★ **뷰의 `cycle` 은 이미 시즌을 주간에 합쳐 놓았다**(마이그레이션
 *   `20260826120000_season_income_merges_into_weekly.sql` — 그 파일은 season 버킷이 남으면
 *   예외를 던지는 검사까지 붙여 뒀다). 일간은 뷰가 `bd.cycle <> 'daily'` 로 이미 뺐다.
 *   그래서 `RemainingBossScope` 와 뷰의 `cycle` 은 **1:1** 로 맞는다 — 목록이 주간+시즌인데
 *   최대만 주간이라 "남은 게 최대보다 크다"가 되는 어긋남이 여기서 생기지 않는다.
 * ⚠️ `potentialMeso` 는 12칸을 **넘는 계획을 뺀 값**이다(`overLimitCount`). 13개를 계획해
 *    놓고 하나도 안 돈 캐릭터라면 남은 합이 최대보다 클 수 있으므로, 화면은 이 건수를
 *    말해 줘야 한다. 실측(2026-09-04)에서는 78개 캐릭터×범위 조합 모두 남은 ≤ 최대였다.
 */
export interface CharacterPlanPotential {
  readonly potentialMeso: number;
  readonly plannedCount: number;
  readonly countedCount: number;
  readonly overLimitCount: number;
  readonly unknownPriceCount: number;
}

export async function fetchCharacterPlanPotential(
  db: AdminDb,
  userId: string,
  characterId: string,
  scope: RemainingBossScope,
): Promise<CharacterPlanPotential | null> {
  const rows = unwrap(
    await db
      .from("v_weekly_plan_potential_by_character")
      .select(
        "potential_meso,planned_count,counted_count,over_limit_count,unknown_price_count",
      )
      .eq("user_id", userId)
      .eq("character_id", characterId)
      .eq("cycle", scope === "monthly" ? "monthly" : "weekly")
      .limit(1),
    "계획 최대치 조회",
  );

  const row = rows[0];
  /*
    행이 없다 = 그 주기에 **계획이 하나도 없다**. 0 으로 바꿔 내려보내면 "최대 0원"이라는
    사실 주장이 되므로, 모른다는 뜻의 `null` 을 그대로 올린다(§1.3 D4 와 같은 결).
  */
  if (row === undefined) return null;

  return {
    potentialMeso: row.potential_meso ?? 0,
    plannedCount: row.planned_count ?? 0,
    countedCount: row.counted_count ?? 0,
    overLimitCount: row.over_limit_count ?? 0,
    unknownPriceCount: row.unknown_price_count ?? 0,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 예정된 시세 패치 · 임의 시각의 최대치 — `!결정패치` 가 읽는다
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `!결정패치` 가 말하는 주기. **시즌은 없다** — DB 쪽에서 이미 주간에 접혀 오고,
 * 일간은 애초에 최대치 집계 밖이다(발주자 결정 2026-08-18).
 */
export type PatchCycle = "weekly" | "monthly";

/** `boss_cycle` 한 값을 답장이 쓰는 두 주기로 접는다. 일간은 `null` = 보여줄 자리 없음. */
function foldPatchCycle(cycle: BossCycle | null): PatchCycle | null {
  if (cycle === "weekly" || cycle === "season") return "weekly";
  if (cycle === "monthly") return "monthly";
  return null;
}

export interface ScheduledPricePatch {
  /**
   * **"패치 후"의 기준 시각** = 예정된 변경 중 가장 늦은 `effective_from`.
   *
   * 주기마다 다른 시각을 쓰면 답장의 두 줄이 서로 다른 세계를 말하게 된다. 가장 늦은
   * 시각 하나로 물으면 주간(9/17)과 월간(10/1)이 **둘 다 반영된 최종 상태**가 나오고,
   * 이른 변경은 이미 그 안에 포함되어 있다.
   */
  readonly appliedAt: Date;
  /**
   * 주기별로 **그 주기를 실제로 건드리는 가장 이른 예정 변경** 시각.
   *
   * 답장의 `주간 (9/17 10시)` · `월간 (10/1 0시)` 가 이것이다. `appliedAt` 한 개를 양쪽에
   * 찍으면 주간이 10/1 부터 바뀌는 것처럼 보이는데, 그건 사실이 아니다.
   * 키가 없는 주기 = 그 주기에는 예정된 변경이 없다 → 답장에서 통째로 빠진다.
   */
  readonly firstChangeAt: Readonly<Partial<Record<PatchCycle, Date>>>;
  /** 반영 대상(주간·월간) 예정 변경 행 수. 0 이면 애초에 `null` 을 돌려준다. */
  readonly changeCount: number;
}

/**
 * 아직 발효되지 않은 결정석 시세 변경을 찾는다. 없으면 `null`.
 *
 * ★ **날짜를 코드에 박지 않는다.** 시세 패치는 반복된다(2026년만 6/17 · 6/30 · 8/19 ·
 *   8/24 · 9/17 · 10/1). `2026-09-17` 을 상수로 두면 다음 패치 때 또 고쳐야 하고, 그날이
 *   지나는 순간 이 명령은 **조용히 거짓말을 시작한다** — 이미 반영된 값을 "앞으로 이렇게
 *   됩니다"라고 말한다. `boss_crystal_prices` 는 이력표이고 미래 효력 행이 그 안에 있으므로,
 *   물어볼 곳은 언제나 DB 다.
 * ★ 그래서 이 명령은 **패치가 끝나면 스스로 조용해진다.** 예정 변경이 사라지면 `null` 이고,
 *   호출부는 "예정된 시세 변경이 없어요"로 답한다. 그게 정상 종료다.
 */
export async function fetchScheduledCrystalPricePatch(
  db: AdminDb,
  now: Date,
): Promise<ScheduledPricePatch | null> {
  const changes = unwrap(
    await db
      .from("boss_crystal_prices")
      .select("effective_from,boss_difficulty_id")
      .gt("effective_from", now.toISOString()),
    "예정 시세 변경 조회",
  );
  if (changes.length === 0) return null;

  /*
    주기는 보스 마스터에 있다. `boss_difficulties` 를 임베드로 붙이지 않고 두 번 묻는
    이유는 단순하다 — 임베드는 PostgREST 의 관계 추론에 기대는데, 여기서 필요한 건
    `id → cycle` 한 칸뿐이고 미래 변경 행은 수십 건을 넘지 않는다.
  */
  const difficultyIds = [...new Set(changes.map((row) => row.boss_difficulty_id))];
  const difficulties = unwrap(
    await db.from("boss_difficulties").select("id,cycle").in("id", difficultyIds),
    "예정 시세 변경의 보스 주기 조회",
  );
  const cycleById = new Map(difficulties.map((row) => [row.id, row.cycle]));

  const firstChangeAt: { -readonly [K in PatchCycle]?: Date } = {};
  let appliedAt: Date | null = null;
  let changeCount = 0;

  for (const row of changes) {
    const cycle = foldPatchCycle(cycleById.get(row.boss_difficulty_id) ?? null);
    /*
      일간(과 주기를 모르는 행)은 건너뛴다. 최대치 집계가 일간을 아예 세지 않으므로
      (`v_weekly_plan_potential` · `plan_potential_at`), 그 변경을 기준 시각에 넣으면
      **금액이 하나도 안 바뀌는 미래 시각**을 기준으로 삼게 된다.
    */
    if (cycle === null) continue;

    const at = new Date(row.effective_from);
    if (Number.isNaN(at.getTime())) continue;

    changeCount += 1;
    const first = firstChangeAt[cycle];
    if (first === undefined || at.getTime() < first.getTime()) {
      firstChangeAt[cycle] = at;
    }
    if (appliedAt === null || at.getTime() > appliedAt.getTime()) {
      appliedAt = at;
    }
  }

  if (appliedAt === null) return null;
  return { appliedAt, firstChangeAt, changeCount };
}

export interface PlanPotentialAt {
  readonly potentialMeso: number;
  readonly plannedCount: number;
}

/**
 * **그 시각의 시세로** 계산한 사용자 × 주기 최대치.
 *
 * ★ 산수를 여기서 다시 하지 않는다. DB 함수 `plan_potential_at(user, at)` 이
 *   `v_weekly_plan_potential` 과 **같은 본문**이고 `now()` 자리만 인자로 열어 둔 것이다
 *   (마이그레이션 `20260914150000`, 자기검증이 두 경로의 전 사용자 일치를 못박는다).
 *   12칸 랭킹·시즌 접기·유령 캐릭터 제외를 TS 로 옮기면 웹 카드와 방 답장이 갈라진다(§1.1.1).
 * ★ **행이 없는 주기는 맵에 없다.** 0 을 채워 넣으면 "최대 0원"이라는 사실 주장이 되는데,
 *   실제로는 그 주기에 켜 둔 계획이 하나도 없다는 뜻이다(§1.3 D4 와 같은 결).
 */
export async function fetchPlanPotentialAt(
  db: AdminDb,
  userId: string,
  at: Date,
): Promise<ReadonlyMap<PatchCycle, PlanPotentialAt>> {
  const rows = unwrap(
    await db.rpc("plan_potential_at", {
      p_user_id: userId,
      p_at: at.toISOString(),
    }),
    "시점별 최대치 조회",
  );

  const byCycle = new Map<PatchCycle, PlanPotentialAt>();
  for (const row of rows) {
    const cycle = foldPatchCycle(row.cycle);
    if (cycle === null) continue;
    byCycle.set(cycle, {
      potentialMeso: row.potential_meso,
      plannedCount: row.planned_count,
    });
  }
  return byCycle;
}

/*
 * ── 클리어 체크는 여기 없다 (2026-08-20) ─────────────────────────────────────
 * `findClearCandidates` / `markCleared` 가 여기 있었고 `!클리어` 가 유일한 호출자였다.
 * 그 명령을 뺐으므로 함께 지운다 — 근거는 `commands.ts` 머리말에 있다. 요지는
 * **동기화가 이미 클리어에 `run_id` 를 붙인다**는 것(`sync-scheduler.recordApiClears`)
 * 이라, 봇이 손으로 만들어 줄 이유가 없어졌다.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 필수 숙제 — `!숙제` 가 읽는다
// ─────────────────────────────────────────────────────────────────────────────

export interface CharacterChores {
  readonly characterId: string;
  readonly characterName: string;
  readonly isMain: boolean;
  readonly daily: readonly ChoreStatus[];
  readonly weekly: readonly ChoreStatus[];
  /** 스냅샷이 아예 없으면 `null` — "안 함"이 아니라 **동기화한 적 없음**이다. */
  readonly syncedAt: string | null;
}

/** 방에서 부르는 이름 → 슬러그. `!숙제 수로` 처럼 짧게 칠 수 있어야 한다. */
export const CHORE_ALIASES: Readonly<Record<string, string>> = {
  수로: "underground-waterway",
  지하수로: "underground-waterway",
  에픽: "epic-dungeon",
  에픽던전: "epic-dungeon",
};

/**
 * 추적 캐릭터별 필수 숙제 4종.
 *
 * ★ **넥슨을 다시 부르지 않는다.** `character_scheduler_snapshots.payload` 에 이미 들어
 *   있는 `dailyContents` / `weeklyContents` 를 읽을 뿐이다. 데이터는 어차피 15분 지연이라
 *   (§1.1) 여기서 호출해 봐야 같은 바이트를 받고 하루 1,000 회 할당량만 태운다.
 * ★ 모집단은 웹 체크리스트와 **같아야** 한다(`user_id` + `is_tracked`). 그래서 스냅샷
 *   로더도 체크리스트가 쓰는 함수를 그대로 가져다 쓴다 — 두 화면이 다른 캐릭터 집합을
 *   보여 주면 어느 쪽이 맞는지 알 수 없게 된다.
 */
export async function fetchChoreBoard(
  db: AdminDb,
  userId: string,
  now: Date,
): Promise<readonly CharacterChores[]> {
  const weekKey = getWeekKey(now);

  const [characters, snapshots, manualRows] = await Promise.all([
    (async () =>
      unwrap(
        await db
          .from("characters")
          .select("id,character_name,is_main,character_level")
          .eq("user_id", userId)
          .eq("is_tracked", true)
          /*
            [현황] 넥슨 목록에서 사라진 캐릭터는 뺀다. 모집단이 웹 체크리스트와 **같아야**
            하고(머리말), 그쪽 `fetchTrackedChecklistCharacters` 에 같은 조건이 걸려 있다.
            빼지 않으면 방에는 있고 웹에는 없는 캐릭터가 생겨 어느 쪽이 맞는지 알 수 없다.
          */
          .is("missing_since", null)
          .order("character_level", { ascending: false }),
        "추적 캐릭터 조회",
      ))(),
    loadLatestSnapshotsByUser(db, userId),
    (async () =>
      unwrap(
        await db
          .from("chore_completions")
          .select("character_id,effective_done,week_key,chore_definitions!inner(slug,scope)")
          .eq("user_id", userId)
          .eq("week_key", weekKey)
          .eq("chore_definitions.scope", "weekly"),
        "숙제 수동 체크 조회",
      ))(),
  ]);

  /*
    캐릭터별 수동 체크. **`effective_done` 이 false 인 행도 담는다** — "체크했다가 지웠다"는
    "체크한 적 없다"와 다르고, 지운 상태가 넥슨 판정을 되살리는 게 아니라 X 로 남아야 한다.
    그래서 Set 이 아니라 Map<slug, boolean> 이다.
  */
  const manualByCharacter = new Map<string, Map<string, boolean>>();
  for (const row of manualRows) {
    const characterId = row.character_id;
    if (characterId === null) continue;
    const slug = (row.chore_definitions as unknown as { slug: string } | null)?.slug;
    if (slug === undefined) continue;
    const map = manualByCharacter.get(characterId) ?? new Map<string, boolean>();
    map.set(slug, row.effective_done === true);
    manualByCharacter.set(characterId, map);
  }

  return characters.map((character) => {
    const snapshot = snapshots.get(character.id);
    const status = resolveChoreStatus({
      dailyChores: snapshot?.dailyChores ?? [],
      weeklyChores: snapshot?.weeklyChores ?? [],
      manualBySlug: manualByCharacter.get(character.id) ?? new Map<string, boolean>(),
    });
    return {
      characterId: character.id,
      characterName: character.character_name,
      isMain: character.is_main,
      daily: status.daily,
      weekly: status.weekly,
      syncedAt: snapshot?.snapshotAt ?? null,
    };
  });
}

/**
 * 주간 숙제를 사람이 체크/해제한다.
 *
 * ★ **`effective_done` 을 직접 쓰지 않는다.** `chore_completions_apply_state` 트리거가
 *   `manual_done` 과 `api_done` 을 보고 `effective_done` · `has_conflict` 를 정한다
 *   (마이그레이션 04). 앱이 결과 컬럼을 덮으면 그 규칙이 두 벌이 된다.
 * ★ 주차는 `week_key` 기본값(`week_key(now())`)에 맡긴다 — KST 목요일 경계 계산이
 *   DB 에 이미 있고, 앱에서 다시 하면 어긋날 자리가 생긴다(§1).
 */
export async function setChoreManualDone(
  db: AdminDb,
  input: {
    readonly userId: string;
    readonly characterId: string;
    readonly slug: string;
    readonly done: boolean;
  },
  now: Date,
): Promise<boolean> {
  const definitions = unwrap(
    await db
      .from("chore_definitions")
      .select("id,scope")
      .eq("slug", input.slug)
      .limit(1),
    "숙제 정의 조회",
  );
  const definition = definitions[0];
  if (definition === undefined) return false;

  unwrap(
    await db
      .from("chore_completions")
      .upsert(
        {
          user_id: input.userId,
          character_id: input.characterId,
          chore_definition_id: definition.id,
          scope: definition.scope,
          manual_done: input.done,
          manual_set_at: now.toISOString(),
          source: "manual",
          week_key: getWeekKey(now),
        },
        {
          onConflict: "user_id,character_id,chore_definition_id,week_key",
        },
      )
      .select("id"),
    "숙제 체크 저장",
  );
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// 내 파티 목록 — `!파티` 가 읽는다
// ─────────────────────────────────────────────────────────────────────────────

export interface BotPartyRow {
  readonly partyId: string;
  readonly name: string;
  /** 이번 주차 런 수. `!일정` 과 같은 주차·같은 필터라 두 답이 어긋나지 않는다. */
  readonly runCount: number;
  /**
   * **그 파티에서 내가 데려가는 캐릭터** 이름. 지정이 없으면 `null`.
   *
   * ★ 이름만으로는 갈리지 않는 파티들을 가르는 유일한 단서다(2026-10-16). 실측 계정은
   *   같은 두 사람이 보스만 다른 파티를 최대 6개 갖고 있고, 그 이름은 `본캐 림흉 돌먹` ·
   *   `은월 림흉 돌먹` 처럼 **캐릭터 이름으로만** 다르다. 목록에 캐릭터가 없으면 번호를
   *   고르는 사람이 이름 두 개를 비교해도 어느 쪽인지 알 수 없다.
   * ★ `null` 과 빈 문자열을 구별한다 — 부르는 쪽이 `()` 빈 괄호를 만들지 않게 하려면
   *   "지정이 없다"는 사실이 값으로 와야 한다.
   * ⚠️ 추적이 끊긴 캐릭터는 `characters` 조회에서 빠지므로 여기서도 `null` 이 된다.
   *    그게 맞다 — `!보스` 도 같은 이유로 그 id 를 쓰지 못하고 본캐로 떨어진다
   *    (`handleBossSchedule` 의 `fetchMyRunCharacters`).
   */
  readonly myCharacterName: string | null;
}

/**
 * 발신자가 **현재 속한** 파티들. 순서는 `created_at` 오름차순으로 고정한다.
 *
 * ★ 여기서 붙는 번호는 **표시용 일련번호이지 저장되는 식별자가 아니다.** §1.4 가 금지하는
 *   것은 `member_no` 처럼 대화에서 사람을 부르는 데 쓰이는 **저장된 번호를 재배열하는 것**
 *   이고, 이 목록은 명령을 칠 때마다 방금 그린 화면이다. 그래도 순서가 흔들리면 "2번"이
 *   다른 파티를 가리키므로 정렬 키를 `created_at` 으로 **고정**했다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ★★ 2026-09-28: 이 순서가 **`!보스 <시각> <번호>` 의 번호**다 ★★
 * ─────────────────────────────────────────────────────────────────────────────
 * §2.3 이 말하던 *"방+주차 기준 파티 번호"*(`party_room_numbers`)는 방이 사라지면서
 * **폐기됐다** — 붙일 방이 없으니 새 행이 생기지 않는다. 대신 번호의 기준은 **그 사람
 * 기준 순번**, 즉 이 함수가 돌려주는 배열의 `index + 1` 이다.
 *
 * ⚠️ 그래서 `!파티` 와 `!보스` 는 **반드시 이 함수 하나만 부른다.** 사람은 `!파티` 로 본
 *    번호를 그대로 치므로, 한쪽이 다른 정렬로 목록을 다시 만들면 눈에 보이는 것과 실제로
 *    런이 잡히는 파티가 조용히 달라진다. 번호를 쓰는 쪽에서 직접 조회하지 말 것.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 2026-09-28: **방 꼬리표와 알림 오프셋이 빠졌다**
 * ─────────────────────────────────────────────────────────────────────────────
 * 예전에는 줄마다 `✅ 이 방` / `(다른 방)` 이 붙고 `reminderMinutes` 가 함께 실려 왔다.
 * 둘 다 방 개념의 부속물이다 — 꼬리표는 `parties.bot_channel_id` 를 이 방과 비교한 값이고,
 * 오프셋은 그 방으로 나가는 알림 설정이었다. 방과 알림이 사라졌으니 **`!파티` 는 순수한
 * 목록**이 된다: 내가 낀 파티와 이번 주 런 수.
 */
export async function listBotParties(
  db: AdminDb,
  userId: string,
  now: Date,
): Promise<readonly BotPartyRow[]> {
  const participantRows = unwrap(
    await db
      .from("party_participants")
      .select("party_id,character_id,member_no")
      .eq("user_id", userId)
      .is("left_at", null)
      // 한 파티에 내 행이 둘 있을 수 있어(캐릭터를 갈아 끼우다 남은 행) **고른 쪽이
      // 매번 같아야 한다.** 정렬 없이 첫 행을 쓰면 요청마다 괄호 안 캐릭터가 바뀐다.
      .order("member_no", { ascending: true }),
    "내 파티 조회",
  );
  const partyIds = [...new Set(participantRows.map((row) => row.party_id))];
  if (partyIds.length === 0) return [];

  /*
    파티 → 내 캐릭터 id. 같은 파티에 행이 여럿이면 **캐릭터가 지정된 첫 행**이 이긴다
    (위 `member_no` 정렬 기준). `null` 행이 먼저 와서 지정된 행을 덮으면, 지정해 둔
    캐릭터가 있는데도 목록이 "미지정"이라고 말한다.
  */
  const myCharacterIdByParty = new Map<string, string>();
  for (const row of participantRows) {
    if (row.character_id === null) continue;
    if (myCharacterIdByParty.has(row.party_id)) continue;
    myCharacterIdByParty.set(row.party_id, row.character_id);
  }

  // 캐릭터 이름은 **한 번에** 긁는다 — 파티마다 조회하면 왕복이 N 배가 된다(런 수와 같은 이유).
  const characterIds = [...new Set(myCharacterIdByParty.values())];
  const characterNames = new Map<string, string>();
  if (characterIds.length > 0) {
    const characterRows = unwrap(
      await db
        .from("characters")
        .select("id,character_name")
        .in("id", characterIds)
        .eq("user_id", userId),
      "파티 캐릭터 이름 조회",
    );
    for (const row of characterRows) {
      characterNames.set(row.id, row.character_name);
    }
  }

  const parties = unwrap(
    await db
      .from("parties")
      .select("id,name")
      .in("id", partyIds)
      .is("archived_at", null)
      .order("created_at", { ascending: true }),
    "파티 목록 조회",
  );
  if (parties.length === 0) return [];

  // 런 수는 한 번에 긁어 와서 앱에서 센다 — 파티마다 count 쿼리를 날리면 왕복이 N 배가 된다.
  const runRows = unwrap(
    await db
      .from("party_runs")
      .select("party_id")
      .in(
        "party_id",
        parties.map((row) => row.id),
      )
      .eq("week_key", getWeekKey(now))
      .is("cancelled_at", null)
      .neq("status", "cancelled"),
    "파티 런 수 조회",
  );
  const runCounts = new Map<string, number>();
  for (const row of runRows) {
    runCounts.set(row.party_id, (runCounts.get(row.party_id) ?? 0) + 1);
  }

  return parties.map((row) => {
    const characterId = myCharacterIdByParty.get(row.id);
    return {
      partyId: row.id,
      name: row.name,
      runCount: runCounts.get(row.id) ?? 0,
      myCharacterName:
        characterId === undefined
          ? null
          : (characterNames.get(characterId) ?? null),
    };
  });
}

/**
 * 그 파티가 `[startsAt, endsAt)` 과 **겹치는 런을 이미 갖고 있는가.** 겹치면 그중 가장
 * 이른 런의 시작 시각, 없으면 `null`.
 *
 * ★ **막기 위한 것이 아니라 말해 주기 위한 것이다**(`handleBossSchedule`). 방에서 치는 한
 *   줄에는 "덮어쓸까요?"를 되물을 자리가 없으므로, 이미 잡혀 있으면 **만들지 않고 그 사실을
 *   답장한다.** 조용히 두 벌을 만들면 그 주 결정석이 두 번 잡힌다.
 * ★ 겹침 판정은 **시작 시각 일치가 아니라 구간 교차**다. 보스 셋을 20분 간격으로 깔면
 *   19:20 등록과 19:40 등록은 시작 시각이 다르면서 완전히 겹친다 — 시작만 비교하면 그
 *   흔한 경우를 통째로 놓친다.
 *
 * ⚠️ 되감는 창(`CONFLICT_LOOKBACK_MINUTES`)은 **더 이상 `party_runs.duration_minutes` 의
 *    상한과 같지 않다.** 옛 주석은 *"상한(600분)과 같다"* 를 근거로 삼았는데, 그 상한이
 *    2026-10-11 에 **20분**으로 내려갔다
 *    (`20261011130000_party_boss_duration_max_20.sql`). 값을 따라 내리지 **않았다**:
 *      ① 2026-08-17 ~ 2026-10-11 사이에 쓰인 행은 600분까지 합법이었고 CHECK 는 앞으로의
 *         쓰기만 막는다 — 창을 20 으로 조이면 그 시절 행이 범위 앞으로 빠져나가 겹침을
 *         **놓친다**(적용 시점 실측으로 그런 행은 0건이지만, "지금 없다"는 상수의 근거가
 *         되지 못한다).
 *      ② 비용이 비대칭이다. 넓어서 치르는 값은 그 파티의 행 몇 개를 더 읽는 것뿐이고,
 *         좁아서 치르는 값은 **방이 겹침을 못 보고 두 벌을 만드는 것** — 그 주 결정석이
 *         두 번 세어진다. 그래서 넓은 쪽으로 틀린다.
 *    `schedule-repo.ts` 의 `RUN_CONFLICT_LOOKBACK_MINUTES` 와 **짝이고 같은 근거**다
 *    (웹과 방이 같은 폭을 봐야 한다). 상한이 또 바뀌어도 이 둘은 따라 움직이지 않는다.
 *    ★ 창이 답하는 질문은 "얼마나 앞에서 시작한 **행**까지 읽어야 하는가"이고 묶음 전체
 *      합이 아니다 — 묶음은 행 여럿으로 저장된다. 커지는 쪽은 `endsAt`(호출자가 합으로
 *      계산해 넘긴다)이라 질의 상한에 이미 반영된다.
 * ⚠️ `week_key` 로 거르지 않는다. 목요일 00:00 경계를 가로지르는 구간이면 두 주차에
 *    걸치므로, 주차로 좁히는 순간 경계 너머의 겹침이 안 보인다.
 */
const CONFLICT_LOOKBACK_MINUTES = 600;

export async function findPartyRunConflict(
  db: AdminDb,
  partyId: string,
  startsAt: Date,
  endsAt: Date,
): Promise<Date | null> {
  const from = new Date(startsAt.getTime() - CONFLICT_LOOKBACK_MINUTES * 60_000);

  const rows = unwrap(
    await db
      .from("party_runs")
      .select("scheduled_at,duration_minutes")
      .eq("party_id", partyId)
      .is("cancelled_at", null)
      .neq("status", "cancelled")
      .gte("scheduled_at", from.toISOString())
      .lt("scheduled_at", endsAt.toISOString()),
    "파티 일정 겹침 조회",
  );

  let earliest: Date | null = null;
  for (const row of rows) {
    if (row.scheduled_at === null) continue;
    const at = new Date(row.scheduled_at);
    const until = new Date(at.getTime() + row.duration_minutes * 60_000);
    // 반열린 구간 [시작, 끝) 끼리의 교차. 딱 붙는 것(앞 런이 19:20 에 끝남)은 겹침이 아니다.
    if (until <= startsAt || at >= endsAt) continue;
    if (earliest === null || at < earliest) earliest = at;
  }
  return earliest;
}

// ─────────────────────────────────────────────────────────────────────────────
// 계정 표시명 · 사용 가능 여부
// ─────────────────────────────────────────────────────────────────────────────

export interface BotAccount {
  readonly userId: string;
  /** 표시 신원은 **본캐 닉네임**이다(§2.1). 없으면 계정 표시명으로 떨어진다. */
  readonly label: string;
  /**
   * 본캐 닉네임 **그 자체**. 없으면 `null` 이며 **정상 상태**다.
   *
   * ⚠️ **`label` 을 캐릭터 이름처럼 쓰지 말 것.** 저 위 `??` 가 말하듯 본캐가 없는 계정은
   *    `label` 이 **계정 표시명**으로 떨어진다. 그 값을 게임 닉네임이 필요한 자리에
   *    넣으면(`!환산` 의 maplescouter URL 이 그렇다) **존재하지 않는 캐릭터의 링크**가
   *    방에 나가고, 카드 제목의 이름 칸이 엉뚱해진다. 닉네임이 필요한 쪽은 이 칸을 읽고
   *    `null` 을 자기 방식대로 처리한다 — 폴백을 여기서 대신 정해 주지 않는다.
   */
  readonly mainCharacterName: string | null;
  readonly usable: boolean;
}

/**
 * 매핑된 계정이 **지금도 쓸 수 있는 계정인가**를 함께 본다.
 *
 * 매핑은 남아 있는데 계정이 정지·삭제된 경우가 있다. 그 상태로 명령을 처리하면
 * 웹에서는 막힌 사람이 방을 통해 우회하게 된다 — 경계는 언제나 서버이고, 봇도 같은 서버다.
 */
export async function loadBotAccount(
  db: AdminDb,
  userId: string,
): Promise<BotAccount | null> {
  const rows = unwrap(
    await db
      .from("app_users")
      .select("id,display_name,main_character_name,status,deleted_at")
      .eq("id", userId)
      .limit(1),
    "계정 조회",
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    userId: row.id,
    label: row.main_character_name ?? row.display_name,
    // 폴백 **없이** 그대로 싣는다 — 왜인지는 `BotAccount.mainCharacterName` 주석 참조.
    mainCharacterName: row.main_character_name,
    usable: row.status === "active" && row.deleted_at === null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// `!%` — 경험치를 읽을 캐릭터
// ─────────────────────────────────────────────────────────────────────────────

/** 본캐의 ocid 와 **그 캐릭터 계정의 키**(자격증명). */
export interface MainCharacterSource {
  readonly characterName: string | null;
  readonly ocid: string | null;
  /** 그 계정에 붙은 유효한 키 중 하나. 없으면 `null`. 원문 키가 서버에 있는지는 따로 본다. */
  readonly credentialId: string | null;
}

/**
 * 본캐 → ocid + 자격증명. 본캐가 없으면 `null`.
 *
 * ★ 조인을 다시 만들지 않는다 — `v_character_sync_source` 가 캐릭터 → 넥슨 계정 → 유효한 키를
 *   이미 갖고 있다(`nexon-proxy.resolveCharacterCredential` 과 같은 출처).
 */
export async function loadMainCharacterSource(
  db: AdminDb,
  userId: string,
): Promise<MainCharacterSource | null> {
  const rows = unwrap(
    await db
      .from("v_character_sync_source")
      .select("character_name,ocid,credential_id")
      .eq("user_id", userId)
      .eq("is_main", true)
      .limit(1),
    "본캐 출처 조회",
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    characterName: row.character_name,
    ocid: row.ocid,
    credentialId: row.credential_id,
  };
}

/**
 * 보낸 사람 **자신의 캐릭터** 중 이 닉네임의 ocid. 없거나 둘 이상이면 `null`(부르는 쪽이 넥슨
 * `/id` 로 묻는다).
 *
 * ★ 넥슨 1콜(`/id`)을 아끼는 지름길일 뿐이다. 그래서 모호하면 고르지 않고 넥슨에 맡긴다.
 * ★ 넥슨 목록에서 사라진 캐릭터(`missing_since`)는 뺀다 — 그 ocid 는 죽었을 수 있다.
 */
export async function findMyCharacterOcid(
  db: AdminDb,
  userId: string,
  nickname: string,
): Promise<string | null> {
  const rows = unwrap(
    await db
      .from("characters")
      .select("character_name,ocid")
      .eq("user_id", userId)
      .is("missing_since", null)
      .not("ocid", "is", null),
    "내 캐릭터 ocid 조회",
  );
  const needle = normalizeNickname(nickname);
  const hits = rows.filter(
    (row) => row.ocid !== null && normalizeNickname(row.character_name) === needle,
  );
  const only = hits[0];
  return hits.length === 1 && only !== undefined ? only.ocid : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 드랍 기록 — `!드랍` 이 원장에 남긴다
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 드랍을 붙일 **묶음**을 고른다.
 *
 * ★ **드랍은 보스 하나가 아니라 그 판에서 나온다**(발주 지적 2026-08-19: *"보스기준이
 *   아닌 런의 보스 조합?"*). 21:40~22:40 에 네 보스를 이어 돌았다면 드랍이 정확히 어느
 *   보스에서 떨어졌는지 아무도 세지 않는다 — 사람들이 기억하는 단위는 **그 판**이다.
 *   그래서 후보를 런이 아니라 `groupConsecutiveRuns` 묶음으로 잡는다. `!일정` 이 끊는
 *   자리와 같으므로, 방에서 본 그 덩어리가 곧 드랍이 붙는 단위가 된다.
 *
 * ★ **미리 기록은 막는다**(발주 결정). 아직 시작하지 않은 판에는 붙지 않는다 —
 *   첫 런이 시작한 묶음만 후보다. 그전에는 "아직 시작한 판이 없다"고 답한다.
 *   그러지 않으면 주 초에 친 `!드랍` 이 아직 돌지도 않은 보스에 조용히 붙는다.
 *
 * ★ 보스를 적으면 **그 보스가 든 묶음**을 찾는다. 역시 시작한 것 중에서만 고른다.
 *
 * ⚠️ 분배는 붙인 **런의 going 참가자**로 나뉜다. 묶음 안에서 참가자가 다를 수 있으므로
 *    대표 런(첫 런)의 인원을 그대로 돌려주고, 부르는 쪽이 답장에 적어 보이게 한다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 2026-09-28: 후보 범위가 **"이 방에 묶인 파티" → "내가 낀 파티"** 로 바뀌었다
 * ─────────────────────────────────────────────────────────────────────────────
 * 예전에는 `parties.bot_channel_id = <이 방>` 으로 한 번 걸렀고, 방이 없어져 그 조건을
 * 쓸 수 없다. 남은 조건(내가 그 파티의 현재 구성원 + 그 판이 이미 시작했다)만으로도
 * **소유 판정은 그대로 성립한다** — 원래도 방 조건은 권한이 아니라 "이 방 얘기만 보자"는
 * 범위 좁히기였고, 기록자로 남는 것은 언제나 발신자 자신의 `participant_id` 였다.
 * 실질 변화는 방에 안 묶인 파티에서도 `!드랍` 이 붙는다는 것이고, 그건 개선이다 —
 * 예전에는 방을 안 묶은 파티에서 아무리 쳐도 "아직 시작한 판이 없다"만 나왔다.
 */
export interface DropTargetRun {
  readonly runId: string;
  readonly partyId: string;
  readonly partyName: string;
  /** 묶음의 보스 조합. `익세 하대 하카 노유`. 기록의 이름이 된다. */
  readonly bossName: string;
  readonly scheduledAt: Date | null;
  /** 대표 런에 going 으로 등록된 사람 수. 분배는 이 인원으로 나뉜다. */
  readonly goingCount: number;
  /** 발신자의 `party_participants.id`. 기록자로 남긴다. */
  readonly participantId: string;
}

export async function findDropTargetRun(
  db: AdminDb,
  userId: string,
  bossToken: string | undefined,
  now: Date,
): Promise<DropTargetRun | null> {
  const mine = unwrap(
    await db
      .from("party_participants")
      .select("id,party_id")
      .eq("user_id", userId)
      .is("left_at", null),
    "내 파티 구성원 조회",
  );
  if (mine.length === 0) return null;
  const participantByParty = new Map(mine.map((row) => [row.party_id, row.id]));

  const parties = unwrap(
    await db
      .from("parties")
      .select("id,name")
      .in("id", [...participantByParty.keys()])
      .is("archived_at", null),
    "내 파티 조회",
  );
  if (parties.length === 0) return null;
  const partyName = new Map(parties.map((row) => [row.id, row.name]));
  // 보관된 파티는 후보가 아니다. 구성원 표에는 남아 있으므로 여기서 한 번 더 좁힌다.
  for (const partyId of [...participantByParty.keys()]) {
    if (!partyName.has(partyId)) participantByParty.delete(partyId);
  }
  if (participantByParty.size === 0) return null;

  const rows = unwrap(
    await db
      .from("party_runs")
      .select(
        "id,party_id,bundle_id,scheduled_at,duration_minutes,boss_difficulties!inner(korean_name,short_name)",
      )
      .in("party_id", [...participantByParty.keys()])
      .eq("week_key", getWeekKey(now))
      .is("cancelled_at", null)
      .neq("status", "cancelled")
      // 묶기는 **시간 오름차순**을 전제로 한다(`lib/domain/run-grouping.ts`).
      .order("scheduled_at", { ascending: true, nullsFirst: false }),
    "런 조회",
  );
  if (rows.length === 0) return null;

  const runs = rows.map((row) => {
    const boss = row.boss_difficulties as unknown as {
      korean_name: string;
      short_name: string;
    };
    return {
      runId: row.id,
      partyId: row.party_id,
      /*
        ★ **드랍이 붙는 단위가 함께 좁아진다**(2026-10-16). `!드랍` 은 "그 판에서 나온 것"
          을 기록하고 판의 경계는 `groupConsecutiveRuns` 가 정한다 — 축이 묶음으로 바뀐
          만큼, 같은 파티로 익스+흉성을 돌고 이어서 카칼+노벨을 돌았으면 **두 판**이다.
          예전에는 그 둘이 한 판으로 묶여 드랍 하나가 여섯 보스 이름을 달고 남았다.
      */
      bundleId: row.bundle_id,
      scheduledAt: row.scheduled_at === null ? null : new Date(row.scheduled_at),
      durationMinutes: row.duration_minutes,
      shortName: boss.short_name,
      koreanName: boss.korean_name,
    };
  });

  /*
    이미 **시작한** 묶음만 후보다. 시각 미정 묶음은 시작 여부를 알 수 없으므로 제외한다 —
    "언제 돌지 모르는 판"에 드랍을 붙이면 그 기록은 나중에 누구도 설명하지 못한다.
  */
  const started = groupConsecutiveRuns(runs).filter((group) => {
    const first = group[0];
    return first?.scheduledAt != null && first.scheduledAt.getTime() <= now.getTime();
  });
  if (started.length === 0) return null;

  const normalized = bossToken === undefined ? null : bossToken.replace(/\s+/gu, "");
  const picked =
    normalized === null
      ? // 가장 최근에 시작한 판. 정렬이 오름차순이므로 마지막이 그것이다.
        started[started.length - 1]
      : // 보스를 적었으면 그 보스가 든 판. 역시 시작한 것 중 가장 최근.
        [...started]
          .reverse()
          .find((group) =>
            group.some(
              (run) =>
                run.shortName.replace(/\s+/gu, "") === normalized ||
                run.koreanName.replace(/\s+/gu, "").includes(normalized),
            ),
          );
  if (picked === undefined) return null;

  const head = picked[0];
  if (head === undefined) return null;

  const going = unwrap(
    await db.from("run_signups").select("id").eq("run_id", head.runId).eq("status", "going"),
    "참가자 수 조회",
  );

  return {
    runId: head.runId,
    partyId: head.partyId,
    partyName: partyName.get(head.partyId) ?? "파티",
    // 판 전체의 조합을 이름으로 쓴다 — 나중에 원장을 봐도 어느 판인지 바로 읽힌다.
    bossName: picked.map((run) => run.shortName).join(" "),
    scheduledAt: head.scheduledAt,
    goingCount: going.length,
    participantId: participantByParty.get(head.partyId) ?? "",
  };
}

/**
 * 드랍을 원장에 남긴다.
 *
 * ★ **기록하는 금액은 "실제로 각자 손에 쥐는 총합"이다.** 총 판매액(950억)이 아니다 —
 *   경매장 수수료를 두 번 떼고 나면 파티에 실제로 들어오는 것은 그보다 적고, 대시보드가
 *   총액을 그대로 쌓으면 있지도 않은 수익을 보게 된다. 그래서
 *   `eachFinalMeso × 인원` 을 넣는다. 균등 분배라 나누어떨어진다.
 * ★ `share_mode` 는 기본값 `party_default` 그대로 둔다. 그러면 `v_run_drop_recipients` 가
 *   **파티 분배 설정**을 따라간다 — 분배를 파티로 올린 이번 변경과 한 몸이다.
 * ★ 총 판매액과 수수료는 `note` 에 남긴다. 나중에 "얼마에 팔았더라"를 되찾을 유일한 곳이다.
 */
export async function recordDrop(
  db: AdminDb,
  input: {
    readonly runId: string;
    readonly participantId: string;
    readonly itemName: string;
    readonly potMeso: number;
    readonly note: string;
  },
  now: Date,
): Promise<string | null> {
  const rows = unwrap(
    await db
      .from("run_drops")
      .insert({
        run_id: input.runId,
        item_name: input.itemName,
        sale_amount_meso: input.potMeso,
        sold_at: now.toISOString(),
        recorded_by_participant_id: input.participantId === "" ? null : input.participantId,
        note: input.note,
      })
      .select("id"),
    "드랍 기록",
  );
  return rows[0]?.id ?? null;
}

/**
 * 내가 기록한 **가장 최근** 드랍을 지운다. `!드랍취소` 가 쓴다.
 *
 * ★ 웹 삭제는 이번 범위 밖이라(발주 지시), 방에서 되돌릴 길이 없으면 오타 한 번이 영구
 *   기록이 된다. 그래서 최소한의 취소를 함께 연다.
 * ★ **내가 기록한 것만** 지운다. `recorded_by_participant_id` 조건이 소유 확인 그 자체다.
 */
export async function findMyLatestDrop(
  db: AdminDb,
  userId: string,
  now: Date,
): Promise<{
  readonly id: string;
  readonly itemName: string;
  readonly potMeso: number | null;
} | null> {
  /*
    ★ 방 조건이 사라졌다(`findDropTargetRun` 머리말과 같은 이유). 소유 판정은 원래부터
      `recorded_by_participant_id` 가 내 것인지였고 방은 범위 좁히기였을 뿐이므로,
      **지울 수 있는 것이 넓어지지 않는다** — 내가 기록한 것만 지워진다는 규칙은 그대로다.
  */
  const mine = unwrap(
    await db
      .from("party_participants")
      .select("id")
      .eq("user_id", userId)
      .is("left_at", null),
    "내 파티 구성원 조회",
  );
  if (mine.length === 0) return null;

  const rows = unwrap(
    await db
      .from("run_drops")
      .select("id,item_name,sale_amount_meso")
      .eq("week_key", getWeekKey(now))
      .in(
        "recorded_by_participant_id",
        mine.map((row) => row.id),
      )
      .order("created_at", { ascending: false })
      .limit(1),
    "내 드랍 조회",
  );
  const target = rows[0];
  if (target === undefined) return null;
  return {
    id: target.id,
    itemName: target.item_name,
    potMeso: target.sale_amount_meso,
  };
}

/**
 * 드랍 한 건을 지운다. `findMyLatestDrop` 이 소유를 확인한 id 만 넘긴다.
 *
 * ★ 찾기와 지우기를 가른 이유: 그 사이에 "오류 답장이 이미 나갔는가"를 봐야 한다(`handleDropCancel`).
 */
export async function deleteDrop(db: AdminDb, dropId: string): Promise<void> {
  unwrap(
    await db.from("run_drops").delete().eq("id", dropId).select("id"),
    "드랍 삭제",
  );
}
