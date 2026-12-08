import {
  ApiError,
  handleRouteError,
  jsonOk,
} from "@/features/auth/server/http";
import { readSession } from "@/features/auth/server/session";
import { endFixedSlot } from "@/features/schedule/server/fixed-slots";
import type { FixedSlotEndResponse } from "@/features/schedule/types";

/**
 * `DELETE /api/schedule/fixed-slots/{slotId}` — **고정 해제** (세션 필요)
 *
 * 발주 지시(2026-12-08): *"고정팟 설정 기능좀 넣어줘"* — 고정은 풀 수 있어야 한다.
 *
 * ★ 그 파티의 **살아 있는 구성원이면 누구나** 풀 수 있다. 구성원이 아니거나 없는 규칙은
 *   같은 404 다(존재 여부를 알리지 않는다 — 파티와 같은 규칙).
 * ★ 하는 일: 규칙에 `ended_at` 을 찍고, 그 규칙이 만든 런 중 **아직 시작하지 않은 주**의 것을
 *   치운다. 클리어·드랍이 붙은 런은 지우지 않고 취소한다(낱개 삭제와 같은 판정). 지난 런과
 *   기록은 그대로 남는다. 판정의 주인은 `endFixedSlot` 이다 — 여기서 다시 판단하지 않는다.
 * ★ **멱등**이다. 이미 풀린 규칙이면 `alreadyEnded: true` 로 200 이다.
 * ★ 본문이 없다 — 대상이 경로에 있다(`DELETE /runs/{runId}` 와 같은 규약).
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ slotId: string }> },
): Promise<Response> {
  try {
    const { slotId } = await params;
    const session = await readSession();
    if (session === null) throw ApiError.unauthenticated();
    // uuid 가 아니면 DB 가 22P02 로 500 을 낸다. 없는 규칙과 같은 404 로 답한다.
    if (!UUID_PATTERN.test(slotId)) {
      throw new ApiError(
        "bad_request",
        "고정팟을 찾을 수 없거나 해제할 권한이 없습니다.",
        404,
      );
    }

    const result = await endFixedSlot(session.uid, slotId);
    return jsonOk<FixedSlotEndResponse>({
      slotId: result.slotId,
      partyId: result.partyId,
      alreadyEnded: result.alreadyEnded,
      deletedCount: result.deletedCount,
      cancelledCount: result.cancelledCount,
      weekKeys: [...result.weekKeys],
    });
  } catch (error) {
    return handleRouteError(error, "api/schedule/fixed-slots/[slotId]#DELETE");
  }
}
