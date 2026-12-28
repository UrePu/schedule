import type { Metadata } from "next";
import { headers } from "next/headers";

import { ShareClap } from "@/features/share/components/share-clap";
import { PUBLIC_CLAP_VIEW } from "@/features/share/server/clap-card-view";
import { publicOriginFrom } from "@/features/share/server/og-assets";
import {
  PUBLIC_CLAP_PATH,
  sanitizeShareBust,
  SHARE_BUST_PARAM,
} from "@/features/share/server/share-token";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * `/s/clap` — **데이터 없는** 박수 카드의 착지 화면
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-12-28): *"!숙제 그냥 다 끝냈다고 하지말고 박수 사진 보내주는거 어떰 ㅋㅋ"*.
 * `!숙제 <닉네임>` 이 **그 캐릭터의 남은 보스 0** 일 때 봇이 이 주소를 보낸다
 * (`commands.ts` `handleRemainingForCharacter`, 주소는 `share-token.ts` `buildClapUrl`).
 *
 * ★ **토큰이 없다 — 아무의 데이터도 싣지 않기 때문이다.** 큰 글자는 상수(`PUBLIC_CLAP_VIEW`)이고,
 *   어느 캐릭터인지도 적지 않는다. 그래서 로그인 없이 열리고(§0.3 마지막 항목), 누가 열어도 같다.
 * ⚠️ **쿼리로 문구를 받지 않는다.** 읽는 쿼리는 `t` 하나뿐이고 그것도 `og:image` 주소의 캐시를
 *    가르는 데만 쓴다(`[token]/page.tsx` 의 `t` 문단과 같은 규약 — `sanitizeShareBust` 가 형식을
 *    본다). 문구를 받기 시작하면 누구나 우리 도메인으로 아무 말이나 적힌 카드를 만든다.
 * ★ **`/s/[token]` 과 부딪히지 않는다.** 같은 깊이의 정적 세그먼트(`clap`)는 동적 세그먼트보다
 *   먼저 잡힌다(App Router 의 경로 우선순위). 토큰은 언제나 51자라 `clap` 이 토큰으로 해석될
 *   일도 없다 — 설령 동적 쪽으로 갔더라도 길이 검사에서 404 였을 것이다.
 * ★ `robots: noindex` — 토큰 화면과 달리 비밀은 없지만, 검색에 걸려 봐야 박수 한 장이다.
 * ★ `force-dynamic` — 내용은 고정이지만 `og:image` 주소에 들어온 `t` 를 흘려보내야 하고
 *   (`[token]/page.tsx` 의 캐시 깨기와 같은 이유), 그 값은 요청마다 다르다.
 */
export const dynamic = "force-dynamic";

interface PageProps {
  readonly searchParams: Promise<
    Record<string, string | readonly string[] | undefined>
  >;
}

export async function generateMetadata({
  searchParams,
}: PageProps): Promise<Metadata> {
  const origin = publicOriginFrom(await headers());
  const bust = sanitizeShareBust((await searchParams)[SHARE_BUST_PARAM]);
  const imageUrl = `${origin}${PUBLIC_CLAP_PATH}/card.png?${SHARE_BUST_PARAM}=${bust}`;
  const view = PUBLIC_CLAP_VIEW;

  return {
    title: view.title,
    description: view.description,
    robots: { index: false, follow: false },
    openGraph: {
      type: "website",
      title: view.ogTitle,
      description: view.description,
      images: [{ url: imageUrl, width: 1200, height: 630, alt: view.title }],
    },
    twitter: {
      card: "summary_large_image",
      description: view.description,
      images: [imageUrl],
    },
  };
}

export default function PublicClapPage() {
  return (
    <ShareClap
      view={PUBLIC_CLAP_VIEW}
      expiryNote={null}
      linkLabel="← M_Schedule 열기"
    />
  );
}
