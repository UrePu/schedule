"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarClock,
  ChevronDown,
  Pin,
  PinOff,
  Trash2,
  TriangleAlert,
  Undo2,
  UserMinus,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { BossIcon } from "@/components/domain";
import { BOSS_DIFFICULTY_BORDER_L } from "@/components/domain/boss-difficulty";
import { formatKstFull } from "@/components/domain/kst-format";
import {
  Button,
  Dialog,
  DurationField,
  ErrorState,
  HelperText,
  Input,
  Label,
  StatusChip,
  type ToastInput,
  useToaster,
} from "@/components/ui";
import {
  DEFAULT_RUN_MINUTES,
  formatRunGroupRange,
} from "@/lib/domain/run-grouping";
import {
  getBossCycle,
  getBossEntry,
  getBossShortName,
} from "@/lib/boss-master";
import {
  dbQueryOptions,
  previewQueryOptions,
  queryKeys,
} from "@/lib/query-keys";
import {
  formatDayMinute,
  kstDayKey,
  kstMoment,
  minutesFromTimeText,
} from "@/lib/time/kst-wallclock";
import { formatKst, getWeekKey } from "@/lib/time/week";
import { shiftWeekKey, weekOffsetFrom } from "@/lib/time/week-key";
import { cn } from "@/lib/utils";
import type {
  PersonId,
  RunDurationShift,
  RunId,
  WeekKey,
} from "@/types/domain";
import {
  CLEAR_WONT_LINK_FIX,
  CLEAR_WONT_LINK_REASON,
  type FixedSlotBrief,
  type FixedSlotConvertExpected,
  type FixedSlotConvertPreview,
  type FixedSlotConvertResponse,
  type FixedSlotConvertRoster,
  type FixedSlotEndResponse,
  type ParticipantCharacterEdit,
  type RunCharacterCandidate,
  type TimetableParticipant,
  type TimetableRun,
} from "@/features/schedule/types";

import {
  changeRunParticipantCharacter,
  convertRunsToFixedSlot,
  endFixedSlot,
  fetchMyBundles,
  previewFixedSlotConversion,
  removePartyRun,
  removePartyRuns,
  saveRunSignup,
  ScheduleRequestError,
  updatePartyRun,
} from "../data";
import {
  describeFixedSlot,
  describeFixedSlotEndReason,
  fixedSlotInstant,
  isOnlyForeseenFixedSlotSkip,
  type FixedSlotTime,
} from "../lib/fixed-slot";
import type { DayRow } from "../lib/overlay-layout";
import {
  participantAcrossRuns,
  signupEntriesOf,
  type SignupEntry,
} from "../lib/run-participant-line";
import type { TimetableBlock, TimetableRunAt } from "../lib/timetable-layout";

import {
  RunCharacterPicker,
  type RunCharacterPickerTarget,
} from "./run-character-picker";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 시간표 블록 상세 — **블록이 못 담는 것을 전부 담고, 손댈 수 있게 한다**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-08-20): *"이거 클릭하면 저 보스에 대한 상세 모달을 여는걸로 변경해
 * 파티 이름, 파티원, 내 캐릭터 등등 전부다 보여주는식으로"*
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 이 모달이 생기면서 **블록의 일이 줄었다**
 * ─────────────────────────────────────────────────────────────────────────────
 * 폭 120px 짜리 블록에 파티명·캐릭터·명단을 다 넣으려다 전부 `익검…` 으로 잘리던 것이
 * 원래 문제였다. 상세가 여기로 오면 블록은 **"무엇을, 언제"** 만 말하면 되고, 그래서
 * 얼굴을 칸 높이에 맞춰 키울 수 있게 됐다(발주 요구의 나머지 절반).
 * 즉 이 둘은 한 쌍의 결정이다 — 모달 없이 얼굴만 키웠다면 블록이 다시 텅 비었을 것이다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ★ 2026-09-28 — **조치(옮기기 · 빠지기 · 삭제)가 여기로 들어왔다**
 * ─────────────────────────────────────────────────────────────────────────────
 * `일정 계획`(`/schedule`) 화면이 삭제되면서 `ScheduledRunList` 가 갖고 있던 **시각
 * 이동 · 취소/삭제**와, 참가/불참 전환이 **화면 어디에도 없어졌다.** 서버(`PATCH` ·
 * `DELETE /api/schedule/runs/{id}` · `PUT .../signup` · `POST .../remove-many`)는
 * 그대로 살아 있었으므로 없어진 것은 **누를 곳**뿐이었다 — 잘못 잡은 일정이 영원히
 * 남는 상태였다.
 *
 * 왜 하필 이 창인가: 사용자가 "이 일정 잘못됐다"를 **알아차리는 자리**가 여기다.
 * 블록을 눌러 내용을 확인하는 그 동작이 곧 조치의 진입점이고, 다른 화면으로 보내면
 * 다시 그 일정을 찾아내는 일부터 시켜야 한다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 조치는 **세 가지뿐이고, 각각 영향 범위가 다르다**
 * ─────────────────────────────────────────────────────────────────────────────
 * | 조치        | 누구에게 영향 | 되돌리기                                                         |
 * |-------------|---------------|------------------------------------------------------------------|
 * | 시각 옮기기 | 파티 전원     | 다시 옮기면 된다                                                 |
 * | 매주 고정   | 파티 전원     | **온전히는 없다** — `고정 해제`는 시작 전 회차를 지운다(이 일정이 시작 전이면 **이 일정까지**) → 확인을 한 번 받는다 |
 * | 빠지기      | **나만**      | 결과 화면의 `되돌리기`(§ 아래 주의)                              |
 * | 삭제/취소   | 파티 전원     | **없다** → 그래서 확인을 한 번 받는다                            |
 *
 * ★ `매주 고정`(2026-12-08, 발주: *"이미 잡힌 거에서도 이거 고정으로 변환하는 기능 있으면
 *   좋을거같은데"*) — 고정팟은 원래 빈 칸에서 새로 잡을 때의 체크로만 걸 수 있었다. 이 블록의
 *   **회차**가 그대로 매주 반복된다(보스 · 참가자 · 요일·시각을 서버가 그 회차의 런에서 읽는다).
 *   ⚠️ 블록 ≠ 회차다(교차 검증 D1 · D2): 시간표는 내가 빠진 보스를 그리지 않고 KST 자정 · 목 00:00 에서
 *   블록을 끊는다. 그래서 확인창은 **서버의 미리보기**(회차 = 시간으로 이어진 덩어리 하나를 펼친 결과)를
 *   보여 주고, 저장은 그 목록과 확인창이 말한 값을 보낸다(`FixConfirm`). 블록에서 보스 수 · 시각을 직접 세지
 *   않는다. 고정팟이 나타낼 수 없는 회차(같은 보스가 두 번 — 조를 나눠 돌거나 연달아 두 번)는 서버가 막고,
 *   보스마다 가는 사람이 다른 회차는 막지 않고 보스별 명단으로 경고한다(4라운드).
 *   ⚠️ 되돌리기가 "다시 풀면 그만" 이 아니다. 해제(`endFixedSlot`)는 **첫 보스가 아직 시작하지 않은 회차를
 *   모두** 치우고, 고정을 건 이 일정도 그 회차다 — 시작 전에 풀면 이 일정까지 파티 전원의 시간표에서
 *   사라진다. 확인창이 그 사실을 미리 말한다.
 *
 * ⚠️ **빠지기는 이 창에서 한 방향뿐이다.** 시간표는 `status = 'going'` 인 런만 그리므로
 *    (`timetable-repo` 의 조회 조건) 불참으로 바꾸는 순간 그 블록이 격자에서 사라지고,
 *    다시 들어올 입구가 화면에 남지 않는다. 그래서 **창을 닫지 않고 결과와 `되돌리기`를
 *    같이 띄운다** — 되돌리기는 사라진 블록이 아니라 방금 바꾼 런 id 를 들고 있어
 *    블록이 없어진 뒤에도 동작한다. 창을 닫으면 그 길도 닫히므로 문구로 먼저 말한다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 명단은 **파티 명단이 아니라 그 런의 명단**이다
 * ─────────────────────────────────────────────────────────────────────────────
 * 발주자 정정(2026-08-20): *"파티 = 보스파티 가 아니고 5명이 한방에 있어도 그중에 3명만
 * 보스를 갈수가있는거라니까?"*. 그래서 여기 나오는 사람은 그 런에 **신청 행이 있는**
 * 사람뿐이고, 불참을 누른 사람도 함께 보여 준다 — "빠진 사람"과 "안 온다고 한 사람"은
 * 다른 사실이라 화면이 둘을 같게 그리면 안 된다.
 *
 * 묶음 안에서 런마다 명단이 다를 수 있다(1보스는 3명, 2보스는 2명). 같으면 **한 번만**
 * 그리고, 다르면 보스마다 붙인다 — 같은 명단을 세 번 반복하면 정작 다른 경우를 못 알아본다.
 */

export interface RunDetailDialogProps {
  /** `null` 이면 닫힌 상태. 블록을 그대로 넘겨받는다. */
  readonly block: TimetableBlock | null;
  readonly onClose: () => void;
  /**
   * 이번 주 날짜 칸(목→수). **시각 옮기기의 요일 선택지**이며 부모가 이미 갖고 있다
   * (`buildDayRows(range)`). 여기서 다시 만들면 격자와 다른 주를 그릴 수 있다.
   */
  readonly days: readonly DayRow[];
  /**
   * 열람자 본인(`app_users.id`). `null` 이면 **조치 구획을 아예 그리지 않는다** —
   * 쓰기는 전부 401 이고, 닿을 수 없는 버튼을 띄워 두는 것은 나쁜 동선이다.
   */
  readonly viewerPersonId: PersonId | null;
}

/** 명단이 같은가 — 사람과 참가 상태가 모두 같아야 같다. */
function sameRoster(
  a: readonly TimetableParticipant[],
  b: readonly TimetableParticipant[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((person, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      other.participantId === person.participantId &&
      other.status === person.status &&
      other.characterName === person.characterName
    );
  });
}

/**
 * 캐릭터를 바꾼 뒤 창 안에 남기는 말.
 *
 * ★ **토스트가 아니다.** 토스트는 모달 아래에 깔려 정작 읽어야 할 순간에 보이지 않는다.
 * ★ 블록 키를 함께 든다. 요청이 도는 사이 다른 블록을 열었으면 그 블록의 일로 읽히면 안 된다.
 */
interface CharacterNotice {
  readonly blockKey: string;
  readonly tone: "error" | "warn";
  readonly title: string;
  readonly detail: string;
}

/** 확인을 기다리는 삭제 대상. `null` = 확인 패널이 닫혀 있다. */
type PendingRemoval =
  | { readonly kind: "block" }
  | { readonly kind: "run"; readonly runId: RunId };

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 상세 창의 **모든 조치**가 누른 순간에 싣는 것 (비동기 경합 정리 — R1)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 응답은 사용자가 창을 닫거나 다른 블록을 연 **뒤에** 올 수 있다. 그때 콜백이 최신 렌더의
 * `block` · `runs` 를 읽으면 **다른 블록**으로 판정하고, 그 블록을 무효화하고, 그 창에 결과를
 * 그린다(6~8차에 조치마다 하나씩 다시 나온 결함). 그래서 결과를 다루는 데 필요한 것은 전부
 * 누른 순간에 입력으로 싣고, 콜백은 **입력(`variables`)만** 읽는다:
 *   · `blockKey` · `closeGeneration` — 결과가 **창을 움직여도** 되는가(`ownsDialog` — 세대 포함), 결과를 **창 안에
 *     그려도** 되는가(`isBlockShown` — 키만, 2차 K2),
 *     그리고 그 오류를 지금 블록에 그려도 되는가(렌더 가드 — `variables.blockKey`).
 *   · `partyId` · `weekKeys` — 무효화할 화면. 응답을 기다리지 않는 값이라 **실패해도** 쓸 수
 *     있다(R2 — 무효화는 훅 수준 `onSettled` 가 성공 · 실패 모두에서 한다).
 * 이 창의 mutation 은 전부 이것을 입력에 넣는다. 새 조치를 더할 때도 같다.
 * ⚠️ 콜백 안의 `X.reset()` 은 관찰자의 **지금** 요청을 비운다 — 같은 조치가 겹쳐 있으면 새 요청을 떼어낼 수 있지만,
 *    요청이 도는 동안 모든 조치가 막혀 있어(`isBusy`) 겹칠 수 없다.
 */
interface DialogActionContext {
  readonly blockKey: string;
  readonly closeGeneration: number;
  readonly partyId: string;
  readonly weekKeys: readonly WeekKey[];
}

/** 이 창의 mutation 일곱의 이름 — `clearOtherErrors` 가 "자기 외" 를 가른다(3차 M1). */
type DialogMutationName =
  | "removeRuns"
  | "unfix"
  | "fix"
  | "setSignupStatus"
  | "changeCharacter"
  | "changeDuration"
  | "moveRuns";

/**
 * 일곱 mutation 을 한 줄로 다루려고 보는 부분 — "블록이 바뀌면" effect(2차 K1) · 실패 자리(`panelOpen` — 4차 N1) ·
 * `clearOtherErrors`(3차 M1).
 */
interface SettledMutation {
  readonly isError: boolean;
  readonly error: Error | null;
  readonly variables: { readonly blockKey: string } | undefined;
  readonly reset: () => void;
}

/**
 * 방금 빠진 일정 — **블록이 사라진 뒤에도 되돌릴 수 있게** 들고 있는 스냅샷.
 *
 * 런 id 와 **런마다의** 캐릭터만 담는다. 블록 객체를 통째로 들면 재조회 때 낡은 명단을 계속
 * 보여 주게 되는데(머리말 `openKey` 와 같은 함정), 되돌리기에 필요한 것은 이것뿐이다.
 */
interface LeftSnapshot {
  /** 빠진 블록의 키 — 다시 참가하기의 입력(R1)이고, 그 실패를 이 결과 화면에만 그린다(R5). */
  readonly blockKey: string;
  readonly partyName: string;
  readonly rangeText: string;
  readonly entries: readonly SignupEntry[];
  readonly weekKeys: readonly WeekKey[];
  readonly partyId: string;
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 소요 시간을 고친 뒤 **뒤 런이 어떻게 됐는지** 말하는 안내
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * ⚠️ **말하지 않으면 사용자는 시간표가 왜 겹쳐 보이는지 모른다.** 보스 1이 20→40 으로
 *    늘면 같은 묶음의 보스 2는 20분 뒤로 밀리는데(서버가 민다), **클리어·드랍이 붙은
 *    런은 밀지 않는다** — 이미 끝난 일이고 수익이 그 시각의 주차에 매여 있다(§1.3 D1).
 *    그래서 밀리지 않은 런만 제자리에 남아 블록이 겹치고, 시간표는 겹친 블록을 자리를
 *    반씩 나눠 쓰도록 그리므로 증상이 조용하지도 않다. 원인을 아는 쪽은 서버뿐이고
 *    (`durationShift.keptRunIds`), 그 사실을 옮기는 자리가 여기다.
 *
 * ★ 토스트가 아니라 **창 안에 남긴다.** 밀린 결과는 바로 위 보스 목록에서 눈으로
 *   확인하는 것이고, 창을 닫을 때까지 근거가 남아 있어야 한다. 토스트는 몇 초 뒤
 *   사라져 "왜 시간이 바뀌었지"가 다시 미궁이 된다.
 */
interface DurationNotice {
  /** 고친 블록의 키 — 응답 전에 다른 블록을 열었으면 그 블록의 일로 읽히면 안 된다(R5 · `CharacterNotice` 와 같다). */
  readonly blockKey: string;
  readonly bossName: string;
  readonly minutes: number;
  readonly shift: RunDurationShift | null;
}

/**
 * 안내 문장.
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **두 배열을 따로 판단한다.** 하나로 묶으면 안내가 스스로와 모순된다.
 *   ═══════════════════════════════════════════════════════════════════════════
 *   2026-10-11 결함: 첫 줄의 조건이 `shiftedRunIds.length === 0` **하나**였다. 뒤 런이
 *   **전부** 클리어·드랍이면 서버는 `shiftedRunIds: []` + `keptRunIds: [...]` 를 주는데
 *   (도달 가능 확인됨), 그때 화면이 두 줄을 나란히 적었다:
 *     `뒤따르는 일정이 없어 다른 일정은 그대로입니다.`   ← 거짓
 *     `클리어·드랍이 기록된 2건은 밀지 않았습니다 — …`
 *   게다가 그 경우가 **뒤 런이 제자리에 남아 반드시 겹치는 유일한 상황**, 즉 사용자가
 *   가장 조치해야 하는 상황이다. 그래서:
 *     · 밀린 것이 있으면 그 줄을 적고,
 *     · 밀지 않은 것이 있으면 그 줄을 적고 — **하나도 못 밀었으면 "겹칠 수 있다"가
 *       아니라 "겹친다"고 단정한다.** 추측이 아니라 확정된 사실이다.
 *     · 둘 다 없을 때만 "뒤따르는 일정이 없다"고 적는다.
 */
function durationShiftLines(notice: DurationNotice): readonly string[] {
  const lines: string[] = [
    `${notice.bossName} 를 ${String(notice.minutes)}분으로 바꿨습니다.`,
  ];
  const shift = notice.shift;
  const shiftedCount = shift?.shiftedRunIds.length ?? 0;
  const keptCount = shift?.keptRunIds.length ?? 0;

  if (shiftedCount > 0 && shift !== null) {
    const delta = shift.deltaMinutes;
    lines.push(
      `같은 묶음의 뒤 일정 ${String(shiftedCount)}건이 ${String(
        Math.abs(delta),
      )}분 ${delta >= 0 ? "뒤로" : "앞으로"} 밀렸습니다. 파티 전원의 일정이 함께 바뀝니다.`,
    );
  }

  if (keptCount > 0) {
    /*
      ⚠️ 이 줄이 이 안내의 존재 이유다. 빼면 사용자는 겹친 블록만 보고 원인을 모른다.
    */
    lines.push(
      shiftedCount === 0
        ? `뒤 일정 ${String(keptCount)}건이 전부 클리어·드랍 기록이 있어 하나도 밀지 못했습니다 — 수익이 그 시각의 주차에 매여 있습니다. 시간이 겹치니 직접 옮기거나 그대로 두세요.`
        : `그중 클리어·드랍이 기록된 ${String(keptCount)}건은 밀지 않았습니다 — 수익이 그 시각의 주차에 매여 있습니다. 시간이 겹칠 수 있으니 필요하면 직접 옮겨 주세요.`,
    );
  }

  if (shiftedCount === 0 && keptCount === 0) {
    lines.push("뒤따르는 일정이 없어 다른 일정은 그대로입니다.");
  }
  return lines;
}

/** 삭제·취소 결과를 한 문장으로. **서버가 실제로 무엇을 했는지**를 그대로 옮긴다. */
function removalMessage(deleted: number, cancelled: number): string {
  const total = deleted + cancelled;
  if (cancelled === 0) {
    return `일정 ${String(total)}건을 삭제했습니다. 빠진 번호는 그대로 비워 둡니다.`;
  }
  if (deleted === 0) {
    return `${String(total)}건 모두 클리어·드랍 기록이 있어 삭제하지 않고 취소했습니다. 수익 기록은 그대로 남습니다.`;
  }
  return `${String(total)}건 중 ${String(deleted)}건을 삭제하고, ${String(cancelled)}건은 클리어·드랍 기록이 있어 취소했습니다.`;
}

/**
 * 고정 해제 결과를 한 문장으로(2026-12-08). **서버가 센 수**를 그대로 옮긴다 — 지운 것과 취소로
 * 남긴 것은 다른 사실이고(수익 기록이 남느냐), 0건도 그대로 말한다.
 */
function unfixMessage(result: FixedSlotEndResponse): string {
  const removed = result.deletedCount + result.cancelledCount;
  const tail = "지난 일정과 클리어·드랍 기록은 그대로입니다.";
  if (removed === 0) {
    return `다음 주부터 자동으로 잡히지 않습니다. 지울 앞으로의 일정은 없었습니다. ${tail}`;
  }
  const cancelledText =
    result.cancelledCount === 0
      ? ""
      : ` 그중 ${String(result.cancelledCount)}건은 클리어·드랍 기록이 있어 지우지 않고 취소로 남겼습니다.`;
  return `다음 주부터 자동으로 잡히지 않습니다. 앞으로 잡혀 있던 일정 ${String(removed)}건을 치웠습니다.${cancelledText} ${tail}`;
}

/**
 * "매주 고정" 이 **경고로** 끝났을 때 창 안에 남기는 말(2026-12-08) — 바로 끝남 · 다음 주를 못 잡음.
 *
 * ★ 토스트도 함께 띄우지만 그것만으로는 모자란다. 이 창은 닫히지 않고, 토스트는 모달 아래에 깔린다
 *   (`CharacterNotice` 와 같은 이유). 성공은 위에 "고정팟 · 매주 …" 줄이 서는 것으로 보이지만, **바로
 *   끝난 경우는 그 줄이 서지 않아** 창만 보면 아무 일도 없었던 것과 구별되지 않는다.
 * ★ 블록 키를 함께 든다 — 다른 블록을 열었으면 그 블록의 일로 읽히면 안 된다.
 */
interface FixNotice {
  readonly blockKey: string;
  readonly title: string;
  readonly description: string;
  readonly detail: string;
}

/**
 * "매주 고정" 이 **거절**(4xx — 미리보기든 저장이든)됐을 때 조치 줄에 남기는 한 줄(5라운드 F3).
 *
 * ★ 확인 패널 **밖**에 둔다. 거절은 대개 화면이 낡았다는 뜻이라 거절 직후 이 블록과 묶음 목록을 다시 읽는데
 *   (4라운드 D5), 다시 읽은 블록이 이미 고정이면 "매주 고정" 버튼이 감춰지고 패널도 함께 사라진다. 패널 안에 둔
 *   문장은 그때 같이 사라져 **누른 사람이 왜 안 됐는지 모르는 채로** 남는다. 그래서 블록 키와 함께 부모가 든다
 *   (`FixNotice` 와 같은 수명 — 다른 블록을 열면 지운다).
 * ★ 파티 이름 · 시각 범위를 함께 든다 — 다시 읽은 블록의 키가 바뀌면 부모가 그 블록을 찾지 못해 `block` 이
 *   null 이 되는데("사라진 블록" 화면), 그때 창 제목에 쓸 것이 이것뿐이다(`LeftSnapshot` 과 같은 이유).
 */
interface FixRefusalNotice {
  readonly blockKey: string;
  /** 서버 문장 그대로(4xx 응답의 `message`). */
  readonly sentence: string;
  readonly partyName: string;
  readonly rangeText: string;
}

/**
 * 묶음 전체에서 빠진 결과를 **창 밖에서** 말할 때의 토스트(6차 G3 · 7차 H3) — 결과 화면("빠졌습니다")이 설 수 없을 때다:
 * 빠지는 중에 사용자가 닫았거나, 성공 직후 재조회가 블록을 지우기 전에 닫았다. 보스 하나만 빠졌을 때의 토스트와 같은 문구 계열.
 */
const LEFT_BLOCK_TOAST = {
  tone: "success",
  title: "이 일정에서 빠졌습니다",
  description: "나만 빠집니다. 일정 자체는 남아 있고, 내 시간표에서만 사라집니다.",
} as const;

/**
 * 상세 창의 조치 이름 — 실패를 말하는 문구를 고르는 열쇠(아래 표). mutation 하나에 하나이고, 참가 상태만 둘로
 * 갈린다(빠지기 · 다시 참가하기 — 같은 mutation 이지만 사람에게는 다른 일이다).
 */
type DialogAction =
  | "removeRuns"
  | "unfix"
  | "fix"
  | "leave"
  | "rejoin"
  | "changeCharacter"
  | "changeDuration"
  | "moveRuns";

/**
 * 조치마다 **실패 제목은 여기 한 곳**이다(2차 K1). 창 안의 오류 · 창 밖 토스트(R4) · "블록이 스스로 사라짐" 토스트(K1)가
 * 같은 말을 해야 한다 — 세 곳에 따로 적으면 반드시 갈라진다. 상태가 아니라 상수다.
 */
const ACTION_FAILURE_TITLE: Readonly<Record<DialogAction, string>> = {
  removeRuns: "일정을 지우지 못했습니다",
  unfix: "고정을 풀지 못했습니다",
  fix: "고정하지 못했습니다",
  leave: "참가 상태를 바꾸지 못했습니다",
  rejoin: "다시 참가하지 못했습니다",
  changeCharacter: "캐릭터를 바꾸지 못했습니다",
  changeDuration: "소요 시간을 바꾸지 못했습니다",
  moveRuns: "시각을 옮기지 못했습니다",
};

/** "매주 고정" 이 **거절**(4xx)됐을 때의 제목 — 실패가 아니라 "지금은 할 수 없음" 이다(E7). 조치 줄 · 토스트가 같이 쓴다. */
const FIX_REFUSED_TITLE = "고정할 수 없습니다";

/** 참가 상태 mutation 의 입력(`status`) → 조치 이름. */
function signupAction(status: "going" | "declined"): DialogAction {
  return status === "going" ? "rejoin" : "leave";
}

/**
 * 조치 실패를 **창 밖에서** 말하는 토스트 — 창 안에 그릴 자리가 없을 때(R4)와, 창 안에 그렸는데 다시 읽은 블록이 스스로
 * 사라져 창이 닫혔을 때(2차 K1 — `blockVanished`) 둘 다 이것을 쓴다.
 * ★ "매주 고정" 의 거절(4xx)만 주황 · `FIX_REFUSED_TITLE` 이다(E7). 나머지는 빨강이다(§4 — 실패).
 * ★ 사라진 경우는 **왜 창이 닫혔는지**를 덧붙인다. 그 말이 없으면 사용자는 창이 닫힌 것을 보고 성공했다고 믿는다
 *   (보스 3개 삭제가 404 로 실패했는데 그 전 것은 이미 지워져, 다시 읽은 블록의 키가 바뀐 경우).
 */
function actionFailureToast(
  action: DialogAction,
  error: Error,
  blockVanished: boolean,
): ToastInput {
  const refused = action === "fix" && isRefusal(error);
  const sentence = failureSentence(error);
  return {
    tone: refused ? "warning" : "error",
    title: refused ? FIX_REFUSED_TITLE : ACTION_FAILURE_TITLE[action],
    description: blockVanished
      ? `${sentence} 일정이 그사이 바뀌어 창을 닫았습니다. 시간표에서 지금 상태를 확인해 주세요.`
      : sentence,
  };
}

/** 회차 날짜 — 주차 키(`2026-W51`)는 사람이 읽는 말이 아니다. 그 주의 규칙 시각을 `M/d` 로 적는다. */
function occurrenceDay(weekKey: WeekKey, slotTime: FixedSlotTime): string {
  return formatKst(fixedSlotInstant(weekKey, slotTime), "M/d");
}

/** 주차 키들 중 가장 늦은 것(빈 목록이면 `fallback`). 주차 비교는 `weekOffsetFrom` 하나로 한다. */
function latestWeekKey(
  fallback: WeekKey,
  weekKeys: readonly (WeekKey | null)[],
): WeekKey {
  let latest = fallback;
  for (const weekKey of weekKeys) {
    if (weekKey !== null && weekOffsetFrom(weekKey, latest) > 0) latest = weekKey;
  }
  return latest;
}

/**
 * "매주 고정" 의 결과를 **세 갈래**로 — 서버가 실제로 한 일만 말한다(등록 창의 고정 토스트 ②③④와 같은
 * 원칙, 문장만 전환에 맞게). `notice` 는 경고 갈래에만 있다(`FixNotice`).
 *
 * ★ 요일·시각과 날짜는 **응답의 값**(서버가 펼친 회차의 시각 · 기준 주차 · 흡수한 회차)으로 적는다 —
 *   화면 블록의 시작이 아니다(블록이 회차의 뒤 절반일 수 있다 — D2).
 * ★ 성공 문장은 **실제 다음 날짜**를 말한다(교차 검증 D6). 예전의 "다음 주부터" 는 이번 주 블록에서만
 *   맞았다 — 다음 주 블록을 고정하면 첫 자동 생성은 그다음 주이고, 흡수했으면 흡수한 회차 다음이다.
 * ★ 설명(description)은 "무엇이 안 됐는가" 만, "그다음에 어떻게 되는가" 는 사유(detail)가 말한다 —
 *   사유마다 다음이 다르다(등록 창 ★ 설명과 사유).
 * ★ **확인창이 예고한 막힌 주**(`foreseenBlockedWeekKey` — 확인창의 `expected.nextWeekBlockedWeekKey`)만 건너뛰었으면
 *   경고가 아니라 성공이다(6차 G4 · `isOnlyForeseenFixedSlotSkip`). 확인창이 이미 "그 주는 자동으로 잡지 않습니다" 라고
 *   말했으므로 같은 경고를 다시 하지 않고, 첫 자동 날짜를 그 주 + 1 로 적는다. 다른 주가 섞이거나 재시도면 지금처럼 경고다.
 */
function convertOutcome(
  result: FixedSlotConvertResponse,
  foreseenBlockedWeekKey: WeekKey | null,
): {
  readonly tone: "success" | "warning";
  readonly title: string;
  readonly description: string;
  readonly detail: string | null;
} {
  const slotTime: FixedSlotTime = {
    dayOffset: result.dayOffset,
    startMinute: result.startMinute,
  };
  const label = describeFixedSlot(slotTime);
  const made = result.fixed.createdWeekKeys;
  if (result.fixed.endedReason !== null) {
    return {
      tone: "warning",
      title: "고정팟을 걸었지만 바로 끝났습니다",
      description:
        made.length === 0
          ? "이번 일정은 그대로 남고, 매주 자동으로 잡히지는 않습니다."
          : `함께 잡은 ${String(made.length)}주치 일정은 남아 있고, 그 뒤로는 자동으로 잡지 않습니다.`,
      detail: describeFixedSlotEndReason(result.fixed.endedReason),
    };
  }
  const foreseenOnly = isOnlyForeseenFixedSlotSkip(
    result.fixed.failedWeeks,
    foreseenBlockedWeekKey,
  );
  const failure = foreseenOnly ? undefined : result.fixed.failedWeeks[0];
  if (failure !== undefined) {
    const day = occurrenceDay(failure.weekKey, slotTime);
    return {
      tone: "warning",
      title: `고정팟을 걸었습니다 · ${label}`,
      description: failure.retry
        ? `${day} 일정은 아직 만들지 못했습니다.`
        : `${day} 일정은 자동으로 잡지 못했습니다.`,
      detail: failure.reason,
    };
  }

  const sentences: string[] = [];
  if (result.absorbedWeekKey !== null) {
    sentences.push(
      `${occurrenceDay(result.absorbedWeekKey, slotTime)} 일정은 이미 잡혀 있어 고정에 넣었습니다.`,
    );
  }
  const firstMade = made[0];
  if (firstMade === undefined) {
    // 지금 아무것도 만들지 않았다 — 처음 자동으로 잡히는 회차의 날짜를 적는다.
    const nextAuto = shiftWeekKey(
      latestWeekKey(result.anchorWeekKey, [
        result.absorbedWeekKey,
        // 예고한 막힌 주만 건너뛰었으면 그 주 + 1 이 첫 자동 날짜다(확인창과 같은 날짜).
        foreseenOnly ? foreseenBlockedWeekKey : null,
      ]),
      1,
    );
    sentences.push(`${occurrenceDay(nextAuto, slotTime)}부터 매주 자동으로 잡힙니다.`);
  } else {
    sentences.push(
      made.length === 1
        ? `${occurrenceDay(firstMade, slotTime)} 일정도 함께 잡았습니다.`
        : `${occurrenceDay(firstMade, slotTime)}부터 ${String(made.length)}주치 일정도 함께 잡았습니다.`,
      "그 뒤로도 매주 자동으로 잡힙니다.",
    );
  }
  return {
    tone: "success",
    title: `고정팟으로 바꿨습니다 · ${label}`,
    description: sentences.join(" "),
    detail: null,
  };
}

/** 블록의 고정팟 규칙 — 활성 규칙이 만든 런이 하나라도 있으면 그 규칙(시간표 배지와 같은 판정). */
function fixedSlotOf(runs: readonly TimetableRunAt[]): FixedSlotBrief | null {
  for (const run of runs) {
    if (run.fixedSlot !== null) return run.fixedSlot;
  }
  return null;
}

/** 런들이 걸친 주차 전부. 묶음은 목요일 초기화를 넘을 수 있다(수 23:40 ~ 목 00:20). */
function weekKeysOf(runs: readonly TimetableRunAt[]): readonly WeekKey[] {
  return [...new Set(runs.map((run) => getWeekKey(run.scheduledAt)))];
}

const NO_RUNS: readonly TimetableRunAt[] = [];

/**
 * 이 블록을 "매주 고정" 으로 바꿀 수 있는가 — 쓸 수 있는 사람 · 아직 고정이 아님 · **모든 런에 묶음이
 * 있음**(규칙은 "이 묶음을 매주" 다 — 묶음 이전의 예전 런은 서버도 400 으로 거절한다) · **지난 주
 * 블록이 아님**(교차 검증 D6 — 서버도 지난 주 회차를 400 으로 거절한다).
 * ★ 같은 묶음인지는 보지 않는다 — 시간표가 블록을 묶음으로 끊으므로(`sameBundle`) 한 블록은 한 묶음이다.
 * ★ "지난 주" 는 블록의 시작 주차 < 이번 주다. `currentWeekKey` 를 아직 모르면(서버 렌더) 막지 않는다 —
 *   창은 그때 닫혀 있고, 판정은 어차피 서버가 한다.
 */
function isConvertible(
  runs: readonly TimetableRunAt[],
  viewerPersonId: PersonId | null,
  currentWeekKey: WeekKey | null,
): boolean {
  const first = runs[0];
  return (
    viewerPersonId !== null &&
    first !== undefined &&
    fixedSlotOf(runs) === null &&
    runs.every((run) => run.bundleId !== null) &&
    (currentWeekKey === null ||
      weekOffsetFrom(getWeekKey(first.scheduledAt), currentWeekKey) >= 0)
  );
}

/*
  ── 지금이 어느 주인가 — 시계는 **바깥 저장소**로 읽는다 ──────────────────────────
  렌더 중 `new Date()` 를 직접 부르면 순수하지 않다(같은 입력에 다른 출력 — 아래 `UnfixConfirm` 이
  같은 이유로 "시작 전인가" 를 판단하지 않는다). `useSyncExternalStore` 의 스냅샷으로 읽으면 매 렌더
  새로 읽되 React 가 그것을 바깥 값으로 다룬다. 주차 키는 문자열이라 같은 주 동안 스냅샷이 같다.
  ★ 시계는 바뀌어도 알리지 않는다(`subscribeToClock` 은 아무것도 구독하지 않는다) — 목 00:00 을 넘긴
    채 창을 열어 두면 다음 렌더에서야 바뀐다. 버튼 하나의 표시라 그 정도면 충분하고, 서버가 같은 판정을 한다.
  ★ 서버 스냅샷은 `null` 이다 — 서버 렌더에서 이 창은 닫혀 있다.
*/
function subscribeToClock(): () => void {
  return unsubscribeFromClock;
}
function unsubscribeFromClock(): void {
  // 구독한 것이 없으므로 풀 것도 없다.
}
function readCurrentWeekKey(): WeekKey | null {
  return getWeekKey(new Date());
}
function readServerWeekKey(): WeekKey | null {
  return null;
}

export function RunDetailDialog({
  block,
  onClose,
  days,
  viewerPersonId,
}: RunDetailDialogProps) {
  const queryClient = useQueryClient();
  /*
    ★ 결과는 **토스트로** 말한다. 창 안의 한 줄로 두면 수명이 창에 묶이는데, 삭제하면
      블록의 키가 바뀌거나(보스 하나만 삭제) 창이 닫히므로(묶음 삭제) 정작 결과를
      말해야 하는 순간에 문구가 사라진다. 등록 창이 이미 같은 이유로 토스트를 쓴다.
  */
  const toaster = useToaster();
  const dayFieldId = useId();
  const timeFieldId = useId();

  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(
    null,
  );
  /** 시각 옮기기 폼. `null` = 접혀 있다. */
  const [moveForm, setMoveForm] = useState<{
    readonly dayKey: string;
    readonly timeText: string;
  } | null>(null);
  const [left, setLeft] = useState<LeftSnapshot | null>(null);
  /** 소요 시간을 고친 결과. `null` = 아직 고치지 않았다. */
  const [durationNotice, setDurationNotice] = useState<DurationNotice | null>(
    null,
  );
  /**
   * 데려갈 캐릭터 고르기 창의 대상 줄(겹쳐 뜬다 — `RunCharacterPicker` 머리말). `null` = 닫힘.
   * ★ **id 만** 든다. 줄 객체를 들면 재조회 뒤에도 낡은 "지금 캐릭터" 와 편집 상태를 보여 준다.
   */
  const [pickerParticipantId, setPickerParticipantId] = useState<string | null>(
    null,
  );
  const [characterNotice, setCharacterNotice] =
    useState<CharacterNotice | null>(null);
  /** "고정 해제" 확인 패널이 열려 있는가(2026-12-08). 삭제 확인과 같은 모양 — 한 번만 묻는다. */
  const [confirmingUnfix, setConfirmingUnfix] = useState(false);
  /** "매주 고정" 확인 패널이 열려 있는가(2026-12-08). 옮기기 폼 · 삭제 확인과 **함께 열리지 않는다.** */
  const [confirmingFix, setConfirmingFix] = useState(false);
  /*
    ★ (3차 M2) 예전의 `confirmingFixRef`(저장 실패가 왔을 때 패널이 열려 있는가 — 6차 G2)는 없앴다. 저장 실패는 이제
      패널이 열려 있으면 그 안, 아니면 조치 줄 위에 그리므로(`panelOpen` — 4차 N1) 콜백이 패널 상태를 물을 일이 없다.
  */
  const [fixNotice, setFixNotice] = useState<FixNotice | null>(null);
  const [fixRefusal, setFixRefusal] = useState<FixRefusalNotice | null>(null);

  const blockKey = block?.key ?? null;

  /**
   * 이 창이 **지금 그리고 있는** 블록 키 — 커밋된 값(아래 mutation 정리 effect 가 갱신한다). 비동기 응답이
   * "아직 그 블록을 보고 있는가" 를 물을 때 쓴다(`ownsDialog` · `isBlockShown`). 렌더 중에는 읽지 않는다.
   */
  const shownBlockKeyRef = useRef(blockKey);

  /**
   * **사용자가 창을 닫은 횟수**("닫힘 세대" — 7차 H2). `endDialog` 와 언마운트(아래 effect)만 올린다. 비동기 응답은 요청을 보낸 순간의 값과 비교해
   * "그 사이 사용자가 닫았는가" 를 묻는다. `shownBlockKeyRef` 만으로는 이 둘을 가를 수 없다 — 사용자가 닫아도, 블록이
   * **스스로** 사라져도(재조회로 키가 바뀌거나 내가 빠짐) 창의 블록은 똑같이 null 이다.
   */
  const closeGenerationRef = useRef(0);

  /*
    ★ **언마운트도 닫힘이다** — 세대를 올리고 "보이는 블록" 을 비운다. 언마운트는 창이 화면에서 사라졌다는 뜻인데, 사용자가
      시간표 화면을 떠난 경우만이 아니다: **같은 화면 안에서도** 격자가 그 주의 일정을 다시 읽는 동안 `WeekTimetable` 은
      Skeleton 을 돌려주고 이 창을 내린다(`layout === null` — `week-timetable` 의 이른 반환, 2차 K6). 훅 수준 콜백은
      언마운트 뒤에도 돈다(TanStack `Mutation.execute`). 둘을 그대로 두면 사라진 뒤 온 결과를 `ownsDialog` · `isBlockShown`
      이 "창이 그 블록을 보고 있다" 로 읽어 창 안에 그리려다(그릴 창이 없다) **조용히 버린다.** 비우면 창 밖 갈래(토스트 —
      알림 영역은 앱 루트에 있다)로 간다.
  */
  useEffect(
    () => () => {
      closeGenerationRef.current += 1;
      shownBlockKeyRef.current = null;
    },
    [],
  );

  /**
   * 비동기 응답이 **창을 움직여도** 되는가 — 창 닫기 · 결과 화면(`left`) · "사라진 블록" 화면(`fixRefusal`)(7차 H2 · 2차
   * K2). 창 안에 **그리기만** 하는 것은 아래 `isBlockShown` 이다. 보낸 뒤 사용자가 닫지 않았고(세대 같음), 창이 지금 그 블록이거나 그
   * 블록이 스스로 사라져 비었다(null — "빠진 뒤의 결과 화면" · "사라진 블록" 화면이 설 자리다).
   * ★ **다른 블록이 열려 있으면 거짓**이다 — 지난 블록의 결과 화면이 지금 블록을 덮으면 안 된다. 실제로는 이 창이 모달이라
   *   다른 블록을 열려면 먼저 닫아야 하고(세대가 오른다), 부모는 블록을 **키로** 다시 찾으므로 재조회로 키가 바뀐 블록은
   *   "다른 키" 가 아니라 null 로 온다(`week-timetable` 의 `openKey`). 그래서 이 갈래는 방어선이다.
   * ⚠️ 렌더 중에 부르지 않는다(ref 를 읽는다) — mutation 콜백에서만 쓴다.
   */
  const ownsDialog = (generation: number, key: string): boolean => {
    const shown = shownBlockKeyRef.current;
    return (
      closeGenerationRef.current === generation &&
      (shown === key || shown === null)
    );
  };

  /**
   * **그리기** 판정 — 그 블록의 본 화면이 지금 보이는가(2차 K2). 창 안에 **그리는** 것(조치 줄 · 확인 패널의 오류, 소요
   * 시간 · 캐릭터 · 고정 경고 안내)은 이것 하나로 묻는다. 거짓이면 그릴 자리가 없으므로 **토스트로 말하고 그 mutation 을
   * 비운다**(R4) — 조용히 사라지지도, 나중에 연 블록에 서지도 않게.
   * ★ **닫힘 세대를 보지 않는다.** A 를 닫았다가 **A 를 다시 연** 경우도 참이다 — 그 결과는 지금 보이는 바로 그 블록의
   *   것이고, 토스트로 빼면 모달(top layer) 아래에 깔려 보이지 않는다(`CharacterNotice` 머리말). 세대는 **창을 움직이는**
   *   판정(`ownsDialog`)에만 쓴다 — 사용자가 닫은 창을 다시 띄우면 안 되기 때문이다.
   * ⚠️ 렌더 중에 부르지 않는다(ref 를 읽는다) — mutation 콜백에서만 쓴다.
   */
  const isBlockShown = (key: string): boolean =>
    shownBlockKeyRef.current === key;

  /** 누른 순간의 블록과 닫힘 세대(`DialogActionContext` — R1). ⚠️ 이벤트 핸들러에서만 부른다(ref 를 읽는다). */
  const actionContextOf = (target: TimetableBlock): DialogActionContext => ({
    blockKey: target.key,
    closeGeneration: closeGenerationRef.current,
    partyId: target.partyId,
    weekKeys: weekKeysOf(target.runs),
  });

  /**
   * **창을 끝내는 길**(7차 H3에서 둘로 갈랐다) — 결과 화면의 버튼(닫기 · 다시 참가하기 · 그 화면의 닫기 단추)이 부른다.
   * 사용자 닫힘의 나머지 길은 아래 `closeDialog` 이고, 그것도 결국 이것을 지난다.
   * ★ 닫힘 세대를 올린다(`closeGenerationRef`).
   * ★ 고정 거절 안내(`fixRefusal`)를 지운다(5라운드 F3). 그 안내는 블록이 **스스로** 사라졌을 때(거절 뒤 재조회로 키가
   *   바뀜) "사라진 블록" 화면으로 남아야 하는데, 사용자가 닫은 경우까지 그 화면이 뜨면 닫은 창이 다시 열린다.
   * ★ `left`(빠진 뒤의 결과 화면)도 지운다(6차 G3). 빠지기가 성공한 직후 재조회가 블록을 지우기 전에 사용자가 닫으면, 닫힌 뒤
   *   `block` 이 null 이 되면서 남아 있던 `left` 가 "빠졌습니다" 창을 **다시 띄웠다.** 결과 화면은 블록이 **스스로** 사라질 때만
   *   선다 — 그 경우는 이 함수를 지나지 않으므로 되돌리기 흐름은 그대로다.
   */
  /*
   * ★ **오류로 끝난 요청을 전부 조용히 비운다**(8차 J3 의 참가 상태 하나 → 2차 K1 에서 일곱 모두). 사용자가 닫았으면 그
   *   오류는 창 안에서 이미 봤다. 그리고 이것이 아래 "블록이 바뀌면" effect 의 **판정 전제**다 — 그 effect 가 블록이 사라진
   *   순간 오류로 남아 있는 요청을 보면, 사용자가 닫은 것이 아니라 블록이 **스스로** 사라진 것이므로 토스트로 말한다.
   *   (결과 화면은 블록이 null 인 채로 닫혀 닫는 순간에는 그 effect 가 돌지 않는다 — 키가 null 그대로다. 다음 블록을 열 때
   *   (null → B)는 돌지만 그린 **뒤**라, 그 한 프레임은 렌더 가드 R5 가 막는다.)
   *   이벤트 핸들러에서 부르므로 렌더 중 저장소 변경이 아니다. 진행 중인 요청은 비우지 않는다 — 그 결과는 훅 수준 콜백이
   *   닫힘 세대를 보고 토스트로 말한다(R4).
   * ★ `useCallback` 이 아니라 평범한 함수다 — mutation 들은 아래에서 선언되므로 의존성 배열에 넣으면 렌더 중에 선언 전
   *   접근이 된다. 본문은 부를 때만 읽으므로 문제가 없다.
   */
  const endDialog = () => {
    closeGenerationRef.current += 1;
    setFixRefusal(null);
    setLeft(null);
    for (const mutation of [
      removeRuns,
      unfix,
      fix,
      setSignupStatus,
      changeCharacter,
      changeDuration,
      moveRuns,
    ]) {
      if (mutation.isError) mutation.reset();
    }
    onClose();
  };

  /**
   * **사용자가 창을 닫는 길** — 닫기 단추 · 바깥 누름 · Esc · 조치가 성공한 뒤 닫힘 · "사라진 블록" 화면.
   * ★ 빠지기가 성공해 `left` 가 섰는데 재조회가 블록을 지우기 **전에** 닫으면(7차 H3) 결과 화면을 보지 못한 채 끝난다 —
   *   아무 말 없이 닫히면 조용한 성공이다. 그래서 지우기 전에 같은 성공 토스트를 띄운다.
   * ★ 결과 화면 **자체**의 버튼은 이것이 아니라 `endDialog` 를 부른다 — 결과를 이미 본 뒤라 토스트가 중복이다.
   */
  const closeDialog = () => {
    if (left !== null) toaster.notify(LEFT_BLOCK_TOAST);
    endDialog();
  };

  /**
   * **새 조치를 시작하면 지난 실패는 이미 본 것이다**(3차 M1) — 모든 조치의 `onMutate` 가 자기 외 mutation 중 오류로 끝난
   * 것을 비운다. 창 안 오류의 수명 규칙: **사용자가 그 창에서 다른 일을 하기 전까지만** 산다(나머지 반은 접는 버튼 —
   * "그대로 둡니다" · "취소" · "알겠습니다" 가 자기 mutation 의 실패를 비운다).
   * ★ 이것이 없으면: 소요 시간 409 를 본 뒤 보스 하나를 지워 블록 키가 바뀌면, "블록이 바뀌면" effect 가 남은 409 를 보고
   *   "그사이 바뀌어 창을 닫았습니다" 로 **이미 본 실패를 다시** 말했다. 이제 그 effect 가 보는 오류는 마지막 조치의, 아직
   *   접지 않은 실패뿐이다 — 그 조치 때문에 블록이 사라졌으니 말하는 것이 맞다.
   * ★ 캐릭터 실패는 mutation 오류와 따로 창 아래 안내(`characterNotice`)로도 서므로 그것도 걷는다.
   * ★ `endDialog` 와 같은 이유로 평범한 함수다(mutation 들이 아래에서 선언된다). `onMutate` 는 누른 순간에 돌므로 읽는 값은
   *   그때의 것이다.
   */
  const clearOtherErrors = (self: DialogMutationName) => {
    const named: readonly (readonly [DialogMutationName, SettledMutation])[] =
      [
        ["removeRuns", removeRuns],
        ["unfix", unfix],
        ["fix", fix],
        ["setSignupStatus", setSignupStatus],
        ["changeCharacter", changeCharacter],
        ["changeDuration", changeDuration],
        ["moveRuns", moveRuns],
      ];
    for (const [name, mutation] of named) {
      if (name !== self && mutation.isError) mutation.reset();
    }
    if (self !== "changeCharacter" && characterNotice?.tone === "error") {
      setCharacterNotice(null);
    }
  };

  /**
   * 다른 조치를 **시작하면** 빠진 뒤의 결과(`left`)는 지난 일이다(8차 J2) — 그러나 말없이 지우면 빠지기의 성공이 아무 말
   * 없이 사라진다: 빠지기가 성공해 `left` 가 선 뒤 재조회가 블록을 지우기 **전에** 소요 시간 · 캐릭터 · 옮기기 · 고정 ·
   * 해제를 누르면 결과 화면도 토스트도 없다. 그래서 `closeDialog` 와 같은 성공 토스트를 띄우고 지운다.
   * ★ `removeRuns` 는 이것을 쓰지 않는다(그 `onMutate` 머리말). `onMutate` 는 누른 순간에 돌므로 `left` 는 그때의 값이다.
   */
  const retireLeft = () => {
    if (left !== null) toaster.notify(LEFT_BLOCK_TOAST);
    setLeft(null);
  };

  /*
    ── 다른 블록을 열면 직전 창에서 하던 것은 **전부 지난 일**이다 ──────────────
    확인 패널이 열린 채로 남으면 **다른 일정에 대한 확인을 그대로 누르게** 되므로
    특히 위험하다.

    ★ `useEffect` 가 아니라 **렌더 중 조정**이다(React 공식 "Adjusting state when a
      prop changes"). effect 로 하면 잘못된 내용을 한 번 그린 뒤 지우는 셈이라 확인
      패널이 한 프레임 깜빡이고, 린트도 그 이유로 막는다(`set-state-in-effect`).
    ★ `blockKey` 만 본다 — 블록 **객체**는 재조회마다 참조가 갈리므로 그것을 기준으로
      삼으면 60초마다 사용자가 하던 조작이 초기화된다.
  */
  /*
    ★ **창이 닫힐 때(`blockKey` → null)도 같은 자리 · 같은 방식으로** 지운다(5라운드 F2). 예전에는 다른 블록을
      열 때만 지워서, "매주 고정" 확인을 연 채로 닫고 **같은 블록을** 다시 열면 패널이 열린 채로 서 있었다 —
      키가 같으니 "다른 블록" 판정에 걸리지 않았다. 해제 확인 · 삭제 확인 · 옮기기 폼도 같은 꼴이었다.
      창을 닫았으면 지난 일이다.
    ★ 이 조정은 `blockKey` 가 null 로 바뀐 **까닭을 모른다** — 사용자가 닫았는지, 블록이 스스로 사라졌는지(재조회로 키가
      바뀜 · 내가 빠짐). 그래서 null 에서도 **남기는 것 둘**이 있고, 사용자가 닫은 경우는 `endDialog` 가 먼저 지운다:
      · `left` — 빠지기 직후 블록이 격자에서 **스스로** 사라지는 그 순간이 "빠진 뒤의 결과 화면" 이다. 여기서 지우면
        되돌릴 길이 사라진다. 다른 블록을 열 때는 지운다. 사용자가 닫았으면 `endDialog` 가 지웠다(6차 G3) — 성공 직후
        재조회 전에 닫은 경우의 결과는 `closeDialog` 가 토스트로 말한다(7차 H3).
      · `fixRefusal` — 거절 뒤 다시 읽은 블록이 사라졌으면(키가 바뀜) "사라진 블록" 화면이 그 문장을 말한다.
        사용자가 닫은 경우는 `endDialog` 가 먼저 지웠다. 다른 블록을 열면 그 블록의 일이 아니므로 지운다.
    ★ mutation 의 낡은 오류는 여기서 지우지 않는다 — 렌더 중에 외부 저장소(TanStack)를 바꿀 수 없다. 아래
      "오류로 끝난 요청" effect 가 같은 판정(`blockKey` 가 바뀜)으로 지운다.
  */
  const [seenKey, setSeenKey] = useState<string | null>(blockKey);
  if (blockKey !== seenKey) {
    setSeenKey(blockKey);
    setPendingRemoval(null);
    setMoveForm(null);
    if (blockKey !== null) setLeft(null);
    /* 다른 블록의 안내가 남으면 **방금 안 고친 일정을 고쳤다고** 말하게 된다. */
    setDurationNotice(null);
    setPickerParticipantId(null);
    /* 같은 블록을 다시 열 때 옛 문구가 남아 있으면 안 된다. */
    setCharacterNotice(null);
    // 다른 일정의 "고정 해제" 확인을 그대로 누르게 두면 안 된다(삭제 확인과 같은 이유).
    setConfirmingUnfix(false);
    // "매주 고정" 도 같다 — 다른 블록을 고정하게 된다.
    setConfirmingFix(false);
    setFixNotice(null);
    if (
      blockKey !== null &&
      fixRefusal !== null &&
      fixRefusal.blockKey !== blockKey
    ) {
      setFixRefusal(null);
    }
  }

  /*
    ── "매주 고정" 을 막아야 하는가 — 그 묶음에 **다른 시각의 고정팟**이 이미 있다 · 묶음이 보관됐다 ──────
    ★ 등록 창과 **같은 쿼리 · 같은 옵션**이다(`queryKeys.db.party.myBundles()` + `fetchMyBundles`,
      `BundleOptionWire.fixedSlot`). 한 묶음에 활성 규칙은 하나라, 있으면 서버도 409 로 거절한다 —
      누르기 전에 그 규칙의 시각을 말해 "그 일정을 찾아 풀면 된다" 를 알린다.
    ★ **보관된 묶음이면 버튼을 감춘다**(교차 검증 D5). `fetchMyBundles` 는 "내 파티의 **살아 있는** 묶음
      전부" 다(`schedule-repo` — 내가 구성원인 파티 · `archived_at is null`). 그래서 다 읽었는데 이 블록의
      묶음이 없으면 보관된 묶음이고, 서버도 400 으로 거절한다 — 누를 수 없는 버튼을 띄우지 않는다.
    ★ 이 블록 자신이 고정이면 버튼이 없으므로 읽지 않는다(`enabled`). 캐시는 등록 창과 공유한다.
    ★ 로딩 중 · 실패면 **막지도 감추지도 않는다** — 버튼은 그 자리에 열려 있고 판정은 서버(미리보기의
      409 · 400)가 한다. 로딩 때문에 버튼이 사라졌다 나타나면 조치 줄이 흔들린다.
    ⚠️ 훅이라 아래 "빠진 뒤의 결과 화면" 의 이른 반환보다 **앞**에 있어야 한다.
  */
  const currentWeekKey = useSyncExternalStore(
    subscribeToClock,
    readCurrentWeekKey,
    readServerWeekKey,
  );
  const convertCandidate = isConvertible(
    block?.runs ?? NO_RUNS,
    viewerPersonId,
    currentWeekKey,
  );
  const bundlesQuery = useQuery({
    ...dbQueryOptions(queryKeys.db.party.myBundles()),
    queryFn: fetchMyBundles,
    enabled: convertCandidate,
  });
  const blockBundleId = block?.runs[0]?.bundleId ?? null;
  const blockBundle =
    blockBundleId === null
      ? undefined
      : bundlesQuery.data?.find((bundle) => bundle.bundleId === blockBundleId);
  const bundleFixedSlot = blockBundle?.fixedSlot ?? null;
  /** 다 읽었는데 이 블록의 묶음이 목록에 없다 = 보관된 묶음(D5). */
  const bundleArchived =
    bundlesQuery.data !== undefined && blockBundle === undefined;
  const convertible = convertCandidate && !bundleArchived;

  /**
   * ★ **한 번의 일정 변경이 움직이는 것 전부** (§2.4 Rule 5).
   *
   * ⚠️ `runs.timetable(weekKey)` 는 `runs.list(partyId, weekKey)` 의 **형제**다.
   *    접두사가 겹친다고 자동으로 덮이지 않는다 — 2026-08-20 에 정확히 이 함정으로
   *    일정을 만들어도 시간표가 갱신되지 않았다. **지금 보고 있는 화면이 시간표라**
   *    이 줄이 빠지면 조치 결과가 눈앞에서 보이지 않는다.
   * ⚠️ 주차를 **집합으로** 받는다. 시각을 다음 주로 옮기면 이번 주에서 사라지고 다음 주에
   *    나타나므로 두 주차를 모두 날려야 한쪽이 유령 항목을 들고 남지 않는다.
   * ★ `income.root()` 까지 날린다 — 참가 인원과 입장 인원이 바뀌면 분배 몫이 다시
   *   계산된다(`distribute_meso`). 금액을 화면이 다시 적지 않으므로 무효화가 유일한 길이다.
   * ★ 목록은 `refreshRunChange` **하나**가 갖는다. 그것은 재조회가 끝날 때까지 기다릴 수 있는
   *   약속을 돌려주고("매주 고정" 이 쓴다 — 그 mutation 머리말), 이 함수는 기다리지 않는 모양이다.
   */
  const refreshRunChange = useCallback(
    (partyId: string, weekKeys: readonly WeekKey[]): Promise<unknown> =>
      Promise.all([
        ...[...new Set(weekKeys)].flatMap((key) => [
          queryClient.invalidateQueries({
            queryKey: queryKeys.db.runs.list(partyId, key),
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.db.party.mine(key),
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.db.runs.timetable(key),
          }),
        ]),
        queryClient.invalidateQueries({
          queryKey: queryKeys.db.dashboard.root(),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.db.income.root(),
        }),
      ]),
    [queryClient],
  );
  /**
   * 다른 조치(옮기기 · 소요 시간 · 캐릭터 · 삭제 · 빠지기)의 무효화 — `refreshRunChange` 에 **열린 "매주 고정"
   * 미리보기**를 더한다. 소요 시간을 고치면 회차의 이어짐이 바뀌어 미리보기가 낡는다(`runs.list` ·
   * `runs.timetable` 의 형제라 명시해야 한다 — `fixedSlotPreviewRoot` 머리말).
   * ★ "매주 고정" 자신의 실패에는 이것을 쓰지 않는다(`fix` 의 `onError`) — 확인창이 서버 오류 문장("확인창을
   *   다시 열어 주세요")을 보여 주는 동안 그 아래 미리보기가 말없이 바뀌면 사람은 어느 쪽이 지금인지 모른다.
   */
  const invalidateRunChange = useCallback(
    (partyId: string, weekKeys: readonly WeekKey[]) => {
      void refreshRunChange(partyId, weekKeys);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.runs.fixedSlotPreviewRoot(),
      });
    },
    [queryClient, refreshRunChange],
  );
  /**
   * "매주 고정" 이 **거절**(미리보기 4xx — 4라운드 D5)되거나 저장이 실패했을 때 — 이 블록과 묶음 목록을 다시
   * 읽는다. 거절은 대개 화면이 낡았다는 뜻이다(그사이 누가 고정했거나 · 옮겼거나 · 지웠다). 다시 읽어야 이 창이
   * 지금의 진실(고정 줄 · "이미 고정팟" 안내 · 바뀐 블록)을 그린다. 미리보기 거절 때 이것이 없으면 사람은 주황
   * 안내만 보고, 창을 닫았다 열어도 같은 낡은 블록 · 같은 버튼을 본다.
   * ★ 미리보기(`fixedSlotPreviewRoot`)는 **날리지 않는다** — 방금 받은 거절 문장이 말없이 바뀌면 안 되고, 날리면
   *   거절 → 무효화 → 다시 거절이 이어진다. 블록이 실제로 바뀌면 `key` 가 바뀌어 패널이 새로 묻는다.
   */
  const refreshAfterFixRefusal = useCallback(
    (partyId: string, weekKeys: readonly WeekKey[]) => {
      void refreshRunChange(partyId, weekKeys);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.party.myBundles(),
      });
    },
    [queryClient, refreshRunChange],
  );

  /**
   * 삭제 또는 취소 — **어느 쪽인지는 서버가 판정한다**(`removePartyRun` 머리말).
   *
   * ⚠️ **낙관적으로 처리하지 않는다.** 클라이언트가 "클리어 붙었나요?"를 먼저 묻고 다시
   *    부르는 왕복을 만들면 그 사이에 같이 간 사람이 클리어를 체크하는 순간 판정이
   *    뒤집힌다. 응답의 `outcome` 이 말해 주는 것을 그대로 옮긴다.
   * ★ 낱개와 묶음이 **같은 판정**을 쓴다(서버의 `applyRunRemoval` 하나). 그래서 여기서는
   *   대상 개수만 보고 경로를 고른다.
   */
  const removeRuns = useMutation({
    /*
      ★ 다른 조치를 **시작하면** 고정 거절 안내(`fixRefusal`)는 지난 일이다(5라운드 F3). 보스 하나 삭제 · 빠지기 ·
        옮기기 · 소요 시간처럼 이 블록의 키를 바꾸는 조치 뒤에 안내가 남아 있으면, 부모가 블록을 찾지 못한 순간
        "사라진 블록" 화면이 **사용자가 한 일을 '그사이 바뀌었다' 고** 말하게 된다. 아래 mutation 모두 같다.
    */
    /*
      ★ 빠진 뒤의 결과(`left`)는 **누를 때가 아니라 성공했을 때** 지운다(2차 K3 — 8차 J2 를 고쳤다). 빠지기가 성공해 `left`
        가 선 뒤 재조회 전에 삭제를 누른 경우:
        · **묶음 전체** 삭제 성공 → 빠지기의 결과는 삭제로 대체된다. 삭제 토스트가 서버가 한 일을 말하므로 결과 화면을
          세우지 않는다(`onSuccess` — "빠졌습니다 · 일정은 남아 있고" 와 "일정을 지웠습니다" 가 함께 말하면 어긋난다).
        · **보스 하나** 삭제 성공 → `left` 를 남기되 지운 런을 되돌리기 입력에서 뺀다(3차 M3 · 4차 N3 — `onSuccess`).
          나머지 일정에서 빠진 사실과 되돌리기는 여전히 참이다.
        · 삭제 실패 → `left` 가 남는다. 빠지기는 실제로 성공했으므로 재조회가 블록을 지우면 결과 화면이 서는 것이 맞다.
          삭제 실패는 창 안(삭제 확인이 열려 있으면 그 안, 접혀 있으면 조치 줄 위 — 4차 N1)이나 "블록이 바뀌면" effect 의
          토스트가 말한다(2차 K1).
        누를 때 지우던 예전에는 삭제가 실패하면 빠지기의 성공이 결과 화면도 토스트도 없이 사라졌다.
      ★ 그래서 여기만 `retireLeft` 를 쓰지 않는다. 나머지 조치는 누를 때 `retireLeft` 다 — 그 조치들의 결과는 빠지기를
        대체하지 않으므로 빠지기의 성공을 먼저 말하고 지운다.
    */
    onMutate: () => {
      clearOtherErrors("removeRuns"); // 지난 실패는 이미 본 것이다(3차 M1 — `clearOtherErrors` 머리말)
      setFixRefusal(null);
    },
    /*
      ★ 블록 키 · 런 수 · 닫힘 세대는 **누른 순간의 값**을 입력에 싣는다(8차 J1 · `DialogActionContext` — R1). 콜백이 최신
        렌더의 `block` 을 읽으면, 응답 전에 닫고 다른 블록을 열었을 때 **그 블록**으로 "전부 지웠나" 를 판정하고 그 창을 닫는다.
    */
    mutationFn: async (
      input: DialogActionContext & {
        readonly runIds: readonly RunId[];
        readonly blockRunCount: number;
      },
    ) => {
      const runIds = input.runIds;
      const single = runIds.length === 1 ? runIds[0] : null;
      if (single !== undefined && single !== null) {
        const result = await removePartyRun(single);
        return {
          weekKeys: [result.weekKey] as readonly WeekKey[],
          deleted: result.outcome === "deleted" ? 1 : 0,
          cancelled: result.outcome === "cancelled" ? 1 : 0,
        };
      }
      const result = await removePartyRuns(runIds);
      return {
        weekKeys: result.weekKeys,
        deleted: result.deletedCount,
        cancelled: result.cancelledCount,
      };
    },
    onSuccess: (result, input) => {
      /*
        ★ **서버가 실제로 무엇을 했는지**를 그대로 옮긴다. 취소는 기록이 남고 삭제는
          사라진다 — "처리했습니다" 로 뭉뚱그리면 사용자는 자기 수익 기록이 어떻게
          됐는지 알 수 없다.
      */
      toaster.notify({
        tone: "success",
        title:
          result.cancelled > 0 && result.deleted === 0
            ? "일정을 취소했습니다"
            : "일정을 지웠습니다",
        description: removalMessage(result.deleted, result.cancelled),
      });
      /*
        묶음을 통째로 지웠으면 그릴 것이 남지 않는다 → 창을 닫는다. 보스 하나만 지우면 여기서는 닫지 않지만, 블록 키(런 id 를
        이은 값)가 바뀌어 재조회 뒤 부모가 그 블록을 찾지 못하므로 창은 그때 저절로 닫힌다(열어 두지 못한다).
        ★ 창(확인 패널 · 닫기)은 **사용자가 그 사이 닫지 않았을 때만** 건드린다(`ownsDialog` — 8차 J1 · R3). 닫았다가 다른
          블록을 열었으면 그 창을 닫으면 안 된다 — 결과는 위 토스트가 이미 말했다.
      */
      if (!ownsDialog(input.closeGeneration, input.blockKey)) return;
      setPendingRemoval(null);
      /*
        묶음 **전체**를 지웠을 때만 빠지기의 결과(`left`)를 걷는다(3차 M3) — `endDialog` 가 창을 끝내며 함께 지운다. `closeDialog`
        가 아니다: 그것은 `left` 를 보고 "빠졌습니다" 토스트를 띄우는데, 결과는 위 삭제 토스트가 이미 말했다.
      */
      if (input.runIds.length >= input.blockRunCount) {
        endDialog();
        return;
      }
      /*
        보스 하나만 지웠으면 `left` 를 남기되 **지운 런을 되돌리기 입력에서 뺀다**(4차 N3). 남겨 두면 결과 화면의 "다시
        참가하기" 가 없는 런에 참가를 보내 404 · 400 으로 실패하고, 되돌릴 길이 영영 막힌다. 다 빠졌으면 되돌릴 것이 없다.
        ★ 함수형 갱신이다 — 콜백이 보는 `left` 는 마지막 렌더의 값이다.
        ★ `rangeText`(결과 화면 머리의 시각 범위)는 고치지 않는다 — 지운 보스의 시각이 범위 끝에 남을 수 있다(받아들임).
      */
      const removed = new Set<RunId>(input.runIds);
      setLeft((current) => {
        if (current === null) return null;
        const entries = current.entries.filter(
          (entry) => !removed.has(entry.runId),
        );
        if (entries.length === current.entries.length) return current;
        return entries.length === 0 ? null : { ...current, entries };
      });
    },
    /*
      그 블록이 보이면 창이 말한다 — 삭제 확인이 열려 있으면 그 안, 접혀 있으면 조치 줄 위(R5 · 4차 N1). 아니면 토스트로 말하고 비운다(R4). 창 안에 남긴 실패는, 이어진 재조회로
      블록이 스스로 사라지면 "블록이 바뀌면" effect 가 토스트로 옮긴다(2차 K1 — 앞의 것은 이미 지워져 키가 바뀐 경우).
    */
    onError: (error, input) => {
      if (isBlockShown(input.blockKey)) return;
      toaster.notify(actionFailureToast("removeRuns", error, false));
      removeRuns.reset();
    },
    // 무효화는 성공 · 실패 모두 여기서 한다(R2) — 누른 순간의 블록 주차 + 응답이 말한 주차.
    onSettled: (result, _error, input) => {
      invalidateRunChange(input.partyId, [
        ...input.weekKeys,
        ...(result?.weekKeys ?? []),
      ]);
    },
  });

  /**
   * **고정 해제**(2026-12-08) — 규칙을 끝내고, 그 규칙에 묶인 런 중 **첫 보스가 아직 시작하지
   * 않은 회차**를 서버가 치운다(`endFixedSlot` 머리말). 지난 런과 기록은 남는다.
   *
   * ★ 무효화(§2.4 Rule 5 — 키를 **명시**한다):
   *   · 서버가 돌려준 주차(치운 런이 있던 주) + **이번 주 · 다음 주**(자동 생성 창) + **이 블록의
   *     주차**(배지가 사라져야 하는 지금 화면) — `invalidateRunChange` 가 그 주차마다
   *     `runs.list` · `party.mine` · `runs.timetable` 을 날린다.
   *   · `party.bundles(partyId)` · `party.myBundles()` — `/parties` 의 "고정 · 매주 …" 줄.
   * ★ 결과와 상관없이 창을 닫는다. 지금 블록이 시작 전이었으면 함께 치워져 그릴 것이 없고,
   *   지난 블록이면 배지만 사라진다 — 어느 쪽이든 토스트가 서버가 한 일을 말한다.
   */
  const unfix = useMutation({
    onMutate: () => {
      clearOtherErrors("unfix"); // 3차 M1
      setFixRefusal(null); // `removeRuns` 의 onMutate ★
      retireLeft(); // 빠지기의 성공을 말없이 지우지 않는다(`retireLeft`)
    },
    // 누른 순간의 블록과 닫힘 세대를 싣는다(`DialogActionContext` — R1).
    mutationFn: (input: DialogActionContext & { readonly slotId: string }) =>
      endFixedSlot(input.slotId),
    onSuccess: (result, input) => {
      toaster.notify({
        tone: "success",
        title: result.alreadyEnded
          ? "이미 풀린 고정팟입니다"
          : "고정을 풀었습니다",
        description: unfixMessage(result),
      });
      // 사용자가 그 사이 닫았으면(다른 블록을 열었을 수 있다) 창을 건드리지 않는다 — 결과는 위 토스트가 말했다(8차 J1 · R3).
      if (!ownsDialog(input.closeGeneration, input.blockKey)) return;
      setConfirmingUnfix(false);
      closeDialog();
    },
    // 그 블록이 보이면 창이 말한다 — 해제 확인이 열려 있으면 그 안, 아니면 조치 줄 위(R5 · 2차 K1 · 4차 N1). 아니면 토스트로 말하고 비운다(R4).
    onError: (error, input) => {
      if (isBlockShown(input.blockKey)) return;
      toaster.notify(actionFailureToast("unfix", error, false));
      unfix.reset();
    },
    /*
      ★ 무효화는 성공 · 실패 모두 여기서 한다(R2 — 범위는 머리말 그대로). 실패도 날린다: 거절은 대개 그사이 누가 풀었거나
        회차가 바뀌었다는 뜻이고, 다시 읽어야 이 창이 지금의 진실을 그린다. 응답의 주차는 성공에서만 있다.
    */
    onSettled: (result, _error, input) => {
      const thisWeek = getWeekKey(new Date());
      invalidateRunChange(input.partyId, [
        ...input.weekKeys,
        thisWeek,
        shiftWeekKey(thisWeek, 1),
        ...(result?.weekKeys ?? []),
      ]);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.party.bundles(input.partyId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.party.myBundles(),
      });
    },
  });

  /**
   * **매주 고정**(2026-12-08) — 이 블록의 **회차**를 고정팟 규칙으로 바꾼다. 서버가 규칙을 저장하고, 그
   * 회차의 런에 규칙 id 와 첫 회차 키를 찍고, (이미 잡혀 있던 다음 회차가 있으면 흡수하고) 다음 주를
   * 채운다(`convertRunsToFixedSlot` 머리말). 보내는 것은 **확인창 미리보기의 `runIds`**(서버가 펼친 회차)와
   * **확인창이 말한 값**(`expected` — 요일·시각 · 기준 주차 · 참가자 id · 흡수할 런, 3라운드 E4 · 4라운드 D6)이다. 저장되는
   * 요일·시각 · 보스 · 참가자는 서버가 그 런들에서 읽고, 다시 펼친 결과가 보낸 것과 하나라도 다르면 409 다.
   *
   * ★ **창을 닫지 않는다.** 무효화 뒤 같은 블록에 "고정팟 · 매주 …" 줄과 해제 버튼이 서는 것이 성공의
   *   증거다. 해제(`unfix`)가 창을 닫는 것과 다른 이유: 해제는 이 블록이 사라질 수 있지만, 고정은
   *   이 블록을 그대로 둔다.
   * ★ **재조회가 끝날 때까지 기다린다**(`onSuccess` 가 약속을 돌려주면 mutation 은 그동안 pending 이다).
   *   기다리지 않으면 패널이 닫힌 순간 "매주 고정" 버튼이 그대로 다시 보였다가 잠시 뒤 고정 줄로
   *   바뀐다 — 그 사이는 아무 일도 없었던 것처럼 보인다. 그동안 버튼은 "고정하는 중…" 이다.
   * ★ 무효화(§2.4 Rule 5 — 키를 **명시**한다, 해제와 등록 창 고정 경로를 합친 범위):
   *   · 응답의 `weekKeys`(규칙이 찍힌 첫 회차 + 흡수한 회차의 런이 걸친 시간표 주차 — 배지가 서야 하는
   *     화면들. 서버가 회차를 펼치므로 수 23:30 → 목 00:30 회차는 실제로 두 주차다) + 서버가 만든 회차와
   *     **각각의 다음 주**(회차 키와 시간표 주차가 다를 수 있다 — 자정 · 목 00:00 을 넘는 회차는 뒤 보스가
   *     다음 주차에 선다) → `refreshRunChange` 가 주차마다 `runs.list` · `party.mine` · `runs.timetable` +
   *     `dashboard` · `income`.
   *   · `party.bundles(partyId)` · `party.myBundles()` — `/parties` 의 "고정 · 매주 …" 줄과 위의 "이미
   *     고정팟" 판정. 둘은 서로의 접두사가 아니다(§2.4 경고).
   * ★ 실패하면 이 블록과 묶음 목록을 다시 읽는다 — 409 는 대개 그사이 누가 고정했거나 회차가 바뀐
   *   것이고, 재조회가 지금의 진실(고정 줄 · "이미 고정팟" 안내)을 그린다. 문장은 서버 문구 그대로 싣는다 —
   *   거절(4xx)은 조치 줄의 주황 안내(`FixRefusal`), 실패(5xx · 네트워크)는 빨간 `ErrorState` 로 확인 패널이 열려
   *   있으면 그 안 고정하기 위, 접혀 있으면 조치 줄 위다(E7 · 4차 N1). 실패는 블록이 아직 고정이 아닐 때만 그린다
   *   (4차 N4 — `panelOpen` 머리말). 미리보기는 **다시 묻지 않는다**(`invalidateRunChange` 머리말 ★) — 문장이
   *   "확인창을 다시 열어 주세요" 이고, 다시 열면 새로 묻는다(`previewQueryOptions` — gcTime 0).
   */
  const fix = useMutation({
    onMutate: () => {
      clearOtherErrors("fix"); // 3차 M1
      retireLeft(); // `retireLeft`(8차 J2 · 말없이 지우지 않는다) — 거절 안내는 "매주 고정" 토글이 이미 지웠다.
    },
    // 누른 순간의 블록과 닫힘 세대를 싣는다(`DialogActionContext` — R1).
    mutationFn: (
      input: DialogActionContext & {
        /** 확인창이 보여 준 미리보기 — 저장 본문의 `runIds`(서버가 펼친 회차)다. */
        readonly preview: FixedSlotConvertPreview;
        /** 확인창이 사람에게 말한 값(E4) — 서버가 다시 낸 값과 다르면 409 다. */
        readonly expected: FixedSlotConvertExpected;
        /** 거절 안내가 "사라진 블록" 화면에 설 때의 제목 · 설명(`FixRefusalNotice`). */
        readonly partyName: string;
        readonly rangeText: string;
      },
    ) =>
      convertRunsToFixedSlot({
        runIds: input.preview.runIds,
        expected: input.expected,
      }),
    /*
      ★ 성공의 무효화는 **여기서 기다린다**(머리말 — 재조회가 끝날 때까지 "고정하는 중…"). `onSettled` 로 옮기면 아래 창 갱신이
        재조회보다 먼저 돌아 그 의도가 깨진다. `onSuccess` 도 훅 수준이라 창이 언마운트돼도 돈다 — R2 의 이유(호출별 콜백은
        끊긴다)가 걸리지 않는다. 누른 순간의 블록 주차(`input.weekKeys`)를 함께 날려 `onSettled` 가 성공에서 할 일을 남기지
        않는다. 실패의 무효화는 `onSettled` 가 한다.
      ★ 창 안의 것(패널 접기 · 거절 문장 지우기)은 사용자가 그 사이 닫지 않았을 때만 쓴다(`ownsDialog` — R3). 재조회를
        기다리는 동안 닫을 수 있으므로 기다린 **뒤에** 묻는다. 경고 안내는 **그리는** 것이라 `isBlockShown` 이다(2차 K2 — 다시
        연 같은 블록에도 선다). 아니면 위 토스트가 같은 말을 했다. 토스트는 늘 띄운다.
    */
    onSuccess: async (result, input) => {
      await Promise.all([
        refreshRunChange(input.partyId, [
          ...input.weekKeys,
          ...result.weekKeys,
          ...result.fixed.createdWeekKeys.flatMap((occurrence) => [
            occurrence,
            shiftWeekKey(occurrence, 1),
          ]),
        ]),
        queryClient.invalidateQueries({
          queryKey: queryKeys.db.party.bundles(input.partyId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.db.party.myBundles(),
        }),
      ]);
      const outcome = convertOutcome(
        result,
        input.expected.nextWeekBlockedWeekKey,
      );
      toaster.notify(outcome);
      if (ownsDialog(input.closeGeneration, input.blockKey)) {
        setConfirmingFix(false);
        // 저장 중에 선 거절 문장이 있으면 지운다(6차 G1) — 성공 옆에 "고정할 수 없습니다" 가 남으면 안 된다.
        setFixRefusal(null);
      }
      if (isBlockShown(input.blockKey)) {
        setFixNotice(
          outcome.tone === "warning" && outcome.detail !== null
            ? {
                blockKey: input.blockKey,
                title: outcome.title,
                description: outcome.description,
                detail: outcome.detail,
              }
            : null,
        );
      }
    },
    /*
      ★ 거절(4xx)은 **조치 줄**에 남긴다(`FixRefusalNotice` — 5라운드 F3). 패널은 접는다 — 그 문장을 패널과 조치 줄
        두 곳에서 말하지 않는다. 실패(5xx · 네트워크)는 빨간 `ErrorState` 다 — 패널이 열려 있으면 그 안 고정하기 위, 접혀
        있으면 조치 줄 위(4차 N1). 패널은 열린 채 남아 고정하기를 다시 누를 수 있다.
      ★ 거절을 창 안에 남길지는 두 판정의 합이다. ① 그 블록이 보이면(`isBlockShown` — 다시 연 같은 블록 포함, 2차 K2) 조치
        줄에 그린다. ② 사용자가 닫지 않았는데 블록이 저장 중에 **스스로** 사라졌으면(`ownsDialog` — 7차 H2) "사라진 블록"
        화면이 그 문장을 말한다(5라운드 F3 의 그 화면). 둘 다 아니면(사용자가 닫음) 토스트다 — 거기서 `fixRefusal` 을
        세우면 "사라진 블록" 화면이 떠 닫은 창이 다시 열린다.
      ★ 실패(5xx · 네트워크)는 그 블록이 보이면 창이 말한다 — **패널이 접혀 있어도**(창을 닫았다 같은 블록을 다시 열면
        패널은 접힌다) 조치 줄 위 공통 자리가 받는다(3차 M2 · 4차 N1). 예전에는 패널 안에만 그려서 그 경우 설 자리가 없어
        모달 아래 토스트로 빠졌다. 아니면 토스트다.
      ★ 창 밖으로 말한 실패는 비운다(R4) — 남겨 두면 다음에 연 블록의 패널이 지난 실패를 그린다(렌더 가드 R5 가 한 번 더 막는다).
    */
    onError: (error, input) => {
      if (isRefusal(error)) {
        if (
          isBlockShown(input.blockKey) ||
          ownsDialog(input.closeGeneration, input.blockKey)
        ) {
          setConfirmingFix(false);
          setFixRefusal({
            blockKey: input.blockKey,
            sentence: error.message,
            partyName: input.partyName,
            rangeText: input.rangeText,
          });
          return;
        }
        toaster.notify(actionFailureToast("fix", error, false));
        fix.reset();
        return;
      }
      if (isBlockShown(input.blockKey)) return;
      toaster.notify(actionFailureToast("fix", error, false));
      fix.reset();
    },
    // 실패(거절 포함)의 무효화 — 이 블록과 묶음 목록을 다시 읽는다(머리말 ★ · R2). 성공의 무효화는 `onSuccess` 가 기다리며 했다.
    onSettled: (_result, error, input) => {
      if (error === null) return;
      refreshAfterFixRefusal(input.partyId, input.weekKeys);
    },
  });

  /**
   * 내 참가 상태 — **내 서명만 바꾼다.** 남의 신청 행은 건드리지 않는다.
   *
   * ★ 런마다 한 번씩 부른다. `saveRunSignup` 은 `(run_id, participant_id)` 단건 upsert 이고,
   *   묶음 경로를 새로 만들 이유가 없다(한 묶음은 보통 2~5건이다).
   * ★ 캐릭터는 그 런의 값을 실어 보내지만(`signupEntriesOf`) **행이 있으면 서버가 쓰지 않는다** —
   *   낡은 화면이 남이 고쳐 준 캐릭터를 되돌리면 안 된다(`saveRunSignup` 머리말).
   * ★ **클리어 연결을 건드리지 않는다.** 빠졌다 돌아와도 수익은 그대로다(`saveRunSignup` 머리말).
   */
  const setSignupStatus = useMutation({
    onMutate: () => {
      clearOtherErrors("setSignupStatus"); // 3차 M1
      setFixRefusal(null); // `removeRuns` 의 onMutate ★
    },
    /*
      ★ 빠지기 · 다시 참가하기의 결과는 **훅 수준** 콜백이 다룬다(R2). 예전에는 호출마다 콜백을 붙였는데, 호출별 콜백은
        관찰자가 붙어 있을 때만 불려(TanStack `MutationObserver` — 언마운트 · `reset()` 뒤에는 끊긴다) 화면을 떠나면 무효화가
        빠졌다. 그리고 빠지기에는 실패 콜백이 없어 닫은 뒤의 실패가 조용히 사라졌다.
    */
    mutationFn: async (
      input: DialogActionContext & {
        readonly entries: readonly SignupEntry[];
        readonly status: "going" | "declined";
        /**
         * 묶음 **전체**에서 빠질 때 결과 화면("빠졌습니다 · 다시 참가하기")의 제목 — 블록이 격자에서 사라지므로 누른 순간에
         * 잡아 둔다. 보스 하나만 빠질 때 · 다시 참가하기는 `null`.
         */
        readonly leftScreen: {
          readonly partyName: string;
          readonly rangeText: string;
        } | null;
      },
    ) => {
      for (const entry of input.entries) {
        await saveRunSignup({
          runId: entry.runId,
          characterId: entry.characterId,
          status: input.status,
        });
      }
      return input;
    },
    onSuccess: (_result, input) => {
      if (input.status === "going") {
        /*
          다시 참가하기(결과 화면) — 되돌렸으니 창을 끝낸다. "빠졌습니다" 토스트를 띄우면 거짓이다(`endDialog` 가 `left` 를
          지운다). 그 사이 닫았으면 끝낼 창이 없다 — 결과를 토스트로 말한다(8차 J3).
        */
        if (ownsDialog(input.closeGeneration, input.blockKey)) {
          endDialog();
          return;
        }
        toaster.notify({
          tone: "success",
          title: "다시 참가했습니다",
          description: "이 일정이 내 시간표에 다시 나옵니다.",
        });
        return;
      }
      if (input.leftScreen === null) {
        /*
          보스 하나만 빠진 경우. 블록은 남지만 **그 보스만 조용히 사라지므로**
          무엇이 일어났는지 말해 준다 — 되돌리기는 파티 관리의 내 캐릭터 설정이
          아니라 이 일정 자체를 다시 잡는 길뿐이라, 최소한 사실은 남겨야 한다.
        */
        toaster.notify({
          tone: "success",
          title: "이 보스에서 빠졌습니다",
          description:
            "나만 빠집니다. 일정 자체는 남아 있고, 내 시간표에서만 사라집니다.",
        });
        return;
      }
      /*
        묶음 전체에서 빠졌으면 블록이 격자에서 사라진다 → 결과 화면으로 넘어가 `되돌리기` 를 띄운다.
        ★ 결과 화면은 **사용자가 그 사이 닫지 않았을 때만** 세운다(`ownsDialog` — 7차 H2). 판정의 축은 "창이 지금 이
          블록을 보고 있는가" 가 아니라 "사용자가 닫았는가" 다:
          · 닫지 않음 + 창이 이 블록 → `left` 가 서고, 이어진 재조회가 블록을 지우면 결과 화면이 선다(되돌리기 흐름).
          · 닫지 않음 + 블록이 **스스로** 사라짐(빠지는 도중 `usePostRunSync` 의 `runs.root()` 무효화가 먼저 읽음) →
            `left` 가 서서 곧바로 결과 화면이다. 6차의 판정(창이 이 블록인가)은 여기서 토스트로 흘려 되돌릴 길을 없앴다.
          · 사용자가 닫음(세대가 다름 — 언마운트 포함) → 여기서 `left` 를 세우면 닫은 창이 "빠졌습니다" 로 다시 뜬다 →
            토스트(6차 G3).
          · 다른 블록이 열려 있음 → 그 블록을 덮지 않는다 → 토스트(모달이라 실제로는 닫음을 거친다 — `ownsDialog`).
      */
      if (!ownsDialog(input.closeGeneration, input.blockKey)) {
        toaster.notify(LEFT_BLOCK_TOAST);
        return;
      }
      setLeft({
        blockKey: input.blockKey,
        partyName: input.leftScreen.partyName,
        rangeText: input.leftScreen.rangeText,
        entries: input.entries,
        weekKeys: input.weekKeys,
        partyId: input.partyId,
      });
    },
    /*
      ★ 실패는 창이 그것을 그릴 수 있으면 창이 말한다(R5): 빠지기는 그 블록의 조치 줄 위(`isBlockShown` · 4차 N1), 다시 참가하기는 결과
        화면(`ownsDialog` — 결과 화면은 블록이 null 인 채로 서고, 사용자가 닫으면 다시 열 길이 없다). 아니면 토스트로 말하고
        비운다(R4). 예전에는 빠지기에 실패
        콜백이 없어 닫은 뒤의 실패가 사라졌고, 다시 참가하기는 토스트만 띄우고 비우지 않아 다음에 연 블록에 같은 실패가
        한 번 더 섰다.
    */
    onError: (error, input) => {
      const drawable =
        input.status === "going"
          ? ownsDialog(input.closeGeneration, input.blockKey)
          : isBlockShown(input.blockKey);
      if (drawable) return;
      toaster.notify(
        actionFailureToast(signupAction(input.status), error, false),
      );
      setSignupStatus.reset();
    },
    /*
      ★ 무효화는 성공 · 실패 모두 여기서 한다(R2). 런마다 한 번씩 저장하므로 **중간에 실패하면 앞의 것만 바뀐 상태**다 —
        실패해도 화면을 서버 진실로 수렴시킨다. 주차는 누른 순간의 블록 것(결과 화면이면 빠질 때 잡아 둔 것)이다.
    */
    onSettled: (_result, _error, input) => {
      invalidateRunChange(input.partyId, input.weekKeys);
    },
  });

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   * 이 일정에 **데려갈 캐릭터** 바꾸기 — 나 + 같은 파티원 (발주 2026-10-26 · 11-02)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * ★ 권한 · 소유 · 클리어 판정은 전부 서버다(`changeRunParticipantCharacter`). 화면이 미리
   *   막는 것은 서버가 실어 준 `characterEdit` 를 그대로 옮긴 것뿐이다.
   * ★ **낙관적으로** 바꾼다. 시간표 캐시에서 그 줄을 즉시 고치고, 실패하면 스냅샷으로 되돌린다.
   *   내 줄이면 블록이 읽는 런의 내 캐릭터 칸도 함께 — 그 값이 `내 캐릭터` 줄과 블록 글자다.
   *   연결이 끊기는 런은 `아직` 으로 돌아가는데, **값이 이미 같은 런은 서버가 건너뛰므로** 그
   *   런의 클리어 표시는 건드리지 않는다.
   * ★ 서버는 묶음 전체를 판정한 뒤에 쓰므로 "앞의 보스만 바뀐" 상태가 규칙으로는 생기지 않는다.
   *   그래도 성공·실패와 무관하게 무효화한다 — 낙관 값이 진실로 수렴하는 유일한 길이다.
   * ★ 런 종료 후 동기화(`usePostRunSync`)는 시간표의 `characterId` 를 읽으므로 새 캐릭터로
   *   따라간다. 이미 잡힌 런의 소요 시간은 얼어 있어 다시 계산하지 않는다.
   * ⚠️ 무효화에 `bossPlans.root()` 를 **더한다.** 연결이 끊기면 금액이 다시 찍히는데, 수익 화면과
   *    클리어를 공유하는 `/boss-status` 도 그 행을 읽는다(`income-workspace` 의 클리어 체크와
   *    같은 범위). `invalidateRunChange` 는 그 키를 모른다.
   */
  const changeCharacter = useMutation({
    // 누른 순간의 블록과 닫힘 세대를 싣는다(`DialogActionContext` — R1).
    mutationFn: (
      input: DialogActionContext & {
        readonly runIds: readonly RunId[];
        readonly participantId: string;
        readonly isMe: boolean;
        readonly candidate: RunCharacterCandidate;
      },
    ) =>
      changeRunParticipantCharacter({
        runIds: input.runIds,
        participantId: input.participantId,
        characterId: input.candidate.characterId,
      }),
    onMutate: async (input) => {
      clearOtherErrors("changeCharacter"); // 3차 M1
      setCharacterNotice(null);
      setFixRefusal(null); // `removeRuns` 의 onMutate ★(8차 J2 포함)
      retireLeft(); // 빠지기의 성공을 말없이 지우지 않는다(`retireLeft`)
      const targets = new Set<string>(input.runIds);
      const snapshots = await Promise.all(
        input.weekKeys.map(async (weekKey) => {
          const queryKey = queryKeys.db.runs.timetable(weekKey);
          await queryClient.cancelQueries({ queryKey });
          const previous =
            queryClient.getQueryData<readonly TimetableRun[]>(queryKey);
          if (previous !== undefined) {
            queryClient.setQueryData<readonly TimetableRun[]>(
              queryKey,
              previous.map((run) => {
                if (!targets.has(run.runId)) return run;
                const participants = run.participants.map((person) =>
                  person.participantId === input.participantId
                    ? {
                        ...person,
                        signupCharacterId: input.candidate.characterId,
                        characterName: input.candidate.name,
                        clearWontLink: false,
                        characterEdit: "open" as const,
                      }
                    : person,
                );
                return input.isMe
                  ? {
                      ...run,
                      participants,
                      characterId: input.candidate.characterId,
                      characterName: input.candidate.name,
                      signupCharacterId: input.candidate.characterId,
                      // 막히지 않고 여기까지 왔다면 **값이 바뀌는** 런의 내 클리어는 끊긴다.
                      clearedAt:
                        run.signupCharacterId === input.candidate.characterId
                          ? run.clearedAt
                          : null,
                      // 옛 캐릭터 기준의 값이다. 새 캐릭터의 답은 재조회가 준다.
                      characterAlreadyCleared: false,
                    }
                  : { ...run, participants };
              }),
            );
          }
          return { queryKey, previous };
        }),
      );
      return { snapshots };
    },
    onError: (error, input, context) => {
      // 낙관 값은 창이 닫혔어도 되돌린다 — 시간표 캐시는 창의 것이 아니다.
      for (const snapshot of context?.snapshots ?? []) {
        if (snapshot.previous !== undefined) {
          queryClient.setQueryData(snapshot.queryKey, snapshot.previous);
        }
      }
      /*
        ⚠️ **서버 문구를 그대로** 올린다. 409 는 왜 막혔는지와 무엇을 하면 되는지를 함께 말한다.
        ★ 안내는 그 블록의 본 화면이 서 있을 때만 창 안에 남긴다(`isBlockShown` — R3). 아니면 토스트로 말하고 비운다(R4).
      */
      if (isBlockShown(input.blockKey)) {
        setCharacterNotice({
          blockKey: input.blockKey,
          tone: "error",
          title: ACTION_FAILURE_TITLE.changeCharacter,
          // 서버 문장은 그대로, 응답이 없었으면 우리 문장(`failureSentence` — 4차 N5. "Failed to fetch" 를 올리지 않는다).
          detail: failureSentence(error),
        });
        return;
      }
      toaster.notify(actionFailureToast("changeCharacter", error, false));
      changeCharacter.reset();
    },
    onSuccess: (result, input) => {
      /*
        ★ 평소의 성공은 **말하지 않는다** — 바뀐 이름이 눌렀던 자리에 그대로 보인다. 말해야 하는
          것은 눈에 안 보이는 부수 효과 하나뿐이다: 수익 기록의 연결이 끊겼다는 것.
      */
      if (result.releasedClearCount === 0) return;
      const title = `먼저 기록된 클리어 ${String(result.releasedClearCount)}건을 이 일정에서 떼어 냈습니다`;
      const detail =
        "클리어는 원래 캐릭터의 기록으로 남습니다. 직접 고친 인원이 아니면 계획에 적은 인원으로 돌아가고 금액도 다시 계산됐습니다. 기간별 수익에서 확인할 수 있습니다.";
      // 그 블록의 본 화면이 서 있을 때만 창 안에 남긴다(R3). 아니면 같은 말을 주황 토스트로(R4 — 성공이지만 주의할 부수 효과다).
      if (isBlockShown(input.blockKey)) {
        setCharacterNotice({
          blockKey: input.blockKey,
          tone: "warn",
          title,
          detail,
        });
        return;
      }
      toaster.notify({ tone: "warning", title, description: detail });
    },
    onSettled: (_data, _error, input) => {
      invalidateRunChange(input.partyId, input.weekKeys);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.bossPlans.root(),
      });
    },
  });

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   * 보스 한 판의 **소요 시간** 고치기 (발주 지시 2026-10-11)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * 원문: *"이 부분은 이미 잡혀있는 일정에서도 볼수있어야되고 수정할수있어야하며"*.
   * 그 전까지 이 창은 `{run.durationMinutes}분` 을 **읽기만** 했다.
   *
   * ★ 서버가 하는 일이 셋이다(§ `UpdateRunInput.durationMinutes`):
   *   ① 그 런의 길이를 바꾸고,
   *   ② **같은 묶음의 뒤따르는 런을 민다**(클리어·드랍이 붙은 런은 빼고),
   *   ③ 고친 값을 **파티에도 저장한다**(`party_bosses.duration_minutes`) —
   *      *"한번 수정되면 저장되어 항상 이용되도록"*.
   *
   * ⚠️ 무효화는 **`durationShift.weekKeys` 까지** 날린다. 묶음이 KST 목요일 00:00 경계를
   *    넘으면 밀린 런이 **다른 주차**로 가므로, 응답의 `weekKey` 하나만 날리면 반대쪽
   *    주차의 시간표가 유령 블록을 들고 남는다(§2.4 Rule 5 — `runs.timetable(weekKey)`
   *    는 `runs.list(...)` 의 형제라 접두사로 따라오지 않는다. `invalidateRunChange` 가
   *    주차마다 그 키를 직접 짚는다).
   * ⚠️ ③ 때문에 **`party.bosses(partyId)` 도 날린다.** 일정 잡기 창이 그 키로 보스별
   *    소요 시간을 읽으므로, 빼먹으면 방금 고친 값이 60초 동안 옛 값으로 보인다.
   * ⚠️ 뒤에 **다른 파티의 런**이 있어 밀 수 없으면 서버가 **409** 로 거절하고 어느 런과
   *    부딪히는지 문구에 적는다. `request()` 가 그 문구를 `Error.message` 로 올리므로
   *    화면은 아래 `ErrorState` 로 **그대로** 보여 준다 — "실패했습니다"로 뭉개지 않는다.
   */
  const changeDuration = useMutation({
    onMutate: () => {
      clearOtherErrors("changeDuration"); // 3차 M1
      setFixRefusal(null); // `removeRuns` 의 onMutate ★(8차 J2 포함)
      retireLeft(); // 빠지기의 성공을 말없이 지우지 않는다(`retireLeft`)
    },
    /*
      ★ 누른 순간의 블록과 닫힘 세대를 싣는다(`DialogActionContext` — R1). 예전에는 런 id 만 실어서, 응답 전에 닫고 다른
        블록을 열면 A 의 안내("A 를 40분으로 바꿨습니다") · 409 가 **B 의 창에** 섰다.
    */
    mutationFn: (
      input: DialogActionContext & {
        readonly runId: RunId;
        readonly durationMinutes: number;
        readonly bossName: string;
      },
    ) =>
      updatePartyRun({
        runId: input.runId,
        durationMinutes: input.durationMinutes,
      }),
    /*
      ★ 안내는 그 블록의 본 화면이 서 있을 때만 창 안에 남긴다(`isBlockShown` — R3). 아니면 **같은 문장을 토스트로** 말한다
        (R4). 색은 창 안의 같은 안내와 맞춘다(2차 K5) — 창 안은 늘 주황("부수 효과")이므로 서버가 뒤 일정을 다뤘으면
        (`durationShift`) 주황, 없으면 초록. 첫 줄이 제목, 나머지가 설명이다.
    */
    onSuccess: (result, input) => {
      const notice: DurationNotice = {
        blockKey: input.blockKey,
        bossName: input.bossName,
        minutes: input.durationMinutes,
        shift: result.durationShift,
      };
      if (isBlockShown(input.blockKey)) {
        setDurationNotice(notice);
        return;
      }
      const [title = "", ...rest] = durationShiftLines(notice);
      toaster.notify({
        tone: result.durationShift !== null ? "warning" : "success",
        title,
        description: rest.join(" "),
      });
    },
    // 그 블록의 본 화면이 서 있으면 아래 `ErrorState` 가 서버 문구 그대로 말한다(R5). 아니면 토스트로 말하고 비운다(R4).
    onError: (error, input) => {
      if (isBlockShown(input.blockKey)) return;
      toaster.notify(actionFailureToast("changeDuration", error, false));
      changeDuration.reset();
    },
    /*
      ★ 무효화는 성공 · 실패 모두 여기서 한다(R2). 누른 순간의 블록 주차 + 응답이 말한 주차(밀린 런이 목요일 경계를 넘으면
        다른 주차다 — 머리말 ⚠️). `party.bosses` 도 함께(머리말 ③ — 일정 잡기 창이 그 키로 소요 시간을 읽는다).
    */
    onSettled: (result, _error, input) => {
      invalidateRunChange(input.partyId, [
        ...input.weekKeys,
        ...(result === undefined
          ? []
          : [
              result.weekKey,
              result.previousWeekKey,
              ...(result.durationShift?.weekKeys ?? []),
            ]),
      ]);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.party.bosses(input.partyId),
      });
    },
  });

  /**
   * 시각 옮기기 — **묶음 전체를 같은 간격만큼 민다.**
   *
   * ★ 상대 간격을 보존한다. 22:00·22:20·22:40 을 23:00 으로 옮기면 23:00·23:20·23:40 이다.
   *   맨 앞만 옮기면 묶음이 흩어져 "이어 도는 한 덩어리"라는 블록의 전제가 깨진다.
   * ⚠️ 런마다 `PATCH` 가 한 번씩 나가므로 **중간에 서버가 거절하면 앞의 것만 옮겨진
   *    상태**가 될 수 있다(클리어·드랍이 붙은 런의 주차 이동은 409). 그래서 실패해도
   *    무효화를 돌려 **화면이 진실을 보여 주게** 한다 — 성공한 척도, 실패한 척도 하지 않는다.
   */
  const moveRuns = useMutation({
    onMutate: () => {
      clearOtherErrors("moveRuns"); // 3차 M1
      setFixRefusal(null); // `removeRuns` 의 onMutate ★(8차 J2 포함)
      retireLeft(); // 빠지기의 성공을 말없이 지우지 않는다(`retireLeft`)
    },
    // 누른 순간의 블록과 닫힘 세대를 싣는다(`DialogActionContext` — R1).
    mutationFn: async (
      input: DialogActionContext & {
        readonly moves: readonly { readonly runId: RunId; readonly at: Date }[];
      },
    ) => {
      const weekKeys = new Set<WeekKey>();
      for (const move of input.moves) {
        const result = await updatePartyRun({
          runId: move.runId,
          scheduledAt: move.at,
        });
        weekKeys.add(result.weekKey);
        weekKeys.add(result.previousWeekKey);
      }
      return { weekKeys: [...weekKeys] };
    },
    onSuccess: (_result, input) => {
      /*
        ⚠️ **창을 닫고 결과를 말한다.** 격자에서 블록이 움직이는 것이 곧 증거지만, 옮긴
           곳이 화면 밖(접힌 `늦은 시간` 줄)일 수 있어 아무 일도 안 일어난 것처럼 보인다.
           조용한 성공은 조용한 실패와 화면에서 구별되지 않는다(등록 창의 같은 교훈).
        ★ 창(폼 · 닫기)은 사용자가 그 사이 닫지 않았을 때만 건드린다(`ownsDialog` — 8차 J1 · R3). 다른 블록을 열었으면
          그 창이 닫힌다. 결과는 아래 토스트가 늘 말한다.
      */
      if (ownsDialog(input.closeGeneration, input.blockKey)) {
        setMoveForm(null);
        closeDialog();
      }
      const first = input.moves[0];
      toaster.notify({
        tone: "success",
        title: `일정 ${String(input.moves.length)}건을 옮겼습니다`,
        description:
          first === undefined
            ? "시각이 바뀌었습니다."
            : `${formatKstFull(first.at)} 시작 · 파티 전원의 일정이 함께 바뀝니다.`,
      });
    },
    /*
      ★ 실패는 그 블록의 본 화면이 서 있으면 창의 `ErrorState` 가 말한다 — 옮기기 폼이 열려 있으면 그 안 옮기기 버튼 위,
        접혀 있으면 조치 줄 위(R5 — 그 블록일 때만 그린다 · 4차 N1). 아니면(그 사이
        닫음 · 화면을 떠남) 창 안에 설 자리가 없으므로 토스트로 말하고 비운다(R4 — 다음에 연 블록에 서지 않게).
    */
    onError: (error, input) => {
      if (isBlockShown(input.blockKey)) return;
      toaster.notify(actionFailureToast("moveRuns", error, false));
      moveRuns.reset();
    },
    /*
      ★ 무효화는 성공 · 실패 모두 여기서 한다(R2). 런마다 PATCH 가 나가므로 실패해도 앞의 몇 건은 이미 옮겨졌을 수 있다 —
        누른 순간의 블록 주차 + **옮겨 갈 주차**(입력에서 센다 — 실패하면 응답이 없다) + 응답이 말한 주차. 화면을 서버
        진실로 수렴시킨다(성공한 척도, 실패한 척도 하지 않는다).
    */
    onSettled: (result, _error, input) => {
      invalidateRunChange(input.partyId, [
        ...input.weekKeys,
        ...input.moves.map((move) => getWeekKey(move.at)),
        ...(result?.weekKeys ?? []),
      ]);
    },
  });

  /*
    ── 블록이 바뀌면(닫힘 포함) **오류로 끝난 요청**도 지난 일이다(5라운드 F2) ──────────────────────
    위 렌더 중 조정과 **같은 판정**(`blockKey` 가 바뀜)이지만 effect 다. mutation 은 이 컴포넌트의 상태가 아니라
    TanStack 의 외부 저장소라 렌더 중에 `reset()` 하면 그리는 도중에 저장소를 바꾸게 된다. 한 프레임 늦지만 그
    프레임은 닫힌 창이거나 새로 연 블록이고, 새로 연 블록에는 렌더 가드(R5 — 오류는 `variables.blockKey` 가 지금
    블록일 때만 그린다)가 지난 오류를 그리지 않는다.
    ★ 이것 없이 두면: 조치 실패의 빨간 오류(조치 줄 위 공통 자리 · 소요 시간)는 패널에 갇혀 있지 않아 **같은 블록을 다시
      열면 그대로 서 있다** — "매주 고정" 확인의 낡은 오류(교차 검증 F2)와 같은 꼴이다. 패널 토글(해제 · 삭제 ·
      옮기기 · 고정)은 패널을 **열 때**도 자기 실패를 비운다.
    ★ **오류로 끝난 것만** 비운다. 진행 중인 요청을 비우면 관찰자가 떨어져 `isPending` 이 풀린다 — 같은 조치를 겹쳐
      보낼 수 있게 된다(조치 버튼은 진행 중에 막혀 있다). 그 요청의 결과는 훅 수준 콜백이 닫힘 세대를 보고 말한다(R4).
      성공한 것은 그릴 오류가 없다.
    ★ ═══ **블록이 스스로 사라진 경우는 비우기 전에 토스트로 말한다**(2차 K1) ═══
      실패를 창 안에 그렸는데(R5) 이어진 무효화(R2)의 재조회로 그 블록이 사라지면 — 보스 3개 삭제가 404 로 실패했는데
      앞의 것은 이미 지워져 키가 바뀐 경우, 빠지기가 중간에 실패한 경우 — 창은 그릴 것이 없어 닫히고(`return null`)
      오류도 여기서 비워진다. 말없이 비우면 사용자는 창이 닫힌 것을 보고 **됐다고 믿는다.** 그래서 **직전 블록**(갱신
      전에 잡는다)에서 낸 요청이 오류로 남아 있으면 그 조치의 실패 문구(`actionFailureToast` — 창 밖 R4 토스트와 같은
      표)에 "창을 닫았다" 를 덧붙여 말한다. 이 시점에는 모달이 이미 내려가 토스트가 보인다.
      · 사용자가 닫은 경우와 어떻게 가르는가: 닫는 길(`endDialog`)이 오류를 **먼저 조용히 비운다**(창 안에서 이미 봤다).
        그래서 여기 남아 있는 오류는 스스로 사라진 블록의 것뿐이다. 닫힘 세대로 가르지 않는다 — A 를 닫았다 **다시 연**
        창에 그린 지난 요청의 실패(2차 K2)는 세대가 달라도 사용자가 닫은 것이 아니다.
      · "매주 고정" 의 거절이 "사라진 블록" 화면(`fixRefusal`)으로 서 있으면 그 화면이 말하므로 토스트를 건너뛴다(이중 방지).
      · 새 조치를 시작하거나 접는 버튼을 누르면 지난 실패는 이미 비워져 있다(3차 M1 — `clearOtherErrors`). 그래서 여기
        남아 있는 것은 **마지막 조치의, 아직 접지 않은 실패**뿐이고, 블록이 사라진 것도 그 조치 때문이다.
    ★ `shownBlockKeyRef` 도 여기서 갱신한다 — 커밋된 화면이 어느 블록인지(`ownsDialog` · `isBlockShown` 이 묻는다).
  */
  useEffect(() => {
    const previousKey = shownBlockKeyRef.current;
    if (previousKey === blockKey) return;
    shownBlockKeyRef.current = blockKey;
    const settled: readonly (readonly [DialogAction, SettledMutation])[] = [
      ["removeRuns", removeRuns],
      ["unfix", unfix],
      ["fix", fix],
      [
        signupAction(setSignupStatus.variables?.status ?? "declined"),
        setSignupStatus,
      ],
      ["changeCharacter", changeCharacter],
      ["changeDuration", changeDuration],
      ["moveRuns", moveRuns],
    ];
    for (const [action, mutation] of settled) {
      if (!mutation.isError) continue;
      const error = mutation.error;
      const vanished =
        error !== null &&
        previousKey !== null &&
        mutation.variables?.blockKey === previousKey &&
        !(action === "fix" && fixRefusal !== null);
      if (vanished) toaster.notify(actionFailureToast(action, error, true));
      mutation.reset();
    }
  }, [
    blockKey,
    fixRefusal,
    toaster,
    removeRuns,
    unfix,
    fix,
    setSignupStatus,
    changeCharacter,
    changeDuration,
    moveRuns,
  ]);

  // ───────────────────────────────────────────────────────────────────────────
  // 빠진 뒤의 결과 화면 — 블록이 격자에서 사라져도 **되돌릴 길을 남긴다**(머리말 ⚠️)
  // ───────────────────────────────────────────────────────────────────────────
  if (block === null) {
    if (left === null) {
      /*
        ── 사라진 블록 — 고정 거절 뒤 다시 읽었더니 이 블록이 없어졌다(5라운드 F3) ──────────────
        ★ "같은 블록인데 키만 바뀐" 경우의 판단: 블록 키는 그 덩어리의 런 id 를 이은 것이고(`timetable-layout`),
          부모는 **키로** 블록을 다시 찾는다(`week-timetable` 의 `openKey`). 그래서 거절 뒤 재조회로 이 덩어리에
          런이 더해지거나 빠지면(거절 사유 "그사이 바뀜" 이 대개 이것이다) 부모가 찾지 못해 `block` 이 null 이 되고,
          이 창은 그것을 **블록이 지워진 것과 구별할 수 없다.** 런 id 가 겹치는 블록을 찾아 이어 붙이지 않는다 —
          거절이 말하는 바로 그 변화가 일어난 블록이라 지난 확인과 같은 것이라고 말할 근거가 없다.
          그래서 사라진 것으로 다룬다: 패널 상태는 닫힘 규칙으로 이미 지워졌고, 거절 문장만 이 작은 화면에 남긴다.
          아무 말 없이 창이 닫히면 누른 사람에게는 조용한 실패와 같다(옮기기 결과를 토스트로 말하는 것과 같은 교훈).
          격자에서 새 블록을 열면 그 키가 거절의 키와 달라 위 규칙대로 지워진다.
        ★ 사용자가 닫은 경우는 `closeDialog` 가 먼저 지우므로 이 화면이 뜨지 않는다.
      */
      if (fixRefusal === null) return null;
      return (
        <Dialog
          open
          onClose={closeDialog}
          title={fixRefusal.partyName}
          description={fixRefusal.rangeText}
        >
          <div className="flex flex-col gap-3">
            <FixRefusal
              sentence={fixRefusal.sentence}
              onDismiss={closeDialog}
            />
            <p className="text-body-sm text-ink-muted">
              다시 읽어 보니 그사이 이 일정이 바뀌었습니다. 시간표에서 다시 눌러
              지금 상태를 확인해 주세요.
            </p>
          </div>
        </Dialog>
      );
    }
    return (
      <Dialog
        open
        // 결과 화면 자체의 닫기 — 결과를 이미 봤으므로 `closeDialog` 의 성공 토스트를 띄우지 않는다(7차 H3).
        onClose={endDialog}
        title={left.partyName}
        description={left.rangeText}
      >
        <div className="flex flex-col gap-3">
          <p className="text-body-sm text-ink">
            이 일정에서 <strong className="font-semibold">빠졌습니다.</strong>{" "}
            일정 자체는 남아 있고, 내 시간표에서만 사라집니다.
          </p>
          <p className="rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2 text-body-sm text-ink">
            창을 닫으면 이 일정은 시간표에 나오지 않으므로{" "}
            <strong className="font-semibold">여기서 되돌려야 합니다.</strong>{" "}
            다시 가려면 아래 버튼을 눌러 주세요.
          </p>
          {/* 이 결과 화면의 블록에 대한 실패만 그린다(R5) — 다른 블록에서 빠지다 실패한 것이 여기 서면 안 된다. */}
          {setSignupStatus.error === null ||
          setSignupStatus.variables?.blockKey !== left.blockKey ? null : (
            <ActionFailure action="rejoin" error={setSignupStatus.error} />
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={setSignupStatus.isPending}
              onClick={() =>
                /*
                  ★ 누른 순간의 닫힘 세대와 빠질 때 잡아 둔 블록을 싣는다(R1). 결과는 훅 수준 콜백이 다룬다 — 되돌리는 중에
                    이 화면을 닫았으면 성공도 실패도 토스트로 말하고, 실패는 비운다(8차 J3 · R4).
                */
                setSignupStatus.mutate({
                  blockKey: left.blockKey,
                  closeGeneration: closeGenerationRef.current,
                  partyId: left.partyId,
                  weekKeys: left.weekKeys,
                  entries: left.entries,
                  status: "going",
                  leftScreen: null,
                })
              }
            >
              <Undo2 aria-hidden size={16} />
              {setSignupStatus.isPending &&
              setSignupStatus.variables?.blockKey === left.blockKey
                ? "되돌리는 중…"
                : "다시 참가하기"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={setSignupStatus.isPending}
              onClick={endDialog}
            >
              닫기
            </Button>
          </div>
        </div>
      </Dialog>
    );
  }

  const runs = block.runs;
  const first = runs[0];
  const rosterIsShared = runs.every((run) =>
    sameRoster(run.participants, first?.participants ?? []),
  );

  const characterText =
    block.characterNames.length === 0
      ? "지정하지 않음"
      : block.characterNames.join(", ");

  /*
    빠지기는 캐릭터 id 가 있어야 한다(§1 — 서버가 요구한다). 시간표가 런마다 그 값을
    들고 오므로(런 지정 → 파티 기본값 순) 새로 묻지 않는다. 전부 비어 있으면 그 조치만
    막고 이유를 말한다 — 조용히 실패시키지 않는다.
  */
  const myCharacterId =
    runs.find((run) => run.characterId !== null)?.characterId ?? null;

  const canAct = viewerPersonId !== null;
  const isBusy =
    removeRuns.isPending ||
    setSignupStatus.isPending ||
    moveRuns.isPending ||
    changeDuration.isPending ||
    changeCharacter.isPending ||
    unfix.isPending ||
    fix.isPending;
  /*
    ★ 진행 **문구**("바꾸는 중…" · "옮기는 중…" · "지우는 중…" · "푸는 중…" · "고정하는 중…")는 **이 블록에서 낸 요청**일
      때만 쓴다(2차 K4). mutation 인스턴스는 블록이 바뀌어도 같아서, A 의 빠지기가 도는 동안 B 를 열면 B 의 버튼이 "바꾸는
      중…" 이라고 말했다. 막는 것(`isBusy` · 패널의 `busy`)은 그대로다 — 겹친 요청을 만들지 않는 의도한 직렬화다. 막힌
      까닭이 다른 블록의 요청이면 조치 줄 위에 한 줄로 말한다(`busyElsewhere`).
  */
  const pendingHere = (mutation: {
    readonly isPending: boolean;
    readonly variables: { readonly blockKey: string } | undefined;
  }): boolean =>
    mutation.isPending && mutation.variables?.blockKey === block.key;
  const busyElsewhere =
    isBusy &&
    ![
      removeRuns,
      unfix,
      fix,
      setSignupStatus,
      changeCharacter,
      changeDuration,
      moveRuns,
    ].some(pendingHere);

  /** 이 블록이 고정팟이면 그 규칙(활성일 때만 — `TimetableRun.fixedSlot` 머리말). */
  const fixedSlot = fixedSlotOf(runs);

  /*
    ── 데려갈 캐릭터를 바꿀 수 있는가 ─────────────────────────────────────────
    ★ 판정은 서버가 줄마다 싣는다(`TimetableParticipant.characterEdit`). 여기서 시각을 다시
      비교하지 않는다 — 화면에는 그 판정에 쓰는 칸(`created_at`)이 없고, 두 벌이면 화면은 열어
      두고 서버가 거절한다.
  */
  const myParticipantId =
    runs
      .flatMap((run) => run.participants)
      .find((person) => person.isMe)?.participantId ?? null;
  const myLine =
    myParticipantId === null
      ? null
      : participantAcrossRuns(runs, myParticipantId);
  const myCharacterLocked = myLine?.edit === "clear_locked";

  const pickerLine =
    pickerParticipantId === null
      ? null
      : participantAcrossRuns(runs, pickerParticipantId);
  const pickerTarget: RunCharacterPickerTarget | null =
    pickerLine === null || pickerLine.runIds.length === 0
      ? null
      : {
          runIds: pickerLine.runIds,
          participantId: pickerLine.person.participantId,
          displayName: pickerLine.person.displayName,
          isMe: pickerLine.person.isMe,
          currentCharacterId: pickerLine.currentCharacterId,
          hasMixedCharacters: pickerLine.hasMixedCharacters,
          willReleaseClear: pickerLine.edit === "release_clear",
        };

  // ── 시각 옮기기 계산 ───────────────────────────────────────────────────────
  const moveMinutes =
    moveForm === null ? null : minutesFromTimeText(moveForm.timeText);
  const moveTarget =
    moveForm === null || moveMinutes === null
      ? null
      : kstMoment(moveForm.dayKey, moveMinutes);
  const moveDeltaMs =
    moveTarget === null ? 0 : moveTarget.getTime() - block.startsAt.getTime();
  const shiftedRuns: readonly TimetableRunAt[] = runs.map((run) => ({
    ...run,
    scheduledAt: new Date(run.scheduledAt.getTime() + moveDeltaMs),
  }));
  /*
    ★ **옮기기 전에 막는다.** 클리어가 붙은 런은 다른 주차로 갈 수 없다(§1.3 D1 —
      수익이 클리어 주차에 매여 있다). 서버도 409 로 거절하지만, 그때는 앞의 몇 건이
      이미 옮겨진 뒤다. 알 수 있는 것은 미리 알린다.
    ⚠️ 드랍만 기록된 런은 시간표 payload 에 단서가 없어 여기서 못 막는다 — 그건 서버
       문구가 받는다.
  */
  const moveCrossesWeek =
    moveTarget !== null &&
    getWeekKey(moveTarget) !== getWeekKey(block.startsAt);
  const moveBlockedByClear =
    moveCrossesWeek && runs.some((run) => run.clearedAt !== null);
  const canMove =
    moveTarget !== null && moveDeltaMs !== 0 && !moveBlockedByClear && !isBusy;

  const removalTarget =
    pendingRemoval === null
      ? null
      : pendingRemoval.kind === "block"
        ? runs
        : runs.filter((run) => run.runId === pendingRemoval.runId);

  /*
    ── 조치 실패는 **누른 자리 가까이** 선다(3차 M2 → 4차 N1) ──────────────────────────────
    · 그 조치의 패널(삭제 확인 · 옮기기 폼 · 해제 확인 · 매주 고정 확인)이 **열려 있으면** 패널 안, 확인 버튼 바로 위다.
      폰에서 보스가 여럿인 블록은 패널 끝까지 내려 확인을 누르므로 실패는 그 버튼 곁이어야 보인다(3차에 조치 칸 끝 ·
      버튼 아래로 옮겼더니 접힌 아래쪽에 붙어 보이지 않았다).
    · 패널이 **닫혀 있으면** 조치 버튼 줄 바로 위 공통 자리다. A 에서 삭제를 누르고 Esc → A 를 다시 열면 패널은 접혀
      있는데(닫힘 규칙) 500 이 온다 — 패널 안에만 그리던 2차까지는 그 실패가 설 자리가 없어 조용히 사라졌다. 빠지기는
      패널이 없어 늘 여기고, 해제는 바로 위 고정팟 칸에서 누르므로 여기가 그 곁이다.
    · 한 실패는 **두 자리 중 정확히 한 곳**에 선다 — 둘 다 `panelOpen` 하나로 가른다. 그래서 `panelOpen` 은 각 패널의
      **렌더 조건과 같아야** 한다(다르면 실패가 그려지지 않는 패널로 보내져 사라진다). 두 자리 모두 `canAct` 안이다.
    · 그리는 조건은 "이 블록에서 낸 요청의 실패" 하나다(R5 — `variables.blockKey`). "매주 고정" 의 실패만 하나 더 —
      블록이 **아직 고정이 아닐 때만** 그린다(4차 N4). 서버는 커밋했는데 응답만 잃은 5xx 면 재조회 뒤 "고정팟 · 매주 …"
      줄 옆에 "고정하지 못했습니다" 가 접을 길 없이 남는다. 해제에는 반대 조건을 두지 않는다 — 규칙은 끝났는데 치우기가
      500 인 경우(2차 K1) 고정 줄이 사라져도 그 실패는 남아야 한다.
    ★ 수명은 사용자가 이 창에서 **다른 일을 하기 전까지**다(3차 M1 — `clearOtherErrors` · 접는 버튼, 4차 N2 — 패널 열기).
    ★ 여기 없는 것: 소요 시간(보스 목록 바로 아래 — 입력 칸 곁이다), 캐릭터(창 아래 겹쳐 뜨는 안내 — `CharacterNotice`),
      "매주 고정" 의 거절(조치 줄의 `FixRefusal` · "사라진 블록" 화면), 다시 참가하기(결과 화면).
  */
  const panelOpen = (action: DialogAction): boolean =>
    action === "removeRuns"
      ? removalTarget !== null && removalTarget.length > 0
      : action === "moveRuns"
        ? moveForm !== null
        : action === "unfix"
          ? fixedSlot !== null && confirmingUnfix
          : action === "fix"
            ? convertible && confirmingFix
            : false;
  const failureSources: readonly (readonly [DialogAction, SettledMutation])[] =
    [
      [
        signupAction(setSignupStatus.variables?.status ?? "declined"),
        setSignupStatus,
      ],
      ["removeRuns", removeRuns],
      ["moveRuns", moveRuns],
      ["unfix", unfix],
      ["fix", fix],
    ];
  const drawnFailures = failureSources.flatMap(([action, mutation]) => {
    const error = mutation.error;
    if (error === null || mutation.variables?.blockKey !== block.key) return [];
    if (action === "fix" && (isRefusal(error) || fixedSlot !== null)) return [];
    return [{ action, error }];
  });
  /** 그 조치의 패널이 **열려 있을 때** 패널 안(확인 버튼 위)에 그릴 실패 — 아니면 `null`(공통 자리가 그린다). */
  const panelFailure = (action: DialogAction): Error | null =>
    panelOpen(action)
      ? (drawnFailures.find((failure) => failure.action === action)?.error ??
        null)
      : null;
  /** 패널이 **닫힌** 조치의 실패 — 조치 버튼 줄 바로 위 공통 자리에 그린다. */
  const commonFailures = drawnFailures.filter(
    (failure) => !panelOpen(failure.action),
  );

  /*
    ── 조치가 막힌 까닭이 화면에 없으면 한 줄로 말한다(2차 K4 → 3차 M2) ──────────────────────
    · 다른 블록의 요청 → "다른 일정의 요청을 처리하는 중입니다."
    · 이 블록의 요청인데 진행 문구가 있는 패널(옮기기 폼 · 삭제 확인 · 해제 확인 · 매주 고정 확인)이 접혀 있다 — 창을 닫았다
      같은 블록을 다시 열면 패널은 접힌다 → "요청을 처리하는 중입니다."
    ★ 빠지기는 진행 문구가 조치 줄의 버튼에 늘 보인다. 소요 시간 · 캐릭터는 진행 문구가 없지만 넣지 않는다 — 방금 그 칸을
      고친 사람에게는 칸이 막힌 것이 곧 진행 표시이고, 고칠 때마다 이 줄이 떴다 사라지면 조치 줄이 위아래로 흔들린다(버튼
      위치 변화 — `CharacterNotice` 머리말). 다시 연 창에서 그 둘이 진행 중이면 이유가 안 보이는 것은 받아들였다.
  */
  const progressShown =
    pendingHere(setSignupStatus) ||
    pendingHere(changeDuration) ||
    pendingHere(changeCharacter) ||
    // 패널이 열렸는가는 실패 자리와 같은 판정이다(`panelOpen` — 4차 N1).
    (pendingHere(moveRuns) && panelOpen("moveRuns")) ||
    (pendingHere(removeRuns) && panelOpen("removeRuns")) ||
    (pendingHere(unfix) && panelOpen("unfix")) ||
    (pendingHere(fix) && panelOpen("fix"));
  const busyNotice =
    !isBusy || progressShown
      ? null
      : busyElsewhere
        ? "다른 일정의 요청을 처리하는 중입니다. 끝나면 이 일정의 조치를 쓸 수 있습니다."
        : "요청을 처리하는 중입니다. 끝나면 조치를 쓸 수 있습니다.";

  /**
   * 이 묶음의 이름. 블록의 런들은 **같은 묶음**이므로(`sameBundle` 로 끊었다) 아무
   * 줄에서 집어도 같다 — 첫 줄에서 읽는다.
   */
  const bundleName = block.runs[0]?.bundleName ?? null;

  const leaveRuns = (targetRuns: readonly TimetableRunAt[]) => {
    const entries = signupEntriesOf(targetRuns, myCharacterId);
    if (entries.length === 0) return;
    /*
      ★ 결과는 `setSignupStatus` 의 **훅 수준** 콜백이 다룬다(R2) — 여기서는 누른 순간의 블록 · 닫힘 세대(R1)와, 묶음 전체에서
        빠질 때 결과 화면에 세울 제목만 싣는다. 묶음 전체면 블록이 격자에서 사라져 결과 화면(`되돌리기`)으로 넘어가고, 보스
        하나만 빠졌으면 나머지가 남아 창이 그대로 선다.
    */
    setSignupStatus.mutate({
      ...actionContextOf(block),
      entries,
      status: "declined",
      leftScreen:
        entries.length >= runs.length
          ? {
              partyName: block.partyName,
              rangeText: formatRunGroupRange(runs, null),
            }
          : null,
    });
  };

  return (
    <>
      <Dialog
        open
        onClose={closeDialog}
        title={block.partyName}
        /*
          시각 범위는 목록 화면·카톡 `!일정` 과 **같은 함수**가 만든다. 끝 시각이 마지막
          런의 시작이 아니라 **끝**이라는 규칙이 그 안에 있고(2026-08-20 정정),
          여기서 다시 적으면 그 교훈이 한 곳에만 남는다.
        */
        /*
          ★ **묶음 이름을 함께 적는다**(2026-10-16, 2단계). 한 파티가 조합을 여럿 들 수
            있게 되면서 제목(파티 이름)만으로는 "어느 조합" 인지 답되지 않는다 — 같은
            파티의 익스+흉성과 카칼+노벨이 제목이 똑같다. 보스 얼굴이 아래에 있지만,
            이 창은 "이 일정이 무엇인가" 를 머리에서 한 줄로 말해야 한다.
          ★ 시각 범위는 목록 화면·카톡 `!일정` 과 **같은 함수**가 만든다. 끝 시각이 마지막
            런의 시작이 아니라 **끝**이라는 규칙이 그 안에 있고(2026-08-20 정정), 여기서
            다시 적으면 그 교훈이 한 곳에만 남는다.
          ★ 묶음이 없는 과거 런(`bundleId is null`)은 **아무 말도 덧붙이지 않는다** —
            "묶음 없음" 은 사용자가 할 수 있는 일이 없는 사실이다.
        */
        description={
          bundleName === null
            ? formatRunGroupRange(runs, null)
            : `${bundleName} · ${formatRunGroupRange(runs, null)}`
        }
        headerAside={
          block.partyNo === null ? null : (
            <span className="shrink-0 rounded-full bg-primary-subtle px-2 py-0.5 text-caption font-bold tabular-nums text-primary">
              {block.partyNo}파티
            </span>
          )
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="내 캐릭터">
            {/*
              발주 요구에 명시된 값이라 **맨 위**다. 미지정은 빈칸이 아니라 그렇게 적는다 —
              "지정하지 않음"과 "이름을 못 읽었다"는 다른 사실이고, 전자는 사용자가 고칠 수 있다.
            */}
            {/*
              ★ 누르면 **겹쳐 뜨는 창**이 열린다(`RunCharacterPicker`) — 이 자리에서 펼치면
                아래 조치 버튼들이 밀려 내려간다. 버튼 자체는 글자 줄과 같은 높이라 바꿀 수
                있게 돼도 창의 배치가 움직이지 않는다.
            */}
            {canAct && myLine !== null && !myCharacterLocked ? (
              <button
                type="button"
                onClick={() =>
                  setPickerParticipantId(myLine.person.participantId)
                }
                disabled={isBusy}
                aria-haspopup="dialog"
                aria-label={`데려갈 캐릭터 바꾸기 — 지금 ${characterText}`}
                className={cn(
                  "flex w-fit max-w-full items-center gap-1 rounded-md text-left text-body-sm",
                  "underline decoration-dotted underline-offset-4",
                  "transition duration-150 outline-none hover:text-primary",
                  "focus-visible:ring-[3px] focus-visible:ring-focus-ring",
                  "disabled:cursor-not-allowed disabled:opacity-60",
                  block.characterNames.length === 0
                    ? "text-ink-muted"
                    : "font-semibold text-ink",
                )}
              >
                <span className="truncate">{characterText}</span>
                <ChevronDown aria-hidden size={14} className="shrink-0" />
              </button>
            ) : (
              <span
                className={cn(
                  "text-body-sm",
                  block.characterNames.length === 0
                    ? "text-ink-muted"
                    : "font-semibold text-ink",
                )}
              >
                {characterText}
              </span>
            )}
            {canAct && myCharacterLocked ? (
              <HelperText>
                이 일정의 클리어가 기록돼 있어 캐릭터를 바꿀 수 없습니다. 클리어한
                캐릭터가 틀렸다면 기간별 수익에서 고쳐 주세요.
              </HelperText>
            ) : null}
          </Field>

          {/*
            ── 클리어가 이 일정에 붙지 않는다 (발주 신고 2026-10-16) ──────────────
            ★ **원인과 결과를 둘 다** 말한다(`CLEAR_WONT_LINK_REASON` 머리말). 이 상태의
              증상은 "게임에서 깼는데 일정은 안 깨진 채로 남는 것"이고, 지금까지는 그
              사실이 화면 어디에도 없어서 사용자가 원인을 추측할 길이 없었다.
            ★ 주황 + **문장은 ink** (§4 — 주황 본문은 AA 미달이라 면·보더만 주황이다).
              `durationNotice` 가 같은 모양을 쓰고 있으므로 같은 토큰을 그대로 쓴다.
            ★ 바로 위 `내 캐릭터` 가 **이름을 보여 주고 있는데** 이 경고가 뜨는 것이
              모순처럼 보이지만 사실이다 — 그 값은 파티 기본값으로 떨어진 표시용이고,
              클리어를 붙이는 쪽은 참가 기록의 컬럼만 본다. 그래서 경고가 그 바로 아래에
              붙는다(두 줄을 떼어 놓으면 사용자가 둘을 연결하지 못한다).
            ⚠️ 판정은 **내 참가 행**만 본다. 이름만 적어 넣은 참가자는 캐릭터가 없는 것이
               정상이고(실측 138건), 그쪽까지 번지면 화면이 거짓 경고로 덮인다 —
               `TimetableParticipant.clearWontLink` 가 그 구분을 소유한다.
          */}
          {block.clearWontLink ? (
            <div className="flex flex-col gap-1 rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2">
              <p className="flex items-start gap-2 text-body-sm font-semibold text-ink">
                <TriangleAlert
                  aria-hidden
                  size={16}
                  className="mt-0.5 shrink-0 text-tertiary"
                />
                <span>{CLEAR_WONT_LINK_REASON}</span>
              </p>
              <p className="pl-6 text-body-sm text-ink">{CLEAR_WONT_LINK_FIX}</p>
            </div>
          ) : null}

          <Field label={`보스 ${String(runs.length)}`}>
            <ul className="flex flex-col gap-2">
              {runs.map((run) => (
                <li key={run.runId} className="flex flex-col gap-2">
                  <div
                    className={cn(
                      /*
                        📱 `flex-wrap` — 소요 시간 칸(≈124px)이 들어오면서 폭 400px 에서
                           칸·클리어 칩·버튼 둘이 한 줄에 다 들어가지 않는다. 좁아지면
                           오른쪽 묶음이 **아래로 떨어진다**(겹치거나 가로 스크롤이 생기는
                           것보다 낫다 — §4 가로 스크롤 금지).
                      */
                      "flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-md border border-l-4 border-border bg-background px-2.5 py-2",
                      BOSS_DIFFICULTY_BORDER_L[run.difficulty],
                    )}
                  >
                    <BossIcon
                      bossDifficultyId={run.bossDifficultyId}
                      difficulty={run.difficulty}
                      size="md"
                    />
                    {/*
                      📱 `basis-48`(192px) — 소요 시간 칸(≈152px)이 눌리지 않게 기준 폭을
                         넉넉히 준다. 폭이 모자라면 **칩과 버튼이 아래로 떨어지고** 이 칸은
                         그대로 남는다(§4 가로 스크롤 금지).

                      ⚠️ **`w-fit` 이 축소를 막아 주는 것이 아니다** (근거 정정 2026-10-11).
                         `width: fit-content` 는 flex 축소(`flex-shrink`)를 막지 않는다.
                         실제로 막는 것은 ① 안쪽 `<input>` 의 **자동 최소 크기**(flex 항목은
                         기본적으로 min-content 아래로 줄지 않는다)와 ② `shrink-0` 래퍼다.
                         그리고 **이 줄의 칸에는 `shrink-0` 이 없다** — 여기서는 안쪽
                         `flex-wrap` 이 그 일을 받는다(좁아지면 시각 글자와 칸이 두 줄로
                         쌓인다). 틀린 근거를 믿고 다음 사람이 `flex-wrap` 이나 `basis` 를
                         떼면 넘친다.
                    */}
                    <span className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
                      {/* 여기서는 줄임말이 아니라 **정식 이름**이다. 폭이 있으니 줄일 이유가 없다. */}
                      <span className="truncate text-body-sm font-semibold text-ink">
                        {run.bossKoreanName}
                      </span>
                      {canAct ? (
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="shrink-0 text-caption tabular-nums text-ink-muted">
                            {formatKst(run.scheduledAt, "HH:mm")} 시작
                          </span>
                          {/*
                            ★ 저장이 **왕복을 돈다**(PATCH + 뒤 런 밀기). 그래서 이 칸만
                              `commitOnBlur` 다 — 한 글자마다 던지면 `120` 을 치는 사이에
                              12분으로 한 번 밀었다 당기는 일이 일어난다.
                            ★ `allowUnset` 이 **아니다.** `party_runs.duration_minutes` 는
                              not null 이라 "정하지 않음"이 존재하지 않는다 — 빈 칸은 오류다
                              (파티 쪽 칸과 다른 점이고, 그래서 둘이 같은 컴포넌트의 다른
                              플래그로 갈린다).
                          */}
                          <DurationField
                            /*
                              ⚠️ **거절되면 저장된 값으로 되돌린다.** 이 칸이 이제 그 런의
                                 길이를 보여 주는 **유일한 자리**라, 409(뒤에 밀 수 없는
                                 런이 있다) 뒤에도 입력한 40 이 남아 있으면 화면이 저장되지
                                 않은 값을 저장된 것처럼 말한다. `key` 가 바뀌면 칸이 다시
                                 마운트돼 `run.durationMinutes` 에서 출발한다.
                                 (뮤테이션은 줄마다 공유하므로 한 줄이 실패하면 전부
                                  되돌아간다 — 전부 저장된 값이니 맞는 동작이다.)
                            */
                            key={`run-duration-${run.runId}-${String(
                              changeDuration.isError,
                            )}`}
                            id={`run-duration-${run.runId}`}
                            value={run.durationMinutes}
                            fallbackMinutes={DEFAULT_RUN_MINUTES}
                            commitOnBlur
                            disabled={isBusy}
                            aria-label={`${run.bossKoreanName} 소요 시간(분)`}
                            onChange={(minutes) => {
                              if (minutes === null) return;
                              changeDuration.mutate({
                                ...actionContextOf(block),
                                runId: run.runId,
                                durationMinutes: minutes,
                                bossName: run.bossKoreanName,
                              });
                            }}
                          />
                        </span>
                      ) : (
                        <span className="text-caption tabular-nums text-ink-muted">
                          {formatKst(run.scheduledAt, "HH:mm")} ·{" "}
                          {run.durationMinutes}분
                        </span>
                      )}
                    </span>
                    {/*
                      클리어 여부. 넥슨 동기화가 `boss_clears.run_id` 로 붙여 준 값을 그대로
                      읽는다 — 여기서 다시 판정하지 않는다(수익 화면과 갈라지면 안 된다).
                      **잡은 시각까지 적는다**: 예정 시각과 다를 수 있고, 그 차이가
                      "밀렸다/일찍 갔다"를 말해 준다.
                    */}
                    {/*
                      ★ `이미 클리어` 는 이 일정의 클리어가 아니다. 이 캐릭터가 이번 주기에 이 보스를
                        **먼저** 깨서 이 일정에는 붙지 않는다(`pickRunLinkForClear`). `아직` 으로 두면
                        "이따 깨면 되겠지" 로 읽히는데 같은 캐릭터로는 다시 깰 수 없다. 주황은 주의다(§4).
                      ⚠️ 사정을 추측하지 않는다. 일정을 앞당겨 일찍 돈 경우도 이 모양이라(`run-clear-relation`
                         머리말의 한계) "다른 캐릭터로 간다면" 같은 조언은 틀릴 수 있다 — 사실만 말한다.
                    */}
                    {run.clearedAt === null && run.characterAlreadyCleared ? (
                      <span
                        className="shrink-0"
                        title="이 일정 전에 이 보스를 깬 기록이 있습니다."
                      >
                        <StatusChip status="soon">
                          {getBossCycle(run.bossDifficultyId) === "monthly"
                            ? "이번 달 이미 클리어"
                            : "이번 주 이미 클리어"}
                        </StatusChip>
                      </span>
                    ) : run.clearedAt === null ? (
                      <span className="shrink-0 text-caption text-ink-muted">
                        아직
                      </span>
                    ) : (
                      <StatusChip status="done">
                        {/* `clearedAt` 은 배선 타입이라 ISO 문자열이다(`TimetableRun`). */}
                        {formatKst(new Date(run.clearedAt), "HH:mm")} 클리어
                      </StatusChip>
                    )}

                    {/*
                      ── 보스 하나만 손보기 ─────────────────────────────────────
                      묶음이 하나뿐이면 아래 묶음 조치와 **같은 일**이라 그리지 않는다 —
                      같은 동작에 버튼을 두 개 두면 어느 쪽이 무엇인지 되레 흐려진다.
                    */}
                    {canAct && runs.length > 1 ? (
                      <span className="flex shrink-0 items-center gap-0.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`${run.bossKoreanName} 에서 빠지기`}
                          title="나만 빠집니다"
                          disabled={isBusy || myCharacterId === null}
                          onClick={() => leaveRuns([run])}
                        >
                          <UserMinus aria-hidden size={16} />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`${run.bossKoreanName} 일정 삭제`}
                          title="이 보스 일정을 지웁니다"
                          className="text-error hover:text-error"
                          disabled={isBusy}
                          onClick={() => {
                            // 패널을 여는 것도 다른 일을 시작한 것이다 — 다른 조치의 지난 실패를 비운다(4차 N2).
                            if (
                              pendingRemoval?.kind !== "run" ||
                              pendingRemoval.runId !== run.runId
                            ) {
                              clearOtherErrors("removeRuns");
                            }
                            // 확인 패널은 한 번에 하나다 — "매주 고정" 확인을 접는다.
                            setConfirmingFix(false);
                            // 다른 보스의 삭제 확인에 지난 실패를 싣지 않는다(5라운드 F2). 접을 때도 그 실패는 지난 일이다.
                            removeRuns.reset();
                            setPendingRemoval(
                              pendingRemoval !== null &&
                                pendingRemoval.kind === "run" &&
                                pendingRemoval.runId === run.runId
                                ? null
                                : { kind: "run", runId: run.runId },
                            );
                          }}
                        >
                          <Trash2 aria-hidden size={16} />
                        </Button>
                      </span>
                    ) : null}
                  </div>

                  {/* 명단이 런마다 다를 때만 보스 밑에 붙인다(머리말). */}
                  {rosterIsShared ? null : (
                    <Roster
                      participants={run.participants}
                      editOf={(person) =>
                        participantAcrossRuns(runs, person.participantId)?.edit ??
                        person.characterEdit
                      }
                      onEdit={canAct ? setPickerParticipantId : null}
                      disabled={isBusy}
                      className="pl-2.5"
                    />
                  )}
                </li>
              ))}
            </ul>
          </Field>

          {/*
            ── 소요 시간을 고친 결과 ───────────────────────────────────────────
            주황이다 (§4 — 빨강은 실패·취소 전용). 요청은 성공했고, 사용자가 **알아야 할
            부수 효과**를 말하는 자리다. 문장은 잉크가 맡는다(주황 본문은 AA 미달).
          */}
          {/* 이 블록을 고친 안내만 그린다(R5) — 다른 블록의 안내는 방금 안 고친 일정을 고쳤다고 말한다. */}
          {durationNotice === null ||
          durationNotice.blockKey !== block.key ? null : (
            <div className="flex flex-col gap-1 rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2">
              {durationShiftLines(durationNotice).map((line) => (
                <p key={line} className="text-body-sm text-ink">
                  {line}
                </p>
              ))}
              <Button
                variant="ghost"
                size="sm"
                className="self-start"
                onClick={() => {
                  setDurationNotice(null);
                  if (changeDuration.isError) changeDuration.reset(); // 접는 버튼(3차 M1)
                }}
              >
                알겠습니다
              </Button>
            </div>
          )}

          {changeDuration.error === null ||
          changeDuration.variables?.blockKey !== block.key ? null : (
            /*
              ⚠️ **서버 문구를 그대로** 올린다. 409 는 "뒤에 다른 파티의 런이 있어 밀 수
                 없다"이고 어느 런과 부딪히는지가 그 문구에 적혀 있다 — 뭉개면 사용자가
                 할 수 있는 일이 없어진다.
              ★ 이 블록에서 낸 요청의 실패만 그린다(R5 — 렌더 가드). 다른 블록의 409 가 여기 서면 엉뚱한 일정을 탓한다.
              ★ 문장은 `description`(14px)이다 — `detail`(12px mono)은 문장 자리가 아니다(§4 · 4차 N5).
            */
            <ActionFailure
              action="changeDuration"
              error={changeDuration.error}
            />
          )}

          {rosterIsShared ? (
            <Field label={`파티원 ${String(first?.participants.length ?? 0)}`}>
              <Roster
                participants={first?.participants ?? []}
                editOf={(person) =>
                  participantAcrossRuns(runs, person.participantId)?.edit ??
                  person.characterEdit
                }
                onEdit={canAct ? setPickerParticipantId : null}
                disabled={isBusy}
              />
            </Field>
          ) : null}

          <p className="text-caption text-ink-muted">
            {formatKstFull(block.startsAt)} 시작 · 파티 전체 명단이 아니라{" "}
            <strong className="font-semibold">이 일정에 등록된 사람</strong>입니다.
          </p>

          {/*
            ── 고정팟 (2026-12-08) ───────────────────────────────────────────────
            ★ 활성 규칙이 만든 블록에만 선다. "매주 목 21:00" 은 `describeFixedSlot` 하나가 적는다
              (시간표 배지의 `title` 과 같은 문장).
            ★ 해제는 **한 번 확인한다** — 파티 전원의 앞으로 일정이 함께 치워지므로 삭제와 같은 무게다.
              확인 패널의 모양도 삭제 확인(`RemovalConfirm`)과 같다.
          */}
          {fixedSlot === null ? null : (
            <Field label="고정팟">
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="flex items-center gap-1.5 text-body-sm text-ink">
                    <span className="shrink-0 rounded-full bg-primary-subtle px-2 py-0.5 text-caption font-semibold text-primary">
                      고정
                    </span>
                    고정팟 · {describeFixedSlot(fixedSlot)}
                  </p>
                  {canAct ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => {
                        // 패널을 여는 것도 다른 일을 시작한 것이다 — 다른 조치의 지난 실패를 비운다(4차 N2).
                        if (!confirmingUnfix) clearOtherErrors("unfix");
                        // 열 때도 접을 때도 자기 실패는 지난 일이다(5라운드 F2 · 3차 M1). 진행 중이면 버튼이 막혀 있다.
                        unfix.reset();
                        setConfirmingUnfix(!confirmingUnfix);
                      }}
                    >
                      <PinOff aria-hidden size={16} />
                      {confirmingUnfix ? "해제 취소" : "고정 해제"}
                    </Button>
                  ) : null}
                </div>
                {canAct && confirmingUnfix ? (
                  <UnfixConfirm
                    label={describeFixedSlot(fixedSlot)}
                    isPending={pendingHere(unfix)}
                    busy={unfix.isPending}
                    // 열려 있는 동안의 실패는 여기(확인 버튼 위), 접히면 조치 줄 위다(4차 N1). 패널을 접으면 그 실패도 지난 일이다.
                    error={panelFailure("unfix")}
                    onCancel={() => {
                      setConfirmingUnfix(false);
                      unfix.reset();
                    }}
                    onConfirm={() =>
                      unfix.mutate({
                        ...actionContextOf(block),
                        slotId: fixedSlot.id,
                      })
                    }
                  />
                ) : null}
              </div>
            </Field>
          )}

          {/* ── 조치 ───────────────────────────────────────────────────────── */}
          {canAct ? (
            <Field label="조치">
              <div className="flex flex-col gap-2">
                {/* 조치가 막힌 까닭이 화면에 보이지 않으면 한 줄로 말한다(2차 K4 · 3차 M2 — `busyNotice` 머리말). */}
                {busyNotice === null ? null : (
                  <p role="status" className="text-body-sm text-ink-muted">
                    {busyNotice}
                  </p>
                )}
                {/* 패널이 닫힌 조치의 실패 — 조치 버튼 줄 바로 위 공통 자리(4차 N1 · `panelOpen` 머리말). */}
                {commonFailures.map(({ action, error }) => (
                  <ActionFailure key={action} action={action} error={error} />
                ))}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => {
                      // 패널을 여는 것도 다른 일을 시작한 것이다 — 다른 조치의 지난 실패를 비운다(4차 N2).
                      if (moveForm === null) clearOtherErrors("moveRuns");
                      // 확인 패널은 한 번에 하나다 — "매주 고정" 확인을 접는다.
                      setConfirmingFix(false);
                      // 열 때도 접을 때도 자기 실패는 지난 일이다(5라운드 F2 · 3차 M1). 진행 중이면 버튼이 막혀 있다.
                      moveRuns.reset();
                      setMoveForm(
                        moveForm === null
                          ? {
                              /*
                                기본값은 **지금 그대로**다. 여는 순간 값이 달라져 있으면
                                사용자는 자기가 뭘 바꿨는지 모르는 채로 저장하게 된다.
                                ★ 날짜는 격자 칸(`dayKey`)이 아니라 **실제 KST 날짜**로 잡는다.
                                  자정을 넘긴 런은 수요일 칸에 그려지면서 목요일에 시작한다.
                              */
                              dayKey: days.some(
                                (day) => day.dayKey === kstDayKey(block.startsAt),
                              )
                                ? kstDayKey(block.startsAt)
                                : block.dayKey,
                              timeText: formatKst(block.startsAt, "HH:mm"),
                            }
                          : null,
                      );
                    }}
                  >
                    <CalendarClock aria-hidden size={16} />
                    {moveForm === null ? "시각 옮기기" : "옮기기 접기"}
                  </Button>

                  {/*
                    ── 매주 고정 (2026-12-08) ─────────────────────────────────────────
                    ★ 주 동작이 아니라 `ghost` 다(옮기기만 `secondary`). 빨강은 삭제 · 실패 전용이다(§4).
                    ★ 그 묶음에 다른 시각의 고정팟이 있으면 **비활성**으로 두고 아래 안내가 이유를
                      말한다. 버튼을 감추지 않는다 — 조치 줄의 자리가 바뀌지 않게.
                    ★ **감추는** 경우는 둘이고 둘 다 누를 이유가 없을 때다: 지난 주 블록(D6) · 묶음 목록을 다
                      읽었는데 이 묶음이 없음 = 보관된 묶음(D5). `convertible` 이 둘을 이미 뺐다.
                    ★ 누르면 확인 패널이 열리고 **그때 서버의 미리보기를 묻는다**(`FixConfirm`). 토글 — 삭제
                      버튼과 같은 패턴. 옮기기 폼 · 삭제 확인은 접는다.
                  */}
                  {convertible ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isBusy || bundleFixedSlot !== null}
                      onClick={() => {
                        // 패널을 여는 것도 다른 일을 시작한 것이다 — 다른 조치의 지난 실패를 비운다(4차 N2).
                        if (!confirmingFix) clearOtherErrors("fix");
                        setMoveForm(null);
                        setPendingRemoval(null);
                        setFixNotice(null);
                        // 새로 묻는다 — 지난 거절 문장은 새 미리보기가 다시 말한다(5라운드 F3).
                        setFixRefusal(null);
                        // 열 때는 지난 시도(다른 블록일 수도 있다)의 오류를 보여 주지 않고, 접을 때는 그 실패도 지난 일이다
                        // (3차 M1 — 접는 버튼. 접으면 실패가 조치 줄 위로 옮겨 가 남는다 — 4차 N1). 진행 중이면 버튼이 막혀 있다.
                        fix.reset();
                        setConfirmingFix(!confirmingFix);
                      }}
                    >
                      <Pin aria-hidden size={16} />
                      {/* 4라운드 D8 — "고정 취소" 는 "고정 해제"(규칙을 끝낸다)로 읽혔다. 이 버튼은 확인 패널을 접을 뿐이다. */}
                      {confirmingFix ? "매주 고정 접기" : "매주 고정"}
                    </Button>
                  ) : null}

                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={isBusy || myCharacterId === null}
                    onClick={() => leaveRuns(runs)}
                  >
                    <UserMinus aria-hidden size={16} />
                    {pendingHere(setSignupStatus)
                      ? "바꾸는 중…"
                      : "이 일정에서 빠지기"}
                  </Button>

                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-error hover:text-error"
                    disabled={isBusy}
                    onClick={() => {
                      // 패널을 여는 것도 다른 일을 시작한 것이다 — 다른 조치의 지난 실패를 비운다(4차 N2).
                      if (pendingRemoval?.kind !== "block") {
                        clearOtherErrors("removeRuns");
                      }
                      // 확인 패널은 한 번에 하나다 — "매주 고정" 확인을 접는다.
                      setConfirmingFix(false);
                      // 열 때도 접을 때도 자기 실패는 지난 일이다(5라운드 F2 · 3차 M1).
                      removeRuns.reset();
                      setPendingRemoval(
                        pendingRemoval !== null && pendingRemoval.kind === "block"
                          ? null
                          : { kind: "block" },
                      );
                    }}
                  >
                    <Trash2 aria-hidden size={16} />
                    {pendingRemoval !== null && pendingRemoval.kind === "block"
                      ? "삭제 취소"
                      : "일정 삭제"}
                  </Button>
                </div>

                {/*
                  "매주 고정" 이 막힌 이유 — 그 묶음에 이미 다른 시각의 고정팟이 있다(등록 창의 고정
                  체크가 막히는 것과 같은 판정 · 같은 쿼리). 무엇을 하면 되는지(그 일정에서 해제)까지 말한다.
                */}
                {convertible && bundleFixedSlot !== null ? (
                  <HelperText>
                    이 묶음은 이미 고정팟입니다 · {describeFixedSlot(bundleFixedSlot)}{" "}
                    — 바꾸려면 그 일정에서 먼저 고정 해제하세요.
                  </HelperText>
                ) : null}

                {myCharacterId === null ? (
                  <HelperText>
                    이 일정에 데려갈 캐릭터가 지정돼 있지 않아 참가 상태를 바꿀 수
                    없습니다. 파티 관리에서 내 캐릭터를 먼저 정해 주세요.
                  </HelperText>
                ) : (
                  <HelperText>
                    <strong className="font-semibold">빠지기</strong>는 나만
                    빠집니다(일정은 남습니다).{" "}
                    <strong className="font-semibold">삭제</strong>는 파티 전원의
                    일정을 지웁니다.
                    {/* 고정팟이면 "삭제 = 이 주만 쉬기" 다. 규칙을 끝내는 것은 위 `고정 해제` 다. */}
                    {fixedSlot === null
                      ? null
                      : " 고정팟이면 이 주만 빠지고 다음 주는 그대로 잡힙니다."}
                  </HelperText>
                )}

                {/*
                  ── 매주 고정 확인 ───────────────────────────────────────
                  ★ 보내는 것은 이 블록의 런 id(시드)뿐이고, 보스 수 · 시각은 패널이 서버 미리보기에서
                    받아 적는다 — 블록에서 세면 내가 빠진 보스 · 자정 너머 보스가 빠진 수를 말한다(D1 · D2).
                  ★ `key` = 블록 키. 다른 블록으로 바뀌면 패널(과 그 미리보기 쿼리)이 새로 선다.
                */}
                {convertible && confirmingFix ? (
                  <FixConfirm
                    key={block.key}
                    seedRunIds={runs.map((run) => run.runId)}
                    isPending={pendingHere(fix)}
                    busy={fix.isPending}
                    // 거절(4xx)은 아래 조치 줄의 `FixRefusal` 이 말한다(`fix.onError`) — 패널에는 실패만 싣는다.
                    // 이 블록에서 낸 요청의 실패 · 아직 고정이 아닌 블록만(R5 · 4차 N4 — `panelOpen` 머리말).
                    error={panelFailure("fix")}
                    onCancel={() => {
                      setConfirmingFix(false);
                      // 패널을 접으면 그 저장 실패도 지난 일이다(3차 M1 — 접는 버튼).
                      if (fix.isError) fix.reset();
                    }}
                    onRefused={(sentence) => {
                      // 패널을 접고 문장을 조치 줄로 올린다 — 다시 읽은 블록에서 버튼이 사라져도 남는다(5라운드 F3).
                      setConfirmingFix(false);
                      setFixRefusal({
                        blockKey: block.key,
                        sentence,
                        partyName: block.partyName,
                        rangeText: formatRunGroupRange(runs, null),
                      });
                      refreshAfterFixRefusal(block.partyId, weekKeysOf(runs));
                    }}
                    onConfirm={(preview, expected) =>
                      fix.mutate({
                        ...actionContextOf(block),
                        preview,
                        expected,
                        partyName: block.partyName,
                        rangeText: formatRunGroupRange(runs, null),
                      })
                    }
                  />
                ) : null}

                {/*
                  ── "매주 고정" 이 **거절**됐다(5라운드 F3) ─────────────────────────────
                  ★ `convertible` 로 가리지 않는다 — 거절 뒤 다시 읽은 블록이 이미 고정이면 버튼과 패널이 사라지는데,
                    그때도 **왜 안 됐는지**가 여기 남아야 한다. "알겠습니다" · 다른 블록 열기 · 창 닫기 · 다시 "매주 고정" 을
                    누르면 지워진다.
                */}
                {fixRefusal === null || fixRefusal.blockKey !== block.key ? null : (
                  <FixRefusal
                    sentence={fixRefusal.sentence}
                    onDismiss={() => {
                      setFixRefusal(null);
                      // 거절 안내를 접으면 그 거절도 지난 일이다(3차 M1 — 접는 버튼).
                      if (fix.isError) fix.reset();
                    }}
                  />
                )}

                {/*
                  ── 매주 고정이 **경고로** 끝났다 (`FixNotice` 머리말) ──────────────────
                  주황 면 + 문장은 ink(§4 — 주황 본문은 AA 미달). 확인 패널이 있던 자리에 선다 —
                  조치 줄은 움직이지 않는다.
                */}
                {fixNotice === null || fixNotice.blockKey !== block.key ? null : (
                  <div
                    role="status"
                    className="flex flex-col gap-1 rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2"
                  >
                    <p className="flex items-start gap-2 text-body-sm font-semibold text-ink">
                      <TriangleAlert
                        aria-hidden
                        size={16}
                        className="mt-0.5 shrink-0 text-tertiary"
                      />
                      <span>{fixNotice.title}</span>
                    </p>
                    <p className="pl-6 text-body-sm text-ink">
                      {fixNotice.description}
                    </p>
                    <p className="pl-6 text-body-sm text-ink">{fixNotice.detail}</p>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="self-start"
                      onClick={() => {
                        setFixNotice(null);
                        if (fix.isError) fix.reset(); // 접는 버튼(3차 M1)
                      }}
                    >
                      알겠습니다
                    </Button>
                  </div>
                )}

                {/* ── 시각 옮기기 폼 ──────────────────────────────────────── */}
                {moveForm === null ? null : (
                  <div className="flex flex-col gap-3 rounded-md border border-border bg-background p-pad-md">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor={dayFieldId} required>
                          요일
                        </Label>
                        <select
                          id={dayFieldId}
                          value={moveForm.dayKey}
                          onChange={(event) =>
                            setMoveForm({
                              ...moveForm,
                              dayKey: event.target.value,
                            })
                          }
                          className={cn(
                            "h-control-md w-full rounded-md border border-border bg-surface px-3",
                            "text-body-sm text-ink transition duration-200 outline-none",
                            "focus:border-primary focus:ring-[3px] focus:ring-focus-ring",
                          )}
                        >
                          {days.map((day) => (
                            <option key={day.dayKey} value={day.dayKey}>
                              {day.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor={timeFieldId} required>
                          시작 시각
                        </Label>
                        <Input
                          id={timeFieldId}
                          type="time"
                          value={moveForm.timeText}
                          onChange={(event) =>
                            setMoveForm({
                              ...moveForm,
                              timeText: event.target.value,
                            })
                          }
                        />
                      </div>
                    </div>

                    {moveTarget === null ? (
                      <HelperText tone="error" role="alert">
                        24시간 형식으로 입력해 주세요 (예: 21:00).
                      </HelperText>
                    ) : moveBlockedByClear ? (
                      /*
                        경고는 **주황**이다 (§4 — 빨강은 실패·취소 전용). 요청이 잘못된 것이
                        아니라 지금은 할 수 없는 일이고, 클리어를 풀면 같은 요청이 통한다.
                      */
                      <p className="rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2 text-body-sm text-ink">
                        클리어가 기록된 일정이라{" "}
                        <strong className="font-semibold">
                          다른 주차로는 옮길 수 없습니다.
                        </strong>{" "}
                        수익이 클리어한 주차에 매여 있습니다. 같은 주 안에서는
                        옮길 수 있습니다.
                      </p>
                    ) : (
                      <HelperText>
                        {moveDeltaMs === 0 ? (
                          "지금과 같은 시각입니다."
                        ) : (
                          <>
                            보스 {runs.length}개가 간격을 유지한 채{" "}
                            <strong className="font-semibold">
                              {formatRunGroupRange(shiftedRuns, null)}
                            </strong>{" "}
                            로 옮겨집니다. 파티 전원의 일정이 함께 바뀝니다.
                          </>
                        )}
                      </HelperText>
                    )}

                    {/* 실패는 옮기기 버튼 바로 위다(4차 N1 — `panelOpen` 머리말). */}
                    <ActionFailure
                      action="moveRuns"
                      error={panelFailure("moveRuns")}
                    />

                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        disabled={!canMove}
                        onClick={() => {
                          if (moveTarget === null || moveDeltaMs === 0) return;
                          moveRuns.mutate({
                            moves: runs.map((run) => ({
                              runId: run.runId,
                              at: new Date(
                                run.scheduledAt.getTime() + moveDeltaMs,
                              ),
                            })),
                            ...actionContextOf(block),
                          });
                        }}
                      >
                        {pendingHere(moveRuns)
                          ? "옮기는 중…"
                          : "이 시각으로 옮기기"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={moveRuns.isPending}
                        onClick={() => {
                          setMoveForm(null);
                          // 폼을 접으면 그 실패도 지난 일이다(3차 M1 — 접는 버튼).
                          if (moveRuns.isError) moveRuns.reset();
                        }}
                      >
                        취소
                      </Button>
                    </div>
                  </div>
                )}

                {/* ── 삭제 확인 ──────────────────────────────────────────── */}
                {removalTarget === null ||
                removalTarget.length === 0 ? null : (
                  <RemovalConfirm
                    target={removalTarget}
                    isFixed={fixedSlot !== null}
                    startsAt={block.startsAt}
                    isPending={pendingHere(removeRuns)}
                    busy={removeRuns.isPending}
                    // 열려 있는 동안의 실패는 여기(확인 버튼 위), 접히면 조치 줄 위다(4차 N1).
                    error={panelFailure("removeRuns")}
                    onCancel={() => {
                      setPendingRemoval(null);
                      // 확인을 접으면 그 실패도 지난 일이다(3차 M1 — 접는 버튼).
                      if (removeRuns.isError) removeRuns.reset();
                    }}
                    onConfirm={() =>
                      removeRuns.mutate({
                        ...actionContextOf(block),
                        runIds: removalTarget.map((run) => run.runId),
                        blockRunCount: block.runs.length,
                      })
                    }
                  />
                )}
              </div>
            </Field>
          ) : null}
        </div>
        {/*
          ── 캐릭터를 바꾼 결과 ──────────────────────────────────────────────
          ★ **높이 0 인 sticky 위에 겹쳐 띄운다.** 창이 가운데 정렬이라(`sm:items-center`) 내용이
            한 줄만 늘어도 위아래가 함께 움직인다. 발주자가 싫어하는 바로 그 "버튼 위치 변화" 라,
            흐름 밖에 둬서 **아무것도 밀지 않는다.** 대신 잠깐 조치 버튼 위를 덮으므로 닫을 수 있다.
          ★ 빨강은 실패(§4), 주황 면 + 문장은 ink(§4 — 주황 본문은 AA 미달).
        */}
        {characterNotice === null ||
        characterNotice.blockKey !== block.key ? null : (
          <div className="sticky bottom-0 z-10 h-0">
            <div
              role={characterNotice.tone === "error" ? "alert" : "status"}
              className={cn(
                "absolute inset-x-0 bottom-0 flex flex-col gap-1 rounded-md border px-3 py-2 shadow-overlay",
                characterNotice.tone === "error"
                  ? "border-error bg-surface"
                  : "border-chip-soon-border bg-chip-soon-bg",
              )}
            >
              <p className="text-body-sm font-semibold text-ink">
                {characterNotice.title}
              </p>
              <p className="text-body-sm text-ink">{characterNotice.detail}</p>
              <Button
                variant="ghost"
                size="sm"
                className="self-start"
                onClick={() => {
                  setCharacterNotice(null);
                  if (changeCharacter.isError) changeCharacter.reset(); // 접는 버튼(3차 M1)
                }}
              >
                알겠습니다
              </Button>
            </div>
          </div>
        )}
      </Dialog>
      {/*
        ★ 캐릭터 고르기 창은 상세 창의 **형제**다(`RunCharacterPicker` 머리말 — 자식이면
          네이티브 `close` 가 React 트리를 타고 올라가 상세 창까지 닫는다). 나중에 열리므로
          top layer 에서 위에 뜬다.
      */}
      <RunCharacterPicker
        target={pickerTarget}
        onClose={() => setPickerParticipantId(null)}
        onPick={(candidate) => {
          if (pickerLine === null) return;
          setPickerParticipantId(null);
          changeCharacter.mutate({
            ...actionContextOf(block),
            runIds: pickerLine.runIds,
            participantId: pickerLine.person.participantId,
            isMe: pickerLine.person.isMe,
            candidate,
          });
        }}
      />
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

function Field({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-overline uppercase text-ink-muted">{label}</h3>
      {children}
    </section>
  );
}

/**
 * 삭제 확인 — **"정말 하시겠습니까?" 만 묻지 않는다.**
 *
 * `party-bar` 의 파티 해체 확인이 세운 규칙이다: 사용자가 판단할 근거가 없으면 누르는 것
 * 말고 할 수 있는 게 없고, 되돌릴 수 없는 동작에서 그건 곧 사고다. 그래서 **무엇이
 * 사라지고 무엇이 남는지**를 먼저 말한다 — 보스 몇 개 · 참여자 몇 명 · 언제.
 *
 * ★ 수익 기록이 붙은 일정은 **삭제가 아니라 취소**된다는 사실도 미리 말한다. 겁을 주는
 *   확인창은 안전한 것이 아니라 그냥 나쁜 것이고, 그 오해 때문에 잘못 잡은 일정을 계속
 *   안고 가게 된다.
 */
function RemovalConfirm({
  target,
  isFixed,
  startsAt,
  isPending,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  readonly target: readonly TimetableRunAt[];
  /** 고정팟 블록인가 — 그러면 "이 주만 빠진다" 를 함께 말한다(규칙은 그대로다). */
  readonly isFixed: boolean;
  readonly startsAt: Date;
  /** 이 블록의 삭제가 진행 중 — 진행 **문구**만 바꾼다(2차 K4). */
  readonly isPending: boolean;
  /** 버튼을 막는다(삭제 요청이 진행 중). */
  readonly busy: boolean;
  /**
   * 이 블록의 삭제 실패 — 확인 버튼 바로 위에 그린다(4차 N1). 패널이 **열려 있을 때만** 온다. 접혀 있는 동안 온 실패는
   * 부모가 조치 줄 위에 그린다(`panelOpen` 머리말).
   */
  readonly error: Error | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  /* 참여자 수는 **그 런들의 명단 합집합**이다. 런마다 명단이 다를 수 있다(머리말). */
  const peopleCount = new Set(
    target.flatMap((run) =>
      run.participants.map((person) => person.participantId),
    ),
  ).size;
  const bossNames = target
    .map((run) => run.shortName ?? run.bossKoreanName)
    .join(" · ");

  /*
    ★ 역할(role)을 따로 주지 않는다. 이미 `Dialog` 안이라 `alertdialog` 를 겹쳐 두면
      포커스 관리가 두 겹이 되고, 브라우저가 보장해 주던 것과 어긋난다. 확인 패널은
      창 안의 한 구획이지 또 하나의 창이 아니다(`party-bar` 의 해체 확인과 같은 모양).
  */
  return (
    <div className="flex flex-col gap-2 rounded-md border border-error bg-background p-pad-md">
      <p className="text-body-sm font-semibold text-ink">
        {formatRunGroupRange(target, null)} 일정을 지웁니다.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-body-sm text-ink-muted">
        <li>
          보스 <strong className="text-ink">{target.length}개</strong>({bossNames})
          · 참여자 <strong className="text-ink">{peopleCount}명</strong> ·{" "}
          {formatKstFull(startsAt)} 시작
        </li>
        <li>
          <strong className="text-ink">파티 전원</strong>의 일정에서 사라집니다.
          나만 빠지는 것이 아닙니다.
        </li>
        <li>
          클리어나 드랍이 기록된 일정은 삭제 대신{" "}
          <strong className="text-ink">취소</strong>로 남고 수익 기록은
          그대로입니다.
        </li>
        <li>되돌리는 화면은 없습니다. 다시 잡으려면 빈 칸을 눌러 주세요.</li>
        {isFixed ? (
          <li>
            고정팟이면 <strong className="text-ink">이 주만 빠지고</strong>{" "}
            다음 주는 그대로 잡힙니다. 매주 잡히는 것을 멈추려면 위의 고정 해제를
            눌러 주세요.
          </li>
        ) : null}
      </ul>
      <ActionFailure action="removeRuns" error={error} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="destructive"
          size="sm"
          onClick={onConfirm}
          disabled={busy}
        >
          {isPending ? "지우는 중…" : "지웁니다"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={busy}
        >
          그대로 둡니다
        </Button>
      </div>
    </div>
  );
}

/**
 * 고정 해제 확인(2026-12-08) — 삭제 확인(`RemovalConfirm`)과 **같은 모양 · 같은 규칙**이다:
 * "정말요?" 만 묻지 않고 **무엇이 사라지고 무엇이 남는지**를 먼저 말한다.
 *
 * ★ 지금 보는 일정이 시작 전인지 여기서 판단하지 않는다(렌더 중 `Date.now()` 는 순수하지 않다).
 *   서버가 "첫 보스가 아직 시작하지 않은 회차" 를 판정하므로 문장도 그 조건을 그대로 적는다.
 * ★ 치우는 대상은 **이 고정팟에 묶인 런 전부**다 — 서버가 다음 주부터 만든 것만이 아니라, 고정을
 *   걸 때 이 창에서 손으로 잡은 **첫 주 런**도 규칙 id 가 찍혀 있다(`createFixedSlotForRuns`).
 *   그래서 "자동으로 잡아 둔" 이라고 쓰지 않는다 — 첫 주가 아직 시작 전이면 그것도 지워진다.
 */
function UnfixConfirm({
  label,
  isPending,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  /** `매주 목 21:00` */
  readonly label: string;
  /** 이 블록의 해제 요청이 진행 중 — 진행 **문구**만 바꾼다(2차 K4). */
  readonly isPending: boolean;
  /** 버튼을 막는다(해제 요청이 진행 중). */
  readonly busy: boolean;
  /**
   * 이 블록의 해제 실패 — 확인 버튼 바로 위에 그린다(4차 N1). 패널이 **열려 있을 때만** 온다. 접혀 있는 동안 온 실패와
   * 규칙이 끝나 고정 줄(과 이 패널)이 사라진 뒤의 실패는 부모가 조치 줄 위에 그린다(2차 K1 · `panelOpen` 머리말).
   */
  readonly error: Error | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-error bg-background p-pad-md">
      <p className="text-body-sm font-semibold text-ink">
        고정팟({label})을 풉니다.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-body-sm text-ink-muted">
        <li>
          이 고정팟으로 잡힌 일정 중{" "}
          <strong className="text-ink">아직 시작하지 않은 회차</strong>(고정을 걸
          때 그대로 넣은 일정도 포함)를 파티 전원의 시간표에서 지웁니다. 고정을
          걸며 처음 잡은 일정과 이 일정도
          시작 전이면 함께 지워집니다. 이미 시작한 회차는 남은 보스까지 그대로
          둡니다.
        </li>
        <li>
          <strong className="text-ink">이미 지난 일정과 기록은 그대로</strong>{" "}
          남습니다. 클리어나 드랍이 기록된 일정은 지우지 않고 취소로 남깁니다.
        </li>
        <li>
          다음 주부터 자동으로 잡히지 않습니다. 다시 고정하려면 남은 일정의
          상세에서 매주 고정을 누르거나, 빈 칸을 눌러 고정팟을 체크해 잡아
          주세요.
        </li>
      </ul>
      <ActionFailure action="unfix" error={error} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="destructive"
          size="sm"
          onClick={onConfirm}
          disabled={busy}
        >
          {isPending ? "푸는 중…" : "고정을 풉니다"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={busy}
        >
          그대로 둡니다
        </Button>
      </div>
    </div>
  );
}

/**
 * 서버가 판정해 **거절한** 것인가(4xx) — "지금은 할 수 없음" 이지 실패가 아니다(3라운드 E7). 이미 고정 ·
 * 지난 주 · 같은 보스 두 번 · 묶음 없음 / 보관 · 참가자 없음 / 초과 · 그사이 바뀜 · 찾을 수 없음이 여기다.
 * 응답이 없었던 실패(네트워크)는 `ScheduleRequestError` 가 아니므로 거절이 아니다.
 */
function isRefusal(error: Error): error is ScheduleRequestError {
  return (
    error instanceof ScheduleRequestError &&
    error.status >= 400 &&
    error.status < 500
  );
}

/** 실패(5xx · 네트워크)의 문장 — 서버가 말했으면 그 문장, 응답이 없었으면 우리 문장(영문 `Failed to fetch` 를 올리지 않는다). */
function failureSentence(error: Error): string {
  return error instanceof ScheduleRequestError
    ? error.message
    : "서버에 닿지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.";
}

/**
 * 조치 실패 한 건 — 빨간 `ErrorState`(§4 — 빨강은 실패 전용). 확인 패널 안(확인 버튼 위)과 조치 줄 위 공통 자리,
 * 소요 시간 · 다시 참가하기 자리가 **같은 모양**으로 그린다(4차 N1 · N5). `null` 이면 아무것도 그리지 않는다.
 * ★ 문장은 `failureSentence` 를 거친 `description`(14px)이다. `detail` 은 12px mono 라 문장 자리가 아니고(§4 — 문장은
 *   14px 아래로 내리지 않는다), 원문을 그대로 올리면 네트워크 실패가 "Failed to fetch" 로 나온다.
 */
function ActionFailure({
  action,
  error,
}: {
  readonly action: DialogAction;
  readonly error: Error | null;
}) {
  if (error === null) return null;
  return (
    <ErrorState
      title={ACTION_FAILURE_TITLE[action]}
      description={failureSentence(error)}
      className="py-4"
    />
  );
}

/**
 * "지금은 할 수 없음" 안내 — 주황 면 + 잉크 문장(§4: 주황은 면과 아이콘, 문장은 잉크 · 14px). `ErrorState` 를
 * 쓰지 않는다 — 그것은 빨강(실패 전용)이고 서버 문장을 `detail`(12px mono)로 그렸다(E7).
 *
 * ★ **한 줄**: "고정할 수 없습니다 — {서버 문장}" + "알겠습니다"(5라운드 F3). 확인 패널 밖(조치 줄 · 사라진 블록
 *   화면)에 서므로 스스로 걷힐 길이 있어야 한다 — `FixNotice` 의 "알겠습니다" 와 같은 모양이다.
 */
function FixRefusal({
  sentence,
  onDismiss,
}: {
  readonly sentence: string;
  readonly onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-1 rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2"
    >
      <p className="flex items-start gap-2 text-body-sm text-ink">
        <TriangleAlert
          aria-hidden
          size={16}
          className="mt-0.5 shrink-0 text-tertiary"
        />
        <span>
          <strong className="font-semibold">{FIX_REFUSED_TITLE}</strong> —{" "}
          {sentence}
        </span>
      </p>
      <Button
        variant="ghost"
        size="sm"
        className="self-start"
        onClick={onDismiss}
      >
        알겠습니다
      </Button>
    </div>
  );
}

/** 보스 줄임말(`하스`) — 보스 마스터 상수에서 읽는다(체크리스트 화면과 같은 함수 · 같은 폴백). */
function bossNameOf(bossDifficultyId: string): string {
  return (
    getBossShortName(bossDifficultyId) ??
    getBossEntry(bossDifficultyId)?.koreanName ??
    "이름을 모르는 보스"
  );
}

/**
 * 미리보기 → 저장 요청이 함께 보내는 "확인창이 말한 값"(E4). 서버가 다시 낸 값과 다르면 409 다. 참가자는 수가
 * 아니라 사람 id 목록이다(4라운드 D6 — 한 명이 빠지고 다른 한 명이 들어오면 수는 같다).
 */
function expectedOf(preview: FixedSlotConvertPreview): FixedSlotConvertExpected {
  return {
    dayOffset: preview.dayOffset,
    startMinute: preview.startMinute,
    anchorWeekKey: preview.anchorWeekKey,
    participantPersonIds: preview.participantPersonIds,
    absorbedRunIds: preview.absorbed?.runIds ?? [],
    // 5라운드 F1 — "그 주는 자동으로 잡지 않습니다" 도 확인창이 말한 값이다. 그사이 막힘이 풀리거나 생기면 409.
    nextWeekBlockedWeekKey: preview.nextWeekBlocked?.weekKey ?? null,
  };
}

/** 보스별 명단에 이름을 다 적는 상한 — 넘으면 수만 적는다(경고 한 줄이 명단 화면이 되지 않게). */
const ROSTER_NAME_LIMIT = 6;

/** 보스 한 판의 명단 — `하스: 더저, 라이언 (2명)` · 이름을 다 모르거나 많으면 `하스: 7명` · 아무도 없으면 `0명`. */
function rosterLine(roster: FixedSlotConvertRoster): string {
  const boss = bossNameOf(roster.bossDifficultyId);
  if (roster.count === 0) return `${boss}: 0명`;
  const people =
    roster.names.length === roster.count && roster.count <= ROSTER_NAME_LIMIT
      ? `${roster.names.join(", ")} (${String(roster.count)}명)`
      : `${String(roster.count)}명`;
  return `${boss}: ${people}`;
}

/**
 * **보스마다 가는 사람이 다르다** 경고(4라운드) — 막지 않는다. 규칙은 사람 목록을 하나만 저장하므로 다음 회차부터는
 * 모든 보스에 같은 M명이 잡히고 결정석도 M명으로 나뉜다(`createWeekRuns`). 이번 회차의 명단을 보스별로 그대로
 * 보여 주고, 무엇이 바뀌는지를 한 문장으로 말한다 — 누가 어느 보스에서 빠졌는지 짐작해 적지 않는다.
 * ★ 주황 면 + 잉크 문장(§4 — 주황 본문은 AA 미달) · 14px. 고정하기는 그대로 누를 수 있다.
 */
function RosterWarning({
  rosters,
  participantCount,
}: {
  readonly rosters: readonly FixedSlotConvertRoster[];
  readonly participantCount: number;
}) {
  return (
    <div
      role="note"
      className="flex flex-col gap-1 rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2"
    >
      <p className="flex items-start gap-2 text-body-sm font-semibold text-ink">
        <TriangleAlert
          aria-hidden
          size={16}
          className="mt-0.5 shrink-0 text-tertiary"
        />
        <span>이번 일정은 보스마다 가는 사람이 다릅니다</span>
      </p>
      <ul className="flex flex-col gap-0.5 pl-6 text-body-sm text-ink">
        {rosters.map((roster) => (
          <li key={roster.bossDifficultyId}>{rosterLine(roster)}</li>
        ))}
      </ul>
      <p className="pl-6 text-body-sm text-ink">
        고정하면 매주 모든 보스에 {String(participantCount)}명이 함께 잡히고,
        결정석은 {String(participantCount)}명으로 나눠 계산됩니다.
      </p>
    </div>
  );
}

/*
  ── 회차가 이미 시작했는가 — 시계는 바깥 저장소로 읽는다(위 `subscribeToClock` 과 같은 방식) ──────────
  렌더 중 `Date.now()` 를 직접 부르지 않는다. 다만 여기는 **창이 열려 있는 동안 바뀌어야 한다** — 시작 2분 전에
  연 확인창이 시작 뒤에도 "이 일정까지 지워진다" 를 말하면 안 된다. 그래서 15초마다 다시 읽는다. 패널이 열려
  있을 때만 구독한다(패널이 닫히면 컴포넌트가 사라진다). 스냅샷은 참/거짓이라 시작 시각을 넘을 때만 바뀐다.
  ★ 서버 스냅샷은 `null`(모름) — 서버 렌더에서 이 패널은 닫혀 있다. 모를 때는 더 조심스러운 문장("이 일정까지")을 쓴다.
*/
const CLOCK_TICK_MS = 15_000;

function subscribeToClockTick(onChange: () => void): () => void {
  const timer = window.setInterval(onChange, CLOCK_TICK_MS);
  return () => window.clearInterval(timer);
}
function readHasStarted(startsAtMs: number | null): boolean | null {
  return startsAtMs === null ? null : Date.now() >= startsAtMs;
}
function readServerHasStarted(): boolean | null {
  return null;
}

/**
 * "매주 고정" 확인(2026-12-08) — 삭제 · 해제 확인과 **같은 모양**(패널 · 굵은 첫 줄 · 버튼 둘)이다.
 * 테두리만 빨강이 아니다 — 지우는 동작이 아니고, 빨강은 실패 · 삭제 전용이다(§4).
 *
 * ── 2라운드(교차 검증 D1 · D2 · D3 · D4 · D6): **서버의 미리보기를 보여 준다** ───────────────
 * 화면 블록은 회차가 아니다 — 내가 빠진 보스는 시간표에 없고, 자정 · 목 00:00 에서 블록이 끊긴다. 예전
 * 패널은 블록에서 보스를 세고 시각을 읽어 "보스 2개" 라고 말한 뒤, 실제로는 그 2개만 규칙에 넣었다.
 * 그래서 패널이 열리면 **서버에 묻는다**(`POST /fixed-slots/preview` — 쓰지 않는다). 서버가 회차를 펼친
 * 결과를 그대로 적고, "고정하기" 는 그 `runIds` 와 **이 패널이 말한 값**(`expectedOf` — 3라운드 E4)을 보낸다.
 * 서버는 다시 펼쳐 둘 다 같을 때만 저장한다.
 *
 * 상태는 셋이다:
 *   · 묻는 중 — "확인하는 중…". 고정하기는 누를 수 없다.
 *   · 거절(4xx) — 이미 고정 · 지난 주 · 같은 보스 두 번 · 묶음 없음 / 보관 · 참가자 0명 / 24명 초과는 실패가 아니라
 *     "지금은 할 수 없음" 이다(E7). 문장을 **부모에게 올리고**(`onRefused(sentence)`) 이 패널은 접힌다 — 부모가
 *     조치 줄에 "고정할 수 없습니다 — {서버 문장}" 을 남기고(`FixRefusal`, 5라운드 F3) 이 블록과 묶음 목록을 다시
 *     읽는다(4라운드 D5: 거절은 대개 화면이 낡았다는 뜻이다). 패널 안에 두면 다시 읽은 블록이 이미 고정일 때 버튼과
 *     함께 사라진다. 미리보기 실패(5xx · 네트워크)는 이 패널의 `ErrorState`(빨강)이고, 문장은 `description`(14px)으로
 *     싣고 다시 묻기 버튼을 단다.
 *   · 준비 — 무엇이 일어나는지를 먼저 말한다: 언제(요일·시각) · 무엇을(보스 수) · 누구와(참가자 수), 보스마다 가는
 *     사람이 다르면 보스별 명단과 "매주 모든 보스에 M명"(`RosterWarning` — 4라운드), 블록 밖에서 함께 고정되는
 *     보스(이름 — E3), 흡수할 다음 회차(보스 수), 처음 자동으로 잡히는 날짜, 보스 사이 쉬는 간격이 다음 회차부터
 *     사라지는지(E8), 그리고 **해제의 대가**(D3 · E5).
 *
 * ★ 요일·시각은 `describeFixedSlot` 하나가 적는다(배지 · 등록 창과 같은 문장) — 값은 미리보기의 것이다.
 * ★ 다음 자동 생성 날짜는 기준 주차 + 1(흡수했으면 + 2)의 규칙 시각이다(D6 — "다음 주부터" 는 이번 주 블록에서만
 *   맞는 말이었다). 쉬는 간격 문장(E8)도 같은 이유로 "다음 주부터" 대신 그 날짜를 적는다.
 * ★ **다음 주가 겹치는 일정에 막혔으면**(`nextWeekBlocked` — 5라운드 F1) 그 주는 자동으로 잡히지 않는다. 자동 생성이
 *   같은 파티의 겹치는 런에서 409 로 건너뛰기 때문이다(`findRunConflict`). 서버가 자동 생성과 같은 판정으로 미리 본
 *   결과를 주황 면에 적고, 첫 자동 날짜도 + 2 로 바꾼다. 막힌 주는 흡수하지 않은 경우에만 온다(흡수했으면 그 주는 이미 이
 *   규칙의 것이다).
 * ★ 블록 밖 보스는 **이름으로** 나열한다(E3). 2라운드의 "(자정 너머이거나 내가 빠진 보스)" 는 이유를 짐작한 말이라,
 *   내가 가는데 30분 넘게 떨어져 다른 블록으로 그려진 보스에서 틀렸다. 사실("이 블록 밖의 이어진 보스")만 말한다.
 * ★ 해제의 대가를 **고정하기 전에** 말한다(D3). 해제는 **첫 보스가 아직 시작하지 않은 회차**를 치운다 — 이 회차가
 *   시작 전이면 이 일정까지 지워지고, 이미 시작했으면 이 일정은 남고 다음 회차들만 지워진다(E5). 둘을 가르는
 *   것은 미리보기의 회차 첫 시작(`startsAt`)과 지금이다(블록의 시작이 아니다 — 블록이 회차의 뒤 절반일 수 있다).
 * ★ 저장 실패도 같은 갈래다. 거절(4xx — 그사이 바뀜 · 이미 고정)은 부모가 조치 줄에 남기고 이 패널을 접는다
 *   (`fix.onError`) — 같은 내용으로 다시 눌러도 같은 답이며, 문장이 "확인창을 다시 열어 주세요" 다. 그래서 `error` 로는
 *   **실패만** 온다(5xx · 네트워크) — 빨강이고 고정하기 바로 위에 서며, 고정하기를 남긴다(다시 눌러 볼 수 있다).
 *   패널이 접혀 있는 동안 온 실패(같은 블록을 다시 연 창)는 부모가 조치 줄 위에 그린다(4차 N1 · `panelOpen` 머리말).
 * ★ 미리보기는 이 패널 **안**에서만 묻는다 — 패널이 닫히면 관찰자가 사라지고 `previewQueryOptions` 의
 *   gcTime 0 이 답을 버린다. 다시 열면 언제나 새로 묻는다.
 */
function FixConfirm({
  seedRunIds,
  isPending,
  busy,
  error,
  onCancel,
  onRefused,
  onConfirm,
}: {
  /** 이 블록의 런 id — 서버가 회차를 펼칠 시드. */
  readonly seedRunIds: readonly RunId[];
  /** 이 블록의 저장이 진행 중 — 진행 **문구**만 바꾼다(2차 K4). */
  readonly isPending: boolean;
  /** 저장이 진행 중 — 버튼을 막고 미리보기를 다시 묻지 않는다(6차 G1). */
  readonly busy: boolean;
  /**
   * 이 블록의 저장(`fix`) **실패**(5xx · 네트워크)만 — 고정하기 바로 위에 그리고, 그동안 미리보기를 다시 묻지 않는다
   * (아래 `enabled` 7차 H1). 거절(4xx)은 부모가 조치 줄에 남긴다. 미리보기 실패는 이 컴포넌트가 따로 그린다.
   */
  readonly error: Error | null;
  readonly onCancel: () => void;
  /**
   * 미리보기가 **거절**(4xx)됐다 — 서버 문장을 넘긴다. 부모가 패널을 접고 조치 줄에 남기며(5라운드 F3) 이 블록과
   * 묶음 목록을 다시 읽는다(4라운드 D5).
   */
  readonly onRefused: (sentence: string) => void;
  readonly onConfirm: (
    preview: FixedSlotConvertPreview,
    expected: FixedSlotConvertExpected,
  ) => void;
}) {
  const previewQuery = useQuery({
    ...previewQueryOptions(queryKeys.db.runs.fixedSlotPreview(seedRunIds)),
    /*
      ★ **저장 중에는 다시 묻지 않는다**(6차 G1). 저장 중에 `runs.root()` 무효화(`usePostRunSync`) · 재연결로 미리보기가
        다시 돌면, 서버는 이미 커밋해서 409 "이미 고정팟…" 을 주고 `onRefused` 가 패널을 접은 채 거절 문장을 세운다 —
        이어 성공 토스트와 고정 줄이 서고 거절 문장이 그 옆에 남는다. 꺼 두면 무효화도 재연결도 이 쿼리를 다시 돌리지
        않고, 이미 받은 미리보기는 그대로 그려진다.
      ★ **저장이 실패해 있는 동안도** 다시 묻지 않는다(7차 H1). `staleTime: 0` 이라 실패로 pending 이 풀리는 순간 꺼져 있던
        쿼리가 켜지면서 곧바로 다시 조회된다 — ① 네트워크 실패 뒤 그 조회도 실패하면 패널 전체가 "확인하지 못했습니다" 로
        바뀌어 "고정하기" 를 다시 누를 길이 사라지고, ② 서버는 커밋했는데 응답만 잃었으면 409 거절 문장이 고정 줄 옆에 선다.
        실패한 동안은 받아 둔 미리보기로 "고정하기" 를 다시 누르게 둔다. 패널을 다시 열면 `fix.reset()` 과 다시 마운트로
        새로 묻고, 미리보기 실패의 "다시 시도"(`refetch()`)는 꺼져 있어도 동작한다.
    */
    enabled: !busy && error === null,
    // ★ 거절 알림은 요청이 거절된 **그 자리**(queryFn)에서 한 번 — 효과(useEffect)로 오류 상태를 지켜보지 않는다.
    //   `previewQueryOptions` 는 재시도하지 않으므로 요청 한 번에 알림 한 번이다.
    // ★ 답이 오기 전에 패널이 닫혔으면(취소 · 창 닫기 · 블록이 사라짐) 알리지 않는다(5라운드 F3). 부모가 거절 문장을
    //   올리면 사용자가 닫은 창이 "사라진 블록" 화면으로 다시 열린다. `signal` 을 읽으면 TanStack 이 마지막 관찰자가
    //   떠날 때 이 요청을 취소(abort)하므로 `aborted` 가 "패널이 닫혔다" 와 같다.
    queryFn: async ({ signal }) => {
      try {
        return await previewFixedSlotConversion(seedRunIds);
      } catch (cause) {
        if (cause instanceof Error && isRefusal(cause) && !signal.aborted) {
          onRefused(cause.message);
        }
        throw cause;
      }
    },
  });
  const preview = previewQuery.data;
  const startsAtMs = preview === undefined ? null : Date.parse(preview.startsAt);
  // ⚠️ 훅이라 아래 이른 반환들보다 **앞**이다.
  const hasStarted = useSyncExternalStore(
    subscribeToClockTick,
    () => readHasStarted(startsAtMs),
    readServerHasStarted,
  );

  const cancelButton = (
    <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
      취소
    </Button>
  );

  if (previewQuery.isError) {
    const previewError = previewQuery.error;
    // 거절은 부모가 조치 줄에 남기고 이 패널을 접는다(`onRefused`) — 접히기 전 한 번의 렌더에 같은 말을 두 번 그리지 않는다.
    if (isRefusal(previewError)) return null;
    return (
      <div className="flex flex-col gap-2 rounded-md border border-primary bg-background p-pad-md">
        <ErrorState
          title="확인하지 못했습니다"
          description={failureSentence(previewError)}
          onRetry={() => void previewQuery.refetch()}
          className="py-4"
        />
        <div className="flex flex-wrap gap-2">{cancelButton}</div>
      </div>
    );
  }

  if (preview === undefined) {
    return (
      <div className="flex flex-col gap-2 rounded-md border border-primary bg-background p-pad-md">
        <p role="status" className="text-body-sm text-ink-muted">
          확인하는 중…
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled>
            고정하기
          </Button>
          {cancelButton}
        </div>
      </div>
    );
  }

  const slotTime: FixedSlotTime = {
    dayOffset: preview.dayOffset,
    startMinute: preview.startMinute,
  };
  const blocked = preview.nextWeekBlocked;
  /*
    첫 자동 날짜 — 기준 주차 + 1. 그 주를 흡수했거나(흡수한 주 + 1) 겹치는 일정에 막혔으면(막힌 주 + 1 — 5라운드 F1)
    한 주 뒤다. 서버는 흡수했으면 막힘을 보지 않으므로 둘은 함께 오지 않는다.
  */
  const nextAutoDay = occurrenceDay(
    shiftWeekKey(
      preview.absorbed?.weekKey ?? blocked?.weekKey ?? preview.anchorWeekKey,
      1,
    ),
    slotTime,
  );
  const outside = preview.outsideBossDifficultyIds;

  return (
    <div className="flex flex-col gap-2 rounded-md border border-primary bg-background p-pad-md">
      <p className="text-body-sm font-semibold text-ink">
        {describeFixedSlot(slotTime)}에 보스{" "}
        {String(preview.bossDifficultyIds.length)}개 · 참가자{" "}
        {String(preview.participantPersonIds.length)}명으로 고정합니다.
      </p>
      {preview.rostersDiffer ? (
        <RosterWarning
          rosters={preview.rosters}
          participantCount={preview.participantPersonIds.length}
        />
      ) : null}
      {outside.length === 0 ? null : (
        <p className="text-body-sm text-ink">
          이 블록 밖의 이어진 보스 {String(outside.length)}개(
          {outside.map(bossNameOf).join(" · ")})도 같은 일정이라 함께
          고정됩니다.
        </p>
      )}
      {preview.absorbed === null ? null : (
        <p className="text-body-sm text-ink">
          {occurrenceDay(preview.absorbed.weekKey, slotTime)} 일정(보스{" "}
          {String(preview.absorbed.runIds.length)}개)은 이미 잡혀 있어 그대로
          고정에 넣습니다.
        </p>
      )}
      {blocked === null ? (
        <p className="text-body-sm text-ink-muted">
          이번 일정은 그대로 두고, {nextAutoDay}부터 매주 같은 시각에 자동으로
          잡힙니다.
        </p>
      ) : (
        <>
          <p className="text-body-sm text-ink-muted">이번 일정은 그대로 둡니다.</p>
          {/* 주황 면 + 잉크 문장(§4) — 첫 자동 날짜는 이 문장이 말한다(위 줄과 두 번 말하지 않는다). */}
          <p className="flex items-start gap-2 rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2 text-body-sm text-ink">
            <TriangleAlert
              aria-hidden
              size={16}
              className="mt-0.5 shrink-0 text-tertiary"
            />
            <span>
              {occurrenceDay(blocked.weekKey, slotTime)}에는 이미 잡힌 일정이
              있어 그 주는 자동으로 잡지 않습니다. {nextAutoDay}부터 매주
              자동으로 잡힙니다.
            </span>
          </p>
        </>
      )}
      {preview.hasGaps ? (
        <p className="text-body-sm text-ink">
          {nextAutoDay}부터는 보스가 쉬는 시간 없이{" "}
          {formatDayMinute(preview.startMinute)}부터 이어서 잡힙니다.
        </p>
      ) : null}
      <p className="text-body-sm text-ink">
        <strong className="font-semibold">고정 해제</strong>
        {hasStarted === true
          ? "하면 시작 전인 다음 일정들이 지워집니다(이 일정은 남습니다)."
          : "하면 시작 전인 일정은 이 일정까지 함께 지워집니다."}
      </p>
      <ActionFailure action="fix" error={error} />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() => onConfirm(preview, expectedOf(preview))}
          disabled={busy}
        >
          {isPending ? "고정하는 중…" : "고정하기"}
        </Button>
        {cancelButton}
      </div>
    </div>
  );
}

/**
 * 명단.
 *
 * ★ 상태를 **글자로도** 말한다(§4 — 색 단독 금지). 불참은 `failed`(red) 칩을 쓰지 않는다 —
 *   red 는 실패·취소 전용이고, "안 간다고 답했다"는 실패가 아니라 정상적인 답이다.
 *   흐린 글자 + 취소선 없는 표기로 충분히 구분된다.
 */
function Roster({
  participants,
  editOf,
  onEdit,
  disabled,
  className,
}: {
  readonly participants: readonly TimetableParticipant[];
  /** 그 줄의 편집 상태. 묶음 전체로 접은 값이다(`participantAcrossRuns`). */
  readonly editOf: (person: TimetableParticipant) => ParticipantCharacterEdit;
  /** 캐릭터를 눌렀을 때. `null` = 쓰기 자체가 불가능하다(비로그인) — 전부 글자로 그린다. */
  readonly onEdit: ((participantId: string) => void) | null;
  /** 다른 조치가 도는 중. 글자로 바꾸지 않고 **비활성**으로 둔다 — 줄 모양이 흔들리면 안 된다. */
  readonly disabled: boolean;
  readonly className?: string;
}) {
  if (participants.length === 0) {
    return (
      <p className={cn("text-body-sm text-ink-muted", className)}>
        등록된 사람이 없습니다.
      </p>
    );
  }

  return (
    <ul className={cn("flex flex-col gap-1", className)}>
      {participants.map((person) => (
        <li
          key={person.participantId}
          className={cn(
            "flex items-center gap-2 rounded-md px-2 py-1.5",
            // 나를 먼저 찾을 수 있게 — 색과 굵기 두 채널로 말한다.
            person.isMe ? "bg-primary-subtle" : null,
          )}
        >
          {/*
            관리 번호(§1.4). 재부여하지 않으므로 연속이 아닐 수 있고, 카톡에서 `1번` 으로
            부르는 그 번호와 **같은 값**이다.
          */}
          <span className="w-5 shrink-0 text-caption tabular-nums text-ink-muted">
            {person.memberNo}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span
              className={cn(
                "truncate text-body-sm",
                person.isMe ? "font-bold text-primary" : "text-ink",
              )}
            >
              {person.displayName}
              {person.isMe ? <span className="sr-only"> (나)</span> : null}
            </span>
            {/*
              ★ 캐릭터 줄에 **주황 삼각형**을 붙이는 경우는 하나다 — 그 사람의 클리어가
                이 일정에 붙지 않을 때(`clearWontLink`). 이름만 적어 넣은 참가자와
                불참·미정은 그 값이 언제나 `false` 라 여기서 다시 가르지 않는다.
              ⚠️ 이름이 **보이면서** 삼각형이 붙는 상태가 정상이다 — 보이는 이름은 파티
                 기본값으로 떨어진 표시용이고, 비어 있는 것은 참가 기록의 컬럼이다.
              ⚠️ 색 단독으로 말하지 않는다(§4) — `title` 이 문장을 싣는다.
            */}
            <span className="flex min-w-0 items-center gap-1">
              <RosterCharacter
                person={person}
                edit={editOf(person)}
                onEdit={onEdit}
                disabled={disabled}
              />
              {person.clearWontLink ? (
                <span
                  className="flex shrink-0 items-center"
                  title={CLEAR_WONT_LINK_REASON}
                >
                  <TriangleAlert
                    aria-hidden
                    size={12}
                    className="text-tertiary"
                  />
                  {/* 색·아이콘 단독 금지(§4) — 낭독기에는 문장이 간다. */}
                  <span className="sr-only">{CLEAR_WONT_LINK_REASON}</span>
                </span>
              ) : null}
            </span>
          </span>
          {person.status === "going" ? (
            <StatusChip status="done">참가</StatusChip>
          ) : person.status === "maybe" ? (
            <StatusChip status="soon">미정</StatusChip>
          ) : (
            <span className="shrink-0 text-caption text-ink-muted">불참</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * 명단 한 줄의 캐릭터 칸.
 *
 * ★ 바꿀 수 있으면 **글자 자리에 그대로** 버튼이 선다. 칸을 새로 만들지 않아 줄 높이가 같다.
 * ★ 바꿀 수 없으면 왜인지를 짧게 **붙인다**(§4 — 색 단독 금지). 누른 뒤에야 거절당하면 사용자는
 *   고칠 수 있는 줄과 없는 줄을 눌러 봐야 안다. 11~12px 은 라벨 한 토막이라 허용 범위다.
 */
function RosterCharacter({
  person,
  edit,
  onEdit,
  disabled,
}: {
  readonly person: TimetableParticipant;
  readonly edit: ParticipantCharacterEdit;
  readonly onEdit: ((participantId: string) => void) | null;
  readonly disabled: boolean;
}) {
  const name = person.characterName ?? "캐릭터 미지정";

  if (onEdit !== null && (edit === "open" || edit === "release_clear")) {
    return (
      <button
        type="button"
        onClick={() => onEdit(person.participantId)}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-label={`${person.displayName} 데려갈 캐릭터 바꾸기 — 지금 ${name}`}
        className={cn(
          /*
            📱 글자는 12px 이지만 누르는 목표는 24px 이다(`py-1`). 음수 여백이 그 값을 되돌려
               줄 높이는 그대로다 — 버튼이 되었다고 명단이 벌어지면 안 된다.
          */
          "-my-1 flex min-w-0 items-center gap-0.5 rounded-sm py-1 text-caption text-ink-muted",
          "underline decoration-dotted underline-offset-2",
          "transition duration-150 outline-none hover:text-primary",
          "focus-visible:ring-[3px] focus-visible:ring-focus-ring",
          "disabled:cursor-not-allowed disabled:opacity-60",
        )}
      >
        <span className="truncate">{name}</span>
        <ChevronDown aria-hidden size={12} className="shrink-0" />
      </button>
    );
  }

  const reason =
    onEdit === null
      ? null
      : edit === "guest"
        ? "게스트 · 고를 캐릭터 없음"
        : edit === "clear_locked"
          ? "클리어 기록이 있어 변경 불가"
          : edit === "off_record_locked"
            ? "해제된 기록이 있어 본인만 변경 가능"
            : edit === "declined"
              ? "불참"
              : null;
  /* 게스트는 캐릭터 이름이 없는 것이 정상이다 — `캐릭터 미지정` 을 앞에 붙이면 할 일이 있는 것처럼 읽힌다. */
  const text =
    reason === null
      ? name
      : person.characterName === null && edit === "guest"
        ? reason
        : `${name} · ${reason}`;
  return (
    <span
      className="truncate text-caption text-ink-muted"
      title={reason ?? undefined}
    >
      {text}
    </span>
  );
}
