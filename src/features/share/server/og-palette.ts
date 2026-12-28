import "server-only";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 공유 그림(`/s/<토큰>/card.png`)의 팔레트 — **§4 토큰 값의 전사, 한 벌**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * satori 는 CSS 변수를 풀지 못하므로 `app/globals.css` 의 **라이트** 토큰 값을 그대로 적는다.
 * 하드코딩이 아니라 토큰 값의 전사이고, 여기에 없는 색을 새로 만들지 않는 것이 규약이다.
 * 토큰이 바뀌면 여기도 바꾼다(각 줄 오른쪽 주석이 원래 토큰 이름이다).
 *
 * ★ 라이트만 쓰는 이유: 카톡 미리보기에는 사용자의 테마가 전달되지 않는다.
 * ★ **한 벌인 이유**(2026-12-28): `!일정` 카드가 생기면서 그림이 둘이 됐다(숙제 ·
 *   일정). 전에는 숙제 라우트 안에 `const C` 가 있었는데, 두 그림이 각자 한 벌씩 들면
 *   토큰이 바뀌는 날 한쪽만 따라간다. 그래서 여기로 옮겼다.
 * ⚠️ 글자에 쓸 수 있는 색과 면·아이콘에만 쓸 색을 구분한다(§4 가독성 규칙).
 *    - 글자: `ink` · `inkLabel` · `inkMuted` · `primary` · `chipSoonFg`(칩 글자 전용, 자기
 *      배경 위 4.62:1).
 *    - 면·테두리·아이콘: `tertiary`(3:1 램프 — 글자에 쓰면 AA 미달) · `chipSoonBg` ·
 *      `chipSoonBorder` · `border` · `primarySubtle`.
 */
export const OG_PALETTE = {
  background: "#fafafa", // --color-background
  surface: "#ffffff", // --color-surface
  border: "#e4e4e7", // --color-border
  ink: "#18181b", // --color-ink
  inkLabel: "#3f3f46", // --color-ink-label
  inkMuted: "#62616a", // --color-ink-muted
  primary: "#4f46e5", // --color-primary
  primarySubtle: "#eef2ff", // --color-primary-subtle
  tertiary: "#cf6016", // --color-tertiary (면·아이콘 전용)
  chipSoonBg: "#fff7ed", // --color-chip-soon-bg
  chipSoonFg: "#c24a12", // --color-chip-soon-fg (칩 글자 전용)
  chipSoonBorder: "#fed7aa", // --color-chip-soon-border
} as const;
