import "server-only";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 이번 주 시간표 — **"나 언제 어디로 보스 가야 하지"** 하나에만 답한다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-08-20): *"일정 에선 정말 나 언제 어디로 보스가야하지? 를 주력으로
 * 보여주는거임"* · *"내가 가는 보스만. 보스 얼굴. 파티 이름 내가 갈 캐릭터 표시하는거
 * 좋을듯"* · *"클릭하면 저 보스에 대한 상세 모달을 여는걸로 변경해 파티 이름, 파티원,
 * 내 캐릭터 등등 전부다 보여주는식으로"*
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 왜 `user_week_runs` RPC 를 쓰지 않는가
 * ─────────────────────────────────────────────────────────────────────────────
 * 그 RPC 는 `!일정` 이 쓰고 있고 **보스 아이콘 키(`boss_difficulty_id`)와 파티 이름과
 * 명단을 돌려주지 않는다.** 반환 컬럼을 늘리려면 함수를 지웠다 다시 만들어야 하는데
 * (Postgres 는 OUT 컬럼 변경을 `create or replace` 로 못 한다), 그 사이 봇이 부르면 죽는다.
 * 화면 하나 때문에 다른 소비자를 흔들 이유가 없어 **읽기 전용 조회를 따로 둔다.**
 *
 * ⚠️ 그래도 **판정 규칙은 베끼지 않는다.** "내가 가는 런"의 정의는 `run_signups.status =
 *    'going'` + 내 참가자 행 하나뿐이고, 그건 `user_week_runs` 와 글자 그대로 같다.
 *    규칙이 갈라질 여지가 있는 것(묶음 규칙)은 여기서 만들지 않는다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 시각 미정 런은 **뺀다**
 * ─────────────────────────────────────────────────────────────────────────────
 * 시간표는 격자 위의 위치가 곧 정보다. 시각이 없는 런은 놓을 자리가 없고, 아무 데나 놓으면
 * 화면이 거짓말을 한다. 그런 런은 '일정 추가' 화면의 목록에서 보이고 거기서 시각을 정한다.
 */

import { ApiError } from "@/features/auth/server/http";
import type {
  FixedSlotBrief,
  TimetableParticipant,
  TimetableRun,
} from "@/features/schedule/types";
/*
 * 길이를 모르는 런의 기본값(분)은 `DEFAULT_RUN_MINUTES` 하나가 소유한다.
 * 2026-10-11 까지는 여기에 `= 20` 을 다시 적어 두었다 — 숫자를 복사해 두면 언젠가
 * 어긋나고, 실제로 대시보드가 60 으로 흘러 있었다.
 */
import { DEFAULT_RUN_MINUTES } from "@/lib/domain/run-grouping";
import { getAdminDb, type AdminDb } from "@/lib/supabase/admin-db";
import type { WeekKey } from "@/types/domain";

import { toFixedSlotBrief } from "../lib/fixed-slot";
import {
  classifyRunClear,
  isRunClearedElsewhere,
  participantCharacterEdit,
  type RunClearRelation,
  type RunCycleTarget,
} from "../lib/run-clear-relation";
import { loadCycleClears } from "./run-cycle-clears";

export type { TimetableRun };

interface QueryResult<T> {
  readonly data: T | null;
  readonly error: { readonly message: string } | null;
}

function unwrap<T>(result: QueryResult<T>, context: string): T {
  if (result.error !== null) {
    console.error(`[timetable-repo] ${context}: ${result.error.message}`);
    throw ApiError.internal();
  }
  if (result.data === null) {
    console.error(`[timetable-repo] ${context}: 응답 본문이 비어 있습니다.`);
    throw ApiError.internal();
  }
  return result.data;
}

/**
 * 그 런들을 만든 **활성** 고정팟 규칙 (2026-12-08). `run_id` → 규칙.
 *
 * ★ 2단의 다른 조회와 **나란히** 돈다(왕복이 늘지 않는다). 1단 임베딩에 넣지 않은 이유:
 *   `party_fixed_slots` 는 마이그레이션 `20261208120000` 의 표라, 적용 전에 1단에 섞으면
 *   **시간표 전체**가 500 이 된다. 따로 읽으면 없을 때 배지만 빠진다.
 * ★ 끝난 규칙(`ended_at`)은 담지 않는다 — "고정" 은 앞으로도 매주 잡힌다는 약속이다(`toFixedSlotBrief`).
 * ★ 표가 없거나(42P01 · PGRST205) 컬럼이 없거나(42703 · PGRST204) **다른 이유로 실패해도** 빈 맵이다.
 *   배지 하나 때문에 "나 언제 어디로 가야 하지" 가 통째로 안 보이면 안 된다. 원문은 로그에 남긴다.
 */
async function loadRunFixedSlots(
  db: AdminDb,
  runIds: readonly string[],
): Promise<ReadonlyMap<string, FixedSlotBrief>> {
  const byRun = new Map<string, FixedSlotBrief>();
  const result = await db
    .from("party_runs")
    .select("id,party_fixed_slots(id,day_offset,start_minute,ended_at)")
    .in("id", [...runIds])
    .not("fixed_slot_id", "is", null);
  if (result.error !== null) {
    const missing = ["42P01", "PGRST205", "42703", "PGRST204", "PGRST200"].includes(
      result.error.code,
    );
    if (!missing) {
      console.error(`[timetable-repo] 고정팟 조회: ${result.error.message}`);
    }
    return byRun;
  }
  for (const row of result.data) {
    const slot = row.party_fixed_slots;
    if (slot === null) continue;
    const brief = toFixedSlotBrief(slot);
    if (brief !== null) byRun.set(row.id, brief);
  }
  return byRun;
}

/**
 * 명단 정렬 — **관리 번호 오름차순.**
 *
 * 참가 여부로 먼저 가르고 싶어지지만 그러면 안 된다. 번호는 카톡에서 `1번` 으로 부르는
 * 식별자라(§1.4) 화면과 대화가 같은 순서를 봐야 하고, 참가 상태는 바뀌는 값이라
 * 정렬 기준이 되면 같은 사람이 어제와 다른 자리에 선다.
 */
function byMemberNo(a: TimetableParticipant, b: TimetableParticipant): number {
  return a.memberNo - b.memberNo;
}

/**
 * 그 사람이 그 주차에 **참가로 등록한** 런 전부. 시각순.
 *
 * ★ 왕복은 **두 단**이다.
 *   1단: 내 참가자 행 → 참가 → 런 → 보스 → 파티, 그리고 내가 데려가는 캐릭터까지.
 *        전부 같은 관계를 따라가므로 PostgREST 임베딩 **하나**로 끝난다.
 *   2단: 그 런들의 **명단 전체** · 파티 번호. 둘 다 1단의 결과(런 id · 파티 id)가 있어야
 *        범위를 정할 수 있고, 서로는 남이라 **같은 단에 나란히** 올린다.
 *
 * ★ 2단을 1단과 합치지 않은 이유: 그러면 파티 번호를 **그 주차 전체**에서 읽어야 하고,
 *   명단은 걸 조건이 아예 없다. 남의 파티 번호까지 서버 메모리로 끌어오는 셈이라
 *   한 단 늘리는 값보다 비싸다.
 *
 * ★ **캐릭터 이름을 따로 조회하지 않는다.** 예전에는 캐릭터 id 를 모아 세 번째 왕복을
 *   돌았는데, `characters(character_name)` 을 그 자리에 임베드하면 같은 값이 함께 온다.
 */
export async function fetchMyTimetable(
  userId: string,
  weekKey: WeekKey,
): Promise<readonly TimetableRun[]> {
  const db = getAdminDb();

  const mine = unwrap(
    await db
      .from("run_signups")
      /*
        ★ 선택 문자열은 **리터럴이어야 한다.** 배열을 `join` 으로 이어 붙이면
          PostgREST 타입 추론이 통째로 죽어(`GenericStringError`) 임베딩 필드가
          전부 `any` 도 아닌 오류 타입이 된다.
        ★ `!inner` — 내 참가자 행이 아닌 것, 취소된 런은 부모까지 걸러 낸다.
        ★ `characters(...)` 가 두 곳에 있다. 바깥쪽은 **이 런에 지정한** 캐릭터,
          `party_participants` 안쪽은 **파티 기본값**이며 앞의 것이 없을 때 뒤가 쓰인다.
        ★ `bundle_id` + `party_bundles(name)` 를 **함께 읽는다**(2026-10-16, 2단계).
          시간표 블록을 끊는 축이 묶음이고(`lib/domain/run-grouping.ts` 의 `sameBundle`),
          그 값이 없으면 같은 파티의 **다른 조합**이 한 블록으로 합쳐져 캐릭터 하나만
          보인다 — 발주자가 든 *"익스+흉성을 두 번 연속, 캐릭터만 다르게"* 가 그 경우다.
          이름은 상세 창이 "어느 조합인가" 를 적는 데 쓴다. 왕복은 **늘지 않는다**(같은
          임베딩 하나에 들어간다). `!inner` 가 아닌 이유: 묶음이 지워진 과거 런
          (`bundle_id is null`)은 **정상**이고, inner 로 두면 그 런들이 통째로 사라진다.
      */
      .select(
        "character_id,characters(id,character_name),party_participants!inner(user_id,left_at,party_id,character_id,characters(id,character_name)),party_runs!inner(id,party_id,bundle_id,scheduled_at,duration_minutes,week_key,cancelled_at,status,boss_difficulties!inner(id,korean_name,difficulty,short_name),parties!inner(name),party_bundles(name))",
      )
      .eq("status", "going")
      .eq("party_participants.user_id", userId)
      .is("party_participants.left_at", null)
      .eq("party_runs.week_key", weekKey)
      .is("party_runs.cancelled_at", null)
      .neq("party_runs.status", "cancelled"),
    "내 주간 일정 조회",
  );

  const runIds = [
    ...new Set(
      mine.flatMap((row) => (row.party_runs === null ? [] : [row.party_runs.id])),
    ),
  ];
  // 갈 곳이 없으면 2단을 돌 이유도 없다. 빈 `in()` 은 조건이 아니라 전체 조회가 된다.
  if (runIds.length === 0) return [];

  const partyIds = [
    ...new Set(
      mine.flatMap((row) =>
        row.party_runs === null ? [] : [row.party_runs.party_id],
      ),
    ),
  ];

  /*
    ★ `characterAlreadyCleared` 의 재료. 조회와 판정은 카톡 `!일정` 과 **같은 함수**다
      (`server/run-cycle-clears.ts` · `isRunClearedElsewhere`) — 두 벌이면 웹과 봇이 다른 말을 한다.
  */
  const cycleTargetByRun = new Map(
    mine.flatMap((row): readonly (readonly [string, RunCycleTarget])[] => {
      const run = row.party_runs;
      if (run === null || run.boss_difficulties === null) return [];
      return [
        [
          run.id,
          {
            runId: run.id,
            characterId:
              row.character_id ?? row.party_participants?.character_id ?? null,
            bossDifficultyId: run.boss_difficulties.id,
            scheduledAtIso: run.scheduled_at,
            weekKey: run.week_key ?? weekKey,
          },
        ],
      ];
    }),
  );
  const cycleTargets = [...cycleTargetByRun.values()];

  const [roster, numbers, clears, cycleClears, fixedSlotByRun] = await Promise.all([
    (async () =>
      unwrap(
        await db
          .from("run_signups")
          /*
            ★ `character_id` 를 **맨 앞에서 함께 읽는다**(2026-10-16). 임베딩
              `characters(character_name)` 은 폴백된 이름을 주지만, "클리어가 이 일정에
              붙는가"는 **폴백 전의 그 컬럼**이 정한다 — `TimetableRun.signupCharacterId`
              머리말. 이름만 읽으면 그 사실을 알 길이 없다.
          */
          .select(
            "run_id,status,character_id,characters(character_name),party_participants!inner(id,member_no,display_name,user_id,left_at,characters(character_name))",
          )
          .in("run_id", runIds)
          .is("party_participants.left_at", null),
        "런 명단 조회",
      ))(),
    (async () =>
      unwrap(
        await db
          .from("party_room_numbers")
          .select("party_id,party_no")
          .eq("week_key", weekKey)
          .in("party_id", partyIds),
        "파티 번호 조회",
      ))(),
    /*
      이 런들에 붙은 클리어. `run_id` 는 넥슨 동기화가 채운다(`sync-scheduler.recordApiClears`) —
      여기서 새로 판정하지 않고 **이미 붙어 있는 것을 읽기만** 한다. 판정을 두 벌로
      만들면 수익 화면과 시간표가 다른 말을 한다.

      ★ **명단 전원의 것을 읽는다**(2026-11-02). 상세 창이 "이 사람 줄은 클리어가 붙어 있어
        못 바꾼다" 를 누르기 전에 말하려면 남의 행도 봐야 한다. 금액 칸은 읽지 않고, 화면으로
        나가는 것은 아래에서 접은 `characterEdit` 하나다.
    */
    (async () =>
      unwrap(
        await db
          .from("boss_clears")
          .select(
            "run_id,user_id,source,cleared_at,created_at,effective_cleared,manual_cleared",
          )
          .in("run_id", runIds),
        "일정에 붙은 클리어 조회",
      ))(),
    /*
      내가 이번 주기에 그 보스를 깬 기록 전부 — 일정에 안 붙은 것까지. 위 조회는 일정에 **붙은**
      것만 보므로 "먼저 깨서 안 붙은" 런을 말해 주지 못한다.
    */
    loadCycleClears(
      db,
      userId,
      cycleTargets.flatMap((target) =>
        target.characterId === null ? [] : [target.characterId],
      ),
      cycleTargets,
    ),
    loadRunFixedSlots(db, runIds),
  ]);

  const partyNoById = new Map(numbers.map((row) => [row.party_id, row.party_no]));

  /*
    한 런에 내 클리어가 둘 이상 생길 일은 없지만(캐릭터 하나가 한 번 잡는다), 혹시
    있으면 **가장 이른 것**을 쓴다 — "언제 잡았나"의 답으로 처음이 맞다.
  */
  const clearedAtByRun = new Map<string, string>();
  for (const row of clears) {
    if (row.user_id !== userId) continue;
    if (row.run_id === null || row.cleared_at === null) continue;
    const at = new Date(row.cleared_at).toISOString();
    const seen = clearedAtByRun.get(row.run_id);
    if (seen === undefined || at < seen) clearedAtByRun.set(row.run_id, at);
  }

  /** 일정 날짜와의 비교가 판정의 전부다(`lib/run-clear-relation.ts`). */
  const scheduledAtByRun = new Map(
    mine.flatMap((row) =>
      row.party_runs === null
        ? []
        : [[row.party_runs.id, row.party_runs.scheduled_at] as const],
    ),
  );
  /** `run_id` → `user_id` → 그 사람의 클리어가 이 런과 맺은 관계들. */
  const relationsByRunUser = new Map<string, Map<string, RunClearRelation[]>>();
  for (const row of clears) {
    if (row.run_id === null) continue;
    const byUser =
      relationsByRunUser.get(row.run_id) ?? new Map<string, RunClearRelation[]>();
    const relations = byUser.get(row.user_id) ?? [];
    relations.push(
      classifyRunClear(row, scheduledAtByRun.get(row.run_id) ?? null),
    );
    byUser.set(row.user_id, relations);
    relationsByRunUser.set(row.run_id, byUser);
  }

  /*
    캐릭터 이름은 **런 지정 → 파티 지정** 순으로 떨어진다. DB 함수
    `run_participant_names` 의 `coalesce(s.character_id, pp.character_id)` 와 같은 순서다 —
    이 규칙이 화면마다 다르면 같은 사람이 어떤 화면에서는 "미지정"으로 보인다(2026-08-20 사고).
  */
  const participantsByRun = new Map<string, TimetableParticipant[]>();
  for (const row of roster) {
    const member = row.party_participants;
    if (row.run_id === null || member === null) continue;

    const bucket = participantsByRun.get(row.run_id) ?? [];
    bucket.push({
      participantId: member.id,
      memberNo: member.member_no,
      displayName: member.display_name,
      characterName:
        row.characters?.character_name ??
        member.characters?.character_name ??
        null,
      status: row.status,
      isMe: member.user_id === userId,
      /*
        ★ 세 조건이 **동시에** 참일 때만 경고다(`clearWontLink` 머리말):
          ① 참가 행의 `character_id` 가 비어 있고 — 폴백 전의 그 컬럼이다.
          ② 그 사람이 **앱 사용자**이고(`user_id`) — 이름만 있는 참가자는 정상 상태.
          ③ 실제로 **가는** 참가다 — 불참·미정에는 클리어가 생기지 않는다.
      */
      clearWontLink:
        row.character_id === null &&
        member.user_id !== null &&
        row.status === "going",
      // ★ **폴백하지 않는다**(`signupCharacterId` 머리말).
      signupCharacterId: row.character_id,
      characterEdit: participantCharacterEdit({
        hasAccount: member.user_id !== null,
        isSelf: member.user_id === userId,
        status: row.status,
        relations:
          member.user_id === null
            ? []
            : (relationsByRunUser.get(row.run_id)?.get(member.user_id) ?? []),
      }),
    });
    participantsByRun.set(row.run_id, bucket);
  }
  for (const bucket of participantsByRun.values()) bucket.sort(byMemberNo);

  return mine
    .flatMap((row): readonly TimetableRun[] => {
      const run = row.party_runs;
      const boss = run?.boss_difficulties;
      const party = run?.parties;
      // 시각 미정은 격자에 놓을 자리가 없다(머리말).
      if (run === null || boss === null || party === null) return [];
      if (run.scheduled_at === null) return [];

      return [
        {
          runId: run.id,
          partyId: run.party_id,
          /*
            ★ 끊는 축. `null` 은 묶음이 지워진 과거 런이고, 그때 묶기는 파티로 떨어진다
              (`sameBundle`) — 적용 전과 똑같이 끊으므로 과거 화면이 바뀌지 않는다.
          */
          bundleId: run.bundle_id,
          bundleName: run.party_bundles?.name ?? null,
          partyName: party.name,
          partyNo: partyNoById.get(run.party_id) ?? null,
          scheduledAt: new Date(run.scheduled_at).toISOString(),
          durationMinutes: run.duration_minutes ?? DEFAULT_RUN_MINUTES,
          bossDifficultyId: boss.id,
          difficulty: boss.difficulty,
          bossKoreanName: boss.korean_name,
          shortName: boss.short_name,
          characterName:
            row.characters?.character_name ??
            row.party_participants?.characters?.character_name ??
            null,
          // 이름과 **같은 폴백 순서**여야 한다 — 둘이 어긋나면 다른 캐릭터를 동기화한다.
          characterId:
            row.character_id ?? row.party_participants?.character_id ?? null,
          /*
            ★ **폴백하지 않는다.** 이 값이 곧 "클리어가 이 일정에 붙는가"이고, 붙이는
              쪽(`sync-scheduler.loadRunLinks` · `income-repo.setRunClear`)은 파티
              기본값을 보지 않는다. 여기서 폴백하면 화면이 또 거짓말을 한다.
          */
          signupCharacterId: row.character_id,
          // ★ 판정은 `isRunClearedElsewhere` 하나다. `!일정` 이 같은 함수로 이 런을 뺀다.
          characterAlreadyCleared: isRunClearedElsewhere(
            {
              runId: run.id,
              characterId:
                row.character_id ?? row.party_participants?.character_id ?? null,
              bossDifficultyId: boss.id,
              scheduledAtIso: run.scheduled_at,
              weekKey: run.week_key ?? weekKey,
            },
            cycleClears,
          ),
          clearedAt: clearedAtByRun.get(run.id) ?? null,
          participants: participantsByRun.get(run.id) ?? [],
          fixedSlot: fixedSlotByRun.get(run.id) ?? null,
        },
      ];
    })
    .sort((a, b) => (a.scheduledAt < b.scheduledAt ? -1 : 1));
}
