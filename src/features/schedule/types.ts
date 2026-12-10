/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 일정 화면의 **분배 배율(share)** 계약 — Route Handler ↔ 브라우저 공용 타입
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-08-19): *"파티 설정할때 분배 배율 설정하는 칸도 있어야함. 단순히
 * 2인이면 1:1 이 아니라 스펙에 차이나는 사람끼리 1:2 분배 하는경우도있음"*
 *
 * ── 왜 `types/domain.ts` 가 아니라 여기인가 ─────────────────────────────────
 * 분배 배율은 일정 화면 하나만 쓰는 **기능 지역 계약**이고, 도메인 타입
 * (`ScheduledRun` · `RunParticipant`)에 필드를 더하면 대시보드·수익·봇까지 전부
 * 영향을 받는다. 배율은 별도 조회(`GET .../shares`)로 따로 오므로 도메인 타입을
 * 넓히지 않는다.
 *
 * ── 왜 `weight`(가중치)로 주고받는가 — **퍼센트가 아니다** ──────────────────
 * 사용자가 실제로 아는 것은 "쟤랑 나랑 1 : 2" 이지 "33.33% : 66.67%" 가 아니다.
 * 퍼센트를 직접 받으면 합 100 을 **사람이 맞춰야** 하고, 6인 파티에서 1/3 처럼
 * 나누어떨어지지 않는 비율은 사람 손으로 절대 맞출 수 없다(33+33+34 를 매번 고민하게
 * 된다). 가중치는 합계 제약이 없으므로 그 실패가 아예 존재하지 않는다.
 *
 * ── 잔돈은 **DB 가 나눈다.** TS 에서 반올림하지 않는다 ──────────────────────
 * 가중치 → `share_bp`(만분율) 환산도, pot → 개인 수령액 환산도 전부
 * `public.distribute_meso()`(최대잉여법) 한 구현이 한다. 웹과 카톡 봇(`!결정석`)과
 * 주간 집계 뷰가 **같은 답**을 내야 하기 때문이다 — 화면이 1/n 을 다시 적었다가
 * 실제 약정과 다른 금액을 말한 사고가 이 저장소에서 이미 두 번 있었다
 * (`run-drop-dialog.tsx` · `scheduled-run-list.tsx` 의 같은 주석).
 */

import type { CharacterBossMinutes } from "@/lib/domain/boss-duration-estimate";
import type {
  GuestManageState,
  PartyMemberBrief,
  RunParticipant,
  WeekKey,
} from "@/types/domain";

import type { FixedSlotEndReason } from "./lib/fixed-slot";

/**
 * 가중치를 정수로 실어 보내기 위한 배율.
 *
 * 입력칸은 소수 두 자리까지 받는다(`33.33 : 66.67` 을 그대로 쓸 수 있어야 하고,
 * 저장된 `share_bp` 를 되읽으면 정확히 그 모양이 된다). 그런데
 * `distribute_meso(p_weights integer[])` 는 **정수 배열**이라 소수를 담을 자리가 없다.
 * → 화면이 100 을 곱해 정수로 만들어 보낸다. 비율은 배율에 불변이므로 결과는 같다.
 */
export const RUN_SHARE_WEIGHT_SCALE = 100;

/** 가중치 하나가 가질 수 있는 최댓값(스케일 적용 후). 폭주한 입력을 서버가 끊는다. */
export const RUN_SHARE_WEIGHT_MAX = 1_000_000;

/** 분배 화면이 그리는 참가자 한 줄. */
export interface RunShareParticipantWire {
  readonly signupId: string;
  /** `party_participants.id` — `set_run_shares` 가 요구하는 키다. */
  readonly participantId: string;
  /**
   * 화면·카톡에서 사람을 가리키는 **관리 번호** (§1.4).
   * 재부여하지 않으므로 연속이 아닐 수 있고, 그게 정상이다.
   */
  readonly seatNo: number;
  readonly displayName: string;
  readonly isGuest: boolean;
  readonly status: RunParticipant["status"];
  readonly characterName: string | null;
  /**
   * 저장된 분배 비율(만분율, 10000 = 100%).
   *
   * `null` 은 **"아직 서버가 계산하지 않았다"** 이다 — 낙관적 반영 중에만 나타난다.
   * 0 과 다르다: 0 은 "이 사람 몫이 없다"는 확정된 사실이다.
   */
  readonly shareBp: number | null;
  /**
   * 이 사람이 실제로 받는 메소. **DB `distribute_meso` 가 낸 값 그대로**다.
   *
   * `null` 이면 (a) 결정석 가격 미확인(§1.3 D4) 또는 (b) 낙관적 반영 중이라 아직
   * 계산되지 않음. 어느 쪽인지는 `RunSharesPayload.potMeso` / `isEstimating` 이 가른다.
   */
  readonly amountMeso: number | null;
}

/** `GET`/`PUT`/`DELETE /api/schedule/runs/{runId}/shares` 의 공통 응답 본문. */
export interface RunSharesPayload {
  readonly runId: string;
  readonly partyId: string;
  readonly weekKey: string;
  /**
   * `auto_equal` = 참가자가 바뀌면 균등 재계산 / `manual` = 사용자 지정 비율 보존.
   * 사용자가 한 번이라도 비율을 저장하면 `set_run_shares` 가 `manual` 로 바꾼다.
   */
  readonly shareMode: "auto_equal" | "manual";
  /** 1/n 의 분모 = 실제 입장 인원 (§1.3 D3). 사용자가 일정 수정에서 고칠 수 있다. */
  readonly entryPartySize: number;
  /**
   * 파티 전체가 받는 총액 = `party_size × floor(솔로가 / party_size)`.
   * **게임 규칙이라 우리가 못 바꾼다.** 가격 미확인이면 `null`(0 이 아니다 · §1.3 D4).
   */
  readonly potMeso: number | null;
  /** `going` 이 아닌 사람도 포함한다 — 화면이 "왜 이 사람은 칸이 잠겼는지"를 말해야 한다. */
  readonly participants: readonly RunShareParticipantWire[];
  /**
   * 낙관적으로 먼저 반영된 상태인가. `true` 면 `shareBp` · `amountMeso` 가 아직
   * 서버 값이 아니며(대개 `null`), 화면은 그 자리를 "계산 중"으로 그린다.
   *
   * ★ 화면이 금액을 **지어내지 않기 위한** 필드다. 사용자가 방금 입력한 가중치는
   *   즉시 보여 줄 수 있지만(그건 사용자가 친 값 그대로다), 메소는 DB 가 나눈다.
   */
  readonly isEstimating?: boolean;
}

/**
 * 파티 분배 설정 한 벌 — **분배는 파티의 성질이다**(2026-08-19 발주자).
 *
 * 런 단위 `RunSharesPayload` 와 달리 pot·보스·입장 인원이 없다. 여기서 정하는 것은
 * "이 파티는 어떤 비율로 나누는가" 하나뿐이고, 그 비율이 결정석과 드랍 정산 양쪽에
 * 그대로 쓰인다(`run_drops.share_mode` 기본값이 `party_default` 라 같은 뷰를 탄다).
 */
export interface PartySharesPayload {
  readonly partyId: string;
  /** `auto_equal` = 균등 / `manual` = 사용자 지정 비율. */
  readonly shareMode: "auto_equal" | "manual";
  readonly participants: readonly PartyShareParticipantWire[];
}

/** 파티 분배 화면의 한 줄. */
export interface PartyShareParticipantWire {
  readonly participantId: string;
  /** 파티 안 관리 번호(§1.4). 카톡에서 `1번` 으로 부르는 그 번호다. */
  readonly seatNo: number;
  readonly displayName: string;
  /** 저장된 만분율. `null` 이면 아직 정하지 않았다(= 균등). */
  readonly shareBp: number | null;
}

/** `PUT .../shares` 요청 본문 한 줄. `weight` 는 이미 100 이 곱해진 정수다. */
export interface RunShareWeightInput {
  readonly participantId: string;
  readonly weight: number;
}

/** `PUT .../shares` 요청 본문. */
export interface SetRunSharesBody {
  readonly weights: readonly RunShareWeightInput[];
}

// ─────────────────────────────────────────────────────────────────────────────
// 이번 주 시간표 — **내가 가는 런만** (현황 › 이번주 일정)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 시간표 블록 하나 = 내가 가는 런 한 건.
 *
 * ── 왜 `types/domain.ts` 가 아니라 여기인가 ─────────────────────────────────
 * `ScheduledRun` 은 **파티가 소유한 일정**이고 이것은 **내가 가는 일정**이라, 같은 행을
 * 보더라도 관점이 다르다(여기에는 "내가 데려가는 캐릭터"가 있고 파티 명단이 없다).
 * 도메인 타입에 필드를 더하면 대시보드·수익·봇이 전부 따라 움직이므로 넓히지 않는다.
 *
 * ★ 시각은 **ISO 문자열**이다. JSON 경계를 넘고, 격자 좌표로의 변환은 렌더 시점에
 *   한 번만 일어난다.
 */
export interface TimetableRun {
  readonly runId: string;
  readonly partyId: string;
  /**
   * ★ **이 런이 속한 보스 묶음.** 시간표 블록을 끊는 축이며(`lib/domain/run-grouping.ts`
   *   의 `sameBundle`), 같은 파티의 다른 조합이 한 블록으로 합쳐지지 않게 하는 유일한
   *   값이다. `null` = 묶음이 지워진 과거 런 — 그때는 파티로 끊는다(적용 전과 같다).
   */
  readonly bundleId: string | null;
  /** 묶음 이름. 상세 창이 "어느 조합인가"를 적는 데 쓴다. 묶음이 없으면 `null`. */
  readonly bundleName: string | null;
  /** 파티 이름. 블록에 그대로 적는다(발주 요구). */
  readonly partyName: string;
  /** 방+주차 번호(§1.4). 방에 안 묶인 파티는 `null` 이며 정상이다. */
  readonly partyNo: number | null;
  readonly scheduledAt: string;
  readonly durationMinutes: number;
  /** 보스 얼굴을 고르는 키. `BossIcon` 이 이 값을 받는다. */
  readonly bossDifficultyId: string;
  readonly difficulty: "easy" | "normal" | "chaos" | "hard" | "extreme";
  readonly bossKoreanName: string;
  /** `boss_difficulties.short_name`. 블록이 좁을 때 쓰며 없을 수 있다. */
  readonly shortName: string | null;
  /** **내가 데려가는 캐릭터.** 런 지정이 없으면 파티 기본값으로 떨어진다. */
  readonly characterName: string | null;
  /**
   * 그 캐릭터의 id. **런이 끝난 뒤 그 캐릭터만 동기화**하기 위해 필요하다
   * (발주 지시 2026-08-21: *"각 보스시간이 끝나고 그 캐릭을 동기화 돌리는게 좋을듯"*).
   * 이름으로는 넥슨을 부를 수 없다 — 키를 고르는 것도, 스케줄러를 읽는 것도 id 기준이다.
   */
  readonly characterId: string | null;
  /**
   * **이 캐릭터가 이번 주기에 이 보스를 깼는데 그 클리어가 이 일정의 것이 아니다** — 일정 날짜보다
   * 먼저 깼거나, 다른 일정에 붙어 있다.
   *
   * ★ `clearedAt` 이 영영 안 채워지는 런을 가르는 값이다. 동기화가 날짜를 보기 시작하면서
   *   (`pickRunLinkForClear`) 이런 런이 생겼고, 가르지 않으면 `usePostRunSync` 가 "끝났는데 클리어가
   *   안 붙었다" 고 보고 그 주 내내 15분마다 넥슨을 부른다. 같은 캐릭터는 그 보스를 이번 주기에 다시
   *   깰 수 없으므로 부를 이유가 없다.
   * ⚠️ 같은 날 먼저 깬 행은 `false` 다 — 다음 동기화가 이 일정에 붙일 행이기 때문이다.
   */
  readonly characterAlreadyCleared: boolean;
  /**
   * ★ ═══════════════════════════════════════════════════════════════════════
   *   **내 참가 행에 실제로 박혀 있는 캐릭터** — `run_signups.character_id` 그 컬럼.
   *   ═══════════════════════════════════════════════════════════════════════
   *
   * 위 `characterId` 와 **다르다.** 저쪽은 `coalesce(런 지정, 파티 기본값)` 으로 떨어진
   * **표시용** 값이고, 이것은 떨어뜨리지 않은 **원본**이다. 둘을 한 필드로 합치면 안 되는
   * 이유가 이번 결함 전체다(발주 신고 2026-10-16):
   *
   *   · 클리어를 일정에 붙이는 두 경로(`sync-scheduler.loadRunLinks` 의
   *     `(캐릭터, 보스, 주차)` 조회 · `income-repo.setRunClear`)는 **이 컬럼만** 읽는다.
   *   · 화면은 폴백된 값을 그리므로 캐릭터가 멀쩡히 보인다.
   *   → 그래서 "넥슨도 깼다고 하고 수익도 들어왔는데 이 일정만 클리어가 안 되는" 상태가
   *     **아무 표시 없이** 영원히 유지됐다.
   *
   * `null` 이면 그 사실을 화면이 말해야 한다(§4 — 주황 경고, 문장은 ink).
   * 등록 경로는 2026-10-16 부터 파티 기본값을 복사해 채우므로(`createPartyRuns`)
   * 새 일정에서는 더 이상 생기지 않는다 — 남은 것은 과거 행뿐이다.
   */
  readonly signupCharacterId: string | null;
  /**
   * **내가** 이 런을 클리어한 시각(ISO). 안 잡았으면 `null`.
   *
   * 발주 지적(2026-08-21): *"방금 클리어까지 찍히는게 보이는데 일정은 클리어 연동이
   * 안되네?"*. 연동 자체는 되고 있었다 — 넥슨 동기화가 `boss_clears.run_id` 를 채워
   * 런에 붙인다(R5-G). **시간표가 그 사실을 그리지 않았을 뿐이다.**
   *
   * ★ **남의 클리어가 아니라 내 것**이다. 같은 런을 파티원 각자가 클리어하므로
   *   `boss_clears` 에는 여러 행이 생기는데, 시간표는 "내가 갈 곳"을 묻는 화면이라
   *   답도 "내가 잡았나"여야 한다.
   */
  readonly clearedAt: string | null;
  /**
   * 이 런의 **참가자 전원**. `going` 이 아닌 사람도 담는다.
   *
   * 발주 지시(2026-08-20): *"클릭하면 저 보스에 대한 상세 모달을 여는걸로 (…) 파티 이름,
   * 파티원, 내 캐릭터 등등 전부다 보여주는식으로"*.
   *
   * ★ **파티 명단이 아니라 그 런의 명단이다.** 5명이 한 방에 있어도 그중 3명만 보스를
   *   갈 수 있다(발주자 2026-08-20: *"파티 = 보스파티 가 아니고"*). 그래서 여기 담기는
   *   것은 `run_signups` 이며, 신청 자체를 하지 않은 파티원은 애초에 행이 없다.
   * ★ 불참(`declined`)도 담는 이유: 모달이 "누가 안 오는가"를 말할 수 있어야 한다.
   *   빠진 사람과 불참을 누른 사람은 다른 사실이다.
   */
  readonly participants: readonly TimetableParticipant[];
  /**
   * ★ **이 런을 만든 고정팟 규칙**(2026-12-08) — 규칙이 **활성일 때만** non-null 이다.
   *
   * 해제된 규칙의 과거 런은 `party_runs.fixed_slot_id` 가 남아 있어도 `null` 로 내려간다 —
   * "고정" 배지는 "앞으로도 매주 잡힌다" 는 약속이라, 끝난 약속에 붙이면 거짓말이다.
   * 블록 배지 · 상세 창의 `고정 해제` 가 이 값 하나를 본다.
   */
  readonly fixedSlot: FixedSlotBrief | null;
}

/**
 * 고정팟 규칙 한 줄의 화면 모양 — `party_fixed_slots` 의 **활성** 행(2026-12-08).
 *
 * 시각은 **KST 목요일 00:00 기준**이다(`lib/fixed-slot.ts` 머리말). `dayOffset` 0 이 목요일이라
 * ISO 요일과 3칸 어긋난다 — 라벨은 반드시 `describeFixedSlot` 으로 만든다.
 */
export interface FixedSlotBrief {
  readonly id: string;
  /** KST 목요일 00:00 으로부터의 날 수(목=0 … 수=6). */
  readonly dayOffset: number;
  /** 그날 KST 00:00 으로부터의 분(0~1439). */
  readonly startMinute: number;
}

/**
 * 고정팟이 **자동으로 잡지 못한 회차** 하나(2026-12-08 2라운드) — `party_fixed_slots.last_skipped_week_key`
 * · `last_skip_reason`. 서버가 **이번 주 이상일 때만** 싣는다(`toFixedSlotSkipNote`).
 */
export interface FixedSlotSkipNote {
  /** 건너뛴 회차의 주차 키. 화면은 그 회차의 날짜(`M/d`)로 적는다(`describeFixedSlotSkip`). */
  readonly weekKey: WeekKey;
  /** 사람이 읽는 우리 문장(겹침 409 · 캐릭터 없음 · 일시 오류 등). */
  readonly reason: string;
}

/** `/parties` 묶음 카드의 고정팟 한 줄 — 규칙 + 마지막으로 못 잡은 회차. */
export interface FixedSlotBundleBrief extends FixedSlotBrief {
  readonly lastSkip: FixedSlotSkipNote | null;
}

/** `DELETE /api/schedule/fixed-slots/{slotId}` 의 응답 본문. */
export interface FixedSlotEndResponse {
  readonly slotId: string;
  readonly partyId: string;
  /** 이 요청 전에 이미 해제돼 있었다(멱등 — 그래도 남은 앞으로의 런은 치운다). */
  readonly alreadyEnded: boolean;
  /** 지운 런 수. 클리어·드랍 기록이 없던 앞으로의 런이다. */
  readonly deletedCount: number;
  /** 기록이 붙어 있어 지우지 않고 취소한 런 수(`applyRunRemoval` 규칙). */
  readonly cancelledCount: number;
  /** 치운 런들이 걸친 주차 — 화면이 그 주차들의 시간표를 무효화한다. */
  readonly weekKeys: readonly WeekKey[];
}

/**
 * `POST /api/schedule/fixed-slots/preview` 의 응답 본문 — "매주 고정" 확인창이 **누르기 전에** 보여 주는
 * 것(2026-12-08 2라운드 · 3라운드 · 4라운드). 쓰기는 없다.
 *
 * ★ 화면 블록은 회차의 일부일 수 있다(내가 빠진 보스는 시간표에 없고, 자정 · 목 00:00 에서 블록이
 *   끊긴다 — 교차 검증 D1 · D2). 그래서 서버가 회차를 **펼친 결과**를 돌려주고, 화면은 저장할 때
 *   `runIds` 와 확인창이 말한 값(`FixedSlotConvertExpected`)을 그대로 보낸다 — 서버는 다시 펼쳐 둘 다 같을
 *   때만 저장한다.
 * ★ 요일·시각과 보스는 이 회차에서 나온 **서버의 값**이다. 확인창은 화면 블록에서 다시 계산하지 않는다.
 */
export interface FixedSlotConvertPreview {
  /** 펼친 회차의 런 — 시작 시각순. 저장 요청 본문의 `runIds` 가 이것이다. */
  readonly runIds: readonly string[];
  /**
   * 회차의 가장 이른 시작(ISO). 확인창의 해제 문장이 "이 일정까지 지워진다" 를 말할지 고르는 데 쓴다
   * (3라운드 E5 — 이미 시작한 회차는 해제가 지우지 않는다).
   */
  readonly startsAt: string;
  /** 규칙의 요일(KST 목요일 00:00 으로부터의 날 수). */
  readonly dayOffset: number;
  /** 규칙의 시각(그날 KST 00:00 으로부터의 분). */
  readonly startMinute: number;
  /** 첫 회차 키 — 회차의 가장 이른 시작이 속한 주. 다음 자동 생성 날짜를 적는 데 쓴다. */
  readonly anchorWeekKey: WeekKey;
  /** 매주 잡힐 보스(런 순서). 개수가 확인창의 "보스 N개" 다. */
  readonly bossDifficultyIds: readonly string[];
  /**
   * 저장될 참가자(`going` 합집합 ∩ 지금 구성원)의 사람 id — **정렬된** 목록. 확인창의 "참가자 M명" 이 이 길이이고,
   * 저장 요청의 `expected.participantPersonIds` 로 그대로 돌아온다(4라운드 D6 — 수만 맞춰서는 한 명이 빠지고 다른
   * 한 명이 들어온 것을 놓친다).
   */
  readonly participantPersonIds: readonly string[];
  /**
   * 보스별 `going` 명단(런 순서). 같은 보스 두 번은 미리보기 앞에서 400 이라 보스 id 가 겹치지 않는다.
   * `names` 는 `party_participants.display_name`(신청 순서) — 이름을 못 읽은 사람은 빠지므로 수는 `count` 로 센다.
   */
  readonly rosters: readonly FixedSlotConvertRoster[];
  /**
   * 보스마다 가는 사람이 다른가(4라운드) — 어느 보스의 명단이든 회차 전체 `going` 합집합과 다르면 참. 확인창이
   * "고정하면 매주 모든 보스에 M명이 함께 잡히고 결정석은 M명으로 나뉜다" 를 경고한다(막지 않는다).
   */
  readonly rostersDiffer: boolean;
  /**
   * 보고 있던 블록 **밖**에서 함께 고정되는 런의 보스(런 순서) — 내가 빠진 보스 · 자정 너머 보스 · 시간표가
   * 30분 넘게 띄워 다른 블록으로 그린 보스(3라운드 E3). 확인창이 이름으로 나열한다.
   */
  readonly outsideBossDifficultyIds: readonly string[];
  /**
   * 보스 사이에 쉬는 간격(> 0분)이 있는가(3라운드 E8). 매주 자동 생성은 첫 보스 시각부터 빈틈없이 이어
   * 붙이므로, 참이면 확인창이 "다음 회차부터는 쉬는 시간 없이 이어서 잡힌다" 를 말한다.
   */
  readonly hasGaps: boolean;
  /**
   * 이미 손으로 잡혀 있어 고정에 넣을 다음 회차(D4 — 흡수). 없으면 `null`. `runIds` 는 저장 요청의
   * `expected.absorbedRunIds` 로 돌아온다 — 흡수도 확인창이 말한 그대로일 때만 저장한다.
   */
  readonly absorbed: {
    readonly weekKey: WeekKey;
    readonly runIds: readonly string[];
  } | null;
  /**
   * 흡수하지 않는 다음 회차(기준 주차 + 1 — 자동 생성 창 안일 때만)를 자동 생성이 만들려 하면 **파티 일정 겹침에
   * 막혀 그 주를 건너뛰는가**(5라운드 F1). 막히면 그 주, 아니면 `null`. 흡수하면 언제나 `null` 이다(그 주는 이미
   * 있다). 확인창은 이것으로 "그 주는 자동으로 잡지 않습니다 · 다음 주부터" 를 말하고 첫 자동 날짜를 바꿔 적는다.
   * 저장 요청의 `expected.nextWeekBlockedWeekKey` 로 돌아온다.
   */
  readonly nextWeekBlocked: { readonly weekKey: WeekKey } | null;
}

/** 미리보기의 보스 한 판 명단(`FixedSlotConvertPreview.rosters`). */
export interface FixedSlotConvertRoster {
  readonly bossDifficultyId: string;
  /** 그 런에 `going` 인 사람의 표시 이름(신청 순서). */
  readonly names: readonly string[];
  /** 그 런에 `going` 인 사람 수(0 이면 아무도 안 간다). */
  readonly count: number;
}

/**
 * "매주 고정" 저장 요청이 함께 보내는 **확인창이 말한 값**(3라운드 E4). 서버는 회차를 다시 펼쳐 낸 값과 하나라도
 * 다르면 409 "일정이 그사이 바뀌었습니다. 확인창을 다시 열어 주세요." 로 막는다.
 *
 * ★ 런 id 집합만 맞춰서는 모자랐다 — 같은 런이라도 그사이 누가 시각을 옮겼거나(요일·시각 · 기준 주차) 참가
 *   신청이 바뀌었으면(참가자) 사람이 확인한 것과 다른 규칙이 저장된다.
 * ★ 참가자는 **수가 아니라 사람 id 목록**이다(4라운드 D6). 3라운드는 수만 맞춰, 한 명이 빠지고 다른 한 명이
 *   들어온 저장을 통과시켰다.
 * ★ `absorbedRunIds` 는 2라운드가 남긴 빈틈(흡수는 저장 때 다시 찾아 확인창과 어긋날 수 있었다)을 같은 방식으로
 *   닫는다. 흡수가 없으면 빈 배열이다.
 */
export interface FixedSlotConvertExpected {
  readonly dayOffset: number;
  readonly startMinute: number;
  readonly anchorWeekKey: WeekKey;
  /** 미리보기의 `participantPersonIds` 그대로(정렬된 사람 id). 서버는 집합으로 맞춰 본다. */
  readonly participantPersonIds: readonly string[];
  readonly absorbedRunIds: readonly string[];
  /** 미리보기의 `nextWeekBlocked?.weekKey ?? null`(5라운드 F1) — 그사이 막힘이 생기거나 풀렸으면 409 다. */
  readonly nextWeekBlockedWeekKey: WeekKey | null;
}

/** `POST /api/schedule/fixed-slots` 의 요청 본문. */
export interface FixedSlotConvertRequest {
  /** 미리보기의 `runIds`(펼친 회차). */
  readonly runIds: readonly string[];
  readonly expected: FixedSlotConvertExpected;
}

/**
 * `POST /api/schedule/fixed-slots` 의 응답 본문 — 일정 상세의 **"매주 고정"**(이미 잡힌 회차 →
 * 고정팟, 2026-12-08). 201 이면 규칙이 저장되고 그 회차의 런에 찍혔다.
 *
 * ★ `fixed` 는 등록 경로의 결과(`FixedSlotRegistration`)와 **같은 모양**에서 `error` 만 뺀 것이다 —
 *   전환은 런을 새로 만들지 않으므로 "런은 잡혔지만 규칙은 저장하지 못했다" 가 없다. 저장이 실패하면
 *   그냥 4xx/5xx 다.
 * ★ 시각 · 기준 주차 · 흡수한 회차를 함께 싣는다(교차 검증 D6) — 결과 문구가 "다음 주부터" 가 아니라
 *   **실제 다음 날짜**(`M/d부터`)를 말해야 하고, 다음 주 블록을 고정했으면 첫 자동 생성은 그다음 주다.
 */
export interface FixedSlotConvertResponse {
  readonly slotId: string;
  readonly partyId: string;
  /** 규칙의 요일(목=0 … 수=6). */
  readonly dayOffset: number;
  /** 규칙의 시각(분). */
  readonly startMinute: number;
  /** 첫 회차 키(`anchor_week_key`). */
  readonly anchorWeekKey: WeekKey;
  /** 흡수한 다음 회차의 키(기준 주차 + 1). 흡수하지 않았으면 `null`. */
  readonly absorbedWeekKey: WeekKey | null;
  /**
   * 규칙이 찍힌 런(첫 회차 + 흡수한 회차)이 걸친 시간표 주차 — 배지가 서야 하는 화면들. 서버가 회차를
   * 펼치므로 회차가 목 00:00 을 넘으면 실제로 둘이 된다.
   */
  readonly weekKeys: readonly WeekKey[];
  readonly fixed: Omit<FixedSlotRegistration, "error">;
}

/**
 * 등록 창이 `fixed: true` 로 보냈을 때의 결과(`POST .../runs` 응답의 `fixed`).
 *
 * ★ `error` 가 있으면 **이번 주 런은 만들어졌지만 규칙은 저장되지 않았다.** 응답은 그래도
 *   201 이다 — 화면은 성공으로 닫고 이 문장을 경고로 옮긴다(라우트 머리말).
 * ★ `failedWeeks` 는 "규칙은 저장됐지만 다음 주를 지금 만들지 못했다"이다. `retry` 가 거짓이면
 *   (겹침 409 등) 그 주는 건너뛰고 그다음 주부터 다시 잡힌다. 참이면 일시 오류라 서버가 매시 다시
 *   시도한다(`lib/fixed-slot.ts` 머리말).
 * ★ `endedReason` 이 있으면 **규칙은 저장됐지만 등록 직후 끝났다**(3라운드 N5 — 그 사이 파티·묶음이
 *   보관됐거나 남은 보스가 끝난 시즌 보스뿐이다). 화면은 "매주 자동으로 잡힙니다" 라고 말하면 안 된다.
 */
export interface FixedSlotRegistration {
  /** 등록 직후 자동으로 만든 주차(보통 다음 주 하나). */
  readonly createdWeekKeys: readonly WeekKey[];
  readonly failedWeeks: readonly {
    readonly weekKey: WeekKey;
    readonly reason: string;
    readonly retry: boolean;
  }[];
  /** 등록 직후 규칙이 끝났으면 그 이유. 저장 자체가 실패했으면(`error`) `null` 이다. */
  readonly endedReason: FixedSlotEndReason | null;
  readonly error: string | null;
}

/** 상세 모달의 명단 한 줄. */
export interface TimetableParticipant {
  readonly participantId: string;
  /**
   * 파티 안 관리 번호(§1.4). 카톡에서 `1번` 으로 부르는 그 번호이며 **재부여하지 않는다** —
   * 연속이 아닐 수 있고, 그게 정상이다.
   */
  readonly memberNo: number;
  readonly displayName: string;
  /** 그 사람이 이 런에 데려가는 캐릭터. 런 지정 → 파티 기본값 순으로 떨어진다. */
  readonly characterName: string | null;
  readonly status: "going" | "maybe" | "declined";
  /** 보고 있는 사람 자신인가. 명단에서 나를 먼저 찾을 수 있어야 한다. */
  readonly isMe: boolean;
  /**
   * **이 사람의 클리어가 이 일정에 붙지 않는다** — 참가 행(`run_signups.character_id`)이
   * 비어 있는 앱 사용자. `TimetableRun.signupCharacterId` 와 같은 사실의 명단 버전이다.
   *
   * ⚠️ **앱 사용자가 아닌 참가자는 언제나 `false`** 다(이름만 적어 넣은 사람 · 게스트).
   *    그들에게는 캐릭터도 넥슨 계정도 없어 캐릭터가 비어 있는 것이 **정상**이고,
   *    실측(2026-10-16) 캐릭터 없는 `going` 참가 156건 중 **138건이 전부 그쪽**이다 —
   *    여기서 가르지 않으면 화면이 거짓 경고로 덮인다.
   * ⚠️ `going` 이 아닌 참가도 `false` 다. 안 가는 사람에게는 클리어가 생기지 않으므로
   *    캐릭터를 정할 이유도 없다.
   */
  readonly clearWontLink: boolean;
  /**
   * 이 사람의 참가 행에 **실제로 박혀 있는** 캐릭터 — `run_signups.character_id` 그 컬럼.
   *
   * ★ `characterName` 과 달리 **폴백하지 않는다.** 고르기 창이 "지금 이 캐릭터" 를 표시하는
   *   기준인데, 파티 기본값으로 떨어진 값을 "선택됨" 으로 그리면 눌러도 저장할 것이 없다고
   *   판단해 창만 닫히고 `clearWontLink` 경고가 영영 남는다(`TimetableRun.signupCharacterId`
   *   와 같은 함정이다).
   */
  readonly signupCharacterId: string | null;
  /** 이 줄의 캐릭터를 지금 바꿀 수 있는가. 판정은 `participantCharacterEdit` 하나다. */
  readonly characterEdit: ParticipantCharacterEdit;
}

/**
 * 명단 한 줄의 편집 가능 상태.
 *
 * - `open` — 바꿀 수 있다.
 * - `release_clear` — 내 줄이고, **일정 날짜보다 먼저 관측된 클리어**가 붙어 있다. 바꾸면 그
 *   연결이 끊기고 금액이 다시 계산되므로 고르기 창이 먼저 말한다.
 * - `clear_locked` — 막힌다. 내 줄이면 이 일정의 클리어, 남의 줄이면 날짜와 상관없이
 *   켜진 클리어가 붙어 있는 것이다(`shouldBlockCharacterChange`).
 * - `off_record_locked` — 막힌다. 남의 줄에 **그 사람이 해제해 둔 기록**이 붙어 있다. 남의 행은
 *   어떤 경우에도 쓰지 않는다.
 * - `guest` — 앱 계정이 없어 고를 캐릭터 자체가 없다.
 * - `declined` — 불참한 사람이다. 안 가는 사람의 캐릭터를 정할 이유가 없다.
 */
export type ParticipantCharacterEdit =
  | "open"
  | "release_clear"
  | "clear_locked"
  | "off_record_locked"
  | "guest"
  | "declined";

/**
 * 일정 상세의 캐릭터 고르기 창 한 줄 — **남에게 보이는 값**이다.
 *
 * ★ `characterId` 는 고른 값을 돌려보내려면 있어야 하는 우리 쪽 UUID 이고, 나머지가 화면에
 *   그리는 전부다. 키 · 계정 ref · ocid · 월드 · 보스별 분은 **응답에 없다** — 서버가 칸을
 *   하나씩 적어 옮기므로(`fetchRunParticipantCharacters`) 칸이 늘어도 새지 않는다.
 */
export interface RunCharacterCandidate {
  readonly characterId: string;
  readonly name: string;
  readonly className: string | null;
  readonly level: number | null;
  readonly imageUrl: string | null;
  /**
   * 이 캐릭터가 **이 묶음의 보스를 이번 주기에 이미 깼으면** 그 말(`이번 주 카칼 클리어함`).
   *
   * ★ **내 줄**에서는 알려 주기만 하고 막지 않는다 — 묶음 보스 중 일부일 수 있고, 실제로 그
   *   캐릭터가 갔는데 등록만 틀린 경우의 정정이기도 하다.
   * ★ **남의 줄**에서는 이 값이 있으면 고를 수 없다(발주 2026-11-02, 서버도 409). 이미 깬 캐릭터를
   *   남이 일정에 넣으면 다음 동기화가 그 클리어를 그 일정에 붙여 그 사람 수익이 나뉜다. 화면과
   *   서버가 **같은 값**을 보므로 칸을 더 만들지 않았다(`candidateClearLabels`).
   */
  readonly clearNote: string | null;
}

/** `GET /api/schedule/runs/participant-character` 의 응답. */
export interface RunCharacterCandidatesResponse {
  readonly characters: readonly RunCharacterCandidate[];
}

/** `PUT /api/schedule/runs/participant-character` 의 본문. */
export interface ChangeRunParticipantCharacterBody {
  /** 그 사람이 불참하지 않은 런만 담는다. 묶음에서 런마다 명단이 다를 수 있다. */
  readonly runIds: readonly string[];
  readonly participantId: string;
  readonly characterId: string;
}

/** 같은 경로의 응답. */
export interface ChangeRunParticipantCharacterResult {
  readonly partyId: string;
  readonly weekKeys: readonly WeekKey[];
  /** 일정에서 떼어 낸 **켜진** 클리어 수. 0 이 아니면 금액이 다시 계산됐다. 꺼진 행은 세지 않는다. */
  readonly releasedClearCount: number;
}

/**
 * ★ ═════════════════════════════════════════════════════════════════════════
 *   **캐릭터 없는 참가를 사람에게 말하는 문구** — 블록·띠·상세가 같은 말을 쓴다
 *   ═════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-10-16): *"지금은 캐릭터 없는 참가가 조용히 영원히 클리어되지 않는다.
 * 사용자는 '왜 판정이 안 되지'만 겪는다"* — 그래서 문구가 **원인과 결과를 둘 다** 말한다.
 * 원인은 "가는 캐릭터가 정해지지 않았다", 결과는 "클리어가 이 일정에 붙지 않는다"다.
 * 하나만 말하면 사용자가 할 수 있는 일이 없다.
 *
 * ★ 세 곳이 한 문자열을 쓴다. 블록은 `title`·`sr-only` 로만 싣고(폭 42px 에 문장을 넣을
 *   자리가 없다) 눈에는 주황 삼각형 하나를 보여 주며, 상세 창이 문장을 그린다.
 */
export const CLEAR_WONT_LINK_REASON =
  "가는 캐릭터가 정해지지 않아 클리어가 이 일정에 붙지 않습니다.";

/**
 * 이어서 **무엇을 하면 되는지**. 상세 창에서만 쓴다 — 블록 `title` 에는 조치까지 넣으면
 * 툴팁이 두 줄을 넘어 읽히지 않는다.
 *
 * ★ **2026-10-26 부터 이 창에서 직접 고친다.** 상세 창의 `내 캐릭터`(와 명단의 내 줄)를
 *   누르면 캐릭터 고르기 창이 뜨고, 고르면 `changeRunParticipantCharacter` 가 참가 기록에 그 캐릭터를
 *   **실제로 써 넣는다**. 그 전(2026-10-16)에는 입력이 없어서 이 문구가 `빠지기 → 다시
 *   참가하기` 라는 우회로를 가리켰다.
 *   · `파티 관리` 에서 내 캐릭터를 정해 두면 **다음 등록부터** 복사된다
 *     (`schedule-repo.createPartyRuns`) — 그 길도 함께 적는다.
 *   없는 버튼을 가리키지 않는 것이 이 문구의 조건이다 — 사용자가 찾다가 못 찾으면
 *   경고가 없는 것보다 나쁘다. 이 일정의 클리어가 붙어 있으면 캐릭터를 바꿀 수 없지만, 이
 *   경고는 참가 행이 비어 클리어가 **붙을 수 없는** 상태에서만 뜨므로 둘이 겹치지 않는다.
 */
export const CLEAR_WONT_LINK_FIX =
  "위 ‘내 캐릭터’ 를 눌러 가는 캐릭터를 고르면 채워집니다. 파티 관리에서 내 캐릭터를 정해 두면 다음 일정부터는 자동으로 들어갑니다.";

/** `GET /api/schedule/timetable?weekKey=…` 의 응답 본문. */
export interface TimetableResponse {
  readonly runs: readonly TimetableRun[];
}

// ─────────────────────────────────────────────────────────────────────────────
// 보스 묶음 — **한 파티 안의 "이 조합"** (2단계, 2026-10-16)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 왜 이 계약이 `types/domain.ts` 가 아니라 여기인가
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 문제(2026-10-16): *"같은 두 사람이 보스 묶음·캐릭터·분배만 바꿔 여러 조합을 도는데
 * 조합마다 파티를 새로 만들어야 한다."* 라이브 실측 — 같은 구성원인데 보스만 다른 활성
 * 파티가 **6개**, 이름은 `본캐 림흉 돌먹` · `은월 림흉 돌먹` 처럼 **캐릭터 이름으로만**
 * 갈린다.
 *
 * 묶음을 읽고 쓰는 화면은 둘(`/parties` 의 묶음 목록 · `/` 의 일정 잡기)이고, 둘 다
 * **일정 기능 안**이다. `Party` 나 `ScheduledRun` 같은 도메인 타입에 칸을 더하면 수익 ·
 * 봇 · 보스 계획까지 전부 따라 움직이는데, 그 화면들은 묶음을 **런의 `bundle_id` 하나로만**
 * 안다(정산은 SQL 뷰가 혼자 처리한다 — `v_run_share_weights`). 그래서 기능 지역 계약이다.
 * `RunSharesPayload` · `TimetableRun` 이 이미 같은 이유로 여기 산다.
 *
 * ★ **분배는 비어 있을 수 있고, 비어 있음이 "파티를 따름"이다.** `shareMode === null` ·
 *   `shareBp === null` 은 0 이 아니다(§1.3 D4 와 같은 기조). 화면은 그 자리를 0 으로
 *   그리면 안 되고 "상속 중"이라고 말해야 한다 — DB 컬럼이 nullable 인 것이 1단계 설계의
 *   핵심이었고(마이그레이션 머리말), 화면이 0 을 적어 보내면 그 설계가 그 순간 무너진다.
 */

/** 묶음이 연달아 도는 보스 한 줄. */
export interface PartyBundleBossWire {
  readonly bossDifficultyId: string;
  readonly koreanName: string;
  readonly shortName: string;
  readonly difficulty: "easy" | "normal" | "chaos" | "hard" | "extreme";
  /** `null` = 이 묶음은 이 보스의 시간을 **정하지 않았다**(0 도 20 도 아니다). */
  readonly durationMinutes: number | null;
}

/** 묶음 안의 사람 한 줄 — 구성원은 파티가 소유하고, 묶음은 **캐릭터와 비율**만 더한다. */
export interface PartyBundleMemberWire {
  readonly participantId: string;
  /** 파티 안 관리 번호(§1.4). 재부여하지 않으므로 연속이 아닐 수 있다. */
  readonly seatNo: number;
  readonly displayName: string;
  readonly isGuest: boolean;
  /** 보고 있는 사람 자신인가. **내 줄만 캐릭터를 고칠 수 있다**(아래 ⚠️). */
  readonly isMe: boolean;
  /**
   * 이 묶음에서 데려가는 캐릭터 (`party_bundle_characters`).
   * `null` = 이 묶음에서는 정하지 않았다 → `partyCharacterName` 으로 떨어진다.
   */
  readonly bundleCharacterId: string | null;
  readonly bundleCharacterName: string | null;
  /** 파티 기본값 (`party_participants.character_id`). 2단계부터 **기본값 공급**이다. */
  readonly partyCharacterId: string | null;
  readonly partyCharacterName: string | null;
  /** 묶음 비율(만분율). `null` = 파티 값 상속이며 **0 과 다르다**. */
  readonly bundleShareBp: number | null;
  /** 파티 비율(만분율). 상속 중일 때 화면이 "따르는 값"으로 보여 준다. */
  readonly partyShareBp: number | null;
  /**
   * 이 사람이 **이 묶음으로 일정에 가면 데려갈 캐릭터**(묶음 → 파티 → 본캐 — 서버
   * `createPartyRuns` 가 참가 기록에 넣는 규칙)의 사람이 넣은 분 전부(분 + 그 줄의 인원). `null` = 캐릭터
   * 없음(게스트 · 본캐 미추적). 묶음 편집 창이 빈 칸의 배율 합산 추정을 그리는 재료다
   * (`resolveBossDuration` — `boss-duration-estimate` 머리말 4절).
   */
  readonly runBossMinutes: CharacterBossMinutes | null;
  /** 같은 값을 **묶음 지정 없이**(파티 → 본캐) 푼 것. 새 묶음을 만들 때 쓴다. */
  readonly partyFallbackBossMinutes: CharacterBossMinutes | null;
}

/** 묶음 하나. `GET /api/schedule/parties/{partyId}/bundles` 의 한 줄. */
export interface PartyBundleWire {
  readonly bundleId: string;
  readonly partyId: string;
  /** 파티 안에서 사람이 부르는 번호. **재배열·재사용 금지**(§1.4). */
  readonly bundleNo: number | null;
  readonly name: string;
  /** `true` = 사람이 적은 이름이라 보스를 바꿔도 **따라가지 않는다**. */
  readonly nameIsCustom: boolean;
  /**
   * 지금 보스로 만들면 나올 **자동 이름**(`익세 하대 하카 3인`).
   *
   * ★ 화면이 다시 계산하지 않게 서버가 싣는다. 조합 규칙의 주인은
   *   `@/lib/domain/party-title.buildPartyTitle` 하나이고(그 파일 머리말), 목록이
   *   규칙을 베끼면 저장 결과와 갈라진다. 편집 창의 **미리보기만** 예외다 —
   *   거기서는 체크할 때마다 즉시 바뀌어야 해서 같은 함수를 직접 부른다.
   */
  readonly autoName: string;
  /**
   * ★ ═══════════════════════════════════════════════════════════════════════
   *   **이름이 적고 있지만 이 묶음에 없는 보스 줄임말** — 빈 배열이 정상이다
   *   ═══════════════════════════════════════════════════════════════════════
   *
   * 파티원 신고(2026-10-17): *"진듄더 세카데 4인을 익검4인으로 변경해서 일정
   * 넣을려고하니까 보스일정에 안나옴요"*. 실측 — 보스는 검은 마법사 하나인데 이름은
   * `진듄더 익세하카하적` 이었다. **이름이 거짓말을 하고 있었던 것**이고, 사람은 보스
   * 얼굴이 옆에 있어도 이름을 읽는다.
   *
   * 판정 규칙과 "왜 이름을 일괄로 다시 짓지 않는가" 는 `findStaleBossMentions` 머리말에
   * 있다. 여기서는 두 가지만: **자동 이름은 애초에 판정하지 않고**(어긋날 수 없다),
   * **보스가 없는 묶음도 판정하지 않는다**(기준이 없고, 그 상태는 이미 따로 말한다).
   */
  readonly staleBossMentions: readonly string[];
  /** `null` = 파티 설정(`parties.share_mode`)을 따른다. */
  readonly shareMode: "auto_equal" | "manual" | null;
  /** 상속을 푼 실효 방식. 화면이 "지금 어떻게 나뉘는가"를 말하는 데 쓴다. */
  readonly effectiveShareMode: "auto_equal" | "manual";
  /** 파티 쪽 방식. 상속 중일 때 "파티가 균등이라 균등"임을 말할 수 있다. */
  readonly partyShareMode: "auto_equal" | "manual";
  /**
   * `false` = **결정석만 균등**, 드랍은 비율대로. 발주 근거(2026-10-16):
   * *"분배비율 에 결정석 포함 설정을 넣어. 드랍만 비율로 거는사람도있어"*.
   */
  readonly crystalFollowsShare: boolean;
  readonly bosses: readonly PartyBundleBossWire[];
  readonly members: readonly PartyBundleMemberWire[];
  /** 이 묶음으로 잡힌 런 수. 보관을 막지는 않지만 **무엇이 걸려 있는지** 말해야 한다. */
  readonly runCount: number;
  /**
   * 이 묶음의 **활성 고정팟**(2026-12-08). `null` 이 정상이다. 한 묶음에 활성 규칙은 하나다
   * (부분 유일 인덱스 `party_fixed_slots_bundle_active_uidx`).
   *
   * `/parties` 는 읽기 전용으로 `고정 · 매주 목 21:00` 을 적고, 이번 주 이상의 회차를 자동으로 잡지
   * 못했으면 경고 한 줄을 덧붙인다(`lastSkip`). 만들고 해제하는 자리는 `/` 의 등록 창과 일정 상세
   * 창이다 — 묶음 카드에 버튼을 두면 같은 일을 하는 입구가 둘이 된다.
   */
  readonly fixedSlot: FixedSlotBundleBrief | null;
}

/** `GET /api/schedule/parties/{partyId}/bundles` 의 응답 본문. */
export interface PartyBundlesResponse {
  readonly bundles: readonly PartyBundleWire[];
}

/**
 * 일정 잡기 목록의 한 줄 — `GET /api/schedule/bundles/mine`.
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **고르는 횟수를 늘리지 않기 위해 존재하는 타입이다** (§1.1.1)
 *   ═══════════════════════════════════════════════════════════════════════════
 *   빈 칸을 누르면 **묶음 하나**를 고르고 끝이어야 한다. 파티를 고른 뒤 묶음을 고르는
 *   2단이 되면 이번 작업은 실패다. 그래서 응답은 "내 모든 파티의 모든 활성 묶음"을
 *   **한 번에** 평평하게 내려 주고, 어느 파티의 것인지는 `partyName` 이 말한다.
 *
 * ★ 얼굴 재료(`bosses` · `members`)를 함께 싣는다. 파티 목록(`Party.bosses`)이 이미
 *   같은 판단을 한 자리이고(2026-10-04 — 파티당 한 건씩 받던 왕복 30건을 0 으로),
 *   묶음은 수가 더 많으므로 더 중요하다.
 */
export interface BundleOptionWire {
  readonly bundleId: string;
  readonly partyId: string;
  readonly bundleNo: number | null;
  /** 묶음 이름. 비우면 서버가 보스 줄임말로 만든 이름이 들어 있다. */
  readonly name: string;
  /**
   * 지금 보스로 만들면 나올 자동 이름. `PartyBundleWire.autoName` 과 같은 값이고
   * 같은 이유로 **서버가** 만든다.
   */
  readonly autoName: string;
  /**
   * 이름이 적고 있지만 이 묶음에 없는 보스 줄임말 (`PartyBundleWire.staleBossMentions`).
   *
   * ★ 이 화면에서는 **고칠 수 없다** — 묶음 이름의 집은 `/parties` 다. 그래서 여기서
   *   하는 일은 경고가 아니라 **찾을 수 있게 하는 것**이다: 줄의 둘째 줄이 실제 보스를
   *   함께 적어, `익검` 묶음을 찾는 사람이 `진듄더 익세하카하적` 이라는 줄에서 그것을
   *   알아볼 수 있게 한다. 신고의 증상이 정확히 "못 찾았다" 였다.
   */
  readonly staleBossMentions: readonly string[];
  /** 어느 파티의 묶음인가. 묶음 이름이 보스 줄임말이라 **이것 없이는 구분이 안 된다**. */
  readonly partyName: string;
  readonly memberCount: number;
  readonly bosses: readonly PartyBundleBossWire[];
  /** 얼굴 줄용 최소 정보. 파티 구성원 전원이며 묶음이 사람을 고르지는 않는다. */
  readonly members: readonly PartyMemberBrief[];
  /**
   * **내가 이 묶음에 데려가는 캐릭터** (묶음 지정 → 파티 기본값 순).
   *
   * ★ id 와 이름을 **둘 다** 싣는다. 이름은 목록이 그리는 값이고, id 는 일정 등록이
   *   서버로 보내는 값이다(`createPartyRuns` 가 캐릭터를 요구한다). 이름으로 id 를
   *   되찾게 하면 화면이 캐릭터 목록을 뒤져 짝을 맞춰야 하고, 같은 이름이 두 월드에
   *   있으면 엉뚱한 캐릭터로 일정이 잡힌다.
   */
  readonly myCharacterId: string | null;
  readonly myCharacterName: string | null;
  /** 묶음 쪽에 실제로 지정이 있는가. 폴백으로 보이는 이름과 가르는 유일한 칸이다. */
  readonly myCharacterAssigned: boolean;
  /**
   * 구성원마다 **이 묶음으로 일정에 가면 데려갈 캐릭터**(묶음 → 파티 → 본캐)의 사람이 넣은
   * 분 전부(분 + 그 줄의 인원). 키 = `personId`, `null` = 캐릭터 없음(게스트 · 본캐 미추적).
   * 일정 잡기 창이 **체크한 참여자**의 배율 합산 미리보기를 서버와 같은 입력으로 그린다
   * (`resolveBossDuration`). ⚠️ 본인 줄도 실려 있지만 **쓰지 않는다** — 본인은 창이 보내는
   * `characterId` 의 값이 쓰인다(서버도 같다). 본인 판정은 화면이 **보는 사람 id 비교**로
   * 한다 — 키 유무로 가리면 캐시가 낡은 동안 새로 들어온 구성원이 본인으로 오인된다.
   */
  readonly memberBossMinutes: Readonly<Record<string, CharacterBossMinutes | null>>;
  /**
   * 구성원마다 **이 묶음으로 일정에 가면 데려갈 캐릭터**(묶음 → 파티 → 본캐, 2026-12-10) — 이름과 **본캐 여부**.
   * 키 = `personId`, 값 = `BundleMemberCharacterWire`. 캐릭터가 없으면(게스트 · 아무 것도 정하지 않았고 본캐도
   * 추적하지 않음) 이름은 **그 사람의 표시명**(`party_participants.display_name`)이고 `isMain` 은 `false` 다 —
   * 화면의 `participantLabel` 이 캐릭터 없는 사람을 부르는 값과 같다.
   *
   * ★ **키 순서 = 구성원 번호(`member_no`) 순**이다. 서버가 그 순서로 채우고, 키가 UUID 라 정수 인덱스로 읽히지
   *   않아 객체 · JSON 모두 넣은 순서를 지킨다(실측 — 정수처럼 보이는 키만 앞으로 재정렬된다). 화면은 이 순서를
   *   그대로 쓴다 — 구성원 조회를 기다리지 않으므로 조회 전후로 판 줄이 바뀌지 않는다.
   * ★ 서버가 `memberBossMinutes` 와 **같은 함수**(`runCharacterOf`)로 고른다 — 미리보기 분과 이 캐릭터가
   *   다른 캐릭터를 가리키면 화면이 거짓말을 한다.
   * ★ 왜 있나: 파티 상세의 판 줄은 보스가 같은 판끼리(`라온` 의 `하대 하카 익세 2인` ×3) **시각 말고는
   *   똑같았다.** 그런 판들이 다른 것은 **누가 어느 캐릭터로 가는가**뿐이라, 그 한 줄이 판을 구별한다. 단건
   *   상세의 참여자 줄도 이 값을 먼저 쓴다(파티 기본 캐릭터가 아니라 **이 묶음의** 캐릭터).
   * ★ 왜 본캐 여부까지 싣나(P1): 단건 참여자 줄은 `participantLabel` 규칙(본캐면 괄호 없음)으로 그린다. 표시명은
   *   가입 때 정해진 스냅샷이라 본캐를 바꾸거나 개명해도 따라가지 않으므로, 화면이 이름 비교로 본캐를 가리면
   *   `레벨왕(더저)` 처럼 **본캐가 괄호 속 부캐**로 나온다.
   * ⚠️ 2026-12-10 에 더해진 칸이다. 옛 서버 응답(배포 스큐)에는 없고, 값 모양이 맞지 않는 응답과 함께 클라이언트가
   *   `{}` 로 접는다(`fetchMyBundles`). 빈 지도면 판 줄은 캐릭터 줄을 그리지 않고, 단건 참여자 줄은 파티 기본값
   *   (`participantLabel(member)`)으로 떨어진다.
   */
  readonly memberCharacters: Readonly<Record<string, BundleMemberCharacterWire>>;
  /**
   * 이 묶음의 **활성 고정팟**(2026-12-08 2라운드). 있으면 등록 창이 고정 체크를 막고
   * `이미 고정팟 · 매주 목 21:00` 을 보여 준다 — 한 묶음에 활성 규칙은 하나다. 서버도 런을 만들기
   * 전에 같은 확인으로 거절한다(등록 라우트). 마이그레이션 전에는 `null` 이다.
   */
  readonly fixedSlot: FixedSlotBrief | null;
}

/**
 * 판(묶음)으로 일정에 가면 **한 구성원이 데려갈 캐릭터** — `BundleOptionWire.memberCharacters` 의 값(2026-12-10).
 */
export interface BundleMemberCharacterWire {
  /** 캐릭터 이름. 캐릭터가 없으면 그 사람의 표시명(`party_participants.display_name`). */
  readonly name: string;
  /**
   * 그 캐릭터가 그 사람의 **본캐**인가 ← `characters.is_main`(`PartyMember.isMainCharacter` 와 같은 컬럼).
   * 게스트 · 캐릭터 없음은 `false`. 화면이 `participantLabel` 의 `isMainCharacter` 로 넣는다.
   */
  readonly isMain: boolean;
}

/** `GET /api/schedule/bundles/mine` 의 응답 본문. */
export interface MyBundlesResponse {
  readonly bundles: readonly BundleOptionWire[];
}

// ─────────────────────────────────────────────────────────────────────────────
// 파티의 판(묶음)들을 이어서 잡기 — `POST /api/schedule/runs/sequence` (2026-12-10)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 한 번에 잡는 판(묶음) 수. 하한 1 = 파티 상세에서 한 판만 남겨도 잡을 수 있어야 한다. 상한 10 = 실측
 * 파티(`라온` 활성 묶음 7개)에 여유를 둔 값이고, 판마다 계획 왕복이 차례로 돌기 때문에 끝없이 열지
 * 않는다. 라우트 검증 · 서버 함수 · 화면이 이 두 값을 함께 읽는다.
 */
export const RUN_SEQUENCE_MIN_BUNDLES = 1;
export const RUN_SEQUENCE_MAX_BUNDLES = 10;
/** 한 판에서 잡는 보스 수 상한 — 묶음 하나에 담을 수 있는 보스 수(묶음 라우트 24)와 같다. */
export const RUN_SEQUENCE_MAX_ROUND_BOSSES = 24;

/**
 * 판 하나 — 어느 묶음을, 그 묶음 보스 중 **무엇을** 잡는가.
 *
 * ★ 판마다 보스 집합이 다르다(`라온` 의 `하림 하흉 노유 2인` · `하대 하카 익세 2인` …). 그래서 보스는
 *   판 공통 한 벌이 아니라 **판마다** 싣는다. 화면에서 보스 하나를 끄면 그 보스를 가진 판마다 빠진 채로 온다.
 * ★ `bossDifficultyIds` 는 그 묶음 보스의 **부분집합**이어야 한다(아니면 400). 잡히는 순서는 보낸 순서가
 *   아니라 **그 묶음의 순서**다.
 */
export interface RunSequenceRound {
  readonly bundleId: string;
  /** 1~`RUN_SEQUENCE_MAX_ROUND_BOSSES` 개, 중복 없음. 생략 경로("전부")는 없다 — 언제나 명시한다. */
  readonly bossDifficultyIds: readonly string[];
}

/**
 * 요청 본문. `rounds` 의 순서가 곧 잡히는 순서다(i 번째 판 = (i-1) 번째 판이 끝나는 시각).
 *
 * ⚠️ 예전 모양(`bundleIds` + 공통 `bossDifficultyIds`)은 받지 않는다 — `bundleIds` 가 있고 `rounds` 가 없으면 400
 *    "화면이 예전 버전입니다. 새로고침한 뒤 다시 눌러 주세요."(그 화면을 연 채인 탭).
 */
export interface RunSequenceBody {
  readonly scheduledAt: string;
  /**
   * 1~`RUN_SEQUENCE_MAX_BUNDLES` 판, 같은 묶음 두 번 금지. **모두 한 파티의 묶음**이어야 한다 — 섞이면 400
   * "한 번에 잡는 판은 모두 같은 파티의 묶음이어야 합니다."(모든 판의 구성원 확인 뒤에 판정한다).
   */
  readonly rounds: readonly RunSequenceRound[];
  /**
   * 갈 사람(파티 구성원의 부분집합 — 한 파티의 판들은 구성원이 같아 판마다 같은 목록을 쓴다).
   * **생략 = 지금 구성원 전원.** 서버가 판마다 계획 시점의 구성원과 교집합으로 참여자 · 1/n 분모를 정한다.
   * 구성원이 아닌 사람이 섞여 있으면 400.
   */
  readonly participantPersonIds?: readonly string[];
}

/** 잡힌 묶음 하나의 요약 — 서버가 실제로 쓴 구간 `[startsAt, endsAt)` 이다. */
export interface RunSequenceBundle {
  readonly bundleId: string;
  readonly partyId: string;
  readonly name: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  /** 그 묶음으로 만든 런 수(보스 수). */
  readonly runCount: number;
}

/** `RunSequenceBundle` 의 전송 모양 — 시각만 ISO 문자열이다. */
export interface RunSequenceBundleWire
  extends Omit<RunSequenceBundle, "startsAt" | "endsAt"> {
  readonly startsAt: string;
  readonly endsAt: string;
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 묶음 분배를 바꾸는 **세 가지 방법** — 비워 두기가 그중 하나다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * `shareMode` + `shares` 두 칸으로 받으면 "비어 있음"이 **두 벌**이 된다(모드가 null ·
 * 비율이 null). 둘을 어긋나게 보낼 수 있고, 어긋나면 상속인지 균등인지 서버가 추측해야
 * 한다. 그래서 세 경우를 **타입으로 못박는다** — 보낼 수 없는 조합이 아예 없다.
 *
 *   · `inherit` — 묶음이 아무것도 정하지 않는다. `party_bundles.share_mode = null` +
 *                 `party_bundle_shares` 행 삭제. **빈 상태가 곧 "파티를 따름"** 이고,
 *                 화면은 이 상태를 0 으로 그리면 안 된다(§1.3 D4 와 같은 기조).
 *   · `equal`   — 이 묶음만 균등. 파티가 `manual` 이어도 여기서는 1/n 이다.
 *   · `manual`  — 가중치를 적는다. **퍼센트가 아니라 가중치**이며(위 머리말), 만분율
 *                 환산은 DB `distribute_meso()` 가 한다 — 화면도 서버도 나눗셈을 하지
 *                 않는다. 전원을 함께 보내야 하고, 빠진 사람을 0 으로 암묵 처리하지
 *                 않는다(`setPartyShares` 와 같은 규약: 한 줄을 못 보낸 버그가 곧바로
 *                 "그 사람 몫은 0" 이라는 금전 약정이 된다).
 */
export type BundleShareInput =
  | { readonly kind: "inherit" }
  | { readonly kind: "equal" }
  | {
      readonly kind: "manual";
      readonly weights: readonly {
        readonly participantId: string;
        /** 이미 `RUN_SHARE_WEIGHT_SCALE` 이 곱해진 정수. */
        readonly weight: number;
      }[];
    };

/**
 * 묶음 만들기·고치기 요청 본문 — **보낸 칸만 바뀐다.**
 *
 * ⚠️ 생략과 `null` 이 **다른 뜻**이다. 보스 목록을 빼면 보존이고, 분배를 `null` 로
 *    보내면 "파티를 따르게 되돌린다"다. 이 구분이 흐려지면 묶음 하나를 고칠 때마다
 *    건드리지도 않은 값이 날아간다(`PUT .../bosses` 가 이미 같은 함정을 지났다).
 */
export interface SaveBundleBody {
  readonly name?: string;
  readonly bossDifficultyIds?: readonly string[];
  /** `bossDifficultyIds` 와 **같은 길이**여야 한다. 원소 `null` = 정하지 않음. */
  readonly durationMinutes?: readonly (number | null)[];
  readonly share?: BundleShareInput;
  readonly crystalFollowsShare?: boolean;
  /** **내 캐릭터만** 고칠 수 있다(아래 ⚠️). `null` = 지정 해제(파티 기본값으로). */
  readonly myCharacterId?: string | null;
}

/**
 * ⚠️ ═══════════════════════════════════════════════════════════════════════════
 *   **파티 설정에서 남의 캐릭터는 고르지 못한다 — 그 사람의 설정이어서다**
 *   ═══════════════════════════════════════════════════════════════════════════
 *   묶음 캐릭터는 **각자 자기 줄을** 고치고, 남의 줄은 그 사람이 정해 둔 값
 *   (묶음 지정 → 파티 기본값)을 **읽기 전용으로 보여 준다.** 서버도 같은 선을 긋는다 —
 *   묶음 쓰기는 `requireOwnedTrackedCharacter(부르는 사람)` 만 통과시킨다.
 *   발주자가 겪던 혼란(`본캐 림흉 돌먹` vs `은월 림흉 돌먹`)은 **자기 캐릭터**가 다른
 *   경우이므로 이 범위로 전부 해결된다.
 *
 *   ★ **일정 상세에서는 파티원의 캐릭터를 바꿀 수 있다 — 두 규칙은 모순이 아니다**
 *     (발주 2026-11-02, 원문 *"캐릭터 둘다"* · `changeRunParticipantCharacter`).
 *     묶음·파티 값은 **앞으로의 모든 일정에 복사되는 그 사람의 기본 설정**이라 남이 바꾸면
 *     그 사람이 모르는 사이에 다음 일정들이 전부 달라진다. 일정 상세는 **이미 잡힌 이 한 판의
 *     기록**이고, 같이 가는 사람이 "오늘 그 캐릭터 아니야" 를 고치는 일이며 파티 설정에는
 *     손대지 않는다. 그래서 이쪽만 파티 구성원에게 열렸다. 묶음 편집까지 넓히지 않는다.
 */
export const BUNDLE_OTHER_CHARACTER_NOTE =
  "다른 사람의 캐릭터는 본인만 고칠 수 있습니다. 여기 보이는 값은 그 사람이 정해 둔 것입니다.";

/** `crystal_follows_share` 토글 설명 — **끄면 무엇이 달라지는지** 한 줄로 말한다. */
export const BUNDLE_CRYSTAL_FOLLOWS_SHARE_HINT =
  "끄면 결정석은 인원수대로 똑같이 나누고, 드랍만 위 비율로 나눕니다. 결정석은 각자 자기 캐릭터가 먹으므로 균등이 곧 “각자 자기 것” 입니다.";

// ─────────────────────────────────────────────────────────────────────────────
// 게스트 정리 — 숨기기 · 지우기 (2026-10-21)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `GET /api/schedule/people/guests` 와 `PATCH` 의 응답.
 *
 * ★ `available = false` 는 **오류가 아니다.** 마이그레이션 `20261021120000` 이 아직 적용되지
 *   않아 판정 함수가 없다는 뜻이고, 화면은 "정리 기능을 아직 쓸 수 없습니다" 를 그린다.
 *   오류로 접으면 적용 전 배포에서 사람 고르기 창에 빨간 상자가 뜬다.
 */
export interface GuestManageSnapshot {
  readonly available: boolean;
  readonly guests: readonly GuestManageState[];
}

/** `DELETE /api/schedule/people/guests/{guestId}` 의 응답. */
export interface GuestDeleteResult extends GuestManageSnapshot {
  /** 함께 사라진 파티 구성원 자리 수. 번호는 비워 둔다(§1.4). */
  readonly removedSeats: number;
}
