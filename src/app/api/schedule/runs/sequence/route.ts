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
  RUN_SEQUENCE_MIN_BUNDLES,
} from "@/features/schedule/types";
import type { ScheduledRun } from "@/types/domain";

/**
 * `POST /api/schedule/runs/sequence` — **묶음 그룹의 판들을 이어서** 잡는다 (세션 필요, 2026-12-10)
 *
 * 발주: *"돌먹이나 묶음을 한번에 넣는방법"* · *"1묶음 1 카드"*. 판정과 쓰기는 전부 `createRunSequence` 가 한다
 * (그 머리말 — 전부 계획한 뒤에 쓴다 · 거절 문장 앞에 묶음 이름 · 쓰는 도중 실패는 몇 개가 잡혔는지).
 *
 * ★ 정적 구간이라 `[runId]` 보다 먼저 매칭된다(`remove-many` 와 같은 짝).
 * ★ `maxDuration` 을 늘린다 — 묶음마다 계획 · 쓰기 왕복이 차례로 돈다. 쓰는 도중에 함수가 끊기면
 *   응답도 없이 앞 묶음만 남는다(사용자는 무엇이 잡혔는지 듣지 못한다). 봇 · 크론 라우트와 같은 60초.
 */
export const maxDuration = 60;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bodySchema = z.object({
  scheduledAt: z
    .string({ error: "일정 시각이 필요합니다." })
    .min(1, "일정 시각이 필요합니다."),
  bundleIds: z
    .array(
      z
        .string({ error: "묶음 식별자 형식이 올바르지 않습니다." })
        .regex(UUID_PATTERN, "묶음 식별자 형식이 올바르지 않습니다."),
      { error: "잡을 판(묶음)을 골라 주세요." },
    )
    .min(
      RUN_SEQUENCE_MIN_BUNDLES,
      `잡을 판(묶음)을 ${String(RUN_SEQUENCE_MIN_BUNDLES)}개 이상 골라 주세요.`,
    )
    .max(
      RUN_SEQUENCE_MAX_BUNDLES,
      `한 번에 이어 잡을 수 있는 판(묶음)은 ${String(RUN_SEQUENCE_MAX_BUNDLES)}개까지입니다.`,
    )
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "같은 판을 두 번 고를 수 없습니다.",
    }),
  // 그룹 상세에서 끈 것을 뺀 부분집합. 생략 = 전부(`RunSequenceBody`). 빈 배열은 "아무도 안 감" 이라 거절.
  bossDifficultyIds: z
    .array(z.string().min(1).max(64))
    .min(1, "갈 보스를 하나 이상 골라 주세요.")
    .max(24, "한 번에 등록할 수 있는 보스는 24개까지입니다.")
    .optional(),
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
      bundleIds: body.bundleIds,
      ...(body.bossDifficultyIds === undefined
        ? {}
        : { bossDifficultyIds: body.bossDifficultyIds }),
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
