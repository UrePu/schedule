import { BossIcon } from "@/components/domain";
import { StatusChip } from "@/components/ui";
import type {
  ScheduleCardViewBoss,
  ScheduleCardViewGroup,
} from "@/features/share/server/schedule-card-view";
import { cn } from "@/lib/utils";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * `/s/<토큰>` 의 `!일정` 목록 — 그림이 접은 것까지 **전부** 그린다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-12-28): *"!일정도 !숙제 처럼 카드형식으로 공유하게 바꿔줘"*.
 * `!숙제` 착지 화면과 역할 분담이 같다 — **그림은 미리보기, 이 화면은 전부**
 * (`app/s/[token]/page.tsx` 머리말 ★ 역할 분담). 그림은 높이 예산에서 `외 N개` 로 접지만
 * 여기는 묶음도, 캐릭터도, 보스도 접지 않는다. 접지 않으므로 생략 안내도 없다.
 *
 * ★ **서버 컴포넌트다.** `!숙제` 목록(`share-character-list.tsx`)이 클라이언트 조각인 이유는
 *   얼굴만 늘어놓고 이름을 **말풍선**으로 띄우기 때문인데(충돌 회피에 실측이 필요하다), 이
 *   목록은 얼굴 옆에 **줄임말 글자를 그대로 적는다** — 한 묶음의 보스는 많아야 서넛이라
 *   글자가 얼굴을 밀어낼 일이 없고, §4/`boss-icon.tsx` 가 *"아이콘만으로 정보를 전달하는
 *   UI 를 새로 만들지 말 것"* 이라고 못박았다. 그래서 상태도 이벤트도 없다.
 * ★ 묶음 · 캐릭터 · 보스의 순서와 문자열은 전부 `buildScheduleCardView` 가 정한다. 여기서
 *   다시 거르거나 정렬하지 않는다 — 그림과 이 화면이 같은 모형을 보는 것이 요점이다.
 * ★ 색(§4): 임박 묶음은 **왼쪽 보더 tertiary + `임박` 상태 칩**이다(빨강 아님). 평상시 묶음은
 *   primary 보더 — `!숙제` 목록의 캐릭터 카드와 같은 모양이다.
 */

export interface ShareScheduleListProps {
  readonly groups: readonly ScheduleCardViewGroup[];
  /** 임박 칩 글자. 모형이 `STATUS_LABEL.soon` 을 실어 온다. */
  readonly soonLabel: string;
}

export function ShareScheduleList({ groups, soonLabel }: ShareScheduleListProps) {
  return (
    <ul className="flex flex-col gap-3">
      {groups.map((group) => (
        <li
          key={group.key}
          className={cn(
            "flex flex-col gap-3 rounded-lg border border-border border-l-4 bg-surface p-4",
            group.soon ? "border-l-tertiary" : "border-l-primary",
          )}
        >
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-headline text-subhead text-ink tabular-nums">
              {group.range}
            </span>
            {group.partyName === "" ? null : (
              <span className="text-body text-ink-muted">{group.partyName}</span>
            )}
            {group.soon ? <StatusChip status="soon">{soonLabel}</StatusChip> : null}
          </div>

          <ul className="flex flex-col gap-3">
            {group.characters.map((character) => (
              <li
                key={character.characterName}
                className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4"
              >
                <span className="truncate text-body-lg font-semibold text-ink sm:w-44 sm:shrink-0">
                  {character.characterName}
                </span>
                <ul className="flex flex-wrap gap-2">
                  {character.bosses.map((boss) => (
                    <BossItem key={boss.runId} boss={boss} />
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/**
 * 얼굴 + 줄임말 한 칸. 이름 전체(`하드 카링`)는 `title` 과 화면 낭독기용 글자로 싣는다.
 *
 * ★ 마스터에 없는 보스(`difficulty === null`)는 **글자 칩**으로만 선다 — 그림의
 *   `shortName` 칩 폴백과 같은 규칙이다. 마스터에는 있는데 아이콘 파일만 없으면 `BossIcon`
 *   이 실루엣으로 떨어지고(오류 표시가 아니다), 옆의 글자가 무엇인지를 말한다.
 */
function BossItem({ boss }: { readonly boss: ScheduleCardViewBoss }) {
  return (
    <li
      title={boss.koreanName}
      className="inline-flex items-center gap-2 rounded-md border border-border bg-background py-1 pr-3 pl-1"
    >
      {boss.bossDifficultyId === null || boss.difficulty === null ? null : (
        <BossIcon
          bossDifficultyId={boss.bossDifficultyId}
          difficulty={boss.difficulty}
          size="lg"
        />
      )}
      <span className="sr-only">{boss.koreanName}</span>
      <span
        aria-hidden
        className={cn(
          "text-body-sm font-semibold text-ink",
          // 얼굴이 없으면 칩이 글자만으로 서므로 왼쪽 여백을 맞춘다.
          (boss.bossDifficultyId === null || boss.difficulty === null) && "py-2 pl-2",
        )}
      >
        {boss.shortName}
      </span>
    </li>
  );
}
