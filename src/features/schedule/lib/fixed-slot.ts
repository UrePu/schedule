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
 *   · 등록 창이 고정을 건 첫 주 = 규칙의 `anchor_week_key`(`createFixedSlotForRuns` 의 연결 UPDATE).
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

import { DAY_MINUTES, formatDayMinute } from "@/lib/time/kst-wallclock";
import { formatKst, getWeekKey, getWeekStart } from "@/lib/time/week";
import {
  shiftWeekKey,
  weekOffsetFrom,
  weekStartOfKey,
} from "@/lib/time/week-key";
import type { WeekKey } from "@/types/domain";

import type { FixedSlotBrief, FixedSlotSkipNote } from "../types";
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
  const participantPersonIds = [...new Set(stored.participantPersonIds)].filter(
    (personId) => currentMemberPersonIds.has(personId),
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
