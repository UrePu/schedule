import { z } from "zod";

import {
  ApiError,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/features/auth/server/http";
import { readSession } from "@/features/auth/server/session";
import type {
  RunSequenceResponse,
  ScheduledRunWire,
} from "@/features/schedule/data/schedule-queries";
import { createRunSequence } from "@/features/schedule/server/run-sequence";
import {
  RUN_SEQUENCE_MAX_BUNDLES,
  RUN_SEQUENCE_MAX_ROUND_BOSSES,
  RUN_SEQUENCE_MIN_BUNDLES,
} from "@/features/schedule/types";
import type { ScheduledRun } from "@/types/domain";

/**
 * `POST /api/schedule/runs/sequence` — **한 파티의 판(묶음)들을 이어서** 잡는다 (세션 필요, 2026-12-10)
 *
 * 발주: *"돌먹이나 묶음을 한번에 넣는방법"* → *"1묶음 1 카드"* → *"여기있는 파티 묶음으로 보고싶다는거였는데
 * 일정 짤때"*. 일정 잡기 창의 파티 상세가 체크한 판마다 **그 판에서 잡을 보스**를 실어 보낸다(`RunSequenceRound`).
 * 판정과 쓰기는 전부 `createRunSequence` 가 한다(그 머리말 — 전부 계획한 뒤에 쓴다 · 거절 문장 앞에 판 이름 ·
 * 쓰는 도중 실패는 몇 개가 잡혔는지).
 *
 * ★ **판은 모두 한 파티의 묶음이어야 한다** — 섞이면 400 "한 번에 잡는 판은 모두 같은 파티의 묶음이어야
 *   합니다."(`createRunSequence` 가 모든 판의 구성원 확인 뒤에 판정한다). 이 라우트는 모양만 본다.
 * ★ 예전 화면의 본문(`bundleIds`, `rounds` 없음)은 400 "화면이 예전 버전입니다…" 다(아래 `bodySchema`).
 *
 * ★ 정적 구간이라 `[runId]` 보다 먼저 매칭된다(`remove-many` 와 같은 짝).
 * ★ `maxDuration` 을 늘린다 — 판마다 계획 · 쓰기 왕복이 차례로 돈다. 쓰는 도중에 함수가 끊기면
 *   응답도 없이 앞 판만 남는다(사용자는 무엇이 잡혔는지 듣지 못한다). 봇 · 크론 라우트와 같은 60초.
 */
export const maxDuration = 60;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 보스 식별자 — `boss_difficulties.id` 는 UUID 가 아니라 `hard_lucid` 같은 슬러그다. 묶음 · 파티 보스 라우트와
 * 같은 모양으로 받는다(UUID 로 막으면 실제 요청이 전부 400 이다).
 */
const BOSS_DIFFICULTY_ID_PATTERN = /^[a-z0-9][a-z0-9_]{0,59}$/;

const roundSchema = z.object({
  bundleId: z
    .string({ error: "묶음 식별자 형식이 올바르지 않습니다." })
    .regex(UUID_PATTERN, "묶음 식별자 형식이 올바르지 않습니다."),
  // 판마다 끈 보스를 뺀 부분집합. 생략 경로가 없다 — 빈 판은 화면이 보내지 않으므로 0개는 거절이다.
  bossDifficultyIds: z
    .array(
      z
        .string({ error: "보스 식별자 형식이 올바르지 않습니다." })
        .regex(BOSS_DIFFICULTY_ID_PATTERN, "보스 식별자 형식이 올바르지 않습니다."),
      { error: "판마다 갈 보스를 골라 주세요." },
    )
    .min(1, "판마다 갈 보스를 하나 이상 골라 주세요.")
    .max(
      RUN_SEQUENCE_MAX_ROUND_BOSSES,
      `한 판에 등록할 수 있는 보스는 ${String(RUN_SEQUENCE_MAX_ROUND_BOSSES)}개까지입니다.`,
    )
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "한 판에서 같은 보스를 두 번 고를 수 없습니다.",
    }),
});

/** 예전 화면이 보내는 본문(아래 `bodySchema` ★)에 돌려주는 문장 — 사용자가 할 일 하나를 말한다. */
const STALE_CLIENT_MESSAGE =
  "화면이 예전 버전입니다. 새로고침한 뒤 다시 눌러 주세요.";

const roundsBodySchema = z.object({
  scheduledAt: z
    .string({ error: "일정 시각이 필요합니다." })
    .min(1, "일정 시각이 필요합니다."),
  rounds: z
    .array(roundSchema, { error: "잡을 판(묶음)을 골라 주세요." })
    .min(
      RUN_SEQUENCE_MIN_BUNDLES,
      `잡을 판(묶음)을 ${String(RUN_SEQUENCE_MIN_BUNDLES)}개 이상 골라 주세요.`,
    )
    .max(
      RUN_SEQUENCE_MAX_BUNDLES,
      `한 번에 이어 잡을 수 있는 판(묶음)은 ${String(RUN_SEQUENCE_MAX_BUNDLES)}개까지입니다.`,
    )
    .refine(
      (rounds) =>
        new Set(rounds.map((round) => round.bundleId)).size === rounds.length,
      { message: "같은 판을 두 번 고를 수 없습니다." },
    ),
  participantPersonIds: z
    .array(
      z
        .string()
        .regex(UUID_PATTERN, "사람 식별자 형식이 올바르지 않습니다."),
    )
    .min(1, "갈 파티원을 한 명 이상 골라 주세요.")
    .max(24)
    .optional(),
});

/**
 * ★ **예전 화면의 본문은 따로 알아본다**(2026-12-10). 같은 날 배포된 앞 모양은 `{ scheduledAt, bundleIds,
 *   bossDifficultyIds? }` 였다 — 그 화면을 연 채인 탭이 누르면 `rounds` 가 없어 zod 의 "잡을 판(묶음)을 골라
 *   주세요." 가 나가는데, 판을 이미 고른 사람에게 그 문장은 거짓이고 할 일도 말하지 않는다. `bundleIds` 가 있고
 *   `rounds` 가 없으면 그 탭이므로 **새로고침하라는 한 문장**으로 답한다. 둘 다 있으면 새 모양으로 읽는다.
 * ★ 판정을 전처리에서 한다 — 여기서 낸 문제가 있으면 안쪽 스키마는 돌지 않아(`z.preprocess` 는 앞 단계에
 *   문제가 있으면 멈춘다 — 실측) `readJsonBody` 가 읽는 첫 문장이 언제나 이것이다.
 */
const bodySchema = z.preprocess((raw, ctx) => {
  if (
    typeof raw === "object" &&
    raw !== null &&
    !Array.isArray(raw) &&
    "bundleIds" in raw &&
    !("rounds" in raw)
  ) {
    ctx.addIssue({ code: "custom", message: STALE_CLIENT_MESSAGE });
  }
  return raw;
}, roundsBodySchema);

function toWire(run: ScheduledRun): ScheduledRunWire {
  return { ...run, scheduledAt: run.scheduledAt?.toISOString() ?? null };
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await readSession();
    if (session === null) throw ApiError.unauthenticated();

    const body = await readJsonBody(request, bodySchema);
    const scheduledAt = new Date(body.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime())) {
      throw ApiError.badRequest("일정 시각을 해석할 수 없습니다.");
    }

    const result = await createRunSequence(session.uid, {
      scheduledAt,
      rounds: body.rounds,
      ...(body.participantPersonIds === undefined
        ? {}
        : { participantPersonIds: body.participantPersonIds }),
    });

    return jsonOk<RunSequenceResponse>(
      {
        runs: result.runs.map(toWire),
        bundles: result.bundles.map((bundle) => ({
          ...bundle,
          startsAt: bundle.startsAt.toISOString(),
          endsAt: bundle.endsAt.toISOString(),
        })),
      },
      201,
    );
  } catch (error) {
    return handleRouteError(error, "api/schedule/runs/sequence#POST");
  }
}
