import "server-only";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * **링크 미리보기 봇** — 카톡 카드가 아예 안 뜨던 문제(2026-12-28)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주(2026-12-28, 스크린샷과 함께): *"이거 해결 방법 알아내"*. 15:16 `!검마`(월간 박수 링크)와
 * 12:23 `!숙제` 답장이 **링크만 나가고 미리보기 카드가 없었다.**
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 왜 안 떴나 — 카카오의 헤더 대기 시간보다 우리 페이지가 늦었다
 * ─────────────────────────────────────────────────────────────────────────────
 * - 카카오 스크랩봇 UA 는 `facebookexternalhit/1.1;kakaotalk-scrap/1.0` 이다(devtalk.kakao.com
 *   t/scrap-url/116202). 실패 사례의 오류 문구는 `Client.Timeout exceeded while awaiting headers` 이고
 *   실패 응답은 4~5초 뒤, 성공은 0.2~0.7초였다(t/topic/115240 · t/topic/152463) — **헤더 대기
 *   상한이 대략 4~5초**다.
 * - 우리 쪽 실측(지휘자, 운영 icn1, 카카오 UA): 월간 박수 페이지 TTFB 첫 요청 **4.1초**, 데워진 뒤
 *   1.9~2.3초. `card.png` 2.3~2.5초, 배포 직후 5.2초. DB 없는 `/s/clap` 은 0.1~0.3초.
 * - 이 UA 는 Next 의 HTML 제한 봇 목록(`facebookexternalhit`)에 걸려 `generateMetadata` 가 끝날 때까지
 *   `<head>` 가 나가지 않는다. 그리고 착지 화면은 본문 맨 위에서 DB 를 기다린다 — 그래서 카카오에게는
 *   **페이지 전체가 다 그려진 뒤에야** 첫 바이트가 갔다(측정상 TTFB == total).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 고친 것 — 세 갈래(이 파일이 세 곳의 공용 부품이다)
 * ─────────────────────────────────────────────────────────────────────────────
 * 1. `/s/<토큰>` 이 미리보기 봇에게는 **DB 를 기다리지 않는 최소 본문**을 준다
 *    (`app/s/[token]/page.tsx`). 메타데이터의 조회는 `PREVIEW_METADATA_DEADLINE_MS` 와 경주한다 —
 *    넘으면 박수 판정 없는 일반 카드로 떨어진다. 사람(브라우저)은 예전과 한 글자도 다르지 않다.
 * 2. 봇이 공유 링크 한 줄로 답하면, 답장을 보낸 **뒤**(`after()`) 그 페이지와 그림을 미리 연다
 *    (`warmSharePreview` — `app/api/bot/command/route.ts`). 목적은 **함수 인스턴스와 모듈 캐시(폰트 ·
 *    아이콘)를 데우는 것뿐**이다 — 카카오의 요청은 데워진 함수에서 새로 그려진다.
 *    ⚠️ **그림은 카카오가 쓸 주소(`card.png?t=X`)로 열지 않는다.** 그 주소로 열면 예열이 답장 직후 DB 를
 *       읽은 그림이 CDN(`s-maxage=300`)에 5분간 고정되고, 답장 뒤에 이어 도는 갱신이 크롤러보다 먼저
 *       끝나도 카드에 들어가지 못한다(`bot/server/refresh-on-command.ts` 의 약속). 그래서 실제 링크가
 *       절대 갖지 않는 고유 주소(`card.png?warm=…`)로 연다 — CDN 에 남아도 아무도 그 주소를 읽지 않는다.
 * 3. 공유 링크 한 줄 답장에는 "직전 답장을 모를 때"의 표지 2~30개를 붙이지 않는다(같은 라우트).
 *    주소의 `?t=HHmmss` 가 초마다 바뀌므로 표지 없이도 대개 직전과 다르다 — 의심 하나를 지우는 값싼
 *    보험이다. ⚠️ **같은 초**에 같은 주소가 두 번 나가면(같은 사람이 같은 초에 `!숙제` 두 번, 또는 같은
 *    초에 `/s/clap` 을 받은 두 사람) 바이트까지 같아져 뒤 답장이 중복 필터에 삼켜질 수 있다. 삼켜지는
 *    것은 방금 올라간 것과 같은 카드라 수용한다.
 */

import { randomUUID } from "node:crypto";

import { INVISIBLE_MARK } from "@/features/bot/lib/plaintext";

import {
  PUBLIC_CLAP_PATH,
  SHARE_BUST_PARAM,
  SHARE_TOKEN_LENGTH,
} from "./share-token";

// ─────────────────────────────────────────────────────────────────────────────
// 1. 미리보기 봇 판별
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 링크 미리보기 봇의 UA. **카드 한 장을 만들려고 `<head>` 만 읽고 가는 손님**이다.
 *
 * ★ `kakaotalk-scrap` 이 본업이다. 카카오 UA 는 `facebookexternalhit` 도 함께 달고 오므로 둘 다 걸린다.
 * ★ 나머지(트위터 · 슬랙 · 디스코드 · 텔레그램 · 왓츠앱)는 같은 성질의 손님이라 함께 받는다 — 링크가
 *   카톡 밖으로 퍼졌을 때 같은 이유로 카드를 놓치지 않게.
 * ⚠️ 검색 크롤러(Googlebot 등)는 넣지 않는다. 이 화면은 `noindex` 이고, 그쪽은 본문을 읽으러 온다.
 */
const LINK_PREVIEW_BOT_UA =
  /kakaotalk-scrap|facebookexternalhit|twitterbot|slackbot|discordbot|telegrambot|whatsapp/iu;

export function isLinkPreviewBot(userAgent: string | null | undefined): boolean {
  return typeof userAgent === "string" && LINK_PREVIEW_BOT_UA.test(userAgent);
}

/**
 * 미리보기 봇 요청에서 메타데이터 조회를 기다리는 상한.
 *
 * ★ **1.2초**인 근거:
 *   - 카카오의 헤더 대기 상한이 약 4~5초다(머리말). 그 안에 **함수 부팅**(식은 상태 1~2초 추정)과
 *     렌더 · 네트워크가 함께 들어가야 하므로, 조회에 줄 수 있는 몫은 2초를 넘기 어렵다.
 *     1.2 + 부팅 2 + 렌더·왕복 0.3 ≈ 3.5초 — 4초 아래에 여유를 남긴다.
 *   - 데워진 상태의 조회는 0.25~0.35초(`fetchRemainingBosses`, 로컬 실측)라 1.2초는 그 3~4배다.
 *     DB 가 평소보다 느린 정도로는 넘지 않고, 프로세스 첫 호출(2.2초 실측)처럼 **확실히 늦은** 경우만 잘린다.
 * ⚠️ 넘었을 때 잃는 것은 **박수 판정 하나**다 — 제목이 `숙제 끝` 대신 `숙제` 로 나간다. 그림
 *    (`card.png`)은 자기 조회로 박수를 따로 판정하므로 카드의 그림은 그대로 박수다. 카드가 통째로
 *    사라지는 것보다 이쪽이 언제나 낫다.
 */
export const PREVIEW_METADATA_DEADLINE_MS = 1_200;

/**
 * `work` 가 `ms` 안에 끝나면 그 값, 아니면 `undefined`. `work` 를 끊지는 않는다.
 *
 * ⚠️ **`work` 는 거절하지 않는 프라미스여야 한다**(부르는 쪽이 `.catch` 로 접어 넘긴다). 경주에서 진
 *    프라미스가 나중에 거절되면 처리되지 않은 거절로 남는다 — `cache()` 로 묶인 `loadShare` 가 바로
 *    그 경우다(본문이 같은 프라미스를 다시 받지 않는 봇 경로에서는 그 거절을 받아 줄 곳이 없다).
 */
export function settleWithinDeadline<T>(
  work: Promise<T>,
  ms: number,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(undefined);
    }, Math.max(ms, 0));
    void work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. 답장이 "우리 공유 링크 한 줄"인가
// ─────────────────────────────────────────────────────────────────────────────

/** 예열할 두 자리. **토큰이 들어 있으므로 로그에 찍지 않는다.** */
export interface SharePreviewTargets {
  /**
   * 봇이 방에 보낸 착지 화면 주소 **그대로**. 이 주소는 정확히 연다 — 페이지는 `force-dynamic` 이라
   * `no-store` 로 나가 CDN 에 남지 않으므로, 카카오가 열 때도 언제나 새로 그려진다.
   */
  readonly pageUrl: string;
  /**
   * 그 화면의 그림 경로 — **쿼리 없는** `${origin}${경로}/card.png`.
   *   `/s/<토큰>?t=X` → `/s/<토큰>/card.png` · `/s/clap?t=X` → `/s/clap/card.png`
   * ⚠️ 이 주소에 `?t=X` 를 붙여 열지 말 것 — 그건 카카오가 쓸 `og:image` 와 같은 CDN 열쇠다(머리말 2의
   *    ⚠️). 예열은 `previewWarmCardUrl` 이 붙이는 고유 쿼리로만 연다.
   */
  readonly cardUrl: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** 맨 앞의 도배 방지 표지(`INVISIBLE_MARK`)들. 몇 개가 붙었든 걷어 낸다. */
const LEADING_MARKS = new RegExp(`^(?:${INVISIBLE_MARK})+`, "u");

/**
 * 답장이 **우리 공유 링크 한 줄**이면 예열할 두 자리를, 아니면 `null`.
 *
 * ★ 인정하는 모양은 둘뿐이다 — `buildShareUrl`(`/s/<51자 토큰>?t=HHmmss`)과 `buildClapUrl`
 *   (`/s/clap?t=HHmmss`). 둘 다 `share-token.ts` 가 만들고, 여기서 쓰는 상수도 그 파일의 것이다.
 * ★ **origin 이 봇이 쓴 것(`siteOrigin`)과 글자까지 같아야 한다.** 그래서 `!환산`(다른 사이트 주소
 *   한 줄)은 걸리지 않는다. `!웹` 은 `🔗 대시보드` 줄이 앞에 있어 한 줄이 아니라 걸리지 않는다.
 * ★ 맨 앞 표지(U+200B, 0~N개)는 무시한다 — 표지가 붙은 최종 답장에도, 붙기 전 평문에도 쓴다.
 */
export function sharePreviewTargets(
  reply: string,
  siteOrigin: string,
): SharePreviewTargets | null {
  const text = reply.replace(LEADING_MARKS, "");
  const pattern = new RegExp(
    `^${escapeRegExp(siteOrigin)}(/s/(?:[A-Za-z0-9_-]{${String(SHARE_TOKEN_LENGTH)}}|${escapeRegExp(
      PUBLIC_CLAP_PATH.slice("/s/".length),
    )}))\\?${SHARE_BUST_PARAM}=([0-9]{6})$`,
    "u",
  );
  const match = pattern.exec(text);
  if (match === null) return null;
  const [, path] = match;
  return { pageUrl: text, cardUrl: `${siteOrigin}${path}/card.png` };
}

/**
 * 그림 예열 쿼리 이름. **실제 링크가 절대 갖지 않는 이름**이어야 한다 — 링크의 쿼리는 `t` 하나뿐이다
 * (`share-token.ts` `SHARE_BUST_PARAM`). `card.png` 두 라우트는 쿼리를 아예 읽지 않으므로(`t` 도 보지
 * 않는다) 이 값은 그림 내용에 닿지 않고 CDN 열쇠만 가른다.
 */
const PREVIEW_WARM_PARAM = "warm";

/**
 * 그림 예열 주소 — `${cardUrl}?warm=<epoch ms>-<난수 8자>`. **부를 때마다 새 주소**다.
 *
 * ★ 매번 다른 주소라 CDN 에 걸리지 않고 언제나 함수까지 가서 그린다 — 데우는 것이 목적이다.
 * ★ 이 주소의 그림이 CDN 에 5분(공용 박수 `/s/clap/card.png` 는 하루) 남아도 무해하다. 아무도 이 주소를 모른다(로그에도 찍지 않는다).
 * ★ 카카오가 쓰는 `og:image`(`card.png?t=X`)와는 쿼리 이름부터 달라 절대 겹치지 않는다.
 */
export function previewWarmCardUrl(targets: SharePreviewTargets): string {
  return `${targets.cardUrl}?${PREVIEW_WARM_PARAM}=${String(Date.now())}-${randomUUID().slice(0, 8)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. 예열
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 예열 요청의 UA — 카카오 UA 그대로에 우리 표식을 붙였다.
 * ★ 카카오와 **같은 경로**(미리보기 봇 빠른 길 · Next 의 HTML 제한 봇 처리)를 타야 데운 것이 같은
 *   것이다. 표식은 플랫폼 로그에서 우리 예열과 진짜 카카오 요청을 가르는 용도다.
 */
export const PREVIEW_WARM_USER_AGENT =
  "facebookexternalhit/1.1;kakaotalk-scrap/1.0 m_schedule-prewarm";

/**
 * 예열 한 건의 상한. **10초.**
 * ★ 짧게 끊지 않는 이유: 폰트 서브셋 · 아이콘이 모듈 캐시에 들어가려면 그리기가 **끝까지** 돌아야
 *   한다. 배포 직후 식은 `card.png` 가 5.2초였으므로(실측) 그보다 넉넉해야 한다.
 * ★ 라우트의 `maxDuration`(60초) 안쪽이다 — `after()` 는 그 시간까지만 산다
 *   (`api/bot/command/route.ts` `maxDuration` 머리말). 예열은 답장 뒤 갱신과 나란히 돌고, 이 상한
 *   덕에 그 수명을 10초 넘게 붙잡지 않는다.
 */
const PREVIEW_WARM_TIMEOUT_MS = 10_000;

/** 한 주소를 끝까지 받는다. **던지지 않는다** — 로그 한 줄에 실을 요약만 돌려준다. */
async function warmOne(url: string): Promise<string> {
  const startedAt = Date.now();
  try {
    const response = await fetch(url, {
      headers: { "user-agent": PREVIEW_WARM_USER_AGENT },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(PREVIEW_WARM_TIMEOUT_MS),
    });
    // 본문까지 받아야 서버가 그리기를 끝까지 마친다(폰트 · 아이콘이 모듈 캐시에 들어간다).
    await response.arrayBuffer();
    const edge = response.headers.get("x-vercel-cache");
    return `${String(response.status)} ${String(Date.now() - startedAt)}ms${edge === null ? "" : ` ${edge}`}`;
  } catch (error) {
    const name = error instanceof Error ? error.name : "error";
    return `실패(${name}) ${String(Date.now() - startedAt)}ms`;
  }
}

/**
 * 착지 화면(정확한 주소)과 그림(고유 예열 주소)을 **동시에** 연다. 결과는 로그 한 줄뿐이고 **던지지
 * 않는다**.
 *
 * ★ 그림을 카카오 주소로 열지 않는 이유는 머리말 2의 ⚠️ — 답장 뒤에 이어 도는 갱신을 카드가 놓치지
 *   않게 하려는 것이다.
 * ⚠️ 로그에 주소를 싣지 않는다 — 토큰이 곧 자격증명이다(`share-token.ts` 머리말). 상태 · 걸린 시간 ·
 *    CDN 적중 여부만 남긴다(그림은 매번 새 주소라 언제나 `MISS` 여야 한다).
 * ⚠️ 답장을 늦추면 안 되므로 **응답이 나간 뒤**(`after()`)에만 부른다.
 */
export async function warmSharePreview(targets: SharePreviewTargets): Promise<void> {
  const [page, image] = await Promise.all([
    warmOne(targets.pageUrl),
    warmOne(previewWarmCardUrl(targets)),
  ]);
  const failed = !page.startsWith("200 ") || !image.startsWith("200 ");
  const line = `[share/preview-warm] page=${page} card=${image}`;
  if (failed) console.warn(line);
  else console.info(line);
}
