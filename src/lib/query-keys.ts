import { IS_DEVELOPMENT } from "@/lib/env-flags";
import type { PartyId, RunId, WeekKey } from "@/types/domain";

/**
 * TanStack Query 캐시 키 규약. **이후 모든 기능이 이 파일을 경유한다.**
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 규칙 1 — 네임스페이스로 출처를 가른다
 * ─────────────────────────────────────────────────────────────────────────────
 * 모든 키는 `"db"` 또는 `"nexon"` 으로 시작한다.
 *
 * | 루트      | 출처                        | 캐시 정책                                  |
 * |-----------|-----------------------------|--------------------------------------------|
 * | `"db"`    | Supabase (Postgres + RLS)   | 전역 기본값 (staleTime 60초, §2)           |
 * | `"nexon"` | 넥슨 Open API (프록시 경유) | **staleTime ≥ 15분 강제** (§1.1)           |
 *
 * 섞으면 안 되는 이유는 캐시 무효화 범위다. 파티 일정을 하나 등록한 뒤
 * `invalidateQueries({ queryKey: queryKeys.db.root() })` 를 하면 DB 쪽만 날아가고
 * 비싼(=쿼터를 먹는) 넥슨 응답은 그대로 살아 있어야 한다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 규칙 2 — 넥슨 쿼리는 staleTime 을 15분 밑으로 내릴 수 없다 (CLAUDE.md §1.1 · §1.2)
 * ─────────────────────────────────────────────────────────────────────────────
 * 넥슨 데이터는 **평균 15분 지연**된다. 그보다 자주 물어봐도 **새 데이터는 없고
 * 쿼터만 탄다**(개발 키 1,000회/일). 그래서 "권장"이 아니라 코드로 막는다.
 *
 * 넥슨 API 를 타는 쿼리는 반드시 `nexonQueryOptions(...)` 를 스프레드해서 만든다:
 *
 * ```ts
 * useQuery({
 *   ...nexonQueryOptions(queryKeys.nexon.characterList(credentialId)),
 *   queryFn: fetchCharacterList,
 * });
 * ```
 *
 * 이 헬퍼는 두 가지를 동시에 강제한다.
 * 1. 넘긴 키가 `"nexon"` 네임스페이스가 아니면 **던진다.** (키를 잘못 고른 것)
 * 2. `staleTimeMs` 를 15분 미만으로 주면 개발 중엔 **던지고**, 프로덕션에선
 *    조용히 하한으로 **올린다.** (화면을 죽이느니 쿼터를 지킨다)
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 규칙 3 — staleTime 은 **티어**에서 고른다 (CLAUDE.md §2.4 Rule 4)
 * ─────────────────────────────────────────────────────────────────────────────
 * `session` / `db` / `nexon` 셋뿐이고, 모든 `useQuery` 는 셋 중 하나의
 * 헬퍼를 스프레드한다(`sessionQueryOptions` · `dbQueryOptions` · `nexonQueryOptions`). 그래서 **쿼리를 읽으면 그 데이터가
 * 어떤 성격인지 한 줄로 드러난다.** 숫자를 손으로 적는 자리는 이 파일 밖에 없다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 규칙 4 — 키는 **전부 이 파일**에 있다 (CLAUDE.md §2.4 Rule 5)
 * ─────────────────────────────────────────────────────────────────────────────
 * 호출부에 배열 리터럴(`["db","characters"]`)을 적으면 팩토리 모양이 바뀌는 날 조용히
 * 매칭이 끊긴다. 실제로 `auth-queries.ts` 두 곳이 그 상태였다. 검증은 한 줄이다:
 * `grep -rn "queryKey: \[" src` 의 결과가 **0건**이어야 한다.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 키 직렬화 헬퍼
// ─────────────────────────────────────────────────────────────────────────────

/*
 * ★ 2026-09-28 — `personScope()` / `rangeScope()` 가 **없어졌다.**
 *   둘은 가용시간 키(사람 집합 × 구간)만을 위한 직렬화였고, `일정 계획` 화면과 함께
 *   그 키들이 통째로 사라졌다. 남은 키 중 사람 집합이나 구간을 키로 삼는 것은 없다 —
 *   주차(`WeekKey`)와 id 하나가 전부다. 다시 필요해지면 그때 되살릴 것.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 키 팩토리
// ─────────────────────────────────────────────────────────────────────────────

export const queryKeys = {
  /** Supabase(Postgres) 에서 오는 모든 것. */
  db: {
    root: () => ["db"] as const,

    /**
     * → `/api/auth/*` (세션 · 등록된 키 · 오늘 쓴 호출량)
     *
     * ★ **넥슨이 아니라 우리 DB 다.** `/api/auth/me` 도 `/api/nexon/quota` 도 넥슨을
     *   부르지 않는다(넥슨에는 잔여량 헤더 자체가 없다 — §1.0). 그래서 `"db"` 이고
     *   15분 하한의 대상이 아니다.
     *
     * ★ 예전에는 `features/auth/data/auth-queries.ts` 안에 `authQueryKeys` 라는 두 번째
     *   팩토리가 있었다. 키가 두 곳에 살면 한쪽만 바뀌는 날이 오므로 여기로 합쳤다
     *   (§2.4 Rule 5). 그쪽 이름은 이 값을 가리키는 별칭으로만 남는다.
     */
    auth: {
      root: () => ["db", "auth"] as const,
      /** "지금 누가 보고 있는가". 계정 상태가 화면 전체를 가른다 → 세션 티어. */
      session: () => ["db", "auth", "session"] as const,
      /** 오늘 쓴 넥슨 호출량 장부. **우리 DB** 를 읽는다. */
      quota: () => ["db", "auth", "quota"] as const,
      credentials: () => ["db", "auth", "credentials"] as const,
    },

    /**
     * → `GET /api/dashboard?weekKey=…` — 대시보드 한 화면분(수익 · 파티 · 체크리스트 ·
     *   주간 보스 칸).
     *
     * ★ **한 쿼리인 것이 중요하다.** 수익 합계 · 12칸 분모 · 파티 건수는 같은 원장에서
     *   한 번에 나온 값이라, 조각으로 나눠 받으면 화면이 잠깐 서로 어긋난 숫자를 말한다
     *   (수익 화면이 mutation 응답을 통째로 얹는 것과 같은 판단).
     */
    dashboard: {
      root: () => ["db", "dashboard"] as const,
      summary: (weekKey: WeekKey) =>
        ["db", "dashboard", "summary", weekKey] as const,
    },

    /*
     * ★ 2026-09-28 — `availability.*` 키 여덟 개가 **전부 없어졌다**(발주 지시:
     *   겹침 보기까지 같이 삭제). 조회하는 화면도 라우트도 남아 있지 않다.
     *
     *   ⚠️ 함께 지워야 했던 것이 **다른 기능의 무효화 목록**이다. `availability.root()`
     *      를 날리던 자리가 셋 있었고(친구 워크스페이스 · 보스 계획의 일정 모달 ·
     *      일정 등록), 키 팩토리에서만 지우면 그 호출부는 **컴파일은 되지만 아무것도
     *      날리지 않는 코드**로 남는다. 그래서 같은 커밋에서 호출부도 함께 걷어냈다.
     *
     *   DB 표·SQL 함수(`resolve_availability` 등)는 **그대로 둔다**(발주 결정 —
     *   화면·코드만 걷어낸다). 마이그레이션 없음.
     *
     *   ⚠️ 여기 원래 *"카톡 봇의 `!제외` 계열이 `availability_exceptions` 를 계속
     *      쓴다"* 고 적혀 있었는데 **거짓이다** — `!제외` / `!제외해제` 는 같은 날
     *      봇에서 함께 삭제됐다. 표를 남기는 근거는 봇이 아니라 **"화면·코드만
     *      걷어낸다"는 발주 결정** 하나다. 같은 거짓 근거가
     *      `features/schedule/server/schedule-repo.ts` 의 가용 시간 절에도 적혀
     *      있었고, 그쪽은 그 말을 믿고 죽은 래퍼 다섯을 남겨 두고 있었다.
     */

    /**
     * → `GET /api/friends` — 친구 · 받은 신청 · 보낸 신청 · 내 검색 설정.
     *
     * ★ **키가 하나뿐이다.** 세 목록이 한 응답으로 오고 조작마다 서버가 전부를 다시 내려
     *   주므로, 목록별 키를 두면 같은 사실을 두 자리에 캐시하게 된다.
     */
    friends: {
      root: () => ["db", "friends"] as const,
      overview: () => ["db", "friends", "overview"] as const,
      /** 검색은 질의어마다 다른 답이라 키에 질의어가 들어간다. */
      search: (query: string) => ["db", "friends", "search", query] as const,
    },

    /** → `parties` / `party_participants` */
    party: {
      root: () => ["db", "party"] as const,
      /** → **볼 수 있는** 파티 목록(내 파티 + 남의 공개 파티). 파티는 여러 개다. */
      list: () => ["db", "party", "list"] as const,
      /**
       * → `GET /api/schedule/parties/mine?weekKey=…` — **내가 속한 파티만.**
       *
       * `list()` 와 의도적으로 다르다. 일정 등록은 파티 구성원만 할 수 있어서(서버가
       * 403) 남의 공개 파티는 후보가 아니다. `weekKey` 가 키에 있는 이유는 응답에
       * **그 주 일정 건수**가 실리기 때문이다 — 주차가 바뀌면 다른 답이다.
       */
      mine: (weekKey: WeekKey) => ["db", "party", "mine", weekKey] as const,
      detail: (partyId: PartyId) => ["db", "party", "detail", partyId] as const,
      /** ⚠️ 구성원과 번호는 **파티 단위**라 키에 partyId 가 반드시 들어간다. */
      members: (partyId: PartyId) =>
        ["db", "party", "members", partyId] as const,
      /**
       * → `GET /api/schedule/parties/{partyId}/shares` — 이 파티의 분배 설정.
       *
       * ⚠️ **`members` 와 같은 키를 쓰지 않는다.** 비율은 정산 값이라 세션 + 파티 구성원
       *    조건이 붙고(공개 시간표에는 실리지 않는다), 응답 모양도 다르다. 한 키에
       *    담으면 로그인 상태에 따라 같은 키가 다른 모양을 갖게 된다.
       */
      shares: (partyId: PartyId) =>
        ["db", "party", "shares", partyId] as const,
      /**
       * → `party_bundle_bosses` — 이 파티가 묶어서 도는 보스 목록.
       *
       * ★ `party` 접두사 아래 있는 것이 중요하다. 보스 목록을 저장하면 `name_is_custom`
       *   이 false 인 파티의 **제목이 함께 바뀌므로**(`익세 하대 하카 2인`), 무효화는
       *   `queryKeys.db.party.root()` 한 번으로 목록·보스·구성원을 동시에 날린다.
       */
      bosses: (partyId: PartyId) =>
        ["db", "party", "bosses", partyId] as const,
      /**
       * → `GET /api/schedule/parties/{partyId}/bundles` — 이 파티의 **보스 묶음** 목록.
       *
       * ★ `party` 접두사 아래 있는 것이 중요하다. 묶음을 저장하면 그 묶음의 이름·보스·
       *   캐릭터·분배가 함께 바뀌고, 구성원을 고치면 묶음의 자동 이름(`익세 하대 3인`)과
       *   분배 대상이 따라 바뀐다. `queryKeys.db.party.root()` 한 번으로 목록·보스·
       *   구성원·분배·묶음을 동시에 날릴 수 있게 둔 자리다.
       */
      bundles: (partyId: PartyId) =>
        ["db", "party", "bundles", partyId] as const,
      /**
       * → `GET /api/schedule/bundles/mine` — **내 모든 파티의 활성 묶음**(일정 잡기 목록).
       *
       * ⚠️ 파티 하나가 축이 아니라 "내가 낀 파티 전부" 라 **인자가 없다.** 세션 쿠키가 곧
       *    사용자이고 응답은 언제나 본인 것이다(`runs.timetable` 과 같은 규약).
       * ⚠️ `bundles(partyId)` 의 **형제가 아니다** — `["db","party","myBundles"]` 와
       *    `["db","party","bundles",id]` 는 서로를 접두사로 덮지 못한다. 묶음을 고치는
       *    뮤테이션은 **둘 다 명시해야** 한다. §2.4 가 경고하는 그 함정이고, 빼먹으면
       *    `/parties` 에서 묶음을 만든 뒤 일정표의 빈 칸을 눌렀을 때 그 묶음이 60초 동안
       *    목록에 없다.
       */
      myBundles: () => ["db", "party", "myBundles"] as const,
    },

    /** → 파티에 넣을 수 있는 사람 후보 (`friendships` + `guest_profiles`) */
    people: {
      root: () => ["db", "people"] as const,
      pool: () => ["db", "people", "pool"] as const,
      /**
       * → `GET /api/schedule/people/guests` — 게스트마다 숨기기·지우기가 되는지와 지우면
       *   사라지는 기록 수(2026-10-21).
       *
       * ★ `people` 아래 둔 것이 요점이다. 숨기기·지우기 뮤테이션은 `people.root()` 하나로
       *   후보(`pool`)와 이 상태를 함께 날린다 — 숨긴 사람이 후보 격자에서 빠지는 것과
       *   정리 목록이 바뀌는 것은 같은 사건이다.
       * ⚠️ `pool` 의 **형제**다. 파티를 만들며 게스트가 새로 생기면 `people.root()` 를
       *    날리는 기존 무효화(`party-workspace`)가 이 키도 덮는다 — 접두사가 같아서다.
       */
      manage: () => ["db", "people", "manage"] as const,
    },

    /** → `party_runs` (+ `run_signups`) */
    runs: {
      root: () => ["db", "runs"] as const,
      list: (partyId: PartyId, weekKey: WeekKey) =>
        ["db", "runs", "list", partyId, weekKey] as const,
      detail: (runId: RunId) => ["db", "runs", "detail", runId] as const,
      /** → 뷰 `v_run_participation` */
      participation: (runId: RunId) =>
        ["db", "runs", "participation", runId] as const,
      /**
       * → `GET /api/schedule/timetable?weekKey=…` — **내가 가는 런만** (현황 › 이번주 일정)
       *
       * ⚠️ 키에 사용자가 없다. 세션 쿠키가 곧 사용자이고 응답은 언제나 본인 것이라
       *    브라우저 캐시를 사람별로 가를 이유가 없다(`income.detail` 과 같은 규약).
       * ★ `runs` 밑에 있는 것이 중요하다. 런을 만들거나 시각을 옮기는 뮤테이션은 이미
       *   `queryKeys.db.runs.root()` 접두사를 무효화하므로, 시간표가 **자동으로 따라온다**.
       */
      timetable: (weekKey: WeekKey) =>
        ["db", "runs", "timetable", weekKey] as const,
      /**
       * → `GET /api/schedule/runs/participant-character?…` — 일정 상세에서 **그 참가자에게
       *   고를 수 있는 캐릭터**. 런 목록이 키에 드는 이유: 후보 줄의 "이번 주 카칼 클리어함" 이
       *   그 묶음의 보스에 달려 있다.
       *
       * ★ `characters.*` 가 아니라 `runs` 밑이다. 권한이 "그 일정의 파티 구성원" 이라 일정에
       *   묶인 값이고, 캐릭터가 바뀌는 뮤테이션이 이미 `runs.root()` 를 무효화하므로 따라온다.
       */
      participantCharacters: (runIds: readonly RunId[], participantId: string) =>
        [
          "db",
          "runs",
          "participantCharacters",
          participantId,
          [...runIds].sort().join("+"),
        ] as const,
      /**
       * → `POST /api/schedule/fixed-slots/preview` — "매주 고정" 확인창의 **미리보기**(2026-12-08).
       *   서버가 그 블록을 회차 전체로 펼친 결과(요일·시각 · 보스 · 참가자 · 보스별 명단 · 블록 밖 보스 · 흡수할
       *   다음 회차 · 겹침에 막힌 다음 주).
       *
       * ★ 런 id 를 **정렬해서** 키에 넣는다 — 같은 블록은 같은 키다(`participantCharacters` 와 같은 규약).
       * ★ 반드시 `previewQueryOptions` 와 쓴다(staleTime 0 · gcTime 0). 이 답은 "지금 누르면 무엇이
       *   저장되는가" 이고, 저장은 서버가 다시 펼쳐 런과 값(요일·시각 · 참가자 id · 흡수 · 막힘)이
       *   **정확히 같을 때만** 된다. 60초 캐시로 낡은 답을 보여 주면 누르는 순간 409 를 받거나, 그보다
       *   나쁘게 사람이 본 적 없는 회차 모양을 믿고 누르게 된다.
       *   확인창을 열 때마다 새로 묻는 비용은 한 번의 왕복이다.
       * ★ `runs` 밑이라 `runs.root()` 를 날리는 뮤테이션(파티 편집 · 분배 · 캐릭터 동기화 등)에 함께
       *   걸린다 — 확인창이 열려 있으면 그때 다시 묻는다. 일정 상세 창의 런 조치는 `runs.root()` 가 아니라
       *   `runs.list` · `runs.timetable` 을 날리므로(형제다 — §2.4), 그 목록이 `fixedSlotPreviewRoot()` 를
       *   **명시해** 함께 날린다(소요 시간을 고치면 회차의 이어짐이 바뀐다).
       */
      fixedSlotPreview: (runIds: readonly RunId[]) =>
        ["db", "runs", "fixedSlotPreview", [...runIds].sort().join("+")] as const,
      /** 열린 미리보기 전부 — 런을 바꾼 뒤 무효화용 접두사(호출부에 배열 리터럴을 적지 않는다). */
      fixedSlotPreviewRoot: () => ["db", "runs", "fixedSlotPreview"] as const,
    },

    /**
     * → `GET /api/chores?…` — 주간 숙제 판(현황 › 기타 숙제). 카톡 `!숙제` 의 웹 판이며
     *   **같은 조립기**(`bot/server/bot-repo.fetchChoreBoard`)를 본다. 두 벌로 두면
     *   웹과 봇이 다른 답을 하는 날이 온다.
     */
    chores: {
      root: () => ["db", "chores"] as const,
      board: () => ["db", "chores", "board"] as const,
    },

    /*
      ★ `bosses` 키는 **없앴다** (2026-08-18). 보스 마스터는 더 이상 쿼리가 아니라
        코드 상수(`@/lib/boss-master`)다 — 시드 마이그레이션에서 생성되고 게임 패치
        때만 바뀐다. 캐시에 넣을 것이 없으므로 키도, `bossMaster` 티어도 필요 없다.
        ⚠️ CLAUDE.md §2.4 Rule 4 의 티어 표에는 `bossMaster` 행이 아직 남아 있다.
           문서 갱신은 컨덕터 몫이다(이 파일에서 문서를 고치지 않는다).
    */

    /** → 뷰 `v_weekly_income` / `v_weekly_crystal_income` */
    income: {
      root: () => ["db", "income"] as const,
      weekly: (userId: string, weekKey: WeekKey) =>
        ["db", "income", "weekly", userId, weekKey] as const,
      /**
       * → `GET /api/income?weekKey=...` (주간 수익 상세 화면 전체)
       *
       * ⚠️ 키에 `userId` 가 없다. 세션 쿠키가 곧 사용자이고 응답은 **언제나 본인 것**이라
       *    브라우저 캐시를 사람별로 가를 이유가 없다. 로그아웃 시 캐시가 통째로 버려지므로
       *    다른 사람의 값이 남을 여지도 없다.
       */
      detail: (weekKey: WeekKey) =>
        ["db", "income", "detail", weekKey] as const,
      /**
       * → `GET /api/income/ledger?from=…&to=…` (달력 + 주차별 내역)
       *
       * ★ **캘린더와 주차 목록이 같은 키를 쓴다.** 둘 다 "주차 범위의 원장"을 보므로
       *   범위가 같으면 캐시도 같아야 한다 — 나누면 같은 데이터를 두 번 받고, 한쪽만
       *   갱신되는 순간 달력과 목록이 서로 다른 숫자를 말한다.
       *
       * ⚠️ `income.root()` 아래에 있으므로 클리어 수정·체크가 무효화하는 범위에 자동으로
       *    들어간다(`invalidateQueries({ queryKey: queryKeys.db.income.root() })`).
       */
      ledger: (fromWeekKey: WeekKey, toWeekKey: WeekKey) =>
        ["db", "income", "ledger", fromWeekKey, toWeekKey] as const,
      /**
       * 원장 전체 무효화용 접두사. 클리어를 고치면 **보고 있던 범위 하나만이 아니라**
       * 열려 있는 모든 범위(달력의 이전 달, 주차 목록의 과거 페이지)가 낡는다.
       *
       * ★ 호출부에 `["db","income","ledger"]` 를 직접 적지 않기 위한 것이다(§2.4 Rule 5) —
       *   배열 리터럴은 팩토리 모양이 바뀌는 날 조용히 매칭이 끊긴다.
       */
      ledgerRoot: () => ["db", "income", "ledger"] as const,
    },

    /**
     * → `public.characters`
     *
     * ★ **넥슨이 아니라 우리 DB 다.** 목록의 진실은 로그인 때 이미 채워진
     *   `characters` 테이블이고(§2.1.1), 이 키로 나가는 요청은 넥슨을 한 번도 부르지
     *   않는다. 그래서 `"nexon"` 이 아니라 `"db"` 이고 15분 하한의 대상이 아니다.
     */
    characters: {
      root: () => ["db", "characters"] as const,
      /**
       * → `GET /api/characters` — 캐릭터 선택 모달이 쓰는 **보유 캐릭터 전체**.
       *
       * 사용자당 하나뿐이라 인자가 없다. 예전에는 `features/characters/data` 안에
       * `characterQueryKeys` 라는 두 번째 팩토리가 이 값을 갖고 있었다(§2.4 Rule 5 로
       * 여기로 합쳤다). 그쪽 이름은 별칭으로만 남는다.
       */
      list: () => ["db", "characters", "list"] as const,
      /** 일정에 데려갈 수 있는 내 추적 캐릭터. 사용자당 하나뿐이라 인자가 없다. */
      forRuns: () => ["db", "characters", "forRuns"] as const,
    },

    /**
     * → `character_boss_plans` + 뷰 `v_character_boss_plan_status`
     *   · `v_character_weekly_boss_progress` · `character_scheduler_snapshots`
     *
     * ⚠️ 동기화(`POST /api/boss-plans/sync`)는 넥슨을 타지만 **캐시 대상이 아니다** —
     *    사용자가 버튼을 눌렀을 때만 나가는 mutation 이라 staleTime 개념이 없다.
     *    그 결과를 담는 **이 조회들은 우리 DB** 를 읽으므로 `"db"` 가 맞다.
     */
    bossPlans: {
      root: () => ["db", "bossPlans"] as const,
      /** 캐릭터 하나의 계획 + 이번 주 진행 상황. */
      character: (characterId: string) =>
        ["db", "bossPlans", "character", characterId] as const,
      /** 대시보드용 — 추적 캐릭터 전원의 주간 체크리스트. */
      checklist: () => ["db", "bossPlans", "checklist"] as const,
    },

    /**
     * → `GET /api/bot/setup` — 내가 관여하는 방 + 내 파티의 알림 목적지.
     *
     * ★ **발급된 연결 코드는 키가 없다.** 원문 코드는 서버에 남지 않아 다시 읽을 수
     *   없으므로 캐시할 대상 자체가 없다(초대 토큰과 같은 이유). 발급은 mutation 이고,
     *   그 결과는 화면이 한 번만 들고 있는다.
     */
    bot: {
      root: () => ["db", "bot"] as const,
      setup: () => ["db", "bot", "setup"] as const,
    },
  },

  /**
   * 넥슨 Open API 프록시(`/api/nexon/*`) 에서 오는 모든 것.
   * 이 아래 키를 쓰는 쿼리는 **반드시** `nexonQueryOptions()` 를 함께 쓴다.
   */
  nexon: {
    root: () => ["nexon"] as const,
    /** → `GET /maplestory/v1/character/list` (키 유효성 + 보유 캐릭터) */
    characterList: (credentialId: string) =>
      ["nexon", "characterList", credentialId] as const,
    /**
     * → `GET /maplestory/v1/character/basic` 의 `character_image` (**캐릭터당 1콜**)
     *
     * 캐릭터 단위 키인 것이 중요하다. 목록 단위로 캐싱하면 화면에 보이는 12명만
     * 받아 온다는 §2.1.1 의 절약이 통째로 무너진다.
     */
    characterPortrait: (ocid: string) =>
      ["nexon", "characterPortrait", ocid] as const,
    /** → `GET /maplestory/v1/scheduler/character-state` */
    schedulerState: (characterId: string, dayKey: string) =>
      ["nexon", "schedulerState", characterId, dayKey] as const,
    /** → `GET /maplestory/v1/guild/basic` (다른 플레이어를 찾는 유일한 공개 경로) */
    guildMembers: (worldName: string, guildName: string) =>
      ["nexon", "guildMembers", worldName, guildName] as const,
  },
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// 넥슨 쿼리 정책 — staleTime 하한을 코드로 강제한다
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 넥슨 API 쿼리의 **staleTime 하한: 15분** (CLAUDE.md §1.1).
 *
 * 근거: 넥슨 데이터는 약 15분 지연되고 전날 데이터는 다음날 02:00 KST 에 확정된다.
 * 15분보다 자주 물으면 **같은 값을 다시 받으면서 쿼터만 소모**한다
 * (개발 키 1,000회/일 · 5회/초).
 */
export const NEXON_MIN_STALE_TIME_MS = 15 * 60 * 1000;

/** 넥슨 응답은 비싸므로 stale 이 된 뒤에도 한동안 메모리에 남겨 둔다. */
const NEXON_DEFAULT_GC_TIME_MS = 60 * 60 * 1000;

// ─────────────────────────────────────────────────────────────────────────────
// staleTime 티어 (CLAUDE.md §2.4 Rule 4) — **모든 쿼리가 여기서 하나를 고른다**
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 세 개뿐이다. 쿼리마다 숫자를 손으로 적으면 같은 성격의 데이터가 화면마다 다른 주기로
 * 갱신되고, 그 차이는 코드를 읽어서는 보이지 않는다. 그래서 값이 아니라 **티어**를 고른다.
 *
 * | 티어         | staleTime | 근거                                                        |
 * |--------------|-----------|-------------------------------------------------------------|
 * | `session`    | 30초      | 계정 상태가 화면 전체를 가른다. 틀린 값의 대가가 가장 크다. |
 * | `db`         | 60초      | 우리 DB 의 가변 데이터. 신선도는 **뮤테이션 후 무효화**가 진다. |
 *
 * ★ 예전에는 `bossMaster`(6시간) 티어가 하나 더 있었다. 보스 마스터가 쿼리에서
 *   **코드 상수**로 내려가면서(`@/lib/boss-master`) 그 티어를 쓰는 쿼리가 0개가 되어
 *   지웠다 — 쓰이지 않는 티어를 남겨 두면 다음 사람이 그것을 살아 있는 선택지로 읽는다.
 * | `nexon`      | 15분      | 상류가 ~15분 지연(§1.1). 더 자주 물으면 같은 값 + 쿼터 소모.  |
 */
export const STALE_TIME = {
  session: 30 * 1000,
  db: 60 * 1000,
  nexon: NEXON_MIN_STALE_TIME_MS,
} as const;

export type StaleTimeTier = keyof typeof STALE_TIME;

export interface DbQueryOptions<K extends DbQueryKey> {
  readonly queryKey: K;
  readonly staleTime: number;
}

/**
 * `"db"` 네임스페이스 쿼리의 옵션을 만든다. `queryFn` 만 붙여 쓴다.
 *
 * `nexonQueryOptions` 와 대칭이며 같은 이유로 **네임스페이스를 검사한다** — 넥슨 키에
 * 60초를 붙이면 15분 하한이 조용히 뚫린다.
 */
function tieredDbOptions<K extends DbQueryKey>(
  tier: Exclude<StaleTimeTier, "nexon">,
  queryKey: K,
): DbQueryOptions<K> {
  if (queryKey[0] !== "db") {
    throw new Error(
      `[query-keys] "${tier}" 티어는 "db" 네임스페이스 키에만 쓸 수 있습니다. ` +
        `넥슨 키에는 nexonQueryOptions() 를 쓰세요. 받은 키: ${JSON.stringify(queryKey)}`,
    );
  }
  return { queryKey, staleTime: STALE_TIME[tier] };
}

/** 우리 DB 의 **가변** 데이터(파티 · 계획 · 가용시간 · 수익). 기본 티어다. */
export function dbQueryOptions<K extends DbQueryKey>(
  queryKey: K,
): DbQueryOptions<K> {
  return tieredDbOptions("db", queryKey);
}

/** 세션 · 계정 상태. 화면 전체를 가르는 값이라 가장 짧게 본다. */
export function sessionQueryOptions<K extends DbQueryKey>(
  queryKey: K,
): DbQueryOptions<K> {
  return tieredDbOptions("session", queryKey);
}

export interface PreviewQueryOptions<K extends DbQueryKey>
  extends DbQueryOptions<K> {
  readonly gcTime: number;
  readonly retry: false;
}

/**
 * **쓰기 직전의 확인** — "지금 누르면 무엇이 저장되는가" 를 서버에 묻는 쿼리(2026-12-08, 고정팟 미리보기
 * `queryKeys.db.runs.fixedSlotPreview`). 티어 표의 셋 어디에도 맞지 않아 따로 둔다.
 *
 * ★ staleTime **0** · gcTime **0** — 확인창을 열 때마다 새로 묻고, 닫으면 버린다. 다시 열었을 때 지난 답을
 *   먼저 보여 주면 그 사이 바뀐 회차를 바뀌기 전 모양으로 확인하게 된다(서버는 저장 때 다시 펼쳐 다르면
 *   409 로 막지만, 사람이 본 것이 틀렸다는 사실은 막지 못한다). 쿼리를 확인창 안에서만 쓰면 창이 닫힐 때
 *   관찰자가 사라져 gcTime 0 이 곧바로 캐시를 지운다.
 * ★ **다시 시도하지 않는다**(전역 기본 `retry: 1` 을 끈다). 미리보기의 4xx 는 서버의 **판정**(이미 고정 ·
 *   지난 주 · 같은 보스 두 번 …)이라 다시 물어도 같고, 다시 묻는 동안 확인창은 "확인하는 중…" 에 머문다.
 *   일시 오류면 확인창을 닫았다 다시 열면 된다(그때 새로 묻는다).
 * ★ 숫자를 이 파일 밖에 적지 않는다는 규칙 3 을 지키려고 헬퍼로 둔다. 같은 성격의 쿼리가 생기면 이것을 쓴다.
 */
export function previewQueryOptions<K extends DbQueryKey>(
  queryKey: K,
): PreviewQueryOptions<K> {
  if (queryKey[0] !== "db") {
    throw new Error(
      `[query-keys] 미리보기는 "db" 네임스페이스 키에만 쓸 수 있습니다. 받은 키: ${JSON.stringify(queryKey)}`,
    );
  }
  return { queryKey, staleTime: 0, gcTime: 0, retry: false };
}

/** `queryKeys.nexon.*` 가 만들어 내는 키의 모양. 루트가 `"nexon"` 으로 고정된다. */
export type NexonQueryKey = readonly ["nexon", ...unknown[]];

/** `queryKeys.db.*` 가 만들어 내는 키의 모양. */
export type DbQueryKey = readonly ["db", ...unknown[]];

export interface NexonQueryOptions<K extends NexonQueryKey> {
  readonly queryKey: K;
  readonly staleTime: number;
  readonly gcTime: number;
  readonly refetchOnWindowFocus: false;
  readonly refetchOnMount: false;
  readonly retry: number;
}

/**
 * 넥슨 API 를 타는 `useQuery` 의 옵션을 만든다. `queryFn` 만 붙여 쓰면 된다.
 *
 * 실수를 두 군데서 막는다:
 * - **네임스페이스**: `"nexon"` 으로 시작하지 않는 키를 주면 던진다. 넥슨 정책을
 *   DB 쿼리에 잘못 붙이면 60초여야 할 데이터가 15분간 갱신되지 않는다.
 * - **staleTime**: 15분 미만을 주면 개발 중엔 던지고, 프로덕션에선 하한으로 올린다.
 *   프로덕션에서 던지지 않는 이유는, 이미 배포된 화면을 죽이는 것보다
 *   쿼터를 지키며 계속 보여 주는 쪽이 낫기 때문이다.
 */
export function nexonQueryOptions<K extends NexonQueryKey>(
  queryKey: K,
  options?: { readonly staleTimeMs?: number; readonly gcTimeMs?: number },
): NexonQueryOptions<K> {
  if (queryKey[0] !== "nexon") {
    throw new Error(
      `[query-keys] nexonQueryOptions 는 "nexon" 네임스페이스 키에만 쓸 수 있습니다. ` +
        `받은 키: ${JSON.stringify(queryKey)}`,
    );
  }

  const requested = options?.staleTimeMs ?? NEXON_MIN_STALE_TIME_MS;

  if (requested < NEXON_MIN_STALE_TIME_MS) {
    const message =
      `[query-keys] 넥슨 API 쿼리의 staleTime 은 ${NEXON_MIN_STALE_TIME_MS}ms(15분) 이상이어야 합니다 ` +
      `(CLAUDE.md §1.1 — 데이터가 15분 지연되므로 더 자주 물어도 새 값이 없습니다). ` +
      `받은 값: ${requested}ms · 키: ${JSON.stringify(queryKey)}`;

    // 개발에서는 즉시 터뜨려 알아채게 하고, 그 밖에서는 하한으로 올려 계속 돌린다.
    // 게이트가 fail-closed 라 환경이 불확실하면 "던지지 않는" 쪽으로 실패한다.
    if (IS_DEVELOPMENT) {
      throw new Error(message);
    }
    console.warn(message);
  }

  return {
    queryKey,
    staleTime: Math.max(requested, NEXON_MIN_STALE_TIME_MS),
    gcTime: Math.max(
      options?.gcTimeMs ?? NEXON_DEFAULT_GC_TIME_MS,
      NEXON_MIN_STALE_TIME_MS,
    ),
    // 탭 전환·재마운트마다 쿼터를 태우지 않는다.
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    retry: 1,
  };
}
