import "server-only";

import { ApiError } from "@/features/auth/server/http";
import { DEFAULT_RUN_MINUTES } from "@/lib/domain/run-grouping";
import { getAdminDb, type AdminDb } from "@/lib/supabase/admin-db";
import type { ScheduledRun } from "@/types/domain";

import { pickRunCharacterId } from "../lib/run-defaults";
import {
  RUN_SEQUENCE_MAX_BUNDLES,
  RUN_SEQUENCE_MAX_ROUND_BOSSES,
  RUN_SEQUENCE_MIN_BUNDLES,
  type RunSequenceBundle,
  type RunSequenceRound,
} from "../types";
import {
  commitPartyRuns,
  fetchMyRunCharacters,
  loadMyRunCharacterId,
  planPartyRuns,
  requirePartyMembership,
  type PartyRunsPlan,
} from "./schedule-repo";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 한 파티의 판(묶음)들을 **이어서** 잡는다 (2026-12-10)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주: *"돌먹이나 묶음을 한번에 넣는방법"* → *"1묶음 1 카드. 누르면 상세정보로"* → *"여기있는 파티
 * 묶음으로 보고싶다는거였는데 일정 짤때"*. 일정 잡기 창이 파티 하나를 카드 한 장으로 보여 주고
 * (`lib/bundle-groups.ts`), 그 파티 상세에서 체크한 판마다 **그 판에서 잡을 보스**와 공통 참여자로 이 함수가
 * 이어 잡는다.
 *
 * ★ **판은 모두 한 파티의 묶음이어야 한다**(계약 — 섞이면 400, 판정은 모든 판의 구성원 확인 뒤). 참여자 목록
 *   하나를 판마다 공유하는 것이 그 파티의 구성원이라서다.
 * ★ 판 하나하나는 **일정표 등록 창이 그 묶음을 골라 같은 보스 · 사람만 체크해 잡은 것**과 같다:
 *   보스 = 그 판의 `bossDifficultyIds`(그 묶음 보스의 부분집합 — 아니면 400, 잡히는 순서는 **그 묶음의
 *   순서**) · 참가자 · 1/n 분모 = 계획이 **자기가 읽은** 지금 구성원(∩ `participantPersonIds`) · 내 캐릭터 =
 *   `pickRunCharacterId`(묶음 → 파티 → 본캐 — 등록 창 · 고정팟과 같은 함수) · 소요 시간은 보내지 않는다
 *   (서버 우선순위로 접힌다 — 판마다 캐릭터가 달라 분이 다르다).
 * ★ 보스는 판마다 **언제나 명시**된다(보스 생략 경로는 없다). 판마다 보스 집합이 달라 공통 한 벌로는
 *   말할 수 없고, 생략하면 캐시가 낡은 동안 더해진 보스가 화면이 말한 수 밖에서 잡힌다. 그사이 **빠진**
 *   보스는 ⊆ 검사에서 그 판 이름을 붙인 400 으로 드러난다. 사람도 창은 언제나 명시해 보낸다(생략 =
 *   전원 경로는 계약에만 남아 있다).
 * ★ **전부 계획한 뒤에 쓴다**(`PartyRunsPlan` 머리말). i 번째 시작 = (i-1) 번째 계획의 끝. 하나라도
 *   계획이 거절되면 아무것도 쓰지 않고 그 상태 코드로 답하며, 문장 앞에 `N번째 판 · 이름` 을 붙인다.
 *   같은 파티의 두 묶음이 붙어 있어도 반열린 구간 `[시작, 끝)` 이라 서로 겹치지 않는다 —
 *   게다가 계획 단계에서는 앞 묶음이 아직 DB 에 없으므로 서로를 볼 일도 없다.
 * ⚠️ 쓰는 도중 실패(DB 오류)는 **5xx + 몇 개가 잡혔는지**다. 묶음마다 · 보스마다 따로 INSERT 하므로
 *    앞 묶음은 남는다. 거짓 성공도, 조용한 부분 성공도 하지 않는다 — 다시 누르기 전에 시간표를
 *    보라고 말한다(다시 누르면 남은 묶음이 겹침 409 로 막힌다).
 */

/** 묶음 조회 한 행. 보스는 중첩 select 로 함께 온다. */
interface SequenceBundleRow {
  readonly id: string;
  readonly party_id: string;
  readonly name: string;
  readonly archived_at: string | null;
  readonly party_bundle_bosses: readonly {
    readonly boss_difficulty_id: string;
    readonly sort_order: number;
  }[];
}

/** 계획 전에 풀어 둔 묶음 하나 — 등록 창이 그 묶음으로 보내는 값과 같은 모양. */
interface PreparedBundle {
  readonly bundleId: string;
  readonly partyId: string;
  readonly name: string;
  readonly bossIds: readonly string[];
  readonly characterId: string;
}

export interface RunSequenceResult {
  readonly runs: readonly ScheduledRun[];
  readonly bundles: readonly RunSequenceBundle[];
}

/** `requireLiveBundle` 과 같은 문장 — 없는 묶음 · 보관된 묶음 · 남의 파티 묶음을 가르지 않는다. */
const BUNDLE_NOT_FOUND =
  "그 보스 묶음을 찾을 수 없습니다. 보관됐거나 다른 파티의 묶음입니다. 목록을 새로 불러와 주세요.";

/**
 * 거절 문장 앞에 **어느 판인지**(`N번째 판 · 이름`) 붙인다 — 자동 이름끼리면 판 이름이 같을 수 있어 순번이 있어야
 * 갈린다(2026-12-10 3라운드). 상태 코드는 그대로다. 우리 문장이 아닌 예외는 건드리지 않는다.
 */
function labelled(label: string, error: unknown): unknown {
  if (!(error instanceof ApiError)) return error;
  return new ApiError(error.kind, `${label}: ${error.message}`, error.status);
}

async function loadSequenceBundles(
  db: AdminDb,
  bundleIds: readonly string[],
): Promise<ReadonlyMap<string, SequenceBundleRow>> {
  const { data, error } = await db
    .from("party_bundles")
    .select(
      "id,party_id,name,archived_at,party_bundle_bosses(boss_difficulty_id,sort_order)",
    )
    .in("id", [...bundleIds]);
  if (error !== null || data === null) {
    console.error(
      `[run-sequence] 묶음 조회: ${error?.message ?? "응답 본문이 비어 있습니다."}`,
    );
    throw ApiError.internal();
  }
  return new Map(
    (data as readonly SequenceBundleRow[]).map((row) => [row.id, row]),
  );
}

/**
 * 묶음 하나를 **등록 창이 보낼 값**으로 푼다. 쓰지 않는다.
 *
 * ★ 남의 파티 묶음은 "없다" 와 **같은 400** 이다. 403 으로 가르면 아무 id 로 그 묶음이 있는지
 *   알아낼 수 있다. 이름도 구성원 확인 **뒤에만** 붙인다(그 전에는 `N번째 판` 뿐이다).
 */
async function prepareBundle(
  db: AdminDb,
  userId: string,
  index: number,
  row: SequenceBundleRow | undefined,
  candidateCharacterIds: readonly string[],
  /** 이 판에서 갈 보스 — 그 묶음 보스의 부분집합이어야 한다(`RunSequenceRound.bossDifficultyIds`). */
  bossSubset: ReadonlySet<string>,
): Promise<PreparedBundle> {
  const ordinal = `${String(index + 1)}번째 판`;
  if (row === undefined) {
    throw ApiError.badRequest(`${ordinal}: ${BUNDLE_NOT_FOUND}`);
  }
  try {
    await requirePartyMembership(db, userId, row.party_id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      throw ApiError.badRequest(`${ordinal}: ${BUNDLE_NOT_FOUND}`);
    }
    throw error;
  }

  try {
    if (row.archived_at !== null) throw ApiError.badRequest(BUNDLE_NOT_FOUND);
    /*
      순서는 일정 잡기 목록(`toBundleBosses`)과 **같은 비교**다 — 창이 미리 보여 준 순서와 잡히는
      순서가 같아야 한다.
    */
    const bundleBossIds = [...row.party_bundle_bosses]
      .sort(
        (a, b) =>
          a.sort_order - b.sort_order ||
          (a.boss_difficulty_id < b.boss_difficulty_id ? -1 : 1),
      )
      .map((entry) => entry.boss_difficulty_id);
    if (bundleBossIds.length === 0) {
      throw ApiError.badRequest(
        "등록된 보스가 없습니다. 파티 관리에서 이 묶음에 갈 보스를 담아 주세요.",
      );
    }
    /*
      부분집합은 **묶음 순서로** 걸러 낸다(보낸 순서가 아니다) — 판마다 보스 순서는 그 묶음의 것이다.
      묶음에 없는 보스가 섞였으면 거절한다. 조용히 빼면 화면이 말한 건수와 잡힌 건수가 갈라진다.
    */
    const missing = [...bossSubset].some(
      (bossId) => !bundleBossIds.includes(bossId),
    );
    if (missing) {
      throw ApiError.badRequest(
        "고른 보스 중 이 판에 없는 보스가 있습니다. 목록을 새로 불러와 주세요.",
      );
    }
    const bossIds = bundleBossIds.filter((bossId) => bossSubset.has(bossId));
    // 빈 부분집합은 앞(`createRunSequence`)에서 이미 거절했다 — 방어로만 남긴다.
    if (bossIds.length === 0) {
      throw ApiError.badRequest("갈 보스를 하나 이상 골라 주세요.");
    }

    /*
      구성원은 여기서 읽지 않는다 — 계획이 자기가 읽은 구성원으로 참여자 · 인원을 정한다(0명이면
      계획이 400). 여기서도 읽으면 두 번 읽게 되고, 그 사이에 나간 사람이 인원에만 남는다.
    */
    const preferredCharacterId = await loadMyRunCharacterId(userId, {
      partyId: row.party_id,
      bundleId: row.id,
    });
    const characterId = pickRunCharacterId(
      candidateCharacterIds,
      preferredCharacterId,
    );
    if (characterId === null) {
      throw ApiError.badRequest(
        "추적 중인 캐릭터가 없어 일정을 잡을 수 없습니다. 설정에서 캐릭터를 먼저 골라 주세요.",
      );
    }

    return {
      bundleId: row.id,
      partyId: row.party_id,
      name: row.name,
      bossIds,
      characterId,
    };
  } catch (error) {
    throw labelled(`${ordinal} · ${row.name}`, error);
  }
}

/** 쓰는 도중의 실패 — 몇 개가 잡혔는지 말한다(머리말 ⚠️). */
function partialFailure(index: number, name: string): ApiError {
  const head =
    index === 0
      ? `일정을 잡다가 실패했습니다. 첫 판(${name})은 일부만 잡혔을 수 있습니다.`
      : `일정을 잡다가 ${String(index + 1)}번째 판(${name})에서 실패했습니다. 앞의 ${String(index)}판은 잡혔고, ${name}은 일부만 잡혔을 수 있습니다.`;
  return new ApiError(
    "internal",
    `${head} 다시 누르기 전에 시간표를 확인해 주세요.`,
    500,
  );
}

export async function createRunSequence(
  userId: string,
  input: {
    readonly scheduledAt: Date;
    /** 판과 그 판에서 잡을 보스. 배열 순서 = 잡히는 순서(`RunSequenceBody.rounds`). */
    readonly rounds: readonly RunSequenceRound[];
    /** 갈 사람 부분집합. 생략 = 지금 구성원 전원(`RunSequenceBody.participantPersonIds`). */
    readonly participantPersonIds?: readonly string[];
  },
): Promise<RunSequenceResult> {
  const { rounds } = input;
  if (input.participantPersonIds?.length === 0) {
    throw ApiError.badRequest("갈 파티원을 한 명 이상 골라 주세요.");
  }
  // 계획이 자기가 읽은 구성원과 교집합을 낸다(`PartyRunsMembersRequest`) — 여기서는 구성원을 읽지 않는다.
  const participants =
    input.participantPersonIds === undefined
      ? ("allMembers" as const)
      : { only: input.participantPersonIds };
  if (
    rounds.length < RUN_SEQUENCE_MIN_BUNDLES ||
    rounds.length > RUN_SEQUENCE_MAX_BUNDLES
  ) {
    throw ApiError.badRequest(
      `판(묶음)은 한 번에 ${String(RUN_SEQUENCE_MIN_BUNDLES)}개에서 ${String(RUN_SEQUENCE_MAX_BUNDLES)}개까지 잡을 수 있습니다.`,
    );
  }
  const bundleIds = rounds.map((round) => round.bundleId);
  if (new Set(bundleIds).size !== bundleIds.length) {
    throw ApiError.badRequest("같은 판을 두 번 고를 수 없습니다.");
  }
  /*
    판마다 보스 목록의 모양 — 라우트가 이미 거르지만, 이 함수가 계약의 마지막 경계다(묶음 id 중복 검사와
    같은 근거). 어느 판인지 순번을 붙인다. 묶음 이름은 구성원 확인 뒤에만 붙인다(`prepareBundle` ★).
  */
  for (const [index, round] of rounds.entries()) {
    const ordinal = `${String(index + 1)}번째 판`;
    if (round.bossDifficultyIds.length === 0) {
      throw ApiError.badRequest(`${ordinal}: 갈 보스를 하나 이상 골라 주세요.`);
    }
    if (round.bossDifficultyIds.length > RUN_SEQUENCE_MAX_ROUND_BOSSES) {
      throw ApiError.badRequest(
        `${ordinal}: 한 판에 등록할 수 있는 보스는 ${String(RUN_SEQUENCE_MAX_ROUND_BOSSES)}개까지입니다.`,
      );
    }
    if (new Set(round.bossDifficultyIds).size !== round.bossDifficultyIds.length) {
      throw ApiError.badRequest(
        `${ordinal}: 한 판에서 같은 보스를 두 번 고를 수 없습니다.`,
      );
    }
  }
  if (Number.isNaN(input.scheduledAt.getTime())) {
    throw ApiError.badRequest("일정 시각을 해석할 수 없습니다.");
  }

  const db = getAdminDb();
  const [rows, candidates] = await Promise.all([
    loadSequenceBundles(db, bundleIds),
    fetchMyRunCharacters(userId),
  ]);
  const candidateCharacterIds = candidates.map((entry) => entry.characterId);
  // 어느 묶음이든 같은 이유로 막히므로 묶음 이름 없이 한 번만 말한다.
  if (candidateCharacterIds.length === 0) {
    throw ApiError.badRequest(
      "추적 중인 캐릭터가 없어 일정을 잡을 수 없습니다. 설정에서 캐릭터를 먼저 골라 주세요.",
    );
  }

  /*
    ── ① 묶음마다 풀기 — 서로 기대지 않으므로 동시에 ───────────────────────────
    ★ `allSettled` 로 받아 **보낸 순서대로** 첫 실패를 던진다. `Promise.all` 이면 먼저 실패한
      쪽(시간상)이 올라와 "1번째가 틀렸는데 3번째 이름으로 거절" 이 될 수 있다.
  */
  const settled = await Promise.allSettled(
    rounds.map((round, index) =>
      prepareBundle(
        db,
        userId,
        index,
        rows.get(round.bundleId),
        candidateCharacterIds,
        new Set(round.bossDifficultyIds),
      ),
    ),
  );
  const prepared: PreparedBundle[] = [];
  for (const outcome of settled) {
    if (outcome.status === "rejected") throw outcome.reason;
    prepared.push(outcome.value);
  }
  /*
    ★ **한 번에 잡는 판은 한 파티의 것이다** — 계약이다(`RunSequenceBody.rounds` · 라우트 머리말). 화면은 파티
      상세 하나의 판만 보내고, 참여자 목록도 그 파티의 구성원 하나를 판마다 공유한다. 두 파티가 섞이면 그
      목록이 한쪽에는 구성원이 아니어서 `N번째 판` 의 400 으로 우연히 막히거나(구성원이 겹치면 그마저도
      통과해) 화면이 말하지 않은 파티에 일정이 잡힌다.
    ★ 판정은 **모든 판의 구성원 확인을 통과한 뒤**다(`prepareBundle`). 그 전에 하면 내가 낄 수 없는 파티의
      묶음 id 로 "다른 파티의 묶음이다" 를 알아낼 수 있다 — 남의 묶음은 "없다" 와 같은 400 이어야 한다.
  */
  if (new Set(prepared.map((bundle) => bundle.partyId)).size > 1) {
    throw ApiError.badRequest(
      "한 번에 잡는 판은 모두 같은 파티의 묶음이어야 합니다.",
    );
  }

  /*
    ── ② 계획 — 차례대로. i 번째 시작 = (i-1) 번째 계획의 끝 ────────────────────
    다음 시작이 앞 계획의 소요 시간(묶음 저장값 · 참여자 배율 합산 — DB 를 읽어 정한다)에 달려
    있어 동시에 띄울 수 없다. 겹침도 여기서 묶음마다 판정된다(`planPartyRuns`).
  */
  const plans: { readonly bundle: PreparedBundle; readonly plan: PartyRunsPlan }[] =
    [];
  let cursor = input.scheduledAt;
  for (const [index, bundle] of prepared.entries()) {
    let plan: PartyRunsPlan;
    try {
      plan = await planPartyRuns(userId, {
        partyId: bundle.partyId,
        bundleId: bundle.bundleId,
        bossDifficultyIds: bundle.bossIds,
        scheduledAt: cursor,
        // 마지막 폴백일 뿐이다 — 등록 창이 보내는 것과 같은 상수(`CreateRunBody.durationMinutes`).
        durationMinutes: DEFAULT_RUN_MINUTES,
        participants,
        characterId: bundle.characterId,
        note: null,
      });
    } catch (error) {
      throw labelled(`${String(index + 1)}번째 판 · ${bundle.name}`, error);
    }
    plans.push({ bundle, plan });
    cursor = plan.endsAt;
  }

  /*
    ── ③ 쓰기 — 차례대로. 여기서부터 실패는 부분 생성이다 ─────────────────────────
  */
  const runs: ScheduledRun[] = [];
  const summaries: RunSequenceBundle[] = [];
  for (const [index, { bundle, plan }] of plans.entries()) {
    let created: readonly ScheduledRun[];
    try {
      created = await commitPartyRuns(plan);
    } catch (error) {
      console.error(
        `[run-sequence] ${String(index + 1)}/${String(plans.length)}번째 묶음 쓰기 실패:`,
        error instanceof Error ? `${error.name}: ${error.message}` : error,
      );
      throw partialFailure(index, bundle.name);
    }
    runs.push(...created);
    summaries.push({
      bundleId: bundle.bundleId,
      partyId: bundle.partyId,
      name: bundle.name,
      startsAt: plan.startsAt,
      endsAt: plan.endsAt,
      runCount: created.length,
    });
  }

  return { runs, bundles: summaries };
}
