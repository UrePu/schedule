import "server-only";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * **박수 카드**의 표시 모형 — "다 끝냈다"를 글이 아니라 그림으로 답한다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-12-28): *"!숙제 그냥 다 끝냈다고 하지말고 박수 사진 보내주는거 어떰 ㅋㅋ"*.
 *
 * 네 군데가 이 카드를 쓴다 — 전부 "남은 것이 0" 인 자리다.
 *   | 갈래       | 봇이 보내는 주소                  | 큰 글자             | 요약 줄                        |
 *   |------------|-----------------------------------|---------------------|--------------------------------|
 *   | `weekly`   | `!숙제` 주간 토큰(`/s/<토큰>`)    | `이번 주 숙제 끝!`  | `주간 N건 · X억`(이번 주 수익) |
 *   | `monthly`  | `!검마` 월간 토큰(`/s/<토큰>`)    | `이번 달 검마 끝!`  | `월간 N건 · X억`(이번 달 수익) |
 *   | `schedule` | `!일정` 일정 토큰(`/s/<토큰>`)    | `<범위> 일정 끝!`   | `클리어한 일정 N개 - 보스 M개` |
 *   | `public`   | `!숙제 <닉>` → `/s/clap`(토큰 없음)| `이번 주 숙제 끝!` | 없음                           |
 *
 * ★ **새 토큰 범위를 만들지 않는다.** 주간 · 월간 · 일정 토큰을 연 그림 라우트가 **그 순간**
 *   남은 것이 0 이면 이 카드를 그린다(`card.png/route.tsx`). 그래서 그림은 언제나 크롤러가 긁은
 *   시각의 사실이다 — 봇이 "끝"이라 판단한 뒤에 새 계획이 붙었으면 박수 대신 목록이 그려진다.
 * ★ **문자열은 여기서만 만든다** — `homework-card-view.ts` · `schedule-card-view.ts` 와 같은 이유다.
 *   `next/og` 는 서브셋에 없는 글자를 **조용히 빈칸**으로 그리므로, 그림에 나갈 글자를 한 곳에서
 *   모아야 빠뜨리지 않는다(`clapCardSubsetText`). 착지 화면도 같은 값을 읽어 두 화면이 같은 말을
 *   한다.
 * ★ 금액 표기는 `!결정석` 과 **같은 함수**다(`formatMesoCompact`, 모르면 `미확인`). 숫자는
 *   `fetchClapTally`(`bot-repo.ts`)가 `!결정석` · 웹 수익 카드와 같은 조회 · 같은 행→칸 매핑으로
 *   낸다(2026-12-28 에 전체 요약 대신 그 한 칸만 읽게 됐다). ⚠️ **한 갈래만 예외**다 — 계획 0개 ·
 *   이번 주 수익 행 없음 · 이번 달 월간 클리어 있음이면 박수는 `월간 N건` 을 말하고 `!결정석` 은 빈
 *   상태를 말한다(`fetchClapTally` 머리말).
 * ⚠️ **공개 카드(`public`)는 데이터가 없다.** 문구는 상수이고 쿼리로 받지 않는다(`buildClapUrl`
 *    머리말) — 받으면 누구나 우리 도메인으로 아무 말이나 적힌 카드를 만든다.
 * ⚠️ **넥슨 출처 표기는 그림에 없다** — `!숙제` · `!일정` 카드와 같은 예외다(발주자 2026-12-28
 *    *"출처는 필요없어 어차피 내 웹에서 보는건데"*). 착지 화면이 표기를 그린다(`share-clap.tsx`).
 */

import type { HomeworkShareScope } from "@/features/share/server/share-token";
import type { CrystalCycleTally } from "@/features/income/types";
import { formatMesoCompact } from "@/lib/utils";

import type { ScheduleCardView } from "./schedule-card-view";

export type ClapKind = "weekly" | "monthly" | "schedule" | "public";

export interface ClapCardView {
  readonly kind: ClapKind;
  /** `이번 주 숙제 끝!` — 그림의 큰 글자 · 착지 화면의 제목. */
  readonly title: string;
  /** 큰 글자 아래 한 줄. 말할 숫자가 없으면 `null`(그 줄 자체를 그리지 않는다). */
  readonly summary: string | null;
  /** 카톡 카드 제목(`og:title`) — `숙제 끝` · `검마 끝` · `일정 끝`. 친 명령의 낱말 + `끝`. */
  readonly ogTitle: string;
  /**
   * `og:description` · 브라우저 탭 아래 설명. **그림이 말하지 않는 것**만 적는다 — 숫자는
   * 그림이 가장 크게 말하므로 되풀이하지 않는다(`app/s/[token]/page.tsx` 의 설명 원칙).
   */
  readonly description: string;
}

/** `!결정석` 과 같은 금액 표기 — 모르면 0 이 아니라 `미확인`(§1.3 D4). */
function amountLabel(value: number | null): string {
  return value === null ? "미확인" : formatMesoCompact(value);
}

/**
 * `주간 12건 · 151억 5,610만` — `!결정석` 의 첫 두 줄을 한 줄로 접은 것.
 *
 * ★ 0 건이면 **줄을 내지 않는다.** 박수 아래 `주간 0건 · 0` 은 "끝났다"는 큰 글자와 싸운다 —
 *   계획이 아예 없어 0 인 경우가 대부분이고, 그때 할 말은 박수 하나로 충분하다.
 */
function tallyLine(
  label: string,
  tally: { readonly clearCount: number; readonly incomeMeso: number | null },
): string | null {
  if (tally.clearCount <= 0) return null;
  return `${label} ${String(tally.clearCount)}건 · ${amountLabel(tally.incomeMeso)}`;
}

/**
 * `!숙제` · `!검마` 토큰의 박수 카드.
 *
 * @param tally `scope` 주기의 한 칸 — `fetchClapTally(userId, scope, now)`(`bot-repo.ts`). 주간이면
 *              이번 주, 월간이면 이번 달이다. 조회가 실패했으면 `null` 을 넘긴다 — 그때는 요약 줄
 *              없이 박수만 그린다(숫자를 지어내지 않는다).
 *              ★ 전체 요약(`CrystalIncomeSummary`)을 받던 것을 2026-12-28 에 한 칸으로 좁혔다 —
 *                박수는 그 칸만 읽고, 전체를 받으면 부르는 쪽이 무거운 조회 다섯 개를 돌려야 했다.
 */
export function homeworkClapView(
  scope: HomeworkShareScope,
  tally: CrystalCycleTally | null,
): ClapCardView {
  if (scope === "monthly") {
    return {
      kind: "monthly",
      title: "이번 달 검마 끝!",
      summary: tally === null ? null : tallyLine("월간", tally),
      ogTitle: "검마 끝",
      description: "남은 월간 보스 없음",
    };
  }
  return {
    kind: "weekly",
    title: "이번 주 숙제 끝!",
    summary: tally === null ? null : tallyLine("주간", tally),
    ogTitle: "숙제 끝",
    description: "남은 주간 보스 없음",
  };
}

/**
 * `!일정` 토큰의 박수 카드 — `view.allCleared` 일 때만 부른다.
 *
 * ★ 범위 라벨(`이번 주` · `내일` · `토요일`)은 `view.title`(`이번 주 일정`)에서 그대로 온다 —
 *   보는 시각 기준이라는 규칙(`relativeScopeOf`)도 함께 따라온다.
 */
export function scheduleClapView(view: ScheduleCardView): ClapCardView {
  return {
    kind: "schedule",
    title: `${view.title} 끝!`,
    summary: view.clearedSummary,
    ogTitle: "일정 끝",
    description: `${view.title} · 남은 일정 없음`,
  };
}

/**
 * `/s/clap` — `!숙제 <닉네임>` 이 그 캐릭터의 남은 보스 0 일 때. **데이터가 없다.**
 * 어느 캐릭터인지도 적지 않는다 — 적으려면 주소에 이름을 실어야 하고, 그러면 아무나 아무 이름을
 * 적은 카드를 만든다(머리말 ⚠️).
 */
export const PUBLIC_CLAP_VIEW: ClapCardView = {
  kind: "public",
  title: "이번 주 숙제 끝!",
  summary: null,
  ogTitle: "숙제 끝",
  description: "이번 주 숙제 끝",
};

/**
 * 그림에 **실제로 나갈 수 있는 글자 전부**. 폰트 서브셋 요청에 그대로 넣는다.
 * ⚠️ 그리는 쪽(`clap-card-image.tsx`)은 이 모형 밖의 글자를 만들지 않는다 — 만들면 여기에도
 *    더해야 하고, 더하지 않으면 그 글자만 빈칸으로 나온다.
 */
export function clapCardSubsetText(view: ClapCardView): string {
  return [view.title, view.summary ?? ""].join("");
}
