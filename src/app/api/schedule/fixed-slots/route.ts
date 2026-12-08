import {
  ApiError,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/features/auth/server/http";
import { readSession } from "@/features/auth/server/session";
import {
  convertRunsToFixedSlot,
  fixedSlotConvertBodySchema,
} from "@/features/schedule/server/fixed-slots";
import type { FixedSlotConvertResponse } from "@/features/schedule/types";

/**
 * `POST /api/schedule/fixed-slots` — **이미 잡힌 회차를 고정팟으로 바꾼다** (세션 필요)
 *
 * 발주 지시(2026-12-08): *"이미 잡힌 거에서도 이거 고정으로 변환하는 기능 있으면 좋을거같은데"*.
 * 그 전에는 고정팟을 빈 칸에서 새로 잡을 때의 체크로만 걸 수 있었다.
 *
 * ★ 본문은 **확인창의 미리보기(`POST .../fixed-slots/preview`)가 돌려준 `runIds`**(서버가 펼친 회차)와
 *   **확인창이 사람에게 말한 값** `expected`(요일·시각 · 기준 주차 · 참가자 id 목록 · 흡수할 런 · 막힌 다음 주
 *   — 3라운드 E4 · 5라운드 F1 ·
 *   4라운드 D6: 수만 맞추면 한 명이 빠지고 다른 한 명이 들어온 것을 놓친다)다.
 *   서버는 그 런으로 다시 펼쳐 **둘 다 같을 때만** 저장한다 — 하나라도 다르면 409 "일정이 그사이
 *   바뀌었습니다. 확인창을 다시 열어 주세요."(`convertRunsToFixedSlot`). `expected` 는 **비교에만** 쓴다 —
 *   저장되는 요일·시각 · 보스 · 참가자 · 묶음은 서버가 그 런들에서 읽는다. 화면이 보낸 값을 저장하면 낡은
 *   화면이 지금과 다른 규칙을 만든다.
 * ★ 없는 런 · 남의 파티 런 · 구성원이 아님은 **같은 404** 다(존재를 알리지 않는다 — 해제 `DELETE
 *   /fixed-slots/{id}` 와 같은 규칙). 형식이 틀린 id(uuid 가 아님)는 그보다 앞에서 **400** 이다 — DB 에
 *   보내면 22P02 로 500 이 나므로 본문 검증이 먼저 거른다. 그래서 둘의 상태 코드는 다르다. 그래도 형식은
 *   요청자가 이미 아는 사실이라 400 이 남의 런에 대해 알려 주는 것은 없다(어느 id 가 있는지는 여전히 404 하나다).
 * ★ 응답은 201 · 등록 경로의 고정 결과와 같은 모양(`fixed` — `error` 만 없다)에, 결과 문구가 실제 날짜를
 *   적도록 시각 · 기준 주차 · 흡수한 회차를 함께 싣는다.
 * ★ 목록이라 POST 다(`POST /runs/remove-many` 와 같은 이유 — DELETE 본문은 의미가 정의돼 있지 않다).
 *   정적 경로라 `[slotId]` 와 겹치지 않는다(그쪽은 DELETE 만 있다). `preview` 도 정적 경로다.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const session = await readSession();
    if (session === null) throw ApiError.unauthenticated();

    const body = await readJsonBody(request, fixedSlotConvertBodySchema);
    const result = await convertRunsToFixedSlot(session.uid, body);

    return jsonOk<FixedSlotConvertResponse>(
      {
        slotId: result.slotId,
        partyId: result.partyId,
        dayOffset: result.time.dayOffset,
        startMinute: result.time.startMinute,
        anchorWeekKey: result.anchorWeekKey,
        absorbedWeekKey: result.absorbedWeekKey,
        weekKeys: [...result.weekKeys],
        fixed: {
          createdWeekKeys: [...result.materialized.createdWeekKeys],
          failedWeeks: result.materialized.failedWeeks.map((failure) => ({
            weekKey: failure.weekKey,
            reason: failure.reason,
            retry: failure.retry,
          })),
          endedReason: result.materialized.endedReason,
        },
      },
      201,
    );
  } catch (error) {
    return handleRouteError(error, "api/schedule/fixed-slots#POST");
  }
}
