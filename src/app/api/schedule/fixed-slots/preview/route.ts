import {
  ApiError,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/features/auth/server/http";
import { readSession } from "@/features/auth/server/session";
import {
  fixedSlotPreviewBodySchema,
  previewFixedSlotConversion,
} from "@/features/schedule/server/fixed-slots";
import type { FixedSlotConvertPreview } from "@/features/schedule/types";

/**
 * `POST /api/schedule/fixed-slots/preview` — **"매주 고정" 확인창의 미리보기** (세션 필요 · 쓰기 없음)
 *
 * 2026-12-08 2라운드(교차 검증 D1 · D2). 화면 블록은 회차가 아니다 — 시간표는 내가 `going` 인 런만 그리고
 * KST 자정 · 목 00:00 에서 블록을 끊는다. 그래서 "이 블록을 고정" 을 그대로 저장하면 내가 빠진 보스와
 * 자정 너머 보스가 **파티 전원의** 다음 주에서 사라졌다. 이제 서버가 회차를 펼치고, 사람은 누르기 전에
 * **펼친 결과**(요일·시각 · 보스 수 · 참가자 수 · 블록 밖에서 함께 고정되는 보스의 이름 · 보스마다 가는 사람이
 * 다르면 보스별 명단 · 흡수할 다음 회차 · 흡수하지 않는 다음 회차가 이미 잡힌 일정에 막혀 자동으로 잡히지 않는지
 * (5라운드 F1) · 보스 사이 쉬는 간격이 다음 회차부터 사라지는지)를 본다.
 * 회차는 **시간으로 이어진 덩어리 하나**다(4라운드 — 3라운드의 참가자 겹침 추정은 다리 한 명 · 사이에 낀 판에서
 * 깨져 걷어 냈다). 그 안에 같은 보스가 두 번 들면(조를 나눠 돌거나 연달아 두 번) 규칙이 나타낼 수 없어 400 이고,
 * 보스마다 사람이 다른 것은 막지 않고 보여 준다.
 *
 * ★ 판정은 저장(`POST /fixed-slots`)과 **같은 함수**(`planConversion`)이고, 런 id 목록도 같은 규칙으로
 *   거른다(`fixedSlotPreviewBodySchema` — 저장 스키마는 여기에 `expected` 만 더한다). 거절 — 이미 고정 409 ·
 *   묶음 없음 / 보관 / 지난 주 / 같은 보스 두 번 400 · 참가자 0명 / 24명 초과 400 · 존재를 알리지 않는 404 — 는
 *   확인창에서 나온다.
 * ★ 응답의 `runIds` 와 확인창이 말한 값을 화면이 저장 본문으로 그대로 보낸다. 서버는 다시 펼쳐 둘 다 같을
 *   때만 저장한다.
 * ★ 읽기지만 POST 다 — id 목록(최대 24개 uuid)을 쿼리 문자열에 늘어놓지 않고 저장과 같은 본문을 쓴다.
 *   캐시는 화면이 쥔다(`queryKeys.db.runs.fixedSlotPreview` — 열 때마다 새로 묻는다).
 * ★ 정적 경로라 `[slotId]`(DELETE 만 있다)와 겹치지 않는다.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const session = await readSession();
    if (session === null) throw ApiError.unauthenticated();

    const body = await readJsonBody(request, fixedSlotPreviewBodySchema);
    const preview = await previewFixedSlotConversion(session.uid, body.runIds);

    return jsonOk<FixedSlotConvertPreview>(preview);
  } catch (error) {
    return handleRouteError(error, "api/schedule/fixed-slots/preview#POST");
  }
}
