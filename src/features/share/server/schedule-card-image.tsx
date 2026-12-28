import "server-only";

import { OG_FONT_FAMILY } from "./og-assets";
import { OG_PALETTE as C } from "./og-palette";
import {
  scheduleMoreLabel,
  type ScheduleCardView,
  type ScheduleCardViewBoss,
  type ScheduleCardViewCharacter,
  type ScheduleCardViewGroup,
} from "./schedule-card-view";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * `!일정` 공유 그림 — 1200×630, satori(`next/og`)가 그린다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-12-28): *"!일정도 !숙제 처럼 카드형식으로 공유하게 바꿔줘"*.
 * 봇은 주소만 던지고(`commands.ts` `handleSchedule`), 그림은 카톡 크롤러가 그 주소를 열 때
 * `card.png/route.tsx` 가 이 컴포넌트로 굽는다. 그리는 글자는 전부 `ScheduleCardView` 에서 온다 —
 * 여기서 문자열을 새로 만들면 폰트 서브셋에 빠져 **조용히 빈칸**이 된다(`scheduleCardSubsetText`).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 배치 — 머리 한 줄 · 구분선 · (경고 띠) · 묶음들 · (`외 N개`). 그것뿐이다
 * ─────────────────────────────────────────────────────────────────────────────
 * - 머리: `이번 주 일정 · 남은 일정 3개 · 보스 7개`. 숙제 그림처럼 **한 줄**이고, 폭에 맞춰
 *   글자 크기를 줄인다(`fitHeadFontSize`).
 * - 묶음: 왼쪽 보더(§4 — 상태는 왼쪽 보더 색) + `날짜 시각 범위 · 파티` 한 줄 + 캐릭터마다
 *   `보스 아이콘 줄 + 캐릭터 이름` 한 줄. 옛 평문 `익세 하대 하카 : 무르겨르` 의 그림판이다.
 *   24시간 안에 시작하는 묶음은 **tertiary 주황 보더 + `임박` 칩**(옛 평문의 `⏰`). 빨강은 쓰지 않는다.
 * - 묶음이 적어 세로가 남으면 묶음 치수를 최대 2배로 키우고(헤더는 가로가 허락하는 만큼),
 *   그래도 남는 세로는 본문을 가운데로 놓아 나눈다(`BASE_METRICS` 아래 ★ 배율).
 * - 경고 띠: 이미 깬 캐릭터로 잡힌 일정이 있을 때만. **주황은 면과 아이콘(원)에만**, 글자는 ink(§4).
 * - 넘치면 높이 예산에서 자르고 `외 N개` 를 적는다(`planScheduleCard`). 전부는 착지 화면이 그린다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ **없앤 것 — 넥슨 출처 표기. §1.1 의 의무와 어긋나는 것을 알고 뺐다** (2026-12-28)
 * ─────────────────────────────────────────────────────────────────────────────
 * 처음 설계는 바닥에 `Data based on NEXON Open API` 한 줄(20px)을 두었다 — §1.1 의 출처 생략
 * 예외는 `!숙제` 카드 한 장에 대한 결정이니 새 카드로 넓히지 않는다는 판단이었다.
 * 발주자가 그 위에서 결정했다: ***"출처는 필요없어 어차피 내 웹에서 보는건데"***.
 * 그래서 `!숙제` 카드(`app/s/[token]/card.png/route.tsx` 머리말 *"없앤 것 1"*)와 **같은 예외**로
 * 뺀다.
 * ★ 이 결정이 서는 근거도 숙제와 같다: **착지 화면(`/s/<토큰>`)에는 표기가 그대로 있다.** 이
 *   그림은 그 화면으로 가는 링크의 미리보기다. ⚠️ 그러므로 착지 화면의 표기를 지우면 의무가
 *   통째로 사라진다 — 거기는 손대지 말 것.
 * ★ 뺀 바닥 줄의 세로(34px)는 **본문**으로 돌렸다 — 묶음 넷이 `외 N개` 와 함께 서는 예산이
 *   그 34px 로 성립한다(아래 `BODY_HEIGHT` 예산식). 서브셋에서도 그 문자열을 뺐다.
 * ⚠️ 같은 줄 오른쪽에 두려던 **기간 표기**(`12/24(목) ~ 12/30(수)`)도 함께 빠졌다. 대신 묶음
 *    헤더가 날짜를 **언제나** 적으므로(`formatRunGroupRange(group, null)`) 그림만 보고도 어느 날
 *    일정인지 알 수 있다 — 숙제 그림이 초기화 시각을 지우며 진 위험(*"없앤 것 3"*)은 지지 않는다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 크기의 근거 — 숙제 그림의 실측을 물려받는다
 * ─────────────────────────────────────────────────────────────────────────────
 * 카톡은 1200×630 **전체**를 상자에 맞춰 줄인다(가로를 자르지 않는다 — 숙제 라우트 머리말의
 * 관측). 폭 300px 미리보기면 배율 0.25 다. 숙제 그림은 닉네임 34px(8.5px)에서 *"잘 안보여"* 를
 * 받고 48px 로 올렸다. 이 그림의 글자는 배율 1 에서 **36px**(9px)로 그보다 작다(묶음이 적으면
 * 배율이 최대 2배까지 키운다 — `SCALE_MAX`). 숙제 그림은 캐릭터 한
 * 명이 한 줄이지만 이 그림은 묶음 하나가 **두 줄**(헤더 + 캐릭터)이라, 48px 이면 묶음 셋에서
 * 멈춘다. 묶음 넷을 고른 것은 발주 지시(바닥 줄의 세로를 *"본문(묶음 수)에 돌려라"*)다.
 * ⚠️ *"글씨가 안 보인다"* 는 보고가 오면 되돌릴 곳은 `BASE_METRICS`(배율 1 의 값)이고, 그 대가는
 *    묶음 수다(셋). 예산식이 그 둘을 맞바꾼다 — 한쪽만 고치면 마지막 묶음이 잘린다.
 * ⚠️ **satori 의 상자모형** — `width`/`height` 는 테두리를 포함한다(숙제 라우트 `ROW_HEIGHT` 머리말의
 *    실측). 그래서 묶음 높이를 **명시**하고(`groupHeight`) 그 값으로 예산을 센다. 본문은
 *    `overflow: hidden` 이라 계산이 틀리는 날 넘치지 않고 잘림으로 드러난다.
 */

/**
 * 1200×630 — 숙제 그림과 같은 캔버스. `ImageResponse` 에 넘기는 크기는 라우트의 `WIDTH`/`HEIGHT`
 * 이고, 여기 값은 그 안의 배치를 세는 데만 쓴다(둘이 같아야 한다).
 */
const CANVAS_WIDTH = 1200;
const CANVAS_HEIGHT = 630;

const CANVAS_PADDING = 12;
const CARD_WIDTH = CANVAS_WIDTH - CANVAS_PADDING * 2;
const CARD_HEIGHT = CANVAS_HEIGHT - CANVAS_PADDING * 2;
const CARD_BORDER = 1;
const CARD_PADDING_X = 36;
const CARD_PADDING_TOP = 14;
const CARD_PADDING_BOTTOM = 4;

/** 카드 안쪽 글자 영역 — 1102 × 586. */
const CONTENT_WIDTH = CARD_WIDTH - CARD_BORDER * 2 - CARD_PADDING_X * 2;
const INNER_HEIGHT =
  CARD_HEIGHT - CARD_BORDER * 2 - CARD_PADDING_TOP - CARD_PADDING_BOTTOM;

/** 머리 한 줄. 글자는 폭에 맞춰 56 → 최소 34px. */
const HEAD_HEIGHT = 64;
const HEAD_FONT_MAX = 56;
const HEAD_FONT_MIN = 34;

/** 구분선 2px + 위아래 여백. */
const DIVIDER_HEIGHT = 2;
const DIVIDER_MARGIN_TOP = 4;
const DIVIDER_MARGIN_BOTTOM = 6;

/**
 * 본문 세로 = 586 − 머리 64 − 구분선 12 = **510px**.
 *
 * ─ 예산식 ──────────────────────────────────────────────────────────────────
 *   묶음(캐릭터 1명) = 테두리 2 + 안쪽 여백 6 + 헤더 42 + 캐릭터 줄 60 = **110**
 *   묶음 사이 8 · `외 N개` 줄 = 위 여백 6 + 34 = **40**
 *   → 묶음 넷 + `외 N개` = 4×110 + 3×8 + 40 = **504** ≤ 510 (여유 6)
 *   → 바닥 출처 줄(34px)이 있었다면 본문은 476 이라 셋에서 멈췄다(위 머리말 *"없앤 것"*).
 *   경고 띠가 있으면 44 + 8 = 52 를 먼저 떼어 458 → 묶음 셋 + `외 N개`(386).
 * ★ 위 여백 6 → 14(발주 2026-12-28 *"맨위에 패딩 조금만 넣자"*) — 카톡 미리보기가 그림 위를
 *   조금 잘라 먹어 머리 줄이 위 가장자리에 붙어 보였다. 늘린 8px 은 구분선 위아래(6 → 4,
 *   8 → 6)에서 4px, 카드 아래 여백(8 → 4)에서 4px 을 가져왔다.
 * ⚠️ **본문 510 은 건드리지 않는다.** 504 로 줄여 보니 앞 묶음들이 506 · 508 을 쓰는 경계
 *    구성에서 묶음이 하나 줄고, 전부 들어가는 구성의 배율이 한 칸씩 내려갔다(2026-12-28
 *    교차검증 실측 — 21,840 개 뷰 중 4,255 개가 바뀌었다). 위 여백이 더 필요하면 본문이 아닌
 *    곳에서 가져올 것.
 */
const BODY_HEIGHT =
  INNER_HEIGHT - HEAD_HEIGHT - DIVIDER_MARGIN_TOP - DIVIDER_HEIGHT - DIVIDER_MARGIN_BOTTOM;

const WARNING_HEIGHT = 44;
const WARNING_MARGIN_BOTTOM = 8;
const WARNING_FONT = 26;
/** 경고 띠의 아이콘 — 주황 원. 글리프(⚠)는 서브셋 폰트에 있다는 보장이 없어 도형으로 그린다. */
const WARNING_DOT = 18;

/** 묶음 테두리. 배율과 무관하게 1px 이다(키우면 선만 굵어진다). */
const GROUP_BORDER = 1;

/**
 * 묶음 안 치수 — **배율 1** 의 값이다. 묶음이 적어 세로가 남으면 `fitGroupMetrics` 가 키운다
 * (아래 ★ 배율). 예산식(`BODY_HEIGHT` 머리말)은 이 값으로 센다.
 */
const BASE_METRICS = {
  borderLeft: 8,
  paddingY: 3,
  paddingLeft: 14,
  paddingRight: 12,
  /** 묶음 사이. */
  gap: 8,
  headerHeight: 42,
  rangeFont: 36,
  partyFont: 32,
  /** 시각 범위와 `· 파티` 사이. 이것이 없으면 `22:06· 발벨` 처럼 붙는다. */
  partyGap: 10,
  chipHeight: 34,
  chipFont: 24,
  chipPaddingX: 12,
  chipGap: 14,
  charRowHeight: 60,
  charNameFont: 36,
  iconSize: 54,
  iconGap: 6,
  iconRadius: 10,
  /** 줄임말 칩(아이콘이 없는 보스)의 글자. 숙제 그림의 칩과 같은 결이다. */
  fallbackFont: 22,
  fallbackPaddingX: 10,
  /** 아이콘 줄과 캐릭터 이름 사이. */
  nameGap: 10,
} as const;

type GroupMetrics = { readonly [Key in keyof typeof BASE_METRICS]: number };

/**
 * ★ **배율** — 묶음이 하나둘이면 그림의 3분의 2가 비었다(2026-12-28 첫 렌더 실측: 묶음 하나가
 *   510px 중 110px). 카톡 미리보기는 그림 전체를 0.25배로 줄이므로 빈 세로는 곧 작은 글씨다.
 *   그래서 **전부 들어가는 경우에만** 묶음 치수를 키운다.
 * ★ 상한 **2.0**(2026-12-28 재작업 — 지휘자가 PNG 를 보고 *"본문 세로의 3분의 2가 비어 있다 …
 *   2배 정도까지"*). 처음 상한은 1.5 였고 근거는 "시각 범위가 머리(56px)보다 커지면 위계가
 *   뒤집힌다"였다. 카톡 축소본에서는 위계보다 **읽히는 것**이 먼저라는 판단에 밀렸다.
 * ★ **헤더와 몸통은 따로 키운다**(`HEADER_KEYS`). 시각 범위 한 줄(`12/28(월) 21:30 ~ 22:06`)은
 *   `임박` 칩과 파티 이름까지 한 줄에 서야 해서 가로가 먼저 찬다 — 실측 데이터로 1.5배 근처다.
 *   전부 같은 비율로 묶으면 그 한 줄 때문에 아이콘과 이름까지 1.5배에서 멈춘다. 그래서 헤더는
 *   가로가 허락하는 만큼만, 아이콘 · 캐릭터 줄은 세로가 허락하는 만큼(최대 2배) 키운다.
 * ★ 키운 뒤에도 남는 세로는 본문을 **가운데**로 놓아 나눈다(`ScheduleCardImage`) — 위로 쏠리면
 *   아래가 통째로 빈 것처럼 보인다. 키울 때는 `FIT_MARGIN` 만큼 남겨 마지막 묶음 상자가 카드
 *   아래 테두리에 닿지 않게 한다(첫 재작업 전 `syn-3groups-2chars.png` 에서 거의 닿았다).
 * ⚠️ 접은 것이 있으면(`외 N개`) 배율은 1 이고 본문은 위에서부터다 — 키우면 더 접어야 하고,
 *    그건 거꾸로다.
 */
const SCALE_MAX = 2;
const SCALE_STEP = 0.05;
/** 키울 때 본문에 남기는 세로. 가운데 놓으면 위아래로 12px 씩 숨 쉴 자리가 된다. */
const FIT_MARGIN = 24;

/** 헤더 한 줄(시각 범위 · `· 파티` · `임박` 칩)의 치수 — 몸통과 따로 키운다(위 ★). */
const HEADER_KEYS: ReadonlySet<keyof GroupMetrics> = new Set<keyof GroupMetrics>([
  "headerHeight",
  "rangeFont",
  "partyFont",
  "partyGap",
  "chipHeight",
  "chipFont",
  "chipPaddingX",
  "chipGap",
]);

/** 몸통은 `bodyScale`, 헤더는 `headerScale`(생략하면 같은 값)로 키운 치수. */
function metricsAt(bodyScale: number, headerScale: number = bodyScale): GroupMetrics {
  const scaled: Partial<Record<keyof GroupMetrics, number>> = {};
  for (const key of Object.keys(BASE_METRICS) as (keyof GroupMetrics)[]) {
    const scale = HEADER_KEYS.has(key) ? headerScale : bodyScale;
    scaled[key] = Math.round(BASE_METRICS[key] * scale);
  }
  return scaled as GroupMetrics;
}

const METRICS_1X = metricsAt(1);

/** `1 + step × SCALE_STEP` — 배율을 같은 눈금으로만 고른다(반올림 흔들림 방지). */
function scaleAt(step: number): number {
  return 1 + step * SCALE_STEP;
}

/**
 * 한 캐릭터 줄의 아이콘 상한. 줄 안쪽 폭 1067 − 이름 자리(6자 × 36px ≈ 205 + 간격 16, 넉넉히
 * 260) = 807 → 한 개 60px 이면 13개. 한 묶음에서 한 캐릭터가 도는 보스가 이만큼인 일은 사실상
 * 없지만, 넘치면 앞의 11개 + `+N` 으로 접는다. 배율을 키울 때는 폭 검사(`groupFitsWidth`)가
 * 다시 본다.
 */
const ICONS_PER_ROW_MAX = 12;
/** 한 묶음에 그리는 캐릭터 줄 상한. 넘치면 접고 `캐릭터 외 N명` 을 적는다. */
const CHARS_PER_GROUP_MAX = 3;

const MORE_MARGIN_TOP = 6;
const MORE_HEIGHT = 34;
const MORE_FONT = 30;

function groupHeight(characterRows: number, m: GroupMetrics = METRICS_1X): number {
  return (
    GROUP_BORDER * 2 + m.paddingY * 2 + m.headerHeight + characterRows * m.charRowHeight
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 높이 예산 — 어느 묶음까지 그리나
// ─────────────────────────────────────────────────────────────────────────────

interface PlannedCharacter {
  readonly character: ScheduleCardViewCharacter;
  readonly shownBosses: readonly ScheduleCardViewBoss[];
  readonly moreBosses: number;
}

interface PlannedGroup {
  readonly group: ScheduleCardViewGroup;
  readonly characters: readonly PlannedCharacter[];
}

interface CardPlan {
  readonly groups: readonly PlannedGroup[];
  /** `외 2개 · 캐릭터 외 1명` — 접은 것이 없으면 `null`. */
  readonly moreLabel: string | null;
  /** 묶음을 그릴 치수. 접은 것이 없고 세로가 남으면 배율 1 보다 크다(`fitGroupMetrics`). */
  readonly metrics: GroupMetrics;
}

function planCharacters(
  group: ScheduleCardViewGroup,
  maxRows: number,
): readonly PlannedCharacter[] {
  return group.characters.slice(0, maxRows).map((character) => {
    const count = character.bosses.length;
    const shown = count <= ICONS_PER_ROW_MAX ? count : ICONS_PER_ROW_MAX - 1;
    return {
      character,
      shownBosses: character.bosses.slice(0, shown),
      moreBosses: count - shown,
    };
  });
}

/**
 * 그릴 묶음을 고른다. **시간순 앞에서부터** — 가장 먼저 가야 하는 일정이 언제나 보인다.
 *
 * 1. 전부 들어가면 전부 그린다(`외 N개` 줄도 없다).
 * 2. 아니면 `외 N개` 줄 자리를 남기고 앞에서부터 들어가는 만큼.
 * 3. 첫 묶음 하나도 안 들어가면(캐릭터가 아주 많은 묶음) 그 묶음의 캐릭터 줄을 깎아 넣는다 —
 *    빈 그림보다 낫다.
 * ★ 그림(`ScheduleCardImage`)과 아이콘 내려받기(`scheduleCardIconIds`)가 **같은 계획**을 본다.
 *   따로 세면 그리지도 않을 아이콘을 받거나, 그릴 아이콘을 안 받는다.
 */
function planScheduleCard(view: ScheduleCardView): CardPlan {
  const available =
    BODY_HEIGHT -
    (view.warning === null ? 0 : WARNING_HEIGHT + WARNING_MARGIN_BOTTOM);
  const moreBlock = MORE_MARGIN_TOP + MORE_HEIGHT;

  const rowsOf = (group: ScheduleCardViewGroup) =>
    Math.min(group.characters.length, CHARS_PER_GROUP_MAX);
  /** 앞에서 `count` 개 묶음이 쓰는 세로(사이 간격 포함). */
  const heightOf = (count: number) =>
    view.groups
      .slice(0, count)
      .reduce(
        (sum, group, index) =>
          sum + (index === 0 ? 0 : METRICS_1X.gap) + groupHeight(rowsOf(group)),
        0,
      );

  /*
    ★ 캐릭터를 접는 묶음(`CHARS_PER_GROUP_MAX` 초과)이 있으면 묶음이 전부 들어가도 `캐릭터 외 N명`
      줄이 선다 — 그 줄 자리까지 세야 "전부 들어간다"가 참이다. 본문 510 에서는 그런 구성이 그
      줄을 더해도 최대 508 이라 지금 그림은 바뀌지 않는다(2026-12-28 교차검증 전수 열거). 본문이
      줄어드는 날 아랫줄이 잘리지 않게 하는 장치다.
  */
  const foldsCharacters = view.groups.some(
    (group) => group.characters.length > CHARS_PER_GROUP_MAX,
  );
  let count = view.groups.length;
  if (heightOf(count) + (foldsCharacters ? moreBlock : 0) > available) {
    count = 0;
    while (
      count < view.groups.length &&
      heightOf(count + 1) + moreBlock <= available
    ) {
      count += 1;
    }
  }

  let groups: PlannedGroup[] = view.groups.slice(0, count).map((group) => ({
    group,
    characters: planCharacters(group, rowsOf(group)),
  }));

  const first = view.groups[0];
  if (groups.length === 0 && first !== undefined) {
    const reserve = view.groups.length > 1 ? moreBlock : 0;
    const rows = Math.max(
      1,
      Math.floor((available - reserve - groupHeight(0)) / METRICS_1X.charRowHeight),
    );
    groups = [{ group: first, characters: planCharacters(first, rows) }];
  }

  const hiddenGroups = view.groups.length - groups.length;
  const hiddenCharacters = groups.reduce(
    (sum, planned) => sum + planned.group.characters.length - planned.characters.length,
    0,
  );
  const moreLabel = scheduleMoreLabel(hiddenGroups, hiddenCharacters);
  return {
    groups,
    moreLabel,
    metrics:
      moreLabel === null
        ? fitGroupMetrics(groups, available, view.soonLabel)
        : METRICS_1X,
  };
}

/**
 * 전부 들어간 묶음을 **세로가 허락하는 만큼** 키운다(위 ★ 배율). 몸통 배율을 상한에서 한 칸씩
 * 내리며, 그 배율마다 헤더는 가로가 허락하는 가장 큰 배율(몸통 이하)을 붙이고, 높이(`FIT_MARGIN`
 * 을 남긴)와 캐릭터 줄 폭이 맞는 첫 조합을 고른다. 어느 것도 안 맞으면 배율 1 — 계획이 이미 그
 * 값으로 들어간다는 것을 보장했다.
 */
function fitGroupMetrics(
  groups: readonly PlannedGroup[],
  available: number,
  soonLabel: string,
): GroupMetrics {
  for (let step = Math.round((SCALE_MAX - 1) / SCALE_STEP); step > 0; step -= 1) {
    const m = metricsAt(scaleAt(step), scaleAt(headerStepFor(groups, step, soonLabel)));
    const height = groups.reduce(
      (sum, planned, index) =>
        sum + (index === 0 ? 0 : m.gap) + groupHeight(planned.characters.length, m),
      0,
    );
    if (height > available - FIT_MARGIN) continue;
    if (groups.every((planned) => rowsFitWidth(planned, m))) return m;
  }
  return METRICS_1X;
}

/**
 * 몸통 배율 `bodyStep` 에서 헤더가 가로로 맞는 가장 큰 눈금(몸통 이하). 하나도 안 맞으면 0
 * (배율 1) — 배율 1 은 계획이 이미 성립시킨 값이다.
 */
function headerStepFor(
  groups: readonly PlannedGroup[],
  bodyStep: number,
  soonLabel: string,
): number {
  for (let headerStep = bodyStep; headerStep > 0; headerStep -= 1) {
    const m = metricsAt(scaleAt(bodyStep), scaleAt(headerStep));
    if (groups.every((planned) => headerFitsWidth(planned, m, soonLabel))) {
      return headerStep;
    }
  }
  return 0;
}

/** 묶음 상자 안쪽의 글자 폭. 왼쪽 굵은 보더와 좌우 여백을 뺀 값이다. */
function groupInnerWidth(m: GroupMetrics): number {
  return CONTENT_WIDTH - GROUP_BORDER - m.borderLeft - m.paddingLeft - m.paddingRight;
}

/** 파티 이름이 헤더에서 적어도 보여야 하는 글자 폭(em). 더 길면 말줄임에 맡긴다. */
const PARTY_MIN_VISIBLE_EM = 4;

/**
 * 헤더 한 줄이 이 치수에서 **가로로 잘리지 않는가** — 어림(`estimateEm`)이라 넉넉히 본다.
 * `임박` 칩 + 시각 범위 + `· 파티`(앞 `PARTY_MIN_VISIBLE_EM` 만큼 — 그 뒤는 말줄임)가 안쪽 폭 안.
 * 시각 범위는 잘리면 언제인지 모르게 되므로 말줄임에 기대지 않는다.
 */
function headerFitsWidth(
  planned: PlannedGroup,
  m: GroupMetrics,
  soonLabel: string,
): boolean {
  const chip = planned.group.soon
    ? estimateEm(soonLabel) * m.chipFont + m.chipPaddingX * 2 + 4 + m.chipGap
    : 0;
  const party =
    planned.group.partyName === ""
      ? 0
      : m.partyGap +
        Math.min(estimateEm(`· ${planned.group.partyName}`), PARTY_MIN_VISIBLE_EM) *
          m.partyFont;
  return chip + estimateEm(planned.group.range) * m.rangeFont + party <= groupInnerWidth(m);
}

/**
 * 캐릭터 줄이 이 치수에서 가로로 잘리지 않는가. 얼굴(아이콘이 없으면 줄임말 칩 — 어느 쪽인지
 * 여기서는 모르므로 넓은 쪽) + `+N` + 이름이 안쪽 폭 안. 이름은 잘리면 누구인지 모르게 되므로
 * 말줄임에 기대지 않는다.
 */
function rowsFitWidth(planned: PlannedGroup, m: GroupMetrics): boolean {
  const inner = groupInnerWidth(m);
  return planned.characters.every((row) => {
    const faces = row.shownBosses.reduce(
      (sum, boss) =>
        sum +
        Math.max(
          m.iconSize,
          estimateEm(boss.shortName) * m.fallbackFont + m.fallbackPaddingX * 2,
        ) +
        m.iconGap,
      0,
    );
    const more =
      row.moreBosses > 0
        ? estimateEm(`+${String(row.moreBosses)}`) * m.charNameFont + m.iconGap
        : 0;
    const name = m.nameGap + estimateEm(row.character.characterName) * m.charNameFont;
    return faces + more + name <= inner;
  });
}

/** 그림에 실제로 오르는 보스의 아이콘 열쇠. `loadBossIconDataUris` 에 그대로 넘긴다. */
export function scheduleCardIconIds(view: ScheduleCardView): readonly string[] {
  return planScheduleCard(view).groups.flatMap((planned) =>
    planned.characters.flatMap((character) =>
      character.shownBosses.flatMap((boss) =>
        boss.bossDifficultyId === null ? [] : [boss.bossDifficultyId],
      ),
    ),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 머리 줄 글자 크기
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 글자 폭 어림(em). 숙제 그림의 `estimateHeadEm` 과 같은 방식이고 계수도 같은 실측에서 왔다
 * (한글 1.00 · 숫자 0.60 · 공백 0.30). 묶음 헤더의 `12/28(월) 21:30 ~ 22:06` 에 나오는 좁은
 * 기호(`/():~.,-+`)는 0.45 — 2026-12-28 렌더에서 그 헤더가 36px 로 약 395px(11em)였고, 이
 * 계수로 11.8em 이 나온다(넉넉한 쪽). 나머지(라틴 대문자 등)는 넉넉히 1.0.
 * ⚠️ 렌더 실측이 아니라 어림이다 — 그래서 `nowrap` + `overflow: hidden` 을 남겨, 틀리는 날
 *    줄바꿈이 아니라 잘림으로 드러나게 한다.
 */
function estimateEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    if (/[0-9]/u.test(ch)) em += 0.6;
    else if (ch === " ") em += 0.3;
    else if ("/():~.,-+".includes(ch)) em += 0.45;
    else em += 1;
  }
  return em;
}

/** 구분점 `·` 0.5em + 좌우 여백 0.25em 씩. */
const HEAD_SEPARATOR_EM = 1;

function fitHeadFontSize(segments: readonly string[]): number {
  const em =
    segments.reduce((sum, segment) => sum + estimateEm(segment), 0) +
    HEAD_SEPARATOR_EM * Math.max(0, segments.length - 1);
  const fitted = Math.floor((CONTENT_WIDTH * 0.97) / em);
  return Math.max(HEAD_FONT_MIN, Math.min(HEAD_FONT_MAX, fitted));
}

function Separator({ fontSize }: { readonly fontSize: number }) {
  const pad = Math.round(fontSize * 0.25);
  return (
    <div style={{ display: "flex", color: C.inkMuted, paddingLeft: pad, paddingRight: pad }}>
      ·
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 그림
// ─────────────────────────────────────────────────────────────────────────────

function BossFace({
  boss,
  icons,
  m,
}: {
  readonly boss: ScheduleCardViewBoss;
  readonly icons: ReadonlyMap<string, string>;
  readonly m: GroupMetrics;
}) {
  const dataUri =
    boss.bossDifficultyId === null ? undefined : icons.get(boss.bossDifficultyId);
  if (dataUri === undefined) {
    // 에셋이 없는 보스는 오류가 아니다 — 숙제 그림처럼 줄임말 칩으로 떨어뜨린다.
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: m.iconSize,
          paddingLeft: m.fallbackPaddingX,
          paddingRight: m.fallbackPaddingX,
          marginRight: m.iconGap,
          borderRadius: m.iconRadius,
          backgroundColor: C.primarySubtle,
          color: C.primary,
          fontSize: m.fallbackFont,
          fontWeight: 700,
        }}
      >
        {boss.shortName}
      </div>
    );
  }
  return (
    /*
      satori 는 `next/image` 를 모른다 — `<img>` 가 유일한 수단이고, `src` 는 이미 받아 인라인한
      data URI 라 추가 요청이 없다(`og-assets.ts`).
    */
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={dataUri}
      width={m.iconSize}
      height={m.iconSize}
      alt=""
      style={{
        marginRight: m.iconGap,
        borderRadius: m.iconRadius,
        border: `1px solid ${C.border}`,
      }}
    />
  );
}

function GroupBlock({
  planned,
  soonLabel,
  icons,
  m,
}: {
  readonly planned: PlannedGroup;
  readonly soonLabel: string;
  readonly icons: ReadonlyMap<string, string>;
  /** 묶음 치수 — 그림 전체가 하나의 배율을 쓴다(`CardPlan.metrics`). */
  readonly m: GroupMetrics;
}) {
  const { group } = planned;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        height: groupHeight(planned.characters.length, m),
        backgroundColor: C.background,
        border: `${String(GROUP_BORDER)}px solid ${C.border}`,
        // §4 — 상태는 왼쪽 보더 색이 짊어진다. 임박은 tertiary(면·테두리 램프), 아니면 primary.
        borderLeft: `${String(m.borderLeft)}px solid ${group.soon ? C.tertiary : C.primary}`,
        borderRadius: 12,
        paddingTop: m.paddingY,
        paddingBottom: m.paddingY,
        paddingLeft: m.paddingLeft,
        paddingRight: m.paddingRight,
      }}
    >
      {/* 헤더 — `12/31(수) 21:00 ~ 22:00 · 림흉발벨3인`. 옛 평문 `groupHeader` 와 같은 표기다. */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          height: m.headerHeight,
          overflow: "hidden",
          whiteSpace: "nowrap",
        }}
      >
        {group.soon ? (
          /*
            옛 평문의 `⏰` 자리. 칩 글자는 `chip-soon-fg`(자기 배경 위 4.62:1, 칩 글자 전용 램프)라
            §4 의 "주황 글자 금지"는 문장에 대한 규칙이고 상태 칩은 앱 전체가 같은 쌍을 쓴다
            (`StatusChip` `soon`).
          */
          <div
            style={{
              display: "flex",
              alignItems: "center",
              flexShrink: 0,
              height: m.chipHeight,
              paddingLeft: m.chipPaddingX,
              paddingRight: m.chipPaddingX,
              marginRight: m.chipGap,
              borderRadius: 9999,
              backgroundColor: C.chipSoonBg,
              border: `2px solid ${C.chipSoonBorder}`,
              color: C.chipSoonFg,
              fontSize: m.chipFont,
              fontWeight: 700,
            }}
          >
            {soonLabel}
          </div>
        ) : null}
        <div
          style={{
            display: "flex",
            flexShrink: 0,
            color: C.ink,
            fontSize: m.rangeFont,
            fontWeight: 700,
          }}
        >
          {group.range}
        </div>
        {group.partyName === "" ? null : (
          <div
            style={{
              display: "flex",
              flexShrink: 1,
              minWidth: 0,
              marginLeft: m.partyGap,
              overflow: "hidden",
              whiteSpace: "nowrap",
              textOverflow: "ellipsis",
              color: C.inkLabel,
              fontSize: m.partyFont,
              fontWeight: 700,
            }}
          >
            {`· ${group.partyName}`}
          </div>
        )}
      </div>

      {planned.characters.map((row) => (
        <div
          key={row.character.characterName}
          style={{
            display: "flex",
            alignItems: "center",
            height: m.charRowHeight,
            overflow: "hidden",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>
            {row.shownBosses.map((boss) => (
              <BossFace key={boss.runId} boss={boss} icons={icons} m={m} />
            ))}
            {row.moreBosses > 0 ? (
              <div
                style={{
                  display: "flex",
                  marginRight: m.iconGap,
                  color: C.primary,
                  fontSize: m.charNameFont,
                  fontWeight: 700,
                }}
              >
                {`+${String(row.moreBosses)}`}
              </div>
            ) : null}
          </div>
          <div
            style={{
              display: "flex",
              flexShrink: 1,
              minWidth: 0,
              marginLeft: m.nameGap,
              overflow: "hidden",
              whiteSpace: "nowrap",
              color: C.ink,
              fontSize: m.charNameFont,
              fontWeight: 700,
            }}
          >
            {row.character.characterName}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ScheduleCardImage({
  view,
  icons,
}: {
  readonly view: ScheduleCardView;
  readonly icons: ReadonlyMap<string, string>;
}) {
  const plan = planScheduleCard(view);
  const headSegments =
    view.emptyMessage === null
      ? [view.title, view.headCountLabel, view.headBossLabel]
      : [view.title];
  const headFontSize = fitHeadFontSize(headSegments);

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
          height: CARD_HEIGHT,
          display: "flex",
          flexDirection: "column",
          backgroundColor: C.surface,
          border: `${String(CARD_BORDER)}px solid ${C.border}`,
          borderRadius: 18,
          paddingLeft: CARD_PADDING_X,
          paddingRight: CARD_PADDING_X,
          paddingTop: CARD_PADDING_TOP,
          paddingBottom: CARD_PADDING_BOTTOM,
        }}
      >
        {/*
          머리 — `이번 주 일정 · 남은 일정 3개 · 보스 7개`. 색을 나눠 어디까지가 무엇인지 말한다:
          범위는 ink, 남은 일정 수는 primary(이 그림의 주인공), 보스 수는 ink-label. 남은 것이
          없으면 범위만 서고 본문이 이유를 말한다.
        */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            width: CONTENT_WIDTH,
            height: HEAD_HEIGHT,
            flexShrink: 0,
            overflow: "hidden",
            whiteSpace: "nowrap",
            fontSize: headFontSize,
            fontWeight: 700,
            lineHeight: 1,
          }}
        >
          <div style={{ display: "flex", color: C.ink }}>{view.title}</div>
          {/* 조각마다 조건을 따로 건다 — satori 에서 Fragment 동작에 기대지 않는다. */}
          {view.emptyMessage === null ? <Separator fontSize={headFontSize} /> : null}
          {view.emptyMessage === null ? (
            <div style={{ display: "flex", color: C.primary }}>{view.headCountLabel}</div>
          ) : null}
          {view.emptyMessage === null ? <Separator fontSize={headFontSize} /> : null}
          {view.emptyMessage === null ? (
            <div style={{ display: "flex", color: C.inkLabel }}>{view.headBossLabel}</div>
          ) : null}
        </div>

        <div
          style={{
            height: DIVIDER_HEIGHT,
            flexShrink: 0,
            backgroundColor: C.border,
            marginTop: DIVIDER_MARGIN_TOP,
            marginBottom: DIVIDER_MARGIN_BOTTOM,
          }}
        />

        {/*
          본문 — 예산은 `BODY_HEIGHT` 머리말. 넘치면 잘림으로 드러나게 가둔다.
          ★ 전부 들어갔으면 **세로 가운데**(배율 머리말 ★). 키우고도 남는 세로를 위아래로 나눠,
            묶음이 위로 쏠려 아래가 통째로 빈 그림이 되지 않게 한다. 접은 것(`외 N개`)이 있으면
            위에서부터다 — 가장 먼저 가야 하는 일정이 맨 위에 와야 한다.
        */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent:
              view.emptyMessage === null && plan.moreLabel === null ? "center" : "flex-start",
            height: BODY_HEIGHT,
            flexShrink: 0,
            overflow: "hidden",
          }}
        >
          {view.warning === null ? null : (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                flexShrink: 0,
                height: WARNING_HEIGHT,
                marginBottom: WARNING_MARGIN_BOTTOM,
                paddingLeft: 14,
                paddingRight: 14,
                borderRadius: 10,
                backgroundColor: C.chipSoonBg,
                border: `1px solid ${C.chipSoonBorder}`,
                borderLeft: `8px solid ${C.tertiary}`,
                overflow: "hidden",
                whiteSpace: "nowrap",
              }}
            >
              {/* 아이콘 — 주황 원. 주황은 면과 아이콘에만 쓴다(§4). */}
              <div
                style={{
                  display: "flex",
                  flexShrink: 0,
                  width: WARNING_DOT,
                  height: WARNING_DOT,
                  marginRight: 12,
                  borderRadius: 9999,
                  backgroundColor: C.tertiary,
                }}
              />
              {/* 글자는 ink — 주황 글자는 어느 테마에서도 AA 에 못 미친다(§4). */}
              <div
                style={{
                  display: "flex",
                  color: C.ink,
                  fontSize: WARNING_FONT,
                  fontWeight: 700,
                }}
              >
                {view.warning}
              </div>
            </div>
          )}

          {view.emptyMessage === null ? (
            plan.groups.map((planned, index) => (
              <div
                key={planned.group.key}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  flexShrink: 0,
                  marginTop: index === 0 ? 0 : plan.metrics.gap,
                }}
              >
                <GroupBlock
                  planned={planned}
                  soonLabel={view.soonLabel}
                  icons={icons}
                  m={plan.metrics}
                />
              </div>
            ))
          ) : (
            /*
              빈 상태 — 오류가 아니다. 봇은 남은 일정이 있을 때만 링크를 보내지만 크롤러가 긁는
              사이에 마지막 보스가 잡히면 이 갈래가 실제로 그려진다.
            */
            <div style={{ display: "flex", flexDirection: "column", paddingTop: 12 }}>
              <div style={{ display: "flex", color: C.ink, fontSize: 44, fontWeight: 700 }}>
                {view.emptyMessage}
              </div>
              {view.clearedSummary !== null || view.emptyDetail !== null ? (
                <div
                  style={{
                    display: "flex",
                    marginTop: 14,
                    color: C.inkLabel,
                    fontSize: 32,
                    fontWeight: 700,
                  }}
                >
                  {view.clearedSummary ?? view.emptyDetail}
                </div>
              ) : null}
            </div>
          )}

          {plan.moreLabel !== null && view.emptyMessage === null ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                flexShrink: 0,
                height: MORE_HEIGHT,
                marginTop: MORE_MARGIN_TOP,
                color: C.inkLabel,
                fontSize: MORE_FONT,
                fontWeight: 700,
              }}
            >
              {plan.moreLabel}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
