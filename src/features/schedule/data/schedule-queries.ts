import type {
  CreatePartyInput,
  CreateRunBundleInput,
  CreateRunInput,
  Party,
  PartyBoss,
  PartyId,
  PartyMember,
  Person,
  PersonId,
  RunCharacterOption,
  RunDurationShift,
  RunId,
  RunParticipant,
  RunRemovalOutcome,
  SaveRunSignupInput,
  ScheduledRun,
  SetPartyBossesInput,
  UpdatePartyCharacterInput,
  UpdatePartyRosterInput,
  UpdateRunInput,
  WeekKey,
} from "@/types/domain";

import type {
  BundleOptionWire,
  ChangeRunParticipantCharacterBody,
  ChangeRunParticipantCharacterResult,
  FixedSlotConvertPreview,
  FixedSlotConvertRequest,
  FixedSlotConvertResponse,
  FixedSlotEndResponse,
  FixedSlotRegistration,
  GuestDeleteResult,
  GuestManageSnapshot,
  MyBundlesResponse,
  PartyBundleWire,
  PartyBundlesResponse,
  PartySharesPayload,
  RunCharacterCandidate,
  RunCharacterCandidatesResponse,
  RunSequenceBody,
  RunSequenceBundle,
  RunSequenceBundleWire,
  RunSequenceRound,
  RunShareWeightInput,
  RunSharesPayload,
  SaveBundleBody,
  TimetableResponse,
  TimetableRun,
} from "../types";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 데이터 접근 경계 (data access boundary) — **브라우저 쪽**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 화면은 **이 파일의 함수만** 부른다. 본문은 전부 `/api/schedule/...` 호출이고,
 * 그 Route Handler 가 `features/schedule/server/schedule-repo.ts` 를 부른다.
 *
 * ⚠️ **이 파일은 클라이언트 번들에 들어간다.** 그래서:
 *   - `@/lib/supabase/admin-db` 를 import 하면 안 된다(`server-only` 라 빌드가 깨진다).
 *   - service_role 키가 이 경로로 새어 나갈 수 없다 — 여기엔 `fetch` 밖에 없다.
 *
 * ⚠️ **서버 컴포넌트는 이 파일을 부르지 않는다.** 상대 경로 `fetch("/api/...")` 는
 *   서버에서 해석되지 않는다. `/parties/page.tsx` 는 repo 를 직접 import 한다.
 *
 * ── 직렬화 규칙 ──────────────────────────────────────────────────────────────
 * `Date` 는 JSON 으로 나갈 수 없다. Route Handler 가 ISO 문자열로 내보내고
 * (`*Wire` 타입) 여기서 `new Date(...)` 로 되돌린다. 컴포넌트는 `Date` 를 기대하므로
 * 이 되돌리기를 빠뜨리면 화면이 조용히 깨진다.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 전송 타입(wire) — Route Handler 와 공유한다
// ─────────────────────────────────────────────────────────────────────────────

/** `ScheduledRun` 에서 `scheduledAt` 만 ISO 문자열로 바뀐 모양. */
export interface ScheduledRunWire extends Omit<ScheduledRun, "scheduledAt"> {
  readonly scheduledAt: string | null;
}

/**
 * 일정 등록 요청 본문. `scheduledAt` 만 ISO 문자열이다.
 *
 * ★ 보스를 **배열로** 보낸다. 단건 등록은 길이 1 인 배열일 뿐이라 서버 구현이 하나다.
 *   (예전 `bossDifficultyId` 단수 필드는 서버가 여전히 받아 주지만 새 호출은 쓰지 않는다.)
 */
export interface CreateRunBody extends Omit<
  CreateRunInput,
  "partyId" | "scheduledAt" | "bossDifficultyId"
> {
  readonly scheduledAt: string;
  readonly bossDifficultyIds: readonly string[];
  /**
   * 보스별 소요 시간(분). `bossDifficultyIds` 와 같은 자리끼리 짝이고 `null` 은
   * "지정하지 않음"이다.
   *
   * ★ **생략이 정상이다.** 생략하면 서버가 `party_bundle_bosses.duration_minutes` 를 읽어
   *   접는다 — 등록 창이 값을 들고 있지 않아도 파티에 저장된 길이로 정확히 깔린다.
   * ★ 보내면 그 값으로 깔리고 **파티에도 저장된다**(발주 지시 2026-10-11).
   */
  readonly bossDurationMinutes?: readonly (number | null)[];
  /**
   * 여러 주 반복 — 이번 주 포함 몇 주치를 **행으로** 펼치는가. 생략하면 서버 기본값 1(한 번만).
   * ⚠️ 2026-12-08 부터 화면의 "고정팟" 은 이 값이 아니라 `fixed` 다. 둘을 함께 쓰면 400.
   */
  readonly repeatWeeks?: number;
  /**
   * ★ **고정팟**(2026-12-08) — 참이면 서버가 이번 주 런을 만든 뒤 규칙을 저장하고, 다음 주부터
   *   매주 같은 요일·시각에 자동으로 잡는다. `bundleId` 가 필수다.
   */
  readonly fixed?: boolean;
  /**
   * ★ **어느 보스 묶음으로 잡는가** (2026-10-16, 2단계).
   *
   * 일정표의 빈 칸이 묶음 하나를 고르므로 그 id 가 여기로 온다. 런에 그 값이 찍혀야
   *   ① 시간표가 조합별로 끊기고(`lib/domain/run-grouping.ts` 의 `sameBundle`)
   *   ② 그 묶음의 분배(`v_run_share_weights` → `share_mode` · `crystal_follows_share`)가
   *     그 런에 적용된다.
   * **생략은 정상**이고 그때는 그 파티의 기본 묶음(번호 최소)이다 — `/boss-plans` 의
   * 단건 등록은 계획표의 그 보스 하나를 잡는 창이라 묶음을 묻지 않는다.
   */
  readonly bundleId?: string;
}

export interface PartiesResponse {
  readonly parties: readonly Party[];
}
export interface PartyResponse {
  readonly party: Party;
}
export interface PartyMembersResponse {
  readonly members: readonly PartyMember[];
}
export interface PartyRunsResponse {
  readonly runs: readonly ScheduledRunWire[];
}
/**
 * 등록 결과.
 *
 * `run` 은 **첫 번째 런**이고 `runs` 가 전부다. 묶음으로 3개를 잡아도 화면이 마지막
 * 하나만 보고 있으면 나머지 둘이 조용히 사라진 것처럼 보이므로 둘 다 싣는다.
 */
export interface PartyRunResponse {
  readonly run: ScheduledRunWire;
  readonly runs: readonly ScheduledRunWire[];
  /** 고정팟으로 등록했고 규칙이 저장됐으면 그 id. 아니면 `null`. */
  readonly fixedSlotId: string | null;
  /** `fixed: true` 로 보냈을 때만 non-null(`FixedSlotRegistration` 머리말). */
  readonly fixed: FixedSlotRegistration | null;
}
/**
 * `POST /api/schedule/runs/sequence` 의 응답 — 한 파티의 판(묶음)들을 **이어서** 잡은 결과.
 * `runs` 는 전부(판 순서 · 보스 순서), `bundles` 는 판(묶음)마다 서버가 실제로 쓴 구간이다.
 * (런의 전송 모양이 이 파일에 살아서 `PartyRunResponse` 옆에 둔다. 묶음 요약은 `types.ts`.)
 */
export interface RunSequenceResponse {
  readonly runs: readonly ScheduledRunWire[];
  readonly bundles: readonly RunSequenceBundleWire[];
}
/** 파티에 등록된 보스 목록. 저장 응답에는 제목이 바뀐 파티도 함께 실린다. */
export interface PartyBossesResponse {
  readonly bosses: readonly PartyBoss[];
}
export interface PartyBossesSaveResponse {
  readonly bosses: readonly PartyBoss[];
  readonly party: Party;
}
/*
 * ★ 2026-09-28 — 가용시간 응답 타입 여덟 개가 **전부 없어졌다**(겹쳐보기 한 벌 ·
 *   개인 구간 · 겹침 · 예외 · 런 점유 · 패턴 · 주기 · 교대). 읽는 화면도 라우트도
 *   남아 있지 않다. 카톡 봇의 `!제외` 계열은 서버 repo 를 직접 부르므로 이 계층을
 *   지나지 않는다 — 즉 봇은 이 삭제에 영향을 받지 않는다.
 */

export interface PeoplePoolResponse {
  readonly people: readonly Person[];
}
export interface RunCharactersResponse {
  readonly characters: readonly RunCharacterOption[];
}
export interface RunSignupResponse {
  readonly participants: readonly RunParticipant[];
}

/**
 * 일정 **수정** 응답. ← `PATCH /api/schedule/runs/{runId}`
 *
 * ★ `previousWeekKey ≠ weekKey` 면 화면이 **두 주차를 모두** 무효화해야 한다. 시각을
 *   다음 주로 옮기면 이번 주 목록에서는 사라지고 다음 주 목록에 나타나는데, 한쪽만
 *   날리면 나머지 한쪽이 유령 항목을 들고 남는다.
 * ★ 이 타입이 **여기**에 사는 이유는 다른 wire 타입과 같다 — Route Handler 와 브라우저가
 *   같은 모양을 공유해야 하고, 그 계약의 주인은 데이터 접근 경계인 이 파일이다.
 *   (예전에는 라우트 파일이 export 했는데, 그러면 화면이 서버 모듈을 import 하게 된다.)
 */
export interface RunEditResponse {
  readonly run: ScheduledRunWire;
  readonly partyId: string;
  readonly weekKey: WeekKey;
  readonly previousWeekKey: WeekKey;
  readonly runs: readonly ScheduledRunWire[];
  /**
   * 소요 시간을 고쳐 **뒤따르는 런을 밀어낸 결과.** `null` = 밀 일이 없었다.
   *
   * ★ ═══════════════════════════════════════════════════════════════════════
   *   **무효화 계약: `weekKey` ∪ `previousWeekKey` ∪ `durationShift.weekKeys`**
   *   ═══════════════════════════════════════════════════════════════════════
   *   밀린 런이 다른 주차로 갈 수 있다. 수요일 23:50 런을 +20분 밀면 목요일 00:10 이 되고
   *   그 순간 **주차가 바뀐다**(주 경계가 KST 목 00:00 — §1). 세 값의 합집합을 전부
   *   무효화하지 않으면 날리지 않은 주차가 유령 항목을 들고 남는다.
   *   ⚠️ *"묶음이 주 경계를 넘어서"* 가 아니다 — `groupConsecutiveRuns` 는 KST 날짜가
   *      바뀌면 묶음을 끊으므로 묶음은 경계를 넘지 못한다. **밀기만** 넘는다.
   * ★ `keptRunIds` 는 **클리어·드랍이 붙어 밀지 않은** 런이다. 조용히 두면 그 런만
   *   어긋난 채 남으므로 화면이 그 사실을 말해야 한다(§1.3 D1 — 수익이 그 시각의 주차에
   *   매여 있어 밀 수 없다).
   */
  readonly durationShift: RunDurationShift | null;
}

/** 일정 **취소/삭제** 응답. `outcome` 이 서버가 실제로 무엇을 했는지 말한다. */
export interface RunRemovalResponse {
  readonly outcome: RunRemovalOutcome;
  readonly runId: string;
  readonly partyId: string;
  readonly weekKey: WeekKey;
  readonly runs: readonly ScheduledRunWire[];
}

/**
 * ← `POST /api/schedule/runs/remove-many` (연속 일정 묶음 삭제)
 *
 * 되살릴 `Date` 가 없다. **바뀐 목록을 싣지 않기 때문**이다 — 묶음은 주차를 걸칠 수 있어
 * "어느 주차의 목록"을 하나 고를 수가 없다. 대신 건드린 주차를 전부 알려 주고, 화면이
 * 그 전부를 무효화한다.
 */
export interface BulkRunRemovalResponse {
  readonly deletedCount: number;
  readonly cancelledCount: number;
  readonly partyId: string;
  readonly weekKeys: readonly WeekKey[];
}

/** 되살린 뒤 화면이 쓰는 모양(`Date` 로 되돌린 `runs`). */
export interface RunEditResult extends Omit<RunEditResponse, "run" | "runs"> {
  readonly run: ScheduledRun;
  readonly runs: readonly ScheduledRun[];
}

export interface RunRemovalResult extends Omit<RunRemovalResponse, "runs"> {
  readonly runs: readonly ScheduledRun[];
}

// ─────────────────────────────────────────────────────────────────────────────
// fetch 래퍼
// ─────────────────────────────────────────────────────────────────────────────

interface ApiErrorShape {
  readonly error: { readonly message?: unknown };
}

function extractMessage(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const candidate = (body as Partial<ApiErrorShape>).error;
  if (typeof candidate !== "object" || candidate === null) return null;
  const message = (candidate as { message?: unknown }).message;
  return typeof message === "string" ? message : null;
}

/**
 * 서버가 **응답한** 실패 — 문장(`message`)과 상태 코드(`status`)를 함께 든다.
 *
 * `Error` 를 상속하므로 `error.message` 만 보던 화면은 그대로 동작한다. 상태 코드를 싣는 이유는
 * "**지금은 할 수 없다**"(4xx — 서버가 판정해 거절했다: 이미 고정 · 지난 주 · 그사이 바뀜 …)와 "**실패했다**"(5xx)를
 * 화면이 다르게 그려야 하는 자리가 생겼기 때문이다(2026-12-08 "매주 고정" 확인창 — §4: 빨강은 실패 전용이고,
 * 거절 사유는 문장이라 14px 이상이어야 한다). 네트워크 실패는 응답이 없으므로 이 타입이 아니다(`fetch` 의
 * `TypeError` 가 그대로 올라간다) — 받는 쪽은 "이 타입이 아니면 실패" 로 읽으면 된다.
 */
export class ScheduleRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ScheduleRequestError";
    this.status = status;
  }
}

/**
 * 실패는 **`Error` 로** 접는다. 대부분의 화면(`ErrorState`)은 상태 코드가 아니라 "실패했다"만 알면
 * 되고, TanStack Query 의 `isError` 가 그대로 에러 UI 를 켠다. 서버가 응답한 실패는
 * `ScheduleRequestError`(상태 코드 포함)라, 거절과 실패를 갈라 그려야 하는 화면은 그것을 본다.
 */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined) headers.set("content-type", "application/json");

  const response = await fetch(path, {
    ...init,
    headers,
    // 세션 쿠키가 실려야 한다. 기본값이지만 의도를 남긴다.
    credentials: "same-origin",
  });

  const text = await response.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }

  if (!response.ok) {
    throw new ScheduleRequestError(
      extractMessage(body) ??
        `[schedule] 요청을 처리하지 못했습니다. (HTTP ${response.status})`,
      response.status,
    );
  }
  return body as T;
}

// ─────────────────────────────────────────────────────────────────────────────
// 파티
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 볼 수 있는 파티 목록 — 내 파티 먼저, 그 다음 공개 파티.
 *
 * ★ 파티는 **여러 개다.** 보스마다 같이 가는 사람이 다르기 때문이다.
 */
export async function fetchParties(): Promise<readonly Party[]> {
  const body = await request<PartiesResponse>("/api/schedule/parties");
  return body.parties;
}

export async function fetchParty(partyId: PartyId): Promise<Party> {
  const parties = await fetchParties();
  const party = parties.find((entry) => entry.partyId === partyId);
  if (party === undefined) {
    throw new Error(`[schedule] 파티를 찾을 수 없습니다: ${partyId}`);
  }
  return party;
}

/**
 * 그 파티의 구성원.
 *
 * ⚠️ **번호(`seatNo` ← `party_participants.member_no`)는 파티 단위다.**
 *    같은 사람이 파티마다 다른 번호를 갖고, 번호는 **연속이 아닐 수 있다**.
 */
export async function fetchPartyMembers(
  partyId: PartyId,
): Promise<readonly PartyMember[]> {
  if (partyId === "") return [];
  const body = await request<PartyMembersResponse>(
    `/api/schedule/parties/${encodeURIComponent(partyId)}/members`,
  );
  return body.members;
}

/**
 * 파티에 넣을 수 있는 사람 후보 — 본인 / 수락된 친구 / 같은 파티 구성원(게스트 포함).
 * 가용시간 열람 범위(`can_view_availability`)와 **같은 모집단**이다.
 */
export async function fetchPeoplePool(): Promise<readonly Person[]> {
  const body = await request<PeoplePoolResponse>("/api/schedule/people");
  return body.people;
}

// ─────────────────────────────────────────────────────────────────────────────
// 게스트 정리 — 숨기기 · 지우기 (2026-10-21)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 내 후보 모집단의 게스트마다 **숨기기·지우기가 되는지**와 지우면 사라지는 기록 수.
 * `available = false` 는 오류가 아니라 "DB 가 아직 준비 전" 이다(`GuestManageSnapshot`).
 */
export async function fetchGuestManage(): Promise<GuestManageSnapshot> {
  return request<GuestManageSnapshot>("/api/schedule/people/guests");
}

/**
 * 후보에서 숨기거나(`true`) 되돌린다(`false`). **기록은 건드리지 않는다.**
 * 응답은 갱신된 정리 상태 전체 — 그대로 캐시에 넣는다.
 */
export async function setGuestHidden(
  guestId: PersonId,
  hidden: boolean,
): Promise<GuestManageSnapshot> {
  return request<GuestManageSnapshot>(
    `/api/schedule/people/guests/${encodeURIComponent(guestId)}`,
    { method: "PATCH", body: JSON.stringify({ hidden }) },
  );
}

/** 게스트를 **지운다. 되돌릴 수 없다.** 서버가 기록 0건 · 내 것 · 미승계를 다시 확인한다. */
export async function deleteGuest(guestId: PersonId): Promise<GuestDeleteResult> {
  return request<GuestDeleteResult>(
    `/api/schedule/people/guests/${encodeURIComponent(guestId)}`,
    { method: "DELETE" },
  );
}

/** 이름이 비었을 때 구성원으로 만드는 표시명. 예) `우레푸 외 3명` */
export function summarizePartyName(memberNames: readonly string[]): string {
  if (memberNames.length === 0) return "새 파티";
  if (memberNames.length === 1) return memberNames[0];
  return `${memberNames[0]} 외 ${memberNames.length - 1}명`;
}

/**
 * 새 파티. **세션이 필요하다** — 서버가 401 로 거른다.
 *
 * ★ `guestNames` 로 **닉네임만 있는 사람도 함께 넣는다.** 상대가 아직 이 앱을 쓰지
 *   않아도 파티가 성립해야 한다는 것이 발주 요구였다. 게스트도 번호를 받고, 나중에
 *   초대 링크로 계정을 승계해도 그 번호는 유지된다 (§1.4).
 */
export async function createParty(input: CreatePartyInput): Promise<Party> {
  const body = await request<PartyResponse>("/api/schedule/parties", {
    method: "POST",
    body: JSON.stringify({
      name: input.name,
      memberPersonIds: input.memberPersonIds,
      guestNames: input.guestNames ?? [],
      /*
        ★ 같은 이름이 이미 있어도 **새 사람으로** 만들라고 한 이름만. 비면 서버가
          후보 안의 같은 이름 게스트를 재사용한다(2026-10-19 — `GuestNameInput` 주석).
      */
      forceNewGuestNames: input.forceNewGuestNames ?? [],
      // 순서가 곧 묶음 제목의 순서다(`익세 하대 하카`). 여기서 정렬하지 않는다.
      bossDifficultyIds: input.bossDifficultyIds ?? [],
    }),
  });
  return body.party;
}

/**
 * 파티 복사. → `POST /api/schedule/parties/{partyId}/copy`
 *
 * **본문이 없다.** 복사할 원본이 유일한 입력이고 그것은 경로에 있다 — 구성원·보스·
 * 분배를 본문으로 받으면 "보낸 값과 원본 값 중 어느 쪽이 이기나" 라는 답 없는 질문이
 * 생긴다(라우트 머리말).
 *
 * ⚠️ **런·클리어·수익은 따라오지 않는다**(발주 지시). 서버가 그 표들을 아예 건드리지
 *    않으며, 보장의 근거는 `schedule-repo.copyParty` 머리말의 표다.
 */
export async function copyParty(partyId: PartyId): Promise<Party> {
  const body = await request<PartyResponse>(
    `/api/schedule/parties/${encodeURIComponent(partyId)}/copy`,
    { method: "POST" },
  );
  return body.party;
}

/**
 * 파티 해체(터트리기). → `DELETE /api/schedule/parties/{partyId}`
 *
 * **만든 사람만** 할 수 있고, 서버는 행을 지우는 대신 보관 처리한다 — 이유는 라우트
 * 머리말에 있다(드랍 수익이 cascade 로 함께 죽는다). 호출자 입장에서는 삭제와 같다.
 *
 * 돌려받는 것이 없다. 바뀐 뒤의 목록은 화면마다 다르므로 무엇을 돌려줘도 절반은 다시
 * 조회해야 하고, 그럴 바에는 **무효화 한 번**이 정직하다.
 */
export async function archiveParty(partyId: PartyId): Promise<void> {
  await request<{ ok: true }>(
    `/api/schedule/parties/${encodeURIComponent(partyId)}`,
    { method: "DELETE" },
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 파티의 보스 목록 — "이 묶음은 익세 → 하대 → 하카를 돈다"
// ─────────────────────────────────────────────────────────────────────────────

/**
 * → `GET /api/schedule/parties/{id}/bosses`
 *
 * ⚠️ **비로그인도 200 이다.** 공개 파티라면 무엇을 도는 묶음인지 보여야 한다.
 *    볼 수 없는 파티는 404 이고, 마이그레이션 미적용이면 빈 배열이다(에러가 아니다).
 */
export async function fetchPartyBosses(
  partyId: PartyId,
): Promise<readonly PartyBoss[]> {
  if (partyId === "") return [];
  const body = await request<PartyBossesResponse>(
    `/api/schedule/parties/${encodeURIComponent(partyId)}/bosses`,
  );
  return body.bosses;
}

/**
 * 보스 목록 **전체 교체**(추가·삭제·순서 변경이 전부 이 하나다). **세션이 필요하다.**
 *
 * ★ 응답에 **파티가 함께 온다.** `name_is_custom = false` 인 파티는 저장과 동시에 제목이
 *   `익세 하대 하카 2인` 으로 다시 만들어지므로, 화면이 그 사실을 바로 반영해야 한다.
 * ★ 빈 배열은 "전부 지운다"이며 정상 입력이다.
 * ★ `durationMinutes` 를 **생략하면 기존 보스별 소요 시간이 보존된다**(DB 함수가
 *   delete 전에 스냅샷을 뜬다). 보스 **목록**만 저장하는 화면 — 보스를 고르거나 순서를
 *   바꾸는 창 — 은 보스당 소요 시간을 들고 있지 않으므로 **생략해야 한다.** 생략하지 않고
 *   빈칸을 채워 보내면 사용자가 건드리지도 않은 값이 저장할 때마다 날아간다.
 *   ⚠️ 세 가지가 **전부 다른 뜻**이다:
 *      · 필드 생략(`undefined`) → 보존
 *      · `[null, null, …]`      → **전부 지운다**(원소 null = 정하지 않음)
 *      · `[]`                   → 보스가 0개라는 뜻. 목록이 비어 있지 않으면 길이 불일치 400
 *   ⚠️ 2026-10-11 정정 — 이 문단의 처음 근거(*"구성원 편집처럼"*)가 지목한 코드 경로
 *      (`updatePartyRoster`)는 `party_bosses` 를 건드리지 않는다. 값이 날아가는 사건은
 *      실재하고 주체가 **그 창이 따로 보내는 이 호출**이다(경위:
 *      `schedule-repo.writePartyBosses` 머리말).
 */
export async function savePartyBosses(
  input: SetPartyBossesInput,
): Promise<PartyBossesSaveResponse> {
  return request<PartyBossesSaveResponse>(
    `/api/schedule/parties/${encodeURIComponent(input.partyId)}/bosses`,
    {
      method: "PUT",
      body: JSON.stringify({
        bossDifficultyIds: input.bossDifficultyIds,
        ...(input.durationMinutes !== undefined
          ? { durationMinutes: input.durationMinutes }
          : {}),
      }),
    },
  );
}

/**
 * 로스터 편집.
 *
 * ★ **빠진 번호는 비운 채로 두고 재사용하지 않는다** (§1.4).
 *   3번이 나가면 4번은 계속 4번이고, 새 사람은 `max + 1` 을 받는다.
 */
export async function updatePartyRoster(
  input: UpdatePartyRosterInput,
): Promise<readonly PartyMember[]> {
  const body = await request<PartyMembersResponse>(
    `/api/schedule/parties/${encodeURIComponent(input.partyId)}/members`,
    {
      method: "PUT",
      body: JSON.stringify({
        memberPersonIds: input.memberPersonIds,
        // 이름으로 넣을 게스트만. 이미 파티에 있는 게스트는 `memberPersonIds` 쪽이다.
        guestNames: input.guestNames ?? [],
        /* 동명이인으로 일부러 만들 이름. 비면 서버가 재사용한다(2026-10-19). */
        forceNewGuestNames: input.forceNewGuestNames ?? [],
        /*
          ★ **`undefined` 면 키 자체를 싣지 않는다.** `JSON.stringify` 가 알아서 빼 주며,
            그래야 서버가 "이름을 건드리지 말라"로 읽는다. `?? ""` 로 접으면 이름을 보내지
            않은 호출이 제목을 자동 제목으로 되돌려 버린다.
        */
        name: input.name,
      }),
    },
  );
  return body.members;
}

/**
 * **이 파티에 데려갈 내 캐릭터**를 정한다 (`party_participants.character_id`).
 *
 * ★ 바뀌는 것은 **내 행 하나**다. 서버가 세션으로 대상을 정하므로 "누구의"를 보낼 자리가
 *   없다 — 남이 어느 캐릭터로 갈지는 본인만 아는 정보다.
 * ★ `characterId: null` 은 지정 해제이며 정상 입력이다.
 * ★ 표시(`더저(메검메)`)는 저장 문자열이 아니라 **읽을 때 조합**된다 —
 *   `lib/domain/participant-label.ts` 가 그 규칙의 유일한 주인이다.
 */
export async function updateMyPartyCharacter(
  input: UpdatePartyCharacterInput,
): Promise<readonly PartyMember[]> {
  const body = await request<PartyMembersResponse>(
    `/api/schedule/parties/${encodeURIComponent(input.partyId)}/character`,
    {
      method: "PUT",
      body: JSON.stringify({ characterId: input.characterId }),
    },
  );
  return body.members;
}

/*
 * ═════════════════════════════════════════════════════════════════════════════
 * ★ 2026-09-28 — 가용 시간 조회·뮤테이션이 **통째로 없어졌다**
 * ═════════════════════════════════════════════════════════════════════════════
 * 발주 지시로 `일정 계획` 화면과 **겹침 보기**가 함께 삭제됐다. 여기 있던 것들:
 *   겹쳐보기 한 벌(`fetchAvailabilityBoard`) · 개인 구간 · 겹침 · 예외 목록 ·
 *   런 점유 · 요일 패턴 읽기/쓰기 · 교대 주기 · 방식 · 근무 프리셋과 배정 ·
 *   예외 생성/삭제. 대응하는 Route Handler(`/api/schedule/availability/**`)도
 *   같은 커밋에서 지웠다.
 *
 * ⚠️ **DB 표와 SQL 함수는 그대로 있다**(발주 결정 — 화면·코드만 걷어낸다).
 *    카톡 봇의 `!제외` · `!제외해제` 가 `availability_exceptions` 를 계속 쓰며,
 *    그쪽은 이 계층이 아니라 `server/schedule-repo.ts` 를 직접 부른다.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 보스 마스터
// ─────────────────────────────────────────────────────────────────────────────

/*
 * ★ `fetchBossCatalog()` 는 **없앴다.** 보스 마스터는 네트워크에서 오지 않고
 *   코드 상수(`@/lib/boss-master`)에서 온다 — 화면이 `getTrackedBossCatalog()` 를
 *   직접 부른다. 순서(최신 우선)와 일간 제외의 소유자는 여전히 하나다.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 보스 런(일정) — **파티에 속한다**
// ─────────────────────────────────────────────────────────────────────────────

function reviveRun(wire: ScheduledRunWire): ScheduledRun {
  return {
    ...wire,
    scheduledAt: wire.scheduledAt === null ? null : new Date(wire.scheduledAt),
  };
}

/** → `party_runs` (`(party_id, week_key, scheduled_at)` 인덱스). 보스 이름·가격은 코드 상수에서 붙는다. */
export async function fetchPartyRuns(
  partyId: PartyId,
  weekKey: WeekKey,
): Promise<readonly ScheduledRun[]> {
  if (partyId === "") return [];

  const query = new URLSearchParams({ weekKey });
  const body = await request<PartyRunsResponse>(
    `/api/schedule/parties/${encodeURIComponent(partyId)}/runs?${query.toString()}`,
  );
  return body.runs.map(reviveRun);
}

/**
 * 일정 등록. **세션이 필요하다.**
 *
 * ⚠️ `entryPartySize` 는 "실제로 몇 명이 입장했는가"이며 사용자가 고칠 수 있다(§1.3 D3).
 * ⚠️ `max_party` 초과는 **막지 않는다.** 소프트 상한이라 앱이 경고만 한다(§1.3 D5).
 */
export async function createPartyRun(
  input: CreateRunInput,
): Promise<ScheduledRun> {
  const runs = await createPartyRunBundle({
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
  if (run === undefined) {
    throw new Error("[schedule] 일정이 등록되지 않았습니다.");
  }
  return run;
}

/**
 * **묶음 등록** — 체크한 보스들을 시작 시각 하나로 **연달아** 잡는다.
 *
 * ★ 서버가 i 번째 보스를 `시작 + (앞 보스들의 소요 시간 합)` 에 놓는다. 여기서 시각을
 *   미리 벌려 보내지 않는 이유는, 배치 규칙이 두 곳에 생기면 화면 미리보기와 실제 저장이
 *   조용히 갈라지기 때문이다. 화면은 **같은 규칙으로 미리보기만** 그린다.
 * ⚠️ 2026-10-11 부터 **보스마다 길이가 다르다.** 미리보기도 `PartyBoss.durationMinutes`
 *    (`null` 이면 `DEFAULT_RUN_MINUTES`)를 누적해 그려야 저장 결과와 같아진다 —
 *    `개수 × 한 값` 으로 그리면 두 번째 보스부터 어긋난다.
 * ★ 배열 순서가 등록 순서이고, 그 순서대로 `run_no` 가 `max + 1` 로 붙는다 (§1.4).
 */
export async function createPartyRunBundle(
  input: CreateRunBundleInput & { readonly bundleId?: string },
): Promise<readonly ScheduledRun[]> {
  return (await registerPartyRunBundle(input)).runs;
}

/** 묶음 등록의 결과 — 만들어진 런 + 고정팟 결과(`fixed: true` 로 보냈을 때만). */
export interface RegisteredRunBundle {
  readonly runs: readonly ScheduledRun[];
  readonly fixedSlotId: string | null;
  readonly fixed: FixedSlotRegistration | null;
}

/**
 * 묶음 등록 — `createPartyRunBundle` 과 같은 요청이고 **응답을 버리지 않는** 쪽이다.
 *
 * 일정표 등록 창이 쓴다. 고정팟으로 잡았을 때 "다음 주도 잡혔다" · "고정은 저장되지 않았다" 를
 * 말하려면 런 목록 말고도 서버의 고정팟 결과가 필요하다.
 */
export async function registerPartyRunBundle(
  input: CreateRunBundleInput & {
    readonly bundleId?: string;
    readonly fixed?: boolean;
  },
): Promise<RegisteredRunBundle> {
  if (input.entryPartySize < 1) {
    throw new Error("[schedule] 파티 인원수는 1명 이상이어야 합니다.");
  }
  if (input.bossDifficultyIds.length === 0) {
    throw new Error("[schedule] 등록할 보스를 하나 이상 선택해 주세요.");
  }

  const payload: CreateRunBody = {
    bossDifficultyIds: [...input.bossDifficultyIds],
    scheduledAt: input.scheduledAt.toISOString(),
    durationMinutes: input.durationMinutes,
    /*
      보스별 길이. **생략이 정상**이고, 그때는 서버가 `party_bundle_bosses` 에서 읽어 접는다 —
      그래야 웹과 봇이 같은 값을 보고, 창이 깜빡 잊어도 틀린 시간으로 저장되지 않는다.
    */
    ...(input.bossDurationMinutes !== undefined
      ? { bossDurationMinutes: [...input.bossDurationMinutes] }
      : {}),
    entryPartySize: input.entryPartySize,
    participantPersonIds: input.participantPersonIds,
    // 캐릭터는 **필수**다. 서버가 소유·추적 여부를 다시 확인하고 아니면 400 을 준다.
    characterId: input.characterId,
    note: input.note,
    /*
      여러 주 반복(행으로 펼침). 보내지 않으면 서버 기본값 1(이번 한 번만)이다. 몇 주치인지는
      **화면이 정해 보낸다** — 서버가 임의로 늘리면 사용자가 만들지 않은 일정이 생긴다.
      "고정팟" 은 이 값이 아니라 아래 `fixed` 다(2026-12-08).
    */
    repeatWeeks: input.repeatWeeks,
    /*
      묶음. **생략이 정상**이고(그때는 파티의 기본 묶음), 일정표의 빈 칸은 언제나 보낸다 —
      사용자가 고른 것이 묶음이기 때문이다.
    */
    ...(input.bundleId === undefined ? {} : { bundleId: input.bundleId }),
    // 고정팟. 보낼 때만 싣는다 — 생략은 "한 번만" 이다.
    ...(input.fixed === true ? { fixed: true } : {}),
  };

  const body = await request<PartyRunResponse>(
    `/api/schedule/parties/${encodeURIComponent(input.partyId)}/runs`,
    { method: "POST", body: JSON.stringify(payload) },
  );
  return {
    runs: body.runs.map(reviveRun),
    // 옛 서버(필드 없음)와 섞여도 깨지지 않게 `?? null`.
    fixedSlotId: body.fixedSlotId ?? null,
    fixed: body.fixed ?? null,
  };
}

/** 파티 판 이어 잡기의 결과 — 런과 판(묶음) 요약을 `Date` 로 되돌린 것. */
export interface RegisteredRunSequence {
  readonly runs: readonly ScheduledRun[];
  readonly bundles: readonly RunSequenceBundle[];
}

/**
 * → `POST /api/schedule/runs/sequence` — **한 파티의 판(묶음)들을 이어서** 잡는다(2026-12-10).
 *
 * 보내는 것은 첫 시작 시각 · 판마다 (묶음 id, 그 판에서 잡을 보스) — 배열 순서 = 잡히는 순서 · 갈 사람
 * 부분집합이다. 판마다 보스 집합이 달라 보스는 판에 붙어 간다(`RunSequenceRound`). 내 캐릭터 · 소요 시간 ·
 * 1/n 분모는 서버가 판마다 등록 창과 같은 규칙으로 정하고, i 번째 판을 앞 판이 끝나는 시각에 놓는다.
 * 하나라도 거절되면 아무것도 만들지 않는다.
 */
export async function registerPartyRunSequence(input: {
  readonly scheduledAt: Date;
  readonly rounds: readonly RunSequenceRound[];
  /** 생략 = 지금 구성원 전원. */
  readonly participantPersonIds?: readonly string[];
}): Promise<RegisteredRunSequence> {
  const payload: RunSequenceBody = {
    scheduledAt: input.scheduledAt.toISOString(),
    rounds: input.rounds.map((round) => ({
      bundleId: round.bundleId,
      bossDifficultyIds: [...round.bossDifficultyIds],
    })),
    ...(input.participantPersonIds === undefined
      ? {}
      : { participantPersonIds: [...input.participantPersonIds] }),
  };
  const body = await request<RunSequenceResponse>(
    "/api/schedule/runs/sequence",
    { method: "POST", body: JSON.stringify(payload) },
  );
  return {
    runs: body.runs.map(reviveRun),
    bundles: body.bundles.map((bundle) => ({
      ...bundle,
      startsAt: new Date(bundle.startsAt),
      endsAt: new Date(bundle.endsAt),
    })),
  };
}

/**
 * → `DELETE /api/schedule/fixed-slots/{slotId}` — **고정 해제.**
 *
 * 서버가 규칙을 끝내고, 그 규칙이 만든 런 중 **아직 시작하지 않은 주**의 것을 치운다(클리어·드랍이
 * 붙은 런은 취소로 남는다). 지난 런과 기록은 그대로다. 몇 건을 치웠는지와 걸친 주차를 돌려준다.
 */
export async function endFixedSlot(
  slotId: string,
): Promise<FixedSlotEndResponse> {
  return request<FixedSlotEndResponse>(
    `/api/schedule/fixed-slots/${encodeURIComponent(slotId)}`,
    { method: "DELETE" },
  );
}

/**
 * → `POST /api/schedule/fixed-slots/preview` — "매주 고정" 확인창의 **미리보기**(쓰기 없음).
 *
 * 보내는 것은 화면 블록의 런 id 다. 서버가 그것을 **회차 전체로 펼쳐**(시간으로 이어진 덩어리 하나 — 내가 빠진
 * 보스 · 자정 너머 보스까지) 요일·시각 · 보스 · 참가자 · 보스별 명단 · 블록 밖 보스 · 흡수할 다음 회차 · 겹침에 막혀
 * 자동으로 잡히지 않을 다음 주(`nextWeekBlocked` — 5라운드 F1)를 돌려준다.
 * 같은 보스가 두 번 든 덩어리(조를 나눠 돌거나 연달아 두 번)는 400 이다.
 * 저장할 때는 응답의 `runIds` 와 확인창이 말한 값(`expected`)을 보낸다.
 */
export async function previewFixedSlotConversion(
  runIds: readonly RunId[],
): Promise<FixedSlotConvertPreview> {
  return request<FixedSlotConvertPreview>("/api/schedule/fixed-slots/preview", {
    method: "POST",
    body: JSON.stringify({ runIds }),
  });
}

/**
 * → `POST /api/schedule/fixed-slots` — **이미 잡힌 회차를 고정팟으로**(일정 상세 "매주 고정").
 *
 * 보내는 것은 **미리보기가 돌려준 `runIds`**(서버가 펼친 회차)와 **확인창이 말한 값**(`expected` — 요일·시각 ·
 * 기준 주차 · 참가자 id 목록 · 흡수할 런)이다. 서버가 다시 펼쳐 둘 다 같을 때만 규칙을 저장하고 그 런들에 찍고 다음
 * 주를 채운다(하나라도 다르면 409 — 확인창을 다시 열면 된다). 결과(`fixed`)는 등록 경로의 고정 결과와 같은
 * 모양이고, 결과 문구가 실제 날짜를 적도록 시각 · 기준 주차 · 흡수한 회차가 함께 온다.
 */
export async function convertRunsToFixedSlot(
  body: FixedSlotConvertRequest,
): Promise<FixedSlotConvertResponse> {
  return request<FixedSlotConvertResponse>("/api/schedule/fixed-slots", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 보스 묶음 — 한 파티 안의 "이 조합" (2단계, 2026-10-16)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * → `GET /api/schedule/parties/{id}/bundles` — 그 파티의 묶음 전부.
 *
 * ⚠️ **구성원만** 볼 수 있다(401/403). 묶음에는 분배 비율이 실리고 그것은 정산 값이다 —
 *    공개 파티의 "무엇을 도는가" 는 `fetchPartyBosses` 가 비로그인에게도 답한다.
 */
export async function fetchPartyBundles(
  partyId: PartyId,
): Promise<readonly PartyBundleWire[]> {
  if (partyId === "") return [];
  const body = await request<PartyBundlesResponse>(
    `/api/schedule/parties/${encodeURIComponent(partyId)}/bundles`,
  );
  return body.bundles;
}

/**
 * → `GET /api/schedule/bundles/mine` — **내 모든 파티의 활성 묶음.**
 *
 * 일정표의 빈 칸이 고르는 목록이고, 그래서 평평하다 — 파티를 고른 뒤 묶음을 고르는 2단이
 * 되면 고르는 횟수가 늘어난다(§1.1.1).
 */
export async function fetchMyBundles(): Promise<readonly BundleOptionWire[]> {
  const body = await request<MyBundlesResponse>("/api/schedule/bundles/mine");
  /*
    ★ `memberCharacters` 는 2026-12-10 에 더해진 칸이다. 롤백 · 배포 스큐로 **옛 서버 응답**이 오면 없다 — 타입은
      필수이므로 빈 지도로 접어 타입이 거짓말하지 않게 한다. 빈 지도면 파티 상세의 판 줄이 구성원 캐릭터 줄을
      그리지 않고 단건 참여자 줄이 파티 기본값으로 떨어질 뿐이다(`undefined` 를 읽으면 렌더 중에 터진다).
    ★ **값 모양까지 본다**(P1). 같은 날 값이 `string` 이던 모양이 있었다(그때 이름은 `memberCharacterNames`).
      값 하나라도 `{ name: string, isMain: boolean }` 이 아니면 지도 전체를 `{}` 로 접는다 — 반만 믿으면 판 줄에서
      사람이 빠지거나 본캐 여부를 지어내야 한다. 전부 버리면 예전(이 칸이 없던) 화면과 같은 글자가 나온다.
  */
  return body.bundles.map((bundle) =>
    isMemberCharacterMap(bundle.memberCharacters)
      ? bundle
      : { ...bundle, memberCharacters: {} },
  );
}

/** `BundleOptionWire.memberCharacters` 모양인가 — 객체이고, 값이 전부 `{ name: string, isMain: boolean }`. */
function isMemberCharacterMap(
  value: unknown,
): value is BundleOptionWire["memberCharacters"] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every(
    (entry: unknown) =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as { name?: unknown }).name === "string" &&
      typeof (entry as { isMain?: unknown }).isMain === "boolean",
  );
}

/**
 * 묶음 만들기 — `POST /api/schedule/parties/{id}/bundles`.
 *
 * 응답은 **바뀐 뒤의 목록 전체**다. 만들어진 하나만 돌려주면 화면이 목록에 끼워 넣어야
 * 하고(정렬 규칙이 두 벌이 된다), 자동 이름·번호는 서버가 정하므로 조립한 값은 곧 낡는다.
 */
export async function createPartyBundle(
  partyId: PartyId,
  body: SaveBundleBody,
): Promise<readonly PartyBundleWire[]> {
  const response = await request<PartyBundlesResponse>(
    `/api/schedule/parties/${encodeURIComponent(partyId)}/bundles`,
    { method: "POST", body: JSON.stringify(body) },
  );
  return response.bundles;
}

/**
 * 묶음 고치기 — `PATCH /api/schedule/bundles/{id}`.
 *
 * ⚠️ `PUT` 이 아니라 `PATCH` 다. **보낸 칸만 바뀐다** — 보스 목록을 빼면 보존이고(그래야
 *    분배만 고치는 저장이 보스를 지우지 않는다), 분배를 빼면 분배가 그대로다.
 */
export async function updatePartyBundle(
  bundleId: string,
  body: SaveBundleBody,
): Promise<readonly PartyBundleWire[]> {
  const response = await request<PartyBundlesResponse>(
    `/api/schedule/bundles/${encodeURIComponent(bundleId)}`,
    { method: "PATCH", body: JSON.stringify(body) },
  );
  return response.bundles;
}

/**
 * 묶음 **보관** — `DELETE /api/schedule/bundles/{id}`.
 *
 * ⚠️ 하드 삭제가 아니다. 과거 런이 그 묶음을 가리키고, 그 행이 "이 돈이 왜 이렇게
 *    나뉘었나" 를 설명한다(`archivePartyBundle` 머리말).
 */
export async function archivePartyBundle(
  bundleId: string,
): Promise<readonly PartyBundleWire[]> {
  const response = await request<PartyBundlesResponse>(
    `/api/schedule/bundles/${encodeURIComponent(bundleId)}`,
    { method: "DELETE" },
  );
  return response.bundles;
}

// ─────────────────────────────────────────────────────────────────────────────
// 참가 신청 — **어느 캐릭터로 가는지**를 함께 보낸다
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 일정에 데려갈 수 있는 내 캐릭터(추적 대상만 — §2.1.1).
 * → `GET /api/schedule/characters` (**우리 DB 만 읽는다. 넥슨 호출 0건.**)
 *
 * ⚠️ 비로그인은 서버가 401 이다. 화면은 세션이 있을 때만 이 쿼리를 켠다.
 */
export async function fetchMyRunCharacters(): Promise<
  readonly RunCharacterOption[]
> {
  const body = await request<RunCharactersResponse>("/api/schedule/characters");
  return body.characters;
}

/**
 * 참가 신청 / 캐릭터 변경. **세션이 필요하다.**
 *
 * ★ 이 경로는 **본인 행만** 바꾼다. 일정 상세에서 파티원 줄까지 고치는 것은
 *   `changeRunParticipantCharacter` 이고, 클리어 판정은 둘이 같다.
 */
export async function saveRunSignup(
  input: SaveRunSignupInput,
): Promise<readonly RunParticipant[]> {
  const body = await request<RunSignupResponse>(
    `/api/schedule/runs/${encodeURIComponent(input.runId)}/signup`,
    {
      method: "PUT",
      body: JSON.stringify({
        characterId: input.characterId,
        status: input.status,
      }),
    },
  );
  return body.participants;
}

/**
 * 일정 상세에서 그 참가자에게 고를 수 있는 캐릭터. **세션이 필요하다.**
 * → `GET /api/schedule/runs/participant-character` (우리 DB 만 읽는다. 넥슨 호출 0건.)
 */
export async function fetchRunParticipantCharacters(
  runIds: readonly RunId[],
  participantId: string,
): Promise<readonly RunCharacterCandidate[]> {
  const query = new URLSearchParams({
    runIds: runIds.join(","),
    participantId,
  });
  const body = await request<RunCharacterCandidatesResponse>(
    `/api/schedule/runs/participant-character?${query.toString()}`,
  );
  return body.characters;
}

/**
 * 이 일정에서 그 사람이 데려가는 캐릭터를 바꾼다(나 + 같은 파티원).
 *
 * ⚠️ 클리어가 붙어 있으면 **409** 로 거절될 수 있고 문구는 서버가 한국어로 준다.
 *    `request()` 가 그 문구를 `Error.message` 로 올린다.
 */
export async function changeRunParticipantCharacter(
  input: ChangeRunParticipantCharacterBody,
): Promise<ChangeRunParticipantCharacterResult> {
  return request<ChangeRunParticipantCharacterResult>(
    "/api/schedule/runs/participant-character",
    { method: "PUT", body: JSON.stringify(input) },
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 일정 수정 · 취소/삭제
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 일정 수정(부분 수정). **세션이 필요하다.**
 *
 * ★ **`runNo` 를 보낼 자리가 없다** (§1.4 — 번호는 재부여하지 않는다).
 * ★ `scheduledAt: null` 은 **시각 미정으로 되돌린다**는 뜻이고 `undefined`(안 보냄)와
 *   다르다. 두 값을 접으면 "메모만 고치려다 시각이 지워지는" 사고가 난다.
 * ★ `cancelled: false` 만 받는다 = **취소 되돌리기.** 취소는 `removePartyRun` 하나가
 *   소유한다 — 같은 일을 두 경로가 하면 반드시 갈라진다.
 *
 * ⚠️ 서버가 **409** 로 거절하는 두 경우가 있고, 문구는 서버가 한국어로 준다.
 *    (취소된 런 수정 · 클리어가 붙은 런의 주차 이동) `request()` 가 그 문구를 그대로
 *    `Error.message` 로 올리므로 화면은 그것을 보여 주기만 하면 된다.
 */
export async function updatePartyRun(
  input: UpdateRunInput,
): Promise<RunEditResult> {
  const { runId, scheduledAt, ...rest } = input;
  const payload: Record<string, unknown> = { ...rest };
  if (scheduledAt !== undefined) {
    payload.scheduledAt =
      scheduledAt === null ? null : scheduledAt.toISOString();
  }

  const body = await request<RunEditResponse>(
    `/api/schedule/runs/${encodeURIComponent(runId)}`,
    { method: "PATCH", body: JSON.stringify(payload) },
  );
  return {
    ...body,
    run: reviveRun(body.run),
    runs: body.runs.map(reviveRun),
  };
}

/**
 * 일정 **취소 또는 삭제**. 어느 쪽인지는 **서버가 판정한다.**
 *
 * ★ 클라이언트가 "클리어 붙었나요?" 를 먼저 묻고 다시 부르는 왕복을 만들지 않는다.
 *   그 사이에 같이 간 사람이 클리어를 체크하면 판정이 뒤집히고, 클라이언트는 이미 틀린
 *   답을 들고 있다. 무엇을 했는지는 응답의 `outcome` 이 말하고, 화면은 그것을 그대로
 *   사용자에게 옮긴다.
 */
export async function removePartyRun(runId: RunId): Promise<RunRemovalResult> {
  const body = await request<RunRemovalResponse>(
    `/api/schedule/runs/${encodeURIComponent(runId)}`,
    { method: "DELETE" },
  );
  return { ...body, runs: body.runs.map(reviveRun) };
}

/**
 * → `POST /api/schedule/runs/remove-many` — 묶음 삭제.
 *
 * ★ 낱개 삭제와 **같은 판정**을 서버가 한다. 수익 기록이 붙은 일정은 묶음에서도 삭제되지
 *   않고 취소로 남으며, 그 수를 따로 세어 돌려준다.
 */
export async function removePartyRuns(
  runIds: readonly RunId[],
): Promise<BulkRunRemovalResponse> {
  return request<BulkRunRemovalResponse>("/api/schedule/runs/remove-many", {
    method: "POST",
    body: JSON.stringify({ runIds }),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 분배 배율 (share)
//
// 발주 지시(2026-08-19): "파티 설정할때 분배 배율 설정하는 칸도 있어야함.
//   단순히 2인이면 1:1 이 아니라 스펙에 차이나는 사람끼리 1:2 분배 하는경우도있음"
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 이 일정의 분배 배율 한 벌. **세션이 필요하다** — 금전 약정이라 공개면이 아니다.
 *
 * ★ 응답 그대로가 캐시 값이다(`queryKeys.db.runs.detail(runId)`). 조립하지 않는다.
 */
export async function fetchRunShares(runId: RunId): Promise<RunSharesPayload> {
  return request<RunSharesPayload>(
    `/api/schedule/runs/${encodeURIComponent(runId)}/shares`,
  );
}

/**
 * 사용자 지정 배율 저장. **가중치를 보낸다 — 퍼센트가 아니다.**
 *
 * ★ 만분율 환산(`1 : 2` → `3333 : 6667`)과 잔돈 배분은 **DB `distribute_meso()`** 가
 *   한다. 여기서 반올림하면 그 규칙이 두 벌이 되어 카톡 봇과 답이 갈라진다.
 * ★ 화면의 소수 입력(`33.33`)은 `RUN_SHARE_WEIGHT_SCALE`(100)을 곱해 정수로 만들어
 *   보낸다. 비율은 배율에 불변이라 결과가 같고, DB 함수가 정수 배열만 받는다.
 */
export async function saveRunShares(
  runId: RunId,
  weights: readonly RunShareWeightInput[],
): Promise<RunSharesPayload> {
  return request<RunSharesPayload>(
    `/api/schedule/runs/${encodeURIComponent(runId)}/shares`,
    {
      method: "PUT",
      body: JSON.stringify({ weights }),
    },
  );
}

/**
 * 균등으로 되돌리기.
 *
 * 지우는 대상은 일정이 아니라 **사용자 지정 배율**이다 — `share_mode` 가 `auto_equal`
 * 로 돌아가 참가자가 바뀔 때마다 균등 재계산이 다시 붙는다.
 */
export async function resetRunShares(runId: RunId): Promise<RunSharesPayload> {
  return request<RunSharesPayload>(
    `/api/schedule/runs/${encodeURIComponent(runId)}/shares`,
    { method: "DELETE" },
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 파티 분배 설정 — **분배는 파티의 성질이다** (2026-08-19 발주자)
// ─────────────────────────────────────────────────────────────────────────────
//
// 위 `fetchRunShares` 3종과 **같은 계산**을 부르지만 대상이 런이 아니라 파티다. DB 는
// 원래부터 파티에 저장하고 있었고(마이그레이션 `20260819200000`), 화면의 입구만 파티
// 설정으로 옮겼다. 런 3종은 아무 화면도 부르지 않는다 — 그쪽 주석 참고.

/** 이 파티의 분배 설정. **세션 + 파티 구성원**만 받는다(금전 약정이라 공개면이 아니다). */
export async function fetchPartyShares(
  partyId: PartyId,
): Promise<PartySharesPayload> {
  return request<PartySharesPayload>(
    `/api/schedule/parties/${encodeURIComponent(partyId)}/shares`,
  );
}

/**
 * 사용자 지정 배율 저장. **가중치를 보낸다 — 퍼센트가 아니다.**
 *
 * 만분율 환산(`1 : 2` → `3333 : 6667`)과 잔돈 배분은 DB `distribute_meso()` 가 한다.
 * 화면의 소수 입력(`33.33`)은 `RUN_SHARE_WEIGHT_SCALE`(100)을 곱해 정수로 보낸다.
 */
export async function savePartyShares(
  partyId: PartyId,
  weights: readonly RunShareWeightInput[],
): Promise<PartySharesPayload> {
  return request<PartySharesPayload>(
    `/api/schedule/parties/${encodeURIComponent(partyId)}/shares`,
    { method: "PUT", body: JSON.stringify({ weights }) },
  );
}

/** 균등으로 되돌리기. 비율을 지우고 `share_mode` 를 `auto_equal` 로 돌린다. */
export async function resetPartyShares(
  partyId: PartyId,
): Promise<PartySharesPayload> {
  return request<PartySharesPayload>(
    `/api/schedule/parties/${encodeURIComponent(partyId)}/shares`,
    { method: "DELETE" },
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 이번 주 시간표 — **내가 가는 런만** (현황 › 이번주 일정)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * → `GET /api/schedule/timetable?weekKey=…`
 *
 * ★ `scheduledAt` 은 **ISO 문자열 그대로** 둔다. 시간표는 KST 요일·시각으로만 격자를
 *   그리고 그 변환은 렌더 시점에 한 번 일어난다 — 여기서 `Date` 로 되살리면 서버 렌더와
 *   클라이언트 렌더가 서로 다른 객체를 들고 같은 값을 두 번 계산하게 된다.
 */
export async function fetchMyTimetable(
  weekKey: WeekKey,
): Promise<readonly TimetableRun[]> {
  const query = new URLSearchParams({ weekKey });
  const body = await request<TimetableResponse>(
    `/api/schedule/timetable?${query.toString()}`,
  );
  return body.runs;
}
