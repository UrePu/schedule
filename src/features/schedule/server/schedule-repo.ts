import "server-only";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 일정 화면의 **유일한 DB 접근 지점**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 읽기 경로가 둘인 이유 — service_role 은 브라우저로 나갈 수 없다.
 *
 *   서버 컴포넌트(`/parties/page.tsx`)  ──직접 import──▶ 이 파일 ──▶ Supabase
 *   클라이언트(`ScheduleWorkspace`)      ──fetch()──▶ Route Handler ──▶ 이 파일
 *
 * 그래서 조회·권한 판정 로직은 **여기 한 곳에만** 있고, 컴포넌트가 보는 시그니처는
 * `data/schedule-queries.ts` 가 그대로 유지한다.
 *
 * ── 가시성 모델 (CLAUDE.md §2.1 · DB-SCHEMA 난제 1) ──────────────────────────
 * 인증 모델이 "서버 전용 쓰기 + RLS 전면 차단"이라 `auth.uid()` 는 **항상 null** 이다.
 * 우리 세션은 `readSession()` 이 주는 서명 쿠키뿐이므로, 열람 범위 판정은 DB 가 아니라
 * 이 파일이 한다. 그래서 모든 읽기 함수가 `viewerUserId: string | null` 을 **첫 인자로**
 * 받는다. Route Handler 와 서버 컴포넌트가 각자 `readSession()` 으로 채운다.
 *
 * ── 로직을 앱에 다시 구현하지 않는다 ─────────────────────────────────────────
 * 결정석 분배는 DB 함수(`distribute_meso`)를 호출한다. 웹과 카톡 봇이 **같은 답**을
 * 내야 하므로 구현은 DB 에 하나만 있어야 한다.
 */

import { ApiError } from "@/features/auth/server/http";
/*
 * ★ 2026-09-28 — `enqueueRunsCreatedNotice` import 가 **없어졌다.** 알림(푸시) 기능이
 *   삭제되면서 그 함수는 인자를 버리고 0 을 돌려주는 껍데기가 됐고, 껍데기를 계속
 *   부르면 다음 사람이 "여기서 알림이 나간다"고 읽는다. 호출이 하는 일이 없다는 사실은
 *   주석이 아니라 **호출이 없다는 것**으로 적는 편이 정확하다.
 */
import { loadPlanPartySizes } from "@/features/boss-plans/server/sync-scheduler";
import { getBossEntryMap, isRetiredBoss } from "@/lib/boss-master";
import {
  normalizePartySize,
  resolveBossDuration,
  type CharacterBossDuration,
  type CharacterBossMinutes,
} from "@/lib/domain/boss-duration-estimate";
import {
  buildPartyTitle,
  findStaleBossMentions,
} from "@/lib/domain/party-title";
import {
  DEFAULT_RUN_MINUTES,
  groupConsecutiveRuns,
  RUN_DURATION_MAX,
  RUN_DURATION_MIN,
} from "@/lib/domain/run-grouping";
import { getAdminDb, type AdminDb } from "@/lib/supabase/admin-db";
import { formatKst, getWeekKey } from "@/lib/time/week";
import type { Database } from "@/types/database";
import type {
  BossCatalogEntry,
  CreatePartyInput,
  CreateRunBundleInput,
  CreateRunInput,
  GuestBlockReason,
  GuestManageState,
  GuestNameInput,
  MesoOrUnknown,
  Party,
  PartyBoss,
  PartyBossBrief,
  PartyId,
  PartyMember,
  PartyMemberBrief,
  Person,
  PersonId,
  RunCharacterOption,
  RunDurationShift,
  RunId,
  RunParticipant,
  RunRemovalOutcome,
  RunStatus,
  SaveRunSignupInput,
  ScheduledRun,
  SetPartyBossesInput,
  UpdatePartyCharacterInput,
  UpdatePartyRosterInput,
  UpdateRunInput,
  WeekKey,
} from "@/types/domain";

import { crystalShareMeso } from "../lib/crystal";
import { toFixedSlotBrief, toFixedSlotSkipNote } from "../lib/fixed-slot";
import {
  candidateClearLabels,
  candidateClearNote,
  classifyRunClear,
  clearReleasePatch,
  clearScopeWord,
  shouldBlockCharacterChange,
  type RunCycleTarget,
} from "../lib/run-clear-relation";
import type {
  BundleMemberCharacterWire,
  BundleOptionWire,
  BundleShareInput,
  ChangeRunParticipantCharacterBody,
  ChangeRunParticipantCharacterResult,
  FixedSlotBrief,
  FixedSlotBundleBrief,
  GuestDeleteResult,
  GuestManageSnapshot,
  PartyBundleBossWire,
  PartyBundleMemberWire,
  PartyBundleWire,
  PartySharesPayload,
  RunCharacterCandidate,
  RunShareParticipantWire,
  RunSharesPayload,
  SaveBundleBody,
} from "../types";
import { loadCycleClears } from "./run-cycle-clears";
import { withJosa } from "@/lib/text/josa";

// ─────────────────────────────────────────────────────────────────────────────
// 공통
// ─────────────────────────────────────────────────────────────────────────────

/** PostgREST 에러의 최소 모양. `code` 로 "스키마가 아직 없다"를 가려낸다. */
interface QueryError {
  readonly message: string;
  readonly code?: string;
}

/** PostgREST 응답의 최소 모양. `PostgrestSingleResponse<T>` 가 그대로 들어온다. */
interface QueryResult<T> {
  readonly data: T | null;
  readonly error: QueryError | null;
}

/**
 * 쿼리 실패를 **우리 문구**로 접는다.
 * 원문 메시지는 서버 로그로만 나간다 — PostgREST 에러에는 스키마 구조가 그대로 들어 있다.
 */
function unwrap<T>(result: QueryResult<T>, context: string): T {
  if (result.error !== null) {
    console.error(`[schedule-repo] ${context}: ${result.error.message}`);
    throw ApiError.internal();
  }
  if (result.data === null) {
    console.error(`[schedule-repo] ${context}: 응답 본문이 비어 있습니다.`);
    throw ApiError.internal();
  }
  return result.data;
}

/**
 * 볼 수 없는 파티는 **존재 여부도 알리지 않는다** — 403 은 "그 파티는 있다"는 정보를 준다.
 * 비공개 파티 목록을 id 로 훑어 낼 수 있게 되므로 404 로 통일한다.
 */
function partyNotVisible(): ApiError {
  return new ApiError(
    "bad_request",
    "파티를 찾을 수 없거나 열람 권한이 없습니다.",
    404,
  );
}

function notPartyMember(): ApiError {
  return new ApiError(
    "bad_request",
    "이 파티의 구성원만 편집할 수 있습니다.",
    403,
  );
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

// ─────────────────────────────────────────────────────────────────────────────
// 마이그레이션 22 미적용 대응 — 읽기는 폴백, 쓰기는 읽을 수 있는 문장
// ─────────────────────────────────────────────────────────────────────────────
/**
 * 보스 목록 기능이 들어 있는 마이그레이션이 이 저장소에서 **아직 라이브에 적용되지 않은
 * 상태로 배포될 수 있다**(이 환경에 DDL 경로가 없다). 그 상태에서 `/parties` 가 통째로
 * 죽으면 안 된다 — 보스 목록은 새 기능이고, 구성원과 일정은 그것 없이도 성립한다.
 *
 * 그래서:
 *   · 읽기 → 빈 목록 + `short_name` 대신 보스 전체 이름 (기능만 조용히 빠진다)
 *   · 쓰기 → **400 + 무엇을 하면 되는지 적힌 한국어 문장** (500 이면 로그에만 남는다)
 *
 * ⚠️ **2026-10-16 — 탐침 대상이 `party_bosses` 에서 `party_bundles` 로 옮겨졌다.**
 *   보스 목록의 축이 파티 → **묶음**으로 바뀌었고(마이그레이션 `20261016140000`),
 *   `party_bundles` 가 있으면 그보다 앞선 마이그레이션(`party_bosses` ·
 *   `boss_difficulties.short_name` · `parties.name_is_custom`)은 전부 적용돼 있다.
 *   즉 **탐침 하나가 더 강한 판정**이 됐고, 거기에 "보스별 소요 시간 컬럼"까지 포함된다
 *   (`party_bundle_bosses.duration_minutes` 는 표와 함께 태어나므로 "표는 있는데 컬럼은
 *   없는" 중간 상태가 **구조적으로 불가능**하다 — 그래서 옛 `partyBossDurationFeature`
 *   플래그는 없앴다).
 * 적용 뒤에는 프로세스를 다시 띄우면 `null` 에서 출발해 다시 집는다.
 */
let partyBossFeature: boolean | null = null;

/** "그런 테이블 없음". 42P01 = undefined_table, PGRST205 = 스키마 캐시에 없는 테이블. */
function isMissingRelation(error: QueryError | null): boolean {
  return (
    error !== null && (error.code === "42P01" || error.code === "PGRST205")
  );
}

/** "그런 컬럼 없음". 42703 = undefined_column. */
function isUndefinedColumn(error: QueryError | null): boolean {
  return error !== null && error.code === "42703";
}

/** "그런 함수 없음". PGRST202 = 스키마 캐시에 없는 함수. */
function isMissingFunction(error: QueryError | null): boolean {
  return error !== null && error.code === "PGRST202";
}

async function hasPartyBossFeature(db: AdminDb): Promise<boolean> {
  if (partyBossFeature !== null) return partyBossFeature;

  const probe = await db.from("party_bundles").select("id").limit(1);
  partyBossFeature = !isMissingRelation(probe.error);
  if (!partyBossFeature) {
    console.warn(
      "[schedule-repo] party_bundles 테이블이 없습니다. " +
        "20261016140000_party_bundles.sql 미적용으로 보고 " +
        "파티 보스 목록을 비활성화합니다(줄임말 대신 보스 전체 이름을 씁니다).",
    );
  }
  return partyBossFeature;
}

function partyBossFeatureUnavailable(): ApiError {
  return ApiError.badRequest(
    "보스 묶음 기능이 아직 데이터베이스에 적용되지 않았습니다. " +
      "supabase/migrations/20261016140000_party_bundles.sql 을 적용해 주세요.",
  );
}

/*
 * ★ `loadBossShortNames()` 는 없앴다. 줄임말은 `boss_difficulties.short_name` 을
 *   매번 78행씩 읽어 왔지만, 이제 시드 마이그레이션에서 생성한 코드 상수
 *   (`@/lib/boss-master`)가 같은 값을 왕복 없이 준다. 마이그레이션 미적용 대비
 *   폴백(줄임말 자리에 보스 전체 이름)은 상수 쪽 `shortName ?? koreanName` 이
 *   그대로 이어받는다.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 트리거가 채우는 관리 번호 (§1.4)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * BEFORE INSERT 트리거가 채우는 컬럼을 **선택 항목으로 되돌린** 삽입 타입.
 *
 * 생성 타입(`src/types/database.ts`)이 `member_no` / `run_no` 를 **필수**로 표시하는 이유는
 * 두 컬럼이 `NOT NULL` 인데 **DB 기본값이 없기** 때문이다. 타입 생성기는 트리거의 존재를
 * 모른다. 실제로 값을 채우는 것은
 *   `party_participants_assign_member_no()` / `party_runs_assign_run_no()`
 * 이고, 두 함수 모두 `pg_advisory_xact_lock` 을 잡은 뒤 `max + 1` 을 넣는다.
 *
 * ★ **값을 절대 넘기지 않는다.** 두 트리거의 첫 줄이
 *   `if new.member_no is not null then return new;  -- 명시 지정은 존중한다`
 *   라서, 자리 채우기용 숫자를 넣으면 **그 값이 그대로 저장된다.** 앱이 `max` 를 읽고
 *   넣는 방식도 조회와 삽입 사이가 열려 있어 동시 편집에서 유니크 위반이 난다.
 *   번호를 정하는 주체는 언제나 **트리거 하나**여야 §1.4(재배열·재사용 금지, 신규 max+1)가
 *   웹·봇·초대 링크 어느 경로로 들어와도 똑같이 성립한다.
 *
 * 마이그레이션 추가는 이번 작업 범위 밖이라 타입 쪽에서 좁게 해결한다.
 */
type TriggerAssigned<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

type ParticipantInsert =
  Database["public"]["Tables"]["party_participants"]["Insert"];
/** `member_no` 는 트리거가 넣는다. 이 타입으로 만든 행에는 그 키가 아예 없다. */
type ParticipantSeed = TriggerAssigned<ParticipantInsert, "member_no">;

type PartyRunInsert = Database["public"]["Tables"]["party_runs"]["Insert"];
/** `run_no` 는 트리거가, `week_key` 는 생성 컬럼이 채운다. 둘 다 넘기지 않는다. */
type PartyRunSeed = TriggerAssigned<PartyRunInsert, "run_no">;

/** `created_at` → `id` 순. 시드가 같은 시각이어도 순서가 흔들리지 않는다. */
function compareByCreatedThenId(
  a: { readonly createdAt: string; readonly id: string },
  b: { readonly createdAt: string; readonly id: string },
): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

// ─────────────────────────────────────────────────────────────────────────────
// 가시성 판정
// ─────────────────────────────────────────────────────────────────────────────

/** 공개 파티 id. `v_public_party_board` 는 이미 `archived_at is null` 을 걸러 준다. */
async function loadPublicPartyIds(db: AdminDb): Promise<Set<PartyId>> {
  const rows = unwrap(
    await db.from("v_public_party_board").select("id"),
    "공개 파티 목록 조회",
  );
  const ids = new Set<PartyId>();
  for (const row of rows) {
    if (row.id !== null) ids.add(row.id);
  }
  return ids;
}

/** 내가 **아직 나가지 않은** 파티 id. 비로그인은 빈 집합이다. */
async function loadMyPartyIds(
  db: AdminDb,
  viewerUserId: string | null,
): Promise<Set<PartyId>> {
  if (viewerUserId === null) return new Set<PartyId>();
  const rows = unwrap(
    await db
      .from("party_participants")
      .select("party_id")
      .eq("user_id", viewerUserId)
      .is("left_at", null),
    "내 파티 목록 조회",
  );
  return new Set(rows.map((row) => row.party_id));
}

/**
 * 그 파티가 이 열람자에게 보이는가.
 * 보관(`archived_at`)된 파티는 내가 속해 있어도 목록에서 빠지므로 여기서도 제외한다.
 */
async function assertPartyVisible(
  db: AdminDb,
  viewerUserId: string | null,
  partyId: PartyId,
): Promise<void> {
  /*
   * ★ 세 조회를 **동시에** 띄운다 (2026-08-18 성능 작업).
   *   예전에는 `공개 목록 → 참가 여부 → 보관 여부` 직렬 3단이었고, 이 함수는
   *   `/parties` 첫 진입에서 구성원·파티 보스 조회가 **각각** 부른다. 원격
   *   Supabase 왕복 1회 ≈ 78ms 이므로 직렬 3단은 그 자체로 ~230ms 다.
   *
   *   ⚠️ **판정은 한 글자도 바뀌지 않는다.** 아래 if 순서가 예전 코드의 조기 반환
   *      순서와 같고, 각 조회는 서로의 결과를 쓰지 않는다. 달라지는 것은 "공개
   *      파티였다면 하지 않았을 조회 두 번"이 함께 나간다는 점뿐인데, 그 둘은
   *      service_role 내부 조회이고 결과는 버려진다.
   *   ⚠️ 비로그인은 참가 조회를 **띄우지 않는다.** `user_id` 가 null 이면 조건이
   *      성립하지 않아 의미가 없고, 예전 코드도 그 지점에서 곧장 거절했다.
   */
  const [publicIds, membership, alive] = await Promise.all([
    loadPublicPartyIds(db),
    viewerUserId === null
      ? Promise.resolve([] as { id: string }[])
      : (async () =>
          unwrap(
            await db
              .from("party_participants")
              .select("id")
              .eq("party_id", partyId)
              .eq("user_id", viewerUserId)
              .is("left_at", null)
              .limit(1),
            "파티 참가 여부 확인",
          ))(),
    (async () =>
      unwrap(
        await db
          .from("parties")
          .select("id")
          .eq("id", partyId)
          .is("archived_at", null)
          .limit(1),
        "파티 보관 여부 확인",
      ))(),
  ]);

  if (publicIds.has(partyId)) return;
  if (viewerUserId === null) throw partyNotVisible();
  if (membership.length === 0) throw partyNotVisible();
  if (alive.length === 0) throw partyNotVisible();
}

/**
 * 쓰기 전 검사 — 요청자가 그 파티의 살아 있는 참가자인지. 참가자 id 를 돌려준다.
 *
 * ★ export 는 고정팟(`server/fixed-slots.ts`)이 **같은 판정**을 쓰기 위해서다(2026-12-08).
 *   "그 파티 구성원이면 누구나" 를 두 번 구현하면 한쪽만 고쳐지는 날이 온다.
 */
export async function requirePartyMembership(
  db: AdminDb,
  userId: string,
  partyId: PartyId,
): Promise<string> {
  const rows = unwrap(
    await db
      .from("party_participants")
      .select("id")
      .eq("party_id", partyId)
      .eq("user_id", userId)
      .is("left_at", null)
      .limit(1),
    "파티 편집 권한 확인",
  );
  const participantId = rows[0]?.id;
  if (participantId === undefined) throw notPartyMember();
  return participantId;
}

// ─────────────────────────────────────────────────────────────────────────────
// 캐릭터 — 일정에 데려갈 대상
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 일정에 데려갈 수 있는 내 캐릭터.
 *
 * ★ **`is_tracked = true` 인 것만** 후보다 (§2.1.1). 추적하지 않는 캐릭터는 인게임
 *   스케줄러와 동기화되지 않으므로 클리어·결정석 집계가 성립하지 않는다. 후보를 넓히면
 *   "일정은 잡혔는데 수익에는 영영 안 잡히는" 캐릭터가 생긴다.
 *
 * 비로그인은 빈 배열이다 — 쓰기 자체가 불가능하므로 에러가 아니라 정상 상태다.
 */
export async function fetchMyRunCharacters(
  viewerUserId: string | null,
): Promise<readonly RunCharacterOption[]> {
  if (viewerUserId === null) return [];
  const db = getAdminDb();

  const rows = await loadRunCharacterRows(db, viewerUserId);

  const minutesByCharacter = await loadCharacterBossMinutes(
    db,
    rows.map((row) => row.id),
  );

  return rows.map((row): RunCharacterOption => ({
    characterId: row.id,
    name: row.character_name,
    worldName: row.world_name,
    className: row.character_class,
    level: row.character_level,
    isMain: row.is_main,
    bossMinutes: minutesByCharacter.get(row.id) ?? NO_CHARACTER_MINUTES,
  }));
}

/**
 * **그 사람이 일정에 데려갈 수 있는 캐릭터** — 후보의 정의는 여기 한 곳이다.
 *
 * 내 캐릭터 목록(`fetchMyRunCharacters`)과 파티원 줄의 후보(`fetchRunParticipantCharacters`)가
 * 같은 행을 읽는다. 후보가 갈리면 한 화면이 고를 수 있다고 보여 준 캐릭터를 쓰기 가드가
 * 거절한다. 쓰기 가드(`requireOwnedTrackedCharacter`)도 같은 두 조건이다.
 *
 * ★ `image_url` 까지 함께 읽어도 왕복은 그대로 한 번이다. 키 · ocid · 계정 ref 는 **읽지
 *   않는다** — 안 읽은 값은 어떤 매핑 실수로도 응답에 실리지 않는다.
 */
async function loadRunCharacterRows(db: AdminDb, userId: string) {
  const rows = unwrap(
    await db
      .from("characters")
      .select(
        "id,character_name,world_name,character_class,character_level,is_main,image_url",
      )
      .eq("user_id", userId)
      .eq("is_tracked", true)
      /*
        [선택] 넥슨 목록에서 사라진 캐릭터는 고를 수 없다. 월드 리프는 편도라
        (발주 2026-09-14 — 특히 챌린저스는 시즌이 끝나면 캐릭터 자체가 없어진다)
        그 캐릭터로 잡은 일정은 영영 들어갈 수 없는 약속이 된다. `is_tracked` 를
        자동으로 끄지 않는 이유는 `boss-plan-repo.fetchTrackedChecklistCharacters` 참고.
      */
      .is("missing_since", null),
    "일정용 캐릭터 목록 조회",
  );

  return [...rows].sort(
    (a, b) =>
      // 본캐가 맨 앞(§2.1 — 표시 정체성), 그 다음 레벨 내림차순.
      Number(b.is_main) - Number(a.is_main) ||
      (b.character_level ?? 0) - (a.character_level ?? 0) ||
      // `localeCompare` 는 ICU 버전이 서버/브라우저에서 달라 정렬이 갈릴 수 있다.
      (a.character_name < b.character_name
        ? -1
        : a.character_name > b.character_name
          ? 1
          : 0),
  );
}

const NO_CHARACTER_MINUTES: CharacterBossMinutes = Object.freeze({});

/**
 * 캐릭터별로 **사람이 고쳐 둔** 소요 시간 **전부**(분 + 그 줄의 인원) ← `character_boss_plans.duration_minutes`.
 *
 * ★ **읽는 곳이 여럿이고 같은 함수를 쓴다** — 런 생성의 참여자 층(`buildRunDurationParticipants`,
 *   가는 사람들의 캐릭터 전부), 일정 잡기 창의 내 캐릭터(`fetchMyRunCharacters`), 묶음 목록의
 *   구성원 재료(`fetchPartyBundles` · `fetchMyBundles`). 필터가 두 벌이면 미리보기와 저장이
 *   갈라진다(`resolveBossDuration` 머리말).
 * ★ **보스로 거르지 않는다** — 캐릭터 세기 k 를 그 캐릭터의 모든 줄에서 읽기 때문이다
 *   (`boss-duration-estimate` 머리말 3절). 예전의 보스 필터 인자는 그래서 없앴다.
 * ★ `is_active` 를 보지 않는다. 계획에서 잠시 끈 보스라도 사람이 적어 둔 분은 그 캐릭터의
 *   사실이다(봇 `fetchRemainingBosses` · 체크리스트 `loadBossMinutesByUser` 와 같은 범위).
 * ★ `null` 행은 싣지 않는다 — "추정을 따름"은 키가 없는 것으로 표현한다.
 * ★ 왕복은 **한 번**이다(보스마다 묻지 않는다).
 */
async function loadCharacterBossMinutes(
  db: AdminDb,
  characterIds: readonly string[],
): Promise<ReadonlyMap<string, CharacterBossMinutes>> {
  if (characterIds.length === 0) return new Map();
  const rows = unwrap(
    await db
      .from("character_boss_plans")
      .select("character_id,boss_difficulty_id,duration_minutes,default_party_size")
      .in("character_id", [...characterIds])
      .not("duration_minutes", "is", null),
    "캐릭터별 보스 소요 시간 조회",
  );

  /*
    ★ 분과 **그 줄의 인원**(`default_party_size`)을 함께 싣는다 — 그 분은 그 인원으로 친
      시간이라 혼자 배율은 20×110/(분 × 인원)이다(`boss-duration-estimate` 머리말 3절,
      발주자 제보 2026-10-21 "3인이라고 표시 되어있는데 왜이러는거임?").
  */
  const byCharacter = new Map<string, Record<string, CharacterBossDuration>>();
  for (const row of rows) {
    if (row.duration_minutes === null) continue;
    const entry = byCharacter.get(row.character_id) ?? {};
    entry[row.boss_difficulty_id] = {
      minutes: row.duration_minutes,
      partySize: normalizePartySize(row.default_party_size),
    };
    byCharacter.set(row.character_id, entry);
  }
  return byCharacter;
}

/**
 * 그 캐릭터가 **이 사용자 것이고 추적 중인지** 확인한다.
 *
 * ★ 두 조건을 한 쿼리에 함께 건다. 소유만 확인하고 추적을 빼면, 화면이 주지 않는 값을
 *   API 로 직접 보내 추적하지 않는 캐릭터를 일정에 넣을 수 있다 — 그 캐릭터는 동기화
 *   대상이 아니라 결정석 집계에서 영원히 빠진다.
 * ★ **남의 캐릭터는 404 가 아니라 400 이다.** 이 값은 사용자가 고른 목록에서 오므로
 *   존재 여부를 숨길 이유가 없고, 화면이 "목록을 새로 불러오라"고 안내해야 한다.
 */
async function requireOwnedTrackedCharacter(
  db: AdminDb,
  userId: string,
  characterId: string,
  /** 파티원 줄을 고칠 때의 문구. 기본 문구의 "내 추적 캐릭터" 는 그 자리에서 거짓이다. */
  notOwnedMessage = "내 추적 캐릭터가 아니거나, 넥슨 목록에서 더 이상 보이지 않는 캐릭터입니다. 캐릭터 목록을 새로 불러와 주세요.",
): Promise<string> {
  const owned = await findOwnedTrackedCharacter(db, userId, characterId);
  if (owned === null) {
    throw ApiError.badRequest(notOwnedMessage);
  }
  return owned;
}

/** 위 판정의 **거절하지 않는** 쪽. 없으면 `null`. 빠지기처럼 캐릭터가 본론이 아닌 자리에서 쓴다. */
async function findOwnedTrackedCharacter(
  db: AdminDb,
  userId: string,
  characterId: string,
): Promise<string | null> {
  const rows = unwrap(
    await db
      .from("characters")
      .select("id")
      .eq("id", characterId)
      .eq("user_id", userId)
      .eq("is_tracked", true)
      /*
        [쓰기 가드] 사라진 캐릭터는 **앞으로의 약속에 새로 붙일 수 없다.** 이 가드의
        호출부(파티 자리 지정 · 일정 생성 · 참가 신청 · 일정 상세의 캐릭터 변경)는 전부
        미래 시점이고 과거 기록의 정정 경로가 아니다 — 과거 정정은
        `income-repo.updateClearCharacter` 가 따로 맡으며 그쪽은 일부러 열어 두었다.
        ⚠️ 파티 자리에서 **빼는 것**은 `characterId === null` 이라 이 가드를 아예 거치지
           않는다. 즉 이미 붙어 있는 유령을 떼어 낼 길은 막히지 않는다.
      */
      .is("missing_since", null)
      .limit(1),
    "캐릭터 소유 확인",
  );
  return rows[0]?.id ?? null;
}

/**
 * 캐릭터 id → 표시에 필요한 값(이름 · 월드 · **본캐 여부**).
 *
 * ★ `is_main` 을 반드시 함께 읽는다. 본캐/부캐 구분이 없으면 `더저(더저)` 처럼 정보
 *   없는 괄호가 붙는다 — 판정 규칙은 `lib/domain/participant-label.ts` 가 소유하고
 *   이 함수는 그 판정에 필요한 재료만 모은다.
 * ★ 조회 대상이 없으면 **쿼리를 보내지 않는다.** `in()` 에 빈 배열을 주면 왕복만 낭비된다.
 */
interface CharacterLabelRow {
  readonly characterName: string;
  readonly worldName: string | null;
  readonly isMain: boolean;
}

async function loadCharacterLabels(
  db: AdminDb,
  characterIds: readonly string[],
): Promise<Map<string, CharacterLabelRow>> {
  const byId = new Map<string, CharacterLabelRow>();
  const ids = unique(characterIds);
  if (ids.length === 0) return byId;

  const rows = unwrap(
    await db
      .from("characters")
      .select("id,character_name,world_name,is_main")
      .in("id", ids),
    "참여 캐릭터 조회",
  );
  for (const row of rows) {
    byId.set(row.id, {
      characterName: row.character_name,
      worldName: row.world_name,
      isMain: row.is_main,
    });
  }
  return byId;
}

// ─────────────────────────────────────────────────────────────────────────────
// 런 참가자 — **캐릭터까지** 함께 읽는다
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 런별 참가 의사 + 그 사람이 데려가는 캐릭터.
 *
 * 왜 캐릭터를 굳이 붙이는가: 주간 결정석 12개 상한이 **캐릭터당**이라(§1) 사람 이름만
 * 있는 목록은 수익을 계산할 수 없다. `run_signups.character_id` 는 처음부터 있었고
 * 화면이 그것을 읽지 않고 있었을 뿐이다.
 *
 * ★ **비로그인에게는 빈 목록이다.** 공개 파티의 시간표는 비로그인도 보지만, 그 설계된
 *   공개면은 `v_public_party_runs`(런 자체)까지이고 **누가 어느 캐릭터로 가는지는
 *   거기에 없다.** 요구사항("참가자 목록에 캐릭터 이름을 표시")은 관련된 사람들을 위한
 *   것이지 공개면을 넓히라는 것이 아니므로, 열람자가 없으면 조회 자체를 하지 않는다.
 *   에러가 아니라 정상적인 빈 상태이며, 비로그인 페이지의 왕복 3회도 함께 사라진다.
 *
 * ⚠️ `character_id` 는 `on delete set null` 이라 캐릭터가 지워지면 **행은 남고 값만
 *    비는** 상태가 정상적으로 존재한다. 없는 것을 에러로 그리지 않는다.
 */
async function loadRunParticipants(
  db: AdminDb,
  viewerUserId: string | null,
  runIds: readonly string[],
): Promise<Map<string, RunParticipant[]>> {
  const byRun = new Map<string, RunParticipant[]>();
  if (viewerUserId === null || runIds.length === 0) return byRun;

  const signups = unwrap(
    await db
      .from("run_signups")
      .select("id,run_id,participant_id,status,character_id")
      .in("run_id", [...runIds]),
    "런 참가자 조회",
  );
  if (signups.length === 0) return byRun;

  const participantIds = unique(signups.map((row) => row.participant_id));

  const participantRows = unwrap(
    await db
      .from("party_participants")
      /*
        ★ **`character_id` 를 함께 읽는다** (2026-08-20).
          런에 캐릭터를 따로 고르지 않았어도 **파티에 데려가는 캐릭터**가 있으면 그것이
          답이다 — DB 함수 `run_participant_names` 가 이미
          `coalesce(s.character_id, pp.character_id)` 로 그렇게 떨어진다.
          여기만 `run_signups.character_id` 만 보고 있어서, 같은 사람이 봇에서는
          `죠린(쌍욱)` 웹에서는 `캐릭터 미지정` 으로 나왔다(발주 지적).
      */
      .select("id,user_id,guest_id,display_name,member_no,character_id")
      .in("id", participantIds),
    "런 참가자 신원 조회",
  );

  const participantById = new Map(participantRows.map((row) => [row.id, row]));

  /*
    캐릭터 라벨은 **떨어뜨린 결과**로 모은다. 런 캐릭터만 모으면 파티 캐릭터로 떨어진
    사람의 이름을 못 찾아 다시 `미지정` 이 된다.
  */
  const characterById = await loadCharacterLabels(
    db,
    unique(
      signups.flatMap((row) => {
        const fallback =
          participantById.get(row.participant_id)?.character_id ?? null;
        const resolved = row.character_id ?? fallback;
        return resolved === null ? [] : [resolved];
      }),
    ),
  );

  for (const row of signups) {
    const participant = participantById.get(row.participant_id);
    if (participant === undefined) continue;
    const personId = participant.user_id ?? participant.guest_id;
    if (personId === null) continue;

    /*
      런에 고른 캐릭터가 우선이고, 없으면 **파티에 데려가는 캐릭터**로 떨어진다.
      DB `run_participant_names` 의 `coalesce(s.character_id, pp.character_id)` 와 같은 순서다.
    */
    const resolvedCharacterId = row.character_id ?? participant.character_id;
    const character =
      resolvedCharacterId === null
        ? undefined
        : characterById.get(resolvedCharacterId);

    const list = byRun.get(row.run_id) ?? [];
    list.push({
      signupId: row.id,
      participantId: row.participant_id,
      personId,
      displayName: participant.display_name,
      isGuest: participant.user_id === null,
      // §1.4 — 관리 번호는 재배열하지 않으므로 연속이 아닐 수 있다.
      seatNo: participant.member_no,
      status: row.status,
      characterId: resolvedCharacterId,
      characterName: character?.characterName ?? null,
      // 캐릭터가 없으면 "본캐 여부"라는 질문 자체가 성립하지 않는다 → false.
      isMainCharacter: character?.isMain ?? false,
      worldName: character?.worldName ?? null,
    });
    byRun.set(row.run_id, list);
  }

  for (const list of byRun.values()) {
    list.sort((a, b) => a.seatNo - b.seatNo);
  }
  return byRun;
}

// ─────────────────────────────────────────────────────────────────────────────
// 파티
// ─────────────────────────────────────────────────────────────────────────────

/*
 * ★ 여기 있던 `loadMemberCounts` 는 **없앴다** (2026-08-18 성능 작업).
 *   인원수를 세는 자리가 이제 둘뿐이고 둘 다 조회 자체에 들어 있다 —
 *   내 파티는 `members:party_participants(id)` 임베딩, 공개 파티는
 *   `v_public_party_board.member_count`. 셋째 구현이 있으면 언젠가 갈라진다.
 */

/**
 * 볼 수 있는 파티 목록.
 *
 * - 로그인 → 내가 살아 있는 파티 **∪** 공개 파티(`v_public_party_board`)
 * - 비로그인 → 공개 파티만
 *
 * 정렬은 **내 파티 먼저, 그 다음 공개 파티**다. 서버 컴포넌트가 `parties[0]` 을 기본
 * 선택으로 쓰므로, 로그인한 사람에게는 남의 공개 파티가 아니라 자기 파티가 먼저 열린다.
 */
/*
 * 내 파티 조회의 select 절.
 *
 * ⚠️ **문자열을 이어 붙이지 않는다.** supabase-js 는 select 문자열의 **리터럴 타입**을
 *    읽어 반환 타입을 만든다. `A + B` 로 만들면 리터럴성이 사라져 결과가
 *    `GenericStringError` 로 떨어지고, 타입 검사에서 곧바로 드러난다(실제로 그랬다).
 *    그래서 임베딩까지 포함한 **완성된 리터럴**을 둔다.
 */
const MY_PARTY_SELECT =
  "id,name,visibility,default_capacity,created_at,name_is_custom,owner_user_id,me:party_participants!inner(user_id),members:party_participants(id,user_id,display_name,guest_id,member_no,character:characters(character_name,is_main,character_level,character_class,image_url))";
/** `name_is_custom` 이 **없던 시절의** 컬럼 목록 (마이그레이션 22 미적용 DB). */
const MY_PARTY_SELECT_LEGACY =
  "id,name,visibility,default_capacity,created_at,owner_user_id,me:party_participants!inner(user_id),members:party_participants(id,user_id,display_name,guest_id,member_no,character:characters(character_name,is_main,character_level,character_class,image_url))";

interface MyPartyRow {
  readonly id: string;
  readonly name: string;
  readonly visibility: Party["visibility"];
  readonly default_capacity: number;
  readonly created_at: string;
  readonly name_is_custom: boolean;
  /** ← `parties.owner_user_id`. **파티를 만든 사람.** 해체 권한의 근거다. */
  readonly owner_user_id: string;
  /** 임베딩으로 함께 세어 온 현재 인원(나간 사람 제외). 별도 집계 조회가 없다. */
  readonly member_count: number;
  /** 같은 임베딩에서 뽑은 구성원 조각(`member_no` 순). → `Party.members` */
  readonly members: readonly PartyMemberBrief[];
}

/**
 * 내 파티 행.
 *
 * ★ 마이그레이션 미적용이면 `name_is_custom` 을 **true 로 가정**한다. false 로 가정하면
 *   그 상태에서 로스터를 고칠 때 서버가 사람이 지은 이름을 자동 제목으로 갈아 버린다 —
 *   모를 때는 사용자의 입력을 지키는 쪽으로 실패한다.
 */
async function loadMyPartyRows(
  db: AdminDb,
  viewerUserId: string | null,
): Promise<readonly MyPartyRow[]> {
  if (viewerUserId === null) return [];

  /*
   * ★ **왕복 3단이 1단이 됐다** (2026-08-18 성능 작업).
   *   예전에는 `party_participants → parties → 인원수 집계` 순서로 세 번 물었다. 셋은
   *   전부 같은 관계(`party_participants.party_id → parties.id`)를 따라간 것뿐이라
   *   PostgREST 임베딩 하나로 끝난다 — `loadSessionUser` 에서 이미 쓴 기법이다.
   *
   *   · `me:…!inner`  = **내가 낀 파티만** 남긴다(조인 필터). 임베딩 필터는 부모까지
   *                     거르는 `!inner` 일 때만 목록을 좁힌다.
   *   · `members:…`   = 같은 관계를 **한 번 더** 붙여 인원수를 센다. 별칭이 다르므로
   *                     `me` 의 `user_id` 필터가 이쪽에 새지 않는다(그래야 남까지 센다).
   *
   *   ⚠️ 두 임베딩의 필터는 **각자의 별칭**으로 건다. `members.left_at` 을 빼먹으면
   *      나간 사람까지 세어 인원수가 조용히 부풀고, `me.left_at` 을 빼먹으면 이미 나온
   *      파티가 내 목록에 계속 남는다.
   */
  if (partyBossFeature !== false) {
    const result = await db
      .from("parties")
      .select(MY_PARTY_SELECT)
      .eq("me.user_id", viewerUserId)
      .is("me.left_at", null)
      .is("members.left_at", null)
      .is("archived_at", null);
    if (!isUndefinedColumn(result.error)) {
      const rows = unwrap(result, "내 파티 조회");
      const mainByUser = await loadMainCharacters(db, rows);
      return await withCachedLooks(
        db,
        rows.map((row) => toMyPartyRow(mainByUser, row)),
      );
    }
    partyBossFeature = false;
    console.warn(
      "[schedule-repo] parties.name_is_custom 이 없습니다. " +
        "20260818120000_party_bosses_and_short_names.sql 미적용으로 보고 " +
        "모든 파티 제목을 '사람이 정한 것'으로 다룹니다(자동 갱신 없음).",
    );
  }

  const rows = unwrap(
    await db
      .from("parties")
      .select(MY_PARTY_SELECT_LEGACY)
      .eq("me.user_id", viewerUserId)
      .is("me.left_at", null)
      .is("members.left_at", null)
      .is("archived_at", null),
    "내 파티 조회",
  );
  const mainByUser = await loadMainCharacters(db, rows);
  return await withCachedLooks(
    db,
    rows.map((row) => ({
      ...toMyPartyRow(mainByUser, row),
      name_is_custom: true,
    })),
  );
}

/** 본캐 한 명분. 캐릭터를 고르지 않은 구성원이 이것으로 칄워진다. */
interface MainCharacter {
  readonly characterName: string;
  readonly characterLevel: number | null;
  readonly characterClass: string | null;
  readonly imageUrl: string | null;
}

/**
 * 구성원들의 **본캐**를 한 번에 읽는다.
 *
 * ★ 왜 임베딩이 아니고 별도 조회인가: `party_participants.user_id → characters` 는
 *   **외래 키가 아니다**(`characters.user_id` 는 `app_users` 를 가리킨다). PostgREST 는
 *   선언된 관계만 임베딩하므로 그 길이 없고, 있었더라도 파티마다 중복으로 딸려왔을 것이다.
 * ★ **빈 목록이면 조회 자체를 건너뛰다** — 모두 캐릭터를 고른 파티에서 왜복을 늘리지
 *   않는다. 지금은 대부분 비어 있어 거의 항상 도지만, 그 사실이 바뀌면 비용도 같이 준다.
 */
async function loadMainCharacters(
  db: AdminDb,
  rows: readonly { readonly members?: readonly unknown[] | null }[],
): Promise<ReadonlyMap<string, MainCharacter>> {
  const userIds = new Set<string>();
  for (const row of rows) {
    for (const member of Array.isArray(row.members) ? row.members : []) {
      if (typeof member !== "object" || member === null) continue;
      const record = member as Record<string, unknown>;
      // 이미 고른 캐릭터가 있으면 본캐를 물을 이유가 없다.
      if (record["character"] !== null && record["character"] !== undefined)
        continue;
      const userId = record["user_id"];
      if (typeof userId === "string") userIds.add(userId);
    }
  }
  if (userIds.size === 0) return new Map();

  const { data, error } = await db
    .from("characters")
    .select("user_id,character_name,character_level,character_class,image_url")
    .in("user_id", [...userIds])
    .eq("is_main", true);
  if (error !== null) {
    // 보조 정보다. 못 읽었다고 파티 목록을 실패시킬 이유가 없다.
    console.warn(`[schedule-repo] 본캐 조회 실패: ${error.message}`);
    return new Map();
  }

  const map = new Map<string, MainCharacter>();
  for (const row of data ?? []) {
    if (row.user_id === null || row.character_name === null) continue;
    map.set(row.user_id, {
      characterName: row.character_name,
      characterLevel: row.character_level,
      characterClass: row.character_class,
      imageUrl: row.image_url,
    });
  }
  return map;
}

/**
 * 임베딩 결과 → `MyPartyRow`. **인원수는 `members` 배열의 길이**다 — 별도 집계 조회가
 * 사라진 자리다. `me` 는 목록을 좁히는 데만 쓰고 값은 버린다.
 */
function toMyPartyRow(
  mainByUser: ReadonlyMap<string, MainCharacter>,
  row: {
    readonly id: string;
    readonly name: string;
    readonly visibility: Party["visibility"];
    readonly default_capacity: number;
    readonly created_at: string;
    readonly name_is_custom?: boolean;
    readonly owner_user_id?: string | null;
    readonly members?: readonly unknown[] | null;
  },
): MyPartyRow {
  const members = Array.isArray(row.members) ? row.members : [];
  return {
    id: row.id,
    name: row.name,
    visibility: row.visibility,
    default_capacity: row.default_capacity,
    created_at: row.created_at,
    name_is_custom: row.name_is_custom ?? true,
    /*
      빈 문자열로 접는다 — 어느 사용자 id 와도 같지 않으므로 **"소유자 아님"** 이 된다.
      해체 버튼이 안 보이는 쪽으로 기우는 것이 맞다. 반대로 기울면 눌러 봐야 403 이다.
    */
    owner_user_id: row.owner_user_id ?? "",
    member_count: members.length,
    members: memberBriefsOf(members, mainByUser),
  };
}

/**
 * 임베딩으로 딸려 온 구성원 행 → **미리보기 조각**(`member_no` 순).
 *
 * ★ **여기서 문자열로 합치지 않는다**(2026-09-02). 예전에는 `participantLabel` 로
 *   `더저(무르겨르)` 한 줄을 만들어 보냈는데, 그 규칙은 본캐로 참여하면 괄호를 붙이지
 *   않으므로 **절반의 사람은 캐릭터가 화면에 안 나왔다.** 발주자가 원한 것은 그 반대다
 *   (*"캐릭터 실제로 보여주고싶은데"*). 어떻게 보일지는 화면마다 다르므로 재료만 준다.
 *   ⚠️ 그래도 `participantLabel` 은 여전히 **한 줄이 필요한 자리**의 주인이다(겹쳐보기
 *      좌측 · 런 참가자 목록 · 카톡). 이 함수는 그 규칙을 대체하지 않는다.
 * ★ 모양이 어긋난 행은 **조용히 건너뛴다.** 이 값은 목록의 보조 설명이라, 못 읽었다고
 *   파티 목록 전체를 실패시킬 이유가 없다 — 빠지면 예전처럼 파티 이름만 보인다.
 */
function memberBriefsOf(
  rows: readonly unknown[],
  mainByUser: ReadonlyMap<string, MainCharacter>,
): readonly PartyMemberBrief[] {
  return rows
    .flatMap((row) => {
      if (typeof row !== "object" || row === null) return [];
      const record = row as Record<string, unknown>;
      const displayName = record["display_name"];
      if (typeof displayName !== "string" || displayName === "") return [];

      const embedded = record["character"];
      const character =
        typeof embedded === "object" && embedded !== null
          ? (embedded as Record<string, unknown>)
          : null;
      const memberNo = record["member_no"];

      /*
        ── 캐릭터를 안 고른 사람은 **본캐로 채운다** (2026-09-02) ─────────────
        발주자: *"내 캐릭터만 보여주는게 아니라 파티원 캐릭터까지 보여줘야하는데"*.
        `party_participants.character_id` 는 대부분 비어 있다 — 본인만 고를 수 있는 값이라
        남들은 손댄 적이 없다. 그때 그 사람이 들고 가는 것은 **본캐**이고, 본캐 행에는
        레벨·직업·초상화가 이미 있다. 이름만 덩그러니 두면 파티원 절반이 실루엣이 된다.
        ⚠️ 이름은 `displayName` 을 그대로 둔다 — 정식 사용자의 표시명이 곧 본캐 닉네임이라
           (§2.1) 본캐 이름으로 덮어써 봐야 같은 글자이고, 다르면 그건 표시명 쪽이 옳다.
      */
      const userId = record["user_id"];
      const fallback =
        character === null && typeof userId === "string"
          ? (mainByUser.get(userId) ?? null)
          : null;

      const characterName = character?.["character_name"];
      const characterLevel = character?.["character_level"];
      const characterClass = character?.["character_class"];
      const characterImageUrl = character?.["image_url"];

      return [
        {
          // 번호를 못 읽으면 맨 뒤로. 순서가 흔들려도 이름이 사라지는 것보다는 낫다.
          memberNo:
            typeof memberNo === "number" ? memberNo : Number.MAX_SAFE_INTEGER,
          brief: {
            displayName,
            characterName:
              typeof characterName === "string"
                ? characterName
                : (fallback?.characterName ?? null),
            characterLevel:
              typeof characterLevel === "number"
                ? characterLevel
                : (fallback?.characterLevel ?? null),
            characterClass:
              typeof characterClass === "string"
                ? characterClass
                : (fallback?.characterClass ?? null),
            characterImageUrl:
              typeof characterImageUrl === "string" && characterImageUrl !== ""
                ? characterImageUrl
                : (fallback?.imageUrl ?? null),
            isGuest:
              record["guest_id"] !== null && record["guest_id"] !== undefined,
          } satisfies PartyMemberBrief,
        },
      ];
    })
    .sort((a, b) => a.memberNo - b.memberNo)
    .map((member) => member.brief);
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * 게스트 얼굴 — **이름으로 찾아 둔 캐시(`character_looks`)로 마지막 자리를 메운다**
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * 발주(2026-09-03): *"내 api 로 파티원들의 이미지를 가져오는식으로"*.
 *
 * `memberBriefsOf` 를 지나고도 초상화가 `null` 로 남는 사람이 있다 — `characters` 행이
 * 아예 없는 **게스트**다. 그 사람에게는 ocid 가 없어 기존 초상화 경로
 * (`portrait-backfill`)가 절대 닿지 못하고, 그래서 파티 고르기 화면에서 계속 실루엣이었다.
 * `character_looks` 는 이름만으로 받아 둔 그 사람들의 생김새이고, 이 함수가 그것을 읽는
 * **유일한 자리**다.
 *
 * ★★ **여기서 넥슨을 부르지 않는다.** 이름 하나에 2콜 + 같은 키 250ms 간격이라
 *    (`features/characters/server/name-portrait-lookup.ts`), 서버 렌더 도중에 부르면
 *    파티 목록을 여는 데 초 단위가 걸린다. 이 자리는 **DB 한 번**이고, 캐시에 없으면
 *    그냥 실루엣이다. 채우는 일은 사용자가 모달을 열 때 클라이언트가
 *    `POST /api/characters/looks` 를 한 번 부르고 파티 쿼리를 무효화하는 쪽이 진다
 *    (§2.4 규칙 1 — 화면 데이터의 주인은 쿼리 캐시).
 *
 * ★★ **우선순위: `characters` 임베딩 → 본캐 폴백 → 그다음에야 캐시.**
 *    캐시는 **아무도 답을 못 준 자리만** 메운다. 앞의 둘은 "이 사람이 이 파티에 실제로
 *    데려가는 캐릭터"라는 우리 쪽 사실이고, 캐시는 "그 이름으로 검색하면 이렇게 생겼다"는
 *    추정이다. 순서를 뒤집으면 부캐로 참여한 사람의 얼굴이 본캐 얼굴로 덮인다.
 *    그래서 판정 기준은 `characterImageUrl === null` 하나다 — 앞의 둘 중 하나라도
 *    답했으면 그 값이 이미 들어와 있다.
 */
interface CachedLook {
  readonly characterLevel: number | null;
  readonly characterClass: string | null;
  readonly imageUrl: string | null;
}

/** `character_looks.character_name` 의 CHECK 와 같은 값. 넘는 이름은 물어봐야 없다. */
const LOOK_NAME_MAX_LENGTH = 40;

/**
 * 이 구성원을 캐시에서 찾을 때 쓰는 이름.
 *
 * `characterName ?? displayName` 이다 — 정식 사용자의 표시명은 곧 본캐 닉네임이고
 * (§2.1, `PartyMemberBrief.characterName` 주석), 게스트는 표시명이 곧 적어 넣은
 * 캐릭터명이다. 앞뒤 공백은 DB 쪽 `btrim` CHECK 와 맞추려고 여기서 턴다.
 */
function lookKeyOf(member: PartyMemberBrief): string | null {
  const raw = (member.characterName ?? member.displayName).trim();
  if (raw === "" || raw.length > LOOK_NAME_MAX_LENGTH) return null;
  return raw;
}

/**
 * 이름 묶음 → 생김새 캐시. **실패는 전부 "채울 게 없다"로 접는다.**
 *
 * ⚠️ 마이그레이션 `20260903120000_character_look_cache.sql` 이 아직 안 들어간 DB 에서는
 *    이 표가 없어 PostgREST 가 `42P01` / `PGRST205` 를 준다. 그때 던지면 **파티 목록
 *    전체가 실패한다** — 있으면 좋은 얼굴 하나 때문에 화면을 못 그리는 것은 명백히 손해다.
 *    권한·네트워크 등 다른 실패도 결론이 같으므로 원인을 가르지 않고 한 번에 접는다.
 */
async function readLookCache(
  db: AdminDb,
  names: readonly string[],
): Promise<ReadonlyMap<string, CachedLook>> {
  const byName = new Map<string, CachedLook>();
  if (names.length === 0) return byName;

  try {
    const { data, error } = await db
      .from("character_looks")
      .select("character_name,character_level,character_class,image_url")
      .in("character_name", [...names]);
    if (error !== null) {
      if (!isMissingRelation(error)) {
        console.warn(`[schedule-repo] 생김새 캐시 조회 실패: ${error.message}`);
      }
      return byName;
    }
    for (const row of data ?? []) {
      byName.set(row.character_name, {
        characterLevel: row.character_level,
        characterClass: row.character_class,
        imageUrl: row.image_url,
      });
    }
  } catch (caught) {
    console.warn(
      `[schedule-repo] 생김새 캐시 조회 건너뜀: ${
        caught instanceof Error ? caught.message : String(caught)
      }`,
    );
  }
  return byName;
}

/**
 * 파티 행들의 구성원 중 **초상화가 비어 있는 사람만** 캐시로 메운다.
 *
 * 조회는 이름을 전부 모아 `.in(...)` **한 번**이다. 파티마다 부르면 목록 하나를 그리는 데
 * 왕복이 파티 수만큼 늘어난다 — `loadMainCharacters` 가 이미 같은 이유로 한 번에 읽는다.
 */
async function withCachedLooks<
  T extends { readonly members: readonly PartyMemberBrief[] },
>(db: AdminDb, rows: readonly T[]): Promise<readonly T[]> {
  const wanted = new Set<string>();
  for (const row of rows) {
    for (const member of row.members) {
      if (member.characterImageUrl !== null) continue;
      const key = lookKeyOf(member);
      if (key !== null) wanted.add(key);
    }
  }
  if (wanted.size === 0) return rows;

  const looks = await readLookCache(db, [...wanted]);
  if (looks.size === 0) return rows;

  return rows.map((row) => ({
    ...row,
    members: row.members.map((member) => {
      // 이미 답이 있는 사람은 손대지 않는다 — 위 우선순위 주석 그대로다.
      if (member.characterImageUrl !== null) return member;
      const key = lookKeyOf(member);
      const look = key === null ? undefined : looks.get(key);
      if (look === undefined) return member;
      return {
        ...member,
        // 이름은 덮지 않는다. 표시명이 곧 캐릭터명이라 같은 글자이고, 다르면 표시명이 옳다.
        characterLevel: member.characterLevel ?? look.characterLevel,
        characterClass: member.characterClass ?? look.characterClass,
        // `null` 이면 넥슨도 못 찾은 이름이다 — 오류가 아니라 실루엣이다(§2.1.1).
        characterImageUrl: look.imageUrl,
      } satisfies PartyMemberBrief;
    }),
  }));
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 파티 여러 개의 **보스 얼굴**을 한 번에 — 왕복 N건을 1건으로
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-10-04): 파티를 고르는 자리를 한 컴포넌트로 합치면서 **목록 줄마다**
 * 보스 아이콘이 필요해졌다. 그 전까지는 브라우저가 `fetchPartyBosses` 를 파티당 한 번씩
 * 불렀다 — 실측 파티 30개면 창을 열 때 30건이고, 그 양을 가리려고 "앞 8개만 받고
 * 스크롤하면 더 받는" 꼼수가 클라이언트에 들어가 있었다. 꼼수까지 함께 지운다.
 *
 * ★ `party_bundles` + 그 자식(`party_bundle_bosses`)을 `.in("party_id", …)` 와 **중첩
 *   select 로 한 번** 읽는다. 파티 수와 무관하게 쿼리는 1건이다 — 축이 파티에서 묶음으로
 *   바뀌었어도 왕복 수는 그대로다(2026-10-16).
 * ★ 보스 마스터는 **쿼리가 아니다**(§2.4 Rule 4 — 코드 상수 `@/lib/boss-master`).
 *   그래서 이름·난이도를 붙이는 데 추가 왕복이 없다.
 * ★ **실패를 던지지 않는다.** 이 값은 파티를 *알아보는* 보조 정보라, 못 읽었다고 파티
 *   목록 전체를 실패시키면 이름조차 못 보게 된다 — `loadMainCharacters` ·
 *   `readLookCache` 가 이미 같은 이유로 같은 판단을 한다. 마이그레이션 미적용이면
 *   `hasPartyBossFeature` 가 false 라 **빈 지도**이고, 그것도 에러가 아니다.
 * ★ 정렬은 `sort_order` 하나다. 파티별 상대 순서만 지키면 되므로 TS 에서 정렬한다 —
 *   중첩 select 의 자식 정렬 옵션(`referencedTable`)은 supabase-js 판에 따라 이름이
 *   달라 왕복보다 **버전 의존성**이 위험하다(`PartyBossBrief` 에 순서 필드가 없는 근거).
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **묶음이 여러 개면 전부 합친다** (2026-10-16 정정, 2단계)
 *   ═══════════════════════════════════════════════════════════════════════════
 *   1단계 주석은 *"대표 묶음(번호 최소) 하나면 충분하다 — 목록에서 파티를 알아보는
 *   용도니까"* 였다. 묶음이 실제로 늘어난 지금 그 선택은 **거짓말을 한다**: 익스+흉성과
 *   카칼+노벨과 익세+하카+하대를 도는 파티가 목록에서 보스 **두 개**만 달고 있으면,
 *   이 줄이 하려던 일("이 파티가 그 파티인가")이 정확히 실패한다.
 *   그래서 활성 묶음 전부의 보스를 **합집합**으로 싣는다. 중복은 접고(같은 보스를 두
 *   묶음이 돈다) 순서는 `bundle_no` → `sort_order` 다 — 사람이 "1묶음부터" 로 읽는 순서다.
 *   왕복은 **그대로 1건**이다(이미 파티의 묶음을 전부 읽고 있었고, 하나만 골라 버렸다).
 * ★ 상한을 둔다(`MAX_PARTY_BOSS_BRIEFS`). 묶음 24개 × 보스 24개면 목록 payload 가
 *   파티당 수백 줄이 되는데, 얼굴 줄은 어차피 6개까지만 그리고 나머지는 `+N` 이다.
 */
async function loadPartyBossBriefs(
  db: AdminDb,
  partyIds: readonly string[],
): Promise<ReadonlyMap<string, readonly PartyBossBrief[]>> {
  const byParty = new Map<string, PartyBossBrief[]>();
  if (partyIds.length === 0) return byParty;
  if (!(await hasPartyBossFeature(db))) return byParty;

  const { data, error } = await db
    .from("party_bundles")
    .select(
      "party_id,bundle_no,party_bundle_bosses(boss_difficulty_id,sort_order)",
    )
    .in("party_id", [...partyIds])
    .is("archived_at", null);
  if (error !== null) {
    console.warn(`[schedule-repo] 파티 보스 묶음 조회 실패: ${error.message}`);
    return byParty;
  }

  /*
    파티마다 **활성 묶음 전부**를 번호순으로 모은다. `bundle_no` 가 null 인 행은 뒤로
    보낸다(번호는 트리거가 채우므로 실제로는 비지 않는다 — 방어적으로만 둔다).
  */
  const bundlesByParty = new Map<string, (typeof data)[number][]>();
  for (const bundle of data ?? []) {
    const bucket = bundlesByParty.get(bundle.party_id) ?? [];
    bucket.push(bundle);
    bundlesByParty.set(bundle.party_id, bucket);
  }

  const allIds = (data ?? []).flatMap((bundle) =>
    bundle.party_bundle_bosses.map((row) => row.boss_difficulty_id),
  );
  const entries = getBossEntryMap(allIds);

  for (const [partyId, bucket] of bundlesByParty) {
    const ordered = [...bucket].sort(
      (a, b) =>
        (a.bundle_no ?? Number.MAX_SAFE_INTEGER) -
        (b.bundle_no ?? Number.MAX_SAFE_INTEGER),
    );
    const seen = new Set<string>();
    const list: PartyBossBrief[] = [];
    for (const bundle of ordered) {
      const rows = [...bundle.party_bundle_bosses].sort(
        (a, b) => a.sort_order - b.sort_order,
      );
      for (const row of rows) {
        if (seen.has(row.boss_difficulty_id)) continue;
        seen.add(row.boss_difficulty_id);
        const boss = entries.get(row.boss_difficulty_id);
        /*
          마스터에서 못 찾은 id 는 **버리지 않는다.** `toPartyBosses` 와 같은 규약이다 —
          조용히 사라지면 줄의 보스 수가 말없이 줄어든다. 아이콘은 실루엣으로 떨어진다.
        */
        list.push({
          bossDifficultyId: row.boss_difficulty_id,
          koreanName: boss?.koreanName ?? row.boss_difficulty_id,
          difficulty: boss?.difficulty ?? "normal",
        });
        if (list.length >= MAX_PARTY_BOSS_BRIEFS) break;
      }
      if (list.length >= MAX_PARTY_BOSS_BRIEFS) break;
    }
    if (list.length > 0) byParty.set(partyId, list);
  }
  return byParty;
}

/** 빈 보스 목록 — 매번 새 배열을 만들면 하위 memo 가 전부 무효화된다. */
const NO_PARTY_BOSSES: readonly PartyBossBrief[] = [];

/**
 * 파티 목록 한 줄에 실어 보내는 보스 얼굴의 상한.
 *
 * 12 인 근거: 얼굴 줄은 `card` 밀도에서 6개까지 그리고 나머지를 `+N` 으로 접으므로
 * (`party-option.tsx` 의 `MAX_FACES`) 그보다 많이 보낼 이유가 없다. 두 배로 둔 것은
 * `+N` 의 N 이 "몇 개 더 있나" 를 적어도 대략 말하게 하려는 것이고, 묶음 24개 × 보스
 * 24개가 파티당 수백 줄로 불어나는 것은 막는다.
 */
const MAX_PARTY_BOSS_BRIEFS = 12;

export async function fetchParties(
  viewerUserId: string | null,
): Promise<readonly Party[]> {
  const db = getAdminDb();

  /*
   * ★ **직렬 3단 → 1단** (2026-08-18 성능 작업).
   *   예전: `내 파티 id → 파티 행 → 인원수 집계`. 뒤 둘은 앞의 결과를 **필터로만** 썼고
   *   전부 같은 관계를 따라간 것이라, PostgREST 임베딩 하나로 합쳐진다(위 참조).
   *   공개 파티 쪽 인원수는 `v_public_party_board.member_count` 가 이미 세어 준다 —
   *   그 값을 두고 다시 집계하던 것이 세 번째 왕복이었다.
   */
  const [mineRows, publicRows] = await Promise.all([
    loadMyPartyRows(db, viewerUserId),
    (async () =>
      unwrap(
        await db
          .from("v_public_party_board")
          .select("id,name,default_capacity,member_count,created_at"),
        "공개 파티 목록 조회",
      ))(),
  ]);

  const mineIdSet = new Set(mineRows.map((row) => row.id));

  /*
    ── 보스 얼굴 묶음 ─────────────────────────────────────────────────────────
    ⚠️ **왕복이 1건 늘고, 클라이언트에서 N건이 줄었다** (2026-10-04). id 를 알아야
       물을 수 있으니 위 조회 다음이어야 하고 `Promise.all` 에 합칠 수 없다. 대신
       파티 수와 무관하게 **언제나 1건**이다 — 예전에는 브라우저가 파티당 한 번씩
       물어 실측 30개 파티에서 30건이었다(그마저도 다 받지 않으려고 "앞 8개만"
       꼼수가 붙어 있었다). 원격 Supabase 왕복 1회 ≈78ms 를 서버에서 한 번 내고
       브라우저 왕복 30건을 지우는 교환이다.
    ★ 내 파티와 공개 파티를 **한 번에** 묻는다. 두 번 물으면 늘린 왕복이 둘이 된다.
  */
  const bossesByParty = await loadPartyBossBriefs(db, [
    ...mineRows.map((row) => row.id),
    ...publicRows.flatMap((row) => (row.id === null ? [] : [row.id])),
  ]);

  const mine = mineRows
    .map((row) => ({
      createdAt: row.created_at,
      id: row.id,
      party: {
        partyId: row.id,
        name: row.name,
        visibility: row.visibility,
        defaultCapacity: row.default_capacity,
        memberCount: row.member_count,
        members: row.members,
        nameIsCustom: row.name_is_custom,
        bosses: bossesByParty.get(row.id) ?? NO_PARTY_BOSSES,
        isOwner: row.owner_user_id === viewerUserId,
      } satisfies Party,
    }))
    .sort(compareByCreatedThenId);

  const publics = publicRows
    // 내가 속한 공개 파티는 위에서 이미 나왔다. 중복 노출하지 않는다.
    .filter((row) => row.id !== null && !mineIdSet.has(row.id))
    .map((row) => ({
      createdAt: row.created_at ?? "",
      id: row.id ?? "",
      party: {
        partyId: row.id ?? "",
        name: row.name ?? "이름 없는 파티",
        // 이 뷰는 정의상 `visibility = 'public'` 인 행만 담는다.
        visibility: "public",
        defaultCapacity: row.default_capacity ?? 6,
        /*
          뷰가 `count(...) filter (where left_at is null)` 로 이미 센 값이다. 예전에는
          이 값을 두고도 `party_participants` 를 한 번 더 집계했다 — 같은 숫자를 위한
          왕복이었고, 두 곳에서 세면 언젠가 서로 다른 말을 한다.
        */
        memberCount: row.member_count ?? 0,
        /*
          남의 공개 파티는 편집 대상이 아니다. `true` 로 두어 **그 이름에 손대지 않는다**는
          뜻을 타입으로도 남긴다(공개 게시판 뷰에는 이 컬럼이 아예 없다).
        */
        nameIsCustom: true,
        /*
          ★ **공개 파티는 구성원 이름을 싣지 않는다.** 공개 게시판 뷰가 인원수만 내주고,
            이름을 보태자고 그 공개면을 넓힐 이유가 없다 — 드롭다운에서 헷갈리는 것은
            내가 낀 파티들이고(비슷한 보스 줄임말 제목), 그건 위 갈래가 이미 해결한다.
        */
        members: [],
        /*
          ★ **보스는 공개 파티에도 싣는다.** 구성원 이름과 판단이 갈리는 자리다 — 이름은
            공개 게시판 뷰가 애초에 내주지 않는 값이지만, 보스는 `fetchPartyBosses` 가
            이미 공개 파티에 대해 비로그인에게도 내준다("이 파티는 무엇을 도는가"가
            안 보이면 공개할 이유가 없다). 즉 공개면을 넓히는 것이 아니라, 이미 열려
            있는 것을 왕복 없이 같이 주는 것이다. 위 묶음 조회에 id 를 함께 넣었으므로
            추가 비용도 0 이다.
        */
        bosses: bossesByParty.get(row.id ?? "") ?? NO_PARTY_BOSSES,
        /*
          이 목록은 **내가 안 낀 공개 파티**만 담는다(위 filter). 남의 파티를 해체할 수는
          없으므로 언제나 false 다 — 뷰에 `owner_user_id` 가 없어서가 아니라 뜻이 그렇다.
        */
        isOwner: false,
      } satisfies Party,
    }))
    .sort(compareByCreatedThenId);

  return [...mine, ...publics].map((entry) => entry.party);
}

/** 단건 조회. 보이지 않는 파티는 404 로 접는다. */
export async function fetchParty(
  viewerUserId: string | null,
  partyId: PartyId,
): Promise<Party> {
  const parties = await fetchParties(viewerUserId);
  const party = parties.find((entry) => entry.partyId === partyId);
  if (party === undefined) throw partyNotVisible();
  return party;
}

/**
 * 그 파티의 구성원.
 *
 * ⚠️ **번호(`member_no`)는 파티 단위**이고 **연속이 아닐 수 있다** (§1.4).
 *    3번이 나가면 4번은 계속 4번이고 3번 자리는 빈 채로 둔다. 화면은 배열 인덱스가
 *    아니라 이 값을 그대로 쓴다.
 */
export async function fetchPartyMembers(
  viewerUserId: string | null,
  partyId: PartyId,
): Promise<readonly PartyMember[]> {
  const db = getAdminDb();

  /*
    ★ 열람 검사와 본문 조회를 **동시에** 띄운다 (2026-08-18 성능 작업).
      검사가 거절하면 `Promise.all` 이 그대로 거절하므로 **한 바이트도 밖으로 나가지
      않는다** — 결과는 버려진다. 직렬로 두면 볼 수 있는 사람에게도 왕복 한 단계를
      더 기다리게 하는데, 원격 Supabase 왕복 1회가 ≈78ms 다.

    ★ **참여 캐릭터를 임베딩으로 함께 읽는다** — 예전에는 구성원을 받은 뒤
      `loadCharacterLabels` 로 한 단계 더 나갔다. 이 함수의 결과(`personIds`)가
      겹쳐보기 조회의 입력이라 **여기서 늦어지는 만큼 화면 전체가 늦어진다.**
      `character_id` 는 `on delete set null` 이라 임베딩이 `null` 인 것이 정상이다.
  */
  const [, rows] = await Promise.all([
    assertPartyVisible(db, viewerUserId, partyId),
    (async () =>
      unwrap(
        await db
          .from("party_participants")
          .select(
            "id,user_id,guest_id,display_name,member_no,character_id,characters(character_name,is_main)",
          )
          .eq("party_id", partyId)
          .is("left_at", null)
          .order("member_no", { ascending: true }),
        "파티 구성원 조회",
      ))(),
  ]);

  const members: PartyMember[] = [];
  for (const row of rows) {
    // CHECK `num_nonnulls(user_id, guest_id) = 1` 이 보장하지만, 방어적으로 건너뛴다.
    const personId = row.user_id ?? row.guest_id;
    if (personId === null) continue;
    const character = row.characters;
    members.push({
      personId,
      participantId: row.id,
      displayName: row.display_name,
      isGuest: row.user_id === null,
      seatNo: row.member_no,
      characterId: row.character_id,
      characterName: character?.character_name ?? null,
      isMainCharacter: character?.is_main ?? false,
    });
  }
  return members;
}

/**
 * **이 파티에 어느 캐릭터로 들어가 있는지**를 정한다 (`party_participants.character_id`).
 *
 * ★ 고칠 수 있는 것은 **내 참가자 행 하나**뿐이다. 경로 어디에도 "누구의" 를 받는 자리가
 *   없고, `requirePartyMembership` 이 돌려주는 내 참가자 id 로만 UPDATE 한다.
 * ★ `characterId === null` 은 **지정 해제**다. 유효한 입력이며 에러가 아니다.
 * ★ 캐릭터는 `requireOwnedTrackedCharacter` 로 다시 확인한다 — 화면이 주지 않는 값을
 *   API 로 직접 보내 남의 캐릭터를 내 자리에 붙이는 경로를 막는다.
 *
 * 런 단위 캐릭터(`run_signups.character_id`)는 **건드리지 않는다.** 파티엔 메검메로
 * 있어도 특정 런만 본캐로 나가는 일이 실제로 있고, 두 값은 그래서 따로 존재한다.
 */
export async function updateMyPartyCharacter(
  userId: string,
  input: UpdatePartyCharacterInput,
): Promise<readonly PartyMember[]> {
  const db = getAdminDb();
  const myParticipantId = await requirePartyMembership(
    db,
    userId,
    input.partyId,
  );

  const characterId =
    input.characterId === null
      ? null
      : await requireOwnedTrackedCharacter(db, userId, input.characterId);

  unwrap(
    await db
      .from("party_participants")
      .update({ character_id: characterId })
      .eq("id", myParticipantId)
      .select("id"),
    "파티 참여 캐릭터 저장",
  );

  /*
    ★ ═══════════════════════════════════════════════════════════════════════════
      **거울 동기화가 없어졌다** (2026-10-16, 2단계)
      ═══════════════════════════════════════════════════════════════════════════
      1단계에서는 이 함수가 `set_party_bundle_character` 를 함께 불러 묶음 쪽 행을
      맞췄다. 권위가 파티에 있는데 **읽기 순서가 묶음 → 파티**였기 때문이다 — 거울이
      없으면 파티 캐릭터를 바꿔도 일정 등록이 옛 값을 썼다.

      2단계에서 권위가 **묶음으로 넘어왔다.** 그래서 거울을 지우는 것이 맞고, 지워야
      한다: 거울이 남아 있으면 파티 기본값을 한 번 고치는 것이 **모든 묶음의 캐릭터를
      덮어쓴다** — 묶음마다 다른 캐릭터로 가려고 만든 기능이 바로 그 저장에 지워진다.
      (1단계 함수 머리말에 "2단계에서 이 함수는 사라진다" 고 적혀 있던 그 전환이다.)

    ★ 이 컬럼은 이제 **기본값 공급**이다. 묶음에서 따로 정하지 않은 사람이 데려가는
      캐릭터이고, 읽기 순서(묶음 → 파티 → 본캐)의 두 번째 자리다.
  */
  return fetchPartyMembers(userId, input.partyId);
}

// ─────────────────────────────────────────────────────────────────────────────
// 사람 후보
// ─────────────────────────────────────────────────────────────────────────────

interface PoolGuestRow {
  readonly id: string;
  readonly display_name: string;
  readonly hidden: boolean;
}

/**
 * 후보에 실을 게스트 행. **숨김 여부까지** 읽는다.
 *
 * ⚠️ `hidden_at` 은 마이그레이션 `20261021120000` 이 만든다. 그 파일은 발주자가 적용하므로
 *    **적용 전에도 후보 목록이 살아 있어야 한다** — 42703(없는 컬럼)이면 숨김 없는 옛
 *    조회로 한 번 더 묻는다. 이 갈림을 빼먹으면 적용 전 배포에서 파티 만들기 창의 후보가
 *    통째로 "불러오지 못했습니다" 가 된다.
 */
async function loadPoolGuests(
  db: AdminDb,
  guestIds: readonly string[],
): Promise<readonly PoolGuestRow[]> {
  if (guestIds.length === 0) return [];

  const withHidden = await db
    .from("guest_profiles")
    .select("id,display_name,hidden_at")
    .in("id", [...guestIds]);
  if (!isUndefinedColumn(withHidden.error)) {
    return unwrap(withHidden, "사람 후보(게스트) 조회").map((row) => ({
      id: row.id,
      display_name: row.display_name,
      hidden: row.hidden_at !== null,
    }));
  }

  return unwrap(
    await db
      .from("guest_profiles")
      .select("id,display_name")
      .in("id", [...guestIds]),
    "사람 후보(게스트) 조회 — 숨김 칸 없음",
  ).map((row) => ({ id: row.id, display_name: row.display_name, hidden: false }));
}

/**
 * 파티에 넣을 수 있는 사람 후보 = **본인 / 수락된 친구 / 같은 파티 구성원(게스트 포함)**.
 *
 * 이 모집단은 `public.can_view_availability()` 의 열람 범위와 **의도적으로 같다.**
 * 파티에 넣는 순간 그 사람의 가용시간이 보이게 되므로, 후보를 넓히면 그대로 열람 범위가
 * 넓어진다. 비로그인은 빈 배열이다(쓰기 자체가 불가능하다).
 */
export async function fetchPeoplePool(
  viewerUserId: string | null,
): Promise<readonly Person[]> {
  if (viewerUserId === null) return [];
  const db = getAdminDb();

  const myPartyIds = [...(await loadMyPartyIds(db, viewerUserId))];

  const [friendRows, partyMateRows] = await Promise.all([
    (async () =>
      unwrap(
        await db
          .from("friendships")
          .select("requester_user_id,addressee_user_id")
          .eq("status", "accepted")
          .or(
            `requester_user_id.eq.${viewerUserId},addressee_user_id.eq.${viewerUserId}`,
          ),
        "친구 목록 조회",
      ))(),
    (async () =>
      myPartyIds.length === 0
        ? []
        : unwrap(
            await db
              .from("party_participants")
              .select("user_id,guest_id")
              .in("party_id", myPartyIds)
              .is("left_at", null),
            "같은 파티 구성원 조회",
          ))(),
  ]);

  const userIds = new Set<string>([viewerUserId]);
  const guestIds = new Set<string>();

  for (const row of friendRows) {
    const other =
      row.requester_user_id === viewerUserId
        ? row.addressee_user_id
        : row.requester_user_id;
    userIds.add(other);
  }
  for (const row of partyMateRows) {
    if (row.user_id !== null) userIds.add(row.user_id);
    else if (row.guest_id !== null) guestIds.add(row.guest_id);
  }

  const [userRows, guestRows] = await Promise.all([
    (async () =>
      unwrap(
        await db
          .from("app_users")
          .select("id,display_name")
          .in("id", [...userIds])
          .eq("status", "active")
          .is("deleted_at", null),
        "사람 후보(사용자) 조회",
      ))(),
    loadPoolGuests(db, [...guestIds]),
  ]);

  const people: Person[] = [
    ...userRows.map((row): Person => ({
      personId: row.id,
      displayName: row.display_name,
      isGuest: false,
    })),
    ...guestRows.map(
      (row): Person =>
        row.hidden
          ? {
              personId: row.id,
              displayName: row.display_name,
              isGuest: true,
              hidden: true,
            }
          : { personId: row.id, displayName: row.display_name, isGuest: true },
    ),
  ];

  // 본인을 맨 앞에. 나머지는 한국어 이름순이라 목록에서 사람을 눈으로 찾기 쉽다.
  return people.sort((a, b) => {
    if (a.personId === viewerUserId) return -1;
    if (b.personId === viewerUserId) return 1;
    return a.displayName.localeCompare(b.displayName, "ko-KR");
  });
}

/** 이름이 비었을 때 구성원으로 만드는 표시명. 예) `우레푸 외 3명` */
export function summarizePartyName(memberNames: readonly string[]): string {
  if (memberNames.length === 0) return "새 파티";
  if (memberNames.length === 1) return memberNames[0];
  return `${memberNames[0]} 외 ${memberNames.length - 1}명`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 게스트 정리 — 숨기기 · 지우기 (2026-10-21)
// ─────────────────────────────────────────────────────────────────────────────
/*
 * 발주 지시: *"그리고 삭제 할수있게도 해줘. 내 기준 게스트니까."*
 *
 * ★ **판정은 SQL 한 곳이 한다**(`guest_manage_states`, 마이그레이션 `20261021120000`).
 *   이 파일은 그 답을 화면 모양으로 옮기고, 쓰기는 같은 판정을 다시 하는 SQL 함수
 *   (`set_guest_hidden` · `delete_guest_profile`)에 맡긴다. 버튼이 보이는 조건과 서버가
 *   받아 주는 조건이 **같은 함수**에서 나와야 "눌렀는데 거절" 이 없다.
 *
 * ★ **"내 게스트" = 그 게스트가 든 파티가 전부 내 소유.** `guest_profiles` 에 만든 사람
 *   칸이 없어서(이름으로 넣은 게스트는 `created_via_invite_id` 도 null) 파티 소유로
 *   판정한다. 근거 전문은 마이그레이션 머리말.
 *
 * ★ 범위 밖의 게스트 id 는 **후보 모집단에서 먼저 거른다.** SQL 함수도 남의 게스트를
 *   거절하지만(42501), 모집단 밖의 id 에 "권한 없음" 과 "없음" 을 다르게 답하면 아무 uuid
 *   로나 남의 게스트가 있는지 훑어볼 수 있다. 그래서 모집단 밖은 전부 404 다
 *   (`partyNotVisible` 과 같은 근거).
 */

function toBlockReason(value: string | null): GuestBlockReason | null {
  switch (value) {
    case "claimed":
      return "claimed";
    case "no_party":
      return "noParty";
    case "not_mine":
      return "notMine";
    case "history":
      return "history";
    case null:
      return null;
    default:
      // 모르는 사유는 **막는 쪽**으로 접는다. 새 사유가 생겼는데 앱이 모르면 버튼을 숨긴다.
      console.warn(`[schedule-repo] 모르는 게스트 정리 사유: ${value}`);
      return "notMine";
  }
}

/** 후보 모집단 안의 게스트 id. 이 밖의 id 는 정리 대상이 아니다(머리말 ★). */
function poolGuestIds(pool: Map<PersonId, Person>): string[] {
  return [...pool.values()]
    .filter((person) => person.isGuest)
    .map((person) => person.personId);
}

/**
 * 내 후보 모집단의 게스트 전부에 대해 정리 상태를 돌려준다.
 *
 * 숨긴 게스트도 들어 있다(후보 payload 가 숨긴 사람을 싣기 때문 — `Person.hidden` 주석).
 */
export async function fetchGuestManageStates(
  userId: string,
): Promise<GuestManageSnapshot> {
  const db = getAdminDb();
  const pool = await loadSelectablePool(userId);
  return readGuestManageStates(db, userId, poolGuestIds(pool));
}

async function readGuestManageStates(
  db: AdminDb,
  userId: string,
  guestIds: readonly string[],
): Promise<GuestManageSnapshot> {
  if (guestIds.length === 0) return { available: true, guests: [] };

  const result = await db.rpc("guest_manage_states", {
    p_user_id: userId,
    p_guest_ids: [...guestIds],
  });
  if (isMissingFunction(result.error)) {
    console.warn(
      "[schedule-repo] guest_manage_states 가 없습니다. " +
        "20261021120000_guest_hide_and_delete.sql 미적용으로 보고 게스트 정리를 끕니다.",
    );
    return { available: false, guests: [] };
  }
  const rows = unwrap(result, "게스트 정리 상태 조회");

  const guests = rows.map(
    (row): GuestManageState => ({
      personId: row.guest_id,
      displayName: row.display_name,
      hidden: row.hidden_at !== null,
      canHide: row.can_hide,
      canDelete: row.can_delete,
      blockReason: toBlockReason(row.block_reason),
      footprint: {
        seats: row.seats,
        parties: row.party_count,
        signups: row.signups,
        dropShares: row.drop_shares,
        dropRefs: row.drop_refs,
        runsAuthored: row.runs_authored,
        bundleSettings: row.bundle_settings,
        claimLogs: row.claim_logs,
        invites: row.invites,
        availability: row.availability,
        historyTotal: row.history_total,
      },
    }),
  );
  guests.sort((a, b) => a.displayName.localeCompare(b.displayName, "ko-KR"));
  return { available: true, guests };
}

/** 모집단 밖이거나 이미 없는 게스트. 존재 여부를 알리지 않는다(머리말 ★). */
function guestNotFound(): ApiError {
  return new ApiError("bad_request", "그 사람을 찾을 수 없습니다.", 404);
}

/**
 * SQL 함수의 거절을 **우리 문구**로 바꾼다. DB 문구에는 uuid 가 들어 있어 그대로 내보내지
 * 않는다. 코드 약속은 마이그레이션 5절.
 */
function guestWriteError(
  error: QueryError,
  action: "hide" | "delete",
): ApiError {
  switch (error.code) {
    case "P0002":
      return guestNotFound();
    case "42501":
      return new ApiError(
        "bad_request",
        "내가 만든 파티에만 들어 있는 게스트만 정리할 수 있습니다. 다른 사람 파티에도 있는 사람은 그 파티 사람들도 쓰고 있어 건드리지 않습니다.",
        403,
      );
    case "23001":
      return new ApiError(
        "bad_request",
        action === "delete"
          ? "지난 기록이 있거나 계정으로 전환된 사람이라 지울 수 없습니다. 후보에서 숨기기만 할 수 있습니다."
          : "계정으로 전환된 사람이라 숨기거나 되돌릴 수 없습니다.",
        409,
      );
    default:
      console.error(`[schedule-repo] 게스트 정리(${action}): ${error.message}`);
      return ApiError.internal();
  }
}

/** 정리 함수가 아직 없을 때. 적용 전 배포에서 버튼이 눌렸다는 뜻이다. */
function guestManageUnavailable(): ApiError {
  return new ApiError(
    "bad_request",
    "게스트 정리 기능이 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.",
    503,
  );
}

/**
 * 게스트를 후보에서 **숨기거나 되돌린다.** 기록은 한 줄도 건드리지 않는다.
 * 돌려주는 값은 갱신된 정리 상태 전체 — 화면이 캐시에 그대로 넣는다.
 */
export async function setGuestHidden(
  userId: string,
  guestId: PersonId,
  hidden: boolean,
): Promise<GuestManageSnapshot> {
  const db = getAdminDb();
  const pool = await loadSelectablePool(userId);
  const target = pool.get(guestId);
  if (target === undefined || !target.isGuest) throw guestNotFound();

  const result = await db.rpc("set_guest_hidden", {
    p_user_id: userId,
    p_guest_id: guestId,
    p_hidden: hidden,
  });
  if (isMissingFunction(result.error)) throw guestManageUnavailable();
  if (result.error !== null) throw guestWriteError(result.error, "hide");

  return readGuestManageStates(db, userId, poolGuestIds(pool));
}

/**
 * 게스트를 **지운다. 되돌릴 수 없다.**
 *
 * SQL 함수가 소유 · 미승계 · 기록 0건을 잠근 뒤 다시 판정하고, 트리거가 같은 경계를 한 번
 * 더 지킨다. 지운 게스트는 모집단에서도 빠지므로 상태는 남은 id 로 다시 읽는다.
 */
export async function deleteGuest(
  userId: string,
  guestId: PersonId,
): Promise<GuestDeleteResult> {
  const db = getAdminDb();
  const pool = await loadSelectablePool(userId);
  const target = pool.get(guestId);
  if (target === undefined || !target.isGuest) throw guestNotFound();

  const result = await db.rpc("delete_guest_profile", {
    p_user_id: userId,
    p_guest_id: guestId,
  });
  if (isMissingFunction(result.error)) throw guestManageUnavailable();
  if (result.error !== null) throw guestWriteError(result.error, "delete");

  const snapshot = await readGuestManageStates(
    db,
    userId,
    poolGuestIds(pool).filter((id) => id !== guestId),
  );
  return { ...snapshot, removedSeats: result.data ?? 0 };
}

// ─────────────────────────────────────────────────────────────────────────────
// 가용 시간 — **이 파일에는 한 줄도 남지 않았다**
// ─────────────────────────────────────────────────────────────────────────────
/*
 * ★ 2026-09-28 — 겹쳐보기 계열이 **전부 없어졌다**: 열람 권한 관문
 *   (`visiblePersonIds` → `can_view_availability`) · 개인 구간(`resolve_availability`) ·
 *   겹침(`availability_overlap`) · 런 점유(`person_run_commitments`) ·
 *   겹쳐보기 한 벌(`availability_board`) · 남의 예외 조회 · 요일 패턴 읽기/쓰기.
 *   발주 지시로 `일정 계획` 화면과 겹침 보기가 함께 삭제되면서 부르는 곳이 사라졌다.
 *
 * ★ **제외(특이사항) 래퍼 넷도 같은 날 지웠다** — `createMyAvailabilityException` ·
 *   `findMyAvailabilityExceptionsOn` · `deleteMyAvailabilityExceptionsOn` 과 그 둘만 쓰던
 *   `toAvailabilityException` · `EXCEPTION_COLUMNS`.
 *
 *   ⚠️ 처음에는 *"카톡 봇이 쓰므로 남는다 — `!제외` / `!제외해제`"* 라고 적어
 *      두었는데, **그 두 명령은 같은 날 봇에서 같이 삭제됐다.** 남긴 근거가
 *      거짓이면 다음 사람은 그 근거를 믿고 지우지 않으므로, 죽은 코드는 근거가
 *      무너진 순간 영원히 남는다. 호출자 전수 검색 0건을 확인하고 걷어냈다.
 *
 * ⚠️ **DB 함수와 표는 그대로 둔다**(발주 결정 — 화면·코드만 걷어낸다). 마이그레이션
 *    없음. `availability_exceptions` · `availability_cycles` · `shift_presets` ·
 *    `shift_assignments` 와 `resolve_availability` 는 전부 살아 있으므로, 되살리려면
 *    이 자리에 같은 얇은 래퍼를 다시 쓰면 된다(커밋 이력에 그대로 있다).
 */

/*
 * ★ 2026-09-28 — **교대 근무(주기 · 방식 · 프리셋 · 날짜 배정)가 통째로 없어졌다.**
 *   가능 시간 입력 화면이 사라지면서 읽고 쓰는 곳이 한 군데도 남지 않았다.
 *   표(`availability_cycles` · `availability_modes` · `shift_presets` ·
 *   `shift_assignments`)와 `resolve_availability` 의 교대 분기는 **그대로 있다.**
 */

// ─────────────────────────────────────────────────────────────────────────────
// 보스 마스터 — **DB 를 읽지 않는다** (`@/lib/boss-master`)
// ─────────────────────────────────────────────────────────────────────────────
/*
 * 예전에는 여기서 `v_boss_catalog` · `boss_aliases` · `boss_difficulties.short_name`
 * 세 번을 읽었다. 셋 다 게임 패치 때만 바뀌는 값이라 탭을 옮길 때마다 다시 묻는 것은
 * 순수한 낭비였다(발주자 지시, 2026-08-18). 지금은 시드 마이그레이션에서 생성한 코드
 * 상수를 그대로 쓴다 — 왕복 3회가 0회가 된다.
 *
 * ⚠️ **DB 표는 그대로다.** `party_runs` · `party_bundle_bosses` 등이 `boss_difficulty_id` 를
 *    FK 로 참조하므로 참조 무결성은 여전히 DB 가 갖는다. 바뀐 것은 읽는 경로뿐이다.
 * ⚠️ 일간 제외와 정렬(내림차순)의 단일 소유자도 그쪽으로 옮겼다
 *    (`getTrackedBossCatalog`). 이 함수는 그것을 그대로 돌려주는 얇은 껍데기다.
 */

/*
 * ★ `fetchBossCatalog()` 와 `GET /api/schedule/bosses` 는 **둘 다 없앴다.**
 *   목록이 필요한 화면은 `getTrackedBossCatalog()` 를 직접 import 한다. 서버를
 *   거칠 이유가 없는 값을 위해 라우트 하나와 왕복 하나를 유지할 이유가 없다.
 *   호출부 전수 확인 결과: 라우트 · 두 페이지의 prefetch · 두 워크스페이스 —
 *   전부 상수 직접 참조로 바뀌었다.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 파티의 보스 목록 (`party_bundle_bosses`) — "이 묶음은 익세 → 하대 → 하카를 돈다"
// ─────────────────────────────────────────────────────────────────────────────
/**
 * 발주 요구(원문): *"파티 정보 자체에 보스가 등록된다. 같은 파티에 보스가 여러개
 * 있을수도있고 추가될수도있고 삭제될수도있다."*
 *
 * `party_bundle_bosses` = **계획**(무엇을 묶어서 도는가) · `party_runs` = **실행**(언제 도는가).
 * 역할이 겹치지 않으므로 하나가 다른 하나를 대신할 수 없다.
 */

interface PartyBossRow {
  readonly boss_difficulty_id: string;
  readonly sort_order: number;
  /** `null` = 이 묶음이 이 보스에 쓸 시간을 **정하지 않았다**(0 이 아니다). */
  readonly duration_minutes: number | null;
}

/*
 * ★ 옛 `partyBossDurationFeature` 플래그는 **없앴다**(2026-10-16).
 *   `party_bundle_bosses.duration_minutes` 는 표와 **함께 태어나므로** "표는 있는데 컬럼은
 *   없는" 중간 상태가 구조적으로 불가능하다. 플래그를 남겨 두면 영원히 참인 분기 하나와
 *   절대 닿지 않는 안내 문구 하나가 같이 남는다 — 다음 사람이 그 분기를 보고 "그 상태가
 *   실재한다"고 믿게 되는 것이 진짜 비용이다.
 */

/*
 * ★ 2026-10-16 (2단계) — 여기 있던 `loadPartyBundleId`(그 파티의 "번호 최소" 묶음)가
 *   **없어졌다.** 파티가 조합을 여러 들게 된 뒤로 "그 파티의 묶음" 이라는 말은 사용자가
 *   모르는 귙칙(번호가 가장 작은 것)을 가리킬 뿐이고, 그 추정으로 보스 시간을 쓰다가
 *   **엉롩한 조합**을 고치는 길이 열려 있었다. 이제 호쇼자가 묶음 id 를 들고 온다
 *   (`requireLiveBundle` · `saveBundleBossDurations`). 읽기 경로에서 묶음을 만들지
 *   않는다는 원칙은 `ensurePartyBundleId` 머리말에 남아 있다.
 */

/**
 * 쓰기 경로용 — 묶음이 없으면 **DB 가 만들어** 준다 (`ensure_party_bundle`).
 *
 * 생성을 DB 함수에 둔 이유는 `party_bundles.bundle_no` 트리거가 advisory lock 으로
 * 번호를 정하기 때문이다. 앱에서 `max + 1` 을 읽어 넣으면 조회와 삽입 사이가 열려
 * 동시 편집에서 유니크 위반이 난다(§1.4 — 번호를 정하는 주체는 트리거 하나다).
 */
async function ensurePartyBundleId(
  db: AdminDb,
  partyId: PartyId,
): Promise<string> {
  if (!(await hasPartyBossFeature(db))) throw partyBossFeatureUnavailable();

  const result = await db.rpc("ensure_party_bundle", { p_party_id: partyId });
  if (result.error !== null) {
    if (
      isMissingFunction(result.error) ||
      isMissingRelation(result.error)
    ) {
      partyBossFeature = false;
      throw partyBossFeatureUnavailable();
    }
    console.error(
      `[schedule-repo] ensure_party_bundle 실패: ${result.error.message}`,
    );
    throw ApiError.badRequest("보스 묶음을 준비하지 못했습니다.");
  }
  /*
    ⚠️ 빈 값 검사를 남긴다. 생성 타입은 `Returns: string` 이라 null 을 표현하지 못하지만
       PostgREST 는 SQL NULL 을 그대로 실어 온다 — 타입이 "그럴 수 없다"고 말하는 것이
       런타임에 그렇지 않다는 뜻은 아니다. 묶음을 못 만들었으면 런을 만들면 안 된다.
  */
  const bundleId = result.data;
  if (bundleId === null || bundleId === "") throw ApiError.internal();
  return bundleId;
}

/**
 * **지목한 묶음이 그 파티의 살아 있는 묶음인지** 확인한다 (2026-10-16, 2단계).
 *
 * ★ 묶음 id 는 사용자가 보낸 값이므로 **파티와의 짝을 확인해야 한다.** 확인하지 않으면
 *   내가 구성원인 파티로 권한을 통과한 뒤 **남의 파티 묶음 id** 를 런에 찍을 수 있고,
 *   그 런은 남의 분배 설정(`v_run_share_weights` → 그 묶음의 `share_mode`)으로 정산된다.
 *   돈이 걸린 자리라 "어차피 화면이 올바른 값을 보낸다" 에 기대지 않는다.
 * ★ **보관된 묶음은 거절한다.** 보관은 "이제 이 조합으로는 안 돈다" 는 사용자의 결정이고,
 *   목록에 없는 것으로 새 일정을 잡는 길이 열려 있으면 그 결정이 뜻을 잃는다. 과거 런이
 *   계속 그것을 가리키는 것은 **기록**이라 다른 일이다.
 * ★ export 는 고정팟 등록 확인(`assertFixedSlotRegistrable`)이 **같은 판정 · 같은 문장**을 쓰기
 *   위해서다(2026-12-08 3라운드 N10). 그쪽이 이 확인보다 먼저 고정 여부를 답하면 남의 묶음의 고정
 *   시각이 새어 나간다.
 */
export async function requireLiveBundle(
  db: AdminDb,
  partyId: PartyId,
  bundleId: string,
): Promise<string> {
  const rows = unwrap(
    await db
      .from("party_bundles")
      .select("id")
      .eq("id", bundleId)
      .eq("party_id", partyId)
      .is("archived_at", null)
      .limit(1),
    "묶음 확인",
  );
  const found = rows[0]?.id;
  if (found === undefined) {
    throw ApiError.badRequest(
      "그 보스 묶음을 찾을 수 없습니다. 보관됐거나 다른 파티의 묶음입니다. 목록을 새로 불러와 주세요.",
    );
  }
  return found;
}

/**
 * 그 묶음이 연달아 도는 보스 (`party_bundle_bosses`, `sort_order` 순).
 *
 * ★ **왕복 1건**이다. 묶음 id 를 따로 읽지 않고 `party_bundles` 를 부모로 두고 자식을
 *   중첩 select 로 함께 받는다 — 묶음축으로 옮기면서 왕복이 늘지 않게 하는 자리다.
 * ★ 자식 정렬은 TS 에서 한다(`loadPartyBossBriefs` 머리말의 그 이유).
 */
async function loadPartyBossRows(
  db: AdminDb,
  partyId: PartyId,
): Promise<readonly PartyBossRow[]> {
  if (!(await hasPartyBossFeature(db))) return [];

  const rows = unwrap(
    await db
      .from("party_bundles")
      .select(
        "id,bundle_no,party_bundle_bosses(boss_difficulty_id,sort_order,duration_minutes)",
      )
      .eq("party_id", partyId)
      .is("archived_at", null)
      .order("bundle_no", { ascending: true })
      .limit(1),
    "묶음 보스 목록 조회",
  );
  const bundle = rows[0];
  if (bundle === undefined) return [];

  return [...bundle.party_bundle_bosses].sort(
    (a, b) => a.sort_order - b.sort_order,
  );
}

/**
 * 그 묶음에서 사람마다 데려가는 캐릭터 (`party_bundle_characters`).
 *
 * **없는 사람은 지도에 없고, 그것이 정상이다** — "이 묶음에서는 따로 정하지 않았다"이고
 * 호출자가 파티 기본값(`party_participants.character_id`)으로 떨어뜨린다.
 */
async function loadBundleCharacters(
  db: AdminDb,
  bundleId: string,
): Promise<ReadonlyMap<string, string>> {
  const rows = unwrap(
    await db
      .from("party_bundle_characters")
      .select("participant_id,character_id")
      .eq("bundle_id", bundleId),
    "묶음 참가 캐릭터 조회",
  );
  const byParticipant = new Map<string, string>();
  for (const row of rows) {
    // `character_id` 는 `on delete set null` 이다. 값이 빈 행은 "캐릭터가 지워졌다"이므로
    // 지도에 넣지 않고 파티 기본값으로 떨어뜨린다.
    if (row.character_id !== null) {
      byParticipant.set(row.participant_id, row.character_id);
    }
  }
  return byParticipant;
}

/*
 * ★ 2026-10-16 (2단계) — 여기 있던 `mirrorBundleCharacter` 가 **없어졌다.**
 *   1단계는 "권위는 파티, 읽기는 묶음 → 파티" 라는 어긋난 상태였고 거울이 그 틈을
 *   메우고 있었다. 2단계에서 권위가 묶음으로 넘어왔으므로 틈 자체가 없다 —
 *   `updateMyPartyCharacter` 머리말에 그 전환의 근거가 있다. 되살리면 파티 기본값
 *   한 번 저장이 **모든 묶음의 캐릭터를 덮어쓴다.**
 */

/**
 * **묶음을 지목해** 그 묶음의 보스별 소요 시간을 읽는다 (2026-10-16, 2단계).
 *
 * 위 파티축 함수와 갈라 두는 이유: 파티가 묶음을 여럿 들게 된 뒤로 "그 파티의 보스 시간"
 * 이라는 말은 **번호가 가장 작은 묶음의 것**이라는 뜻밖에 되지 않는다. 일정을 잡을 때는
 * 사용자가 고른 **그 묶음**의 값이어야 하고, 아니면 익스+흉성 묶음을 골랐는데 카칼+노벨
 * 묶음에 저장된 분이 깔린다.
 */
/** ★ export 는 고정팟 미리보기(`fixed-slots.ts` — 다음 회차가 겹침에 막히는가)가 `createPartyRuns` 와 같은 재료를 읽으려고. */
export async function loadBundleBossDurations(
  db: AdminDb,
  bundleId: string,
): Promise<ReadonlyMap<string, number | null>> {
  const rows = unwrap(
    await db
      .from("party_bundle_bosses")
      .select("boss_difficulty_id,duration_minutes")
      .eq("bundle_id", bundleId),
    "묶음 보스 소요 시간 조회",
  );
  return new Map(
    rows.map((row) => [row.boss_difficulty_id, row.duration_minutes]),
  );
}

/**
 * 구성원들의 **본캐 id** — 참가 기록 캐릭터 폴백의 **세 번째 자리**.
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   왜 본캐까지 떨어지는가 (2026-10-16)
 *   ═══════════════════════════════════════════════════════════════════════════
 *   `run_signups.character_id` 가 비면 **클리어가 그 일정에 영영 붙지 않는다**(붙이는 두
 *   경로가 그 컬럼만 읽는다 — `TimetableRun.signupCharacterId` 머리말). 그런데 묶음에도
 *   파티에도 캐릭터를 안 정한 사람이 실재하고(남이 정해 줄 수 없는 값이다), 그 사람이
 *   실제로 데려가는 것은 본캐다 — **목록 화면이 이미 그렇게 그리고 있다**
 *   (`memberBriefsOf` 의 본캐 폴백, 2026-09-02). 화면이 본캐라고 말하는데 등록은 빈칸을
 *   넣는 것이 어긋남이고, 이 줄이 그 어긋남을 없앤다.
 *
 * ★ **추적 중이고 사라지지 않은** 본캐만 쓴다. 추적하지 않는 캐릭터는 인게임 스케줄러와
 *   동기화되지 않아 클리어가 들어오지 않으므로, 그 id 를 넣으면 비워 두는 것과 결과가
 *   같으면서 **거짓 확정**만 남는다(`requireOwnedTrackedCharacter` 와 같은 선).
 * ★ 못 읽어도 **던지지 않는다.** 보조 정보이고, 실패하면 예전처럼 null 로 남는다 —
 *   화면이 그 사실을 주황 경고로 말한다(`clearWontLink`).
 */
async function loadMainCharacterIds(
  db: AdminDb,
  userIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const ids = unique(userIds);
  if (ids.length === 0) return new Map();
  const { data, error } = await db
    .from("characters")
    .select("id,user_id")
    .in("user_id", ids)
    .eq("is_main", true)
    .eq("is_tracked", true)
    .is("missing_since", null);
  if (error !== null) {
    console.warn(`[schedule-repo] 본캐 id 조회 실패: ${error.message}`);
    return new Map();
  }
  const byUser = new Map<string, string>();
  for (const row of data ?? []) {
    if (row.user_id === null) continue;
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, row.id);
  }
  return byUser;
}

/** `runCharacterOf` 가 읽는 구성원 한 줄의 최소 모양(`PartyMember` 가 맞는다). */
interface RunCharacterSource {
  readonly participantId: string;
  readonly personId: string;
  readonly isGuest: boolean;
  /** 파티 기본값 `party_participants.character_id`. */
  readonly characterId: string | null;
}

/**
 * ★ **그 사람이 이 묶음으로 일정에 가면 데려가는 캐릭터** — 순서: 묶음 → 파티 → 본캐.
 *   게스트는 캐릭터가 없다(`null` 이 정상). `createPartyRuns` 의 참가 기록과 **소요 시간
 *   추정의 참여자 목록**(`resolveBossDuration`)이 이 한 함수를 쓰고, 화면에 싣는 재료
 *   (`PartyBundleMemberWire.runBossMinutes` · `BundleOptionWire.memberBossMinutes`)도
 *   같다 — 두 벌이 되면 미리보기의 분과 저장되는 분이 갈라진다.
 * ★ `bundleCharacterByParticipant` 를 비워 넘기면 "묶음 지정 없음"(파티 → 본캐)이다.
 */
function runCharacterOf(
  member: RunCharacterSource,
  bundleCharacterByParticipant: ReadonlyMap<string, string>,
  mainCharacterByUser: ReadonlyMap<string, string>,
): string | null {
  return (
    bundleCharacterByParticipant.get(member.participantId) ??
    member.characterId ??
    (member.isGuest
      ? null
      : (mainCharacterByUser.get(member.personId) ?? null))
  );
}

/** "묶음 지정 없음" — `runCharacterOf` 가 파티 → 본캐로 떨어진다. */
const NO_BUNDLE_CHARACTERS: ReadonlyMap<string, string> = new Map();

/** 본캐 폴백이 필요한 사람만 — 게스트·파티 캐릭터가 있는 사람은 묻지 않는다. */
function mainLookupUserIds(members: readonly RunCharacterSource[]): string[] {
  return members.flatMap((member) =>
    member.isGuest || member.characterId !== null ? [] : [member.personId],
  );
}

/** 캐릭터 id → 그 캐릭터의 사람 값 지도. 캐릭터가 없으면(`null`) `null`. */
function bossMinutesOfCharacter(
  characterId: string | null,
  minutesByCharacter: ReadonlyMap<string, CharacterBossMinutes>,
): CharacterBossMinutes | null {
  if (characterId === null) return null;
  return minutesByCharacter.get(characterId) ?? NO_CHARACTER_MINUTES;
}

/**
 * ★ **일정 하나의 소요 시간 추정에 들어갈 참여자 목록**(`resolveBossDuration` 의
 *   `participants`) — 서버 `createPartyRuns` 와 봇 `!보스` 겹침 검사가 **이 함수 하나**를
 *   쓴다. 사람과 캐릭터는 참가 기록과 같다:
 *     · 가는 사람 = `participantPersonIds` 중 그 파티의 현 구성원(중복은 접는다);
 *     · 본인 = 요청의 `characterId`(이미 소유·추적 확인을 거친 값);
 *     · 나머지 = `runCharacterOf`(묶음 → 파티 → 본캐), 게스트 = `null`.
 * ★ 캐릭터마다 **모든** 사람 값을 읽는다 — 캐릭터 세기 k 를 거기서 읽는다
 *   (`boss-duration-estimate` 머리말 3절). 왕복은 본캐 조회 + 값 조회 두 번이다.
 */
async function buildRunDurationParticipants(
  db: AdminDb,
  input: {
    readonly members: readonly RunCharacterSource[];
    readonly bundleCharacterByParticipant: ReadonlyMap<string, string>;
    readonly mainCharacterByUser: ReadonlyMap<string, string>;
    readonly participantPersonIds: readonly string[];
    readonly myPersonId: string;
    readonly myCharacterId: string;
  },
): Promise<readonly (CharacterBossMinutes | null)[]> {
  const memberByPerson = new Map(
    input.members.map((member) => [member.personId, member]),
  );
  const characterIds = unique(input.participantPersonIds).flatMap(
    (personId): (string | null)[] => {
      const member = memberByPerson.get(personId);
      if (member === undefined) return []; // 구성원이 아니면 참가 기록도 안 생긴다.
      return [
        personId === input.myPersonId
          ? input.myCharacterId
          : runCharacterOf(
              member,
              input.bundleCharacterByParticipant,
              input.mainCharacterByUser,
            ),
      ];
    },
  );
  const minutesByCharacter = await loadCharacterBossMinutes(
    db,
    unique(characterIds.flatMap((id) => (id === null ? [] : [id]))),
  );
  return characterIds.map((id) => bossMinutesOfCharacter(id, minutesByCharacter));
}

/**
 * 봇 `!보스` 가 **데려갈 내 캐릭터**를 고르는 입구 — 웹과 같은 순서(묶음 → 파티 → 본캐,
 * `runCharacterOf`)다. 묶음은 `bundleId` 가 없으면 `createPartyRuns` 와 같은 대표 묶음.
 * 웹 일정 잡기 창은 묶음 payload 의 `myCharacterId`(묶음 → 파티)를 쓰고 없으면 본캐
 * (`characters[0]`)로 떨어진다 — 같은 결과다. 반환값은 **추적 확인 전**이라, 부르는 쪽이
 * `fetchMyRunCharacters` 안에서 다시 찾아야 한다(못 찾으면 본캐).
 */
export async function loadMyRunCharacterId(
  userId: string,
  input: { readonly partyId: PartyId; readonly bundleId?: string | null },
): Promise<string | null> {
  const db = getAdminDb();
  await requirePartyMembership(db, userId, input.partyId);
  const bundleId =
    input.bundleId === undefined || input.bundleId === null
      ? await ensurePartyBundleId(db, input.partyId)
      : await requireLiveBundle(db, input.partyId, input.bundleId);
  const members = await fetchPartyMembers(userId, input.partyId);
  const me = members.find((member) => member.personId === userId);
  if (me === undefined) return null;
  const [bundleCharacterByParticipant, mainCharacterByUser] = await Promise.all([
    loadBundleCharacters(db, bundleId),
    loadMainCharacterIds(db, mainLookupUserIds([me])),
  ]);
  return runCharacterOf(me, bundleCharacterByParticipant, mainCharacterByUser);
}

/**
 * 봇 `!보스` 가 겹침 검사 **전에** 쓰는 입구 — `createPartyRuns` 가 같은 요청으로 쓸
 * 참여자 목록을 미리 만든다. 묶음은 `bundleId` 가 없을 때 `createPartyRuns` 와 같은 규칙
 * (`ensurePartyBundleId` — 대표 묶음)으로 고른다.
 */
export async function loadRunDurationParticipants(
  userId: string,
  input: {
    readonly partyId: PartyId;
    readonly bundleId?: string | null;
    readonly participantPersonIds: readonly string[];
    readonly characterId: string;
  },
): Promise<readonly (CharacterBossMinutes | null)[]> {
  const db = getAdminDb();
  await requirePartyMembership(db, userId, input.partyId);
  const bundleId =
    input.bundleId === undefined || input.bundleId === null
      ? await ensurePartyBundleId(db, input.partyId)
      : await requireLiveBundle(db, input.partyId, input.bundleId);
  const members = await fetchPartyMembers(userId, input.partyId);
  const [bundleCharacterByParticipant, mainCharacterByUser] = await Promise.all([
    loadBundleCharacters(db, bundleId),
    loadMainCharacterIds(db, mainLookupUserIds(members)),
  ]);
  return buildRunDurationParticipants(db, {
    members,
    bundleCharacterByParticipant,
    mainCharacterByUser,
    participantPersonIds: input.participantPersonIds,
    myPersonId: userId,
    myCharacterId: input.characterId,
  });
}

/**
 * 행 + 보스 마스터 → 화면 타입.
 *
 * ⚠️ 마스터에서 사라진 보스(있을 수 없지만 FK 가 restrict 라 방어적으로)는 **버리지 않고**
 *   id 를 이름 자리에 넣는다. 조용히 사라지면 제목이 말없이 짧아진다.
 */
function toPartyBosses(
  rows: readonly PartyBossRow[],
  entries: ReadonlyMap<string, BossCatalogEntry>,
): readonly PartyBoss[] {
  return rows.map((row): PartyBoss => {
    const boss = entries.get(row.boss_difficulty_id);
    return {
      bossDifficultyId: row.boss_difficulty_id,
      koreanName: boss?.koreanName ?? row.boss_difficulty_id,
      bossKoreanName: boss?.bossKoreanName ?? row.boss_difficulty_id,
      shortName: boss?.shortName ?? row.boss_difficulty_id,
      difficulty: boss?.difficulty ?? "normal",
      cycle: boss?.cycle ?? "weekly",
      maxParty: boss?.maxParty ?? 6,
      crystalPriceMeso: boss?.crystalPriceMeso ?? null,
      sortOrder: row.sort_order,
      // null 을 기본값으로 접지 **않는다.** "정하지 않음"과 "20분을 골랐다"를 구분하는
      // 것이 이 컬럼의 존재 이유이고, 접는 자리는 화면과 배치 계산 쪽이다.
      durationMinutes: row.duration_minutes,
    };
  });
}

/**
 * 그 파티가 묶어서 도는 보스 목록.
 *
 * ★ **읽기는 공개 파티면 비로그인도 200 이다.** 공개 시간표에서 "이 파티는 무엇을 도는가"가
 *   보이지 않으면 공개할 이유가 없다. 판정은 `assertPartyVisible` 하나가 한다.
 * ★ 마이그레이션 미적용이면 **빈 배열**이다. 에러가 아니라 "아직 기능이 없다"이다.
 */
export async function fetchPartyBosses(
  viewerUserId: string | null,
  partyId: PartyId,
): Promise<readonly PartyBoss[]> {
  const db = getAdminDb();

  /*
    ★ 열람 검사와 본문 조회를 **동시에** 띄운다 (2026-08-18 성능 작업).
      검사가 거절하면 `Promise.all` 이 그대로 거절하므로 **한 바이트도 밖으로 나가지
      않는다** — 결과는 버려진다. 직렬로 두면 볼 수 있는 사람에게도 왕복 한 단계를
      더 기다리게 하는데, 원격 Supabase 왕복 1회가 ≈78ms 다.
  */
  const [, rows] = await Promise.all([
    assertPartyVisible(db, viewerUserId, partyId),
    loadPartyBossRows(db, partyId),
  ]);
  if (rows.length === 0) return [];

  const entries = getBossEntryMap(rows.map((row) => row.boss_difficulty_id));
  return toPartyBosses(rows, entries);
}


// ═════════════════════════════════════════════════════════════════════════════
// 보스 묶음 — **한 파티 안의 "이 조합"** (2단계, 2026-10-16)
// ═════════════════════════════════════════════════════════════════════════════
//
// 발주 문제: *"같은 두 사람이 보스 묶음·캐릭터·분배만 바꿔 여러 조합을 도는데 조합마다
// 파티를 새로 만들어야 한다."* 라이브 실측 — 같은 구성원인데 보스만 다른 활성 파티가
// 풍무고불빠따+신복관 **6개**, 바이보라+죠린 4개이고, 이름이 `본캐 림흉 돌먹` ·
// `은월 림흉 돌먹` 처럼 **캐릭터 이름으로만** 갈린다.
//
// ─────────────────────────────────────────────────────────────────────────────
// 소유권: **파티는 사람을, 묶음은 보스·캐릭터·분배를 갖는다**
// ─────────────────────────────────────────────────────────────────────────────
// 1단계(커밋 c176704)가 표를 만들고 백필까지 끝냈고, 2단계에서 바뀌는 것은 **권위**다.
//   · 보스 목록·순서·소요 시간 → 이미 묶음축이었다.
//   · 분배 방식·비율          → `coalesce(묶음, 파티)` 가 SQL 뷰에 이미 있다.
//   · **데려가는 캐릭터**      → 이제 묶음이 권위를 갖고 `party_participants.character_id`
//                               는 **기본값 공급**으로 내려간다. 그래서 1단계의 거울
//                               동기화가 없어졌다(`updateMyPartyCharacter` 머리말).
//
// ⚠️ **과거 수익은 한 푼도 움직이지 않는다.** 이 섹션이 쓰는 표는 `party_bundles` 와 그
//    자식 셋뿐이고 `boss_clears` · `run_drops` · `party_runs` 는 한 줄도 쓰지 않는다.
//    예외는 **하나**이고 의도된 것이다: 분배를 바꾸면 `recomputePartyWeekShares` 가
//    **이번 주** 런의 수령액을 다시 나눈다 — 파티 분배 저장이 이미 하는 일과 같은 함수,
//    같은 범위다(지난 주는 건드리지 않는다 · R3 · §1.3 D1).

/** 묶음 이름의 DB 상한(`party_bundles_name_shape` CHECK). */
const BUNDLE_NAME_MAX_LENGTH = 80;

/** 한 파티가 들 수 있는 활성 묶음 수. 상한이 없으면 목록이 고를 수 없는 길이가 된다. */
const MAX_ACTIVE_BUNDLES = 24;

/**
 * 묶음 조회의 선택 문자열.
 *
 * ⚠️ **리터럴이어야 한다.** 배열을 `join` 으로 이어 붙이면 PostgREST 타입 추론이 통째로
 *    죽어(`GenericStringError`) 임베딩 필드가 오류 타입이 된다(`timetable-repo` 의 같은
 *    주석). 여기서는 상수 하나에 담아 두 호출(파티 하나 · 내 파티 전부)이 같은 모양을
 *    쓰게 하고, 그래서 `BundleRaw` 한 타입으로 양쪽을 받는다.
 */
const BUNDLE_SELECT =
  "id,party_id,bundle_no,name,name_is_custom,sort_order,share_mode,crystal_follows_share,party_bundle_bosses(boss_difficulty_id,sort_order,duration_minutes),party_bundle_characters(participant_id,character_id),party_bundle_shares(participant_id,share_bp)";

interface BundleRaw {
  readonly id: string;
  readonly party_id: string;
  readonly bundle_no: number | null;
  readonly name: string;
  readonly name_is_custom: boolean;
  readonly sort_order: number;
  readonly share_mode: "auto_equal" | "manual" | null;
  readonly crystal_follows_share: boolean;
  readonly party_bundle_bosses: readonly {
    readonly boss_difficulty_id: string;
    readonly sort_order: number;
    readonly duration_minutes: number | null;
  }[];
  readonly party_bundle_characters: readonly {
    readonly participant_id: string;
    readonly character_id: string | null;
  }[];
  readonly party_bundle_shares: readonly {
    readonly participant_id: string;
    readonly share_bp: number | null;
  }[];
}

/**
 * 묶음 정렬 — **`bundle_no` 오름차순**.
 *
 * `sort_order` 가 아니라 번호로 세우는 이유는 §1.4 다: 번호는 사람이 "2묶음" 으로 부르는
 * 관리 식별자이고 재배열되지 않는다. 목록의 자리가 번호와 어긋나면 그 호칭이 쓸모없어진다.
 * (`sort_order` 는 표에 남아 있지만 바꾸는 입구가 아직 없다 — 바꿀 수 없는 값으로 정렬하면
 *  "왜 이 순서인가" 에 아무도 답할 수 없다.)
 */
function compareBundles(a: BundleRaw, b: BundleRaw): number {
  const left = a.bundle_no ?? Number.MAX_SAFE_INTEGER;
  const right = b.bundle_no ?? Number.MAX_SAFE_INTEGER;
  return left - right || (a.id < b.id ? -1 : 1);
}

async function loadBundleRaws(
  db: AdminDb,
  partyId: PartyId,
): Promise<readonly BundleRaw[]> {
  const rows = unwrap(
    await db
      .from("party_bundles")
      .select(BUNDLE_SELECT)
      .eq("party_id", partyId)
      /*
        보관된 묶음은 목록에 없다. 과거 런은 그것을 계속 가리키므로(그래서 하드 삭제를
        하지 않는다) 행은 살아 있지만, **지금 고를 수 있는 조합**이 아니다.
      */
      .is("archived_at", null),
    "묶음 목록 조회",
  );
  return [...rows].sort(compareBundles);
}

/** 묶음 id → 그 묶음이 속한 파티. 없으면 404(존재 여부도 알리지 않는다). */
async function loadBundleParty(
  db: AdminDb,
  bundleId: string,
): Promise<{ readonly partyId: PartyId; readonly archivedAt: string | null }> {
  const rows = unwrap(
    await db
      .from("party_bundles")
      .select("id,party_id,archived_at")
      .eq("id", bundleId)
      .limit(1),
    "묶음 조회",
  );
  const row = rows[0];
  if (row === undefined) throw partyNotVisible();
  return { partyId: row.party_id, archivedAt: row.archived_at };
}

/**
 * 묶음별 런 수. 보관을 막지는 않지만 **무엇이 걸려 있는지는 말해야 한다.**
 *
 * 취소된 런은 세지 않는다 — 화면이 "이 묶음으로 잡힌 일정 3건" 이라고 말할 때 그 3건은
 * 사람이 시간표에서 실제로 볼 수 있는 것이어야 한다.
 */
async function loadBundleRunCounts(
  db: AdminDb,
  bundleIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const counts = new Map<string, number>();
  if (bundleIds.length === 0) return counts;
  const rows = unwrap(
    await db
      .from("party_runs")
      .select("bundle_id")
      .in("bundle_id", [...bundleIds])
      .is("cancelled_at", null)
      .neq("status", "cancelled"),
    "묶음별 일정 수 조회",
  );
  for (const row of rows) {
    if (row.bundle_id === null) continue;
    counts.set(row.bundle_id, (counts.get(row.bundle_id) ?? 0) + 1);
  }
  return counts;
}

/**
 * 보스 행 → 화면 타입.
 *
 * ⚠️ 마스터에서 못 찾은 id 는 **버리지 않는다**(`toPartyBosses` 와 같은 규약) — 조용히
 *    사라지면 묶음의 보스 수가 말없이 줄고 이름도 함께 짧아진다.
 */
function toBundleBosses(
  rows: readonly {
    readonly boss_difficulty_id: string;
    readonly sort_order: number;
    readonly duration_minutes: number | null;
  }[],
): readonly PartyBundleBossWire[] {
  const sorted = [...rows].sort(
    (a, b) =>
      a.sort_order - b.sort_order ||
      (a.boss_difficulty_id < b.boss_difficulty_id ? -1 : 1),
  );
  const entries = getBossEntryMap(sorted.map((row) => row.boss_difficulty_id));
  return sorted.map((row): PartyBundleBossWire => {
    const boss = entries.get(row.boss_difficulty_id);
    return {
      bossDifficultyId: row.boss_difficulty_id,
      koreanName: boss?.koreanName ?? row.boss_difficulty_id,
      shortName: boss?.shortName ?? row.boss_difficulty_id,
      difficulty: boss?.difficulty ?? "normal",
      durationMinutes: row.duration_minutes,
    };
  });
}

/** 캐릭터 id → 이름. 묶음 캐릭터를 **이름으로** 보여 주기 위한 것뿐이다. */
async function loadBundleCharacterNames(
  db: AdminDb,
  characterIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const ids = unique(characterIds);
  if (ids.length === 0) return new Map();
  const rows = unwrap(
    await db.from("characters").select("id,character_name").in("id", ids),
    "묶음 캐릭터 이름 조회",
  );
  return new Map(rows.map((row) => [row.id, row.character_name] as const));
}

/**
 * 묶음 이름을 **자동으로** 만든다 — 보스 줄임말 + 인원.
 *
 * ★ 규칙의 주인은 `@/lib/domain/party-title` 하나다(`buildPartyTitle`). 파티 자동 제목과
 *   **같은 함수**를 쓰므로 `익세 하대 하카 2인` 이라는 모양이 두 곳에서 갈라지지 않는다.
 * ★ ⚠️ **파티 이름은 건드리지 않는다.** 1단계 백필이 파티 이름을 그대로 묶음 이름으로
 *   넣어 두었고, 파티의 자동 제목은 `refreshPartyAutoName` 이 따로 소유한다. 묶음을
 *   고칠 때 파티 이름까지 따라 바뀌면 **다른 묶음들의 식별이 통째로 흔들린다.**
 * ★ 보스가 없으면 번호로 떨어진다. 이름이 비면 DB CHECK(`btrim(name) <> ''`)가 영문
 *   제약 위반으로 500 을 만든다 — 그 자리에서 사람이 읽을 수 있는 이름을 준다.
 * ★ 인원은 **파티 구성원 수**다. 묶음이 사람을 고르지 않으므로(사람은 파티가 소유한다)
 *   `익세 하대 하카 3인` 의 3 은 파티 인원이고, 일정에 실제로 몇 명이 가는지는 등록할 때
 *   고르는 값이다(`entryPartySize`) — 이름에 넣으면 묶음마다 고정된 사실처럼 읽힌다.
 */
function autoBundleName(
  bosses: readonly PartyBundleBossWire[],
  memberCount: number,
  bundleNo: number | null,
): string {
  const title = buildPartyTitle(
    bosses.map((boss) => boss.shortName),
    memberCount,
  );
  if (title !== null) return title;
  return bundleNo === null ? "새 묶음" : `${String(bundleNo)}묶음`;
}

/**
 * 이름이 보스와 어긋났는가 — **사람이 적은 이름만** 판정한다 (2026-10-17 신고).
 *
 * ★ 판정의 주인은 `@/lib/domain/party-title.findStaleBossMentions` 하나이고, 그 머리말이
 *   "왜 이름을 일괄로 다시 짓지 않는가" 를 적고 있다. 여기서 하는 일은 **재료를 모으는
 *   것**뿐이다 — 줄임말은 난이도 단위지만 비교는 **보스 그룹** 단위라(난이도만 다른 것은
 *   어긋남으로 세지 않는다) `boss_difficulty_id` → `bossId` 를 풀어 넘긴다.
 * ★ 자동 이름(`name_is_custom = false`)은 보스에서 만들어지므로 어긋날 수 없다. 조회
 *   하나도 더 쓰지 않고 그 자리에서 빈 배열로 끊는다.
 */
function staleBossMentionsOf(
  name: string,
  nameIsCustom: boolean,
  bosses: readonly PartyBundleBossWire[],
): readonly string[] {
  if (!nameIsCustom) return [];
  const entries = getBossEntryMap(
    bosses.map((boss) => boss.bossDifficultyId),
  );
  return findStaleBossMentions(
    name,
    bosses.flatMap((boss) => {
      const entry = entries.get(boss.bossDifficultyId);
      /*
        마스터에서 못 찾은 id 는 **버리지 않고 그 자리를 비운다** — 그룹을 모르는 보스를
        "없다" 로 세면 이름이 맞는데도 어긋났다고 말할 수 있다. 빈 자리는 비교에서
        빠질 뿐이고, `toBundleBosses` 는 그 보스를 목록에 그대로 남긴다.
      */
      return entry === undefined ? [] : [entry.bossId];
    }),
  );
}

/**
 * 묶음 한 벌 → 화면 타입. **상속을 푼 값까지 함께** 싣는다.
 *
 * ★ 화면이 `coalesce` 를 다시 적지 않게 하는 것이 요점이다. 실효 방식은 SQL 뷰
 *   (`v_run_share_weights`)가 쓰는 것과 **같은 규칙**이어야 하고, 두 벌이 되면 화면이
 *   말하는 분배와 실제 정산이 갈라진다 — 돈이 걸린 어긋남이다.
 */
function toPartyBundle(
  raw: BundleRaw,
  viewerUserId: string,
  members: readonly PartyMember[],
  partyShareMode: "auto_equal" | "manual",
  partyShareBpByParticipant: ReadonlyMap<string, number | null>,
  characterNameById: ReadonlyMap<string, string>,
  runCount: number,
  durationSources: {
    readonly mainCharacterByUser: ReadonlyMap<string, string>;
    readonly minutesByCharacter: ReadonlyMap<string, CharacterBossMinutes>;
  },
  fixedSlot: FixedSlotBundleBrief | null,
): PartyBundleWire {
  const bundleCharacterByParticipant = new Map(
    raw.party_bundle_characters.flatMap((row) =>
      row.character_id === null
        ? []
        : [[row.participant_id, row.character_id] as const],
    ),
  );
  const bundleShareByParticipant = new Map(
    raw.party_bundle_shares.map(
      (row) => [row.participant_id, row.share_bp] as const,
    ),
  );
  /*
    보스를 **한 번만** 푼다. 자동 이름과 어긋남 판정이 같은 목록을 보아야 한다 —
    두 번 풀면 정렬·마스터 조회가 두 벌이 되고, 갈라지면 "실제 보스는 X" 라고 적은
    문장이 그 아래 얼굴 줄과 다른 말을 한다.
  */
  const bosses = toBundleBosses(raw.party_bundle_bosses);

  return {
    bundleId: raw.id,
    partyId: raw.party_id,
    bundleNo: raw.bundle_no,
    name: raw.name,
    nameIsCustom: raw.name_is_custom,
    autoName: autoBundleName(bosses, members.length, raw.bundle_no),
    staleBossMentions: staleBossMentionsOf(
      raw.name,
      raw.name_is_custom,
      bosses,
    ),
    shareMode: raw.share_mode,
    // 묶음 값이 있으면 그것, 없으면 파티 값 — SQL 뷰의 `coalesce` 와 같은 순서다.
    effectiveShareMode: raw.share_mode ?? partyShareMode,
    partyShareMode,
    crystalFollowsShare: raw.crystal_follows_share,
    bosses,
    members: members.map((member): PartyBundleMemberWire => {
      const bundleCharacterId =
        bundleCharacterByParticipant.get(member.participantId) ?? null;
      return {
        participantId: member.participantId,
        seatNo: member.seatNo,
        displayName: member.displayName,
        isGuest: member.isGuest,
        // `PartyMember` 에는 `isMe` 가 없다 — 판정의 주인은 화면이 아니라 세션이다.
        isMe: member.personId === viewerUserId,
        bundleCharacterId,
        bundleCharacterName:
          bundleCharacterId === null
            ? null
            : (characterNameById.get(bundleCharacterId) ?? null),
        partyCharacterId: member.characterId,
        partyCharacterName: member.characterName,
        /*
          ⚠️ 행이 없는 것(`undefined`)과 값이 빈 것(`null`)을 **같은 null 로** 접는다.
             뒤쪽은 캐릭터가 지워진 자리(`on delete set null`)이고, 둘 다 뜻이 "이 묶음에서는
             정하지 않았다" 로 같다 — 읽기는 파티 값으로 떨어진다.
        */
        bundleShareBp:
          bundleShareByParticipant.get(member.participantId) ?? null,
        partyShareBp: partyShareBpByParticipant.get(member.participantId) ?? null,
        // 소요 시간 추정 재료 — `createPartyRuns` 참가 기록과 같은 캐릭터(`runCharacterOf`).
        runBossMinutes: bossMinutesOfCharacter(
          runCharacterOf(
            member,
            bundleCharacterByParticipant,
            durationSources.mainCharacterByUser,
          ),
          durationSources.minutesByCharacter,
        ),
        partyFallbackBossMinutes: bossMinutesOfCharacter(
          runCharacterOf(member, NO_BUNDLE_CHARACTERS, durationSources.mainCharacterByUser),
          durationSources.minutesByCharacter,
        ),
      };
    }),
    runCount,
    fixedSlot,
  };
}

/**
 * 묶음별 **활성 고정팟**(2026-12-08 — `/parties` 묶음 카드의 `고정 · 매주 목 21:00` · 등록 창의
 * `이미 고정팟`). 한 묶음에 활성 규칙은 하나다(부분 유일 인덱스 `party_fixed_slots_bundle_active_uidx`).
 *
 * ★ 표가 없으면(마이그레이션 `20261208120000` 미적용) **빈 지도**다. 고정팟은 새 기능이고
 *   묶음 목록은 그것 없이도 성립한다 — `hasPartyBossFeature` 와 같은 판단이다. 다른 실패는
 *   그대로 500 이다(조용히 빈 목록을 내면 "고정팟이 사라졌다" 는 거짓을 그린다).
 * ★ 못 잡은 회차(`lastSkip`)는 **이번 주 이상일 때만** 싣는다(`toFixedSlotSkipNote`) — 판정을
 *   서버가 해서 화면이 렌더 중에 시계를 읽지 않게 한다.
 */
async function loadBundleFixedSlots(
  db: AdminDb,
  bundleIds: readonly string[],
): Promise<ReadonlyMap<string, FixedSlotBundleBrief>> {
  const byBundle = new Map<string, FixedSlotBundleBrief>();
  if (bundleIds.length === 0) return byBundle;
  const result = await db
    .from("party_fixed_slots")
    .select(
      "id,bundle_id,day_offset,start_minute,ended_at,last_skipped_week_key,last_skip_reason",
    )
    .in("bundle_id", [...bundleIds])
    .is("ended_at", null);
  if (isMissingRelation(result.error)) return byBundle;
  const rows = unwrap(result, "묶음 고정팟 조회");
  const currentWeekKey = getWeekKey(new Date());
  for (const row of rows) {
    const brief = toFixedSlotBrief(row);
    if (brief === null) continue;
    byBundle.set(row.bundle_id, {
      ...brief,
      lastSkip: toFixedSlotSkipNote(row, currentWeekKey),
    });
  }
  return byBundle;
}

/** 등록 창 묶음 옵션용 — 시각만. 못 잡은 회차는 `/parties` 가 말한다(등록 창에 경고를 하나 더 쌓지 않는다). */
function fixedSlotBriefOf(
  slot: FixedSlotBundleBrief | null,
): FixedSlotBrief | null {
  if (slot === null) return null;
  return { id: slot.id, dayOffset: slot.dayOffset, startMinute: slot.startMinute };
}

/**
 * 그 파티의 묶음 전부.
 *
 * ★ **구성원만** 볼 수 있다. 묶음에는 분배 비율이 실리고 그것은 정산 값이다 —
 *   `fetchPartyShares` 가 같은 이유로 같은 선을 긋는다(공개 시간표에 실려서는 안 된다).
 *   공개 파티가 "무엇을 도는가" 를 보여 주는 길은 `fetchPartyBosses` 로 이미 있다.
 */
export async function fetchPartyBundles(
  userId: string,
  partyId: PartyId,
): Promise<readonly PartyBundleWire[]> {
  const db = getAdminDb();
  await requirePartyMembership(db, userId, partyId);

  const [raws, members, shares] = await Promise.all([
    loadBundleRaws(db, partyId),
    fetchPartyMembers(userId, partyId),
    buildPartySharesPayload(db, partyId),
  ]);

  const [runCounts, characterNameById, fixedSlotByBundle] = await Promise.all([
    loadBundleRunCounts(
      db,
      raws.map((raw) => raw.id),
    ),
    loadBundleCharacterNames(
      db,
      raws.flatMap((raw) =>
        raw.party_bundle_characters.flatMap((row) =>
          row.character_id === null ? [] : [row.character_id],
        ),
      ),
    ),
    // 같은 단에 나란히 — 묶음 id 만 있으면 되고 다른 조회의 결과를 쓰지 않는다.
    loadBundleFixedSlots(
      db,
      raws.map((raw) => raw.id),
    ),
  ]);

  const partyShareBpByParticipant = new Map(
    shares.participants.map(
      (participant) =>
        [participant.participantId, participant.shareBp] as const,
    ),
  );

  /*
    ★ 소요 시간 추정 재료(2026-10-21 저녁) — 구성원마다 데려갈 캐릭터의 사람 값 전부.
      묶음 편집 창이 빈 칸의 배율 합산을 서버(`createPartyRuns`)와 같은 입력으로 그린다.
      왕복은 본캐 + 값 두 번이고 묶음 수와 무관하다.
  */
  const mainCharacterByUser = await loadMainCharacterIds(
    db,
    mainLookupUserIds(members),
  );
  const minutesByCharacter = await loadCharacterBossMinutes(
    db,
    unique([
      ...raws.flatMap((raw) =>
        raw.party_bundle_characters.flatMap((row) =>
          row.character_id === null ? [] : [row.character_id],
        ),
      ),
      ...members.flatMap((member) =>
        member.characterId === null ? [] : [member.characterId],
      ),
      ...mainCharacterByUser.values(),
    ]),
  );

  return raws.map((raw) =>
    toPartyBundle(
      raw,
      userId,
      members,
      shares.shareMode,
      partyShareBpByParticipant,
      characterNameById,
      runCounts.get(raw.id) ?? 0,
      { mainCharacterByUser, minutesByCharacter },
      fixedSlotByBundle.get(raw.id) ?? null,
    ),
  );
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 일정 잡기 목록 — **내 모든 파티의 모든 활성 묶음을 한 번에**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * ★ **고르는 횟수를 늘리지 않기 위한 함수다**(§1.1.1). 빈 칸을 누르면 묶음 하나를 고르고
 *   끝이어야 한다 — 파티를 고른 뒤 묶음을 고르는 2단이 되면 이번 작업은 실패다. 그래서
 *   평평한 목록을 내려 주고, 어느 파티인지는 `partyName` 이 말한다.
 *
 * ★ 왕복은 **파티 목록 + 묶음 + 내 참가자 행 + 캐릭터 이름**이고 묶음 수와 무관하다.
 *   `fetchParties` 를 그대로 쓰는 이유는 얼굴 재료(`Party.members` · 게스트 얼굴 캐시)가
 *   이미 거기서 조립되기 때문이다 — 여기서 다시 모으면 그 조립이 두 벌이 된다.
 * ★ **남의 공개 파티는 후보가 아니다.** 서버가 구성원만 일정을 잡게 하므로
 *   (`createPartyRuns` 의 `requirePartyMembership`) 목록에 두면 눌러 봐야 403 이다.
 *   판정은 `fetchParties` 가 공개 파티의 `members` 를 빈 배열로 내려 주는 사실을 쓴다
 *   (`timetable-run-dialog` 의 `myParties` 와 같은 선).
 */
export async function fetchMyBundles(
  userId: string | null,
): Promise<readonly BundleOptionWire[]> {
  if (userId === null) return [];
  const db = getAdminDb();

  const parties = (await fetchParties(userId)).filter(
    (party) => party.members.length > 0,
  );
  if (parties.length === 0) return [];
  const partyById = new Map(parties.map((party) => [party.partyId, party]));
  const partyIds = [...partyById.keys()];

  const [raws, myParticipants] = await Promise.all([
    (async () =>
      unwrap(
        await db
          .from("party_bundles")
          .select(BUNDLE_SELECT)
          .in("party_id", partyIds)
          .is("archived_at", null),
        "내 묶음 목록 조회",
      ))(),
    /*
      ── **내 참가자 행** ──────────────────────────────────────────────────────
      묶음 캐릭터는 `participant_id` 로 매여 있어, "내 것" 을 고르려면 내 참가자 id 가
      필요하다. 파티마다 한 행이라 왕복 한 번으로 전부 받는다.
    */
    (async () =>
      unwrap(
        await db
          .from("party_participants")
          .select("id,party_id,character_id")
          .eq("user_id", userId)
          .is("left_at", null)
          .in("party_id", partyIds),
        "내 참가자 행 조회",
      ))(),
  ]);

  const myParticipantByParty = new Map(
    myParticipants.map((row) => [row.party_id, row] as const),
  );

  /*
    ── 소요 시간 추정 재료 (2026-10-21 저녁) ─────────────────────────────────────
    구성원마다 **이 묶음으로 가면 데려갈 캐릭터**(묶음 → 파티 → 본캐 — `runCharacterOf`,
    `createPartyRuns` 참가 기록과 같은 함수)의 사람 값 전부. 일정 잡기 창이 체크한
    참여자들의 배율 합산 미리보기를 서버와 같은 입력으로 그린다(`resolveBossDuration`).
    ★ 왕복은 구성원 + 본캐 + 값 세 번이고 파티·묶음 수와 무관하다.
  */
  /*
    ★ **번호(`member_no`)순으로 읽는다**(2026-12-10). 아래 `membersByParty` 가 이 순서를 그대로 이어받고,
      `memberCharacters` 지도의 키 순서가 곧 화면의 "구성원 캐릭터 한 줄" 순서다 — 참여자 체크 목록
      (`fetchPartyMembers`, 같은 `member_no` 순)과 같은 순서여야 구성원 조회 전후로 줄이 바뀌지 않는다.
    ★ `display_name` 은 캐릭터가 없는 사람의 이름 자리다(같은 지도 — 아래 ★).
  */
  const allMembers = unwrap(
    await db
      .from("party_participants")
      .select("id,party_id,user_id,guest_id,character_id,display_name,member_no")
      .in("party_id", partyIds)
      .is("left_at", null)
      .order("member_no", { ascending: true }),
    "묶음 구성원 캐릭터 조회",
  ).flatMap((row) => {
    const personId = row.user_id ?? row.guest_id;
    if (personId === null) return [];
    return [
      {
        partyId: row.party_id,
        participantId: row.id,
        personId,
        isGuest: row.user_id === null,
        characterId: row.character_id,
        displayName: row.display_name,
      },
    ];
  });
  const membersByParty = new Map<string, (typeof allMembers)[number][]>();
  for (const member of allMembers) {
    membersByParty.set(member.partyId, [
      ...(membersByParty.get(member.partyId) ?? []),
      member,
    ]);
  }
  const mainCharacterByUser = await loadMainCharacterIds(
    db,
    mainLookupUserIds(allMembers),
  );
  const minutesByCharacter = await loadCharacterBossMinutes(
    db,
    unique([
      ...raws.flatMap((raw) =>
        raw.party_bundle_characters.flatMap((row) =>
          row.character_id === null ? [] : [row.character_id],
        ),
      ),
      ...allMembers.flatMap((member) =>
        member.characterId === null ? [] : [member.characterId],
      ),
      ...mainCharacterByUser.values(),
    ]),
  );

  const [characterById, fixedSlotByBundle] = await Promise.all([
    /*
      ★ 이름이 필요한 캐릭터 전부를 **한 번의 `.in()`** 으로 — 묶음 지정 · 내 파티 기본값에 더해
        (2026-12-10) **구성원 전원의 파티 기본값과 본캐**까지. 판 줄의 구성원 캐릭터 한 줄
        (`memberCharacters`)이 `runCharacterOf` 가 고를 수 있는 세 출처 어디에서든 이름을 찾아야
        한다. 묶음마다 묻지 않는다 — 왕복은 묶음 수와 무관하게 한 번이다.
      ★ `is_main` 도 함께 읽는다(P1, 2026-12-10). 화면이 `participantLabel` 의 규칙(본캐면 괄호 없음)으로
        그리려면 **그 캐릭터가 그 사람의 본캐인가**를 알아야 한다. 표시명(`display_name`)은 가입 때 정해진
        스냅샷이라 본캐를 바꾸거나 개명해도 따라가지 않으므로, 이름 비교로는 가를 수 없다(`레벨왕` 으로
        가입해 본캐가 `더저` 면 `레벨왕(더저)` 가 나왔다). 판정은 `PartyMember.isMainCharacter` 와 같은
        컬럼(`characters.is_main`)이다 — 본캐 id 지도(`mainCharacterByUser`)와 비교하지 않는 이유는 그 지도가
        **파티 캐릭터가 없는 사람만** 담고(`mainLookupUserIds`) 추적 중인 본캐만 담기 때문이다.
        `loadBundleCharacterNames` 는 `fetchPartyBundles` 도 쓰므로 모양을 바꾸지 않고 여기서 직접 읽는다.
    */
    (async () => {
      const ids = unique([
        ...raws.flatMap((raw) =>
          raw.party_bundle_characters.flatMap((row) =>
            row.character_id === null ? [] : [row.character_id],
          ),
        ),
        ...myParticipants.flatMap((row) =>
          row.character_id === null ? [] : [row.character_id],
        ),
        ...allMembers.flatMap((member) =>
          member.characterId === null ? [] : [member.characterId],
        ),
        ...mainCharacterByUser.values(),
      ]);
      if (ids.length === 0) {
        return new Map<string, { readonly name: string; readonly isMain: boolean }>();
      }
      const rows = unwrap(
        await db
          .from("characters")
          .select("id,character_name,is_main")
          .in("id", ids),
        "묶음 캐릭터 이름 조회",
      );
      return new Map(
        rows.map(
          (row) =>
            [row.id, { name: row.character_name, isMain: row.is_main }] as const,
        ),
      );
    })(),
    /*
      ★ 등록 창이 **이미 고정된 묶음**의 고정 체크를 막는다(2026-12-08 2라운드 D4). 왕복 한 번이고
        묶음 수와 무관하다. 마이그레이션 전에는 빈 지도라 전부 `null` 로 접힌다.
    */
    loadBundleFixedSlots(
      db,
      raws.map((raw) => raw.id),
    ),
  ]);

  const nameOf = (partyId: string): string =>
    partyById.get(partyId)?.name ?? "";

  return [...raws]
    .sort(
      (a, b) =>
        /*
          파티끼리 먼저 모으고(이름순) 그 안에서 번호순. 묶음이 많아지면 같은 파티의
          조합이 목록 곳곳에 흩어져 있는 것이 가장 읽기 어렵다.
        */
        (nameOf(a.party_id) < nameOf(b.party_id)
          ? -1
          : nameOf(a.party_id) > nameOf(b.party_id)
            ? 1
            : 0) || compareBundles(a, b),
    )
    .flatMap((raw): readonly BundleOptionWire[] => {
      const party = partyById.get(raw.party_id);
      if (party === undefined) return [];
      const mine = myParticipantByParty.get(raw.party_id) ?? null;
      const bundleCharacterId =
        mine === null
          ? null
          : (raw.party_bundle_characters.find(
              (row) => row.participant_id === mine.id,
            )?.character_id ?? null);
      /*
        ★ 순서는 **묶음 → 파티**다. `createPartyRuns` 가 참가 기록을 만들 때 쓰는 것과
          **같은 순서**여야 한다 — 목록이 보여 준 캐릭터와 실제로 등록되는 캐릭터가
          다르면 그 화면은 거짓말을 한다. (본캐 폴백은 여기서 하지 않는다: 목록은
          "정해 둔 값"을 보여 주고, 정하지 않았다는 사실 자체가 화면이 말할 내용이다.)
      */
      const effectiveCharacterId =
        bundleCharacterId ?? mine?.character_id ?? null;
      /*
        ★ 자동 이름·어긋남 판정은 `toPartyBundle` 과 **같은 두 함수**를 부른다. 두
          목록이 같은 묶음을 두고 다른 말을 하면 `/parties` 에서 고친 사람이 일정
          잡기에서 그 사실을 확인할 수 없다.
        ★ 인원은 **파티 구성원 수**다(`autoBundleName` 머리말). 묶음이 사람을 고르지
          않으므로 `party.memberCount` 가 그 값이다.
      */
      const bosses = toBundleBosses(raw.party_bundle_bosses);
      const bundleCharacterByParticipant = new Map(
        raw.party_bundle_characters.flatMap((row) =>
          row.character_id === null
            ? []
            : [[row.participant_id, row.character_id] as const],
        ),
      );
      /*
        ★ 분과 캐릭터가 **같은 캐릭터**를 가리키도록 `runCharacterOf` 를 한 번만 부르고 두 지도에 함께
          넣는다(`BundleOptionWire.memberCharacters` 머리말).
        ★ 캐릭터 지도는 **구성원 번호순으로 채운다**(위 `allMembers` 의 ORDER BY). 키가 UUID(`personId`)라 정수
          인덱스로 읽히지 않으므로 객체는 넣은 순서를 지키고, `JSON.stringify` 도 그 순서로 쓴다 — 화면이 키
          순서를 그대로 읽는다(`roundCharacterNames`).
        ★ 캐릭터가 없으면(게스트 · 정하지 않았고 본캐도 추적하지 않음 · 행을 못 찾음) 이름은 **그 사람의 표시명**
          (`party_participants.display_name`)이고 `isMain` 은 `false` 다. 화면의 `participantLabel` 이 캐릭터 없는
          사람을 부르는 값과 같다(정식 사용자는 가입 때의 이름, 게스트는 닉네임 — 괄호 없음).
        ★ `isMain` 은 그 캐릭터 행의 `is_main` 이다(위 조회 ★ — P1). 게스트는 캐릭터가 없으므로 언제나 `false`.
      */
      const memberBossMinutes: Record<string, CharacterBossMinutes | null> = {};
      const memberCharacters: Record<string, BundleMemberCharacterWire> = {};
      for (const member of membersByParty.get(raw.party_id) ?? []) {
        const runCharacterId = runCharacterOf(
          member,
          bundleCharacterByParticipant,
          mainCharacterByUser,
        );
        memberBossMinutes[member.personId] = bossMinutesOfCharacter(
          runCharacterId,
          minutesByCharacter,
        );
        const runCharacter =
          runCharacterId === null ? undefined : characterById.get(runCharacterId);
        memberCharacters[member.personId] =
          runCharacter === undefined
            ? { name: member.displayName, isMain: false }
            : { name: runCharacter.name, isMain: runCharacter.isMain };
      }
      return [
        {
          bundleId: raw.id,
          partyId: raw.party_id,
          bundleNo: raw.bundle_no,
          name: raw.name,
          autoName: autoBundleName(bosses, party.memberCount, raw.bundle_no),
          staleBossMentions: staleBossMentionsOf(
            raw.name,
            raw.name_is_custom,
            bosses,
          ),
          partyName: party.name,
          memberCount: party.memberCount,
          bosses,
          members: party.members,
          myCharacterId: effectiveCharacterId,
          myCharacterName:
            effectiveCharacterId === null
              ? null
              : (characterById.get(effectiveCharacterId)?.name ?? null),
          // 묶음 쪽에 행이 있을 때만 "지정" 이다. 파티 폴백은 지정이 아니다.
          myCharacterAssigned: bundleCharacterId !== null,
          memberBossMinutes,
          memberCharacters,
          fixedSlot: fixedSlotBriefOf(fixedSlotByBundle.get(raw.id) ?? null),
        },
      ];
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// 묶음 쓰기
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 자동 이름을 다시 만든다. **`name_is_custom` 이 false 인 묶음만.**
 *
 * 사용자가 적은 이름은 **절대 덮지 않는다.** 그 판정은 값 비교가 아니라 비트 하나
 * (`name_is_custom`)로 한다 — "지금 이름이 자동 제목과 같으니 자동이겠지" 식의 추론은
 * 보스를 바꾸는 순간 사람이 적은 이름을 자동으로 오인한다(`refreshPartyAutoName` 과 같은 규약).
 */
async function refreshBundleAutoName(
  db: AdminDb,
  userId: string,
  bundleId: string,
  partyId: PartyId,
): Promise<void> {
  const rows = unwrap(
    await db
      .from("party_bundles")
      .select("id,bundle_no,name,name_is_custom")
      .eq("id", bundleId)
      .limit(1),
    "묶음 이름 상태 조회",
  );
  const row = rows[0];
  if (row === undefined) return;

  const [bossRows, members] = await Promise.all([
    (async () =>
      unwrap(
        await db
          .from("party_bundle_bosses")
          .select("boss_difficulty_id,sort_order,duration_minutes")
          .eq("bundle_id", bundleId),
        "묶음 보스 조회",
      ))(),
    fetchPartyMembers(userId, partyId),
  ]);

  const next = autoBundleName(
    toBundleBosses(bossRows),
    members.length,
    row.bundle_no,
  );
  if (next === row.name && !row.name_is_custom) return;

  unwrap(
    await db
      .from("party_bundles")
      .update({ name: next, name_is_custom: false })
      .eq("id", bundleId)
      .select("id"),
    "묶음 자동 이름 저장",
  );
}

/**
 * 묶음 분배를 저장한다 — 상속 / 균등 / 가중치 (`BundleShareInput`).
 *
 * ★ **여기서 나눗셈을 하지 않는다.** 가중치 → 만분율 환산은 `distribute_meso()` 한
 *   구현이 한다(`setPartyShares` 와 같은 근거 — 웹·봇·집계 뷰가 같은 답을 내야 한다).
 * ★ 상속은 **행을 지운다.** 0 을 남기면 "이 사람 몫이 없다" 는 약정으로 읽히고,
 *   `coalesce(묶음, 파티)` 가 파티 값을 보는 길이 막힌다.
 */
async function saveBundleShare(
  db: AdminDb,
  bundleId: string,
  partyId: PartyId,
  share: BundleShareInput,
): Promise<void> {
  const memberRows = unwrap(
    await db
      .from("party_participants")
      .select("id")
      .eq("party_id", partyId)
      .is("left_at", null),
    "파티 구성원 조회",
  );
  const memberIds = new Set(memberRows.map((row) => row.id));

  if (share.kind === "inherit" || share.kind === "equal") {
    unwrap(
      await db
        .from("party_bundles")
        .update({ share_mode: share.kind === "equal" ? "auto_equal" : null })
        .eq("id", bundleId)
        .select("id"),
      "묶음 분배 방식 저장",
    );
    /*
      비율 행은 두 경우 모두 지운다. `equal` 에서 남겨 두면 나중에 `manual` 로 되돌리는
      순간 **사용자가 지운 줄 아는 값이 되살아난다.**
    */
    unwrap(
      await db
        .from("party_bundle_shares")
        .delete()
        .eq("bundle_id", bundleId)
        .select("bundle_id"),
      "묶음 분배 비율 지우기",
    );
    return;
  }

  const submitted = new Map<string, number>();
  for (const entry of share.weights) {
    if (!memberIds.has(entry.participantId)) {
      throw ApiError.badRequest(
        "이 파티의 구성원이 아닌 사람이 들어 있습니다.",
      );
    }
    if (submitted.has(entry.participantId)) {
      throw ApiError.badRequest("같은 구성원이 두 번 들어 있습니다.");
    }
    submitted.set(entry.participantId, entry.weight);
  }
  /*
    ★ **전원을 함께 보내야 한다.** 빠진 사람을 0 으로 암묵 처리하면 화면이 한 줄을 못
      보낸 버그가 곧바로 "그 사람 몫은 0" 이라는 금전 약정이 된다(`setPartyShares` 와
      같은 규약).
  */
  if (submitted.size !== memberIds.size) {
    throw ApiError.badRequest("구성원 전원의 분배 배율을 함께 보내야 합니다.");
  }
  const ids = [...submitted.keys()];
  const weights = ids.map((id) => submitted.get(id) ?? 0);
  if (weights.reduce((sum, value) => sum + value, 0) <= 0) {
    throw ApiError.badRequest(
      "분배 배율의 합이 0 입니다. 최소 한 명은 0보다 큰 값을 가져야 합니다.",
    );
  }

  const bpRows = unwrap(
    await db.rpc("distribute_meso", {
      p_total: RUN_SHARE_BP_TOTAL,
      p_keys: ids,
      p_weights: weights,
    }),
    "묶음 분배 비율 환산",
  );
  const bpByParticipant = new Map(
    bpRows.map((entry) => [entry.key, entry.amount] as const),
  );

  unwrap(
    await db
      .from("party_bundles")
      .update({ share_mode: "manual" })
      .eq("id", bundleId)
      .select("id"),
    "묶음 분배 방식 저장",
  );
  unwrap(
    await db
      .from("party_bundle_shares")
      .upsert(
        ids.map((participantId) => ({
          bundle_id: bundleId,
          participant_id: participantId,
          share_bp: Number(bpByParticipant.get(participantId) ?? 0),
        })),
        { onConflict: "bundle_id,participant_id" },
      )
      .select("bundle_id"),
    "묶음 분배 비율 저장",
  );
}

/**
 * 묶음 하나를 저장한다 — **만들기와 고치기가 같은 몸통을 쓴다.**
 *
 * 두 경로가 하는 일이 글자 그대로 같기 때문이다(보스·이름·캐릭터·분배를 그 묶음에 쓴다).
 * 다른 것은 "묶음 행이 이미 있는가" 하나뿐이고, 그 차이를 함수 두 벌로 갚으면 "만들 때는
 * 저장되는데 고칠 때는 안 되는" 칸이 반드시 생긴다.
 *
 * ⚠️ 순서에 근거가 있다: ① 보스 → ② 이름 → ③ 캐릭터 → ④ 분배.
 *   · 이름이 보스 **뒤**인 이유: 자동 이름이 보스 줄임말로 만들어지므로 보스가 먼저
 *     저장돼 있어야 방금 고른 조합이 이름에 들어간다.
 *   · 분배가 **맨 뒤**인 이유: 그 단계만 `recomputePartyWeekShares` 로 이번 주 수령액을
 *     움직인다. 앞 단계가 실패했을 때 **금액만 바뀐 상태**를 남기지 않는다.
 */
async function saveBundleBody(
  db: AdminDb,
  userId: string,
  bundleId: string,
  partyId: PartyId,
  myParticipantId: string,
  body: SaveBundleBody,
  now: Date,
): Promise<void> {
  // ① 보스 목록 — **생략하면 보존**이다(DB 함수가 소요 시간까지 보존한다).
  if (body.bossDifficultyIds !== undefined) {
    const pairs = pairBossDurations(
      body.bossDifficultyIds,
      body.durationMinutes,
    );
    const bossIds = pairs.map(([bossId]) => bossId);
    if (bossIds.length > MAX_PARTY_BOSSES) {
      throw ApiError.badRequest(
        `한 묶음에 등록할 수 있는 보스는 ${String(MAX_PARTY_BOSSES)}개까지입니다.`,
      );
    }
    const known = getBossEntryMap(bossIds);
    for (const bossId of bossIds) {
      if (!known.has(bossId)) {
        throw ApiError.badRequest("등록할 수 없는 보스입니다.");
      }
    }
    // 옛 탭 · 손으로 만든 요청 방어. 고르는 목록에는 이미 없다(`getTrackedBossCatalog`).
    if (bossIds.some(isRetiredBoss)) throw retiredBossRejected();

    const result = await db.rpc("set_party_bundle_bosses", {
      p_bundle_id: bundleId,
      p_boss_difficulty_ids: bossIds,
      /*
        소요 시간을 **아무것도 안 말했으면 배열을 보내지 않는다** — DB 함수가 기존 값을
        보존하는 신호다(`writePartyBosses` 가 이미 같은 판단을 한다). 배열을 주면
        "전부 말했다" 는 뜻이라 빈 자리가 **지워진다.**
        ⚠️ 캐스트가 있는 이유: 생성 타입이 배열 원소의 null 을 표현하지 못해 `number[]`
           로 나온다. 값이 아니라 **타입만** 좁은 쪽에 맞춘다(`writePartyBosses` 와 같다).
      */
      ...(body.durationMinutes === undefined
        ? {}
        : {
            p_duration_minutes: pairs.map(
              ([, minutes]) => minutes,
            ) as number[],
          }),
    });
    if (result.error !== null) {
      console.error(
        `[schedule-repo] set_party_bundle_bosses 실패: ${result.error.message}`,
      );
      throw ApiError.badRequest(
        "보스 목록을 저장하지 못했습니다. 보스와 소요 시간을 확인해 주세요.",
      );
    }
  }

  // ② 이름 — 빈 문자열은 **자동 이름으로 되돌리기**이지 "안 바꿈" 이 아니다.
  if (body.name !== undefined) {
    const trimmed = body.name.trim().slice(0, BUNDLE_NAME_MAX_LENGTH);
    if (trimmed === "") {
      await refreshBundleAutoName(db, userId, bundleId, partyId);
    } else {
      unwrap(
        await db
          .from("party_bundles")
          .update({ name: trimmed, name_is_custom: true })
          .eq("id", bundleId)
          .select("id"),
        "묶음 이름 저장",
      );
    }
  } else if (body.bossDifficultyIds !== undefined) {
    /*
      이름은 안 보냈는데 보스가 바뀌었다 → **자동 이름인 묶음만** 따라 바꾼다.
      사람이 적은 이름은 건드리지 않는다(`refreshBundleAutoName` 머리말).
    */
    await refreshBundleAutoName(db, userId, bundleId, partyId);
  }

  // ③ 내 캐릭터 — **내 줄만** 고칠 수 있다(§ `BUNDLE_OTHER_CHARACTER_NOTE`).
  if (body.myCharacterId !== undefined) {
    const characterId =
      body.myCharacterId === null
        ? null
        : await requireOwnedTrackedCharacter(db, userId, body.myCharacterId);
    const result = await db.rpc("set_party_bundle_character", {
      p_bundle_id: bundleId,
      p_participant_id: myParticipantId,
      /*
        생성 타입은 `p_character_id: string` 이라 스칼라 null 을 표현하지 못한다. DB
        함수는 null 을 받아 **행을 지우는** 것이 계약이므로(빈 행을 남기면 파티 기본값으로
        떨어지는 길이 막힌다) 타입만 여기서 넓힌다.
      */
      p_character_id: characterId as unknown as string,
    });
    if (result.error !== null) {
      console.error(
        `[schedule-repo] set_party_bundle_character 실패: ${result.error.message}`,
      );
      throw ApiError.internal();
    }
  }

  // ④ 분배 — 세 경우뿐이다(`BundleShareInput`).
  if (body.share !== undefined) {
    await saveBundleShare(db, bundleId, partyId, body.share);
  }
  if (body.crystalFollowsShare !== undefined) {
    unwrap(
      await db
        .from("party_bundles")
        .update({ crystal_follows_share: body.crystalFollowsShare })
        .eq("id", bundleId)
        .select("id"),
      "결정석 포함 설정 저장",
    );
  }
  /*
    ★ 분배가 바뀌었으면 **이번 주** 런의 수령액을 다시 나눈다. 파티 분배 저장이 이미
      하는 일과 같은 함수·같은 범위다 — 지난 주는 건드리지 않는다(R3 · §1.3 D1).
    ★ 보스·이름·캐릭터만 고쳤으면 부르지 않는다. 그 셋은 **앞으로의 계획**이고 이미 잡힌
      런의 금액과 무관하다.
  */
  if (body.share !== undefined || body.crystalFollowsShare !== undefined) {
    await recomputePartyWeekShares(db, partyId, getWeekKey(now));
  }
}

/**
 * 묶음 만들기.
 *
 * ★ **`ensure_party_bundle` 을 쓰지 않는다.** 그 함수는 "없으면 하나 만든다" 이고 여기는
 *   "하나 더 만든다" 다 — 부르면 기존 묶음을 돌려받아 **그 묶음을 덮어쓴다.**
 * ★ 번호는 **트리거가** 넣는다(`party_bundles_assign_bundle_no`, advisory lock). 앱이
 *   `max + 1` 을 계산하면 웹과 봇이 각자 세다 겹치고, 겹친 번호는 §1.4 를 깨뜨린다.
 * ★ 이름은 **자리만** 채워 넣고 본문 저장이 다시 쓴다. DB CHECK 가 빈 이름을 거절하므로
 *   INSERT 에 값이 필요한데, 이 시점에는 보스가 없어 자동 이름을 만들 재료가 없다.
 */
export async function createPartyBundle(
  userId: string,
  partyId: PartyId,
  body: SaveBundleBody,
  now: Date = new Date(),
): Promise<readonly PartyBundleWire[]> {
  const db = getAdminDb();
  const myParticipantId = await requirePartyMembership(db, userId, partyId);

  const existing = unwrap(
    await db
      .from("party_bundles")
      .select("id")
      .eq("party_id", partyId)
      .is("archived_at", null),
    "묶음 수 확인",
  );
  if (existing.length >= MAX_ACTIVE_BUNDLES) {
    throw ApiError.badRequest(
      `한 파티에 둘 수 있는 묶음은 ${String(MAX_ACTIVE_BUNDLES)}개까지입니다. 쓰지 않는 묶음을 먼저 보관해 주세요.`,
    );
  }

  const created = unwrap(
    await db
      .from("party_bundles")
      .insert({
        party_id: partyId,
        name: "새 묶음",
        name_is_custom: false,
        // null = 파티 설정을 따른다. 기본값으로 굳히면 파티 분배를 바꿔도 안 따라온다.
        share_mode: null,
      })
      .select("id"),
    "묶음 만들기",
  );
  const bundleId = created[0]?.id;
  if (bundleId === undefined) throw ApiError.internal();

  await saveBundleBody(
    db,
    userId,
    bundleId,
    partyId,
    myParticipantId,
    body,
    now,
  );
  return fetchPartyBundles(userId, partyId);
}

/** 묶음 고치기. 응답은 **바뀐 뒤의 목록 전체**다(다른 쓰기 API 와 같은 규약). */
export async function updatePartyBundle(
  userId: string,
  bundleId: string,
  body: SaveBundleBody,
  now: Date = new Date(),
): Promise<readonly PartyBundleWire[]> {
  const db = getAdminDb();
  const { partyId, archivedAt } = await loadBundleParty(db, bundleId);
  const myParticipantId = await requirePartyMembership(db, userId, partyId);
  if (archivedAt !== null) {
    throw ApiError.badRequest(
      "보관된 묶음은 고칠 수 없습니다. 새 묶음을 만들어 주세요.",
    );
  }

  await saveBundleBody(
    db,
    userId,
    bundleId,
    partyId,
    myParticipantId,
    body,
    now,
  );
  return fetchPartyBundles(userId, partyId);
}

/**
 * 묶음 **보관**. 하드 삭제가 아니다.
 *
 * ⚠️ ═══════════════════════════════════════════════════════════════════════════
 *   **지우면 과거를 설명할 수 없다.** `party_runs.bundle_id` 가 이 행을 가리키고, 정산 뷰
 *   (`v_run_share_weights`)가 그 행의 `share_mode` · `crystal_follows_share` 를 읽어 지난
 *   런의 분배를 설명한다. FK 가 `on delete set null` 이라 지워도 수익 숫자 자체는 살아남지만
 *   (뷰가 `coalesce` 로 파티 값으로 떨어진다), **"이 돈이 왜 이렇게 나뉘었나"** 의 근거가
 *   사라진다. 그래서 보관이다.
 *   ═══════════════════════════════════════════════════════════════════════════
 *
 * ★ **마지막 묶음도 보관할 수 있다.** 막으면 "보스를 전부 지운 묶음 하나" 라는 더 나쁜
 *   상태로 우회하게 된다. 묶음이 0 개인 파티는 일정을 잡을 수 없고, 그 사실은 묶음 목록과
 *   일정 잡기 창이 빈 상태로 말한다.
 */
export async function archivePartyBundle(
  userId: string,
  bundleId: string,
  now: Date = new Date(),
): Promise<readonly PartyBundleWire[]> {
  const db = getAdminDb();
  const { partyId } = await loadBundleParty(db, bundleId);
  await requirePartyMembership(db, userId, partyId);

  unwrap(
    await db
      .from("party_bundles")
      .update({ archived_at: now.toISOString() })
      .eq("id", bundleId)
      .is("archived_at", null)
      .select("id"),
    "묶음 보관",
  );
  return fetchPartyBundles(userId, partyId);
}

// ─────────────────────────────────────────────────────────────────────────────
// 자동 제목 — `익세 하대 하카 2인`
// ─────────────────────────────────────────────────────────────────────────────
/**
 * 조합 규칙은 `@/lib/domain/party-title` 하나가 소유한다. 여기서는 **재료를 모아** 그
 * 함수에 넘기고, `name_is_custom` 이 false 일 때만 저장한다.
 *
 * ★ 사용자가 적은 이름은 **절대 덮지 않는다.** 그 판정은 값 비교가 아니라 비트 하나
 *   (`parties.name_is_custom`)로 한다 — "지금 이름이 자동 제목과 같으니 자동이겠지"
 *   식의 추론은 보스를 바꾸는 순간 사람이 적은 이름을 자동으로 오인한다.
 */
interface PartyNameState {
  readonly name: string;
  readonly nameIsCustom: boolean;
  readonly defaultCapacity: number;
}

async function loadPartyNameState(
  db: AdminDb,
  partyId: PartyId,
): Promise<PartyNameState | null> {
  if (partyBossFeature !== false) {
    const result = await db
      .from("parties")
      .select("name,name_is_custom,default_capacity")
      .eq("id", partyId)
      .limit(1);
    if (!isUndefinedColumn(result.error)) {
      const row = unwrap(result, "파티 이름 상태 조회")[0];
      return row === undefined
        ? null
        : {
            name: row.name,
            nameIsCustom: row.name_is_custom,
            defaultCapacity: row.default_capacity,
          };
    }
    partyBossFeature = false;
  }

  const row = unwrap(
    await db
      .from("parties")
      .select("name,default_capacity")
      .eq("id", partyId)
      .limit(1),
    "파티 이름 상태 조회",
  )[0];
  // 컬럼이 없으면 "사람이 정한 이름"으로 다룬다 — 모를 때는 입력을 지키는 쪽으로.
  return row === undefined
    ? null
    : {
        name: row.name,
        nameIsCustom: true,
        defaultCapacity: row.default_capacity,
      };
}

/** 살아 있는 구성원 이름(번호순). 보스가 하나도 없을 때의 자동 제목 재료다. */
async function loadMemberDisplayNames(
  db: AdminDb,
  partyId: PartyId,
): Promise<readonly string[]> {
  const rows = unwrap(
    await db
      .from("party_participants")
      .select("display_name,member_no")
      .eq("party_id", partyId)
      .is("left_at", null)
      .order("member_no", { ascending: true }),
    "구성원 이름 조회",
  );
  return rows.map((row) => row.display_name);
}

/**
 * 자동 제목을 다시 만들어 저장한다. **`name_is_custom` 이 true 면 아무것도 하지 않는다.**
 *
 * 보스가 하나도 없으면 예전 규칙(`우레푸 외 3명`)으로 돌아간다 — 보스를 전부 지웠는데
 * 지난 보스 이름이 제목에 남아 있으면 그건 틀린 정보다.
 */
async function refreshPartyAutoName(
  db: AdminDb,
  partyId: PartyId,
): Promise<void> {
  const state = await loadPartyNameState(db, partyId);
  if (state === null || state.nameIsCustom) return;

  const rows = await loadPartyBossRows(db, partyId);
  let next: string | null = null;

  if (rows.length > 0) {
    const entries = getBossEntryMap(rows.map((row) => row.boss_difficulty_id));
    next = buildPartyTitle(
      toPartyBosses(rows, entries).map((boss) => boss.shortName),
      state.defaultCapacity,
    );
  }

  if (next === null) {
    const names = await loadMemberDisplayNames(db, partyId);
    next = summarizePartyName(names);
  }

  const clamped = clampPartyName(next);
  if (clamped === "" || clamped === state.name) return;

  unwrap(
    await db
      .from("parties")
      .update({ name: clamped })
      .eq("id", partyId)
      .select("id"),
    "파티 제목 갱신",
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 파티 보스 목록 쓰기
// ─────────────────────────────────────────────────────────────────────────────

/** 한 파티에 넣을 수 있는 보스 수. DB 함수의 상한(24)과 **같은 경계**다. */
const MAX_PARTY_BOSSES = 24;

/**
 * 주간 결정석 상한(캐릭터당 12 — §1)을 넘긴 묶음. **막지 않고 경고만 한다.**
 * 한 파티가 여러 주에 걸쳐 도는 목록을 담을 수도 있고, 상한은 캐릭터 단위라
 * 파티 단위로 강제하면 실제 사용을 거절하게 된다(§1.3 D5 와 같은 판단).
 */
export const PARTY_BOSS_WEEKLY_SOFT_LIMIT = 12;

/**
 * 보스 한 판의 소요 시간 경계. `party_runs.duration_minutes` 의 DB CHECK 와 **같은 값**이고
 * `party_bundle_bosses.duration_minutes` 의 CHECK 도 같은 값이다(마이그레이션
 * `20261011130000_party_boss_duration_max_20.sql` — 상한이 600 → **20** 으로 내려왔다).
 * 세 자리가 어긋나면 "파티에는 저장되는데 런을 못 만드는" 조합이 생긴다.
 *
 * ★ **값은 `@/lib/domain/run-grouping` 이 소유한다.** 여기서 리터럴을 다시 적지 않는 이유:
 *   같은 숫자가 이 파일 + 라우트 셋 + 화면 칸에 다섯 벌로 복사돼 있었고, 상한을 내리는
 *   작업에서 한 곳을 빼먹으면 화면이 받은 값을 DB 가 영문 제약 위반으로 500 낸다.
 *   별칭을 유지하는 것은 아래 호출부 둘이 이 이름을 쓰고 있어서다.
 */
const MIN_RUN_DURATION_MINUTES = RUN_DURATION_MIN;
const MAX_RUN_DURATION_MINUTES = RUN_DURATION_MAX;

/** 범위 밖·깨진 값을 **거절하지 않고 접는다.** 형식 거절은 라우트의 zod 가 먼저 한다. */
function clampRunDuration(minutes: number, fallback: number): number {
  const value = Math.trunc(minutes);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(
    Math.max(value, MIN_RUN_DURATION_MINUTES),
    MAX_RUN_DURATION_MINUTES,
  );
}

/**
 * 보스 id 배열과 소요 시간 배열을 **짝지은 뒤** 중복을 접는다.
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **접기 전에 짝지어야 한다.** 먼저 접고 인덱스로 맞추면 한 칸씩 어긋난다.
 *   ═══════════════════════════════════════════════════════════════════════════
 *   `[익세, 하카, 익세]` + `[40, 20, 30]` 을 먼저 `unique` 하면 `[익세, 하카]` 가 되는데
 *   시간 배열은 세 칸이라, 인덱스로 맞추면 하카가 20분이 아니라 … 이 어긋남은 화면에
 *   "하카 20분"처럼 그럴듯하게 그려져 **아무도 알아채지 못한다.** 그래서 짝을 먼저 만든다.
 * ★ 접힌 자리는 **첫 등장**의 값이다. DB 함수(`set_party_bundle_bosses`)도 같은 규칙이므로 어느
 *   경로로 저장해도 같은 값이 남는다.
 * ★ 길이가 다르면 **400** 이다. 짧은 쪽을 조용히 맞추는 것이 위 어긋남을 만드는 길이다.
 */
function pairBossDurations(
  bossDifficultyIds: readonly string[],
  durationMinutes: readonly (number | null)[] | undefined,
): readonly (readonly [string, number | null])[] {
  if (
    durationMinutes !== undefined &&
    durationMinutes.length !== bossDifficultyIds.length
  ) {
    throw ApiError.badRequest(
      `보스 ${String(bossDifficultyIds.length)}개에 소요 시간 ${String(durationMinutes.length)}개가 들어왔습니다. 같은 개수로 보내 주세요.`,
    );
  }

  const pairs: (readonly [string, number | null])[] = [];
  const seen = new Set<string>();
  bossDifficultyIds.forEach((rawId, index) => {
    const bossId = rawId.trim();
    if (bossId === "" || seen.has(bossId)) return;
    seen.add(bossId);
    const requested = durationMinutes?.[index] ?? null;
    pairs.push([
      bossId,
      requested === null
        ? null
        : clampRunDuration(requested, DEFAULT_RUN_MINUTES),
    ]);
  });
  return pairs;
}

/**
 * 입력 순서 그대로 줄임말을 돌려준다. **없는 보스는 여기서 400 으로 거른다** —
 * FK 위반까지 내려가면 Postgres 의 영어 메시지가 500 으로 접혀 아무 말도 못 한다.
 */
async function resolveBossShortNames(
  db: AdminDb,
  bossDifficultyIds: readonly string[],
): Promise<readonly string[]> {
  if (bossDifficultyIds.length > MAX_PARTY_BOSSES) {
    throw ApiError.badRequest(
      `파티에 등록할 수 있는 보스는 ${MAX_PARTY_BOSSES}개까지입니다.`,
    );
  }
  const entries = getBossEntryMap(bossDifficultyIds);
  const missing = bossDifficultyIds.filter((id) => !entries.has(id));
  if (missing.length > 0) {
    throw ApiError.badRequest(
      "등록할 수 없는 보스가 포함되어 있습니다. 목록에서 다시 골라 주세요.",
    );
  }
  if (bossDifficultyIds.some(isRetiredBoss)) throw retiredBossRejected();
  return bossDifficultyIds.map((id) => entries.get(id)?.shortName ?? id);
}

/**
 * 시즌이 끝난 보스를 새로 넣으려는 요청. 지난 기록과 이미 저장된 묶음은 건드리지 않는다 — 막는 것은
 * 새로 넣는 쓰기뿐이다(`isRetiredBoss` 머리말).
 */
function retiredBossRejected(): ApiError {
  return ApiError.badRequest(
    "시즌이 끝난 보스가 들어 있습니다. 그 보스를 빼고 다시 시도해 주세요.",
  );
}

/**
 * `public.set_party_bundle_bosses(bundle, ids[], durations[])` — 목록 전체를
 * **원자적으로** 교체.
 *
 * ⚠️ **2026-10-16 — 축이 파티에서 묶음으로 옮겨졌다.** 옛 `set_party_bosses` 는
 *    마이그레이션 `20261016140000` 이 **떨어뜨렸다.** 두 자리에 쓰면 반드시 갈라지고,
 *    갈라진 뒤에는 어느 쪽이 진실인지 아무도 모른다 — `party_bosses` 는 되돌리기 창을
 *    위해 **얼린 과거**이고 그 창은 첫 묶음 편집까지다.
 *
 * 앱에서 delete → insert 로 나누면 그 사이에 실패했을 때 파티의 보스가 통째로 사라진다.
 * PostgREST 왕복 두 번은 한 트랜잭션이 아니므로 그 창이 실제로 열려 있다.
 *
 * ★★ `durationMinutes` 를 **주지 않으면 DB 가 기존 소요 시간을 보존한다** ★★
 *   목록 교체는 "전체 delete → insert" 라 보존 장치가 없으면 값이 통째로 날아간다. 그리고
 *   **소요 시간을 담지 않은 저장은 계약상 정상 입력**이다: `PUT /bosses` 는
 *   `durationMinutes` 를 생략할 수 있고, 생략하는 호출자가 실재한다 — 보스 **목록**을
 *   소유한 화면이 보스당 소요 시간까지 소유하지는 않기 때문이다(아래 `setPartyBosses` 의
 *   주석이 "구성원 편집 창이 로스터와 보스 목록을 함께 저장한다"고 이미 적어 두었다).
 *   보존은 DB 함수가 delete 전에 스냅샷을 떠서 한다(마이그레이션 `20261011120000`).
 *   그래서 여기서 값을 다시 읽어 실어 보내지 않는다 — 읽으면 왕복이 늘고, 읽는 사이에
 *   바뀌면 덮어쓰며, 무엇보다 **그 왕복을 빼먹은 호출자가 조용히 값을 지운다.**
 *
 * ⚠️ **2026-10-11 정정 — 위 근거가 처음에는 틀린 코드 경로를 댔다.**
 *   처음에는 *"로스터 저장 경로(`updatePartyRoster`)가 소요 시간을 모르므로 보존이 필요하다"*
 *   고 적었다. 교차 검증 실측: **`updatePartyRoster` 는 `party_bosses` 를 한 번도 건드리지
 *   않는다**(정원·이름·`refreshPartyAutoName` 만). 이 함수의 호출부는 `setPartyBosses` 와
 *   `createParty` 둘뿐이고 후자는 새 파티라 보존할 값이 없다. 틀린 것은 **경로의 이름**이고,
 *   값이 날아가는 사건은 실재한다 — 날리는 주체가 `updatePartyRoster` 가 아니라 **같은 창이
 *   따로 보내는 `PUT /bosses`** 다. 틀린 서술을 남겨 두는 이유는, 다음 사람이 "보존은
 *   쓸데없는 장치"라고 판단하려 할 때 근거로 삼을 서술이 필요하기 때문이다.
 */
async function writePartyBosses(
  db: AdminDb,
  partyId: PartyId,
  bossDifficultyIds: readonly string[],
  durationMinutes?: readonly (number | null)[],
): Promise<void> {
  const bundleId = await ensurePartyBundleId(db, partyId);
  const result = await db.rpc(
    "set_party_bundle_bosses",
    durationMinutes === undefined
      ? {
          p_bundle_id: bundleId,
          p_boss_difficulty_ids: [...bossDifficultyIds],
        }
      : {
          p_bundle_id: bundleId,
          p_boss_difficulty_ids: [...bossDifficultyIds],
          /*
            ★ **PostgREST 가 JSON 배열 안의 null 을 SQL NULL 로 넘기는 것은 실측했다**
              (2026-10-11, 라이브 PostgREST · 읽기 전용 IMMUTABLE 함수
              `distribute_meso(bigint, uuid[], integer[])` 로 확인):
                · `p_weights: [3, 1]`    → 200, 정상 분배
                · `p_weights: [3, null]` → 400 `22000` "가중치는 null 이거나 음수일 수
                  없습니다" ← 함수의 **null 검사**가 걸렸다 = NULL 로 도착했다
                · `p_weights: [3, 0]`    → 200, `weight: 0` ← 0 으로 접히면 이 결과였을 것
              즉 `[40, null, 30]` 은 0 으로 접히지도, 전송 단계에서 예외가 되지도 않는다.
              "정하지 않음"이 살아서 들어간다.
            ⚠️ 캐스트가 있는 이유: 생성 타입(`types/database.ts`)은 배열 원소의 null 을
               표현하지 못해 `number[]` 로 나온다. 타입을 손으로 넓히면 다음 번 재생성에서
               조용히 되돌아가므로, **값이 아니라 타입만** 좁은 쪽에 맞춰 둔다.
          */
          p_duration_minutes: [...durationMinutes] as number[],
        },
  );
  if (result.error === null) return;

  /*
    ⚠️ 옛 판에서는 "소요 시간을 실어 보냈을 때만 서명이 달라 못 찾을 수 있다"는 분기가
       있었다. 그 분기는 **없어졌다** — `set_party_bundle_bosses` 는 세 인자 서명으로
       태어났으므로 "함수가 없다"는 곧 묶음 마이그레이션 미적용 하나뿐이다.
  */
  if (isMissingFunction(result.error) || isMissingRelation(result.error)) {
    partyBossFeature = false;
    throw partyBossFeatureUnavailable();
  }
  console.error(
    `[schedule-repo] set_party_bundle_bosses 실패: ${result.error.message}`,
  );
  throw ApiError.badRequest(
    "파티 보스 목록을 저장하지 못했습니다. 목록에 있는 보스인지 확인해 주세요.",
  );
}

/**
 * 묶음에 이미 등록된 보스의 **소요 시간만** 쓴다 (`set_party_bundle_boss_durations`).
 *
 * 발주 지시(2026-10-11): *"한번 수정되면 저장되어 항상 이용되도록."* 등록 창이나 일정
 * 상세에서 고친 값이 그 일정에만 남으면, 다음 주에 같은 파티를 잡을 때 또 고쳐야 한다.
 *
 * ★ **전체 교체 함수를 부르지 않는다.** 그 함수는 목록을 소유하므로 부르려면 호출자가
 *   보스 목록과 순서를 들고 있어야 하는데, 일정 창은 체크한 보스만 안다 — 목록 교체로
 *   둘러 가면 체크하지 않은 보스가 조용히 지워진다.
 * ★ 그 파티에 **없는 보스는 DB 가 조용히 무시한다.** `/boss-plans` 단건 등록은 파티 보스
 *   목록에 없는 보스로도 런을 만들 수 있고, 그때 행을 새로 넣으면 사용자가 하지 않은
 *   변경으로 파티의 보스 목록과 자동 제목이 바뀐다.
 * ★ 컬럼·함수가 없는 DB 에서는 **일정 등록을 실패시키지 않는다.** 저장할 곳이 없다는 것은
 *   사용자가 할 수 있는 일이 아니고, 런은 이미 만들어졌거나 만들어질 것이다.
 */
async function saveBundleBossDurations(
  db: AdminDb,
  bundleId: string,
  entries: readonly (readonly [string, number])[],
): Promise<void> {
  if (entries.length === 0) return;

  /*
    ★ 2026-10-16 — 인자가 **파티 → 묶음**으로 바뀌었다. 예전에는 파티를 받아
      `loadPartyBundleId` 로 "번호가 가장 작은 묶음" 을 골랐는데, 파티가 묶음을 여럿
      들게 된 지금 그 선택은 **엉뚱한 조합의 시간을 고치는 일**이다. 고른 묶음은 호출자가
      이미 알고 있으므로(런에 찍는 그 id) 넘겨받는 편이 틀릴 자리가 아예 없다.
  */
  const result = await db.rpc("set_party_bundle_boss_durations", {
    p_bundle_id: bundleId,
    p_boss_difficulty_ids: entries.map(([bossId]) => bossId),
    p_duration_minutes: entries.map(([, minutes]) => minutes),
  });
  if (result.error === null) return;

  if (isMissingRelation(result.error) || isMissingFunction(result.error)) {
    partyBossFeature = false;
    console.warn(
      "[schedule-repo] 보스 묶음 표/함수가 없어 보스별 소요 시간을 저장하지 못했습니다. " +
        "20261016140000_party_bundles.sql 을 적용해 주세요.",
    );
    return;
  }
  // 실패해도 **던지지 않는다**(머리말). 다만 조용히 넘기지도 않는다 — 로그가 유일한 단서다.
  console.error(
    `[schedule-repo] set_party_bundle_boss_durations 실패: ${result.error.message}`,
  );
}

/** 보스 목록 저장 결과. 제목이 함께 바뀔 수 있어 파티도 같이 돌려준다. */
export interface PartyBossesResult {
  readonly bosses: readonly PartyBoss[];
  readonly party: Party;
}

/**
 * 파티의 보스 목록을 **통째로 교체**한다 (추가·삭제·순서 변경이 전부 이 한 경로다).
 *
 * ★ 부분 갱신(추가 API + 삭제 API)을 만들지 않은 이유: 순서가 의미를 갖는 목록이라
 *   "3번을 지우고 5번을 2번 자리로" 같은 요청이 곧바로 생긴다. 화면이 이미 최종 목록을
 *   손에 들고 있으므로 그것을 그대로 보내는 편이 규칙이 하나로 남는다
 *   (`PUT /api/schedule/availability/patterns` 와 같은 판단).
 * ★ 빈 배열은 **"전부 지운다"** 이며 정상 입력이다.
 * ★ 저장 뒤 `name_is_custom = false` 인 파티는 제목이 다시 만들어진다.
 * ★ `durationMinutes` 를 **생략하면 기존 소요 시간이 보존된다**(`writePartyBosses` 머리말).
 *   파티 관리 화면은 보스를 고르는 곳이자 시간을 고치는 곳이므로 함께 보낼 수 있고,
 *   로스터 편집처럼 시간을 모르는 경로는 생략한다.
 */
export async function setPartyBosses(
  userId: string,
  input: SetPartyBossesInput,
): Promise<PartyBossesResult> {
  const db = getAdminDb();
  await requirePartyMembership(db, userId, input.partyId);

  // 짝을 먼저 만든다(`pairBossDurations` 머리말 — 먼저 접으면 시간이 한 칸씩 어긋난다).
  const pairs = pairBossDurations(
    input.bossDifficultyIds,
    input.durationMinutes,
  );
  const bossIds = pairs.map(([bossId]) => bossId);
  const durations =
    input.durationMinutes === undefined
      ? undefined
      : pairs.map(([, minutes]) => minutes);

  if (!(await hasPartyBossFeature(db))) {
    /*
      마이그레이션 미적용 DB.

      ★ **빈 목록 저장은 성공으로 접는다.** 구성원 편집 창이 로스터와 보스 목록을 함께
        저장하는데, 보스를 하나도 고르지 않은 저장까지 실패시키면 그 DB 에서는 구성원을
        고칠 때마다 "저장하지 못했습니다"가 뜬다 — 실제로는 로스터가 저장된 뒤인데도.
        저장할 것이 없으면 잃을 것도 없다.
    */
    if (bossIds.length === 0) {
      return { bosses: [], party: await fetchParty(userId, input.partyId) };
    }
    throw partyBossFeatureUnavailable();
  }
  // 존재 검증(없는 보스는 여기서 400). 반환값은 쓰지 않지만 검증이 목적이다.
  await resolveBossShortNames(db, bossIds);

  await writePartyBosses(db, input.partyId, bossIds, durations);
  await refreshPartyAutoName(db, input.partyId);

  const [bosses, party] = await Promise.all([
    fetchPartyBosses(userId, input.partyId),
    fetchParty(userId, input.partyId),
  ]);
  return { bosses, party };
}

// ─────────────────────────────────────────────────────────────────────────────
// 보스 런(일정) — **파티에 속한다**
// ─────────────────────────────────────────────────────────────────────────────

const RUN_COLUMNS =
  "id,party_id,bundle_id,run_no,boss_difficulty_id,scheduled_at,duration_minutes,status,capacity,entry_party_size,week_key,note,cancelled_at";

interface RunRow {
  readonly id: string;
  readonly party_id: string;
  /**
   * 이 런이 속한 **보스 묶음**. 2026-10-16 부터 소요 시간을 되저장할 때 이 값을 쓴다 —
   * 파티로 찾으면 "번호가 가장 작은 묶음" 이라는 뜻이 되어 **엉뚱한 조합**의 시간이
   * 바뀐다. `null` 은 묶음이 지워진 과거 런이고, 그때는 되저장을 건너뛴다.
   */
  readonly bundle_id: string | null;
  readonly run_no: number;
  readonly boss_difficulty_id: string;
  readonly scheduled_at: string | null;
  readonly duration_minutes: number;
  readonly status: RunStatus;
  readonly capacity: number;
  readonly entry_party_size: number | null;
  readonly week_key: string | null;
  readonly note: string | null;
  readonly cancelled_at: string | null;
}

/**
 * 1/n 의 분모.
 *
 * `entry_party_size` 는 nullable 이다. 비어 있으면 그 런의 모집 정원(`capacity`)을 쓴다 —
 * 같은 행에 있어 추가 왕복이 없고, 등록 시점에 잡아 둔 인원 상한이라 분모로 가장 가까운
 * 값이다. 사용자가 언제든 고칠 수 있다 (§1.3 D3).
 */
function entryPartySizeOf(row: RunRow): number {
  return Math.max(row.entry_party_size ?? row.capacity, 1);
}

/** `loadViewerShares` 의 입력. `RunRow` + 보스 가격에서 뽑아 낸다. */
interface RunShareSeed {
  readonly runId: string;
  readonly entryPartySize: number;
  readonly crystalPriceMeso: MesoOrUnknown;
}

/** 런 하나의 분배 가중치 묶음. `distribute_meso` 인자 모양 그대로다. */
interface RunShareWeights {
  readonly keys: string[];
  readonly weights: number[];
  /** 열람자의 `party_participants.id`. 참가자가 아니면 null. */
  viewerParticipantId: string | null;
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 런별 **열람자 몫** — 분배 계산은 전부 DB 가 한다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * ⚠️ **여기서 1/n 을 계산하지 않는다.** 분배 규칙의 구현은 `public.distribute_meso()`
 *    하나뿐이어야 한다 — 웹·카톡 봇(`!결정석`)·주간 집계 뷰가 **같은 답**을 내야 하기
 *    때문이다. 화면이 TS 에서 균등 분배를 다시 계산하던 시절, `share_mode = 'manual'` 인
 *    런(칼로스 33:67)에서 화면이 실제 약정과 다른 금액을 말했다.
 *
 * ── 왜 가중치를 우리가 만들지 않는가 ─────────────────────────────────────────
 * 뷰 `v_run_share_weights` 가 이미 정한다 — `auto_equal` 이면 **1**, `manual` 이면
 * `share_bp`, 아직 아무도 비율을 지정하지 않았으면(합 0) 다시 **1**.
 * ★ 균등을 bp 로 표현하면 안 된다. 1/6 이 `1667/1666` 으로 근사되어 6인 파티에서 1인당
 *   수천 메소가 어긋난다(하드 스우 실측: 8,583,333 이어야 할 값이 8,585,049 가 된다).
 *   가중치를 전부 1 로 두면 분모가 n 이라 pot 이 정확히 나누어떨어져 **게임 결과와
 *   1메소도 다르지 않다.** 이 규칙 역시 뷰에 있으므로 TS 가 알 필요가 없다.
 *
 * ── pot 은 게임이 정하고, 그 안의 배분은 사람이 정한다 ───────────────────────
 * `pot = party_size × floor(솔로가 / party_size)` — 게임 규칙이고 우리가 못 바꾼다.
 * 솔로가를 그대로 나눠 주면 나누어떨어지지 않는 보스에서 최대 `n-1` 메소가 없던 돈으로
 * 늘어난다(하드 스우 51,500,000 → pot 51,499,998). 그래서 곱셈을 생략하지 않는다.
 * 곱하기 전의 `floor` 는 `crystalShareMeso()` **한 곳**에만 있다.
 */
async function loadViewerShares(
  db: AdminDb,
  viewerUserId: string | null,
  seeds: readonly RunShareSeed[],
): Promise<Map<string, MesoOrUnknown>> {
  const shares = new Map<string, MesoOrUnknown>();
  const pots = new Map<string, number>();

  for (const seed of seeds) {
    const perEntrant = crystalShareMeso(
      seed.crystalPriceMeso,
      seed.entryPartySize,
    );
    if (perEntrant === null) {
      // 가격 미확인. **0 이 아니다** — 화면이 합계에서 빼고 따로 센다 (§1.3 D4).
      shares.set(seed.runId, null);
      continue;
    }
    // 기본값 = 게임이 입장자 1인에게 주는 몫. 열람자가 그 런의 `going` 참가자가 아니면
    // 이 값이 그대로 답이다 — DB `resolve_crystal_payout()` 이 미등록자에게 돌려주는
    // 값과 **같은 정책**이라 우리가 새로 만든 규칙이 아니다.
    shares.set(seed.runId, perEntrant);
    pots.set(seed.runId, perEntrant * seed.entryPartySize);
  }

  // 비로그인에게는 "내 몫"이 정의되지 않는다. 위의 게임 기본값이 곧 답이므로 왕복도 하지 않는다.
  if (viewerUserId === null || pots.size === 0) return shares;

  /*
    ★ **`crystal_weight` 다**(2026-10-16). 뷰의 단일 열 `weight` 가 결정석/드랍 두 열로
      갈렸고, 이 함수가 내는 값은 **결정석 몫**이다. 드랍 쪽 열을 쓰면 묶음이
      `crystal_follows_share = false` 일 때(= 결정석만 균등) 화면이 실제 약정과 다른
      금액을 말한다 — 화면이 1/n 을 다시 계산해 사고가 났던 그 자리와 같은 종류의 어긋남이다.
  */
  const weightRows = unwrap(
    await db
      .from("v_run_share_weights")
      .select("run_id,participant_id,user_id,crystal_weight")
      .in("run_id", [...pots.keys()]),
    "런 분배 가중치 조회",
  );

  const byRun = new Map<string, RunShareWeights>();
  for (const row of weightRows) {
    if (
      row.run_id === null ||
      row.participant_id === null ||
      row.crystal_weight === null
    ) {
      continue;
    }
    let entry = byRun.get(row.run_id);
    if (entry === undefined) {
      entry = { keys: [], weights: [], viewerParticipantId: null };
      byRun.set(row.run_id, entry);
    }
    entry.keys.push(row.participant_id);
    entry.weights.push(row.crystal_weight);
    if (row.user_id === viewerUserId)
      entry.viewerParticipantId = row.participant_id;
  }

  await Promise.all(
    [...pots].map(async ([runId, pot]) => {
      const entry = byRun.get(runId);
      // 참가자가 아니면 게임 기본값을 그대로 둔다. 호출할 이유가 없다.
      if (entry === undefined || entry.viewerParticipantId === null) return;

      const rows = unwrap(
        await db.rpc("distribute_meso", {
          p_total: pot,
          p_keys: entry.keys,
          p_weights: entry.weights,
        }),
        "결정석 분배 계산",
      );
      const mine = rows.find((row) => row.key === entry.viewerParticipantId);
      if (mine !== undefined) shares.set(runId, mine.amount);
    }),
  );

  return shares;
}

function toScheduledRun(
  row: RunRow,
  boss: BossCatalogEntry | undefined,
  viewerShareMeso: MesoOrUnknown,
  participants: readonly RunParticipant[],
): ScheduledRun {
  const scheduledAt =
    row.scheduled_at === null ? null : new Date(row.scheduled_at);
  return {
    runId: row.id,
    partyId: row.party_id,
    // 트리거 `party_runs_assign_run_no` 가 넣은 관리 번호. 재배열·재사용하지 않는다 (§1.4).
    runNo: row.run_no,
    bossDifficultyId: row.boss_difficulty_id,
    // ★ `bosses.korean_name`(`더스크`)이지 `boss_difficulties.korean_name`(`카오스 더스크`)이
    //   아니다. `BossCard` 가 난이도 라벨을 **별도 오버라인으로 이미 그리므로**, 후자를 넣으면
    //   카드가 "카오스 / 카오스 더스크"로 난이도를 두 번 말한다(실제로 그렇게 렌더됐다).
    //   `BossCatalogEntry` 의 두 필드가 갈라져 있는 이유가 정확히 이것이다(domain.ts §보스 마스터).
    bossKoreanName: boss?.bossKoreanName ?? row.boss_difficulty_id,
    /*
      좁은 자리(칩·요약 줄·카톡 평문)에서 쓰는 줄임말. 파티 제목(`익세 하대 하카 2인`)과
      **같은 어휘**여야 사용자가 파티와 그 일정을 눈으로 이을 수 있다.
      카드 제목에는 쓰지 않는다 — 카드는 난이도 라벨을 따로 그려서 "하드 / 하카"가 된다.
    */
    shortName: boss?.shortName ?? row.boss_difficulty_id,
    difficulty: boss?.difficulty ?? "normal",
    scheduledAt,
    durationMinutes: row.duration_minutes,
    status: row.status,
    entryPartySize: entryPartySizeOf(row),
    weekKey: row.week_key ?? getWeekKey(scheduledAt ?? new Date()),
    crystalPriceMeso: boss?.crystalPriceMeso ?? null,
    // ★ DB `distribute_meso` 가 낸 값을 **그대로 싣는다.** 여기서 다시 나누지 않는다
    //   — `loadViewerShares` 주석 참고.
    viewerShareMeso,
    note: row.note,
    // 사람 이름만으로는 "어느 캐릭터가 가는가"를 알 수 없다 — 12개 상한이 캐릭터당이다.
    participants,
  };
}

/** 시각 미정(null)은 맨 뒤 — 조율 중인 일정이다. 동률이면 등록 번호 순. */
function compareRuns(a: ScheduledRun, b: ScheduledRun): number {
  const at = a.scheduledAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const bt = b.scheduledAt?.getTime() ?? Number.POSITIVE_INFINITY;
  return at - bt || a.runNo - b.runNo;
}

/**
 * 그 파티의 그 주차 일정.
 *
 * **취소된 런은 목록에서 뺀다.** 받는 쪽(`GET /api/schedule/parties/{id}/runs`)은 전달된
 * 런을 상태와 무관하게 전부 더해 합계를 내므로, 취소분을 넣으면 주간 수익이 부풀려진다.
 * §1.4 의 "번호는 재배열하지 않는다"는 그대로 지켜진다 — 빠진 번호가 목록에 구멍으로
 * 남을 뿐이다.
 *
 * ★ 2026-09-28 — 이 주석이 소재지로 가리키던 `scheduled-run-list.tsx` 는 `일정 계획`
 *   화면과 함께 **삭제됐다.** 없는 파일을 근거로 적어 두면 다음 사람이 그 파일을 찾다가
 *   규칙 자체를 못 믿게 된다. 규칙은 파일이 아니라 **합계를 내는 쪽 전부**에 걸린다.
 */
export async function fetchPartyRuns(
  viewerUserId: string | null,
  partyId: PartyId,
  weekKey: WeekKey,
): Promise<readonly ScheduledRun[]> {
  const db = getAdminDb();

  /*
    ★ 열람 검사와 본문 조회를 **동시에** 띄운다 (2026-08-18 성능 작업).
      검사가 거절하면 `Promise.all` 이 그대로 거절하므로 **한 바이트도 밖으로 나가지
      않는다** — 결과는 버려진다. 직렬로 두면 볼 수 있는 사람에게도 왕복 한 단계를
      더 기다리게 하는데, 원격 Supabase 왕복 1회가 ≈78ms 다.
  */
  const [, rows] = await Promise.all([
    assertPartyVisible(db, viewerUserId, partyId),
    (async () =>
      unwrap(
        await db
          .from("party_runs")
          .select(RUN_COLUMNS)
          .eq("party_id", partyId)
          .eq("week_key", weekKey)
          .is("cancelled_at", null)
          .neq("status", "cancelled"),
        "파티 일정 조회",
      ))(),
  ]);

  const bosses = getBossEntryMap(
    unique(rows.map((row) => row.boss_difficulty_id)),
  );

  // 분배는 DB 가 한다. 화면은 받은 값을 표시만 한다 (`loadViewerShares` 주석).
  const [shares, participants] = await Promise.all([
    loadViewerShares(
      db,
      viewerUserId,
      rows.map((row) => ({
        runId: row.id,
        entryPartySize: entryPartySizeOf(row),
        crystalPriceMeso:
          bosses.get(row.boss_difficulty_id)?.crystalPriceMeso ?? null,
      })),
    ),
    loadRunParticipants(
      db,
      viewerUserId,
      rows.map((row) => row.id),
    ),
  ]);

  return rows
    .map((row) =>
      toScheduledRun(
        row,
        bosses.get(row.boss_difficulty_id),
        shares.get(row.id) ?? null,
        participants.get(row.id) ?? [],
      ),
    )
    .sort(compareRuns);
}

// ─────────────────────────────────────────────────────────────────────────────
// 쓰기 — 전부 Route Handler(service_role) + 세션 검증을 거친다
// ─────────────────────────────────────────────────────────────────────────────

/** `parties.name` CHECK 는 `length(btrim(name)) between 1 and 60` 이다. */
function clampPartyName(name: string): string {
  const trimmed = name.trim();
  return trimmed.length > 60 ? trimmed.slice(0, 60) : trimmed;
}

/**
 * 후보 목록에 없는 사람은 파티에 넣을 수 없다.
 *
 * ★ 이건 편의가 아니라 **프라이버시 경계**다. 파티에 넣는 순간
 *   `can_view_availability()` 가 그 사람의 생활 패턴을 나에게 열어 준다. 아무 uuid 나
 *   받아 주면 남의 가용시간을 마음대로 열 수 있게 된다.
 */
async function loadSelectablePool(
  userId: string,
): Promise<Map<PersonId, Person>> {
  const pool = await fetchPeoplePool(userId);
  return new Map(pool.map((person) => [person.personId, person]));
}

/**
 * 그 사람들이 전부 후보 안에 있는지 확인한다. 아니면 400.
 *
 * ★ **모집단을 받는다** — 예전에는 이 함수가 안에서 `fetchPeoplePool` 을 불렀는데,
 *   게스트 이름 재사용(`resolveGuestNames`)이 같은 모집단을 보게 되면서 한 요청에
 *   같은 조회가 두 번 돌았다. 모집단은 **"재사용 후보 = 화면이 보여 준 후보"** 라는
 *   등식의 근거이기도 해서, 두 곳이 각자 읽으면 그 등식이 조용히 깨진다.
 */
function assertSelectable(
  pool: Map<PersonId, Person>,
  personIds: readonly PersonId[],
): void {
  for (const personId of personIds) {
    if (!pool.has(personId)) {
      throw ApiError.badRequest(
        "파티에 넣을 수 없는 사람이 포함되어 있습니다. 친구이거나 같은 파티인 사람만 추가할 수 있습니다.",
      );
    }
  }
}

/** 게스트 닉네임 길이 상한. DB CHECK(`1~40자`)와 **같은 경계**다. */
const GUEST_NAME_MAX_LENGTH = 40;
/** 한 번에 만들 수 있는 게스트 수. 로스터 상한(24)과 같은 눈금. */
const MAX_GUEST_NAMES = 24;

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 이름으로 넣은 사람을 **재사용할지 새로 만들지 가르는 유일한 자리**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 요구(원문): "그냥 닉네임만으로도 파티 만들수있게 해야함. 상대방이 참여 안할수도있잖아."
 *
 * ★ 계정도 초대도 필요 없다. `party_participants` 의 CHECK 가
 *   `num_nonnulls(user_id, guest_id) = 1` 이라 게스트 경로는 처음부터 1급 시민이다.
 * ★ 만든 게스트는 `claim_token_hash` 가 **비어 있다.** 초대 링크는 나중에 따로 발급하며
 *   (`features/invites`), 그때까지는 승계할 방법이 아예 없다.
 * ★ 게스트는 세션이 없어 **자기 것을 스스로 입력할 수 없다.** 승계(초대 링크)를 받기
 *   전까지는 닉네임만 있는 자리이며, 그 자리의 캐릭터·참가 여부는 파티원이 대신 적는다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ 2026-10-19 — **이름이 같으면 기본적으로 재사용한다.** 규칙이 뒤집혔다
 * ─────────────────────────────────────────────────────────────────────────────
 * 그전까지 이 함수의 규약은 *"이름이 같아도 합치지 않는다"* 였고, 근거는 "닉네임은 키가
 * 아니고 동명이인이 실재한다" 였다. 그 근거 자체는 지금도 맞다 — 틀린 것은 **기본값**이다.
 *
 * 실측(2026-10-19): 게스트 **59개 중 이름 종류가 49개**. 같은 이름 8종 중
 *   · 다섯 건은 **같은 생성 요청이 3~5초 간격으로 두 번** 들어온 것이다. `발벨3인` ·
 *     `익세노림` · `림흉2인` 이 각각 **이름까지 똑같은 파티로 두 벌** 만들어졌고
 *     (`parties.created_at` 이 1~5초 차), 두 요청이 각자 자기 게스트를 새로 만들었다.
 *     먼저 만든 쪽은 뒤에 사용자가 보관(해체)했다 — 즉 사용자가 "안 만들어졌나" 하고
 *     다시 누른 흔적이다.
 *   · 세 건(`깜고봄이` · `죠린` · `카더우드`)은 **몇 주 간격**이다. 후보 70명에 검색이
 *     없어 찾지 못하고 다시 적은 것이다.
 * 두 원인 모두 "새로 만들기가 기본" 이라는 선택이 증폭시킨다. 재사용이 기본이면
 * 재제출은 **멱등**해지고(두 번째 요청이 첫 번째의 게스트를 집는다), 다시 적는 것도
 * 같은 사람으로 수렴한다.
 *
 * ★ **동명이인을 금지한 것이 아니다.** `forceNewNames` 에 든 이름은 언제나 새로 만든다.
 *   화면이 "이미 있습니다 — 이 사람인가요?" 를 보여 주고도 사용자가 `그래도 새로 추가`
 *   를 눌렀을 때만 그 목록에 담긴다(`member-select-grid.tsx`).
 *   **유니크 제약은 일부러 걸지 않았다** — 걸면 진짜 다른 사람을 넣을 수 없다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 재사용 범위와 그 경계
 * ─────────────────────────────────────────────────────────────────────────────
 * · 범위는 **열람자의 후보 모집단**(`fetchPeoplePool`)이다. 즉 화면이 "이미 있습니다"
 *   라고 말할 수 있었던 사람 = 서버가 재사용하는 사람. 두 집합이 같아야 사용자가 본
 *   것과 저장된 것이 어긋나지 않는다. 남의 게스트는 모집단에 없으므로 집히지 않는다.
 *   그 모집단이 `left_at is null` 로 걸러지므로, 내 파티에서 **전부 빠진** 게스트는
 *   재사용되지 않고 새로 만들어진다. 의도된 결과다 — 화면도 그 사람을 보여 주지 않았고,
 *   보여 주지 않은 사람을 서버가 몰래 집으면 "내가 적은 이름이 모르는 사람이 됐다"가 된다.
 * · **앱 사용자(`app_users`)는 절대 자동으로 집지 않는다.** 이름이 같다는 이유로
 *   계정 있는 사람을 파티에 넣는 것은 `user_id` 행을 만드는 일이고, 그건 사용자가
 *   후보에서 직접 골라야 하는 결정이다. 화면은 그 경우도 "이미 있습니다"로 알린다.
 * · **승계된 게스트(`claimed_by_user_id is not null`)도 집지 않는다.** 그 사람은 이제
 *   계정으로 산다 — 승계 후에 게스트 행을 다시 끼우면 한 사람이 두 자리를 갖는다.
 * · 같은 이름이 범위 안에 둘 이상이면 **가장 최근에 만들어진 것**을 집는다. 사용자가
 *   가장 최근에 의도한 사람이고, 무엇보다 **결정적**이어야 한다(요청마다 다른 쪽을
 *   집으면 디버깅이 불가능해진다).
 * · 비교는 **`trim()` 후 글자 그대로**다. 공백·대소문자를 지운 비교로 합치면 `pl2y` 와
 *   `PL2Y` 를 같은 사람이라고 서버가 단정하는 셈이고, 그건 쓰기(합치기)에는 너무 센
 *   가정이다. 화면의 **검색·경고는** 그 비교를 쓴다 — 읽기는 넉넉해도 되고 쓰기는
 *   보수적이어야 한다.
 *
 * ⚠️ 동시에 도착한 두 요청은 둘 다 "없다"를 보고 둘 다 만든다. 3~5초 간격의 재제출은
 *    첫 요청이 이미 커밋돼 있어 잡히지만, 완전 동시는 못 잡는다 — 그걸 잡으려면 이름에
 *    유니크 제약이 필요하고 그건 동명이인을 금지하는 길이라 택하지 않았다.
 */
interface ResolvedGuestNames {
  /** 기존 게스트를 집었다 — **새 행을 만들지 않았다.** */
  readonly reused: readonly Person[];
  /** 새로 만든 게스트. */
  readonly created: readonly Person[];
}

async function resolveGuestNames(
  db: AdminDb,
  pool: Map<PersonId, Person>,
  names: GuestNameInput,
  forceNewNames: GuestNameInput,
): Promise<ResolvedGuestNames> {
  const cleaned = unique(
    names.map((name) => name.trim()).filter((name) => name.length > 0),
  );
  if (cleaned.length === 0) return { reused: [], created: [] };

  if (cleaned.length > MAX_GUEST_NAMES) {
    throw ApiError.badRequest(
      `한 번에 추가할 수 있는 게스트는 ${MAX_GUEST_NAMES}명까지입니다.`,
    );
  }
  for (const name of cleaned) {
    if (name.length > GUEST_NAME_MAX_LENGTH) {
      throw ApiError.badRequest(
        `닉네임은 ${GUEST_NAME_MAX_LENGTH}자 이하여야 합니다: ${name.slice(0, GUEST_NAME_MAX_LENGTH)}…`,
      );
    }
  }

  const forced = new Set(
    forceNewNames.map((name) => name.trim()).filter((name) => name.length > 0),
  );
  const reusable = cleaned.filter((name) => !forced.has(name));

  /*
    후보 중 **게스트**이고 이름이 그대로 같은 사람. 앱 사용자는 여기서 빠진다(머리말).

    ★ **숨긴 게스트도 빠진다** (2026-10-21). 화면은 숨긴 사람을 후보 격자에도 "이미
      있습니다" 경고에도 내놓지 않으므로, 서버가 그 사람을 몰래 집으면 "내가 적은 이름이
      내가 치워 둔 사람이 됐다" 가 된다 — 머리말의 `left_at` 규칙과 같은 근거다.
      같은 이름이 숨긴 쪽에만 있으면 새로 만든다. 화면이 그 사실을 미리 말해 준다
      (`member-select-grid` 의 "숨긴 사람 중에도 같은 이름이…").
  */
  const candidates =
    reusable.length === 0
      ? []
      : [...pool.values()].filter(
          (person) =>
            person.isGuest &&
            person.hidden !== true &&
            reusable.includes(person.displayName),
        );

  /*
    승계 여부와 생성 시각은 후보 payload 에 없다(`fetchPeoplePool` 은 이름만 싣는다).
    같은 이름이 둘 이상일 때 **결정적으로** 고르려면 둘 다 필요하므로 한 번 더 읽는다 —
    이름으로 넣는 사람이 있을 때만 도는 조회다.
  */
  const rows =
    candidates.length === 0
      ? []
      : unwrap(
          await db
            .from("guest_profiles")
            .select("id,display_name,created_at,claimed_by_user_id")
            .in(
              "id",
              candidates.map((person) => person.personId),
            ),
          "같은 이름 게스트 확인",
        );

  const pickByName = new Map<string, { id: string; created_at: string }>();
  for (const row of rows) {
    if (row.claimed_by_user_id !== null) continue;
    const current = pickByName.get(row.display_name);
    // 가장 최근에 만들어진 것이 이긴다(머리말 — 결정적이어야 한다).
    if (current !== undefined && current.created_at >= row.created_at) continue;
    pickByName.set(row.display_name, { id: row.id, created_at: row.created_at });
  }

  const reused: Person[] = [];
  const toCreate: string[] = [];
  for (const name of cleaned) {
    const hit = forced.has(name) ? undefined : pickByName.get(name);
    if (hit === undefined) {
      toCreate.push(name);
      continue;
    }
    reused.push({ personId: hit.id, displayName: name, isGuest: true });
  }

  if (toCreate.length === 0) return { reused, created: [] };

  const inserted = unwrap(
    await db
      .from("guest_profiles")
      .insert(toCreate.map((display_name) => ({ display_name })))
      .select("id,display_name"),
    "게스트 생성",
  );

  return {
    reused,
    created: inserted.map((row): Person => ({
      personId: row.id,
      displayName: row.display_name,
      isGuest: true,
    })),
  };
}

/**
 * 새 파티.
 *
 * ⚠️ `member_no` 는 **넘기지 않는다.** 트리거가 행마다 `max + 1` 을 넣어 1..n 이 된다
 *    (`TriggerAssigned` 주석 참고). 넘기면 트리거가 그 값을 그대로 존중해 버린다.
 *
 * ★ **닉네임만 있는 사람도 함께 넣는다** (`guestNames`). 그래야 상대가 아직 이 앱을
 *   쓰지 않아도 파티가 성립한다. 게스트도 번호를 받고, 그 번호는 나중에 초대 링크로
 *   계정을 승계해도 **그대로 유지된다** — `claim_guest_profile` 이 `member_no` 를
 *   건드리지 않기 때문이다 (§1.4).
 */
export async function createParty(
  userId: string,
  input: CreatePartyInput,
): Promise<Party> {
  const db = getAdminDb();

  // 생성자는 반드시 포함된다. 소유자가 없는 파티는 편집할 사람이 없다.
  const requestedIds = unique([
    userId,
    ...input.memberPersonIds.filter((id) => id !== userId),
  ]);
  /*
    모집단을 **한 번만** 읽는다. 검증(`assertSelectable`)과 이름 재사용
    (`resolveGuestNames`)이 같은 집합을 봐야 "화면이 보여 준 후보 = 재사용 대상" 이라는
    등식이 성립한다(`assertSelectable` 머리말).
  */
  const people = await loadSelectablePool(userId);
  assertSelectable(people, requestedIds);

  /*
    게스트 해결이 파티 INSERT 보다 **먼저**다. 이름 규칙(`우레푸 외 3명`)이 게스트까지
    포함한 인원수로 계산돼야 하고, 여기서 실패하면 빈 파티가 남지 않는다.

    ★ `reused` 는 **새 행을 만들지 않은** 기존 게스트다. 구성원 목록에는 똑같이 들어가야
      하므로 `created` 와 함께 합친다 — 다른 점은 DB 에 행이 하나 덜 생긴 것뿐이다.
  */
  const guests = await resolveGuestNames(
    db,
    people,
    input.guestNames ?? [],
    input.forceNewGuestNames ?? [],
  );
  for (const guest of [...guests.reused, ...guests.created]) {
    people.set(guest.personId, guest);
  }
  /*
    ⚠️ 재사용된 게스트가 `memberPersonIds` 에도 들어 있을 수 있다(후보에서 고르고
       이름으로도 적은 경우). `unique` 가 접지 않으면 `(party_id, guest_id)` 유니크
       위반으로 저장 전체가 깨진다.
  */
  const allMemberIds = unique([
    ...requestedIds,
    ...guests.reused.map((g) => g.personId),
    ...guests.created.map((g) => g.personId),
  ]);

  const names = allMemberIds.map(
    (id) => people.get(id)?.displayName ?? "알 수 없음",
  );
  const capacity = Math.min(Math.max(allMemberIds.length, 1), 24);

  /*
    ── 제목 ───────────────────────────────────────────────────────────────────
    보스를 함께 받는 이유가 여기다. 만든 뒤에 따로 등록하게 하면 파티가 잠깐
    `우레푸 외 2명` 이라는 이름으로 존재했다가 바뀐다.

    ★ 사용자가 이름을 **적었으면 그것이 이긴다**(`nameIsCustom = true`). 비워 두면
      자동 제목이고, 이후 보스·정원이 바뀔 때 서버가 다시 만든다. "비워 두면 자동"은
      이 화면이 원래 쓰던 규약 그대로다(placeholder + 안내 문구).
  */
  const bossIds = unique([...(input.bossDifficultyIds ?? [])]).filter(
    (id) => id.trim() !== "",
  );
  const featureReady = await hasPartyBossFeature(db);
  /*
    ⚠️ 기능 여부는 **파티를 만들기 전에** 확인한다. 만든 뒤에 확인하면 보스 없는 파티만
    남기고 400 을 돌려주게 되어, 사용자는 실패했다고 읽는데 목록에는 파티가 생긴다.
  */
  if (bossIds.length > 0 && !featureReady) throw partyBossFeatureUnavailable();

  const nameIsCustom = input.name.trim() !== "";
  const shortNames =
    bossIds.length === 0 ? [] : await resolveBossShortNames(db, bossIds);
  const autoName =
    buildPartyTitle(shortNames, capacity) ?? summarizePartyName(names);
  const name = clampPartyName(nameIsCustom ? input.name : autoName);
  if (name === "") throw ApiError.badRequest("파티 이름이 비어 있습니다.");

  const partyRows = unwrap(
    await db
      .from("parties")
      .insert(
        // 컬럼이 아직 없는 DB(마이그레이션 22 미적용)에서는 이 키를 빼야 INSERT 가 산다.
        featureReady
          ? {
              owner_user_id: userId,
              name,
              visibility: "private" as const,
              default_capacity: capacity,
              name_is_custom: nameIsCustom,
            }
          : {
              owner_user_id: userId,
              name,
              visibility: "private" as const,
              default_capacity: capacity,
            },
      )
      .select("id,name,visibility,default_capacity"),
    "파티 생성",
  );
  const party = partyRows[0];
  if (party === undefined) throw ApiError.internal();

  if (bossIds.length > 0) {
    // 순서는 입력 그대로. 제목이 그 순서로 만들어졌으므로 여기서 바꾸면 둘이 어긋난다.
    await writePartyBosses(db, party.id, bossIds);
  } else {
    /*
      ★ ═══════════════════════════════════════════════════════════════════════
        **보스를 안 고른 파티도 묶음 하나를 갖는다** (2026-10-17 신고 재현의 결과)
        ═══════════════════════════════════════════════════════════════════════
        파티원 신고: *"저기서 또 익검4인을 새로만들어서 일정에 새로 넣을려니까
        안나와용"*. 재현했다 — 만들기 마법사의 **갈 보스 단계는 건너뛸 수 있고**
        (`party-wizard-dialog` 의 `{ label: "갈 보스", complete: true }`), 보스를
        안 고르면 `writePartyBosses` 가 불리지 않아 `ensure_party_bundle` 도 불리지
        않는다. 즉 **묶음이 0개인 파티**가 만들어진다. 일정 잡기 목록은 묶음을
        나열하므로(`fetchMyBundles`) 그 파티는 목록에 **아예 나타나지 않는다** —
        사용자가 보는 증상이 정확히 "새로 만들었는데 안 나온다" 다.

        그래서 묶음을 **항상** 만든다. 보스가 없는 묶음은 목록에 뜨고, 눌렀을 때
        일정 잡기 창이 "이 묶음에 등록된 보스가 없습니다 → 파티 관리로" 라고 말한다
        (이미 있는 상태다). 아무것도 안 뜨는 것보다 **무엇을 해야 하는지 말하는
        쪽**이 낫고, `/parties` 의 묶음 카드도 같은 자리에서 주황 한 줄로 말한다.

        ⚠️ 실패해도 파티 생성을 되돌리지 않는다. 파티는 이미 저장됐고, 묶음은
           사용자가 `묶음 추가` 로 만들 수 있다 — 반쯤 저장된 일을 "실패" 로 보고하면
           사용자가 다시 눌러 같은 이름의 파티가 둘 생긴다(`saveParty` 머리말의 그 사고).
    */
    try {
      await ensurePartyBundleId(db, party.id);
    } catch (error) {
      console.warn(
        `[schedule-repo] 파티 생성: 첫 묶음을 만들지 못했습니다 — ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  const participants: ParticipantSeed[] = allMemberIds.map((personId) => {
    const person = people.get(personId);
    const isGuest = person?.isGuest ?? false;
    return {
      party_id: party.id,
      user_id: isGuest ? null : personId,
      guest_id: isGuest ? personId : null,
      display_name: person?.displayName ?? "알 수 없음",
      role: personId === userId ? ("owner" as const) : ("member" as const),
    };
  });

  unwrap(
    // 트리거가 `member_no` 를 채운다 — 근거는 `TriggerAssigned` 주석. 좁은 캐스트 1/3.
    await db
      .from("party_participants")
      .insert(participants as ParticipantInsert[])
      .select("id"),
    "파티 구성원 생성",
  );

  return {
    partyId: party.id,
    name: party.name,
    visibility: party.visibility,
    defaultCapacity: party.default_capacity,
    memberCount: participants.length,
    /*
      방금 만든 파티의 표시 이름은 **여기서 조합하지 않는다.** `member_no` 는 트리거가
      채우고 참여 캐릭터도 아직 정해지지 않아, 지금 만든 문자열은 곧 낡는다. 목록을
      다시 읽으면 `fetchParties` 가 제대로 채워 준다(생성 직후 무효화가 이미 돈다).
    */
    members: [],
    nameIsCustom,
    /*
      보스도 같은 이유로 비워 둔다. 방금 쓴 `bossIds` 를 되돌려 줄 수는 있지만 그건
      "입력"이고 여기 필요한 것은 "저장된 순서대로의 마스터 정보"다. 목록을 다시
      읽으면 `fetchParties` 가 제대로 채워 준다(생성 직후 무효화가 이미 돈다).
    */
    bosses: [],
    // 방금 만든 사람이 곧 소유자다(위 insert 의 `owner_user_id: userId`).
    isOwner: true,
  };
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 파티 복사 — **앞으로 어떻게 돌 것인가만** 복사한다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-10-16): *"기존 파티의 구성원·분배·보스·정원을 복사한 새 파티를 만들고,
 * 바로 편집 창을 열어 보스와 캐릭터만 고치게 한다."*
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ 이것은 **임시방편이고 뿌리 해결이 아니다** — 발주자가 그렇게 못박았다
 * ─────────────────────────────────────────────────────────────────────────────
 * 이 버튼이 하는 일은 **파티 개수를 더 빨리 늘리는 것**이다. 실측된 문제가 이미
 * *"활성 파티 34개 · 보관 33개, 같은 구성원 조합인데 보스만 다른 활성 파티가
 * 풍무고불빠따+신복관 6개"* 인데, 복사는 그 숫자를 **줄이지 않고 늘린다.** 복사가
 * 고치는 것은 "같은 사람·같은 분배를 매번 손으로 다시 고르는 수고" 하나뿐이다.
 *
 * 뿌리는 **보스 묶음이 파티에 묶여 있다는 모델**이다 — 같은 사람들이 보스 묶음과
 * 각자 캐릭터만 바꿔 도는데, 그 조합마다 `parties` 행이 하나씩 생긴다. 다음 단계에서
 * 보스 묶음을 파티에서 떼어낼 예정이며, **그때 이 버튼의 운명을 다시 판단해야 한다**
 * (묶음이 따로 서면 복사할 이유가 대부분 사라진다).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 복사되는 것 / **복사되지 않는 것**
 * ─────────────────────────────────────────────────────────────────────────────
 * | 복사한다                          | 출처                                    |
 * |-----------------------------------|-----------------------------------------|
 * | 구성원(사람 · 게스트 그대로)      | `party_participants.user_id / guest_id` |
 * | 각자 데려가는 캐릭터              | `party_participants.character_id`       |
 * | 분배 배율                         | `parties.share_mode` + `.share_bp`      |
 * | 묶어서 도는 보스 · 순서 · 소요 분 | `party_bundle_bosses`                          |
 * | 정원                              | `parties.default_capacity`              |
 *
 * **복사하지 않는다 — 발주 지시 그대로**(*"런·클리어·수익은 복사하지 마라"*):
 *   · `party_runs`      — 일정. 이 함수는 그 표를 **읽지도 쓰지도 않는다.**
 *   · `run_signups`     — 참가 기록. 같다.
 *   · `boss_clears`     — 클리어. 같다.
 *   · `run_drops`       — 드랍 수익. 같다.
 *   · 결정석 원장       — 수익. 같다.
 *   복사되는 것은 "앞으로 어떻게 돌 것인가"뿐이고, 지나간 사실은 원본 파티의 것이다.
 *   (지나간 사실을 복사하면 같은 클리어가 두 파티에 잡혀 수익이 두 배가 된다.)
 *
 * **복사하지 않는 것 하나 더 — `visibility`.** 원본이 공개(`public`)여도 복사본은
 * `private` 로 만든다. 공개 여부는 발주 목록에 없고, 버튼 한 번으로 **공개면이 조용히
 * 넓어지는** 쪽으로 실패하면 안 된다(`createParty` 도 언제나 `private` 로 만든다).
 * 복사본을 공개하려면 사용자가 명시적으로 공개하면 된다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ★ 복사본은 **언제나 `name_is_custom = true`** 다 — 판단 근거
 * ─────────────────────────────────────────────────────────────────────────────
 * 자동 제목은 `(보스 줄임말들, 정원)` 의 **순수 함수**다(`buildPartyTitle`). 복사본은
 * 그 둘을 원본과 **정확히 똑같이** 물려받으므로, `false` 로 두면 `set_party_bundle_bosses` 가
 * 돌면서 **원본과 한 글자도 다르지 않은 제목**을 만든다. 즉 자동 제목으로 두는 것은
 * "구분되지 않는 파티가 또 하나 생긴다"는 뜻이고, 그것이 애초에 이 작업이 고치려는
 * 바로 그 증상이다(실측: `본캐 림흉 돌먹` · `은월 림흉 돌먹`).
 *
 * 그래서 `(복사)` 꼬리를 붙인 이름을 **사람이 정한 이름으로 저장한다.** 원본이
 * custom 이었는지는 **보지 않는다** — 원본이 자동이든 custom 이든 복사본의 이름은
 * 우리가 꼬리를 붙여 만든 값이고, 자동 생성이 그것을 덮으면 꼬리가 사라져 다시
 * 구분되지 않는다. 바로 이어서 열리는 편집 창이 그 이름을 칸에 채워 보여 주므로
 * (`nameIsCustom = true` 면 편집 창이 값을 칸에 넣는다), 사용자가 **다음 동작으로**
 * 제목을 제 뜻대로 바꿀 수 있다 — 그게 이 흐름이 의도하는 첫 손질이다.
 */
export async function copyParty(
  userId: string,
  sourcePartyId: PartyId,
): Promise<Party> {
  const db = getAdminDb();
  /*
    ★ **구성원만 복사할 수 있다**(소유자일 필요는 없다). 복사가 만드는 것은 **내가
      소유한 새 파티**라 원본에 아무 영향이 없고, 복사되는 정보(명단 · 분배 · 보스)는
      구성원이 이미 전부 볼 수 있는 것이다. 남의 공개 파티는 여기서 막힌다 —
      명단·분배는 공개면에 없는 값이다.
  */
  await requirePartyMembership(db, userId, sourcePartyId);

  const sourceRow = unwrap(
    await db
      .from("parties")
      .select("name,default_capacity,share_mode")
      .eq("id", sourcePartyId)
      .is("archived_at", null)
      .limit(1),
    "원본 파티 조회",
  )[0];
  if (sourceRow === undefined) {
    /*
      구성원 확인을 통과했는데 행이 없다 = 그 사이에 보관(해체)됐다. 404 전용 생성자가
      없으므로 400 + 한국어 문구로 말한다 — 사용자가 할 일은 목록을 다시 받는 것이다.
    */
    throw ApiError.badRequest(
      "복사할 파티를 찾을 수 없습니다. 이미 해체된 파티일 수 있습니다.",
    );
  }

  /*
    ── 구성원 ─────────────────────────────────────────────────────────────────
    ★ **번호순으로 읽어 번호순으로 넣는다.** `member_no` 는 트리거가 `max + 1` 로 새로
      채우므로(§1.4 — 값을 넘기면 그 값이 그대로 저장된다) 복사본의 번호는 1..n 이
      되는데, 넣는 순서가 원본 순서와 같아야 "원본의 1번이 복사본의 1번" 이 된다.
      번호를 그대로 물려주지 않는 것은 의도다 — 원본의 번호에 구멍이 있으면
      (3번이 나가서 비어 있는 상태) 그 구멍까지 복사할 이유가 없고, 번호의 뜻은
      **그 파티 안에서만** 유효하다.
    ★ **게스트는 다시 만들지 않는다.** `guest_id` 를 그대로 가리키므로 같은 사람이고,
      나중에 초대 링크로 계정을 승계하면(`claim_guest_profile`) 두 파티가 함께 붙는다.
      새 게스트를 만들면 같은 이름의 **다른 사람**이 되어 승계가 한쪽만 붙는다.
    ★ `character_id` 를 함께 복사한다 — 발주 요구의 핵심(*"각자 캐릭터만 바꿔"*)이
      복사본에서 **바꿀 출발점**을 가지려면 원본 값이 있어야 한다.
  */
  const sourceMembers = unwrap(
    await db
      .from("party_participants")
      .select("id,user_id,guest_id,display_name,character_id,share_bp,role")
      .eq("party_id", sourcePartyId)
      .is("left_at", null)
      .order("member_no", { ascending: true }),
    "원본 파티 구성원 조회",
  );
  if (sourceMembers.length === 0) {
    throw ApiError.badRequest("구성원이 없는 파티는 복사할 수 없습니다.");
  }

  /*
    ── **묶음 전부**를 옮긴다 (2026-10-16, 2단계) ───────────────────────────────
    ★ ═══════════════════════════════════════════════════════════════════════════
      예전에는 `loadPartyBossRows`(= 번호가 가장 작은 묶음 하나)만 읽었다. 파티가 조합을
      여럿 들게 된 지금 그 코드는 **조합 3개를 말없이 버린다** — 복사가 "그대로 옮긴다"
      고 말하면서 그러면 안 된다. 그래서 활성 묶음 전부를 읽는다.
      ═══════════════════════════════════════════════════════════════════════════
    ★ 이것이 **파티 복사가 남는 근거**이기도 하다(발주 질문 2026-10-16). 묶음이 생긴 뒤
      "같은 사람, 보스만 다름" 은 `묶음 추가` 가 가져갔고 파티를 늘릴 이유가 아니다.
      남은 쓰임은 **"같은 조합 전부를 다른 사람들과"** 하나이며, 그건 묶음이 사람을
      소유하지 않으므로(사람은 파티 것이다) 묶음으로는 표현할 수 없다.
  */
  const sourceBundles = await loadBundleRaws(db, sourcePartyId);

  const name = await buildCopyPartyName(db, userId, sourceRow.name);

  const featureReady = await hasPartyBossFeature(db);
  const partyRow = unwrap(
    await db
      .from("parties")
      .insert(
        /*
          ★ `name_is_custom` 은 **언제나 true** (머리말). 컬럼이 아직 없는 DB
            (마이그레이션 22 미적용)에서는 키를 빼야 INSERT 가 산다 — 그 DB 에는
            자동 제목 갱신 자체가 없으므로 꼬리가 지워질 걱정도 없다.
          ★ `visibility` 는 받지 않고 **`private` 로 고정**한다(머리말).
          ★ `default_capacity` 는 원본 값을 쓴다. 살아 있는 구성원 수와 다를 수 있고
            (사람이 나간 뒤 정원을 줄이지 않은 파티), 그때 옳은 것은 **원본이 적어
            둔 정원**이다 — 발주 목록에 "정원" 이 따로 적혀 있는 이유다.
        */
        featureReady
          ? {
              owner_user_id: userId,
              name,
              visibility: "private" as const,
              default_capacity: sourceRow.default_capacity,
              name_is_custom: true,
              share_mode: sourceRow.share_mode,
            }
          : {
              owner_user_id: userId,
              name,
              visibility: "private" as const,
              default_capacity: sourceRow.default_capacity,
              share_mode: sourceRow.share_mode,
            },
      )
      .select("id,name,visibility,default_capacity"),
    "파티 복사",
  )[0];
  if (partyRow === undefined) throw ApiError.internal();

  const participants: ParticipantSeed[] = sourceMembers.map((member) => ({
    party_id: partyRow.id,
    user_id: member.user_id,
    guest_id: member.guest_id,
    display_name: member.display_name,
    character_id: member.character_id,
    /*
      분배 배율을 그대로. `null` 은 "정하지 않았다 = 균등" 이고 0 과 다르다
      (`resetPartySharesToEqual` 머리말의 그 규약).
    */
    share_bp: member.share_bp,
    /*
      ★ **역할은 다시 정한다.** 복사본의 소유자는 **복사한 사람**이다(위 INSERT 의
        `owner_user_id`). 원본의 `owner` 를 그대로 물려주면 복사본에 소유자가 둘이거나
        (내가 원본 소유자가 아닐 때) 내가 아닌 사람이 되어, 해체 버튼의 근거
        (`parties.owner_user_id`)와 역할이 어긋난다.
    */
    role: member.user_id === userId ? ("owner" as const) : ("member" as const),
  }));

  const insertedParticipants = unwrap(
    // 트리거가 `member_no` 를 채운다 — 근거는 `TriggerAssigned` 주석.
    await db
      .from("party_participants")
      .insert(participants as ParticipantInsert[])
      .select("id,member_no"),
    "복사된 파티 구성원 생성",
  );

  /*
    ── 원본 참가자 id → 복사본 참가자 id ───────────────────────────────────────
    묶음의 캐릭터·비율은 `participant_id` 로 매여 있으므로, 묶음을 옮기려면 이 지도가
    먼저 있어야 한다.

    ★ **번호 순서로 짝짓는다.** 위에서 원본을 `member_no` 오름차순으로 읽어 그 순서대로
      넣었고, 트리거가 복사본에 1..n 을 새로 채운다(머리말). 그래서 "원본의 k번째 =
      복사본의 k번째" 가 성립한다 — INSERT 가 돌려주는 배열 순서에 기대지 않고
      **번호로 다시 정렬해** 짝짓는 이유가 그것이다(PostgREST 의 반환 순서는 계약이 아니다).
    ★ 길이가 어긋나면 지도를 비운다. 묶음의 캐릭터·비율이 **엉뚱한 사람에게** 붙는 것은
      돈이 걸린 어긋남이라, 그보다는 상속(비어 있음)으로 두는 쪽이 안전하다.
  */
  const copiedParticipantBySource = new Map<string, string>();
  if (insertedParticipants.length === sourceMembers.length) {
    const ordered = [...insertedParticipants].sort(
      (a, b) => a.member_no - b.member_no,
    );
    sourceMembers.forEach((member, index) => {
      const copied = ordered[index]?.id;
      if (copied !== undefined) {
        copiedParticipantBySource.set(member.id, copied);
      }
    });
  } else {
    console.warn(
      "[schedule-repo] 파티 복사: 구성원 수가 어긋나 묶음 캐릭터·비율을 옮기지 않았습니다.",
    );
  }

  /*
    ── 묶음 ───────────────────────────────────────────────────────────────────
    ★ **번호 순서대로** 만든다. 묶음 번호도 트리거가 1..n 으로 새로 채우므로, 원본의
      `1묶음` 이 복사본의 `1묶음` 이 되어 대화에서 쓰던 호칭이 그대로 통한다(§1.4).
    ★ 이름은 **원본 그대로**다. 파티 이름에만 `(복사)` 꼬리가 붙고(그게 두 파티를 가르는
      자리다), 묶음 이름까지 꼬리를 붙이면 한 파티 안에서 아무것도 가르지 못한 채
      글자만 길어진다.
    ★ 보스·소요 시간은 `set_party_bundle_bosses` **한 번**으로 간다(그 함수가 분 배열을
      함께 받는다). 분이 `null` 인 자리는 그대로 null 로 가므로 "안 정함" 이 값으로
      굳지 않는다(§1.3 D4).
    ⚠️ **원본에 묶음이 하나도 없으면 빈 묶음 하나를 만든다** (2026-10-17). 예전 주석은
       *"복사본은 묶음 0개인 파티이고 일정 잡기 창이 그렇게 말한다"* 였는데, 일정 잡기
       목록이 **묶음을 나열하므로** 묶음 0개인 파티는 그 창에 **아예 나타나지 않는다** —
       말해 줄 자리가 없다. `createParty` 가 같은 이유로 같은 보장을 하고(그쪽 머리말),
       복사도 같아야 한다. 보스 없는 묶음은 목록에 뜨고 눌렀을 때 무엇을 해야 하는지
       말한다. (원본에 묶음이 있으면 이 자리는 아무 일도 하지 않는다.)
  */
  if (sourceBundles.length === 0) {
    try {
      await ensurePartyBundleId(db, partyRow.id);
    } catch (error) {
      console.warn(
        `[schedule-repo] 파티 복사: 첫 묶음을 만들지 못했습니다 — ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  for (const bundle of sourceBundles) {
    const createdBundle = unwrap(
      await db
        .from("party_bundles")
        .insert({
          party_id: partyRow.id,
          name: bundle.name,
          name_is_custom: bundle.name_is_custom,
          share_mode: bundle.share_mode,
          crystal_follows_share: bundle.crystal_follows_share,
        })
        .select("id"),
      "복사된 묶음 생성",
    )[0];
    if (createdBundle === undefined) continue;

    const bosses = [...bundle.party_bundle_bosses].sort(
      (a, b) => a.sort_order - b.sort_order,
    );
    if (bosses.length > 0) {
      const result = await db.rpc("set_party_bundle_bosses", {
        p_bundle_id: createdBundle.id,
        p_boss_difficulty_ids: bosses.map((row) => row.boss_difficulty_id),
        p_duration_minutes: bosses.map(
          (row) => row.duration_minutes,
        ) as number[],
      });
      if (result.error !== null) {
        console.warn(
          `[schedule-repo] 파티 복사: 묶음 보스를 옮기지 못했습니다 — ${result.error.message}`,
        );
      }
    }

    const characters = bundle.party_bundle_characters.flatMap((row) => {
      const participantId = copiedParticipantBySource.get(row.participant_id);
      if (participantId === undefined || row.character_id === null) return [];
      return [
        {
          bundle_id: createdBundle.id,
          participant_id: participantId,
          character_id: row.character_id,
        },
      ];
    });
    if (characters.length > 0) {
      unwrap(
        await db
          .from("party_bundle_characters")
          .insert(characters)
          .select("bundle_id"),
        "복사된 묶음 캐릭터 생성",
      );
    }

    const shares = bundle.party_bundle_shares.flatMap((row) => {
      const participantId = copiedParticipantBySource.get(row.participant_id);
      if (participantId === undefined) return [];
      return [
        {
          bundle_id: createdBundle.id,
          participant_id: participantId,
          share_bp: row.share_bp,
        },
      ];
    });
    if (shares.length > 0) {
      unwrap(
        await db
          .from("party_bundle_shares")
          .insert(shares)
          .select("bundle_id"),
        "복사된 묶음 비율 생성",
      );
    }
  }

  return {
    partyId: partyRow.id,
    name: partyRow.name,
    visibility: partyRow.visibility,
    defaultCapacity: partyRow.default_capacity,
    memberCount: participants.length,
    /*
      `members` · `bosses` 를 비워 돌려주는 것은 `createParty` 와 **같은 규약**이다 —
      `member_no` 는 트리거가 방금 채웠고 보스는 저장된 순서대로의 마스터 정보가
      필요하므로, 지금 조립한 값은 곧 낡는다. 화면은 무효화 뒤 `fetchParties` 가
      채워 주는 값을 읽는다.
    */
    members: [],
    nameIsCustom: true,
    bosses: [],
    isOwner: true,
  };
}

/**
 * `파티 이름 (복사)` — 그리고 그 이름이 이미 있으면 `(복사 2)`, `(복사 3)` …
 *
 * ★ **내 파티 안에서만** 겹침을 본다. 이름은 키가 아니고(남과 같은 이름은 아무 문제가
 *   없다), 사용자가 고르는 목록은 자기 파티 목록이다.
 * ★ **60자 CHECK 를 먼저 계산해서 자른다.** `clampPartyName` 으로 뒤에서 자르면 꼬리
 *   `(복사)` 가 잘려 나가 원본과 **똑같은 이름**이 되어 버린다 — 꼬리를 지키려고
 *   앞쪽(원본 이름)을 줄인다.
 * ★ 20 에서 멈추고 그대로 저장한다. 같은 파티를 스무 번 복사한 상태라면 겹치는 이름
 *   하나가 더 생기는 것이 **실패하는 것보다 낫다**(저장은 성공하고, 사용자는 바로
 *   열리는 편집 창에서 이름을 고칠 수 있다).
 */
async function buildCopyPartyName(
  db: AdminDb,
  userId: string,
  sourceName: string,
): Promise<string> {
  const rows = unwrap(
    await db
      .from("parties")
      .select("name,me:party_participants!inner(user_id)")
      .eq("me.user_id", userId)
      .is("me.left_at", null)
      .is("archived_at", null),
    "내 파티 이름 조회",
  );
  const taken = new Set(rows.map((row) => row.name));

  const base = sourceName.trim();
  for (let nth = 1; nth <= 20; nth += 1) {
    const suffix = nth === 1 ? " (복사)" : ` (복사 ${String(nth)})`;
    const head = base.slice(0, Math.max(60 - suffix.length, 1));
    const candidate = clampPartyName(head + suffix);
    if (candidate !== "" && !taken.has(candidate)) return candidate;
  }
  // 스무 번째까지 전부 겹쳤다. 겹쳐도 저장한다(머리말).
  const suffix = " (복사 20)";
  return clampPartyName(
    base.slice(0, Math.max(60 - suffix.length, 1)) + suffix,
  );
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 파티 해체 — **만든 사람만.** 그리고 **지우지 않고 보관한다**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 요구(2026-08-20): *"파티 터트리는기능이 없네 처음에 생성한사람이 터트릴수잇는
 * 권한을 줘"*
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 왜 `delete` 가 아니라 `archived_at` 인가 — **수익 이력이 딸려 죽는다**
 * ─────────────────────────────────────────────────────────────────────────────
 * FK 사슬을 따라가면 `parties → party_runs → run_drops` 가 **전부 `on delete cascade`** 다.
 * 즉 파티 행 하나를 지우면 `!드랍` 으로 기록해 둔 **드랍 수익이 함께 사라진다.**
 * (`boss_clears.run_id` 는 `on delete set null` 이라 결정석 클리어는 살아남는다 —
 *  `party_size` 가 이미 그 행에 박혀 있어 금액도 그대로다. 죽는 것은 드랍 쪽이다.)
 *
 * 그리고 **보관만으로 이미 "터진다".** 파티를 읽는 모든 경로가 예외 없이
 * `archived_at is null` 을 걸고 있다 — 대시보드 · 겹쳐보기 · 초대 · 봇 · 공개 게시판.
 * 즉 사용자가 보는 결과는 삭제와 구분되지 않으면서, 되돌릴 수 있고 돈 기록이 남는다.
 *
 * ★ **소유자만** 할 수 있다(발주 요구). 구성원 확인(`requirePartyMembership`)으로는
 *   부족하다 — 아무나 남의 파티를 없앨 수 있게 된다.
 * ★ 이미 보관된 파티에 다시 해도 **조용히 성공**한다(멱등). 두 번 눌렀을 때 오류를 보는
 *   것보다 같은 결과가 낫다.
 *
 * ⚠️ ═══════════════════════════════════════════════════════════════════════════
 *   **묶음도 함께 보관한다** (2026-10-17 신고: *"맨위에있는거 파티터저서 삭제했는데
 *   그대로 남아있어요"*)
 *   ═══════════════════════════════════════════════════════════════════════════
 *   1단계 이행은 `archived_at` 을 파티→묶음으로 **일부러 복사하지 않았다**(그 마이그레이션
 *   7-1 머리말 · 단정 5-c). 그때는 옳았다 — 보관 상태의 소유자가 `parties.archived_at`
 *   하나였고, 묶음까지 보관하면 그 파티의 보스 목록이 빈 배열로 떨어져 "화면 한 픽셀도
 *   안 바뀐다" 는 조건을 깼다.
 *
 *   2단계에서 **묶음이 목록의 주인**이 되면서 그 결정이 거꾸로 샜다. `fetchMyBundles` 는
 *   파티를 거쳐 걸러지므로 일정 잡기 목록에서는 사라지지만, 묶음 행 자체는 활성으로
 *   남아 있고(실측: 보관된 파티 36개가 전부 활성 묶음을 들고 있었다) 묶음을 **파티를
 *   거치지 않고** 읽는 경로가 생기는 날 되살아난다. 보관의 뜻은 한 곳에서 끝나야 한다.
 *
 *   ★ **지우지 않는다.** 과거 런(`party_runs.bundle_id`)이 이 행을 가리키고 정산 뷰가
 *     그 `share_mode` 를 읽어 "이 돈이 왜 이렇게 나뉘었나" 를 설명한다
 *     (`archivePartyBundle` 머리말). 보관이지 삭제가 아니다.
 *   ★ **이미 보관된 파티에서도 쓸어 준다.** 이 변경 전에 해체된 파티 36개가 활성 묶음을
 *     들고 있으므로(마이그레이션이 한 번 정리하지만), 다시 눌렀을 때 자기 치유가 되는
 *     쪽이 낫다 — 그리고 `requirePartyMembership` 이 보관 여부를 보지 않아 보관 뒤에
 *     묶음이 새로 생기는 경합이 이론상 남아 있다.
 */
export async function archiveParty(
  userId: string,
  partyId: PartyId,
): Promise<void> {
  const db = getAdminDb();

  /** 그 파티의 활성 묶음 전부를 보관한다. 멱등하고, 행을 지우지 않는다. */
  const archiveBundlesOf = async (at: string): Promise<void> => {
    const result = await db
      .from("party_bundles")
      .update({ archived_at: at })
      .eq("party_id", partyId)
      .is("archived_at", null)
      .select("id");
    /*
      ⚠️ **파티 해체를 실패시키지 않는다.** 묶음 표가 없는 DB(마이그레이션 미적용)에서
         해체가 막히면 사용자가 할 수 있는 일이 없고, 파티는 이미 보관돼 모든 화면에서
         사라진 상태다. 남은 활성 묶음은 다시 눌렀을 때 쓸린다(머리말).
    */
    if (result.error !== null) {
      console.warn(
        `[schedule-repo] 파티 해체: 묶음을 함께 보관하지 못했습니다 — ${result.error.message}`,
      );
    }
  };

  /*
    소유자 확인과 갱신을 **한 문장**으로 한다. 먼저 읽고 나중에 쓰면 그 사이에 소유자가
    바뀔 수 있고(경합), 조건이 두 곳에 생긴다. 0건이 갱신되면 남의 파티이거나 없는 파티다.
  */
  const archivedAt = new Date().toISOString();
  const updated = unwrap(
    await db
      .from("parties")
      .update({ archived_at: archivedAt })
      .eq("id", partyId)
      .eq("owner_user_id", userId)
      .is("archived_at", null)
      .select("id"),
    "파티 해체",
  );

  if (updated.length > 0) {
    /*
      ★ **파티를 먼저 보관한 뒤에** 묶음을 쓸어 준다. 순서를 뒤집으면 묶음만 보관된
        중간 상태가 생기고, 그 상태에서 파티 보관이 실패하면 살아 있는 파티가 묶음
        0개로 남아 일정을 잡을 수 없다 — 사용자가 하지 않은 변경이다.
    */
    await archiveBundlesOf(archivedAt);
    return;
  }

  /*
    0건이었다. **이미 보관된 것**과 **권한이 없는 것**을 갈라야 한다 — 앞은 성공으로
    접어야 하고(멱등), 뒤는 막아야 한다.
  */
  const existing = unwrap(
    await db
      .from("parties")
      .select("owner_user_id,archived_at")
      .eq("id", partyId)
      .limit(1),
    "파티 해체 대상 확인",
  );

  const party = existing[0];
  // 없는 파티와 남의 파티를 같은 답으로 접는다 — id 로 존재 여부를 훑을 수 없게.
  if (party === undefined || party.owner_user_id !== userId) {
    throw new ApiError(
      "bad_request",
      "파티를 만든 사람만 해체할 수 있습니다.",
      403,
    );
  }
  /*
    소유자가 맞고 이미 보관돼 있다 — 원하던 상태이므로 성공이다. 그래도 묶음은 쓸어
    준다: 이 변경 전에 해체된 파티들이 활성 묶음을 들고 있고(실측 36건), 다시 눌렀을
    때 자기 치유가 되는 쪽이 낫다. 보관 시각은 **파티의 것**을 쓴다 — 지금 시각을
    쓰면 "파티는 9월에 터졌는데 묶음은 10월에 보관됨" 이라는 설명할 수 없는 기록이 된다.
  */
  await archiveBundlesOf(party.archived_at ?? archivedAt);
}

/**
 * 로스터 편집.
 *
 * ★ **번호를 재배열하지도, 빈 번호를 재사용하지도 않는다** (§1.4).
 *   - 남는 사람 → 번호 그대로
 *   - 다시 들어온 사람 → **예전 번호를 되찾는다.** `(party_id, user_id)` 가 unique 라
 *     재삽입이 불가능하기도 하고, 대화 중 "3번"이 계속 같은 사람을 가리켜야 한다.
 *   - 처음 들어온 사람 → `max(member_no) + 1` (나간 사람의 번호까지 포함한 max)
 */
export async function updatePartyRoster(
  userId: string,
  input: UpdatePartyRosterInput,
): Promise<readonly PartyMember[]> {
  const db = getAdminDb();
  await requirePartyMembership(db, userId, input.partyId);

  // 나간 사람도 함께 읽는다 — 번호 재사용 금지와 재가입 처리에 둘 다 필요하다.
  const existing = unwrap(
    await db
      .from("party_participants")
      .select("id,user_id,guest_id,member_no,left_at")
      .eq("party_id", input.partyId),
    "로스터 조회",
  );

  const existingByPerson = new Map(
    existing.flatMap((row) => {
      const personId = row.user_id ?? row.guest_id;
      return personId === null ? [] : [[personId, row] as const];
    }),
  );

  // 편집자가 스스로를 빼면 그 즉시 파티가 보이지 않게 된다. 편집 다이얼로그의 일이
  // 아니므로 항상 남긴다.
  const picked = unique([userId, ...input.memberPersonIds]);
  const guestNames = input.guestNames ?? [];

  /*
    모집단은 **필요할 때만** 읽는다(사람을 빼기만 하는 저장도 흔하다). 읽을 때는 한 번만
    읽어 검증과 이름 재사용이 같은 집합을 보게 한다(`assertSelectable` 머리말).
  */
  const needsPool =
    guestNames.length > 0 ||
    picked.some((id) => !existingByPerson.has(id));
  const pool = needsPool
    ? await loadSelectablePool(userId)
    : new Map<PersonId, Person>();

  /*
    이름으로 넣은 사람. **같은 이름이 후보에 이미 있으면 그 게스트를 재사용**하고,
    없으면 새로 만든다(갈림길의 근거는 `resolveGuestNames` 머리말).

    ★ 재사용된 사람은 `wanted` 에 합친다 — 그 파티에 이미 있으면 아무 일도 일어나지
      않고(= 재제출이 멱등해진다), 나갔던 사람이면 아래 (2) 가 **예전 번호로 되돌린다**
      (§1.4 — 번호는 재사용·재배열하지 않는다).
  */
  const guests = await resolveGuestNames(
    db,
    pool,
    guestNames,
    input.forceNewGuestNames ?? [],
  );

  const wanted = new Set(
    unique([...picked, ...guests.reused.map((g) => g.personId)]),
  );
  const additions = [...wanted].filter((id) => !existingByPerson.has(id));
  /*
    검증 대상은 **새로 들어오는 사람만**이다. 이미 로스터에 있는 사람은 그 뒤로 친구가
    끊겼을 수 있고, 그걸 이유로 저장을 막으면 파티를 영영 고칠 수 없게 된다.
  */
  assertSelectable(pool, additions);

  const people = new Map(pool);
  for (const guest of [...guests.reused, ...guests.created]) {
    people.set(guest.personId, guest);
  }
  const allAdditions = [...additions, ...guests.created.map((g) => g.personId)];

  // (1) 빠진 사람 — 소프트 삭제. 번호는 그대로 남겨 둔다.
  for (const row of existing) {
    const personId = row.user_id ?? row.guest_id;
    if (personId === null || row.left_at !== null) continue;
    if (wanted.has(personId)) continue;
    unwrap(
      await db
        .from("party_participants")
        .update({ left_at: new Date().toISOString() })
        .eq("id", row.id)
        .select("id"),
      "구성원 제외",
    );
  }

  // (2) 다시 들어온 사람 — 예전 번호로 복귀.
  for (const personId of wanted) {
    const row = existingByPerson.get(personId);
    if (row === undefined || row.left_at === null) continue;
    unwrap(
      await db
        .from("party_participants")
        .update({ left_at: null })
        .eq("id", row.id)
        .select("id"),
      "구성원 복귀",
    );
  }

  // (3) 처음 들어온 사람 — 트리거가 `max + 1` 을 넣는다(나간 사람의 번호까지 포함한 max).
  //     앱이 max 를 읽어 넣지 않는 이유: 조회와 삽입 사이가 열려 있어 동시 편집에서
  //     유니크 위반이 난다. 트리거는 advisory lock 안에서 계산하므로 그 틈이 없다.
  const inserts: ParticipantSeed[] = allAdditions.map((personId) => {
    const person = people.get(personId);
    const isGuest = person?.isGuest ?? false;
    return {
      party_id: input.partyId,
      user_id: isGuest ? null : personId,
      guest_id: isGuest ? personId : null,
      display_name: person?.displayName ?? "알 수 없음",
      role: "member" as const,
    };
  });
  if (inserts.length > 0) {
    unwrap(
      // 트리거가 `member_no` 를 채운다 — 근거는 `TriggerAssigned` 주석. 좁은 캐스트 2/3.
      await db
        .from("party_participants")
        .insert(inserts as ParticipantInsert[])
        .select("id"),
      "구성원 추가",
    );
  }

  const members = await fetchPartyMembers(userId, input.partyId);

  /*
    ── 정원과 제목을 로스터에 맞춘다 ──────────────────────────────────────────
    자동 제목의 `2인` 은 `parties.default_capacity` 에서 나온다(생성 시 구성원 수로
    채워진다). 로스터를 고쳤는데 정원이 그대로면 `익세 하대 하카 2인` 파티가 3명이
    되어도 계속 `2인` 이라고 말한다 — 제목이 조용히 거짓이 된다.

    ★ `name_is_custom = true` 인 파티는 **제목만** 그대로 두고 정원은 맞춘다.
      정원은 이름이 아니라 사실이고, 사람이 고른 값이 아니다.
  */
  const capacity = Math.min(Math.max(members.length, 1), 24);
  unwrap(
    await db
      .from("parties")
      .update({ default_capacity: capacity })
      .eq("id", input.partyId)
      .select("id"),
    "파티 정원 갱신",
  );

  /*
    ── 이름 ──────────────────────────────────────────────────────────────────
    ★ `undefined` 는 **"건드리지 않는다"** 이고 빈 문자열과 다르다. 이름 칸이 없는
      호출자(있다면)가 실수로 제목을 지워 버리는 일이 없어야 한다.
    ★ 사람이 적었으면 `name_is_custom = true` 로 잠근다 — 그래야 아래 자동 제목이
      덮지 않는다. 비웠으면 `false` 로 풀고, 바로 이어지는 `refreshPartyAutoName` 이
      보스·정원으로 제목을 다시 만든다(`익세 하대 하카 3인`).
    ★ DB CHECK 가 1~60자라 빈 이름은 넣을 수 없다. 그래서 "비움"은 이름을 지우는 것이
      아니라 **자동 제목으로 되돌리는 것**이며, 실제 문자열은 아래가 채운다.
  */
  if (input.name !== undefined) {
    const trimmed = input.name.trim();
    unwrap(
      await db
        .from("parties")
        .update(
          trimmed === ""
            ? { name_is_custom: false }
            : { name: trimmed.slice(0, 60), name_is_custom: true },
        )
        .eq("id", input.partyId)
        .select("id"),
      "파티 이름 갱신",
    );
  }

  await refreshPartyAutoName(db, input.partyId);

  return members;
}

/*
 * ─────────────────────────────────────────────────────────────────────────────
 * 겹침 판정 — **웹과 방이 같은 규칙을 쓴다** (2026-09-28)
 * ─────────────────────────────────────────────────────────────────────────────
 * 방(`!보스`)은 처음부터 겹치는 런이 있으면 거절했는데(`bot/server/bot-repo.ts` 의
 * `findPartyRunConflict`), **웹 시간표의 등록 창에는 판정이 아예 없었다.** 같은 파티에
 * 겹치는 런이 조용히 두 벌 생기고, 그 주 결정석이 두 번 잡힌다.
 *
 * ★ 그래서 관문을 **`createPartyRuns` 안**에 둔다. 창(`timetable-run-dialog`)에 넣으면
 *   그 창에만 붙고, 라우트에 넣으면 웹 라우트에만 붙는다. 두 경로가 실제로 공유하는
 *   것은 이 함수 하나뿐이라, **여기가 두 경로가 갈라질 수 없는 유일한 자리**다.
 *   (방은 자기 판정을 먼저 한 번 더 한다 — 방에는 예외를 그릴 자리가 없어 답장 문구를
 *   직접 만들어야 하기 때문이고, 그 검사가 통과해도 최종 판정은 여기서 다시 난다.)
 *
 * ⚠️ 되감는 창(아래 600분)은 **더 이상 `duration_minutes` 의 상한과 같지 않다.**
 *    ★ ═══════════════════════════════════════════════════════════════════════════
 *      **옛 근거는 2026-10-11 에 무너졌다 — 새 근거는 "넉넉한 여유"다.**
 *      ═══════════════════════════════════════════════════════════════════════════
 *      이 주석은 원래 *"상한(600분)과 같아야 한다"* 였다. 그런데 그 상한이 같은 날
 *      **20분**으로 내려갔다(`20261011130000_party_boss_duration_max_20.sql`). 값을
 *      20 으로 따라 내리지 **않은** 이유 둘:
 *        ① **옛 행은 다시 검증되지 않는다.** 2026-08-17 ~ 2026-10-11 사이에 쓰인 행은
 *           600분까지 합법이었고, CHECK 는 앞으로의 쓰기만 막는다. 창을 20 으로 조이면
 *           그 시절 행 하나가 검색 범위 앞으로 빠져나가 겹침을 **놓친다.**
 *           (적용 시점 실측으로는 100건 전부 20분이라 지금 당장 걸릴 행은 없다.
 *            그래도 "지금 없다"를 상수의 근거로 삼지 않는다.)
 *        ② **비용이 비대칭이다.** 창이 넓어서 치르는 값은 그 파티의 행 몇 개를 더 읽는
 *           것뿐이고(`party_id` + `scheduled_at` 인덱스), 좁아서 치르는 값은 **놓친
 *           겹침** = 같은 시간에 두 벌이 잡히고 그 주 결정석이 두 번 세어지는 것이다.
 *           §1.4 의 "거짓 불가능은 슬롯 하나, 거짓 가능은 못 오는 사람을 예약"과 같은
 *           모양이라 **넓은 쪽으로 틀린다.**
 *      덤: 창을 상한에서 **떼어 놓았으므로** 다음에 경계값을 또 옮길 때 이 파일과
 *      `bot-repo.ts` 를 따라 고칠 필요가 없다(옛 규칙이 요구했던 짝 수정이 사라진다).
 *      `bot-repo.ts` 의 같은 상수도 같은 근거로 600 을 유지한다 — 두 값은 여전히 짝이다.
 *    ★ 창이 답하는 질문은 "얼마나 앞에서 시작한 **행**까지 읽어야 하는가"이고, 묶음 전체
 *      합이 아니다 — 묶음은 행 하나가 아니라 **행 여러 개**로 저장된다.
 *      `scheduled_at < from` 인 행은 끝이 `from + 600 = startsAt` 이하이므로 반열린
 *      구간과 겹칠 수 없다. 합이 커지는 쪽은 **아래 `endsAt`** 이고 그 값은 질의의 상한에
 *      이미 반영된다(합으로 계산한다).
 * ⚠️ 판정은 **시작 시각 일치가 아니라 구간 교차**다. 보스 셋을 20분 간격으로 깔면
 *    19:20 등록과 19:40 등록은 시작 시각이 다르면서 완전히 겹친다.
 * ⚠️ `week_key` 로 거르지 않는다. 목 00:00 경계를 가로지르는 구간이면 두 주차에 걸치므로,
 *    주차로 좁히는 순간 경계 너머의 겹침이 안 보인다.
 */
const RUN_CONFLICT_LOOKBACK_MINUTES = 600;

export interface RunConflict {
  readonly at: Date;
  readonly bossDifficultyId: string;
}

/**
 * 그 파티가 `[startsAt, endsAt)` 과 겹치는 런을 이미 갖고 있으면 **가장 이른 것**.
 * ★ export 는 고정팟 미리보기(`fixed-slots.ts`)가 자동 생성이 막힐지를 **이 판정 그대로** 미리 보려고.
 */
export async function findRunConflict(
  db: AdminDb,
  partyId: string,
  startsAt: Date,
  endsAt: Date,
): Promise<RunConflict | null> {
  const from = new Date(
    startsAt.getTime() - RUN_CONFLICT_LOOKBACK_MINUTES * 60_000,
  );

  const rows = unwrap(
    await db
      .from("party_runs")
      .select("scheduled_at,duration_minutes,boss_difficulty_id")
      .eq("party_id", partyId)
      .is("cancelled_at", null)
      .neq("status", "cancelled")
      .gte("scheduled_at", from.toISOString())
      .lt("scheduled_at", endsAt.toISOString()),
    "파티 일정 겹침 조회",
  );

  let earliest: RunConflict | null = null;
  for (const row of rows) {
    if (row.scheduled_at === null) continue;
    const at = new Date(row.scheduled_at);
    const until = new Date(at.getTime() + row.duration_minutes * 60_000);
    // 반열린 구간 [시작, 끝) 끼리의 교차. 딱 붙는 것(앞 런이 19:20 에 끝남)은 겹침이 아니다.
    if (until <= startsAt || at >= endsAt) continue;
    if (earliest === null || at < earliest.at) {
      earliest = { at, bossDifficultyId: row.boss_difficulty_id };
    }
  }
  return earliest;
}

/**
 * 일정 등록 — **체크한 보스들을 연달아 잡는다** (묶음 등록).
 *
 * 발주 요구(원문): *"보통 묶어서 가니 파티안에 보스를 여러개 등록 하고 시간 등록할때
 * 등록된 보스를 체크해서 시간대를 등록하게 만들어."*
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **순차 배치**가 기본이다. 같은 시각에 몰아넣지 않는다.
 *   ═══════════════════════════════════════════════════════════════════════════
 *   익세 → 하대 → 하카는 한 자리에서 이어서 도는 순서이지 동시에 세 군데를 가는 것이
 *   아니다. 전부 같은 시각으로 넣으면 겹쳐보기 화면에서 막대 셋이 정확히 포개져
 *   **어느 것도 읽을 수 없게 된다.** 그래서 i 번째 보스는
 *   `시작 시각 + (앞 보스들의 소요 시간 합)` 에 놓인다.
 *
 * ★ **소요 시간은 보스마다 다르다** (2026-10-11). 예전 주석은 *"보스별 값이 어디에도 없어
 *   한 값을 전부에 적용한다"* 였다 — 넥슨 API 에 없다는 것은 지금도 사실이지만(§1.1),
 *   그래서 **우리가 갖는다**: `party_bundle_bosses.duration_minutes` 가 묶음 × 보스로 들고 있고
 *   여기서 읽어 접는다. 하드 루시드와 노멀 자쿰이 같은 20분이 걸리지는 않는다.
 *
 * ★ **한 건씩 INSERT 한다.** `party_runs_assign_run_no` 트리거가 `max(run_no) + 1` 을
 *   읽어 넣는데, 여러 행을 한 문장으로 넣으면 같은 스냅샷을 보고 같은 번호를 계산할 수
 *   있다. 번호가 겹치면 카톡의 "2번 일정"이 두 개가 된다 (§1.4). 한 건씩 넣으면 각
 *   INSERT 가 별도 트랜잭션이라 그 창이 없다. N ≤ 24 라 왕복 비용도 감당된다.
 *
 * ⚠️ `week_key` 는 **생성 컬럼**(`week_key(coalesce(scheduled_at, created_at))`)이라
 *    INSERT 에 넣으면 에러다. 넣지 않는다.
 * ⚠️ `max_party` 초과는 **막지 않는다.** 소프트 상한이라 화면이 경고만 한다 (§1.3 D5).
 */
/**
 * ★ **이 런들을 만든 고정팟 규칙과 그 회차**(2026-12-08 · 4라운드). 자동 생성(`server/fixed-slots.ts`)만
 *   넘긴다 — 그래서 규칙이 만든 런도 `createPartyRuns` **하나**를 지난다(검증 · 번호 · 분배 · 소요 시간이
 *   같은 길).
 *
 * 둘은 **함께만** 온다(이 타입이 강제한다 — DB 짝 CHECK `party_runs_fixed_occurrence_pair` 와 같은 규칙).
 * 회차 키(`fixed_occurrence_week_key`)는 "이 런이 어느 주의 규칙 시각으로 잡혔나" 를 **기록**한다 —
 * 해제 · 치우기가 이 값만 보고, 사람이 런을 옮겨도 바뀌지 않는다. 시각에서 계산하면 옮긴 폭만큼
 * 틀린다(`lib/fixed-slot.ts` 머리말 "회차").
 *
 * 생략이 정상이며 그때는 두 컬럼을 **INSERT 에 싣지도 않는다.** 마이그레이션 `20261208120000` 이
 * 적용되기 전에도 한 번 잡는 일정은 그대로 만들어져야 한다. 등록 창의 "고정팟" 첫 주는 규칙이 런보다
 * 늦게 생기므로 여기로 오지 않고, 규칙을 저장한 직후 따로 찍힌다(`createFixedSlotForRuns`).
 */
export type FixedSlotRunStamp =
  | {
      readonly fixedSlotId?: undefined;
      readonly fixedOccurrenceWeekKey?: undefined;
    }
  | {
      readonly fixedSlotId: string;
      readonly fixedOccurrenceWeekKey: WeekKey;
    };

/** 등록 요청 — `createPartyRuns` 의 입력에서 봇 전용 `isAbandoned` 만 뺀 것. 계획(`planPartyRuns`)이 받는다. */
export type PartyRunsRequest = CreateRunBundleInput & {
  /**
   * ★ **어느 묶음으로 잡는가** (2026-10-16, 2단계). 일정표의 빈 칸이 묶음 하나를
   *   고르므로 그 id 가 여기로 온다.
   *
   * 생략하면 **그 파티의 기본 묶음**(번호가 가장 작은 활성 묶음, 없으면 만든다)이다.
   * 생략 경로가 남아 있는 이유: `/boss-plans` 의 등록 모달은 *계획표의 그 보스 한 건*
   * 을 잡는 창이라 묶음을 묻지 않는다(그 보스가 어느 묶음에도 없을 수 있다 — 묶음을
   * 강제하면 계획에서 일정을 잡는 길이 막힌다). 봇 `!보스등록` 도 같다.
   */
  readonly bundleId?: string | null;
} & FixedSlotRunStamp;

/**
 * 한 파티의 판(묶음)들 이어 잡기(`run-sequence.ts`) 전용 — 참여자와 인원을 호출자가 정하지 않고 **계획이 읽은
 * 지금 구성원**으로 정한다(2026-12-10). `"allMembers"` = 전원, `{ only }` = 전원 ∩ `only`.
 *
 * ★ 호출자가 구성원을 먼저 읽어 넘기면 계획이 구성원을 **한 번 더** 읽는다. 그 사이에 한 명이
 *   나가면 `entry_party_size` 는 n 인데 going 은 n-1 이 된다(`PartyRunsPlan` ★ — 두 번 읽지 않는다).
 */
export type PartyRunsMembersRequest = Omit<
  CreateRunBundleInput,
  "participantPersonIds" | "entryPartySize"
> & {
  readonly bundleId: string;
  readonly participants: "allMembers" | { readonly only: readonly string[] };
};

/**
 * `participants` 가 있으면 계획이 읽은 `members` 로 참여자 · 인원(= 1/n 분모)을 채운다. 없으면 요청을
 * **그대로**(같은 객체) 돌려준다 — 기존 호출부의 동작이 한 글자도 바뀌지 않게.
 */
function withPlanParticipants(
  input: PartyRunsRequest | PartyRunsMembersRequest,
  members: readonly PartyMember[],
): PartyRunsRequest {
  if (!("participants" in input)) return input;
  if (members.length === 0) {
    throw ApiError.badRequest(
      "이 파티에 구성원이 없습니다. 파티 관리에서 파티원을 먼저 넣어 주세요.",
    );
  }
  let going: readonly PartyMember[] = members;
  if (input.participants !== "allMembers") {
    const only = new Set(input.participants.only);
    // 그사이 나간 사람을 조용히 빼면 화면이 말한 인원과 1/n 분모가 갈라진다 — 거절하고 다시 보게 한다.
    if ([...only].some((personId) => !members.some((m) => m.personId === personId))) {
      throw ApiError.badRequest(
        "고른 참여자 중 이 파티의 지금 구성원이 아닌 사람이 있습니다. 목록을 새로 불러와 주세요.",
      );
    }
    going = members.filter((member) => only.has(member.personId));
    if (going.length === 0) {
      throw ApiError.badRequest("갈 파티원을 한 명 이상 골라 주세요.");
    }
  }
  return {
    ...input,
    participantPersonIds: going.map((member) => member.personId),
    entryPartySize: going.length,
  };
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 등록의 **계획** — 첫 쓰기 직전까지의 판정 결과 전부 (2026-12-10)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주: *"돌먹이나 묶음을 한번에 넣는방법"*. 묶음 여러 개를 연달아 잡을 때(`run-sequence.ts`)
 * 3번째가 겹침이면 1·2번째도 만들면 안 된다 — **전부 통과한 뒤에야** 첫 쓰기를 해야 한다.
 * 그래서 `createPartyRuns` 를 계획(`planPartyRuns` — 검증 · 조회 · 소요 시간 · 겹침, 쓰기 없음)과
 * 실행(`commitPartyRuns`)으로 갈랐다. `createPartyRuns` 는 둘을 곧바로 잇고 그 사이에 봇의
 * `isAbandoned` 를 본다 — 가르기 전과 조회 · 쓰기의 순서가 한 줄도 다르지 않다.
 *
 * ★ 실행은 계획이 읽은 값을 **다시 읽지 않는다**(구성원 · 묶음 캐릭터 · 본캐 · 분). 두 번 읽으면
 *   그 사이에 바뀐 값으로 미리 판정한 것과 실제로 쓰는 것이 갈라진다.
 * ⚠️ 계획과 실행 사이에 남이 같은 시간대를 잡는 것은 막지 못한다. 가르기 전에도 겹침 조회와
 *    INSERT 사이는 열려 있었다 — 여러 묶음이면 그 창이 묶음 수만큼 길어질 뿐이다.
 */
export interface PartyRunsPlan {
  readonly db: AdminDb;
  readonly userId: string;
  readonly input: PartyRunsRequest;
  readonly myParticipantId: string;
  /** 소유 · 추적을 확인한 내 캐릭터. */
  readonly characterId: string;
  readonly requestedPairs: readonly (readonly [string, number | null])[];
  /** 중복을 접은 보스 — 이 순서가 곧 배치 순서다. */
  readonly bossIds: readonly string[];
  readonly bosses: ReadonlyMap<string, BossCatalogEntry>;
  readonly entryPartySize: number;
  readonly runBundleId: string;
  readonly members: readonly PartyMember[];
  readonly bundleCharacterByParticipant: ReadonlyMap<string, string>;
  readonly mainCharacterByUser: ReadonlyMap<string, string>;
  /** `bossIds` 와 자리끼리 짝인 보스별 분. */
  readonly durations: readonly number[];
  readonly bundleFallback: number;
  /** 묶음 전체의 분(`durations` 합). 연달아 잡을 때 다음 묶음의 시작이 여기서 나온다. */
  readonly totalMinutes: number;
  /** 점유 구간 `[startsAt, endsAt)` — 겹침 검사를 통과한 바로 그 구간. */
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export async function planPartyRuns(
  userId: string,
  input: PartyRunsRequest | PartyRunsMembersRequest,
): Promise<PartyRunsPlan> {
  const db = getAdminDb();
  const myParticipantId = await requirePartyMembership(
    db,
    userId,
    input.partyId,
  );

  // ★ **캐릭터 검증이 보스 조회보다 먼저다.** 남의 캐릭터 id 가 들어왔다면 그 요청은
  //   어차피 거절되므로, 거절이 확정된 요청에 조회를 더 태우지 않는다.
  const characterId = await requireOwnedTrackedCharacter(
    db,
    userId,
    input.characterId,
  );

  /*
    같은 보스를 두 번 체크한 것은 실수다. 거절할 사건이 아니라 접을 사건이다 —
    그대로 넣으면 결정석 수익이 두 번 잡힌다.

    ★ 접기와 **소요 시간 짝짓기를 한 번에** 한다(`pairBossDurations` 머리말). 호출자가
      보스별 시간을 보냈을 때 먼저 접고 인덱스로 맞추면 한 칸씩 어긋난다.
  */
  const requestedPairs = pairBossDurations(
    input.bossDifficultyIds,
    input.bossDurationMinutes,
  );
  const bossIds = requestedPairs.map(([bossId]) => bossId);
  if (bossIds.length === 0) {
    throw ApiError.badRequest("등록할 보스를 하나 이상 선택해 주세요.");
  }
  if (bossIds.length > MAX_PARTY_BOSSES) {
    throw ApiError.badRequest(
      `한 번에 등록할 수 있는 보스는 ${MAX_PARTY_BOSSES}개까지입니다.`,
    );
  }

  // `participants` 가 있으면 인원을 아래에서 읽은 구성원으로 정한다(`PartyRunsMembersRequest`).
  if (
    !("participants" in input) &&
    (!Number.isFinite(input.entryPartySize) || input.entryPartySize < 1)
  ) {
    throw ApiError.badRequest("파티 인원수는 1명 이상이어야 합니다.");
  }

  const bosses = getBossEntryMap(bossIds);
  for (const bossId of bossIds) {
    if (!bosses.has(bossId)) {
      throw ApiError.badRequest("등록할 수 없는 보스입니다.");
    }
  }
  // 묶음 저장과 같은 방어다. 끝난 시즌 보스는 입장 자체가 안 되므로 일정도 잡을 수 없다.
  if (bossIds.some(isRetiredBoss)) throw retiredBossRejected();

  /*
    ── 보스별 소요 시간 — **서버가 접는 쪽이 기본이다** (2026-10-11) ────────────
    발주 지시: *"파티 보스 시간에대한 수정이 필요함. (…) 한번 수정되면 저장되어 항상
    이용되도록."*

    우선순위는 넷이고, 순서에 각각 근거가 있다.
      ① 호출자가 명시한 보스별 값 — 사용자가 **그 창에서 방금 고친** 값이다.
      ② `party_bundle_bosses.duration_minutes` — 그 묶음이 전에 정해 둔 값. 화면이 아무것도
         몰라도 이 값으로 정확히 깔리고, **웹과 봇이 같은 값을 본다.** ①②는 그 파티의
         시간이라 그대로 쓴다(나누지도, 다른 보스로 전파하지도 않는다 — 돌먹).
      ③ **가는 참여자들의 배율 합산 추정**(2026-10-21 저녁, 아래 "참여자 층" 절) — 각자
         캐릭터의 계획 값(그 줄의 인원으로 환산) · 캐릭터 세기 k · 본캐 배율표(`boss-duration-estimate`).
         2026-10-21 전까지는 여기서 20 이 깔렸다. 노멀 자쿰도 20분이었다.
      ④ `input.durationMinutes` — 배율도 사람 값도 없는 보스에서만 닿는 마지막 폴백. ①보다
         **아래**인 이유: 지금 세 호출부가 전부 코드 상수를 그대로 여기에 담아 보내고
         있어서(폼에 고칠 칸이 없다) 위에 두면 저장된 값이 상수 20분에 조용히 덮인다.
         NaN 같은 깨진 값이면 `DEFAULT_RUN_MINUTES` 로 접힌다(`clampRunDuration`).
    순서의 소유자는 `resolveBossDuration` 이다 — 여기 적은 것은 설명이지 두 번째 정의가 아니다.
  */
  /*
    ★ ═══════════════════════════════════════════════════════════════════════════
      **`bundle_id` 를 반드시 찍는다** (2026-10-16). 런이 어느 묶음의 몇 번째인지가
      남아야 묶음별 분배(`v_run_share_weights` → `party_bundles.share_mode` ·
      `crystal_follows_share`)가 그 런에 적용된다. 비워 두면 그 런은 **영원히 파티
      기본값만** 따르고, 사용자가 묶음 분배를 바꿔도 조용히 반영되지 않는다.
      ═══════════════════════════════════════════════════════════════════════════
    ★ `party_id` 는 **그대로 함께** 넣는다. 정산 사슬과 RLS 가 그것을 경유하므로 묶음으로
      갈음할 수 없다(마이그레이션 머리말 5번).
    ★ 자리가 보스 조회보다 **앞**이다 — 묶음이 없으면 만들어야 하고, 그 묶음 id 로
      보스·캐릭터를 읽어야 두 값이 같은 묶음에서 온 것이 보장된다.
  */
  const runBundleId =
    input.bundleId === undefined || input.bundleId === null
      ? await ensurePartyBundleId(db, input.partyId)
      : await requireLiveBundle(db, input.partyId, input.bundleId);

  /*
    ── 참여자 층 — **가는 사람들의 배율 합산** (2026-10-21 저녁) ─────────────────
    우선순위는 `resolveBossDuration` 하나가 소유한다(묶음 > 참여자 배율 합산 추정 > 폴백 —
    `boss-duration-estimate` 머리말 4절). 여기서 정하는 것은 "참여자는 **누구이고 어느
    캐릭터**인가" 하나이며, 답은 아래 참가 기록과 **같다**(`buildRunDurationParticipants`):
      · 가는 사람 = `participantPersonIds`(참가 기록이 그대로 만들어지는 목록);
      · 본인 = 요청의 `characterId`(위에서 소유·추적 확인) — 화면도 자기가 보내는 그
        캐릭터의 값으로 미리보기를 그린다;
      · 나머지 = 묶음 → 파티 → 본캐(`runCharacterOf`), 게스트 = 캐릭터 없음(미보정).
    ★ 그래서 구성원·묶음 캐릭터·본캐 조회를 **겹침 검사 앞으로** 올렸다. 아래 참가 기록이
      같은 값을 다시 쓴다(두 번 읽지 않는다 — 두 번 읽으면 그 사이에 바뀐 값으로 갈라진다).
    ★ 예전(같은 날 첫 판)에는 "잡는 사람 한 명의 캐릭터 값"만 봤다. 지금은 가는 사람 전원의
      배율을 더한다(발주: *"60% 2인이면 120%"*). 묶음 값은 이미 그 파티의 시간이라 그대로다.
    ⚠️ **이미 잡힌 런은 건드리지 않는다.** 이 계산은 INSERT 할 새 런의 분만 정한다.
  */
  const members = await fetchPartyMembers(userId, input.partyId);
  // 이 아래와 실행(`commitPartyRuns`)은 참여자 · 인원을 `request` 에서만 읽는다.
  const request = withPlanParticipants(input, members);
  const entryPartySize = Math.min(Math.trunc(request.entryPartySize), 24);
  const [savedDurations, bundleCharacterByParticipant, mainCharacterByUser] =
    await Promise.all([
      loadBundleBossDurations(db, runBundleId),
      loadBundleCharacters(db, runBundleId),
      /*
        ★ **세 번째 자리**(2026-10-16). 묶음도 파티도 안 정한 사람은 본캐로 간다 —
          목록 화면이 이미 그렇게 그리고 있고(`memberBriefsOf`), 빈칸으로 두면 그 사람의
          클리어가 이 일정에 영영 붙지 않는다(`loadMainCharacterIds` 머리말).
        ★ 게스트는 묻지 않는다. `characters` 행도 넥슨 계정도 없고, 캐릭터가 비어 있는 것이
          **정상 상태**다(실측 2026-10-16 — 캐릭터 없는 going 156건 중 138건이 그쪽).
      */
      loadMainCharacterIds(db, mainLookupUserIds(members)),
    ]);
  const durationParticipants = await buildRunDurationParticipants(db, {
    members,
    bundleCharacterByParticipant,
    mainCharacterByUser,
    participantPersonIds: request.participantPersonIds,
    myPersonId: userId,
    myCharacterId: characterId,
  });
  const bundleFallback = clampRunDuration(
    input.durationMinutes,
    DEFAULT_RUN_MINUTES,
  );
  const durations = requestedPairs.map(
    ([bossId, requested]) =>
      resolveBossDuration({
        bossDifficultyId: bossId,
        // 묶음 층 = 그 창에서 방금 고친 값 ?? 묶음에 저장된 값(화면 `bundleLayerMinutes` 와 같다).
        bundleMinutes: requested ?? savedDurations.get(bossId) ?? null,
        participants: durationParticipants,
        fallbackMinutes: bundleFallback,
      }).minutes,
  );

  /*
    ── 이미 잡혀 있는 시간대인가 (`findRunConflict` 머리말) ─────────────────────
    ★ **묶음 전체의 구간**으로 본다. 아래 배치가 i 번째 보스를 `시작 + (앞 보스들의 합)`
      에 놓으므로 실제로 점유하는 것은 `[시작, 시작 + 전체 합)` 이고, 첫 보스만
      비교하면 뒤따르는 보스들이 남의 런 위에 조용히 얹힌다.
    ⚠️ **`보스 수 × 한 값` 이 아니다**(2026-10-11). 40·20·30 세 보스를 21:00 에 걸면
       구간은 `21:00 ~ 22:30` 이고, 예전 식(`3 × 20`)으로는 `~22:00` 이라 마지막 보스의
       절반이 검사에서 빠졌다.
    ★ 400 이 아니라 **409** 다 — 요청 형식이 아니라 파티의 **현재 상태** 때문에
      거부되며, 그 런을 옮기거나 지우면 같은 요청이 그대로 성공한다.
    ★ 문구는 **사람이 고칠 수 있는 말**이어야 한다. "겹칩니다"만으로는 무엇과
      겹치는지 몰라 할 수 있는 일이 없으므로, 이미 잡혀 있는 **보스와 시각**을 적는다.
  */
  const totalMinutes = durations.reduce((sum, minutes) => sum + minutes, 0);
  const span = new Date(input.scheduledAt.getTime() + totalMinutes * 60_000);
  const conflict = await findRunConflict(
    db,
    input.partyId,
    input.scheduledAt,
    span,
  );
  if (conflict !== null) {
    const label =
      getBossEntryMap([conflict.bossDifficultyId]).get(
        conflict.bossDifficultyId,
      )?.shortName ?? "다른 보스";
    throw new ApiError(
      "bad_request",
      `이 파티는 그 시간대에 이미 일정이 있습니다. ${formatKst(conflict.at, "M/d HH:mm")} ${label} — 다른 시각으로 잡거나 그 일정을 먼저 옮겨 주세요.`,
      409,
    );
  }

  return {
    db,
    userId,
    input: request,
    myParticipantId,
    characterId,
    requestedPairs,
    bossIds,
    bosses,
    entryPartySize,
    runBundleId,
    members,
    bundleCharacterByParticipant,
    mainCharacterByUser,
    durations,
    bundleFallback,
    totalMinutes,
    startsAt: input.scheduledAt,
    endsAt: span,
  };
}

/**
 * 계획을 **쓴다** — 소요 시간 저장 → 런 · 참가 기록 INSERT → 응답 조립. 판정은 끝나 있다
 * (`PartyRunsPlan` 머리말). 보스마다 따로 INSERT 하므로 중간에 실패하면 앞 보스들이 남는다.
 */
export async function commitPartyRuns(
  plan: PartyRunsPlan,
): Promise<readonly ScheduledRun[]> {
  const {
    db,
    userId,
    input,
    myParticipantId,
    characterId,
    requestedPairs,
    bossIds,
    bosses,
    entryPartySize,
    runBundleId,
    members,
    bundleCharacterByParticipant,
    mainCharacterByUser,
    durations,
    bundleFallback,
  } = plan;

  /*
    ── 고친 값은 **파티에도 남는다** ─────────────────────────────────────────────
    발주 지시: *"한번 수정되면 저장되어 항상 이용되도록."* 이 일정에만 남으면 다음 주에
    같은 파티를 잡을 때 또 고쳐야 한다.

    ★ 자리가 **겹침 검사 뒤**다. 409 로 거절될 요청이 파티의 값을 바꿔 두면, 사용자는
      등록이 실패했다고 들었는데 파티 설정만 조용히 바뀐 상태가 된다.
    ★ **소요 시간만** 쓴다(`savePartyBossDurations`). 보스 목록과 순서는 `/parties` 가
      소유하며, 여기서 건드리면 체크하지 않은 보스가 사라진다.
    ★ 명시하지 않은 보스(`null`)는 **쓰지 않는다.** "지정 안 함"을 저장하면 전에 정해 둔
      값을 모른다는 값으로 덮는 셈이고, 그건 §1.3 D4 가 금지하는 바로 그 동작이다.
  */
  const explicitDurations = requestedPairs.flatMap(([bossId, requested]) =>
    requested === null ? [] : [[bossId, requested] as const],
  );
  /*
    ⚠️ **고른 묶음에 쓴다**(2026-10-16). 예전에는 파티를 받아 "번호가 가장 작은 묶음" 에
       썼고, 묶음이 여럿이 된 지금 그것은 **엉뚱한 조합의 시간을 고치는 일**이다.
  */
  await saveBundleBossDurations(db, runBundleId, explicitDurations);

  // 참가 의사는 **사람 id** 로 들어오므로 그 파티의 `party_participants.id` 로 옮긴다.
  // 구성원은 위 참여자 층에서 이미 읽었다 — 같은 목록을 쓴다.
  const participantIdByPerson = new Map(
    members.map((member) => [member.personId, member.participantId]),
  );
  /*
    ★ **그 사람이 이 묶음에 데려가는 캐릭터.** 아래 참가 기록의 기본값이며, 2026-10-16
      결함(`run_signups.character_id` 가 null 로 남아 클리어가 일정에 안 붙던 것)의
      수정 지점이다.
    ★ 순서는 **묶음(`party_bundle_characters`) → 파티(`party_participants.character_id`)
      → 본캐**(`runCharacterOf` — 소요 시간 참여자 층과 같은 함수다). 묶음 쪽에 행이
      없는 것은 "이 묶음에서는 따로 정하지 않았다"이므로 파티 기본값으로 떨어지는 것이
      옳다 — 그래서 빈 행을 만들지 않는 것이 DB 함수의 규약이다
      (`set_party_bundle_character` 는 null 을 받으면 행을 지운다).
  */
  const partyCharacterByParticipant = new Map(
    members.map((member) => [
      member.participantId,
      // 순서: 묶음 → 파티 → 본캐. 이 순서가 틀리면 클리어가 다시 안 붙는다.
      runCharacterOf(member, bundleCharacterByParticipant, mainCharacterByUser),
    ]),
  );

  const capacity = Math.min(Math.max(members.length, entryPartySize, 1), 24);

  /*
   * 참가 의사를 펼친다.
   *
   * ★ ═══════════════════════════════════════════════════════════════════════
   *   **참가 기록에는 그 사람이 파티에 데려가는 캐릭터를 복사한다** (2026-10-16 결함)
   *   ═══════════════════════════════════════════════════════════════════════
   *   예전 규칙은 *"캐릭터가 채워지는 것은 등록자 본인 행뿐"* 이었다. 근거는 "남이 어느
   *   캐릭터로 갈지 우리가 알 방법이 없다" 였는데, **그 전제가 틀렸다** — 파티는
   *   구성원마다 `party_participants.character_id` 를 들고 있고, 그것이 바로 "이 파티에서
   *   이 사람은 이 캐릭터로 간다"는 그 사람 본인이 저장한 값이다. 지어내는 것이 아니다.
   *
   *   빈 채로 두면 **클리어가 그 일정에 영영 붙지 않는다.** 넥슨 동기화의 연결 조건
   *   (`sync-scheduler.loadRunLinks`)과 수동 체크(`income-repo.setRunClear`)는 둘 다
   *   `run_signups.character_id` **그 컬럼만** 읽기 때문이다. 화면은 읽을 때
   *   `coalesce(런 지정, 파티 기본값)` 으로 떨어뜨려 캐릭터를 **보여 주므로**, 사용자
   *   눈에는 다 맞게 보이는데 클리어 판정만 조용히 실패한다(발주 신고 2026-10-16 —
   *   10/15 19:00 세대카무고 블록. 넥슨 스냅샷·`boss_clears`·수익은 전부 정상이었고
   *   `run_signups.character_id` 만 null 이었다).
   *
   *   ⚠️ 기본 캐릭터가 없는 구성원은 **null 그대로** 둔다. 거짓 값을 지어내면 그 사람의
   *      12칸 상한이 엉뚱한 캐릭터에 쌓인다 — 옛 주석의 그 경고는 여기서 여전히 옳다.
   *      앱 사용자가 아닌 참가자(이름만 있는 사람)도 캐릭터 개념이 없어 당연히 null 이고,
   *      **그건 정상 상태다.**
   *   ⚠️ 등록자 본인은 이 요청에서 방금 고른 캐릭터가 **우선**이다. 파티 기본값은 "평소에
   *      데려가는 것"이고 폼에서 고른 값은 "이번에 데려가는 것"이라, 뒤집으면 부캐로 가려고
   *      고른 선택이 조용히 본캐로 덮인다.
   *
   * ★ **등록자를 강제로 넣지 않는다** (2026-08-20 발주 지시: *"파티를 만들어줄뿐이지 내가
   *   무조건 보스 파티에 들어가는건 아니야"*).
   *
   *   예전에는 `unique([userId, ...participantPersonIds])` 로 본인을 언제나 끼워 넣었다.
   *   근거가 *"캐릭터를 골라 놓고 참가자에서 빠지는 상태는 없어야 한다"* 였는데, 그 전제
   *   자체가 **파티와 보스 파티를 같은 것으로 본 오해**였다. 이 앱에서
   *     · **파티** = 단톡방에 모인 사람들 (5명)
   *     · **보스 일정** = 그중 실제로 가는 사람들 (3명)
   *   이고, 일정을 잡아 주는 사람이 그 보스에 간다는 보장은 없다. 방장이 일정만 잡아 주는
   *   것은 정상적인 쓰임이다.
   *
   *   그대로 두면 화면과 서버가 **정면으로 어긋난다** — 등록 폼에서 본인 체크를 껐는데
   *   서버가 도로 넣으면, 방에 공유되는 알림이 안 가는 사람의 이름을 부른다. 그게 발주자가
   *   지적한 바로 그 증상이다(*"그 일정이 단톡방에 공유될때 다른사람들이 들어가는게 문제"*).
   *
   *   ⚠️ 등록자가 참여하려면 **폼에서 자기를 체크하면 된다.** 그 경로가 이미 있으므로
   *      여기서 대신 판단할 이유가 없다.
   */
  const signupPersonIds = unique(input.participantPersonIds);

  const startedAtMs = input.scheduledAt.getTime();
  const createdRows: RunRow[] = [];

  /*
    ★ i 번째 보스의 시작은 **앞 보스들의 소요 시간 합**이다. `개수 × 한 값` 이 아니다 —
      40·20·30 이면 21:00 / 21:40 / 22:00 이고, 그 셋의 길이도 각자 다르게 저장된다.
  */
  let offsetMs = 0;
  for (const [index, bossDifficultyId] of bossIds.entries()) {
    const minutes = durations[index] ?? bundleFallback;
    const scheduledAt = new Date(startedAtMs + offsetMs);
    offsetMs += minutes * 60_000;

    const seed: PartyRunSeed = {
      party_id: input.partyId,
      bundle_id: runBundleId,
      boss_difficulty_id: bossDifficultyId,
      scheduled_at: scheduledAt.toISOString(),
      duration_minutes: minutes,
      status: "confirmed",
      capacity,
      entry_party_size: entryPartySize,
      created_by_participant_id: myParticipantId,
      note: input.note,
      // 고정팟이 만든 런만 싣는다 — 생략 경로는 이 컬럼이 없는 DB 에서도 동작해야 한다.
      // 규칙 id 와 회차 키는 함께 찍는다(`FixedSlotRunStamp` · DB 짝 CHECK).
      ...(input.fixedSlotId === undefined
        ? {}
        : {
            fixed_slot_id: input.fixedSlotId,
            fixed_occurrence_week_key: input.fixedOccurrenceWeekKey,
          }),
      // run_no  → 트리거가 넣는다. week_key → 생성 컬럼이라 넣으면 에러다.
    };

    const runRows = unwrap(
      // 트리거가 `run_no` 를 채운다 — 근거는 `TriggerAssigned` 주석. 좁은 캐스트 3/3.
      await db
        .from("party_runs")
        .insert(seed as PartyRunInsert)
        .select(RUN_COLUMNS),
      "일정 등록",
    );
    const run = runRows[0];
    if (run === undefined) throw ApiError.internal();
    createdRows.push(run);

    const signups = signupPersonIds.flatMap((personId) => {
      const participantId = participantIdByPerson.get(personId);
      if (participantId === undefined) return [];
      return [
        {
          run_id: run.id,
          participant_id: participantId,
          status: "going" as const,
          /*
            본인은 방금 고른 캐릭터, 나머지는 **그 사람이 이 파티에 데려가는 캐릭터**.
            둘 다 없으면 null — 거짓 값을 지어내지 않는다(위 머리말).
          */
          character_id:
            participantId === myParticipantId
              ? characterId
              : (partyCharacterByParticipant.get(participantId) ?? null),
        },
      ];
    });
    if (signups.length > 0) {
      unwrap(
        await db.from("run_signups").insert(signups).select("id"),
        "일정 참가 등록",
      );
    }
  }

  /*
    ★ 2026-09-28 — 여기 있던 **일정 등록 알림 적재가 없어졌다.** 카톡 푸시(`bot_outbox`)
      경로 자체가 삭제됐기 때문이다. 표와 DB 함수(`enqueue_run_notice()` ·
      `party_notify_channel_ids()`)는 남아 있지만 아무도 부르지 않는다(발주 결정).
      되살릴 사람은 먼저 "런너가 방을 어떻게 식별하는가"에 답해야 한다 — 그 답이 없어서
      걷어낸 것이지 기능이 필요 없어서가 아니다.

      ⚠️ 되살린다면 **적재 시점은 다시 이 자리**여야 한다(참가 등록이 끝난 뒤). `bot_outbox`
         는 문구를 얼려서 담으므로 "언제 만드느냐"가 곧 내용이고, 삽입 트리거로 걸면
         참가자가 들어오기 전에 발화해 `(모집중)` 만 담긴 알림이 나간다.
  */

  // **참가 등록 뒤에** 부른다 — `v_run_share_weights` 가 `run_signups` 를 읽으므로
  // 순서가 뒤집히면 방금 만든 런의 참가자가 한 명도 안 보인다.
  // 참가자 목록도 같은 이유로 이 시점에 읽는다.
  const [shares, participants] = await Promise.all([
    loadViewerShares(
      db,
      userId,
      createdRows.map((run) => ({
        runId: run.id,
        entryPartySize: entryPartySizeOf(run),
        crystalPriceMeso:
          bosses.get(run.boss_difficulty_id)?.crystalPriceMeso ?? null,
      })),
    ),
    loadRunParticipants(
      db,
      userId,
      createdRows.map((run) => run.id),
    ),
  ]);

  return createdRows.map((run) =>
    toScheduledRun(
      run,
      bosses.get(run.boss_difficulty_id),
      shares.get(run.id) ?? null,
      participants.get(run.id) ?? [],
    ),
  );
}

/** 묶음 하나 등록 = 계획 → (봇이면 오류 답장 확인) → 실행. 순서는 가르기 전과 같다(`PartyRunsPlan` 머리말). */
export async function createPartyRuns(
  userId: string,
  input: PartyRunsRequest & {
    /**
     * 봇 전용: **오류 답장이 이미 나갔는가**(`CommandContext.replyAbandoned`). 사전 조회가 끝난 뒤
     * 첫 쓰기 직전에 보고, 참이면 아무것도 만들지 않고 빈 배열을 돌려준다. 그 외에는 언제나 한 건 이상을
     * 돌려주므로 빈 배열이 곧 "만들지 않았다"이다.
     *
     * 사람은 오류를 보고 다시 치므로, 사전 조회가 멈춘 첫 요청이 뒤늦게 만들면 일정이 두 번 잡힌다.
     * 겹침 검사도 못 막는다 — 멈춘 요청은 재입력이 만들기 전에 낡은 답을 받았을 수 있다. 웹은 넘기지 않는다.
     */
    readonly isAbandoned?: () => boolean;
  },
): Promise<readonly ScheduledRun[]> {
  const plan = await planPartyRuns(userId, input);
  // 사전 조회가 여기서 끝난다. 이 아래가 사용자의 요청을 처음으로 쓰는 자리다(`isAbandoned` 머리말).
  if (input.isAbandoned?.() === true) return [];
  return commitPartyRuns(plan);
}

/**
 * 단건 등록 — 묶음 등록의 **보스 1개짜리 특수한 경우**다.
 *
 * 계획 화면(`features/boss-plans` 의 일정 만들기 모달)이 이 시그니처를 그대로 쓰고 있어
 * 남겨 둔다. 구현이 하나이므로 두 경로가 다르게 동작할 여지가 없다.
 */
export async function createPartyRun(
  userId: string,
  input: CreateRunInput,
): Promise<ScheduledRun> {
  const runs = await createPartyRuns(userId, {
    partyId: input.partyId,
    bossDifficultyIds: [input.bossDifficultyId],
    scheduledAt: input.scheduledAt,
    durationMinutes: input.durationMinutes,
    entryPartySize: input.entryPartySize,
    participantPersonIds: input.participantPersonIds,
    characterId: input.characterId,
    note: input.note,
  });
  const run = runs[0];
  if (run === undefined) throw ApiError.internal();
  return run;
}

/**
 * 참가 신청 · 빠지기 · 다시 참가하기.
 *
 * ★ 본인 행만 만든다/고친다. 런이 아니라 **파티**로 권한을 판정한다 — 런은 파티에 속하고, 파티
 *   구성원이 아니면 애초에 그 런이 보이지도 않아야 한다.
 * ★ **참가 행이 이미 있으면 상태만 바꾼다. 적힌 캐릭터는 덮어쓰지 않는다.** 일정 상세에서 파티원이
 *   내 캐릭터를 바꿀 수 있게 된 뒤로, 낡은 화면이 보낸 옛 캐릭터로 쓰면 **남이 고쳐 준 값이 빠지기
 *   한 번에 되돌아간다.** 보낸 값이 달라도 거절하지 않는다 — 빠지는 사람은 캐릭터를 바꾸려는 것이
 *   아니고, 거절하면 낡은 화면에서 빠지지 못한다. 캐릭터를 바꾸는 길은
 *   `changeRunParticipantCharacter` 하나다.
 * ★ **비어 있는 행은 채우되, 못 채운다고 막지 않는다.** 보낸 값은 파티 기본값으로 떨어진 표시값이라
 *   추적을 껐을 수 있다. 그때 거절하면 **그 일정에서 빠지지도 못한다.** 그대로 비워 두면 그만이다 —
 *   돌아왔을 때 상세 창의 "가는 캐릭터가 정해지지 않았다" 경고가 그대로 말한다.
 * ★ **클리어 연결을 절대 건드리지 않는다.** 참가 상태를 바꾼다고 수익이 움직이면 안 된다.
 * ⚠️ 행이 없을 때(처음 신청)만 캐릭터가 필수다(§1 — 12칸은 캐릭터당으로 센다).
 */
export async function saveRunSignup(
  userId: string,
  input: SaveRunSignupInput,
): Promise<readonly RunParticipant[]> {
  const db = getAdminDb();

  const runRows = unwrap(
    await db
      .from("party_runs")
      .select("id,party_id,cancelled_at,status")
      .eq("id", input.runId)
      .limit(1),
    "참가 신청 대상 일정 조회",
  );
  const run = runRows[0];
  // 보이지 않는 런은 존재 여부도 알리지 않는다 — 파티와 같은 규칙이다.
  if (run === undefined) throw partyNotVisible();
  if (run.cancelled_at !== null || run.status === "cancelled") {
    throw ApiError.badRequest("취소된 일정에는 참가할 수 없습니다.");
  }

  const myParticipantId = await requirePartyMembership(
    db,
    userId,
    run.party_id,
  );

  const existingRows = unwrap(
    await db
      .from("run_signups")
      .select("character_id")
      .eq("run_id", run.id)
      .eq("participant_id", myParticipantId)
      .limit(1),
    "기존 참가 행 조회",
  );
  const existing = existingRows[0];

  if (existing === undefined) {
    const characterId = await requireOwnedTrackedCharacter(
      db,
      userId,
      input.characterId,
    );
    unwrap(
      await db
        .from("run_signups")
        .insert({
          run_id: run.id,
          participant_id: myParticipantId,
          status: input.status,
          character_id: characterId,
        })
        .select("id"),
      "참가 신청 저장",
    );
  } else {
    const fill =
      existing.character_id === null
        ? await findOwnedTrackedCharacter(db, userId, input.characterId)
        : null;
    unwrap(
      await db
        .from("run_signups")
        .update({
          status: input.status,
          ...(fill === null ? {} : { character_id: fill }),
        })
        .eq("run_id", run.id)
        .eq("participant_id", myParticipantId)
        .select("id"),
      "참가 상태 저장",
    );
  }

  const participants = await loadRunParticipants(db, userId, [run.id]);
  return participants.get(run.id) ?? [];
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 캐릭터를 바꾸기 전에 **일정에 붙은 클리어를 판정하고 정리한다**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 왜 막거나 풀어야 하는가: 참가 행만 바꾸면 일정은 B 로 갔다고 말하고 클리어 · 12칸 · 수익은
 * A 에 남는다. 그 상태에서 다시 체크하면 `setRunClear` 가 B 로 새 클리어를 만들어 **같은 판이
 * 두 캐릭터에 기록된다.**
 *
 * 판정은 `lib/run-clear-relation.ts` 하나다(왜 `cleared_at` 만으로 안 되는지도 거기 있다):
 *   · 남의 줄 — **어떤 행이든 막는다. 남의 행은 어떤 경우에도 쓰지 않는다**(발주 2026-11-02). 켜진
 *     행은 수익이 걸려 있고, 꺼진 행은 그 사람이 해제해 둔 기록이다.
 *   · 내 줄, 꺼진 행 — 금액이 없으니 연결만 풀어 원래 캐릭터에 남긴다. 남겨 두면 다음 동기화가
 *     되살리는 순간 이 일정에 옛 캐릭터 클리어가 다시 나타난다. 결과 건수에 넣지 않는다.
 *   · 내 줄, 이 일정의 클리어 — 막는다. 귀속을 고치는 길은 수익 화면의
 *     `updateClearCharacter` 이고 그쪽은 참가 행도 함께 맞춘다.
 *   · 내 줄, 일정 날짜보다 먼저 관측 — **연결만 푼다.** 클리어는 원래 캐릭터의 기록으로 남고
 *     12칸도 그대로다. 금액은 트리거가 다시 찍는다(`clearReleasePatch`).
 *
 * ★ **전부 판정한 뒤에** 쓴다. 묶음의 둘째 보스에서 막힐 요청이 첫째 보스의 연결을 풀어 두면
 *   안 된다.
 * ★ 풀기가 참가 행 쓰기보다 **먼저**다. 트랜잭션이 없어 둘 사이에서 실패할 수 있는데, 이
 *   순서면 다음 동기화가 옛 캐릭터의 참가 행을 보고(같은 날 이후면) 다시 붙이고, 사용자는 같은
 *   요청을 다시 보낼 수 있다. 반대 순서면 참가 행은 B 인데 클리어는 A 에 붙은 채로 남고, 같은
 *   요청을 다시 보내도 "바뀐 것이 없다" 로 지나가 영영 풀리지 않는다.
 * ⚠️ **다른 사람의 분배는 움직이지 않는다.** 그 일정의 `going` 인원이 그대로라 다른 사람의
 *    클리어를 다시 계산할 이유가 없다.
 *
 * @returns 푼 **켜진** 클리어 수.
 */
async function settleAttachedClears(
  db: AdminDb,
  input: {
    readonly ownerUserId: string;
    readonly isSelf: boolean;
    /** 막을 때 문구에 적는 이름. 내 줄이면 쓰지 않는다. */
    readonly ownerName: string;
    readonly scheduledAtByRun: ReadonlyMap<string, string | null>;
  },
): Promise<number> {
  const runIds = [...input.scheduledAtByRun.keys()];
  if (runIds.length === 0) return 0;

  const clears = unwrap(
    await db
      .from("boss_clears")
      .select(
        "id,run_id,character_id,boss_difficulty_id,source,cleared_at,created_at,effective_cleared,manual_cleared,party_size,party_size_manual,week_key",
      )
      .eq("user_id", input.ownerUserId)
      .in("run_id", runIds),
    "일정에 붙은 클리어 조회",
  );

  const scheduledAtOf = (clear: { readonly run_id: string | null }) =>
    input.scheduledAtByRun.get(clear.run_id ?? "") ?? null;
  const relations = clears.map((clear) =>
    classifyRunClear(clear, scheduledAtOf(clear)),
  );

  const blocking = relations.filter((r) =>
    shouldBlockCharacterChange(r, input.isSelf),
  );
  if (blocking.length > 0) {
    throw new ApiError(
      "bad_request",
      input.isSelf
        ? "이 일정의 클리어가 기록돼 있어 캐릭터를 바꿀 수 없습니다. 클리어한 캐릭터가 틀렸다면 기간별 수익에서 그 기록의 캐릭터를 고쳐 주세요 — 일정도 함께 바뀝니다."
        : blocking.every((r) => r === "off")
          ? "해제된 기록이 남아 있어 본인만 바꿀 수 있습니다."
          : `${input.ownerName}님의 클리어가 이 일정에 붙어 있어 바꿀 수 없습니다. 수익이 걸린 기록이라 본인만 정리할 수 있습니다.`,
      409,
    );
  }
  /*
    ★ 여기를 지난 남의 줄은 붙은 행이 **하나도 없다**(위가 전부 막았다). 그래도 못박아 둔다 —
      아래는 쓰기이고, 남의 행을 쓰지 않는다는 것이 이 함수의 약속이다.
  */
  if (!input.isSelf) return 0;

  /*
    ★ 사람이 고치지 않은 인원은 **계획 인원**으로 돌아간다(`clearReleasePatch` 머리말). 캐릭터별로
      계획이 다르므로 캐릭터마다 읽는다. 고른 규칙은 동기화와 같은 함수다(`pickPlanForClear`).
  */
  const planSizeByClear = new Map<string, number>();
  const bossesByCharacter = new Map<string, string[]>();
  for (const clear of clears) {
    if (clear.party_size_manual || clear.character_id === null) continue;
    const list = bossesByCharacter.get(clear.character_id) ?? [];
    list.push(clear.boss_difficulty_id);
    bossesByCharacter.set(clear.character_id, list);
  }
  const sizesByCharacter = new Map(
    await Promise.all(
      [...bossesByCharacter].map(
        async ([characterId, bossIds]) =>
          [
            characterId,
            await loadPlanPartySizes(db, characterId, bossIds),
          ] as const,
      ),
    ),
  );
  for (const clear of clears) {
    if (clear.character_id === null) continue;
    const size = sizesByCharacter
      .get(clear.character_id)
      ?.get(clear.boss_difficulty_id);
    if (size !== undefined) planSizeByClear.set(clear.id, size);
  }

  // 행마다 본문이 다르다(인원 · `cleared_at`). 한 묶음에 많아야 몇 건이다.
  for (const clear of clears) {
    unwrap(
      await db
        .from("boss_clears")
        .update(
          clearReleasePatch(
            clear,
            scheduledAtOf(clear),
            planSizeByClear.get(clear.id) ?? 1,
          ),
        )
        .eq("id", clear.id)
        .eq("user_id", input.ownerUserId)
        .select("id"),
      "클리어의 일정 연결 풀기",
    );
  }
  return relations.filter((r) => r !== "off").length;
}

/**
 * 쓰기·후보 조회 공통 — **요청자가 그 일정의 파티 구성원인가**를 먼저 판정하고 런을 돌려준다.
 *
 * ★ 런 존재 · 파티 일치 · 권한의 **거절이 같은 답**이다. 예전에는 `[내 런, 남의 런]` 이 400,
 *   `[내 런, 없는 uuid]` 가 404 로 갈려서 uuid 를 넣어 보면 남의 런이 있는지 알 수 있었다.
 * ★ 취소된 일정은 후보 조회도 쓰기도 거절한다 — 갈 일이 없는 일정의 캐릭터를 정할 이유가 없다.
 */
async function loadRunsForCharacterChange(
  db: AdminDb,
  requesterId: string,
  runIds: readonly string[],
): Promise<readonly RunRow[]> {
  if (runIds.length === 0) throw ApiError.badRequest("바꿀 일정이 없습니다.");

  const runs = unwrap(
    await db.from("party_runs").select(RUN_COLUMNS).in("id", [...runIds]),
    "캐릭터를 바꿀 일정 조회",
  );
  const partyIds = new Set(runs.map((run) => run.party_id));
  const partyId = runs[0]?.party_id;
  // 없는 런이 하나라도 섞이면 전체를 거절한다. 일부만 처리하고 성공이라 말하지 않는다.
  if (partyId === undefined || runs.length !== runIds.length || partyIds.size !== 1) {
    throw partyNotVisible();
  }

  await assertPartyVisible(db, requesterId, partyId);
  await requirePartyMembership(db, requesterId, partyId);

  if (runs.some((run) => run.cancelled_at !== null || run.status === "cancelled")) {
    throw ApiError.badRequest("취소된 일정의 캐릭터는 바꿀 수 없습니다.");
  }
  return runs;
}

/**
 * 고쳐도 되는 대상인가 — **그 일정의 참가자**이고 살아 있는 앱 사용자여야 한다.
 *
 * ★ 없는 사람 · 다른 파티의 사람 · 나간 사람 · 그 런에 신청이 없는 사람을 **같은 답**으로
 *   접는다. 구별해 주면 participant id 를 훑어 남의 파티 구성을 캐낼 수 있다.
 * ★ 게스트와 불참은 일부러 **뒤에서** 가른다. 그 일정의 참가자인 것이 확인된 뒤에야 말해도 새는
 *   것이 없다.
 */
async function requireRunParticipantTarget(
  db: AdminDb,
  partyId: PartyId,
  participantId: string,
  runIds: readonly string[],
): Promise<{
  readonly userId: string;
  readonly displayName: string;
  readonly characterByRun: ReadonlyMap<string, string | null>;
}> {
  const notInRun = () => ApiError.badRequest("이 일정에 참가한 사람이 아닙니다.");

  const [participants, signups] = await Promise.all([
    (async () =>
      unwrap(
        await db
          .from("party_participants")
          .select("party_id,user_id,display_name,left_at")
          .eq("id", participantId)
          .limit(1),
        "대상 참가자 조회",
      ))(),
    (async () =>
      unwrap(
        await db
          .from("run_signups")
          .select("run_id,character_id,status")
          .eq("participant_id", participantId)
          .in("run_id", [...runIds]),
        "대상 참가 기록 조회",
      ))(),
  ]);

  const participant = participants[0];
  if (
    participant === undefined ||
    participant.party_id !== partyId ||
    participant.left_at !== null
  ) {
    throw notInRun();
  }
  const characterByRun = new Map(
    signups.map((row) => [row.run_id, row.character_id]),
  );
  if (runIds.some((runId) => !characterByRun.has(runId))) throw notInRun();

  if (participant.user_id === null) {
    throw ApiError.badRequest(
      "게스트는 앱 계정이 없어 고를 캐릭터가 없습니다.",
    );
  }
  if (signups.some((row) => row.status === "declined")) {
    throw ApiError.badRequest(
      "이 일정에 불참한 사람의 캐릭터는 바꿀 수 없습니다.",
    );
  }
  return {
    userId: participant.user_id,
    displayName: participant.display_name,
    characterByRun,
  };
}

/** `RunRow` → 판정 재료. 캐릭터는 후보마다 따로 대입한다(`candidateClearLabels`). */
function toCycleTarget(run: RunRow): RunCycleTarget {
  return {
    runId: run.id,
    characterId: null,
    bossDifficultyId: run.boss_difficulty_id,
    scheduledAtIso: run.scheduled_at,
    weekKey: weekKeyOf(run),
  };
}

/**
 * 일정 상세에서 **그 참가자에게 고를 수 있는 캐릭터** — 이름 · 직업 · 레벨 · 초상화, 그리고
 * 이번 주기에 그 보스를 이미 깼다는 말 한 줄만.
 *
 * 권한은 쓰기(`changeRunParticipantCharacter`)와 같은 두 겹이다: 요청자는 그 일정의 파티
 * 구성원, 대상은 그 일정의 참가자. 파티원이 아닌 사람은 이 경로로 남의 로스터를 볼 수 없다.
 *
 * ★ 칸을 **하나씩 적어 옮긴다.** `...row` 로 넘기면 나중에 `loadRunCharacterRows` 가 칸을 더
 *   읽는 날 그 값이 남에게 그대로 나간다. 월드조차 여기서는 뺀다 — 고르는 데 필요 없다.
 */
export async function fetchRunParticipantCharacters(
  requesterId: string,
  runIds: readonly string[],
  participantId: string,
): Promise<readonly RunCharacterCandidate[]> {
  const db = getAdminDb();
  const ids = unique(runIds);
  const runs = await loadRunsForCharacterChange(db, requesterId, ids);
  const target = await requireRunParticipantTarget(
    db,
    runs[0]?.party_id ?? "",
    participantId,
    ids,
  );
  const rows = await loadRunCharacterRows(db, target.userId);
  const cycleTargets = runs.map(toCycleTarget);
  const clears = await loadCycleClears(
    db,
    target.userId,
    rows.map((row) => row.id),
    cycleTargets,
  );
  return rows.map(
    (row): RunCharacterCandidate => ({
      characterId: row.id,
      name: row.character_name,
      className: row.character_class,
      level: row.character_level,
      imageUrl: row.image_url,
      clearNote: candidateClearNote(
        candidateClearLabels(row.id, cycleTargets, clears),
      ),
    }),
  );
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 이 일정에서 **그 사람이 데려가는 캐릭터**를 바꾼다 — 나 + 같은 파티원
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주(2026-11-02, 원문 *"캐릭터 둘다"*): 일정 상세 창에서 파티원의 캐릭터도 바꿀 수 있어야
 * 한다. 셋을 **모두** 확인하고, 하나라도 어긋나면 아무것도 쓰지 않는다:
 *   ① 요청자가 그 일정의 파티 구성원인가(`loadRunsForCharacterChange`),
 *   ② 대상이 그 일정의 참가자인가(`requireRunParticipantTarget`),
 *   ③ 고른 캐릭터가 **대상 사람 소유의** 추적 캐릭터인가(`requireOwnedTrackedCharacter`).
 *      요청자 기준으로 보면 내 캐릭터를 남의 줄에 넣을 수 있고, 그 사람의 12칸과 수익이
 *      내 캐릭터로 잡힌다.
 *
 * ★ **이 일정의 `run_signups.character_id` 만 바꾼다.** 참가 상태도, 파티 관리의 캐릭터도, 묶음
 *   지정도 그대로다. 그래서 묶음 편집의 "본인만" 규칙과 충돌하지 않는다 — 근거는
 *   `BUNDLE_OTHER_CHARACTER_NOTE` 머리말. 이미 잡힌 런의 소요 시간도 얼어 있는 값이라
 *   다시 계산하지 않는다(`createPartyRuns` 참여자 층).
 * ★ 런을 **한 요청에 함께** 받는다. 런마다 요청을 나누면 셋째 보스에서 막혔을 때 앞의 둘만
 *   바뀐 채로 남는다. 묶음 전체를 판정한 뒤에 쓴다.
 * ★ 값이 이미 같은 런은 건너뛴다 — 그 런의 클리어까지 판정에 끌어들일 이유가 없다.
 */
export async function changeRunParticipantCharacter(
  requesterId: string,
  input: ChangeRunParticipantCharacterBody,
): Promise<ChangeRunParticipantCharacterResult> {
  const db = getAdminDb();
  const runIds = unique(input.runIds);
  const runs = await loadRunsForCharacterChange(db, requesterId, runIds);
  const partyId = runs[0]?.party_id ?? "";

  const target = await requireRunParticipantTarget(
    db,
    partyId,
    input.participantId,
    runIds,
  );
  const isSelf = target.userId === requesterId;
  const characterId = await requireOwnedTrackedCharacter(
    db,
    target.userId,
    input.characterId,
    isSelf
      ? undefined
      : `${target.displayName}님의 추적 캐릭터가 아니거나, 넥슨 목록에서 더 이상 보이지 않는 캐릭터입니다. 캐릭터 목록을 새로 불러와 주세요.`,
  );

  const changingRuns = runs.filter(
    (run) => target.characterByRun.get(run.id) !== characterId,
  );

  /*
    ── ★ 남의 줄에는 **이미 깬 캐릭터를 넣지 못한다** (발주 2026-11-02) ─────────────────
    같은 날 오전 솔로로 깬 C 를 앨리스가 저녁 일정의 밥 줄에 넣으면, 다음 동기화가 그 클리어를 그
    일정에 붙여(같은 날이라 날짜로 못 가른다) 밥의 18.4억이 9.2억이 된다. 지난 월요일 일정의 밥 줄을
    수요일에 깬 C 로 바꿔도 같다. 원칙은 위 `settleAttachedClears` 와 같다 — **내 일정 편집이 남의
    돈을 움직이면 안 된다.**
    ★ 내 줄은 막지 않는다. 실제로 그 캐릭터로 갔는데 등록만 틀린 경우의 정정이고, 내 돈은 내가 정한다.
    ★ 판정은 고르기 창의 `clearNote` 와 **같은 함수**(`candidateClearLabels`) · 같은 런 범위다.
      화면이 비활성으로 그린 후보와 서버가 거절하는 후보가 어긋나지 않는다. 쓰기보다 먼저다.
    ⚠️ 값이 이미 같아 바뀌는 런이 없으면 거절할 것도 없다.
  */
  if (!isSelf && changingRuns.length > 0) {
    const cycleTargets = runs.map(toCycleTarget);
    const labels = candidateClearLabels(
      characterId,
      cycleTargets,
      await loadCycleClears(db, target.userId, [characterId], cycleTargets),
    );
    if (labels.length > 0) {
      throw new ApiError(
        "bad_request",
        `${clearScopeWord(labels)} 이미 클리어한 캐릭터는 본인만 고를 수 있습니다.`,
        409,
      );
    }
  }

  const releasedClearCount = await settleAttachedClears(db, {
    ownerUserId: target.userId,
    isSelf,
    ownerName: target.displayName,
    scheduledAtByRun: new Map(
      changingRuns.map((run) => [run.id, run.scheduled_at]),
    ),
  });

  if (changingRuns.length > 0) {
    unwrap(
      await db
        .from("run_signups")
        .update({ character_id: characterId })
        .eq("participant_id", input.participantId)
        .in(
          "run_id",
          changingRuns.map((run) => run.id),
        )
        .select("id"),
      "일정 참가 캐릭터 변경",
    );
  }

  return {
    partyId,
    weekKeys: unique(runs.map(weekKeyOf)),
    releasedClearCount,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 일정 **수정 · 취소 · 삭제**
//
// 발주 지시(2026-08-18): "일정 수정 취소 삭제 하는 부분은 api 부터 먼저 만들고 있어"
// 발주자 확정 정책(원문): "클리어 붙은것은 취소, 안붙은건 삭제 가능하게 하고"
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **"이 런에 수익 기록이 붙었는가"의 유일한 정의.**
 *   ═══════════════════════════════════════════════════════════════════════════
 *   취소와 삭제를 가르는 판정이 두 곳에 복제되면 반드시 갈라진다 — 한쪽이 지우고
 *   다른 쪽이 남기는 순간 수익 이력이 조용히 끊긴다. 그래서 수정(주차 이동 제한)과
 *   제거(취소/삭제 분기)가 **같은 이 함수 하나**만 부른다.
 *
 * ── 왜 `boss_clears` 만이 아니라 `run_drops` 까지 보는가 (§0.2-1 형제 위치) ───
 * 둘 다 `run_id` 로 런에 매달린 **수익 원장**이고, 런을 지우면
 *   - `boss_clears.run_id` 는 `on delete set null` → 행은 남지만 어느 일정이었는지가
 *     사라진다(파티·입장 인원 맥락이 날아가고 `setRunClear` 의 체크 상태와도 끊긴다)
 *   - `run_drops` 는 `on delete cascade` → **행 자체가 사라진다**
 * 후자가 더 나쁘다. 지금 함께 보는 비용은 왕복 한 번이고, 빠뜨렸을 때의 비용은
 * 사용자의 수익 기록이다.
 *
 * ★ **드랍 쓰기 경로가 실제로 생겼다** (2026-08-18 — `/api/income/runs/{id}/drops`).
 *   이 주석은 원래 "드랍은 아직 만들 수 없어 항상 0건이지만 미리 본다"였다. 이제는
 *   드랍만 있고 클리어는 없는 런이 실제로 존재하며, 그런 런은 **삭제가 아니라 취소**된다.
 *   그 사실을 말해야 하는 자리 두 곳도 함께 고쳤다 — 아래 주차 이동 409 문구와
 *   삭제 확인 문구(§0.2-1). 후자는 2026-09-28 에 `scheduled-run-list.tsx` 가 `일정 계획`
 *   화면과 함께 삭제되면서 **`components/run-detail-dialog.tsx` 로 옮겨갔다.**
 *
 * ⚠️ **사용자별로 세지 않는다.** 6인 파티의 런에는 남의 클리어도 매달린다. 내가 안
 *    깼다고 지워 버리면 같이 간 사람의 이력이 사라진다.
 */
async function runHasIncomeRecords(
  db: AdminDb,
  runId: string,
): Promise<boolean> {
  const [clears, drops] = await Promise.all([
    (async () =>
      unwrap(
        await db.from("boss_clears").select("id").eq("run_id", runId).limit(1),
        "일정에 연결된 클리어 조회",
      ))(),
    (async () =>
      unwrap(
        await db.from("run_drops").select("id").eq("run_id", runId).limit(1),
        "일정에 연결된 드랍 조회",
      ))(),
  ]);
  return clears.length > 0 || drops.length > 0;
}

/**
 * 수정·취소·삭제 공통 전처리 — **런을 찾고 권한을 판정한다.**
 *
 * ── 권한 기준: 등록 경로(`createPartyRuns`)와 **같다** ──────────────────────
 * `party_runs.created_by_participant_id` 로 좁히지 않고 **그 파티의 현재 구성원이면
 * 누구나** 고치고 지울 수 있다. 근거:
 *   - 등록(`POST`)이 `requirePartyMembership` 하나만 요구한다. 만들 수 있는 사람이
 *     고칠 수 없으면, 만든 사람이 자리를 비운 파티는 시각 하나 못 옮긴다 — 이 앱의
 *     1순위 가치가 "여럿이 한 시간표를 맞추는 것"(§1.2)인데 그 조율이 한 사람에게
 *     잠긴다.
 *   - 로스터 편집(`updatePartyRoster`)·보스 편집(`setPartyBosses`)도 이미 같은
 *     기준이다. 일정만 더 좁히면 "왜 이것만 안 되냐"가 된다.
 *   - 남의 파티는 당연히 막힌다. 그게 이 함수가 하는 일이다.
 *
 * ── 없는 런과 안 보이는 런은 같은 답(404) ───────────────────────────────────
 * `assertPartyVisible` 을 **먼저** 지난다. 비공개 파티의 런에 403 을 주면 "그 런은
 * 존재한다"는 사실이 새어 나가고, uuid 를 훑어 남의 일정 존재 여부를 확인할 수 있게
 * 된다. 보이지만 구성원이 아닌 경우(공개 파티)만 403 이다.
 */
async function loadRunForEdit(
  db: AdminDb,
  userId: string,
  runId: string,
): Promise<RunRow> {
  const rows = unwrap(
    await db.from("party_runs").select(RUN_COLUMNS).eq("id", runId).limit(1),
    "일정 조회",
  );
  const row = rows[0];
  if (row === undefined) throw partyNotVisible();

  await assertPartyVisible(db, userId, row.party_id);
  await requirePartyMembership(db, userId, row.party_id);
  return row;
}

/** `week_key` 는 생성 컬럼이라 항상 채워져 있다. 방어적으로만 되계산한다. */
function weekKeyOf(row: RunRow): WeekKey {
  return (
    row.week_key ??
    getWeekKey(
      row.scheduled_at === null ? new Date() : new Date(row.scheduled_at),
    )
  );
}

/**
 * 시각 유무에 맞춘 상태 보정.
 *
 * ⚠️ DB CHECK `party_runs_confirmed_needs_time` 이 `status = 'confirmed'` 인데
 *    `scheduled_at` 이 null 인 행을 거부한다. 시각을 지우면서 상태를 그대로 두면
 *    Postgres 영문 제약 위반이 나고 `unwrap` 이 그것을 500 으로 접는다 — 사용자에게는
 *    아무 설명도 남지 않는다. 그래서 여기서 미리 맞춘다.
 *
 * `done` 은 건드리지 않는다. 이미 끝난 일정의 시각을 정정하는 것이지 되돌리는 게 아니다.
 */
function resolveRunStatus(
  current: RunStatus,
  restoring: boolean,
  scheduledAt: string | null,
): RunStatus {
  if (restoring) return scheduledAt === null ? "proposed" : "confirmed";
  if (current === "done") return current;
  if (scheduledAt === null)
    return current === "confirmed" ? "proposed" : current;
  return current === "proposed" ? "confirmed" : current;
}

/** 수정 응답 — **바뀐 뒤의 그 주차 전체**를 싣는다(다른 쓰기 API 와 같은 규약). */
export interface PartyRunEditResult {
  readonly run: ScheduledRun;
  readonly partyId: PartyId;
  /** 수정 뒤 그 런이 속한 주차. */
  readonly weekKey: WeekKey;
  /**
   * 수정 **전** 주차. 시각을 다음 주로 옮기면 두 주차의 목록이 모두 바뀐다 —
   * 화면이 어느 캐시를 무효화해야 하는지 알 수 있게 그대로 알려 준다.
   */
  readonly previousWeekKey: WeekKey;
  /** `weekKey` 주차의 갱신된 일정 전체. */
  readonly runs: readonly ScheduledRun[];
  /**
   * 소요 시간 수정이 **뒤따르는 런을 밀어낸 결과** (`RunDurationShift` 머리말).
   * `null` = 밀 일이 없었다(소요 시간을 안 고쳤거나, 뒤에 이어지는 런이 없었다).
   */
  readonly durationShift: RunDurationShift | null;
}

/** 취소/삭제 응답. `outcome` 이 **서버가 무엇을 했는지**를 말한다. */
export interface PartyRunRemovalResult {
  readonly outcome: RunRemovalOutcome;
  readonly runId: RunId;
  readonly partyId: PartyId;
  readonly weekKey: WeekKey;
  readonly runs: readonly ScheduledRun[];
}

/** 재배치 후보 한 줄. `GroupableRun` 을 구조적으로 만족해 묶음 함수에 그대로 들어간다. */
export interface ShiftCandidate {
  readonly id: string;
  readonly partyId: string;
  /**
   * ★ **끊는 축**(2026-10-16). 없으면 `groupConsecutiveRuns` 가 파티로 끊어, 같은 파티의
   *   **다른 조합**이 한 묶음으로 보인다 — 그러면 소요 시간을 늘렸을 때 전혀 상관없는
   *   조합의 런까지 밀린다. `null` 은 묶음이 지워진 과거 런이고 그때만 파티로 떨어진다.
   */
  readonly bundleId: string | null;
  readonly scheduledAt: Date;
  readonly durationMinutes: number;
  readonly bossDifficultyId: string;
}

/**
 * 재배치 판정에 필요한 **그 파티의 이웃 런들**. 구간은 호출자가 정한다.
 *
 * ⚠️ 호출자가 쓰는 폭 `[-1일, +2일]` 의 근거. `groupConsecutiveRuns` 는 **KST 날짜가
 *    바뀌면 묶음을 끊는다** — 즉 한 묶음은 하루(KST) 안에 갇히고, 기준 런의 묶음은 이 폭
 *    안에 전부 들어온다. 겹침 재검사도 같은 폭으로 충분하다: 한 행은 최대 20분이고
 *    (2026-10-11 전에 쓰인 행은 600분까지 합법이었으나 그마저 하루보다 짧다) 밀리는 폭도
 *    하루보다 작으므로, 하루 밖에서 시작한 런이 밀린 구간과 겹칠 수 없다.
 *    ⚠️ 폭의 근거는 **묶음이 KST 하루에 갇힌다**는 사실이고 행 길이 상한이 아니다 —
 *       그래서 상한이 600 → 20 으로 내려와도 이 `[-1일, +2일]` 은 그대로다.
 * ⚠️ **시각을 함께 옮기는 요청에서는 옮기기 전과 뒤 양쪽을 덮어야** 하므로 호출자가
 *    구간을 늘려 넘긴다(`planDurationShift`). 그래서 이 함수는 폭을 소유하지 않는다.
 * ⚠️ 주차(`week_key`)로 좁히지 **않는다** — 목 00:00 을 넘는 구간이 실재한다.
 */
async function loadShiftWindow(
  db: AdminDb,
  partyId: string,
  from: Date,
  to: Date,
): Promise<readonly ShiftCandidate[]> {
  const rows = unwrap(
    await db
      .from("party_runs")
      .select(
        "id,party_id,bundle_id,scheduled_at,duration_minutes,boss_difficulty_id",
      )
      .eq("party_id", partyId)
      .is("cancelled_at", null)
      .neq("status", "cancelled")
      .gte("scheduled_at", from.toISOString())
      .lte("scheduled_at", to.toISOString())
      .order("scheduled_at", { ascending: true }),
    "묶음 재배치 대상 조회",
  );

  return rows.flatMap((row) =>
    row.scheduled_at === null
      ? []
      : [
          {
            id: row.id,
            partyId: row.party_id,
            bundleId: row.bundle_id,
            scheduledAt: new Date(row.scheduled_at),
            durationMinutes: row.duration_minutes,
            bossDifficultyId: row.boss_difficulty_id,
          },
        ],
  );
}

/**
 * 그중 **클리어나 드랍이 붙은** 런. `runHasIncomeRecords` 의 여럿판이다 —
 * 런마다 두 번 물으면 묶음 하나에 왕복이 8건이 된다.
 */
async function loadRunsWithIncome(
  db: AdminDb,
  runIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (runIds.length === 0) return new Set();
  const ids = [...runIds];

  const [clears, drops] = await Promise.all([
    (async () =>
      unwrap(
        await db.from("boss_clears").select("run_id").in("run_id", ids),
        "묶음의 클리어 조회",
      ))(),
    (async () =>
      unwrap(
        await db.from("run_drops").select("run_id").in("run_id", ids),
        "묶음의 드랍 조회",
      ))(),
  ]);

  const withIncome = new Set<string>();
  for (const row of [...clears, ...drops]) {
    if (row.run_id !== null) withIncome.add(row.run_id);
  }
  return withIncome;
}

/** 겹침 문구용 한 줄. `10/11 21:00 하카` */
function describeRun(at: Date, bossDifficultyId: string): string {
  const label =
    getBossEntryMap([bossDifficultyId]).get(bossDifficultyId)?.shortName ??
    "다른 보스";
  return `${formatKst(at, "M/d HH:mm")} ${label}`;
}

/** 재배치 계획. `moves` 가 비어 있어도 **겹침 검사는 이미 통과한 상태**다. */
export interface DurationShiftPlan {
  readonly deltaMinutes: number;
  readonly moves: readonly { readonly id: string; readonly to: Date }[];
  readonly keptRunIds: readonly string[];
}

/** 쌍을 순서와 무관하게 가리키는 키. `a|b` 와 `b|a` 가 같은 쌍이다. */
function runPairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** 한 배치(시작·길이)에서 **겹치는 쌍 전부**. 키는 `runPairKey`. */
function overlappingPairs(
  entries: readonly ShiftCandidate[],
  startMs: ReadonlyMap<string, number>,
  minutesOf: ReadonlyMap<string, number>,
): ReadonlyMap<string, readonly [ShiftCandidate, ShiftCandidate]> {
  const pairs = new Map<string, readonly [ShiftCandidate, ShiftCandidate]>();
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const left = entries[i];
      const right = entries[j];
      if (left === undefined || right === undefined) continue;

      const leftStart = startMs.get(left.id) ?? left.scheduledAt.getTime();
      const rightStart = startMs.get(right.id) ?? right.scheduledAt.getTime();
      const leftEnd =
        leftStart + (minutesOf.get(left.id) ?? left.durationMinutes) * 60_000;
      const rightEnd =
        rightStart +
        (minutesOf.get(right.id) ?? right.durationMinutes) * 60_000;
      // 반열린 구간 [시작, 끝) 끼리의 교차. 딱 붙는 것(앞이 21:40 에 끝남)은 겹침이 아니다.
      if (leftEnd <= rightStart || rightEnd <= leftStart) continue;

      pairs.set(runPairKey(left.id, right.id), [left, right]);
    }
  }
  return pairs;
}

/** 순수 판정의 입력. **전부 수정 전 상태**이고, 바뀔 값만 `next*` 로 따로 받는다. */
export interface RunDurationChangeInput {
  readonly anchorRunId: string;
  /** 그 파티의 이웃 런들(기준 런 **포함**), 시각 오름차순. */
  readonly windowRuns: readonly ShiftCandidate[];
  readonly nextStart: Date;
  readonly nextMinutes: number;
  /** 창 안의 런 중 **클리어·드랍이 붙은 것**. 꼬리만이 아니라 창 전체를 담는다. */
  readonly runIdsWithIncome: ReadonlySet<string>;
}

/**
 * 판정 결과. 거절은 **문구만** 돌려준다 — `ApiError` 와 HTTP 상태는 호출하는 쪽(불순한
 * 껍데기)이 입힌다. 그래야 이 함수가 DB 도 HTTP 도 모르는 **순수 함수**로 남고, 실제 행을
 * 넣어 결과를 눈으로 확인할 수 있다.
 */
export type RunDurationChangeDecision =
  | { readonly kind: "noop" }
  | { readonly kind: "plan"; readonly plan: DurationShiftPlan }
  | { readonly kind: "rejected"; readonly message: string };

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 소요 시간 수정의 **순수 판정** — 뒤를 얼마나 밀지, 그리고 거절할지
 * ═════════════════════════════════════════════════════════════════════════════
 * (`RunDurationShift` 머리말이 '왜'를 적고, 여기가 '어떻게'다.)
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   판정은 **"겹치는가"가 아니라 "이 수정이 겹침을 새로 만들었는가"** 다 (2026-10-11 정정)
 *   ═══════════════════════════════════════════════════════════════════════════
 *   처음에는 "바뀐 런이 한쪽에 끼인 쌍이 겹치면 거절" 이었다. 그 규칙에는 **빠져나올 수
 *   없는 상태**가 있었다. 기준 런은 언제나 '바뀐 런' 이므로, **이미 겹쳐 있던** 일정의
 *   소요 시간은 **어떤 값으로도** 고칠 수 없었다 — 줄여도 막혔다. 손대지 않은 두 런의
 *   기존 겹침은 봐주면서 기준 런의 기존 겹침은 거절하는, 설명할 수 없는 비대칭이었다.
 *
 *   그래서 수정 **전** 겹침 쌍 집합과 수정 **후** 집합을 각각 구해 **새로 생긴 쌍만**
 *   거절한다. 그러면 "원래 겹쳐 있던 것은 이 수정이 만든 문제가 아니다" 는 원칙이 기준
 *   런에도 같이 적용되고, 이미 겹친 일정을 **줄여서 푸는 일**이 가능해진다.
 *
 * ★ **시각이 함께 바뀌어도 판정은 돈다** (D1 정정). 예전에는 `scheduledAt` 이 같이 오면
 *   검사 자체를 건너뛰었다. 그래서 같은 결과를 두 문법이 다르게 판정했다 —
 *     `{ durationMinutes: 70 }`                     → 409
 *     `{ scheduledAt: 21:05, durationMinutes: 70 }` → 그대로 저장(겹친 채)
 *   인자 하나를 더 보내면 사라지는 보증은 보증이 아니다. "새로 생긴 쌍만 거절"이므로
 *   검사를 넓혀도 기존 겹침을 새로 막지 않는다.
 *
 * ⚠️ **시각이 바뀌면 밀지는 않는다**(판정만 한다). 그때 사용자는 이 런을 그 묶음에서
 *    **떼어 내는** 중이고, 남은 런들을 따라 옮기면 아무도 지시하지 않은 이동이 된다.
 *
 * ── 알고 두는 경계 둘 (실측 2026-10-11) ─────────────────────────────────────
 * ⚠️ **시각만 바꾸는 요청(`{ scheduledAt }` 단독)은 여전히 이 판정을 지나지 않는다.**
 *    `updatePartyRun` 이 `durationMinutes` 가 담긴 요청에서만 부르기 때문이다. 그것은
 *    이 작업 전부터 있던 구멍이고(수정 경로에는 애초에 겹침 검사가 없었다) 일부러 남긴다:
 *    시간표에서 블록을 끌어 옮기는 동작이 갑자기 409 를 받게 되는데, 지금 화면에는 그
 *    거절을 보여 주거나 되돌릴 자리가 없다. **화면 작업과 함께** 켜야 하는 스위치다.
 * ⚠️ **기존 겹침은 "해결을 강제하지" 않는다.** 이미 겹친 쌍은 어느 방향으로 바꿔도 통과
 *    한다(줄여서 풀 수도, 더 겹치게 둘 수도 있다). 실측: A 21:00/20 과 X 21:10/20 이
 *    겹쳐 있을 때 A 를 40분으로 늘리면 **통과**한다 — 같은 쌍이라 새 쌍이 아니다.
 *    그게 의도다. 거절은 **이 수정이 만든 피해**에만 쓴다.
 *    그리고 그런 묶음에서는 간격이 음수이므로, 간격을 보존하는 밀기가 꼬리를 기준 런보다
 *    **앞으로** 끌 수 있다(A 를 5분으로 줄이면 X 가 20:55 로 간다). 간격을 다시 짜지
 *    않는 이유는, 사용자가 일부러 둔 25분 휴식 같은 간격을 말없이 고쳐 쓰게 되기 때문이다.
 */
/*
 * ★ **`export` 인 이유: 앱 안에는 호출자가 하나뿐이다**(바로 아래 `planDurationShift`).
 *   내보낸 것은 이 판정을 **실제 행으로 돌려 눈으로 확인할 수 있게** 하기 위해서다 —
 *   DB·HTTP 를 모르는 순수 함수라, 격리 Postgres 에 넣은 런을 읽어 그대로 먹일 수 있다.
 *   2026-10-11 의 D1·D2·D7 정정이 전부 이 함수의 결과로 검증됐다. 다른 호출자를 더하지
 *   말고, 앱 경로는 껍데기를 쓰라 — 거절을 409 로 바꾸는 규칙이 거기 있다.
 */
export function decideRunDurationChange(
  input: RunDurationChangeInput,
): RunDurationChangeDecision {
  const anchor = input.windowRuns.find(
    (entry) => entry.id === input.anchorRunId,
  );
  if (anchor === undefined) return { kind: "noop" };

  const deltaMinutes = input.nextMinutes - anchor.durationMinutes;
  const movedInTime =
    input.nextStart.getTime() !== anchor.scheduledAt.getTime();
  if (deltaMinutes === 0 && !movedInTime) return { kind: "noop" };

  /*
    묶음은 **수정 전 상태**로 가른다 — 그것이 지금 화면에 그려져 있는 묶음이다.
    시각이 함께 바뀌는 요청에서는 어차피 밀지 않으므로 묶음을 볼 필요도 없다.
  */
  const group = movedInTime
    ? []
    : (groupConsecutiveRuns(input.windowRuns).find((candidate) =>
        candidate.some((entry) => entry.id === anchor.id),
      ) ?? []);
  const position = group.findIndex((entry) => entry.id === anchor.id);
  const tail = position < 0 ? [] : group.slice(position + 1);

  const moves =
    deltaMinutes === 0
      ? []
      : tail
          .filter((entry) => !input.runIdsWithIncome.has(entry.id))
          .map((entry) => ({
            id: entry.id,
            to: new Date(entry.scheduledAt.getTime() + deltaMinutes * 60_000),
          }));
  const keptRunIds = tail
    .filter((entry) => input.runIdsWithIncome.has(entry.id))
    .map((entry) => entry.id);

  // ── 수정 전 배치 ────────────────────────────────────────────────────────────
  const baseStart = new Map(
    input.windowRuns.map((entry) => [entry.id, entry.scheduledAt.getTime()]),
  );
  const baseMinutes = new Map(
    input.windowRuns.map((entry) => [entry.id, entry.durationMinutes]),
  );
  const before = overlappingPairs(input.windowRuns, baseStart, baseMinutes);

  // ── 수정 후 배치 ────────────────────────────────────────────────────────────
  const nextStart = new Map(baseStart);
  const nextMinutes = new Map(baseMinutes);
  nextStart.set(anchor.id, input.nextStart.getTime());
  nextMinutes.set(anchor.id, input.nextMinutes);
  for (const move of moves) nextStart.set(move.id, move.to.getTime());
  const after = overlappingPairs(input.windowRuns, nextStart, nextMinutes);

  const created = [...after]
    .filter(([key]) => !before.has(key))
    // 문구가 요청마다 흔들리지 않게 **가장 이른 쌍**을 고른다.
    .sort(
      ([, a], [, b]) =>
        Math.min(nextStart.get(a[0].id) ?? 0, nextStart.get(a[1].id) ?? 0) -
        Math.min(nextStart.get(b[0].id) ?? 0, nextStart.get(b[1].id) ?? 0),
    );

  const firstCreated = created[0];
  if (firstCreated !== undefined) {
    const [left, right] = firstCreated[1];
    const movedIds = new Set(moves.map((move) => move.id));
    /*
      ★ **막은 상대로 "서버가 방금 민 런"이나 기준 런을 지목하지 않는다** (D7 정정).
        예전에는 `changed.has(left) ? right : left` 라서 둘 다 바뀐 쌍에서는 서버가 민 런이
        뽑혔고, 사용자에게 *"그 일정을 먼저 옮기거나 지워 주세요"* 라고 말했다 — 사용자가
        손댈 수 없는 조치다(그 런의 시각은 서버가 방금 계산한 값이다). 지목할 수 있는
        것은 **우리가 건드리지 않은 런**뿐이다.
    */
    const untouched = [left, right].filter(
      (entry) => entry.id !== anchor.id && !movedIds.has(entry.id),
    );
    const blocked = untouched[0];
    const reason =
      blocked === undefined
        ? // 묶음 안끼리 부딪혔다. 사용자가 옮길 상대가 없으므로 상대를 지목하지 않는다.
          " 그 길이로는 이 묶음을 배치할 수 없습니다. 뒤 일정을 먼저 정리해 주세요."
        : input.runIdsWithIncome.has(blocked.id)
          ? " 그 일정은 클리어·드랍이 기록돼 있어 밀 수 없습니다."
          : " 그 일정을 먼저 옮기거나 지워 주세요.";

    return {
      kind: "rejected",
      message:
        `소요 시간을 ${String(input.nextMinutes)}분으로 바꾸면 ` +
        `${withJosa(describeRun(new Date(nextStart.get(left.id) ?? 0), left.bossDifficultyId), "와/과")} ` +
        `${withJosa(describeRun(new Date(nextStart.get(right.id) ?? 0), right.bossDifficultyId), "이/가")} ` +
        `새로 겹칩니다.${reason}`,
    };
  }

  /*
    밀 것도 없고 두고 간 것도 없으면 **보고할 일이 없다**. 겹침 판정은 이미 위에서 끝났으니
    `noop` 은 "검사를 건너뛰었다"가 아니라 "뒤에 아무도 없었다"이다. 응답 필드의 뜻
    (`durationShift === null` = 밀 일이 없었다)과 같은 말로 유지한다.
  */
  if (moves.length === 0 && keptRunIds.length === 0) return { kind: "noop" };
  return { kind: "plan", plan: { deltaMinutes, moves, keptRunIds } };
}

/**
 * 위 순수 판정의 **불순한 껍데기**: 필요한 행을 읽어 넣고, 거절을 409 로 바꿔 던진다.
 *
 * 세우는 것까지만 하고 쓰기는 호출자가 한다 — 본체 UPDATE 가 성공한 뒤에 밀어야 하고,
 * 그 전에 거절할 이유(새 겹침)는 여기서 예외로 올린다.
 */
async function planDurationShift(
  db: AdminDb,
  row: RunRow,
  nextDurationMinutes: number,
  nextScheduledAt: string | null,
): Promise<DurationShiftPlan | null> {
  if (row.scheduled_at === null || nextScheduledAt === null) return null;

  const anchor = new Date(row.scheduled_at);
  const nextAnchor = new Date(nextScheduledAt);
  if (
    nextDurationMinutes === row.duration_minutes &&
    nextAnchor.getTime() === anchor.getTime()
  ) {
    return null;
  }

  /*
    창은 **옮기기 전과 옮긴 뒤 양쪽**을 덮어야 한다. 시각이 함께 바뀌면 새 자리의 이웃이
    겹침 상대가 되고, 그 이웃이 창 밖이면 새로 만든 겹침을 못 본다(한쪽만 덮던 판이 D1 의
    절반이었다). 구간이 넓어져도 거절은 늘지 않는다 — 판정이 "새로 생긴 쌍"이라 손대지
    않은 쌍은 수정 전·후 집합에 똑같이 들어 있다.
  */
  const earliest = Math.min(anchor.getTime(), nextAnchor.getTime());
  const latest = Math.max(anchor.getTime(), nextAnchor.getTime());
  const windowRuns = await loadShiftWindow(
    db,
    row.party_id,
    new Date(earliest - 24 * 60 * 60_000),
    new Date(latest + 2 * 24 * 60 * 60_000),
  );

  /*
    클리어·드랍은 **창 전체**에 대해 한 번에 읽는다. 꼬리만 읽으면 "막은 상대가 클리어라
    밀 수 없다"는 문구를 꼬리 밖 상대에게는 말할 수 없고, 무엇보다 순수 판정이 꼬리를
    계산하기 **전에** 이 집합이 필요해진다(순서가 뒤집히면 한쪽이 다른 쪽을 기다린다).
  */
  const runIdsWithIncome = await loadRunsWithIncome(
    db,
    windowRuns.map((entry) => entry.id),
  );

  const decision = decideRunDurationChange({
    anchorRunId: row.id,
    windowRuns,
    nextStart: nextAnchor,
    nextMinutes: nextDurationMinutes,
    runIdsWithIncome,
  });

  if (decision.kind === "rejected") {
    // 400 이 아니라 **409** 다 — 요청 형식이 아니라 파티의 현재 상태 때문에 거부된다.
    throw new ApiError("bad_request", decision.message, 409);
  }
  return decision.kind === "plan" ? decision.plan : null;
}

/**
 * 계획을 **실제로 적용한다.** 본체 UPDATE 가 성공한 뒤에만 부른다.
 *
 * ⚠️ 한 트랜잭션이 아니다(PostgREST 왕복은 각자 커밋된다). 중간에 실패하면 앞의 이동은
 *    남으므로 **조용히 넘기지 않고 500 으로 올린다** — 화면이 다시 읽으면 실제 상태가
 *    그대로 보이고, 사용자는 남은 런을 손으로 옮길 수 있다. 되돌리기를 흉내 내는 보상
 *    트랜잭션은 그 자체가 또 실패할 수 있어 더 나쁘다.
 */
async function applyDurationShift(
  db: AdminDb,
  plan: DurationShiftPlan,
): Promise<RunDurationShift> {
  const weekKeys = new Set<WeekKey>();
  const shiftedRunIds: string[] = [];

  for (const move of plan.moves) {
    const rows = unwrap(
      await db
        .from("party_runs")
        .update({ scheduled_at: move.to.toISOString() })
        .eq("id", move.id)
        .select("id,week_key"),
      "묶음 재배치",
    );
    const updated = rows[0];
    if (updated === undefined) throw ApiError.internal();
    shiftedRunIds.push(updated.id);
    weekKeys.add(updated.week_key ?? getWeekKey(move.to));
  }

  return {
    deltaMinutes: plan.deltaMinutes,
    shiftedRunIds,
    keptRunIds: plan.keptRunIds,
    weekKeys: [...weekKeys],
  };
}

/**
 * 일정 수정 (부분 수정).
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **`run_no` 는 여기서 절대 바뀌지 않는다** (§1.4).
 *   ═══════════════════════════════════════════════════════════════════════════
 *   트리거 `party_runs_assign_run_no` 는 `before insert` 에만 붙어 있어 UPDATE 로는
 *   재부여가 일어나지 않고, `patch` 에도 `run_no` 자리를 두지 않는다 — **담지 않는
 *   값은 바뀔 수 없다.** 시각을 다음 주로 옮겨도 번호는 그대로여야 한다. 카톡에서
 *   "2번 일정"이라 부르던 대화가 조용히 다른 일정을 가리키면 안 된다.
 *
 * ⚠️ `week_key` 는 생성 컬럼이라 **UPDATE 에 실으면 에러다.** `scheduled_at` 만 바꾸면
 *    DB 가 알아서 따라간다. 그래서 새 주차는 계산하지 않고 **갱신된 행에서 읽는다** —
 *    생성 컬럼 식을 TS 에 한 번 더 적으면 그 순간 두 구현이 생긴다.
 *
 * ⚠️ 트리거 `party_runs_ensure_party_number` 가 `update of scheduled_at` 에도 붙어
 *    있어 옮겨 간 주차의 **방×주차 파티 번호**를 확보한다. 그것은 `run_no` 와 다른
 *    번호이고(§2.3), `assign_party_number` 는 멱등하며 기존 번호를 재사용한다.
 */
export async function updatePartyRun(
  userId: string,
  input: UpdateRunInput,
): Promise<PartyRunEditResult> {
  const db = getAdminDb();
  const row = await loadRunForEdit(db, userId, input.runId);

  const wasCancelled = row.cancelled_at !== null || row.status === "cancelled";
  const restoring = input.cancelled === false;

  /*
    ★ 취소된 런은 **먼저 복구해야 고칠 수 있다.**
      취소분은 목록·대시보드·수익 집계에서 전부 걸러지므로, 그 상태로 시각을 고치면
      사용자에게는 "저장했는데 화면이 그대로"로 보인다. 성공했다고 답하면서 아무것도
      보여 주지 못하는 응답이 가장 나쁘다.
    ★ 400 이 아니라 409 다 — 요청 형식이 아니라 자원의 **현재 상태** 때문에 거부되며,
      복구하면 같은 요청이 그대로 성공한다(`http.ts` 의 다른 409 들과 같은 기조).
    ★ 복구와 다른 수정은 **한 요청에 함께** 보낼 수 있다. "복구부터 하고 다시 저장"을
      강요하면 왕복이 둘로 늘고 그 사이에 상태가 또 바뀔 수 있다.
  */
  if (wasCancelled && !restoring) {
    throw new ApiError(
      "bad_request",
      "취소된 일정입니다. 먼저 취소를 되돌린 뒤에 수정할 수 있습니다.",
      409,
    );
  }

  const patch: Database["public"]["Tables"]["party_runs"]["Update"] = {};

  let nextScheduledAt = row.scheduled_at;
  if (input.scheduledAt !== undefined) {
    if (input.scheduledAt === null) {
      nextScheduledAt = null;
    } else {
      const ms = input.scheduledAt.getTime();
      if (!Number.isFinite(ms)) {
        throw ApiError.badRequest("일정 시각을 해석할 수 없습니다.");
      }
      nextScheduledAt = new Date(ms).toISOString();
    }
    patch.scheduled_at = nextScheduledAt;
  }

  if (input.durationMinutes !== undefined) {
    const minutes = Math.trunc(input.durationMinutes);
    // DB CHECK 와 **같은 경계**다. 여기서 걸러야 사용자가 한국어 문구를 받는다 —
    // DB 까지 내려가면 Postgres 영문 제약 위반이 나고 `unwrap` 이 500 으로 접는다.
    if (
      !Number.isFinite(minutes) ||
      minutes < MIN_RUN_DURATION_MINUTES ||
      minutes > MAX_RUN_DURATION_MINUTES
    ) {
      throw ApiError.badRequest(
        `소요 시간은 ${String(MIN_RUN_DURATION_MINUTES)}분에서 ${String(MAX_RUN_DURATION_MINUTES)}분 사이여야 합니다.`,
      );
    }
    patch.duration_minutes = minutes;
  }

  if (input.entryPartySize !== undefined) {
    const size = Math.trunc(input.entryPartySize);
    if (!Number.isFinite(size) || size < 1 || size > 24) {
      throw ApiError.badRequest("파티 인원수는 1명에서 24명 사이여야 합니다.");
    }
    // `max_party` 초과는 **막지 않는다.** 소프트 상한이라 화면이 경고만 한다 (§1.3 D5).
    patch.entry_party_size = size;
  }

  if (input.note !== undefined) {
    const note = input.note === null ? null : input.note.trim();
    patch.note = note === "" ? null : note;
  }

  /*
    ── 클리어가 붙은 런은 **주차를 넘어 옮길 수 없다** (§1.3 D1) ────────────────
    수익은 클리어 주차에 귀속되고 `boss_clears.week_key` 는 체크 시점에 스냅샷된 값이라
    (`setRunClear` 가 `run.scheduled_at` 으로 찍는다), 런만 다음 주로 옮기면 일정은
    이번 주에 있는데 수익은 지난주에 남는다. 게다가 CHECK
    `boss_clears_week_key_matches_cleared_at` 때문에 원장 쪽을 따라 옮기는 것도 공짜가
    아니다. 같은 주 안의 시각 정정(21시 → 22시)은 수익 주차를 건드리지 않으므로 허용한다.
  */
  if (
    patch.scheduled_at !== undefined &&
    (await runHasIncomeRecords(db, row.id))
  ) {
    /*
      ★ 문구가 **두 원장을 모두** 말한다 (§0.2-1, 2026-08-18). 판정은 위
        `runHasIncomeRecords` 이고 그것은 `boss_clears` 와 `run_drops` 를 함께 본다.
        드랍 기록 경로가 생기기 전에는 실제로 클리어만 걸려서 문구가 "클리어" 하나만
        말해도 사실이었지만, 이제는 드랍만 있는 런도 여기서 막힌다 — 그때 "클리어 체크를
        해제하라"고만 하면 사용자가 할 수 없는 조치를 지시하는 것이 된다.
    */
    if (nextScheduledAt === null) {
      throw new ApiError(
        "bad_request",
        "클리어나 드랍이 기록된 일정은 시각을 지울 수 없습니다. 수익이 그 시각의 주차에 매여 있습니다.",
        409,
      );
    }
    if (getWeekKey(new Date(nextScheduledAt)) !== weekKeyOf(row)) {
      throw new ApiError(
        "bad_request",
        "클리어나 드랍이 기록된 일정은 다른 주차로 옮길 수 없습니다. 먼저 클리어 체크를 해제하거나 드랍 기록을 정리해 주세요.",
        409,
      );
    }
  }

  if (restoring) patch.cancelled_at = null;

  const nextStatus = resolveRunStatus(row.status, restoring, nextScheduledAt);
  if (nextStatus !== row.status) patch.status = nextStatus;

  /*
    ── 소요 시간을 고쳤으면 **뒤를 밀 계획 + 새 겹침 검사** (`RunDurationShift` 머리말) ──
    ★ 쓰기보다 **앞**이다. 새 겹침을 만든다면 이 요청은 통째로 거절돼야 하고, 본체를 먼저
      고쳐 두면 "소요 시간은 바뀌었는데 뒤 런은 안 밀린" 중간 상태가 남는다.
    ★ ⚠️ **시각이 함께 와도 부른다** (2026-10-11 정정). 예전에는 시각이 같을 때만 불렀고,
      그래서 `{ scheduledAt, durationMinutes }` 를 **한 요청에** 보내면 겹침 검사가 통째로
      사라졌다 — 같은 결과를 두 문법이 다르게 판정했다. 밀기를 할지 말지는
      `planDurationShift` 가 시각 변화를 보고 스스로 정한다(검사는 언제나, 밀기는 시각이
      그대로일 때만). 시점 비교도 그 안에서 한다 — DB 문자열(`...+00:00`)과
      `toISOString()`(`...Z`)은 같은 시점에도 글자가 다르므로 문자열 비교는 틀린다.
  */
  const shiftPlan =
    patch.duration_minutes === undefined
      ? null
      : await planDurationShift(
          db,
          row,
          patch.duration_minutes,
          nextScheduledAt,
        );

  /*
    바꿀 것이 하나도 없으면 UPDATE 를 보내지 않는다. `set_updated_at` 과
    `party_runs_ensure_party_number` 가 헛돌 이유가 없다. 응답은 그대로 만들어 준다 —
    "아무것도 안 바뀜"은 실패가 아니다.
  */
  let finalRow = row;
  if (Object.keys(patch).length > 0) {
    const updatedRows = unwrap(
      await db
        .from("party_runs")
        .update(patch)
        .eq("id", row.id)
        .select(RUN_COLUMNS),
      "일정 수정",
    );
    const updatedRow = updatedRows[0];
    if (updatedRow === undefined) throw ApiError.internal();
    finalRow = updatedRow;
  }

  /*
    ★ 뒤 런을 미는 것은 **본체 수정이 성공한 뒤**다. 순서를 뒤집으면 본체가 실패했을 때
      뒤 런만 밀려 있는, 아무도 지시하지 않은 상태가 남는다.
    ★ 고친 소요 시간은 **그 묶음에도 저장한다**(발주 지시: *"한번 수정되면 저장되어 항상
      이용되도록"*). 그래야 다음에 같은 묶음으로 잡을 때 같은 값으로 깔린다.
      그 보스가 묶음의 보스 목록에 없으면 DB 가 조용히 무시한다 — 목록을 늘리지 않는다.
      ⚠️ **파티가 아니라 묶음이다**(2026-10-16). 파티로 찾으면 번호가 가장 작은 묶음에
         써서, 익스+흉성 일정의 시간을 고쳤는데 카칼+노벨 묶음의 값이 바뀐다.
         묶음을 모르는 과거 런(`bundle_id is null`)은 되저장을 **건너뛴다** — 어느 조합의
         값인지 모르는 채로 아무 묶음에 쓰는 것보다 안 쓰는 쪽이 옳다.
  */
  const durationShift =
    shiftPlan === null ? null : await applyDurationShift(db, shiftPlan);
  if (patch.duration_minutes !== undefined && finalRow.bundle_id !== null) {
    await saveBundleBossDurations(db, finalRow.bundle_id, [
      [finalRow.boss_difficulty_id, patch.duration_minutes],
    ]);
  }

  const weekKey = weekKeyOf(finalRow);
  const runs = await fetchPartyRuns(userId, finalRow.party_id, weekKey);
  const run = runs.find((candidate) => candidate.runId === finalRow.id);
  // 방금 살려 낸/고친 런이 그 주차 목록에 없다면 우리 필터와 DB 가 어긋난 것이다.
  if (run === undefined) throw ApiError.internal();

  return {
    run,
    partyId: finalRow.party_id,
    weekKey,
    previousWeekKey: weekKeyOf(row),
    runs,
    durationShift,
  };
}

/**
 * 일정 **취소 또는 삭제** — 어느 쪽인지는 **서버가 판정한다.**
 *
 * 발주자 확정 정책: *"클리어 붙은것은 취소, 안붙은건 삭제 가능하게 하고"*
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   클라이언트는 어느 쪽인지 **몰라도 된다.**
 *   ═══════════════════════════════════════════════════════════════════════════
 *   "클리어 붙었나요?" 를 먼저 묻고 다시 부르는 왕복을 만들지 않는다. 그 사이에 같이
 *   간 사람이 클리어를 체크하면 판정이 뒤집히고, 클라이언트는 이미 틀린 답을 들고
 *   있다. 한 번의 요청 안에서 판정과 실행이 같이 일어나야 그 창이 없다.
 *
 * ★ 취소는 `cancelled_at` **컬럼 하나**로 표현한다(마이그레이션 불필요 — 컬럼은
 *   `20260817090300_scheduling.sql` 에 이미 있다). `status = 'cancelled'` 도 함께
 *   찍는다 — 기존 조회들이 두 조건을 **둘 다** 보고 거르기 때문이다.
 *
 * ★ **이미 취소된 런에 다시 요청해도 성공이다**(멱등). 다만 클리어가 없다면 그때는
 *   삭제된다 — 취소된 채 남은 런을 목록에서 완전히 치우는 유일한 경로다.
 */
/**
 * 한 런을 **취소하거나 삭제한다**. 어느 쪽인지는 수익 기록의 유무가 정한다.
 *
 * ★ 이 판정이 한 곳에만 있어야 한다. 낱개 삭제와 묶음 삭제가 서로 다른 규칙을 가지면,
 *   "하나씩 지울 때는 남던 기록이 한 번에 지울 때는 사라지는" 사고가 난다.
 */
async function applyRunRemoval(
  db: AdminDb,
  row: {
    readonly id: RunId;
    readonly cancelled_at: string | null;
    readonly status: string;
  },
): Promise<RunRemovalOutcome> {
  const alreadyCancelled =
    row.cancelled_at !== null || row.status === "cancelled";
  const hasIncome = await runHasIncomeRecords(db, row.id);

  if (hasIncome) {
    /*
      ★ **지우지 않는다.** `boss_clears.run_id` 는 `on delete set null` 이라 행은 남지만
        어느 일정이었는지가 사라지고, `run_drops` 는 `on delete cascade` 라 통째로
        사라진다. 수익 이력이 끊기는 쪽을 사용자가 되돌릴 방법은 없다.
    */
    if (!alreadyCancelled) {
      unwrap(
        await db
          .from("party_runs")
          .update({
            cancelled_at: new Date().toISOString(),
            status: "cancelled",
          })
          .eq("id", row.id)
          .select("id"),
        "일정 취소",
      );
    }
    return "cancelled";
  }

  unwrap(
    await db.from("party_runs").delete().eq("id", row.id).select("id"),
    "일정 삭제",
  );
  return "deleted";
}

export async function removePartyRun(
  userId: string,
  runId: RunId,
): Promise<PartyRunRemovalResult> {
  const db = getAdminDb();
  const row = await loadRunForEdit(db, userId, runId);
  const weekKey = weekKeyOf(row);
  const outcome = await applyRunRemoval(db, row);

  /*
    §1.4 — **번호는 재배열하지 않는다.** 삭제해도 남은 런의 `run_no` 는 그대로이고,
    다음 등록은 `max(run_no) + 1` 을 받는다(트리거가 지워진 번호까지 포함한 max 를
    본다). 빠진 번호는 목록에 구멍으로 남을 뿐이다.
  */
  const runs = await fetchPartyRuns(userId, row.party_id, weekKey);
  return {
    outcome,
    runId: row.id,
    partyId: row.party_id,
    weekKey,
    runs,
  };
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * 묶음 삭제 — 연속한 일정을 **한 번에**
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * 발주자(2026-08-20): *"이거 한번에 삭제하는것좀 만들어줘"* — 한 번에 5개씩 등록되는
 * 연속 일정을 낱개로 다섯 번 지우게 두면, 확인 패널도 다섯 번 열어야 한다.
 *
 * ★ 판정은 낱개와 **같은 함수**(`applyRunRemoval`)가 한다. 그래서 묶음이라고 해서 수익
 *   기록이 붙은 일정이 삭제되는 일은 없다 — 그런 것은 여기서도 취소로 남는다.
 * ★ 결과를 **뭉뚱그리지 않는다.** 삭제된 수와 취소된 수를 따로 세어 돌려준다. "5건
 *   처리했습니다" 라고만 하면 사용자는 자기 수익 기록이 어떻게 됐는지 알 수 없다.
 * ★ 순차로 돈다. 다섯 건 남짓이라 병렬로 얻을 것이 없고, 순차가 실패 지점을 분명하게
 *   남긴다(앞의 것은 처리됐고 뒤는 그대로다).
 * ⚠️ 주차가 섞일 수 있다. 묶음은 **연속한 시각**으로 끊기지 목요일 초기화로 끊기지
 *    않으므로, 수요일 23:40 ~ 목요일 00:20 묶음은 두 주차에 걸친다. 그래서 건드린 주차를
 *    전부 돌려주고 화면이 그 전부를 무효화한다.
 */
export interface PartyRunBulkRemovalResult {
  readonly deletedCount: number;
  readonly cancelledCount: number;
  readonly partyId: PartyId;
  readonly weekKeys: readonly WeekKey[];
}

/** 한 번에 지울 수 있는 최대 건수. 한 묶음이 이보다 길 이유가 없다. */
export const MAX_BULK_RUN_REMOVAL = 30;

export async function removePartyRuns(
  userId: string,
  runIds: readonly RunId[],
): Promise<PartyRunBulkRemovalResult> {
  if (runIds.length === 0) {
    throw new ApiError("bad_request", "지울 일정이 없습니다.", 400);
  }
  if (runIds.length > MAX_BULK_RUN_REMOVAL) {
    throw new ApiError(
      "bad_request",
      `한 번에 ${String(MAX_BULK_RUN_REMOVAL)}건까지만 지울 수 있습니다.`,
      400,
    );
  }

  const db = getAdminDb();
  const weekKeys = new Set<WeekKey>();
  let partyId: PartyId | null = null;
  let deletedCount = 0;
  let cancelledCount = 0;

  for (const runId of runIds) {
    /*
      권한 검사도 낱개와 같은 자리다(`loadRunForEdit` 가 세션 사용자로 조회한다).
      남의 파티 일정이 섞여 들어오면 그 지점에서 그대로 거절된다.
    */
    const row = await loadRunForEdit(db, userId, runId);
    if (partyId !== null && row.party_id !== partyId) {
      throw new ApiError(
        "bad_request",
        "한 번에 지우는 일정은 같은 파티여야 합니다.",
        400,
      );
    }
    partyId = row.party_id;
    weekKeys.add(weekKeyOf(row));

    const outcome = await applyRunRemoval(db, row);
    if (outcome === "deleted") deletedCount += 1;
    else cancelledCount += 1;
  }

  if (partyId === null) throw ApiError.internal();
  return {
    deletedCount,
    cancelledCount,
    partyId,
    weekKeys: [...weekKeys],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 분배 배율 (share) — **계산은 전부 DB 가 한다**
//
// 발주 지시(2026-08-19): "파티 설정할때 분배 배율 설정하는 칸도 있어야함.
//   단순히 2인이면 1:1 이 아니라 스펙에 차이나는 사람끼리 1:2 분배 하는경우도있음"
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **비율을 왜 파티가 아니라 런(일정)에 다는가**
 *   ═══════════════════════════════════════════════════════════════════════════
 *   결정석 pot 은 "그 보스에 **실제로 같이 들어간 사람들**"이 나눈다. 6인 파티에서
 *   4명만 간 런이면 그 4명 사이에서 합이 100% 여야 하므로, 파티 단위 비율로는 애초에
 *   표현할 수 없다. 그래서 스키마도 `run_signups.share_bp` 다
 *   (마이그레이션 `20260817091000_payout_shares_and_drops.sql` 10-2 주석).
 *
 * ★ **여기서 나눗셈을 하지 않는다.** 가중치 → 만분율 환산도, pot → 개인 수령액도
 *   전부 `public.distribute_meso()`(최대잉여법) 한 구현이 한다. 웹·카톡 봇·주간 집계
 *   뷰가 같은 답을 내야 하고, 화면이 1/n 을 다시 적었다가 실제 약정과 다른 금액을 말한
 *   사고가 이미 두 번 있었다.
 */
const RUN_SHARE_BP_TOTAL = 10_000;

/** `PUT .../shares` 가 받는 한 줄. `weight` 는 화면이 100 을 곱해 정수로 만든 값이다. */
export interface RunShareWeightSeed {
  readonly participantId: string;
  readonly weight: number;
}

/** 분배 화면 한 벌을 만든다. 읽기 경로(GET)와 쓰기 응답이 **같은 함수**를 쓴다. */
async function buildRunSharesPayload(
  db: AdminDb,
  userId: string,
  row: RunRow,
): Promise<RunSharesPayload> {
  const entryPartySize = entryPartySizeOf(row);

  /*
    pot = 게임이 파티 전체에 준 총액 = party_size × floor(솔로가 / party_size).
    곱하기 전의 floor 를 생략하면 나누어떨어지지 않는 보스에서 최대 n-1 메소가
    **없던 돈으로 늘어난다**(하드 스우 51,500,000 → pot 51,499,998).
    가격 미확인은 `null` 이며 0 이 아니다 (§1.3 D4).
  */
  const boss = getBossEntryMap([row.boss_difficulty_id]).get(
    row.boss_difficulty_id,
  );
  const perEntrant = crystalShareMeso(
    boss?.crystalPriceMeso ?? null,
    entryPartySize,
  );
  const potMeso = perEntrant === null ? null : perEntrant * entryPartySize;

  const [participants, signupRows, runRows, weightRows] = await Promise.all([
    (async () =>
      (await loadRunParticipants(db, userId, [row.id])).get(row.id) ?? [])(),
    (async () =>
      unwrap(
        await db
          .from("run_signups")
          .select("participant_id,share_bp")
          .eq("run_id", row.id),
        "분배 비율 조회",
      ))(),
    (async () =>
      unwrap(
        await db
          .from("party_runs")
          .select("share_mode")
          .eq("id", row.id)
          .limit(1),
        "분배 방식 조회",
      ))(),
    (async () =>
      unwrap(
        await db
          .from("v_run_share_weights")
          .select("participant_id,crystal_weight")
          .eq("run_id", row.id),
        "런 분배 가중치 조회",
      ))(),
  ]);

  const bpByParticipant = new Map(
    signupRows.map((entry) => [entry.participant_id, entry.share_bp]),
  );

  /*
    수령액도 DB 가 낸다. 가중치는 뷰 `v_run_share_weights` 가 이미 정한 것을 쓴다 —
    실효 모드가 `auto_equal` 이면 1(정확한 1/n), `manual` 이면 실효 `share_bp`. 균등을
    만분율로 표현하면 1/6 이 1667/1666 으로 근사되어 1인당 수천 메소가 어긋난다.

    ★ **`crystal_weight` 다**(2026-10-16). 이 화면이 보여 주는 금액은 결정석 pot 의 분배이고,
      묶음이 `crystal_follows_share = false` 면 결정석만 균등이 된다. 드랍 열을 쓰면 그
      경우에 화면이 실제 약정과 다른 금액을 말한다.
  */
  const amountByParticipant = new Map<string, number>();
  const keys: string[] = [];
  const weights: number[] = [];
  for (const entry of weightRows) {
    if (entry.participant_id === null || entry.crystal_weight === null) continue;
    keys.push(entry.participant_id);
    weights.push(entry.crystal_weight);
  }
  if (potMeso !== null && keys.length > 0) {
    const distributed = unwrap(
      await db.rpc("distribute_meso", {
        p_total: potMeso,
        p_keys: keys,
        p_weights: weights,
      }),
      "결정석 분배 계산",
    );
    for (const entry of distributed) {
      amountByParticipant.set(entry.key, entry.amount);
    }
  }

  return {
    runId: row.id,
    partyId: row.party_id,
    weekKey: weekKeyOf(row),
    shareMode: runRows[0]?.share_mode ?? "auto_equal",
    entryPartySize,
    potMeso,
    /*
      §1.4 — 번호(`seatNo`)는 재부여하지 않으므로 연속이 아닐 수 있다.
      `loadRunParticipants` 가 이미 번호순으로 정렬해 준다.
    */
    participants: participants.map<RunShareParticipantWire>((participant) => ({
      signupId: participant.signupId,
      participantId: participant.participantId,
      seatNo: participant.seatNo,
      displayName: participant.displayName,
      isGuest: participant.isGuest,
      status: participant.status,
      characterName: participant.characterName,
      shareBp: bpByParticipant.get(participant.participantId) ?? 0,
      amountMeso: amountByParticipant.get(participant.participantId) ?? null,
    })),
  };
}

/** 분배 화면 조회. 파티 구성원만 볼 수 있다 — 남의 파티 금전 약정은 공개면이 아니다. */
export async function fetchRunShares(
  userId: string,
  runId: RunId,
): Promise<RunSharesPayload> {
  const db = getAdminDb();
  const row = await loadRunForEdit(db, userId, runId);
  return buildRunSharesPayload(db, userId, row);
}

/**
 * 사용자 지정 비율 저장.
 *
 * ── 왜 가중치를 받아 **DB 로 만분율을 만드는가** ────────────────────────────
 * `set_run_shares` 는 합계가 **정확히 10000** 이 아니면 거절한다. `1 : 2` 를
 * `3333 : 6667` 로 만드는 잔돈 배분을 TS 에서 하면 그 순간 반올림 규칙이 두 벌이 되고,
 * 카톡 봇이 같은 비율에 다른 답을 낸다. → `distribute_meso(10000, ids, weights)` 를
 * 그대로 쓴다. 이 함수는 합계가 총액과 **정확히 일치**함을 보장한다.
 *
 * ⚠️ `going` 이 아닌 참가자는 대상이 아니다 — DB CHECK
 *    `run_signups_non_going_has_no_share` 가 `share_bp = 0` 을 강제한다. 여기서 걸러
 *    보내지 않으면 Postgres 영문 제약 위반이 500 으로 접혀 사용자에게 아무 설명도
 *    남지 않는다.
 */
export async function setRunShares(
  userId: string,
  runId: RunId,
  seeds: readonly RunShareWeightSeed[],
): Promise<RunSharesPayload> {
  const db = getAdminDb();
  const row = await loadRunForEdit(db, userId, runId);

  const signupRows = unwrap(
    await db
      .from("run_signups")
      .select("participant_id,status")
      .eq("run_id", row.id),
    "분배 대상 참가자 조회",
  );
  const goingIds = new Set(
    signupRows
      .filter((entry) => entry.status === "going")
      .map((entry) => entry.participant_id),
  );

  if (goingIds.size === 0) {
    throw ApiError.badRequest(
      "참가 확정한 사람이 없어 분배 배율을 정할 수 없습니다.",
    );
  }

  const submitted = new Map<string, number>();
  for (const seed of seeds) {
    if (!goingIds.has(seed.participantId)) {
      // 어느 id 인지는 밝히지 않는다 — 남의 참가자 id 존재 여부가 새어 나간다.
      throw ApiError.badRequest(
        "이 일정에 참가 확정하지 않은 사람은 분배 대상이 아닙니다.",
      );
    }
    if (submitted.has(seed.participantId)) {
      throw ApiError.badRequest("같은 참가자가 두 번 들어 있습니다.");
    }
    submitted.set(seed.participantId, seed.weight);
  }

  /*
    빠진 사람을 0 으로 **암묵 처리하지 않는다.** 화면이 한 줄을 못 보낸 버그가 곧바로
    "그 사람 몫이 0" 이라는 금전 약정으로 저장되기 때문이다. 전원을 함께 보내게 한다.
  */
  if (submitted.size !== goingIds.size) {
    throw ApiError.badRequest(
      "참가 확정한 사람 전원의 분배 배율을 함께 보내야 합니다.",
    );
  }

  const ids = [...submitted.keys()];
  const weights = ids.map((id) => submitted.get(id) ?? 0);
  if (weights.reduce((sum, value) => sum + value, 0) <= 0) {
    throw ApiError.badRequest(
      "분배 배율의 합이 0 입니다. 최소 한 명은 0보다 큰 값을 가져야 합니다.",
    );
  }

  // 가중치 → 만분율. **잔돈 배분은 DB 의 최대잉여법이 한다.**
  const bpRows = unwrap(
    await db.rpc("distribute_meso", {
      p_total: RUN_SHARE_BP_TOTAL,
      p_keys: ids,
      p_weights: weights,
    }),
    "분배 비율 환산",
  );
  const bpByParticipant = new Map(
    bpRows.map((entry) => [entry.key, entry.amount]),
  );
  const shareBps = ids.map((id) => Number(bpByParticipant.get(id) ?? 0));

  /*
    ★ **저장 위치가 파티로 올라갔다** (발주 지시 2026-08-19: *"분배를 보스별로 붙이지말고
      파티 자체에 설정을 넣어줘"*). 예전에는 `set_run_shares` 가 `run_signups.share_bp` 와
      `party_runs.share_mode` 에 썼는데, 이제 그 두 자리는 **아무도 읽지 않는다**
      (마이그레이션 `20260819200000`). 거기 계속 쓰면 화면에서 비율을 고쳐도 정산이
      그대로인 상태가 된다 — 가장 나쁜 종류의 침묵이다.
    ★ 파티 구성원 전체가 아니라 **이번에 보낸 사람들**만 갱신한다. 이 런에 안 온 파티원의
      비율까지 건드리면, 한 번의 편집이 다른 일정의 약정을 조용히 바꾼다.
  */
  unwrap(
    await db
      .from("parties")
      .update({ share_mode: "manual" })
      .eq("id", row.party_id)
      .select("id"),
    "분배 방식 저장",
  );
  await Promise.all(
    ids.map(async (participantId, index) =>
      unwrap(
        await db
          .from("party_participants")
          .update({ share_bp: shareBps[index] ?? 0 })
          .eq("id", participantId)
          .select("id"),
        "분배 비율 저장",
      ),
    ),
  );

  /*
    이미 기록된 결정석 금액을 다시 나눈다. **가격 스냅샷은 건드리지 않는다** —
    R3(소급 변경 금지)를 지키기 위해 pot 은 그대로 두고 배분만 다시 한다.
    이걸 빠뜨리면 수익 화면의 수령액이 새 비율을 따라오지 않는다.
  */
  unwrap(
    await db.rpc("recompute_run_crystal_shares", { p_run_id: row.id }),
    "결정석 수령액 재계산",
  );

  return buildRunSharesPayload(db, userId, row);
}

/**
 * 균등으로 되돌리기.
 *
 * `share_mode` 를 `auto_equal` 로 되돌린 **뒤에** `rebalance_run_shares` 를 부른다.
 * 순서가 중요하다 — 그 함수는 `manual` 이고 합계가 이미 10000 이면 **손대지 않는다**
 * (사용자가 정한 비율을 지키는 것이 그 함수의 일이다).
 *
 * 균등 모드가 만분율이 아니라 가중치 1 을 쓰는 이유는 뷰 `v_run_share_weights` 주석
 * 참고 — 만분율로 균등을 표현하면 6인 파티에서 1인당 수천 메소가 게임 결과와 어긋난다.
 */
export async function resetRunSharesToEqual(
  userId: string,
  runId: RunId,
): Promise<RunSharesPayload> {
  const db = getAdminDb();
  const row = await loadRunForEdit(db, userId, runId);

  /*
    ★ 되돌리는 자리도 **파티**다. `party_runs.share_mode` 는 더 이상 읽히지 않으므로
      거기 되돌려 봐야 아무 일도 일어나지 않는다(마이그레이션 `20260819200000`).
    ★ 비율을 0 이 아니라 **null 로** 지운다. `v_run_share_weights` 는 합이 0 이면 균등으로
      떨어지지만, 0 을 남기면 "이 사람 몫은 0" 이라는 약정처럼 읽힌다. 균등은 "정하지
      않았다"이지 "0을 줬다"가 아니다.
  */
  unwrap(
    await db
      .from("parties")
      .update({ share_mode: "auto_equal" })
      .eq("id", row.party_id)
      .select("id"),
    "분배 방식 되돌리기",
  );

  unwrap(
    await db
      .from("party_participants")
      .update({ share_bp: null })
      .eq("party_id", row.party_id)
      .select("id"),
    "분배 비율 지우기",
  );
  unwrap(
    await db.rpc("recompute_run_crystal_shares", { p_run_id: row.id }),
    "결정석 수령액 재계산",
  );

  return buildRunSharesPayload(db, userId, row);
}

// ─────────────────────────────────────────────────────────────────────────────
// 분배 배율 — **파티 설정**이 소유한다 (2026-08-19 발주자)
// ─────────────────────────────────────────────────────────────────────────────
//
// 발주자: *"분배조율도 파티 설정에 있어야된다고 했잖슴"* · 앞선 지시:
// *"분배를 보스별로 붙이지말고 파티 자체에 설정을 넣어줘"*
//
// DB 는 이미 파티가 갖고 있다 — `parties.share_mode` + `party_participants.share_bp`
// (마이그레이션 `20260819200000`). 위쪽 런 단위 함수들은 그 컬럼에 쓰고 있었을 뿐이며,
// **입구가 일정 카드에 있어서** 사용자에게는 보스별 설정처럼 보였다. 이 아래가 그 입구를
// 파티로 옮긴 자리다.
//
// ⚠️ 비율은 **정산 값**이다. `fetchPartyMembers` 같은 공개 열람 경로에 실어 보내지 않는다
//    (비로그인 시간표에서도 보이게 되고, 그게 B-5 가 났던 방식이다). 그래서 아래 조회는
//    **파티 구성원 본인만** 통과한다.

/** 파티 분배 설정 한 벌. 읽기(GET)와 쓰기 응답이 같은 함수를 쓴다. */
async function buildPartySharesPayload(
  db: AdminDb,
  partyId: PartyId,
): Promise<PartySharesPayload> {
  const [partyRows, memberRows] = await Promise.all([
    (async () =>
      unwrap(
        await db
          .from("parties")
          .select("id,share_mode")
          .eq("id", partyId)
          .limit(1),
        "파티 분배 방식 조회",
      ))(),
    (async () =>
      unwrap(
        await db
          .from("party_participants")
          .select("id,display_name,member_no,share_bp")
          .eq("party_id", partyId)
          .is("left_at", null)
          .order("member_no", { ascending: true }),
        "파티 분배 비율 조회",
      ))(),
  ]);

  const party = partyRows[0];
  if (party === undefined) throw partyNotVisible();

  return {
    partyId,
    shareMode: party.share_mode === "manual" ? "manual" : "auto_equal",
    participants: memberRows.map((row) => ({
      participantId: row.id,
      seatNo: row.member_no,
      displayName: row.display_name,
      shareBp: row.share_bp,
    })),
  };
}

/** 파티 분배 설정 읽기. **구성원만** 볼 수 있다(위 ⚠️). */
export async function fetchPartyShares(
  userId: string,
  partyId: PartyId,
): Promise<PartySharesPayload> {
  const db = getAdminDb();
  await requirePartyMembership(db, userId, partyId);
  return buildPartySharesPayload(db, partyId);
}

/**
 * 이 파티의 **이번 주 일정**들의 결정석 수령액을 다시 나눈다.
 *
 * ★ **지난 주는 건드리지 않는다.** 이미 기록된 주의 정산을 오늘의 합의로 다시 쓰면 그건
 *   소급 변경이고, 이 저장소가 스냅샷을 찍는 이유(R3)와 정면으로 어긋난다. 화면도
 *   "이번 주 정산부터 반영된다"고 말한다.
 * ★ pot 은 손대지 않는다 — 다시 나누기만 한다(`recompute_run_crystal_shares`).
 */
async function recomputePartyWeekShares(
  db: AdminDb,
  partyId: PartyId,
  weekKey: WeekKey,
): Promise<void> {
  const runs = unwrap(
    await db
      .from("party_runs")
      .select("id")
      .eq("party_id", partyId)
      .eq("week_key", weekKey),
    "파티 일정 조회",
  );

  await Promise.all(
    runs.map(async (run) =>
      unwrap(
        await db.rpc("recompute_run_crystal_shares", { p_run_id: run.id }),
        "결정석 수령액 재계산",
      ),
    ),
  );
}

/**
 * 파티 분배 비율 저장.
 *
 * ★ **전원을 함께 보내야 한다.** 빠진 사람을 0 으로 암묵 처리하면 화면이 한 줄을 못 보낸
 *   버그가 곧바로 "그 사람 몫은 0" 이라는 금전 약정이 된다(런 버전과 같은 규약).
 * ★ **여기서 나눗셈을 하지 않는다.** 가중치 → 만분율 환산은 `distribute_meso()`
 *   한 구현이 한다. 웹·카톡 봇·집계 뷰가 같은 답을 내야 한다.
 */
export async function setPartyShares(
  userId: string,
  partyId: PartyId,
  seeds: readonly RunShareWeightSeed[],
  now: Date = new Date(),
): Promise<PartySharesPayload> {
  const db = getAdminDb();
  await requirePartyMembership(db, userId, partyId);

  const memberRows = unwrap(
    await db
      .from("party_participants")
      .select("id")
      .eq("party_id", partyId)
      .is("left_at", null),
    "파티 구성원 조회",
  );
  const memberIds = new Set(memberRows.map((row) => row.id));

  const submitted = new Map<string, number>();
  for (const seed of seeds) {
    if (!memberIds.has(seed.participantId)) {
      throw ApiError.badRequest(
        "이 파티의 구성원이 아닌 사람이 들어 있습니다.",
      );
    }
    if (submitted.has(seed.participantId)) {
      throw ApiError.badRequest("같은 구성원이 두 번 들어 있습니다.");
    }
    submitted.set(seed.participantId, seed.weight);
  }
  if (submitted.size !== memberIds.size) {
    throw ApiError.badRequest("구성원 전원의 분배 배율을 함께 보내야 합니다.");
  }

  const ids = [...submitted.keys()];
  const weights = ids.map((id) => submitted.get(id) ?? 0);
  if (weights.reduce((sum, value) => sum + value, 0) <= 0) {
    throw ApiError.badRequest(
      "분배 배율의 합이 0 입니다. 최소 한 명은 0보다 큰 값을 가져야 합니다.",
    );
  }

  const bpRows = unwrap(
    await db.rpc("distribute_meso", {
      p_total: RUN_SHARE_BP_TOTAL,
      p_keys: ids,
      p_weights: weights,
    }),
    "분배 비율 환산",
  );
  const bpByParticipant = new Map(
    bpRows.map((entry) => [entry.key, entry.amount]),
  );

  unwrap(
    await db
      .from("parties")
      .update({ share_mode: "manual" })
      .eq("id", partyId)
      .select("id"),
    "분배 방식 저장",
  );
  await Promise.all(
    ids.map(async (participantId) =>
      unwrap(
        await db
          .from("party_participants")
          .update({ share_bp: Number(bpByParticipant.get(participantId) ?? 0) })
          .eq("id", participantId)
          .select("id"),
        "분배 비율 저장",
      ),
    ),
  );

  await recomputePartyWeekShares(db, partyId, getWeekKey(now));
  return buildPartySharesPayload(db, partyId);
}

/**
 * 균등으로 되돌리기.
 *
 * 비율을 0 이 아니라 **`null` 로** 지운다. 균등은 "정하지 않았다"이지 "0을 줬다"가 아니고,
 * 0 을 남기면 그 사람 몫이 없다는 약정처럼 읽힌다.
 */
export async function resetPartySharesToEqual(
  userId: string,
  partyId: PartyId,
  now: Date = new Date(),
): Promise<PartySharesPayload> {
  const db = getAdminDb();
  await requirePartyMembership(db, userId, partyId);

  unwrap(
    await db
      .from("parties")
      .update({ share_mode: "auto_equal" })
      .eq("id", partyId)
      .select("id"),
    "분배 방식 되돌리기",
  );
  unwrap(
    await db
      .from("party_participants")
      .update({ share_bp: null })
      .eq("party_id", partyId)
      .select("id"),
    "분배 비율 지우기",
  );

  await recomputePartyWeekShares(db, partyId, getWeekKey(now));
  return buildPartySharesPayload(db, partyId);
}
