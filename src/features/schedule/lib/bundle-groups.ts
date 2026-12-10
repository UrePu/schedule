/**
 * 일정 잡기 목록의 **묶음 그룹** — 같은 사람 · 같은 보스인 묶음들을 카드 하나로 (2026-12-10)
 *
 * 발주: *"1묶음 1 카드. 누르면 상세정보로"* — 확인된 뜻은 **"돌먹 파티들을 한 카드로"** 다. 같은
 * 두 사람이 보스는 같고 캐릭터만 다른 묶음(`본캐 림흉 돌먹` · `은월 림흉 돌먹` · 같은 파티 안의
 * 같은 보스 묶음 2개)을 따로 늘어놓으면 목록이 같은 카드로 도배되고, 한 번에 이어 잡을 수도 없다.
 *
 * ★ 열쇠 = (그 묶음 파티의 **지금 구성원 personId 집합**, 그 묶음 **보스 id 집합**). 파티가 달라도
 *   열쇠가 같으면 같은 그룹이다. 캐릭터는 열쇠에 넣지 않는다 — 그것이 판마다 다른 바로 그 값이다.
 * ★ 집합으로 본다(정렬한 문자열). 보스 **순서**가 달라도 같은 그룹이고, 판마다 순서는 그 묶음의
 *   것을 따른다(서버 `run-sequence.ts` 가 묶음 순서로 거른다).
 * ★ 묶음이 2개 이상일 때만 그룹이다. 보스나 구성원이 없는 묶음은 그룹에 넣지 않는다 — 그 판은
 *   어차피 서버가 400 으로 거절하고, 단독 카드의 상세 창이 왜 안 되는지를 말한다.
 * ★ 카드 순서 = 그룹 첫 묶음의 원래 목록 위치, 그룹 안 판 순서 = 원래 목록 순서. 서버가 정한 목록
 *   순서(파티 이름 → 묶음 번호)를 흩뜨리지 않는다.
 */

import type { BundleOptionWire } from "../types";

/** 그룹 판정에 필요한 것만 — 테스트나 다른 화면이 전체 wire 를 만들지 않아도 되게. */
export type GroupableBundle = Pick<
  BundleOptionWire,
  "bundleId" | "memberPersonIds" | "bosses"
>;

export type BundleListEntry<B extends GroupableBundle = BundleOptionWire> =
  | { readonly kind: "single"; readonly bundle: B }
  | {
      readonly kind: "group";
      /** 목록 · 선택 상태의 열쇠. 묶음 id(UUID)와 겹치지 않게 접두사를 붙인다. */
      readonly groupId: string;
      /** 원래 목록 순서 그대로 — 이 순서가 이어 잡는 기본 순서다. */
      readonly bundles: readonly B[];
    };

const GROUP_ID_PREFIX = "group:";

/**
 * 그룹 열쇠. 그룹에 들 수 없는 묶음(보스 0 · 구성원 0 · 구성원 칸 없음)은 `null`.
 * ★ `memberPersonIds` 가 배열이 아니면(롤백 · 배포 스큐로 옛 서버 응답) 단독이다. 렌더 중에 불리므로
 *   여기서 던지면 일정표 전체가 죽는다 — 타입이 필수라도 실제 응답을 믿지 않는다(`fetchMyBundles` 도 접는다).
 */
export function bundleGroupKey(bundle: GroupableBundle): string | null {
  if (
    !Array.isArray(bundle.memberPersonIds) ||
    !Array.isArray(bundle.bosses) ||
    bundle.bosses.length === 0 ||
    bundle.memberPersonIds.length === 0
  ) {
    return null;
  }
  const people = [...new Set(bundle.memberPersonIds)].sort().join(",");
  const bosses = [
    ...new Set(bundle.bosses.map((boss) => boss.bossDifficultyId)),
  ]
    .sort()
    .join(",");
  return `${people}|${bosses}`;
}

/** 묶음 목록 → 카드 목록. 그룹이 아닌 묶음은 지금과 같은 단독 카드다. */
export function groupBundles<B extends GroupableBundle>(
  bundles: readonly B[],
): readonly BundleListEntry<B>[] {
  const byKey = new Map<string, B[]>();
  for (const bundle of bundles) {
    const key = bundleGroupKey(bundle);
    if (key === null) continue;
    const members = byKey.get(key);
    if (members === undefined) byKey.set(key, [bundle]);
    else members.push(bundle);
  }

  const entries: BundleListEntry<B>[] = [];
  const emitted = new Set<string>();
  for (const bundle of bundles) {
    const key = bundleGroupKey(bundle);
    const members = key === null ? undefined : byKey.get(key);
    if (key === null || members === undefined || members.length < 2) {
      entries.push({ kind: "single", bundle });
      continue;
    }
    if (emitted.has(key)) continue;
    emitted.add(key);
    entries.push({
      kind: "group",
      groupId: `${GROUP_ID_PREFIX}${key}`,
      bundles: members,
    });
  }
  return entries;
}
