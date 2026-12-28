import { ImageResponse } from "next/og";

import {
  fetchClapTally,
  fetchMyRuns,
  fetchRemainingBosses,
  type MyRun,
  type RemainingSummary,
} from "@/features/bot/server/bot-repo";
import { clapCardResponse } from "@/features/share/server/clap-card-image";
import {
  homeworkClapView,
  scheduleClapView,
} from "@/features/share/server/clap-card-view";
import {
  buildHomeworkCardViewFromRemaining,
  homeworkCardSubsetText,
  IMAGE_CHARACTER_ROWS,
  IMAGE_ICONS_PER_ROW,
  type HomeworkCardView,
} from "@/features/share/server/homework-card-view";
import {
  loadBossIconDataUris,
  loadKoreanOgFonts,
  OG_FONT_FAMILY,
  publicOriginFrom,
} from "@/features/share/server/og-assets";
import { OG_PALETTE } from "@/features/share/server/og-palette";
import {
  ScheduleCardImage,
  scheduleCardIconIds,
} from "@/features/share/server/schedule-card-image";
import {
  buildScheduleCardView,
  scheduleCardSubsetText,
} from "@/features/share/server/schedule-card-view";
import {
  verifyShareToken,
  type ScheduleShareClaim,
} from "@/features/share/server/share-token";
import { getAdminDb } from "@/lib/supabase/admin-db";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * `GET /s/<토큰>/card.png` — 카톡 미리보기에 뜨는 **그림**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-10-07): *"!숙제 부분이 생각보다 보기 힘든거같아서 저렇게 사진으로보내면
 * 개편하잖아"*. 봇은 주소만 던지고(즉답), 그림은 **그 주소를 열 때** 만든다 —
 * 명령 응답 예산이 3초라 답장 시점에 PNG 를 구울 여유가 없다.
 *
 * ★ **그림이 둘이다**(2026-12-28, 발주 지시 *"!일정도 !숙제 처럼 카드형식으로 공유하게
 *   바꿔줘"*). 토큰의 scope 바이트가 숙제(`!숙제`)와 일정(`!일정`)을 가른다(`share-token.ts`
 *   머리말 표). 이 파일의 긴 머리말과 상수는 **숙제 그림**의 것이고, 일정 그림은
 *   `features/share/server/schedule-card-image.tsx` 가 그린다(아래 `scheduleCardResponse`).
 * ★ **셋째 그림 — 박수 카드**(2026-12-28, 발주 지시 *"!숙제 그냥 다 끝냈다고 하지말고 박수 사진
 *   보내주는거 어떰 ㅋㅋ"*). 어느 토큰이든 **이 라우트가 여는 순간** 남은 것이 0 이면(숙제: 남은
 *   보스 0 · 일정: `allCleared`) 목록 대신 박수를 그린다(`clap-card-image.tsx`). 새 토큰 범위는
 *   없다 — 그림은 언제나 크롤러가 긁은 시각의 사실이다. 숙제 그림이 0 건일 때 그리던
 *   `남은 보스 없음` 머리 한 줄은 그래서 사라졌다(`emptyLabel` 삭제).
 *   ⚠️ 일정 그림도 **넥슨 출처 표기를 싣지 않는다** — 발주자 결정 *"출처는 필요없어 어차피
 *      내 웹에서 보는건데"*(2026-12-28). 숙제 그림의 *"없앤 것 1"* 과 같은 예외이고, 근거도
 *      같다(착지 화면 `../page.tsx` 에 표기가 남아 있다). 경위는 그 파일 머리말에 있다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 왜 `opengraph-image.tsx` 가 아니라 직접 만든 라우트인가
 * ─────────────────────────────────────────────────────────────────────────────
 * 파일 규약을 쓰면 Next 가 `og:image` 를 알아서 넣어 주지만, **절대 주소**를 만들려면
 * `metadataBase` 가 필요하다. 이 앱에는 그 값이 없고(배포 주소가 바뀌면 조용히 낡는다는
 * 이유로 `siteOrigin` 을 매 요청 헤더에서 뽑는다), 억지로 넣으면 환경변수 하나가 늘어난다.
 * 라우트로 두면 페이지가 `x-forwarded-host` 로 절대 주소를 만들어 쓰면 되고, 주소에
 * **`.png` 확장자**가 남아 까다로운 크롤러에도 안전하다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ 로그인 없이 열린다 — **토큰 검증 외에는 아무것도 흘리지 않는다**
 * ─────────────────────────────────────────────────────────────────────────────
 * - 위조·만료 토큰은 **본문 없는 404** 다. 둘을 구분해 알려 주면 토큰을 훑을 수 있다
 *   (`verifyShareToken` 이 애초에 둘을 `null` 하나로 접는다).
 * - 담기는 정보는 `buildHomeworkCard` 가 평문과 **같은 기준으로** 접은 것뿐이다
 *   (`homework-list.ts` 머리말). 세션도 쿠키도 읽지 않는다.
 * - `force-dynamic` — 토큰마다 다른 그림이라 빌드가 정적으로 구워서는 안 된다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ **쿼리는 보지 않는다 — `?t=` 는 캐시를 가르는 글자일 뿐이다** (2026-10-07)
 * ─────────────────────────────────────────────────────────────────────────────
 * 착지 화면이 `og:image` 를 `.../card.png?t=HHmmss` 로 내려준다(발주 보고 *"이미지
 * 캐싱때문에 갱신이 안되는듯함"* — 쿼리 없는 고정 주소였던 탓에 카톡이 옛 그림을 계속
 * 꺼내 썼다, `../page.tsx` 의 ★ 문단). **이 라우트는 그 값을 읽지 않는다.** 그림의 내용은
 * `params.token` 하나가 정한다 — 쿼리가 내용에 닿기 시작하면 사용자가 고칠 수 있는 입력이
 * 그림을 흔들게 되고, 그건 토큰이 유일한 자물쇠라는 규약을 깨는 일이다.
 */
export const dynamic = "force-dynamic";

/** 1200×630. 카톡 큰 카드가 기대하는 2:1 근처이고, OG 의 사실상 표준 크기다. */
const WIDTH = 1200;
const HEIGHT = 630;

/**
 * 두 그림(숙제 · 일정)이 함께 쓰는 캐시 지시. 근거는 숙제 `GET` 의 헤더 주석(5분 ·
 * `stale-while-revalidate` 제거)이고, 일정 그림에도 그대로 성립한다 — 주소마다 `?t=HHmmss` 가
 * 붙고, 같은 주소를 여는 것은 "한 번의 공유"이며, 일정은 보스를 잡을 때마다(클리어로) 바뀐다.
 */
const CARD_CACHE_CONTROL = "public, max-age=0, s-maxage=300";

/* ── §4 토큰 값(라이트 팔레트, `app/globals.css`) ─────────────────────────────
   satori 는 CSS 변수를 풀지 못하므로 값을 그대로 적는다. 하드코딩이 아니라 **토큰 값의
   전사**이고, 다른 값을 새로 만들지 않는 것이 규약이다. 토큰이 바뀌면 여기도 바꾼다.
   라이트만 쓰는 이유: 카톡 미리보기에는 사용자의 테마가 전달되지 않는다.
   ★ 2026-12-28 에 값을 `og-palette.ts` 로 옮겼다 — `!일정` 그림(`schedule-card-image.tsx`)이
     같은 팔레트를 쓰게 되어, 두 그림이 각자 한 벌씩 들지 않게 한 곳에 모았다. */
const C = OG_PALETTE;

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * ★ **배치의 전제 — 카톡은 가로를 자르지 않는다 (2026-10-07 관측으로 가정이 뒤집힘)**
 * ═════════════════════════════════════════════════════════════════════════════
 * 발주 지시(2026-10-07): *"사진이 너무 작아져서 보스 생긴게 구분이 안된다 피씨에선"* ·
 * *"반쯤 짤리는건 어쩔수 없어보이는데"*.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️⚠️ **틀린 가정과 그 시체 — 지우지 않고 남긴다**
 * ─────────────────────────────────────────────────────────────────────────────
 * 위 *"반쯤 짤린다"* 를 읽고 세운 가정은 이것이었다:
 *
 *   ~~카톡(특히 PC)은 1200×630 을 **정사각에 가까운 썸네일로 가운데를 잘라** 쓴다.
 *     630×630 을 떠내면 가로는 52.5%만 남고 세로는 통째로 남으므로, 안전 영역은
 *     x 285~915 · y 0~630 이다. → `CARD_WIDTH` 를 **700** 으로 두고 가운데 놓는다.~~
 *
 * **관측이 이 가정을 뒤집었다**(발주자, 2026-10-07): *"이미지 높이는 맞는데 가로는 짧게
 * 나온다 더 길게 ㄱㄱ"*.
 *   - **높이가 맞다** = 세로는 630 이 그대로 보인다 → 세로를 자르지 않는다.
 *   - **가로가 짧다** = 가로도 자르지 않는다. 가로를 잘랐다면 1176px 바탕 중 **가운데
 *     700px 카드만** 꽉 차 보였을 텐데, 실제로는 **카드가 짧고 양옆이 빈 바탕**으로
 *     보였다. 즉 카톡은 1200×630 **전체**를 상자에 맞춰 줄여서 보여 준다.
 *   - 그러면 *"반쯤 짤린다"* 는 무슨 말이었나 — 잘린 것이 아니라 **작아진 것**이다.
 *     카드가 캔버스의 58%만 쓰고 있었으니 같은 미리보기에서 글자가 그만큼 작게 나왔다.
 *     **"작다"는 호소를 "잘린다"로 읽은 것이 가정의 발원점이었다.**
 *
 * **지금의 전제**: 자르지 않는다. 그러므로 **안전 영역은 1200×630 전부**이고, 캔버스를
 * 안 쓰고 남기는 픽셀은 그냥 **버리는 픽셀**이다. `CARD_WIDTH` 는 좌우 바탕 여백만 남기고
 * 캔버스를 다 쓴다(아래 상수). 되찾은 가로(632 → 1096px)는 이름·금액 칸과 **한 줄에
 * 들어가는 아이콘 수**로 돌려받았다.
 * ⚠️ 이 문단이 *"세로 예산은 그대로이므로 아이콘을 키울 수는 없고, 늘릴 수 있는 것은
 *    개수다"* 로 끝나 있었다. **그 다음 지시가 세로 예산을 바꿨다** — 바닥의 작은 글씨
 *    두 줄을 지우라고 해서 101px 이 떴고, 그래서 지금은 **크기도 키웠다**(72 → 94px).
 *    되찾은 가로는 그 커진 아이콘이 도로 먹어 한 줄 개수가 8 → 7 로 줄었다(아래 예산).
 *
 * ⚠️ **다음에 "세로가 잘린다"는 보고가 오면 여기가 출발점이다.** 그 보고는 이 전제를
 *    다시 뒤집는 증거이고, 그때 되돌아갈 곳은 위 ~~취소선~~ 가정이다. 한 번 틀렸으므로
 *    **관측 없이 또 가정하지 말 것** — 발주자에게 "어떻게 보이는가"를 묻는 쪽이 싸다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ★ **지금의 배치 — 큰 글씨 한 줄 + 캐릭터 네 줄. 그것뿐이다** (2026-10-07, 최종)
 * ─────────────────────────────────────────────────────────────────────────────
 * 발주 지시(2026-10-07, 두 번에 나눠 왔고 두 번째가 최종):
 *   *"맨위에 글씨 1줄로 변경 맨밑에 작은 글씨 삭제 하고 높이 더 높여"* → *"그것도 다 지워"*.
 *
 * 그래서 위에서부터 **합계 한 줄 → 구분선 → 캐릭터 4줄.** 끝이다.
 *   - 머리의 건수·금액이 두 줄로 쌓여 있던 것을 **한 줄로 합쳤다**(아래 `HEAD_*`).
 *   - 바닥의 **사유 줄**(`…외 N건` · `2억 이하 결정석 N건` · `캐릭터 외 N명`)과
 *     **초기화 시각 · 출처 표기** 줄은 **둘 다 지웠다**(아래 ⚠️ 두 문단에 위험을 적어 둔다).
 *   - 세 군데서 걷은 세로 101px 은 전부 **줄 높이와 아이콘**으로 갔다(아래 `ROW_HEIGHT`).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ **없앤 것 1 — 출처 표기. §1.1 의 의무와 어긋나는 것을 알고 지웠다**
 * ─────────────────────────────────────────────────────────────────────────────
 * `CLAUDE.md` §1.1 은 *"the UI must display 'Data based on NEXON Open API'"* 를 **의무**로
 * 적어 두었다. 2026-10-07 에 그 의무를 근거로 *"출처 한 줄은 남기자"* 고 반론을 냈고,
 * 발주자가 그 위에서 ***"그것도 다 지워"*** 라고 **재확인**했다. 그래서 지운다.
 *
 * ★ 이 결정이 서는 유일한 근거: **착지 페이지에는 표기가 그대로 남아 있다.**
 *   `../page.tsx` 본문 아래에 `Data based on NEXON Open API` 가 있고, 카드는 **그 페이지로
 *   가는 링크의 미리보기**다. 즉 표기가 사라진 것이 아니라 **그림에서 그림이 가리키는
 *   화면으로** 옮겨 간 것이다(제목줄 낱말이 `og:description` 으로 간 것과 같은 꼴).
 *   ⚠️ 그러므로 **`page.tsx` 의 표기를 지우면 의무가 통째로 사라진다.** 거기는 손대지 말 것.
 *   예외는 설계 문서에 기록돼 있다 — 이 파일에서 `CLAUDE.md` 를 고치지 않는다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ **없앤 것 2 — 사유 줄. "다 보여주지 않았다"를 그림이 더는 말하지 않는다**
 * ─────────────────────────────────────────────────────────────────────────────
 * 그림은 이제 상위 4캐릭터 × 보스 7개까지만 담고, **접힌 것이 있다는 사실조차 적지 않는다.**
 * 그래도 되는 이유를 적어 둔다:
 *   - 머리의 **합계는 전체 기준**이다(`buildHomeworkCard` 의 `totalCount`/`totalMeso`).
 *     `29건` 이라고 적힌 그림에 캐릭터 4줄만 보이면 **합계와 줄이 맞지 않는 것 자체가**
 *     "다가 아니다"라는 신호다. 사유 줄은 그 신호를 **낱말로 반복**하던 것이었다.
 *   - 전체는 링크를 누르면 나온다(`/s/<토큰>` 페이지는 캐릭터를 전부 그린다). 미리보기가
 *     답해야 하는 질문은 *"지금 열어 볼 만한가"* 하나다 — 그 답은 합계와 큰 아이콘이 한다.
 *   - 축소본(폭 300px)에서 20px 글씨는 **5px** 이다. 읽히지 않는 줄은 정보가 아니라
 *     세로 예산일 뿐이고, 그 예산이 아이콘을 작게 만든 원인이었다.
 *   ⚠️ 잃은 것: `2억 이하 결정석 N건` 처럼 **왜 빠졌는지**는 이제 링크를 눌러야 안다.
 *      "금액이 왜 이렇게 적냐"는 되물음이 늘면 되살릴 곳은 이 자리다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ **없앤 것 3 — 초기화 시각. 지난주 카드를 이번 주 것으로 믿을 수 있다**
 * ─────────────────────────────────────────────────────────────────────────────
 * `~10/9 목 00:00` 이 사라져서 **그림만 보고는 어느 주의 것인지 알 수 없다.** 실제로
 * 생길 수 있는 사고다 — 카톡 방에 어제 주소가 남아 있고, 그걸 눌러 본 사람은 숫자를
 * 이번 주 것으로 읽는다.
 * ★ 그래도 감수하는 근거는 **링크 수명이 최대 한 주**라는 것이다(`share-token.ts` —
 *   만료가 다음 주간 초기화라 초기화를 넘긴 토큰은 **본문 없는 404**다). 즉 열리는 그림은
 *   언제나 이번 주 것이고, 틀린 주의 그림은 **열리지 않는다.** 위험이 남는 창은 두 곳뿐:
 *   ① 카톡이 **캐시한 미리보기 그림**(주소는 죽었는데 썸네일만 남은 경우) ②
 *   초기화 직전에 뽑아 초기화 직후에 보는 몇 분. ①은 `?t=HHmmss` 로 주소가 매번 달라져
 *   거의 닫혀 있고(`page.tsx`), ②는 수명이 몇 분이라는 사실이 이미 문서화돼 있다.
 * ⚠️ "지난주 숫자를 봤다"는 보고가 오면 **이 줄을 되살리는 것이 1번 후보**다. 되살릴
 *   자리는 머리 줄의 오른쪽 끝(합계와 같은 줄)이다 — 바닥에 작은 글씨를 다시 두는 것은
 *   이번 지시가 금지한 그것이다.
 */
/*
  ★ **바탕 여백을 16 → 12, 카드 안쪽 세로 여백을 26 → 16 으로 줄였다**(2026-10-07).
    발주 지시 *"3줄은 에바고 4줄로 해"* 를 받으면서 세로 10px 이 아쉬워졌고, 여백은
    축소된 미리보기에서 **아무 말도 하지 않는 유일한 픽셀**이다.
  ★ **`CARD_WIDTH` 는 이제 계산값이다 — 700 이라는 상수가 사라졌다**(2026-10-07).
    700 은 "가운데 630px 만 남는다"는 **뒤집힌 가정**이 낳은 숫자였다(위 머리말). 자르지
    않는다면 캔버스를 안 쓰는 것은 손해뿐이므로, 좌우 바탕 여백만 남기고 다 쓴다.
    **빼서 적지 않고 식으로 둔다** — `CANVAS_PADDING` 을 고치는 사람이 이 값을 따로
    고쳐야 한다는 사실을 잊으면 카드가 바탕 밖으로 1px 씩 비져 나온다.
  ★ 좌우 안쪽 여백은 34 → **40**. 34 였던 근거도 안전 영역 계산이었고 그것이 사라졌다.
    폭이 1.7배가 된 카드에서 34 는 글자가 테두리에 붙어 보인다.
*/
const CANVAS_PADDING = 12;
const CARD_WIDTH = WIDTH - CANVAS_PADDING * 2;
const CARD_PADDING_X = 40;
/**
 * ★ **카드 안쪽 세로 여백이 위아래 비대칭이 됐다 — 위 16 → 6 (2026-10-07).**
 *   발주 지시 *"맨위에 한 10px정도 줄이고 이미지 조금더 올려"*.
 *   ⚠️ **어디를 깎을지 재서 골랐다.** 머리 글자의 윗면은 before 측정에서 글자 영역
 *      상단(y 29)보다 **10px 아래**(y 39)에 있었다 — 80px 글자 상자 안의 내부 여백이다.
 *      그러니 `HEAD_HEIGHT` 를 깎으면 글자가 잘리고, `CANVAS_PADDING` 을 깎으면 카드
 *      테두리 자체가 위로 올라붙어 좌우 바탕 여백(12)과 어긋난다. **남는 곳은 카드
 *      안쪽 윗여백 하나뿐**이라 그쪽을 6 으로 내렸다(글자 윗면은 y 39 → 29).
 *   ★ 번 10px 은 **바닥에 남기지 않는다** — 글자 영역이 573 → **583px** 이 되고,
 *     그 10px 은 전부 줄 높이로 간다(`ROW_HEIGHT` 108 → 113). 아래쪽 여백 16 은 그대로다.
 */
const CARD_PADDING_TOP = 6;
const CARD_PADDING_BOTTOM = 16;

/**
 * 머리 **한 줄**의 글자 크기와 그 줄이 쓰는 세로.
 *
 * ★ **두 줄(80 + 52) → 한 줄(80)** — 발주 지시 2026-10-07 *"맨위에 글씨 1줄로 변경"*.
 *   `headCountLabel` 과 `headMesoLabel` 을 `·` 로 이어 한 줄에 둔다. 글자 크기는 둘 중
 *   **큰 쪽(80)으로 통일**한다 — 작은 쪽에 맞추면 "작은 글씨를 걷어내라"는 지시와 반대다.
 * ★ 가로가 되는지: 직전 작업이 이미 계산해 뒀다 — *"폭 1096 이면 최악 문자열도 80px 로
 *   들어간다"*. 실측(before.png, 2026-10-07)으로 다시 확인했다. `22건` 3자가 80px 에서
 *   180px, `111억 4,270만` 이 52px 에서 345px(→ 80px 환산 531px)이라 한 줄 합이 **771px**.
 *   최악 가정 `128건 · 1조 2,345억` 도 **약 795px** 로, 글자 영역 1094px 안이다.
 * ★ `HEAD_HEIGHT` 를 **명시**하는 이유: 세로 예산(아래 `ROW_HEIGHT`)이 이 값 하나에
 *   걸려 있다. 줄 높이를 폰트 메트릭이 정하게 두면 폰트가 바뀌는 날 4번째 줄이 조용히
 *   잘린다. 80px 글자에 4px(위아래 2px)만 얹는다.
 */
const HEAD_FONT_SIZE = 80;
const HEAD_HEIGHT = 84;

/**
 * ★ **머리 줄에 셋째 조각 `약 N시간 M분` 이 붙었다**(2026-10-21, 발주 *"!숙제에도
 *   대략적으로 보게 해주고 남은 시간"*). **새 줄은 만들지 않는다** — 세로는 아이콘 줄의
 *   것이다(`ROW_HEIGHT` 예산). 그래서 `HEAD_HEIGHT` 84 는 그대로이고 바뀌는 것은 가로다.
 *
 * ─ 80px 로는 안 들어간다 ──────────────────────────────────────────────────────
 *   지금까지의 실측 두 줄(`HEAD_FONT_SIZE` 머리말): `22건 · 111억 4,270만` 이 80px 에서
 *   **771px**. 여기에 ` · 약 31시간 5분`(구분점 1em + 6.4em = 592px)을 붙이면 **약 1363px** 로
 *   글자 영역 1094px 을 270px 가까이 넘는다. 시간 조각만 작게 쓰는 길도 재 봤다 — 남는 폭
 *   (1094 − 771 − 구분점 80 ≈ 243px)에 6.4em 짜리 문자열을 넣으면 **38px**, 축소본 9.5px 로
 *   닉네임이 *"잘 안보여"* 를 받은 34px(8.5px) 과 거의 같은 선이다. 그래서 **세 조각을 같은 크기로 두고 한
 *   줄 전체를 폭에 맞춰 줄인다.**
 *
 * ─ 줄이는 식 ──────────────────────────────────────────────────────────────────
 *   글자 폭은 em 계수로 어림한다(위 실측에서 뽑고 **넉넉한 쪽으로** 올린 값):
 *     한글 1.00 · 숫자 0.60 · 공백/쉼표 0.30 · 구분점 `·` 0.50 + 좌우 여백 0.25em 씩.
 *   검산: `22건` = 2.2em → 80px 에서 176px(실측 180) · `111억 4,270만` = 6.8em → 52px 에서
 *   354px(실측 345). 즉 계수는 실측과 ±3% 안이다(아래 3% 여유가 그 몫).
 *   ⚠️ **렌더 실측은 하지 못했다**(2026-10-21) — 이 수치는 계수 어림이다. 고칠 사람은
 *      긴 문자열로 한 장 뽑아 머리 줄 오른쪽 끝 x 를 재라(줄 안쪽 경계 x ≈ 1134).
 *   글자 크기 = min(80, ⌊1094 × 0.97 ÷ 총 em⌋) — 3% 는 계수 오차 몫이다.
 *   최악 가정 `128건 · 1조 2,345억 · 약 31시간 30분` = **17.4em → 60px**(축소본 15px).
 *   흔한 꼴 `95건 · 151억 5,610만 · 약 31시간 5분` = 17.4em → 60px. 시간이 짧으면 커진다
 *   (`3건 · 9억 · 약 40분` 은 80px 그대로).
 *   ⚠️ 그래도 `overflow: hidden` + `whiteSpace: nowrap` 을 남긴다 — 계수가 틀리는 날
 *      **줄바꿈이 아니라 잘림**으로 드러나야 줄 높이가 깨지지 않는다.
 *
 * ─ 0 건 ──────────────────────────────────────────────────────────────────────
 *   남은 것이 없으면 이 그림 자체를 그리지 않는다 — `GET` 이 박수 카드로 간다(2026-12-28).
 *   그 전에는 이 줄 대신 `emptyLabel`(`남은 보스 없음`)을 그렸다.
 */

/**
 * 카드 안쪽 글자 영역의 폭 — **1096px**(가정이 뒤집히기 전에는 632px 이었다).
 * 머리 한 줄처럼 **길이를 우리가 못 정하는 문자열**은 여기에 가둬 넘치면 줄임표로 접는다.
 */
const CONTENT_WIDTH = CARD_WIDTH - CARD_PADDING_X * 2;

const HEAD_MIN_FONT_SIZE = 40;
const HEAD_SEPARATOR_EM = 0.5 + 0.25 * 2;

function estimateHeadEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    if (/[0-9]/.test(ch)) em += 0.6;
    else if (ch === " " || ch === ",") em += 0.3;
    else if (ch === "+" || ch === "-") em += 0.6;
    else em += 1;
  }
  return em;
}

function fitHeadFontSize(segments: readonly string[]): number {
  const em =
    segments.reduce((sum, segment) => sum + estimateHeadEm(segment), 0) +
    HEAD_SEPARATOR_EM * Math.max(0, segments.length - 1);
  const fitted = Math.floor((CONTENT_WIDTH * 0.97) / em);
  return Math.max(HEAD_MIN_FONT_SIZE, Math.min(HEAD_FONT_SIZE, fitted));
}

/** 머리 줄의 `·`. 좌우 여백은 글자 크기의 0.25em 씩(80px 에서 20px — 전과 같다). */
function HeadSeparator({ fontSize }: { readonly fontSize: number }) {
  const pad = Math.round(fontSize * 0.25);
  return (
    <div
      style={{
        display: "flex",
        color: C.inkMuted,
        paddingLeft: pad,
        paddingRight: pad,
      }}
    >
      ·
    </div>
  );
}

/**
 * 줄 높이와 아이콘 크기.
 *
 * ★ **84 → 108 → 113 · 72 → 94 (2026-10-07, 같은 날 두 번).** 발주 지시 *"맨밑에 작은
 *   글씨 삭제 하고 높이 더 높여"* 로 108 · 94 가 됐고, 이어진 *"맨위에 한 10px정도 줄이고
 *   이미지 조금더 올려"* 로 윗여백에서 번 10px 이 더해져 **113** 이 됐다.
 *   **캐릭터 4줄은 그대로**(발주자가 정한 값)이므로, 걷어낸 세로는 전부 줄로 간다.
 * ⚠️ **두 번째 10px 은 아이콘에 주지 않았다.** 아이콘은 정사각이라 키우면 **가로**도 먹는데,
 *    같은 라운드에 닉네임이 34 → 48px 로 커져 가로가 이미 모자란다(`NAME_COL_WIDTH`).
 *    94 를 99 로 올리면 한 줄 아이콘이 5 → 4 로 떨어진다. 그래서 10px 은 **줄 높이에만**
 *    주고(아이콘 숨통 14 → 19px), 48px 닉네임이 설 자리로 쓴다.
 *
 * ⚠️ **아래 숫자는 계산이 아니라 그림에서 잰 것이다.** satori 의 상자모형을 추측했다가
 *    두 번 틀렸으므로(아래 ★), 고칠 사람은 PNG 를 받아 픽셀을 다시 재라.
 *
 * ─ 세로 예산 (실측) ─────────────────────────────────────────────────────────
 *   글자 영역 = 630 − 바탕 여백 24 − 카드 테두리 2 − 카드 세로 여백(**6 + 16**) = **583px**
 *     (y **19 ~ 602**. 윗여백을 깎기 전에는 573px · y 29~602 였고, before.png 의 구분선이
 *      y 174 로 찍혀 머리 135 와 1px 안에 맞아 이 계산이 맞다는 것을 확인했다)
 *   줄이 아닌 것: 머리 **84**(전 135) + 구분선 **22**(2 + 위아래 여백 10) = **106**
 *     ← 전에는 207 이었다. 걷어낸 **101px** 의 내역:
 *       머리 두 줄 → 한 줄 **51** · 사유 줄 **26**(22 + 간격 4) · 바닥 줄 **24**
 *   줄에 쓸 수 있는 잔액 = 583 − 106 = **477px**
 *   한 줄이 먹는 세로 = `ROW_HEIGHT` + `ROW_GAP` 6 (테두리는 포함 — 아래 ★)
 *     → `ROW_HEIGHT` ≤ (477 ÷ 4) − 6 = **113.25**
 *   → **113**. 줄은 y 125 에서 시작해 4 × 119 로 **595** 에서 끝나므로 바닥까지 **7px**
 *     여유다 — 즉 **바닥에 빈칸이 남지 않는다**(지난 라운드에 19px 빈칸을 남긴 그 증상을
 *     피하는 것이 이번 지시의 3번이었다). 실측으로 확인했다.
 *
 * ─ 아이콘은 정사각이라 줄 높이에 묶인다 ──────────────────────────────────────
 *   전 비율은 84 안에 72(위아래 6px씩). 108 × (72/84) = 92.6 → **94**(위아래 7px씩).
 *   ⚠️ 줄이 113 이 된 뒤에도 **94 를 유지한다.** 이제 세로가 아니라 **가로가 묶고 있다** —
 *     닉네임 48px 때문에 아이콘 자리가 569px 뿐이라 94 로도 다섯 개가 겨우 선다
 *     (`NAME_COL_WIDTH` 의 가로 예산). 세로 숨통만 14 → 19px 로 넓어졌다.
 *
 * ★ **satori 의 상자모형 — 두 곳 다 `width`/`height` 가 테두리를 포함한다**(실측 2026-10-07).
 *    - `<img>`: 72px 아이콘이 간격 8 로 늘어선 **피치가 정확히 80px**(x 403·483·563…).
 *      그러니 시즌 보스의 3px 테두리도 가로를 **늘리지 않는다.**
 *    - 줄 `<div>`: `height: 84` 짜리 줄의 **피치가 정확히 90px**(= 84 + 간격 6, y 191·281·
 *      371·461). 테두리 2px 이 더해지지 않는다.
 *    ⚠️ 이 줄 쪽을 한 번 `84 + 2 + 6` 으로 잘못 읽어 예산을 8px 과소평가했고, 그 바람에
 *       첫 시도가 바닥에 **19px 짜리 빈칸**을 남겼다. 눈대중 말고 픽셀을 뽑아 재라.
 *
 * ⚠️ **축소 배율**(2026-10-07, 가정이 뒤집힌 뒤 고쳐 적은 것을 그대로 잇는다). 카톡은
 *    자르지 않으므로 줄어드는 것은 1200px 전체이고, 폭 300px 미리보기의 배율은 **0.25**다.
 *    → 94px 아이콘은 **23.5px**. 직전(72px → 18px)의 **1.31배**, 개편 전(42px → 10.5px)의
 *      **2.24배**다.
 */
const ROW_HEIGHT = 113;
const ROW_GAP = 6;
const ICON_SIZE = 94;
const ICON_GAP = 4;

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * ★ **줄이 가로 한 줄로 펴졌다 — `닉네임 → n건 · 금액 → 아이콘`** (2026-10-07)
 * ═════════════════════════════════════════════════════════════════════════════
 * 발주 지시: *"닉네임 - n건 - 보스 순으로 해서 닉네임 크기좀 키워 잘 안보여"*.
 *
 * 직전까지는 **닉네임(34px) 위에 `n건 · 금액`(24px)을 세로로 쌓고** 그 오른쪽에 아이콘을
 * 두었다. 그 배치의 근거는 가로 절약이었다(*"한 줄에 넷을 늘어놓던 전 배치는 아이콘을
 * 72px 로 키울 폭을 남기지 않는다"*). **지시가 그 절약을 뒤집었다** — 쌓는 대신 펴고,
 * 닉네임을 키운다. 그 대가는 아래 예산대로 **한 줄 아이콘 7 → 5** 다.
 *
 * ─ 닉네임 34 → **48px** ─────────────────────────────────────────────────────
 *   고르는 기준은 하나다: **폭 300px 미리보기에서 읽히는가**(배율 0.25).
 *     34px → 8.5px (지금. *"잘 안보여"* 가 이 값이다) · 44 → 11 · **48 → 12** · 52 → 13
 *   한글 8.5px 은 자모가 뭉개지고 12px 은 읽힌다. **48 에서 멈춘 이유는 가로다** —
 *   52 로 올리면 이름 칸이 306px 이 되어 아이콘이 **4개**로 떨어진다(아래 예산).
 *   12 → 13px 한 픽셀을 아이콘 한 개와 바꾸는 거래라서 접었다.
 *
 * ─ `n건 · 금액` 24 → 22 → **금액만 48px** ──────────────────────────────────
 *   ⚠️⚠️ **양보 순서가 뒤집혔다 — 바로 윗 문단은 틀렸다**(2026-10-07, 같은 날).
 *   ~~가로가 모자랄 때 아이콘 개수보다 먼저 깎는 것이 이 글자다. 22px 는 미리보기에서
 *     5.5px 라 사실상 큰 그림에서만 읽히는데, 그건 24px(6px)도 마찬가지라 잃는 것이 없다.~~
 *   발주자가 그 결과를 보고 ***"캐릭당 얼마 남았는지도 ㅈㄴ 안보여"*** 라고 했다 —
 *   *"안 보인다"* 가 세 번 연속이다(아이콘 → 닉네임 → 금액). **"어차피 안 읽히니 깎아도
 *   된다"는 논리가 바로 안 읽히는 그림을 만들었다.** 새 순서는 이것이다:
 *     **금액이 축소본에서 읽히는 것 > 아이콘 개수 > 아이콘 크기**
 *
 *   → **48px**, 닉네임과 같은 크기. 축소본 **12px** 로 닉네임과 같이 읽힌다(22px 는 5.5px).
 *     굵기도 700 으로 올린다 — 0.25배로 줄면 획이 가늘수록 먼저 뭉개진다.
 *
 * ─ ★ **`n건` 을 뺐다** ──────────────────────────────────────────────────────
 *   금액을 키울 가로를 어디서 마련했는가 — `13건 · ` 접두사다. 22px 에서 69px,
 *   48px 로 키우면 **150px** 이고, 그 150px 이 아이콘 자리를 그대로 깎는다
 *   (`n건` 을 남긴 채 48px 로 키우면 메타 칸이 430px 이 되어 **아이콘이 2개**로 떨어진다).
 *   ★ 빼도 되는 근거: **그 줄의 아이콘이 곧 건수다.** 아이콘 네 개가 보이면 4건이고,
 *     넘쳐 접힌 줄은 `+N` 이 그 수를 그대로 말한다(4 + `+2` = 6건). 숫자를 한 번 더
 *     적는 것은 **같은 사실의 중복**이었고, 그 중복이 핵심 값을 못 읽게 만들고 있었다.
 *   ⚠️ 잃은 것: 아이콘이 **없는** 줄(0건)은 애초에 카드에 오르지 않으므로 문제가 없고,
 *      접힌 줄의 정확한 수는 `4 + 2` 를 머리로 더해야 한다. 전체 건수는 머리 줄이 말한다.
 *
 * ─ 가로 예산 (실측 기반) ────────────────────────────────────────────────────
 *   줄 안쪽 폭 = **1059px** — 실측 x **75 ~ 1134**. 계산으로도 같다:
 *     카드 글자 영역 1094 − 왼쪽 테두리 8 − 오른쪽 테두리 1 − 안쪽 여백(14 + 12) = 1059
 *   글자 폭 환산(실측에서 뽑은 em 계수 — 한글 0.93 · 숫자 0.55 · 공백 0.30 · `·` 0.50):
 *     *"`콜라이제없어`(6자)가 34px 에서 190px"* → 한 자 0.93em. 한글 닉네임은 **여섯 자가
 *     상한**이므로 48px 최악은 6 × 0.93 × 48 = **268px** → 뒤 간격 16 을 더해 **284**.
 *     금액은 ⚠️ **한 번 모자라게 잡았다가 줄바꿈으로 잡혔다.** 22px 실측(190px)에서
 *     접두사 69px 을 빼 `99억 9,999만` = 121px → 5.5em 으로 보고 48px 에서 264 + 간격 16
 *     = 280 을 줬는데, **실제로 그리자 `만` 한 자가 다음 줄로 떨어졌다**(v3 렌더).
 *     48px 에서 직접 재니 `25억 3,150만` 이 **283px** = **5.9em** 이다(작은 글자에서 큰
 *     글자로의 선형 환산이 자간 때문에 과소평가된다 — 환산하지 말고 그 크기에서 재라).
 *     → 칸은 283 + 간격 17 = **300**. `whiteSpace: nowrap` 도 함께 박아, 다음에 모자라면
 *       **줄바꿈이 아니라 잘림**으로 드러나게 했다(줄바꿈은 줄 높이를 깨고 조용히 번진다).
 *   ⚠️ **칸을 284 → 272 · 300 → 292 로, 아이콘 간격을 8 → 4 로 깎았다**(2026-10-07).
 *      발주 지시 *"맨끝에 자리 좀 남는데 + N건 더 키워줘 안보여"* 로 `+N` 이 24 → 48px 이
 *      되면서, 그 글자가 쓰는 가로가 **40 → 82px(실측)** 으로 늘었기 때문이다. 깎은 근거는
 *      **남는 픽셀부터**다 — 닉네임 실측 259(칸 284 → 25px 놀고 있었다) · 금액 283(칸 300
 *      → 17px) · 아이콘 사이 간격 8(94px 아이콘에 4px 면 충분히 떨어져 보인다).
 *      **글자 크기는 하나도 줄이지 않았다.**
 *   아이콘 자리 = 1059 − 272 − 292 = **495px**
 *   아이콘 한 개 = 간격 4 + 크기 94 = **98px**(테두리는 `<img>` 폭에 포함, 아래 ★)
 *   `+N` 자리 = 간격 4 + 글자 **82**(`+17`, 48px 700 — 실측) = **86px**
 *   → **4개: 392 + 86 = 478px, 17px 여유.** 5개는 576 으로 **81px 넘친다.**
 *   ⚠️ 5개를 지키려면 금액을 36px(축소본 9px)까지 되돌려야 하는데, 그게 *"안 보여"* 를
 *      부른 그 선이다. **이번에는 개수가 양보한다** — 새 우선순위가 그렇게 정해져 있다.
 *   ⚠️ **4 밑으로는 혼자 내려가지 말 것.** 세 개면 보스가 넷 이상인 줄이 거의 다 `+N` 으로
 *      접혀 그림이 목록 구실을 잃는다. 그때는 닉네임·금액·아이콘 중 무엇을 포기할지
 *      발주자에게 묻는 쪽이 맞다.
 *
 * ─ ⚠️ 넘침 시험 — **계산이 아니라 실제로 세워 봤다** (2026-10-07) ─────────────
 *   네 줄 전부를 **가장 긴 닉네임 `콜라이제없어`(6자) + 가장 긴 금액 `99억 9,999만`(48px)
 *   + 아이콘 4개 + `+14`** 로 바꿔 한 장 뽑아 쟀다:
 *     닉네임 x 77 ~ 335 = **259px** (칸 284 — **25px** 남음)
 *     금액   x 360 ~ 642 = **283px** (칸 300 — **17px** 남음, 줄바꿈 없음)
 *     아이콘 4개 + **`+17`** 이 x 643 ~ **1116** (줄 안쪽 경계 1134 — **18px** 남음)
 *   ⚠️ **`+N` 은 반드시 두 자리로 시험할 것.** `+2` 만 보고 재면 48px 에서 한 자리가 28px
 *      더 붙는 것을 놓친다 — 한 캐릭터의 남은 보스는 주간 12 + 시즌이라 `+10` 대까지 선다.
 *   ★ 세 칸 모두 남았고 잘린 글자도 넘어간 줄도 없다. 이 수치를 고치는 사람은 같은 시험을
 *     다시 할 것 — `rows` 를 위 문자열로 덮어 한 장 받아 보면 끝난다(글자는 서브셋 안에 있다).
 *   ★ 세 칸 모두 남았고 잘린 글자가 없다. 이 수치를 고치는 사람은 같은 시험을 다시 할 것 —
 *     임시로 `rows` 를 위 문자열로 덮어 한 장 받아 보면 끝난다(글자는 모두 서브셋 안에 있다).
 */
const NAME_FONT_SIZE = 48;
const NAME_COL_WIDTH = 272;
const META_FONT_SIZE = 48;
const META_COL_WIDTH = 292;
/**
 * `+N` 글자. 28 → 24 → **48px · 700 · primary** (2026-10-07).
 *
 * 발주 지시: *"맨끝에 자리 좀 남는데 + N건 더 키워줘 안보여"*. 닉네임·금액과 같은 48px
 * 이므로 축소본(0.25배)에서 **12px** — 그 셋이 같은 선에서 읽힌다(24px 은 6px 이었다).
 *
 * ★ **이것이 접힌 줄의 건수를 말하는 유일한 표시다.** 같은 날 `n건` 을 뺐기 때문이다
 *   (`NAME_COL_WIDTH` 머리말의 *"`n건` 을 뺐다"*). 아이콘 네 개가 보이는 줄에서 그 캐릭터가
 *   몇 건 남았는지는 **`4 + N`** 으로만 알 수 있고, `+N` 이 안 읽히면 **그 줄의 건수를 알
 *   길이 자체가 없어진다.** 그래서 다음에 이 자리를 뺏으려는 사람이 있다면, 뺏기 전에
 *   `n건` 을 되살릴 가로를 먼저 찾아야 한다 — 둘 다 없으면 그림이 건수를 말하지 않는다.
 * ★ 색을 ink-muted → **primary** 로 올린 것도 같은 이유다. 회색 글자는 0.25배로 줄면
 *   바탕에 묻힌다. 굵기 700 도 같다 — 획이 가늘수록 먼저 뭉개진다.
 * ★ 칩(배경 있는 알약)으로 만들지 않은 이유: 좌우 안쪽 여백이 20px 쯤 붙는데, 아래
 *   가로 예산에 그 20px 이 **없다**. 배경 대신 색과 굵기로 눈에 띄게 했다.
 */
const MORE_FONT_SIZE = 48;

function HomeworkCardImage({
  view,
  icons,
}: {
  readonly view: HomeworkCardView;
  readonly icons: ReadonlyMap<string, string>;
}) {
  const rows = view.rows.slice(0, IMAGE_CHARACTER_ROWS);
  const headFontSize = fitHeadFontSize([
    view.headCountLabel,
    view.headMesoLabel,
    view.headDurationLabel,
  ]);
  /*
    ⚠️ **접힌 것(`view.notes` · 남은 캐릭터 수)은 그림에 적지 않는다**(2026-10-07).
       `캐릭터 외 N명` 을 조립하던 자리가 여기였다. 지운 근거와 그 위험은 이 파일 머리말의
       *"없앤 것 2"* 에 적어 뒀다 — 되살릴 사람은 그 문단부터 읽을 것.
  */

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
      {/*
        카드 — 캔버스에서 좌우 바탕 여백만 뺀 폭이다. 전에는 "가운데 630px 만 남는다"는
        가정 때문에 700px 짜리를 가운데 띄워 놨었다(위 머리말의 뒤집힌 가정).
      */}
      <div
        style={{
          width: CARD_WIDTH,
          height: "100%",
          display: "flex",
          flexDirection: "column",
          backgroundColor: C.surface,
          border: `1px solid ${C.border}`,
          borderRadius: 18,
          paddingLeft: CARD_PADDING_X,
          paddingRight: CARD_PADDING_X,
          paddingTop: CARD_PADDING_TOP,
          paddingBottom: CARD_PADDING_BOTTOM,
        }}
      >
        {/*
          ★ **제목줄을 걷어냈다** (발주 지시 2026-10-07: 맨 위 `남은 주간 보스` 글씨를
            없애고 합계 숫자만 남기라는 요구다). 머리는 이제 합계 숫자 하나이고, 빠진
            낱말(`남은 주간 보스`)은 `page.tsx` 의 `og:description` 이 받는다 — 카드에서
            사라진 것이 아니라 **그림에서 카드의 글씨 쪽으로** 옮겨 간 것이다.
          ★ **두 줄(80 + 52) → 한 줄(80)** — 발주 지시 2026-10-07 *"맨위에 글씨 1줄로 변경"*.
            직전까지는 *"한 줄로 바꾸면 세로 55px 이 뜨는데 쓸 곳이 없다"* 가 두 줄을
            유지하는 근거였다. **그 근거가 같은 지시로 사라졌다** — 바닥의 작은 글씨 두 줄도
            함께 지우라고 했으므로, 뜬 세로를 **줄 높이와 아이콘**이 받는다(`ROW_HEIGHT`).
          ★ 색은 둘을 **나눠 쓴다**: 건수는 primary, 금액은 ink. 한 줄이 되면서 두 값이
            붙었으므로, 어디까지가 건수인지를 색이 말해 준다. 가운데 `·` 만 ink-muted 다 —
            §4 상 읽히는 글자는 `ink-placeholder` 를 쓰지 않는다.
          ⚠️ 폭은 `CONTENT_WIDTH` 에 가둔다. 넘칠 일이 사실상 없다는 계산은 `HEAD_FONT_SIZE`
            머리말에 있지만, 가두지 않으면 넘치는 날 **카드 밖으로 흘러** 잘린 글자가 된다.
        */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            width: CONTENT_WIDTH,
            height: HEAD_HEIGHT,
            overflow: "hidden",
            whiteSpace: "nowrap",
            fontSize: headFontSize,
            fontWeight: 700,
            lineHeight: 1,
          }}
        >
          <div style={{ display: "flex", color: C.primary }}>
            {view.headCountLabel}
          </div>
          <HeadSeparator fontSize={headFontSize} />
          <div style={{ display: "flex", color: C.ink }}>
            {view.headMesoLabel}
          </div>
          {/*
            남은 시간(2026-10-21). 금액과 같은 크기 · 같은 굵기 — 작게 두면 축소본에서
            읽히지 않는다(`HEAD_HEIGHT` 바로 아래 머리말). 색만 ink-label 로 한 단 내려
            금액과 갈라지게 한다(읽히는 글자라 ink-muted 보다 밝게 두지 않는다).
          */}
          <HeadSeparator fontSize={headFontSize} />
          <div style={{ display: "flex", color: C.inkLabel }}>
            {view.headDurationLabel}
          </div>
        </div>

        <div
          style={{
            height: 2,
            backgroundColor: C.border,
            marginTop: 10,
            marginBottom: 10,
          }}
        />

        {/* 캐릭터별 묶음 — 참고 화면(`/boss-status`)과 같은 축이다 */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            flexGrow: 1,
          }}
        >
          {rows.map((row) => {
            /*
              ⚠️ **여기서만 자른다 — 자리가 없어서다.** `row.bosses` 는 그 캐릭터의 **남은 것
                 전부**이므로(`buildHomeworkCardViewFromRemaining`), `moreBosses` 는 곧
                 *"그 캐릭터가 앞으로 더 돌아야 하는 보스 수"* 다. 2026-10-08 이전에는 이 값이
                 **평문의 15건 상한에 이미 잘린 부분집합** 기준이라 거짓말을 하고 있었다.
              ⚠️ 앞에서부터 자르는 것이 곧 **금액 큰 순**이다 — `fetchRemainingBosses` 가 전체를
                 금액 내림차순으로 주고 묶는 쪽이 그 순서를 보존한다. 정렬을 새로 하지 말 것.
            */
            const shownBosses = row.bosses.slice(0, IMAGE_ICONS_PER_ROW);
            const moreBosses = row.bosses.length - shownBosses.length;
            return (
              <div
                key={row.characterName}
                style={{
                  display: "flex",
                  alignItems: "center",
                  height: ROW_HEIGHT,
                  marginBottom: ROW_GAP,
                  backgroundColor: C.background,
                  border: `1px solid ${C.border}`,
                  // §4 — 상태·구분은 왼쪽 보더 색이 짊어진다.
                  borderLeft: `8px solid ${C.primary}`,
                  borderRadius: 12,
                  paddingLeft: 14,
                  paddingRight: 12,
                }}
              >
                {/*
                  ★ **쌓기 → 펴기 (2026-10-07).** `닉네임 → n건 · 금액 → 아이콘` 이 한 줄에
                    선다(발주 지시). 폭과 글자 크기의 근거는 `NAME_COL_WIDTH` 머리말.
                  ⚠️ 두 칸 모두 **폭이 고정**이다. 그래야 아이콘 시작 x 가 줄마다 같고
                     (왼쪽 끝이 열을 맞춘다), 긴 닉네임이 들어와도 아이콘을 밀지 않는다.
                     넘치면 `overflow: hidden` 이 잘라 낸다 — 한글 닉네임 상한이 여섯 자라
                     실제로 잘릴 일은 없다는 계산도 같은 머리말에 있다.
                */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    width: NAME_COL_WIDTH,
                    height: "100%",
                    overflow: "hidden",
                    whiteSpace: "nowrap",
                    fontSize: NAME_FONT_SIZE,
                    fontWeight: 700,
                    color: C.ink,
                  }}
                >
                  {row.characterName}
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    width: META_COL_WIDTH,
                    height: "100%",
                    overflow: "hidden",
                    whiteSpace: "nowrap",
                    fontSize: META_FONT_SIZE,
                    fontWeight: 700,
                    color: C.inkLabel,
                  }}
                >
                  {row.mesoLabel}
                </div>
                {/*
                  ★ **오른쪽 정렬 → 왼쪽 정렬 (2026-10-07).** 카드가 좁을 때는 아이콘을
                    오른쪽 끝에 붙여도 이름에서 멀지 않았다. 폭이 1096px 이 되자 보스가
                    둘뿐인 줄에서 이름과 아이콘 사이가 **700px 가까이 비어** 한 줄이
                    두 덩어리로 끊겨 보였다 — 되찾은 가로를 빈칸으로 쓰는 셈이다.
                    이름 칸 폭이 고정이라 왼쪽 정렬이어도 **아이콘 시작 x 는 줄마다 같다**:
                    오른쪽 끝 대신 **왼쪽 끝이 열을 맞춘다.**
                */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    flexGrow: 1,
                    justifyContent: "flex-start",
                  }}
                >
                  {shownBosses.map((boss) => {
                    const dataUri = icons.get(boss.bossDifficultyId);
                    return dataUri === undefined ? (
                      // 에셋이 없는 보스는 오류가 아니다 — 줄임말 칩으로 떨어뜨린다.
                      <div
                        key={boss.bossDifficultyId}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          height: ICON_SIZE,
                          paddingLeft: 10,
                          paddingRight: 10,
                          marginLeft: ICON_GAP,
                          borderRadius: 10,
                          backgroundColor: C.primarySubtle,
                          color: C.primary,
                          fontSize: 28,
                          fontWeight: 700,
                        }}
                      >
                        {boss.shortName}
                      </div>
                    ) : (
                      /*
                        satori 는 `next/image` 를 모른다 — `<img>` 가 유일한 수단이고,
                        `src` 는 이미 우리가 받아 인라인한 data URI 라 추가 요청이 없다.
                      */
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        key={boss.bossDifficultyId}
                        src={dataUri}
                        width={ICON_SIZE}
                        height={ICON_SIZE}
                        alt=""
                        style={{
                          marginLeft: ICON_GAP,
                          borderRadius: 10,
                          // 시즌은 12칸을 먹지 않는다 — 평문의 `(시즌)` 표시를 테두리로 옮겼다.
                          border: boss.isSeason
                            ? `3px solid ${C.tertiary}`
                            : `1px solid ${C.border}`,
                        }}
                      />
                    );
                  })}
                  {moreBosses > 0 ? (
                    <div
                      style={{
                        fontSize: MORE_FONT_SIZE,
                        fontWeight: 700,
                        color: C.primary,
                        marginLeft: ICON_GAP,
                      }}
                    >
                      {`+${String(moreBosses)}`}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {/*
          ⚠️ **여기 있던 두 줄을 지웠다**(2026-10-07) — 사유 줄(20px)과 꼬리말(초기화 시각 ·
             출처 표기, 20px). 발주 지시 *"맨밑에 작은 글씨 삭제"* → 출처는 의무라는 반론
             뒤 *"그것도 다 지워"*. 걷은 50px(간격 포함)은 위 캐릭터 줄이 가져갔다.
             **왜 지워도 되는지와 그 대가**는 이 파일 머리말의 *"없앤 것 1~3"* 에 있다.
             여기에 작은 글씨를 다시 넣기 전에 그 세 문단을 읽을 것 — 세로 예산이 그만큼
             줄어 4번째 캐릭터 줄이 잘린다(`ROW_HEIGHT` 머리말의 예산식).
        */}
      </div>
    </div>
  );
}

export async function GET(
  request: Request,
  { params }: { readonly params: Promise<{ readonly token: string }> },
): Promise<Response> {
  const { token } = await params;
  const now = new Date();

  const claim = verifyShareToken(token, now);
  if (claim === null) return new Response(null, { status: 404 });

  /*
    ★ **일정 링크는 다른 그림이다**(2026-12-28, 발주 지시 *"!일정도 !숙제 처럼 카드형식으로
      공유하게 바꿔줘"*). 토큰의 scope 바이트가 둘을 가르고(`share-token.ts` 머리말 표),
      `claim` 이 `kind` 로 갈리는 합 타입이라 아래 숙제 경로는 숙제 링크만 받는다 —
      일정 링크가 숙제 그림으로 그려지는 일은 컴파일이 막는다.
  */
  if (claim.kind === "schedule") {
    return scheduleCardResponse(request, claim, now);
  }

  /*
    ★ **`buildHomeworkCard` 가 아니라 `fetchRemainingBosses` 를 직접 부른다**(2026-10-08).
      전자는 평문용이라 금액 문턱과 상위 15건으로 **자른 뒤** 캐릭터로 묶고, 그 결과
      머리(전체)와 줄(잘린 것)이 **다른 모집단**에서 나왔다 — 2026-10-08 결함의 본질이다.
      자세한 경위와 규칙은 `buildHomeworkCardViewFromRemaining` 머리말에 있다.
    ⚠️ 조회는 **여전히 한 번**이다. `buildHomeworkCard` 를 그대로 두고 원본 목록만 더
       받아 오면 같은 질의가 두 번 돌고, 두 결과가 갈라질 자리가 생긴다.
  */
  let remaining: RemainingSummary;
  try {
    remaining = await fetchRemainingBosses(getAdminDb(), claim.userId, {
      scope: claim.scope,
    });
  } catch (error) {
    console.error(
      "[s/card.png#GET] 숙제 카드 조회 실패:",
      error instanceof Error ? `${error.name}: ${error.message}` : error,
    );
    return new Response(null, { status: 500 });
  }

  const origin = publicOriginFrom(request.headers, request.url);

  /*
    ★ **남은 보스가 0 이면 박수 카드다**(2026-12-28). 봇은 `!숙제`(주간)와 `!검마`(월간)가 0 일 때
      이 주소를 보낸다(`commands.ts` `handleRemaining`). 판정은 **지금** 한다 — 봇이 0 이라고 본
      뒤에 계획이 붙었으면 아래 목록 그림이 나간다.
    ★ 요약 줄의 숫자는 `!결정석` 과 같은 조회 · 같은 매핑에서 온다(`fetchClapTally` — 세션 없이
      관리자 DB 로 읽는다). ⚠️ 그 한 갈래만 예외(계획 0개 · 이번 주 수익 행 없음 · 이번 달 월간 클리어
      있음 — `fetchClapTally` 머리말). 실패하면 요약 없이 박수만 그린다 — 수익 조회가 죽었다고
      "끝났다"는 사실을 못 그릴 이유는 없고, 숫자를 지어내지도 않는다.
    ★ **전체 요약(`fetchCrystalSummary`)을 부르지 않는다**(2026-12-28). 박수는 그 한 칸만 쓰는데 전체
      요약은 데워진 상태에서도 1.4~2.4초였고, 그 시간이 카톡 미리보기의 그림을 늦췄다(`fetchClapTally`
      머리말).
  */
  if (remaining.items.length === 0) {
    const tally = await fetchClapTally(claim.userId, claim.scope, now).catch(
      (error: unknown) => {
        console.error(
          "[s/card.png#GET] 박수 카드 수익 조회 실패:",
          error instanceof Error ? `${error.name}: ${error.message}` : error,
        );
        return null;
      },
    );
    return clapCardResponse(
      homeworkClapView(claim.scope, tally),
      origin,
      CARD_CACHE_CONTROL,
    );
  }

  const view = buildHomeworkCardViewFromRemaining(remaining, claim.scope, now);

  /*
    폰트와 아이콘은 서로를 기다릴 이유가 없다. 둘 다 실패해도 그림은 나온다
    (`og-assets.ts` — 폰트는 기본 폰트로, 아이콘은 글자 칩으로 떨어진다).
  */
  /*
    ⚠️ 전에는 여기에 `[ATTRIBUTION]` 을 덧붙여 **라틴 출처 한 줄**의 글자까지 서브셋에
       넣었다. 그 줄이 사라졌으므로 덧붙이지 않는다 — 서브셋은 작을수록 폰트 바이트가
       작고, 쓰지 않는 글자를 넣어 둘 이유가 없다. 그림에 나가는 글자는 전부
       `homeworkCardSubsetText` 가 모은다(그쪽 머리말의 규약).
  */
  const [fonts, icons] = await Promise.all([
    loadKoreanOgFonts(homeworkCardSubsetText(view)),
    loadBossIconDataUris(
      origin,
      view.rows
        .slice(0, IMAGE_CHARACTER_ROWS)
        .flatMap((row) =>
          row.bosses.slice(0, IMAGE_ICONS_PER_ROW).map((b) => b.bossDifficultyId),
        ),
    ),
  ]);

  return new ImageResponse(<HomeworkCardImage view={view} icons={icons} />, {
    width: WIDTH,
    height: HEIGHT,
    fonts: fonts.map((font) => ({ ...font })),
    headers: {
      /*
        ───────────────────────────────────────────────────────────────────────
        주소에 토큰이 박혀 있어 URL 단위로 사람이 갈리므로 공용 캐시가 섞일 일이 없다.
        ★ **수명을 5분으로 올리고 `stale-while-revalidate` 를 뺐다**(2026-10-07).
        ───────────────────────────────────────────────────────────────────────
        전제가 바뀌었다. 이제 주소에 `?t=HHmmss` 가 붙어 **한 번 보낼 때마다 주소가
        새것**이므로(`../page.tsx`), 캐시가 쓰이는 경우는 하나로 줄었다 —
        **같은 주소를 두 번 여는 것**(크롤러가 긁고, 사람이 그 카드를 눌러 보고,
        방에 있는 다른 사람이 또 누르는 것). 그건 **한 번의 공유**이고 몇 분 안에
        끝나므로, 같은 그림이 나오는 쪽이 맞고 그때마다 다시 굽는 것은 낭비다
        (한 장에 DB 조회 + 폰트 서브셋 + 아이콘 내려받기가 들어간다).
        - **5분**: 위의 "한 번의 공유" 창을 덮는 가장 짧은 값. 더 늘리지 않은 이유는
          `t` 가 `HHmmss` 라 **24시간마다 같은 값이 돌아온다**는 것 — 어제 21:00:05에
          만든 주소와 오늘 21:00:05에 만든 주소는 글자가 같다. 수명이 길면 그 충돌이
          "어제 그림"으로 나타난다. 5분은 그 지점에서 아득히 멀다.
        - **`stale-while-revalidate` 제거**: 그 지시는 *"낡은 것을 먼저 주고 뒤에서
          갱신하라"*는 뜻이고, 그게 바로 이번에 고친 증상이다. 창이 지났으면 낡은
          그림을 주는 대신 새로 굽는다. 숫자는 보스 한 번 잡을 때마다 바뀐다.
        ★ 값은 `CARD_CACHE_CONTROL` 한 곳이다 — 일정 그림도 같은 근거로 같은 값을 쓴다.
      */
      "cache-control": CARD_CACHE_CONTROL,
    },
  });
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 일정 링크의 그림 — `!일정` (2026-12-28)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 숙제 경로와 **같은 뼈대**다: 토큰이 정한 범위로 한 번 조회 → 표시 모형 → 폰트·아이콘 →
 * `ImageResponse`. 그리는 것은 `schedule-card-image.tsx`, 문자열은 `schedule-card-view.ts` 가
 * 갖는다(서브셋을 한 곳에서 모으려면 그리는 쪽이 문자열을 만들면 안 된다 — 숙제와 같은 규약).
 *
 * - 범위는 **토큰에서 복원한 절대 값**(`claim.range`)이다. 쿼리(`?t=`)는 보지 않는다 —
 *   숙제와 같은 이유(머리말 ⚠️)이고, 무엇보다 크롤러가 자정 뒤에 긁어도 `오늘` 이 하루
 *   밀리지 않는 근거가 이것이다.
 * - 조회 실패는 **500, 본문 없음**. 빈 목록으로 접으면 그림이 *"잡힌 일정 없음"* 을 자신 있게
 *   그린다(`fetchMyRuns` 의 `throwOnError` 머리말).
 * - 담기는 것은 토큰 주인의 런과 **그 사람의 캐릭터**뿐이다(`user_week_runs`). 다른 파티원
 *   이름은 조회하지도 않는다.
 */
async function scheduleCardResponse(
  request: Request,
  claim: ScheduleShareClaim,
  now: Date,
): Promise<Response> {
  let runs: readonly MyRun[];
  try {
    runs = await fetchMyRuns(getAdminDb(), claim.userId, claim.range, {
      throwOnError: true,
    });
  } catch (error) {
    console.error(
      "[s/card.png#GET] 일정 카드 조회 실패:",
      error instanceof Error ? `${error.name}: ${error.message}` : error,
    );
    return new Response(null, { status: 500 });
  }

  const view = buildScheduleCardView(runs, claim.range, now);
  const origin = publicOriginFrom(request.headers, request.url);

  /*
    ★ **다 돌았으면 박수 카드다**(2026-12-28). 봇의 `일정:완료` 갈래와 같은 조건(`allCleared`)이고,
      봇은 그때 이 주소를 보낸다. 이미 깬 캐릭터로 잡힌 일정이 남았거나 잡힌 일정이 아예 없으면
      박수가 아니라 아래 그림(경고 띠 · 빈 상태)이 나간다.
  */
  if (view.allCleared) {
    return clapCardResponse(scheduleClapView(view), origin, CARD_CACHE_CONTROL);
  }

  /* 폰트와 아이콘은 서로를 기다릴 이유가 없다(숙제 경로와 같다). */
  const [fonts, icons] = await Promise.all([
    loadKoreanOgFonts(scheduleCardSubsetText(view)),
    loadBossIconDataUris(origin, scheduleCardIconIds(view)),
  ]);

  return new ImageResponse(<ScheduleCardImage view={view} icons={icons} />, {
    width: WIDTH,
    height: HEIGHT,
    fonts: fonts.map((font) => ({ ...font })),
    headers: { "cache-control": CARD_CACHE_CONTROL },
  });
}
