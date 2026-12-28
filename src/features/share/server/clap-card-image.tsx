import "server-only";

import { ImageResponse } from "next/og";

import { type ClapCardView, clapCardSubsetText } from "./clap-card-view";
import { loadKoreanOgFonts, OG_FONT_FAMILY } from "./og-assets";
import { OG_PALETTE as C } from "./og-palette";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 박수 카드 그림 — 1200×630, satori(`next/og`)가 그린다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-12-28): *"!숙제 그냥 다 끝냈다고 하지말고 박수 사진 보내주는거 어떰 ㅋㅋ"*.
 * 무엇을 언제 그리는지는 `clap-card-view.ts` 머리말의 표에 있다. 여기는 **모양**만 갖는다.
 *
 * 위에서부터 **박수 그림 → 큰 글자 한 줄 → 요약 한 줄.** 끝이다.
 *   - 박수는 캔버스 높이의 **40%**(252px). 카톡은 1200×630 전체를 줄여 보여 주므로(숙제 그림
 *     `card.png/route.tsx` 머리말의 관측) 폭 300px 미리보기에서 63px — 한눈에 박수로 읽힌다.
 *   - 큰 글자는 primary · 700. 요약은 ink-label · 700 — 축소본에서 회색 가는 글씨는 먼저 뭉개진다
 *     (숙제 그림이 *"안 보여"* 를 세 번 받고 정한 규칙).
 *   - 셋을 **세로 가운데**에 모은다. 요약이 없는 카드(공개 카드)도 같은 자리에 선다.
 * ⚠️ **넥슨 출처 표기는 그리지 않는다** — `clap-card-view.ts` 머리말 ⚠️(착지 화면이 그린다).
 *
 * ─ 박수 그림의 출처 ─────────────────────────────────────────────────────────
 * `public/emoji/clap.png` = Google **Noto Emoji** U+1F44F(512×512 PNG, Apache-2.0). 출처 커밋 ·
 * 해시 · 라이선스 전문은 `public/emoji/LICENSE-noto-emoji.txt` 에 있다. 다른 그림(다른 이모지
 * 세트 · 사진)으로 바꾸려면 그 파일부터 고칠 것 — 라이선스가 같이 따라와야 한다.
 * 그림은 **우리 배포에서** 받는다(`loadClapEmojiDataUri`) — 보스 아이콘과 같은 길이다
 * (`og-assets.ts` `loadBossIconDataUris`). 함수 번들에 `public/` 이 들어 있다고 가정하지 않는다.
 */

const CANVAS_WIDTH = 1200;
const CANVAS_HEIGHT = 630;
const CANVAS_PADDING = 12;
const CARD_WIDTH = CANVAS_WIDTH - CANVAS_PADDING * 2;
const CARD_BORDER = 1;
const CARD_PADDING_X = 48;
/** 글자가 설 수 있는 폭 — 1176 − 테두리 2 − 좌우 여백 96 = **1078px**. */
const CONTENT_WIDTH = CARD_WIDTH - CARD_BORDER * 2 - CARD_PADDING_X * 2;

/** 캔버스 높이의 40%. */
const EMOJI_SIZE = 252;
const EMOJI_GAP = 20;

const TITLE_FONT_MAX = 100;
const TITLE_FONT_MIN = 60;
const TITLE_LINE_HEIGHT = 1.15;
const SUMMARY_GAP = 14;
const SUMMARY_FONT_MAX = 56;
const SUMMARY_FONT_MIN = 36;
const SUMMARY_LINE_HEIGHT = 1.2;

/*
  ─ 세로 예산 ───────────────────────────────────────────────────────────────────
  카드 안쪽 = 630 − 바탕 여백 24 − 테두리 2 = 604px.
  가장 큰 경우 = 박수 252 + 20 + 제목 115(100 × 1.15) + 14 + 요약 67(56 × 1.2) = **468px**.
  남는 136px 은 위아래로 나뉘어 가운데에 선다 — 바닥 테두리에 붙을 일이 없다.
*/

/**
 * 글자 폭 어림(em). 한글 1 · 숫자 0.6 · 공백/쉼표 0.3 · 기호 0.45. 숙제 · 일정 그림과 같은 계수다
 * (`card.png/route.tsx` `estimateHeadEm` · `schedule-card-image.tsx` `estimateEm`).
 */
function estimateEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    if (/[0-9]/u.test(ch)) em += 0.6;
    else if (ch === " " || ch === ",") em += 0.3;
    else if ("!·-.~/()+:".includes(ch)) em += 0.45;
    else em += 1;
  }
  return em;
}

/**
 * 한 줄에 들어가는 가장 큰 글자 크기. 3% 는 계수 오차 몫이다(숙제 그림과 같은 여유).
 * ⚠️ 그래도 `nowrap` + `overflow: hidden` 을 남긴다 — 계수가 틀리는 날 줄바꿈이 아니라 잘림으로
 *    드러나야 세로 예산이 깨지지 않는다.
 */
function fitFontSize(text: string, max: number, min: number): number {
  const em = estimateEm(text);
  if (em <= 0) return max;
  return Math.max(min, Math.min(max, Math.floor((CONTENT_WIDTH * 0.97) / em)));
}

/** 받아 둔 박수 그림. 패치로도 바뀌지 않는 정적 파일이라 인스턴스가 살아 있는 동안 재사용한다. */
let emojiCache: string | null = null;

/**
 * `public/emoji/clap.png` → data URI. 못 받으면 `null` — 그림 없이 글자만 그린다(오류가 아니다,
 * 보스 아이콘이 글자 칩으로 떨어지는 것과 같은 기조).
 */
export async function loadClapEmojiDataUri(origin: string): Promise<string | null> {
  if (emojiCache !== null) return emojiCache;
  try {
    const response = await fetch(`${origin}/emoji/clap.png`, { cache: "no-store" });
    if (!response.ok) throw new Error(`응답 ${String(response.status)}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    emojiCache = `data:image/png;base64,${bytes.toString("base64")}`;
    return emojiCache;
  } catch (error) {
    console.warn(
      "[share/og] 박수 그림을 받지 못했습니다:",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

export function ClapCardImage({
  view,
  emoji,
}: {
  readonly view: ClapCardView;
  readonly emoji: string | null;
}) {
  const titleFont = fitFontSize(view.title, TITLE_FONT_MAX, TITLE_FONT_MIN);
  const summaryFont =
    view.summary === null
      ? SUMMARY_FONT_MAX
      : fitFontSize(view.summary, SUMMARY_FONT_MAX, SUMMARY_FONT_MIN);

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: C.background,
        color: C.ink,
        padding: CANVAS_PADDING,
        fontFamily: OG_FONT_FAMILY,
      }}
    >
      <div
        style={{
          width: CARD_WIDTH,
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: C.surface,
          border: `${String(CARD_BORDER)}px solid ${C.border}`,
          borderRadius: 18,
          paddingLeft: CARD_PADDING_X,
          paddingRight: CARD_PADDING_X,
        }}
      >
        {emoji === null ? null : (
          /*
            satori 는 `next/image` 를 모른다 — `<img>` 가 유일한 수단이고, `src` 는 이미 받아 둔
            data URI 라 추가 요청이 없다(숙제 · 일정 그림과 같다).
          */
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={emoji}
            width={EMOJI_SIZE}
            height={EMOJI_SIZE}
            alt=""
            style={{ marginBottom: EMOJI_GAP }}
          />
        )}
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            maxWidth: CONTENT_WIDTH,
            overflow: "hidden",
            whiteSpace: "nowrap",
            fontSize: titleFont,
            fontWeight: 700,
            lineHeight: TITLE_LINE_HEIGHT,
            color: C.primary,
          }}
        >
          {view.title}
        </div>
        {view.summary === null ? null : (
          <div
            style={{
              display: "flex",
              justifyContent: "center",
              maxWidth: CONTENT_WIDTH,
              marginTop: SUMMARY_GAP,
              overflow: "hidden",
              whiteSpace: "nowrap",
              fontSize: summaryFont,
              fontWeight: 700,
              lineHeight: SUMMARY_LINE_HEIGHT,
              color: C.inkLabel,
            }}
          >
            {view.summary}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 박수 카드 PNG 응답 하나. 토큰 그림 라우트(`app/s/[token]/card.png`)와 공개 그림 라우트
 * (`app/s/clap/card.png`)가 함께 쓴다 — 같은 그림을 두 군데서 조립하지 않는다.
 *
 * @param cacheControl 토큰 그림은 5분(`CARD_CACHE_CONTROL` — 숫자가 바뀐다), 공개 그림은 글자가
 *                     고정이라 더 길게 둔다. 정하는 것은 부르는 쪽이다.
 */
export async function clapCardResponse(
  view: ClapCardView,
  origin: string,
  cacheControl: string,
): Promise<ImageResponse> {
  /* 폰트와 그림은 서로를 기다릴 이유가 없다. 둘 다 실패해도 그림은 나온다. */
  const [fonts, emoji] = await Promise.all([
    loadKoreanOgFonts(clapCardSubsetText(view)),
    loadClapEmojiDataUri(origin),
  ]);
  return new ImageResponse(<ClapCardImage view={view} emoji={emoji} />, {
    width: CANVAS_WIDTH,
    height: CANVAS_HEIGHT,
    fonts: fonts.map((font) => ({ ...font })),
    headers: { "cache-control": cacheControl },
  });
}
