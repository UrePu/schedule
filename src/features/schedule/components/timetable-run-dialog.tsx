"use client";

import {
  hashKey,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { CalendarPlus, TriangleAlert, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import {
  BossFaceRow,
  BossIcon,
  MemberFace,
  MemberFaceRow,
  MyCharacterMark,
  PartyOptionGrid,
  SeatNumber,
  myPartyLens,
  resolveMyPartyOption,
  type MyPartyLens,
  type PartyOptionData,
  type PartyOptionMine,
} from "@/components/domain";
import {
  formatKstDayKey,
  formatKstFull,
} from "@/components/domain/kst-format";
import {
  Button,
  Checkbox,
  Dialog,
  DurationField,
  EmptyState,
  ErrorState,
  HelperText,
  Input,
  Label,
  Skeleton,
  useToaster,
} from "@/components/ui";
import {
  describeResolvedDuration,
  resolveBossDuration,
  type CharacterBossMinutes,
} from "@/lib/domain/boss-duration-estimate";
import {
  participantLabel,
  type ParticipantIdentity,
} from "@/lib/domain/participant-label";
import { describeStaleBossMentions } from "@/lib/domain/party-title";
import { dbQueryOptions, queryKeys } from "@/lib/query-keys";
import {
  kstDayKey,
  kstMoment,
  minutesFromTimeText,
} from "@/lib/time/kst-wallclock";
import { formatKst, getWeekKey } from "@/lib/time/week";
import { shiftWeekKey } from "@/lib/time/week-key";
import { cn } from "@/lib/utils";
import type {
  BossDifficultyId,
  CreateRunBundleInput,
  Party,
  PartyMember,
  PartyMemberBrief,
  PersonId,
  RunCharacterOption,
  WeekKey,
} from "@/types/domain";

import {
  fetchMyBundles,
  fetchMyRunCharacters,
  fetchParties,
  fetchPartyMembers,
  registerPartyRunBundle,
  registerPartyRunSequence,
} from "../data";
import {
  describeFixedSlot,
  describeFixedSlotEndReason,
  fixedSlotInstant,
  fixedSlotTimeOf,
} from "../lib/fixed-slot";
import {
  findPartyGroup,
  groupBundlesByParty,
  partyBossUnion,
  type PartyBundleGroup,
} from "../lib/bundle-groups";
import type { DayRow } from "../lib/overlay-layout";
import {
  DEFAULT_DURATION_MINUTES,
  pickRunCharacterId,
} from "../lib/run-defaults";
import {
  RUN_SEQUENCE_MAX_BUNDLES,
  RUN_SEQUENCE_MIN_BUNDLES,
  type BundleMemberCharacterWire,
  type BundleOptionWire,
  type PartyBundleBossWire,
  type RunSequenceRound,
} from "../types";

/**
 * 보스별 소요 시간의 **편집분만** 담는 지도. 키는 `bossDifficultyId`.
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **"안 건드렸다"와 "20분으로 정했다"는 다른 사실이다.**
 *   ═══════════════════════════════════════════════════════════════════════════
 *   비어 있으면 저장 요청에서 `bossDurationMinutes` 를 **아예 싣지 않는다**. 그러면
 *   서버가 `party_bosses.duration_minutes` 를 읽어 접고(§ `CreateRunBundleInput`),
 *   그것이 웹·봇이 같은 값을 보는 유일한 길이다. 반대로 화면이 접어서 되돌려 보내면
 *   *"파티가 안 정함(null)"* 이 *"20 으로 정함"* 으로 조용히 굳는다 — 그 뒤로는 기본값을
 *   25분으로 바꿔도 이 파티만 영원히 20분이다.
 * ★ 값 자체도 **접지 않는다.** 건드린 보스의 값이 `null`(빈 칸)이면 `null` 을 보낸다.
 */
type DurationEdits = ReadonlyMap<string, number | null>;

/** 모듈 상수 하나를 공유한다 — `NO_EXCLUSIONS` 와 같은 근거(새 참조가 리렌더를 부른다). */
const NO_DURATION_EDITS: DurationEdits = new Map<string, number | null>();

/**
 * 묶음 층의 값 = **이 창에서 방금 고친 값 ?? 묶음에 저장된 값.** 서버
 * `createPartyRuns` 의 `requested ?? savedDurations.get(bossId)` 와 글자 그대로 같은 식이다.
 *
 * ⚠️ 칸을 **비운**(편집값 `null`) 보스도 묶음 값으로 떨어진다. 전송이 그 자리에 `null`
 *    (= "지정하지 않음")을 싣고 서버가 저장된 값으로 접기 때문이다. 예전 미리보기는 비운
 *    칸을 곧장 20 으로 그려, 묶음에 15 가 있으면 미리보기 20 · 저장 15 로 갈라졌다.
 */
function bundleLayerMinutes(
  entry: PartyBundleBossWire,
  edits: DurationEdits,
): number | null {
  return rawMinutes(entry, edits) ?? entry.durationMinutes;
}

/**
 * 소요 시간 추정의 참여자 — **체크한 사람마다** 데려갈 캐릭터의 사람 값 지도(`null` =
 * 캐릭터 없음). 서버 `createPartyRuns` 가 같은 사람·같은 캐릭터로 만든다(본인 = 이 창이
 * 보내는 `characterId`, 나머지 = 묶음 → 파티 → 본캐 — `BundleOptionWire.memberBossMinutes`).
 */
type DurationParticipants = readonly (CharacterBossMinutes | null)[];

/**
 * 이 보스에 **실제로 쓰일 분**(과 그 근거). 서버와 **같은 함수**(`resolveBossDuration`)를
 * 같은 입력으로 부른다 — 묶음 층(`bundleLayerMinutes`) > 체크한 참여자들의 배율 합산 추정 >
 * 보내는 상수(`DEFAULT_DURATION_MINUTES`). 두 벌이 되면 미리보기가 저장 결과와 갈라진다.
 */
function resolveEntry(
  entry: PartyBundleBossWire,
  edits: DurationEdits,
  participants: DurationParticipants,
) {
  return resolveBossDuration({
    bossDifficultyId: entry.bossDifficultyId,
    bundleMinutes: bundleLayerMinutes(entry, edits),
    participants,
    fallbackMinutes: DEFAULT_DURATION_MINUTES,
  });
}

function effectiveMinutes(
  entry: PartyBundleBossWire,
  edits: DurationEdits,
  participants: DurationParticipants,
): number {
  return resolveEntry(entry, edits, participants).minutes;
}

/**
 * 칸을 **비웠을 때** 깔릴 분 — placeholder 가 적는 값. 편집을 무시하고 묶음에 저장된
 * 값부터 접는다(빈 칸 = 서버에 `null` = 저장된 값 → 참여자 배율 합산 추정).
 */
function placeholderMinutes(
  entry: PartyBundleBossWire,
  participants: DurationParticipants,
): number {
  return effectiveMinutes(entry, NO_DURATION_EDITS, participants);
}

/**
 * 저장 요청에 실을 값.
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **사용자가 고친 보스만 값을 싣고, 나머지는 `null` 이다.**
 *   ═══════════════════════════════════════════════════════════════════════════
 *   계약이 배열 길이를 보스 수와 맞추라고 요구하므로(다르면 400) 안 건드린 보스도
 *   **자리는** 차지해야 한다. 그 자리에 무엇을 담는지가 전부다:
 *     · `entry.durationMinutes`(캐시에서 읽은 값)를 담으면 — 2026-10-11 결함 —
 *       60초 stale 캐시의 20분이 **다른 파티원이 방금 넣은 40분을 덮어쓴다.**
 *       서버는 명시된 값을 `party_bosses` 에 저장하므로(발주 지시대로) 조용히 지워진다.
 *     · `null` 을 담으면 서버가 ① 요청값 없음 → ② `party_bosses` 의 저장값 →
 *       ③ 묶음 폴백 순으로 접고, **쓰지도 않는다** —
 *       `schedule-repo.createPartyRuns` 가 `explicitDurations` 를 만들 때
 *       `requested === null` 인 자리를 `flatMap` 으로 **버린다**(실측 확인).
 *   즉 `null` 은 이 경로에서 "지운다"가 아니라 정확히 "지정하지 않음"이다.
 *
 * ⚠️ 미리보기는 이 함수가 아니라 `effectiveMinutes` 를 쓴다. 화면은 **실제로 깔릴 분**을
 *    그려야 하고(= 캐시의 파티 값까지 접은 값), 전송은 **아는 것만** 보내야 한다.
 *    두 질문이 다르므로 함수도 둘이다.
 */
function rawMinutes(
  entry: PartyBundleBossWire,
  edits: DurationEdits,
): number | null {
  return edits.has(entry.bossDifficultyId)
    ? (edits.get(entry.bossDifficultyId) ?? null)
    : null;
}

/**
 * 묶음의 i 번째 보스가 **시작하는 시각**들. 끝 시각은 마지막 원소 + 마지막 보스의 분이다.
 *
 * ★ `개수 × 한 값` 으로 그리지 않는다(2026-10-11). 보스마다 길이가 다르므로 그렇게 그리면
 *   **두 번째 보스부터 어긋나고**, 그 어긋남은 그럴듯하게 그려져 아무도 알아채지 못한다.
 */
function cumulativeStarts(
  startsAt: Date,
  bosses: readonly PartyBundleBossWire[],
  edits: DurationEdits,
  participants: DurationParticipants,
): readonly Date[] {
  const starts: Date[] = [];
  let offsetMs = 0;
  for (const entry of bosses) {
    starts.push(new Date(startsAt.getTime() + offsetMs));
    offsetMs += effectiveMinutes(entry, edits, participants) * 60_000;
  }
  return starts;
}

/** 묶음 전체가 끝나는 시각. 보스가 없으면 `null`. */
function bundleEnd(
  startsAt: Date,
  bosses: readonly PartyBundleBossWire[],
  edits: DurationEdits,
  participants: DurationParticipants,
): Date | null {
  if (bosses.length === 0) return null;
  const totalMinutes = bosses.reduce(
    (sum, entry) => sum + effectiveMinutes(entry, edits, participants),
    0,
  );
  return new Date(startsAt.getTime() + totalMinutes * 60_000);
}

/**
 * 파티 상세 — 판 하나의 **계획**. 화면이 그리는 값과 보내는 값이 같은 변수다(`goingBosses` 와 같은 규칙).
 */
interface RoundPlan {
  readonly bundle: BundleOptionWire;
  /** 판 체크가 켜져 있는가. */
  readonly checked: boolean;
  /**
   * 이 판에서 **실제로 잡힐 보스** = 그 묶음 보스 ∩ 켜진 보스, **묶음 순서**. 보내는 `bossDifficultyIds` 가
   * 바로 이것이다. 비었으면 이 판은 건너뛰고 보내지 않는다.
   */
  readonly bosses: readonly PartyBundleBossWire[];
  /** 보스 체크에서 꺼져 이 판에서 빠지는 보스 — 판 줄이 "무엇이 빠졌나" 를 말하는 재료. */
  readonly droppedBosses: readonly PartyBundleBossWire[];
}

/** 파티 상세 — 판 하나의 **예상** 구간. */
interface SequencePreviewRow {
  readonly bundleId: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  /** 보스마다의 예상 시작 — 주차는 보스 **시작** 시각으로 정해지므로(§1) 주 경계 판정은 이 값을 본다. */
  readonly bossStarts: readonly Date[];
}

/**
 * 보낼 판들을 **서버(`createRunSequence`)와 같은 규칙**으로 이어 붙인 예상 구간. 판마다
 * 보스 = 그 판의 `bosses`(묶음 보스 ∩ 켜진 보스, 묶음 순서 — 보내는 바로 그 목록) · 참여자 =
 * `goingPersonIds`(창이 **보내는 바로 그 목록** — 서버가 판마다 그 목록을 그대로 참가자로 쓴다) · 본인 =
 * 그 판에서 쓰일 내 캐릭터(`pickRunCharacterId`)의 값 · 남 = 그 판 묶음의 `memberBossMinutes` · 분 = 편집
 * 없는 `resolveBossDuration`. i 번째 시작 = (i-1) 번째 끝.
 * ⚠️ "예상" 이다 — 목록 캐시(60초)가 낡았으면 서버가 읽는 묶음 분 · 사람 값과 다를 수 있고, 저장은
 *    언제나 서버 값이다. 성공 토스트는 서버가 돌려준 구간을 적는다.
 */
function previewSequence(
  startsAt: Date,
  rounds: readonly Pick<RoundPlan, "bundle" | "bosses">[],
  goingPersonIds: readonly string[],
  characters: readonly RunCharacterOption[],
  viewerPersonId: PersonId | null,
): readonly SequencePreviewRow[] {
  const candidateIds = characters.map((entry) => entry.characterId);
  const rows: SequencePreviewRow[] = [];
  let cursor = startsAt;
  for (const { bundle, bosses } of rounds) {
    const myCharacterId = pickRunCharacterId(
      candidateIds,
      bundle.myCharacterId,
    );
    const myMinutes =
      characters.find((entry) => entry.characterId === myCharacterId)
        ?.bossMinutes ?? null;
    const participants: DurationParticipants = goingPersonIds.map(
      (personId) =>
        personId === viewerPersonId
          ? myMinutes
          : (bundle.memberBossMinutes[personId] ?? null),
    );
    const endsAt =
      bundleEnd(cursor, bosses, NO_DURATION_EDITS, participants) ?? cursor;
    rows.push({
      bundleId: bundle.bundleId,
      startsAt: cursor,
      endsAt,
      bossStarts: cumulativeStarts(
        cursor,
        bosses,
        NO_DURATION_EDITS,
        participants,
      ),
    });
    cursor = endsAt;
  }
  return rows;
}

/** 주 경계 안내 문장 — 단건 · 파티 상세가 같은 글자를 쓴다. */
const CROSS_WEEK_NOTE =
  "목 00:00 뒤에 시작하는 보스는 다음 주 일정·결정석으로 잡힙니다.";

/**
 * 보스 시작 시각 중 하나라도 `startsAt` 과 **다른 주차**인가(= 목 00:00 을 넘겨 다음 주 일정 · 결정석이
 * 되는 보스가 있는가). 단건 상세와 파티 상세가 이 함수 하나를 부른다.
 * ★ 끝 시각이 아니라 **시작 시각**으로 본다 — 주차는 런의 시작으로 정해진다(§1). 수 23:40 에 시작해
 *   00:10 에 끝나는 보스는 이번 주다.
 */
function startsCrossWeek(startsAt: Date, bossStarts: readonly Date[]): boolean {
  const startWeek = getWeekKey(startsAt);
  return bossStarts.some((at) => getWeekKey(at) !== startWeek);
}

/**
 * 쓰기가 끝난 뒤(성공 · 실패 모두) 무효화할 주차 — 단건 · 파티 상세가 같은 규칙을 쓴다.
 *
 * ★ 시작 주 + **실제로 잡힌 런들의 주**. 목 00:00 을 넘겨 잡힌 뒤 보스는 다음 주차 키를 갖는다(§1 —
 *   주차는 런의 시작 시각으로 정해진다). 수 23:40 에 보스 둘이면 뒤 런은 W+1 이다.
 * ★ 실패해 응답이 없으면 시작 주와 그다음 주. 보스마다 따로 INSERT 하므로 실패해도 앞 런은 남아
 *   있을 수 있다 — 실패라고 건너뛰면 시간표가 "아무것도 안 잡혔다" 로 남아 다시 누르게 만든다.
 */
function settledWeekKeys(
  scheduledAt: Date,
  runs: readonly { readonly scheduledAt: Date | null }[] | undefined,
): ReadonlySet<WeekKey> {
  const startWeek = getWeekKey(scheduledAt);
  const weekKeys = new Set<WeekKey>([startWeek]);
  if (runs === undefined) {
    weekKeys.add(shiftWeekKey(startWeek, 1));
    return weekKeys;
  }
  for (const run of runs) {
    if (run.scheduledAt !== null) weekKeys.add(getWeekKey(run.scheduledAt));
  }
  return weekKeys;
}

/** 기준과 같은 날이면 `HH:mm`, 날이 바뀌었으면 `M/d HH:mm` — 자정을 넘긴 시각을 그날로 읽지 않게. */
function clockFrom(base: Date, at: Date): string {
  return kstDayKey(at) === kstDayKey(base)
    ? formatKst(at, "HH:mm")
    : formatKst(at, "M/d HH:mm");
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 시간표 빈 칸 → **파티만 고르면 일정이 잡힌다**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-09-28): *"일정표를 항상 띄우고 일정 계획칸을 삭제. 일정표에서 특정
 * 구간을 눌러 파티를 고르는것으로 변경. 기존에 파티를 생성할때 보스 선택하는것을 이용하여"*
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 없어진 두 단계가 이 창의 정의다
 * ─────────────────────────────────────────────────────────────────────────────
 * 예전 등록은 **시간 → 보스 → 참여자** 3단 마법사(`run-wizard-dialog.tsx`)였다. 셋 다
 * 여기서는 물을 필요가 없다:
 *
 *   시간   → **누른 칸이 시작 시각이다.** 창이 뜨기 전에 이미 정해져 있다.
 *   보스   → **그 파티에 등록된 보스 전체**(`party_bosses`). `/parties` 가 이미 소유한
 *            정보를 여기서 또 고르게 하면 같은 사실을 두 곳에서 정하게 된다.
 *   참여자 → **그 파티의 구성원 전원.** 파티는 "같이 보스 가는 사람들"의 정의 그 자체다.
 *
 * 그래서 남는 질문이 **"어느 파티로?"** 하나이고, 그 하나만 묻는다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ 파티를 누르는 즉시 저장하지 **않는** 이유
 * ─────────────────────────────────────────────────────────────────────────────
 * "고르면 잡힌다"를 글자 그대로 구현하면 클릭 하나에 DB 쓰기가 붙는데, 이 창이 필요한
 * 정보(파티 보스·구성원)는 **파티를 고른 뒤에야** 조회된다. 그 사이에 있을 수 있는 일이
 * 둘이다.
 *
 *   ① **보스가 0개인 파티** — `/parties` 에서 보스를 아직 안 정한 파티가 실제로 있다.
 *      서버는 "등록할 보스를 하나 이상 선택해 주세요" 로 400 을 주므로, 즉시 저장 방식은
 *      누르자마자 오류를 보여 주게 된다. 무엇을 해야 하는지(=`/parties` 로 가서 보스
 *      등록)는 오류 문구가 말해 주지 못한다.
 *   ② **조회 지연** — 응답이 오기 전에는 저장할 값이 없어 창이 아무 반응 없이 멈춘다.
 *
 * 그래서 고른 뒤 **무엇이 잡히는지 한 줄로 보여 주고** 확인을 받는다. 단계가 늘어난 것이
 * 아니다 — 화면은 하나이고 되돌아갈 앞 단계도 없다. 늘어난 것은 "이대로 맞나"를 볼 기회다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 파티를 **얼굴로** 고른다 (발주 지시 2026-10-04)
 * ─────────────────────────────────────────────────────────────────────────────
 * 원문: *"보스일정잡기를 예전 파티 선택처럼 얼굴도 보이는걸로 바꿔줘"*
 *
 * 이 창이 생길 때(2026-09-28) 파티 줄은 **이름 + 파티원 이름 한 줄**짜리 글자 목록이
 * 됐다. 그 전까지 쓰던 `PartyPickerDialog` 는 파티원 초상화를 격자로 띄우고 있었는데,
 * 화면이 통째로 없어지면서 그 표현도 함께 삭제됐다. 글자만 남으니 2026-09-01 에 이미
 * 한 번 고쳤던 문제가 되돌아왔다 — 실측된 파티 이름이 `발벨3인` · `세쌀카2인523`
 * 처럼 **보스 줄임말 + 인원**이라, 이름으로는 서로 구분되지 않고 파티원 이름을 한 줄로
 * 이어 붙여도 뒤쪽이 잘린다.
 *
 * 그래서 삭제된 `party-picker-dialog.tsx` 에서 **두 가지를 되살렸다**(되살린 것은
 * 표현이지 컴포넌트가 아니다 — 저 파일은 복원하지 않았다):
 *   ① **파티원 초상화 타일** — `scale-[5]` 얼굴 크롭. 배율의 근거는 실측이다(아래
 *      `MemberFace` 머리말). 그림이 없으면 실루엣이고 그것이 **정상 상태**다(§2.1.1).
 *   ② **게스트 얼굴 메우기**(`useGuestLookBackfill`) — 게스트는 `characters` 행이
 *      없어 영원히 실루엣이라, 창을 열 때 한 번 이름으로 생김새를 받아 둔다.
 *
 * 여기에 **보스 얼굴**을 더했다. 이 창의 일이 "어느 파티로 가나"이고 파티의 정체는
 * *누구와* + *무엇을* 이므로, 사람만 보이고 보스가 글자로만 있으면 절반만 보인다.
 * 얼굴은 일정표 블록(`week-timetable.tsx` 의 `RunBlock`)과 **같은 `BossIcon`**이다 —
 * 같은 보스가 두 화면에서 다르게 보이지 않아야 한다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 그 표현은 이제 **이 파일의 것이 아니다** (2026-10-04, 같은 날 두 번째 지시)
 * ─────────────────────────────────────────────────────────────────────────────
 * 원문: *"파티를 선택하는부분은 전부다 같은 컴포넌트를 사용해서 좀 보기 편하게 만들어"*
 *
 * 위에서 되살린 얼굴 타일 · 얼굴 줄 · `+N` 칩은 처음에 **이 파일 안의 지역 컴포넌트**로
 * 들어왔다. 그 상태로는 `/boss-plans` 의 등록 창과 `/parties` 의 파티 띠가 같은 표현을
 * 쓸 길이 없고(둘은 각각 `<select>` 와 글자 칩이었다), 베껴 가면 두 벌이 되어 반드시
 * 갈라진다. 그래서 전부 **`@/components/domain/party-option`** 으로 옮기고 여기서는
 * 지웠다 — 세 화면이 같은 컴포넌트를 쓰고, 밀도(`card` / `chip`)만 다르다.
 *
 * ★ **왕복도 같이 지웠다.** 보스 얼굴을 그리려고 이 창은 `useQueries` 로 **파티당 한 건**
 *   보스를 따로 받고 있었다(실측 파티 30개 → 30건). 양을 줄이려고 "앞 8개만 받고
 *   목록을 굴리면 더 받는" 꼼수까지 붙어 있었다. 이제 `GET /api/schedule/parties` 가
 *   `Party.bosses` 로 얼굴용 최소값을 함께 싣는다 — 서버는 `party_bosses` 를 한 번
 *   읽고, 브라우저 왕복은 **30건 → 0건**이다. 꼼수와 그 상수도 함께 사라졌다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ 2026-10-06 — **보스와 파티원을 여기서 고른다.** 위 "보스는 묻지 않는다"가 뒤집혔다
 * ─────────────────────────────────────────────────────────────────────────────
 * 발주 요청 원문: *"일정잡을때 보스 한개만 선택하고싶은데 무조건 전체 선택후 그 후에
 * 취소해야함 파티원과 보스 선택가능하게 변경"*
 *
 * **뒤집힌 결정을 지우지 않는 이유**는 그 근거가 틀렸던 게 아니기 때문이다. 2026-09-28
 * 의 논리는 *"보스는 `/parties` 가 이미 소유한 정보이므로 같은 사실을 두 곳에서 정하게
 * 하지 말자"* 였고, 그 말은 **소유권**에 관해서는 지금도 맞다 — 이 창은 `party_bosses`
 * 를 고치지 않는다. 틀렸던 것은 거기서 한 걸음 더 간 **"그러니 매번 전부 간다"** 쪽이다.
 * 파티는 *"같이 도는 묶음"* 의 정의이지 *"매번 그 묶음을 통째로 돈다"* 는 약속이 아니다.
 * 실제 쓰임이 그것을 증명했다: 보스 하나만 잡으려면 전부로 등록한 뒤 나머지를 **하나씩
 * 취소**해야 했고, 취소된 런은 행이 남아(`cancelled_at`) 시간표에 쓰레기로 쌓인다.
 * 즉 예전 방식은 "조작이 적다"가 아니라 **조작이 제일 많은 길**이었다.
 *
 * ★ **기본값은 여전히 전부 선택이다.** 예전 경로가 느려지면 안 된다 — 파티를 고르고
 *   바로 [잡기] 를 누르는 동작 수는 **변하지 않았다**(체크를 건드릴 필요가 없다).
 *   고르는 일은 "빼고 싶을 때"만 하는 일이고, 그래서 상태도 선택 집합이 아니라
 *   **제외 집합**(`excluded*`)이다. 제외 집합이면 목록이 늦게 도착해도(보스·구성원은
 *   파티를 고른 뒤에 조회된다) 초기값을 심는 effect 가 필요 없다 — 비어 있는 제외
 *   집합이 곧 "전원·전부"다. 선택 집합으로 두면 도착 시점에 state 를 채우는 동기화가
 *   생기고, 그 동기화가 늦으면 **한 순간 0개가 되어 등록 버튼이 깜빡 꺼진다.**
 * ★ **단계를 늘리지 않았다.** 체크는 이미 있던 확인 화면의 **같은 줄에** 얹혔다.
 *   `/boss-plans` 의 등록 모달이 2026-08-20 에 참여자에 대해 똑같이 한 선택이고
 *   (`boss-plans/components/plan-run-dialog.tsx`), 이제 두 화면의 언어가 같다.
 * ★ **1/n 의 분모가 고른 인원으로 간다** — 아래 `submit` 의 `entryPartySize` 참고.
 *   이걸 파티 전체 인원으로 두면 수익이 조용히 틀린다(§1 · §1.3 D3).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ★ 2026-10-16 (2단계) — 고르는 대상이 파티에서 **보스 묶음**으로 바뀌었다
 * ─────────────────────────────────────────────────────────────────────────────
 * 발주 문제: 같은 사람들이 보스 조합·캐릭터·분배만 바꿔 여러 조합을 도는데 조합마다
 * 파티를 새로 만들어야 했다(실측 활성 파티 34개 중 **6개가 같은 구성원**이고 이름이
 * `본캐 림흉 돌먹` · `은월 림흉 돌먹` 처럼 캐릭터 이름으로만 갈렸다).
 *
 * ⚠️ **고르는 횟수는 늘지 않았다**(§1.1.1 — 이 창은 한 질문에만 답한다). 예전에 "파티
 *    1클릭" 이던 자리가 "묶음 1클릭" 이 됐을 뿐이고, 파티를 고른 뒤 묶음을 고르는 2단은
 *    **만들지 않았다.** 그러려면 목록이 평평해야 하고, 그래서 서버에
 *    `GET /api/schedule/bundles/mine` 하나가 생겼다(내 모든 파티의 활성 묶음).
 *    어느 파티의 조합인지는 줄의 **둘째 줄**(`PartyOptionData.subtitle`)이 말한다.
 *
 * ★ **보스 조회가 사라졌다.** 예전에는 파티를 고른 뒤 `fetchPartyBosses` 를 한 건 더
 *   돌았다. 묶음 목록 payload 가 보스와 그 소요 시간을 함께 싣고 오므로(`bundle.bosses`)
 *   고른 뒤의 왕복이 **1건 → 0건**이고, 더 중요한 것은 **그 묶음의** 값을 쓴다는 점이다 —
 *   파티축 조회는 "번호가 가장 작은 묶음" 을 돌려주므로 익스+흉성을 골랐는데 카칼+노벨의
 *   소요 시간이 깔릴 수 있었다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ★ 2026-12-10 — 시작 시각을 **창에서** 바꾸고, 목록은 **파티 하나 = 카드 한 장**이다
 * ─────────────────────────────────────────────────────────────────────────────
 * 발주(받은 순서): *"돌먹이나 묶음을 한번에 넣는방법. 그리고 일정 추가를 6시 전에 하는 방법 추가좀"* →
 * *"여러묶음 이러지말고 그냥 한 묶음은 한 뭉탱이로 보여주라니까? (…) 1묶음 1 카드. 누르면 상세정보로"* →
 * `/parties` 의 `라온 — 2명 · 보스 8` 카드를 보이며 *"2명 보스 8묶음 인데 이건 어디있는거임??"* →
 * *"아니.. 여기있는 파티 묶음으로 보고싶다는거였는데 일정 짤때"*
 *
 *   시간 → 격자 축은 18:00~24:30 고정이라(발주자가 정한 모양이다) 칸으로는 18시 전을 누를 수
 *          없다. 그래서 위 "누른 칸이 시작 시각이다" 는 **초기값**으로 물러났다 — 창 맨 위의
 *          요일 · 시작 시각이 실제 값이고, 안 건드리면 누른 칸 그대로다(`editedStartsAt`).
 *   목록 → 발주자의 "묶음 1개" 는 **`/parties` 에 보이는 파티 하나**다. 묶음 목록을 파티로 모아
 *          (`lib/bundle-groups.ts`) 파티마다 카드 한 장이고, 카드는 `/parties` 의 파티 카드와 **같은
 *          함수**(`resolveMyPartyOption` · `PartyOption`)로 만든다(`partyCardOf` — 보스만은 서버의 12개 상한 값
 *          대신 묶음 합집합이다). 활성 묶음이 1개인 파티를 누르면 예전 단건 상세,
 *          2개 이상이면 **파티 상세** — 그 파티의 판(묶음) · 보스 합집합 · 참여자가 **전부 체크된 채**
 *          나오고(이미 고정팟인 판만 빠진 채), 판마다 (그 판 보스 ∩ 켜진 보스)를 앞 판이 끝나는 시각에
 *          이어 잡는다(`POST /api/schedule/runs/sequence`). 판마다 캐릭터가 달라 분이 다르므로 소요 시간
 *          칸과 고정팟은 없고, 그 일은 판 줄의 `이 판만 따로 →` 가 여는 단건 상세에서 한다.
 *          (같은 날 먼저 들인 "여러 묶음 연달아" 스위치 · 다중 체크 목록은 발주자가 거절해 걷어냈고,
 *          R7-O 의 "같은 사람 · 같은 보스 묶음을 파티 경계 너머로 한 카드로" 는 위 넷째 발주로 대체됐다.)
 */

export interface TimetableRunDialogProps {
  /**
   * **누른 칸**의 시각 — 시작 요일 · 시각 칸의 **초기값**이다. `null` 이면 창이 닫혀 있다.
   * ⚠️ 창 안에서 이 값을 직접 읽지 않는다. 미리보기 · 전송 · 결과 문구는 전부 편집된 값
   *    (`editedStartsAt`)을 읽는다 — 한 자리라도 이것을 읽으면 미리보기와 저장이 갈라진다.
   */
  readonly startsAt: Date | null;
  /**
   * 그 주 날짜 칸(목→수) — **시작 요일 선택지**. 상세 창의 `시각 옮기기` 와 같은 값을 부모가
   * 넘긴다(창이 따로 만들면 격자와 다른 주를 그릴 수 있다).
   */
  readonly days: readonly DayRow[];
  readonly onClose: () => void;
  /**
   * 열람자 본인(`app_users.id`). 비로그인은 쓰기가 전부 401 이라 부모가 애초에 열지
   * 않지만, 여기서도 조회를 켜지 않는다 — `/api/schedule/characters` 는 세션이 없으면
   * 401 이고, 공개 시간표에 없어야 할 에러 UI 가 뜬다.
   *
   * 값 자체는 **"파티 안에서 어느 줄이 나인가"** 를 찾는 데 쓴다(`PartyMember` 에는
   * `isMe` 가 없다 — 판정의 주인은 화면이 아니라 세션이다).
   */
  readonly viewerPersonId: PersonId | null;
}

const EMPTY_PARTIES: readonly Party[] = [];
const EMPTY_CHARACTERS: readonly RunCharacterOption[] = [];
const EMPTY_BUNDLES: readonly BundleOptionWire[] = [];
/** 고른 묶음이 없을 때의 보스 목록. 매 렌더 새 배열을 만들면 하위 memo 가 무효화된다. */
const EMPTY_BUNDLE_BOSSES: readonly PartyBundleBossWire[] = [];

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 판(묶음) 줄의 **둘째 줄** — 이름이 보스와 어긋났을 때만 실제 보스
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 이 줄(예전 `bundleSubtitle`)은 묶음 목록 카드의 둘째 줄이었고 두 가지를 적었다.
 *
 *   ① **소속 파티**(2026-10-19 신고: *"일정 잡을땐 세대카 무고 가 있는데 파티관리에는 없음"*) — 묶음
 *      이름은 1단계 백필 때 파티 이름을 복사한 값이라 파티 개명을 따라가지 않는다(라이브 실측 활성 묶음
 *      33건 중 5건이 달랐다). 이름은 자동으로 다시 짓지 않는다 — "일부러 다른 이름" 과 "나중에 개명" 을
 *      가를 수 없고, 덮으면 `(돌먹)` 처럼 사람이 더한 정보가 사라진다.
 *   ② **보스 어긋남**(2026-10-17 파티원 신고: *"진듄더 세카데 4인을 익검4인으로 변경해서 일정
 *      넣을려고하니까 보스일정에 안나옴요"*) — 그 묶음은 목록에 있었고, 이름이 `진듄더 익세하카하적` 이라
 *      `익검` 을 찾는 눈에 걸리지 않았을 뿐이다. 증상은 "틀렸다" 가 아니라 **"못 찾았다"** 였다
 *      (판정 근거는 `findStaleBossMentions` 머리말).
 *
 * ★ 2026-12-10 — 목록이 **파티 카드**가 되면서 묶음은 파티 상세의 **판 줄**로만 보인다. 판 줄은 언제나
 *   한 파티의 것이고 머리에 그 파티 이름이 있으므로 ① 은 빠졌다(판마다 `파티 라온` 을 적으면 같은 말이
 *   일곱 번이다). ② 는 남는다 — 판 이름이 거짓말을 하면 여전히 그 판을 못 알아본다. 판 줄은 실제로 잡힐
 *   보스를 따로 적지만 그건 **켜진 보스만**이라, 묶음 전체가 무엇인지는 이 줄이 말한다.
 * ★ 어긋나지 않았으면 `null` 이고 줄 자체가 없다. 주황 경고로 두지 않는다 — 이 창에서는 묶음 이름을
 *   고칠 수 없고(집은 `/parties` 의 묶음 편집), 고칠 수 없는 자리의 경고는 읽은 사람이 할 일이 없다.
 *   고치는 길은 단건 상세(`이 판만 따로 →`)가 한 줄로 말한다.
 */
function roundSubtitle(bundle: BundleOptionWire): string | null {
  return bundle.staleBossMentions.length > 0 ? `보스 ${bundle.autoName}` : null;
}

/**
 * 묶음 하나에서 **내가 데려갈 캐릭터** 표식 재료 — 단건 상세 · 파티 상세의 판 줄이 이 함수 하나를 쓴다.
 *
 * ★ **내 캐릭터는 서버가 푼 값**이다(묶음 지정 → 파티 기본값). 그래서 `assigned` 가 **확정**이다 —
 *   파티축 목록에서는 본캐 폴백과 지정을 가를 수 없어 `null`(모름)이 나오는데(`resolveMyPartyOption`
 *   머리말), 묶음 payload 는 `myCharacterAssigned` 를 직접 싣고 온다.
 * ★ `member` 는 **얼굴 재료**다. 묶음 payload 의 `members` 에서 캐릭터 이름이 같은 줄을 찾아 쓰고, 못 찾으면
 *   이름만 담은 최소 brief 를 만든다 — 실루엣은 오류가 아니라 정상 상태다(§2.1.1).
 */
function bundleMine(bundle: BundleOptionWire): PartyOptionMine {
  if (bundle.myCharacterName === null) return { member: null, assigned: false };
  return {
    member: bundle.members.find(
      (member) => member.characterName === bundle.myCharacterName,
    ) ?? {
      displayName: bundle.myCharacterName,
      characterName: bundle.myCharacterName,
      characterLevel: null,
      characterClass: null,
      characterImageUrl: null,
      isGuest: false,
    },
    assigned: bundle.myCharacterAssigned,
  };
}

/** 보스 얼굴 줄 재료 — 카드 · 판 줄이 읽는 최소 모양. */
function bossBriefsOf(
  bosses: readonly PartyBundleBossWire[],
): PartyOptionData["bosses"] {
  return bosses.map((boss) => ({
    bossDifficultyId: boss.bossDifficultyId,
    koreanName: boss.koreanName,
    difficulty: boss.difficulty,
  }));
}

/**
 * **파티 카드** 한 장 — `/parties` 의 파티 카드(`party-bar.tsx` 의 `partyOptions`)와 **같은 함수**로 만든다.
 * 목록 카드와 파티 상세 머리가 이 함수 하나를 읽는다(출처가 두 벌이면 같은 파티가 두 자리에서 다르게 보인다).
 *
 * ★ **보스는 언제나 묶음 합집합**(`partyBossUnion` — 상한 없음)이다. 서버 `Party.bosses` 는 쓰지 않는다: 12개에서
 *   자르고(`MAX_PARTY_BOSS_BRIEFS`) 조회가 실패하면 조용히 `[]` 라, 카드와 상세의 보스 체크 목록이 갈라질 수 있다.
 *   순서 규칙은 같으므로(묶음 번호 → `sort_order`) 보스 12개 이하인 파티는 `/parties` 카드와 같은 줄이다
 *   (`partyBossUnion` 머리말 ⚠️).
 * ★ **이름 · 인원 · 구성원**은 파티 목록(`partiesQuery`)에 그 파티가 있으면 그것이다 — 게스트 얼굴 메우기가 그
 *   쿼리를 무효화해 새 얼굴이 그쪽으로 온다(`useGuestLookBackfill`). 없으면(처음 불러오는 중 · 실패 · 배포 스큐)
 *   **묶음 payload** 의 값이다. 그 값도 파티 단위다 — 서버가 `fetchParties` 의 `Party.members` 를 묶음마다
 *   그대로 싣는다(`fetchMyBundles` 의 `members: party.members`). 그래서 대체 카드도 얼굴 · 캐릭터 이름이 같고,
 *   목록이 두 번째 쿼리를 기다리며 막히지 않는다.
 * ★ **내 캐릭터**는 두 경우 모두 `resolveMyPartyOption(members, lens, undefined)` 다(`/parties` 의 고르지 않은
 *   카드와 같은 값 — `/parties` 는 고른 파티 하나만 구성원 조회로 `assigned` 를 확정한다). 대체 카드에도 "나"
 *   줄이 있으므로, 파티 목록이 늦게 와도 **카드 높이가 바뀌지 않는다.**
 * ★ 카드의 `partyId` 는 **실제 partyId** 다. 누르면 `pickListEntry` 가 그 파티의 판 수로 갈라 연다.
 * ★ 형제 컴포넌트를 만들지 않는다 — 그리는 것은 `PartyOption` 이 그대로 한다(근거는 `party-option.tsx`).
 */
function partyCardOf(
  group: PartyBundleGroup,
  party: Party | undefined,
  lens: MyPartyLens,
): PartyOptionData {
  const first = group.bundles[0];
  const members = party?.members ?? first.members;
  return {
    partyId: group.partyId,
    name: party?.name ?? first.partyName,
    memberCount: party?.memberCount ?? first.memberCount,
    members,
    bosses: bossBriefsOf(partyBossUnion(group.bundles)),
    mine: resolveMyPartyOption(members, lens, undefined),
  };
}

/**
 * 판(묶음) 하나로 일정에 가면 **구성원마다 데려갈 캐릭터** — 구성원 번호순, 캐릭터가 없으면 그 사람의 표시명.
 *
 * ★ 같은 보스를 도는 판끼리(`라온` 의 `하대 하카 익세 2인` ×3) 판 줄을 가르는 유일한 값이다(M1, 2026-12-10).
 *   서버가 `memberBossMinutes` 와 같은 함수로 고른 캐릭터다(`BundleOptionWire.memberCharacters`). 판 줄은 캐릭터
 *   **이름만** 적는다 — 본캐 여부(`isMain`)는 단건 참여자 줄의 `participantLabel` 이 쓰는 값이다(P1).
 * ★ **지도 순서를 그대로 쓴다**(N3). 서버가 `member_no` 순으로 채우고, 키가 UUID 라 객체 · JSON 이 넣은 순서를
 *   지킨다(정수처럼 보이는 키만 앞으로 재정렬되는데 UUID 는 하이픈이 있어 그럴 수 없다 — 실측). 예전에는 구성원
 *   조회가 오면 그 순서로 다시 늘어놓고 빈 값을 표시명으로 메워, 조회 전후로 줄의 순서 · 내용이 바뀌었다.
 *   이제 빈 값도 서버가 표시명으로 채워 오므로(이름에 `null` 이 없다) 이 함수는 조회를 기다리지 않는다.
 * ★ 표시명 대체는 `PartyMemberBrief.characterName` 머리말과 같은 규칙이다 — 캐릭터 없는 사람의 이름 자리에는
 *   표시명이 서고, `캐릭터 미정` 같은 꼬리표는 붙이지 않는다(2026-09-02 발주).
 * ★ 지도가 비었으면(옛 서버 응답 — `fetchMyBundles` 가 `{}` 로 접는다) 빈 배열이고, 판 줄은 그 줄을 그리지 않는다.
 */
function roundCharacterNames(bundle: BundleOptionWire): readonly string[] {
  return Object.values(bundle.memberCharacters).map(
    (character) => character.name,
  );
}

/**
 * 묶음 번호 표기 — **`N묶음`**(N2). `/parties` 의 묶음 목록(`party-bundle-list.tsx`) · 묶음 편집의 자동 이름
 * (`bundle-editor-dialog.tsx`)이 쓰는 그 호칭이다. `N번` 은 참여자 자리 번호(`SeatNumber` — `N번 참가자`)라
 * 섞으면 같은 창 안에서 "3번" 이 사람인지 묶음인지 갈리지 않는다. 판 줄 · 단건 머리 · 접근 이름이 이 함수 하나를
 * 쓴다. 번호가 없는 묶음(트리거가 채우므로 실제로는 없다)은 `null`.
 */
function bundleNoLabel(bundle: BundleOptionWire): string | null {
  return bundle.bundleNo === null ? null : `${String(bundle.bundleNo)}묶음`;
}

/**
 * 판 줄의 **이름표** — 묶음 번호(`N묶음`) + 판 이름 + 구성원 캐릭터(M1). 체크박스 · `이 판만 따로` 의 접근 이름이
 * 같은 글자를 쓰므로 줄마다 이름이 다르다(번호는 파티 안에서 유일하다 — §1.4, 재배열하지 않는다).
 */
function roundAccessibleLabel(
  bundle: BundleOptionWire,
  characterNames: readonly string[],
): string {
  const no = bundleNoLabel(bundle);
  const head = no === null ? bundle.name : `${no} ${bundle.name}`;
  if (characterNames.length > 0) return `${head} · ${characterNames.join(" · ")}`;
  return bundle.myCharacterName === null
    ? head
    : `${head} · ${bundle.myCharacterName}`;
}

/**
 * 제외 집합의 초기값 — **빈 집합이 곧 "전부 선택"**이다(머리말 2026-10-06).
 *
 * 모듈 상수 하나를 공유한다. `useState(new Set())` 처럼 호출부에서 만들면 리셋할 때마다
 * 새 참조가 생겨 "비어 있음"끼리도 같지 않게 되고, 파티를 되돌릴 때 불필요한 리렌더가
 * 붙는다. 비어 있는 상태는 하나이므로 객체도 하나다.
 */
const NO_EXCLUSIONS: ReadonlySet<string> = new Set<string>();

/**
 * `이 판만 따로 →` 로 파티 상세를 떠날 때 **저장해 두는 것**(L4, 2026-12-10). 단건 상세의 뒤로 버튼이 이 값으로
 * 파티 상세를 되살린다 — 판 · 보스 · 사람 제외 집합까지. 단건 상세는 보스 · 사람 제외 집합을 같은 state 로 쓰므로
 * (상세는 한 번에 하나만 열린다), 저장하지 않으면 단건에서 바꾼 체크가 파티 상세에 묻어 돌아오거나 반대로
 * 파티 상세에서 끈 것이 사라진다.
 * ★ 이름(`partyName`)은 떠난 순간의 값이다 — 뒤로 버튼 글자(`← 라온 판 목록`)가 목록 재조회 전에도 읽을 수 있게.
 *   버튼은 지금 목록에 그 파티가 있으면 그 이름을 먼저 쓴다.
 */
interface PartyDetailReturn {
  readonly partyId: string;
  readonly partyName: string;
  readonly excludedRoundIds: ReadonlySet<string>;
  readonly excludedBossIds: ReadonlySet<string>;
  readonly excludedPersonIds: ReadonlySet<string>;
}

/** 집합에서 하나를 켜고/끄는 순수 함수. 원본을 고치지 않는다(state 불변식). */
function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
}

export function TimetableRunDialog({
  startsAt,
  days,
  onClose,
  viewerPersonId,
}: TimetableRunDialogProps) {
  const queryClient = useQueryClient();
  const toaster = useToaster();
  const dayFieldId = useId();
  const timeFieldId = useId();

  /*
    ── 시작 요일 · 시각 (2026-12-10 — 머리말) ──────────────────────────────────
    ★ 초기값은 **누른 칸 그대로**이고, 날짜는 격자 열이 아니라 **실제 KST 날짜**다. 수요일 열의
      24:10 은 다음 주 목요일 00:10 이므로, 그 날짜가 `days` 에 없으면 선택지에 더한다
      (`dayOptions`) — 수요일로 접으면 하루 이른 시각이 조용히 잡힌다.
    ★ 부모가 칸을 바꿔 누를 때마다 `key` 로 다시 마운트하므로 초기값을 `useState` 에서 한 번만 읽는다.
  */
  const [startDayKey, setStartDayKey] = useState(() =>
    startsAt === null ? "" : kstDayKey(startsAt),
  );
  const [startTimeText, setStartTimeText] = useState(() =>
    startsAt === null ? "" : formatKst(startsAt, "HH:mm"),
  );

  /** 고른 **묶음**. `null` = 아직 고르지 않았다(목록만 보이는 상태). */
  const [pickedBundleId, setPickedBundleId] = useState<string | null>(null);

  /*
    ── 파티 상세 (2026-12-10) ────────────────────────────────────────────────────
    ★ 고른 **파티 카드**의 partyId — 활성 묶음이 2개 이상인 파티를 눌렀을 때만 선다(1개면 단건 상세다,
      `pickListEntry`). `pickedBundleId` 와 동시에 서지 않는다 — 고르는 함수가 서로를 비운다.
    ★ 판도 **빼기만 담는다**(아래 보스 · 파티원 제외 집합과 같은 규칙). 빈 집합 = 전 판이라, 재조회로 판이
      늘어도 초기값을 다시 심을 필요가 없다. 보스 · 파티원 체크는 단건 상세와 **같은 두 집합**을 쓴다 —
      상세는 한 번에 하나만 열리고, 고를 때마다 비운다.
    ★ 예외 하나 — **이미 고정팟인 판은 처음 열 때 빼 둔다**(`pickPartyGroup`). 매주 자동으로 잡히는 판을
      그대로 두면 같은 주에 두 벌이 생긴다. 사용자가 다시 켜면 켜진 채다(처음 한 번만 심는다).
  */
  const [pickedGroupPartyId, setPickedGroupPartyId] = useState<string | null>(
    null,
  );
  const [excludedRoundIds, setExcludedRoundIds] =
    useState<ReadonlySet<string>>(NO_EXCLUSIONS);
  /*
    ★ 단건 상세를 **파티 상세에서** 열었으면(`이 판만 따로 →`) 돌아갈 곳(L4 — `PartyDetailReturn`). 목록에서 바로 연
      단건이면 `null` 이고 뒤로는 목록이다. 목록 · 다른 파티를 고르는 모든 길이 비운다(`pickBundle` · `pickPartyGroup`).
  */
  const [partyDetailReturn, setPartyDetailReturn] =
    useState<PartyDetailReturn | null>(null);

  /*
    ★ **빼기만 담는다**(머리말 2026-10-06). 비어 있는 집합이 곧 "보스 전부 · 파티원
      전원"이라, 조회가 늦게 도착해도 초기값을 심을 필요가 없다.
    ★ 파티를 바꾸면 **반드시 비운다.** id 는 파티별로 다르니 남은 제외가 새 파티에
      걸릴 일은 없지만, 비우지 않으면 같은 파티로 되돌아왔을 때 아까 뺀 것이 조용히
      살아 있다 — 창이 "전부 선택"이라고 말하면서 그렇지 않은 상태다.
  */
  const [excludedBossIds, setExcludedBossIds] =
    useState<ReadonlySet<string>>(NO_EXCLUSIONS);
  const [excludedPersonIds, setExcludedPersonIds] =
    useState<ReadonlySet<string>>(NO_EXCLUSIONS);

  /*
    ★ 보스별 소요 시간의 **편집분만** 담는다(위 `DurationEdits` 머리말). 파티를 바꾸면
      반드시 비운다 — 다른 파티의 보스 id 가 겹칠 수 있고(같은 보스를 두 파티가 돈다),
      그러면 아까 고친 분이 새 파티에 조용히 따라붙는다.
  */
  const [durationEdits, setDurationEdits] =
    useState<DurationEdits>(NO_DURATION_EDITS);
  /*
    ★ 2026-10-21 저녁 — 여기 있던 "하나를 고치면 나머지도" 스위치(기본 켜짐)가 **없어졌다.**
      발주: *"대신 돌먹을 하는 경우도 있으니 이걸 직접 수정 하는거는 다른 보스 시간에
      영향을 주면 안되"*. 이 창에서 고친 분은 그 보스 하나에만 쓰인다
      (`boss-duration-estimate` 머리말 5절).
  */

  /*
    ★ **고정팟**(2026-12-08, 발주: *"고정팟 설정 기능좀 넣어줘"*). 켜면 서버가 이번 주 런을
      만든 뒤 규칙을 저장하고, 다음 주부터 매주 같은 요일·시각에 자동으로 잡는다
      (`server/fixed-slots.ts`). 기본은 꺼짐 — 한 번 잡는 일정이 대부분이고, 켜 두면
      사용자가 고르지 않은 다음 주 일정이 생긴다.
    ★ 묶음을 바꾸면 끈다. 다른 조합에 아까의 고정 의사가 따라가면 안 된다.
  */
  const [fixed, setFixed] = useState(false);

  /*
    ★ **이 창 인스턴스가 아직 화면에 있는가**(2026-12-10 2라운드). 부모가 칸마다 `key` 로 다시
      마운트하므로 창을 닫으면 이 인스턴스는 사라진다. 그 뒤 도착한 결과는
      ① 성공이어도 `onClose()` 를 부르지 않는다 — `onClose` 는 부모의 `setComposeAt(null)` 이라,
         그사이 다른 칸으로 연 **새 창**을 닫아 버린다. 성공 토스트는 창과 무관하게 띄운다.
      ② 실패면 보여 줄 창이 없으니 토스트로 말한다("앞의 3개 묶음은 잡혔고…" 를 아무도 못 보는 일).
    ★ 판정은 **훅 수준 콜백**(`useMutation` 옵션)에서 한다. `mutate(…, { onError })` 쪽 콜백은
      언마운트 뒤에 불리지 않는다(query-core `MutationObserver` — 구독자가 없으면 건너뛴다).
    ★ 쓰는 중 닫기는 막지 않는다. StrictMode 의 이중 실행 때문에 effect 안에서 다시 `true` 로 둔다.
  */
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const open = startsAt !== null;

  /**
   * ★ **창이 읽는 시작 시각은 이것 하나다**(prop `startsAt` 이 아니다). 형식이 틀리면 `null` —
   *   잡기 버튼이 꺼지고 미리보기 시각은 `—` 다.
   * ★ **왕복 불변식**: 두 칸을 안 건드렸으면 누른 칸의 값을 **그대로** 쓴다. `kstMoment` 로 다시
   *   만들어도 같은 값이지만(칸은 분 단위로 스냅된다), 같다는 사실을 계산에 기대지 않는다.
   */
  const startMinutes = minutesFromTimeText(startTimeText);
  const editedStartsAt: Date | null =
    startsAt === null || startMinutes === null || startDayKey === ""
      ? null
      : startDayKey === kstDayKey(startsAt) &&
          startTimeText === formatKst(startsAt, "HH:mm")
        ? startsAt
        : kstMoment(startDayKey, startMinutes);

  /**
   * 요일 선택지 = 그 주 날짜 칸 + (없으면) **누른 칸의 실제 날짜**. 라벨은 실제 날짜이고, 주가
   * 바뀌면 `(다음 주)` 를 붙인다 — 목 00:00 을 넘은 시각은 다음 주 일정 · 결정석이다(§1).
   */
  const dayOptions = useMemo(() => {
    const options = days.map((day) => ({ dayKey: day.dayKey, label: day.label }));
    if (startsAt === null) return options;
    const clicked = kstDayKey(startsAt);
    if (options.some((option) => option.dayKey === clicked)) return options;
    const firstDay = days[0];
    const otherWeek =
      firstDay !== undefined &&
      getWeekKey(kstMoment(clicked, 720)) !== getWeekKey(firstDay.dayStart);
    return [
      ...options,
      {
        dayKey: clicked,
        label: otherWeek
          ? `${formatKstDayKey(clicked)} (다음 주)`
          : formatKstDayKey(clicked),
      },
    ].sort((a, b) => a.dayKey.localeCompare(b.dayKey));
  }, [days, startsAt]);

  /**
   * **고를 목록** — 내 모든 파티의 활성 묶음. 평평하다(머리말 ⚠️).
   *
   * 티어: db(60초). 신선도는 묶음 뮤테이션 후 무효화가 지며, `/parties` 의 저장이
   * `queryKeys.db.party.myBundles()` 를 **명시해서** 날린다(형제 키라 접두사로 안 따라온다).
   */
  const bundlesQuery = useQuery({
    ...dbQueryOptions(queryKeys.db.party.myBundles()),
    queryFn: fetchMyBundles,
    enabled: open && viewerPersonId !== null,
  });

  const bundles = bundlesQuery.data ?? EMPTY_BUNDLES;
  /** 파티마다 판(활성 묶음)들 — 카드 한 장 = 파티 하나(`lib/bundle-groups.ts`). */
  const partyGroups = useMemo(() => groupBundlesByParty(bundles), [bundles]);

  /**
   * 파티 목록 — **카드 재료**와 얼굴 재료(게스트 얼굴 메우기 + 초상화 캐시).
   *
   * ★ 2026-12-10 — 목록 카드가 **파티 카드**가 되면서 이 쿼리가 카드의 이름 · 인원 · 구성원 얼굴을 준다
   *   (`partyCardOf`). **보스는 여기서 받지 않는다** — `Party.bosses` 는 12개 상한 · 실패 시 `[]` 라, 카드도 상세
   *   머리도 묶음 합집합(`partyBossUnion`)을 쓴다. 새 조회가 아니다 — 이 창이 예전부터 들고 있던 쿼리이고, 이
   *   창이 열릴 때 어차피 캐시에 있는 값이다.
   * ★ 이 쿼리가 아직 없거나 실패해도 목록은 막히지 않는다 — 이름 · 인원 · 구성원이 묶음 payload 의 파티 단위
   *   값으로 대체된다(`partyCardOf` — 같은 `Party.members` 에서 온 값이라 얼굴 · "나" 줄까지 같다).
   * ★ `useGuestLookBackfill` 도 `Party` 를 받아 돈다(그 훅이 이 쿼리를 무효화한다) — 게스트 얼굴은 그
   *   경로로만 채워진다.
   */
  const partiesQuery = useQuery({
    ...dbQueryOptions(queryKeys.db.party.list()),
    queryFn: fetchParties,
    enabled: open,
  });

  const parties = partiesQuery.data ?? EMPTY_PARTIES;
  const myParties = useMemo(
    () => parties.filter((party) => party.members.length > 0),
    [parties],
  );

  /*
    게스트 얼굴을 조용히 메운다. 화면 모양에는 아무 영향이 없고, 메울 것이 없으면
    요청도 나가지 않는다(훅 머리말). 창이 닫혀 있으면 아무 일도 하지 않는다.
  */
  useGuestLookBackfill(open, myParties);

  /*
    ★ **보스 조회가 없다**(머리말). 고른 묶음의 보스와 소요 시간은 목록 payload 에
      이미 들어 있다 — 그리고 그것이 **그 묶음의** 값이다.
  */
  const pickedBundle =
    bundles.find((bundle) => bundle.bundleId === pickedBundleId) ?? null;
  /*
    ★ 고른 파티(파티 상세). 재조회로 그 파티의 활성 묶음이 모두 사라지면 `null` 이 되어 목록으로 돌아간다.
      1개로 줄면 1판짜리 파티 상세로 남는다 — 그 판도 체크 · `이 판만 따로` 로 그대로 잡을 수 있다.
    ★ 단건이 서 있으면 파티 상세는 보지 않는다(고르는 함수가 서로를 비우므로 보통은 둘 다 서지 않는다).
  */
  const pickedGroup =
    pickedBundle === null
      ? findPartyGroup(partyGroups, pickedGroupPartyId)
      : null;
  /*
    ★ **사라진 파티의 선택은 지운다**(2026-12-10 2라운드 규칙을 파티 기준으로 옮겼다). 사라진 뒤에도 id 가
      남아 있으면, 재조회로 그 파티에 묶음이 다시 생기는 순간 목록을 보던 사람 앞에 파티 상세가 **저절로**
      다시 열리고 옛 제외(판 · 보스 · 사람)가 붙는다.
    ★ 판정은 **묶음 목록 캐시가 바뀌는 순간**에 한다 — 쿼리 캐시 구독(외부 저장소와의 동기화)의 콜백이다.
      effect 본문에서 곧바로 setState 하면 린트(`react-hooks/set-state-in-effect`)가 막고(실측: error), 렌더 중
      setState 는 하지 않는다. 사라진 그 렌더부터는 `pickedGroup === null` 이라 어차피 목록이 그려지므로, 여기서
      지우는 것은 "다시 생겼을 때 저절로 열리는" 것을 막는 일이다.
    ★ 판정 기준은 **그 파티의 활성 묶음이 하나라도 있는가** 하나다(`findPartyGroup` 과 같은 기준).
    ★ 단건이 서 있으면 `pickedGroupPartyId` 는 이미 `null` 이라(`pickBundle`) 이 구독은 서지 않는다 — 단건은 아래
      자기 구독이 맡는다. 제외 집합은 단건 상세와 같은 state 라, 단건을 보는 중에 여기서 비우면 그 체크가 날아간다.
    ★ 실패 문장은 지우지 않는다(목록 footer 가 그 요청의 실패를 남겨 보여 준다).
  */
  useEffect(() => {
    if (pickedGroupPartyId === null) return;
    const bundlesHash = hashKey(queryKeys.db.party.myBundles());
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated") return;
      if (event.query.queryHash !== bundlesHash) return;
      const data = event.query.state.data as
        | readonly BundleOptionWire[]
        | undefined;
      if (!Array.isArray(data)) return;
      if (data.some((bundle) => bundle.partyId === pickedGroupPartyId)) return;
      setPickedGroupPartyId(null);
      setExcludedRoundIds(NO_EXCLUSIONS);
      setExcludedBossIds(NO_EXCLUSIONS);
      setExcludedPersonIds(NO_EXCLUSIONS);
    });
  }, [pickedGroupPartyId, queryClient]);
  /*
    ★ **사라진 묶음의 단건 선택도 지운다**(2026-12-10 — 위 파티 상세 구독과 같은 방식 · 같은 근거). 예전에는
      `pickedBundleId` 가 남아, 보관된 묶음이 되살아나면(보관 해제) 목록을 보던 사람 앞에 단건 상세가 **저절로**
      열리고 옛 제외 · 고친 분 · 고정 체크가 붙어 있었다.
    ★ 외부 저장소 구독의 콜백에서 지운다 — effect 본문 setState 는 린트(`react-hooks/set-state-in-effect`)가 막는다.
    ★ 파티 상세로 돌아갈 자리(`partyDetailReturn`)도 비운다. 사라진 묶음에서 "판 목록으로" 를 누를 수는 없고, 그 렌더
      부터는 어차피 목록이 그려진다(`pickedBundle === null` · `pickedGroupPartyId === null`).
  */
  useEffect(() => {
    if (pickedBundleId === null) return;
    const bundlesHash = hashKey(queryKeys.db.party.myBundles());
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated") return;
      if (event.query.queryHash !== bundlesHash) return;
      const data = event.query.state.data as
        | readonly BundleOptionWire[]
        | undefined;
      if (!Array.isArray(data)) return;
      if (data.some((bundle) => bundle.bundleId === pickedBundleId)) return;
      setPickedBundleId(null);
      setPartyDetailReturn(null);
      setExcludedBossIds(NO_EXCLUSIONS);
      setExcludedPersonIds(NO_EXCLUSIONS);
      setDurationEdits(NO_DURATION_EDITS);
      setFixed(false);
    });
  }, [pickedBundleId, queryClient]);
  /** 파티 상세의 판들 — 원래 목록 순서(= 묶음 번호 순). 이 순서가 이어 잡히는 순서다. */
  const groupRounds: readonly BundleOptionWire[] =
    pickedGroup?.bundles ?? EMPTY_BUNDLES;
  /*
    참여자 조회의 파티 — 단건이면 그 묶음의 파티, 파티 상세면 그 파티. 한 파티의 판들은 구성원이 같으므로
    (구성원은 파티가 소유한다) 파티 상세의 참여자 체크는 이 목록 하나를 판마다 공유한다. 서버는 판마다 계획
    시점의 구성원과 다시 맞춰 보고, 어긋나면 그 판 이름을 붙여 400 을 준다(`createRunSequence` ·
    `withPlanParticipants`).
  */
  const membersPartyId = pickedBundle?.partyId ?? pickedGroup?.partyId ?? null;

  const membersQuery = useQuery({
    ...dbQueryOptions(queryKeys.db.party.members(membersPartyId ?? "none")),
    queryFn: () => fetchPartyMembers(membersPartyId ?? ""),
    enabled: open && membersPartyId !== null,
  });

  /**
   * 내가 데려갈 캐릭터. **서버가 요구하는 값**이라 비울 수 없다.
   *
   * 고르게 하지 않는 이유: 파티마다 데려갈 캐릭터는 `/parties` 에서 이미 정해 뒀고
   * (`party_participants.character_id`), 정하지 않았으면 본캐(목록 첫 행)가 맞다.
   * 특정 일정만 다른 캐릭으로 나가는 경우는 드물고, 그 조정은 이 창의 질문이 아니다.
   */
  const charactersQuery = useQuery({
    ...dbQueryOptions(queryKeys.db.characters.forRuns()),
    queryFn: fetchMyRunCharacters,
    enabled: open && viewerPersonId !== null,
  });

  const characters = charactersQuery.data ?? EMPTY_CHARACTERS;
  const partyBosses = pickedBundle?.bosses ?? EMPTY_BUNDLE_BOSSES;
  const members = membersQuery.data ?? [];

  /*
    ── 파티 카드 — `/parties` 와 같은 카드 (2026-12-10) ─────────────────────────────
    ★ **`PartyOption` 을 그대로 쓴다**(형제를 만들지 않았다 — 근거는
      `components/domain/party-option.tsx` 의 `subtitle` 머리말).
    ★ 내 캐릭터 판정은 `/parties` 의 파티 띠(`party-bar.tsx`)와 **같은 함수**다 — `myPartyLens(characters)` +
      `resolveMyPartyOption(members, lens, undefined)`. 보스는 묶음 합집합이다(서버 `Party.bosses` 가 아니다).
      재료의 출처와 대체 카드는 `partyCardOf` 머리말.
    ★ 새 조회가 없다 — `partiesQuery` · `charactersQuery` 는 이 창이 이미 들고 있던 쿼리다.
  */
  const lens = useMemo(() => myPartyLens(characters), [characters]);
  const listOptions = useMemo<readonly PartyOptionData[]>(() => {
    const partyById = new Map(
      parties.map((party) => [party.partyId, party] as const),
    );
    return partyGroups.map((group) =>
      partyCardOf(group, partyById.get(group.partyId), lens),
    );
  }, [partyGroups, parties, lens]);

  /*
    ── **실제로 등록될 것** ────────────────────────────────────────────────────
    아래 두 값이 등록에 들어가는 전부다. `partyBosses` · `members` 는 **목록을 그리는
    데만** 쓰고(체크 안 된 줄도 보여야 한다), 서버로 가는 것은 언제나 이쪽이다.
    규칙 하나로 고정해 두는 이유는 §6 — *"요약이 고른 것만 말해야 한다"* — 를 지키려면
    화면이 읽는 값과 전송되는 값이 **같은 변수**여야 하기 때문이다. 두 벌이 되면
    "전부라고 말하면서 일부만 잡히는" 거짓말이 다시 생길 자리가 열린다.
  */
  const goingBosses = partyBosses.filter(
    (entry) => !excludedBossIds.has(entry.bossDifficultyId),
  );
  const goingMembers = members.filter(
    (member) => !excludedPersonIds.has(member.personId),
  );


  /**
   * ★ 우선순위는 **① 묶음 지정 → ② 파티 기본값 → ③ 본캐**다. 서버가 ①②를 이미 풀어
   *   `myCharacterId` 로 내려 주므로(`fetchMyBundles`) 여기서는 ③만 더한다 —
   *   `fetchMyRunCharacters` 가 본캐를 맨 앞으로 정렬하므로 `characters[0]` 이 본캐다.
   *   **같은 순서가 서버 쪽 `createPartyRuns` 에도 있다**(묶음 → 파티 → 본캐). 두 곳이
   *   어긋나면 화면이 보여 준 캐릭터와 실제로 등록되는 캐릭터가 달라진다.
   * ★ 서버가 준 id 도 `characters` 안에서 **다시 찾는다** — 추적을 끊은 캐릭터가 묶음에
   *   남아 있을 수 있고, 목록에 없는 id 를 그대로 보내면 서버가 400 으로 거절한다.
   * ★ 판정은 `pickRunCharacterId` 한 함수다. **고정팟 자동 생성이 주마다 같은 함수로** 만든
   *   사람의 캐릭터를 다시 정한다(`server/fixed-slots.ts`) — 두 벌이면 등록 때와 다음 주가 갈린다.
   */
  const characterId = pickRunCharacterId(
    characters.map((entry) => entry.characterId),
    pickedBundle?.myCharacterId ?? null,
  );
  /** 고른 묶음에 이미 걸린 고정팟(`BundleOptionWire.fixedSlot`). 있으면 고정 체크를 막는다. */
  const bundleFixedSlot = pickedBundle?.fixedSlot ?? null;
  /**
   * 위 `characterId` 가 **사람이 고쳐 둔** 보스별 분(`character_boss_plans.duration_minutes`).
   * 서버가 같은 캐릭터의 같은 행을 읽는다 — 그래서 미리보기의 내 몫 배율이 저장과 같다.
   * ★ 캐릭터별 보스 관리에서 값을 고치면 `characters.forRuns()` 가 무효화된다
   *   (`boss-plan-workspace` 의 `applyBundle`) — 안 그러면 60초 동안 옛 분이 그려진다.
   */
  const myCharacterMinutes =
    characters.find((entry) => entry.characterId === characterId)
      ?.bossMinutes ?? null;
  /**
   * ★ **소요 시간 추정의 참여자 = 체크한 사람들**(`boss-duration-estimate` 머리말 4절).
   *   서버가 같은 사람(`participantPersonIds` — 아래 `submit`)과 같은 캐릭터로 만든다:
   *   본인은 이 창이 보내는 `characterId` 의 값, 나머지는 서버가 푼 그 사람의 캐릭터 값
   *   (`memberBossMinutes` — 묶음 → 파티 → 본캐), 게스트는 `null`(미보정).
   */
  const durationParticipants: DurationParticipants = goingMembers.map(
    (member) =>
      member.personId === viewerPersonId
        ? myCharacterMinutes
        : (pickedBundle?.memberBossMinutes[member.personId] ?? null),
  );

  const createRun = useMutation({
    mutationFn: (
      input: CreateRunBundleInput & {
        readonly bundleId: string;
        readonly fixed: boolean;
        /**
         * 보내지 않는다(`registerPartyRunBundle` 이 본문을 필드별로 만든다) — 토스트 요약 재료.
         * ★ 콜백이 렌더 클로저의 `pickedBundle` 을 읽으면 결과가 올 때 **그때 보고 있는 묶음**(또는
         *   닫힌 창의 마지막 값)을 적는다. 보낸 순간의 이름을 변수에 실어 그것만 읽는다.
         */
        readonly summaryNames: {
          readonly bundleName: string;
          readonly partyName: string;
        };
      },
    ) => registerPartyRunBundle(input),
    /*
      ★ 무효화는 **onSettled** 다(2026-12-10 2라운드 — 파티 상세 등록과 같은 규칙). 보스마다 따로
        INSERT 하므로 실패해도 앞 런은 남을 수 있고, 수 23:40 에 보스 둘이면 뒤 런은 W+1 이다.
        주차는 `settledWeekKeys` 가 정한다(시작 주 + 응답 런들의 주 · 실패면 시작 주 + 다음 주).
      ★ 주차의 기준은 **요청에 실린 값**(`input.scheduledAt`)이다. 누른 칸(prop)이 아니다 —
        창에서 시각을 바꿔 잡았으면 둘이 다르고, 칸의 주차를 날리면 잡은 주가 낡은 채 남는다.
    */
    onSettled: (registered, _error, input) => {
      const weekKey = getWeekKey(input.scheduledAt);
      /*
        ⚠️ ═══════════════════════════════════════════════════════════════════════
          **옮겨 온 목록이라고 그대로 믿으면 안 된다 — 뮤테이션의 효과가 달라졌다.**
          ═══════════════════════════════════════════════════════════════════════
          예전 주석은 *"무효화 목록은 예전 등록 뮤테이션과 같다. 옮겨 온 것이므로 판단은
          이미 검증된 그대로다"* 였다. 그 문장이 2026-10-11 의 결함을 그대로 만들었다:
          이 뮤테이션은 이제 런만 만들지 않고 **보스별 소요 시간을 쓴다**
          (`bossDurationMinutes` 를 실어 보내면 서버가 그 묶음에도 저장한다). 그런데
          목록에 `party.bosses` 가 없어서, 스우를 20→40 으로 잡고 다른 빈 칸에서 같은
          파티를 고르면 **칸이 다시 비어 있고 끝 시각이 20분 짧았다.**
          §2.4 Rule 5 가 말하는 바로 그 함정이며, 교훈은 "목록이 같다"가 아니라
          **"효과가 바뀌면 목록을 다시 센다"** 다.
          ★ 2026-10-16 — 그 값이 가는 곳이 **묶음**으로 바뀌었다. 그래서 목록을 다시
            셌고 두 줄이 늘었다(`party.bundles(partyId)` · `party.myBundles()`).
            이 창이 **읽는 목록이 바로 `myBundles()`** 이므로 그것을 빼먹으면 소요 시간을
            고쳐 잡은 뒤 다른 빈 칸에서 같은 묶음을 골랐을 때 옛 분이 그려진다.
      */
      for (const touched of settledWeekKeys(input.scheduledAt, registered?.runs)) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.db.runs.list(input.partyId, touched),
        });
        /*
          ★ **그 주 시간표.** `runs.list` 는 파티별 키라 시간표(`runs.timetable`)를
            덮지 못한다 — 접두사가 겹치지 않아 자동으로 따라오지 않는다. 이걸 빼먹으면
            방금 잡은 일정이 **바로 지금 보고 있는 화면**에 안 나타난다.
        */
        void queryClient.invalidateQueries({
          queryKey: queryKeys.db.runs.timetable(touched),
        });
        /* 파티 카드의 "이번 주 일정 N건". 파티 자체는 안 바뀌었으므로 `mine` 만 짚는다. */
        void queryClient.invalidateQueries({
          queryKey: queryKeys.db.party.mine(touched),
        });
      }
      /*
        ★ **이 창이 방금 쓴 값이다.** 소요 시간을 고쳐 보냈으면 서버가 `party_bosses` 에
          저장하므로, 이 키를 날려야 다음에 이 창을 열 때(그리고 `/parties` 와 파티 편집
          창에서) 고친 값이 보인다. 형제인 `run-detail-dialog` 가 같은 이유로 같은 키를
          날린다 — 두 창이 같은 컬럼을 쓰니 무효화도 같아야 한다.
          ⚠️ 고치지 않았을 때도 날린다. 비용은 그 파티 한 건의 재조회뿐이고, 조건을 달면
             "어떤 조건일 때 날리는가"가 또 하나의 틀릴 자리가 된다.
      */
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.party.bosses(input.partyId),
      });
      /*
        ★ **묶음 두 키.** `bundles(partyId)` 는 `/parties` 의 묶음 카드가 읽고,
          `myBundles()` 는 **이 창**이 읽는다. 둘은 서로의 접두사가 아니므로(§2.4 경고)
          각각 적는다 — 하나만 적으면 다른 화면이 옛 소요 시간을 들고 남는다.
      */
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.party.bundles(input.partyId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.party.myBundles(),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.dashboard.root(),
      });
      /*
        ★ **고정팟이면 다음 주도 바뀌었다.** 서버가 등록 직후 다음 주 런을 만들어 두므로
          (`createFixedSlotForRuns`) 다음 주 시간표 · 파티 목록 · 파티 카드도 낡았다.
          묶음 두 키(`/parties` 의 "고정 · 매주 …" 줄)는 위에서 이미 날렸다.
          ⚠️ 접두사로 덮이지 않는다 — 주차가 키의 일부라 이번 주 키가 다음 주를 덮지 못한다.
          ★ **성공 응답이 있을 때만**이다 — 규칙은 런을 다 만든 뒤에 저장되므로, 요청이 실패했으면
            고정도 없다(위 `settledWeekKeys` 가 이미 시작 주와 다음 주를 날렸다).
      */
      if (input.fixed && registered !== undefined) {
        /*
          다음 주 + **서버가 실제로 만든 회차**(지난 칸을 고정하면 이번 주도 만들어진다), 그리고
          **각각의 그다음 주**. 회차(서버가 런에 찍는 `fixed_occurrence_week_key`)는 시간표의 주차
          키와 다를 수 있다 — 수 23:30 묶음은 목 00:00 을 넘어 다음 주차 키에 뒤 보스를 둔다. 그래서
          다음 회차를 만들면 W+2 시간표도 바뀐다. 집합이라 겹치는 주를 두 번 날리지 않는다.
        */
        const touchedWeekKeys = new Set(
          [shiftWeekKey(weekKey, 1), ...(registered.fixed?.createdWeekKeys ?? [])].flatMap(
            (occurrence) => [occurrence, shiftWeekKey(occurrence, 1)],
          ),
        );
        for (const touched of touchedWeekKeys) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.db.runs.list(input.partyId, touched),
          });
          void queryClient.invalidateQueries({
            queryKey: queryKeys.db.runs.timetable(touched),
          });
          void queryClient.invalidateQueries({
            queryKey: queryKeys.db.party.mine(touched),
          });
        }
      }
    },
    // 창이 살아 있으면 footer 의 `ErrorState` 가 말한다. 닫힌 뒤 도착한 실패만 토스트다(`aliveRef`).
    onError: (error) => {
      if (aliveRef.current) return;
      toaster.notify({
        tone: "error",
        title: "일정을 잡지 못했습니다",
        description: error.message,
      });
    },
    onSuccess: (registered, input) => {
      const created = registered.runs;
      if (created[0] === undefined) return;
      const startedAt = input.scheduledAt;
      /*
        ⚠️ **창을 닫고 결과를 말한다**(2026-08-28 발주 지적: *"등록을 눌러도 반응이없음.
           생성된건지 확인안됨"*). 사용자가 볼 수 있는 것이 하나도 안 바뀌면 성공과
           "아무 일도 일어나지 않음"이 구별되지 않고, 그 상태에서 할 수 있는 일은 다시
           누르는 것뿐이라 중복 등록으로 이어진다.
        ★ 이미 닫힌 창이면 닫지 않는다 — 그사이 연 새 창이 닫힌다(`aliveRef`). 토스트는 그대로다.
      */
      if (aliveRef.current) onClose();
      const summary = `${input.summaryNames.bundleName} · ${input.summaryNames.partyName} · ${formatKstFull(startedAt)} 시작`;
      const fixedResult = registered.fixed;
      if (!input.fixed || fixedResult === null) {
        toaster.notify({
          tone: "success",
          title: `일정 ${String(created.length)}건을 잡았습니다`,
          description: summary,
        });
        return;
      }
      /*
        ★ 고정팟은 **네 갈래로 말한다** — 서버가 실제로 한 일만(우리가 성공했다고 지어내지 않는다).
          ① 규칙 저장 실패: 이번 주는 잡혔고 고정은 안 됐다(서버가 201 + `fixed.error`).
          ② 규칙은 저장됐지만 등록 직후 끝났다(`fixed.endedReason` — 3라운드 N5). "매주 자동으로
             잡힙니다" 라고 말하면 거짓이다.
          ③ 규칙은 됐지만 다음 주를 지금 못 만들었다(겹침 409 등).
          ④ 다 됐다.
        ★ 설명(description)과 사유(detail)는 **서로 맞아야 한다**(3라운드 N6). 설명은 "무엇이
          안 됐는가" 만 말하고, "그다음에 어떻게 되는가" 는 사유 문장이 말한다 — 사유마다 다음이
          다르다(겹침은 다음 주부터 이어지고, 만든 사람 이탈은 다시 들어와야 이어진다). 예전 설명은
          모든 사유에 "그다음 주부터 다시 잡힙니다" 를 붙여, 사유와 어긋나는 약속을 했다.
      */
      if (fixedResult.error !== null) {
        toaster.notify({
          tone: "warning",
          title: `일정 ${String(created.length)}건은 잡았지만 고정은 저장하지 못했습니다`,
          description: `${summary} — 이번 주 한 번만 잡혔습니다.`,
          detail: fixedResult.error,
        });
        return;
      }
      const slotTime = fixedSlotTimeOf(startedAt);
      const fixedLabel = describeFixedSlot(slotTime);
      if (fixedResult.endedReason !== null) {
        const madeWeeks = fixedResult.createdWeekKeys.length;
        toaster.notify({
          tone: "warning",
          title: `일정 ${String(created.length)}건은 잡았지만 고정팟은 바로 끝났습니다`,
          description:
            madeWeeks === 0
              ? `${summary} — 이번 주 한 번만 잡혔습니다.`
              : `${summary} — 함께 잡은 ${String(madeWeeks)}주치 일정은 남아 있고, 그 뒤로는 자동으로 잡지 않습니다.`,
          detail: describeFixedSlotEndReason(fixedResult.endedReason),
        });
        return;
      }
      const firstFailure = fixedResult.failedWeeks[0];
      if (firstFailure !== undefined) {
        // 주차 키(`2026-W51`)는 사람이 읽는 말이 아니다 — 그 주의 그 날짜로 적는다.
        const failedDay = formatKst(
          fixedSlotInstant(firstFailure.weekKey, slotTime),
          "M/d",
        );
        toaster.notify({
          tone: "warning",
          title: `고정팟을 걸었습니다 · ${fixedLabel}`,
          /*
            `retry` = 일시 오류라 서버가 매시 다시 시도한다("아직") — 아니면 그 주는 자동으로 잡히지
            않는다. 어느 쪽이든 그다음 이야기는 사유(`detail`)가 한다(위 ★ 설명과 사유).
          */
          description: firstFailure.retry
            ? `이번 일정 ${String(created.length)}건은 잡혔지만 ${failedDay} 일정은 아직 만들지 못했습니다.`
            : `이번 일정 ${String(created.length)}건은 잡혔지만 ${failedDay} 일정은 자동으로 잡지 못했습니다.`,
          detail: firstFailure.reason,
        });
        return;
      }
      toaster.notify({
        tone: "success",
        title: `고정팟을 걸었습니다 · ${fixedLabel}`,
        description:
          fixedResult.createdWeekKeys.length === 0
            ? `${summary} · 다음 주부터 매주 자동으로 잡힙니다.`
            : fixedResult.createdWeekKeys.length === 1
              ? `${summary} · 다음 주 일정도 함께 잡았습니다.`
              : `${summary} · 앞으로 ${String(fixedResult.createdWeekKeys.length)}주치 일정도 함께 잡았습니다.`,
      });
    },
  });

  /*
    ── 파티 상세 — **실제로 등록될 것** (2026-12-10) ──────────────────────────────────
    단건의 `goingBosses` · `goingMembers` 와 같은 규칙이다: 화면이 그리는 값과 보내는 값이 **같은 변수**다.
    ★ 판 = 그 파티의 판(활성 묶음), **원래 목록 순서** — 그 순서가 이어 잡히는 순서다.
    ★ 보스 체크 목록 = 그 판들의 보스 **합집합**(`partyBossUnion` — `/parties` 카드의 "보스 N" 과 같은 규칙).
      판마다 실제로 잡힐 보스 = **그 판 보스 ∩ 켜진 보스**, 그 묶음의 순서(`RoundPlan.bosses`). 그래서 보스
      하나를 끄면 그 보스를 가진 **모든 판에서** 빠지고, 켜진 보스가 하나도 남지 않은 판은 건너뛴다(보내지
      않는다).
    ★ 참여자 = 위 `goingMembers`(그 파티의 구성원 조회 − 뺀 사람). 한 파티의 판들은 구성원이 같아 공유한다.
  */
  /*
    손 memo 를 두지 않는다 — 판 열 개 남짓 × 보스 수십 개의 합이라 매 렌더 다시 세도 싸다. `useMemo` 로 감싸면
    린트 `react-hooks/preserve-manual-memoization` 이 "기존 memo 를 보존할 수 없다" 로 막는다(실측: error — 의존값이
    렌더마다 새로 만들어지는 `groupRounds` 다). 이 프로젝트에는 React Compiler 가 켜져 있지 않다(`next.config.ts`
    에 `reactCompiler` 가 없다) — 그 린트 규칙만 컴파일러와 같은 판정을 한다.
  */
  const groupBosses = partyBossUnion(groupRounds);
  /*
    ★ **판들의 보스 합집합이 0개**(M2) — 활성 묶음이 전부 보스 0개다. 이 파티로는 잡을 수 없고, 할 일은 `/parties`
      에서 보스를 담는 것뿐이다. 단건 상세의 같은 상태와 같은 `EmptyState` 를 보이고, 빈 보스 목록 · "끈 보스는…"
      안내 · footer 의 빨간 이유는 그리지 않는다(체크를 바꿔 고칠 수 있는 상태가 아니다).
  */
  const groupHasNoBosses = groupBosses.length === 0;
  const roundPlans: readonly RoundPlan[] = groupRounds.map((round) => ({
    bundle: round,
    checked: !excludedRoundIds.has(round.bundleId),
    bosses: round.bosses.filter(
      (boss) => !excludedBossIds.has(boss.bossDifficultyId),
    ),
    droppedBosses: round.bosses.filter((boss) =>
      excludedBossIds.has(boss.bossDifficultyId),
    ),
  }));
  const checkedRoundCount = roundPlans.filter((plan) => plan.checked).length;
  /** **보낼 판** — 체크했고 잡힐 보스가 하나 이상인 판. 전송 본문 · 예상 시각 · 건수가 이 목록 하나를 읽는다. */
  const sendPlans = roundPlans.filter(
    (plan) => plan.checked && plan.bosses.length > 0,
  );
  /** 체크했지만 잡힐 보스가 없어 건너뛰는 판 수 — 판 목록 머리가 말한다. */
  const skippedRoundCount = checkedRoundCount - sendPlans.length;
  /**
   * `갈 보스 N/M` 의 N — **보낼 판에 실제로 들어가는 서로 다른 보스 수**(L3). 켜져 있어도 체크한 판 어디에도
   * 없는 보스는 잡히지 않으므로 세지 않는다. M 은 합집합 크기(`groupBosses.length`)다.
   */
  const goingGroupBossCount = new Set(
    sendPlans.flatMap((plan) => plan.bosses.map((boss) => boss.bossDifficultyId)),
  ).size;
  /** 보스 체크에서 켜 둔 보스 수(판 체크와 무관) — 꺼진 이유 한 줄이 "보스를 다 껐다" 와 "체크한 판에 없다" 를 가른다. */
  const enabledGroupBossCount = groupBosses.filter(
    (entry) => !excludedBossIds.has(entry.bossDifficultyId),
  ).length;
  /**
   * 파티 상세로 잡히는 일정 수 = Σ(보낼 판의 잡힐 보스 수)(보스 하나 = 런 하나). 판마다 보스 수가 달라
   * `판 × 보스` 로 세지 않는다. 버튼과 성공 토스트가 같은 수를 말한다.
   */
  const groupRunCount = sendPlans.reduce(
    (sum, plan) => sum + plan.bosses.length,
    0,
  );
  /**
   * 보스마다 **체크한 판 중** 몇 판에 들어 있나(L3) — 보스 체크 줄 끝의 `N판` 이 "끄면 몇 판에서 빠지나 · 켜면 몇
   * 판에 들어가나" 를 말하는 재료. 체크를 끈 판은 어차피 보내지 않으므로 세지 않는다. 0 이면(지도에 없으면) 그 줄은
   * `체크한 판에 없음` 이고 위 N 에서도 빠진다. 판 자신의 보스(`round.bosses`)로 센다 — 보스를 꺼도 수는 그대로다.
   */
  const roundCountByBossId = new Map<string, number>();
  for (const plan of roundPlans) {
    if (!plan.checked) continue;
    for (const boss of plan.bundle.bosses) {
      roundCountByBossId.set(
        boss.bossDifficultyId,
        (roundCountByBossId.get(boss.bossDifficultyId) ?? 0) + 1,
      );
    }
  }
  /** 참여자 목록(그 파티의 구성원 조회)이 왔는가. 오기 전에는 보낼 사람도, 예상 시각도 없다. */
  const groupMembersLoaded = membersQuery.data !== undefined;
  /*
    ★ **보내는 값 = 그리는 값**(2026-12-10 2라운드). `sendPlans` 와 아래 사람 목록이 전송 본문(`submitGroup`)과
      예상 시각(`previewSequence`) · 1/n 문장이 읽는 **유일한 변수**다.
  */
  const groupPersonIds = goingMembers.map((member) => member.personId);
  /*
    예상 구간. 구성원 조회가 오기 전이거나 보낼 판 · 사람이 없으면 그리지 않는다 — 판 줄의 시각 자리는 `—`
    이고, 왜인지는 footer 한 줄(불러오는 중 · 이유)이 말한다.
  */
  const groupPreview =
    editedStartsAt === null ||
    pickedGroup === null ||
    !groupMembersLoaded ||
    sendPlans.length === 0 ||
    groupPersonIds.length === 0
      ? []
      : previewSequence(
          editedStartsAt,
          sendPlans,
          groupPersonIds,
          characters,
          viewerPersonId,
        );
  const previewByRound = new Map(
    groupPreview.map((row) => [row.bundleId, row] as const),
  );

  /*
    ── 파티 상세의 등록 — 체크한 판들을 이어서 (`POST /api/schedule/runs/sequence`) ─────────────
    ★ 판마다 보스를, 참여자를 **언제나 명시해서** 보낸다(2026-12-10 2라운드 — 단건과 같다). 생략하면 서버가
      판마다 계획 시점의 "전부 · 전원" 으로 잡아, 캐시가 낡은 동안 더해진 사람 · 보스가 화면이 말한
      "N명 · N건" 밖에서 잡힌다(`entry_party_size` 까지 틀린다). 명시하면 잡히는 것은 화면이 말한 것이고,
      그사이 빠진 것은 서버의 ⊆ 검사가 그 판 이름을 붙인 400 으로 알린다.
  */
  const createSequence = useMutation({
    mutationFn: (input: {
      readonly scheduledAt: Date;
      /** 판마다 (묶음, 그 판에서 잡을 보스). 배열 순서 = 잡히는 순서. */
      readonly rounds: readonly RunSequenceRound[];
      readonly participantPersonIds: readonly string[];
      /**
       * 보내지 않는다 — 무효화할 파티(응답이 없는 실패에서도 알 수 있게 들고 간다). 판들은 모두 이 파티의
       * 것이고, 참여자 체크 목록도 이 파티의 구성원 조회다.
       */
      readonly partyId: string;
      /**
       * 보내지 않는다 — 토스트 요약 재료(파티 이름). 콜백이 렌더 클로저의 `pickedGroup` 을 읽으면 결과가 올 때
       * **그때 보고 있는** 파티(또는 닫힌 창의 마지막 값)를 적는다. 보낸 순간의 이름을 변수에 실어 그것만 읽는다.
       */
      readonly summaryName: string;
    }) =>
      registerPartyRunSequence({
        scheduledAt: input.scheduledAt,
        rounds: input.rounds,
        participantPersonIds: input.participantPersonIds,
      }),
    /*
      ★ **성공 · 실패 모두** 날린다(§2.4 Rule 5). 쓰는 도중 실패하면 앞 판은 이미 잡혀 있다 —
        실패라고 무효화를 건너뛰면 시간표가 "아무것도 안 잡혔다" 로 남아 다시 누르게 만든다.
      ★ 주차는 단건과 같은 `settledWeekKeys` 다 — 이어 잡다 목 00:00 을 넘으면 뒤 판은 다음
        주차 키를 갖는다.
      ★ 키를 하나씩 적는다. `runs.list` · `runs.timetable` · `party.mine` 은 서로의 접두사가 아니다
        (§2.4 경고). `party.bundles` 는 `/parties` 묶음 카드의 "잡힌 일정 N건"(`runCount`)이 낡지
        않게 — 단건 경로도 같은 키를 날린다.
      ★ **`myBundles()` · 그 파티의 `party.members(id)` 도 날린다**(2026-12-10 3라운드). 서버가 "목록을 새로
        불러와 주세요" 로 거절하는 두 경우(고른 사람이 지금 구성원이 아님 · 고른 보스가 그 판에 없음)는 이 창이
        들고 있는 두 목록이 낡았다는 뜻인데, 창을 연 채로는 재조회가 일어나지 않아 같은 400 이 되풀이됐다.
        날리면 ① 그 파티의 판이 모두 사라졌으면 구독(`pickedGroupPartyId` effect)이 상세를 닫고 갱신된 목록을
        보여 주고, ② 아니면 갱신된 판 · 보스 · 구성원으로 체크 목록이 다시 그려져 그대로 다시 잡을 수 있다.
        성공이어도 날린다 — 단건 `createRun.onSettled` 가 `myBundles` 를 언제나 날리는 것과 맞춘다.
      ⚠️ 소요 시간을 보내지 않으므로 묶음 분은 바뀌지 않는다 — `party.bosses` 는 날리지 않는다(단건 경로는
         편집한 분을 저장하기 때문에 날린다).
    */
    onSettled: (registered, _error, input) => {
      const partyIds = new Set<string>([
        input.partyId,
        ...(registered?.bundles.map((bundle) => bundle.partyId) ?? []),
      ]);
      for (const weekKey of settledWeekKeys(
        input.scheduledAt,
        registered?.runs,
      )) {
        for (const partyId of partyIds) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.db.runs.list(partyId, weekKey),
          });
        }
        void queryClient.invalidateQueries({
          queryKey: queryKeys.db.runs.timetable(weekKey),
        });
        void queryClient.invalidateQueries({
          queryKey: queryKeys.db.party.mine(weekKey),
        });
      }
      for (const partyId of partyIds) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.db.party.bundles(partyId),
        });
        // 위 ★ — 구성원 ⊆ 거절 뒤 이 창이 갱신된 구성원으로 다시 잡을 수 있게(체크 목록의 조회 키).
        void queryClient.invalidateQueries({
          queryKey: queryKeys.db.party.members(partyId),
        });
      }
      // 위 ★ — 이 창이 읽는 목록. 그 파티의 판이 모두 사라졌으면 구독이 상세를 닫는다.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.party.myBundles(),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.db.dashboard.root(),
      });
    },
    // 단건과 같다 — 창이 살아 있으면 footer 의 `ErrorState`, 닫힌 뒤 도착한 실패만 토스트(`aliveRef`).
    onError: (error) => {
      if (aliveRef.current) return;
      toaster.notify({
        tone: "error",
        title: "일정을 잡지 못했습니다",
        description: error.message,
      });
    },
    /*
      창을 닫고 **서버가 돌려준** 구간으로 말한다 — 화면의 예상이 아니다(`previewSequence` ⚠️).
      ★ 이미 닫힌 창이면 닫지 않는다(`aliveRef`). 토스트는 그대로다.
      ★ 이름은 **보낸 순간의 파티 이름**(`input.summaryName`)이다 — 단건의 `summaryNames` 와 같은 규칙.
      ★ 판별 시각을 `detail` 에 늘어놓지 않는다 — `detail` 은 12px 고정폭 · `break-all` 이라 한글
        이름이 글자 중간에서 끊긴다. 파티 이름 · 판 수 · 전체 구간 한 문장(14px)이면 충분하고,
        판별 시각은 방금 갱신된 시간표가 보여 준다.
    */
    onSuccess: (registered, input) => {
      if (aliveRef.current) onClose();
      const first = registered.bundles[0];
      const last = registered.bundles[registered.bundles.length - 1];
      const rounds = `${input.summaryName} · ${String(registered.bundles.length)}판`;
      toaster.notify({
        tone: "success",
        title: `일정 ${String(registered.runs.length)}건을 잡았습니다`,
        description:
          first === undefined || last === undefined
            ? rounds
            : `${rounds} · ${formatKstFull(first.startsAt)} ~ ${clockFrom(first.startsAt, last.endsAt)}`,
      });
    },
  });

  /*
    ── 다른 일을 시작하면 지난 실패를 지운다 (2026-12-10 2라운드) ─────────────────────
    ★ 창 안 오류는 **다른 일을 시작하기 전까지만** 유효하다 — 시각 · 요일을 바꾸거나, 묶음 · 파티를
      고르거나, 판 · 보스 · 참여자 체크를 바꾸면 그 문장은 더 이상 지금 화면의 이야기가 아니다
      (A 의 409 가 B 아래 남는 일).
    ★ 오류 상태일 때만 지운다. 쓰는 중에는 입력이 잠겨 있어 여기 올 일이 없고, 성공 상태를 지울
      이유도 없다.
  */
  const clearRunError = () => {
    if (createRun.isError) createRun.reset();
  };
  const clearSequenceError = () => {
    if (createSequence.isError) createSequence.reset();
  };

  /**
   * 묶음 하나로 단건 상세를 열거나(`id`) 목록으로 돌아간다(`null`). 파티 상세 선택도, 파티 상세로 돌아갈 자리
   * (`partyDetailReturn`)도 함께 비운다 — 목록에서 바로 연 단건의 뒤로는 목록이다. 파티 상세에서 여는 길은
   * `openSingleFromGroup` 이 이 함수를 부른 **뒤에** 돌아갈 자리를 심는다.
   */
  const pickBundle = (bundleId: string | null) => {
    clearRunError();
    clearSequenceError();
    setPickedBundleId(bundleId);
    setPickedGroupPartyId(null);
    setPartyDetailReturn(null);
    setExcludedRoundIds(NO_EXCLUSIONS);
    setExcludedBossIds(NO_EXCLUSIONS);
    setExcludedPersonIds(NO_EXCLUSIONS);
    setDurationEdits(NO_DURATION_EDITS);
    setFixed(false);
  };

  /**
   * 파티 상세의 판 줄 `이 판만 따로 →` (L4). 단건 상세를 열기 전에 **지금 파티 상세의 체크를 저장**해 두고
   * (`PartyDetailReturn`), 단건의 뒤로 버튼(`backFromSingle`)이 그것으로 파티 상세를 되살린다.
   */
  const openSingleFromGroup = (bundleId: string) => {
    if (pickedGroup === null) {
      pickBundle(bundleId);
      return;
    }
    const saved: PartyDetailReturn = {
      partyId: pickedGroup.partyId,
      partyName:
        listOptions.find((option) => option.partyId === pickedGroup.partyId)
          ?.name ?? pickedGroup.bundles[0].partyName,
      excludedRoundIds,
      excludedBossIds,
      excludedPersonIds,
    };
    pickBundle(bundleId);
    setPartyDetailReturn(saved);
  };

  /**
   * 단건 상세의 뒤로(L4). 파티 상세에서 왔고 **그 파티가 아직 목록에 있으면** 파티 상세로, 저장한 판 · 보스 · 사람
   * 제외 집합 그대로 돌아간다. 그사이 그 파티의 판이 모두 사라졌거나 목록에서 바로 연 단건이면 목록이다.
   * ★ 단건에서 고친 분 · 고정 체크는 버린다 — 파티 상세에는 그 칸이 없고(판마다 캐릭터가 달라 분이 다르다),
   *   들고 가면 다시 단건을 열었을 때 아까의 값이 조용히 붙는다.
   */
  const backFromSingle = () => {
    const saved = partyDetailReturn;
    if (saved === null || findPartyGroup(partyGroups, saved.partyId) === null) {
      pickBundle(null);
      return;
    }
    clearRunError();
    clearSequenceError();
    setPickedBundleId(null);
    setPartyDetailReturn(null);
    setPickedGroupPartyId(saved.partyId);
    setExcludedRoundIds(saved.excludedRoundIds);
    setExcludedBossIds(saved.excludedBossIds);
    setExcludedPersonIds(saved.excludedPersonIds);
    setDurationEdits(NO_DURATION_EDITS);
    setFixed(false);
  };
  /**
   * 단건 뒤로 버튼이 **어디로 가는지** 글자로 말한다(L4) — `← 라온 판 목록` 또는 `다른 파티`(목록). 판정은
   * `backFromSingle` 과 같다(그 파티가 지금 목록에 있는가). 이름은 지금 카드의 이름이 먼저이고, 없으면 떠난 순간의 값.
   */
  const backFromSingleParty =
    partyDetailReturn === null ||
    findPartyGroup(partyGroups, partyDetailReturn.partyId) === null
      ? null
      : (listOptions.find(
          (option) => option.partyId === partyDetailReturn.partyId,
        )?.name ?? partyDetailReturn.partyName);

  /**
   * 파티 상세를 연다 — 판 · 보스 · 참여자가 **전부 체크된 채**(제외 집합을 비운다).
   * ★ 예외: **이미 고정팟인 판은 빼 둔 채** 연다(2026-12-10 2라운드). 매주 자동으로 잡히는 판을 또 잡으면 같은
   *   주에 두 벌이다. 판 줄이 `이미 고정팟 · …` 으로 이유를 말하고, 사용자가 켜면 켜진 채다(여기서 한 번만 심는다).
   */
  const pickPartyGroup = (group: PartyBundleGroup) => {
    clearRunError();
    clearSequenceError();
    setPickedBundleId(null);
    setPartyDetailReturn(null);
    setPickedGroupPartyId(group.partyId);
    const fixedRoundIds = group.bundles
      .filter((round) => round.fixedSlot !== null)
      .map((round) => round.bundleId);
    setExcludedRoundIds(
      fixedRoundIds.length === 0 ? NO_EXCLUSIONS : new Set(fixedRoundIds),
    );
    setExcludedBossIds(NO_EXCLUSIONS);
    setExcludedPersonIds(NO_EXCLUSIONS);
    setDurationEdits(NO_DURATION_EDITS);
    setFixed(false);
  };

  /**
   * 파티 카드를 눌렀다(카드의 id = 실제 partyId).
   * ★ 활성 묶음이 **1개**면 그 묶음의 **단건 상세**를 그대로 연다 — 고정팟 토글 · 보스별 소요 시간 수정 등
   *   단건 기능을 잃지 않는다(판이 하나뿐인 파티에 판 체크 목록은 고를 것이 없는 한 단계다).
   * ★ **2개 이상**이면 파티 상세다.
   */
  const pickListEntry = (partyId: string) => {
    const group = findPartyGroup(partyGroups, partyId);
    if (group === null) return;
    if (group.bundles.length === 1) pickBundle(group.bundles[0].bundleId);
    else pickPartyGroup(group);
  };

  if (!open) return null;

  /*
    ★ **고른 것이 0 이면 못 누른다**(발주 2026-10-06 §3). 보스 0개는 서버도 400 으로
      막지만(`createPartyRuns` — "등록할 보스를 하나 이상 선택해 주세요"), 버튼을 눌러
      왕복을 돌고 나서야 듣는 말과 누르기 전에 화면이 하는 말은 같은 문장이 아니다.
      파티원 0명은 **서버가 막지 않는다** — `participantPersonIds` 가 비어도 런은
      만들어지고 참가자만 없는 상태가 된다. 그래서 여기가 유일한 관문이다.
      (그 상태를 허용해 두는 것 자체는 옳다: 2026-08-20 결정대로 등록자가 안 가는
       일정도 정상이므로, 서버가 "한 명 이상"을 강제하면 그 쓰임이 막힌다.)
      ⚠️ **고정팟만은 서버도 막는다**(2026-12-08 3라운드 N5 · 4라운드 R4 — 400). 규칙은 매주
         "고정한 사람 ∩ 지금 구성원" 으로 잡으므로, 그 교집합이 비면 모든 주가 "구성원이 모두
         떠났다" 로 건너뛰어진다. 서버는 개수가 아니라 **지금 구성원과의 교집합**으로 본다 — 이
         창은 구성원만 체크하게 하므로 화면에서는 같은 조건이다.
  */
  const canSubmit =
    pickedBundle !== null &&
    editedStartsAt !== null &&
    goingBosses.length > 0 &&
    goingMembers.length > 0 &&
    characterId !== null &&
    !createRun.isPending;

  /** 둘 중 어느 쪽이든 쓰는 중이면 시각 · 체크 · 목록을 막는다 — 보낸 값과 화면이 갈라지지 않게. */
  const busy = createRun.isPending || createSequence.isPending;

  /*
    ── 캐릭터 목록 상태 (2026-12-10 2라운드) ──────────────────────────────────────
    ★ "불러오지 못했다" 와 "없다" 를 가른다. 실패 때 `characters` 는 빈 배열이라, 이걸 가르지 않으면
      "추적 중인 캐릭터가 없어…" 라는 **틀린 문장**이 나온다. 다시 불러오다 실패했어도 이전 값이 있으면
      그 값으로 잡을 수 있으므로 오류로 치지 않는다.
  */
  const charactersLoaded = charactersQuery.data !== undefined;
  const charactersFailed = charactersQuery.isError && !charactersLoaded;
  /** 처음 불러오는 중(비로그인은 조회가 꺼져 영원히 pending 이라 뺀다). */
  const charactersLoading =
    viewerPersonId !== null && charactersQuery.isPending;

  /*
    ── 파티 상세 — 누를 수 있는가 · 못 누르면 왜인가 ────────────────────────────────
    ★ 체크한 판이 0 · 보낼 판(잡힐 보스가 남은 판)이 0 · 참여자가 0 이면 못 누른다(단건과 같은 규칙 — 발주
      2026-10-06 §3). 서버도 400 으로 막지만, 버튼을 눌러 왕복을 돌고 나서야 듣는 말과 누르기 전에 화면이
      하는 말은 다르다.
    ★ 판 수 상한은 **보낼 판**으로 센다 — 건너뛰는 판은 서버에 가지 않는다.
    ★ 참여자 목록(그 파티의 구성원 조회)이 와야 누른다 — 단건과 같다. 보낼 사람 목록(`groupPersonIds`)이 그
      조회에서 나온다.
    ★ 캐릭터 목록이 와야 누른다. 서버가 판마다 캐릭터를 직접 정하지만(보내지 않는다), 미리보기의 내 몫
      배율이 그 목록에서 나오고, 목록이 비었으면 서버가 어차피 400 으로 거절한다(본문 경고가 먼저 말한다).
  */
  const canSubmitGroup =
    pickedGroup !== null &&
    editedStartsAt !== null &&
    checkedRoundCount > 0 &&
    sendPlans.length >= RUN_SEQUENCE_MIN_BUNDLES &&
    sendPlans.length <= RUN_SEQUENCE_MAX_BUNDLES &&
    groupMembersLoaded &&
    goingMembers.length > 0 &&
    charactersLoaded &&
    characters.length > 0 &&
    !busy;
  /**
   * 버튼이 꺼진 **이유** 한 줄(footer, 버튼 바로 위). 고르는 사람이 고칠 수 있는 것만 말한다 — 시각 형식은
   * 그 칸 아래가, 목록 실패 · 캐릭터 없음은 본문의 자기 자리가 말한다(같은 문장을 두 번 쓰지 않는다).
   */
  /*
    ★ 보스가 아예 없는 파티(M2 — `groupHasNoBosses`)는 이유를 내지 않는다. 체크로 고칠 수 없는 상태라 본문의
      `EmptyState` 가 할 일(파티 관리)을 말하고, 여기서 빨간 "갈 보스를 체크해 주세요" 를 내면 체크할 보스가 없는데
      체크하라는 거짓말이 된다.
  */
  const groupBlockReason: string | null =
    pickedGroup === null || groupHasNoBosses
      ? null
      : checkedRoundCount === 0
        ? "잡을 판을 하나 이상 체크해 주세요."
        : enabledGroupBossCount === 0
          ? "갈 보스를 하나 이상 체크해 주세요. 하나도 없으면 잡을 일정이 없습니다."
          : sendPlans.length === 0
            ? "체크한 판에 남은 보스가 없어 잡을 일정이 없습니다. 보스를 다시 켜거나 다른 판을 체크해 주세요."
            : sendPlans.length > RUN_SEQUENCE_MAX_BUNDLES
              ? `한 번에 ${String(RUN_SEQUENCE_MAX_BUNDLES)}판까지 잡을 수 있습니다. ${String(sendPlans.length - RUN_SEQUENCE_MAX_BUNDLES)}판을 빼 주세요.`
              : groupMembersLoaded && goingMembers.length === 0
                ? "갈 파티원을 한 명 이상 체크해 주세요. 아무도 안 가면 결정석을 나눌 사람이 없습니다."
                : null;
  /** 아직 오는 중이라 꺼져 있다 — 이유 없이 꺼진 버튼으로 두지 않는다. */
  const groupWaitingText: string | null =
    pickedGroup === null
      ? null
      : membersQuery.isPending
        ? "참여자 목록을 불러오는 중…"
        : charactersLoading
          ? "캐릭터 목록을 불러오는 중…"
          : null;
  /**
   * 파티 상세 머리의 **파티 카드** — 목록에서 누른 바로 그 카드의 재료다(`partyCardOf`). 같은 `partyGroups` 에서
   * 나오므로 목록에 없을 수는 없지만, 타입상 빠지면 묶음 대체 카드로 접는다(같은 함수 — 두 벌을 만들지 않는다).
   */
  const groupCard: PartyOptionData | null =
    pickedGroup === null
      ? null
      : (listOptions.find((option) => option.partyId === pickedGroup.partyId) ??
        partyCardOf(pickedGroup, undefined, lens));

  /*
    ★ 겹침은 여기서도 막지 않는다(아래 단건 `submit` 머리말과 같은 근거 — 경계는 서버다). 판 하나가 409 면
      서버가 그 판 이름을 붙여 거절하고, 계획 단계라면 아무 판도 잡히지 않는다(`createRunSequence`).
  */
  const submitGroup = () => {
    if (!canSubmitGroup || editedStartsAt === null || pickedGroup === null) {
      return;
    }
    createSequence.mutate({
      scheduledAt: editedStartsAt,
      /*
        ★ 판마다 **그 판에서 잡힐 보스**(그 판 보스 ∩ 켜진 보스)를 언제나 명시한다 — 위 `createSequence` 머리말 ★.
          건너뛰는 판(잡힐 보스 0)은 싣지 않는다. 예상 시각 · 건수가 읽은 그 변수(`sendPlans`) 그대로다.
      */
      rounds: sendPlans.map((plan) => ({
        bundleId: plan.bundle.bundleId,
        bossDifficultyIds: plan.bosses.map((boss) => boss.bossDifficultyId),
      })),
      /*
        ★ 1/n 의 분모는 **체크한 인원**이다(단건 `submit` 의 `entryPartySize` 머리말). 서버가 판마다
          `구성원 ∩ 이 목록` 의 수를 `entryPartySize` 로 쓴다(`withPlanParticipants`) — 이 목록에 지금
          구성원이 아닌 사람이 있으면 그 판 이름으로 400 이다.
      */
      participantPersonIds: groupPersonIds,
      partyId: pickedGroup.partyId,
      summaryName: groupCard?.name ?? pickedGroup.bundles[0].partyName,
    });
  };

  /*
    ★ **겹침은 여기서 막지 않는다** (2026-09-28). 같은 파티에 이미 겹치는 런이 있으면
      서버(`schedule-repo.createPartyRuns`)가 409 로 거절하고, 그 문구가 아래
      `createRun.error` 의 `ErrorState` 에 그대로 실린다("… 9/28 19:20 흑련 — 다른
      시각으로 잡거나 …").

      창에서 미리 거르지 않는 이유는 **방(`!보스`)과 같은 규칙이어야 하기 때문**이다.
      판정을 창에도 한 벌 두면 판정이 둘이 되고, 그 둘은 반드시 갈라진다. 게다가 창이
      들고 있는 시간표 payload 에는 **내가 `going` 인 런만** 실려 있어(§1.1.1 — `/` 는
      그것만 그린다) 남이 잡아 둔 같은 파티의 런이 보이지 않는다. 즉 여기서는 애초에
      올바르게 판정할 수 없다. 경계는 언제나 서버다.
  */
  const submit = () => {
    if (pickedBundle === null || characterId === null) return;
    if (editedStartsAt === null) return;
    if (goingBosses.length === 0 || goingMembers.length === 0) return;
    createRun.mutate({
      partyId: pickedBundle.partyId,
      /*
        ★ ═════════════════════════════════════════════════════════════════════
          **묶음 id 를 반드시 보낸다** (2026-10-16).
          ═════════════════════════════════════════════════════════════════════
          런에 그 값이 찍혀야
            ① 시간표가 **조합별로 끊기고**(`lib/domain/run-grouping.ts` 의 `sameBundle`) —
               안 보내면 같은 파티의 익스+흉성 두 묶음이 한 블록으로 합쳐져 캐릭터
               하나만 보인다. 발주자가 든 바로 그 사례다.
            ② 그 묶음의 분배(`v_run_share_weights` → `share_mode` ·
               `crystal_follows_share`)가 이 런에 적용된다. 안 보내면 번호가 가장 작은
               묶음의 설정으로 정산된다 — 돈이 조용히 틀리는 자리다.
          파티와의 짝·보관 여부는 서버가 다시 확인한다(`requireLiveBundle`).
      */
      bundleId: pickedBundle.bundleId,
      /*
        ★ **체크한 것만, 체크한 순서대로.** `filter` 는 원래 순서를 유지하고
          `CreateRunBundleInput.bossDifficultyIds` 는 *"배열 순서가 곧 등록 순서"* 이므로
          (서버가 i 번째를 `시작 + 앞 보스들의 소요 시간 합` 에 놓는다) 가운데를 빼면 뒤가
          **당겨진다** — 구멍이 남지 않는다. 아래 미리보기가 같은 규칙으로 시각을 계산한다.
      */
      bossDifficultyIds: goingBosses.map((entry) => entry.bossDifficultyId),
      // 창 맨 위 요일 · 시각 칸의 값. 안 건드렸으면 누른 칸 그대로다(`editedStartsAt`).
      scheduledAt: editedStartsAt,
      /*
        ⚠️ **이 값은 1순위가 아니다.** 서버 우선순위는
           `① bossDurationMinutes → ② party_bosses.duration_minutes → ③ 이 값` 이라
           (`CreateRunBody.durationMinutes`), 여기 담은 상수는 파티도 창도 아무것도
           정하지 않았을 때의 마지막 방어선일 뿐이다. 상수의 주인은
           `lib/domain/run-grouping.ts` 하나다.
      */
      durationMinutes: DEFAULT_DURATION_MINUTES,
      /*
        ★ ═════════════════════════════════════════════════════════════════════
          **고치지 않았으면 보내지 않는다.**
          ═════════════════════════════════════════════════════════════════════
          보내면 서버가 그 값으로 깔고 **파티에도 저장한다**(발주 지시: *"한번 수정되면
          저장되어 항상 이용"*) — 그래서 사용자가 이 창에서 방금 고친 값일 때만 실어야
          한다. 안 고쳤는데 화면이 접어서 되돌려 보내면 *"파티가 안 정함"* 이
          *"20 으로 정함"* 으로 굳는다(위 `DurationEdits` 머리말).
          ★ 길이는 `bossDifficultyIds` 와 **같아야 한다**(다르면 400). 같은
            `goingBosses` 를 두 번 돌려 짝을 맞춘다.
      */
      ...(durationEdits.size > 0
        ? {
            bossDurationMinutes: goingBosses.map((entry) =>
              rawMinutes(entry, durationEdits),
            ),
          }
        : {}),
      /*
        ★ ═════════════════════════════════════════════════════════════════════
          **1/n 의 분모는 `goingMembers.length` 다 — 파티 전체 인원이 아니다.**
          ═════════════════════════════════════════════════════════════════════
          결정석은 **들어간 인원**으로 나뉜다(§1: 실수령 = `floor(시세/파티원수)`).
          4인 파티에서 2명만 가면 각자 받는 돈은 1/2 이고, 여기에 4 를 보내면 pot 이
          `4 × floor(base/4)` 로 잡힌 뒤 `going` 2명이 나눠 갖는다 — 1인당 `base/2` 가
          되어 금액은 우연히 비슷해지지만, **저장된 `entry_party_size` 가 거짓**이 된다.
          그 값은 §1.3 D3 가 *"몇 명이 실제로 입장했는가"* 로 정의한 컬럼이고,
          수익 화면(`/income` 의 `인원` 열)과 "등록 6명 vs 입장 3명" 경고가 그것을
          그대로 읽는다. 여기서 틀리면 수익이 조용히 틀리는 게 아니라 **조용히 틀렸다고
          주장하지도 않는다.**
          (실제 분배는 `resolve_crystal_payout` 이 런의 `going` 참가자 수로 나누므로,
           같은 수를 두 자리에 보내는 아래 두 줄이 **짝이 맞아야** 한다.)
      */
      entryPartySize: goingMembers.length,
      participantPersonIds: goingMembers.map((member) => member.personId),
      characterId,
      note: null,
      /*
        ★ 행을 여러 주로 펼치는 `repeatWeeks` 는 쓰지 않는다 — 언제나 1(이번 주만)이다.
          "매주 같은 시간" 은 아래 `fixed` 가 **규칙**으로 말한다(2026-12-08). 둘을 함께 보내면
          서버가 400 으로 거절한다(같은 주에 두 벌이 생기므로).
      */
      repeatWeeks: 1,
      // 이미 고정된 묶음이면 체크가 막혀 있다 — 낡은 상태값이 남아 있어도 보내지 않는다.
      fixed: fixed && bundleFixedSlot === null,
      summaryNames: {
        bundleName: pickedBundle.name,
        partyName: pickedBundle.partyName,
      },
    });
  };

  /*
    ⚠️ **보스별 시간의 합**이다. 예전에는 `개수 × 20` 이었고, 저장은 이미 보스별 값으로
       가고 있었으므로 **미리보기가 거짓말**을 하고 있었다(40·20·30 세 보스면 `~21:00`
       이라 적고 실제로는 21:30 까지 잡힌다).
  */
  const endsAt =
    editedStartsAt === null
      ? null
      : bundleEnd(
          editedStartsAt,
          goingBosses,
          durationEdits,
          durationParticipants,
        );
  const endsAtText = endsAt === null ? null : formatKst(endsAt, "HH:mm");
  /** 안내 문장이 적는 총 분. "보스당 N분"이라고 말할 수 없으므로 합계를 말한다. */
  const totalMinutes = goingBosses.reduce(
    (sum, entry) =>
      sum + effectiveMinutes(entry, durationEdits, durationParticipants),
    0,
  );
  /**
   * 빈 칸 placeholder 의 근거 한 줄(`3인 합산 추정 · 1명 미보정`). 보스마다 미보정 수가
   * 다를 수 있어 미보정이 있는 쪽을 말한다 — 숨기는 것보다 고지가 낫다.
   */
  const fallbackNote = goingBosses.reduce<string | null>((worst, entry) => {
    const resolved = resolveEntry(entry, NO_DURATION_EDITS, durationParticipants);
    const note = describeResolvedDuration(resolved);
    if (note === null) return worst;
    if (worst === null) return note;
    return (resolved.estimate?.uncalibratedCount ?? 0) > 0 ? note : worst;
  }, null);

  /**
   * 시작 시각이 **보고 있는 주**(격자의 주)와 다른 주차면 그 사실을 적는 말. 같으면 `null`.
   * 선택지가 그 주 날짜 + 누른 칸의 실제 날짜뿐이라 실제로 나오는 값은 "다음 주 일정" 하나다.
   */
  const firstDay = days[0];
  const viewedWeek =
    firstDay === undefined ? null : getWeekKey(firstDay.dayStart);
  const editedWeek =
    editedStartsAt === null ? null : getWeekKey(editedStartsAt);
  const startWeekNote =
    viewedWeek === null || editedWeek === null || editedWeek === viewedWeek
      ? null
      : editedWeek === shiftWeekKey(viewedWeek, 1)
        ? "다음 주 일정"
        : "다른 주 일정";

  /** 파티 상세의 전체 구간(예상). 보낼 판이 없거나 시각 형식이 틀리면 `null`. */
  const groupFirst = groupPreview[0] ?? null;
  const groupLast = groupPreview[groupPreview.length - 1] ?? null;
  // 주 경계 문장 — 단건 확인 단계와 **같은 함수**(`startsCrossWeek`, 보스 시작 시각 기준)다.
  const groupCrossesWeek =
    groupFirst !== null &&
    startsCrossWeek(
      groupFirst.startsAt,
      groupPreview.flatMap((row) => row.bossStarts),
    );
  const singleCrossesWeek =
    editedStartsAt !== null &&
    startsCrossWeek(
      editedStartsAt,
      cumulativeStarts(
        editedStartsAt,
        goingBosses,
        durationEdits,
        durationParticipants,
      ),
    );

  return (
    <Dialog
      open
      onClose={onClose}
      title="보스 일정 잡기"
      /*
        ★ 예전 설명(`… 시작`)은 지웠다 — 맨 위 요일 · 시작 시각 칸이 같은 값을 말하고, 칸을 고치면
          설명만 옛 시각으로 남는다.
      */
      footer={
        pickedGroup !== null ? (
          /*
            ── 파티 상세 — 실패 · 꺼진 이유 · 버튼 (2026-12-10) ───────────────────────
            ★ 실패와 이유가 **버튼 바로 위**다(단건과 같은 자리). 본문은 판 · 보스 · 참여자 목록으로 길어
              스크롤되므로, 거기 두면 버튼을 누른 사람 눈에 실패가 안 보일 수 있다.
          */
          <div className="flex flex-col gap-3">
            {/*
              ★ 실패 · 이유를 **한 덩어리로 묶어 높이를 막는다**. footer 는 줄지 않는 칸(`shrink-0`)이라, 긴
                서버 문장과 이유가 쌓이면 작은 화면에서 본문(시각 칸 · 판 목록)이 0px 이 된다. 덩어리만
                스크롤하고 **버튼 줄은 그 밖**이라 언제나 보인다. `dvh` 는 창 자신(`max-h-[92dvh]`)과 같은
                단위다 — 모바일 주소창에 흔들리지 않는다.
            */}
            {createSequence.error === null &&
            groupBlockReason === null &&
            groupWaitingText === null ? null : (
              <div className="flex max-h-[40dvh] flex-col gap-3 overflow-y-auto">
                {createSequence.error === null ? null : (
                  <ErrorState
                    title="일정을 잡지 못했습니다"
                    // 서버 문장(어느 판에서 왜 · 몇 판이 잡혔는지)은 읽으라고 있는 것이라 14px 이다.
                    description={createSequence.error.message}
                    className="py-4"
                  />
                )}
                {groupBlockReason === null ? null : (
                  <HelperText tone="error">{groupBlockReason}</HelperText>
                )}
                {groupWaitingText === null ? null : (
                  <HelperText role="status">{groupWaitingText}</HelperText>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {/*
                쓰는 중에는 못 누른다 — 단건 "다른 파티" 와 같은 근거(그 요청의 실패가 창 어디에도 안 보이게 된다).
                ★ 이름이 `다른 묶음` 에서 `다른 파티` 로 바뀌었다(2026-12-10) — 돌아가는 목록이 파티 카드다.
              */}
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => pickBundle(null)}
              >
                다른 파티
              </Button>
              <Button onClick={submitGroup} disabled={!canSubmitGroup}>
                <CalendarPlus aria-hidden size={16} />
                {/*
                  ★ 버튼이 **몇 건이 잡히는지** 말한다 — Σ(보낼 판의 잡힐 보스 수). 판마다 보스 수가 달라 곱으로
                    세지 않는다. 성공 토스트("일정 N건을 잡았습니다")와 같은 수이고, 판 · 보스 체크를 끄면 바로
                    줄어든다. 0 건이면 숫자를 말하지 않는다 — 이유는 바로 위 한 줄이 말하고, 버튼은 어차피 꺼져 있다.
                */}
                {createSequence.isPending
                  ? "잡는 중…"
                  : groupRunCount === 0
                    ? "이 판들로 잡기"
                    : `일정 ${String(groupRunCount)}건 잡기`}
              </Button>
            </div>
          </div>
        ) : pickedBundle === null ? (
          /*
            쓰는 중에는 "다른 파티" 가 막혀 있어 보통은 여기 올 수 없다. 그래도 그사이 재조회로 고른 묶음이
            목록에서 사라지거나(보관) 고른 파티의 판이 모두 사라지면 상세가 닫힌다 — 그 요청의 실패가 어디에도
            안 보이지 않게 남긴다.
          */
          createRun.error === null && createSequence.error === null ? null : (
            <div className="flex max-h-[40dvh] flex-col gap-3 overflow-y-auto">
              {createRun.error === null ? null : (
                <ErrorState
                  title="일정을 잡지 못했습니다"
                  description={createRun.error.message}
                  className="py-4"
                />
              )}
              {createSequence.error === null ? null : (
                <ErrorState
                  title="일정을 잡지 못했습니다"
                  description={createSequence.error.message}
                  className="py-4"
                />
              )}
            </div>
          )
        ) : (
          <div className="flex flex-col gap-3">
            {/*
              ★ 실패가 **버튼 바로 위**다(2026-12-10 2라운드 — 파티 상세와 같은 자리). 확인 단계 본문은 보스 ·
                참여자 목록으로 길어 스크롤되므로, 맨 아래에 두면 누른 사람 눈에 실패가 안 보일 수 있다.
              ★ `detail`(12px mono) 이 아니라 `description`(14px) — 서버 문장("… 12/16 21:00 흑련 — 다른
                시각으로 잡거나 …")은 읽고 행동하라는 문장이라 §4 의 14px 하한이다.
              ★ 높이는 파티 상세와 같이 `max-h-[40dvh]` 로 막고 버튼 줄은 그 밖이다(본문이 0px 이 되지 않게).
            */}
            {createRun.error === null ? null : (
              <div className="max-h-[40dvh] overflow-y-auto">
                <ErrorState
                  title="일정을 잡지 못했습니다"
                  description={createRun.error.message}
                  className="py-4"
                />
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {/*
                ★ 쓰는 중에는 못 누른다(2026-12-10 3라운드). 누르면 footer 가 사라져, 그 요청의 실패가
                  창 안 어디에도 안 보이고(창은 살아 있어 토스트도 없다) 다음 파티를 고르는 순간 지워진다.
                ★ **어디로 가는지 글자로 말한다**(L4). 파티 상세의 `이 판만 따로 →` 로 왔으면 `← 라온 판 목록` 이고
                  그 파티 상세로, 떠날 때의 체크 그대로 돌아간다(`backFromSingle`). 목록에서 바로 열었거나 그사이 그
                  파티가 사라졌으면 `다른 파티`(파티 카드 목록 — 파티 상세의 같은 버튼과 같은 글자)다.
                ★ 화살표는 장식이라 접근 이름에서 뺀다 — 이름은 `라온 판 목록` 이다.
                📱 파티 이름은 사람이 짓는 값이라 길 수 있다. 버튼은 기본이 `shrink-0` · `whitespace-nowrap` 이라
                  320px 에서 가로로 넘치므로, 이 버튼만 줄어들 수 있게 하고(`min-w-0 max-w-full shrink`) 글자를 자른다.
              */}
              <Button
                variant="ghost"
                disabled={busy}
                onClick={backFromSingle}
                className="min-w-0 max-w-full shrink"
              >
                {backFromSingleParty === null ? (
                  "다른 파티"
                ) : (
                  <>
                    <span aria-hidden>←</span>
                    <span className="min-w-0 truncate">
                      {backFromSingleParty} 판 목록
                    </span>
                  </>
                )}
              </Button>
              <Button onClick={submit} disabled={!canSubmit}>
                <CalendarPlus aria-hidden size={16} />
                {/*
                  ★ 버튼이 **몇 건이 잡히는지** 말한다. 보스 하나 = 런 하나라 이 수는
                    성공 토스트("일정 N건을 잡았습니다")와 같은 수이고, 체크를 끄면
                    버튼의 숫자가 바로 줄어 **고른 것만 잡힌다는 사실이 눌리기 전에**
                    보인다. 0 건일 때는 숫자를 말하지 않는다 — 그 상태의 설명은 아래
                    보스 칸의 문장이 하고, 버튼은 어차피 비활성이다.
                */}
                {createRun.isPending
                  ? "잡는 중…"
                  : goingBosses.length === 0
                    ? "이 묶음으로 잡기"
                    : `일정 ${String(goingBosses.length)}건 잡기`}
              </Button>
            </div>
          </div>
        )
      }
    >
      <div className="flex flex-col gap-4">
        {/*
          ── 시작 요일 · 시각 (2026-12-10) ─────────────────────────────────────────
          ★ **모든 단계에서 보인다**(목록 · 단건 상세 · 파티 상세). 묶음을 고른 뒤에야 시각을 바꿀 수 있으면
            "몇 시에 잡히나" 를 고르기 전에 볼 수 없다.
          ★ 모양과 헬퍼는 상세 창의 `시각 옮기기` 와 같다(요일 `<select>` + `type="time"` ·
            `minutesFromTimeText` · `kstMoment`). 간격은 격자 스냅과 같은 10분(`step` 은 초 단위).
          ★ 쓰는 중에는 막는다 — 보낸 시각과 칸이 다른 채로 결과를 기다리면 토스트가 어느 쪽을
            말하는지 알 수 없다.
        */}
        <section aria-label="시작 시각" className="flex flex-col gap-1.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={dayFieldId} required>
                요일
              </Label>
              <select
                id={dayFieldId}
                value={startDayKey}
                disabled={busy}
                onChange={(event) => {
                  clearRunError();
                  clearSequenceError();
                  setStartDayKey(event.target.value);
                }}
                className={cn(
                  "h-control-md w-full rounded-md border border-border bg-surface px-3",
                  "text-body-sm text-ink transition duration-200 outline-none",
                  "focus:border-primary focus:ring-[3px] focus:ring-focus-ring",
                  "disabled:cursor-not-allowed disabled:bg-background disabled:text-ink/50",
                )}
              >
                {dayOptions.map((option) => (
                  <option key={option.dayKey} value={option.dayKey}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={timeFieldId} required>
                시작 시각
              </Label>
              <Input
                id={timeFieldId}
                type="time"
                step={600}
                value={startTimeText}
                invalid={startMinutes === null}
                disabled={busy}
                onChange={(event) => {
                  clearRunError();
                  clearSequenceError();
                  setStartTimeText(event.target.value);
                }}
              />
            </div>
          </div>
          {/*
            ★ **실제 날짜를 적는다**(2026-12-10 2라운드). 수요일 열 24:10 을 누르면 요일이 다음 주 목요일로
              열리고, 시각만 23:50 으로 고치면 의도보다 하루 뒤 · 다른 주차가 된다. select 라벨만으로는
              잡기 전에 절대 날짜를 확인할 곳이 없었다. 보고 있는 주와 다르면 그 사실도 적는다.
          */}
          {editedStartsAt === null ? (
            <HelperText tone="error" role="alert">
              24시간 형식으로 입력해 주세요 (예: 21:00).
            </HelperText>
          ) : (
            <HelperText>
              <strong className="font-semibold tabular-nums text-ink">
                {formatKstFull(editedStartsAt)} 시작
                {startWeekNote === null ? null : ` · ${startWeekNote}`}
              </strong>
              . 18시 전 같은 다른 시각도 위에서 바꿀 수 있습니다.
            </HelperText>
          )}
        </section>

        {pickedGroup !== null && groupCard !== null ? (
          <>
            {/*
              ── 파티 상세 (2026-12-10) ──────────────────────────────────────────────
              발주: *"그걸 누르면 그 안에서 기본으로 전체 선택 + 체크박스 처럼 되어있게"* · *"여기있는 파티
              묶음으로 보고싶다는거였는데 일정 짤때"*. 활성 묶음이 2개 이상인 파티를 누르면 열린다. 판 · 보스 ·
              참여자가 **전부 체크된 채** 열리고(제외 집합이 비어 있다 — 이미 고정팟인 판만 빠진 채), 끈 것만
              빠진다. 단건 상세와 같은 자리 · 같은 줄 모양(`CHECK_ROW`)이다.
              ★ 소요 시간 칸과 고정팟이 **없다.** 판마다 캐릭터가 달라 같은 보스도 분이 다르고(칸 하나로 고칠 수
                없다), 고정팟은 묶음 하나에 거는 규칙이다. 그 일은 판 줄의 `이 판만 따로 →` 가 여는 **단건 상세**
                에서 한다 — 파티 상세에 든 판도 단건 상세로 갈 길이 있어야 한다.
            */}
            {/*
              ★ 머리 = **목록에서 누른 그 파티 카드**의 재료(`groupCard` — 같은 `partyCardOf`): 이름 · 인원 · 보스
                합집합(아래 보스 체크 목록과 같은 `partyBossUnion` 이라 `보스 M` 과 `갈 보스 N/M` 의 M 이 같다) ·
                구성원 얼굴. 버튼(`PartyOption`)을 그대로 두면 눌러도 아무 일이 없는 초점
                대상이 생기므로, 같은 재료를 같은 얼굴 줄 컴포넌트(`BossFaceRow` · `MemberFaceRow`)로 그린다.
                여기는 상세라 `+N` 으로 접지 않는다(`max={null}` — 접으면 "무엇이 빠졌나" 를 숨긴다).
            */}
            <section className="flex flex-col gap-2">
              <h3 className="text-overline uppercase text-ink-muted">파티</h3>
              <div className="flex w-full flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <p className="min-w-0 flex-1 truncate text-body-lg font-semibold text-ink">
                  {groupCard.name}
                </p>
                <span className="shrink-0 text-caption tabular-nums text-ink-muted">
                  {groupCard.memberCount}명
                  {groupCard.bosses.length === 0
                    ? ""
                    : ` · 보스 ${String(groupCard.bosses.length)}`}
                </span>
              </div>
              <BossFaceRow bosses={groupCard.bosses} max={null} />
              <MemberFaceRow members={groupCard.members} max={null} />
              <p className="text-body-sm text-ink-muted">
                이 파티의 묶음 {groupRounds.length}판입니다. 체크한 판을
                위에서부터, 앞 판이 끝나는 시각에 이어 잡습니다. 고정팟 · 소요 시간
                수정은 판을 따로 열어서 합니다.
              </p>
            </section>

            <section className="flex flex-col gap-1.5">
              <h3 className="text-overline uppercase text-ink-muted">
                판 {checkedRoundCount}/{groupRounds.length}
                {skippedRoundCount === 0
                  ? ""
                  : ` · 건너뜀 ${String(skippedRoundCount)}`}
              </h3>
              <RoundCheckList
                rounds={roundPlans}
                previewByRound={previewByRound}
                baseStartsAt={groupFirst?.startsAt ?? null}
                disabled={busy}
                onToggle={(bundleId) => {
                  // 이어 붙는 구간이 바뀐다 — 지난 실패 문장은 더 이상 이 요청의 이야기가 아니다.
                  clearSequenceError();
                  setExcludedRoundIds((prev) => toggled(prev, bundleId));
                }}
                /*
                  그 묶음 하나로 단건 상세 — 지금 체크를 저장해 두고 연다(L4). 단건의 뒤로(`← 라온 판 목록`)가 이
                  파티 상세로 그대로 돌아온다.
                */
                onOpenSingle={openSingleFromGroup}
              />
              {groupFirst === null || groupLast === null ? null : (
                <HelperText>
                  예상 · 전체{" "}
                  <strong className="font-semibold tabular-nums text-ink">
                    {formatKst(groupFirst.startsAt, "HH:mm")}~
                    {clockFrom(groupFirst.startsAt, groupLast.endsAt)}
                  </strong>
                  . 판마다 그 묶음에 정해 둔 분, 없으면 체크한 참여자의 배율로
                  계산합니다. 소요 시간은 잡은 뒤 일정 상세에서 고칠 수 있습니다.
                  {groupCrossesWeek ? ` ${CROSS_WEEK_NOTE}` : null}
                </HelperText>
              )}
            </section>

            <section className="flex flex-col gap-1.5">
              {/*
                ★ `N/M` — N = **보낼 판에 실제로 들어가는** 서로 다른 보스 수, M = 합집합 크기(L3 —
                  `goingGroupBossCount` 머리말). 켜져 있어도 체크한 판에 없는 보스는 N 에 들지 않는다.
                ★ 합집합이 0개면 숫자를 적지 않는다(단건 상세의 `갈 보스` 머리와 같은 규칙 — `0/0` 은 읽을 것이 없다).
              */}
              <h3 className="text-overline uppercase text-ink-muted">
                갈 보스
                {groupHasNoBosses
                  ? ""
                  : ` ${String(goingGroupBossCount)}/${String(groupBosses.length)}`}
              </h3>
              {groupHasNoBosses ? (
                /*
                  ⚠️ **이 파티로는 일정을 잡을 수 없다**(M2) — 활성 묶음이 전부 보스 0개다. 단건 상세의 같은 상태와
                     같은 `EmptyState` · 같은 링크다(할 일이 같다 — 보스는 묶음이 소유하고, 집은 `/parties`). 빈 체크
                     목록과 "끈 보스는…" 안내는 그리지 않는다 — 끌 보스가 없다.
                */
                <EmptyState
                  title="이 파티의 묶음에 등록된 보스가 없습니다"
                  description="일정은 묶음에 등록된 보스로 잡힙니다. 먼저 파티 관리에서 묶음에 갈 보스를 담아 주세요."
                  action={
                    <Link href="/parties">
                      <Button variant="secondary" size="sm">
                        파티 관리로 →
                      </Button>
                    </Link>
                  }
                />
              ) : (
                <>
                  {/*
                    ★ 이 파티 판들의 보스 **합집합**이다(`partyBossUnion` — 묶음 순 → 묶음 안 순서). 끈 보스는 그
                      보스를 가진 **모든 판에서** 빠지고(`RoundPlan.bosses`), 판마다 실제로 잡히는 순서는 그 묶음의
                      순서다(서버도 묶음 순서로 거른다). 줄 끝의 `N판` 은 **체크한 판 중** 그 보스가 든 판 수이고,
                      0 이면 `체크한 판에 없음` 이다(L3 — `roundCountByBossId` 머리말).
                  */}
                  <GroupBossCheckList
                    bosses={groupBosses}
                    excludedIds={excludedBossIds}
                    roundCountByBossId={roundCountByBossId}
                    disabled={busy}
                    onToggle={(bossDifficultyId) => {
                      clearSequenceError();
                      setExcludedBossIds((prev) =>
                        toggled(prev, bossDifficultyId),
                      );
                    }}
                  />
                  <HelperText>
                    끈 보스는 그 보스가 든 모든 판에서 빠집니다. 켜진 보스가 하나도
                    남지 않은 판은 건너뜁니다.
                  </HelperText>
                </>
              )}
            </section>

            <section className="flex flex-col gap-1.5">
              <h3 className="text-overline uppercase text-ink-muted">
                참여자{" "}
                {members.length === 0
                  ? ""
                  : `${String(goingMembers.length)}/${String(members.length)}`}
              </h3>
              {membersQuery.isPending ? (
                <Skeleton className="h-10" />
              ) : membersQuery.isError ? (
                <ErrorState
                  title="구성원을 불러오지 못했습니다"
                  onRetry={() => void membersQuery.refetch()}
                  className="py-4"
                />
              ) : members.length === 0 ? (
                <p className="text-body-sm text-ink-muted">
                  구성원이 없습니다. 파티 관리에서 파티원을 먼저 넣어 주세요.
                </p>
              ) : (
                <>
                  <GroupMemberCheckList
                    members={members}
                    excludedIds={excludedPersonIds}
                    disabled={busy}
                    onToggle={(personId) => {
                      // 참여자 배율이 소요 시간을 바꾼다 — 지난 실패 문장을 지운다.
                      clearSequenceError();
                      setExcludedPersonIds((prev) => toggled(prev, personId));
                    }}
                  />
                  {/* 0명이면 footer 의 이유 한 줄이 말한다(같은 문장을 두 번 쓰지 않는다). */}
                  {/* 수는 보내는 목록(`groupPersonIds`) 그대로다 — 이 문장과 1/n 분모가 같은 변수를 읽는다. */}
                  {groupPersonIds.length === 0 ? null : (
                    <HelperText>
                      체크한 {groupPersonIds.length}명이 판마다{" "}
                      <strong className="font-semibold">참가</strong>로 들어가고,
                      결정석이 판마다 그 {groupPersonIds.length}명으로 1/n
                      나뉩니다.
                    </HelperText>
                  )}
                </>
              )}
            </section>

            {/*
              캐릭터 목록 — 단건 상세와 같은 두 갈래(불러오지 못함 = 재시도가 있는 실패, 없음 = 주황 경고).
              판마다 내 캐릭터는 서버가 정하지만(묶음 → 파티 → 본캐), 목록이 비면 어느 판도 잡을 수 없다.
            */}
            {viewerPersonId === null ? null : charactersFailed ? (
              <ErrorState
                title="캐릭터 목록을 불러오지 못했습니다"
                onRetry={() => void charactersQuery.refetch()}
                className="py-4"
              />
            ) : charactersLoaded && characters.length === 0 ? (
              <p className="rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2 text-body-sm text-ink">
                추적 중인 캐릭터가 없어 일정을 잡을 수 없습니다. 설정에서
                캐릭터를 먼저 골라 주세요.
              </p>
            ) : null}
          </>
        ) : pickedBundle === null ? (
          <BundleList
            bundles={listOptions}
            isLoading={bundlesQuery.isLoading}
            isError={bundlesQuery.isError}
            onRetry={() => void bundlesQuery.refetch()}
            onPick={pickListEntry}
            disabled={busy}
          />
        ) : (
          <>
            <section className="flex flex-col gap-1">
              <h3 className="text-overline uppercase text-ink-muted">묶음</h3>
              {/*
                ★ **묶음 번호**(`3묶음` — N1 · N2, 파티 상세 판 줄과 같은 `bundleNoLabel`). `이 판만 따로` 로 같은 보스의
                  2 · 3 · 4묶음을 차례로 열면 이름이 같아, 번호 없이는 지금 어느 판을 보고 있는지 알 수 없었다.
              */}
              <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-body-lg font-semibold text-ink">
                {bundleNoLabel(pickedBundle) === null ? null : (
                  <span className="shrink-0 tabular-nums text-ink-muted">
                    {bundleNoLabel(pickedBundle)}
                  </span>
                )}
                <span className="min-w-0 break-words">{pickedBundle.name}</span>
              </p>
              {/*
                어느 파티의 조합인가. 묶음 이름이 보스 줄임말(`익세 하대 하카 3인`)이라
                이 줄 없이는 "누구와" 가 답되지 않는다.

                ★ 2026-10-19 — **`파티` 라는 낱말을 붙였다.** 이름만 적혀 있으면
                  `카인 세카대 2인` 이 파티인지 다른 묶음인지 읽는 사람이 알 수 없고,
                  신고자가 찾아간 곳이 바로 `파티 관리` 였다(`roundSubtitle` 머리말 ①).
                ★ ⚠️ **이름이 같아도 적는다.** 여기는 카드 하나이고 **확정 직전**이라
                  "어느 파티에 잡히는가" 가 빠지면 안 된다 — 중복 한 줄이 누락보다 싸다.
                  (2026-12-10 부터 목록은 파티 카드라 이 줄이 파티 이름을 말하는 유일한
                  자리이기도 하다. 파티 상세의 판 줄은 머리가 파티 이름을 말하므로 적지 않는다.)
              */}
              <p className="text-body-sm text-ink-muted">
                파티 {pickedBundle.partyName}
              </p>
              {/*
                ── **이름이 보스와 어긋났다** (2026-10-17 파티원 신고) ──────────────
                ★ 목록에서는 둘째 줄에 실제 보스를 덧붙이는 것으로 끝냈다(위
                  `subtitle` 머리말). 여기서는 **확정 직전**이라 한 줄을 더 쓴다 —
                  이 이름으로 일정이 잡히고, 그 뒤로 이 묶음을 부르는 호칭이 된다.
                ★ 주황이고 **문장은 ink** 다(§4). 고치는 자리는 `/parties` 이므로
                  그쪽을 가리킨다 — 이 창에 이름 칸을 만들면 창이 묻는 질문이
                  둘이 된다(§1.1.1, 이 파일의 `내가 어느 캐릭터로 가는가` 와 같은 선).
              */}
              {pickedBundle.staleBossMentions.length === 0 ? null : (
                <p className="flex items-start gap-1.5 rounded-md border border-chip-soon-border bg-chip-soon-bg px-2 py-1 text-body-sm text-ink">
                  <TriangleAlert
                    aria-hidden
                    size={16}
                    className="mt-0.5 shrink-0 text-tertiary"
                  />
                  <span className="min-w-0">
                    {describeStaleBossMentions(
                      pickedBundle.staleBossMentions,
                      pickedBundle.autoName,
                    )}{" "}
                    일정은 아래 보스로 잡힙니다. 이름은 파티 관리의 묶음 편집에서
                    고칠 수 있습니다.
                  </span>
                </p>
              )}
              {/*
                ── **내가 어느 캐릭터로 가는가** ─────────────────────────────────
                ★ 2026-10-16(2단계) — **서버가 푼 확정값**이다. 묶음 payload 가
                  `myCharacterAssigned` 를 직접 싣고 오므로, 파티축에서 가릴 수 없던
                  "본캐 폴백인가 지정인가" 가 여기서는 확정이다
                  (§ `resolveMyPartyOption` 머리말의 그 모호함이 없어졌다).
                ★ **고를 것을 늘리지 않는다.** 이 줄은 아래 `characterId` 가 실제로
                  보낼 값을 그대로 비춘다(묶음 → 파티 → 본캐). 여기에 선택 칸을 두면
                  이 창이 묻는 질문이 둘이 된다(§1.1.1). 캐릭터를 바꾸는 자리는
                  `/parties` 의 묶음 편집이다.
                ★ **조회를 기다리지 않는다.** 재료가 이미 손에 있으므로(목록 payload)
                  "미지정" 이라는 틀린 말을 할 순간이 아예 없다.
              */}
              {/* 파티 상세의 판 줄과 같은 함수(`bundleMine`). */}
              <MyCharacterMark mine={bundleMine(pickedBundle)} density="card" />
            </section>
            <section className="flex flex-col gap-1.5">
              <h3 className="text-overline uppercase text-ink-muted">
                갈 보스{" "}
                {partyBosses.length === 0
                  ? ""
                  : `${String(goingBosses.length)}/${String(partyBosses.length)}`}
              </h3>
              {/*
                ★ **로딩도 오류도 없다**(2026-10-16). 보스는 묶음 목록 payload 에 함께
                  실려 오므로(`bundle.bosses`) "묶음은 왔는데 보스는 아직" 인 상태가
                  존재하지 않는다 — 고른 뒤의 왕복이 1건에서 0건이 됐다. 목록 자체의
                  로딩·오류는 고르기 전 단계(`BundleList`)가 받는다.
              */}
              {partyBosses.length === 0 ? (
                /*
                  ⚠️ 이 묶음으로는 일정을 잡을 수 없다. 서버도 거절하지만, **무엇을 해야
                     하는지**는 여기서만 말할 수 있다 — 보스는 묶음이 소유한다.
                */
                <EmptyState
                  title="이 묶음에 등록된 보스가 없습니다"
                  description="일정은 묶음에 등록된 보스로 잡힙니다. 먼저 파티 관리에서 이 묶음에 갈 보스를 담아 주세요."
                  action={
                    <Link href="/parties">
                      <Button variant="secondary" size="sm">
                        파티 관리로 →
                      </Button>
                    </Link>
                  }
                />
              ) : (
                <>
                  <BossCheckList
                    bosses={partyBosses}
                    excludedIds={excludedBossIds}
                    startsAt={editedStartsAt}
                    durationEdits={durationEdits}
                    participants={durationParticipants}
                    disabled={busy}
                    onToggle={(bossDifficultyId) => {
                      // 점유 구간이 바뀐다 — 지난 409 는 더 이상 이 요청의 이야기가 아니다(L3 규칙).
                      clearRunError();
                      /*
                        ⚠️ **체크를 끄면 그 보스의 수정은 버린다** (2026-10-11 결함).
                           전송 배열은 체크된 보스와 자리끼리 짝이라(`goingBosses` 를
                           map 한다) 꺼진 보스의 값은 **실릴 자리가 없다.** 그런데도
                           편집값을 들고 있으면 (회색) 칸이 40 을 적고 있는데 40 은
                           어디에도 가지 않는다 — 칸을 비활성한 판단은 맞았고,
                           **고아가 된 값을 화면에 남긴 것이 틀렸다.** 버리면 칸은 파티에
                           저장된 값(또는 기본값 placeholder)으로 돌아가고, 화면이 적는
                           것과 저장되는 것이 다시 같아진다.
                        ★ 판정을 **업데이터 밖에서** 한다. `setExcludedBossIds` 의 업데이터
                          안에서 다른 setState 를 부르면 그 함수가 순수하지 않게 되고,
                          StrictMode 가 업데이터를 두 번 호출할 때 편집값이 두 번 지워진다
                          (지금은 멱등해서 증상이 없지만, 다음 사람이 멱등하지 않은 일을
                          그 자리에 넣으면 조용히 깨진다).
                      */
                      const willExclude =
                        !excludedBossIds.has(bossDifficultyId);
                      setExcludedBossIds((prev) =>
                        toggled(prev, bossDifficultyId),
                      );
                      if (!willExclude) return;
                      setDurationEdits((edits) => {
                        if (!edits.has(bossDifficultyId)) return edits;
                        const nextEdits = new Map(edits);
                        nextEdits.delete(bossDifficultyId);
                        return nextEdits;
                      });
                    }}
                    onDurationChange={(bossDifficultyId, minutes) => {
                      /*
                        ★ 고친 보스 **하나만** 바뀐다(돌먹 — 위 2026-10-21 저녁 주석).
                        ★ 끝 시각이 바뀌므로 지난 실패 문장을 지운다.
                      */
                      clearRunError();
                      setDurationEdits((prev) => {
                        const next = new Map(prev);
                        next.set(bossDifficultyId, minutes);
                        return next;
                      });
                    }}
                  />
                  {fallbackNote === null || goingBosses.length === 0 ? null : (
                    <HelperText>
                      빈 칸의 흐린 숫자는 체크한 참여자 {fallbackNote}입니다.
                      칸에 넣은 분은 그 보스에만 쓰입니다.
                    </HelperText>
                  )}
                  {goingBosses.length === 0 ? (
                    /*
                      ⚠️ **등록을 막는 상태**다. `tone="error"` 를 쓰는 근거는 §4 가
                         아니라 `/boss-plans` 등록 모달의 같은 문장과 **짝을 맞추는**
                         것이다 — 두 화면이 같은 사건을 다른 색으로 말하면 안 된다.
                         (주황은 §4 대로 임박·주의용이고, 이건 "지금 누를 수 없다"다.)
                    */
                    <HelperText tone="error">
                      갈 보스를 하나 이상 체크해 주세요. 하나도 없으면 잡을
                      일정이 없습니다.
                    </HelperText>
                  ) : (
                    <HelperText>
                      체크한 {goingBosses.length}개가 모두{" "}
                      <strong className="font-semibold tabular-nums">
                        {totalMinutes}분
                      </strong>{" "}
                      동안 연달아 배치됩니다
                      {/* 시각 칸이 형식 오류면 시각을 적지 않는다 — 그 칸 아래 오류 문장이 말한다. */}
                      {editedStartsAt === null
                        ? null
                        : ` — ${formatKst(editedStartsAt, "HH:mm")}${endsAtText === null ? "" : `~${endsAtText}`}`}
                      . 보스별
                      소요 시간을 고치면 저 시각이 바로 따라가고,{" "}
                      {/*
                        ⚠️ 이 단언은 **마이그레이션이 적용된 뒤** 참이다.
                           `party_bosses.duration_minutes` 가 없는 DB 에서는 서버
                           (`savePartyBossDurations`)가 **조용히 리턴**하고 런 등록만
                           성공한다 — 즉 저장되지 않는데 화면은 저장됐다고 말한다.
                           발주자가 적용을 승인했으므로(2026-10-11) 문구를 미적용 상태에
                           맞춰 깎지 않고 **적용 후에 참이 되는 문장**으로 둔다.
                           적용이 미뤄지면 이 문장이 아니라 그 결정을 되짚을 것.
                      */}
                      <strong className="font-semibold">
                        고친 값은 이 파티에 저장되어 다음에도 쓰입니다.
                      </strong>
                    </HelperText>
                  )}
                  {/* 파티 상세와 같은 판정 · 같은 문장(`startsCrossWeek` · `CROSS_WEEK_NOTE`). */}
                  {singleCrossesWeek && goingBosses.length > 0 ? (
                    <HelperText>{CROSS_WEEK_NOTE}</HelperText>
                  ) : null}
                </>
              )}
            </section>

            <section className="flex flex-col gap-1.5">
              <h3 className="text-overline uppercase text-ink-muted">
                참여자{" "}
                {members.length === 0
                  ? ""
                  : `${String(goingMembers.length)}/${String(members.length)}`}
              </h3>
              {membersQuery.isPending ? (
                <Skeleton className="h-10" />
              ) : membersQuery.isError ? (
                <ErrorState
                  title="구성원을 불러오지 못했습니다"
                  onRetry={() => void membersQuery.refetch()}
                  className="py-4"
                />
              ) : members.length === 0 ? (
                <p className="text-body-sm text-ink-muted">
                  구성원이 없습니다. 파티 관리에서 파티원을 먼저 넣어 주세요.
                </p>
              ) : (
                <>
                  <MemberCheckList
                    members={members}
                    /*
                      얼굴 재료. 묶음 payload 의 `members` 는 **파티 단위** 값이다 — 서버가
                      `fetchParties` 의 `Party.members`(구성원 전원 · 파티 캐릭터 · 초상화)를 묶음마다
                      그대로 싣는다(`fetchMyBundles`). 묶음이 사람을 고르지는 않는다. 파티 카드의 대체
                      재료(`partyCardOf`)가 같은 사실에 기댄다.
                    */
                    looks={pickedBundle.members}
                    /*
                      ★ **이 묶음으로 가면 데려갈 캐릭터**(N1 — `memberCharacters`). 파티 상세의 판 줄과 같은
                        값이라, 판 줄에 `캐릭터 A · B부캐` 로 나온 판을 열면 참여자 줄도 `B(B부캐)` 다. 예전에는 파티
                        기본 캐릭터(`PartyMember.characterName`)를 적어 같은 보스의 판 셋이 똑같이 보였다.
                    */
                    bundleCharacters={pickedBundle.memberCharacters}
                    excludedIds={excludedPersonIds}
                    disabled={busy}
                    onToggle={(personId) => {
                      // 참여자 배율이 소요 시간을 바꾼다 — 지난 실패 문장을 지운다.
                      clearRunError();
                      setExcludedPersonIds((prev) => toggled(prev, personId));
                    }}
                  />
                  {goingMembers.length === 0 ? (
                    <HelperText tone="error">
                      갈 파티원을 한 명 이상 체크해 주세요. 아무도 안 가면
                      결정석을 나눌 사람이 없습니다.
                    </HelperText>
                  ) : (
                    <HelperText>
                      체크한 {goingMembers.length}명이{" "}
                      <strong className="font-semibold">참가</strong>로
                      들어가고, 결정석이 그 {goingMembers.length}명으로 1/n
                      나뉩니다. 각자 어느 캐릭터로 갈지는 본인이 고릅니다.
                    </HelperText>
                  )}
                </>
              )}
            </section>

            {/*
              ── **고정팟** (2026-12-08) ───────────────────────────────────────────
              ★ 체크 하나와 문장 하나다. 요일·시각을 따로 묻지 않는다 — 이 창이 열린 칸이
                곧 "매주 그 시각" 이다(`describeFixedSlot` 가 같은 값을 적는다).
              ★ 켰을 때만 설명을 단다. 문장은 14px(`HelperText`)이며, **한 주만 빠지는 법**을
                여기서 말해 둔다 — 고정을 거는 순간이 그 질문이 처음 생기는 순간이다.
            */}
            <section className="flex flex-col gap-1.5">
              {/*
                ★ **이미 고정된 묶음이면 체크를 막는다**(2026-12-08 2라운드 D4). 한 묶음에 활성
                  규칙은 하나다 — 둘이면 같은 주에 두 벌이 잡히고, 상세 창은 한쪽만 보여 줘서 하나를
                  풀어도 다른 하나가 계속 잡는다. 서버도 런을 만들기 전에 같은 확인으로 거절한다.
                  기존 규칙의 시각을 그대로 적어 "그 일정을 찾아 풀면 된다" 를 말한다.
              */}
              <Checkbox
                checked={fixed && bundleFixedSlot === null}
                onChange={(event) => setFixed(event.target.checked)}
                disabled={busy || bundleFixedSlot !== null}
                label={
                  bundleFixedSlot === null ? (
                    <>
                      매주 이 시간에 고정(고정팟)
                      {/* 위 시각 칸의 값이다 — 칸을 고치면 규칙의 요일 · 시각도 그 값이 된다. */}
                      {editedStartsAt === null ? null : (
                        <span className="text-ink-muted">
                          {" "}
                          · {describeFixedSlot(fixedSlotTimeOf(editedStartsAt))}
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      이미 고정팟{" "}
                      <span className="text-ink-muted">
                        · {describeFixedSlot(bundleFixedSlot)}
                      </span>
                    </>
                  )
                }
              />
              {bundleFixedSlot !== null ? (
                <HelperText>
                  이 묶음은 이미 매주 자동으로 잡힙니다. 이 칸은 이번 한 번만
                  잡힙니다. 다른 시각으로 고정하려면 그 일정에서 먼저 고정
                  해제를 해 주세요.
                </HelperText>
              ) : fixed ? (
                <HelperText>
                  다음 주부터 매주 같은 요일·시각에 자동으로 잡힙니다. 한 주만
                  빠지려면 그 주 일정을 삭제하세요.
                </HelperText>
              ) : null}
            </section>

            {/*
              내가 데려갈 캐릭터는 고르지 않고 **말해 준다**(머리말). 추적 캐릭터가 아예
              없으면 등록이 불가능하므로 그때만 경고한다 — 빨강이 아니라 주황이다
              (§4: 빨강은 실패·취소 전용).
            */}
            {/*
              ★ 2026-12-10 2라운드 — 목록을 **불러오지 못한 것**과 **없는 것**을 가른다. 예전 조건
                (`!isPending && characterId === null`)은 실패 때도 참이라 "추적 중인 캐릭터가 없어…" 라는
                틀린 문장을 냈다. 실패면 재시도가 있는 `ErrorState` 다(파티 상세와 같은 규칙).
              ★ 등록 실패 문장은 여기가 아니라 footer 의 버튼 바로 위에 있다.
            */}
            {viewerPersonId === null ? null : charactersFailed ? (
              <ErrorState
                title="캐릭터 목록을 불러오지 못했습니다"
                onRetry={() => void charactersQuery.refetch()}
                className="py-4"
              />
            ) : charactersLoaded && characterId === null ? (
              <p className="rounded-md border border-chip-soon-border bg-chip-soon-bg px-3 py-2 text-body-sm text-ink">
                추적 중인 캐릭터가 없어 일정을 잡을 수 없습니다. 설정에서
                캐릭터를 먼저 골라 주세요.
              </p>
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 고르는 줄 — 보스 · 파티원 (2026-10-06)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 체크 줄 한 개의 바탕. **두 채널로 말한다** — 테두리와 면.
 *
 * 색 하나로만 말하면 색각 이상에서 구분이 사라진다. 세 번째 채널은 `Checkbox` 자신의
 * 채움(primary)이고, 보조 기술 쪽은 `<input type="checkbox">` 의 네이티브 상태가 진다.
 *
 * ⚠️ 측정해 둔 쌍(`globals.css` 머리말): `ink-muted` / `primary-subtle` 은 라이트 5.46 ·
 *    다크 6.13 으로 둘 다 AA 를 넘는다. 즉 **고른 줄에서도** 12px 시각 주석이 읽힌다 —
 *    새 면을 만들지 않고 이미 감사된 면을 쓰는 이유가 그것이다(§4: 대비는 토큰 표가
 *    아니라 실제로 겹친 쌍에서 판정한다).
 */
const CHECK_ROW = (going: boolean): string =>
  cn(
    "flex w-full flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-md border px-2.5 py-1.5",
    "transition duration-200",
    going
      ? "border-primary bg-primary-subtle hover:bg-primary-subtle-hover"
      : "border-border bg-background hover:border-border-strong hover:bg-hover-strong",
  );

/**
 * 갈 보스를 고르는 목록 — **체크 + 소요 시간**.
 *
 * ★ **시각은 체크된 것들만으로 다시 계산된다.** 가운데를 빼면 뒤 보스의 시각이
 *   당겨져야 하고(서버가 `시작 + 앞 보스들의 소요 시간 합` 으로 놓으므로 실제로 그렇게
 *   저장된다), 목록이 원래 자리의 시각을 그대로 들고 있으면 **미리보기가 거짓말**이
 *   된다. 그래서 배치 규칙을 여기서 한 번 더 쓰지 않고, `submit` 이 보내는 것과 **같은
 *   필터·같은 순서**로 `cumulativeStarts` 를 돌려 시각을 표에 적어 둔다.
 * ★ 체크가 꺼진 줄은 시각 자리가 `—` 다. 비워 두면 "아직 안 정해졌나"로 읽히고,
 *   글자를 적으면(`제외`) 줄마다 읽을 것이 하나 더 늘어난다.
 * ★ `<ol>` 이 아니라 `<ul>` 이다 — 순서 번호를 그리지 않기 때문이다. 순서는 시각이
 *   말하고, 등록된 뒤의 번호(`run_no`)는 **서버가 부여하는 다른 값**이다(§1.4).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️ 소요 시간 칸은 **`<label>` 바깥**이다 — 안에 두면 체크박스가 토글된다
 * ─────────────────────────────────────────────────────────────────────────────
 * 줄 전체를 `<label>` 로 감싸 "어디를 눌러도 체크"가 되게 해 둔 구조였는데, 암묵적 라벨은
 * **첫 번째 폼 컨트롤**에 묶인다. 숫자 칸을 그 안에 넣으면 숫자를 누를 때마다 체크가
 * 뒤집힌다. 그래서 줄은 `<div>` 로 바꾸고 `<label>` 은 **체크박스 + 얼굴 + 이름**까지만
 * 감싼다. 숫자 칸은 형제이고 자기 `aria-label` 로 이름을 갖는다(아이콘만 있고 라벨 없는
 * 칸을 만들지 않는다).
 *
 * ⚠️ **체크가 꺼진 줄의 숫자 칸은 비활성**이다. 저장 요청의 `bossDurationMinutes` 는
 *    체크된 보스와 자리끼리 짝이므로(길이가 다르면 400) 꺼진 보스의 값은 실릴 자리가
 *    없다. 눌리는데 저장되지 않는 칸을 두는 것보다 못 누르는 쪽이 정직하다.
 *
 * 📱 폭 400px: 안쪽 폭 ≈ 352px 이고 고정분이 체크박스 16 + 얼굴 24 + 숫자줄 ~124 +
 *    시각 38 + 간격이라, 이름이 140px 남는다. 그래도 `flex-wrap` 을 켜 두어 글자 크기를
 *    키운 환경에서는 숫자줄이 **아래로 떨어지고** 겹치지 않는다.
 */
function BossCheckList({
  bosses,
  excludedIds,
  startsAt,
  durationEdits,
  participants,
  disabled,
  onToggle,
  onDurationChange,
}: {
  readonly bosses: readonly PartyBundleBossWire[];
  readonly excludedIds: ReadonlySet<string>;
  /** 쓰는 중 — 체크와 분 칸을 막는다(보낸 값과 화면이 갈라지지 않게). */
  readonly disabled: boolean;
  /** 창 위쪽에서 고친 시작 시각. 입력이 잘못된 동안은 `null` — 시각 칸만 "—" 가 된다. */
  readonly startsAt: Date | null;
  readonly durationEdits: DurationEdits;
  /** 체크한 참여자들의 캐릭터 값. 미리보기 시각과 placeholder 가 서버와 같아지는 재료. */
  readonly participants: DurationParticipants;
  readonly onToggle: (bossDifficultyId: BossDifficultyId) => void;
  readonly onDurationChange: (
    bossDifficultyId: BossDifficultyId,
    minutes: number | null,
  ) => void;
}) {
  const going = bosses.filter(
    (entry) => !excludedIds.has(entry.bossDifficultyId),
  );
  const starts =
    startsAt === null
      ? []
      : cumulativeStarts(startsAt, going, durationEdits, participants);
  const timeByBossId = new Map<string, Date>();
  going.forEach((entry, index) => {
    const at = starts[index];
    if (at !== undefined) timeByBossId.set(entry.bossDifficultyId, at);
  });

  return (
    <ul className="flex flex-col gap-1">
      {bosses.map((entry) => {
        const at = timeByBossId.get(entry.bossDifficultyId) ?? null;
        // 체크는 제외 목록이 정한다 — 시각이 있는지로 정하면 시작 시각을 고치는
        // 도중(잘못된 입력)에 모든 체크가 꺼져 보인다.
        const checked = !excludedIds.has(entry.bossDifficultyId);
        return (
          <li className="min-w-0" key={entry.bossDifficultyId}>
            <div className={CHECK_ROW(checked)}>
              {/*
                ★ `Checkbox` 를 **라벨 없이** 쓰고 체크·얼굴·이름을 `<label>` 로 감싼다.
                  `Checkbox` 의 `label` 프롭을 쓰면 그쪽이 `<label>` 을 만들어 클릭
                  영역이 글자만큼으로 좁아진다. 이렇게 두면 **이름까지 어디를 눌러도**
                  켜지고, 숫자 칸은 라벨 밖이라 영향을 받지 않는다(머리말 ⚠️).
                  (커서는 `globals.css` 의 `label:has(input[type=checkbox])` 가 준다.)
              */}
              <label className="flex min-w-0 flex-1 basis-32 items-center gap-2.5">
                <Checkbox
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onToggle(entry.bossDifficultyId)}
                />
                <BossIcon
                  bossDifficultyId={entry.bossDifficultyId}
                  difficulty={entry.difficulty}
                  size="sm"
                />
                <span className="min-w-0 flex-1 truncate text-body-sm text-ink">
                  {entry.koreanName}
                </span>
              </label>
              <span className="ml-auto flex shrink-0 items-center gap-2">
                <DurationField
                  id={`boss-duration-${entry.bossDifficultyId}`}
                  value={
                    durationEdits.has(entry.bossDifficultyId)
                      ? (durationEdits.get(entry.bossDifficultyId) ?? null)
                      : entry.durationMinutes
                  }
                  fallbackMinutes={placeholderMinutes(entry, participants)}
                  allowUnset
                  disabled={disabled || !checked}
                  aria-label={`${entry.koreanName} 소요 시간(분)`}
                  onChange={(minutes) =>
                    onDurationChange(entry.bossDifficultyId, minutes)
                  }
                />
                <span className="w-10 shrink-0 text-right text-caption tabular-nums text-ink-muted">
                  {at === null ? "—" : formatKst(at, "HH:mm")}
                </span>
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 단건 상세 참여자 줄의 **이름 재료** — 이 묶음으로 가면 데려갈 캐릭터를 넣은 `ParticipantIdentity`(N1).
 *
 * ★ 이 묶음의 캐릭터(`memberCharacters[personId]`)가 **먼저**다. 없을 때만(옛 응답 `{}` · 캐시가 낡은 동안 새로
 *   들어온 사람) 파티 기본값 그대로(`member`)로 떨어진다 — 지금까지의 `participantLabel(member)` 와 같은 글자다.
 * ★ **본캐 여부는 서버가 준 값**(`isMain` ← `characters.is_main`, P1)이다. `PartyMember.isMainCharacter` 와 같은
 *   컬럼이라 `participantLabel` 의 규칙(본캐면 괄호 없음)이 파티 화면과 같게 돈다. 예전에는 파티 기본값과 다르면
 *   `false` 로 두고 "본캐 이름 = 표시명" 에 기댔는데, 표시명은 가입 때의 스냅샷이라 본캐를 바꾸거나 개명하면
 *   `레벨왕(더저)` 처럼 본캐가 괄호 속 부캐로 나왔다(`/parties` 와 예전 표시는 `레벨왕`).
 * ★ 캐릭터가 없는 사람은 서버가 이름 자리에 표시명 · `isMain: false` 를 넣으므로 `participantAltCharacterName` 이
 *   괄호를 붙이지 않는다(이름이 표시명과 같다). 게스트는 언제나 닉네임 하나다(같은 함수의 규칙).
 */
function bundleMemberIdentity(
  member: PartyMember,
  bundleCharacters: Readonly<Record<string, BundleMemberCharacterWire>>,
): ParticipantIdentity {
  // 키가 없을 수 있다(옛 응답 `{}` · 새 구성원) — 타입이 그 사실을 말하게 둔다(`noUncheckedIndexedAccess` 꺼짐).
  const bundleCharacter: BundleMemberCharacterWire | undefined =
    bundleCharacters[member.personId];
  if (bundleCharacter === undefined) return member;
  return {
    displayName: member.displayName,
    isGuest: member.isGuest,
    characterName: bundleCharacter.name,
    isMainCharacter: bundleCharacter.isMain,
  };
}

/**
 * 갈 파티원을 고르는 목록.
 *
 * ⚠️ **얼굴과 id 가 서로 다른 응답에서 온다.** 등록에 실제로 보내는 값(`personId`)은
 *    `fetchPartyMembers`(=`PartyMember`)가 소유하는데 그 타입에는 초상화 필드가 아예
 *    없다 — 저쪽은 `participantId` · `seatNo` 를 들고 로스터를 편집하는 무거운 타입이고,
 *    초상화는 목록용 `PartyMemberBrief`(파티 목록 payload)에만 실린다. 그래서 **줄의
 *    주인은 `members`** 이고 `looks` 는 **그림만** 빌려 준다.
 * ★ 둘을 잇는 열쇠는 `displayName` 이다. 양쪽 다 `party_participants.display_name`
 *   에서 나오므로 같은 사람이면 같은 글자다. **id 를 잇는 것이 아니라서 안전하다** —
 *   한 파티에 같은 표시명이 둘 있어 잘못 집어도 틀리는 것은 *초상화 한 칸*이고,
 *   서버로 가는 `personId` 는 언제나 `members` 쪽에서 그대로 나간다.
 * ★ 못 찾으면 `members` 의 값으로 **최소 brief 를 만든다.** 그림이 없으면 실루엣이고
 *   그것이 정상 상태다(§2.1.1) — 줄을 빼거나 오류를 그리지 않는다.
 * ★ 번호(`seatNo`)를 함께 그린다. 카톡에서 "1번"으로 부르는 그 번호이고(§1.4), 실측된
 *   파티는 이름이 서로 비슷해 번호가 실제 식별에 쓰인다. 접지 않고 **전원을 그린다** —
 *   여기서 `+2` 로 접으면 "누가 빠졌나"를 숨기는 쪽으로만 작동한다.
 * ★ 이름 · 얼굴의 캐릭터는 **이 묶음의 캐릭터**다(N1, 2026-12-10 — `bundleMemberIdentity`). 파티 기본 캐릭터가
 *   아니다 — 같은 보스를 캐릭터만 바꿔 도는 판(묶음 지정)을 열었는데 파티 기본값을 적으면, 판 줄과 다른 말을 하고
 *   판 셋이 똑같이 보인다.
 */
function MemberCheckList({
  members,
  looks,
  bundleCharacters,
  excludedIds,
  disabled,
  onToggle,
}: {
  readonly members: readonly PartyMember[];
  readonly looks: readonly PartyMemberBrief[];
  /** 고른 묶음의 `memberCharacters` — 비어 있으면(옛 응답) 파티 기본값으로 떨어진다. */
  readonly bundleCharacters: Readonly<Record<string, BundleMemberCharacterWire>>;
  readonly excludedIds: ReadonlySet<string>;
  /** 쓰는 중 — 체크를 막는다. */
  readonly disabled: boolean;
  readonly onToggle: (personId: PersonId) => void;
}) {
  const lookByName = new Map(
    looks.map((look) => [look.displayName, look] as const),
  );

  return (
    <ul className="flex flex-col gap-1">
      {members.map((member) => {
        const going = !excludedIds.has(member.personId);
        const identity = bundleMemberIdentity(member, bundleCharacters);
        const partyLook: PartyMemberBrief = lookByName.get(
          member.displayName,
        ) ?? {
          displayName: member.displayName,
          characterName: member.characterName,
          characterLevel: null,
          characterClass: null,
          characterImageUrl: null,
          isGuest: member.isGuest,
        };
        /*
          ★ 얼굴도 **이 묶음의 캐릭터**여야 한다(N1). `looks` 는 파티 단위 초상화라 묶음 지정 부캐의 그림이 없다 —
            그 캐릭터가 아닌 얼굴을 옆에 두면 이름과 그림이 다른 캐릭터를 말한다. 그림이 그린 캐릭터
            (`partyLook.characterName`)와 이 묶음의 캐릭터가 다를 때만 **실루엣 + 그 이름**으로 바꾼다(실루엣은
            정상 상태 — §2.1.1). 게스트는 캐릭터가 없고 그림이 이름 캐시에서 오므로 바꾸지 않는다. 그림에 캐릭터가
            없으면(`null`) 비교할 것이 없어 그대로 둔다.
          ★ 서버가 **캐릭터 없음**의 자리에 넣은 표시명(본캐가 아닌데 이름이 표시명과 같다 — `memberCharacters`
            머리말)은 바꿀 캐릭터가 아니다. 그때 파티 그림(본캐 폴백 초상화일 수 있다)을 실루엣으로 지우지 않는다.
        */
        const noRunCharacter =
          !identity.isMainCharacter &&
          identity.characterName === member.displayName;
        const look: PartyMemberBrief =
          member.isGuest ||
          noRunCharacter ||
          partyLook.characterName === null ||
          identity.characterName === null ||
          identity.characterName === partyLook.characterName
            ? partyLook
            : {
                displayName: member.displayName,
                characterName: identity.characterName,
                characterLevel: null,
                characterClass: null,
                characterImageUrl: null,
                isGuest: member.isGuest,
              };

        return (
          <li className="min-w-0" key={member.personId}>
            <label className={CHECK_ROW(going)}>
              <Checkbox
                checked={going}
                disabled={disabled}
                onChange={() => onToggle(member.personId)}
              />
              <MemberFace member={look} />
              <SeatNumber
                seatNo={member.seatNo}
                size="sm"
                tone={going ? "primary" : "muted"}
              />
              {/*
                이름은 `participantLabel` 이 소유한다 — `더저(메검메)` 조합 규칙을
                여기서 다시 만들면 파티 바와 글자가 갈린다. 넣는 캐릭터만 **이 묶음의 것**이다(N1).
              */}
              <span className="min-w-0 flex-1 truncate text-body-sm text-ink">
                {participantLabel(identity)}
              </span>
              {member.isGuest ? (
                <span className="shrink-0 text-caption text-ink-muted">
                  게스트
                </span>
              ) : null}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 파티 상세의 **판** 목록 — 체크 + 묶음 번호 + 판(묶음) 이름 + 예상 구간 + 구성원 캐릭터 + (이름이 보스와
 * 어긋났으면) 실제 보스 + **실제로 잡힐 보스** + 고정팟 + 내 캐릭터 + `이 판만 따로 →` (2026-12-10).
 *
 * ★ 판마다 보스 집합이 다르다(`라온` 의 `하림 하흉 노유 2인` · `하대 하카 익세 2인` …). 그래서 판 줄이
 *   **그 판에서 실제로 잡힐 보스**(`RoundPlan.bosses` — 그 판 보스 ∩ 켜진 보스, 보내는 바로 그 목록)를 얼굴과
 *   줄임말로 적고, 보스 체크에서 꺼져 빠진 보스는 `· 노유 뺌` 으로 덧붙인다. 예상 시각도 그 교집합으로 잰다.
 * ★ 잡힐 보스가 하나도 남지 않은 판은 `고른 보스 없음 · 건너뜀` 이다(14px 문장 · ink 계열). 체크가 켜져 있어도
 *   보내지 않으므로 줄 바탕은 꺼진 판과 같다 — 체크(내 의사)와 바탕(실제로 보내는가)이 따로 말한다. 묶음에
 *   보스가 아예 없으면 `등록된 보스 없음` 이다(고칠 곳이 다르다 — `/parties`).
 * ★ **같은 보스를 캐릭터만 바꿔 도는 판이 흔하다**(`라온` 의 `하대 하카 익세 2인` ×3). 그 판들은 보스 · 이름 ·
 *   내 캐릭터까지 같고 **파티원의 캐릭터만** 다를 수 있어, 예전 줄은 시각 말고 같은 글자였다(M1, 2026-12-10).
 *   그래서 판마다 **묶음 번호**(`3묶음` — `bundleNoLabel`)와 **구성원 캐릭터 한 줄**(구성원 번호순 —
 *   `roundCharacterNames`)을 적고, 체크박스
 *   · `이 판만 따로` 의 접근 이름도 그 둘을 싣는다. `MyCharacterMark` 는 그대로 둔다 — 내 줄이 묶음 지정인지
 *   파티 기본값인지(`assigned`)는 캐릭터 한 줄이 말하지 않는다.
 * ★ **이미 고정팟인 판**은 단건 상세와 같은 말(`이미 고정팟 · 매주 …`)을 적고, 처음 열 때 빠져 있다
 *   (`pickPartyGroup`). 빠진 이유가 그 줄에서 읽혀야 하므로 "기본으로 뺐다" 를 함께 적는다.
 * ★ 줄은 `<div>` 이고 `<label>` 은 **체크 + 글자**까지만 감싼다(`BossCheckList` 와 같은 구조). 같은 줄에
 *   `이 판만 따로 →` 버튼이 있어서다 — 라벨 안에 두 번째 컨트롤을 넣으면 라벨의 짝이 흐려진다.
 * ★ `이 판만 따로 →` 는 그 묶음으로 **단건 상세**를 연다(2026-12-10 2라운드). 고정팟 · 보스별 소요 시간 수정은
 *   단건 상세에만 있고, 판 하나만 잡을 때 나머지 체크를 하나씩 끌 필요도 없어진다. 단건의 뒤로(`← 라온 판 목록`)는
 *   이 파티 상세로, 떠날 때의 체크 그대로 돌아온다(L4 — `openSingleFromGroup` · `backFromSingle`).
 * ★ 시각은 **예상**(`previewSequence`)이고, 보낼 판만으로 다시 이어 붙인다 — 가운데 판을 빼거나 건너뛰면 뒤
 *   판이 당겨지고, 서버도 같은 규칙으로 잡는다. 꺼진 판 · 건너뛰는 판 · 아직 예상이 없는 판은 `—` 다.
 * ★ 순서 번호를 그리지 않는다(`<ul>`). 순서는 시각이 말한다.
 * 📱 320px: 줄이 `flex-wrap` 이라 `이 판만 따로` 는 아래로 떨어지고, 보스 얼굴 줄은 감기며(`BossFaceRow` 의
 *    `flex-wrap`), 줄임말은 `truncate` 라 가로로 넘치지 않는다.
 */
function RoundCheckList({
  rounds,
  previewByRound,
  baseStartsAt,
  disabled,
  onToggle,
  onOpenSingle,
}: {
  /** 판마다의 계획 — 체크 여부 · 잡힐 보스 · 빠진 보스(`RoundPlan`). 보내는 값과 같은 변수다. */
  readonly rounds: readonly RoundPlan[];
  readonly previewByRound: ReadonlyMap<string, SequencePreviewRow>;
  /** 첫 판의 예상 시작 — 날이 바뀐 시각에 날짜를 붙이는 기준(`clockFrom`). 없으면 시각을 `—` 로 둔다. */
  readonly baseStartsAt: Date | null;
  /** 쓰는 중 — 체크와 `이 판만 따로` 를 막는다. */
  readonly disabled: boolean;
  readonly onToggle: (bundleId: string) => void;
  /** 그 묶음 하나로 단건 상세를 연다. */
  readonly onOpenSingle: (bundleId: string) => void;
}) {
  return (
    <ul className="flex flex-col gap-1">
      {rounds.map(({ bundle: round, checked, bosses, droppedBosses }) => {
        const skipped = bosses.length === 0;
        const sending = checked && !skipped;
        const preview = sending
          ? (previewByRound.get(round.bundleId) ?? null)
          : null;
        const subtitle = roundSubtitle(round);
        const characterNames = roundCharacterNames(round);
        const noLabel = bundleNoLabel(round);
        return (
          <li className="min-w-0" key={round.bundleId}>
            <div className={CHECK_ROW(sending)}>
              {/*
                ★ 체크박스의 접근 이름 = 이 `<label>` 의 글자 전부(암묵 라벨)다. 그 맨 앞이 **묶음 번호 + 판 이름**이고
                  바로 아래가 **구성원 캐릭터 한 줄**이라(M1) 보스가 같은 판끼리도 이름이 갈린다(번호는 파티 안에서
                  유일하다). `aria-label` 로 줄이지 않는다 — 그러면 "건너뜀" · 잡힐 보스 같은 상태가 이름에서 빠진다.
              */}
              <label className="flex min-w-0 flex-1 basis-48 items-start gap-2.5">
                <span className="flex h-6 shrink-0 items-center">
                  <Checkbox
                    checked={checked}
                    disabled={disabled}
                    onChange={() => onToggle(round.bundleId)}
                  />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex min-w-0 items-baseline gap-2">
                    {/*
                      ★ **묶음 번호**(`3묶음`, M1 · N2 — `bundleNoLabel`). `/parties` 의 묶음 목록이 같은 번호를 같은
                        글자(`N묶음`)로 적고(재배열하지 않는다 — §1.4), 보스 · 이름이 같은 판끼리 말로 부를 수 있는
                        값이다. `N번` 으로 적지 않는다 — 그건 참여자 자리 번호의 호칭이다. 번호가 없는 묶음(트리거가
                        채우므로 실제로는 없다)은 적지 않는다.
                    */}
                    {noLabel === null ? null : (
                      <span className="shrink-0 text-body-sm font-semibold tabular-nums text-ink-muted">
                        {noLabel}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate text-body-sm font-semibold text-ink">
                      {round.name}
                    </span>
                    <span className="shrink-0 text-caption tabular-nums text-ink-muted">
                      {preview === null || baseStartsAt === null
                        ? "—"
                        : `${clockFrom(baseStartsAt, preview.startsAt)}~${clockFrom(baseStartsAt, preview.endsAt)}`}
                    </span>
                  </span>
                  {/*
                    ★ **구성원마다 이 판에 데려갈 캐릭터**(M1 — `roundCharacterNames`). 같은 보스를 캐릭터만 바꿔 도는
                      판(`하대 하카 익세 2인` ×3)은 이 줄이 아니면 시각 말고 다른 것이 없었다. 자르지 않고 감는다
                      (`break-words`) — 다른 판과 갈리는 이름이 줄 끝에 있을 수 있어서다. 320px 에서도 가로로 넘치지 않는다.
                  */}
                  {characterNames.length === 0 ? null : (
                    <span className="min-w-0 break-words text-body-sm text-ink">
                      <span className="text-ink-muted">캐릭터 </span>
                      {characterNames.join(" · ")}
                    </span>
                  )}
                  {/* 이름이 보스와 어긋났을 때만 묶음 전체의 실제 보스(`roundSubtitle` 머리말). */}
                  {subtitle === null ? null : (
                    <span className="truncate text-body-sm text-ink-muted">
                      {subtitle}
                    </span>
                  )}
                  {/*
                    **이 판에서 실제로 잡힐 보스** — 보내는 `bossDifficultyIds` 그대로다(`RoundPlan.bosses`). 얼굴은
                    장식(`BossIcon` 은 `aria-hidden`)이고, 이름은 옆의 줄임말이 말한다.
                  */}
                  {skipped ? (
                    <span className="text-body-sm text-ink-muted">
                      {round.bosses.length === 0
                        ? "등록된 보스 없음"
                        : "고른 보스 없음"}
                      {checked ? " · 건너뜀" : ""}
                    </span>
                  ) : (
                    <span className="flex min-w-0 items-center gap-1.5">
                      <BossFaceRow
                        bosses={bossBriefsOf(bosses)}
                        max={null}
                        density="chip"
                      />
                      <span className="min-w-0 flex-1 truncate text-body-sm text-ink-muted">
                        {bosses.map((boss) => boss.shortName).join(" · ")}
                        {droppedBosses.length === 0
                          ? ""
                          : ` · ${droppedBosses.map((boss) => boss.shortName).join(" · ")} 뺌`}
                      </span>
                    </span>
                  )}
                  {/*
                    단건 상세의 고정 칸과 같은 말(`describeFixedSlot`). 문장은 14px · ink-muted 다 — 경고가
                    아니라 "왜 빠져 있나" 의 설명이고, 켜면 이번 한 번만 더 잡힌다(단건과 같다).
                  */}
                  {round.fixedSlot === null ? null : (
                    <span className="text-body-sm text-ink-muted">
                      이미 고정팟 · {describeFixedSlot(round.fixedSlot)}
                      {checked
                        ? " — 이번 한 번 더 잡힙니다."
                        : " — 매주 자동으로 잡혀 기본으로 뺐습니다."}
                    </span>
                  )}
                  <MyCharacterMark mine={bundleMine(round)} density="card" />
                </span>
              </label>
              {/*
                ★ 접근 이름에 **어느 판인지**를 싣는다(3라운드). 같은 글자의 버튼이 판마다 하나씩이라, 보이는
                  글자만으로는 화면 읽기 프로그램에서 줄들이 갈리지 않는다. 보이는 글자(`이 판만 따로`)를 이름 안에
                  그대로 둔다 — 음성 명령으로 보이는 글자를 말해도 눌리게(WCAG 2.5.3). 화살표는 장식이다.
                ★ 이름 = **묶음 번호 + 판 이름 + 구성원 캐릭터**(M1 — `roundAccessibleLabel`). 예전에는 판 이름 + 내
                  캐릭터였는데, 보스가 같고 내 캐릭터도 같은 판(다른 것은 파티원의 캐릭터뿐)이 같은 이름이었다.
              */}
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto shrink-0 text-body-sm"
                disabled={disabled}
                aria-label={`${roundAccessibleLabel(round, characterNames)} — 이 판만 따로 잡기`}
                onClick={() => onOpenSingle(round.bundleId)}
              >
                이 판만 따로 <span aria-hidden>→</span>
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 파티 상세의 **갈 보스** 목록 — 그 파티 판들의 보스 **합집합**, 체크만 있다 (2026-12-10).
 *
 * ★ `BossCheckList` 와 줄 모양(`CHECK_ROW` · 얼굴 · 이름)은 같고 **분 칸과 시각이 없다.** 판마다 캐릭터가
 *   달라 같은 보스도 분 · 시작 시각이 판마다 다르므로, 한 줄에 하나로 적으면 어느 판의 값인지 거짓이 된다.
 *   시각은 판 목록이 판 단위로 적는다. 단건 쪽 컴포넌트에 "분 칸 끄기" 프롭을 더하지 않은 것은 단건 경로를
 *   한 글자도 바꾸지 않기 위해서다.
 * ★ 끄면 그 보스를 가진 **모든 판에서** 빠진다. 줄 끝의 `N판` 은 **체크한 판 중** 그 보스가 든 판 수다(L3 — 숫자
 *   주석이라 12px). 체크한 판 어디에도 없으면 줄 끝 숫자 대신 **이름 아래 줄**에 `체크한 판에 없음`(문장이라 14px —
 *   N4, 이름을 밀지 않는다)이고, 켜져 있어도 줄 바탕은 꺼진 줄과 같다 — 체크(내 의사)와 바탕(실제로 보내는가)이
 *   따로 말한다(판 줄과 같은 규칙). 머리의 `갈 보스 N/M` 에서도 빠진다.
 * ★ 줄 전체가 `<label>` 이다 — 분 칸이 없으므로 `BossCheckList` 의 "라벨 밖 숫자 칸" 사정이 없다.
 */
function GroupBossCheckList({
  bosses,
  excludedIds,
  roundCountByBossId,
  disabled,
  onToggle,
}: {
  readonly bosses: readonly PartyBundleBossWire[];
  readonly excludedIds: ReadonlySet<string>;
  /** 보스마다 그 보스가 든 **체크한** 판 수. 없으면 0(체크한 판에 없음). */
  readonly roundCountByBossId: ReadonlyMap<string, number>;
  /** 쓰는 중 — 체크를 막는다. */
  readonly disabled: boolean;
  readonly onToggle: (bossDifficultyId: BossDifficultyId) => void;
}) {
  return (
    <ul className="flex flex-col gap-1">
      {bosses.map((entry) => {
        const checked = !excludedIds.has(entry.bossDifficultyId);
        const roundCount = roundCountByBossId.get(entry.bossDifficultyId) ?? 0;
        // 켜져 있어도 체크한 판 어디에도 없으면 잡히지 않는다 — 바탕은 "실제로 보내는가" 를 말한다(판 줄과 같은 규칙).
        const inCheckedRound = roundCount > 0;
        return (
          <li className="min-w-0" key={entry.bossDifficultyId}>
            <label className={CHECK_ROW(checked && inCheckedRound)}>
              <Checkbox
                checked={checked}
                disabled={disabled}
                onChange={() => onToggle(entry.bossDifficultyId)}
              />
              <BossIcon
                bossDifficultyId={entry.bossDifficultyId}
                difficulty={entry.difficulty}
                size="sm"
              />
              {/*
                ★ `체크한 판에 없음` 은 **문장**이라 14px 이고 **이름 아래 줄**이다(N4). 예전에는 12px · `shrink-0` 로
                  이름 옆에 붙어, 320px 에서 보스 이름을 거의 다 잘라 냈다 — 무엇이 없다는지가 안 보이는 문장이었다.
                  아래 줄에 두면 이름은 한 줄을 다 쓰고, 문장은 이름을 밀지 않는다.
              */}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-body-sm text-ink">
                  {entry.koreanName}
                </span>
                {inCheckedRound ? null : (
                  <span className="text-body-sm text-ink-muted">
                    체크한 판에 없음
                  </span>
                )}
              </span>
              {/* `N판` 은 숫자 주석이라 12px 그대로 줄 끝에 둔다 — 짧아서 이름을 밀지 않는다. */}
              {inCheckedRound ? (
                <span className="shrink-0 text-caption tabular-nums text-ink-muted">
                  {roundCount}판
                </span>
              ) : null}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 파티 상세의 **참여자** 목록 — 체크 + 번호 + **사람 이름** (2026-12-10).
 *
 * ★ 한 파티의 판들이라 구성원과 번호(`seatNo` — 카톡에서 "1번" 으로 부르는 그 번호, §1.4)는 판마다 같다.
 *   그래서 번호는 그린다.
 * ★ 단건의 `MemberCheckList` 가 그리는 얼굴(캐릭터 초상화)과 `본캐(부캐)` 는 그리지 않는다 — 데려가는 캐릭터는
 *   **묶음마다** 다르므로(묶음 → 파티 → 본캐) 한 줄에 하나로 적으면 다른 판에서는 거짓이 된다. 사람의 이름
 *   (`displayName` — 정식 사용자는 본캐 닉네임)만 적고, 판마다 다른 캐릭터는 판 줄의 캐릭터 한 줄이 말한다
 *   (`roundCharacterNames` — 이 목록과 같은 순서다). 게스트 표시는
 *   사람에 붙은 사실이라 남긴다.
 * ★ 단건 쪽 컴포넌트에 "이름만" 프롭을 더하지 않았다 — 단건 경로를 한 글자도 바꾸지 않기 위해서다.
 */
function GroupMemberCheckList({
  members,
  excludedIds,
  disabled,
  onToggle,
}: {
  readonly members: readonly PartyMember[];
  readonly excludedIds: ReadonlySet<string>;
  /** 쓰는 중 — 체크를 막는다. */
  readonly disabled: boolean;
  readonly onToggle: (personId: PersonId) => void;
}) {
  return (
    <ul className="flex flex-col gap-1">
      {members.map((member) => {
        const going = !excludedIds.has(member.personId);
        return (
          <li className="min-w-0" key={member.personId}>
            <label className={CHECK_ROW(going)}>
              <Checkbox
                checked={going}
                disabled={disabled}
                onChange={() => onToggle(member.personId)}
              />
              <SeatNumber
                seatNo={member.seatNo}
                size="sm"
                tone={going ? "primary" : "muted"}
              />
              <span className="min-w-0 flex-1 truncate text-body-sm text-ink">
                {member.displayName}
              </span>
              {member.isGuest ? (
                <span className="shrink-0 text-caption text-ink-muted">
                  게스트
                </span>
              ) : null}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/*
 * ★ 여기 있던 `MAX_FACES` · `BOSS_REVEAL_STEP` · `MemberFace` · `MemberFaceRow` ·
 *   `BossFaceRow` · `MoreChip` 은 **전부 `@/components/domain/party-option` 으로
 *   옮겼다** (2026-10-04 발주 지시 — 머리말 참고). 근거 주석(크롭 배율 실측 · 실루엣
 *   색 선택 · `isPending` 함정 · `min-w-0` 가드)도 함께 갔으니 **여기서 다시 쓰지 말고
 *   그 파일을 읽을 것.** 두 벌이 되는 순간 갈라진다.
 *   `BOSS_REVEAL_STEP` 은 옮긴 것이 아니라 **없어졌다** — 보스가 파티 목록 payload 에
 *   함께 실려 와(`Party.bosses`) 나눠 받을 이유가 사라졌다.
 */

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 실루엣 메우기 — **창을 열 때 한 번, 조용히** (삭제된 picker 에서 되살림)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주(2026-09-03): *"내 api 로 파티원들의 이미지를 가져오는식으로"*.
 *
 * 게스트는 우리 DB 에 `characters` 행도 ocid 도 없어서 얼굴 자리가 **영원히** 비어
 * 있다. `POST /api/characters/looks` 가 **이름만으로** 넥슨에서 생김새를 받아
 * `character_looks` 에 적고, 다음 파티 조회가 그 캐시를 읽어 그림을 채운다
 * (`schedule-repo.withCachedLooks` — 파티 목록 경로에 그대로 살아 있다).
 *
 * ★ **서버 렌더가 아니라 여기서 부른다.** 이름 하나에 넥슨 2콜 + 250ms 간격이라 렌더
 *   경로에 넣으면 창을 여는 데 초 단위가 걸린다. 읽기는 DB 조회뿐이다.
 * ★ **메울 것이 없으면 요청이 나가지 않는다.** 얼굴이 이미 있는 사람은 건너뛰고,
 *   한 번 물어본 이름은 다시 묻지 않는다 — 넥슨에 없는 이름이면 응답 후에도 초상화가
 *   계속 `null` 이라, 시도 기록이 없으면 창을 열 때마다 같은 2콜이 영원히 나간다.
 * ★ 끝나면 **파티 목록 쿼리를 무효화**한다. 화면 데이터의 주인은 쿼리 캐시이므로
 *   (§2.4 규칙 1) `router.refresh()` 를 부르지 않는다(규칙 3). 키는
 *   `queryKeys.db.party.list()` — 이 창의 `partiesQuery` 가 쓰는 **바로 그 키**다
 *   (접두사가 비슷하다고 덮인다고 가정하지 않는다 — §2.4 경고).
 * ★ **실패해도 아무 일도 일어나지 않는다.** 실루엣은 오류가 아니라 정상 상태이고
 *   (§2.1.1) 일정을 잡는 일과 무관하다 — 토스트도 로딩 표시도 띄우지 않는다.
 */
/** 한 번에 물어보는 최대 이름 수. 라우트의 상한과 같은 값이다. */
const LOOKUP_BATCH_LIMIT = 20;

/** `character_looks.character_name` 의 CHECK(1~40자)와 같은 값. */
const LOOKUP_NAME_MAX_LENGTH = 40;

function useGuestLookBackfill(open: boolean, parties: readonly Party[]): void {
  const queryClient = useQueryClient();
  /*
    시도한 이름. 창을 닫았다 열어도 살아 있어야 하므로 ref 다 — state 로 두면 값이
    바뀔 때마다 다시 그려지는데, 이 값은 화면에 한 글자도 나오지 않는다.
  */
  const attempted = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;

    const names: string[] = [];
    for (const party of parties) {
      for (const member of party.members) {
        // 이미 얼굴이 있는 사람은 물을 이유가 없다.
        if (member.characterImageUrl !== null) continue;
        const name = (member.characterName ?? member.displayName).trim();
        if (name === "" || name.length > LOOKUP_NAME_MAX_LENGTH) continue;
        if (attempted.current.has(name)) continue;
        attempted.current.add(name);
        names.push(name);
        if (names.length >= LOOKUP_BATCH_LIMIT) break;
      }
      if (names.length >= LOOKUP_BATCH_LIMIT) break;
    }
    if (names.length === 0) return;

    /*
      무효화가 `parties` 를 새 배열로 갈아 끼워 이 effect 가 다시 돈다. 그때 남은
      이름은 전부 `attempted` 에 있으므로 위 반복이 빈 배열을 만들고 여기서 끝난다 —
      되먹임 고리가 생기지 않는다.
    */
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/characters/looks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ names }),
        });
        if (cancelled || !response.ok) return;
        await queryClient.invalidateQueries({
          queryKey: queryKeys.db.party.list(),
        });
      } catch {
        // 조용히 넘어간다. 실루엣은 정상 상태다(§2.1.1).
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, parties, queryClient]);
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * 파티 카드 목록 — 이 창이 묻는 **유일한 질문**이다.
 *
 * ★ ═══════════════════════════════════════════════════════════════════════════
 *   **파티 하나 = 카드 한 장** (2026-12-10, 발주: *"여기있는 파티 묶음으로 보고싶다는거였는데 일정 짤때"*)
 *   ═══════════════════════════════════════════════════════════════════════════
 *   2026-10-16 ~ 2026-12-10 사이 이 자리는 묶음을 평평하게 늘어놓은 목록이었다(서버
 *   `GET /api/schedule/bundles/mine` — 그 응답은 지금도 재료다). 묶음이 7개인 파티가 카드 7장으로 흩어져
 *   `/parties` 의 `라온 · 2명 · 보스 8` 카드를 일정 잡기에서 찾을 수 없었다. 이제 묶음을 파티로 모아
 *   `/parties` 와 같은 카드를 그리고(`partyCardOf`), 묶음이 1개인 파티는 **한 번 누르면 끝**인 예전
 *   단건 상세 그대로다(§1.1.1). 묶음이 2개 이상이면 파티 상세가 판 체크 목록을 연다.
 *
 * ★ **줄의 모양과 배치는 전부 `PartyOptionGrid` 가 소유한다**(2026-10-04). 두 열 · 좁은
 *   화면 한 열 · `min-w-0` 가로 스크롤 가드 · 얼굴 순서 · `+N` 접기까지 거기 있고,
 *   `/boss-plans` 의 등록 창과 `/parties` 의 파티 띠가 **같은 컴포넌트**를 쓴다.
 *   묶음을 위해 형제 컴포넌트를 만들지 않은 근거는 그 파일의 `subtitle` 머리말에 있다 —
 *   얼굴 크롭 배율 · 실루엣 색 · 가로 스크롤 가드 · `sr-only` 함정이 전부 두 벌이 된다.
 * ★ 여기 남은 것은 이 창에만 있는 세 가지 상태(오류 · 로딩 · 빈 목록)뿐이다 — 그 셋은
 *   쿼리에 달린 값이라 공용 컴포넌트가 가질 수 없다(§2.4 Rule 1: 조회는 화면이 소유한다).
 * ★ **보스 얼굴을 위한 조회가 없다.** 묶음 목록 payload 가 보스를 함께 싣고 온다.
 */
function BundleList({
  bundles,
  isLoading,
  isError,
  onRetry,
  onPick,
  disabled,
}: {
  /**
   * ★ `BundleOptionWire` 가 아니라 `PartyOptionData` 다 — 호출부가 묶음을 파티로 모아 공용 컴포넌트가
   *   읽는 모양으로 풀어서 넘기기 때문이다(`partyCardOf` — `partyId` 자리에는 **실제 partyId** 가 들어간다).
   *   변환을 여기서 하면 이 목록이 서버 타입을 알아야 하고, 공용 컴포넌트와 이 목록
   *   사이에 뜻이 다른 중간 타입이 하나 더 생긴다.
   */
  readonly bundles: readonly PartyOptionData[];
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly onRetry: () => void;
  /**
   * 받는 값은 카드의 `PartyOptionData.partyId` — 실제 partyId 다. 단건 상세인지 파티 상세인지는
   * 호출부(`pickListEntry`)가 그 파티의 판 수로 가른다.
   */
  readonly onPick: (id: string) => void;
  /**
   * 쓰는 중 — 목록 전체를 막는다(바깥 `<fieldset disabled>` 하나). 쓰는 중에 다른 카드를 고르면 그
   * 요청의 결과가 다른 파티를 보는 창에 떨어진다.
   */
  readonly disabled: boolean;
}) {
  if (isError) {
    return (
      <ErrorState
        title="보스 묶음을 불러오지 못했습니다"
        onRetry={onRetry}
        className="py-6"
      />
    );
  }

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
      </div>
    );
  }

  if (bundles.length === 0) {
    return (
      <EmptyState
        icon={<Users aria-hidden size={22} className="text-primary" />}
        title="고를 보스 묶음이 없습니다"
        description="일정은 보스 묶음 단위로 잡힙니다. 파티 관리에서 같이 갈 사람을 파티로 묶고, 그 안에 도는 보스 묶음을 하나 만들어 주세요."
        action={
          <Link href="/parties">
            <Button>파티 관리로 가기 →</Button>
          </Link>
        }
      />
    );
  }

  /*
    고른 줄을 표시하지 않는다(`selectedPartyId` 를 넘기지 않는다) — 이 창은 고르는
    순간 **확인 단계로 넘어가** 목록 자체가 사라지므로, 강조할 줄이 존재하는 순간이
    없다. 넘겨 두면 "아무것도 안 골랐는데 왜 하나가 켜져 있나"가 된다.
  */
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <PartyOptionGrid parties={bundles} onSelect={onPick} />
    </fieldset>
  );
}
