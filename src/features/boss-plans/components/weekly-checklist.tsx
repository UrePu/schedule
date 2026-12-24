"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Hourglass,
  KeyRound,
  ListChecks,
  Pencil,
  RefreshCw,
  TriangleAlert,
  User,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";

import {
  BOSS_DIFFICULTY_BORDER_T,
  BOSS_DIFFICULTY_LABEL,
  BossIcon,
  MesoAmount,
  hasBossIcon,
  Numeric,
  NumericText,
  describeSnapshotFreshness,
  formatKstFull,
} from "@/components/domain";
import {
  crystalShareMeso,
  NO_CRYSTAL_LABEL,
} from "@/features/schedule/lib/crystal";
import { getBossEntryMap, getBossShortName } from "@/lib/boss-master";
import {
  collapseToOnePlanPerBoss,
  otherClearedDifficulty,
} from "@/lib/domain/same-boss-clear";
import { withJosa } from "@/lib/text/josa";
import {
  Button,
  Card,
  CardOverline,
  CardTitle,
  EmptyState,
  ErrorState,
  Skeleton,
  SkeletonGroup,
  useToaster,
} from "@/components/ui";
import { CredentialDialogButton } from "@/features/auth/components";
import { CharacterPickerTrigger } from "@/features/characters/components";
import { dbQueryOptions, queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";

import { fetchWeeklyChecklist, setPlanClear } from "../data";
import { resolvePlanConflictState } from "../lib/plan-conflict";
import { withPlanClearToggle } from "../lib/plan-optimistic";
import {
  formatRefreshAllLabel,
  formatSyncFailure,
  SYNC_LOCKED_REASON,
} from "../lib/sync-failure-message";
import {
  missingKeyNotice,
  useSchedulerAutoSync,
} from "../lib/use-scheduler-auto-sync";
import type {
  CharacterBossPlan,
  CharacterChecklist,
  SetPlanClearInput,
} from "../types";
import { SyncButton, useFocusReturn } from "./sync-button";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 대시보드 첫 화면 — 주간 체크리스트 (CLAUDE.md §1.1.1)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주자 요구: *"제일 중요한 주간 숙제 리스트가 대시보드에 떠야 함. 보스 0/12 해서
 * 클리어 하지 않은 보스들 주르륵."* 그리고 2026-08-18 의 재요구:
 * *"너무 빈칸이 많아서 자리 차지가 많아. 윗칸 보스 12 = 4 * 3 배치로 변경해
 * 이미지 / 보스이름 세로 카드로 구분. 이미 클리어 한것도 표시하는데 클리어하면
 * 슬래쉬 처리 해줘 색 회색으로 바꿔주고."*
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 이 화면이 지키는 네 가지
 * ─────────────────────────────────────────────────────────────────────────────
 * 1. **이번 주 12칸을 통째로 보여 준다.** 주간 보스 상한이 12(§1)라 4열 × 3행이면
 *    "이번 주 전체"가 한 화면에 들어온다. 잡은 보스도 칸을 지키되 **취소선 + 회색**으로
 *    죽여서, 목록은 여전히 *남은 것*이 먼저 눈에 들어오는 할 일 목록으로 읽힌다.
 *    가로 행이었을 때는 보스 하나가 폭 전체를 먹어 3개만 남아도 카드가 세로로 길어졌고,
 *    캐릭터가 여러 명이면 대시보드가 끝없이 늘어졌다.
 * 2. **섹션은 캐릭터마다 하나다.** 12개 상한이 **캐릭터당**이라(§1) 합치면 의미가 사라진다.
 * 3. **12 카운터에는 주간 보스만 들어간다.** 월간(검은 마법사)은 **구획을 따로 둬서**
 *    카운터 밖임을 자리로 말한다 — 칸마다 배지를 다는 방식은 12칸 그리드에서 글자만
 *    빽빽해져서 뺐다(발주자 지시). 판정은 뷰의 `countsTowardWeeklyLimit` 을 그대로 읽고
 *    여기서 cycle 을 다시 판정하지 않는다.
 *    ★ **일간 보스는 앱 범위 밖이다**(2026-08-18, `@/lib/domain/boss-scope`).
 *      서버 쿼리에서 이미 빠지므로 이 화면에 "일간"이라는 말이 나올 자리가 없다.
 * 4. **진행률을 다시 계산하지 않는다.** `보스 10/12` 는 넥슨이 준 값이고,
 *    `weeklyOverLimit` / `weeklySlotsRemaining` 은 뷰가 낸 값이다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 갱신 경로가 **셋**이다 (§1.1.1)
 * ─────────────────────────────────────────────────────────────────────────────
 * - **진입 시 자동 1회** — `useSchedulerAutoSync`. 마지막 호출이 넥슨 지연 창(15분) 안인
 *   캐릭터는 **건너뛴다.** 렌더를 막지 않고, 실패해도 저장된 데이터로 계속 뜬다.
 * - **전체 갱신 버튼** — 같은 훅이다. 서버 캐시를 건너뛰고 키가 있는 캐릭터를 전부 부른다.
 * - **카드별 새로고침 버튼** — 가드를 우회한다. "방금 잡았으니 지금 갱신"이 필요하기
 *   때문이다.
 * 다만 **초당 5콜 한도는 아무도 우회하지 못한다** — 셋 모두 페이서를 지나고, 하나가 도는
 * 동안 나머지는 시작하지 않는다(같은 캐릭터를 두 번 부르지 않기 위해서다).
 */

/**
 * 그리드 열 수. **6열 고정**이다.
 *
 * 발주 지시(2026-08-27, 레퍼런스 화면과 함께): *"이번주 수익쪽 UI 가시성 고려해서
 * 해달라고 세로는 이런느낌이 좋아보이긴하는데"* — 보여 준 화면은 아이콘만 촘촘히
 * 깔고 잡은 것에 체크를 얹은 격자였다.
 *
 * ★ 12(주간 상한, §1)의 **약수를 유지한다** — 4×3. 8열로 가면 12가 8+4 로 갈려
 *   "12칸 = 이번 주 전부"라는 덩어리 읽기가 깨진다.
 * ★ 6열이었다가 **4열로 돌아왔다**(2026-08-27 발주 지시: *"좀 직사각형으로 만들어서
 *   크기 맞추고 옆에 사람모양 이모티콘"*). 정사각 칸은 인원 표시를 넣을 가로 여유가
 *   없었다 — 44px 안에 40px 아이콘이 꽉 차 배지를 그림 위에 얹는 수밖에 없었고,
 *   그게 "쓸데없이 생겼다"의 원인이었다. 가로로 늘리면 아이콘 옆에 자리가 생긴다.
 * ★ 세로 비용: 이름 2줄짜리 세로 카드(86px) × 3행 = 258px → 직사각 칸(56px) × 3행 =
 *   168px. 6열(112px)보다는 늘지만 원래의 65% 다.
 * ★ **뷰포트가 아니라 카드 폭을 본다**(컨테이너 쿼리). 예전 규칙은 "반응형으로 바꾸지
 *   않는다 — 폭마다 열이 달라지면 같은 12칸이 화면마다 다른 모양이 된다"였는데, 그
 *   규칙이 지키려던 것은 **같은 크기의 카드는 같은 모양**이라는 쪽이다. 카드는 1·2·3단
 *   으로 놓이므로 뷰포트가 같아도 카드 폭은 다르고, 뷰포트를 보는 순간 오히려 그 규칙이
 *   깨진다. 카드 폭을 보면 **어디에 놓이든 폭이 같으면 모양도 같다.**
 * ★ 칸 하나의 내용은 아이콘 40px(+ 인원 열 28px)이라 **칸이 ~70px 을 넘으면 남는 폭이
 *   전부 여백**이 된다 — 발주자가 두 번 지적한 "가로 여백이 너무 크다"가 그것이다.
 *   그래서 카드가 넓어지는 만큼 열을 늘려 칸 크기를 ~70px 근처로 붙들어 둔다:
 *     · ~352px 미만(모바일 1단) → **4열**  · ~352px 이상 → **5열**
 *     · ~416px 이상(3단 데스크탑) → **6열** (주간 12칸이 정확히 두 줄)
 */
const WEEKLY_GRID_COLUMNS =
  "grid-cols-4 @[22rem]:grid-cols-5 @[26rem]:grid-cols-6";

/**
 * 칸 공통 뼈대 — **아이콘 한 칸.**
 *
 * 이름 줄을 뺐다(2026-08-27). 이름은 `title` 과 낭독기 전용 텍스트로 **언제나** 남으므로
 * 정보가 사라지는 것이 아니라 **자리를 옮긴** 것이다. 12칸을 이름까지 달아 그리면
 * 카드가 글자밭이 되고, 정작 "무엇이 남았나"를 아이콘 모양으로 훑는 눈이 글자에 걸린다.
 *
 * ⚠️ **아이콘이 없는 보스는 이름을 글자로 그린다**(`BossCell` 참고). 54/85 만 아이콘이
 *    있어서(`boss-icon-manifest`), 이름을 통째로 빼면 나머지는 실루엣 여러 개가 되어
 *    서로 구분되지 않는다. 밀도를 위해 식별을 버리지는 않는다.
 *
 * 크기: **높이 48px 고정 · 폭은 열이 정한다**(직사각).
 *
 * ★ 2026-08-27 2차 조정(발주 지시: *"크기 두배. 직사각형 크기도 좀 줄이고 보스 사진 옆
 *   여백 1/5로 줄여"*):
 *     · 높이 56 → **48px**
 *     · 아이콘 옆 간격 `gap-1`(4px) → **`gap-px`(1px)** = 1/4.
 *     · 좌우 안쪽 여백 `px-1` → **없앴다**(3차 조정: *"가로 여백이 너무 크다"*).
 *       실측: 칸 71px 에 아이콘 40 + 간격 1 + 인원 2열 28 = **69px** 라 양옆 1px 씩만
 *       남는다. 여백을 지운 것이 아니라 **내용이 칸을 채우게** 만든 것이다.
 *     · 인원 글리프 7 → **14px**(두 배)
 * ★ **아이콘 영역에 `flex-1` 을 주지 않는다.** 그게 화면에서 보이던 여백의 진짜 원인이다 —
 *   남는 폭을 아이콘 칸이 다 먹고 그 안에서 가운데 정렬되니, 그림과 인원 사이가 벌어졌다.
 *   둘 다 `shrink-0` 으로 두고 **칸 전체를 가운데 정렬**하면 남는 폭이 바깥으로 간다.
 * 높이를 **고정**하는 이유: 칸마다 내용(아이콘 / 글자 / 인원 수)이 달라도 행이
 * 들쭉날쭉하면 12칸이 한 덩어리로 안 읽힌다.
 */
const CELL_BASE =
  "relative flex h-12 min-w-0 items-center justify-center gap-px rounded-md border";

/**
 * 12칸 그리드의 한 칸 — **세로 카드**(위 아이콘 / 아래 이름).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 난이도는 **상단 4px 보더**로 옮겼다 (§4)
 * ─────────────────────────────────────────────────────────────────────────────
 * §4 의 규칙은 "난이도를 보더 색으로 인코딩한다"이지 "왼쪽이어야 한다"가 아니다.
 * 폭이 100px 남짓인 세로 카드에서 좌측 4px 은 아이콘 옆에 눌려 거의 읽히지 않으므로,
 * 같은 램프를 **카드 폭 전체를 쓰는 상단**으로 옮겼다(`BOSS_DIFFICULTY_BORDER_T`).
 * 아이콘 자체의 1px 링(`BossIcon` 이 이미 그린다)이 보조 채널로 함께 남아 5단계가
 * 두 겹으로 구분된다. 그리고 색은 언제나 보조다 — 표시명이 `하드 최초의 대적자` 처럼
 * 난이도를 **글자로** 싣고 있다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 클리어 표시 — **취소선 + `ink-muted`**
 * ─────────────────────────────────────────────────────────────────────────────
 * 회색은 `ink-placeholder` 가 아니라 `ink-muted` 다. §4 가 "사용자가 읽어야 하는 글자는
 * `ink-muted` 이상"이라고 못박았고, 잡은 보스의 이름도 **무엇을 잡았는지 알아보려고
 * 읽는 글자**다. 실제 렌더되는 조합(`bg-background` 위 12px)의 대비는
 * 라이트 4.63:1 · 다크 9.67:1 로 양쪽 다 AA(4.5:1)를 넘는다.
 * 아이콘은 `grayscale opacity-60` 으로 죽이되 형태는 그대로 남겨 무엇인지 알아볼 수 있다.
 * 취소선은 **색이 아닌 채널**이라 색각 이상에서도 클리어 여부가 전달되고, 화면 낭독기에는
 * `sr-only` 로 한 번 더 말한다(취소선은 낭독되지 않는 경우가 많다).
 *
 * 🖼️ 아이콘은 `BossIcon` 이 그린다. 파일명 규칙과 폴백은 전부 그 컴포넌트 안에 있다 —
 *    아이콘이 없는 보스는 실루엣으로 떨어지며 **오류가 아니다**(§2.1.1 초상화 규약).
 *
 * ✂️ 이름이 길다(`익스트림 검은 마법사`). 2줄까지 허용하고 그 이상은 잘라내되,
 *    `title` 로 전체 이름을 항상 보장한다 — 무슨 보스인지 알 수 없게 되면 안 된다.
 */
/** 아이콘이 없을 때 칸에 그릴 글자. 줄임말이 없으면 표시명 그대로(잘려도 title 이 받쳐 준다). */
/** 그릴 사람 아이콘의 인덱스 목록. `max_party` 상한(6)에서 자른다. */
function partyGlyphIndexes(partySize: number): readonly number[] {
  return Array.from(
    { length: Math.min(Math.max(partySize, 1), 6) },
    (_, i) => i,
  );
}

function shortNameOf(plan: CharacterBossPlan): string {
  return getBossShortName(plan.bossDifficultyId) ?? plan.bossDisplayName;
}

/**
 * 칸 하나 = **버튼**이다 (발주 지시 2026-08-31: *"이번주 현황에서 클릭하면 클리어 판정
 * 되게 해줘"*).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 왜 체크박스가 아니라 칸 전체인가
 * ─────────────────────────────────────────────────────────────────────────────
 * 칸이 48px 높이에 폭 ~70px 다. 여기에 체크박스를 따로 얹으면 누를 곳이 12×12px 이 되어
 * 모바일에서 못 누른다. 칸 전체가 과녁이면 44px 권장치를 넘고, 이미 칸 전체가 "그 보스"를
 * 뜻하고 있으므로 뜻도 맞는다.
 *
 * ★ **`aria-pressed` 로 상태를 말한다.** 눌린 버튼 = 잡은 보스. 낭독기에는 보스 이름과
 *   `클리어함` 이 이미 들어 있으므로 토글이라는 사실만 더한다.
 * ★ 저장 중에는 `disabled` + `cursor-wait`. 낙관적 갱신이 이미 화면을 바꿔 놓았으므로
 *   스피너로 덮지 않는다 — 덮으면 방금 바뀐 체크가 가려져 눌렸는지 알 수 없다.
 */
function BossCell({
  plan,
  onToggleClear,
  pending,
}: {
  readonly plan: CharacterBossPlan;
  readonly onToggleClear: (input: {
    readonly bossDifficultyId: string;
    readonly cleared: boolean;
  }) => void;
  readonly pending: boolean;
}) {
  /*
    ★ **형제로 끝남**(`clearedBySibling`) — 같은 보스를 두 난이도로 계획해 둔 캐릭터에서
      클리어 하나는 계획 하나에만 귀속된다(뷰 머리말 "귀속 규칙"). 나머지 칸은 체크를 얹지
      않는다(12칸에서 클리어가 두 번 보이면 안 된다). 흐리게 두고 누를 수 없게 한다 —
      누르면 해제가 귀속받은 쪽의 클리어까지 눕혀 버린다. 고칠 곳은 귀속받은 칸이다.
  */
  const bySibling = plan.clearedBySibling;
  const cleared = plan.isCleared && !bySibling;
  /*
    ★ 같은 보스의 **다른 난이도**로 깼으면 그 계획도 끝난 것이다(발주자 2026-10-26,
      `@/lib/domain/same-boss-clear`). 칸은 작아서 그림 위에 글자를 얹지 않고, 툴팁과
      낭독기 문구로만 "노멀로 클리어함"이라고 말한다. 해제는 그 클리어를 눕힌다
      (`setPlanClear` 가 같은 보스·같은 주기의 행까지 찾는다).
  */
  const otherTier = otherClearedDifficulty(plan);
  const clearedText =
    otherTier === null
      ? "클리어함"
      : `${withJosa(BOSS_DIFFICULTY_LABEL[otherTier], "으로/로")} 클리어함`;

  /*
   * ★ `plan.hasConflict` 를 그대로 읽지 않는다 — `/boss-plans` 와 **같은 함수**로
   *   최신성을 가른다(`lib/plan-conflict.ts`). 한 곳만 고치면 화면마다 다른 판정이
   *   보이게 되고, 그게 원래 고치려던 문제다.
   */
  const conflictState = resolvePlanConflictState(plan);

  const titleParts = [plan.bossDisplayName];
  // 인원수는 언제나 있다 — `default_party_size` 가 NOT NULL DEFAULT 1 이다(2026-08-19).
  titleParts.push(`${plan.defaultPartySize}인`);
  if (cleared) titleParts.push(clearedText);
  if (bySibling) titleParts.push("같은 보스의 다른 계획으로 끝남");
  // `pending`(게임 반영 대기)은 칸에 아무 흔적도 남기지 않는다 — 정상 상태다.
  if (conflictState === "diverged") titleParts.push("인게임 목록과 다름");
  if (!plan.released) titleParts.push("미출시");
  if (!bySibling) titleParts.push(cleared ? "눌러서 클리어 해제" : "눌러서 클리어");

  return (
    <li className="min-w-0">
      <button
        type="button"
        title={titleParts.join(" · ")}
        aria-pressed={cleared}
        disabled={pending || bySibling}
        onClick={() => {
          onToggleClear({
            bossDifficultyId: plan.bossDifficultyId,
            cleared: !cleared,
          });
        }}
        className={cn(
          CELL_BASE,
          "w-full border-t-4 border-border bg-background",
          BOSS_DIFFICULTY_BORDER_T[plan.difficulty],
          // 200ms 미만(§4). 색만 바꾼다 — 12칸이 눌릴 때마다 움직이면 격자가 흔들린다.
          "transition-colors hover:bg-hover-surface",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
          pending && "cursor-wait opacity-60",
          bySibling && "cursor-not-allowed opacity-40",
        )}
      >
        {/*
          ── 아이콘 영역 ──────────────────────────────────────────────────────
          클리어 오버레이를 **여기 안에** 둔다. 칸 전체(`li`)에 걸면 옆의 인원 아이콘까지
          덮어 흐려지고, 체크도 그림이 아니라 칸 한가운데에 앉아 아이콘과 어긋난다.
          덮는 대상은 **그림**이지 칸이 아니다.
        */}
        <span className="relative flex min-w-0 shrink-0 items-center justify-center">
          {/*
            아이콘이 있으면 그림만, 없으면 **줄임말 글자**. 54/85 만 아이콘이 있어서
            (`boss-icon-manifest`) 없는 쪽까지 실루엣으로 두면 서로 구분되지 않는다 —
            밀도를 위해 식별을 버리지 않는다(`CELL_BASE` 머리말).
          */}
          {hasBossIcon(plan.bossDifficultyId) ? (
            <BossIcon
              bossDifficultyId={plan.bossDifficultyId}
              difficulty={plan.difficulty}
              size="md"
              className={cleared || bySibling ? "opacity-40 grayscale" : undefined}
            />
          ) : (
            <span
              className={cn(
                "line-clamp-2 px-0.5 text-center text-overline leading-tight",
                cleared
                  ? "text-ink-placeholder line-through"
                  : "text-ink-label",
              )}
            >
              {shortNameOf(plan)}
            </span>
          )}

          {/*
            ── 클리어 = **체크 오버레이** ────────────────────────────────────
            이름 줄이 사라지면서 취소선을 걸 자리도 함께 사라졌다. 그래서 그림 위에 체크를
            얹는다.
            ★ 색만으로 말하지 않는다(§4) — 그림이 `grayscale opacity-40` 으로 죽고,
              체크라는 **형태**가 얹히며, 낭독기에 `클리어함` 이 읽힌다. 세 채널이다.
            ★ 초록은 글리프에만. 칸을 통째로 칠하면 12칸 중 절반이 초록이라 **남은 것이
              오히려 안 보인다.**
          */}
          {cleared ? (
            <span
              aria-hidden
              className="absolute inset-0 flex items-center justify-center rounded-sm bg-surface/45"
            >
              <Check size={20} strokeWidth={3.5} className="text-success" />
            </span>
          ) : null}
        </span>

        <span className="sr-only">
          {plan.bossDisplayName}
          {cleared ? ` ${clearedText}` : ""}
          {bySibling ? " 같은 보스의 다른 계획으로 끝남" : ""}
        </span>

        {/*
          ── 인원 = 초록 사람 아이콘, **2열 고정 · 2인 이상일 때만** ──────────
          발주 지시(2026-08-27): *"옆에 사람모양 이모티콘 작게 초록색으로 인원수 만큼
          표시"* · *"인원수도 6명이니까 가로로 2명까지 해서 2x3 으로 해"*.

          숫자 배지(`2`)를 그림 위에 얹던 방식을 버렸다. 44px 정사각 칸에서는 얹는 것
          말고 방법이 없었는데, 그림 위의 숫자는 **그림도 숫자도 잘 안 읽혔다.**
          칸을 직사각으로 늘려 **옆자리**를 만들고 거기에 쌓는다. 개수 자체가 값이라
          **세는 순간 답이 나온다** — `2` 를 읽고 "2인이구나"로 옮기는 단계가 없다.

          ★ **1인이면 아예 그리지 않는다**(발주 지시 2026-08-27: *"이건또 뭐야"*).
            `default_party_size` 는 대부분 비어 있고, 저장소가 그것을 `1` 로 메운다
            (`boss-plan-repo.ts:367`). 그래서 인원을 한 번도 정하지 않은 계획까지
            "1인" 이라고 단정하며 점을 하나씩 찍고 있었다 — 13칸 전부에 외톨이 점이
            찍히니 뜻은 없고 폭만 먹는다. **미설정과 진짜 1인을 화면에서 구분할 수
            없으므로, 셀 것이 없을 때는 말하지 않는 쪽이 맞다**(§0.3 — 없는 값을
            0/1 로 지어내지 않는다). 2인 이상, 즉 사용자가 실제로 정한 값에서만 뜬다.
          ★ 폭을 **28px 로 고정**한다(2 × 14px). 인원수마다 열 수가 달라지면 칸마다
            그림 위치가 흔들려 12칸이 들쭉날쭉해 보인다.
          ★ **위에서부터 `1 2 / 3 4 / 5 6`**. 세로 가운데 정렬이면 2~3인일 때 글리프가
            칸 중앙에 떠 시작 높이가 칸마다 달라 보인다. `content-start` 로 첫 줄을
            칸 위에 붙인다.
          ★ 색은 발주 지시대로 초록이다. §4 에서 초록은 성공을 뜻하지만 이 칸에는
            성공/실패 축이 없어(클리어는 체크 오버레이가 따로 말한다) 뜻이 겹치지 않는다.
          ★ 색만으로 말하지 않는다 — 낭독기에는 `N인 기준` 이 그대로 읽힌다.
        */}
        {plan.defaultPartySize > 1 ? (
          <>
            <span
              aria-hidden
              className="grid h-full w-7 shrink-0 grid-cols-2 content-start justify-items-center pt-0.5"
            >
              {partyGlyphIndexes(plan.defaultPartySize).map((index) => (
                <User
                  key={index}
                  size={14}
                  strokeWidth={2.5}
                  className="text-success"
                />
              ))}
            </span>
            <span className="sr-only">{plan.defaultPartySize}인 기준</span>
          </>
        ) : null}

        {/*
          상태 표식은 **모서리 한 자리**만 쓴다. 칸이 좁아 배지를 그리면 이름 자리를 먹는다.
          색은 §4 대로 tertiary orange — red 는 실패·취소 전용이다.
        */}
        {/* 불일치 표식도 함께 뺐다(위 배너와 같은 이유). 미출시만 남는다. */}
        {plan.released ? null : (
          <>
            <Hourglass
              aria-hidden
              size={12}
              className="absolute right-0 top-0 text-ink-muted"
            />
            <span className="sr-only">미출시</span>
          </>
        )}
      </button>
    </li>
  );
}

/**
 * 아직 채우지 않은 슬롯.
 *
 * **왜 빈 칸을 그리는가**: 12는 상한이자 자원이다. "몇 개 더 넣을 수 있는가"는 이 화면에서
 * 실제로 쓰이는 정보(§1 — 13번째는 입장 자체가 불가능하다)이고, 그리드가 통째로 줄어들면
 * 남은 여유가 화면에서 사라진다. 점선 빈 칸은 그 여유를 자리로 보여 준다.
 *
 * 글자를 넣지 않은 이유: 12칸에 라벨이 반복되면 그리드가 글자밭이 된다. 개수는 바로 위
 * 헤더 문장이 말하고, 칸 자체는 `title` 로만 설명한다.
 */
function EmptySlot() {
  return (
    <li
      aria-hidden
      title="아직 등록하지 않은 슬롯"
      className={cn(CELL_BASE, "border-dashed border-border")}
    />
  );
}

/**
 * 세로 카드 그리드.
 *
 * ⚠️ **13개 이상이어도 잘라내지 않는다.** 게임은 13번째 주간 보스 입장을 막고(§1) 이제
 *    서버도 13번째 **켜기**를 거절한다(발주자 지시, 2026-08-18). 그래도 이미 초과해 있는
 *    계획은 남는다 — 동기화가 넣는 `api_registered` 까지 거부할 수는 없고, 어느 것을 끌지는
 *    사용자가 정하기 때문이다(강제로 잘라내지 않는다). 여기서 잘라내면
 *    사용자는 자기가 켜 둔 계획이 화면에서 사라진 것을 보게 되고, 무엇을 꺼야 하는지도
 *    알 수 없다. 그래서 초과분은 **4번째 행으로 흘려보내고** 초과 경고를 따로 띄운다.
 */
function BossGrid({
  plans,
  emptySlots = 0,
  onToggleClear,
  pendingBossDifficultyId,
}: {
  readonly plans: readonly CharacterBossPlan[];
  readonly emptySlots?: number;
  readonly onToggleClear: (input: {
    readonly bossDifficultyId: string;
    readonly cleared: boolean;
  }) => void;
  /** 지금 저장 중인 칸. 같은 캐릭터 안에서 한 번에 하나만 눌린다. */
  readonly pendingBossDifficultyId: string | null;
}) {
  return (
    <ul className={cn("grid gap-1.5", WEEKLY_GRID_COLUMNS)}>
      {plans.map((plan) => (
        <BossCell
          key={plan.planId}
          plan={plan}
          onToggleClear={onToggleClear}
          pending={pendingBossDifficultyId === plan.bossDifficultyId}
        />
      ))}
      {Array.from({ length: emptySlots }, (_, index) => (
        <EmptySlot key={`empty-${index}`} />
      ))}
    </ul>
  );
}

/**
 * "아직 안 잡은 것의 금액" 한 조각. 헤더의 **이번 주 줄과 월간 줄이 함께 쓴다.**
 *
 * ── 왜 컴포넌트인가 ─────────────────────────────────────────────────────────
 * 월간 줄이 생기면서(2026-09-14) 같은 모양이 두 벌이 됐고, 그 복제가 곧바로 결함을
 * 하나 복제했다(아래 D4 문단). 두 줄은 앞으로도 같은 규칙을 따라야 하므로 규칙을
 * 한 군데 둔다 — 갈라지면 같은 카드가 같은 사실을 두 가지 모양으로 말한다.
 *
 * ── §1.3 D4: `null` 은 **모름**이지 0 이 아니다 ─────────────────────────────
 * 미확인 가격은 합계에서 빠지고 건수로만 남는다. 그래서 한 범위의 남은 계획이 **전부**
 * 미확인이면 `known === 0` 이 되는데, 그 0 을 그대로 찍으면 화면이
 * `월간 1개 · 0 (가격 미확인 1) 남음` 이라고 말한다 — *"모른다"* 를 *"0원이다"* 로
 * 바꿔 말하는 것이고, D4 가 금지하는 바로 그 거짓말이다.
 * → `known === 0` 이고 미확인이 있으면 **금액을 아예 찍지 않고** 건수만 말한다.
 *
 * ⚠️ 오늘 추적 보스 중 가격 미확인은 **0건**이라 이 분기는 사문이다. 그럼에도 닫는
 *    이유는 **신규 보스 출시 첫 주**가 정확히 이 상태이기 때문이다 — 벨로나 때 겪었고
 *    (§1.3 D4), 그때 화면이 "0원"이라고 말하면 사용자는 안 가도 되는 보스로 읽는다.
 */
function RemainingMeso({
  known,
  unknown,
  amountClassName,
}: {
  readonly known: number;
  readonly unknown: number;
  /** 금액에만 얹는 강조. 이번 주 줄은 `font-semibold text-ink`, 월간 줄은 기본값. */
  readonly amountClassName?: string;
}) {
  /*
    `known === 0 && unknown === 0` 인데 이 컴포넌트가 그려지면(부르는 쪽은 `count > 0` 일 때만
    부른다) 남은 것이 **전부 결정석 없는 보스**다(솔로 기준가 정확히 0, 예: 챌린저스 캐릭터의
    힐데 — 양수 가격의 1/n 몫은 0 이 될 수 없다). 그때 맨 `0` 은 잘린 금액처럼 읽히므로
    `결정석 없음`(2026-12-18, 봇 `!숙제` · `!결정석` 과 같은 표기). 미확인과는 다르다 —
    여기서는 진짜로 0 이고, 미확인이 섞이면 위 분기나 아래 `(가격 미확인 N)` 이 말한다.
  */
  if (known === 0 && unknown > 0) {
    return <span className="text-ink-muted">가격 미확인 {unknown}건</span>;
  }
  return (
    <>
      <MesoAmount
        value={known}
        compact
        suffix={false}
        zeroLabel={unknown === 0 ? NO_CRYSTAL_LABEL : undefined}
        className={amountClassName}
      />
      {unknown > 0 ? (
        <span className="text-ink-placeholder"> (가격 미확인 {unknown})</span>
      ) : null}
    </>
  );
}

/**
 * 캐릭터 한 명의 섹션.
 *
 * 상태가 넷이다 —
 *   (a) 한 번도 동기화 안 함 → 빈 상태 + "지금 불러오기"
 *   (b) 동기화했지만 켜 둔 계획이 없음 → **"0개 했다"가 아니라 "아직 셀 것이 없다"**
 *   (c) 계획이 있음 → 12칸 그리드(잡은 것은 취소선)
 *   (d) 계획을 전부 잡음 → 그리드 위에 완료 칩이 얹힌다
 */
function CharacterSection({
  entry,
  onSync,
  isPending,
  syncDisabled,
  onToggleClear,
  pendingBossDifficultyId,
}: {
  readonly entry: CharacterChecklist;
  readonly onSync: (input: {
    /** `null` 이면 서버가 DB 에서 그 계정 키를 꺼내 쓴다(§2.1.2). 실패가 아니다. */
    readonly apiKey: string | null;
    readonly characterId: string;
  }) => void;
  readonly isPending: boolean;
  /** 다른 갱신이 도는 중이라 이 카드의 새로고침을 잠근다. */
  readonly syncDisabled: boolean;
  readonly onToggleClear: (input: {
    readonly characterId: string;
    readonly bossDifficultyId: string;
    readonly cleared: boolean;
  }) => void;
  /** 이 캐릭터에서 저장 중인 칸. 다른 캐릭터의 저장은 여기에 오지 않는다. */
  readonly pendingBossDifficultyId: string | null;
}) {
  const { character, progress, snapshot, planned } = entry;

  /*
    칸은 자기가 어느 캐릭터의 것인지 모른다 — 여기서 묶어 준다.
    `useCallback` 을 쓰지 않는다: `BossCell` 은 `memo` 가 아니라서 참조를 고정해도
    렌더가 줄지 않고, 훅만 하나 늘어난다.
  */
  const handleToggleClear = (input: {
    readonly bossDifficultyId: string;
    readonly cleared: boolean;
  }) => {
    onToggleClear({ characterId: character.characterId, ...input });
  };

  /*
   * `보스 N/12` — 넥슨이 직접 준 값이다. 실측에서 주간 `complete_flag=true` 개수와
   * 정확히 일치했고(10), 월간(검은 마법사)은 카운터에 들어가지 않았다.
   * 우리가 세지 않는다. 값이 없으면 숫자를 지어내지 말고 없다고 말한다.
   */
  const clearCount = snapshot?.weeklyBossClearCount ?? null;
  const clearLimit = snapshot?.weeklyBossClearLimitCount ?? null;
  const hasCounter = clearCount !== null && clearLimit !== null;

  /* 12 카운터에 들어가는 것만 위 그리드로. 판정은 뷰가 준 플래그 그대로다. */
  /*
    ★ **보스 단위 한 칸**(R4, 2026-10-26). 같은 보스를 노멀·하드 둘 다 켜 두어도 게임은 한
      난이도만 들여보내므로 12칸 중 1칸이다. 귀속받은 계획(없으면 높은 난이도)만 남긴다 —
      `collapseToOnePlanPerBoss`. 진행 뷰의 `planned_weekly` 와 같은 수가 된다.
  */
  const weeklyPlans = collapseToOnePlanPerBoss(
    planned.filter((plan) => plan.countsTowardWeeklyLimit),
  );
  /*
    12칸 밖은 이제 **두 종류**다(2026-08-26 시즌 주기 분리). 한 덩어리로 묶어 `월간 보스
    N개` 라고 적으면 메이린이 월간으로 둔갑한다 — 초기화 주기가 다른 보스를 같은 이름
    아래 두면 "다음 주에 또 도나"를 틀리게 읽는다.
  */
  const monthlyPlans = collapseToOnePlanPerBoss(
    planned.filter((plan) => plan.cycle === "monthly"),
  );
  const seasonPlans = collapseToOnePlanPerBoss(
    planned.filter((plan) => plan.cycle === "season"),
  );
  /*
    ── "남은" 은 **이번 주**와 **월간**으로 갈라진다 ───────────────────────────
    발주자 보고(2026-09-14): *"익검은 월간인데 왜 이번주 다 잡았다고 안알려줌"*.

    ⚠️ 원인은 **한 카드 안에서 두 줄이 다른 범위를 세고 있었다**는 것이다. 예전에 이
       자리에 있던 한 줄짜리 집계는 `planned` 전부(주간+시즌+월간)를 셌는데,
       바로 아래 `주간 현재 / 최대` 는
       `cycle === "weekly"` 만 센다. 그래서 강성훈 카드가 `주간 현재 = 최대`(주간을
       다 잡았다)와 `남은 1개 · 21억 8,500만`(아직 남았다)을 **동시에** 말했다.
       남은 1개는 익스트림 검은 마법사, 곧 **월간**이었다.

    ★ **이번 주 = `weekly` + `season`. `monthly` 는 제외.** 시즌(메이린)은 12칸을
      안 먹지만 **목요일 리셋이라 주간과 같은 시계**다(§1). 월간은 다음 목요일에
      사라지지 않으므로 "이번 주 다 잡았나"의 답에 끼어들 자격이 없다.
      카톡 봇이 이미 같은 선으로 갈라져 있다 — `!숙제`(주간+시즌) / `!검마`(월간).
      **웹이 봇과 다른 선을 쓰면 같은 계정이 화면마다 다른 말을 한다.**
    ⚠️ `countsTowardWeeklyLimit` 으로 가르지 말 것. 그 플래그는 **12칸 상한** 이야기라
       시즌이 빠진다(:515 주석이 그렇게 적고 있다). 여기서 필요한 축은 **리셋 시계**다.
    ★ 월간은 **사라지지 않고 자기 줄로** 내려간다. 범위를 좁히면서 금액까지 지우면
      "익검 21억"이 화면에서 통째로 증발한다 — 그건 다른 종류의 거짓말이다.
    ★ 개수는 아래 `cardMeso` 가 금액과 **같은 한 번의 순회**에서 함께 낸다.
      같은 행에서 나오는 값이라 `filter` 를 한 번 더 돌 이유가 없다.
  */

  /*
   * 빈 슬롯 개수.
   *
   * ★ **12를 코드에 박지 않는다**(§1). 상한은 뷰(`weekly_crystal_sell_limit()`)가 주고,
   *   뷰 행이 없으면 넥슨이 준 `weekly_boss_clear_limit_count` 를 쓴다. 둘 다 없으면
   *   빈 칸을 그리지 않는다 — 모르는 수를 지어내느니 계획 수만큼만 그린다.
   * ★ 값 자체는 뷰의 `weeklySlotsRemaining` 과 같지만, **그리드는 자기가 그린 칸 수와
   *   반드시 맞아야** 하므로 "상한 − 실제로 그린 칸"으로 낸다. 초과 여부의 판정은 여전히
   *   뷰의 `weeklyOverLimit` 하나뿐이다.
   */
  const weeklyLimit =
    progress !== null && progress.weeklyLimit > 0
      ? progress.weeklyLimit
      : clearLimit;
  const emptySlots =
    weeklyLimit === null ? 0 : Math.max(0, weeklyLimit - weeklyPlans.length);

  /*
    ── 이 캐릭터에게 **얼마가 남았는가** ─────────────────────────────────────
    발주 지시(2026-08-27): *"각 캐릭터 별로 얼마씩 남았는지"*.

    "몇 개 남았나"는 이미 있었지만, 3개 남은 캐릭터와 3개 남은 다른 캐릭터의 무게가
    같지 않다 — 익검마 하나가 다른 열 개보다 크다. 개수만으로는 **어디부터 돌아야
    하는지**를 알 수 없어서, 사람이 매번 머릿속으로 시세를 곱하고 있었다.

    ★ **새 조회가 없다.** 시세는 게임 패치로만 바뀌는 코드 상수라(§2.4) 계획 행과
      곱하기만 하면 된다. 서버를 한 번 더 왕복할 값이 아니다.
    ★ 금액은 **개인 수령액**(`floor(솔로가 / 인원)`)이다. 솔로가를 그대로 쓰면 3인
      파티에서 3배 부풀고, 그 숫자를 보고 "여기부터 돌자"를 판단하게 된다(§1 · D3).
    ★ 가격 미확인은 **0 으로 더하지 않는다**(§1.3 D4). 합계에서 빠지고 건수로만 남는다.
  */

  /*
    ── 그 **바로 아래 한 줄**: 주간 보스로 이번 주 얼마를 벌었나 ──────────────
    발주 지시(2026-09-03): *"이번주 현황의 각 남은 N개 - 200억 밑에 주간 현재와
    주간 총을 추가 해줘"* → 정정 *"아니... 윗줄은 원래대로 돌려놔."*

    ⚠️ 직전 판이 **"밑에 추가"를 "갈아치우기"로 잘못 읽었다.** 윗줄(`남은 N개 · 금액`)을
       지우고 `현재 N건 · 월간 포함 금액` 으로 바꿔 놓았는데, 요구는 처음부터
       **윗줄은 그대로 두고 아래에 한 줄을 덧붙이는 것**이었다. 그래서 위 블록의
       `남은 금액`이 원래 모양 그대로 복원됐고, 이 값은 그 아래 줄에만 쓰인다.
       그때 만들었던 **전체(월간·시즌 포함) 기준 `현재 N건 · 금액` 은 계산까지 지웠다** —
       화면에 없는 값을 코드에 남겨 두면 다음 사람이 어딘가에 그려져 있다고 믿는다.

    ★ 두 줄은 서로를 반복하지 않는다. 윗줄은 **아직 안 잡은** 것의 금액(월간·시즌 포함),
      이 줄은 **주간 보스**의 `현재`(이미 잡은 것) / `최대`(주간 계획 전체)다.
      `현재 ≤ 최대` 가 성립하고, 다 잡으면 둘이 같아진다 — **계획한 난이도로 깼다면.**
      2026-10-26 부터 같은 보스의 다른 난이도 클리어도 계획을 끝내고, `현재` 에는 **깬
      난이도의 값**이 들어간다. 낮은 난이도로 깨면 다 잡아도 `현재 < 최대`, 높은 난이도면
      `현재 > 최대` 가 될 수 있다(번 돈을 계획값으로 바꿔 말하지 않는다).
    ★ **"주간"의 기준은 `cycle === "weekly"` 다 — `countsTowardWeeklyLimit` 이 아니다.**
      두 값은 뜻이 다르다: 후자는 *"12칸 상한을 먹는가"* 이지 *"주간 보스인가"* 가
      아니다(§1 — 메이린이 그 예외다). 이 줄이 답하는 것은 **돈**이므로, 12칸을 먹는지
      와 무관하게 주 단위로 다시 도는 보스는 전부 벌이에 들어가야 한다.
      실측(`src/lib/boss-master/generated.ts`, 2026-09-03): `BossCycle` 은
      `daily | weekly | monthly | season` 네 값이고, 마스터 80행의 분포는
      daily 24 · weekly 52 · monthly 2 · season 2 다. **`cycle: "weekly"` 이면서
      `countsTowardWeeklyLimit: false` 인 행은 0개**이고, 메이린 2행은
      `cycle: "season" · counts=false` 로 들어가 있다. 즉 오늘은 두 기준이 같은 집합을
      내므로 화면상 차이가 없다 — 그럼에도 `cycle` 을 쓰는 이유는, 언젠가 "주간인데
      12칸에 안 드는" 보스가 생겼을 때 **금액에서 빠져 실제로 버는 돈이 사라지는**
      쪽이 훨씬 나쁜 오답이기 때문이다. (12칸 격자 자체는 여전히
      `countsTowardWeeklyLimit` 으로 가른다 — 그쪽은 정말로 상한 이야기다.)
    ★ `planned` 를 **한 번만** 훑어 세 줄의 값을 함께 낸다. 같은 행에서 나오는 값이라
      `filter` 를 여러 번 돌 이유가 없다.

    ── 남은 것은 **범위별로** 쌓는다 (2026-09-14) ───────────────────────────────
    예전에는 `known` / `unknown` 이 하나씩이었고 `planned` 전부를 담았다. 그래서 위
    "남은 = 이번 주 + 월간" 주석이 적은 그 버그 — 주간을 다 잡은 카드가 월간 하나 때문에
    `남은 1개 · 21억` 이라고 말하는 — 가 **개수와 금액 양쪽에** 있었다.
    이제 `thisWeek`(weekly+season, 목요일 리셋) 과 `monthly`(시계가 다르다) 로 갈라
    쌓는다.

    ★ **버킷 둘 다 `cycle` 을 명시로 고른다. `else` 로 쓸어 담지 않는다.**
      처음 판은 `isThisWeek` 이 아닌 **모든 것**을 월간 버킷에 넣었다. 오늘은 일간이
      네 겹으로 막혀 있어(`TRACKED_BOSS_CYCLES` — 서버 쿼리가 이미 걸러 준다) 결과가
      같지만, 넥슨이 새 주기를 하나 추가하면 그 보스가 **조용히 "월간"으로 둔갑해**
      화면에 뜬다. §1.0 의 `destiny` 소동과 같은 모양 — 모르는 값을 아는 이름으로
      부르는 것이 가장 비싼 오답이다.
      ⚠️ 대가: 두 버킷 어디에도 안 드는 주기가 생기면 그 계획은 **금액 줄에서 조용히
         빠진다**(12칸 격자에는 여전히 그려진다 — 격자는 `countsTowardWeeklyLimit` 을
         본다). 잘못된 이름표보다 낫다고 보고 택했다. 그런 주기가 실제로 생기면
         이 `if/else if` 에 분기를 **명시적으로** 하나 더 다는 것이 고치는 방법이다.
    ★ `thisWeekPlanCount` 는 **잡았든 아니든** 이번 주 계획 수다. "다 잡았습니다"가
      참이려면 *돌 것이 있었어야* 하기 때문이다 — 아래 헤더 주석 참고.
    `planned` 에는 일간이 없으므로 오늘 기준 두 버킷의 합은 예전 한 덩어리와
    **정확히 같다**. 금액은 어디로도 새지 않는다(실측 46명, 불변식 위반 0건).
  */
  const cardMeso = useMemo(() => {
    /*
      ★ 실제로 깬 난이도도 함께 읽는다(`clearedBossDifficultyId`). 같은 보스의 다른 난이도로
        깬 계획은 끝난 것으로 치지만(`@/lib/domain/same-boss-clear`), **번 돈은 깬 난이도의
        값**이다 — 하드 계획을 노멀로 깼는데 `주간 현재` 에 하드 값을 더하면 수익을 지어낸다.
    */
    const entries = getBossEntryMap(
      planned.flatMap((plan) =>
        plan.clearedBossDifficultyId === null
          ? [plan.bossDifficultyId]
          : [plan.bossDifficultyId, plan.clearedBossDifficultyId],
      ),
    );
    let thisWeekPlanCount = 0;
    let thisWeekCount = 0;
    let thisWeekKnown = 0;
    let thisWeekUnknown = 0;
    let monthlyCount = 0;
    let monthlyKnown = 0;
    let monthlyUnknown = 0;
    let weeklyCurrent = 0;
    let weeklyMax = 0;
    let weeklyPlanCount = 0;
    /*
      ★ 보스 단위로 접은 목록을 센다(R4) — 같은 보스 두 난이도 계획은 한 주에 한 번만 벌 수
        있으므로 남은 금액·최대에 한 번만 들어간다(귀속받은 계획, 없으면 높은 난이도).
    */
    for (const plan of collapseToOnePlanPerBoss(planned)) {
      const isWeekly = plan.cycle === "weekly";
      /* 시즌은 주간과 **같은 목요일 시계**다 — 12칸을 안 먹는 것과는 별개다(§1). */
      const isThisWeek = isWeekly || plan.cycle === "season";
      const isMonthly = plan.cycle === "monthly";
      if (isWeekly) weeklyPlanCount += 1;
      if (isThisWeek) thisWeekPlanCount += 1;

      const share = crystalShareMeso(
        entries.get(plan.bossDifficultyId)?.crystalPriceMeso ?? null,
        plan.defaultPartySize,
      );

      if (!plan.isCleared) {
        if (isThisWeek) {
          thisWeekCount += 1;
          /* 가격 미확인은 0 으로 더하지 않는다(§1.3 D4). 건수로만 남는다. */
          if (share === null) thisWeekUnknown += 1;
          else thisWeekKnown += share;
        } else if (isMonthly) {
          monthlyCount += 1;
          if (share === null) monthlyUnknown += 1;
          else monthlyKnown += share;
        }
        /* 둘 다 아닌 주기는 **어느 버킷에도 넣지 않는다** — 위 ⚠️ 참고. */
      }

      /*
        ★ 형제로 끝난 계획은 `최대` 에도 `현재` 에도 넣지 않는다 — 같은 보스를 두 난이도로
          계획해도 한 주에 한 번만 벌 수 있다. 넣으면 클리어 하나가 두 번 더해진다.
      */
      if (isWeekly && share !== null && !plan.clearedBySibling) {
        weeklyMax += share;
      }
      if (isWeekly && plan.isCleared && !plan.clearedBySibling) {
        /*
          깬 난이도의 값. 같은 난이도면 위 `share` 와 같다. 더 높은 난이도로 깼으면
          `현재` 가 `최대` 를 넘을 수 있다 — 계획보다 더 번 것이므로 그대로 보인다.
        */
        const earned =
          plan.clearedBossDifficultyId === null ||
          plan.clearedBossDifficultyId === plan.bossDifficultyId
            ? share
            : crystalShareMeso(
                entries.get(plan.clearedBossDifficultyId)?.crystalPriceMeso ?? null,
                plan.defaultPartySize,
              );
        if (earned !== null) weeklyCurrent += earned;
      }
    }
    return {
      thisWeek: {
        planCount: thisWeekPlanCount,
        count: thisWeekCount,
        known: thisWeekKnown,
        unknown: thisWeekUnknown,
      },
      monthly: {
        count: monthlyCount,
        known: monthlyKnown,
        unknown: monthlyUnknown,
      },
      weekly: {
        current: weeklyCurrent,
        max: weeklyMax,
        planCount: weeklyPlanCount,
      },
    };
  }, [planned]);

  /* 윗줄(이번 주) · 아랫줄(월간)을 그리기 위한 이름. 계산은 위 `useMemo` 하나뿐이다. */
  const remainingThisWeek = cardMeso.thisWeek;
  const remainingMonthly = cardMeso.monthly;

  /*
    `snapshot_at` 은 날짜 단위라 시각이 늘 00:00 이다 — 화면에 그릴 값은 `fetched_at`.
    두 열의 뜻과 예외 처리는 `describeSnapshotFreshness()` 에 적어 두었다.
  */
  const freshness =
    snapshot === null
      ? null
      : describeSnapshotFreshness(snapshot.snapshotAt, snapshot.fetchedAt);

  return (
    /*
      `@container` — 아래 12칸 격자가 **뷰포트가 아니라 이 카드의 폭**을 보고 열 수를
      정한다. 카드가 1·2·3단으로 놓이므로 뷰포트만 봐서는 카드가 실제로 얼마나 넓은지
      알 수 없다.
    */
    <Card className="@container flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <CardOverline>
            {character.worldName ?? "월드 미상"}
            {character.isMain ? " · 본캐" : ""}
          </CardOverline>
          <CardTitle className="text-body-lg">{character.name}</CardTitle>
          {/*
            남은 금액을 **이름 바로 아래**에 둔다. 캐릭터를 고르는 기준이 되는 값이라,
            그리드 안이나 카드 끝에 있으면 열두 칸을 다 읽은 뒤에야 눈에 들어온다.
            다 잡았으면 금액 대신 그 사실을 말한다 — `0 메소 남음`은 읽기 나쁘다.
          */}
          {remainingThisWeek.count > 0 ? (
            <p className="text-body-sm text-ink-muted">
              남은 <Numeric>{remainingThisWeek.count}</Numeric>개 ·{" "}
              <RemainingMeso
                known={remainingThisWeek.known}
                unknown={remainingThisWeek.unknown}
                amountClassName="font-semibold text-ink"
              />
            </p>
          ) : remainingThisWeek.planCount > 0 ? (
            /*
              ★ **초록 줄은 "돌 것이 있었는데 다 돌았다" 일 때만 참이다.**
                조건이 `count === 0` 하나였을 때는 **이번 주 계획이 0건인 카드**도
                축하를 받았다. 그 카드는 바로 아래 본문에 `이번 주에 갈 보스로 켜 둔
                항목이 없습니다` 를 띄우고 있어서, **한 카드가 서로 모순되는 두 말을
                동시에** 했다 — 방금 고친 결함(월간 하나 때문에 "이번 주 다 잡았다"를
                못 하던 것)과 정확히 같은 종류다. 실측 2026-09-14 기준 활성 계획 0건인
                추적 캐릭터가 1명 있었고, **월간만 켜 둔 캐릭터**도 같은 거짓말을 하게
                된다(오늘 0명 — 잠복해 있던 쪽이다).
                `planCount` 는 잡았든 아니든 이번 주 계획 수이므로, 이 분기는
                *"켜 두긴 했고 전부 끝냈다"* 에서만 켜진다. 계획이 0건인 카드는 아래
                본문의 빈 상태 하나만 말한다 — 할 말이 없을 때는 아무 말도 안 하는 게 맞다.
            */
            <p className="text-body-sm text-success">이번 주 다 잡았습니다</p>
          ) : null}

          {/*
            그 바로 아래 한 줄 = **주간 진행** `주간 현재 금액 / 최대 금액`
            (발주 지시 2026-09-03: *"남은 N개 - 200억 밑에 주간 현재와 주간 총을
            추가 해줘"*). 윗줄을 대신하는 줄이 아니라 **덧붙는** 줄이다.

            ★ **위계를 만든다.** 윗줄의 금액이 `font-semibold text-ink` 로 가장 먼저
              읽히고, 이 줄은 `text-ink-muted` 로 한 단 내린 뒤 그 안에서 다시
              `현재`(ink) > `최대`(muted) 로 갈린다. 같은 무게면 무엇을 먼저 볼지
              알 수 없다.
            ★ 구분자 `/` 는 값이 아니라 장식이라 가장 약하게 두고(§4 의
              `ink-placeholder` 허용 용도 — 읽는 문장이 아니라 장식) 스크린리더에서는
              `aria-hidden` 으로 숨긴다. 숨기지 않으면 "현재 204억 슬래시 최대 512억"
              으로 읽혀 뜻이 흐려진다 — 라벨 `현재`/`최대` 가 이미 관계를 다 말한다.
            ★ 자릿수 흔들림 방지로 `tabular-nums`. 카드가 여러 단으로 쌓여 세로로
              훑기 때문이다(같은 취지가 `보스 N/12` 줄에도 적혀 있다).
            ★ **주간 계획이 0개면 이 줄만 접는다** (월간만 켜 둔 캐릭터). `주간 현재 0 /
              최대 0` 은 "주간 보스를 0원어치 계획했다"로 읽히지만 실제로는 *"주간을
              하나도 안 켰다"* 이고, 그 사실은 아래 격자에 **주간 구획 자체가 없는
              것**으로 이미 드러난다. 윗줄은 그대로 서 있으므로 정보가 사라지지 않는다.
            ★ `(가격 미확인 N)` 은 **이 줄에는 붙지 않는다.** 그 건수는 "아직 안 잡은 것" 을
              세는 값이라 위의 남은-줄(이번 주 · 월간)에만 뜻이 있고, 이 줄은 `현재`/`최대`
              라 미확인 행이 애초에 금액에 들어가지 않는다. 겹쳐 달면 같은 사실을 두 번
              말하게 된다. (2026-09-14 부터 미확인 건수도 **범위별로** 갈려서, 이번 주
              줄과 월간 줄이 각자 자기 범위의 수를 단다 — 서로 겹치지 않는다.)
          */}
          {cardMeso.weekly.planCount === 0 ? null : (
            <p className="flex flex-wrap items-baseline gap-x-1.5 text-body-sm text-ink-muted tabular-nums">
              <span>
                주간 현재{" "}
                <MesoAmount
                  value={cardMeso.weekly.current}
                  compact
                  suffix={false}
                />
              </span>
              <span aria-hidden className="text-ink-placeholder">
                /
              </span>
              <span>
                최대{" "}
                <MesoAmount
                  value={cardMeso.weekly.max}
                  compact
                  suffix={false}
                  tone="muted"
                />
              </span>
            </p>
          )}

          {/*
            ── **맨 아래**: 월간이 남았으면 자기 줄로 선다 (2026-09-14) ────────────
            발주자 보고: *"익검은 월간인데 왜 이번주 다 잡았다고 안알려줌"*.

            ★ 윗줄들에 섞지 않는 이유는 위 "남은 = 이번 주 + 월간" 주석에 있다 —
              월간은 목요일에 사라지지 않으므로 "이번 주"의 답을 바꿀 자격이 없다.
              그렇다고 지우면 익검 21억이 화면에서 증발하므로, 범위를 갈라 **한 줄을
              덧붙인다**.
            ★ **순서는 축으로 묶는다.** 처음 판은 이 줄을 `남은 N개` 바로 밑에 끼워
              넣어서 `이번 주 남은`(주간축) → `월간`(월간축) → `주간 현재/최대`(주간축)
              가 됐다. 같은 축의 두 줄 사이에 다른 축이 끼면 눈이 두 번 갈아탄다.
              게다가 발주 지시(2026-09-03)는 *"남은 N개 밑에 주간 현재와 주간 총"* 이라
              **바로 밑**을 말했는데 한 줄 건너뛰고 있었다. 주간 두 줄을 붙이고
              월간을 뒤로 보낸다 — 주간 블록을 다 읽은 뒤 "그리고 월간이 하나 더".
            ★ **초록이 아니라 `text-ink-muted` 다.** `이번 주 다 잡았습니다` 가 축하라면
              이 줄은 정보다. 둘 다 초록이면 무엇이 끝난 건지가 흐려진다 —
              "다 잡았다"와 "아직 남았다"가 같은 색으로 나란히 서는 꼴이다.
            ★ 금액은 윗줄과 **같은 `RemainingMeso`** 다. 새 포맷터를 만들지 않는 것에
              더해, D4(가격 미확인은 0이 아니다)를 두 줄이 같은 방식으로 지킨다.
          */}
          {remainingMonthly.count === 0 ? null : (
            <p className="text-body-sm text-ink-muted">
              월간 <Numeric>{remainingMonthly.count}</Numeric>개 ·{" "}
              <RemainingMeso
                known={remainingMonthly.known}
                unknown={remainingMonthly.unknown}
              />{" "}
              남음
            </p>
          )}
        </div>

        {/*
          ═══════════════════════════════════════════════════════════════════════
          이름 아래 = **보스 N/12 + 조작 두 개를 한 줄에**
          ═══════════════════════════════════════════════════════════════════════

          발주 지시(2026-08-27 최종): *"버튼 줄여서 수정, 새로고침 이렇게 해서 위에다
          붙이고 맨밑에 시간만 놔"*.

          ⚠️ 라벨이 `보스 목록 수정` → **`수정`** 으로 짧아졌다. 예전 주석은 "옆이
             `새로고침` 이라 `수정` 만으로는 무엇을 고치는지 알 수 없다"고 적었는데,
             발주자가 짧은 쪽을 택했다. 근거가 아주 없지는 않다 — 이 카드에서 고칠 수
             있는 것은 보스 목록뿐이고, 연필 아이콘과 이동 대상(`/boss-plans`)이 함께
             있으며, 짧아진 만큼 두 버튼이 한 줄에 들어와 줄바꿈이 사라진다.
          ★ **세로로 쌓는다**(발주 지시 2026-08-27 최종: *"이거 세로배치좀"*).
            앞서 가로 한 줄로 폈던 것은 카드가 240px 대(4열 배치)여서 세로로 쌓으면
            헤더만 세 줄이 됐기 때문인데, 4열을 없애 카드가 400px 대가 되면서 그 제약이
            사라졌다. 왼쪽 이름 블록이 오른쪽 기둥보다 길어서, 오른쪽을 세로로 세워야
            **두 기둥의 높이가 비슷해진다** — 가로로 펴 두면 오른쪽만 한 줄이라 아래가
            비어 헤더가 한쪽으로 쏠렸다.
            ⚠️ **줄 수를 세어 두지 않는다**(2026-09-14 정정). 예전 주석은 *"왼쪽은 네
               줄(월드·이름·남은 금액·주간 금액)"* 이라고 못박았는데, 월간 줄이 생기면서
               그 문장이 코드에 대해 거짓이 됐다 — 월간이 남은 캐릭터(실측 37명)는
               **다섯 줄**이고, 이번 주 계획이 0건인 캐릭터는 **두 줄**이다. 왼쪽은
               2~5줄 사이에서 캐릭터마다 다르다. 근거는 "정확히 네 줄"이 아니라
               **"왼쪽이 언제나 더 길다"**(오른쪽은 `보스 N/12` + 버튼 두 개로 고정)
               이고, 그건 줄이 늘어도 그대로 성립한다. 두 줄짜리 카드에서는 오른쪽이
               조금 더 길어지지만 그 카드는 아래 본문도 빈 상태 한 줄뿐이라 눈에 띄지
               않는다. 화면이 바뀔 때마다 틀려질 숫자를 근거로 적지 말 것.
          ★ 조작을 여기 두면서 카드 아래에는 **시각만** 남는다.
        */}
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          {hasCounter ? (
            /*
              ★ 이 화면에서 가장 자주 읽는 숫자다. 캐릭터 섹션이 여러 단으로 쌓이므로
                `10/12` 와 `9/12` 의 자릿수가 어긋나면 훑어보기가 무너진다.
                `보스` 는 한글이라 mono 밖에 둔다 — 안에 넣으면 폴백 서체로 떨어진다.
            */
            <p className="font-headline text-body-lg font-semibold text-ink tabular-nums">
              보스{" "}
              <Numeric>
                {clearCount}/{clearLimit}
              </Numeric>
            </p>
          ) : null}

          {/*
            `[&_button]:w-full` — 세로로 쌓으면 두 버튼의 자연 폭이 달라(`새로고침` >
            `수정`) 오른쪽 끝은 맞고 왼쪽 끝이 어긋난다. 넓은 쪽에 맞춰 늘려 **두 변이
            모두 정렬**되게 한다. `w-fit` 이라 늘어나는 기준은 넓은 버튼 자신이다.
            (`SyncButton` 은 className 을 받지 않아 자식 선택자로 건다 — 그 하나 때문에
            호출부 두 곳의 시그니처를 바꿀 값이 없다.)
          */}
          <div className="flex w-fit flex-col items-stretch gap-1.5 [&_button]:w-full">
            {/*
              키 선택의 열쇠를 그대로 넘긴다. 버튼이 저장소에서 **이 캐릭터의 계정 키**를
              꺼내고, 없으면 버튼 대신 조치를 안내한다(§2.1 — 사람 한 명에 계정 여럿).
              스냅샷이 없으면 라벨이 `지금 불러오기` 로 갈린다 — 한 번도 안 불러온
              캐릭터에게 `새로고침` 은 무엇을 하는지 말해 주지 않는다.
            */}
            <SyncButton
              characterId={character.characterId}
              credentialId={character.credentialId}
              credentialLabel={character.credentialLabel}
              serverKeyAvailable={character.serverKeyAvailable}
              onSync={onSync}
              isPending={isPending}
              disabled={syncDisabled}
              label={snapshot === null ? "불러오기" : "새로고침"}
            />

            <Link
              href={`/boss-plans?characterId=${encodeURIComponent(character.characterId)}`}
              className="shrink-0"
            >
              <Button variant="secondary" size="sm">
                <Pencil aria-hidden size={14} />
                {/* 낭독기에는 무엇을 고치는지까지 읽힌다 — 아이콘만으로는 알 수 없다. */}
                수정<span className="sr-only"> — 보스 목록</span>
              </Button>
            </Link>
          </div>
        </div>
      </div>

      {/*
        12개 초과 경고 (난제 16-3).

        ★ 서버가 13번째 **켜기**는 거절하지만, 이미 초과한 상태와 동기화가 넣은
          `api_registered` 는 그대로 남는다. 그래서 이 경고를 그리지 않으면 사용자는
          입장조차 못 하는 계획을 세워 두고도 모른다. 판정은 뷰가 한 것을 그대로 읽는다.
        ★ 색은 §4 대로 **tertiary orange** 다 — red 는 실패·취소 전용이다. 그리고
          주황은 **배경과 아이콘**이 지고 문장은 잉크가 진다(주황 본문은 라이트에서 AA 미달).
      */}
      {progress?.weeklyOverLimit === true ? (
        <p className="flex items-start gap-2 rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2 text-body-sm text-ink">
          <TriangleAlert
            aria-hidden
            size={16}
            className="mt-0.5 shrink-0 text-tertiary"
          />
          <span>
            주간 보스 계획이 {progress.plannedWeekly}개로 상한(
            {progress.weeklyLimit}개)을 넘었습니다. 넘긴 만큼은 입장 자체가
            불가능하니{" "}
            {/*
              ★ **위치를 가리키지 않는다.** 예전 문구는 `아래 …편집에서` 였는데 버튼이
                헤더로 올라가면서 곧바로 틀린 말이 됐다. 버튼 라벨만 그대로 부르면
                버튼이 또 옮겨져도 문장이 틀리지 않는다.
            */}
            <strong className="font-semibold">
              &lsquo;보스 목록 수정&rsquo;에서{" "}
              {progress.plannedWeekly - progress.weeklyLimit}개를 꺼 주세요.
            </strong>{" "}
            한 번 끄면 동기화해도 다시 켜지지 않습니다. 월간 보스는 이 개수에
            들어가지 않습니다.
          </span>
        </p>
      ) : null}

      {/*
        ── 인게임 목록 불일치 경고는 **없앴다** (2026-08-27 발주 지시) ────────
        원문: *"이것도 필요 없어 인게임 보스목록보다 사이트에서 누르는게 더 주요한거임"*.

        이 배너는 "우리 설정이 인게임 목록과 다르다"를 **문제로** 취급했다. 그 전제가
        틀렸다 — 여기서 켜고 끈 것이 **주 판단**이고 인게임 목록은 참고다. 게다가
        §1.1 대로 우리는 인게임 스케줄러에 쓸 수 없어서, 배너를 읽은 사용자가 여기서
        할 수 있는 일이 애초에 없었다. 조치 없는 경고는 자리만 먹는다.
        ⚠️ 판정 자체(`resolvePlanConflictState`)는 남아 있다 — `/boss-plans` 의 편집
           화면에서는 "게임과 다르다"가 여전히 알 만한 사실이다. 지운 것은 **이 화면의
           경고**이지 개념이 아니다.
      */}

      {snapshot === null ? (
        <EmptyState
          icon={<UserRound size={24} />}
          title="아직 불러오지 않았습니다"
          description="인게임 스케줄러에서 이 캐릭터의 보스 등록·클리어 상태를 가져옵니다. 캐릭터당 넥슨 API 를 1회 호출합니다."
          className="py-6"
        />
      ) : planned.length === 0 ? (
        /* 빈 상태는 "0개 했다"가 아니라 "아직 셀 것이 없다"로 말한다. */
        <p className="text-body-sm text-ink-muted">
          이번 주에 갈 보스로 켜 둔 항목이 없습니다. 인게임 스케줄러에서 보스를
          등록하거나, &lsquo;보스 목록 수정&rsquo;에서 직접 켤 수 있습니다.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {/*
            완료 배너 제거 — 헤더의 `이번 주 다 잡았습니다` 가 같은 말을 이미 한다.
            ⚠️ 2026-09-14 부터 그 초록 줄은 **이번 주 계획이 1건 이상일 때만** 뜬다.
               월간만 켜 둔 캐릭터는 여기까지 내려와 격자를 그리지만 헤더는 아무 말도
               하지 않는다 — 맞는 동작이다. 돌 것이 없었으면 "다 잡았다"도 없다.
          */}
          {weeklyPlans.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {/*
                라벨을 **한 단어**로 줄였다(2026-08-27 발주 지시: *"쓸데없는 라벨같은
                것들좀 빼고"*). 개수·남은 수·빈 슬롯은 전부 **격자가 이미 보여 준다** —
                칸을 세면 되고 빈 칸은 점선으로 서 있다. 헤더도 `남은 N개 · 금액` 과
                `주간 현재 / 최대` 를 말한다. 같은 값을 세 번 적을 이유가 없다.
              */}
              <p className="text-caption text-ink-muted">주간</p>
              <BossGrid
                plans={weeklyPlans}
                emptySlots={emptySlots}
                onToggleClear={handleToggleClear}
                pendingBossDifficultyId={pendingBossDifficultyId}
              />
            </div>
          ) : null}

          {monthlyPlans.length > 0 ? (
            /*
              월간은 **구획을 나누는 것으로** 12 카운터 밖임을 말한다. 예전에는 칸마다
              카운터 관련 배지를 달았는데 발주자 지시로 뺐다 — 검은 마법사가 여기 따로
              있다는 사실만으로 충분하다.
            */
            <div className="flex flex-col gap-1.5">
              <p className="text-caption text-ink-muted">월간</p>
              <BossGrid
                plans={monthlyPlans}
                onToggleClear={handleToggleClear}
                pendingBossDifficultyId={pendingBossDifficultyId}
              />
            </div>
          ) : null}

          {/*
            시즌 — **주간마다 초기화되지만 12칸을 안 먹는다**(§1). 그래서 위 12칸
            그리드에도, 월간 구획에도 들어가지 않는다. 라벨에 그 사실을 적는다:
            개수만 적으면 "왜 위 12칸에 없지"가 된다.
          */}
          {seasonPlans.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <p className="text-caption text-ink-muted">시즌</p>
              <BossGrid
                plans={seasonPlans}
                onToggleClear={handleToggleClear}
                pendingBossDifficultyId={pendingBossDifficultyId}
              />
            </div>
          ) : null}
        </div>
      )}

      {/*
        ── 주간 숙제는 **`/기타 숙제` 로 갔다** (2026-08-27 발주 지시) ─────────
        원문: *"주간숙제 필수 숙제 부분은 기타 숙제로 싹 빼"*.
        이 화면이 답하는 질문은 "이번 주 보스가 얼마나 남았나" 하나다.
      */}

      {/*
        ── 카드 아래 = **시각 하나** (2026-08-27 발주 지시: *"맨밑에 시간만 놔"*) ──

        ⚠️ 그리는 값은 `fetchedAt`(우리가 넥슨을 부른 시각)이다. `snapshotAt` 이 아니다 —
           그쪽은 넥슨 응답의 `date` 라 **날짜 단위**여서 시각이 영원히 `00:00` 이고,
           새로고침을 눌러도 안 움직여 "동기화가 안 됐나"로 읽힌다
           (발주 지시 2026-08-27: *"동기화하는데 왜 시간은 00이야?"*).
           관측일은 **불러온 날과 다를 때만** 덧붙는다 — 판정은
           `describeSnapshotFreshness()` 한 곳에 있다.
        ★ **툴팁으로 숨기지 않는다.** 터치 기기에는 hover 가 없다. 넥슨 데이터는 ~15분
          지연되고 전일분은 다음 날 02:00 에 들어오므로(§1.1), "방금 잡았는데 왜 안
          보이지"를 사용자가 판단할 단서가 이 값 하나뿐이다.
        ★ 구분선을 두지 않는다 — 한 줄짜리 주석에 선까지 그으면 그 자체가 한 구획처럼
          보여 오히려 무거워진다. `mt-auto` 로 바닥에만 붙인다(다단에서 카드 높이가
          달라도 시각이 같은 자리에 서게 한다).
        ★ 오른쪽 정렬이라 헤더의 버튼들과 같은 세로선 위에 선다.
      */}
      {snapshot === null || freshness === null ? null : (
        <span
          className="mt-auto pt-1 text-right text-caption text-ink-muted"
          title={`인게임 데이터 기준 ${formatKstFull(new Date(snapshot.snapshotAt))}`}
        >
          <NumericText>{freshness.fetchedText}</NumericText> 불러옴
          {freshness.staleDayText === null ? null : (
            <>
              {" · "}
              <NumericText>{freshness.staleDayText}</NumericText> 데이터
            </>
          )}
        </span>
      )}
    </Card>
  );
}

/**
 * 상태 칸 안의 글자 버튼. 칸 높이를 바꾸면 카드가 밀리므로 여백 대신 **누름 영역만** 넓힌다.
 */
const STATUS_ACTION_CLASS =
  "relative shrink-0 rounded-sm text-primary underline underline-offset-2 after:absolute after:-inset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/**
 * 빈 목록 상수. 매 렌더 새 배열을 만들면 `useSchedulerAutoSync` 의 의존성이 매번 바뀐다.
 */
const EMPTY_CHECKLIST: readonly CharacterChecklist[] = [];

export interface WeeklyChecklistProps {
  readonly className?: string;
}

export function WeeklyChecklist({ className }: WeeklyChecklistProps) {
  const queryClient = useQueryClient();
  const { notify } = useToaster();

  /**
   * ★ **`initial` props 를 받지 않는다** (§2.4 Rule 1). 예전에는 서버 컴포넌트가 읽은
   *   배열을 `initialData` 로 받았는데, `initialDataUpdatedAt` 이 없어 그 값은 캐시에서
   *   **영원히 신선한 것**으로 취급됐다 — 동기화 뒤 무효화해도 다시 그 값으로 돌아갈 수
   *   있는 구조였다. 지금은 페이지가 같은 데이터를 요청 범위 QueryClient 에 심어
   *   `dehydrate` 하고, 하이드레이션이 `dataUpdatedAt` 까지 함께 실어 온다.
   *
   * 티어: db(60초). 이 조회는 **넥슨 호출 0건**이다 — 우리 DB 의 마지막 동기화 결과다.
   */
  const checklistQuery = useQuery({
    ...dbQueryOptions(queryKeys.db.bossPlans.checklist()),
    queryFn: async () => (await fetchWeeklyChecklist()).characters,
  });

  /**
   * 12칸을 눌러 **이번 주 클리어**를 표시 / 해제 (발주 지시 2026-08-31).
   *
   * ★ **낙관적 갱신이 필수다.** 응답은 체크리스트 전체를 다시 만들어 오므로
   *   200ms(§4)를 넘기 쉽고, 그동안 칸이 그대로면 사람은 한 번 더 누른다.
   *   그래서 캐시를 먼저 뒤집고 실패하면 되돌린다.
   * ★ 응답으로 온 체크리스트는 그대로 캐시에 심는다 — `N/12` · 격자 · `현재 / 최대` 금액이
   *   함께 움직이므로 화면이 부분 갱신을 조립할 수 없다.
   * ★ **수익도 함께 무효화한다.** `boss_clears` 가 곧 수익 원장이고, 바로 위 수익 3칸이
   *   같은 화면에 있다(§2.4 Rule 5 — 동기화 경로가 같은 이유로 이미 그렇게 한다).
   */
  const clear = useMutation({
    mutationFn: (input: SetPlanClearInput) => setPlanClear(input),
    onMutate: async (input) => {
      const key = queryKeys.db.bossPlans.checklist();
      // 진행 중인 조회가 낙관적 값을 덮어쓰지 못하게 먼저 멈춘다.
      await queryClient.cancelQueries({ queryKey: key });
      const previous =
        queryClient.getQueryData<readonly CharacterChecklist[]>(key);
      queryClient.setQueryData<readonly CharacterChecklist[]>(key, (rows) =>
        rows?.map((entry) =>
          entry.character.characterId === input.characterId
            ? {
                ...entry,
                // 형제 칸까지 함께(`withPlanClearToggle` — 클리어 하나는 계획 하나).
                planned: withPlanClearToggle(
                  entry.planned,
                  input.bossDifficultyId,
                  input.cleared,
                ),
              }
            : entry,
        ),
      );
      return { previous };
    },
    onError: (error, _input, context) => {
      /*
        낙관적 갱신을 되돌리면 칸이 **조용히** 제자리로 돌아간다. 그것만 보면 "안 눌렸나"로
        읽히므로 왜 돌아갔는지 말한다. 문단이 아니라 토스트인 이유는 동기화 결과와 같다 — 칸을
        누른 사람 아래로 카드가 밀리면 안 된다.
      */
      notify({
        title: "클리어를 저장하지 못했습니다",
        description: error.message,
      });
      if (context?.previous === undefined) return;
      queryClient.setQueryData(
        queryKeys.db.bossPlans.checklist(),
        context.previous,
      );
    },
    onSuccess: (result) => {
      queryClient.setQueryData(
        queryKeys.db.bossPlans.checklist(),
        result.characters,
      );
      /*
        계획 화면(`/boss-plans`)도 같은 클리어를 그린다. 체크리스트는 방금 응답으로
        채웠으므로 **그쪽만** 무효화한다 — root 를 통째로 무효화하면 방금 받은 목록을
        한 번 더 받으러 간다.
      */
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.bossPlans.root(),
        predicate: (query) => query.queryKey[2] === "character",
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.income.root(),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.dashboard.root(),
      });
    },
  });

  const characters = checklistQuery.data ?? EMPTY_CHECKLIST;

  /**
   * 넥슨을 부르는 세 경로(진입 시 자동 · 전체 갱신 · 카드별)가 전부 이 훅에 있다. 신선도 가드 ·
   * 직렬화 · 실패 격리 · 겹침 방지를 훅이 처리하므로 이 컴포넌트는 **표시만** 한다.
   */
  const autoSync = useSchedulerAutoSync(characters);
  const { ref: refreshAllRef, markPressed: markRefreshAllPressed } =
    useFocusReturn(!autoSync.canRefreshAll);

  /*
   * **키 없음은 실패가 아니다.** 넥슨을 부르지도 않았으므로 "갱신을 마치지 못했다"가
   * 아니라 "그 계정 키가 없다"이며, 조치도 다르다(키 입력 vs 기다리기). 그래서 별도 문단이다.
   */
  const missingKeyEntries = autoSync.missingKey;
  const missingKeyNames = missingKeyEntries
    .map((entry) => entry.characterName)
    .join(", ");
  /*
   * 문장은 **첫 항목 기준 하나만** 쓴다. 캐릭터마다 한 줄씩 늘어놓으면 읽히지 않고,
   * 어차피 조치는 "계정 · 키 관리에서 그 키를 입력하라"로 같다. 캐릭터별로 더 정확한
   * 안내가 필요하면 각 카드의 `SyncButton` 자리에 이미 들어 있다.
   */
  const firstMissingKey = missingKeyEntries[0] ?? null;
  const missingKeySentence =
    firstMissingKey === null
      ? ""
      : formatSyncFailure(missingKeyNotice(firstMissingKey));

  /*
   * 재조회가 실패해도 **저장된 목록이 있으면 카드를 그대로 둔다.** 동기화는 끝났고 화면만 한 박자
   * 낡았을 뿐인데, 카드 전체를 에러 화면으로 바꾸면 그나마 있던 값까지 사라진다.
   */
  const hasStaleChecklist =
    checklistQuery.isError && checklistQuery.data !== undefined;
  const notice = autoSync.notice;
  const showStaleNotice =
    hasStaleChecklist && !autoSync.isBatchRunning && notice?.tone !== "warning";

  return (
    <section className={cn("flex flex-col gap-3", className)}>
      {/*
        ── 머리줄: 제목 · 전체 갱신 · 상태 한 칸 ───────────────────────────────
        발주 지시(2026-11-02): *"웹사이트에 이번주 ? 탭에 전체갱신이 없어"*.

        ★ **버튼은 어떤 상태에서도 움직이지 않는다.** 폭을 고정하고, 예전에 옆에서 나타났다
          사라지던 "갱신 중" 표시를 버튼 라벨로 합쳤다. 그 표시가 폰에서 줄바꿈을 일으켜
          버튼을 아래로 밀어냈을 자리다.
        ★ **결과는 이 칸에만 낸다.** 평소에는 `추적 N명`, 끝나면 결과가 **같은 칸**에 들어가므로
          결과가 뜨고 내려가도 아래 카드가 밀리지 않는다. 예전에는 카드 새로고침 결과가 문단으로
          끼어들어 모든 카드와 **방금 누른 버튼까지** 밀렸다. 칸에 다 못 할 말은 토스트가 한다.
        ★ 문서 순서는 제목 → 버튼 → 상태이고 배치만 격자로 옮긴다. 넓은 폭에서는 상태가
          버튼 왼쪽으로 오지만, 키보드와 낭독기는 여전히 버튼을 먼저 만난다.
      */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 md:grid-cols-[auto_minmax(0,1fr)_auto]">
        <div className="flex min-h-control-md min-w-0 items-center gap-2">
          <ListChecks aria-hidden size={18} className="shrink-0 text-primary" />
          {/* `break-keep` — 320px 폰에서 버튼 옆에 눌려도 "체크리스/트"로 끊기지 않게. */}
          <h2 className="font-headline text-body-lg font-semibold break-keep text-ink">
            이번 주 체크리스트
          </h2>
        </div>

        {characters.length > 0 ? (
          <Button
            ref={refreshAllRef}
            onClick={() => {
              markRefreshAllPressed();
              autoSync.refreshAll();
            }}
            disabled={!autoSync.canRefreshAll}
            aria-busy={autoSync.isBatchRunning}
            title={
              !autoSync.canRefreshAll && !autoSync.isBatchRunning
                ? SYNC_LOCKED_REASON
                : undefined
            }
            /*
              진행 중에는 라벨이 읽혀야 하므로 disabled 의 40% 흐림을 걷어 낸다. 그 밖에
              잠긴 순간(카드 새로고침 중 · 하이드레이션 전)은 평소의 비활성 모습 그대로다.
            */
            className={cn(
              "col-start-2 row-start-1 w-36 px-2 tabular-nums md:col-start-3",
              autoSync.isBatchRunning &&
                "disabled:cursor-progress disabled:opacity-100",
            )}
          >
            <RefreshCw
              aria-hidden
              size={16}
              className={cn(
                "shrink-0",
                autoSync.isBatchRunning && "animate-spin",
              )}
            />
            {formatRefreshAllLabel(autoSync.isBatchRunning, autoSync.progress)}
          </Button>
        ) : null}

        <div
          className={cn(
            /*
              **자리는 한 줄이면 된다**(2026-11-02 재측정: 칸 폭 328px(360 폰) 이상에서 모든 결과
              문장이 한 줄). 320px 폰만 칸이 288px 이라 가장 긴 문장이 두 줄이 되므로 거기서만 두
              줄을 잡는다. 칸 높이가 곧 카드 위치이므로, 이 칸보다 긴 문장을 새로 만들지 말 것.
            */
            "col-span-2 row-start-2 flex min-h-[1lh] min-w-0 items-center gap-1.5 text-body-sm tabular-nums max-[359px]:min-h-[2lh] max-[359px]:items-start",
            "md:col-span-1 md:col-start-2 md:row-start-1 md:justify-end",
          )}
        >
          {notice?.tone === "warning" || showStaleNotice ? (
            <TriangleAlert
              aria-hidden
              size={16}
              className="shrink-0 text-tertiary"
            />
          ) : null}
          <p
            role="status"
            className={cn(
              "min-w-0 md:text-right",
              notice === null && !showStaleNotice
                ? "text-ink-muted"
                : "text-ink",
            )}
          >
            {showStaleNotice
              ? "새 값을 읽지 못했습니다"
              : (notice?.text ?? `추적 ${characters.length}명`)}
            {/* 진행 숫자는 버튼에 있어 읽어 주지 않는다. 시작만 알린다. */}
            {autoSync.isBatchRunning ? (
              <span className="sr-only"> 갱신 중입니다</span>
            ) : null}
          </p>
          {showStaleNotice ? (
            <button
              type="button"
              onClick={() => void checklistQuery.refetch()}
              className={STATUS_ACTION_CLASS}
            >
              다시 읽기
            </button>
          ) : notice?.detail != null ? (
            <button
              type="button"
              onClick={autoSync.showNoticeDetail}
              className={STATUS_ACTION_CLASS}
            >
              자세히
            </button>
          ) : null}
        </div>
      </div>

      {/*
        ── 키 없음 — 원인과 조치가 실패와 다르므로 문단도 다르다 ─────────────────
        ★ **처음부터 그린다.** 호출 없이 아는 정보다. 자동 배치가 끝나기를 기다렸다 그리면 몇 초
          뒤에 문단이 끼어들어 카드가 밀린다. 서버 렌더에는 이 브라우저의 키가 안 보이므로, 키가
          브라우저에 있을 수도 있는 캐릭터가 섞이면 판정이 설 때까지 자리만 잡고 글자를 감춘다.
        ★ 색은 §4 대로 tertiary orange(배경·아이콘) — red 는 실패·취소 전용이다.
          문장은 잉크가 진다(주황 본문은 라이트에서 AA 미달). 14px 이상.
      */}
      {missingKeyEntries.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap items-start gap-2 rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2",
            autoSync.isMissingKeyTentative && "invisible",
          )}
        >
          <KeyRound
            aria-hidden
            size={16}
            className="mt-0.5 shrink-0 text-tertiary"
          />
          <p className="min-w-0 flex-1 text-body-sm text-ink">
            {missingKeyNames} — {missingKeySentence} 아래 내용은 마지막으로
            저장된 값입니다.
          </p>
          {/*
            ★ **동선.** 원인만 말하고 끝내면 사용자는 어디로 가야 할지 모른다.
              같은 문단 안에서 키를 넣을 수 있어야 한다.
          */}
          <CredentialDialogButton label="키 입력하기" />
        </div>
      ) : null}

      {checklistQuery.isError && !hasStaleChecklist ? (
        <ErrorState
          title="체크리스트를 불러오지 못했습니다"
          description="잠시 후 다시 시도해 주세요."
          onRetry={() => void checklistQuery.refetch()}
        />
      ) : checklistQuery.isLoading ? (
        <SkeletonGroup label="체크리스트를 불러오는 중">
          {[0, 1].map((index) => (
            <Skeleton key={index} className="h-48" />
          ))}
        </SkeletonGroup>
      ) : characters.length === 0 ? (
        <EmptyState
          icon={<UserRound size={24} />}
          title="추적 중인 캐릭터가 없습니다"
          description="보스를 도는 캐릭터를 고르면 그 캐릭터의 주간 보스와 숙제가 여기에 정리됩니다. 고른 캐릭터만 인게임 스케줄러와 동기화됩니다."
          action={<CharacterPickerTrigger label="캐릭터 선택하기" />}
        />
      ) : (
        /*
          ── 가로에서는 **열이 아니라 카드를 늘린다** ─────────────────────────
          발주 질문(2026-08-27): *"세로는 이런느낌이 좋아보이긴하는데 가로는 뭐가
          좋을지 모르겠어"*.

          답: **12칸 격자는 6열 그대로 두고, 캐릭터 카드를 다단으로 놓는다.**
          이유는 격자 쪽 근거와 한 짝이다 — 폭이 넓다고 12칸을 12열로 펴면 "12칸 =
          이번 주 전부"라는 덩어리가 한 줄로 늘어져 오히려 세기 어려워지고, 같은 화면이
          기기마다 다른 모양이 된다. 카드는 반대다: 카드가 하나의 완결된 단위(캐릭터
          하나)라 옆으로 여러 개를 놓아도 각각은 그대로 읽힌다.

          그리고 카드가 조밀해진 덕분에 다단이 실제로 가능해졌다 — 예전 카드는 12칸이
          3행이라 세로로 길어서, 2단으로 놓으면 좌우 높이가 크게 어긋났다.
          단 수는 **카드가 필요로 하는 최소 폭**에서 역산했다(2026-08-27 4차 지시:
          *"카드 가로길이 줄이라고 배치 바꿔"*). 12칸 격자가 4열 × 69px + 간격 = 288px,
          카드 좌우 여백까지 **320px 이 한 카드의 하한**이다.
          ⚠️ 3단을 lg(1024)가 아니라 **xl 로 미뤘다.** 좁은 셸에서 lg 는 카드당 323px 로
             하한(320px)과 3px 밖에 차이가 안 났다. 이보다 이르게 단을 늘리면 격자가
             눌려 아이콘이 칸 밖으로 나간다.

          ── 2026-09-04: 그리드가 아니라 **셸이 넓어졌다** ─────────────────────
          발주 지시: *"이번주 체크리스트의 각 카드의 가로길이를 더 길게 해줘"*.
          `md:2단 · xl:3단` 은 **한 줄도 바뀌지 않았다.** 손댄 곳은 `/boss-status`
          페이지의 셸 폭이다 — `PAGE_SHELL_CLASS`(max-w-6xl, 1152px) →
          `WIDE_PAGE_SHELL_CLASS`(max-w-[92rem], 1472px). 셸 좌우 여백 16px(md 이상
          24px), 카드 간격 `gap-3`(12px)로 계산한 실제 카드 폭:

            390       1단 358px
            768 (md)  2단 354px      1024 (lg) 2단 482px
            1280(xl)  3단 403px      1536 (2xl) 3단 **466px**  ← 폭 상한 1472px 이 걸린 뒤

          예전 3단은 1152px 셸에서 360px 이었으니 **466px 로 +29%**. 어느
          브레이크포인트에서도 하한 320px 아래로 눌리지 않는다.
          ★ 그래도 **4단은 여전히 금지**다(아래 문단). 넓어진 폭을 단으로 쓰면
            2xl 에서 (1424-36)/4 = 347px 로 카드가 도로 좁아져, 없애라고 한 그 배치가
            그대로 돌아온다. 남는 폭은 **단이 아니라 카드**가 먹는다.
        */
        /*
          ★ **4열 배치는 없앴다**(발주 지시 2026-08-27: *"진짜 개쳐못생겼어 4칸배치는
            없애"*). 카드를 넷씩 놓으면 한 장이 240px 대로 눌려, 이름·`보스 N/12`·버튼이
            각각 줄을 하나씩 차지하고 12칸도 네 개씩 세 줄이 되어 카드가 세로로 길어졌다.
            폭을 좁히려던 앞선 지시(*"카드 가로길이 줄이라고"*)를 넷까지 밀어붙인 것이
            지나쳤다 — **셋이 상한**이다.
        */
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {characters.map((entry) => (
            <CharacterSection
              key={entry.character.characterId}
              entry={entry}
              onSync={autoSync.refreshCharacter}
              isPending={
                autoSync.refreshingCharacterId === entry.character.characterId
              }
              syncDisabled={
                autoSync.isBusy &&
                autoSync.refreshingCharacterId !== entry.character.characterId
              }
              onToggleClear={(input) => {
                clear.mutate(input);
              }}
              pendingBossDifficultyId={
                clear.isPending &&
                clear.variables?.characterId === entry.character.characterId
                  ? clear.variables.bossDifficultyId
                  : null
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}
