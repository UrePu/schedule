/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 고정팟 — **"매주 같은 요일 · 같은 시각"** 의 계산부 (2026-12-08)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시: *"고정팟 설정 기능좀 넣어줘"*.
 *
 * 이 파일은 **환경 중립**이다(DB·서버 import 없음). 화면(라벨)과 서버(자동 생성)가 같은
 * 함수를 보고, 자동 생성의 판단부는 DB 를 흉내 낸 가짜로 시험할 수 있다. DB 를 만지는
 * 배선은 `server/fixed-slots.ts` 가 갖는다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 시각의 표현 — **KST 목요일 00:00 기준 (날 수, 분)**
 * ─────────────────────────────────────────────────────────────────────────────
 * `day_offset` = 주간 초기화(목 00:00 KST)로부터의 날 수(목=0 … 수=6),
 * `start_minute` = 그날 KST 00:00 으로부터의 분(0~1439).
 * "매주 목 21:00" 은 KST 벽시계의 약속이라 UTC 로 저장하면 의미가 흐려진다. KST 는 서머타임이
 * 없어(`lib/time/week.ts` 머리말) 이 둘과 주차 키 하나로 절대 시각이 **하나로** 정해진다.
 *
 * ★ 주 경계 계산은 `lib/time/week.ts` · `week-key.ts` 의 함수만 쓴다. 여기서 7일을 다시
 *   더하거나 UTC 로 자르지 않는다(§1 — 주 경계는 한 곳이 소유한다).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * **회차** — 런에 **저장된 값**이다. 시각에서 계산하지 않는다 (2026-12-08 4라운드)
 * ─────────────────────────────────────────────────────────────────────────────
 * 규칙의 런은 **회차**(어느 주의 규칙 시각으로 잡힌 묶음인가)로 묶는다. 수 23:30 묶음(보스 3 ×
 * 30분)은 목 00:00 초기화를 넘어 **두 주차 키**에 걸치므로 주차 키로는 묶을 수 없다(교차 검증 D1).
 * 회차는 **런을 만들 때 런에 찍는다** — `party_runs.fixed_occurrence_week_key`:
 *   · 자동 생성 = 그 주의 주차 키(`createPartyRuns` 의 `fixedOccurrenceWeekKey`);
 *   · 등록 창이 고정을 건 첫 주 = 규칙의 `anchor_week_key`(`createFixedSlotForRuns` 의 연결 UPDATE);
 *   · 일정 상세에서 고정으로 **바꾼** 회차 = 같은 값 — 서버가 화면 블록을 **회차 전체로 펼친 뒤**
 *     (`expandFixedSlotOccurrence` — 시간표는 KST 자정에서 끊고 내가 빠진 보스를 그리지 않으므로 화면
 *     블록은 회차의 일부일 수 있다. 회차는 **시간으로 이어진 덩어리 하나**이고, 그 안에 같은 보스가 두 번
 *     들면(조를 나눠 돌거나 연달아 두 번) 규칙이 나타낼 수 없어 400 이다 — 4라운드) 그 가장 이른 시작의
 *     주차다. 수 23:30 → 목 00:30 회차는 시간표에서
 *     두 주 화면에 나뉘어 보이지만 **어느 쪽에서 눌러도 모든 런에 같은 키**가 찍힌다 — 그것을 가능하게
 *     하는 것이 펼치기다(펼치기 전에는 화면이 그런 블록을 만들지 않아 닿지 않는 약속이었다);
 *   · 전환할 때 **이미 손으로 잡혀 있던 다음 회차**(같은 묶음 · 정확히 같은 시각)를 고정에 넣으면 그
 *     런들 = 기준 주차 + 1(`createFixedSlotForRuns` 의 `absorb` — 흡수).
 * 해제(`unstartedOccurrenceRunIds`) · 경합 뒤 치우기 · 실패한 생성의 반쪽 묶음 치우기 · 만들기 직전의
 * 사전 치우기가 **전부 저장된 키만** 본다. 사람이 런을 며칠을 옮기든 회차는 바뀌지 않는다.
 * ★ 시각에서 계산하던 판정은 세 번 틀렸다 — D1(주차 키로 묶음: 목 00:00 에서 갈림), N1(내림: 10분
 *   앞당긴 첫 보스가 앞 회차로 떨어짐), R1·R2(반올림 ±3.5일: 3.5일 넘게 옮긴 블록이 옆 회차로 묶여
 *   다음 회차 실패의 치우기가 **사람이 옮겨 둔 블록을 지우고**, 해제가 다음 주 블록을 남김). 사람이
 *   옮긴 런의 시각에서 "원래 어느 회차였나" 를 되짚는 식은 어느 폭으로 잡아도 옮긴 폭이 그보다 크면
 *   틀린다. 그래서 정답을 계산하지 않고 **기록한다**.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 자동 생성의 규칙 — **창은 이번 주 + 다음 주**
 * ─────────────────────────────────────────────────────────────────────────────
 *   · 살아 있는지를 **먼저**, 할 일이 없어도 본다(파티 보관 · 묶음 보관 · 남은 보스가 끝난 시즌
 *     보스뿐 → 규칙을 끝낸다). 만들 주가 있을 때만 보면 이미 죽은 규칙의 배지가 최대 일주일 남는다.
 *   · **사람의 일은 규칙을 끝내지 않는다**(3라운드 N2). 만든 사람이 떠났거나 고정한 구성원이 전부
 *     떠난 주는 **그 주만 건너뛰고** 사유를 적는다(`/parties` 경고 줄). 구성원 편집은 뺐던 사람을
 *     같은 사람 id 로 되살리므로, 다시 넣으면 다음 회차부터 이어진다. 필요 없으면 구성원이 해제한다.
 *   · 포인터(`last_materialized_week_key`) 다음 주부터 `이번 주 + 1` 까지를 본다.
 *   · 그 주의 시각이 **지금보다 과거면 만들지 않고 넘긴다**(포인터는 전진). 지난 일정을 뒤늦게
 *     만들면 클리어도 없는 "놓친 일정" 이 시간표에 생기고, 그건 사용자가 잡은 적 없는 일정이다.
 *   · 만들기 전에 그 주를 **비교-교체로 먼저 점유**하고, 점유에 성공한 쪽만 만든다. 크론과 등록
 *     직후 호출이 겹쳐도 한 주는 한 번만 만들어진다.
 *   · 한 주를 만들기 **직전에** 그 회차 키의 남은 런을 먼저 치운다(4라운드 R3 — 키 조회 1번, 대개
 *     0건). 앞선 시도가 남긴 반쪽 묶음이 있으면 그 런과 겹쳐 409 가 나고, 그 주가 "이미 다른 일정이
 *     있어" 로 영영 빠진다. 포인터가 그 주 앞이라는 것(점유에 성공했다)이 곧 그 주가 아직 만들어진
 *     적 없다는 뜻이라, 그 키를 가진 런은 전부 실패한 시도의 잔해다.
 *   · 한 주 만들기가 실패하면:
 *       - 영구 실패(우리 문장의 4xx — 겹침 · 캐릭터 없음 · 갈 사람 없음) → **치우지 않고** 그 주만
 *         건너뛰고 **고정팟 문장**으로 기록한다(`fixedSlotSkipReasonOf`). `createPartyRuns` 의 4xx 는
 *         전부 **첫 INSERT 보다 앞에서** 던져지므로 치울 런이 없다(4라운드 R1 — 예전에는 여기서도
 *         치웠고, 시각 범위로 고른 치우기가 사람이 옮겨 둔 다른 회차의 블록을 지웠다).
 *       - 일시 실패(그 밖의 오류 · 캐릭터 조회 실패) → 그 회차 키의 런을 치우고(반쪽 묶음 금지)
 *         포인터를 **되돌리고** 그 규칙은 이번 호출에서 멈춘다. 다음 시간에 다시 시도하고, 시각이
 *         지나면 위의 "과거면 넘긴다" 가 끝을 낸다. 되돌리기가 지면(다른 호출이 포인터를 이미 넘겼다)
 *         그 주는 잃은 것이라 "다시 시도" 가 아니라 잃었다고 적는다(3라운드 N7).
 *         ⚠️ 결정적인 5xx(매번 같은 이유로 실패)도 회차 시각이 지날 때까지 매시 다시 시도한다 —
 *            규칙당 시간당 `createPartyRuns` 한 번 꼴. 그동안 다음 주 생성이 밀리지만 회차보다 한 주
 *            앞서 만드는 창이라 잃는 주는 없다(3라운드 N8, 수용).
 *         ⚠️ DB 가 통째로 끊겨 치우기 · 되돌리기 · 기록이 **모두** 실패하면 반쪽 묶음이 남고 포인터도
 *            그 주에 남는다 — 그 주는 다시 시도되지 않으므로 사전 치우기도 닿지 않는다. 남은 런은
 *            시간표에 보이고(고정 배지) 구성원이 지울 수 있다. 막을 길이 없어 수용한다. 되돌리기만
 *            실제로는 들어갔다면(응답만 끊겼다) 다음 시간의 사전 치우기가 그 잔해를 회수한다.
 *   · 이 판단부는 **절대 던지지 않는다.** 크론의 한 단계라서, 규칙 하나의 실패가 다른 규칙과
 *     동기화 응답을 막으면 안 된다.
 *   · 규칙이 끝날 때 **이미 만들어 둔 다음 주 런은 남긴다.** 실제로 잡힌 일정이고 구성원이 지울
 *     수 있다. 시작 전 회차를 치우는 것은 사람이 누른 "고정 해제"(`endFixedSlot`) 하나뿐이다.
 */

import { DEFAULT_RUN_MINUTES, GROUP_GAP_MS } from "@/lib/domain/run-grouping";
import { DAY_MINUTES, formatDayMinute } from "@/lib/time/kst-wallclock";
import { formatKst, getWeekKey, getWeekStart } from "@/lib/time/week";
import {
  shiftWeekKey,
  weekOffsetFrom,
  weekStartOfKey,
} from "@/lib/time/week-key";
import type { WeekKey } from "@/types/domain";

import type {
  FixedSlotBrief,
  FixedSlotConvertExpected,
  FixedSlotConvertRequest,
  FixedSlotSkipNote,
} from "../types";
import { pickRunCharacterId } from "./run-defaults";

const MINUTE_MS = 60_000;

/**
 * `day_offset` → 한국어 요일. **0 이 목요일**이다(주간 초기화가 왼쪽 끝 — 시간표 열 순서와 같다).
 * ISO 요일 배열(`kst-format.ts` 의 `월…일`)을 그대로 쓰면 3칸 밀린 요일을 말하게 된다.
 */
export const FIXED_SLOT_WEEKDAY_LABELS = [
  "목",
  "금",
  "토",
  "일",
  "월",
  "화",
  "수",
] as const;

/** 자동 생성 창 — 이번 주에서 **몇 주 앞까지** 만드는가. 브리프: 이번 주 + 다음 주. */
export const FIXED_SLOT_HORIZON_WEEKS = 1;

/** 건너뛴 이유의 최대 길이 — DB CHECK(`party_fixed_slots_last_skip_reason_length`)와 같다. */
export const FIXED_SLOT_SKIP_REASON_MAX = 300;

/** 규칙의 시각 부분. */
export interface FixedSlotTime {
  /** KST 목요일 00:00 으로부터의 날 수(목=0 … 수=6). */
  readonly dayOffset: number;
  /** 그날 KST 00:00 으로부터의 분(0~1439). */
  readonly startMinute: number;
}

/**
 * 절대 시각 → 그 시각이 속한 주 안의 `(날 수, 분)`.
 *
 * ★ 초·밀리초는 **버린다**(분 단위 약속이다). 등록 창은 분 단위 시각만 보내지만, 서버가 받은
 *   값을 그대로 믿지 않는다.
 */
export function fixedSlotTimeOf(at: Date): FixedSlotTime {
  const minutes = Math.floor(
    (at.getTime() - getWeekStart(at).getTime()) / MINUTE_MS,
  );
  return {
    dayOffset: Math.floor(minutes / DAY_MINUTES),
    startMinute: minutes % DAY_MINUTES,
  };
}

/**
 * 시작 시각 → 규칙의 **시각 부분과 기준 주차**(`anchor_week_key` = 첫 회차 키).
 *
 * ★ 등록(`createFixedSlotForRuns`)과 전환(`planFixedSlotConversion`)이 **이 함수 하나**로 정한다.
 *   둘이 따로 `fixedSlotTimeOf` · `getWeekKey` 를 부르면, 한쪽만 고쳐지는 날 전환으로 만든 규칙의
 *   첫 회차 키가 그 규칙의 기준 주차와 갈라진다(해제 · 치우기가 그 키만 본다 — 머리말 "회차").
 */
export function fixedSlotAnchorOf(startsAt: Date): {
  readonly time: FixedSlotTime;
  readonly weekKey: WeekKey;
} {
  return { time: fixedSlotTimeOf(startsAt), weekKey: getWeekKey(startsAt) };
}

/** 규칙 시각이 주 시작(목 00:00 KST)에서 몇 분 뒤인가. */
function slotOffsetMinutes(slot: FixedSlotTime): number {
  return slot.dayOffset * DAY_MINUTES + slot.startMinute;
}

/** 주차 키 + `(날 수, 분)` → 그 주의 그 시각(절대 시각). */
export function fixedSlotInstant(weekKey: WeekKey, slot: FixedSlotTime): Date {
  return new Date(
    weekStartOfKey(weekKey).getTime() + slotOffsetMinutes(slot) * MINUTE_MS,
  );
}

/** 해제가 보는 런 한 줄(규칙에 묶인 `party_runs` 행). */
export interface FixedSlotRunRow {
  readonly id: string;
  /**
   * **저장된 회차**(`party_runs.fixed_occurrence_week_key` — 머리말 "회차"). 규칙에 묶인 런에는
   * 언제나 있다(DB 짝 CHECK). `null` 이면 어느 회차인지 모르는 런이라 **건드리지 않는다**.
   */
  readonly occurrenceWeekKey: string | null;
  /** `null` = 사람이 시각을 지운 런. 그 회차는 남긴다(사람이 손댔다). */
  readonly scheduledAt: Date | null;
  readonly cancelled: boolean;
}

/**
 * "고정 해제" 가 치울 런 — **첫 보스가 아직 시작하지 않은 회차**의, 취소되지 않은 런 전부.
 * 입력은 (저장된 회차 키, 시작 시각) 뿐이다 — 규칙 시각으로 회차를 계산하지 않는다(머리말 "회차").
 *
 * ★ 런마다 `scheduled_at > now` 로 자르지 않는다 — 21:00 회차를 21:30 에 풀면 지금 돌고 있는
 *   파티의 남은 보스가 사라진다. 회차 하나에 런이 하나라도 시작했으면 그 회차는 통째로 남긴다.
 * ★ 묶는 단위는 **저장된 회차 키**다. 수 23:30 회차가 목 00:00 을 넘어도(D1), 사람이 블록을 며칠
 *   옮겨도(R2) 같은 회차의 런은 같은 키를 갖는다. 그래서 "첫 시작" 은 그 회차의 **실제 가장 이른
 *   시각**이고 — 늦춰 옮겨 이미 돈 블록은 남고, 그 뒤에 만들어진 다음 회차는 통째로 치워진다.
 * ★ 취소된 런도 "첫 시작" 계산에는 넣는다 — 시각이 지났으면 그 회차는 이미 시작했다.
 */
export function unstartedOccurrenceRunIds(
  runs: readonly FixedSlotRunRow[],
  now: Date,
): string[] {
  const firstStart = new Map<string, number>();
  for (const run of runs) {
    if (run.occurrenceWeekKey === null) continue;
    const at =
      run.scheduledAt === null
        ? Number.NEGATIVE_INFINITY
        : run.scheduledAt.getTime();
    const seen = firstStart.get(run.occurrenceWeekKey);
    if (seen === undefined || at < seen) {
      firstStart.set(run.occurrenceWeekKey, at);
    }
  }
  return runs
    .filter((run) => {
      if (run.cancelled || run.occurrenceWeekKey === null) return false;
      const first = firstStart.get(run.occurrenceWeekKey);
      return first !== undefined && first > now.getTime();
    })
    .map((run) => run.id);
}

/** `목 21:00` — 요일 + 24시간 시각. */
export function fixedSlotClockLabel(slot: FixedSlotTime): string {
  const weekday = FIXED_SLOT_WEEKDAY_LABELS[slot.dayOffset] ?? "?";
  return `${weekday} ${formatDayMinute(slot.startMinute)}`;
}

/** `매주 목 21:00` — 화면이 고정팟을 부르는 한 줄. */
export function describeFixedSlot(slot: FixedSlotTime): string {
  return `매주 ${fixedSlotClockLabel(slot)}`;
}

/**
 * 같은 묶음에 이미 활성 규칙이 있을 때의 거절 문장 — 등록 라우트의 사전 확인과 저장 시 23505 가
 * **같은 문장**을 쓴다. `null` 이면 기존 규칙을 읽지 못한 경우다(시각 없이 말한다).
 */
export function fixedSlotTakenMessage(existing: FixedSlotTime | null): string {
  const label = existing === null ? "" : `(${describeFixedSlot(existing)})`;
  return `이 묶음에는 이미 고정팟${label}이 걸려 있습니다. 다른 시각으로 고정하려면 그 일정에서 먼저 고정 해제를 해 주세요.`;
}

/** 표 행(활성 규칙) → 화면 타입. `ended_at` 이 있으면 `null`(해제된 규칙의 런은 배지가 없다). */
export function toFixedSlotBrief(row: {
  readonly id: string;
  readonly day_offset: number;
  readonly start_minute: number;
  readonly ended_at: string | null;
}): FixedSlotBrief | null {
  if (row.ended_at !== null) return null;
  return {
    id: row.id,
    dayOffset: row.day_offset,
    startMinute: row.start_minute,
  };
}

/**
 * 표 행 → `/parties` 경고 재료. **건너뛴 회차가 이번 주 이상일 때만** 싣는다 — 지난 회차의
 * 건너뜀은 이미 지나간 일이라 경고할 것이 없다. 주차 키는 0 채움이라 문자열 비교가 시간 순서다.
 */
export function toFixedSlotSkipNote(
  row: {
    readonly last_skipped_week_key: string | null;
    readonly last_skip_reason: string | null;
  },
  currentWeekKey: WeekKey,
): FixedSlotSkipNote | null {
  if (row.last_skipped_week_key === null || row.last_skip_reason === null) {
    return null;
  }
  if (row.last_skipped_week_key < currentWeekKey) return null;
  return { weekKey: row.last_skipped_week_key, reason: row.last_skip_reason };
}

/** `12/17 자동으로 잡지 못함 — 사유` — 주차 키는 사람이 읽는 말이 아니라 그 회차의 날짜로 적는다. */
export function describeFixedSlotSkip(
  slot: FixedSlotTime,
  skip: FixedSlotSkipNote,
): string {
  const day = formatKst(fixedSlotInstant(skip.weekKey, slot), "M/d");
  return `${day} 자동으로 잡지 못함 — ${skip.reason}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 계획 — 어느 주를 건너뛰고 어느 주를 만드는가 (순수 함수)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 한 규칙에 대해 할 일 하나.
 *
 * - `skip_past` — 포인터를 `weekKey` 까지 **만들지 않고** 옮긴다(그 사이 `weeks` 주는 시각이 이미 지났다).
 *   지난 주들은 언제나 미래 주보다 앞에 있으므로 **한 단계로 접는다** — 크론이 몇 주 멈췄다 돌아와도
 *   비교-교체가 한 번이다.
 * - `create` — 그 주를 점유하고 `scheduledAt` 에 만든다.
 */
export type FixedSlotStep =
  | {
      readonly kind: "skip_past";
      readonly weekKey: WeekKey;
      readonly weeks: number;
    }
  | {
      readonly kind: "create";
      readonly weekKey: WeekKey;
      readonly scheduledAt: Date;
    };

/**
 * 포인터 다음 주부터 `이번 주 + horizon` 까지의 계획.
 *
 * ★ "지났다" 는 `scheduledAt <= now` 다. 같은 순간은 이미 시작한 일정이라 만들지 않는다.
 * ★ 포인터가 창보다 앞서 있으면(미래 주에 처음 잡은 규칙) 빈 배열이다 — 시간이 그 주를 지나야 일이 생긴다.
 */
export function planFixedSlotWeeks(
  lastMaterializedWeekKey: WeekKey,
  slot: FixedSlotTime,
  now: Date,
  horizonWeeks: number = FIXED_SLOT_HORIZON_WEEKS,
): readonly FixedSlotStep[] {
  const target = shiftWeekKey(getWeekKey(now), horizonWeeks);
  const gap = weekOffsetFrom(target, lastMaterializedWeekKey);
  if (gap <= 0) return [];

  const steps: FixedSlotStep[] = [];
  let pastWeeks = 0;
  let lastPast: WeekKey | null = null;
  for (let offset = 1; offset <= gap; offset += 1) {
    const weekKey = shiftWeekKey(lastMaterializedWeekKey, offset);
    const scheduledAt = fixedSlotInstant(weekKey, slot);
    if (scheduledAt.getTime() <= now.getTime()) {
      pastWeeks += 1;
      lastPast = weekKey;
      continue;
    }
    if (lastPast !== null) {
      steps.push({ kind: "skip_past", weekKey: lastPast, weeks: pastWeeks });
      lastPast = null;
      pastWeeks = 0;
    }
    steps.push({ kind: "create", weekKey, scheduledAt });
  }
  if (lastPast !== null) {
    steps.push({ kind: "skip_past", weekKey: lastPast, weeks: pastWeeks });
  }
  return steps;
}

// ─────────────────────────────────────────────────────────────────────────────
// 살아 있는가 · 한 주치의 입력 — 저장된 규칙 × 지금의 파티 (순수 함수)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 규칙을 **끝내는** 사유 — 다음 주에도 그대로이고, 기다려도 돌아오지 않는 일만. 이미 만들어 둔
 * 런은 남긴다(머리말).
 *
 *   · `party_archived` · `bundle_archived` — 파티·묶음이 보관됐다(행이 없어도 같다).
 *   · `no_bosses` — 저장된 보스가 전부 끝난 시즌 보스다(끝난 시즌 보스는 돌아오지 않는다).
 *
 * ★ 3라운드(N2): **만든 사람 이탈 · 고정 구성원 전원 이탈은 끝내는 사유가 아니다** — 그 주만
 *   건너뛰는 사유다(`FixedSlotPeopleSkip`). 규칙은 사람 id 를 저장하고, 구성원 편집
 *   (`updatePartyRoster`)은 뺐던 사람을 같은 사람 id 의 행으로 되살린다. 그래서 잠깐 뺐다 넣는
 *   편집이 규칙을 영영 끝내서는 안 되고, 끝나도 사용자에게 알리는 신호가 없었다. 건너뛴 주는
 *   `/parties` 경고 줄이 사유를 말하고, 필요 없으면 구성원이 직접 해제한다.
 */
export type FixedSlotEndReason = "party_archived" | "bundle_archived" | "no_bosses";

export type FixedSlotLiveness = "alive" | FixedSlotEndReason;

/** 규칙이 끝난 이유를 사람이 읽는 말로 — 등록 직후 토스트가 쓴다. */
export function describeFixedSlotEndReason(reason: FixedSlotEndReason): string {
  switch (reason) {
    case "party_archived":
      return "파티가 보관돼 고정팟이 끝났습니다.";
    case "bundle_archived":
      return "이 보스 묶음이 보관돼 고정팟이 끝났습니다.";
    case "no_bosses":
      return "남은 보스가 시즌이 끝난 보스뿐이라 고정팟이 끝났습니다.";
  }
}

/** 그 주만 건너뛰는 **사람 쪽** 사유(3라운드 N2). 다시 들어오면 다음 회차부터 이어진다. */
export type FixedSlotPeopleSkip = "owner_left" | "no_participants";

/** 만든 사람이 파티에 없는 주의 기록 문장. 자동 생성은 이 사람 이름으로 하므로 그 주를 만들 수 없다. */
export const FIXED_SLOT_OWNER_LEFT_REASON =
  "만든 사람이 파티를 떠나 있습니다. 다시 들어오면 다음 회차부터 이어서 잡히고, 필요 없으면 고정 해제해 주세요.";

/** 고정한 구성원이 하나도 파티에 없는 주의 기록 문장. */
export const FIXED_SLOT_NO_PARTICIPANTS_REASON =
  "고정한 구성원이 모두 파티를 떠나 있습니다. 다시 들어오면 다음 회차부터 이어서 잡히고, 필요 없으면 고정 해제해 주세요.";

/** `resolveFixedSlotWeek` 의 결과. `end` 면 **규칙을 끝내고**, `skip` 이면 **그 주만** 건너뛴다. */
export type FixedSlotWeekInput =
  | {
      readonly kind: "ok";
      /** 저장된 순서 그대로, 끝난 시즌 보스만 뺀 것. */
      readonly bossDifficultyIds: readonly string[];
      /** 저장된 사람 ∩ 지금 구성원. 입장 인원도 이 수다. */
      readonly participantPersonIds: readonly string[];
    }
  | { readonly kind: "end"; readonly reason: Extract<FixedSlotEndReason, "no_bosses"> }
  | {
      readonly kind: "skip";
      readonly cause: FixedSlotPeopleSkip;
      /** 기록에 남길 문장(`FIXED_SLOT_OWNER_LEFT_REASON` · `FIXED_SLOT_NO_PARTICIPANTS_REASON`). */
      readonly reason: string;
    };

/**
 * 저장된 규칙을 **그 주의 파티**에 맞춘다. 순서: 보스 → 만든 사람 → 구성원.
 *
 * ★ 보스 = 저장된 순서 그대로, **끝난 시즌 보스만 뺀다** — `createPartyRuns` 는 그 보스가 하나라도
 *   섞이면 통째로 거절하므로, 빼지 않으면 남은 보스까지 그 주에 못 잡는다. 다 빠지면 **규칙을
 *   끝낸다**(끝난 시즌 보스는 돌아오지 않는다).
 * ★ 만든 사람이 지금 구성원이 아니면 그 주는 **건너뛴다** — 자동 생성은 그 사람 이름으로 하고,
 *   `createPartyRuns` 는 구성원만 받는다.
 * ★ 참가자 = 저장된 사람 ∩ 지금 구성원. 떠난 사람의 이름으로 일정을 만들면 그 사람 시간표에는
 *   안 보이는데(떠난 참가자 행) 인원수만 늘어 1/n 이 틀린다(§1 — 입장 인원으로 나눈다).
 *   교집합이 비면 그 주는 **건너뛴다** — 끝내지 않는다(`FixedSlotEndReason` 머리말: 다시 들어오면
 *   같은 사람 id 라 다음 회차부터 이어진다).
 */
export function resolveFixedSlotWeek(
  stored: {
    readonly ownerUserId: string;
    readonly bossDifficultyIds: readonly string[];
    readonly participantPersonIds: readonly string[];
  },
  currentMemberPersonIds: ReadonlySet<string>,
  isRetired: (bossDifficultyId: string) => boolean,
): FixedSlotWeekInput {
  const bossDifficultyIds = stored.bossDifficultyIds.filter(
    (bossId) => !isRetired(bossId),
  );
  if (bossDifficultyIds.length === 0) {
    return { kind: "end", reason: "no_bosses" };
  }
  if (!currentMemberPersonIds.has(stored.ownerUserId)) {
    return { kind: "skip", cause: "owner_left", reason: FIXED_SLOT_OWNER_LEFT_REASON };
  }
  const participantPersonIds = intersectFixedSlotParticipants(
    stored.participantPersonIds,
    currentMemberPersonIds,
  );
  if (participantPersonIds.length === 0) {
    return {
      kind: "skip",
      cause: "no_participants",
      reason: FIXED_SLOT_NO_PARTICIPANTS_REASON,
    };
  }
  return { kind: "ok", bossDifficultyIds, participantPersonIds };
}

/** 살아 있는지 판정에 드는 사실 — 서버가 규칙 여럿 몫을 **한 번에** 모아 온다. */
export interface FixedSlotLivenessFacts {
  /** 파티 행이 있고 보관되지 않았다. */
  readonly partyAlive: boolean;
  /** 묶음 행이 있고 보관되지 않았다. */
  readonly bundleAlive: boolean;
}

/**
 * 규칙이 아직 살아 있는가. 순서가 곧 우선순위다(파티 → 묶음 → 보스).
 *
 * ★ **구성원은 보지 않는다**(3라운드 N2). 사람 쪽 사정은 끝내는 사유가 아니라 그 주의 건너뛰기라
 *   만들 때(`resolveFixedSlotWeek`) 본다. 그래서 매시 경로에 참가자 조회가 없다 — 규칙 여럿의
 *   구성원을 한 번에 읽다 PostgREST 행 상한(1,000)에 잘려 멀쩡한 규칙을 끝내던 길(N3)도 함께 없다.
 */
export function judgeFixedSlotLiveness(
  slot: { readonly bossDifficultyIds: readonly string[] },
  facts: FixedSlotLivenessFacts,
  isRetired: (bossDifficultyId: string) => boolean,
): FixedSlotLiveness {
  if (!facts.partyAlive) return "party_archived";
  if (!facts.bundleAlive) return "bundle_archived";
  if (slot.bossDifficultyIds.every((bossId) => isRetired(bossId))) {
    return "no_bosses";
  }
  return "alive";
}

/**
 * 그 주에 **만든 사람이 데려갈 캐릭터** — 등록 창과 같은 규칙(`pickRunCharacterId`)이다.
 *
 * 폴백 순서(3라운드 N4에서 다시 적음):
 *   ① `preferredCharacterId` — 묶음 지정 → 파티 기본값 → 본캐(서버 `loadMyRunCharacterId`, 추적 확인 전).
 *   ② ①이 **없을 때만**(조회는 성공했는데 셋 다 비었다) `storedCharacterId` — 등록 때 데려간 캐릭터.
 *   ③ 고른 값이 추적 목록에 없으면 추적 목록의 첫 캐릭터(본캐가 맨 앞) — 등록 창과 같다.
 *   ④ 추적 목록이 비었으면 `null` — 어떤 캐릭터도 서버 검사(`requireOwnedTrackedCharacter`)를 통과할
 *      수 없으므로 그 주를 건너뛴다.
 *
 * ★ **조회 실패는 여기까지 오지 않는다.** 추적 목록이나 묶음·파티 지정을 읽지 못하면 서버가 그 주를
 *   일시 실패로 다룬다(포인터를 되돌려 다음 시간에 다시). 예전에는 실패를 "없음" 으로 접어 그 주가
 *   본캐로 조용히 잡혔다 — 묶음에 부캐를 지정해 둔 사람에게는 틀린 캐릭터의 일정이다(N4).
 */
export function resolveFixedSlotCharacter(input: {
  readonly trackedCharacterIds: readonly string[];
  readonly preferredCharacterId: string | null;
  readonly storedCharacterId: string | null;
}): string | null {
  return pickRunCharacterId(
    input.trackedCharacterIds,
    input.preferredCharacterId ?? input.storedCharacterId,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 참가자 · 전환 — 이미 잡힌 블록을 고정팟으로 (순수 함수)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 고정팟 참가자 = 넘겨받은 사람 ∩ **지금 구성원** — 넘겨받은 순서 그대로, 중복은 접는다.
 *
 * ★ 세 길이 **이 함수 하나**를 지난다: 등록(`fixedParticipantsOf` — 고른 사람), 전환(같은 함수 —
 *   이 블록의 `going` 합집합), 매주 만들기(`resolveFixedSlotWeek` — 저장된 사람). 판정이 셋이면
 *   "등록은 통과했는데 매주 건너뛴다" 같은 어긋남이 생긴다.
 */
export function intersectFixedSlotParticipants(
  requested: readonly string[],
  currentMemberPersonIds: ReadonlySet<string>,
): string[] {
  return [...new Set(requested)].filter((personId) =>
    currentMemberPersonIds.has(personId),
  );
}

/**
 * 고정팟 규칙 한 개가 담는 보스의 상한 — DB CHECK `cardinality(boss_difficulty_ids) between 1 and 24`.
 * 전환 라우트의 본문 상한(`runIds.max`)도 이 값이다 — 숫자를 두 곳에 적지 않는다.
 */
export const FIXED_SLOT_MAX_BOSSES = 24;

/**
 * 고정팟 참가자의 상한 — DB CHECK `cardinality(participant_person_ids) <= 24`(교차 검증 D8). 넘긴 채
 * 저장하면 23514 가 영문 제약 위반 500 으로 나갔다. 저장 **전에** 한국어 400 으로 막는다
 * (`server/fixed-slots.ts` 의 `fixedParticipantsOf`).
 */
export const FIXED_SLOT_MAX_PARTICIPANTS = 24;

/**
 * 회차에 **같은 보스가 두 번** 든다(교차 검증 D7 · 4라운드). 펼치기는 시간만 보므로(같은 묶음 · 30분 이내) 같은
 * 묶음을 두 조로 나눠 돌거나 한 조가 연달아 두 번 돌면 한 회차에 같은 보스가 두 번 든다. 규칙은 보스 목록 하나와
 * 사람 목록 하나뿐이라 그런 일정을 **나타낼 수 없다** — 그래서 막는다. 문장은 사실만 말한다: 무엇이 있어서(같은
 * 묶음 일정이 30분 안에 한 번 더) 왜 안 되는지(고정팟 하나로 나타낼 수 없다).
 * ★ "누가 걸면 된다" 류의 행동 약속을 넣지 않는다. 3라운드 문장 "각 일정의 다른 참가자가 자기 블록에서 걸면
 *   따로 고정됩니다" 는 거짓이었다 — 한 묶음에 활성 규칙은 하나라 "따로" 두 번은 안 되고, 같은 조가 연달아 두
 *   번 도는 일정에는 "다른 참가자" 가 없다.
 */
export const FIXED_SLOT_DUPLICATE_BOSS_MESSAGE =
  "같은 묶음 일정이 30분 안에 이어서 한 번 더 잡혀 있어(같은 보스가 두 번) 고정할 수 없습니다. 조를 나눠 돌거나 연달아 두 번 도는 일정은 고정팟 하나로 나타낼 수 없습니다.";

/**
 * 회차가 지난 주에 시작했다(교차 검증 D6 · 3라운드 E6). 화면은 지난 주 블록에서 버튼을 감추므로 이 문장을
 * 받는 사람은 거의 언제나 **이번 주 화면의 목 00:00 블록**(지난 주 수 23:30 에 시작한 회차의 뒤 절반)에서
 * 누른 사람이다. 예전 문장 "이번 주 일정에서 걸어 주세요" 는 바로 그 사람에게 할 일이 없는 말이었다 — 그
 * 블록이 이미 이번 주 일정이다. 그래서 왜 안 되는지(시작이 목 00:00 이전)와 실제로 할 수 있는 일(다음 회차를
 * 잡을 때 고정 체크)을 말한다.
 */
export const FIXED_SLOT_PAST_WEEK_MESSAGE =
  "지난 주차(목 00:00 이전)에 시작한 일정이라 고정할 수 없습니다. 다음 회차를 잡을 때 고정을 체크해 주세요.";

/** 회차의 보스가 규칙 상한을 넘는다 — 전환 라우트의 본문 상한 문장과 같다. */
export const FIXED_SLOT_TOO_MANY_BOSSES_MESSAGE = `한 번에 고정할 수 있는 보스는 ${String(FIXED_SLOT_MAX_BOSSES)}개까지입니다.`;

/**
 * 전환이 보는 런 한 줄 — 서버가 `party_runs` 에서 읽은 것. 서버는 **같은 파티 · 같은 묶음 · 취소되지
 * 않음 · 시각 있음**만 넘긴다(`expandFixedSlotOccurrence` 의 후보 조건).
 */
export interface FixedSlotConversionRun {
  readonly runId: string;
  readonly runNo: number;
  readonly bossDifficultyId: string;
  readonly scheduledAt: Date;
  /** `party_runs.duration_minutes`. `null` = 정하지 않음 → `DEFAULT_RUN_MINUTES`(시간표와 같은 접기). */
  readonly durationMinutes: number | null;
}

/** 전환이 보는 신청 한 줄(`run_signups` + `party_participants`). `going` 만 쓴다(`planFixedSlotConversion`). */
export interface FixedSlotConversionSignup {
  readonly signupId: string;
  readonly runId: string;
  /** `run_signups.status`. 미정 · 불참은 규칙에 넣지 않는다. */
  readonly status: "going" | "maybe" | "declined";
  /** `party_participants.user_id ?? guest_id` — 규칙이 저장하는 사람 id(`loadCurrentMemberIds` 와 같은 정의). */
  readonly personId: string;
  /** 요청자 본인의 신청인가. 규칙의 캐릭터 **폴백**을 고르는 데만 쓴다. */
  readonly isRequester: boolean;
  readonly characterId: string | null;
  /** 신청 순서 — `run_signups.created_at`(ISO). 같으면 `signupId`. */
  readonly signedAt: string;
}

/** `planFixedSlotConversion` 의 결과 — 서버가 `createFixedSlotForRuns` 에 그대로 넘긴다. */
export interface FixedSlotConversionPlan {
  /** 시작 시각 오름차순(같으면 번호) — 보스 순서가 이 순서에서 나온다. */
  readonly runs: readonly FixedSlotConversionRun[];
  /** 가장 이른 시작. 요일·시각과 첫 회차 키가 여기서 나온다. */
  readonly startsAt: Date;
  /** 규칙의 시각 부분과 **첫 회차 키**(`fixedSlotAnchorOf`). 이 회차의 모든 런에 이 키가 찍힌다. */
  readonly anchor: ReturnType<typeof fixedSlotAnchorOf>;
  /** 이 회차의 보스 — 런 순서대로. 중복은 이 함수 앞에서 거절된다(`fixedSlotConversionProblem` — D7). */
  readonly bossDifficultyIds: readonly string[];
  /**
   * `going` 신청의 합집합(런 순서 → 신청 순서). **지금 구성원과의 교집합은 아직 아니다** — 저장 직전에
   * `intersectFixedSlotParticipants` 가 낸다(등록과 같은 자리 · 같은 함수).
   */
  readonly participantPersonIds: readonly string[];
  /** 요청자의 신청 중 처음 나오는 캐릭터. 없으면 `null`(매주 다시 정하므로 폴백일 뿐이다). */
  readonly characterId: string | null;
}

/** 런 정렬 — 서버 목록(`schedule-repo` 의 `compareRuns`)과 같은 기준: 시작 시각 → 번호. */
function compareConversionRuns(
  a: FixedSlotConversionRun,
  b: FixedSlotConversionRun,
): number {
  return (
    a.scheduledAt.getTime() - b.scheduledAt.getTime() ||
    a.runNo - b.runNo ||
    a.runId.localeCompare(b.runId)
  );
}

function compareSignups(
  a: FixedSlotConversionSignup,
  b: FixedSlotConversionSignup,
): number {
  return (
    a.signedAt.localeCompare(b.signedAt) || a.signupId.localeCompare(b.signupId)
  );
}

/**
 * 명단 · 흡수 판정이 보는 신청 한 줄 — 런 · 상태 · 사람 · 요청자 여부만. 서버는 `FixedSlotConversionSignup` 을
 * 그대로 넘긴다(그 타입이 이 모양을 만족한다). `going` 만 쓴다.
 */
export type FixedSlotGoingSignup = Pick<
  FixedSlotConversionSignup,
  "runId" | "status" | "personId" | "isRequester"
>;

/**
 * `expandFixedSlotOccurrence` 의 결과. `changed` = 그사이 일정이 바뀌었다(서버 409) — 시드가 후보에 없거나
 * (취소 · 지움 · 시각 지움 · 묶음이 다름) 시드가 한 덩어리로 이어지지 않는다(누가 옮겼다).
 */
export type FixedSlotOccurrenceExpansion =
  | { readonly kind: "ok"; readonly runs: readonly FixedSlotConversionRun[] }
  | { readonly kind: "changed" };

const NO_PEOPLE: ReadonlySet<string> = new Set();

function runEndMs(run: FixedSlotConversionRun): number {
  return (
    run.scheduledAt.getTime() +
    (run.durationMinutes ?? DEFAULT_RUN_MINUTES) * MINUTE_MS
  );
}

/** 런 id → 그 런의 `going` 사람 집합. */
function goingPeopleByRun(
  signups: readonly FixedSlotGoingSignup[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const byRun = new Map<string, Set<string>>();
  for (const signup of signups) {
    if (signup.status !== "going") continue;
    const bucket = byRun.get(signup.runId);
    if (bucket === undefined) byRun.set(signup.runId, new Set([signup.personId]));
    else bucket.add(signup.personId);
  }
  return byRun;
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * **화면 블록 → 회차 전체** (교차 검증 D1 · D2 — 2라운드, 4라운드에 이 모양으로 되돌림)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * **회차 = 같은 파티 · 같은 묶음 · 취소되지 않은 런 중, 시드를 품고 시간으로 이어진 덩어리 하나.** 후보를
 * 시각순으로 놓고, 다음 런이 덩어리에서 **가장 늦은 끝** 뒤 `GROUP_GAP_MS` 안에 시작하면 붙는다. 그것뿐이다 —
 * 날짜도, 보스도, 신청(누가 가는지)도 보지 않는다.
 *
 * 화면 블록은 회차가 **아니다.** 시간표는 두 가지 이유로 회차의 일부만 그린다:
 *   · 보는 사람이 `going` 인 런만 읽는다(`timetable-repo` 의 조회 조건) — 2번 보스에서 빠진 사람의
 *     블록은 [1, 3] 이다. 그대로 규칙에 넣으면 **2번 보스가 파티 전원의 다음 주에서 사라진다**(D1).
 *   · KST 날짜가 바뀌면 끊고(`groupConsecutiveRuns` 의 2번 조건) 주차별로 읽는다 — 금 23:40 · 토 00:00 ·
 *     토 00:20 은 블록 둘이고, 수 23:30 → 목 00:30 은 **두 주 화면**에 나뉜다(D2).
 * 그래서 서버가 요청 id(시드)에서 **회차를 다시 펼친다**. 미리보기 · 저장 · 흡수가 **이 함수 하나**를 지난다 —
 * 셋이 다르게 펼치면 확인창이 말한 회차와 저장된 회차가 갈린다.
 *
 * ★ **고정팟 규칙이 나타낼 수 없는 일정은 추정하지 않고, 막거나 보여 준다**(4라운드). 규칙은 보스 목록 하나와
 *   사람 목록 하나뿐이다.
 *   · 같은 묶음을 두 조로 나눠 돌거나 연달아 두 번 돌면 덩어리에 **같은 보스가 두 번** 든다 → 400 으로 막는다
 *     (`fixedSlotConversionProblem` — `FIXED_SLOT_DUPLICATE_BOSS_MESSAGE`).
 *   · **보스마다 가는 사람이 다르면**(내가 빠진 보스 · 다른 사람들이 이어 도는 판 · 아무도 안 가는 보스) 막지
 *     않는다 — 확인창이 보스별 명단과 "매주 모든 보스에 M명, 결정석은 M명으로" 를 보여 준다
 *     (`describeFixedSlotRosters`).
 * ⚠️ 경위(되풀이하지 않도록): 2라운드가 이 규칙이었고 같은 묶음을 도는 다른 조를 삼켰다(S1 · S2). 3라운드는
 *    "같은 보스면 끊고 · 참가자가 한 명도 안 겹치면 끊는다" 를 덧대고 갈린 블록을 400 으로 답했는데, **참가자 겹침
 *    추정은 다리 한 명(두 조에 다 든 사람) · 사이에 낀 남의 판에서 깨졌다**(T1 · T4 · T8 · D2 — 6인 X 뒤 3인 Y 두
 *    판이 [X, Y] · 6명으로 저장됐다). 모델이 표현 못 하는 일정은 사람 겹침으로 추측해 가르지 않는다.
 * ★ 이어짐의 시간 기준은 시간표와 같은 상수다(`GROUP_GAP_MS` · `DEFAULT_RUN_MINUTES` — import 한다, 숫자를
 *   다시 적지 않는다). 시간표와 다른 점:
 *   · **KST 날짜 경계를 보지 않는다** — 자정에서 끊는 것은 헤더가 날짜를 숨기지 않게 하려는 **표시 규칙**이고,
 *     자정을 넘어 이어 도는 보스는 한 회차다. `groupConsecutiveRuns` 는 고치지 않는다.
 *   · **신청 상태를 보지 않는다** — 회차는 파티의 것이다. 내가 빠진 보스도, 아무도 `going` 이 아닌 보스도 이
 *     회차의 보스다(아무도 안 가는 보스는 보스별 명단에 0명으로 드러난다).
 *   · 끝 시각은 **덩어리에서 가장 늦은 끝**이다(시간표는 바로 앞 런의 끝). 런이 겹치지 않으면 같은 값이고,
 *     겹치면(같은 시각 두 판) 이쪽이 **더 넓게만** 묶는다. 그래서 화면 블록은 언제나 한 덩어리 안에 든다 —
 *     블록의 이웃 X → Y 는 Y 시작 ≤ X 끝 + 30분이고, 그 사이에 낀 어떤 런도 그보다 더 벌어질 수 없다.
 * ★ 시드가 후보에 하나라도 없거나 **두 덩어리에 갈리면** `changed`(409)다. 위의 이유로 화면이 그런 블록을
 *   만들 수 없으므로, 그사이 누가 일정을 옮겼거나 지웠다는 뜻이다.
 * ⚠️ 후보 범위는 서버가 정한다(시드 ±24시간 — 한 묶음 24판 × (20분 + 30분 간격) = 20시간이라 그 안에서
 *    회차가 끝난다). 범위 밖으로 이어지는 덩어리는 범위 끝에서 잘린다 — 닿지 않는 경우다.
 */
export function expandFixedSlotOccurrence(
  seedRunIds: readonly string[],
  candidates: readonly FixedSlotConversionRun[],
): FixedSlotOccurrenceExpansion {
  const seeds = new Set(seedRunIds);
  if (seeds.size === 0) return { kind: "changed" };

  const chains: FixedSlotConversionRun[][] = [];
  let current: FixedSlotConversionRun[] = [];
  /** 지금 덩어리에서 가장 늦은 끝(ms). */
  let reach = Number.NEGATIVE_INFINITY;
  for (const run of [...candidates].sort(compareConversionRuns)) {
    if (current.length === 0 || run.scheduledAt.getTime() - reach > GROUP_GAP_MS) {
      current = [];
      chains.push(current);
      reach = Number.NEGATIVE_INFINITY;
    }
    current.push(run);
    reach = Math.max(reach, runEndMs(run));
  }

  const holding = chains.filter((chain) =>
    chain.some((run) => seeds.has(run.runId)),
  );
  const chain = holding[0];
  if (chain === undefined || holding.length !== 1) return { kind: "changed" };
  const placed = new Set(
    chain.filter((run) => seeds.has(run.runId)).map((run) => run.runId),
  );
  if (placed.size !== seeds.size) return { kind: "changed" };
  return { kind: "ok", runs: chain };
}

/** 보스 한 판의 `going` 명단(`describeFixedSlotRosters`). */
export interface FixedSlotRunRoster {
  readonly runId: string;
  readonly bossDifficultyId: string;
  /** 그 런에 `going` 인 사람 — 신청 순서, 중복 없음. 비어 있으면 아무도 안 간다. */
  readonly personIds: readonly string[];
}

/**
 * **보스마다 가는 사람이 다른가**(4라운드) — 회차의 런별 `going` 명단(런 순서)과, 어느 런의 명단이든 **회차 전체
 * `going` 합집합과 다르면** 참인 `differs`. 막지 않는다 — 확인창이 경고한다.
 *
 * ★ 왜 보여 주는가: 규칙은 사람 목록을 하나만 저장하고 매주 **모든 보스**에 그 사람들을 잡는다(분배도 그 수로
 *   나뉜다 — `createWeekRuns`). 이번 회차가 "X 6명 · Y 3명" 이었다면 다음 주부터는 X · Y 둘 다 6명이고 결정석도
 *   6으로 나뉜다. 내가 빠진 보스(원래 D1) · 다른 사람들이 이어 도는 판(S2 · T8) · 아무도 안 가는 보스가 모두 이
 *   꼴이다. 규칙이 나타낼 수는 있지만 모양이 바뀌므로, 누르기 전에 그대로 보여 준다(추정해서 가르지 않는다).
 * ★ 비교는 집합이다(신청 순서 무관). 기준은 합집합 — 지금 구성원과의 교집합(저장될 사람)이 아니다. 떠난 사람이
 *   모든 보스에 그대로 남아 있으면 "보스마다 다르다" 는 거짓이므로.
 */
export function describeFixedSlotRosters(
  runs: readonly FixedSlotConversionRun[],
  signups: readonly FixedSlotConversionSignup[],
): {
  readonly rosters: readonly FixedSlotRunRoster[];
  readonly differs: boolean;
} {
  const byRun = new Map<string, FixedSlotConversionSignup[]>();
  for (const signup of signups) {
    if (signup.status !== "going") continue;
    const bucket = byRun.get(signup.runId);
    if (bucket === undefined) byRun.set(signup.runId, [signup]);
    else bucket.push(signup);
  }
  const rosters = [...runs].sort(compareConversionRuns).map((run) => ({
    runId: run.runId,
    bossDifficultyId: run.bossDifficultyId,
    personIds: [
      ...new Set(
        [...(byRun.get(run.runId) ?? [])]
          .sort(compareSignups)
          .map((signup) => signup.personId),
      ),
    ],
  }));
  const union = new Set(rosters.flatMap((roster) => roster.personIds));
  const differs = rosters.some(
    (roster) =>
      roster.personIds.length !== union.size ||
      roster.personIds.some((person) => !union.has(person)),
  );
  return { rosters, differs };
}

/**
 * 회차의 보스 사이에 **쉬는 간격**이 있는가(3라운드 E8). 매주 자동 생성은 첫 보스 시각부터 소요 시간을
 * **빈틈없이** 이어 붙인다(`createWeekRuns` → `createPartyRuns`). 이번 회차에 보스 사이 간격(> 0분)이
 * 있었다면 다음 회차부터는 그 간격이 없어지므로, 확인창이 한 줄로 미리 말한다.
 * ★ 간격은 **덩어리에서 가장 늦은 끝** 뒤로 잰다(펼치기와 같은 기준). 겹친 런(같은 시각 두 판)은 간격이
 *   아니다.
 */
export function hasFixedSlotGaps(
  runs: readonly FixedSlotConversionRun[],
): boolean {
  let reach = Number.NEGATIVE_INFINITY;
  for (const run of [...runs].sort(compareConversionRuns)) {
    if (reach !== Number.NEGATIVE_INFINITY && run.scheduledAt.getTime() > reach) {
      return true;
    }
    reach = Math.max(reach, runEndMs(run));
  }
  return false;
}

/**
 * 펼친 회차를 고정할 수 없는 이유(사람이 읽는 400 문장) — 없으면 `null`. 순서가 곧 우선순위다.
 *
 *   · 지난 주에 시작한 회차(D6) — 이번 주가 곧 "다음" 이라 첫 회차 키(지난 주)와 자동 생성 창이 어긋나고,
 *     지난 블록의 상세는 대개 돌고 난 기록을 보러 연 것이다. 화면은 지난 주 블록에서 버튼을 숨기지만,
 *     이번 주 화면의 목 00:00 블록이 지난 주 수 23:30 에 시작한 회차의 뒤 절반일 수 있어 서버도 막는다.
 *   · 보스가 규칙 상한을 넘는다(DB CHECK).
 *   · **같은 보스가 두 번** 든다(D7 · 4라운드) — "조를 나눠 돈다 / 연달아 두 번 돈다" 를 막는 **본래 자리**다.
 *     펼치기는 시간만 보므로(같은 묶음 · 30분 이내) 그런 일정은 한 덩어리에 같은 보스를 두 번 품는다. 규칙은 보스
 *     목록을 하나만 저장하고 `createPartyRuns` 는 중복을 접으므로, 말없이 받으면 확인창이 말한 보스 수와 다음 주의
 *     보스 수가 다르고 두 조가 한 파티로 합쳐진다. 그래서 400 이다(저장 쪽 `createFixedSlotForRuns` 도 같은
 *     문장으로 한 번 더 막는다).
 */
export function fixedSlotConversionProblem(
  runs: readonly FixedSlotConversionRun[],
  now: Date,
): string | null {
  const first = [...runs].sort(compareConversionRuns)[0];
  if (first === undefined) return "고정할 일정이 없습니다.";
  if (weekOffsetFrom(getWeekKey(first.scheduledAt), getWeekKey(now)) < 0) {
    return FIXED_SLOT_PAST_WEEK_MESSAGE;
  }
  if (runs.length > FIXED_SLOT_MAX_BOSSES) {
    return FIXED_SLOT_TOO_MANY_BOSSES_MESSAGE;
  }
  if (new Set(runs.map((run) => run.bossDifficultyId)).size !== runs.length) {
    return FIXED_SLOT_DUPLICATE_BOSS_MESSAGE;
  }
  return null;
}

/**
 * 전환이 **흡수할 수 있는 회차의 주차**(교차 검증 D4) — 기준 주차 + 1, 단 자동 생성 창
 * (`이번 주 + FIXED_SLOT_HORIZON_WEEKS`) 안일 때만. 아니면 `null`.
 *
 * ★ 창 안이라는 것이 곧 "지금 `materializeFixedSlot` 이 만들러 가는 주" 라는 뜻이다. 그 주에 사람이
 *   같은 시각으로 이미 잡아 둔 블록이 있으면 만들기가 겹침 409 로 실패하고, 사용자는 "자동으로 잡지
 *   못했습니다" 경고와 배지 없는 블록을 받았다. 창 밖의 주는 지금 만들지 않으므로 흡수할 이유가 없다.
 */
export function absorbableOccurrenceWeek(
  anchorWeekKey: WeekKey,
  now: Date,
): WeekKey | null {
  const next = shiftWeekKey(anchorWeekKey, 1);
  const horizon = shiftWeekKey(getWeekKey(now), FIXED_SLOT_HORIZON_WEEKS);
  return weekOffsetFrom(next, horizon) <= 0 ? next : null;
}

/**
 * 다음 회차 시각(`target` = `fixedSlotInstant(기준 주차 + 1, 규칙 시각)`)에 **이미 잡혀 있는 회차** —
 * 흡수해도 되면 그 런들, 아니면 `null`. 후보 조건은 `expandFixedSlotOccurrence` 와 같다(서버가 같은 조회로
 * 넘긴다).
 *
 * 덩어리 = `target` 에 시작하는 런 전부를 시드로 **같은 펼치기**를 돌린 것. 그 덩어리의 **첫 시작이 정확히
 * `target`** 이고, 아래가 **모두** 참일 때만 흡수한다(4라운드 — 엄격한 흡수 · 5라운드 F4):
 *   ⓐ 같은 보스가 두 번 들지 않는다 — 전환이 400 으로 막는 모양을 흡수로 들이지 않는다.
 *   ⓑ **요청자(규칙을 만드는 사람)가 그 덩어리의 어느 런에 `going`** 이다.
 *   ⓒ′ 덩어리의 **모든 런에 `going` 이 한 명 이상** 있다.
 *   ⓒ″ 덩어리의 모든 런의 **`going` + 미정(`maybe`) 신청자 전원이 규칙 참가자 집합(`participantPersonIds`)에
 *      든다**(⊆). 불참(`declined`)은 보지 않는다.
 *
 * ★ ⓒ′ · ⓒ″ 가 4라운드의 ⓒ("모든 런의 `going` ⊆ 규칙 참가자")를 대신한다(5라운드 F4). 4라운드 ⓒ 는 `going` 이
 *   0명인 런에서 **공짜로 참**이었다 — 공집합은 무엇의 부분집합이든 되므로. 그래서 [X {a} · Y {going 없음,
 *   미정 zz}] 가 통째로 흡수되고, 이 규칙을 접는 순간 zz 가 "갈지도" 라고 답해 둔 Y 가 시간표에서 사라졌다.
 *   · ⓒ′: 아무도 가지 않는 런은 그 판을 누가 잡았는지 말할 근거가 없다 — 흡수하지 않는 쪽으로 틀린다.
 *   · ⓒ″: 미정도 **그 일정에 걸린 사람**이다. 그 사람이 규칙 밖이면 남의 일정이다. 불참은 보지 않는다 — 안
 *     간다고 답한 사람의 일정은 지워져도 그 사람이 잃는 것이 없다.
 *
 * ★ 왜 이렇게 좁은가: 흡수된 런에는 규칙이 찍히고, **해제가 그 런을 지운다**(시작 전이면). 남의 일정 — 다른
 *   조의 판, 규칙에 없는 사람이 끼어 있는 판 — 을 흡수하면 이 규칙을 접는 순간 그 사람들의 시간표에서 일정이
 *   사라진다. 흡수하지 않으면 손해는 작다: 그 주는 자동 생성이 겹침으로 건너뛰고 경고하며(지금처럼), 손으로
 *   잡은 블록은 그대로 남는다. 틀릴 거면 **흡수하지 않는 쪽**으로 틀린다.
 * ★ 3라운드는 시드를 "규칙의 사람과 한 명이라도 겹치는 런" 으로 골랐다 — 다리 한 명만 걸쳐도 다른 조의
 *   판을 흡수했다(A3 · A4). 사람 겹침으로 추정하지 않고, 위 셋을 그대로 확인한다.
 * ★ **정확히 같은 시각만** 흡수한다. 20:40 에 시작해 21:00 보스를 품은 덩어리, 다른 시각에 잡은 블록은 사람이
 *   따로 잡은 일정으로 남는다.
 * ★ 흡수한 회차의 보스가 규칙과 달라도 그대로 둔다 — 사람이 그 주만 다르게 잡은 것이고, 런을 고치는 것은
 *   이 기능의 일이 아니다.
 */
export function findAbsorbableOccurrence(
  target: Date,
  candidates: readonly FixedSlotConversionRun[],
  signups: readonly FixedSlotGoingSignup[],
  participantPersonIds: readonly string[],
): readonly FixedSlotConversionRun[] | null {
  const at = target.getTime();
  const seeds = candidates
    .filter((run) => run.scheduledAt.getTime() === at)
    .map((run) => run.runId);
  if (seeds.length === 0) return null;
  const expanded = expandFixedSlotOccurrence(seeds, candidates);
  if (expanded.kind !== "ok") return null;
  const runs = expanded.runs;
  const first = runs[0];
  if (first === undefined || first.scheduledAt.getTime() !== at) return null;
  // 저장 요청의 `expected.absorbedRunIds` 상한과 같다 — 넘치면 흡수하지 않는다.
  if (runs.length > FIXED_SLOT_MAX_BOSSES) return null;

  // ⓐ 같은 보스 두 번 없음.
  if (new Set(runs.map((run) => run.bossDifficultyId)).size !== runs.length) {
    return null;
  }
  // ⓑ 요청자가 덩어리의 어느 런에 `going`.
  const runIds = new Set(runs.map((run) => run.runId));
  const requesterGoes = signups.some(
    (signup) =>
      signup.isRequester &&
      signup.status === "going" &&
      runIds.has(signup.runId),
  );
  if (!requesterGoes) return null;
  // ⓒ′ 모든 런에 `going` 한 명 이상.
  const going = goingPeopleByRun(signups);
  if (runs.some((run) => (going.get(run.runId) ?? NO_PEOPLE).size === 0)) {
    return null;
  }
  // ⓒ″ `going` + `maybe` 신청자 전원 ⊆ 규칙 참가자(불참은 보지 않는다).
  const rulePeople = new Set(participantPersonIds);
  const outsider = signups.some(
    (signup) =>
      signup.status !== "declined" &&
      runIds.has(signup.runId) &&
      !rulePeople.has(signup.personId),
  );
  return outsider ? null : runs;
}

/**
 * **펼친 회차 → 고정팟 규칙의 재료** (2026-12-08, 발주: *"이미 잡힌 거에서도 이거 고정으로
 * 변환하는 기능 있으면 좋을거같은데"*). 런이 없으면 `null`.
 *
 * ★ 입력은 **화면 블록이 아니라 펼친 회차**다(`expandFixedSlotOccurrence`). 화면 블록을 그대로 넣으면
 *   내가 빠진 보스가 규칙에서 빠지고(D1) 자정 너머 보스가 다음 주부터 사라진다(D2).
 * ★ **이 회차가 기준이다** — 묶음의 지금 보스 목록이 아니다. 발주자는 "이거" 를 고정하라고 했다. 이번
 *   주에 보스 하나를 빼고 잡았다면 그 모양이 매주 반복돼야 하고, 묶음 목록으로 바꾸면 누르기 전에 본
 *   것(확인창의 보스 수)과 다른 일정이 다음 주부터 생긴다.
 * ★ **시작 = 가장 이른 런**의 시각. 회차는 "이어 도는 한 덩어리" 이고 규칙은 첫 보스 시각을 저장한다
 *   (`party_fixed_slots.start_minute` — 첫 보스의 시작). 뒤 보스들은 매주 `createPartyRuns` 가 소요
 *   시간을 이어 붙여 놓는다.
 * ★ **회차 키는 하나** — 가장 이른 시작의 주차다. 수 23:30 → 목 00:30 회차는 두 주차에 걸치지만 한
 *   회차이고(머리말 "회차" — D1), 해제는 회차 키별로 "첫 시작이 지났는가" 를 보므로 키가 갈리면 지금 도는
 *   회차의 뒤 보스만 따로 지워진다. 화면은 이 회차를 두 주 화면에 반쪽씩 그리므로, 이 약속이 지켜지는
 *   것은 **서버가 펼치기 때문이다** — 어느 반쪽에서 눌러도 같은 회차 · 같은 키다. 등록 경로의 첫 주와
 *   같은 값(`anchor_week_key`)이다.
 * ★ **참가자 = 이 회차의 `going` 신청 합집합**(런 순서 → 신청 순서, 중복 제거). 회차 안에서 런마다
 *   명단이 다를 수 있고(1보스 3명 · 2보스 2명), 규칙은 사람 목록을 하나만 저장한다. 교집합으로 하면
 *   한 보스만 빠진 사람이 다음 주부터 통째로 사라지고, 합집합이면 그 사람이 매주 전 보스에 잡힌다(확인창이
 *   보스별 명단으로 미리 보여 준다 — `describeFixedSlotRosters`) —
 *   빠진 쪽이 더 고치기 어렵다(다시 넣을 입구가 없다). 불참·미정은 넣지 않는다: 이번 주에 안 간다고 한
 *   사람을 매주 넣으면 그 사람의 시간표에 원하지 않은 일정이 생긴다.
 * ★ 캐릭터는 요청자의 신청에서 처음 나오는 것 — 매주 `resolveOwnerCharacter` 가 다시 정하므로 폴백이다.
 */
export function planFixedSlotConversion(
  runs: readonly FixedSlotConversionRun[],
  signups: readonly FixedSlotConversionSignup[],
): FixedSlotConversionPlan | null {
  const ordered = [...runs].sort(compareConversionRuns);
  const first = ordered[0];
  if (first === undefined) return null;

  const signupsByRun = new Map<string, FixedSlotConversionSignup[]>();
  for (const signup of signups) {
    if (signup.status !== "going") continue;
    const bucket = signupsByRun.get(signup.runId);
    if (bucket === undefined) signupsByRun.set(signup.runId, [signup]);
    else bucket.push(signup);
  }

  const people = new Set<string>();
  let characterId: string | null = null;
  for (const run of ordered) {
    const bucket = [...(signupsByRun.get(run.runId) ?? [])].sort(compareSignups);
    for (const signup of bucket) {
      people.add(signup.personId);
      if (
        characterId === null &&
        signup.isRequester &&
        signup.characterId !== null
      ) {
        characterId = signup.characterId;
      }
    }
  }

  return {
    runs: ordered,
    startsAt: first.scheduledAt,
    anchor: fixedSlotAnchorOf(first.scheduledAt),
    bossDifficultyIds: [...new Set(ordered.map((run) => run.bossDifficultyId))],
    participantPersonIds: [...people],
    characterId,
  };
}

/**
 * 서버가 다시 펼쳐 낸 **이 순간의 전환** — 저장 요청이 보낸 것(`FixedSlotConvertRequest`)과 맞춰 본다.
 * `runIds` 는 펼친 회차, 나머지는 확인창이 사람에게 말한 값과 같은 정의다(`FixedSlotConvertExpected`).
 */
export interface FixedSlotConversionFacts extends FixedSlotConvertExpected {
  readonly runIds: readonly string[];
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  if (left.size !== right.size) return false;
  for (const id of left) {
    if (!right.has(id)) return false;
  }
  return true;
}

/**
 * 저장 요청이 **확인창이 말한 그대로**인가(교차 검증 2라운드 · 3라운드 E4). 하나라도 다르면 서버는 409
 * "일정이 그사이 바뀌었습니다. 확인창을 다시 열어 주세요." 로 막는다.
 *
 * ★ 런 id 집합만 보던 2라운드는 같은 런의 **값**이 바뀐 것을 놓쳤다 — 그사이 누가 블록을 옮겼으면 요일·시각과
 *   기준 주차가, 누가 빠지거나 들어왔으면 참가자가 확인창과 달라진다. 사람이 확인한 것과 다른 규칙이
 *   저장되면 안 된다.
 * ★ 참가자는 **사람 id 집합**으로 맞춘다(4라운드 D6). 3라운드는 수만 맞춰, 한 명이 빠지고 다른 한 명이 들어온
 *   경우(수는 같다)를 통과시켰다.
 * ★ 흡수(`absorbedRunIds`)도 맞춰 본다. 2라운드는 저장 때 다시 찾은 흡수를 그대로 따라, 확인창이 "이미 잡혀
 *   있어 넣는다" 고 말하지 않은 블록을 넣거나 말한 블록을 빼먹을 수 있었다.
 * ★ "다음 회차가 겹침에 막힌다"(`nextWeekBlockedWeekKey` — 5라운드 F1)도 맞춰 본다. 확인창은 그 말로 첫 자동
 *   날짜를 바꿔 적으므로, 그사이 막던 일정이 지워졌거나 새로 생겼으면 사람이 본 날짜가 거짓이 된다.
 * ★ 순서는 보지 않는다 — 런 id 는 집합이다(보스 순서는 서버가 시각에서 다시 낸다).
 */
export function fixedSlotConversionMatches(
  actual: FixedSlotConversionFacts,
  sent: FixedSlotConvertRequest,
): boolean {
  const expected = sent.expected;
  return (
    sameIdSet(actual.runIds, sent.runIds) &&
    actual.dayOffset === expected.dayOffset &&
    actual.startMinute === expected.startMinute &&
    actual.anchorWeekKey === expected.anchorWeekKey &&
    sameIdSet(actual.participantPersonIds, expected.participantPersonIds) &&
    sameIdSet(actual.absorbedRunIds, expected.absorbedRunIds) &&
    actual.nextWeekBlockedWeekKey === expected.nextWeekBlockedWeekKey
  );
}

/**
 * 저장 결과의 건너뛴 주가 **확인창이 예고한 막힌 주 하나뿐**인가(6차 G4).
 *
 * 확인창은 이미 "{M/d}에는 이미 잡힌 일정이 있어 그 주는 자동으로 잡지 않습니다" 라고 말했다(`nextWeekBlocked` —
 * 5라운드 F1). 저장 뒤 같은 주를 경고 토스트와 창 안 안내로 또 말하면 같은 경고가 두 번 나온다(발주자가 반복 경고를
 * 여러 번 불만으로 냈다). 그 경우 화면은 **성공으로** 말한다(일정 상세의 `convertOutcome`).
 *
 * ★ **하나뿐**이고 **재시도가 아닐 때만** 참이다. 예고하지 않은 주가 섞였거나, 같은 주라도 `retry`(일시 오류 — 겹침이
 *   아니다)면 확인창이 말한 것과 다른 일이 일어났으므로 지금처럼 경고한다.
 * ★ 예고 주는 확인창의 `expected.nextWeekBlockedWeekKey` 다 — 서버가 다시 낸 값과 같을 때만 저장됐다(E4).
 * ★ `/parties` 의 건너뜀 경고 줄은 서버 기록이라 이 판정과 상관없이 그대로 선다.
 */
export function isOnlyForeseenFixedSlotSkip(
  failedWeeks: readonly { readonly weekKey: WeekKey; readonly retry: boolean }[],
  foreseenBlockedWeekKey: WeekKey | null,
): boolean {
  const only = failedWeeks.length === 1 ? failedWeeks[0] : undefined;
  return (
    foreseenBlockedWeekKey !== null &&
    only !== undefined &&
    !only.retry &&
    only.weekKey === foreseenBlockedWeekKey
  );
}

/*
  ── 건너뜀 기록 문장의 규칙 (3라운드 N6 · 4라운드 R5) ─────────────────────────
  기록 문장은 `/parties` 경고 줄에서 `12/24 자동으로 잡지 못함 — ` 뒤에, 등록 직후 토스트에서는
  "…일정은 자동으로 잡지 못했습니다 / 아직 만들지 못했습니다" 설명 아래에 붙는다. 그래서 문장은
  **무엇이 일어났고 사람이 할 수 있는 것** 만 말하고, "자동으로 잡지 못했다" 는 말을 **다시 하지
  않는다**(같은 말이 한 줄에 두 번 나왔다 — R5). 수동 등록용 문구의 재시도 약속("먼저 옮겨 주세요" ·
  "다시 시도해 주세요")도 버린다 — 포인터가 이미 지나가 그대로 해도 다시 만들어지지 않는다(N6).
*/

/** 사람이 할 수 있는 것 — 그 회차를 손으로 잡는다. */
const MANUAL_TAIL = "필요하면 빈 칸에서 직접 잡아 주세요.";

/** 겹침(409) 기록 문장 — 원문에서 겹침 대상을 읽지 못했을 때의 꼴. */
export const FIXED_SLOT_CONFLICT_REASON =
  "그 시각에 이미 다른 일정이 있습니다. 필요하면 다른 시각에 직접 잡아 주세요.";

/**
 * 수동 등록 409 원문(`createPartyRuns`)의 겹침 대상: `…이미 일정이 있습니다. 12/16 21:00 흑련 — 다른
 * 시각으로 잡거나 그 일정을 먼저 옮겨 주세요.` 의 `12/16 21:00 흑련`.
 */
const CONFLICT_TARGET_PATTERN = /이미 일정이 있습니다\.\s*(.+?)\s+—/;

/**
 * 겹침(409) 기록 문장(4라운드 R5) — 원문의 **겹침 대상(날짜 · 시각 · 보스)은 살리고** "그 일정을 먼저
 * 옮겨 주세요" 만 버린다. 대상이 없으면 사람이 무엇과 겹쳤는지 찾아갈 단서가 없다.
 */
export function fixedSlotConflictReason(message: string): string {
  const target = CONFLICT_TARGET_PATTERN.exec(message)?.[1]?.trim() ?? "";
  if (target === "") return FIXED_SLOT_CONFLICT_REASON;
  return `그 시각에 이미 다른 일정(${target})이 있습니다. 필요하면 다른 시각에 직접 잡아 주세요.`;
}

/** 추적 캐릭터 아님(400) — `createPartyRuns` 원문은 "**내** 추적 캐릭터가 아니거나…" 라 다른 구성원에게는 틀린 주어다. */
const NOT_TRACKED_PATTERN = /추적 캐릭터가 아니/;

/** 만든 사람이 데려갈 캐릭터가 그 사이 추적 목록에서 빠졌다(경합 — 고른 직후 추적 해제). */
export const FIXED_SLOT_UNTRACKED_REASON =
  `만든 사람이 데려갈 캐릭터가 추적 목록에서 빠져 있었습니다. ${MANUAL_TAIL}`;

/** 만든 사람에게 추적 중인 캐릭터가 하나도 없다 — 어떤 캐릭터로도 서버 검사를 통과할 수 없다. */
export const FIXED_SLOT_NO_CHARACTER_REASON =
  "만든 사람에게 추적 중인 캐릭터가 없습니다. 캐릭터를 추적하면 다음 회차부터 다시 잡힙니다.";

/** 수동 등록용 문구 중 **재시도를 약속하는** 표현. 고정팟 기록에 그대로 두면 이뤄지지 않을 약속이다. */
const RETRY_PROMISE_PATTERN = /다시 시도|다시 골라|옮겨 주세요|새로 불러와/;

/**
 * `createPartyRuns` 가 4xx 로 거절한 이유 → **고정팟 건너뜀 기록 문장**(3라운드 N6 · 4라운드 R5).
 *
 *   · 409(겹침) → `fixedSlotConflictReason` — 겹침 대상을 살린다.
 *   · 403(구성원 아님 — 만든 사람이 그 사이 떠났다) → `FIXED_SLOT_OWNER_LEFT_REASON`.
 *   · 400 추적 캐릭터 아님 → `FIXED_SLOT_UNTRACKED_REASON`.
 *   · 그 밖: 원문에 재시도 약속(`RETRY_PROMISE_PATTERN`)이 없으면 원문 그대로, 있으면 첫 문장만 살리고
 *     "필요하면 빈 칸에서 직접 잡아 주세요." 로 맺는다.
 *
 * ★ 이 경로의 4xx 는 전부 확인했다(`createPartyRuns` 와 그 안의 확인 함수): 403 구성원 아님 ·
 *   400 추적 캐릭터 아님("…새로 불러와 주세요") · 400 끝난 시즌 보스("…다시 시도해 주세요") ·
 *   400 묶음 없음/보관("…새로 불러와 주세요") · 404 파티 열람 불가 · 409 겹침("…먼저 옮겨 주세요") ·
 *   400 모르는 보스 포함("…목록에서 다시 골라 주세요") · 400 보스 0개/상한/인원/모르는 보스. 자동 생성은
 *   그 앞에서 대부분을 걸러 내므로(생존 확인 · 끝난 시즌 보스 제외 · 추적 목록에서 고른 캐릭터) 실제로
 *   닿는 것은 겹침과 경합 몇 가지다.
 * ★ 이 4xx 는 **전부 첫 INSERT 보다 앞에서** 던져진다(4라운드 R1에서 확인 — INSERT 뒤의 실패는
 *   `unwrap` 의 500 뿐이다). 그래서 영구 실패의 주에는 치울 런이 없다(`materializeFixedSlot` ④).
 */
export function fixedSlotSkipReasonOf(status: number, message: string): string {
  if (status === 409) return fixedSlotConflictReason(message);
  if (status === 403) return FIXED_SLOT_OWNER_LEFT_REASON;
  if (NOT_TRACKED_PATTERN.test(message)) return FIXED_SLOT_UNTRACKED_REASON;
  if (!RETRY_PROMISE_PATTERN.test(message)) return message;
  const head = message.split(/(?<=\.)\s+/)[0] ?? message;
  return `${head} ${MANUAL_TAIL}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 실행 — 의존성을 주입받는 판단부 (DB 배선은 `server/fixed-slots.ts`)
// ─────────────────────────────────────────────────────────────────────────────

/** 판단부가 규칙에서 읽는 것. 서버 행 타입이 이것을 넓혀 쓴다. */
export interface FixedSlotState extends FixedSlotTime {
  readonly id: string;
  readonly lastMaterializedWeekKey: WeekKey;
  readonly endedAt: string | null;
  /** 읽은 시점의 건너뜀 기록(`last_skipped_week_key`). 지울지 판단하는 재료다. */
  readonly lastSkippedWeekKey: WeekKey | null;
}

/**
 * 한 주를 만든 뒤, 남아 있는 건너뜀 기록을 **지울 때인가**.
 *
 *   · 기록된 주 = 방금 만든 주 → 지운다(일시 실패의 재시도가 성공했다).
 *   · 기록된 회차의 시각이 이미 지났다 → 지운다(더 경고할 것이 없다).
 *   · 그 밖(기록된 회차가 아직 앞에 있다) → **남긴다.**
 *
 * ★ "다음 성공이면 무조건 지운다" 로 하지 않는다. 창이 한 주라 다음 주는 목 00:50 크론이 만들고,
 *   그 순간 막 시작한 이번 주의 기록을 지우면 "12/22 자동으로 잡지 못함" 이 12/22 전에 사라진다 —
 *   경고가 정작 그 주에는 보이지 않는다.
 */
export function shouldClearFixedSlotSkip(
  skippedWeekKey: WeekKey,
  createdWeekKey: WeekKey,
  slot: FixedSlotTime,
  now: Date,
): boolean {
  if (skippedWeekKey === createdWeekKey) return true;
  return fixedSlotInstant(skippedWeekKey, slot).getTime() <= now.getTime();
}

/**
 * 한 주를 만든 결과. 실패는 **던지지 않고** 이 값으로 돌려줘도 된다(던지면 판단부가 `transient` 로 받는다).
 *
 *   · `created` — 만들었다.
 *   · `skipped` — **영구 실패**(고정팟 문장으로 옮긴 4xx · 갈 사람 없음 · 캐릭터 없음). 그 주만
 *     건너뛰고 기록한다.
 *   · `transient` — **일시 실패**(그 밖의 오류 · 캐릭터 조회 실패). 포인터를 되돌려 다음 시간에 다시
 *     시도한다.
 *   · `end` — 규칙을 끝낼 사유가 드러났다(`resolveFixedSlotWeek` — 남은 보스 없음).
 */
export type FixedSlotCreateOutcome =
  | { readonly kind: "created"; readonly runIds: readonly string[] }
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "transient"; readonly reason: string }
  | { readonly kind: "end"; readonly reason: FixedSlotEndReason };

export interface FixedSlotMaterializeDeps<S extends FixedSlotState> {
  checkLiveness(slot: S): Promise<FixedSlotLiveness>;
  /** `ended_at` 을 찍는다(이미 끝났으면 아무것도 안 해도 된다). 이미 만든 런은 건드리지 않는다. */
  endSlot(slot: S, reason: FixedSlotEndReason): Promise<void>;
  /**
   * 비교-교체: 포인터가 `from` 이고 규칙이 활성일 때만 `to` 로 옮기고 `true`. 아니면 `false`
   * (다른 호출이 먼저 점유했거나 규칙이 끝났다). 일시 실패의 **되돌리기**도 같은 함수다
   * (`from` = 점유한 주, `to` = 직전 값).
   */
  claimWeek(slot: S, from: WeekKey, to: WeekKey): Promise<boolean>;
  createWeek(
    slot: S,
    weekKey: WeekKey,
    scheduledAt: Date,
  ): Promise<FixedSlotCreateOutcome>;
  /** 지금 규칙이 끝났는가(만든 직후 경합 확인용). */
  isEnded(slot: S): Promise<boolean>;
  /**
   * 그 규칙 · **그 회차 키**(`party_runs.fixed_occurrence_week_key = weekKey`)의 아직 취소되지 않은
   * 런을 전부 다시 조회해 치운다. 시각 범위로 고르지 않는다 — 사람이 옮긴 다른 회차의 블록은 키가
   * 달라 걸리지 않는다(4라운드 R1). 넘겨받은 id 목록을 믿지 않는다 — 생성이 중간에 끊겼거나 해제가
   * 일부를 먼저 지웠을 수 있다. 치운 수를 돌려준다.
   */
  discardOccurrence(slot: S, weekKey: WeekKey): Promise<number>;
  /**
   * 그 주를 만들지 못했다고 적는다(`/parties` 경고 줄). 어느 모드든 **더 뒤 회차의 기록은 덮지
   * 않는다**(읽은 기록을 조건으로 건 비교-교체).
   *   · `"final"` — 그 주는 만들어지지 않는다(영구 실패 · 되돌리기에 진 일시 실패).
   *   · `"retry"` — 포인터를 되돌렸다. **포인터가 아직 그 주 앞일 때만** 적는다 — 그 사이 다른 호출이
   *     그 주를 다시 점유했으면 그쪽의 결과가 말한다(성공했는데 "다시 시도 중" 이 남지 않게).
   */
  recordSkip(
    slot: S,
    weekKey: WeekKey,
    reason: string,
    mode: FixedSlotSkipMode,
  ): Promise<void>;
  /**
   * 건너뜀 기록이 **아직 `weekKey` 를 가리키면** 지운다(비교-교체 — 그 사이 다른 호출이 새로 적은
   * 기록은 건드리지 않는다). 지울 때인지는 판단부가 `shouldClearFixedSlotSkip` 으로 정한다.
   */
  clearSkip(slot: S, weekKey: WeekKey): Promise<void>;
  log(level: "info" | "warn", message: string): void;
}

/** `recordSkip` 의 모드(`FixedSlotMaterializeDeps.recordSkip` 머리말). */
export type FixedSlotSkipMode = "final" | "retry";

export interface FixedSlotWeekFailure {
  readonly weekKey: WeekKey;
  /** 사람이 읽는 이유. 서버 `ApiError` 문구(한국어)이거나 판단부의 문장이다. */
  readonly reason: string;
  /** 일시 실패라 포인터를 되돌렸다 — 다음 시간에 다시 시도한다. `false` 면 그 주는 건너뛰었다. */
  readonly retry: boolean;
}

export interface FixedSlotMaterializeResult {
  readonly slotId: string;
  /** 이번 호출에 만들 주가 하나라도 있었다(크론 요약의 "처리한 규칙 수"). */
  readonly hadWork: boolean;
  readonly createdWeekKeys: readonly WeekKey[];
  readonly createdRunCount: number;
  readonly skippedPastWeeks: number;
  readonly failedWeeks: readonly FixedSlotWeekFailure[];
  /** 이번 호출이 규칙을 끝냈으면 그 이유. */
  readonly endedReason: FixedSlotEndReason | null;
  /** 점유에 실패했다(다른 호출이 먼저 했거나 규칙이 그 사이 끝났다). 오류가 아니다. */
  readonly lostRace: boolean;
  /** 만든 직후 규칙이 끝나 있어 그 회차의 런을 치웠다. */
  readonly discardedAfterEnd: boolean;
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "알 수 없는 오류";
}

/**
 * 일시 실패의 기록 문장. 원문(서버 로그에 남는다)이 아니라 무엇이 일어났고 다음에 무엇이 되는지를
 * 말한다. "만들지 못했다" 는 경고 줄 머리 · 토스트 설명이 이미 한다(R5).
 */
export const FIXED_SLOT_TRANSIENT_REASON =
  "일시적인 오류가 났습니다. 매시 다시 시도합니다.";

/**
 * 일시 실패였는데 **되돌리기에 진** 주의 기록 문장(3라운드 N7). 다른 호출이 포인터를 이미 그 주
 * 너머로 옮겨 그 주는 다시 시도되지 않는다 — "다시 시도합니다" 라고 적으면 거짓이다.
 */
export const FIXED_SLOT_LOST_REASON =
  `일시적인 오류가 났고, 이 회차는 다시 시도하지 않습니다. ${MANUAL_TAIL}`;

/** 기록 칸(`last_skip_reason`, 1~300자)에 맞게 자른다 — **코드 포인트** 단위라 서로게이트 쌍을 가르지 않는다. */
function clampSkipReason(reason: string): string {
  const points = [...reason];
  return points.length <= FIXED_SLOT_SKIP_REASON_MAX
    ? reason
    : points.slice(0, FIXED_SLOT_SKIP_REASON_MAX).join("");
}

/**
 * 규칙 하나를 창 끝까지 채운다. **던지지 않는다.**
 *
 * 순서가 곧 규칙이다:
 *   ① 이미 끝난 규칙은 아무것도 묻지 않는다.
 *   ② 살아 있는가 — **할 일이 없어도** 본다. 아니면 `ended_at` 을 찍고 끝낸다(만든 런은 남긴다).
 *   ③ 계획의 단계마다 **먼저 점유하고**, 그 회차 키의 남은 런을 치운 뒤(사전 치우기 — R3) 만든다.
 *      점유에 실패하면 그 규칙은 거기서 멈춘다(다른 호출이 이어서 하고 있다). 사전 치우기가 실패하면
 *      깨끗한지 모르는 채로 만들지 않는다 — 일시 실패로 다룬다.
 *   ④ 만들기가 실패하면 — 영구면 **치우지 않고**(4xx 는 INSERT 전이다) 기록하고 다음 주로, 일시면
 *      그 회차 키의 런을 치우고(반쪽 묶음 금지) 포인터를 되돌리고 **그 결과에 맞는 문장으로** 기록한 뒤
 *      멈춘다. `end` 면 규칙을 끝낸다.
 *   ⑤ 만든 직후 규칙이 끝나 있으면(해제와 경합) 그 회차 키의 런을 **다시 조회해** 치운다.
 *   ⑥ 만들기가 성공하면 그 주의 기록을 지우고(언제나 — 아래), 읽어 둔 다른 기록은 지울 때인지
 *      본다(`shouldClearFixedSlotSkip`).
 *
 * ★ 일시 실패는 **치우기 → 되돌리기 → 기록** 순서다(3라운드 N7).
 *   · 치우기가 되돌리기보다 먼저다 — 되돌린 뒤에 치우면 그 사이 다른 호출이 같은 회차를 새로 만들기
 *     시작해 그 런까지 지울 수 있다.
 *   · 기록이 되돌리기보다 뒤다 — 되돌리기에 졌는지를 알아야 문장을 정한다(이겼으면 "다시 시도",
 *     졌으면 `FIXED_SLOT_LOST_REASON`). 예전 순서(기록 → 되돌리기)는 진 경우에도 "다시 시도" 를 남겼다.
 *   · 되돌린 뒤 기록하면 생기는 틈 — 다른 호출이 그 주를 다시 만들어 성공한 **뒤에** "다시 시도 중" 이
 *     적히는 일 — 은 둘로 막는다: `"retry"` 기록은 포인터가 아직 그 주 앞일 때만 적히고(점유한 쪽이
 *     있으면 적히지 않는다), 성공한 호출은 **그 주의 기록을 언제나 지운다**(⑥). 기록이 점유보다 먼저
 *     적혔으면 지우기가 그 뒤에 오고, 점유보다 뒤라면 애초에 적히지 않는다.
 * ⚠️ 점유와 되돌리기 사이에서 함수가 강제 종료되면(Vercel 시간 초과) 포인터만 넘어간 채 그 주가
 *    빠진다. 막을 길이 없어 수용한다 — 다음 주부터는 정상으로 잡힌다.
 */
export async function materializeFixedSlot<S extends FixedSlotState>(
  deps: FixedSlotMaterializeDeps<S>,
  slot: S,
  now: Date,
  horizonWeeks: number = FIXED_SLOT_HORIZON_WEEKS,
): Promise<FixedSlotMaterializeResult> {
  const createdWeekKeys: WeekKey[] = [];
  const failedWeeks: FixedSlotWeekFailure[] = [];
  let hadWork = false;
  let createdRunCount = 0;
  let skippedPastWeeks = 0;
  let endedReason: FixedSlotEndReason | null = null;
  let lostRace = false;
  let discardedAfterEnd = false;
  /** 이 호출이 아는 건너뜀 기록 — 읽은 값에서 시작해 이 호출이 적을 때마다 바뀐다. */
  let knownSkip: WeekKey | null = slot.lastSkippedWeekKey;

  const result = (): FixedSlotMaterializeResult => ({
    slotId: slot.id,
    hadWork,
    createdWeekKeys,
    createdRunCount,
    skippedPastWeeks,
    failedWeeks,
    endedReason,
    lostRace,
    discardedAfterEnd,
  });

  /** 보조 단계(치우기 · 기록)의 실패는 로그만 남긴다 — 본 흐름(되돌리기 · 다음 주)을 막지 않는다. */
  const quietly = async (label: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      deps.log(
        "warn",
        `[fixed-slot] ${slot.id} ${label} 실패 — ${describeError(error)}`,
      );
    }
  };

  const end = async (reason: FixedSlotEndReason) => {
    await deps.endSlot(slot, reason);
    endedReason = reason;
    deps.log("info", `[fixed-slot] ${slot.id} 종료 — ${reason}`);
  };

  try {
    if (slot.endedAt !== null) return result();

    const liveness = await deps.checkLiveness(slot);
    if (liveness !== "alive") {
      await end(liveness);
      return result();
    }

    const steps = planFixedSlotWeeks(
      slot.lastMaterializedWeekKey,
      slot,
      now,
      horizonWeeks,
    );
    if (steps.length === 0) return result();
    hadWork = true;

    let cursor = slot.lastMaterializedWeekKey;
    for (const step of steps) {
      const claimed = await deps.claimWeek(slot, cursor, step.weekKey);
      if (!claimed) {
        lostRace = true;
        deps.log(
          "info",
          `[fixed-slot] ${slot.id} ${step.weekKey} 점유 실패 — 다른 호출이 먼저 했거나 규칙이 끝났습니다.`,
        );
        return result();
      }
      const previous = cursor;
      cursor = step.weekKey;

      if (step.kind === "skip_past") {
        skippedPastWeeks += step.weeks;
        continue;
      }

      /*
        ★ 사전 치우기(4라운드 R3). 점유에 성공했다 = 포인터가 이 주 앞이었다 = 이 주는 아직 만들어진
          적이 없다. 그러니 이 회차 키를 가진 런은 **앞선 시도가 남긴 잔해**뿐이다(일시 실패 뒤의 치우기가
          실패했다). 남겨 두면 그 런과 겹쳐 409 가 나고, 그 주가 "이미 다른 일정이 있습니다" 로 영영
          빠진다. 키로 고르므로 사람이 옮긴 다른 회차의 블록, 손으로 잡은 일정은 걸리지 않는다.
          실패하면 깨끗한지 모르는 채로 만들지 않는다 — 일시 실패로 다뤄 다음 시간에 다시 본다.
      */
      let outcome: FixedSlotCreateOutcome | null = null;
      try {
        const leftover = await deps.discardOccurrence(slot, step.weekKey);
        if (leftover > 0) {
          deps.log(
            "info",
            `[fixed-slot] ${slot.id} ${step.weekKey} 앞선 시도가 남긴 런 ${String(leftover)}건을 먼저 치웠습니다.`,
          );
        }
      } catch (error) {
        deps.log(
          "warn",
          `[fixed-slot] ${slot.id} ${step.weekKey} 앞선 시도의 남은 런을 확인하지 못해 이번에는 만들지 않습니다 — ${describeError(error)}`,
        );
        outcome = { kind: "transient", reason: FIXED_SLOT_TRANSIENT_REASON };
      }
      if (outcome === null) {
        try {
          outcome = await deps.createWeek(slot, step.weekKey, step.scheduledAt);
        } catch (error) {
          deps.log(
            "warn",
            `[fixed-slot] ${slot.id} ${step.weekKey} 생성 중 예외 — ${describeError(error)}`,
          );
          outcome = { kind: "transient", reason: FIXED_SLOT_TRANSIENT_REASON };
        }
      }

      if (outcome.kind === "end") {
        // 이 시도는 런을 만들기 전에 끝을 알았다(`resolveFixedSlotWeek`) — 치울 것이 없다.
        await end(outcome.reason);
        return result();
      }

      if (outcome.kind === "skipped" || outcome.kind === "transient") {
        const record = async (reason: string, mode: FixedSlotSkipMode) => {
          await quietly("건너뜀 기록", async () => {
            await deps.recordSkip(slot, step.weekKey, reason, mode);
            knownSkip = step.weekKey;
          });
        };
        if (outcome.kind === "transient") {
          /*
            반쪽 묶음 금지 — `createPartyRuns` 는 보스마다 따로 INSERT 하므로 중간에 끊기면 앞 보스들이
            남아 있다. 그 회차 키의 런만 치운다. 치우기가 실패해도 되돌리기는 한다 — 되돌려지면 다음
            시간의 사전 치우기가 그 잔해를 회수한다.
          */
          await quietly("반쪽 회차 치우기", () =>
            deps.discardOccurrence(slot, step.weekKey),
          );
          /*
            되돌리기가 **던져도** 진 것으로 본다 — 포인터가 어디 있는지 모르니 "다시 시도" 를 약속할 수
            없다. 실제로는 되돌려졌다면 다음 시간에 그 주가 다시 만들어지고, 성공이 그 주의 기록을
            지운다(⑥).
          */
          let released = false;
          try {
            released = await deps.claimWeek(slot, step.weekKey, previous);
          } catch (error) {
            deps.log(
              "warn",
              `[fixed-slot] ${slot.id} ${step.weekKey} 되돌리기 실패 — ${describeError(error)}`,
            );
          }
          const reason = clampSkipReason(
            released ? outcome.reason : FIXED_SLOT_LOST_REASON,
          );
          await record(reason, released ? "retry" : "final");
          failedWeeks.push({ weekKey: step.weekKey, reason, retry: released });
          deps.log(
            "warn",
            released
              ? `[fixed-slot] ${slot.id} ${step.weekKey} 일시 실패 — 포인터를 ${previous} 로 되돌렸습니다.`
              : `[fixed-slot] ${slot.id} ${step.weekKey} 일시 실패 — 포인터를 되돌리지 못해 그 주는 건너뜁니다.`,
          );
          return result();
        }
        /*
          영구 실패 — **치우지 않는다**(4라운드 R1). `createPartyRuns` 의 4xx 는 전부 첫 INSERT 보다
          앞에서 던져지고(`fixedSlotSkipReasonOf` 머리말), 그 밖의 `skipped`(사람 쪽 건너뜀 · 캐릭터
          없음)는 `createPartyRuns` 를 부르기 전이다 — 치울 런이 원래 없다. 예전에는 여기서도 치웠고,
          시각 범위로 고르던 치우기가 사람이 옮겨 둔 **다른 회차의 블록**을 지웠다.
          ⚠️ 이 전제가 깨지면(나중에 INSERT 뒤에 4xx 를 던지는 검사가 생기면) 이 자리에 치우기를 다시
             넣는다. 치우기는 회차 키로 고르므로 다시 넣어도 남의 런 · 옮겨 둔 블록은 건드리지 않는다.
        */
        const reason = clampSkipReason(outcome.reason);
        await record(reason, "final");
        failedWeeks.push({ weekKey: step.weekKey, reason, retry: false });
        deps.log(
          "warn",
          `[fixed-slot] ${slot.id} ${step.weekKey} 건너뜀 — ${reason}`,
        );
        continue;
      }

      /*
        ★ 점유(비교-교체)는 `ended_at is null` 을 함께 보므로 해제 **뒤의** 점유는 실패한다. 남는 틈은
          "점유 → (해제가 끼어듦) → 만들기" 하나이고, 그 틈에 만들어진 런을 여기서 치운다. 해제는
          `ended_at` 을 찍은 **뒤에** 런을 조회하고 이쪽은 만든 **뒤에** 상태를 보므로, 어느 런이든
          둘 중 하나는 반드시 본다. 둘 다 보면 둘 다 지우려 하고 — 그 경합은 치우기가 견딘다.
      */
      if (await deps.isEnded(slot)) {
        const removed = await deps.discardOccurrence(slot, step.weekKey);
        discardedAfterEnd = true;
        deps.log(
          "info",
          `[fixed-slot] ${slot.id} ${step.weekKey} 만든 직후 규칙이 해제돼 ${String(removed)}건을 치웠습니다.`,
        );
        return result();
      }

      createdWeekKeys.push(step.weekKey);
      createdRunCount += outcome.runIds.length;
      /*
        ★ 그 주의 기록은 **언제나** 지운다(비교-교체라 그 주를 가리킬 때만 지워진다 — 대개 0행). 읽어 둔
          기록(`knownSkip`)만 보면, 이 호출이 행을 읽은 뒤 다른 호출이 적은 그 주의 "다시 시도 중" 을
          놓친다(머리말 ★ 일시 실패의 순서).
      */
      const created = step.weekKey;
      await quietly("그 주 건너뜀 기록 지우기", () =>
        deps.clearSkip(slot, created),
      );
      if (knownSkip === created) knownSkip = null;
      const skipped = knownSkip;
      if (
        skipped !== null &&
        shouldClearFixedSlotSkip(skipped, step.weekKey, slot, now)
      ) {
        await quietly("건너뜀 기록 지우기", async () => {
          await deps.clearSkip(slot, skipped);
          knownSkip = null;
        });
      }
    }
    return result();
  } catch (error) {
    // 점유·종료 같은 배선 자체가 실패했다. 이번 호출은 여기서 접고 다음 시간에 다시 본다.
    deps.log(
      "warn",
      `[fixed-slot] ${slot.id} 처리 중단 — ${describeError(error)}`,
    );
    return result();
  }
}
