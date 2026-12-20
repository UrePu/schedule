/**
 * 월드 판정 — **"챌린저스 계열 월드인가"** 의 단일 출처.
 *
 * 넥슨이 주는 `world_name` 그대로를 받는다. 라이브 실측값(2026-12-18)은 `챌린저스` ·
 * `챌린저스2` · `챌린저스3` · `챌린저스4` 다. 시즌마다 번호가 늘 수 있으므로 번호는 고정하지
 * 않고 **`챌린저스` 뒤에 숫자만 오는 이름**을 전부 챌린저스로 본다(`/^챌린저스\d*$/`).
 *
 * 쓰는 곳: 시간별 동기화(`features/boss-plans/server/nightly-sync.ts` `selectCandidates`)가
 * 챌린저스 전용 시즌 보스(`challengersWorldOnly`)의 12/12 면제를 이 판정이 참인 캐릭터에게만
 * 준다. 일반 월드 캐릭터는 그 보스를 끝내 잡을 수 없어 면제가 영원히 참이 되고 매시 콜을
 * 태웠다(2026-12-18 실측 최대 912콜/일).
 *
 * ⚠️ `'챌린저스'` 문자열 비교를 다른 곳에 복제하지 말 것 — 규칙이 두 벌이면 다음 시즌의
 *    `챌린저스5` 를 한쪽만 알아본다.
 */
const CHALLENGERS_WORLD = /^챌린저스\d*$/;

/** `챌린저스` · `챌린저스2` … 이면 `true`. 모르는 값(`null` · 빈 문자열)은 `false` 다. */
export function isChallengersWorld(
  worldName: string | null | undefined,
): boolean {
  if (worldName === null || worldName === undefined) return false;
  return CHALLENGERS_WORLD.test(worldName.trim());
}
