import type { MesoOrUnknown } from "@/types/domain";

/**
 * 결정석 개인 수령액 = `floor(솔로 기준가 / 입장 시점 파티 인원)`.
 *
 * 근거(CLAUDE.md §1 · DB-SCHEMA 난제 5 R1): 마스터에 적힌 가격은 **전부 솔로 기준**이며
 * 게임은 입장 인원으로 1/n 을 나눠 지급한다. 인원을 빼먹으면 수익이 **최대 6배 과대
 * 계상**된다. DB 도 `crystal_share_meso` 를 같은 식으로 스냅샷한다.
 *
 * ★ 가격이 `null`(미확인)이면 결과도 `null` 이다 (§1.3 D4).
 *   `0` 으로 떨어뜨리면 "0메소를 벌었다"는 사실 주장이 되어 수익을 조용히 축소한다.
 *   화면은 이 `null` 을 반드시 "미확인"으로 표시하고 합계에서 제외해야 한다.
 */
export function crystalShareMeso(
  soloPriceMeso: MesoOrUnknown,
  partySize: number,
): MesoOrUnknown {
  if (soloPriceMeso === null) return null;
  if (!Number.isFinite(partySize) || partySize < 1) return null;
  return Math.floor(soloPriceMeso / Math.trunc(partySize));
}

/**
 * 결정석이 **나오지 않는** 보스의 표기 — `결정석 없음`.
 *
 * 근거: 시즌 보스 힐데(1.2.422, 2026-12-17)는 공지가 *"처치 시 강렬한 힘의 결정을 획득할 수
 * 없습니다"* 라고 못박았다. 마스터는 그 사실을 가격 **0** 으로 적는다
 * (`20261218120000_season_boss_hilde.sql` 머리말).
 *
 * ★ **0 은 미확인(`null`)과 다르다(§1.3 D4).** `null` 은 "모른다" → `미확인`, 합계에서 제외.
 *   `0` 은 "알고 있고, 없다" → 합계에 0 으로 들어가도 거짓이 아니다. 그래서 이 표기는
 *   **보스 한 줄의 값**에만 쓰고 합계·소계에는 쓰지 않는다 — 합계의 0 은 그냥 0 이다.
 * ★ 판정은 **가격이 정확히 0 인가** 하나다. 보스 id 를 적지 않는다 — 다음 시즌 보스가
 *   같은 성질로 오면 마이그레이션의 가격 행 하나로 표기가 따라온다.
 */
export const NO_CRYSTAL_LABEL = "결정석 없음";

/** 솔로 기준가가 **정확히 0** — 결정석이 없는 보스. `null`(미확인)·`undefined` 는 `false` 다. */
export function isNoCrystalPrice(
  soloPriceMeso: MesoOrUnknown | undefined,
): boolean {
  return soloPriceMeso === 0;
}
