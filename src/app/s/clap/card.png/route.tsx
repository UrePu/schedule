import { clapCardResponse } from "@/features/share/server/clap-card-image";
import { PUBLIC_CLAP_VIEW } from "@/features/share/server/clap-card-view";
import { publicOriginFrom } from "@/features/share/server/og-assets";

/**
 * `GET /s/clap/card.png` — 데이터 없는 박수 카드 그림(`!숙제 <닉네임>` 의 남은 보스 0).
 *
 * ★ 토큰도 쿼리도 보지 않는다. 그림은 상수 모형(`PUBLIC_CLAP_VIEW`) 하나로 정해진다 — 착지
 *   화면(`../page.tsx`)이 `og:image` 에 붙이는 `?t=` 는 캐시를 가르는 글자일 뿐이다.
 * ★ `/s/[token]/card.png` 보다 먼저 잡힌다(정적 세그먼트 우선 — `../page.tsx` 머리말).
 * ★ 캐시를 토큰 그림(5분)보다 길게 둔다 — 글자가 고정이라 다시 구울 이유가 없다. 공용 캐시는
 *   배포 때 비워지므로 그림을 고친 날에도 낡은 것이 오래 남지 않는다. 브라우저 쪽은 한 시간이다.
 * `force-dynamic` 인 이유: 그림의 박수를 **우리 배포에서** 받아 오므로(`loadClapEmojiDataUri`)
 * 빌드 시점에는 구울 수 없다(그때는 받아 올 서버가 없다).
 */
export const dynamic = "force-dynamic";

const PUBLIC_CLAP_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400";

export async function GET(request: Request): Promise<Response> {
  return clapCardResponse(
    PUBLIC_CLAP_VIEW,
    publicOriginFrom(request.headers, request.url),
    PUBLIC_CLAP_CACHE_CONTROL,
  );
}
