/**
 * 일정 잡기 목록의 **파티 카드** — 묶음을 파티로 모은다. 파티 하나 = 카드 한 장 (2026-12-10)
 *
 * 발주(받은 순서 그대로):
 *   1) *"돌먹이나 묶음을 한번에 넣는방법"*
 *   2) *"한 묶음은 한 뭉탱이로 보여주라니까? 그걸 누르면 그 안에서 기본으로 전체 선택 + 체크박스 처럼
 *      되어있게ㅇㅇ 1묶음 1 카드. 누르면 상세정보로"*
 *   3) `/parties` 의 `라온 — 2명 · 보스 8` 카드를 보이며 *"2명 보스 8묶음 인데 이건 어디있는거임??"*
 *   4) *"아니.. 여기있는 파티 묶음으로 보고싶다는거였는데 일정 짤때"*
 *
 * ★ 발주자가 말한 "묶음 1개" 는 **`/parties` 에 보이는 파티 하나**다. 이 파일은 R7-O(`c2da8eb`)의 그룹
 *   판정을 **대체**했다 — 그때는 "묶음" 을 "같은 사람 · 같은 보스" 로 읽어 파티 경계를 넘어 한 카드로
 *   모았고, 발주자가 4) 로 바로잡았다. 열쇠는 이제 `partyId` 하나뿐이다.
 * ★ 카드 순서 = 그 파티 첫 묶음이 원래 목록에서 서 있던 위치, 파티 안 판 순서 = 원래 목록 순서. 서버가
 *   파티 이름 → 묶음 번호로 정렬해 내려 준다(`fetchMyBundles`) — 그 순서를 흩뜨리지 않는다.
 * ★ **묶음이 1개인 파티도 엔트리를 낸다.** 1개면 단건 상세, 2개 이상이면 파티 상세를 여는 판단은 화면
 *   (`timetable-run-dialog.tsx`)이 한다. 여기서 두 모양으로 가르면 "파티 하나 = 카드 한 장" 이 두 갈래가 된다.
 * ★ 활성 묶음이 없는 파티는 목록 payload 에 아예 없으므로 엔트리도 없다.
 */

import type { BundleOptionWire, PartyBundleBossWire } from "../types";

/** 모으는 데 필요한 것만 — 테스트나 다른 화면이 전체 wire 를 만들지 않아도 되게. */
export type PartyGroupableBundle = Pick<BundleOptionWire, "partyId">;

/** 한 파티의 활성 묶음들(= 그 파티의 판들). */
export interface PartyBundleGroup<
  B extends PartyGroupableBundle = BundleOptionWire,
> {
  readonly partyId: string;
  /** 원래 목록 순서 그대로 — 이 순서가 이어 잡는 기본 순서다. **언제나 1개 이상.** */
  readonly bundles: readonly [B, ...B[]];
}

/** 묶음 목록 → 파티 카드 목록. 파티마다 엔트리 하나(묶음이 1개여도). */
export function groupBundlesByParty<B extends PartyGroupableBundle>(
  bundles: readonly B[],
): readonly PartyBundleGroup<B>[] {
  const byParty = new Map<string, [B, ...B[]]>();
  const order: string[] = [];
  for (const bundle of bundles) {
    const bucket = byParty.get(bundle.partyId);
    if (bucket === undefined) {
      byParty.set(bundle.partyId, [bundle]);
      order.push(bundle.partyId);
    } else {
      bucket.push(bundle);
    }
  }
  return order.flatMap((partyId) => {
    const bucket = byParty.get(partyId);
    return bucket === undefined ? [] : [{ partyId, bundles: bucket }];
  });
}

/** 목록에서 파티 하나를 찾는다. 그 파티의 활성 묶음이 모두 사라졌으면 `null`. */
export function findPartyGroup<B extends PartyGroupableBundle>(
  groups: readonly PartyBundleGroup<B>[],
  partyId: string | null,
): PartyBundleGroup<B> | null {
  if (partyId === null) return null;
  return groups.find((group) => group.partyId === partyId) ?? null;
}

/**
 * 파티 판들의 **보스 합집합** — 묶음 순 → 묶음 안 순서, 중복 제거.
 *
 * ★ 순서 규칙은 `/parties` 카드의 "보스 N" 을 만드는 서버 `loadPartyBossBriefs` 와 같다(묶음 번호 →
 *   `sort_order`, 처음 본 것만). 묶음은 이미 묶음 번호 순으로, 묶음 안 보스는 `sort_order` 순으로 내려오므로
 *   순서대로 훑으며 처음 본 것만 담는다.
 * ⚠️ **결과는 같지 않을 수 있다** — 서버 쪽(`Party.bosses`)은 **12개에서 자르고**(`MAX_PARTY_BOSS_BRIEFS`),
 *    조회가 실패하면 **조용히 빈 배열**이다. 이 함수는 상한이 없고 묶음 payload 에서 바로 계산한다. 그래서
 *    일정 잡기 창은 카드 · 파티 상세 머리 · 보스 체크 목록 모두 이 함수의 값을 쓴다(한 화면 안에서 보스 수가
 *    갈라지지 않게). 보스가 13개 이상인 파티면 `/parties` 카드는 `보스 12`, 이 창은 실제 수를 적는다.
 * ★ 같은 보스가 두 판에 있으면 **첫 판의 줄**을 쓴다(이름 · 난이도는 판마다 같다 — 보스 마스터 값이다).
 */
export function partyBossUnion(
  bundles: readonly Pick<BundleOptionWire, "bosses">[],
): readonly PartyBundleBossWire[] {
  const seen = new Set<string>();
  const union: PartyBundleBossWire[] = [];
  for (const bundle of bundles) {
    for (const boss of bundle.bosses) {
      if (seen.has(boss.bossDifficultyId)) continue;
      seen.add(boss.bossDifficultyId);
      union.push(boss);
    }
  }
  return union;
}
