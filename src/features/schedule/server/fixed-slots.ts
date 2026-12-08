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
 */

import { ApiError } from "@/features/auth/server/http";
import { isRetiredBoss } from "@/lib/boss-master";
import { DEFAULT_RUN_MINUTES } from "@/lib/domain/run-grouping";
import { getAdminDb, type AdminDb } from "@/lib/supabase/admin-db";
import { getWeekKey } from "@/lib/time/week";
import { shiftWeekKey } from "@/lib/time/week-key";
import type {
  BossDifficultyId,
  PartyId,
  PersonId,
  RunId,
  ScheduledRun,
  WeekKey,
} from "@/types/domain";

import {
  FIXED_SLOT_NO_CHARACTER_REASON,
  FIXED_SLOT_TRANSIENT_REASON,
  fixedSlotSkipReasonOf,
  fixedSlotTakenMessage,
  fixedSlotTimeOf,
  judgeFixedSlotLiveness,
  materializeFixedSlot,
  resolveFixedSlotCharacter,
  resolveFixedSlotWeek,
  unstartedOccurrenceRunIds,
  type FixedSlotCreateOutcome,
  type FixedSlotLiveness,
  type FixedSlotMaterializeDeps,
  type FixedSlotMaterializeResult,
  type FixedSlotSkipMode,
  type FixedSlotState,
} from "../lib/fixed-slot";
import type { FixedSlotEndResponse } from "../types";
import {
  createPartyRuns,
  fetchMyRunCharacters,
  loadMyRunCharacterId,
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

function fixedSlotsUnavailable(): ApiError {
  return ApiError.badRequest(
    "고정팟 기능이 아직 준비되지 않았습니다(데이터베이스 업데이트 대기 중). 고정 체크를 끄고 이번 주만 등록해 주세요.",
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
  slot: FixedSlotRecord,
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
  if (isMissingFixedSlotSchema(result.error)) throw fixedSlotsUnavailable();
  const existing = unwrap(result, "고정팟 표 확인")[0];
  if (existing !== undefined) throw fixedSlotTaken(existing);
}

/** 고정팟 참가자가 비었다 — 빈 목록과 "구성원이 아닌 사람만" 을 가른다(사람이 고칠 것이 다르다). */
function noFixedParticipants(requested: readonly string[]): ApiError {
  return ApiError.badRequest(
    requested.length === 0
      ? "고정팟은 함께 갈 사람을 한 명 이상 골라야 잡을 수 있습니다. 참여자를 고른 뒤 다시 등록해 주세요."
      : "고른 참여자가 지금 이 파티의 구성원이 아닙니다. 구성원 중에서 한 명 이상 골라 다시 등록해 주세요.",
  );
}

/** 고른 사람 ∩ 지금 구성원(고른 순서 · 중복은 접는다). 비면 400. */
async function fixedParticipantsOf(
  db: AdminDb,
  partyId: PartyId,
  requested: readonly PersonId[],
): Promise<readonly PersonId[]> {
  const members = await loadCurrentMemberIds(db, partyId);
  const kept = unique(requested).filter((personId) => members.has(personId));
  if (kept.length === 0) throw noFixedParticipants(requested);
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

export interface CreateFixedSlotInput {
  readonly partyId: PartyId;
  readonly bundleId: string;
  readonly characterId: string;
  /** 등록 창이 보낸 시작 시각. 요일·시각과 기준 주차가 여기서 나온다. */
  readonly scheduledAt: Date;
  readonly participantPersonIds: readonly PersonId[];
  /** `createPartyRuns` 가 방금 만든 이번 주 런(보스 순서 그대로). */
  readonly runs: readonly ScheduledRun[];
}

export interface CreatedFixedSlot {
  readonly slotId: string;
  readonly materialized: FixedSlotMaterializeResult;
}

/**
 * 규칙을 저장하고, 이번 주 런에 규칙 id 를 찍고, 창을 채운다.
 *
 * ★ 보스 순서는 **방금 만든 런의 순서**에서 읽는다 — 요청 본문이 아니라. `createPartyRuns`
 *   가 중복을 접고 검증한 뒤의 목록이라, 다음 주에 같은 목록을 넘기면 같은 결과가 나온다.
 * ★ 기준 주차(`anchor`)와 포인터는 **그 시각이 속한 주**다. 지난 주에 잡은 일정을 고정하면
 *   이번 주가 곧 "다음" 이고, 다음 주에 잡은 일정을 고정하면 시간이 그 주를 지나야 일이 생긴다.
 *   첫 주 런의 회차 키도 이 값이다(연결 UPDATE 가 `fixed_slot_id` 와 함께 찍는다 — DB 짝 CHECK).
 * ★ 저장하는 참가자는 **고른 사람 ∩ 지금 구성원**이다(4라운드 R4 — `fixedParticipantsOf`). 라우트가
 *   런을 만들기 전에 같은 판정으로 걸렀으므로 여기서 비는 것은 그 사이 구성원이 바뀐 경합뿐이고, 그때는
 *   400 으로 저장하지 않는다(런은 한 번짜리로 남는다 — 아래).
 * ★ 규칙 저장이 실패하면 런은 **한 번짜리 일정으로 남는다**(이미 만들어졌다). 호출자가 그것을
 *   사용자에게 말한다 — 조용히 지우지 않는다(지우는 것도 실패할 수 있고, 그러면 더 나쁜 상태다).
 *   같은 묶음에 활성 규칙이 이미 있어 막힌 경우(23505)도 같다 — 문장만 그 사실을 말한다.
 */
export async function createFixedSlotForRuns(
  userId: string,
  input: CreateFixedSlotInput,
  now: Date = new Date(),
): Promise<CreatedFixedSlot> {
  const db = getAdminDb();
  const bossDifficultyIds = unique(input.runs.map((run) => run.bossDifficultyId));
  const runIds = input.runs.map((run) => run.runId);
  if (bossDifficultyIds.length === 0 || runIds.length === 0) {
    throw ApiError.badRequest("고정할 일정이 없습니다.");
  }
  const time = fixedSlotTimeOf(input.scheduledAt);
  const anchorWeekKey = getWeekKey(input.scheduledAt);
  const participantPersonIds = await fixedParticipantsOf(
    db,
    input.partyId,
    input.participantPersonIds,
  );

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
      last_materialized_week_key: anchorWeekKey,
    })
    .select(SLOT_COLUMNS);
  if (isMissingFixedSlotSchema(inserted.error)) throw fixedSlotsUnavailable();
  if (isUniqueViolation(inserted.error)) {
    throw await takenBundleError(db, input.bundleId);
  }
  const row = unwrap(inserted, "고정팟 저장")[0];
  if (row === undefined) throw ApiError.internal();
  const slot = toRecord(row);

  /*
    ★ 첫 주 연결 — 규칙 id 와 **회차 키(= anchor)** 를 함께 찍는다(DB 짝 CHECK: 규칙 id 만 있고 키가
      없는 런은 거부된다). 이 런들도 해제 · 치우기가 키로 찾는다.
    ★ 첫 주 연결이 실패하면 **방금 저장한 규칙을 지운다.** 호출자는 "고정은 저장되지 않았다" 고
      말하는데 규칙 행이 살아 있으면, 다음 시간 크론이 사용자가 고정한 적 없다고 들은 일정을
      만들어 낸다. 지우기도 실패하면 원문을 로그에 남긴다(그때는 사람이 치운다).
    ★ 컬럼이 없다(42703 · PGRST204 — 마이그레이션 전)면 같은 길로 지우고 "아직 준비되지 않았다" 로 접는다.
  */
  const stamped = await db
    .from("party_runs")
    .update({ fixed_slot_id: slot.id, fixed_occurrence_week_key: anchorWeekKey })
    .in("id", runIds)
    .select("id");
  if (stamped.error !== null) {
    const rolledBack = await db
      .from("party_fixed_slots")
      .delete()
      .eq("id", slot.id);
    if (rolledBack.error !== null) {
      console.error(
        `[fixed-slots] 첫 주 연결 실패 뒤 규칙 ${slot.id} 를 지우지 못했습니다: ${rolledBack.error.message}`,
      );
    }
    if (isMissingFixedSlotSchema(stamped.error)) throw fixedSlotsUnavailable();
    unwrap(stamped, "고정팟 첫 주 연결");
  }

  const materialized = await materializeFixedSlot(
    serverDeps(db, null),
    slot,
    now,
  );
  return { slotId: slot.id, materialized };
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
