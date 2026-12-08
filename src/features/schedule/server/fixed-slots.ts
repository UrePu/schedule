import "server-only";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 고정팟 — 규칙의 저장 · 자동 생성 · 해제 (2026-12-08)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시: *"고정팟 설정 기능좀 넣어줘"*. 표는 `party_fixed_slots`
 * (마이그레이션 `20261208120000_party_fixed_slots.sql` 머리말이 설계 근거다).
 *
 * 판단(어느 주를 건너뛰고 어느 주를 만드는가 · 경합 · 실패 처리 · 회차)은 환경 중립 모듈
 * `lib/fixed-slot.ts` 가 갖는다. 이 파일은 그 판단부에 **DB 를 꽂는 배선**과, 라우트가 부르는
 * 입구만 둔다:
 *
 *   · `assertFixedSlotRegistrable` — 등록 라우트가 **런을 만들기 전에** 묻는다(구성원인가 · 그 파티의
 *     살아 있는 묶음인가 → 표가 있는가 · 그 묶음에 이미 활성 규칙이 있는가).
 *   · `requireFixedSlotParticipants` — 그다음에 묻는다: 고른 참가자 ∩ 지금 구성원이 비지 않았는가.
 *   · `createFixedSlotForRuns` — 등록 창 "고정팟" 체크: 이번 주 런이 만들어진 **뒤** 규칙을
 *     저장하고 그 런들에 규칙 id 를 찍은 다음, 곧바로 창(이번 주 + 다음 주)을 채운다.
 *   · `previewFixedSlotConversion` · `convertRunsToFixedSlot` — 일정 상세 "매주 고정": **이미 잡힌
 *     회차**를 규칙으로 바꾼다. 화면 블록은 회차의 일부일 수 있어(내가 빠진 보스 · 자정 너머) 서버가 회차를
 *     펼치고(`planConversion`), 확인창은 미리보기를, 저장은 같은 판정을 다시 지난다. 확인은 위 둘과 같은
 *     함수를, 저장 · 찍기 · 흡수 · 창 채우기는 `createFixedSlotForRuns` 를 그대로 지난다.
 *   · `materializeDueFixedSlots` — 매시 크론(`/api/cron/sync`)의 별도 단계.
 *   · `endFixedSlot` — "고정 해제": 규칙을 끝내고 **아직 시작하지 않은 회차**의 런을 치운다.
 *
 * ★ 런은 **언제나 `createPartyRuns` 로만** 만든다(만든 사람 = 규칙의 `owner_user_id`).
 *   검증 · 묶음 확인 · 번호 · 소요 시간 · 참가 캐릭터 복사가 사람이 잡을 때와 한 길이다.
 *   자동 생성 전용 INSERT 를 따로 두면 "고정팟 런만 클리어가 안 붙는" 버그가 반드시 생긴다.
 * ★ 런 제거도 **`removePartyRuns` 하나**다 — 클리어·드랍이 붙은 런은 지우지 않고 취소하는
 *   판정(`applyRunRemoval`)을 다시 구현하지 않는다. 다만 해제와 자동 생성이 같은 런을 동시에
 *   치울 수 있어, 감싸는 `removeRunsInChunks` 가 그 경합을 견딘다.
 * ★ 이 파일이 `schedule-repo` 를 import 하고, 반대 방향은 없다(순환 금지). 화면 payload 의
 *   고정팟 조회는 각 repo 가 자기 자리에서 한다(`loadBundleFixedSlots` · 시간표의 런 조회).
 * ★ **회차는 런에 저장된 값이다**(`party_runs.fixed_occurrence_week_key` — 4라운드). 규칙이 만드는
 *   런은 `createPartyRuns` 가, 등록 창이 고정을 건 첫 주 런은 `createFixedSlotForRuns` 의 연결 UPDATE 가
 *   `fixed_slot_id` 와 **함께** 찍는다(DB 짝 CHECK). 해제 · 치우기 · 사전 치우기는 그 키만 본다 —
 *   시각에서 회차를 계산하는 곳은 이 파일에도 `lib` 에도 없다.
 * ★ 화면 payload(시간표 배지 · `/parties` 줄 · 상세 창)는 회차 키를 **읽지 않는다** — 배지는 규칙이
 *   활성인지만 보면 되고, 경고 줄의 날짜는 규칙에 적힌 주차 키에서 나온다. 그래서 마이그레이션 전에도
 *   그 화면들은 이 컬럼 때문에 깨지지 않는다. 이 컬럼을 읽고 쓰는 곳(여기)은 전부 42703 · PGRST204 를
 *   "고정팟 표가 아직 없다" 와 같이 접는다.
 * ⚠️ **고치지 않고 받아들인 좁은 창 — 찍기 0행 409 와 크론의 동시 생성**(3라운드 E9, 정보 · 수용).
 *    `createFixedSlotForRuns` 는 규칙 행을 INSERT 한 **뒤** 첫 회차 런에 규칙 id 를 찍는다. 저장된 규칙은
 *    그 순간부터 매시 크론(`materializeDueFixedSlots`)의 대상이라, INSERT 와 찍기 사이에 크론이 돌면 다음
 *    회차를 먼저 만들 수 있다(포인터 비교-교체는 한 주를 한 번만 만들게 할 뿐, 누가 만들지는 정하지 않는다).
 *    그 사이 첫 회차 런이 전부 지워지거나 취소돼 찍기가 0행이면 규칙을 지우고 409 "일정이 그사이
 *    바뀌었습니다" 를 돌려주는데, 크론이 이미 만든 다음 회차 런은 **남는다**(FK `on delete set null` 로 규칙
 *    id 만 풀린 한 번짜리 일정). 사용자는 "고정되지 않았다" 를 들었는데 다음 주에 일정이 하나 서는 셈이다.
 *    창은 INSERT ~ 찍기 사이의 왕복 한 번(수십 ms)이고, 크론은 매시 :50 한 번이며, 그 틈에 같은 파티의 누가
 *    그 회차를 통째로 지워야 닿는다. 남은 일정은 시간표에 보이고 구성원이 지울 수 있다. 막으려면 INSERT ·
 *    찍기를 한 트랜잭션(RPC)으로 묶어야 하는데, 그 비용에 비해 닿는 경우가 너무 좁아 그대로 둔다.
 */

import { z } from "zod";

import { ApiError } from "@/features/auth/server/http";
import { isRetiredBoss } from "@/lib/boss-master";
import { resolveBossDuration } from "@/lib/domain/boss-duration-estimate";
import { DEFAULT_RUN_MINUTES, RUN_DURATION_MAX } from "@/lib/domain/run-grouping";
import { getAdminDb, type AdminDb } from "@/lib/supabase/admin-db";
import { DAY_MINUTES } from "@/lib/time/kst-wallclock";
import { getWeekKey } from "@/lib/time/week";
import { isWeekKeyFormat, shiftWeekKey } from "@/lib/time/week-key";
import type {
  BossDifficultyId,
  PartyId,
  PersonId,
  RunId,
  WeekKey,
} from "@/types/domain";

import {
  FIXED_SLOT_DUPLICATE_BOSS_MESSAGE,
  FIXED_SLOT_MAX_BOSSES,
  FIXED_SLOT_MAX_PARTICIPANTS,
  FIXED_SLOT_TOO_MANY_BOSSES_MESSAGE,
  FIXED_SLOT_NO_CHARACTER_REASON,
  FIXED_SLOT_TRANSIENT_REASON,
  FIXED_SLOT_WEEKDAY_LABELS,
  absorbableOccurrenceWeek,
  describeFixedSlotRosters,
  expandFixedSlotOccurrence,
  findAbsorbableOccurrence,
  fixedSlotAnchorOf,
  fixedSlotConversionMatches,
  fixedSlotConversionProblem,
  fixedSlotInstant,
  fixedSlotSkipReasonOf,
  fixedSlotTakenMessage,
  hasFixedSlotGaps,
  intersectFixedSlotParticipants,
  judgeFixedSlotLiveness,
  materializeFixedSlot,
  planFixedSlotConversion,
  resolveFixedSlotCharacter,
  resolveFixedSlotWeek,
  unstartedOccurrenceRunIds,
  type FixedSlotConversionFacts,
  type FixedSlotConversionPlan,
  type FixedSlotConversionRun,
  type FixedSlotConversionSignup,
  type FixedSlotCreateOutcome,
  type FixedSlotLiveness,
  type FixedSlotMaterializeDeps,
  type FixedSlotMaterializeResult,
  type FixedSlotSkipMode,
  type FixedSlotState,
  type FixedSlotTime,
} from "../lib/fixed-slot";
import type {
  FixedSlotConvertPreview,
  FixedSlotConvertRequest,
  FixedSlotEndResponse,
} from "../types";
import {
  createPartyRuns,
  fetchMyRunCharacters,
  findRunConflict,
  loadBundleBossDurations,
  loadMyRunCharacterId,
  loadRunDurationParticipants,
  MAX_BULK_RUN_REMOVAL,
  removePartyRuns,
  requireLiveBundle,
  requirePartyMembership,
} from "./schedule-repo";

// ─────────────────────────────────────────────────────────────────────────────
// 오류 분류 — "표가 아직 없다" 와 그 밖의 실패를 가른다
// ─────────────────────────────────────────────────────────────────────────────

interface QueryError {
  readonly message: string;
  readonly code?: string;
}

interface QueryResult<T> {
  readonly data: T | null;
  readonly error: QueryError | null;
}

/**
 * 마이그레이션 `20261208120000` 이 아직 라이브에 없다.
 * 42P01 = undefined_table · PGRST205 = 스키마 캐시에 없는 표 · 42703 = undefined_column ·
 * PGRST204 = 스키마 캐시에 없는 컬럼(INSERT/UPDATE).
 */
function isMissingFixedSlotSchema(error: QueryError | null): boolean {
  return (
    error !== null &&
    (error.code === "42P01" ||
      error.code === "PGRST205" ||
      error.code === "42703" ||
      error.code === "PGRST204")
  );
}

/** 23505 = unique_violation — 한 묶음에 활성 규칙 하나(`party_fixed_slots_bundle_active_uidx`). */
function isUniqueViolation(error: QueryError | null): boolean {
  return error !== null && error.code === "23505";
}

/** 원문은 서버 로그로만. 응답으로는 우리 문구(500)가 나간다. */
function unwrap<T>(result: QueryResult<T>, context: string): T {
  if (result.error !== null) {
    console.error(`[fixed-slots] ${context}: ${result.error.message}`);
    throw ApiError.internal();
  }
  if (result.data === null) {
    console.error(`[fixed-slots] ${context}: 응답 본문이 비어 있습니다.`);
    throw ApiError.internal();
  }
  return result.data;
}

/**
 * 고정을 거는 입구가 어디인가 — 사람에게 할 말이 갈린다.
 *   · `"register"` — 등록 창의 "고정팟" 체크(런을 만들면서 건다).
 *   · `"convert"` — 일정 상세의 "매주 고정"(이미 잡힌 블록을 바꾼다). 등록 창 문구의 "고정 체크를 끄고" ·
 *     "참여자를 고른 뒤 다시 등록" 은 이 화면에 없는 동작이라 거짓이 된다.
 */
export type FixedSlotOrigin = "register" | "convert";

function fixedSlotsUnavailable(origin: FixedSlotOrigin = "register"): ApiError {
  return ApiError.badRequest(
    origin === "convert"
      ? "고정팟 기능이 아직 준비되지 않았습니다(데이터베이스 업데이트 대기 중). 잠시 뒤 다시 시도해 주세요."
      : "고정팟 기능이 아직 준비되지 않았습니다(데이터베이스 업데이트 대기 중). 고정 체크를 끄고 이번 주만 등록해 주세요.",
  );
}

/**
 * 고정할 회차가 그사이 바뀌었다 — 409. 취소 · 시각 지움 · 묶음이 갈림 · 시드가 한 덩어리로 이어지지 않음(화면
 * 블록은 언제나 한 덩어리 안에 들므로 그사이 누가 옮겼다 — `expandFixedSlotOccurrence`) · 저장 때 다시 펼친 회차나
 * 그 값(요일·시각 · 기준 주차 · 참가자 · 흡수)이 확인창과 다름(E4 · 4라운드 D6) · 찍을 런이 남지 않음.
 *
 * ★ **구성원 확인 뒤에서만** 던진다. 앞에서 던지면 비구성원이 런 id 로 "있다/없다" 를 가른다
 *   (`planConversion` 의 ★ 순서).
 * ★ 할 일은 "확인창을 다시 열기" 다 — 다시 열면 미리보기가 지금의 회차를 새로 펼쳐 보여 준다. 등록 경로의
 *   찍기(`createFixedSlotForRuns`)도 이 문장을 쓰지만, 방금 만든 런이 0행이 되는 경우라 사실상 닿지 않는다.
 */
function runsChangedMeanwhile(): ApiError {
  return new ApiError(
    "bad_request",
    "일정이 그사이 바뀌었습니다. 확인창을 다시 열어 주세요.",
    409,
  );
}

/**
 * 고정할 런을 찾을 수 없거나 그 파티의 구성원이 아니다 — **같은 404**. 없는 런 · 남의 파티 런 ·
 * 여러 파티가 섞인 요청을 가르지 않는다(존재 여부를 알리지 않는다 — 해제의 `fixedSlotNotFound` 와
 * 같은 접기, 비공개 파티에서 다른 런 조치가 주는 것과 같은 404).
 */
function conversionNotVisible(): ApiError {
  return new ApiError(
    "bad_request",
    "일정을 찾을 수 없거나 고정할 권한이 없습니다. 창을 닫았다가 다시 열어 주세요.",
    404,
  );
}

/** 없는 규칙과 남의 파티 규칙을 가르지 않는다 — 존재 여부도 알리지 않는다(파티와 같은 404). */
function fixedSlotNotFound(): ApiError {
  return new ApiError(
    "bad_request",
    "고정팟을 찾을 수 없거나 해제할 권한이 없습니다.",
    404,
  );
}

/** 그 묶음에 이미 활성 규칙이 있다 — 409. 문장은 `fixedSlotTakenMessage` 하나다. */
function fixedSlotTaken(
  existing: { readonly day_offset: number; readonly start_minute: number } | null,
): ApiError {
  return new ApiError(
    "bad_request",
    fixedSlotTakenMessage(
      existing === null
        ? null
        : { dayOffset: existing.day_offset, startMinute: existing.start_minute },
    ),
    409,
  );
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

// ─────────────────────────────────────────────────────────────────────────────
// 규칙 행
// ─────────────────────────────────────────────────────────────────────────────

/** ★ 선택 문자열은 리터럴이어야 한다 — 이어 붙이면 PostgREST 타입 추론이 죽는다. */
const SLOT_COLUMNS =
  "id,party_id,bundle_id,owner_user_id,character_id,day_offset,start_minute,boss_difficulty_ids,participant_person_ids,last_materialized_week_key,ended_at,last_skipped_week_key" as const;

interface SlotRow {
  readonly id: string;
  readonly party_id: string;
  readonly bundle_id: string;
  readonly owner_user_id: string;
  readonly character_id: string | null;
  readonly day_offset: number;
  readonly start_minute: number;
  readonly boss_difficulty_ids: readonly string[];
  readonly participant_person_ids: readonly string[];
  readonly last_materialized_week_key: string;
  readonly ended_at: string | null;
  readonly last_skipped_week_key: string | null;
}

/** 판단부가 보는 규칙 + 배선이 쓰는 나머지. */
interface FixedSlotRecord extends FixedSlotState {
  readonly partyId: PartyId;
  readonly bundleId: string;
  readonly ownerUserId: string;
  /** 등록 때 데려간 캐릭터 — **폴백**이다(주마다 다시 정한다, `resolveOwnerCharacter`). */
  readonly characterId: string | null;
  readonly bossDifficultyIds: readonly BossDifficultyId[];
  readonly participantPersonIds: readonly PersonId[];
}

function toRecord(row: SlotRow): FixedSlotRecord {
  return {
    id: row.id,
    partyId: row.party_id,
    bundleId: row.bundle_id,
    ownerUserId: row.owner_user_id,
    characterId: row.character_id,
    dayOffset: row.day_offset,
    startMinute: row.start_minute,
    bossDifficultyIds: row.boss_difficulty_ids,
    participantPersonIds: row.participant_person_ids,
    lastMaterializedWeekKey: row.last_materialized_week_key,
    endedAt: row.ended_at,
    lastSkippedWeekKey: row.last_skipped_week_key,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 런 치우기 — 해제와 자동 생성이 겹쳐도 견딘다
// ─────────────────────────────────────────────────────────────────────────────

/** 넘겨받은 id 중 **아직 있고 취소되지 않은** 것만, 넘겨받은 순서 그대로. */
async function stillRemovable(
  db: AdminDb,
  runIds: readonly RunId[],
): Promise<RunId[]> {
  if (runIds.length === 0) return [];
  const rows = unwrap(
    await db
      .from("party_runs")
      .select("id,status,cancelled_at")
      .in("id", [...runIds]),
    "고정팟 런 재확인",
  );
  const live = new Set(
    rows
      .filter((row) => row.cancelled_at === null && row.status !== "cancelled")
      .map((row) => row.id),
  );
  return runIds.filter((id) => live.has(id));
}

/**
 * `MAX_BULK_RUN_REMOVAL`(30) 단위로 나눠 치운다. 한 규칙의 런은 언제나 같은 파티라
 * `removePartyRuns` 의 "같은 파티" 조건을 어기지 않는다.
 *
 * ★ **경합을 견딘다**(교차 검증 D2). 해제(`endFixedSlot`)와 자동 생성의 치우기(`discardOccurrence`)가
 *   같은 런을 동시에 치울 수 있고, `removePartyRuns` 는 이미 사라진 id 에서 404 를 던지며 **나머지를
 *   처리하지 않는다**(앞의 것은 이미 처리됐다). 그래서:
 *     ① 청크마다 **아직 있는 id 만 다시 골라** 넘긴다;
 *     ② 그래도 404 면 다시 골라 이어 간다 — **다시 고른 목록이 줄었을 때만**(누군가 치웠다 = 경합).
 *        줄지 않았으면 경합이 아닌 404(파티 보관 등)라 그대로 던진다.
 *   목록은 시도마다 줄어야만 계속하므로 끝은 청크 길이 안에 온다.
 * ⚠️ 경합 중 다른 호출이 치운 런은 이쪽 건수에 들어가지 않는다(그쪽이 센다). 404 직전에 이쪽이
 *    처리한 건도 그 호출의 결과가 버려져 세지 못한다 — 건수는 안내용이라 수용한다.
 */
async function removeRunsInChunks(
  db: AdminDb,
  userId: string,
  runIds: readonly RunId[],
): Promise<{
  readonly deletedCount: number;
  readonly cancelledCount: number;
  readonly weekKeys: readonly WeekKey[];
}> {
  let deletedCount = 0;
  let cancelledCount = 0;
  const weekKeys = new Set<WeekKey>();
  for (let start = 0; start < runIds.length; start += MAX_BULK_RUN_REMOVAL) {
    let pending = await stillRemovable(
      db,
      runIds.slice(start, start + MAX_BULK_RUN_REMOVAL),
    );
    while (pending.length > 0) {
      try {
        const removed = await removePartyRuns(userId, pending);
        deletedCount += removed.deletedCount;
        cancelledCount += removed.cancelledCount;
        for (const weekKey of removed.weekKeys) weekKeys.add(weekKey);
        break;
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
        const remaining = await stillRemovable(db, pending);
        if (remaining.length >= pending.length) throw error;
        pending = remaining;
      }
    }
  }
  return { deletedCount, cancelledCount, weekKeys: [...weekKeys] };
}

/**
 * 그 규칙 · **그 회차 키**의 아직 취소되지 않은 런을 **다시 조회해** 치운다. 치운 수를 돌려준다.
 *
 * ★ 고르는 조건은 `fixed_slot_id = 규칙 AND fixed_occurrence_week_key = 그 주` **하나**다 — 시각
 *   범위를 보지 않는다(4라운드 R1). 예전에는 회차 시각 ±3.5일 범위로 골랐고, 사람이 같은 주 안에서
 *   5일 옮겨 둔 **앞 회차의 블록**이 다음 회차 범위에 들어가 다음 회차 생성이 실패할 때 함께 지워졌다.
 *   키는 런을 만들 때 찍히고 옮겨도 바뀌지 않으므로, 그 회차의 런만 정확히 걸린다.
 * ★ 넘겨받은 id 를 믿지 않는다(교차 검증 D2). 보스 4개를 만드는 도중에 해제가 끼어들면 해제는
 *   그때까지의 런만 보고, 생성이 끝난 뒤 이쪽은 **회차 전체**를 다시 봐야 남은 것을 찾는다.
 *   생성이 중간에 실패한 반쪽 묶음(D3)과, 그 치우기마저 실패해 남은 잔해(R3 — 다음 시도의 사전
 *   치우기)도 같은 길로 치운다.
 * ★ 제거는 **만든 사람 이름**으로 한다(그 사람이 만든 런이다). 만들기 도중에 그 사람이 파티를
 *   떠났으면 403 이 나고 치우지 못한다 — 판단부는 로그만 남긴다(`quietly`; 사전 치우기라면 그 시간은
 *   만들지 않는다). 남은 런은 구성원이 지울 수 있다. 규칙은 끝나지 않는다(3라운드 N2).
 * ★ 컬럼이 없다(42703 — 마이그레이션 전) → 0. 그 컬럼이 없으면 그 키를 가진 런도 있을 수 없다.
 */
async function discardOccurrenceRuns(
  db: AdminDb,
  slot: FixedSlotRecord,
  weekKey: WeekKey,
): Promise<number> {
  const result = await db
    .from("party_runs")
    .select("id,status,cancelled_at")
    .eq("fixed_slot_id", slot.id)
    .eq("fixed_occurrence_week_key", weekKey);
  if (isMissingFixedSlotSchema(result.error)) return 0;
  const runIds = unwrap(result, "고정팟 회차 런 조회")
    .filter((row) => row.cancelled_at === null && row.status !== "cancelled")
    .map((row) => row.id);
  if (runIds.length === 0) return 0;
  const removed = await removeRunsInChunks(db, slot.ownerUserId, runIds);
  return removed.deletedCount + removed.cancelledCount;
}

// ─────────────────────────────────────────────────────────────────────────────
// 살아 있는가 — 규칙 여럿 몫을 한 번에
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 규칙들의 생존 판정(`judgeFixedSlotLiveness`)에 드는 사실을 **한 번에** 모은다 — 파티 보관 ·
 * 묶음 보관 둘뿐이다(남은 보스는 코드 상수라 조회가 없다).
 *
 * ★ 쿼리 수: 파티 1 + 묶음 1 = **2번**, 규칙 수와 무관하다. 규칙마다 물으면 활성 규칙 × 2 번이
 *   매시 나간다.
 * ★ **구성원은 읽지 않는다**(3라운드 N2·N3). 만든 사람 이탈 · 구성원 전원 이탈은 규칙을 끝내는
 *   사유가 아니라 그 주의 건너뛰기라, 만들 때 그 파티 하나만 읽는다(`loadCurrentMemberIds`). 예전에는
 *   여러 파티의 구성원을 한 번에 읽었고, PostgREST 행 상한(1,000)에 잘린 행이 "떠난 사람" 으로 보여
 *   멀쩡한 규칙이 끝날 수 있었다 — 조회가 없으니 그 길도 없다.
 * ★ 행이 없는 파티·묶음은 보관된 것과 같다(지워졌으면 cascade 로 규칙도 이미 없다).
 * ⚠️ `.in()` 의 id 는 많아야 활성 규칙 상한(`MAX_SWEEP_SLOTS` = 200)개라 행 상한 아래다.
 */
async function loadLiveness(
  db: AdminDb,
  slots: readonly FixedSlotRecord[],
): Promise<ReadonlyMap<string, FixedSlotLiveness>> {
  const byId = new Map<string, FixedSlotLiveness>();
  if (slots.length === 0) return byId;
  const partyIds = unique(slots.map((slot) => slot.partyId));
  const bundleIds = unique(slots.map((slot) => slot.bundleId));

  const [parties, bundles] = await Promise.all([
    (async () =>
      unwrap(
        await db.from("parties").select("id,archived_at").in("id", partyIds),
        "고정팟 파티 확인",
      ))(),
    (async () =>
      unwrap(
        await db
          .from("party_bundles")
          .select("id,archived_at")
          .in("id", bundleIds),
        "고정팟 묶음 확인",
      ))(),
  ]);

  const aliveParties = new Set(
    parties.filter((row) => row.archived_at === null).map((row) => row.id),
  );
  const aliveBundles = new Set(
    bundles.filter((row) => row.archived_at === null).map((row) => row.id),
  );

  for (const slot of slots) {
    byId.set(
      slot.id,
      judgeFixedSlotLiveness(
        slot,
        {
          partyAlive: aliveParties.has(slot.partyId),
          bundleAlive: aliveBundles.has(slot.bundleId),
        },
        isRetiredBoss,
      ),
    );
  }
  return byId;
}

// ─────────────────────────────────────────────────────────────────────────────
// 한 주치 만들기
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 그 주에 **만든 사람이 데려갈 캐릭터** — 등록 창과 같은 규칙으로 **주마다 다시** 정한다(교차 검증 D5).
 *
 * 재료는 등록 창 · 봇 `!보스` 와 같은 두 함수다: `fetchMyRunCharacters`(추적 중인 후보, 본캐가 맨 앞)
 * + `loadMyRunCharacterId`(묶음 지정 → 파티 기본값 → 본캐). 고르는 판정은 `resolveFixedSlotCharacter`
 * → `pickRunCharacterId`(등록 창과 같은 함수). 폴백 순서는 그 함수 머리말이 소유한다:
 *   ① 묶음 지정 → 파티 기본값 → 본캐 ② (셋 다 비었을 때만) 등록 때 데려간 캐릭터
 *   ③ 고른 값이 추적 목록에 없으면 추적 목록 첫 캐릭터 ④ 추적 목록이 비면 없음(그 주 건너뜀).
 *
 * ★ **재료를 읽지 못하면 던진다**(3라운드 N4). 예전에는 실패를 "없음" 으로 접어 저장된 캐릭터나
 *   본캐로 조용히 잡았다 — 묶음에 부캐를 지정해 둔 사람에게는 틀린 캐릭터의 일정이 생기고, 그 주는
 *   다시 시도되지도 않았다. 지금은 `createWeekRuns` 가 **일시 실패**로 받아 포인터를 되돌린다.
 * ★ 던지는 오류는 `ApiError` 가 아닌 평범한 `Error` 로 감싼다 — 4xx `ApiError` 를 그대로 올리면
 *   `createWeekRuns` 가 영구 실패(그 주 건너뜀)로 분류한다. 조회 실패는 사용자의 사정이 아니다.
 */
async function resolveOwnerCharacter(
  /** 저장된 규칙 — 또는 저장하기 전의 미리보기가 같은 값으로 만든 것(`findNextWeekBlock`). */
  slot: Pick<
    FixedSlotRecord,
    "ownerUserId" | "partyId" | "bundleId" | "characterId"
  >,
): Promise<string | null> {
  const lookup = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      throw new Error(
        `${label}을(를) 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  const [trackedCharacterIds, preferredCharacterId] = await Promise.all([
    lookup("추적 캐릭터 목록", async () =>
      (await fetchMyRunCharacters(slot.ownerUserId)).map(
        (character) => character.characterId,
      ),
    ),
    lookup("묶음·파티 지정 캐릭터", () =>
      loadMyRunCharacterId(slot.ownerUserId, {
        partyId: slot.partyId,
        bundleId: slot.bundleId,
      }),
    ),
  ]);
  return resolveFixedSlotCharacter({
    trackedCharacterIds,
    preferredCharacterId,
    storedCharacterId: slot.characterId,
  });
}

/**
 * 그 파티의 **지금 구성원**(사람 id) — 떠나지 않은 참가자 행 그대로.
 *
 * ★ `fetchPartyMembers` 를 쓰지 않는다. 그 함수는 열람 검사(`assertPartyVisible`)를 함께 해서, 만든
 *   사람이 **비공개 파티를 떠난 주**에는 404 를 던진다 — 그러면 "만든 사람이 떠났다" 는 사실 대신
 *   "파티를 찾을 수 없다" 가 기록된다(3라운드 N2). 이 조회는 service_role 내부 판정용이고 결과가
 *   밖으로 나가지 않는다.
 * ★ 행 상한(1,000)에 닿지 않는다 — 한 파티의 살아 있는 참가자 행은 사람 구성원(많아야 24)과 게스트
 *   (구성원 편집 한 번에 새로 24까지 — `members` 라우트)를 합쳐 수십 행 규모다. "24명" 이 아니다.
 */
async function loadCurrentMemberIds(
  db: AdminDb,
  partyId: PartyId,
): Promise<ReadonlySet<string>> {
  const rows = unwrap(
    await db
      .from("party_participants")
      .select("user_id,guest_id")
      .eq("party_id", partyId)
      .is("left_at", null),
    "고정팟 구성원 확인",
  );
  const ids = new Set<string>();
  for (const row of rows) {
    const personId = row.user_id ?? row.guest_id;
    if (personId !== null) ids.add(personId);
  }
  return ids;
}

/**
 * 한 주치 만들기. **던지지 않고** 결과로 접는다(`FixedSlotCreateOutcome`).
 *
 * ★ 참가자(저장된 사람 ∩ 지금 구성원)와 보스(끝난 시즌 보스 제외)는 순수 함수
 *   `resolveFixedSlotWeek` 가 정한다. 보스가 다 빠지면 `end`(규칙 종료), 만든 사람이 없거나
 *   교집합이 비면 `skipped`(**그 주만** 건너뛴다 — 3라운드 N2, 다시 들어오면 이어진다).
 * ★ 입장 인원 = 그 교집합의 수. 사람이 빠진 주에 6인 몫으로 나누면 수익이 줄어 보인다.
 * ★ 소요 시간은 보내지 않는다 — 서버가 묶음에 저장된 값(첫 주에 고친 값이 거기 남는다)으로 접는다.
 * ★ 만드는 런에는 규칙 id 와 **회차 키(= 그 주)** 를 함께 찍는다(`createPartyRuns` 의
 *   `fixedSlotId` · `fixedOccurrenceWeekKey` — 둘은 타입으로 함께만 온다). 해제와 치우기가 그 키만 본다.
 * ★ 실패의 갈래(D3): `createPartyRuns` 의 4xx(`ApiError` · status < 500)는 **영구**(`skipped` — 그
 *   주만 건너뛴다)이고, 기록 문장은 고정팟 전용으로 옮긴다(`fixedSlotSkipReasonOf` — 3라운드 N6:
 *   수동 등록 문구의 "옮겨 주세요" · "다시 시도" 는 여기서는 이뤄지지 않을 약속이다). 그 4xx 는 전부
 *   첫 INSERT 보다 **앞에서** 던져지므로 영구 실패의 주에는 치울 런이 없다(판단부도 치우지 않는다 —
 *   4라운드 R1). 그 밖은 **일시**(`transient` — 포인터를 되돌려 다음 시간에 다시). 캐릭터 재료 조회
 *   실패도 일시다(N4). 일시 실패의 반쪽 묶음은 판단부가 `discardOccurrence`(회차 키)로 치운다 —
 *   `createPartyRuns` 는 보스마다 따로 INSERT 하므로 중간에 실패하면 앞 보스들이 남아 있다.
 * ⚠️ 결정적인 5xx(같은 입력이면 매번 나는 서버 오류)도 일시로 분류돼 **그 회차가 지날 때까지 매시
 *    다시 시도한다**(3라운드 N8 — 수용). 회차가 지나면 계획이 그 주를 `skip_past` 로 넘기므로 주가
 *    통째로 사라지지는 않고, 다음 회차부터 정상으로 돈다. 비용은 매시 왕복 몇 번이다.
 */
async function createWeekRuns(
  db: AdminDb,
  slot: FixedSlotRecord,
  weekKey: WeekKey,
  scheduledAt: Date,
): Promise<FixedSlotCreateOutcome> {
  try {
    const week = resolveFixedSlotWeek(
      slot,
      await loadCurrentMemberIds(db, slot.partyId),
      isRetiredBoss,
    );
    if (week.kind === "end") return week;
    if (week.kind === "skip") return { kind: "skipped", reason: week.reason };
    const { bossDifficultyIds, participantPersonIds } = week;

    const characterId = await resolveOwnerCharacter(slot);
    if (characterId === null) {
      return { kind: "skipped", reason: FIXED_SLOT_NO_CHARACTER_REASON };
    }

    const runs = await createPartyRuns(slot.ownerUserId, {
      partyId: slot.partyId,
      bundleId: slot.bundleId,
      bossDifficultyIds,
      scheduledAt,
      durationMinutes: DEFAULT_RUN_MINUTES,
      entryPartySize: participantPersonIds.length,
      participantPersonIds,
      characterId,
      note: null,
      fixedSlotId: slot.id,
      fixedOccurrenceWeekKey: weekKey,
    });
    // 빈 배열은 봇의 `isAbandoned` 경로에서만 나온다(여기서는 넘기지 않는다) — 닿지 않는 방어다.
    if (runs.length === 0) {
      return {
        kind: "skipped",
        reason: "일정 등록이 빈 결과로 끝났습니다. 필요하면 빈 칸에서 직접 잡아 주세요.",
      };
    }
    return { kind: "created", runIds: runs.map((run) => run.runId) };
  } catch (error) {
    // ApiError 4xx 는 영구다. 문장은 고정팟 전용으로 옮긴다(409 겹침 · 400 추적 해제 등 — N6).
    if (error instanceof ApiError && error.status < 500) {
      return {
        kind: "skipped",
        reason: fixedSlotSkipReasonOf(error.status, error.message),
      };
    }
    console.warn(
      `[fixed-slots] ${slot.id} ${weekKey} 생성 실패(일시 — 다음 시간에 다시 시도):`,
      error instanceof Error ? `${error.name}: ${error.message}` : error,
    );
    return { kind: "transient", reason: FIXED_SLOT_TRANSIENT_REASON };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 판단부에 꽂는 DB 배선
// ─────────────────────────────────────────────────────────────────────────────

/** 건너뜀 기록의 비교-교체가 다른 호출에 연달아 졌을 때 다시 읽는 횟수. */
const RECORD_SKIP_ATTEMPTS = 3;

/**
 * 그 주를 만들지 못했다고 적는다 — **읽은 기록을 조건으로 건 비교-교체**(3라운드 N7).
 *
 *   ① 지금 기록과 포인터를 읽는다.
 *   ② 기록이 **더 뒤 회차**를 가리키면 적지 않는다 — 그 경고가 더 새 소식이다(기록 칸은 하나다, N9).
 *   ③ `"retry"` 인데 포인터가 이미 그 주에 와 있으면 적지 않는다 — 되돌린 뒤 다른 호출이 그 주를 다시
 *      점유했다. 그쪽의 결과(성공이면 지우기, 실패면 그쪽의 기록)가 말한다.
 *   ④ ①에서 읽은 기록 값이 그대로일 때만 바꾼다(`"retry"` 면 포인터 < 그 주도 조건에 건다). 0행이면
 *      그 사이 누가 바꿨으니 ①부터 다시 — 최대 `RECORD_SKIP_ATTEMPTS` 번.
 *
 * ★ 같은 주의 기록은 덮는다 — 같은 회차의 더 늦은 판단이다("다시 시도 중" → 다음 시간의 영구 실패).
 * ★ 기록 칸이 바뀌는 길은 이것과 `clearSkip` 둘뿐이고, 둘 다 비교-교체다.
 */
async function recordSkipRow(
  db: AdminDb,
  slotId: string,
  weekKey: WeekKey,
  reason: string,
  mode: FixedSlotSkipMode,
): Promise<void> {
  for (let attempt = 0; attempt < RECORD_SKIP_ATTEMPTS; attempt += 1) {
    const current = unwrap(
      await db
        .from("party_fixed_slots")
        .select("last_skipped_week_key,last_materialized_week_key")
        .eq("id", slotId)
        .limit(1),
      "고정팟 건너뜀 기록 읽기",
    )[0];
    if (current === undefined) return; // 규칙째 지워졌다.
    const recorded = current.last_skipped_week_key;
    if (recorded !== null && recorded > weekKey) return;
    if (mode === "retry" && current.last_materialized_week_key >= weekKey) {
      return;
    }

    let update = db
      .from("party_fixed_slots")
      .update({ last_skipped_week_key: weekKey, last_skip_reason: reason })
      .eq("id", slotId);
    update =
      recorded === null
        ? update.is("last_skipped_week_key", null)
        : update.eq("last_skipped_week_key", recorded);
    if (mode === "retry") {
      update = update.lt("last_materialized_week_key", weekKey);
    }
    const rows = unwrap(await update.select("id"), "고정팟 건너뜀 기록");
    if (rows.length === 1) return;
  }
  throw new Error("건너뜀 기록이 다른 호출과 계속 겹쳐 적지 못했습니다.");
}

/**
 * @param precomputed 크론 쓸기가 **한 번에** 모아 둔 생존 판정(`loadLiveness`). 없는 규칙(등록 직후)은
 *   그 자리에서 그 규칙 하나 몫을 묻는다.
 */
function serverDeps(
  db: AdminDb,
  precomputed: ReadonlyMap<string, FixedSlotLiveness> | null,
): FixedSlotMaterializeDeps<FixedSlotRecord> {
  return {
    async checkLiveness(slot): Promise<FixedSlotLiveness> {
      const known = precomputed?.get(slot.id);
      if (known !== undefined) return known;
      const loaded = (await loadLiveness(db, [slot])).get(slot.id);
      if (loaded === undefined) throw new Error("생존 판정이 비었습니다.");
      return loaded;
    },

    /*
      ★ 규칙만 끝낸다 — **이미 만들어 둔 다음 주 런은 남긴다.** 실제로 잡힌 일정이고 구성원이
        일정 상세에서 지울 수 있다. 시작 전 회차를 치우는 것은 사람이 누른 "고정 해제" 하나뿐이다.
    */
    async endSlot(slot): Promise<void> {
      unwrap(
        await db
          .from("party_fixed_slots")
          .update({ ended_at: new Date().toISOString() })
          .eq("id", slot.id)
          .is("ended_at", null)
          .select("id"),
        "고정팟 종료",
      );
    },

    /*
      ★ 비교-교체. 포인터가 `from` 이고 규칙이 살아 있을 때만 옮긴다. 같은 주를 두 호출이
        동시에 노려도 UPDATE 가 행 잠금으로 줄을 세우고, 뒤의 것은 조건(`= from`)이 이미 거짓이라
        0행이다 — 그래서 **점유한 쪽만** 만든다. 일시 실패의 되돌리기도 이 함수다(`from` = 점유한 주).
    */
    async claimWeek(slot, from, to): Promise<boolean> {
      const rows = unwrap(
        await db
          .from("party_fixed_slots")
          .update({ last_materialized_week_key: to })
          .eq("id", slot.id)
          .eq("last_materialized_week_key", from)
          .is("ended_at", null)
          .select("id"),
        "고정팟 주차 점유",
      );
      return rows.length === 1;
    },

    createWeek: (slot, weekKey, scheduledAt) =>
      createWeekRuns(db, slot, weekKey, scheduledAt),

    async isEnded(slot): Promise<boolean> {
      const rows = unwrap(
        await db
          .from("party_fixed_slots")
          .select("ended_at")
          .eq("id", slot.id)
          .limit(1),
        "고정팟 상태 확인",
      );
      const row = rows[0];
      // 행이 사라졌다 = 파티째 지워졌다. 끝난 것과 같다.
      return row === undefined || row.ended_at !== null;
    },

    discardOccurrence: (slot, weekKey) =>
      discardOccurrenceRuns(db, slot, weekKey),

    recordSkip: (slot, weekKey, reason, mode) =>
      recordSkipRow(db, slot.id, weekKey, reason, mode),

    /*
      기록이 **아직 그 주를 가리킬 때만** 지운다(비교-교체). 판단부가 읽은 뒤 다른 호출이 더 새
      기록을 적었으면 0행이고, 그 기록은 남는다.
    */
    async clearSkip(slot, weekKey): Promise<void> {
      unwrap(
        await db
          .from("party_fixed_slots")
          .update({ last_skipped_week_key: null, last_skip_reason: null })
          .eq("id", slot.id)
          .eq("last_skipped_week_key", weekKey)
          .select("id"),
        "고정팟 건너뜀 기록 지우기",
      );
    },

    log(level, message): void {
      if (level === "warn") console.warn(message);
      else console.info(message);
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 입구 ① — 등록 창의 "고정팟" 체크
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 이 묶음을 고정할 수 있는가 — 등록 라우트가 **런을 만들기 전에** 묻는다.
 *
 * 순서가 곧 규칙이다(3라운드 N10):
 *   ① 그 파티의 구성원인가 — 아니면 `createPartyRuns` 와 **같은** 403(`requirePartyMembership`).
 *   ② 그 묶음이 그 파티의 살아 있는 묶음인가 — 아니면 `createPartyRuns` 와 **같은** 400
 *      (`requireLiveBundle`).
 *   ③ 표가 있는가 · ④ 그 묶음에 활성 규칙이 이미 있는가.
 * ★ ①②가 ③④보다 **먼저**다. 예전에는 ④를 먼저 물어, 구성원이 아닌 사람도 아무 묶음 id 로 그 묶음의
 *   고정 여부와 시각(409 문장)을 알아낼 수 있었다. 지금은 남의 파티·남의 묶음이면 고정 체크가 없는
 *   요청과 같은 응답이 나간다.
 * ★ 표가 없다(마이그레이션 전) → 400. 묻지 않으면 이번 주 런은 만들어지고 규칙 저장만 실패해
 *   "등록 실패" 라는 말과 함께 한 번짜리 일정이 남는다.
 * ★ 그 묶음에 **활성 규칙이 이미 있다** → 409(교차 검증 D4). 한 묶음에 규칙이 둘이면 같은 주에 두
 *   벌이 잡히고, 상세 창은 한쪽만 보여 줘서 하나를 풀어도 다른 하나가 계속 잡는다. 문장에 기존
 *   규칙의 시각과 "먼저 고정 해제" 를 넣는다 — 무엇을 하면 되는지가 그 두 가지다.
 * ⚠️ 이 확인과 저장 사이로 두 요청이 겹치면 둘 다 통과할 수 있다. 그때는 부분 유일 인덱스가 뒤의
 *    저장을 23505 로 막고, `createFixedSlotForRuns` 가 같은 문장으로 옮긴다(런은 한 번짜리로 남는다).
 */
export async function assertFixedSlotRegistrable(
  userId: string,
  partyId: PartyId,
  bundleId: string,
  origin: FixedSlotOrigin = "register",
): Promise<void> {
  const db = getAdminDb();
  await requirePartyMembership(db, userId, partyId);
  await requireLiveBundle(db, partyId, bundleId);
  const result = await db
    .from("party_fixed_slots")
    .select("id,day_offset,start_minute")
    .eq("bundle_id", bundleId)
    .is("ended_at", null)
    .limit(1);
  if (isMissingFixedSlotSchema(result.error)) throw fixedSlotsUnavailable(origin);
  const existing = unwrap(result, "고정팟 표 확인")[0];
  if (existing !== undefined) throw fixedSlotTaken(existing);
}

/**
 * 고정팟 참가자가 비었다. 등록은 빈 목록과 "구성원이 아닌 사람만" 을 가른다(사람이 고칠 것이 다르다).
 * 전환은 고를 사람이 없다 — 이 블록의 참가자에서 나왔으므로 한 문장이다.
 */
function noFixedParticipants(
  requested: readonly string[],
  origin: FixedSlotOrigin,
): ApiError {
  if (origin === "convert") {
    return ApiError.badRequest(
      "이 일정에 참가 중인 파티 구성원이 없어 고정할 수 없습니다.",
    );
  }
  return ApiError.badRequest(
    requested.length === 0
      ? "고정팟은 함께 갈 사람을 한 명 이상 골라야 잡을 수 있습니다. 참여자를 고른 뒤 다시 등록해 주세요."
      : "고른 참여자가 지금 이 파티의 구성원이 아닙니다. 구성원 중에서 한 명 이상 골라 다시 등록해 주세요.",
  );
}

/**
 * 고정팟 참가자가 규칙 상한(`FIXED_SLOT_MAX_PARTICIPANTS` — DB CHECK)을 넘는다(교차 검증 D8). 그대로
 * 저장하면 23514 가 500 으로 나갔다. 할 일이 입구마다 다르다 — 등록은 고른 사람을 줄이고, 전환은 그
 * 회차에서 빠질 사람을 정리한다.
 */
function tooManyFixedParticipants(origin: FixedSlotOrigin): ApiError {
  const limit = String(FIXED_SLOT_MAX_PARTICIPANTS);
  return ApiError.badRequest(
    origin === "convert"
      ? `참가자가 ${limit}명을 넘는 일정은 고정할 수 없습니다. 이 일정의 참가자를 ${limit}명 이하로 줄인 뒤 다시 걸어 주세요.`
      : `고정팟 참가자는 ${limit}명까지입니다. 참여자를 줄여 다시 등록해 주세요.`,
  );
}

/**
 * 넘겨받은 사람 ∩ 지금 구성원(넘겨받은 순서 · 중복은 접는다 — `intersectFixedSlotParticipants`). 비면
 * 400, 상한을 넘어도 400(D8 — **저장 전에** 막는다). 등록은 고른 사람을, 전환은 그 회차의 `going`
 * 합집합을 넘긴다. 전환의 미리보기도 이 함수로 센다 — 확인창의 "참가자 M명" 과 저장되는 사람이 같은 판정이다.
 */
async function fixedParticipantsOf(
  db: AdminDb,
  partyId: PartyId,
  requested: readonly PersonId[],
  origin: FixedSlotOrigin = "register",
): Promise<readonly PersonId[]> {
  const members = await loadCurrentMemberIds(db, partyId);
  const kept = intersectFixedSlotParticipants(requested, members);
  if (kept.length === 0) throw noFixedParticipants(requested, origin);
  if (kept.length > FIXED_SLOT_MAX_PARTICIPANTS) {
    throw tooManyFixedParticipants(origin);
  }
  return kept;
}

/**
 * 고정팟에 걸 참가자 = 고른 사람 ∩ **지금 구성원**(4라운드 R4). 비면 400 — 등록 라우트가 **런을 만들기
 * 전에**, 구성원 · 묶음 확인(`assertFixedSlotRegistrable`) **뒤에** 부른다.
 *
 * ★ 개수만 보면 우회된다. `createPartyRuns` 는 구성원이 아닌 id 를 조용히 빼므로, 비구성원 id 하나로
 *   보낸 고정 등록은 201 · 첫 주 참가 0명 · 매주 "고정한 구성원이 모두 떠나 있습니다"(거짓 — 처음부터
 *   없었다)로 건너뛰는 규칙을 남겼다. 교집합이 비면 규칙이 만들 수 있는 주가 하나도 없다.
 * ★ 구성원 확인 **뒤**라서 비구성원은 이 문장을 보지 못한다 — 고정 체크가 없는 요청과 같은 403 이다(N10).
 */
export async function requireFixedSlotParticipants(
  partyId: PartyId,
  participantPersonIds: readonly PersonId[],
): Promise<readonly PersonId[]> {
  return fixedParticipantsOf(getAdminDb(), partyId, participantPersonIds);
}

/** 저장이 23505 로 막혔을 때 — 지금 걸린 규칙을 읽어 사전 확인과 같은 문장으로 옮긴다. */
async function takenBundleError(
  db: AdminDb,
  bundleId: string,
): Promise<ApiError> {
  const result = await db
    .from("party_fixed_slots")
    .select("id,day_offset,start_minute")
    .eq("bundle_id", bundleId)
    .is("ended_at", null)
    .limit(1);
  return fixedSlotTaken(result.error === null ? (result.data?.[0] ?? null) : null);
}

/** 규칙에 묶을 첫 회차 런 한 줄 — 찍기와 보스 순서에 드는 것만. `ScheduledRun` 이 그대로 맞는다. */
export interface FixedSlotSeedRun {
  readonly runId: RunId;
  readonly bossDifficultyId: BossDifficultyId;
}

/**
 * 전환이 함께 넣는 **이미 손으로 잡혀 있던 다음 회차**(교차 검증 D4 — 흡수). `weekKey` 는 기준 주차 + 1
 * 이어야 한다 — 아니면 흡수하지 않는다(`createFixedSlotForRuns` 가 확인한다). 런은 `planConversion` 이
 * `findAbsorbableOccurrence` 로 고른 것이다.
 */
export interface FixedSlotAbsorb {
  readonly weekKey: WeekKey;
  readonly runIds: readonly RunId[];
}

export interface CreateFixedSlotInput {
  readonly partyId: PartyId;
  readonly bundleId: string;
  /**
   * 규칙의 캐릭터 **폴백**(`party_fixed_slots.character_id` — nullable). 등록은 창이 보낸 캐릭터,
   * 전환은 요청자의 신청에서 처음 나오는 캐릭터이고 없으면 `null` 이다(매주 `resolveOwnerCharacter`
   * 가 다시 정한다).
   */
  readonly characterId: string | null;
  /**
   * 첫 보스의 시작 시각 — 요일·시각과 기준 주차(= 첫 회차 키)가 여기서 나온다(`fixedSlotAnchorOf`).
   * 등록은 창이 보낸 시각, 전환은 **펼친 회차**의 가장 이른 시작이다.
   */
  readonly scheduledAt: Date;
  readonly participantPersonIds: readonly PersonId[];
  /**
   * 첫 회차의 런 — **보스 순서대로**. 등록은 `createPartyRuns` 가 방금 만든 런, 전환은 펼친 회차의 런을
   * 시작 시각 순(`planFixedSlotConversion`)으로 넘긴다. 규칙의 보스 순서가 이 순서에서 나온다.
   */
  readonly runs: readonly FixedSlotSeedRun[];
  /** 어느 입구인가 — 거절 문장만 갈린다(`FixedSlotOrigin`). 생략 = 등록. */
  readonly origin?: FixedSlotOrigin;
  /** 흡수할 다음 회차(전환 전용). 생략 · `null` = 흡수 없음 — 등록 경로는 넘기지 않는다. */
  readonly absorb?: FixedSlotAbsorb | null;
}

export interface CreatedFixedSlot {
  readonly slotId: string;
  readonly materialized: FixedSlotMaterializeResult;
  /** 규칙 id 와 첫 회차 키가 실제로 찍힌 런(취소된 런은 빠진다). */
  readonly stampedRunIds: readonly RunId[];
  /** 흡수해 규칙 id 와 회차 키(기준 주차 + 1)를 찍은 런. 흡수가 없었거나 그사이 다 사라졌으면 빈 배열. */
  readonly absorbedRunIds: readonly RunId[];
  /** 흡수가 실제로 일어났으면 그 회차 키(기준 주차 + 1), 아니면 `null`. */
  readonly absorbedWeekKey: WeekKey | null;
}

/**
 * 방금 저장한 규칙 행을 지운다 — 첫 회차를 찍지 못했을 때. 지우기도 실패하면 원문을 로그에 남긴다
 * (그때는 사람이 치운다). 이미 찍힌 런은 FK `on delete set null` 로 규칙 id 만 풀린다.
 */
async function discardSlotRow(db: AdminDb, slotId: string): Promise<void> {
  const rolledBack = await db.from("party_fixed_slots").delete().eq("id", slotId);
  if (rolledBack.error !== null) {
    console.error(
      `[fixed-slots] 첫 주 연결 실패 뒤 규칙 ${slotId} 를 지우지 못했습니다: ${rolledBack.error.message}`,
    );
  }
}

/**
 * 규칙을 저장하고, 이번 주 런에 규칙 id 를 찍고, (전환이면) 이미 잡혀 있던 다음 회차를 흡수하고, 창을 채운다.
 *
 * ★ 보스 순서는 **넘겨받은 런의 순서**에서 읽는다 — 요청 본문이 아니라. 등록은 `createPartyRuns` 가
 *   중복을 접고 검증한 뒤의 목록, 전환은 서버가 펼친 회차다. 다음 주에 같은 목록을 넘기면 같은 결과가 나온다.
 * ★ **같은 보스가 두 번 들면 400 이다**(교차 검증 D7). 예전에는 `unique` 로 말없이 접었다 — 확인창이
 *   말한 보스 수와 다음 주의 보스 수가 달라진다. 등록 경로는 `createPartyRuns` 가 이미 접어 닿지 않는다.
 * ★ 기준 주차(`anchor`)와 포인터는 **그 시각이 속한 주**다. 지난 주에 잡은 일정을 고정하면
 *   이번 주가 곧 "다음" 이고, 다음 주에 잡은 일정을 고정하면 시간이 그 주를 지나야 일이 생긴다.
 *   첫 주 런의 회차 키도 이 값이다(연결 UPDATE 가 `fixed_slot_id` 와 함께 찍는다 — DB 짝 CHECK).
 *   (전환은 지난 주 회차를 이 함수 앞에서 거절한다 — `fixedSlotConversionProblem`, D6.)
 * ★ 저장하는 참가자는 **고른 사람 ∩ 지금 구성원**이다(4라운드 R4 — `fixedParticipantsOf`). 라우트가
 *   런을 만들기 전에 같은 판정으로 걸렀으므로 여기서 비는 것은 그 사이 구성원이 바뀐 경합뿐이고, 그때는
 *   400 으로 저장하지 않는다(런은 한 번짜리로 남는다 — 아래). 상한(24명)도 같은 함수가 막는다(D8).
 * ★ 규칙 저장이 실패하면 런은 **한 번짜리 일정으로 남는다**(이미 만들어졌다). 호출자가 그것을
 *   사용자에게 말한다 — 조용히 지우지 않는다(지우는 것도 실패할 수 있고, 그러면 더 나쁜 상태다).
 *   같은 묶음에 활성 규칙이 이미 있어 막힌 경우(23505)도 같다 — 문장만 그 사실을 말한다.
 * ★ 일정 상세의 **전환**(`convertRunsToFixedSlot`)도 이 함수 하나를 지난다 — 저장 · 첫 회차 찍기 · 흡수 ·
 *   창 채우기의 두 번째 경로를 만들지 않는다. 전환에서는 런이 오래 존재했으므로 찍기를 **취소되지 않은
 *   런**으로 한정하고, 찍힌 행이 0 이면 규칙을 지우고 409 다(아래 ★ 첫 주 연결). 등록에는 해가 없는
 *   보강이라 두 길이 같은 규칙을 따른다.
 *
 * ── 흡수(D4) — 순서가 곧 규칙이다 ─────────────────────────────────────────────
 *   ① 규칙 INSERT — 흡수할 회차가 있으면 **포인터를 처음부터 기준 주차 + 1 로** 저장한다.
 *   ② 첫 회차(기준 주차) 런을 찍는다.
 *   ③ 흡수할 런을 찍는다 — 회차 키 = 기준 주차 + 1, 취소되지 않은 런만(같은 파티 · 같은 묶음으로 한 번 더 건다).
 *   ④ ③이 **0행이면** 포인터를 비교-교체로 기준 주차로 되돌린다 — 그사이 그 블록이 지워졌으니 다음 주는
 *      자동 생성이 만들어야 한다. 되돌리기가 0행이면 그사이 규칙이 해제된 것이라 그대로 둔다.
 *   ⑤ 창을 채운다(`materializeFixedSlot`, 포인터는 ①·④의 결과). 흡수했으면 다음 주는 이미 있으므로 할 일이 없다.
 *   ★ 브리프의 순서(INSERT 포인터 = 기준 주차 → 찍기 → 찍혔으면 비교-교체로 +1)를 **한 군데 바꿨다**: 포인터를
 *     먼저 +1 로 둔다. 저장된 규칙은 곧바로 매시 크론의 대상이고(포인터 < 이번 주 + 1), 크론이 ①과 비교-교체
 *     사이에 다음 주를 점유하면 **그 회차 키의 런을 사전 치우기로 지운다**(`discardOccurrence` — 이미 ③에서
 *     키가 찍힌 사람의 블록이다). 포인터가 처음부터 +1 이면 크론에게는 할 일이 없어 그 틈이 생기지 않는다.
 *     되돌리기(④) 뒤에는 크론과 ⑤가 같은 비교-교체로 다음 주를 다투고, 한쪽만 만든다.
 */
export async function createFixedSlotForRuns(
  userId: string,
  input: CreateFixedSlotInput,
  now: Date = new Date(),
): Promise<CreatedFixedSlot> {
  const db = getAdminDb();
  const origin = input.origin ?? "register";
  const bossDifficultyIds = input.runs.map((run) => run.bossDifficultyId);
  const runIds = input.runs.map((run) => run.runId);
  if (bossDifficultyIds.length === 0 || runIds.length === 0) {
    throw ApiError.badRequest("고정할 일정이 없습니다.");
  }
  if (unique(bossDifficultyIds).length !== bossDifficultyIds.length) {
    throw ApiError.badRequest(FIXED_SLOT_DUPLICATE_BOSS_MESSAGE);
  }
  const { time, weekKey: anchorWeekKey } = fixedSlotAnchorOf(input.scheduledAt);
  const participantPersonIds = await fixedParticipantsOf(
    db,
    input.partyId,
    input.participantPersonIds,
    origin,
  );

  // 흡수는 **기준 주차 + 1** 만 — 다른 주를 가리키면 넘겨받은 쪽의 실수다. 흡수하지 않고 로그만 남긴다.
  const nextWeekKey = shiftWeekKey(anchorWeekKey, 1);
  const absorb = input.absorb ?? null;
  if (absorb !== null && absorb.weekKey !== nextWeekKey) {
    console.warn(
      `[fixed-slots] 흡수 회차 ${absorb.weekKey} 가 기준 주차 + 1(${nextWeekKey})이 아니라 흡수하지 않습니다.`,
    );
  }
  const absorbRunIds =
    absorb !== null && absorb.weekKey === nextWeekKey ? unique(absorb.runIds) : [];
  const absorbing = absorbRunIds.length > 0;

  const inserted = await db
    .from("party_fixed_slots")
    .insert({
      party_id: input.partyId,
      bundle_id: input.bundleId,
      owner_user_id: userId,
      character_id: input.characterId,
      day_offset: time.dayOffset,
      start_minute: time.startMinute,
      boss_difficulty_ids: bossDifficultyIds,
      participant_person_ids: [...participantPersonIds],
      anchor_week_key: anchorWeekKey,
      // ① 흡수할 회차가 있으면 처음부터 그 주까지 만든 것으로 둔다(머리말 ★ — 크론과의 틈).
      last_materialized_week_key: absorbing ? nextWeekKey : anchorWeekKey,
    })
    .select(SLOT_COLUMNS);
  if (isMissingFixedSlotSchema(inserted.error)) throw fixedSlotsUnavailable(origin);
  if (isUniqueViolation(inserted.error)) {
    throw await takenBundleError(db, input.bundleId);
  }
  const row = unwrap(inserted, "고정팟 저장")[0];
  if (row === undefined) throw ApiError.internal();
  const slot = toRecord(row);

  /*
    ★ 첫 주 연결 — 규칙 id 와 **회차 키(= anchor)** 를 함께 찍는다(DB 짝 CHECK: 규칙 id 만 있고 키가
      없는 런은 거부된다). 이 런들도 해제 · 치우기가 키로 찾는다. 넘겨받은 런이 목 00:00 을 넘어 두
      주차에 걸쳐도 **모두 같은 키**다 — 한 회차다(`lib/fixed-slot.ts` 머리말 "회차"). 전환에서는 서버가
      화면 블록을 회차 전체로 펼친 뒤 넘기므로(`planConversion`) 실제로 그런 회차가 여기 온다.
    ★ 첫 주 연결이 실패하면 **방금 저장한 규칙을 지운다.** 호출자는 "고정은 저장되지 않았다" 고
      말하는데 규칙 행이 살아 있으면, 다음 시간 크론이 사용자가 고정한 적 없다고 들은 일정을
      만들어 낸다. 지우기도 실패하면 원문을 로그에 남긴다(그때는 사람이 치운다).
    ★ 컬럼이 없다(42703 · PGRST204 — 마이그레이션 전)면 같은 길로 지우고 "아직 준비되지 않았다" 로 접는다.
    ★ **취소되지 않은 런만** 찍는다(전환 보강 — 2026-12-08). 전환은 확인과 찍기 사이에 같은 파티의
      누군가가 블록을 지우거나 취소할 수 있다. 취소된 런에 규칙 id 를 찍으면 해제가 "이 회차는 이미
      시작했다" 를 그 런의 시각으로 판단하게 되고(`unstartedOccurrenceRunIds` 는 취소된 런도 첫 시작에
      넣는다), 지워진 런은 애초에 찍히지 않는다. **하나도 찍히지 않았으면** 고정할 회차가 없어진 것이라
      규칙을 지우고 409 다 — 남겨 두면 사용자가 본 적 없는 일정이 다음 주부터 생긴다. 일부만 찍혔으면
      규칙은 유지한다(남은 런이 그 회차이고, 빠진 보스도 규칙에는 남아 다음 주부터 잡힌다 — 사람이
      누른 것은 "이 회차를 매주" 다).
    ★ 끝난 규칙의 id 가 찍혀 있던 런은 새 규칙으로 덮인다(정상 — 그 규칙은 이미 끝났다).
  */
  const stamped = await db
    .from("party_runs")
    .update({ fixed_slot_id: slot.id, fixed_occurrence_week_key: anchorWeekKey })
    .in("id", runIds)
    .is("cancelled_at", null)
    .neq("status", "cancelled")
    .select("id");
  if (stamped.error !== null) {
    await discardSlotRow(db, slot.id);
    if (isMissingFixedSlotSchema(stamped.error)) {
      throw fixedSlotsUnavailable(origin);
    }
    unwrap(stamped, "고정팟 첫 주 연결");
  }
  const stampedRunIds = (stamped.data ?? []).map((run) => run.id);
  if (stampedRunIds.length === 0) {
    await discardSlotRow(db, slot.id);
    throw runsChangedMeanwhile();
  }

  let pointer: WeekKey = slot.lastMaterializedWeekKey;
  let absorbedRunIds: RunId[] = [];
  if (absorbing) {
    // ③ 흡수 — 그 회차 키로 찍는다. 같은 파티 · 같은 묶음 조건을 한 번 더 건다(다른 묶음 런을 찍지 않는다).
    const absorbed = await db
      .from("party_runs")
      .update({ fixed_slot_id: slot.id, fixed_occurrence_week_key: nextWeekKey })
      .in("id", absorbRunIds)
      .eq("party_id", input.partyId)
      .eq("bundle_id", input.bundleId)
      .is("cancelled_at", null)
      .neq("status", "cancelled")
      .select("id");
    if (absorbed.error !== null) {
      await discardSlotRow(db, slot.id);
      if (isMissingFixedSlotSchema(absorbed.error)) {
        throw fixedSlotsUnavailable(origin);
      }
      unwrap(absorbed, "고정팟 다음 회차 흡수");
    }
    absorbedRunIds = (absorbed.data ?? []).map((run) => run.id);

    if (absorbedRunIds.length === 0) {
      // ④ 흡수할 블록이 그사이 사라졌다 — 포인터를 기준 주차로 되돌려 다음 주를 자동 생성에 맡긴다.
      const released = await db
        .from("party_fixed_slots")
        .update({ last_materialized_week_key: anchorWeekKey })
        .eq("id", slot.id)
        .eq("last_materialized_week_key", nextWeekKey)
        .is("ended_at", null)
        .select("id");
      if (released.error !== null) {
        // 포인터가 +1 에 남으면 다음 주가 통째로 빠진다 — 규칙을 지우고 실패로 돌려준다.
        await discardSlotRow(db, slot.id);
        unwrap(released, "고정팟 흡수 되돌리기");
      }
      pointer = anchorWeekKey;
    }
  }

  // ⑤ 창 채우기 — 흡수했으면 다음 주는 이미 있으므로(포인터 = +1) 할 일이 없다.
  const materialized = await materializeFixedSlot(
    serverDeps(db, null),
    { ...slot, lastMaterializedWeekKey: pointer },
    now,
  );
  return {
    slotId: slot.id,
    materialized,
    stampedRunIds,
    absorbedRunIds,
    absorbedWeekKey: absorbedRunIds.length > 0 ? nextWeekKey : null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 입구 ①' — 일정 상세의 "매주 고정" (이미 잡힌 회차 → 고정팟)
// ─────────────────────────────────────────────────────────────────────────────

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 전환 요청의 런 id 목록 — **미리보기(`POST /fixed-slots/preview`)와 저장(`POST /fixed-slots`)이 같은 규칙**으로
 * 거른다. 둘이 다르게 거르면 미리보기는 통과한 목록을 저장이 400 으로 거절한다.
 *
 * ★ uuid 가 아닌 id 는 여기서 400 이다 — DB 에 보내면 22P02 로 500 이 난다.
 * ★ 상한 = 규칙의 보스 상한(`FIXED_SLOT_MAX_BOSSES` — DB CHECK). 펼친 회차도 그 수를 넘으면 400 이다
 *   (`fixedSlotConversionProblem`) — 같은 문장이다.
 * ⚠️ 타입 오류 문구까지 한국어로 못박는다. 필드를 빼먹으면 zod 기본 영문("Invalid input: expected
 *    array, received undefined")이 그대로 화면에 나간다 — `readJsonBody` 가 첫 issue 의 message 를
 *    그대로 쓴다(등록 라우트 `characterIdSchema` 주석과 같은 이유).
 */
const conversionRunIdsSchema = z
  .array(
    z
      .string({ error: "일정을 찾을 수 없습니다." })
      .regex(UUID_PATTERN, "일정을 찾을 수 없습니다."),
    { error: "고정할 일정을 골라 주세요." },
  )
  .min(1, "고정할 일정을 골라 주세요.")
  .max(FIXED_SLOT_MAX_BOSSES, FIXED_SLOT_TOO_MANY_BOSSES_MESSAGE);

/**
 * 미리보기 요청 본문. 라우트 파일은 핸들러 외의 이름을 내보낼 수 없어(Next 의 라우트 내보내기 검사) 두
 * 라우트가 같이 부르는 이 모듈에 둔다.
 */
export const fixedSlotPreviewBodySchema = z.object(
  { runIds: conversionRunIdsSchema },
  { error: "요청 형식이 올바르지 않습니다." },
);

/**
 * `expected` 를 읽지 못했다 — 대개 배포 전에 열어 둔 화면(그 화면은 `expected` 를 보내지 않는다)이다. 무엇을
 * 확인했는지 모르는 저장은 받지 않는다(E4). 새로 고치면 새 화면이 미리보기를 다시 묻는다.
 */
const EXPECTED_UNREADABLE =
  "확인창이 보여 준 내용을 함께 받지 못했습니다. 화면을 새로 고친 뒤 확인창을 다시 열어 주세요.";

/** 확인창이 말한 값(`FixedSlotConvertExpected`) — 범위는 미리보기가 낼 수 있는 값의 범위다. */
const conversionExpectedSchema = z.object(
  {
    dayOffset: z
      .number({ error: EXPECTED_UNREADABLE })
      .int(EXPECTED_UNREADABLE)
      .min(0, EXPECTED_UNREADABLE)
      .max(FIXED_SLOT_WEEKDAY_LABELS.length - 1, EXPECTED_UNREADABLE),
    startMinute: z
      .number({ error: EXPECTED_UNREADABLE })
      .int(EXPECTED_UNREADABLE)
      .min(0, EXPECTED_UNREADABLE)
      .max(DAY_MINUTES - 1, EXPECTED_UNREADABLE),
    anchorWeekKey: z
      .string({ error: EXPECTED_UNREADABLE })
      .refine(isWeekKeyFormat, EXPECTED_UNREADABLE),
    // 4라운드 D6 — 수가 아니라 사람 id(`user_id ?? guest_id` — 둘 다 uuid). 상한은 규칙의 참가자 상한.
    participantPersonIds: z
      .array(
        z
          .string({ error: EXPECTED_UNREADABLE })
          .regex(UUID_PATTERN, EXPECTED_UNREADABLE),
        { error: EXPECTED_UNREADABLE },
      )
      .max(FIXED_SLOT_MAX_PARTICIPANTS, EXPECTED_UNREADABLE),
    absorbedRunIds: z
      .array(
        z
          .string({ error: EXPECTED_UNREADABLE })
          .regex(UUID_PATTERN, EXPECTED_UNREADABLE),
        { error: EXPECTED_UNREADABLE },
      )
      .max(FIXED_SLOT_MAX_BOSSES, EXPECTED_UNREADABLE),
    // 5라운드 F1 — 확인창이 "그 주는 자동으로 잡지 않는다" 고 말한 주(없으면 null). 빠지면(낡은 화면) 읽지 못한 것이다.
    nextWeekBlockedWeekKey: z
      .string({ error: EXPECTED_UNREADABLE })
      .refine(isWeekKeyFormat, EXPECTED_UNREADABLE)
      .nullable(),
  },
  { error: EXPECTED_UNREADABLE },
);

/**
 * 저장 요청 본문(`FixedSlotConvertRequest`) — 미리보기의 `runIds` + **확인창이 말한 값**(3라운드 E4).
 * 서버는 다시 펼쳐 낸 값과 하나라도 다르면 409 다(`convertRunsToFixedSlot` · `fixedSlotConversionMatches`).
 */
export const fixedSlotConvertBodySchema = z.object(
  {
    runIds: conversionRunIdsSchema,
    expected: conversionExpectedSchema,
  },
  { error: "요청 형식이 올바르지 않습니다." },
);

/** 전환이 읽는 시드 런 행. ★ 선택 문자열은 리터럴이어야 한다(PostgREST 타입 추론). */
const CONVERT_RUN_COLUMNS =
  "id,party_id,bundle_id,boss_difficulty_id,scheduled_at,duration_minutes,status,cancelled_at,run_no" as const;

/** 회차를 펼칠 후보 행(파티 · 묶음 · 취소 여부는 조회 조건이 이미 걸렀다). */
const OCCURRENCE_RUN_COLUMNS =
  "id,boss_difficulty_id,scheduled_at,duration_minutes,run_no" as const;

/**
 * 회차를 펼칠 때 시드 앞뒤로 보는 범위. 한 묶음 24판 × (20분 + 이어짐 간격 30분) = 20시간이라 그 안에서
 * 회차가 끝난다(`expandFixedSlotOccurrence` ⚠️). 한 묶음의 이틀치라 행 상한(1,000)에 닿지 않는다.
 */
const OCCURRENCE_WINDOW_MS = 24 * 60 * 60 * 1000;

const MINUTE_MS = 60_000;

/**
 * 같은 파티 · 같은 묶음 · **취소되지 않은** 런 중 `[from, to]` 에 시작하는 것 — 펼치기의 후보.
 * 신청 상태로 거르지 않는다 — 회차는 파티의 것이고 펼치기는 시간만 본다(`expandFixedSlotOccurrence`). 누가 가는지는
 * 펼친 뒤에 그 회차의 신청만 읽어 본다(보스별 명단 · 참가자 · 흡수 ⓑⓒ).
 */
async function loadOccurrenceCandidates(
  db: AdminDb,
  partyId: PartyId,
  bundleId: string,
  from: Date,
  to: Date,
): Promise<FixedSlotConversionRun[]> {
  const rows = unwrap(
    await db
      .from("party_runs")
      .select(OCCURRENCE_RUN_COLUMNS)
      .eq("party_id", partyId)
      .eq("bundle_id", bundleId)
      .is("cancelled_at", null)
      .neq("status", "cancelled")
      .gte("scheduled_at", from.toISOString())
      .lte("scheduled_at", to.toISOString()),
    "고정할 회차 조회",
  );
  return rows.flatMap((row) =>
    row.scheduled_at === null
      ? []
      : [
          {
            runId: row.id,
            runNo: row.run_no,
            bossDifficultyId: row.boss_difficulty_id,
            scheduledAt: new Date(row.scheduled_at),
            durationMinutes: row.duration_minutes,
          },
        ],
  );
}

/** 흡수할 다음 회차(D4) — 주차와 그 회차의 런. */
interface AbsorbedOccurrence {
  readonly weekKey: WeekKey;
  readonly runs: readonly FixedSlotConversionRun[];
}

/** 미리보기와 저장이 **같이** 쓰는 판정 결과(`planConversion`). */
interface ConversionPlan {
  readonly partyId: PartyId;
  readonly bundleId: string;
  /** 요청이 보낸 런 id(중복 제거) — 화면 블록이거나, 저장이면 미리보기가 돌려준 회차. */
  readonly seedRunIds: readonly RunId[];
  /** 펼친 회차의 규칙 재료(런은 시각순). */
  readonly occurrence: FixedSlotConversionPlan;
  /** `going` 합집합 ∩ 지금 구성원 — 저장될 사람. 확인창의 "참가자 M명" 이 이 수다. */
  readonly participantPersonIds: readonly PersonId[];
  /** 보스별 `going` 명단(런 순서 · 표시 이름) — 확인창의 "보스마다 가는 사람이 다릅니다" 경고(4라운드). */
  readonly rosters: FixedSlotConvertPreview["rosters"];
  /** 어느 보스의 명단이든 회차 전체 `going` 합집합과 다른가(`describeFixedSlotRosters`). */
  readonly rostersDiffer: boolean;
  /** 흡수할 다음 회차(D4). 없으면 `null`. */
  readonly absorbed: AbsorbedOccurrence | null;
  /** 흡수하지 않는 다음 회차가 겹침에 막히는 주(5라운드 F1 — `findNextWeekBlock`). 없으면 `null`. */
  readonly nextWeekBlocked: { readonly weekKey: WeekKey } | null;
}

/**
 * **"매주 고정" 의 판정 전부** — 미리보기(`previewFixedSlotConversion`)와 저장(`convertRunsToFixedSlot`)이
 * 이 함수 하나를 지난다. 쓰기는 없다.
 *
 * 순서가 곧 규칙이다:
 *   ① 시드 런을 읽는다. 하나라도 없거나 파티가 둘 이상이면 **404**(`conversionNotVisible`).
 *   ② 그 파티의 구성원인가 — 아니면 **같은 404**(403 을 404 로 접는다 — 해제 `endFixedSlot` 과 같다).
 *   ③ (구성원이 확인된 뒤에만) 취소됐거나 시각이 없는 시드 → 409 · 묶음이 없는 예전 런 → 400 · 묶음이
 *      서로 다름 → 409.
 *   ④ `assertFixedSlotRegistrable` 그대로(구성원 → 살아 있는 묶음(보관이면 400) → 표 → 활성 규칙 409).
 *   ⑤ **회차를 펼친다**(D1 · D2 · 4라운드) — 시드 ±24시간의 같은 파티 · 같은 묶음 · 취소되지 않은 런에서 시드를
 *      품고 **시간으로 이어진 덩어리 하나**(`expandFixedSlotOccurrence` — 신청은 보지 않는다). 시드가 없어졌거나
 *      한 덩어리로 이어지지 않으면 409(그사이 바뀜).
 *   ⑥ 펼친 회차의 400 — 지난 주(D6) · 보스 상한 · **같은 보스 두 번**(조를 나눠 돌거나 연달아 두 번 —
 *      규칙이 나타낼 수 없다)(`fixedSlotConversionProblem`).
 *   ⑦ **그 회차의 런만** 신청을 읽는다(표시 이름과 함께) → 규칙 재료(`planFixedSlotConversion` — 정렬 · 합집합 ·
 *      첫 회차 키)와 보스별 명단(`describeFixedSlotRosters` — 막지 않고 확인창이 경고한다).
 *   ⑧ 참가자 = 합집합 ∩ 지금 구성원 — 비면 400, 24명 넘으면 400(D8). 저장과 같은 함수(`fixedParticipantsOf`).
 *   ⑨ 흡수할 다음 회차(D4 · 4라운드) — 기준 주차 + 1 이 자동 생성 창 안일 때만, 그 주의 규칙 시각에 **정확히**
 *      시작하는 덩어리를 같은 펼치기로 잡아 ⓐ 같은 보스 두 번 없음 · ⓑ 요청자가 어느 런에 `going` · ⓒ 모든 런의
 *      `going` ⊆ ⑧의 사람일 때만(`absorbableOccurrenceWeek` · `findAbsorbableOccurrence` — 5라운드 F4 로 ⓒ′ going
 *      1명 이상 · ⓒ″ going + 미정 ⊆).
 *   ⑩ 흡수하지 않으면, 그 다음 회차를 자동 생성이 만들 때 **파티 일정 겹침에 막히는가**(5라운드 F1 —
 *      `findNextWeekBlock`). 확인창이 첫 자동 날짜를 거짓 없이 적게 한다.
 *
 * ★ **존재를 흘리지 않는다**(①②). 비구성원이 남의 런 id 로 그 일정이 있는지, 고정됐는지, 묶음이 있는지를
 *   가를 수 없어야 한다. 그래서 없는 런 · 섞인 파티 · 비구성원이 **한 응답**이고, 취소 · 묶음 · 활성 규칙
 *   · 펼치기 판정은 전부 구성원 확인 뒤다(`assertFixedSlotRegistrable` 의 N10 순서와 같은 원칙). 섞인 파티를
 *   따로 409 로 답하면 [내 런, 남의 런 후보] 로 후보의 존재를 알아낼 수 있다(`loadRunsForCharacterChange`
 *   와 같은 판단). 공개 파티에서 다른 런 조치는 비구성원에게 403 을 주지만, 여기서는 그것도 404 다 —
 *   더 좁게 막는 쪽이고, 해제(`endFixedSlot`)가 이미 그렇게 접는다.
 * ⚠️ 그 대가로 **구성원**도 런이 그사이 지워졌으면 "찾을 수 없다" 404 를 받는다. 문장에 "창을 닫았다가
 *    다시 열어 주세요" 를 함께 넣어 그 경우에도 할 일이 맞게 했다. 같은 이유로 저장 때 시드가 지워진
 *    경우도 409 가 아니라 이 404 다 — 빠진 id 를 409 로 답하면 남의 파티 런 id 의 있고 없음이 갈린다.
 * ★ 묶음이 없는 런(`bundle_id is null` — 묶음 이전의 예전 런)은 고정할 수 없다. 규칙은 "이 묶음을
 *   매주" 이고, 기본 묶음으로 떨어뜨리면 묶음이 바뀌는 날 규칙의 조합이 조용히 달라진다(등록 라우트가
 *   고정에 `bundleId` 를 필수로 받는 것과 같은 이유). 펼치기의 후보도 그래서 묶음으로 고른다.
 * ★ 이 회차가 이미 활성 규칙의 런이면 ④가 409 로 막는다 — 런의 묶음은 만들 때 정해져 바뀌지 않으므로
 *   (`party_runs.bundle_id` 를 고치는 경로가 없다) 런의 규칙은 언제나 그 묶음의 규칙이다.
 */
async function planConversion(
  userId: string,
  runIds: readonly RunId[],
  now: Date,
): Promise<ConversionPlan> {
  const ids = unique(runIds);
  if (ids.length === 0) throw ApiError.badRequest("고정할 일정이 없습니다.");
  const db = getAdminDb();

  // ① 시드 런 — 없는 것 · 섞인 파티는 비구성원과 같은 404.
  const rows = unwrap(
    await db.from("party_runs").select(CONVERT_RUN_COLUMNS).in("id", ids),
    "고정할 일정 조회",
  );
  const partyIds = unique(rows.map((row) => row.party_id));
  const partyId = partyIds[0];
  if (partyId === undefined || rows.length !== ids.length || partyIds.length !== 1) {
    throw conversionNotVisible();
  }

  // ② 구성원 — 403 도 같은 404 로 접는다(★ 존재를 흘리지 않는다).
  try {
    await requirePartyMembership(db, userId, partyId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      throw conversionNotVisible();
    }
    throw error;
  }

  // ③ 구성원이 확인된 뒤의 시드 판정.
  const seedStarts: number[] = [];
  for (const row of rows) {
    if (
      row.cancelled_at !== null ||
      row.status === "cancelled" ||
      row.scheduled_at === null
    ) {
      throw runsChangedMeanwhile();
    }
    seedStarts.push(new Date(row.scheduled_at).getTime());
  }
  const bundleIds = unique(rows.map((row) => row.bundle_id));
  const bundleId = bundleIds[0];
  if (bundleIds.length === 1 && bundleId === null) {
    throw ApiError.badRequest(
      "묶음이 없는 예전 일정이라 고정할 수 없습니다. 일정표 빈 칸에서 새로 잡을 때 고정을 체크해 주세요.",
    );
  }
  if (bundleIds.length !== 1 || bundleId === undefined || bundleId === null) {
    throw runsChangedMeanwhile();
  }

  // ④ 등록과 같은 확인(구성원 → 살아 있는 묶음 → 표 → 활성 규칙).
  await assertFixedSlotRegistrable(userId, partyId, bundleId, "convert");

  // ⑤ 화면 블록 → 회차 전체(D1 · D2) — 시간만 본다.
  const candidates = await loadOccurrenceCandidates(
    db,
    partyId,
    bundleId,
    new Date(Math.min(...seedStarts) - OCCURRENCE_WINDOW_MS),
    new Date(Math.max(...seedStarts) + OCCURRENCE_WINDOW_MS),
  );
  const expanded = expandFixedSlotOccurrence(ids, candidates);
  if (expanded.kind !== "ok") throw runsChangedMeanwhile();

  // ⑥ 펼친 회차의 400(지난 주 · 보스 상한 · 같은 보스 두 번).
  const problem = fixedSlotConversionProblem(expanded.runs, now);
  if (problem !== null) throw ApiError.badRequest(problem);

  // ⑦ 그 회차의 신청 → 규칙 재료 · 보스별 명단(`going` 만 쓰는 판정은 순수 함수가 한다).
  const { signups, names } = await loadRunSignups(
    db,
    userId,
    partyId,
    expanded.runs.map((run) => run.runId),
  );
  const occurrence = planFixedSlotConversion(expanded.runs, signups);
  if (occurrence === null) throw ApiError.badRequest("고정할 일정이 없습니다.");
  const roster = describeFixedSlotRosters(occurrence.runs, signups);

  // ⑧ 저장될 사람(합집합 ∩ 지금 구성원 — 비거나 24명을 넘으면 400).
  const participantPersonIds = await fixedParticipantsOf(
    db,
    partyId,
    occurrence.participantPersonIds,
    "convert",
  );

  // ⑨ 흡수할 다음 회차(D4 · 4라운드 ⓐⓑ · 5라운드 ⓒ′ⓒ″).
  const absorbed = await findAbsorbedOccurrence(db, {
    userId,
    partyId,
    bundleId,
    anchor: occurrence.anchor,
    participantPersonIds,
    now,
  });

  // ⑩ 흡수하지 않는 다음 회차가 겹침에 막히는가(F1). 흡수하면 그 주는 이미 있으므로 묻지 않는다.
  const nextWeekBlocked =
    absorbed !== null
      ? null
      : await findNextWeekBlock(db, {
          userId,
          partyId,
          bundleId,
          anchor: occurrence.anchor,
          bossDifficultyIds: occurrence.bossDifficultyIds,
          participantPersonIds,
          characterId: occurrence.characterId,
          now,
        });

  return {
    partyId,
    bundleId,
    seedRunIds: ids,
    occurrence,
    participantPersonIds,
    rosters: roster.rosters.map((entry) => {
      const known = entry.personIds.flatMap((person) => {
        const name = names.get(person);
        return name === undefined ? [] : [name];
      });
      return {
        bossDifficultyId: entry.bossDifficultyId,
        names: known,
        count: entry.personIds.length,
      };
    }),
    rostersDiffer: roster.differs,
    absorbed,
    nextWeekBlocked,
  };
}

/**
 * **흡수하지 않는 다음 회차가 자동 생성에서 겹침에 막히는가**(5라운드 F1) — 막히면 그 주, 아니면 `null`.
 *
 * 기준 주차 + 1 이 자동 생성 창 안이면(흡수와 같은 조건 — `absorbableOccurrenceWeek`) 저장 직후 그 주를 만든다
 * (`createFixedSlotForRuns` → `materializeFixedSlot` → `createWeekRuns` → `createPartyRuns`). 그 시각에 같은 파티의
 * 일정이 이미 있는데 흡수하지 않으면(ⓐⓑⓒ′ⓒ″ 중 하나라도 실패 · 덩어리가 그 시각보다 먼저 시작 · 다른 묶음의
 * 일정) `createPartyRuns` 의 겹침 검사가 409 로 막고 그 주는 건너뛴다. 확인창이 "{날짜}부터 매주" 라고 말한 뒤
 * 그렇게 되면 거짓이고, 사람은 고정한 뒤의 경고 토스트로만 알게 된다 — 되돌리려면 해제해야 하는데 해제는 시작
 * 전인 이번 회차까지 지운다. 그래서 누르기 전에 말한다.
 *
 * ★ 판정은 **자동 생성이 실제로 쓰는 것 그대로**다 — 겹침 검사는 `createPartyRuns` 의 `findRunConflict` 를 그대로
 *   부르고, 구간 `[그 시각, 그 시각 + 보스 소요 합)` 의 재료도 같은 함수 · 같은 순서다(봇 `!보스` 가 겹침 검사 전에
 *   구간을 미리 내는 것과 같은 방식 — `commands.ts` `handleBoss`):
 *     · 보스 · 참가자 = `resolveFixedSlotWeek`(은퇴 보스 거름 · 지금 구성원과의 교집합 — 매주 만들기와 같은 함수);
 *     · 데려갈 캐릭터 = `resolveOwnerCharacter`(추적 목록 · 묶음/파티 지정 · 저장될 폴백 — 같은 함수);
 *     · 보스별 분 = `resolveBossDuration`(묶음에 저장된 분 > 가는 사람들의 배율 추정 > `DEFAULT_RUN_MINUTES`) — 참여자는
 *       `loadRunDurationParticipants`(= `createPartyRuns` 안의 `buildRunDurationParticipants`), 묶음 분은
 *       `loadBundleBossDurations`. 자동 생성은 보스별 분을 따로 보내지 않으므로(`createWeekRuns`) 화면이 고친 값 층은 없다.
 * ★ 빠른 길 먼저: 보스마다 상한(`RUN_DURATION_MAX` — 분은 언제나 그 안으로 가둬진다)으로 잡은 **가장 넓은 구간**에서도
 *   겹치는 일정이 없으면 끝이다(왕복 한 번 — 대개 이 경우다). 있을 때만 정확한 구간을 낸다(왕복 몇 번 더).
 * ★ 겹침이 아닌 이유로 그 주가 건너뛰어질 경우(캐릭터 없음 · 참가자 0명 · 은퇴 보스만)는 여기서 말하지 않는다 — 이
 *   함수의 질문은 "이미 잡힌 일정에 막히는가" 하나이고, 그 경우들은 저장 뒤 결과 문구가 사유와 함께 말한다.
 * ⚠️ 미리보기와 저장 사이, 그리고 저장과 실제 생성 사이에 누가 그 시각의 일정을 잡거나 지우면 답이 달라진다. 미리보기
 *    ↔ 저장 사이는 `expected.nextWeekBlockedWeekKey` 가 409 로 막는다. 저장 ↔ 생성은 같은 요청 안이라 창이 좁다.
 * ⚠️ 그 다음 주(기준 + 2)는 보지 않는다 — 지금 만들지 않는 주이고, 그때 막히면 그 주의 경고가 따로 선다. 그래서 확인창의
 *    "{다음 주}부터 매주" 는 그 주에 겹침이 없다는 약속이 아니다.
 */
async function findNextWeekBlock(
  db: AdminDb,
  input: {
    readonly userId: string;
    readonly partyId: PartyId;
    readonly bundleId: string;
    readonly anchor: { readonly time: FixedSlotTime; readonly weekKey: WeekKey };
    readonly bossDifficultyIds: readonly string[];
    readonly participantPersonIds: readonly PersonId[];
    /** 규칙에 저장될 캐릭터 폴백(`planFixedSlotConversion` 의 `characterId`). */
    readonly characterId: string | null;
    readonly now: Date;
  },
): Promise<{ readonly weekKey: WeekKey } | null> {
  const weekKey = absorbableOccurrenceWeek(input.anchor.weekKey, input.now);
  if (weekKey === null) return null;
  // 매주 만들기와 같은 함수 — 요청자(만든 사람)와 참가자는 방금 지금 구성원으로 확인됐다.
  const week = resolveFixedSlotWeek(
    {
      ownerUserId: input.userId,
      bossDifficultyIds: input.bossDifficultyIds,
      participantPersonIds: input.participantPersonIds,
    },
    new Set([input.userId, ...input.participantPersonIds]),
    isRetiredBoss,
  );
  if (week.kind !== "ok") return null;
  const startsAt = fixedSlotInstant(weekKey, input.anchor.time);
  const endOf = (minutes: number) =>
    new Date(startsAt.getTime() + minutes * MINUTE_MS);

  // 빠른 길 — 가장 넓은 구간에서도 겹치지 않으면 정확한 구간에서도 겹치지 않는다.
  const widest = await findRunConflict(
    db,
    input.partyId,
    startsAt,
    endOf(week.bossDifficultyIds.length * RUN_DURATION_MAX),
  );
  if (widest === null) return null;

  // 정확한 구간 — `createWeekRuns` → `createPartyRuns` 가 쓰는 재료 그대로.
  const characterId = await resolveOwnerCharacter({
    ownerUserId: input.userId,
    partyId: input.partyId,
    bundleId: input.bundleId,
    characterId: input.characterId,
  });
  if (characterId === null) return null;
  const [participants, savedMinutes] = await Promise.all([
    loadRunDurationParticipants(input.userId, {
      partyId: input.partyId,
      bundleId: input.bundleId,
      participantPersonIds: week.participantPersonIds,
      characterId,
    }),
    loadBundleBossDurations(db, input.bundleId),
  ]);
  const spanMinutes = week.bossDifficultyIds.reduce(
    (sum, bossDifficultyId) =>
      sum +
      resolveBossDuration({
        bossDifficultyId,
        bundleMinutes: savedMinutes.get(bossDifficultyId) ?? null,
        participants,
        fallbackMinutes: DEFAULT_RUN_MINUTES,
      }).minutes,
    0,
  );
  const conflict = await findRunConflict(
    db,
    input.partyId,
    startsAt,
    endOf(spanMinutes),
  );
  return conflict === null ? null : { weekKey };
}

/**
 * 흡수할 다음 회차를 찾는다(D4 · 4라운드) — 기준 주차 + 1 이 자동 생성 창 밖이면 묻지도 않는다.
 * 후보는 전환과 **같은 조회 · 같은 범위 규칙**(그 시각 ±24시간)이고, 펼치기도 같은 함수다
 * (`findAbsorbableOccurrence` → `expandFixedSlotOccurrence`). 신청은 그 시각에 시작하는 **덩어리의 런만** 읽는다
 * — 순수 판정에 그 덩어리를 후보로 넘기면 같은 덩어리가 다시 펼쳐진다(덩어리는 시간으로 닫혀 있다).
 */
async function findAbsorbedOccurrence(
  db: AdminDb,
  input: {
    readonly userId: string;
    readonly partyId: PartyId;
    readonly bundleId: string;
    readonly anchor: { readonly time: FixedSlotTime; readonly weekKey: WeekKey };
    /** 저장될 참가자 — 흡수할 회차의 모든 `going` 이 이 안에 들어야 한다(ⓒ — 남의 일정을 흡수하지 않는다). */
    readonly participantPersonIds: readonly PersonId[];
    readonly now: Date;
  },
): Promise<AbsorbedOccurrence | null> {
  const weekKey = absorbableOccurrenceWeek(input.anchor.weekKey, input.now);
  if (weekKey === null) return null;
  const target = fixedSlotInstant(weekKey, input.anchor.time);
  const candidates = await loadOccurrenceCandidates(
    db,
    input.partyId,
    input.bundleId,
    new Date(target.getTime() - OCCURRENCE_WINDOW_MS),
    new Date(target.getTime() + OCCURRENCE_WINDOW_MS),
  );
  // 그 시각에 시작하는 런이 없으면 신청을 읽을 것도 없다(대개 이 경우다).
  const seeds = candidates
    .filter((run) => run.scheduledAt.getTime() === target.getTime())
    .map((run) => run.runId);
  if (seeds.length === 0) return null;
  const chunk = expandFixedSlotOccurrence(seeds, candidates);
  if (chunk.kind !== "ok") return null;
  const { signups } = await loadRunSignups(
    db,
    input.userId,
    input.partyId,
    chunk.runs.map((run) => run.runId),
  );
  const runs = findAbsorbableOccurrence(
    target,
    chunk.runs,
    signups,
    input.participantPersonIds,
  );
  return runs === null ? null : { weekKey, runs };
}

/** 이 순간의 전환을 확인창 · 저장 요청과 같은 모양으로(`FixedSlotConversionFacts`). */
function conversionFactsOf(planned: ConversionPlan): FixedSlotConversionFacts {
  const { occurrence, absorbed } = planned;
  return {
    runIds: occurrence.runs.map((run) => run.runId),
    dayOffset: occurrence.anchor.time.dayOffset,
    startMinute: occurrence.anchor.time.startMinute,
    anchorWeekKey: occurrence.anchor.weekKey,
    // 4라운드 D6 — 수가 아니라 사람 id. 정렬해 두면 화면이 받은 그대로 돌려보내도 비교가 쉽다(서버는 집합으로 본다).
    participantPersonIds: [...planned.participantPersonIds].sort(),
    absorbedRunIds: absorbed?.runs.map((run) => run.runId) ?? [],
    nextWeekBlockedWeekKey: planned.nextWeekBlocked?.weekKey ?? null,
  };
}

/**
 * `POST /api/schedule/fixed-slots/preview` — **쓰지 않고** 무엇이 고정될지만 말한다(확인창).
 *
 * ★ 판정은 저장과 **같은 함수**(`planConversion`)다. 거절(이미 고정 409 · 묶음 없음 / 보관 / 지난 주 / 같은 보스
 *   두 번 / 참가자 0명 / 24명 초과 400)은 누르기 전, 확인창에서 나온다.
 * ★ 보스마다 가는 사람이 다르면 막지 않고 `rosters` · `rostersDiffer` 로 보여 준다(4라운드) — 확인창이 "매주 모든
 *   보스에 M명, 결정석은 M명으로" 를 경고한다.
 * ★ 돌려주는 `runIds` 가 **펼친 회차**다. 화면은 저장할 때 이 목록과 확인창이 말한 값(`expected`)을 그대로
 *   보낸다 — 서버가 다시 펼친 결과가 둘 다 같을 때만 저장한다(`convertRunsToFixedSlot`).
 * ★ `outsideBossDifficultyIds` 는 **보고 있던 블록 밖**의 런이다(요청 시드 밖). 확인창이 이름으로 나열한다(E3 —
 *   "자정 너머이거나 내가 빠진 보스" 라고 이유를 짐작해 적으면, 내가 가는데 30분 넘게 떨어져 다른 블록으로
 *   그려진 보스에서 틀린다).
 */
export async function previewFixedSlotConversion(
  userId: string,
  runIds: readonly RunId[],
  now: Date = new Date(),
): Promise<FixedSlotConvertPreview> {
  const planned = await planConversion(userId, runIds, now);
  const seeds = new Set(planned.seedRunIds);
  const { occurrence, absorbed } = planned;
  const facts = conversionFactsOf(planned);
  return {
    runIds: facts.runIds,
    startsAt: occurrence.startsAt.toISOString(),
    dayOffset: facts.dayOffset,
    startMinute: facts.startMinute,
    anchorWeekKey: facts.anchorWeekKey,
    bossDifficultyIds: [...occurrence.bossDifficultyIds],
    participantPersonIds: facts.participantPersonIds,
    rosters: planned.rosters,
    rostersDiffer: planned.rostersDiffer,
    outsideBossDifficultyIds: occurrence.runs
      .filter((run) => !seeds.has(run.runId))
      .map((run) => run.bossDifficultyId),
    hasGaps: hasFixedSlotGaps(occurrence.runs),
    absorbed:
      absorbed === null
        ? null
        : { weekKey: absorbed.weekKey, runIds: facts.absorbedRunIds },
    nextWeekBlocked: planned.nextWeekBlocked,
  };
}

export interface ConvertedFixedSlot extends CreatedFixedSlot {
  readonly partyId: PartyId;
  /** 규칙의 시각 부분(서버가 펼친 회차에서 낸 값 — 화면 문구는 이것으로 적는다). */
  readonly time: FixedSlotTime;
  /** 첫 회차 키(`anchor_week_key`). */
  readonly anchorWeekKey: WeekKey;
  /**
   * 규칙이 찍힌 런들(첫 회차 + 흡수한 회차)이 걸친 **시간표 주차** — 배지가 서야 하는 화면들. 회차가
   * 목 00:00 을 넘으면 한 회차가 두 주차에 걸친다.
   */
  readonly weekKeys: readonly WeekKey[];
}

/**
 * **이미 잡힌 회차를 고정팟으로 바꾼다** (2026-12-08, 발주: *"이미 잡힌 거에서도 이거 고정으로
 * 변환하는 기능 있으면 좋을거같은데"*).
 *
 * ★ 화면은 **미리보기가 돌려준 `runIds`**(펼친 회차)와 **확인창이 말한 값**(`expected` — 요일·시각 · 기준 주차 ·
 *   참가자 · 흡수할 런)을 보낸다. 서버는 그 런으로 **다시 펼치고**(`planConversion` — 미리보기와 같은 판정
 *   전부), 결과가 보낸 것과 **하나라도 다르면** 409 "확인창을 다시 열어 주세요" 다(`fixedSlotConversionMatches`
 *   — 3라운드 E4). 런 집합만 보던 2라운드는 같은 런을 그사이 옮겼거나 신청이 바뀐 것을 놓쳤다. 사람이 확인한
 *   것과 다른 규칙을 저장하지 않는다. 시각 · 보스는 여전히 화면 값으로 **저장하지 않는다** — 비교에만 쓴다.
 * ★ 저장 · 첫 회차 찍기 · 흡수 · 창 채우기는 **`createFixedSlotForRuns` 그대로**(참가자 ∩ 지금 구성원도
 *   거기서 다시 낸다 — 한 길).
 */
export async function convertRunsToFixedSlot(
  userId: string,
  request: FixedSlotConvertRequest,
  now: Date = new Date(),
): Promise<ConvertedFixedSlot> {
  const planned = await planConversion(userId, request.runIds, now);
  if (!fixedSlotConversionMatches(conversionFactsOf(planned), request)) {
    throw runsChangedMeanwhile();
  }
  const { occurrence, absorbed } = planned;

  const created = await createFixedSlotForRuns(
    userId,
    {
      partyId: planned.partyId,
      bundleId: planned.bundleId,
      characterId: occurrence.characterId,
      scheduledAt: occurrence.startsAt,
      participantPersonIds: planned.participantPersonIds,
      runs: occurrence.runs,
      origin: "convert",
      absorb:
        absorbed === null
          ? null
          : {
              weekKey: absorbed.weekKey,
              runIds: absorbed.runs.map((run) => run.runId),
            },
    },
    now,
  );

  const stamped = new Set([...created.stampedRunIds, ...created.absorbedRunIds]);
  const weekKeys = unique(
    [...occurrence.runs, ...(absorbed?.runs ?? [])]
      .filter((run) => stamped.has(run.runId))
      .map((run) => getWeekKey(run.scheduledAt)),
  );
  return {
    ...created,
    partyId: planned.partyId,
    time: occurrence.anchor.time,
    anchorWeekKey: occurrence.anchor.weekKey,
    weekKeys,
  };
}

/** ★ 선택 문자열은 리터럴이어야 한다(PostgREST 타입 추론). */
const SIGNUP_COLUMNS =
  "id,run_id,participant_id,character_id,created_at,status" as const;

/** 신청 한 쪽의 행 수 — PostgREST 기본 행 상한(Supabase `max-rows` 1,000)과 같다. */
const SIGNUP_PAGE_ROWS = 1000;

/**
 * 그 런들의 **신청 전부**(상태 포함) — 사람 id(`user_id ?? guest_id`)와 요청자 여부를 붙여서 — 와, 그 사람들의
 * 표시 이름(`party_participants.display_name` — 확인창의 보스별 명단, 4라운드).
 *
 * ★ `going` 만 고르는 것은 순수 판정(`planFixedSlotConversion` · `describeFixedSlotRosters` ·
 *   `findAbsorbableOccurrence`)이 한다 — 판단을 한 자리에 두고 시험할 수 있게. 그래서 여기서는 상태로 거르지 않는다.
 * ★ 사람 id 의 정의는 `loadCurrentMemberIds` 와 같다(규칙은 그 id 를 저장하고 매주 그 집합과 교집합을
 *   낸다). 떠난 참가자의 신청도 여기서는 거르지 않는다 — 지금 구성원과의 교집합이 걸러 낸다(한 판정).
 * ★ 이름은 **스냅샷 그대로**다(`본캐(부캐)` 조합은 하지 않는다 — 그 조합은 캐릭터 조인이 더 필요하고, 경고 한 줄에
 *   누가 어느 보스에 가는지만 알리면 된다). 같은 조회에 열 하나를 더할 뿐이라 왕복이 늘지 않는다.
 * ★ **행 상한(1,000)의 판단**: 읽는 런은 **펼친 회차 하나**(4라운드 — 3라운드는 펼치기 전에 후보 전부를 읽었다)라
 *   보스 상한 24판이 넘으면 이미 400 이다. 판마다 서너 명이면 수십 행이다. 다만 파티 인원에는 상한이 없어(보스
 *   `max_party` 는 경고일 뿐이다 — §1.3 D5) "닿지 않는다" 를 증명할 수는 없다. 상한에 닿으면 PostgREST 는 **말없이
 *   잘라** 돌려주고, 잘린 신청은 참가자와 흡수 판정을 조용히 틀리게 만든다 — 사람이 확인한 것과 다른 규칙이
 *   저장되는 쪽으로 틀린다. 그래서 `count: "exact"` 로 전체 수를 함께 받고, 모자라면 같은 정렬로 이어 읽는다.
 *   보통의 경우 왕복은 **한 번**이다. 수를 못 받으면(`count` = `null`) 쪽이 가득 찼는지로 판단한다.
 */
async function loadRunSignups(
  db: AdminDb,
  userId: string,
  partyId: PartyId,
  runIds: readonly RunId[],
): Promise<{
  readonly signups: readonly FixedSlotConversionSignup[];
  /** 사람 id → `party_participants.display_name`. */
  readonly names: ReadonlyMap<string, string>;
}> {
  const empty = { signups: [], names: new Map<string, string>() };
  if (runIds.length === 0) return empty;
  const ids = [...runIds];
  const signups: {
    readonly id: string;
    readonly run_id: string;
    readonly participant_id: string;
    readonly character_id: string | null;
    readonly created_at: string;
    readonly status: FixedSlotConversionSignup["status"];
  }[] = [];
  for (;;) {
    const page = await db
      .from("run_signups")
      .select(SIGNUP_COLUMNS, { count: "exact" })
      .in("run_id", ids)
      .order("id")
      .range(signups.length, signups.length + SIGNUP_PAGE_ROWS - 1);
    const rows = unwrap(page, "고정할 일정의 참가 신청 조회");
    signups.push(...rows);
    if (rows.length === 0) break;
    const done =
      page.count === null
        ? rows.length < SIGNUP_PAGE_ROWS
        : signups.length >= page.count;
    if (done) break;
  }
  if (signups.length === 0) return empty;
  const participants = unwrap(
    await db
      .from("party_participants")
      .select("id,user_id,guest_id,display_name")
      .eq("party_id", partyId)
      .in("id", unique(signups.map((signup) => signup.participant_id))),
    "고정할 일정의 참가자 조회",
  );
  const byId = new Map(participants.map((row) => [row.id, row]));

  const result: FixedSlotConversionSignup[] = [];
  const names = new Map<string, string>();
  for (const signup of signups) {
    const participant = byId.get(signup.participant_id);
    const personId = participant?.user_id ?? participant?.guest_id ?? null;
    if (participant === undefined || personId === null) continue;
    names.set(personId, participant.display_name);
    result.push({
      signupId: signup.id,
      runId: signup.run_id,
      status: signup.status,
      personId,
      isRequester: participant.user_id === userId,
      characterId: signup.character_id,
      signedAt: signup.created_at,
    });
  }
  return { signups: result, names };
}

// ─────────────────────────────────────────────────────────────────────────────
// 입구 ② — 매시 크론
// ─────────────────────────────────────────────────────────────────────────────

/** 한 번의 쓸기가 보는 활성 규칙 수의 상한. 넘치면 포인터가 앞선(할 일이 많은) 것부터 본다. */
const MAX_SWEEP_SLOTS = 200;

export interface FixedSlotSweepSummary {
  /** 표가 아직 없다(마이그레이션 전). 오류가 아니다. */
  readonly unavailable: boolean;
  /** 살아 있는지 본 활성 규칙 수. */
  readonly checked: number;
  /** 그중 만들 주가 있었던 규칙 수. */
  readonly scanned: number;
  readonly createdWeeks: number;
  readonly createdRuns: number;
  readonly skippedPastWeeks: number;
  /** 영구 실패로 건너뛴 주. */
  readonly failedWeeks: number;
  /** 일시 실패로 포인터를 되돌린 주(다음 시간에 다시 시도). */
  readonly retryWeeks: number;
  readonly ended: number;
  readonly lostRaces: number;
  /** 시간 예산이 다 돼 남은 규칙을 다음 시간으로 넘겼다. */
  readonly timedOut: boolean;
}

/**
 * 활성 규칙 **전부**를 본다 — 살아 있는지 확인하고, 창(이번 주 + 다음 주)이 덜 찼으면 채운다.
 * **던지지 않는다.**
 *
 * ★ 할 일이 없는 규칙도 **살아 있는지는 본다**(교차 검증 D6). 만들 주가 있을 때만 보면 파티 보관 ·
 *   묶음 보관 뒤에도 "고정" 배지가 최대 약 일주일 남는다. 판정 재료는 `loadLiveness` 가 규칙
 *   여럿 몫을 **한 번에** 모은다. 사람 쪽 사정(만든 사람 · 구성원 이탈)은 끝내는 사유가 아니라
 *   만들 때 보는 그 주의 건너뛰기다(3라운드 N2).
 * ★ 쿼리 수(할 일이 없는 시간): 활성 규칙 1 + 파티 1 + 묶음 1 = **3번**, 규칙 수와 무관하다.
 *   끝낼 규칙마다 UPDATE 1, 만들 주마다 사전 치우기(회차 키 조회) 1 + 구성원 1 + 캐릭터 2 +
 *   `createPartyRuns` 왕복이 더해진다.
 *   규칙은 수십 개 규모라 200개 상한에 닿을 일은 없지만, 닿으면 포인터 순이라 할 일이 많은 것부터 본다.
 * ★ 규칙끼리는 **순차**다. 한 규칙이 `createPartyRuns` 왕복 여러 번이고, 동시에 띄우면 크론
 *   함수의 DB 연결을 동기화 단계와 나눠 쓰게 된다.
 * ★ `deadlineMs` 를 넘기면 거기서 멈춘다 — 남은 규칙은 포인터가 그대로라 다음 시간에 잡힌다.
 * ⚠️ 크론 라우트는 동기화 단계가 예산(45초)을 다 쓰면 이 단계를 **그 시간 통째로 건너뛴다**(수용 —
 *    3라운드). 창이 이번 주 + 다음 주라 다음 주 런은 그다음 시간에 잡혀도 늦지 않고, 지나간 회차는
 *    `skip_past` 로 넘어갈 뿐 쌓이지 않는다. 동기화가 매시 45초를 넘는 상태가 이어지면 고정팟도
 *    멈춰 있으므로 크론 로그("시간 초과(다음 시간에 이어짐)" 가 찍힌 시간)로 드러난다.
 */
export async function materializeDueFixedSlots(
  now: Date = new Date(),
  deadlineMs: number | null = null,
): Promise<FixedSlotSweepSummary> {
  let checked = 0;
  let scanned = 0;
  let createdWeeks = 0;
  let createdRuns = 0;
  let skippedPastWeeks = 0;
  let failedWeeks = 0;
  let retryWeeks = 0;
  let ended = 0;
  let lostRaces = 0;
  let timedOut = false;
  let unavailable = false;

  try {
    const db = getAdminDb();
    const active = await db
      .from("party_fixed_slots")
      .select(SLOT_COLUMNS)
      .is("ended_at", null)
      .order("last_materialized_week_key", { ascending: true })
      .limit(MAX_SWEEP_SLOTS);
    if (isMissingFixedSlotSchema(active.error)) {
      unavailable = true;
    } else {
      const slots = unwrap(active, "활성 고정팟 조회").map(toRecord);
      const deps = serverDeps(db, await loadLiveness(db, slots));
      for (const slot of slots) {
        if (deadlineMs !== null && Date.now() >= deadlineMs) {
          timedOut = true;
          break;
        }
        checked += 1;
        const result = await materializeFixedSlot(deps, slot, now);
        if (result.hadWork) scanned += 1;
        createdWeeks += result.createdWeekKeys.length;
        createdRuns += result.createdRunCount;
        skippedPastWeeks += result.skippedPastWeeks;
        for (const failure of result.failedWeeks) {
          if (failure.retry) retryWeeks += 1;
          else failedWeeks += 1;
        }
        if (result.endedReason !== null) ended += 1;
        if (result.lostRace) lostRaces += 1;
      }
    }
  } catch (error) {
    console.warn(
      "[fixed-slots] 자동 생성 중단:",
      error instanceof Error ? `${error.name}: ${error.message}` : error,
    );
  }

  return {
    unavailable,
    checked,
    scanned,
    createdWeeks,
    createdRuns,
    skippedPastWeeks,
    failedWeeks,
    retryWeeks,
    ended,
    lostRaces,
    timedOut,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 입구 ③ — "고정 해제"
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 규칙을 끝내고, 그 규칙에 묶인 런 중 **첫 보스가 아직 시작하지 않은 회차**의 것을 치운다.
 *
 * ★ 권한: 그 파티의 **살아 있는 구성원이면 누구나**(발주 설계). 만든 사람만 풀 수 있으면
 *   만든 사람이 떠난 파티에서 규칙을 멈출 사람이 없다 — 크론은 그 규칙을 끝내지 않고 주마다
 *   건너뛰기만 기록한다(3라운드 N2: 다시 들어오면 이어진다). 그만두려면 남은 구성원이 풀어야 하고,
 *   이미 만들어진 다음 주 런도 그때 함께 치운다.
 * ★ 치우는 단위는 **저장된 회차 키**다(`unstartedOccurrenceRunIds` — 4라운드). 회차 키별로 "그 회차의
 *   가장 이른 시작 > 지금" 인 회차만 통째로 치운다. 주차 키로 묶으면 수 23:30 회차가 목 00:00 에서
 *   갈라지고(D1), 시각에서 회차를 계산하면 사람이 며칠 옮긴 블록이 옆 회차로 묶인다(N1 · R2 — 늦춰
 *   옮겨 이미 돈 블록 때문에 다음 주 블록이 "시작한 회차" 로 남았다). 런마다 `scheduled_at > now` 로
 *   자르면 21:00 회차를 21:30 에 풀었을 때 지금 돌고 있는 파티의 남은 보스가 사라진다.
 * ★ 조회는 `fixed_slot_id = 규칙 AND fixed_occurrence_week_key >= 지난 주차 키` 다. 지난 주차 회차까지
 *   보는 이유: 수 23:30 회차를 목 00:10 에 풀면 지금 도는 회차의 키는 지난 주차이고, 그 회차의 런을
 *   봐야 "이미 시작했다" 를 안다. 그보다 앞 회차는 원래 시각이 이미 일주일 넘게 지나 끝난 회차로 본다
 *   — 사람이 그 회차의 런을 미래로 크게 옮겨 두었다면 그것은 사람이 잡은 일정이라 해제가 건드리지 않는다.
 * ★ 컬럼이 없다(42703 — 마이그레이션 전)면 치울 런이 없는 것과 같다(그 키를 가진 런이 있을 수 없다).
 * ★ 대상은 규칙 id 가 찍힌 런 **전부**다 — 고정을 걸며 손으로 잡은 첫 주 런도 포함된다.
 * ★ 지우기·취소 판정은 `removePartyRuns` 그대로다 — 클리어·드랍이 붙은 런은 취소로 남는다.
 *   자동 생성의 치우기와 동시에 돌아도 견딘다(`removeRunsInChunks`).
 * ★ 지난 런과 기록은 건드리지 않는다. 그 런들의 `fixed_slot_id` 도 그대로 둔다(규칙이 끝났으므로
 *   시간표의 "고정" 배지는 저절로 사라진다 — `toFixedSlotBrief`).
 * ★ **멱등**이다. 이미 끝난 규칙이면 `alreadyEnded = true` 로 남은 미래 회차만 다시 치운다(해제와
 *   경합한 자동 생성이 남긴 것이 있을 수 있다).
 */
export async function endFixedSlot(
  userId: string,
  slotId: string,
  now: Date = new Date(),
): Promise<FixedSlotEndResponse> {
  const db = getAdminDb();

  const found = await db
    .from("party_fixed_slots")
    .select("id,party_id,ended_at")
    .eq("id", slotId)
    .limit(1);
  if (isMissingFixedSlotSchema(found.error)) throw fixedSlotNotFound();
  const slot = unwrap(found, "고정팟 조회")[0];
  if (slot === undefined) throw fixedSlotNotFound();

  try {
    await requirePartyMembership(db, userId, slot.party_id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      throw fixedSlotNotFound();
    }
    throw error;
  }

  let alreadyEnded = slot.ended_at !== null;
  if (!alreadyEnded) {
    const endedRows = unwrap(
      await db
        .from("party_fixed_slots")
        .update({ ended_at: now.toISOString() })
        .eq("id", slotId)
        .is("ended_at", null)
        .select("id"),
      "고정팟 해제",
    );
    // 0행 = 같은 순간 다른 사람이 먼저 풀었다. 결과는 같다.
    alreadyEnded = endedRows.length === 0;
  }

  // 보관된 파티의 런은 `removePartyRuns` 가 볼 수 없다(404). 규칙만 끝내고 돌려준다.
  const parties = unwrap(
    await db
      .from("parties")
      .select("archived_at")
      .eq("id", slot.party_id)
      .limit(1),
    "고정팟 파티 확인",
  );
  const partyAlive = parties[0] !== undefined && parties[0].archived_at === null;

  let deletedCount = 0;
  let cancelledCount = 0;
  let weekKeys: readonly WeekKey[] = [];
  if (partyAlive) {
    const result = await db
      .from("party_runs")
      .select("id,scheduled_at,fixed_occurrence_week_key,status,cancelled_at")
      .eq("fixed_slot_id", slotId)
      .gte("fixed_occurrence_week_key", shiftWeekKey(getWeekKey(now), -1));
    const runs = isMissingFixedSlotSchema(result.error)
      ? []
      : unwrap(result, "고정팟 런 조회");

    const removable = unstartedOccurrenceRunIds(
      runs.map((run) => ({
        id: run.id,
        occurrenceWeekKey: run.fixed_occurrence_week_key,
        scheduledAt: run.scheduled_at === null ? null : new Date(run.scheduled_at),
        cancelled: run.cancelled_at !== null || run.status === "cancelled",
      })),
      now,
    );

    if (removable.length > 0) {
      const removed = await removeRunsInChunks(db, userId, removable);
      deletedCount = removed.deletedCount;
      cancelledCount = removed.cancelledCount;
      weekKeys = removed.weekKeys;
    }
  }

  return {
    slotId,
    partyId: slot.party_id,
    alreadyEnded,
    deletedCount,
    cancelledCount,
    weekKeys,
  };
}
