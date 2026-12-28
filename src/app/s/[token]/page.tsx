import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";

import { PAGE_SHELL_CLASS } from "@/components/layout";
import { EmptyState, ErrorState } from "@/components/ui";
import {
  fetchClapTally,
  fetchMyRuns,
  fetchRemainingBosses,
  type MyRun,
  type RemainingSummary,
} from "@/features/bot/server/bot-repo";
import { ShareCharacterList } from "@/features/share/components/share-character-list";
import { ShareClap } from "@/features/share/components/share-clap";
import { ShareScheduleList } from "@/features/share/components/share-schedule-list";
import {
  homeworkClapView,
  scheduleClapView,
  type ClapCardView,
} from "@/features/share/server/clap-card-view";
import { buildHomeworkCardViewFromRemaining } from "@/features/share/server/homework-card-view";
import { publicOriginFrom } from "@/features/share/server/og-assets";
import {
  isLinkPreviewBot,
  PREVIEW_METADATA_DEADLINE_MS,
  settleWithinDeadline,
} from "@/features/share/server/preview-bot";
import {
  buildScheduleCardView,
  schedulePeriodNote,
  scheduleTitle,
} from "@/features/share/server/schedule-card-view";
import {
  sanitizeShareBust,
  SHARE_BUST_PARAM,
  verifyShareToken,
  type HomeworkShareClaim,
  type ScheduleShareClaim,
  type ShareClaim,
} from "@/features/share/server/share-token";
import { getAdminDb } from "@/lib/supabase/admin-db";
import { formatKstShort } from "@/components/domain/kst-format";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * `/s/<토큰>` — `!숙제` 와 `!일정` 이 방에 던지는 **착지 화면**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * ★ **화면이 둘이다**(2026-12-28, 발주 지시 *"!일정도 !숙제 처럼 카드형식으로 공유하게
 *   바꿔줘"*). 토큰의 scope 바이트가 가른다(`share-token.ts` 머리말 표) — `claim.kind` 가
 *   `"homework"` 면 아래 머리말이 설명하는 숙제 화면, `"schedule"` 이면 `ScheduleSharePage`
 *   (이 파일 아래)다. 두 갈래는 **한 함수에서 `kind` 로 먼저 갈라** 일정 토큰이 숙제 조회로
 *   새는 일을 컴파일이 막는다(`claim.scope` 는 숙제 갈래에만 있다).
 *   일정 화면의 규칙은 숙제 화면과 같다 — 그림은 미리보기, 이 화면은 **전부**
 *   (`share-schedule-list.tsx`), 위조·만료는 `notFound()`, 세션은 읽지 않는다, 넥슨 출처
 *   표기는 **여기 남긴다**(아래 ⚠️⚠️ — 일정 그림도 2026-12-28 에 표기를 뺐다: *"출처는
 *   필요없어 어차피 내 웹에서 보는건데"*).
 * ★ **남은 것이 0 이면 박수 화면이다**(2026-12-28, 발주 *"!숙제 그냥 다 끝냈다고 하지말고 박수
 *   사진 보내주는거 어떰 ㅋㅋ"*). 숙제(주간 · 월간)는 남은 보스 0, 일정은 `allCleared` 일 때
 *   목록 대신 `ShareClap` 을 그리고, og 제목도 `숙제 끝` · `검마 끝` · `일정 끝` 이 된다. 판정은
 *   그림(`card.png`)과 같은 조회 · 같은 조건이라 카드와 화면이 다른 말을 하지 않는다.
 *   그래서 메타데이터가 **처음으로 조회를 한다** — 본문과 같은 요청에서 두 번 돌지 않게
 *   `loadShare`(React `cache`)로 묶었다.
 *
 * 두 손님을 받는다.
 * 1. **카톡 크롤러** — `generateMetadata` 가 심은 `og:image`(= `./card.png?t=…`)만 읽고 간다.
 *    세션이 없으므로 이 경로는 로그인 없이 열려야 한다(§0.3 마지막 항목과 같은 요구).
 *    ★ **2026-12-28 부터 이 손님은 빠른 길을 탄다** — 본문은 DB 를 기다리지 않는 최소 HTML
 *      (`PreviewBotSharePage`)이고, 메타데이터의 조회는 1.2초 상한과 경주한다. 조회가 늦던 몇 초 때문에
 *      카카오가 헤더를 기다리다 포기해 카드가 통째로 사라졌다(`features/share/server/preview-bot.ts`).
 * 2. **그림을 눌러 들어온 사람** — 미리보기만 있고 눌렀더니 깨지는 화면이면 안 된다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ★ **역할이 갈린다 — 그림은 미리보기, 이 화면은 전부** (발주 지시 2026-10-08)
 * ─────────────────────────────────────────────────────────────────────────────
 * *"사진으로는 4개 짤려서 보이게 하고… 웹 안에 직접 들어가면 더크게 다 보여줘야지.
 * 생략된 캐릭터들까지 여기는 외 어쩌고 하지말고 그냥 다 보여줘 글씨필요없고 이미지 크게해서"*
 *
 * 그래서 이 화면은 **아무것도 접지 않는다**:
 *   - 캐릭터 **전부**(그림은 `IMAGE_CHARACTER_ROWS` 4명에서 접는다)
 *   - 캐릭터마다 남은 보스 **전부**(그림은 `IMAGE_ICONS_PER_ROW` 4개 + `+N`)
 *   - **`외 N명` 같은 생략 안내는 쓰지 않는다** — 생략하는 것이 없으니 할 말도 없다.
 *     (안내 문구는 "접었다"는 사실의 보상이다. 접지 않으면 그 문구는 거짓이 된다.)
 *   - 보스 **이름 글자를 늘어놓지 않는다.** 전에는 아이콘 옆에 `하카` 같은 줄임말을
 *     붙였는데, 캐릭터당 12~13개가 되자 **글자가 아이콘을 밀어내** 한 줄에 서너 개밖에
 *     못 섰다. 이름은 **얼굴에 올리면 뜨는 말풍선**과 버튼의 접근명으로 내려가고, 보이는
 *     것은 얼굴이다.
 *
 * ★ **캐릭터 목록만 클라이언트 조각이다**(`features/share/components/share-character-list`).
 *   말풍선의 충돌 회피는 `getBoundingClientRect` 로 재야 하고 CSS 는 그 일을 못 한다 —
 *   근거와 계산은 그 파일 머리말에 있다. 여기(페이지)는 **서버 컴포넌트로 남는다**:
 *   토큰 검증 · 조회 · 메타데이터가 전부 서버 일이고, 내려보내는 것은 포맷이 끝난
 *   문자열 묶음뿐이다.
 *   ⚠️ §2.4 Rule 1(*"서버가 DB 행을 props 로 넘기지 말 것"*)에 **걸리지 않는 자리**다.
 *      그 규칙이 막는 사고는 "`invalidateQueries` 가 prop 을 못 건드려 화면이 낡는다"인데,
 *      이 화면에는 쓰기도 쿼리 캐시도 없다. 내용은 토큰 하나가 정하고 요청마다 새로 온다.
 * ⚠️ 세로로 길어지는 것은 **받아들인 비용**이다. 여기는 스크롤하는 화면이고, 접지 않는 것이
 *    이 화면의 존재 이유다. 길이를 줄이려고 다시 접기 시작하면 그림과 같은 화면이 된다.
 *
 * ★ **데이터는 그림과 같은 모집단이다** — `fetchRemainingBosses`(자르지 않은 전부)를
 *   `buildHomeworkCardViewFromRemaining` 으로 묶는다. 조회는 **한 번**이고 새로 만들지
 *   않는다. 평문용 `buildHomeworkCard` 를 쓰면 금액 문턱과 상위 15건으로 잘린 목록이
 *   들어오는데, 그게 2026-10-08 에 그림에서 터진 결함이다(그 함수 머리말).
 *
 * ⚠️ **토큰 검증 외에는 아무것도 흘리지 않는다.** 위조·만료는 둘 다 `notFound()` 이고
 *    (구분해 알려 주면 토큰을 훑을 수 있다), 담기는 정보는 `fetchRemainingBosses` 가
 *    토큰 주인의 추적 캐릭터에 대해 돌려주는 "남은 보스"뿐이다. 세션은 읽지 않는다 —
 *    읽으면 "내 계정으로 보는 화면"이 되어 로그인 여부에 따라 내용이 달라지고, 그건
 *    공유 링크가 아니다.
 *
 * ⚠️⚠️ **넥슨 출처 표기(`Data based on NEXON Open API`)는 이 화면에만 남아 있다.**
 *    2026-10-07 발주 지시로 카드 그림에서 지웠기 때문에(`card.png/route.tsx` 머리말
 *    *"없앤 것 1"*), §1.1 의 의무가 **여기 한 곳**에 걸려 있다. 아래 `<footer>` 의 그 줄을
 *    지우면 의무가 통째로 사라진다 — **지우지 말 것.**
 *    일정 화면(`ScheduleSharePage`)의 `<footer>` 에도 같은 줄이 있다. 일정 그림도 표기를
 *    싣지 않으므로(2026-12-28) 그쪽 줄도 같은 이유로 **지우지 말 것.**
 *
 * `force-dynamic` 인 이유: 토큰마다 내용이 다르고 만료가 시각에 달려 있다. 정적으로
 * 구워지면 빌드 시점의 숫자가 영원히 박힌다.
 * `robots: noindex` 인 이유: **주소 자체가 비밀**이다. 색인되면 검색으로 새어 나간다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ★ ═══ **쿼리 `t` 는 읽는다 — 다만 캐시를 가르는 데만** (2026-10-07)
 * ─────────────────────────────────────────────────────────────────────────────
 * 번복이다. 이 자리에는 *"쿼리스트링은 읽지 않는다"* 가 적혀 있었고, 근거는 "자격증명은
 * 토큰에만 있으니 쿼리를 읽기 시작하면 사용자가 고칠 수 있는 입력이 권한 경로에 끼어든다"
 * 였다. 그 근거는 **여전히 옳고 여전히 지킨다** — 아래에서 `t` 는 권한에도, 내용에도,
 * 만료에도 닿지 않는다. 바뀐 것은 **읽지 않아서 생긴 버그**가 드러났다는 사실이다.
 *
 * 발주 보고: *"이미지 캐싱때문에 갱신이 안되는듯함"*. 봇이 보내는 **페이지** 주소에는
 * `?t=HHmmss` 가 붙지만(`share/server/share-token.ts` `buildShareUrl`), 이 화면이 내려주던
 * **`og:image` 는 쿼리 없는 고정 주소**(`.../card.png`)였다. 카톡과 브라우저는 **그림을 그
 * 주소로** 캐시하므로, 페이지 주소가 매번 달라도 **그림은 옛것**이 나왔다. 페이지만 새로
 * 긁히고 그림은 그대로였던 것이다.
 * → 그래서 들어온 `t` 를 `og:image`/`twitter:image` 주소로 **흘려보낸다.** 한 번 보낼
 *   때마다 그림 주소가 새로 생겨 캐시를 비껴간다.
 *
 * ⚠️ `t` 는 **신뢰할 수 없는 입력**이므로 그대로 잇지 않는다. `sanitizeShareBust` 가
 *    형식(`HHmmss`)을 보고, 아니면 지금 시각으로 갈아 끼운다 — 근거는 그 함수 머리말.
 * ⚠️ `card.png` 는 여전히 `t` 를 **보지 않는다.** 그림의 내용은 토큰 하나가 정한다.
 *    쿼리는 캐시를 가르는 용도뿐이고, 그 성질을 깨면 쿼리가 그림 내용을 흔드는 입력이 된다.
 * ⚠️ **이미 나간 메시지는 못 고친다.** 카카오가 옛 주소(`?t=` 없던 `card.png`)로 캐시해 둔
 *    카드는 그대로 남고, 우리 쪽에서 무효화할 방법이 없다. 그 방에서 `!숙제` 를 **다시
 *    치면** 새 `t` 가 붙은 새 그림 주소가 나간다. "왜 옛 카드가 아직 보이지"가 다시
 *    나오면 이 문단이 답이다 — 같은 조사를 반복하지 말 것.
 */
export const dynamic = "force-dynamic";

/** 토큰을 풀고 그 링크가 담은 것을 한 번 읽은 결과. */
type LoadedShare =
  | {
      readonly kind: "homework";
      readonly claim: HomeworkShareClaim;
      readonly now: Date;
      readonly remaining: RemainingSummary;
    }
  | {
      readonly kind: "schedule";
      readonly claim: ScheduleShareClaim;
      readonly now: Date;
      /** 조회 실패면 `null` — 화면은 오류 상태를 그린다(빈 목록으로 접지 않는다). */
      readonly runs: readonly MyRun[] | null;
    };

/**
 * 토큰 검증 + 조회 **한 번**. `generateMetadata` 와 본문이 같은 요청에서 함께 부른다.
 *
 * ★ React `cache` 로 묶는다 — 박수 판정 때문에 메타데이터가 조회를 하게 되면서(머리말 ★),
 *   묶지 않으면 같은 질의가 한 요청에 두 번 돈다. `fetch` 가 아니라 Supabase 클라이언트라 Next 의
 *   자동 메모이제이션이 닿지 않는다(Next 16 `generate-metadata.md` *"React cache can be used if
 *   fetch is unavailable"*). 열쇠는 토큰 문자열 하나다 — 객체를 넘기면 참조가 달라 적중하지 않는다.
 * ★ `now` 도 여기서 한 번 정해 함께 돌려준다. 메타데이터와 본문이 서로 다른 순간으로 만료·임박을
 *   판정하면 둘이 다른 말을 할 수 있다.
 * ⚠️ 숙제 조회의 실패는 **던진다**(예전 본문과 같다 — 오류 경계로 간다). 일정 조회는 예전처럼
 *    `null` 로 접어 화면 안에 오류 상태를 그린다.
 */
const loadShare = cache(async (token: string): Promise<LoadedShare | null> => {
  const now = new Date();
  const claim = verifyShareToken(token, now);
  if (claim === null) return null;

  if (claim.kind === "schedule") {
    const runs = await fetchMyRuns(getAdminDb(), claim.userId, claim.range, {
      throwOnError: true,
    }).catch((error: unknown) => {
      console.error(
        "[s/page] 일정 조회 실패:",
        error instanceof Error ? `${error.name}: ${error.message}` : error,
      );
      return null;
    });
    return { kind: "schedule", claim, now, runs };
  }

  /*
    자르지 않은 **전부**를 받는다(아래 ★ 역할 분담). 그림(`card.png`)이 부르는 것과 **같은
    함수 · 같은 인자**라 두 화면이 다른 숫자를 말할 수 없다.
  */
  const remaining = await fetchRemainingBosses(getAdminDb(), claim.userId, {
    scope: claim.scope,
  });
  return { kind: "homework", claim, now, remaining };
});

/** 박수 화면이면 그 모형, 아니면 `null`. 수익 칸은 본문에서만 읽는다(메타데이터는 숫자를 안 쓴다). */
function clapOf(
  loaded: LoadedShare,
  tally: Parameters<typeof homeworkClapView>[1],
): ClapCardView | null {
  if (loaded.kind === "homework") {
    return loaded.remaining.items.length === 0
      ? homeworkClapView(loaded.claim.scope, tally)
      : null;
  }
  if (loaded.runs === null) return null;
  const view = buildScheduleCardView(loaded.runs, loaded.claim.range, loaded.now);
  return view.allCleared ? scheduleClapView(view) : null;
}

/**
 * 박수가 아닐 때의 제목 — 숙제는 `남은 주간 보스` · `남은 월간 보스`, 일정은 `scheduleTitle`
 * (보는 시각 기준). 토큰만으로 정해지므로 DB 를 기다리지 않는 미리보기 봇 본문도 같은 글자를 쓴다.
 */
function shareTitleOf(claim: ShareClaim, now: Date): string {
  if (claim.kind === "schedule") return scheduleTitle(claim.range, now);
  return claim.scope === "monthly" ? "남은 월간 보스" : "남은 주간 보스";
}

/** 바닥의 만료 한 줄. 범위마다 닫히는 순간의 이름이 다르다(`share-token.ts` 머리말 표). */
function expiryNoteOf(claim: ShareClaim): string {
  const reason =
    claim.kind === "homework"
      ? claim.scope === "monthly"
        ? "월간 초기화"
        : "주간 초기화"
      : claim.range.kind === "day"
        ? "그날이 끝날 때"
        : "주간 초기화";
  return `이 링크는 ${formatKstShort(claim.expiresAt)} (${reason})에 만료됩니다.`;
}

interface PageProps {
  readonly params: Promise<{ readonly token: string }>;
  /**
   * ★ `searchParams` 는 **page 세그먼트에서만** 주어진다(Next 16
   * `docs/01-app/03-api-reference/04-functions/generate-metadata.md`). 그래서 이 값을
   * 읽는 자리가 이 화면일 수밖에 없다 — `card.png` 는 Route Handler 라 `params` 만 받고,
   * 레이아웃에는 애초에 오지 않는다.
   */
  readonly searchParams: Promise<
    Record<string, string | readonly string[] | undefined>
  >;
}

export async function generateMetadata({
  params,
  searchParams,
}: PageProps): Promise<Metadata> {
  const { token } = await params;
  /*
    ⚠️ 조회가 실패해도 **메타데이터는 죽지 않는다** — 박수 판정 없이 예전 카드(`숙제` · `일정`)로
       떨어진다. 실패는 본문이 같은 `loadShare` 를 다시 받아 그린다(숙제는 오류 경계, 일정은 오류 상태).
  */
  const loading = loadShare(token).catch(() => undefined);
  /*
    ★ **미리보기 봇이면 조회를 상한과 경주시킨다**(2026-12-28 — `features/share/server/preview-bot.ts`
      머리말). 봇에게는 이 함수가 끝나야 `<head>` 가 나가는데, 조회가 늦으면 카카오가 헤더를 기다리다
      포기해 카드가 **통째로** 사라졌다. 상한을 넘기면 "조회 실패"와 같은 갈래(`undefined`)로 떨어진다 —
      박수 판정 없는 일반 카드다. 그림은 자기 조회로 박수를 따로 그리므로 카드의 그림은 그대로다.
    ★ 진 쪽 조회는 끊지 않는다(끊을 수단도 없다). 위 `.catch` 로 이미 접혀 있어, 늦게 실패해도 처리되지
      않은 거절로 남지 않는다 — 봇 경로의 본문은 이 프라미스를 다시 받지 않으므로 그 `.catch` 가 유일한
      받는 곳이다.
    ★ 사람(브라우저)은 예전 그대로 끝까지 기다린다.
  */
  const loaded = isLinkPreviewBot((await headers()).get("user-agent"))
    ? await settleWithinDeadline(loading, PREVIEW_METADATA_DEADLINE_MS)
    : await loading;
  const now = loaded?.now ?? new Date();
  const claim =
    loaded === undefined ? verifyShareToken(token, now) : (loaded?.claim ?? null);

  /*
    토큰이 죽었으면 **미리보기를 만들지 않는다.** 이미지 주소를 심어 두면 크롤러가
    404 를 받으러 한 번 더 오고, 방에는 깨진 카드가 뜬다. 아무 카드도 없는 편이 낫다.
    제목이 `숙제 공유` 였다가 `공유 링크` 가 된 이유: 2026-12-28 부터 이 주소가 `!일정` 도
    받는데, 죽은 토큰은 어느 쪽이었는지 알려 주지 않는다(위조·만료를 구분하지 않는 것과 같은 이유).
  */
  if (claim === null) {
    return {
      title: "공유 링크",
      description: null,
      robots: { index: false, follow: false },
    };
  }

  /*
    `metadataBase` 를 두지 않는 이유는 `og-assets.publicOriginFrom` 머리말과 같다 —
    배포 주소를 환경변수에 적으면 조용히 낡는다. 요청 헤더가 늘 맞는 답을 갖고 있다.
  */
  const origin = publicOriginFrom(await headers());
  /*
    그림 주소에 `t` 를 얹는다 — 위 ⚠️ 문단의 캐시 깨기. 없거나 모양이 아니면
    `sanitizeShareBust` 가 지금 시각을 넣으므로, **쿼리 없는 주소는 나가지 않는다.**
  */
  const bust = sanitizeShareBust((await searchParams)[SHARE_BUST_PARAM]);
  const imageUrl = `${origin}/s/${token}/card.png?${SHARE_BUST_PARAM}=${bust}`;

  /*
    ★ **박수 카드면 og 제목이 `숙제 끝` · `검마 끝` · `일정 끝` 이다**(2026-12-28). 친 명령의 낱말 +
      `끝` — 아래 `숙제` · `일정` 제목과 같은 규칙이다. 설명은 그림이 말하지 않는 것(`남은 주간
      보스 없음`)만 적고, 수익 숫자는 되풀이하지 않는다(아래 ⚠️). 그래서 요약 없이 판정만 한다.
  */
  const clap = loaded === undefined || loaded === null ? null : clapOf(loaded, null);
  if (clap !== null) {
    return {
      title: clap.title,
      description: clap.description,
      robots: { index: false, follow: false },
      openGraph: {
        type: "website",
        title: clap.ogTitle,
        description: clap.description,
        images: [{ url: imageUrl, width: 1200, height: 630, alt: clap.title }],
      },
      twitter: {
        card: "summary_large_image",
        description: clap.description,
        images: [imageUrl],
      },
    };
  }

  /*
    ───────────────────────────────────────────────────────────────────────────
    ★ ═══ **설명을 되살린다 — 그림이 더는 제목을 말하지 않는다** (발주 지시 2026-10-07)
    ───────────────────────────────────────────────────────────────────────────
    번복 경위를 한 줄로 남긴다. 같은 날 오전 *"설명없애서 바로보기에서 딱 이미지처럼
    나오게 해"* 로 한 번 걷어냈고, 같은 날 *"숙제 밑에 남은 숙제 같은 설명 도 있긴해야
    되네"* 로 **되살렸다.** 말이 바뀐 것이 아니라 **그림이 바뀌었다** — 같은 날 카드
    그림에서 `남은 주간 보스` 제목줄을 걷어냈으므로(`card.png/route.tsx` 의 잘림 머리말),
    처음 설명을 없앤 근거("그림이 이미 머리에 더 크게 적고 있다")가 그대로 사라졌다.
    지금은 그 낱말을 말하는 자리가 og 설명밖에 없다.

    ⚠️ **숫자는 되풀이하지 않는다.** 건수·금액은 그림이 가장 큰 글씨로 말한다. 설명이
       같은 숫자를 작은 회색 글씨로 한 번 더 쌓으면 그림이 그만큼 밀리고, 그게 애초에
       설명을 없애게 만든 바로 그 모양이다. 설명은 **그림이 말하지 않는 것**만 말한다.
    ⚠️ **두 자리에 같은 문자열을 명시한다.** 한쪽을 비우면 루트 레이아웃(`app/layout.tsx`)의
       앱 소개문이 상속되고, Next 는 `openGraph.description` 이 비어 있으면 그 값으로
       **채워 넣는다**(`next/dist/lib/metadata/resolve-metadata.js` 의
       `inheritFromMetadata`). 즉 비우는 것은 "설명 없음"이 아니라 "긴 앱 소개문"이다.
    ★ **`og:title` 은 `숙제` 그대로 둔다**(2026-10-07). 제목까지 없애 보자는 이야기가 한때
      있었지만, og 제목이 없으면 미리보기 자체를 포기하는 크롤러가 있어 **설명을 없애려다
      카드를 없애는** 결과가 된다. 발주자도 설명과 함께 있는 편이 낫다고 정리했다.
      사람이 방에서 친 명령(`!숙제`)과 같은 말이기도 하다.
    ★ **브라우저 탭 제목(`title`)은 줄이지 않는다.** 그쪽 독자는 크롤러가 아니라 **링크를
      눌러 들어온 사람**이고, 탭에 `숙제` 한 글자만 뜨면 어느 화면인지 알 수 없다. 두
      독자에게 서로 다른 문자열을 주는 것이 맞다 — 카드는 `숙제`, 탭은
      `남은 주간 보스 | M_Schedule`(루트 템플릿). 페이지 **본문은 한 줄도 건드리지 않았다.**
    ★ `alt` 는 남긴다. 그림을 못 읽는 독자에게 유일한 설명이고, 카드에는 렌더되지 않는다.
  */
  /*
    ★ **일정 링크** — 숙제와 같은 방식이다(og 제목은 친 명령의 낱말 `일정`, 설명은 그림이 말하지
      않는 것, 탭 제목은 들어온 사람이 읽을 이름). 숫자는 되풀이하지 않는다(위 ⚠️). 범위 라벨은
      **보는 시각 기준**이다(`scheduleTitle` — 어제 받은 `내일` 링크는 오늘 `오늘 일정`).
  */
  if (claim.kind === "schedule") {
    const title = shareTitleOf(claim, now);
    const description = `${title} · 캐릭터별 보스`;
    return {
      title,
      description,
      robots: { index: false, follow: false },
      openGraph: {
        type: "website",
        title: "일정",
        description,
        images: [{ url: imageUrl, width: 1200, height: 630, alt: title }],
      },
      twitter: {
        card: "summary_large_image",
        description,
        images: [imageUrl],
      },
    };
  }

  const scopeTitle = shareTitleOf(claim, now);
  /*
    ★ 월간 링크의 og 제목은 `검마` 다 — 친 명령의 낱말이라는 규칙(아래 ★) 그대로다. 월간 링크는
      남은 것이 0 일 때만 발급되므로(박수) 이 갈래는 그 뒤에 계획이 새로 붙은 드문 경우뿐이다.
  */
  const ogTitle = claim.scope === "monthly" ? "검마" : "숙제";
  /** 그림이 말하지 않는 것 하나 — **무엇이 남은 숫자인지**. 금액·건수는 적지 않는다. */
  const description = `${scopeTitle} · 캐릭터별 결정석`;

  return {
    title: scopeTitle,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      type: "website",
      title: ogTitle,
      description,
      images: [{ url: imageUrl, width: 1200, height: 630, alt: scopeTitle }],
    },
    twitter: {
      card: "summary_large_image",
      description,
      images: [imageUrl],
    },
  };
}

export default async function SharePage({ params }: PageProps) {
  const { token } = await params;

  /*
    ★ **미리보기 봇에게는 DB 를 기다리지 않는 최소 본문**(2026-12-28 — `preview-bot.ts` 머리말).
      봇이 읽는 것은 `<head>` 의 og 태그뿐인데, 본문이 조회를 기다리면 그만큼 첫 바이트가 늦어 카카오가
      헤더를 기다리다 포기했다. 토큰 검증은 그대로 한다(HMAC 한 번 — DB 없음) — 죽은 토큰은 지금처럼 404 다.
    ⚠️ 사람(브라우저)은 아래 예전 경로를 그대로 탄다. 이 갈래는 UA 가 미리보기 봇일 때만이다.
  */
  if (isLinkPreviewBot((await headers()).get("user-agent"))) {
    const now = new Date();
    const claim = verifyShareToken(token, now);
    if (claim === null) notFound();
    return <PreviewBotSharePage claim={claim} now={now} />;
  }

  const loaded = await loadShare(token);
  if (loaded === null) notFound();
  if (loaded.kind === "schedule") {
    return <ScheduleSharePage claim={loaded.claim} now={loaded.now} runs={loaded.runs} />;
  }

  const { claim, now, remaining } = loaded;

  /*
    ★ 남은 보스 0 → **박수 화면**(머리말 ★). 요약 줄의 숫자는 그림과 같은 조회(`fetchClapTally` —
      `!결정석` 과 같은 조회 · 같은 매핑 — ⚠️ 월간 한 갈래만 예외, `fetchClapTally` 머리말)에서
      오고, 실패하면 요약 없이 박수만 그린다.
    ★ 전체 요약(`fetchCrystalSummary`)을 부르지 않는다(2026-12-28) — 박수는 그 한 칸만 쓴다
      (`fetchClapTally` 머리말).
  */
  if (remaining.items.length === 0) {
    const tally = await fetchClapTally(claim.userId, claim.scope, now).catch(
      (error: unknown) => {
        console.error(
          "[s/page] 박수 화면 수익 조회 실패:",
          error instanceof Error ? `${error.name}: ${error.message}` : error,
        );
        return null;
      },
    );
    return (
      <ShareClap
        view={homeworkClapView(claim.scope, tally)}
        expiryNote={expiryNoteOf(claim)}
        linkLabel="← M_Schedule 열기"
      />
    );
  }

  const view = buildHomeworkCardViewFromRemaining(remaining, claim.scope, now);

  return (
    <main className={PAGE_SHELL_CLASS}>
      <header className="flex flex-col gap-1">
        <p className="text-overline uppercase text-primary">공유 링크</p>
        <h1 className="font-headline text-subhead text-ink">{view.title}</h1>
        <p className="text-body-sm text-ink-muted">{view.resetNote}</p>
      </header>

      <section className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5">
        <p className="font-headline text-display text-primary">{view.summary}</p>
        {/*
          ★ **꼬리말(`view.notes`)을 그리던 자리다 — 지웠다**(2026-10-08).
            그 문구들(`…외 N건` · `2억 이하 결정석 N건`)은 **평문의 자르기를 설명하는 말**인데
            이 화면은 아무것도 자르지 않으므로 할 말이 없다. 실제로도 이 경로의 `notes` 는
            늘 빈 배열이다(`buildHomeworkCardViewFromRemaining`) — 조건문만 남겨 두면
            "언젠가 뭔가 뜬다"는 착각을 남기는 죽은 분기가 된다.
        */}
      </section>

      {/*
        ★ 빈 상태(`남은 보스가 없습니다.`)를 그리던 자리다 — 2026-12-28 에 지웠다. 남은 것이 0 이면
          위에서 박수 화면으로 갔으므로 여기 오는 목록은 언제나 한 줄 이상이다. 금액 문턱 아래만
          남은 경우도 이 화면은 문턱을 쓰지 않으므로 그 보스들이 그대로 그려진다.
      */}
      <ShareCharacterList rows={view.rows} />

      <footer className="flex flex-col gap-2 border-t border-border pt-6">
        <p className="text-body-sm text-ink-muted">{expiryNoteOf(claim)}</p>
        <p className="text-body-sm text-ink-muted">
          Data based on NEXON Open API
        </p>
        <Link
          href="/"
          className="text-body-sm text-primary underline-offset-2 hover:underline"
        >
          ← M_Schedule 열기
        </Link>
      </footer>
    </main>
  );
}

/**
 * **링크 미리보기 봇**에게만 주는 본문(2026-12-28 — `features/share/server/preview-bot.ts` 머리말).
 *
 * ★ DB 를 **전혀** 기다리지 않는다 — 토큰만으로 정해지는 제목 한 줄, 앱 열기 링크, 넥슨 출처 표기뿐이다.
 *   봇은 `<head>` 의 og 태그만 읽고 가므로 본문이 짧다고 잃는 것이 없고, 본문이 조회를 기다리던 몇
 *   초가 그대로 카카오의 헤더 대기를 넘겼다.
 * ★ 넥슨 출처 표기(§1.1)는 여기에도 둔다 — 이 응답도 우리 화면이고, 같은 줄이 사람 화면에 있다.
 * ⚠️ 사람은 이 본문을 보지 않는다(UA 가 미리보기 봇일 때만). 화면을 고칠 때 여기를 기준으로 삼지 말 것.
 */
function PreviewBotSharePage({
  claim,
  now,
}: {
  readonly claim: ShareClaim;
  readonly now: Date;
}) {
  return (
    <main className={PAGE_SHELL_CLASS}>
      <h1 className="font-headline text-subhead text-ink">{shareTitleOf(claim, now)}</h1>
      <footer className="flex flex-col gap-2 border-t border-border pt-6">
        <p className="text-body-sm text-ink-muted">Data based on NEXON Open API</p>
        <Link
          href="/"
          className="text-body-sm text-primary underline-offset-2 hover:underline"
        >
          ← M_Schedule 열기
        </Link>
      </footer>
    </main>
  );
}

/**
 * `!일정` 링크의 착지 화면 — 남은 일정 **전부**, 클리어 요약, 이미 깬 캐릭터 경고.
 *
 * ★ 다 돌았으면(`allCleared`) 박수 화면이다(`ShareClap`, 2026-12-28) — 그림과 같은 조건이다.
 * ★ 데이터는 그림(`card.png`)과 **같은 함수 · 같은 인자**다: `fetchMyRuns(…, claim.range)` →
 *   `buildScheduleCardView`. 무엇이 "남은 일정"인지는 그 안의 `partitionMyRuns` 하나가 정하므로
 *   봇 · 그림 · 이 화면이 다른 숫자를 말할 수 없다. 범위는 **토큰이 실은 절대 범위**이고 쿼리
 *   (`t`)는 내용에 닿지 않는다.
 * ★ 세 상태(§0.3):
 *   - 로딩 — 서버 렌더라 화면이 반쯤 그려진 순간이 없다(숙제 화면과 같다). `loading.tsx` 를 두면
 *     og 태그가 스트리밍 뒤로 밀려 크롤러가 놓칠 수 있어 두지 않았다.
 *   - 빈 상태 — 남은 일정이 없을 때. **오류가 아니다** — "다 돌았다"와 "잡힌 게 없다"를 다른
 *     문구로 말한다(`emptyMessage` · `emptyDetail`, 봇 평문과 같은 글자).
 *   - 오류 — 조회 실패. 빈 목록으로 접으면 "잡힌 일정이 없어요"를 자신 있게 말하게 되므로
 *     `throwOnError` 로 받아 따로 그린다. 다시 시도 버튼은 없다(서버 컴포넌트) — 새로고침이 그 일이다.
 *   - 위조·만료는 위 `SharePage` 가 이미 `notFound()` 로 끝냈다.
 */
function ScheduleSharePage({
  claim,
  now,
  runs,
}: {
  readonly claim: ScheduleShareClaim;
  readonly now: Date;
  /** `loadShare` 가 읽은 것. 조회 실패면 `null`. */
  readonly runs: readonly MyRun[] | null;
}) {
  const title = scheduleTitle(claim.range, now);
  const view = runs === null ? null : buildScheduleCardView(runs, claim.range, now);

  if (view?.allCleared === true) {
    return (
      <ShareClap
        view={scheduleClapView(view)}
        expiryNote={expiryNoteOf(claim)}
        linkLabel="← 웹 일정표 열기"
      />
    );
  }

  return (
    <main className={PAGE_SHELL_CLASS}>
      <header className="flex flex-col gap-1">
        <p className="text-overline uppercase text-primary">공유 링크</p>
        <h1 className="font-headline text-subhead text-ink">{title}</h1>
        {/* 범위에서만 나오는 값이라 조회가 실패해도 선다 — 어느 기간의 링크였는지는 말해 준다. */}
        <p className="text-body-sm text-ink-muted tabular-nums">
          {schedulePeriodNote(claim.range)}
        </p>
      </header>

      {view === null ? (
        <ErrorState
          title="일정을 불러오지 못했습니다"
          description="잠시 뒤 이 화면을 새로고침해 주세요."
        />
      ) : (
        <>
          {/*
            요약 상자는 **말할 것이 있을 때만** 선다. 잡힌 일정이 아예 없으면 둘 다 비어 빈 테두리만
            남는다 — 그 경우의 말은 아래 빈 상태가 한다.
          */}
          {view.groups.length === 0 && view.clearedSummary === null ? null : (
            <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-5">
              {view.groups.length > 0 ? (
                <p className="font-headline text-headline text-primary tabular-nums">
                  {view.headCountLabel} · {view.headBossLabel}
                </p>
              ) : null}
              {view.clearedSummary === null ? null : (
                <p className="text-body-sm text-ink-muted tabular-nums">{view.clearedSummary}</p>
              )}
            </section>
          )}

          {view.warning === null ? null : (
            /*
              §4: 주황은 **면과 아이콘**만 진다. 문장은 ink — 주황 본문은 어느 테마에서도 AA 가
              안 나온다. 왼쪽 굵은 보더가 경고의 색 신호다(그림의 경고 띠와 같은 모양).
            */
            <div
              role="note"
              className="flex flex-col gap-1 rounded-lg border border-chip-soon-border border-l-4 border-l-tertiary bg-chip-soon-bg p-4"
            >
              <p className="text-body font-semibold text-ink tabular-nums">⚠️ {view.warning}</p>
              {view.warningHint === null ? null : (
                <p className="text-body-sm text-ink">{view.warningHint}</p>
              )}
            </div>
          )}

          {view.groups.length === 0 ? (
            <EmptyState
              title={view.emptyMessage ?? "남은 일정이 없습니다."}
              description={view.emptyDetail ?? undefined}
            />
          ) : (
            <ShareScheduleList groups={view.groups} soonLabel={view.soonLabel} />
          )}
        </>
      )}

      <footer className="flex flex-col gap-2 border-t border-border pt-6">
        <p className="text-body-sm text-ink-muted">{expiryNoteOf(claim)}</p>
        {/* ⚠️⚠️ 머리말 — 일정 그림에는 이 표기가 없다. 지우지 말 것. */}
        <p className="text-body-sm text-ink-muted">
          Data based on NEXON Open API
        </p>
        <Link
          href="/"
          className="text-body-sm text-primary underline-offset-2 hover:underline"
        >
          ← 웹 일정표 열기
        </Link>
      </footer>
    </main>
  );
}
