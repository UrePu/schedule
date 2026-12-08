import { z } from "zod";

import {
  ApiError,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/features/auth/server/http";
import { readSession } from "@/features/auth/server/session";
import type {
  PartyRunResponse,
  PartyRunsResponse,
  ScheduledRunWire,
} from "@/features/schedule/data/schedule-queries";
import {
  assertFixedSlotRegistrable,
  createFixedSlotForRuns,
  requireFixedSlotParticipants,
} from "@/features/schedule/server/fixed-slots";
import {
  createPartyRuns,
  fetchPartyRuns,
} from "@/features/schedule/server/schedule-repo";
/*
 * ★ 소요 시간 경계는 **리터럴로 적지 않는다**(2026-10-11). 같은 숫자가 이 라우트 ·
 *   `runs/[runId]` · `.../bosses` · `schedule-repo` · 화면 칸에 다섯 벌로 복사돼 있었고,
 *   상한을 600 → 20 으로 내리는 작업이 바로 그 위험이 현실이 되는 순간이었다. 값의 주인은
 *   환경 중립 모듈 하나다 — 라우트(서버)·repo(`server-only`)·칸(`"use client"`)이 모두
 *   같은 숫자를 보려면 그 자리뿐이다.
 */
import {
  RUN_DURATION_MAX,
  RUN_DURATION_MIN,
} from "@/lib/domain/run-grouping";
import { addKstDays } from "@/lib/time/kst-wallclock";
import { getWeekKey } from "@/lib/time/week";
import type { ScheduledRun } from "@/types/domain";

/**
 * `GET  /api/schedule/parties/{partyId}/runs?weekKey=2026-W33` — 그 주차의 일정
 * `POST /api/schedule/parties/{partyId}/runs` — 일정 등록(세션 필요)
 *
 * ★ 주차 키는 **KST 목요일 00:00 경계**다(§1). 빠지면 서버의 "지금"으로 채운다.
 * ★ `Date` 는 JSON 으로 못 나가므로 `scheduledAt` 만 ISO 문자열로 내보낸다.
 *   클라이언트(`schedule-queries.ts`)가 `new Date(...)` 로 되돌린다.
 */

const WEEK_KEY_PATTERN = /^\d{4}-W\d{2}$/;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const personIdSchema = z
  .string()
  .regex(UUID_PATTERN, "사람 식별자 형식이 올바르지 않습니다.");

/**
 * ⚠️ 타입 오류 문구까지 한국어로 못박는다. `z.string()` 만 쓰면 **필드를 빼먹었을 때**
 *    zod 기본 영문("Invalid input: expected string, received undefined")이 그대로 화면에
 *    나간다 — `readJsonBody` 가 첫 issue 의 message 를 그대로 쓰기 때문이다.
 *    `.regex()` 의 문구는 형식이 틀렸을 때만 쓰이므로 누락을 덮지 못한다.
 */
const characterIdSchema = z
  .string({ error: "어느 캐릭터로 갈지 선택해 주세요." })
  .regex(UUID_PATTERN, "캐릭터 식별자 형식이 올바르지 않습니다.");

/**
 * 보스는 **배열**로 받는다 — "보통 묶어서 가니 등록된 보스를 체크해서 시간대를 등록"
 * (발주 원문). 단수 `bossDifficultyId` 도 계속 받는데, 계획 화면의 일정 만들기 모달이
 * 그 모양으로 보내고 있기 때문이다. **저장 경로는 하나**(`createPartyRuns`)라 두 입력이
 * 다르게 동작할 여지는 없다.
 */
const createRunSchema = z
  .object({
    bossDifficultyId: z.string().min(1).max(64).optional(),
    bossDifficultyIds: z
      .array(z.string().min(1).max(64))
      .max(24, "한 번에 등록할 수 있는 보스는 24개까지입니다.")
      .optional(),
    scheduledAt: z.string().min(1, "일정 시각이 필요합니다."),
    /**
     * 묶음 전체 **폴백** 소요 시간.
     *
     * ⚠️ 2026-10-11 부터 이 값이 1순위가 아니다. 서버는
     *    `① bossDurationMinutes → ② party_bosses.duration_minutes → ③ 이 값` 순으로
     *    보스마다 길이를 정한다. 근거는 `CreateRunInput.durationMinutes` 주석 —
     *    지금 모든 호출부가 **코드 상수를 그대로** 이 칸에 담아 보내고 있어서, 위에 두면
     *    파티에 저장된 값이 상수에 조용히 덮인다.
     */
    durationMinutes: z
      .number()
      .int()
      .min(RUN_DURATION_MIN)
      .max(RUN_DURATION_MAX),
    /**
     * **보스별** 소요 시간(분). `bossDifficultyIds` 와 같은 자리끼리 짝이고 원소 `null` 은
     * "이 보스는 지정하지 않음"(서버가 파티 값 → 기본값으로 접는다).
     *
     * ★ 생략이 정상이다 — 생략하면 서버가 `party_bosses` 에서 읽는다. 보내면 그 값으로
     *   깔리고 **파티에도 저장된다**(발주 지시: *"한번 수정되면 저장되어 항상 이용되도록"*).
     * ★ 길이 검사는 repo(`pairBossDurations`)가 한다 — 단수 `bossDifficultyId` 로 오는
     *   경로가 있어 이 스키마 단계에서는 보스 개수가 확정되지 않는다.
     */
    bossDurationMinutes: z
      .array(
        z
          .number({ error: "소요 시간 형식이 올바르지 않습니다." })
          .int("소요 시간은 정수(분)여야 합니다.")
          .min(
            RUN_DURATION_MIN,
            `소요 시간은 ${String(RUN_DURATION_MIN)}분 이상이어야 합니다.`,
          )
          .max(
            RUN_DURATION_MAX,
            `소요 시간은 ${String(RUN_DURATION_MAX)}분을 넘을 수 없습니다.`,
          )
          .nullable(),
      )
      .max(24, "한 번에 등록할 수 있는 보스는 24개까지입니다.")
      .optional(),
    entryPartySize: z.number().int().min(1).max(24),
    participantPersonIds: z.array(personIdSchema).max(24),
    /**
     * ★ **필수다.** 결정석 12개 상한이 캐릭터당이라(§1) 캐릭터 없는 일정은 수익 계산에
     *   들어갈 수 없다. 소유·추적 검증은 repo 가 하며 남의 캐릭터는 400 이다.
     */
    characterId: characterIdSchema,
    note: z.string().max(500).nullable(),
    /**
     * **여러 주 반복** — 이번 주를 포함해 몇 주치를 같은 요일·시각으로 **행으로** 펼칠 것인가
     * (2026-08-19 발주자: *"매주 같은시간에 가는 파티도 있어"*).
     *
     * ⚠️ 2026-12-08 부터 **"고정팟" 은 이 값이 아니라 아래 `fixed` 다.** 이 입력은 API 에
     *    남아 있지만 화면은 언제나 1 을 보낸다. `fixed` 와 함께 2 이상을 보내면 400 이다 —
     *    규칙이 다음 주를 만들고 반복이 또 다음 주를 만들면 같은 주에 두 벌이 생긴다.
     *
     * 상한 8주는 임의가 아니라 **되돌리는 비용**에서 나왔다. 반복은 행으로 펼쳐지므로
     * 취소하려면 한 건씩 지워야 하고, 보스 4개 × 8주면 이미 32건이다.
     */
    repeatWeeks: z
      .number({ error: "반복 주 수 형식이 올바르지 않습니다." })
      .int("반복 주 수는 정수여야 합니다.")
      .min(1, "반복 주 수는 1 이상이어야 합니다.")
      .max(8, "한 번에 잡을 수 있는 것은 8주치까지입니다.")
      .optional(),
    /**
     * ★ **어느 보스 묶음으로 잡는가** (2026-10-16, 2단계).
     *
     * 일정표의 빈 칸이 묶음 하나를 고르고 그 id 가 여기로 온다. 런에 찍혀야 시간표가
     * 조합별로 끊기고(`sameBundle`) 그 묶음의 분배가 그 런에 적용된다.
     *
     * **생략이 정상**이고 그때는 그 파티의 기본 묶음(번호 최소)이다 — `/boss-plans` 의
     * 단건 등록은 *계획표의 그 보스 하나*를 잡는 창이라 묶음을 묻지 않는다.
     * ⚠️ 파티와의 짝·보관 여부는 **repo 가 다시 확인한다**(`requireLiveBundle`). 남의
     *    파티 묶음 id 를 찍으면 그 런이 남의 분배 설정으로 정산되므로, 형식 검사만으로
     *    통과시키지 않는다.
     */
    bundleId: z.uuid("묶음 식별자 형식이 올바르지 않습니다.").optional(),
    /**
     * ★ **고정팟** (2026-12-08, 발주: *"고정팟 설정 기능좀 넣어줘"*).
     *
     * 참이면 이번 주 런을 만든 뒤 **규칙**(`party_fixed_slots`)을 저장한다. 다음 주부터는 매주
     * 같은 요일·시각에 서버가 자동으로 잡는다(`server/fixed-slots.ts`). 행으로 몇 주치를
     * 펼치는 `repeatWeeks` 와는 다른 길이다.
     * ★ `bundleId` 가 **필수**다 — 규칙은 "이 묶음을 매주" 이고, 기본 묶음으로 떨어지면 묶음이
     *   바뀌는 날 규칙이 가리키는 조합이 조용히 달라진다.
     */
    fixed: z.boolean({ error: "고정팟 형식이 올바르지 않습니다." }).optional(),
  })
  .refine(
    (value) =>
      (value.bossDifficultyIds?.length ?? 0) > 0 ||
      value.bossDifficultyId !== undefined,
    { message: "등록할 보스를 하나 이상 선택해 주세요." },
  );

function toWire(run: ScheduledRun): ScheduledRunWire {
  return { ...run, scheduledAt: run.scheduledAt?.toISOString() ?? null };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ partyId: string }> },
): Promise<Response> {
  try {
    const { partyId } = await params;
    const requested = new URL(request.url).searchParams.get("weekKey");
    if (requested !== null && !WEEK_KEY_PATTERN.test(requested)) {
      throw ApiError.badRequest("주차 키 형식이 올바르지 않습니다.");
    }
    const weekKey = requested ?? getWeekKey(new Date());

    const session = await readSession();
    const runs = await fetchPartyRuns(session?.uid ?? null, partyId, weekKey);
    return jsonOk<PartyRunsResponse>({ runs: runs.map(toWire) });
  } catch (error) {
    return handleRouteError(error, "api/schedule/parties/[partyId]/runs#GET");
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ partyId: string }> },
): Promise<Response> {
  try {
    const { partyId } = await params;
    const session = await readSession();
    if (session === null) throw ApiError.unauthenticated();

    const body = await readJsonBody(request, createRunSchema);
    const scheduledAt = new Date(body.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime())) {
      throw ApiError.badRequest("일정 시각을 해석할 수 없습니다.");
    }

    /*
      ── 고정팟의 전제 — **런을 만들기 전에** 다 확인한다 ───────────────────────
      런이 만들어진 뒤에 거절하면 "실패" 라는 말과 함께 한 번짜리 일정이 남는다.
      ★ 그 묶음에 **활성 고정팟이 이미 있으면 409**(2026-12-08 2라운드 D4) — 기존 규칙의 시각과
        "먼저 고정 해제" 를 문장에 담는다(`assertFixedSlotRegistrable`). 등록 창도 체크를 막지만
        낡은 화면 · 다른 기기에서 온 요청은 여기서 걸린다.
      ★ 그 409 는 **구성원 · 묶음 확인 뒤에만** 나간다(3라운드 N10). 구성원이 아니면 403, 남의
        묶음이면 400 — 고정 체크가 없는 요청이 `createPartyRuns` 에서 받는 것과 같은 응답이다.
        먼저 409 를 답하면 아무 묶음 id 로 남의 파티의 고정 시각을 알아낼 수 있었다.
      ★ **고른 참가자 ∩ 지금 구성원이 한 명 이상**이어야 한다(3라운드 N5 · 4라운드 R4). 규칙은 매주
        "저장된 사람 ∩ 지금 구성원" 으로 잡는데, 그 교집합이 처음부터 비면 모든 주가 "고정한 구성원이
        모두 떠나 있습니다" 로 건너뛰어진다 — 사실이 아닌 문장이다. **개수만 보면 우회된다**: 비구성원
        id 하나를 보내면 개수는 1 이고 `createPartyRuns` 는 그 id 를 조용히 뺀다(R4). 그래서 지금
        구성원과 교집합을 내고(`requireFixedSlotParticipants`), 규칙에도 그 교집합만 저장한다.
        구성원 · 묶음 확인 **뒤에** 둔다 — 비구성원은 고정 체크가 없는 요청과 같은 403 을 받는다(N10).
        그래도 런을 만들기 전이다.
    */
    const fixed = body.fixed === true;
    const fixedBundleId = body.bundleId;
    let fixedParticipantIds: readonly string[] = [];
    if (fixed) {
      if (fixedBundleId === undefined) {
        throw ApiError.badRequest(
          "고정팟은 보스 묶음을 골라야 잡을 수 있습니다. 일정표의 빈 칸에서 묶음을 골라 주세요.",
        );
      }
      if ((body.repeatWeeks ?? 1) >= 2) {
        throw ApiError.badRequest(
          "고정팟과 여러 주 반복은 함께 쓸 수 없습니다. 고정팟은 다음 주부터 매주 자동으로 잡힙니다.",
        );
      }
      await assertFixedSlotRegistrable(session.uid, partyId, fixedBundleId);
      fixedParticipantIds = await requireFixedSlotParticipants(
        partyId,
        body.participantPersonIds,
      );
    }

    /*
      배열이 오면 그대로, 단수만 오면 길이 1 배열로. **저장은 한 함수**를 지난다 —
      경로가 둘이면 "묶음일 때만 생기는 버그"가 반드시 나온다.
    */
    const bossDifficultyIds =
      body.bossDifficultyIds !== undefined && body.bossDifficultyIds.length > 0
        ? body.bossDifficultyIds
        : body.bossDifficultyId === undefined
          ? []
          : [body.bossDifficultyId];

    /*
      ── 여러 주 반복(`repeatWeeks`) ─────────────────────────────────────────────
      ⚠️ 2026-12-08 부터 화면의 "고정팟" 은 이 반복이 아니라 **규칙**이다(아래 `fixed` 단계).
         이 반복은 API 입력으로만 남아 있다.
      반복은 **행으로 펼친다**(`CreateRunBundleInput.repeatWeeks` 주석). 주차마다 `createPartyRuns` 를 그대로 부르므로 검증·번호 부여·알림이
      1주치와 **완전히 같은 경로**를 지난다. 반복 전용 분기를 만들면 "반복일 때만 나는
      버그"가 반드시 생긴다.

      ⚠️ 순차로 만든다. 뒤 주차에서 실패하면 앞 주차는 이미 만들어진 채로 남는다 —
         트랜잭션으로 묶으려면 repo 에 벌크 경로를 새로 내야 하고, 그 대가가 이 기능의
         이득보다 크다. 실패는 그대로 400/500 으로 올라가고, 화면의 목록이 실제로 만들어진
         것을 그대로 보여 준다(우리가 성공했다고 말하지 않는다).
      ★ 7일 가산은 `addKstDays` 로 한다. KST 는 서머타임이 없지만 달력 기준으로 더해야
        주차 경계(목 00:00)와 어긋나지 않는다.
    */
    const repeatWeeks = body.repeatWeeks ?? 1;
    let runs: readonly Awaited<ReturnType<typeof createPartyRuns>>[number][] = [];
    for (let week = 0; week < repeatWeeks; week += 1) {
      const created = await createPartyRuns(session.uid, {
        partyId,
        bossDifficultyIds,
        scheduledAt: addKstDays(scheduledAt, 7 * week),
        durationMinutes: body.durationMinutes,
        /*
          고정팟이면 **주차마다 같은 보스별 값**을 보낸다. 사용자가 고친 값은 그 주에만
          적용되는 것이 아니다 — 같은 파티로 같은 보스를 도는 길이이기 때문이다.
          `party_bosses` 저장은 멱등하므로 반복 호출이 값을 어긋나게 만들지 않는다.
        */
        ...(body.bossDurationMinutes !== undefined
          ? { bossDurationMinutes: body.bossDurationMinutes }
          : {}),
        entryPartySize: body.entryPartySize,
        participantPersonIds: body.participantPersonIds,
        characterId: body.characterId,
        note: body.note,
        /*
          고정팟이면 **주차마다 같은 묶음**이다. 같은 조합을 매주 도는 것이 고정팟의
          정의이므로, 주차마다 다른 묶음을 쓸 이유가 없다.
        */
        ...(body.bundleId === undefined ? {} : { bundleId: body.bundleId }),
      });
      // 화면이 그리는 것은 **보고 있는 주**이므로 첫 주차의 결과만 응답에 싣는다.
      if (week === 0) runs = created;
    }
    const first = runs[0];
    if (first === undefined) {
      throw ApiError.badRequest("등록할 보스를 하나 이상 선택해 주세요.");
    }

    /*
      ── 고정팟 — 이번 주 런이 생긴 **뒤에** 규칙을 저장한다 ─────────────────────
      순서: 규칙 저장 → 이번 주 런에 규칙 id 찍기 → 창(이번 주 + 다음 주) 채우기.
      ★ 규칙 저장이 실패해도 **201 이다.** 이번 주 런은 이미 만들어졌고, 500 을 주면 사용자가
        다시 누르고 그 요청은 "이미 일정이 있습니다"(409)로 거절된다 — 무엇이 남았는지 아무도
        말해 주지 않는다. 그래서 런은 그대로 돌려주고 `fixed.error` 로 "고정은 저장되지
        않았다" 를 말한다(화면이 경고로 옮긴다). 위 사전 확인과 저장 사이에 같은 묶음의 다른
        고정이 끼어들어 부분 유일 인덱스가 막은 경우(23505)도 여기로 온다 — 문장은 사전 확인과 같다.
    */
    let fixedSlotId: string | null = null;
    let fixedResult: PartyRunResponse["fixed"] = null;
    if (fixed && fixedBundleId !== undefined) {
      try {
        const created = await createFixedSlotForRuns(session.uid, {
          partyId,
          bundleId: fixedBundleId,
          characterId: body.characterId,
          scheduledAt,
          participantPersonIds: fixedParticipantIds,
          runs,
        });
        fixedSlotId = created.slotId;
        fixedResult = {
          createdWeekKeys: created.materialized.createdWeekKeys,
          failedWeeks: created.materialized.failedWeeks.map((failure) => ({
            weekKey: failure.weekKey,
            reason: failure.reason,
            retry: failure.retry,
          })),
          endedReason: created.materialized.endedReason,
          error: null,
        };
      } catch (error) {
        console.error(
          "[api/schedule/parties/[partyId]/runs#POST] 고정팟 저장 실패:",
          error instanceof Error ? `${error.name}: ${error.message}` : error,
        );
        fixedResult = {
          createdWeekKeys: [],
          failedWeeks: [],
          endedReason: null,
          error:
            error instanceof ApiError && error.status < 500
              ? error.message
              : "이번 주 일정은 잡혔지만 고정팟은 저장하지 못했습니다. 일정을 지우고 다시 등록해 주세요.",
        };
      }
    }

    return jsonOk<PartyRunResponse>(
      {
        run: toWire(first),
        runs: runs.map(toWire),
        fixedSlotId,
        fixed: fixedResult,
      },
      201,
    );
  } catch (error) {
    return handleRouteError(error, "api/schedule/parties/[partyId]/runs#POST");
  }
}
