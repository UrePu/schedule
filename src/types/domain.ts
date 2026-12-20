/**
 * 화면(UI)이 쓰는 도메인 타입.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 생성 DB 타입과의 관계 — **이미 붙어 있다**
 * ─────────────────────────────────────────────────────────────────────────────
 * 마이그레이션 18개가 실제 DB(`hryikreaxngexhjjxfyl`)에 적용돼 있고
 * `src/types/database.ts` (= `Database["public"]["Tables" | "Views" | "Functions"]`)
 * 가 그 스키마에서 생성돼 있다. 이 파일은 **그것과 별개로 유지된다**:
 *
 *   1. 아래 각 타입 옆의 `// ← 출처:` 주석이 생성 타입의 어느 행/컬럼에서 오는지 가리킨다.
 *   2. 이 파일의 타입은 **화면 모양 그대로**이고, DB Row → 화면 타입 변환은
 *      `src/features/schedule/server/schedule-repo.ts` 한 곳에서만 일어난다.
 *   3. 그래서 컴포넌트는 DB 스키마가 바뀌어도 한 줄도 고치지 않는다.
 *
 * DB 행과 1:1 로 만들지 않은 이유:
 * - DB 는 `timestamptz` 를 ISO 문자열로 돌려주지만 화면은 `Date` 가 편하다.
 * - DB 는 snake_case, 화면은 camelCase.
 * - DB 는 `user_id` / `guest_id` 두 널러블 FK 로 사람을 표현하지만(난제 7),
 *   화면에는 "사람 하나 = id 하나"만 있으면 된다. → `PersonId` 로 합친다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 금액 표현 규칙 (CLAUDE.md §1.3 D4)
 * ─────────────────────────────────────────────────────────────────────────────
 * 금액 단위는 **전부 메소**이며 타입 이름에 `Meso` 를 남긴다.
 * **가격 미확인은 `null` 이고 `0` 이 아니다.** `0` 은 "0메소를 벌었다"는 사실 주장이지만
 * 진실은 "모른다" 이다. 합계에서 제외하고 건수로 따로 보고한다.
 * (DB 는 `bigint` 이지만 결정석 최고가가 약 3.2e9 이라 JS `number` 의 안전 정수
 *  범위(9.0e15) 안에 넉넉히 들어온다. 주간 합계도 12개 × 3.2e9 = 3.8e10 수준이다.)
 */

import type { CharacterBossMinutes } from "@/lib/domain/boss-duration-estimate";

// ─────────────────────────────────────────────────────────────────────────────
// 식별자 · 스칼라
// ─────────────────────────────────────────────────────────────────────────────

/** 사람(정규 사용자 또는 게스트) 한 명. ← 출처: `app_users.id` 또는 `guest_profiles.id` */
export type PersonId = string;

/** ← 출처: `parties.id` */
export type PartyId = string;

/** ← 출처: `party_runs.id` */
export type RunId = string;

/** 보스 × 난이도 엔트리의 영구 slug. ← 출처: `boss_difficulties.id` (예: `lotus_hard`) */
export type BossDifficultyId = string;

/** 메소 금액. 항상 정수. */
export type Meso = number;

/** 메소 금액 또는 **미확인**(`null`). `0` 을 미확인 대신 쓰지 않는다 (§1.3 D4). */
export type MesoOrUnknown = Meso | null;

/** 주간 버킷 키. 예: `2026-W33`. ← 출처: `public.week_key(timestamptz)` */
export type WeekKey = string;

/** KST 달력 날짜 키. 예: `2026-08-20`. ← 출처: `public.kst_date(timestamptz)` */
export type KstDayKey = string;

/** 조회 구간. DB 함수의 `p_from` / `p_to` 에 그대로 대응한다. */
export interface TimeRange {
  readonly from: Date;
  readonly to: Date;
}

// ─────────────────────────────────────────────────────────────────────────────
// 파티 · 참가자
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 사람 한 명 — **파티와 무관한 정체성**.
 * ← 출처: `app_users`(정규 사용자) 또는 `guest_profiles`(초대 링크 게스트)
 *
 * 파티를 여러 개 두려면 "사람"과 "그 파티에서의 자리"를 분리해야 한다.
 * 같은 사람이 여러 파티에 속하고, 파티마다 **번호가 다르다.**
 */
export interface Person {
  readonly personId: PersonId;
  readonly displayName: string;
  /** ← `guest_id is not null` — 초대 링크로 들어온 임시 참가자 */
  readonly isGuest: boolean;
  /** 화면 설명용 한 줄 요약("직장인 · 평일 밤"). DB 에는 없다. */
  readonly blurb?: string;
  /**
   * ← `guest_profiles.hidden_at is not null`. **게스트에만** 붙는다.
   *
   * ★ 숨긴 게스트도 후보 payload 에 **실린다.** 빠지는 것은 화면의 후보 격자뿐이다 —
   *   그 사람이 아직 내 파티 구성원이면 편집 창이 그 사람을 계속 들고 있어야 하고,
   *   서버의 "후보 안에 있는 사람만" 검사(`assertSelectable`)도 같은 모집단을 본다.
   *   여기서 빼 버리면 숨긴 구성원이 든 파티는 **저장이 400 으로 깨진다.**
   * 생략 = 숨기지 않았다(마이그레이션 `20261021120000` 적용 전에도 이 값이다).
   */
  readonly hidden?: boolean;
}

/**
 * 게스트를 **정리할 수 없는 이유** — 먼저 걸리는 하나. ← `guest_manage_states.block_reason`
 *
 * - `claimed`  승계됨. 그 사람은 이제 계정으로 산다 — 숨기기·지우기 둘 다 불가.
 * - `noParty`  어느 파티에도 없다. 만든 사람을 알 수 없어 불가.
 * - `notMine`  남의 파티에도 들어 있다. 숨김은 전역 칸이라 남의 후보까지 바꾸므로 불가.
 * - `history`  지난 기록이 있다. **숨기기만** 된다.
 */
export type GuestBlockReason = "claimed" | "noParty" | "notMine" | "history";

/**
 * 게스트를 지우면 **함께 사라지는 것** — 화면이 "일정 참여 3건이 함께 사라집니다" 를 숫자로
 * 말하는 근거. ← `guest_history_counts`
 *
 * ★ `seats` 만 **기록이 아니다.** 파티 구성원 자리이고, 지우면 그 자리가 비며 번호는
 *   `parties.member_no_floor` 가 지킨다(§1.4 — 빈 번호 재사용 금지). 나머지가 하나라도
 *   0 이 아니면 지울 수 없다.
 */
export interface GuestFootprint {
  /** 파티 구성원 자리(나간 자리 포함). */
  readonly seats: number;
  /** 들어 있는 파티 수(나간 파티 · 보관된 파티 포함). */
  readonly parties: number;
  /** 일정 참여(`run_signups`). */
  readonly signups: number;
  /** 드랍 분배 몫(`run_drop_shares`). */
  readonly dropShares: number;
  /** 혼자 먹었거나 기록한 드랍(`run_drops`). */
  readonly dropRefs: number;
  /** 그 사람 이름으로 등록된 일정(`party_runs.created_by_participant_id`). */
  readonly runsAuthored: number;
  /** 묶음별로 따로 정한 분배 비율·캐릭터. */
  readonly bundleSettings: number;
  /** 승계 기록(`guest_claims`). */
  readonly claimLogs: number;
  /** 초대 링크 사용 기록(`invite_redemptions`). */
  readonly invites: number;
  /** 가능 시간 계열 기록(화면은 2026-09-28 에 없어졌지만 행은 남아 있다). */
  readonly availability: number;
  /** `seats` · `parties` 를 뺀 합. 0 이어야 지울 수 있다. */
  readonly historyTotal: number;
}

/** 열람자 기준 게스트 한 명의 정리 상태. ← `guest_manage_states` 한 행 */
export interface GuestManageState {
  readonly personId: PersonId;
  readonly displayName: string;
  readonly hidden: boolean;
  /** 후보에서 숨기거나 되돌릴 수 있는가 = 그 게스트가 든 파티가 **전부 내 것**이고 미승계. */
  readonly canHide: boolean;
  /** 지울 수 있는가 = `canHide` 이고 기록 0건. */
  readonly canDelete: boolean;
  readonly blockReason: GuestBlockReason | null;
  readonly footprint: GuestFootprint;
}

/**
 * 특정 파티에서의 구성원 한 명. ← 출처: `party_participants`
 *
 * ⚠️ **`seatNo` 는 파티 단위다.** 같은 사람이 A파티에서 3번, B파티에서 2번일 수 있다.
 * 그래서 이 타입은 항상 "어느 파티의 로스터인지"와 함께 다뤄야 하고,
 * 화면도 번호가 어느 파티 것인지 알 수 있게 표시해야 한다.
 *
 * ⚠️ 번호는 **관리 번호**이지 순번이나 대기열이 아니다 (§1.4 / DB-SCHEMA §8-7).
 * 절대 재배열하지 않으므로 **연속이 아닐 수 있다** — 3번이 나가면 4번은 계속 4번이고
 * 3번 자리는 빈 채로 둔다. 신규는 언제나 `max + 1`.
 * 따라서 화면은 배열 인덱스가 아니라 이 값을 그대로 쓴다.
 *
 * ★ `seatNo` 의 실제 출처는 **`party_participants.member_no`** 다(마이그레이션 14).
 *   런 단위였던 `run_signups.seat_no` 는 그 마이그레이션에서 **제거**됐다 — "3번"이
 *   런마다 다른 사람을 가리키면 카톡 `!분배 3번 33` 이 성립하지 않기 때문이다.
 *   빠져나간 사람이 다시 들어오면 **예전 번호를 되찾는다**(`left_at` 을 되돌린다).
 */
export interface PartyMember extends Person {
  /** ← `party_participants.id`. 참여 의사(`run_signups`)를 쓸 때 필요하다. */
  readonly participantId: string;
  /** ← 파티 안에서의 관리 번호. 재배열 금지, 빈 번호 재사용 금지. */
  readonly seatNo: number;
  /**
   * **이 파티에 데려가는 캐릭터.** ← `party_participants.character_id`
   *
   * `null` 은 정상 상태다 — 아직 고르지 않았거나, 게스트라 캐릭터 개념이 없다.
   * 런 단위로 다른 캐릭터를 데려가는 것은 `run_signups.character_id` 가 따로 표현한다.
   */
  readonly characterId: string | null;
  /** ← `characters.character_name`. 표시 조합은 `lib/domain/participant-label.ts` 가 소유한다. */
  readonly characterName: string | null;
  /** ← `characters.is_main`. 본캐면 `더저`, 아니면 `더저(메검메)` 로 표시된다. */
  readonly isMainCharacter: boolean;
}

/**
 * 파티 목록에 얹히는 **구성원 한 명의 최소 정보**.
 *
 * `PartyMember` 와 다르다 — 저쪽은 로스터를 편집하려고 `participantId` · `seatNo` 까지
 * 들고 있는 무거운 타입이고, 이쪽은 **"이 파티가 어느 파티인지 알아보게 하는"** 데만 쓰는
 * 두 글자다. 파티 목록은 한 번에 열 개가 넘게 오므로 그 차이가 payload 에 그대로 남는다.
 */
export interface PartyMemberBrief {
  /** ← `party_participants.display_name` (정식 사용자는 본캐 닉네임). */
  readonly displayName: string;
  /**
   * **이 파티에 데려가는 캐릭터.** ← `party_participants.character_id → characters`
   *
   * `null` 이면 아직 고르지 않은 것이고, 그때 **화면은 `displayName` 을 캐릭터로 읽는다** —
   * 정식 사용자의 표시명은 본캐 닉네임이기 때문이다(§2.1: 계정은 본캐 닉네임으로 식별).
   * 즉 "캐릭터가 없는 사람"은 없다. 있다면 **어느 캐릭터로 가는지 아직 안 정한 것**이다.
   *
   * ⚠️ 그래서 여기에 `캐릭터 미정` 같은 꼬리표를 붙이지 않는다(2026-09-02 발주자:
   *    *"캐릭터 미정 말고 실제 캐릭터 말하는거임"*). 이름 자리에 이미 실제 캐릭터가 있다.
   */
  readonly characterName: string | null;
  /**
   * 레벨 · 직업 — **추적 캐릭터 목록에서 보여 주는 그 값**이다(발주자: *"추적캐릭터에서
   * 보여주는 그 캐릭터가 보이게"*). 캐릭터를 고른 구성원만 갖는다.
   *
   */
  readonly characterLevel: number | null;
  readonly characterClass: string | null;
  /**
   * 초상화. ← `characters.image_url`
   *
   * ★ **여기서 넥슨을 부르지 않는다.** 초상화는 `/character/basic` 을 캐릭터당 한 번
   *   불러야 나오고(§2.1.1), 파티 목록을 열 때마다 구성원 수만큼 부르는 것은 하루
   *   1,000콜 예산에서 감당할 수 없다. 대신 **캐릭터 선택 모달이 이미 부른 그 응답**을
   *   `/api/nexon/character/basic` 이 DB 에 적어 두고(2026-09-02), 여기서는 적힌 것만 읽는다.
   * ⚠️ 그래서 `null` 이 **정상 상태**다 — 그 캐릭터를 아직 선택 모달에서 본 적이 없다는
   *    뜻이고, 화면은 실루엣을 그린다. 오류가 아니다(§2.1.1 초상화 규약).
   */
  readonly characterImageUrl: string | null;
  /** ← `party_participants.guest_id is not null`. */
  readonly isGuest: boolean;
}

/**
 * 파티 목록에 얹히는 **보스 한 줄의 최소 정보**.
 *
 * `PartyBoss` 와 다르다 — 저쪽은 일정을 잡고 제목을 지으려고 `shortName` · `cycle` ·
 * `maxParty` · `crystalPriceMeso` · `sortOrder` 까지 들고 있는 무거운 타입이고, 이쪽은
 * **"이 파티를 얼굴로 알아보게 하는"** 세 가지뿐이다. `PartyMemberBrief` 가 같은 이유로
 * 같은 모양을 하고 있다 — 파티 목록은 한 번에 열 개가 넘게 오므로 그 차이가 payload 에
 * 그대로 남는다.
 *
 * ★ 아이콘을 그리는 데 필요한 것은 정확히 셋이다: 파일을 고를 `bossDifficultyId`,
 *   테두리 난이도 색을 정하는 `difficulty`(§4 — 난이도는 색으로 인코딩한다), 그리고
 *   `title` 에 올릴 `koreanName`. 그 밖의 것은 싣지 말 것 — 실측 30개 파티에 파티마다
 *   보스가 몇 개씩이라, 한 필드를 더하면 그 수만큼 곱해져 나간다.
 * ★ **순서 필드가 없다.** 생산자가 `sort_order` 로 정렬한 뒤 배열로 넘기고, 배열 순서가
 *   곧 표시 순서다. 필드로 두면 그리는 쪽이 매번 다시 정렬해야 하고, 그 정렬을 빼먹는
 *   화면이 반드시 하나 생긴다.
 */
export interface PartyBossBrief {
  readonly bossDifficultyId: BossDifficultyId;
  /** ← `boss_difficulties.korean_name`. 예: `하드 카링` */
  readonly koreanName: string;
  readonly difficulty: BossDifficultyTier;
}

/** ← 출처: `parties` */
export interface Party {
  readonly partyId: PartyId;
  /**
   * **이 파티를 만든 사람인가.** ← `parties.owner_user_id === 보는 사람`
   *
   * 해체(터트리기) 권한의 근거다(발주 요구 2026-08-20). 화면은 이 값으로 버튼을
   * 보일지 정하지만, **판정은 서버가 한다** — 버튼을 숨기는 것은 안내이지 방어가 아니다.
   */
  readonly isOwner: boolean;
  /**
   * ← `parties.name` (DB 는 not null, 1~60자).
   * 사용자가 비워 두면 구성원 이름으로 요약해 채운다(`우레푸 외 3명`) —
   * 빈 문자열을 저장하지 않고 만들 때 결정한다.
   */
  readonly name: string;
  readonly visibility: "private" | "link" | "public";
  readonly defaultCapacity: number;
  /** 목록에서 파티를 구분하는 데 쓰는 보조 정보. ← `count(party_participants)` */
  readonly memberCount: number;
  /**
   * 구성원 미리보기 — **파티를 구분하려고** 싣는다
   * (발주 지시 2026-09-01: *"파티 고를때 파티원도 다 보이게 해서 해줘 이름이 비슷해서
   * 하나도 모르겠음"*). 실측된 이름들이 `발벨3인` · `익세 4인` · `세쌀카2인523` ·
   * `세쌀카2인물결` 처럼 보스 줄임말 + 인원이라 **이름만으로는 서로 구분되지 않는다.**
   * 구분에 실제로 쓰이는 정보는 "누가 들어 있나"다.
   *
   * ★ **합친 문자열이 아니라 조각으로 싣는다**(2026-09-02: *"캐릭터 실제로 보여주고
   *   싶은데"*). 처음에는 `participantLabel` 이 만든 `더저(무르겨르)` 한 줄이었는데,
   *   그 규칙은 **본캐로 참여하면 괄호를 붙이지 않는다** — 그래서 절반의 사람은 캐릭터가
   *   화면에 아예 나오지 않았다. 화면마다 캐릭터를 어떻게 보일지(굵기·줄·색)가 다르므로
   *   **조합은 그리는 쪽에 맡기고 여기서는 재료만 준다.**
   * ★ `member_no` 순서다. 카톡에서 `1번` 이라 부르는 그 순서와 같아야 한다(§1.4).
   * ★ **남의 공개 파티는 빈 배열이다.** 공개 게시판 뷰(`v_public_party_board`)는 인원수만
   *   내주며, 이름을 보태려고 그 공개면을 넓히지 않는다 — 고르는 데 필요한 것은 내가 낀
   *   파티를 구분하는 일이고, 그건 이 값으로 이미 된다.
   */
  readonly members: readonly PartyMemberBrief[];
  /**
   * ← `parties.name_is_custom` (마이그레이션 22).
   *
   * `false` = 보스 줄임말 + 정원으로 만든 **자동 제목**이라, 보스 목록이나 정원이 바뀌면
   * 서버가 다시 만든다(`익세 하대 하카 2인`).
   * `true` = 사람이 직접 적은 제목이라 **자동 생성이 절대 덮지 않는다.**
   *
   * ★ 편집 화면은 이 값으로 이름 칸의 초기값을 정한다 — 자동 제목이면 칸을 비워 두고
   *   자동 제목을 placeholder 로 보여 준다. 자동 제목을 그대로 칸에 넣어 두면 사용자가
   *   손대지 않고 저장하는 순간 "사람이 정한 이름"으로 굳어 버린다.
   * ★ 남의 공개 파티는 편집 대상이 아니므로 언제나 `true` 로 온다(그 이름에 손대지 않는다).
   */
  readonly nameIsCustom: boolean;
  /**
   * 이 파티가 **묶어서 도는 보스**의 얼굴용 추림 (`party_bundle_bosses`, `sort_order` 순).
   *
   * ★ **여기 실린 이유는 왕복 N건을 지우는 것이다** (2026-10-04). 파티를 얼굴로 고르는
   *   화면은 줄마다 보스 아이콘이 필요한데, 이 값이 없던 동안에는 클라이언트가
   *   `GET /api/schedule/parties/{id}/bosses` 를 **파티당 한 번** 불렀다 — 실측 파티 30개면
   *   한 화면에 30건이라, 그것을 가리려고 "앞 8개만 받고 스크롤하면 더 받는" 꼼수까지
   *   들어가 있었다. 서버는 `party_bundles` + 자식을 `.in(party_id, …)` 로 **한 번** 읽으면 끝이다.
   * ★ **낱장 셋으로 충분하다**(`PartyBossBrief`). 전체 보스 행(`PartyBoss`)은 일정을 실제로
   *   잡을 때만 필요하고, 그건 파티를 고른 뒤 `party.bosses(partyId)` 조회가 이미 진다.
   * ★ **마이그레이션 미적용이면 빈 배열이다.** 에러가 아니라 "아직 기능이 없다"이고,
   *   화면은 보스 얼굴 줄이 없는 모양으로 그린다(`fetchPartyBosses` 와 같은 판단).
   * ⚠️ 남의 공개 파티도 같이 채운다 — `fetchPartyBosses` 가 이미 공개 파티의 보스를
   *    비로그인에게도 내준다(그 화면이 "이 파티는 무엇을 도는가"를 못 보여 주면 공개할
   *    이유가 없다). 새 노출이 아니라 **이미 열려 있는 것을 한 번에 실어 주는 것**이다.
   */
  readonly bosses: readonly PartyBossBrief[];
}

/**
 * 파티에 등록된 보스 한 줄. ← 출처: `party_bundle_bosses` (+ `v_boss_catalog`)
 *
 * 발주 요구(원문): "파티 정보 자체에 보스가 등록된다. 같은 파티에 보스가 여러개
 * 있을수도있고 추가될수도있고 삭제될수도있다."
 *
 * ⚠️ `sortOrder` 는 **표시 순서이지 관리 번호가 아니다** (§1.4 와 다르다).
 *    `member_no` / `run_no` 는 대화에서 사람·일정을 가리키는 이름이라 재배열이 금지되지만,
 *    보스 순서는 "연달아 도는 차례"라 사용자가 바꿔도 된다. 대신 **제목이 따라 바뀐다.**
 */
export interface PartyBoss {
  readonly bossDifficultyId: BossDifficultyId;
  /** ← `boss_difficulties.korean_name`. 예: `하드 카링` */
  readonly koreanName: string;
  /** ← `bosses.korean_name`. 예: `카링` */
  readonly bossKoreanName: string;
  /**
   * ← `boss_difficulties.short_name`. 예: `하카`
   *
   * ★ 마이그레이션 22 미적용이면 서버가 `koreanName` 을 그대로 넣어 준다 —
   *   제목이 길어질 뿐 틀리지 않는다. 규칙으로 지어내지 않는다.
   */
  readonly shortName: string;
  readonly difficulty: BossDifficultyTier;
  readonly cycle: BossCycle;
  /** ← `boss_difficulties.max_party`. **소프트 상한** (§1.3 D5). */
  readonly maxParty: number;
  /** ← 현재 유효 결정석 기본가(솔로). `null` = 미확인 (§1.3 D4). **0 이 아니다.** */
  readonly crystalPriceMeso: MesoOrUnknown;
  /** 1부터. 표시·연속 배치 순서다. */
  readonly sortOrder: number;
  /**
   * ← `party_bundle_bosses.duration_minutes`. **이 묶음이 이 보스에 쓰는 시간(분).**
   *
   * 발주 지시(2026-10-11): *"파티 보스 시간에대한 수정이 필요함. (…) 한번 수정되면
   * 저장되어 항상 이용되도록."*
   *
   * ★ `null` = **정하지 않았다.** `0` 도 `20` 도 아니다 — 화면과 서버가
   *   `DEFAULT_RUN_MINUTES`(`@/lib/domain/run-grouping`)로 접는다. 둘을 구분해 두는
   *   이유는 기본값을 25분으로 바꿀 때 **정하지 않은 파티만** 따라와야 하기 때문이다
   *   (§1.3 D4 와 같은 기조).
   * ★ 범위는 1~20 이며 `party_runs.duration_minutes` 와 **같은 경계**다. 값의 주인은
   *   `RUN_DURATION_MIN/MAX`(`@/lib/domain/run-grouping`) 한 곳이다.
   *   ⚠️ 상한은 2026-10-11 에 600 → **20** 으로 내려왔다(발주 정정: *"보스 하나당
   *      최대시간이 20분"*). 이 값이 재는 것은 **한 판**이고, 묶어 도는 한 덩이의 길이는
   *      보스별 값의 **합**이므로 60분 묶음은 그대로 표현된다.
   *   ⚠️ 하한은 2026-10-21 에 5 → **1** 로 내려왔다(발주: *"하드 진힐라는 거의 1~2분"*).
   *      1~3분에 끝나는 보스를 5분으로 올려 적던 한계가 그것으로 사라졌다.
   */
  readonly durationMinutes: number | null;
}

/**
 * 파티의 보스 목록 **전체 교체**.
 * ← 대응: `public.set_party_bundle_bosses(bundle, ids[], durations[])`
 *   (서버가 `partyId` → 묶음 id 로 바꿔 넘긴다. 입력이 여전히 파티 단위인 이유는
 *    1단계에서 파티마다 묶음이 하나이고, **화면이 한 픽셀도 바뀌지 않는 것**이 조건이기
 *    때문이다. 묶음을 고르는 입력은 2단계에서 생긴다.)
 */
export interface SetPartyBossesInput {
  readonly partyId: PartyId;
  /** 배열 **순서가 곧 표시·배치 순서**다. 빈 배열은 "전부 지운다"이며 정상 입력이다. */
  readonly bossDifficultyIds: readonly BossDifficultyId[];
  /**
   * 보스별 소요 시간(분). `bossDifficultyIds` 와 **같은 길이**이며 같은 자리끼리 짝이다.
   * 원소 `null` = 그 보스는 "정하지 않음".
   *
   * ★ **생략(`undefined`)하면 기존 값이 보존된다.** 보스 **목록**을 소유한 화면이 보스당
   *   소요 시간까지 소유하지는 않기 때문이다 — 목록만 저장하는 호출이 계약상 정상이고,
   *   보존이 없으면 그 저장마다 사용자가 건드리지도 않은 값이 날아간다. 보존은 DB 함수가
   *   한다(delete 전에 스냅샷). 호출자에게 "현재 값을 읽어 다시 실어 보내라"를 요구하면
   *   그 왕복을 빼먹은 경로가 조용히 값을 지운다.
   *   ⚠️ 2026-10-11 정정 — 처음에는 근거로 *"로스터 편집 경로가 소요 시간을 모른다"* 를
   *      댔는데, 실측 결과 `updatePartyRoster` 는 `party_bosses` 를 건드리지 않는다.
   *      날리는 주체는 **같은 창이 따로 보내는 `PUT /bosses`** 다. 사건은 실재하고
   *      경로 이름만 틀렸다(자세한 경위는 `schedule-repo.writePartyBosses` 머리말).
   * ★ ⚠️ **`[null, null, …]` 은 생략과 정반대다 — 기존 값을 전부 지운다.** 원소 `null` 이
   *   "그 보스는 정하지 않음"이므로 배열을 주는 것은 "전부 말했다"는 뜻이다. 화면이 "아직
   *   안 적은 칸"을 `null` 로 채워 보내면 **저장마다 값이 날아간다.** 아직 아무 칸도 고치지
   *   않았다면 **필드를 아예 보내지 마라.**
   * ★ 길이가 다르면 **400** 이다. 짧은 쪽을 맞추면 어느 보스의 시간인지 한 칸씩
   *   어긋나고, 그 어긋남은 그럴듯하게 그려져 아무도 알아채지 못한다.
   */
  readonly durationMinutes?: readonly (number | null)[];
}

/**
 * 아직 계정이 없는 사람을 **닉네임만으로** 파티에 넣을 때 쓰는 이름 목록.
 * ← 대응: `insert into guest_profiles(display_name)` + `party_participants(guest_id)`
 *
 * 발주 요구(원문): "그냥 닉네임만으로도 파티 만들수있게 해야함. 상대방이 참여 안할수도있잖아."
 *
 * ★ **이미 파티에 있는 게스트는 여기 넣지 않는다.** 그들은 이미 `guest_profiles.id` 를
 *   가진 `PersonId` 이므로 `memberPersonIds` 로 들어온다. 이 목록은 **이름으로 넣는
 *   사람** 전용이다.
 *
 * ⚠️ **2026-10-19 — 같은 이름이 후보에 이미 있으면 서버가 그 게스트를 재사용한다.**
 *    그전까지는 넣을 때마다 무조건 새 행이 생겼고, 그 결과 게스트 59개 중 이름 종류가
 *    49개(= 같은 이름 8종)가 됐다. 중복 다섯 건은 **같은 파티 생성 요청이 3~5초 간격으로
 *    두 번** 들어와 만들어졌고(실측), 재사용이 그 경로를 멱등하게 만든다.
 *    **동명이인은 여전히 만들 수 있다** — 그 의사는 `forceNewGuestNames` 가 나른다.
 */
export type GuestNameInput = readonly string[];

/** 새 파티 만들기. ← 대응: `insert into parties` + `party_participants` 벌크 삽입 */
export interface CreatePartyInput {
  /** 비어 있으면 구성원 이름으로 자동 요약한다. */
  readonly name: string;
  readonly memberPersonIds: readonly PersonId[];
  /** 닉네임으로 넣을 게스트. 생략하면 없는 것으로 본다. */
  readonly guestNames?: GuestNameInput;
  /**
   * `guestNames` 중 **같은 이름이 이미 있는 걸 알고도 새로 만들라**고 한 이름.
   *
   * 이 목록에 없는 이름은 서버가 **후보 안의 같은 이름 게스트를 재사용**한다. 화면이
   * "이미 있습니다 — 이 사람인가요?" 를 띄우고도 사용자가 `그래도 새로 추가` 를 눌렀을
   * 때만 여기 담긴다(`member-select-grid.tsx`). 동명이인을 금지하지 않기 위한 장치이며,
   * 유니크 제약으로 막는 길을 **일부러 택하지 않았다** — 그러면 진짜 다른 사람을 넣을
   * 수 없게 된다.
   */
  readonly forceNewGuestNames?: GuestNameInput;
  /**
   * 이 파티가 **묶어서 도는 보스**. 배열 순서가 곧 표시·배치 순서다.
   *
   * ★ 파티를 만들 때 함께 받는 이유는 **제목이 여기서 나오기 때문**이다. 만든 뒤에
   *   따로 등록하게 하면 파티가 잠깐 `우레푸 외 2명` 이라는 이름으로 존재했다가 바뀐다.
   * ★ 생략·빈 배열도 정상이다. 그때는 예전처럼 구성원 이름으로 요약한다.
   */
  readonly bossDifficultyIds?: readonly BossDifficultyId[];
}

/**
 * 로스터 편집. ← 대응: `party_participants` 삽입 + `left_at` 세팅(소프트 삭제)
 *
 * ⚠️ 빠진 사람의 번호는 **비운 채로 두고 재사용하지 않는다.** 새로 들어온 사람은
 * 그 파티의 `max(member_no) + 1` 을 받는다 (§1.4).
 */
export interface UpdatePartyRosterInput {
  readonly partyId: PartyId;
  readonly memberPersonIds: readonly PersonId[];
  /** 닉네임으로 넣을 게스트. 이미 파티에 있는 게스트는 `memberPersonIds` 쪽이다. */
  readonly guestNames?: GuestNameInput;
  /**
   * `guestNames` 중 **동명이인으로 새로 만들라**고 한 이름. 나머지는 후보 안의 같은
   * 이름 게스트를 재사용한다 — 근거는 `CreatePartyInput.forceNewGuestNames`.
   */
  readonly forceNewGuestNames?: GuestNameInput;
  /**
   * 파티 이름. **`undefined` 는 "건드리지 않는다"** 이고 빈 문자열과 다르다.
   *
   * · 값이 있으면  → 그 이름으로 바꾸고 `name_is_custom = true` (자동 제목이 덮지 않는다)
   * · 빈 문자열이면 → `name_is_custom = false` 로 되돌리고 **자동 제목을 다시 만든다**
   *
   * 2026-08-20 에 추가했다. 그전에는 편집 화면이 이름 칸을 보여 주고 값을 받아 놓고도
   * 그 값을 **어디에도 보내지 않아** 저장이 안 됐다(발주 지적: *"파티명 수정이 안돼"*).
   */
  readonly name?: string;
}

/**
 * **이 파티에 어느 캐릭터로 들어가 있는가**를 정한다.
 * ← 대응: `update party_participants set character_id = ... where id = 내 참가자 행`
 *
 * ★ 대상은 **언제나 세션 본인의 참가자 행**이다. 남이 어느 캐릭터로 갈지는 본인만 아는
 *   정보이고, 받지 않는 값은 위조될 수 없다 — 그래서 "누구의" 를 받는 자리가 없다.
 * ★ `characterId === null` 은 "지정 해제"다. 에러가 아니라 정상 입력이다.
 */
export interface UpdatePartyCharacterInput {
  readonly partyId: PartyId;
  readonly characterId: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 초대 · 승계 (게스트 → 정식 계정)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 게스트 한 명에게 발급한 초대 링크. ← 대응: `guest_profiles.claim_token_hash`
 *
 * ⚠️ **`token` 은 발급 응답에서 딱 한 번만 존재한다.** 서버는 SHA-256 해시만 보관하므로
 *    (마이그레이션 05 의 컬럼 주석 · CLAUDE.md §2.1 의 API 키 원칙과 같은 기조)
 *    잃어버리면 재발급뿐이고, 재발급하면 이전 링크는 즉시 죽는다.
 *
 * ★ 링크는 **파티가 아니라 사람에게** 붙는다. 그래서 이 한 장으로 그 사람이 끼어 있는
 *   파티가 전부 따라온다 — 발주 요구("1,2,3 파티에만 그사람이 끼어있다 … 바로 그
 *   초대된 친구에게도 파티 시간이 뜨는거지")가 정확히 이 모양이다.
 */
export interface GuestInvite {
  readonly guestPersonId: PersonId;
  readonly guestDisplayName: string;
  /** 원문 토큰. **이 응답 이후로는 어디에도 없다.** */
  readonly token: string;
  /** 이 링크를 받는 사람이 들어오게 될 파티 이름들. 화면이 "무엇이 딸려오는지" 설명한다. */
  readonly partyNames: readonly string[];
}

/**
 * 초대 링크를 열었을 때 보이는 내용. **비로그인도 볼 수 있다** — 그래야 받는 사람이
 * "이게 뭔지" 먼저 확인하고 로그인할지 정한다.
 */
export interface InviteSummary {
  readonly guestDisplayName: string;
  /** 그 게스트가 살아 있는 참가자로 들어가 있는 파티 이름들. */
  readonly partyNames: readonly string[];
  /** 이미 누군가에게 승계된 초대인가. `true` 면 링크는 더 이상 쓸 수 없다. */
  readonly alreadyClaimed: boolean;
}

/**
 * 승계 결과. ← `public.claim_guest_profile()` 의 반환값 그대로.
 *
 * - `movedParticipants` : 게스트 행이 그대로 내 계정 행으로 **전환**된 수.
 *   **`member_no` 는 손대지 않으므로 번호가 유지된다** (§1.4).
 * - `mergedParticipants`: 같은 파티에 내 정식 행이 이미 있어 **합쳐진** 수.
 *   실제로 생긴다 — 내가 이미 들어간 파티에 누군가 내 닉네임으로 게스트를 또 넣은 경우.
 */
export interface InviteClaimResult {
  readonly movedParticipants: number;
  readonly mergedParticipants: number;
  readonly partyNames: readonly string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// 가능 시간 — **제외(특이사항)만 남았다**
// ─────────────────────────────────────────────────────────────────────────────
/*
 * ★ 2026-09-28 — 발주 지시로 `일정 계획` 화면과 **가능 시간 겹쳐보기**가 삭제되면서
 *   여기 있던 타입 열둘이 함께 없어졌다: 요일/주기 반복 패턴(입력·저장) · 교대 주기 ·
 *   가능시간 방식 · 근무 프리셋과 날짜 배정 · 해석된 가용 구간 · 런 점유 · 겹침 창,
 *   그리고 패턴 전용이던 `IsoWeekday`.
 *
 * ⚠️ **DB 표는 그대로 있다**(발주 결정 — 화면·코드만 걷어낸다. 마이그레이션 없음).
 *    다시 필요해지면 `supabase/migrations` 의 컬럼 모양 그대로 되살리면 된다.
 *
 * ★ 아래 둘만 남는다 — **카톡 봇의 `!제외` / `!제외해제`** 가 쓴다
 *   (`features/bot/server/commands.ts` → `schedule-repo` 의 self-scoped 함수 셋).
 */

/**
 * 특이사항(제외) 한 건의 **입력 모양**. ← 대응: `availability_exceptions` 삽입
 *
 * ★ **뺄셈 전용이다.** "이 날짜(또는 그 날의 이 구간)는 안 됨"이 표현할 수 있는 전부다.
 *   사유·메모·"대신 이 시간에 됨"은 **의도적으로 없다** (§1.4).
 * ★ 둘 다 `null` 이면 그날 전체 제외. 하나만 `null` 인 입력은 거부한다.
 */
export interface AvailabilityExceptionInput {
  readonly dayKey: KstDayKey;
  readonly startMinute: number | null;
  readonly endMinute: number | null;
}

/**
 * 특정 날짜를 **깎아 내는** 예외. ← 출처: `availability_exceptions`
 *
 * ★ **뺄셈 전용이다** (§1.4). "이 날짜(또는 그 날짜의 이 구간)는 안 됨"만 표현한다.
 *   패턴에 없는 시간을 **추가하는 수단이 아니다** — 그럴 일이 생기면 패턴을 넓히는 것이 답이다.
 *   (그래서 예전 `kind = 'custom_hours'` 는 없어졌다. 남은 의미는 하나뿐이라
 *    구분자 대신 **범위의 널 여부**로 전체/부분을 나타낸다.)
 *
 * ★ **사유는 선택 사항이다.** 이유 없이 "이때 안 돼요"만 남겨도 되며,
 *   화면은 메모 입력을 강요하지 않는다.
 *
 * ★ **적용은 벽시계 시각 기준이다** (§1.4). "목요일 제외" = KST 목요일에 속하는
 *   **어떤 순간도** 가능하지 않음. 수요일 패턴에서 넘어온 목 00:00~02:00 도 잘린다.
 *   패턴 행 단위로 지우면 못 온다고 말한 사람이 새벽 1시에 예약 가능한 채로 남는다 —
 *   스케줄링에서 거짓 "가능"은 거짓 "불가"보다 항상 비싸다.
 */
export interface AvailabilityException {
  readonly id: string;
  readonly personId: PersonId;
  readonly dayKey: KstDayKey;
  /**
   * 제외 구간(KST 벽시계 분, 0~1440). **둘 다 `null` 이면 그날 전체 제외.**
   * 하루 안으로 닫혀 있다 — 자정을 넘겨 빼고 싶으면 다음 날에도 예외를 하나 더 둔다.
   * 그래야 "목요일 제외"의 의미가 날짜와 정확히 일치한다.
   */
  readonly startMinute: number | null;
  readonly endMinute: number | null;
  /** 사유. **선택 사항** — `null` 이 정상이다. */
  readonly note: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 보스 마스터
// ─────────────────────────────────────────────────────────────────────────────

/** ← 출처: enum `boss_difficulty_tier` */
export type BossDifficultyTier = "easy" | "normal" | "hard" | "chaos" | "extreme";

/**
 * ← 출처: enum `boss_cycle`. **불변이 아니다** — 2026-06-18 패치로 실제로 바뀌었다.
 *
 * ★ `season` 은 **집계 축**이지 초기화 축이 아니다(2026-08-26 발주 지시:
 *   *"시즌보스는 주간과 관련없어. 주간, 월간, 시즌보스 이렇게 세가지로 나눠"* ·
 *   *"하지만 시즌보스는 주간마다 초기화돼"*). 초기화는 주간과 같고, 12칸·주간 수익
 *   집계에서만 빠진다. DB 쪽 근거는 `v_character_boss_plan_status` 의 CASE 가
 *   season 을 ELSE(주차)로 떨어뜨린다는 것이다 — 마이그레이션 47 머리말 참고.
 */
export type BossCycle = "daily" | "weekly" | "monthly" | "season";

/**
 * 보스 엔트리 하나(= 보스 × 난이도).
 *
 * ← 출처: **코드 상수** `@/lib/boss-master` (2026-08-18). 그 상수는 시드 마이그레이션
 *   (`bosses` + `boss_difficulties` + `boss_crystal_prices` + `boss_aliases`)에서
 *   생성되며 `pnpm boss-master:check` 가 어긋남을 막는다. 뷰 `v_boss_catalog` 는
 *   DB 에 그대로 있지만 **앱은 더 이상 읽지 않는다.**
 */
export interface BossCatalogEntry {
  readonly bossDifficultyId: BossDifficultyId;
  readonly bossId: string;
  /** ← `boss_difficulties.korean_name`. UI·봇 응답에 그대로 쓴다. 예: `하드 스우` */
  readonly koreanName: string;
  /** ← `bosses.korean_name`. 예: `스우` */
  readonly bossKoreanName: string;
  /**
   * ← `boss_difficulties.short_name` (마이그레이션 22). 예: `하스`
   *
   * **좁은 자리 전용**이다 — 파티 묶음 제목, 목록 칩, 카톡 평문. 카드처럼 난이도 라벨을
   * 따로 그리는 자리에서는 `koreanName` / `bossKoreanName` 을 쓴다(줄임말에 이미 난이도가
   * 들어 있어 "하드 / 하스"로 두 번 말하게 된다).
   *
   * ★ 마이그레이션 미적용이면 서버가 `koreanName` 을 그대로 넣는다. 규칙으로 추론하지 않는다.
   */
  readonly shortName: string;
  readonly difficulty: BossDifficultyTier;
  readonly cycle: BossCycle;
  /**
   * ← `boss_difficulties.max_party`. **소프트 상한이다** (§1.3 D5).
   * DB 는 초과를 막지 않는다. 앱은 **경고만** 하고 등록을 차단하지 않는다.
   */
  readonly maxParty: number;
  /**
   * ← `boss_crystal_prices.price_meso` (그 시점 유효가). **솔로 기준 가격**이다.
   * 실지급은 `floor(price / partySize)` (DB-SCHEMA 난제 5 R1).
   * `null` = 미확인(§1.3 D4 — 벨로나 3난이도가 실제로 null 이다). **0 이 아니다.**
   */
  readonly crystalPriceMeso: MesoOrUnknown;
  /**
   * ← `boss_difficulties.released`. 미출시/폐지는 행 삭제 대신 false.
   * 시즌 보스의 false 는 "끝났다"는 뜻이라 고르는 목록에 나오지 않는다(`isRetiredBoss`).
   */
  readonly released: boolean;
  /**
   * ← `boss_difficulties.counts_toward_weekly_limit`. 주간 결정석 **12칸을 먹는가.**
   *
   * 거의 언제나 `true` 다. `false` 는 `cycle: "weekly"` 이면서도 12칸에 들어가지 않는
   * 시즌/이벤트 보스뿐이다(메이린 · 2026-08-25). 이 값을 보지 않고 `cycle` 만으로
   * 12칸을 세면 그 보스 하나 때문에 체크리스트가 `13/12` 를 띄우고, 밤 동기화가 그
   * 캐릭터를 "다 찼다"로 보고 건너뛰어 **정작 그 보스의 클리어를 못 받는다.**
   */
  readonly countsTowardWeeklyLimit: boolean;
  /**
   * ← `boss_difficulties.challengers_world_only`. **챌린저스 월드 캐릭터만** 도전할 수 있는가.
   *
   * 거의 언제나 `false` 다. `true` 는 공지가 챌린저스 전용이라고 적은 시즌 보스뿐이다
   * (힐데 · 메이린). 시간별 동기화(`selectCandidates`)는 이 보스의 12/12 면제를 챌린저스 계열
   * 캐릭터(`isChallengersWorld`)에게만 준다 — 일반 월드 캐릭터는 끝내 잡을 수 없다.
   */
  readonly challengersWorldOnly: boolean;
  /** ← `boss_aliases.alias` 목록. 봇/검색이 쓰는 별칭("하스우", "하카"). */
  readonly aliases: readonly string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// 보스 런(일정)
// ─────────────────────────────────────────────────────────────────────────────

/** ← 출처: enum `run_status` */
export type RunStatus = "proposed" | "confirmed" | "done" | "cancelled";

/** ← 출처: enum `signup_status` */
export type SignupStatus = "going" | "maybe" | "declined";

/**
 * 런 한 건의 참가 의사 1행. ← 출처: `run_signups` (+ `party_participants` + `characters`)
 *
 * ★ **캐릭터가 핵심이다.** 주간 결정석 12개 상한은 **캐릭터당**으로 세어지므로(§1),
 *   "누가 가는가"만으로는 수익 계산이 성립하지 않는다. `run_signups.character_id` 가
 *   그 자리이며 이 타입이 화면까지 그대로 나른다.
 *
 * ⚠️ `characterId === null` 은 **정상 상태**다 — 다른 사람이 대신 넣어 준 참가 의사에는
 *   그 사람이 어느 캐릭터로 갈지 알 방법이 없다. 본인이 신청할 때 채워진다.
 *   에러로 그리지 말고 "캐릭터 미지정"으로 표시한다.
 */
export interface RunParticipant {
  /** ← `run_signups.id` */
  readonly signupId: string;
  /** ← `party_participants.id` */
  readonly participantId: string;
  /** ← `party_participants.user_id ?? guest_id` */
  readonly personId: PersonId;
  readonly displayName: string;
  /**
   * ← `party_participants.guest_id is not null` — 닉네임만으로 들어온 임시 참가자.
   * 게스트는 계정이 없어 캐릭터도 없으므로 이름 조합에서 괄호가 붙지 않는다
   * (`lib/domain/participant-label.ts`).
   */
  readonly isGuest: boolean;
  /** ← `party_participants.member_no` (§1.4 — 재배열 금지). */
  readonly seatNo: number;
  readonly status: SignupStatus;
  /** ← `run_signups.character_id`. `null` = 아직 어느 캐릭터로 갈지 정하지 않음. */
  readonly characterId: string | null;
  /** ← `characters.character_name`. `characterId` 가 있으면 반드시 함께 온다. */
  readonly characterName: string | null;
  /**
   * ← `characters.is_main`. 본캐로 가면 `더저`, 부캐로 가면 `더저(메검메)` 로 표시된다.
   * 조합 규칙은 `lib/domain/participant-label.ts` 한 곳이 소유한다.
   */
  readonly isMainCharacter: boolean;
  readonly worldName: string | null;
}

/**
 * 일정에 데려갈 수 있는 내 캐릭터 하나. ← 출처: `characters where is_tracked`
 *
 * ★ 후보는 **추적 캐릭터뿐**이다 (§2.1.1). 추적하지 않는 캐릭터는 인게임 스케줄러와
 *   동기화되지 않아 클리어·결정석 집계가 성립하지 않는다.
 */
export interface RunCharacterOption {
  readonly characterId: string;
  readonly name: string;
  readonly worldName: string | null;
  readonly className: string | null;
  readonly level: number | null;
  /** 본캐는 목록 맨 앞에 오고 기본 선택이 된다(§2.1 — 표시 정체성). */
  readonly isMain: boolean;
  /**
   * 이 캐릭터에 **사람이 고쳐 둔** 보스별 소요 시간(분). 키 = `bossDifficultyId`, 값이
   * 없는 보스는 키가 없다(= 추정을 따름). ← `character_boss_plans.duration_minutes` + 그 줄의 인원(`default_party_size`)
   *
   * ★ 일정 잡기 미리보기가 서버와 **같은 우선순위**(`resolveBossDuration` — 묶음 > 참여자
   *   배율 합산)로 분을 그리려면 이 값이 화면에 있어야 한다. 없으면 미리보기가 내 몫의
   *   배율을 틀리게 잡아 "저장은 15분인데 미리보기는 18분" 이 된다(2026-10-11 과 같은 종류).
   *   ★ **모든 보스**의 값이다 — 캐릭터 세기 k 를 여기서 읽는다.
   */
  readonly bossMinutes: CharacterBossMinutes;
}

/**
 * 등록된 보스 일정 한 건. ← 출처: `party_runs` (+ `boss_difficulties` 조인)
 *
 * ⚠️ `runNo` 는 화면·카톡에서 "2번 일정"이라고 부르기 위한 **관리 번호**다.
 * `member_no` 와 같은 규칙 — **재배열·재사용 금지, 신규는 max+1** (§1.4).
 *
 * ★ 출처는 **`party_runs.run_no`** 컬럼이다(마이그레이션 14에서 추가). 스코프는
 *   (파티) 하나뿐이고 주차를 넣지 않았다 — 일정을 다음 주로 미뤘다고 번호가 바뀌면 안 된다.
 *   INSERT 시 트리거 `party_runs_assign_run_no` 가 `max + 1` 을 채운다.
 */
export interface ScheduledRun {
  readonly runId: RunId;
  readonly partyId: PartyId;
  readonly runNo: number;
  readonly bossDifficultyId: BossDifficultyId;
  readonly bossKoreanName: string;
  /**
   * ← `boss_difficulties.short_name`. 예: `하카`
   *
   * 카드는 난이도 라벨을 따로 그리므로 카드 제목에는 쓰지 않는다. 좁은 자리(칩·요약 줄·
   * 카톡 평문)가 이 값을 쓴다 — 파티 제목과 **같은 어휘**여야 사용자가 `익세 하대 하카 2인`
   * 파티와 그 일정을 눈으로 이을 수 있다.
   */
  readonly shortName: string;
  readonly difficulty: BossDifficultyTier;
  /** ← `party_runs.scheduled_at`. `null` = **시각 미정**(겹쳐보기로 조율 중). */
  readonly scheduledAt: Date | null;
  readonly durationMinutes: number;
  readonly status: RunStatus;
  /**
   * ← `party_runs.entry_party_size`. **"실제로 몇 명이 입장했는가"** 이며
   * 기본값은 등록 참가자 수, 사용자가 고칠 수 있다 (§1.3 D3).
   * 이 값으로 `floor(가격 / entryPartySize)` 를 계산한다.
   */
  readonly entryPartySize: number;
  /** ← `party_runs.week_key` (생성 컬럼) */
  readonly weekKey: WeekKey;
  /** ← 등록 시점 보스 마스터 가격(솔로가). `null` = 미확인. */
  readonly crystalPriceMeso: MesoOrUnknown;
  /**
   * **이 열람자**가 이 런에서 가져갈 예상 분배 몫.
   * ← DB `distribute_meso(pot, keys, weights)` + 뷰 `v_run_share_weights`
   *
   * ★ **앱은 이 값을 계산하지 않는다.** 균등이든 33:67 이든 분배 규칙의 구현은
   *   `distribute_meso()` **하나뿐**이어야 한다 — 웹과 카톡 봇, 주간 집계 뷰가 같은 답을
   *   내야 하기 때문이다. TS 에 1/n 을 다시 적으면 `share_mode = 'manual'` 인 런에서
   *   화면이 실제 약정과 다른 금액을 말한다(실제로 그랬다).
   * ★ `null` = **가격 미확인**(§1.3 D4). `0` 이 아니므로 합계에 더하지 말고 따로 센다.
   * ⚠️ **열람자마다 값이 다르다.** 사람을 가로질러 더하면 안 된다. 열람자가 그 런의
   *   `going` 참가자가 아니면(비로그인 포함) 게임 기본값인 균등 몫이 들어온다 —
   *   DB `resolve_crystal_payout()` 이 미등록자에게 돌려주는 값과 같은 정책이다.
   */
  readonly viewerShareMeso: MesoOrUnknown;
  /** ← `party_runs.note`. 공개 파티에서는 비로그인에게도 보인다. */
  readonly note: string | null;
  /**
   * 이 런의 참가 의사 목록 (**캐릭터까지**). ← `run_signups`
   *
   * 사람 이름만으로는 "어느 캐릭터가 가는가"를 알 수 없고, 12개 상한이 캐릭터당이라
   * 그 정보가 없으면 수익 계산이 성립하지 않는다 (§1).
   */
  readonly participants: readonly RunParticipant[];
}

// ─────────────────────────────────────────────────────────────────────────────
// 캐릭터 (넥슨 API + `characters` 테이블)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 넥슨이 발급하는 캐릭터 식별자.
 * ⚠️ **PK 로 쓰지 않는다** — 넥슨 스펙이 "게임 콘텐츠 변경으로 변경될 수 있다"고 명시했다
 * (§1.1 / DB-SCHEMA 난제 4). 우리 PK 는 별도 UUID 이고 `ocid` 는 갱신되는 컬럼이다.
 */
export type Ocid = string;

/**
 * 소유 캐릭터 한 명.
 * ← 출처: `GET /maplestory/v1/character/list` 의 `character_list[]`
 *   (+ 저장 후에는 `public.characters`)
 *
 * ⚠️ 이 응답에는 **이미지가 없다.** 초상화는 `/character/basic` 에서 오고
 *   **캐릭터당 1콜**이라 별도 타입으로 분리했다 (§2.1.1).
 */
export interface GameCharacter {
  /** 우리 UUID PK. 아직 저장 전이면 목록 응답 기준의 임시 키다. */
  readonly characterId: string;
  /** ← `character_list[].ocid`. 목록 응답에는 항상 들어 있다. */
  readonly ocid: Ocid;
  /** ← `character_list[].character_name` */
  readonly name: string;
  /** ← `character_list[].world_name`. 표시 전용이며 필터 수단이 아니다. */
  readonly worldName: string;
  /** ← `character_list[].character_class`. 예: `비숍` */
  readonly className: string;
  /** ← `character_list[].character_level` */
  readonly level: number;
}

/**
 * 캐릭터 초상화.
 * ← 출처: `GET /maplestory/v1/character/basic` 의 `character_image` (**캐릭터당 1콜**)
 *
 * ★ `imageUrl === null` 은 **정상 상태**다 (§2.1.1). 에러 UI 로 처리하지 않는다.
 *   화면은 회색 실루엣 플레이스홀더를 그린다.
 */
export interface CharacterPortrait {
  readonly ocid: Ocid;
  readonly imageUrl: string | null;
}

/**
 * 추적 대상 선택 결과.
 * ← 대응: `public.characters` upsert (+ `characters.is_main` 부분 유니크)
 *
 * ⚠️ 전체 동기화를 하지 않는 이유(§2.1.1): 스케줄러 동기화는 **캐릭터당 1콜**이고
 *   개발 키는 하루 1,000콜이다. 실측 계정의 59명을 전부 돌리면 한 번에 하루 예산의
 *   6%가 사라진다. 그래서 **고른 캐릭터만** 추적한다.
 *
 * ⚠️ `mainCharacterId` 는 계정 전체에서 **하나**다 — 표시 정체성이 본캐 닉네임이기
 *   때문이다(§2.1). 본캐는 반드시 추적 대상에 포함된다.
 */
export interface TrackedCharacterSelection {
  readonly characterIds: readonly string[];
  readonly mainCharacterId: string | null;
}

/** 일정 등록 입력. ← 대응: `insert into party_runs (...)` (Route Handler + service role) */
export interface CreateRunInput {
  readonly partyId: PartyId;
  readonly bossDifficultyId: BossDifficultyId;
  readonly scheduledAt: Date;
  /**
   * **폴백 소요 시간(분).** 보스별 값이 아무 데도 없을 때만 쓰인다.
   *
   * ⚠️ 2026-10-11 부터 **이 값이 1순위가 아니다.** 서버(`createPartyRuns`)의 순서는
   *    `① 호출자가 명시한 보스별 값 → ② party_bundle_bosses.duration_minutes → ③ 가는
   *    참여자들의 배율 합산 추정(각자 character_boss_plans 값·인원 · 세기 k) → ④ 이 값`
   *    이다(2026-10-21 — `resolveBossDuration`). 그래서 이 값은 이제 배율도 사람 값도 없는
   *    보스에서만 닿는다. ②보다 아래인 이유: 세 호출부 모두 **상수를 그대로**
   *    여기에 담아 보내고 있어서(폼에 이 값을 고치는 칸이 없다), 1순위로 두면 파티에
   *    저장된 40분이 상수 20분에 조용히 덮인다. 보스별 값을 진짜로 지정하려면
   *    `CreateRunBundleInput.bossDurationMinutes` 를 쓴다.
   */
  readonly durationMinutes: number;
  readonly entryPartySize: number;
  /** 이 시간대에 참여 의사가 있는 파티원. ← `run_signups` 로 펼쳐진다. */
  readonly participantPersonIds: readonly PersonId[];
  /**
   * **등록자가 데려갈 캐릭터.** ← `run_signups.character_id` (등록자 본인 행에만 들어간다)
   *
   * ★ **필수다.** 결정석 12개 상한이 캐릭터당이라(§1) 캐릭터 없는 일정은 수익 계산에
   *   들어갈 수 없다. 서버가 소유·추적 여부를 확인하고 아니면 400 으로 거른다.
   *   다른 참가자의 캐릭터는 **알 수 없으므로** null 로 들어가고, 각자 신청할 때 채운다.
   */
  readonly characterId: string;
  readonly note: string | null;
}

/**
 * **묶음 일정 등록** — 체크한 보스들을 시작 시각 하나로 **연달아** 잡는다.
 * ← 대응: `insert into party_runs` × N (Route Handler + service role)
 *
 * 발주 요구(원문): "보통 묶어서 가니 파티안에 보스를 여러개 등록 하고 시간 등록할때
 * 등록된 보스를 체크해서 시간대를 등록하게 만들어."
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **순차 배치가 기본이다. 같은 시각에 몰아넣지 않는다.**
 *   ═══════════════════════════════════════════════════════════════════════════
 *   익세 → 하대 → 하카는 한 자리에서 이어서 도는 순서이지 동시에 세 군데를 가는 것이
 *   아니다. 전부 같은 시각으로 넣으면 겹쳐보기 화면에서 막대 셋이 정확히 포개져
 *   **어느 것도 읽을 수 없게 된다.** 그래서 `scheduledAt` 은 **첫 보스의 시작 시각**이고,
 *   i 번째 보스는 `시작 + (앞 보스들의 소요 시간 합)` 에 놓인다.
 *
 * ★ **소요 시간은 보스마다 다르다** (2026-10-11). 예전에는 한 값을 전부에 적용했고 이
 *   주석에 *"보스별 값이 생기면 그때 배열로 바꾼다"* 고 적어 두었다 — 그 때가 왔다.
 *   값은 `party_bundle_bosses.duration_minutes` 에 묶음 × 보스로 저장되며, **서버가 읽어서
 *   접는 것이 기본**이다. 그래야 웹과 봇이 같은 값을 보고, 화면이 깜빡 잊어도 틀린
 *   시간으로 저장되지 않는다.
 * ⚠️ 배열이 **순서 그대로** 등록된다. `run_no` 는 트리거가 삽입 순서대로 max+1 을
 *    부여하므로 `#1 익세 · #2 하대 · #3 하카` 가 된다 (§1.4 — 재배열·재사용 없음).
 */
export interface CreateRunBundleInput
  extends Omit<CreateRunInput, "bossDifficultyId"> {
  /** 체크된 보스. **1개 이상**이며 배열 순서가 곧 등록 순서다. */
  readonly bossDifficultyIds: readonly BossDifficultyId[];
  /**
   * 보스별 소요 시간(분). 주면 `bossDifficultyIds` 와 **같은 길이**여야 하고 같은
   * 자리끼리 짝이다. 원소 `null` = "이 보스는 지정하지 않음"(서버가 파티 값 →
   * 기본값으로 접는다).
   *
   * ★ **생략이 정상이다.** 생략하면 서버가 `party_bundle_bosses` 에서 읽어 접는다 — 등록 창이
   *   아무것도 몰라도 파티에 저장된 값으로 정확히 깔린다.
   * ★ 명시하면 그 값을 쓰고, **동시에 `party_bundle_bosses` 에도 저장한다**(발주 지시:
   *   *"한번 수정되면 저장되어 항상 이용되도록"*). 사용자가 그 창에서 방금 고친 값이라는
   *   뜻이므로, 다음 번에도 같은 값이 나와야 한다. 저장은 **소요 시간만** 건드리는 좁은
   *   경로(`set_party_bundle_boss_durations`)로 하며 보스 목록·순서는 바뀌지 않는다.
   * ⚠️ 중복 보스가 접히면(같은 보스를 두 번 체크) **첫 자리의 값**이 남는다. 그래서
   *   서버는 접기 **전에** 두 배열을 짝지어 둔다 — 먼저 접고 나서 인덱스로 맞추면 한 칸씩
   *   어긋난다.
   */
  readonly bossDurationMinutes?: readonly (number | null)[];
  /**
   * **여러 주 반복** — 같은 요일·같은 시각으로 몇 주치를 한 번에 **행으로** 잡을 것인가
   * (2026-08-19 발주자: *"보스 일정 등록할때 고정팟 체크가 있었으면 함. 매주 같은시간에 가는
   * 파티도 있어"*).
   *
   * `1`(기본) 이면 이번 한 번만이다. `n` 이면 **이번 주를 포함해** n 주치가 각각 7일씩
   * 밀려 등록된다.
   *
   * ⚠️ **2026-12-08 — "고정팟" 은 더 이상 이 값이 아니다.** 여기 있던 *"규칙을 저장해 두고
   *    나중에 만들어 내는 방식이 아니다"* 는 그날 뒤집혔다(발주: *"고정팟 설정 기능좀 넣어줘"*).
   *    고정팟은 이제 **규칙**(`party_fixed_slots`)이고, 등록 요청의 `fixed: true` 로 걸린다 —
   *    서버가 이번 주 런을 만들고 규칙을 저장한 뒤 매주 하나씩 만든다
   *    (`features/schedule/server/fixed-slots.ts`). 옛 반론("규칙에서 매번 생성되는 화면은
   *    '지난주엔 안 갔다' 를 표현할 자리가 없다")은 **규칙이 런을 행으로 만들어 두는 것**으로
   *    풀었다: 한 주만 빠지려면 그 주 런을 지우면 되고, 지운 주는 다시 만들어지지 않는다.
   *    이 입력은 API 에 남아 있지만 화면은 언제나 1 을 보내며, `fixed` 와 함께 2 이상이면 400 이다.
   */
  readonly repeatWeeks?: number;
}

/**
 * 참가 신청(또는 캐릭터 변경). ← 대응: `run_signups` upsert (Route Handler + service role)
 *
 * ★ **본인 행만 건드린다.** 남의 참가 의사를 대신 고치지 않는다 — 어느 캐릭터로
 *   갈지는 본인만 아는 정보다.
 */
export interface SaveRunSignupInput {
  readonly runId: RunId;
  readonly characterId: string;
  readonly status: SignupStatus;
}

/**
 * 일정 **수정** 입력. ← 대응: `update party_runs set ... where id = ...`
 *
 * 발주 지시(2026-08-18): *"일정 수정 취소 삭제 하는 부분은 api 부터 먼저 만들고 있어"*
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **`runNo` 는 이 경로에서 절대 바뀌지 않는다** (§1.4).
 *   ═══════════════════════════════════════════════════════════════════════════
 *   시각을 다음 주로 옮겨도 번호는 그대로다. 트리거 `party_runs_assign_run_no` 는
 *   `before insert` 에만 붙어 있어 UPDATE 로는 재부여가 일어나지 않고, 이 입력에도
 *   번호를 담는 자리를 두지 않는다 — **받지 않는 값은 바뀔 수 없다.**
 *   카톡에서 "2번 일정"이라 부르던 대화가 조용히 다른 일정을 가리키면 안 된다.
 *
 * ★ **부분 수정이다.** `undefined` 인 필드는 건드리지 않는다. `note` 만 `null` 이
 *   "지운다"는 뜻을 갖는다(빈 메모).
 *
 * ⚠️ **보스(`bossDifficultyId`)는 바꿀 수 없다.** 일부러 뺐다.
 *    - 클리어 원장 `boss_clears` 는 `(user_id, character_id, boss_difficulty_id, week_key)`
 *      가 유니크다. 런의 보스만 갈아끼우면 이미 붙은 클리어가 **다른 보스의 수익**을
 *      가리키게 되고, 갈아끼운 보스에 그 주 클리어가 이미 있으면 유니크 충돌이 난다.
 *    - 묶음 등록(`CreateRunBundleInput`)이 보스별로 시각을 순차 배치하므로, 보스를
 *      잘못 고른 런은 **아직 클리어가 없어 삭제가 되는** 상태다. 지우고 다시 등록하는
 *      비용이 위 위험보다 훨씬 싸다.
 * ⚠️ `weekKey` 도 받지 않는다 — `party_runs.week_key` 는 `scheduled_at` 에서 파생되는
 *    **생성 컬럼**이라 UPDATE 에 실으면 에러다. 시각을 바꾸면 알아서 따라간다.
 */
export interface UpdateRunInput {
  readonly runId: RunId;
  /**
   * 새 시작 시각. `null` = **시각 미정으로 되돌린다**(겹쳐보기로 다시 조율).
   *
   * ⚠️ 클리어가 이미 붙은 런은 **같은 주차 안에서만** 옮길 수 있다. 수익은 클리어
   *    주차에 귀속되는데(§1.3 D1) `boss_clears.week_key` 는 체크 시점에 스냅샷된
   *    값이라, 런만 다음 주로 옮기면 수익이 지난주에 남아 조용히 어긋난다.
   */
  readonly scheduledAt?: Date | null;
  /**
   * DB CHECK 와 같은 1~20 범위(2026-10-11 상한 정정 — 보스 한 판은 20분을 넘지 않는다 ·
   * 2026-10-21 하한 5 → 1).
   * 서버가 다시 검증한다.
   *
   * ★ ═══════════════════════════════════════════════════════════════════════
   *   **이 값을 바꾸면 같은 묶음의 뒤따르는 런이 함께 밀린다** (2026-10-11).
   *   ═══════════════════════════════════════════════════════════════════════
   *   보스 1이 20→40 으로 늘면 같은 자리에서 이어 도는 보스 2는 20분 뒤로 가야 한다.
   *   밀지 않으면 시간표에 블록이 겹쳐 그려지고, 그건 사용자가 보는 즉시 버그다.
   *   묶음 판정은 시간표·봇과 **같은 함수**(`@/lib/domain/run-grouping`)를 쓴다 —
   *   새 판정을 발명하면 화면이 묶는 것과 서버가 미는 것이 갈라진다.
   *
   *   - 밀어낸 뒤 **겹침을 다시 본다.** 이 수정이 겹침을 **새로 만들면 409** 이며, 어떤
   *     런과 부딪히는지 문구에 적힌다. 원래 겹쳐 있던 쌍은 거절 사유가 아니다 — 그래야
   *     이미 겹친 일정을 줄여서 푸는 일이 가능하다.
   *   - `scheduledAt` 을 **같이 보내도** 이 검사는 돈다(밀기만 하지 않는다). 인자 하나를
   *     더 보내면 사라지는 보증은 보증이 아니다.
   *   - **클리어·드랍이 붙은 런은 밀지 않는다** — 이미 끝난 일이고 수익이 그 시각의
   *     주차에 매여 있다(§1.3 D1). 밀지 않았다는 사실은 응답이 알려 준다.
   *   - 고친 값은 **묶음에도 저장된다**(`party_bundle_bosses.duration_minutes`). 발주 지시:
   *     *"한번 수정되면 저장되어 항상 이용되도록."*
   */
  readonly durationMinutes?: number;
  /**
   * 입장 실제 인원. §1.3 D3 가 **사용자가 고칠 수 있어야 한다**고 못박은 값이라
   * 수정 경로에 반드시 있어야 한다. 1/n 의 분모이며 `max_party` 는 소프트 상한이라
   * 여기서 막지 않는다(§1.3 D5).
   */
  readonly entryPartySize?: number;
  /** `null` = 메모 삭제. */
  readonly note?: string | null;
  /**
   * `false` 로 보내면 **취소를 되돌린다**(복구).
   *
   * ★ 복구 경로를 만든 이유: 취소를 삭제보다 우선하는 근거가 "되돌릴 수 있어서"인데,
   *   되돌릴 길이 없으면 오조작 한 번으로 그 런이 영구히 화면에서 사라진다 —
   *   클리어가 붙어 있어 삭제도 안 되므로 사용자가 스스로 복구할 방법이 없어진다.
   *   컬럼 하나를 비우는 일이라 비용도 사실상 0 이다.
   * ★ `true` 는 받지 않는다. 취소는 `DELETE` 하나가 소유한다 — 같은 일을 두 경로가
   *   하면 반드시 갈라진다.
   */
  readonly cancelled?: false;
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 소요 시간을 고치면 **같은 묶음의 뒤따르는 런이 밀린다**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-10-11): *"이 부분은 이미 잡혀있는 일정에서도 볼수있어야되고
 * 수정할수있어야하며"*.
 *
 * 보스 1이 20→40 으로 늘면 같은 자리에서 이어 도는 보스 2는 20분 뒤로 가야 한다. 안 밀면
 * 시간표에 **블록이 겹쳐 그려지고**, 그건 사용자가 보는 즉시 버그다(겹치는 블록은 자리를
 * 반씩 나눠 쓰도록 그려지므로 증상이 조용하지도 않다).
 *
 * ★ 묶음 판정은 `@/lib/domain/run-grouping` 의 `groupConsecutiveRuns` 를 **그대로 쓴다** —
 *   규칙을 베껴 쓰지 않는다는 뜻이다.
 *   ⚠️ **"그래서 화면과 서버가 같은 묶음을 본다"는 말은 참이 아니다**(2026-10-11 정정).
 *      함수는 같고 **입력이 다르다**: 서버는 그 파티의 **모든** 비취소 런을 넣고, 시간표
 *      (`timetable-repo`)는 **보는 사람이 `going` 인 런 + 한 주차**만 넣는다. 반례 —
 *      A 21:00/20분 · B 21:20/60분 · C 22:20/20분 에서 보는 사람이 B 에 참여하지 않으면
 *      시간표는 A 와 C 를 60분 간격의 **두 블록**으로 그리는데, 서버는 한 묶음으로 보아
 *      C 까지 민다.
 *      그래도 **서버가 파티 전체를 보는 것이 옳다.** 안 보이는 런을 밟고 지나가면 그 런의
 *      주인에게는 설명 없이 겹친 일정이 남는다 — 보이는 것만 미는 쪽이 더 나쁘다.
 * ★ **클리어·드랍이 붙은 런은 밀지 않는다.** 이미 끝난 일이고 수익이 그 시각의 주차에
 *   매여 있다(§1.3 D1 — 주차 귀속이 clear 기준이다). 밀지 않았다는 사실은 응답에 실어
 *   호출자가 말할 수 있게 한다.
 * ★ 밀어낸 뒤 **겹침을 다시 본다.** 판정은 "겹치는가"가 아니라 **"이 수정이 겹침을 새로
 *   만들었는가"** 다 — 수정 전·후의 겹침 쌍 집합을 비교해 새로 생긴 쌍만 거절한다.
 *   그렇지 않으면 이미 겹쳐 있던 일정의 소요 시간을 **줄여서 푸는 일조차** 막힌다.
 *   거절할 때는 **무엇과 부딪히는지** 적고, 지목하는 상대는 **우리가 건드리지 않은 런**
 *   이어야 한다("서버가 방금 민 런을 옮기세요"는 사용자가 할 수 없는 조치다).
 */
export interface RunDurationShift {
  /** 양수면 뒤로, 음수면 앞으로 밀었다. 0 이면 이 값은 애초에 `null` 이다. */
  readonly deltaMinutes: number;
  readonly shiftedRunIds: readonly RunId[];
  /** 클리어·드랍이 붙어 **밀지 않은** 런. 화면이 "이건 그대로 뒀다"고 말해야 한다. */
  readonly keptRunIds: readonly RunId[];
  /**
   * 밀린 런들이 **밀린 뒤에** 속한 주차 전부.
   *
   * ⚠️ 2026-10-11 정정 — 처음에는 *"묶음이 목요일 00:00 경계를 넘을 수 있어서"* 라고
   *    적었는데 **그 기전은 성립하지 않는다.** `groupConsecutiveRuns` 는 KST 날짜가
   *    바뀌면 묶음을 끊으므로 한 묶음은 주 경계를 넘지 못한다. 두 주차가 생기는 길은
   *    하나뿐이다: **밀기가 런을 목 00:00 밖으로 밀어낼 때**(수요일 23:50 런을 +20분).
   * ★ **화면은 `weekKey` 와 이 목록의 합집합을 무효화해야 한다.** 밀린 런은 수정한 런의
   *   주차 목록에서 사라지고 다른 주차에 나타나는데, 한쪽만 날리면 나머지 한쪽이 유령
   *   항목을 들고 남는다(`RunEditResponse.previousWeekKey` 와 같은 이유).
   */
  readonly weekKeys: readonly WeekKey[];
}

/**
 * 일정 제거 요청의 **서버 판정 결과**.
 *
 * 발주자 확정 정책(2026-08-18 원문): *"클리어 붙은것은 취소, 안붙은건 삭제 가능하게 하고"*
 *
 * - `cancelled` — 클리어(`boss_clears.run_id`)가 붙어 있어 **행을 남기고** `cancelled_at`
 *   만 찍었다. 지우면 그 클리어가 런을 잃어 수익 이력이 끊긴다.
 * - `deleted` — 붙은 클리어가 없어 행을 제거했다.
 *
 * ★ **클라이언트는 어느 쪽인지 몰라도 된다.** 판정은 서버가 하고 결과만 알려 준다 —
 *   "먼저 물어보고 다시 부르는" 왕복은 그 사이에 상태가 바뀌면 틀린 판정을 낳는다.
 */
export type RunRemovalOutcome = "cancelled" | "deleted";
