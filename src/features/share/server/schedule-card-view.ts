import "server-only";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * `!일정` 공유 카드의 **표시 모형** — 그림 · 착지 화면 · 봇 평문이 같은 문자열을 쓴다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-12-28): *"!일정도 !숙제 처럼 카드형식으로 공유하게 바꿔줘"*.
 *
 * `homework-card-view.ts` 와 같은 이유로 한 겹을 둔다.
 *   1. **문자열을 한 번만 만든다.** 범위 라벨(`이번 주` · `내일` · `토요일`), 묶음 헤더의 시각
 *      범위, `클리어한 일정 N개 - 보스 M개` 같은 문구가 봇 평문(`commands.ts` `handleSchedule` 의
 *      링크가 안 나가는 갈래들) · 그림(`card.png`) · 착지 화면(`/s/<토큰>`) 셋에 흩어지면 셋이
 *      다른 말을 하는 날이 온다. 그래서 봇 평문이 쓰던 문구 함수(`scopeLabel` · `clearedSummary` ·
 *      임박 판정)도 **여기로 옮겼고** 봇은 이것을 가져다 쓴다.
 *   2. **폰트 서브셋을 뽑을 수 있다.** `next/og` 는 서브셋에 없는 글자를 **조용히 빈칸**으로
 *      그린다(`og-assets.ts`). 그림에 나가는 글자를 이 모형 한 곳에서 모아야 빠뜨리지 않는다
 *      (`scheduleCardSubsetText`).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 지키는 규칙
 * ─────────────────────────────────────────────────────────────────────────────
 * - 무엇이 "남은 일정"인가는 `partitionMyRuns`(bot-repo) **하나**가 정한다. 여기서 `filter` 를
 *   다시 적지 않는다 — 봇이 "남은 일정이 있다"며 링크를 보냈는데 그림이 "없음"을 그리면 안 된다.
 * - 묶음 경계는 `lib/domain/run-grouping.ts` 의 `groupConsecutiveRuns` 다. 옛 봇 평문 목록의
 *   `groupRuns`(2026-12-28 삭제)가 **그 함수를 그대로 감싼 것**이었고(1:1 대응), 웹 시간표도 같은
 *   함수로 묶는다 — 그래서 묶음 수가 갈라지지 않는다. 시각 범위도 같은 파일의 `formatRunGroupRange` 다.
 * - 묶음 헤더는 **날짜를 언제나 적는다**(`reference = null`). 그림은 카톡 방에 남아 나중에 다시
 *   보이고, 착지 화면은 여러 날을 한 번에 보여 준다 — 시각만 적으면 어느 날인지 알 수 없다.
 * - 범위 라벨(`오늘` · `다음 주`)은 **보는 시각 기준**으로 낸다(`relativeScopeOf`). 토큰은 절대
 *   범위(날짜 · 주차)를 싣고 있으므로, 어제 `!일정 내일` 로 받은 링크를 오늘 열면 `오늘 일정` 이
 *   맞는 말이다. 절대 날짜는 묶음 헤더(그림 · 착지 화면)와 `schedulePeriodNote`(착지 화면)가 말한다.
 * - 담기는 이름은 **토큰 주인의 캐릭터뿐**이다(`MyRun.characterName`). 파티원 이름은 없다.
 */

import { kstWeekdayKo } from "@/components/domain/kst-format";
import { STATUS_LABEL } from "@/components/ui/chip";
import {
  formatIsoWeekdayKo,
  type DayScope,
} from "@/features/bot/lib/command-parse";
import {
  partitionMyRuns,
  type MyRun,
  type RunRange,
} from "@/features/bot/server/bot-repo";
import { getBossEntry } from "@/lib/boss-master";
import {
  formatRunGroupRange,
  groupConsecutiveRuns,
} from "@/lib/domain/run-grouping";
import { addKstDays, DAY_MINUTES, kstDayKey, kstMoment } from "@/lib/time/kst-wallclock";
import { formatKst, getWeekKey } from "@/lib/time/week";
import {
  formatWeekRange,
  weekOffsetFrom,
  weekStartOfKey,
} from "@/lib/time/week-key";
import type { BossDifficultyTier } from "@/types/domain";

// ─────────────────────────────────────────────────────────────────────────────
// 봇 평문과 함께 쓰는 문구 — 원래 `commands.ts` 에 있던 것들
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 24시간 이내 = 임박. 그림·착지 화면은 tertiary 주황(왼쪽 보더 · `임박` 칩)으로 표시한다.
 * 빨강은 실패·취소 전용이라 쓰지 않는다(§4).
 * ★ 2026-12-28 에 `commands.ts` 에서 옮겼다. 거기서는 평문 묶음 헤더의 `⏰` 를 정했는데, 그
 *   목록이 링크로 바뀌어 이제 그림과 착지 화면이 같은 기준을 본다.
 */
export const SOON_MS = 24 * 60 * 60 * 1000;

/** 묶음이 임박인가. 시각 미정이거나 이미 시작한 묶음은 임박이 아니다. */
export function isSoonStart(startAt: Date | null, now: Date): boolean {
  return (
    startAt !== null &&
    startAt.getTime() - now.getTime() <= SOON_MS &&
    startAt.getTime() >= now.getTime()
  );
}

/**
 * 범위를 사람 말로 — `이번 주` · `다음 주` · `오늘` · `내일` · `모레` · `토요일`.
 *
 * ★ 2026-12-28 에 `commands.ts` 의 `scopeLabel` 을 옮긴 것이다(글자 하나 바꾸지 않았다). 봇 제목
 *   (`📅 내일 일정 (…)`)과 그림·착지 화면의 머리가 **같은 함수**를 본다.
 */
export function scheduleScopeLabel(scope: DayScope): string {
  switch (scope.kind) {
    case "day":
      // 표를 두 벌 관리하지 않는다 — 말과 오프셋의 대응은 파서가 갖는다.
      return ["오늘", "내일", "모레"][scope.dayOffset] ?? `${String(scope.dayOffset)}일 뒤`;
    case "weekday":
      return `${formatIsoWeekdayKo(scope.isoWeekday)}요일`;
    default:
      // 오프셋이 늘어나도 문구가 따라오게 계산으로 낸다 — 표를 두 벌 관리하지 않는다.
      if (scope.weekOffset === 0) return "이번 주";
      if (scope.weekOffset === 1) return "다음 주";
      return `${String(scope.weekOffset)}주 뒤`;
  }
}

/**
 * `클리어한 일정 3개 - 보스 7개` — 숨긴 것을 **두 단위로** 센다.
 *
 * 발주 지시(2026-08-22): *"잡은 7건 숨김 보다 / 클리어한 일정2개 - 보스 7개 / 이렇게 해라"*.
 * 이 앱에서 **"일정"과 "보스"는 다른 단위**다. 이어 도는 보스 셋은 한 번 모이는 하나의
 * 약속이고, 결정석 12칸을 소모하는 것은 보스 하나하나다.
 *
 * ★ 묶음 수는 **목록을 그리는 것과 같은 함수**(`groupConsecutiveRuns`)로 센다. 따로 세면
 *   목록에 보이던 묶음 수와 요약의 숫자가 갈라진다. 시각 표기(`reference`)는 묶음 수에
 *   영향을 주지 않으므로 받지 않는다.
 * ★ 2026-12-28 에 `commands.ts` 의 `clearedSummary` 를 옮긴 것이다(문구 그대로).
 */
export function clearedScheduleSummary(cleared: readonly MyRun[]): string {
  const groups = groupConsecutiveRuns(cleared).length;
  return `클리어한 일정 ${String(groups)}개 - 보스 ${String(cleared.length)}개`;
}

/**
 * `이미 깬 캐릭터로 잡힌 일정 2개 - 보스 3개` — 봇은 앞에 `⚠️ ` 를 붙이고, 그림은 주황
 * 띠(배경·아이콘만 주황, 글자는 ink — §4)에 싣는다.
 */
export function alreadyClearedScheduleSummary(runs: readonly MyRun[]): string {
  const groups = groupConsecutiveRuns(runs).length;
  return `이미 깬 캐릭터로 잡힌 일정 ${String(groups)}개 - 보스 ${String(runs.length)}개`;
}

/** 위 경고의 할 일. 어느 일정인지는 웹 시간표가 주황 표식으로 보여 준다. */
export const ALREADY_CLEARED_HINT = "웹 일정표에서 캐릭터를 바꾸거나 빠져 주세요.";

/*
  ⚠️ **넥슨 출처 표기는 이 모형에 없다 — 그림이 그리지 않는다**(발주자 결정 2026-12-28:
     *"출처는 필요없어 어차피 내 웹에서 보는건데"*). `!숙제` 카드와 같은 예외이고, 근거와 대가는
     `schedule-card-image.tsx` 머리말 *"없앤 것"* 에 적었다. 착지 화면(`/s/<토큰>`)은 표기를
     그대로 그린다 — 그쪽은 이 모형이 아니라 페이지 본문이 직접 적는다(숙제 화면과 같은 자리).
*/

// ─────────────────────────────────────────────────────────────────────────────
// 범위 → 라벨 · 기간 표기
// ─────────────────────────────────────────────────────────────────────────────

const DAY_MS = DAY_MINUTES * 60 * 1000;

/**
 * 토큰에서 복원한 **절대** 범위를 보는 시각 기준 **상대** 범위로 — 라벨 전용이다.
 * 조회에는 쓰지 않는다(조회는 절대 범위 그대로 — `fetchMyRuns`).
 *
 * ⚠️ 만료 전의 링크만 여기 오므로(`verifyShareToken`) 오프셋은 0 이상이다: 날짜 범위의 날은
 *    오늘이거나 그 뒤이고, 주 범위의 주는 이번 주이거나 그 뒤다.
 */
export function relativeScopeOf(range: RunRange, now: Date): DayScope {
  switch (range.kind) {
    case "week":
      return {
        kind: "week",
        weekOffset: weekOffsetFrom(range.weekKey, getWeekKey(now)),
      };
    case "day":
      return {
        kind: "day",
        dayOffset: Math.round(
          (kstMoment(range.dayKey, 0).getTime() -
            kstMoment(kstDayKey(now), 0).getTime()) /
            DAY_MS,
        ),
      };
    case "weekday":
      return { kind: "weekday", isoWeekday: range.isoWeekday };
  }
}

/** `이번 주 일정` · `내일 일정` · `토요일 일정`. og 제목과 그림 머리가 함께 쓴다. */
export function scheduleTitle(range: RunRange, now: Date): string {
  return `${scheduleScopeLabel(relativeScopeOf(range, now))} 일정`;
}

/** `12/29(화)` — KST 날짜 하나의 짧은 표기. 시간표 묶음 헤더(`M/d(요일)`)와 같은 꼴이다. */
function formatDay(at: Date): string {
  return `${formatKst(at, "M/d")}(${kstWeekdayKo(at)})`;
}

/**
 * 범위의 **절대 기간** — `12/24(목) ~ 12/30(수)` · `12/29(화)`.
 *
 * ★ 라벨(`내일`)은 보는 시각에 따라 바뀌므로 **변하지 않는 표기**를 함께 둔다. 착지 화면의
 *   제목 밑에 선다. 그림은 이 줄을 그리지 않는다 — 바닥 줄이 출처 표기와 함께 빠졌고
 *   (`schedule-card-image.tsx` 머리말 *"없앤 것"*), 대신 묶음 헤더가 날짜를 **언제나** 적어
 *   (`reference = null`) 그림만 보고도 어느 날 일정인지 알 수 있다.
 */
export function schedulePeriodNote(range: RunRange): string {
  switch (range.kind) {
    case "week":
      return formatWeekRange(range.weekKey);
    case "day":
      // 정오로 찍어 경계에서 흔들리지 않게 한다(`formatKstDayKey` 와 같은 수).
      return formatDay(kstMoment(range.dayKey, DAY_MINUTES / 2));
    case "weekday": {
      /*
        주는 목요일에 시작한다(§1). 목(4)→0일, 금→1 … 수(3)→6일 — `(ISO + 3) % 7` 이 그 오프셋이다.
        정오를 더해 경계에서 흔들리지 않게 한다.
      */
      const dayStart = addKstDays(
        weekStartOfKey(range.weekKey),
        (range.isoWeekday + 3) % 7,
      );
      return formatDay(new Date(dayStart.getTime() + DAY_MS / 2));
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 표시 모형
// ─────────────────────────────────────────────────────────────────────────────

/** 묶음 안 캐릭터 이름이 비었을 때. 옛 봇 평문(`groupRuns`, 2026-12-28 삭제)과 같은 글자다. */
const UNKNOWN_CHARACTER = "캐릭터 미정";

export interface ScheduleCardViewBoss {
  /** `party_runs.id` — 한 묶음에 같은 보스가 두 번 올 수 있어 키는 런 단위다. */
  readonly runId: string;
  /** 아이콘 열쇠. 못 읽었으면 `null` → 줄임말 칩으로 떨어진다. */
  readonly bossDifficultyId: string | null;
  /** `하카` — 아이콘이 없을 때 그 자리를 받는 글자. */
  readonly shortName: string;
  /** `하드 카링` — 착지 화면의 접근명. 마스터에 없으면 줄임말 그대로. */
  readonly koreanName: string;
  /** 아이콘 테두리 색(§4 — 난이도는 색). 모르면 `null`. */
  readonly difficulty: BossDifficultyTier | null;
}

export interface ScheduleCardViewCharacter {
  readonly characterName: string;
  /** 이 묶음에서 이 캐릭터가 도는 보스 — **도는 순서 그대로**. */
  readonly bosses: readonly ScheduleCardViewBoss[];
}

export interface ScheduleCardViewGroup {
  /** 묶음의 첫 런 id. 목록 키. */
  readonly key: string;
  /** `12/31(수) 21:00 ~ 22:00` · `시간미정` — `formatRunGroupRange(group, null)`. */
  readonly range: string;
  /** 파티 이름. 빈 문자열일 수 있다(그때는 적지 않는다). */
  readonly partyName: string;
  /** 24시간 안에 시작하는가(`isSoonStart`) — 옛 평문의 `⏰` 와 같은 기준. */
  readonly soon: boolean;
  /** 캐릭터가 처음 나온 순서. 옛 평문의 `익세 하대 : 무르겨르` 한 줄이 여기 한 칸이다. */
  readonly characters: readonly ScheduleCardViewCharacter[];
}

export interface ScheduleCardView {
  /** `이번 주 일정` — 그림 머리 첫 조각 · 착지 화면 제목. */
  readonly title: string;
  /** `남은 일정 3개` — 남은 것이 있을 때만 그림 머리에 선다. */
  readonly headCountLabel: string;
  /** `보스 7개` */
  readonly headBossLabel: string;
  /** **전부**, 시간순. 그림은 높이 예산만큼 앞에서 자르고, 착지 화면은 다 그린다. */
  readonly groups: readonly ScheduleCardViewGroup[];
  /** 남은 일정이 없을 때의 한마디(`남은 일정이 없습니다.` · `잡힌 일정이 없어요.`). */
  readonly emptyMessage: string | null;
  /** 잡힌 일정이 아예 없을 때의 할 일. */
  readonly emptyDetail: string | null;
  /** `클리어한 일정 N개 - 보스 M개` — 하나도 없으면 `null`. */
  readonly clearedSummary: string | null;
  /** `이미 깬 캐릭터로 잡힌 일정 N개 - 보스 M개` — 없으면 `null`. */
  readonly warning: string | null;
  readonly warningHint: string | null;
  /** 임박 칩 글자 — 앱의 상태 칩(`StatusChip` `soon`)과 같은 낱말. */
  readonly soonLabel: string;
  /**
   * **다 돌았다** — 남은 일정 0 · 이미 깬 캐릭터로 잡힌 일정 0 · 클리어 1 이상. 봇 평문의
   * `일정:완료` 갈래와 같은 조건이다. 그림과 착지 화면은 이때 박수 카드를 그린다
   * (`clap-card-view.ts` `scheduleClapView`, 2026-12-28 발주 *"박수 사진 보내주는거 어떰"*).
   * ★ 이미 깬 캐릭터로 잡힌 일정이 남았으면 **박수가 아니다** — 할 일(캐릭터 바꾸기 · 빠지기)이
   *   남았다. 잡힌 일정이 아예 없어도 박수가 아니다 — 돈 것이 없다(`일정:빈`).
   */
  readonly allCleared: boolean;
}

function viewBoss(run: MyRun): ScheduleCardViewBoss {
  const entry =
    run.bossDifficultyId === null ? undefined : getBossEntry(run.bossDifficultyId);
  return {
    runId: run.runId,
    bossDifficultyId: run.bossDifficultyId,
    shortName: run.shortName,
    koreanName: entry?.koreanName ?? run.shortName,
    difficulty: entry?.difficulty ?? null,
  };
}

/**
 * 묶음 하나를 **캐릭터별로** 접는다 — 이름이 없으면 `캐릭터 미정`, 캐릭터는 처음 나온 순서.
 * 옛 평문은 이것을 `익세 하대 : 무르겨르` 한 줄로 썼고, 그림과 착지 화면은 아이콘 줄 + 이름으로
 * 그린다.
 * ★ 같은 접기를 문자열로 하던 `run-grouping.ts` 의 `groupRuns` 는 마지막 호출처(`!일정` 평문
 *   목록)가 사라져 2026-12-28 에 지웠다. 접기 규칙은 이제 **여기 하나**다. 아이콘 열쇠를 실어야
 *   해서 문자열이 아니라 구조로 돌려준다.
 */
function foldByCharacter(group: readonly MyRun[]): readonly ScheduleCardViewCharacter[] {
  const byCharacter = new Map<string, ScheduleCardViewBoss[]>();
  for (const run of group) {
    const key = run.characterName ?? UNKNOWN_CHARACTER;
    const bosses = byCharacter.get(key) ?? [];
    bosses.push(viewBoss(run));
    byCharacter.set(key, bosses);
  }
  return [...byCharacter].map(([characterName, bosses]) => ({
    characterName,
    bosses,
  }));
}

/**
 * 내 런(범위 안 전부) → 표시 모형. 그림(`card.png`)과 착지 화면(`/s/<토큰>`)이 **같은 인자로**
 * 부른다 — 두 화면이 다른 숫자를 말할 수 없다.
 *
 * @param runs `fetchMyRuns(…, range)` 의 결과 **전부**(클리어 포함). 가르기는 여기서 한다.
 * @param now  임박 판정과 범위 라벨의 기준. 조회 범위에는 쓰지 않는다.
 */
export function buildScheduleCardView(
  runs: readonly MyRun[],
  range: RunRange,
  now: Date,
): ScheduleCardView {
  const { remaining, cleared, alreadyCleared } = partitionMyRuns(runs);

  const groups: ScheduleCardViewGroup[] = groupConsecutiveRuns(remaining).flatMap(
    (group) => {
      const first = group[0];
      if (first === undefined) return [];
      return [
        {
          key: first.runId,
          range: formatRunGroupRange(group, null),
          // 한 묶음은 한 파티의 것이므로(`run-grouping.ts` `sameBundle`) 아무 줄에서 집어도 같다.
          partyName: first.partyName,
          soon: isSoonStart(first.scheduledAt, now),
          characters: foldByCharacter(group),
        },
      ];
    },
  );

  const hasAnyRun = runs.length > 0;
  return {
    title: scheduleTitle(range, now),
    headCountLabel: `남은 일정 ${String(groups.length)}개`,
    headBossLabel: `보스 ${String(remaining.length)}개`,
    groups,
    /*
      **"다 돌았다"와 "잡힌 게 없다"는 다른 사실이다** — 봇 평문의 두 갈래(`일정:완료` ·
      `일정:빈`)와 같은 문구다. "다 돌았다"는 2026-12-28 부터 박수 카드(`allCleared`)가 그리므로
      이 문구가 실제로 그려지는 것은 "잡힌 게 없다"(크롤러가 긁는 사이에 일정이 지워진 경우)와
      이미 깬 캐릭터 경고만 남은 경우다.
    */
    emptyMessage:
      remaining.length > 0
        ? null
        : hasAnyRun
          ? "남은 일정이 없습니다."
          : "잡힌 일정이 없어요.",
    emptyDetail:
      remaining.length > 0 || hasAnyRun
        ? null
        : "웹에서 참가 등록을 하면 여기에 보입니다.",
    clearedSummary: cleared.length === 0 ? null : clearedScheduleSummary(cleared),
    warning:
      alreadyCleared.length === 0 ? null : alreadyClearedScheduleSummary(alreadyCleared),
    warningHint: alreadyCleared.length === 0 ? null : ALREADY_CLEARED_HINT,
    soonLabel: STATUS_LABEL.soon,
    allCleared:
      remaining.length === 0 && alreadyCleared.length === 0 && cleared.length > 0,
  };
}

/**
 * 그림이 접은 것을 말하는 한 줄 — `외 2개` · `외 2개 · 캐릭터 외 1명`.
 *
 * ★ 문구를 그리는 쪽이 아니라 **여기서** 만든다. 서브셋(`scheduleCardSubsetText`)에 들어갈
 *   글자를 이 모듈이 알아야 하기 때문이다 — 숫자는 `og-assets.ts` 의 상시 글자에 있다.
 */
export function scheduleMoreLabel(
  hiddenGroups: number,
  hiddenCharacters: number,
): string | null {
  const parts = [
    hiddenGroups > 0 ? `외 ${String(hiddenGroups)}개` : null,
    hiddenCharacters > 0 ? `캐릭터 외 ${String(hiddenCharacters)}명` : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

/** 그림이 직접 붙이는 기호들(`+N`, 줄임표, 구분점). 서브셋에 반드시 들어가야 한다. */
const FIXED_GLYPHS = "외개캐릭터명+…· ";

/**
 * 그림에 **실제로 나갈 수 있는 글자 전부**. 폰트 서브셋 요청에 그대로 넣는다.
 *
 * ⚠️ 그리는 쪽(`schedule-card-image.tsx`)에 문자열 리터럴을 새로 쓰면 **여기에도 더해야
 *    한다.** 더하지 않으면 그 글자만 빈칸으로 나온다. 서브셋이 조금 넓은 것은 바이트만 늘릴 뿐
 *    아무것도 깨지 않으므로, 그림이 그리지 않는 문구(`emptyDetail` 등)도 넣어 둔다.
 */
export function scheduleCardSubsetText(view: ScheduleCardView): string {
  return [
    FIXED_GLYPHS,
    view.title,
    view.headCountLabel,
    view.headBossLabel,
    view.emptyMessage ?? "",
    view.emptyDetail ?? "",
    view.clearedSummary ?? "",
    view.warning ?? "",
    view.warningHint ?? "",
    view.soonLabel,
    ...view.groups.flatMap((group) => [
      group.range,
      group.partyName,
      ...group.characters.flatMap((character) => [
        character.characterName,
        ...character.bosses.map((boss) => boss.shortName),
      ]),
    ]),
  ].join("");
}
