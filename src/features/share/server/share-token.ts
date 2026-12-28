import "server-only";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 공유 링크 토큰 — **서명 하나. 표도 마이그레이션도 없다.**
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-10-07): *"주소로 만들어서 보내는게 나을거같은데 !숙제 부분이 생각보다
 * 보기 힘든거같아서 저렇게 사진으로보내면 개편하잖아"* — 카톡이 링크 미리보기로 그림을
 * 띄우려면 **크롤러가 세션 없이** 그 주소를 열 수 있어야 한다. 쿠키가 없으므로 주소
 * 자체가 자격증명이고, **토큰이 유일한 자물쇠**다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 왜 DB 가 아니라 서명인가
 * ─────────────────────────────────────────────────────────────────────────────
 * 세션(`features/auth/server/session.ts`)과 런너 서명(`features/bot/server/signature.ts`)이
 * 이미 같은 문제를 같은 방식으로 풀어 놨다 — **상태를 저장하지 않고 HMAC 으로 묶는다.**
 * 여기서는 그 선택이 더 분명하다. 토큰이 사는 시간은 길어야 **한 달**이고(월간 `!검마`
 * 링크 — 아래 표), 대부분은 한 주 안이다. 폐기할 일이 생기면 `SESSION_SECRET` 교체 하나로
 * 전부 죽는다. 주마다 쌓이고 주마다 쓸모없어지는 행을 표에 적립할 이유가 없다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 키는 **`SESSION_SECRET` 에서 파생한다 — 새 환경변수를 만들지 않는다**
 * ─────────────────────────────────────────────────────────────────────────────
 * ★ 그대로 쓰지 않고 **파생**하는 이유는 영역 분리(domain separation)다. 같은 키로 두
 *   가지를 서명하면, 한쪽 형식이 다른 쪽 형식의 앞부분과 겹치는 날 **한쪽 토큰을 다른 쪽
 *   토큰으로 재생**할 수 있다. 지금은 형식이 달라 우연히 안전할 뿐이고, 그 "우연히"에
 *   세션 위조를 걸어 둘 수는 없다. 파생 라벨을 바꾸면 이 링크만 전부 무효가 된다.
 * ★ 새 비밀을 만들지 않은 이유: 비밀이 늘면 **배포마다 빠뜨릴 자리가 하나 는다.** 빠뜨리면
 *   `requireEnv` 가 던져 `!숙제` 전체가 죽는다. 이미 반드시 설정되는 값(없으면 로그인이
 *   아예 안 된다)에 얹는 쪽이 운영에서 덜 깨진다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 토큰 모양 — **51자**
 * ─────────────────────────────────────────────────────────────────────────────
 *   "1" + base64url( uid(16) ‖ exp(4) ‖ scope(1) ‖ mac(16) )   = 1 + 50자
 *
 * - `uid` 는 `app_users.id`(UUID)의 **원시 16바이트**다. 하이픈 섞인 36자 문자열을 그대로
 *   담으면 토큰이 두 배가 되고, 카톡 한 줄에서 주소가 두 줄로 접힌다.
 * - `exp` 는 epoch 초 **uint32 BE**(2106년까지). 만료는 토큰 **안**에 있다 — 주소에
 *   쿼리로 붙이면 사용자가 고칠 수 있고, 그러면 만료가 아니다.
 * - `scope` 는 1바이트. 무엇을 담은 링크인지 정한다(아래 표).
 * - `mac` 은 HMAC-SHA256 을 **앞 16바이트로 자른 것**이다. 자르기는 RFC 2104 가 허용하는
 *   방식이고 128비트는 위조에 2^128 을 요구한다. 32바이트를 다 싣는 값은 토큰 22자인데,
 *   그 22자가 사 주는 보안은 "2^128 이 모자랄 때"뿐이라 사실상 0이다.
 *
 * ⚠️ **payload 는 비밀이 아니다.** base64url 을 풀면 누구나 uid 와 만료를 읽을 수 있다.
 *    서명이 지키는 것은 *기밀*이 아니라 *위조*다. uid 는 UUID 라 그 자체로 아무 문도 열지
 *    못하고, 토큰 없이는 어떤 화면도 열리지 않는다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * scope 바이트 — **형식(51자)은 그대로 두고 값만 늘렸다** (2026-12-28)
 * ─────────────────────────────────────────────────────────────────────────────
 *   코드      뜻                          만료(= 토큰 안의 exp)
 *   1         숙제 · 주간(`!숙제`)        다음 주간 초기화
 *   2         숙제 · 월간(`!검마`)        다음 **월간** 초기화(다음 달 1일 00:00 KST)
 *   3         일정 · 한 주(`!일정` · `!일정 다음주`)  그 주의 끝(그 주 다음 목요일 00:00)
 *   4         일정 · 하루(`!일정 오늘|내일|모레`)    그 날의 끝(다음 날 00:00)
 *   11 ~ 17   일정 · 요일(`!일정 월` … `!일정 일`, 10 + ISO 요일)  그 주의 끝
 *
 * 발주 지시(2026-12-28): *"!일정도 !숙제 처럼 카드형식으로 공유하게 바꿔줘"*.
 * ★ **1 · 2 는 한 비트도 바꾸지 않았다.** 방에 돌아다니는 `!숙제` 링크가 계속 검증돼야 한다.
 *   토큰 형식(길이 · 버전 글자 · 파생 라벨)을 바꾸면 그날 나가 있던 링크가 전부 404 가 된다 —
 *   1바이트를 미리 비워 둔 이유가 바로 이날을 위해서였다(`ShareScope` 머리말).
 * ★ **일정의 범위(주차 · 날짜)는 바이트가 아니라 만료에서 복원한다.** 만료 − 1초는 언제나
 *   그 범위의 마지막 순간이라(주 범위는 수요일 23:59:59, 날짜 범위는 그날 23:59:59), 거기서
 *   주차 키·날짜 키를 그대로 뽑으면 된다(`decodeScope`). 새 바이트가 필요 없고, 둘이 어긋날
 *   자리도 없다 — 같은 값 하나가 "언제까지"와 "무엇을"을 함께 말한다.
 *   그래서 **`오늘` 은 서명 시점에 절대 날짜로 굳는다.** 자정을 넘겨 카톡이 늦게 긁어도
 *   그림은 그 날짜를 그린다(하루 밀리지 않는다).
 * ★ 요일 값만 바이트에 담는다 — 요일 범위의 만료는 주 범위와 같은 순간이라 만료로는 요일을
 *   가를 수 없다.
 * ★ **2 가 처음으로 발급된다**(2026-12-28, 발주 지시 *"!숙제 그냥 다 끝냈다고 하지말고 박수
 *   사진 보내주는거 어떰 ㅋㅋ"*). `!검마` 가 **남은 월간 보스 0** 일 때 박수 카드 링크로 답한다.
 *   바이트 값은 그대로이고 바뀐 것은 만료뿐이다 — 그때까지 2 는 발급된 적이 없어서, 만료 규칙을
 *   바꿔도 깨지는 링크가 하나도 없다(검증은 만료를 토큰 **안**에서 읽으므로 규칙과 무관하다).
 *   왜 월간 초기화인가: 월간 목록이 담은 것은 "이번 **달** 남은 보스"라, 주간 초기화에 닫으면
 *   목요일마다 멀쩡한 그림이 404 가 된다. 담은 범위가 끝나는 순간에 닫는다는 아래 원칙 그대로다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 만료 = **담은 범위가 끝나는 순간**
 * ─────────────────────────────────────────────────────────────────────────────
 * 숙제 링크가 담은 것은 "이번 주 남은 보스"라서, 초기화를 넘기면 그림이 **틀린 말**이 된다.
 * 틀린 그림을 계속 보여 주느니 링크가 닫히는 편이 낫다 — 닫히면 사람은 `!숙제` 를 다시
 * 친다. ⚠️ 수요일 밤에 친 링크는 수명이 몇 분일 수 있다. 그게 정확한 동작이다.
 * 일정 링크도 같은 원칙이다 — 범위가 지나면 그 일정은 지난 것이다(`runRangeEnd`).
 * `!일정 다음주` 링크는 그래서 **그다음 리셋**까지 산다. 최대 수명은 2주 남짓이다.
 * 월간 숙제 링크(`!검마`)는 **다음 달 1일 00:00 KST** 에 닫힌다 — 1일에 받으면 한 달 가까이 산다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 토큰 없는 주소 하나 — **`/s/clap`** (2026-12-28)
 * ─────────────────────────────────────────────────────────────────────────────
 * `!숙제 <닉네임>` 이 그 캐릭터의 남은 보스 0 일 때 보내는 **데이터 없는 박수 카드**다
 * (`buildClapUrl`). 아무의 데이터도 싣지 않으므로 자물쇠가 필요 없고, 그래서 토큰도 없다.
 * ⚠️ 글자는 **고정**이다. 쿼리로 문구를 받지 않는다 — 받는 순간 누구나 우리 주소로 아무 말이나
 *    적힌 카드를 만들 수 있다. 쿼리는 `t` 하나뿐이고 그것도 캐시를 가르는 데만 쓴다(아래).
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import {
  runRangeEnd,
  type RunRange,
} from "@/features/bot/server/bot-repo";
import { requireEnv } from "@/lib/env";
import { kstMonthKey, shiftMonthKey } from "@/features/income/lib/week-range";
import { kstDayKey, kstMoment } from "@/lib/time/kst-wallclock";
import { formatKst, getNextReset, getWeekKey } from "@/lib/time/week";

/** 토큰 버전. 서명 대상에 함께 들어가므로 버전만 바꿔치기할 수 없다. */
const TOKEN_VERSION = "1";

/** 서명 키 최소 길이. `session.ts` 와 같은 기준이다 — 짧은 시크릿은 서명이 있으나 마나다. */
const MIN_SECRET_LENGTH = 32;

/**
 * 파생 라벨. **바꾸면 발급된 링크가 전부 무효가 된다.**
 * 세션 토큰과 같은 비밀에서 나오지만 같은 키가 아니라는 사실을 이 문자열이 보장한다.
 */
const KEY_INFO = "m_schedule/share-link/v1";

const UID_BYTES = 16;
const EXP_BYTES = 4;
const SCOPE_BYTES = 1;
const MAC_BYTES = 16;
const BODY_BYTES = UID_BYTES + EXP_BYTES + SCOPE_BYTES;
const TOKEN_BYTES = BODY_BYTES + MAC_BYTES;

/** base64url(37바이트) = 50자. 앞의 버전 한 글자를 더해 **51자**. */
export const SHARE_TOKEN_LENGTH = 1 + Math.ceil((TOKEN_BYTES * 8) / 6);

/**
 * 숙제(남은 보스) 링크의 범위 — `!숙제` 는 `weekly`, `!검마` 는 `monthly`.
 *
 * ★ `monthly` 는 2026-12-28 까지 **발급된 적이 없었다.** 바이트로 미리 잡아 둔 이유는, 나중에
 *   붙일 때 **토큰 형식을 바꾸지 않기 위해서**였다. 형식이 바뀌면 그날 돌아다니던 링크가 전부
 *   404 가 된다. 1바이트를 미리 비워 두는 값이 그보다 싸다 — 2026-12-28 에 `!일정` 이 바로 그
 *   자리에 붙었고(아래 `ScheduleShareScope`), 같은 날 `!검마` 가 남은 보스 0 일 때 `monthly`
 *   링크를 처음 발급하기 시작했다(박수 카드 — 머리말 표 아래 ★).
 */
export type HomeworkShareScope = "weekly" | "monthly";

/**
 * 일정 링크의 범위 — `!일정` 이 답장 시점에 **절대 값으로 확정한** 범위(`resolveRunRange`).
 *
 * ★ 상대 범위(`DayScope` — `내일` · `다음주`)를 싣지 않는다. 그림은 크롤러가 주소를 열 때
 *   그리므로, 상대 범위를 실으면 그 시각에 다시 해석되어 자정을 넘긴 순간 `내일` 이 하루
 *   밀린다(`bot-repo.ts` `RunRange` 머리말).
 */
export interface ScheduleShareScope {
  readonly kind: "schedule";
  readonly range: RunRange;
}

/**
 * 어느 목록을 담은 링크인가 — **서명하는 쪽이 넘기는 값.**
 *
 * ⚠️ 2026-12-28 에 넓어졌다. 풀어서 돌려주는 값(`ShareClaim`)은 `kind` 로 갈리는 합 타입이라,
 *    숙제 화면(`card.png` · `/s/<토큰>`)이 일정 링크를 숙제로 그리는 일은 **컴파일이 막는다** —
 *    `claim.scope` 는 `kind === "homework"` 로 좁힌 뒤에만 읽힌다.
 */
export type ShareScope = HomeworkShareScope | ScheduleShareScope;

/* scope 바이트 — 값의 뜻과 만료 규칙은 이 파일 머리말의 표에 있다. */
const SCOPE_CODE_WEEKLY = 1;
const SCOPE_CODE_MONTHLY = 2;
const SCOPE_CODE_SCHEDULE_WEEK = 3;
const SCOPE_CODE_SCHEDULE_DAY = 4;
/** 요일 범위 = 10 + ISO 요일(1=월 … 7=일) → 11 ~ 17. */
const SCOPE_CODE_SCHEDULE_WEEKDAY_BASE = 10;

/**
 * 만료 − 1초 = **범위의 마지막 순간.** 일정 범위를 복원하는 기준점이다.
 * 만료는 epoch **초**로 실리므로(`exp`) 1초를 빼면 반드시 같은 범위 안이다.
 */
const RANGE_ANCHOR_BACKOFF_MS = 1000;

interface ShareClaimBase {
  /** `app_users.id` */
  readonly userId: string;
  /** 만료 시각(epoch 초). 화면이 "언제까지 유효한가"를 말할 수 있게 함께 돌려준다. */
  readonly expiresAt: Date;
}

/** 숙제 링크(scope 1 · 2). */
export interface HomeworkShareClaim extends ShareClaimBase {
  readonly kind: "homework";
  readonly scope: HomeworkShareScope;
}

/** 일정 링크(scope 3 · 4 · 11~17). 범위는 만료에서 복원한 **절대 값**이다. */
export interface ScheduleShareClaim extends ShareClaimBase {
  readonly kind: "schedule";
  readonly range: RunRange;
}

export type ShareClaim = HomeworkShareClaim | ScheduleShareClaim;

/** 서명할 범위 → scope 바이트. */
function encodeScope(scope: ShareScope): number {
  if (scope === "weekly") return SCOPE_CODE_WEEKLY;
  if (scope === "monthly") return SCOPE_CODE_MONTHLY;
  switch (scope.range.kind) {
    case "week":
      return SCOPE_CODE_SCHEDULE_WEEK;
    case "day":
      return SCOPE_CODE_SCHEDULE_DAY;
    case "weekday":
      return SCOPE_CODE_SCHEDULE_WEEKDAY_BASE + scope.range.isoWeekday;
  }
}

/**
 * 서명할 범위 → 만료. 주간 숙제는 다음 주간 초기화, 월간 숙제는 다음 월간 초기화, 일정은 그
 * 범위가 끝나는 순간(`runRangeEnd`).
 *
 * ★ 만료를 인자로 받지 않는 원칙은 그대로다(`signShareToken` 머리말) — 범위가 만료를 정한다.
 */
function expiryOf(scope: ShareScope, now: Date): Date {
  if (scope === "weekly") return getNextReset(now);
  if (scope === "monthly") return getNextMonthlyReset(now);
  return runRangeEnd(scope.range);
}

/**
 * 다음 **월간** 초기화 — 다음 달 1일 00:00 KST. 인게임 월간 초기화는 달력 1일이다(§1).
 *
 * ★ 달 키 산술은 원장 화면의 것을 그대로 쓴다(`kstMonthKey` · `shiftMonthKey` — 12월 → 다음 해
 *   1월을 거기서 이미 푼다). 1일 00:00 의 순간은 `kstMoment` 가 낸다 — `reset-window.ts` 가 이번
 *   달 1일을 내는 방식과 같다. 1일 00:00:00 정각에 서명해도 다음 달 1일이라 만료가 지금보다 뒤다.
 */
function getNextMonthlyReset(now: Date): Date {
  return kstMoment(`${shiftMonthKey(kstMonthKey(now), 1)}-01`, 0);
}

/**
 * scope 바이트 + 만료 → 무엇을 담은 링크인가. **모르는 값이면 `null`.**
 *
 * ★ 일정 범위의 주차 키·날짜 키는 `만료 − 1초` 에서 뽑는다(머리말 표 아래 ★). 서명 쪽은
 *   `runRangeEnd` 로 만료를 냈으므로 이 역함수가 언제나 같은 범위를 돌려준다:
 *     주 범위   `weekEndOfKey(k) − 1초` = 그 주 수요일 23:59:59 → `getWeekKey` = k
 *     날짜 범위 `다음 날 00:00 − 1초`  = 그날 23:59:59          → `kstDayKey`  = 그날
 */
function decodeScope(
  code: number,
  expiresAt: Date,
):
  | { readonly kind: "homework"; readonly scope: HomeworkShareScope }
  | { readonly kind: "schedule"; readonly range: RunRange }
  | null {
  if (code === SCOPE_CODE_WEEKLY) return { kind: "homework", scope: "weekly" };
  if (code === SCOPE_CODE_MONTHLY) return { kind: "homework", scope: "monthly" };

  const anchor = new Date(expiresAt.getTime() - RANGE_ANCHOR_BACKOFF_MS);
  if (code === SCOPE_CODE_SCHEDULE_WEEK) {
    return { kind: "schedule", range: { kind: "week", weekKey: getWeekKey(anchor) } };
  }
  if (code === SCOPE_CODE_SCHEDULE_DAY) {
    return { kind: "schedule", range: { kind: "day", dayKey: kstDayKey(anchor) } };
  }
  const isoWeekday = code - SCOPE_CODE_SCHEDULE_WEEKDAY_BASE;
  if (isoWeekday >= 1 && isoWeekday <= 7) {
    return {
      kind: "schedule",
      range: { kind: "weekday", weekKey: getWeekKey(anchor), isoWeekday },
    };
  }
  return null;
}

/**
 * 서명 키. `SESSION_SECRET` → HMAC(라벨) → 32바이트.
 *
 * ⚠️ 없거나 짧으면 **던진다.** 설정 누락은 잠기는 쪽으로 실패해야 한다 — 통과시키면
 *    아무나 토큰을 찍어 남의 숙제를 열 수 있는 창이 생긴다(`signature.ts` 와 같은 기조).
 */
function shareSigningKey(): Buffer {
  const secret = requireEnv("SESSION_SECRET", process.env.SESSION_SECRET);
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `[share/token] SESSION_SECRET 이 너무 짧습니다(${String(secret.length)}자). ` +
        `${String(MIN_SECRET_LENGTH)}자 이상이어야 합니다.`,
    );
  }
  return createHmac("sha256", secret).update(KEY_INFO, "utf8").digest();
}

function macOf(body: Buffer): Buffer {
  return createHmac("sha256", shareSigningKey())
    .update(TOKEN_VERSION, "utf8")
    .update(body)
    .digest()
    .subarray(0, MAC_BYTES);
}

/** UUID 문자열 → 16바이트. 모양이 아니면 `null`(발급 쪽 버그를 조용히 넘기지 않는다). */
function uuidToBytes(value: string): Buffer | null {
  const hex = value.replace(/-/gu, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/u.test(hex)) return null;
  return Buffer.from(hex, "hex");
}

function bytesToUuid(bytes: Buffer): string {
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

/**
 * 링크 토큰을 만든다. 만료는 **담은 범위가 끝나는 순간**이다 — 주간 숙제는 다음 주간 초기화,
 * 월간 숙제는 다음 달 1일, 일정은 그 주·그 날의 끝(`expiryOf`).
 *
 * ★ 만료를 인자로 받지 않는다. 받는 순간 "이 화면만 한 달짜리로" 같은 요청이 들어오고,
 *   그러면 초기화 뒤에도 살아 있는 — 즉 **틀린 숫자를 말하는** 링크가 생긴다.
 */
export function signShareToken(
  userId: string,
  scope: ShareScope,
  now: Date = new Date(),
): string {
  const uid = uuidToBytes(userId);
  if (uid === null) {
    throw new Error("[share/token] userId 가 UUID 형식이 아닙니다.");
  }

  const expiresAt = expiryOf(scope, now);
  /*
    ⚠️ 이미 끝난 범위로는 서명하지 않는다. 그런 토큰은 태어나자마자 404 라, 방에는 **깨진
       카드**가 뜬다. 호출부는 언제나 지금 이후의 범위를 넘기므로(`resolveRunRange`) 여기
       걸리면 발급 쪽 버그다 — 조용히 넘기지 않고 던진다.
  */
  if (expiresAt.getTime() <= now.getTime()) {
    throw new Error("[share/token] 이미 끝난 범위로는 링크를 만들 수 없습니다.");
  }
  const body = Buffer.alloc(BODY_BYTES);
  uid.copy(body, 0);
  body.writeUInt32BE(Math.floor(expiresAt.getTime() / 1000), UID_BYTES);
  body.writeUInt8(encodeScope(scope), UID_BYTES + EXP_BYTES);

  return TOKEN_VERSION + Buffer.concat([body, macOf(body)]).toString("base64url");
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 공유 링크 **한 줄** — 주소 조립은 여기 한 곳이다
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-10-07): *"설명없애서 바로보기에서 딱 이미지처럼 나오게 해 환산 처럼
 * 링크 보내기로"* — `!숙제` 답장은 **URL 한 줄**이 전부다. 그러면 카톡이 만드는 미리보기
 * 카드가 곧 답장이 된다(`bot/server/commands.ts` `handleScouter` 머리말의 실측:
 * *"카드는 URL 만 든 메시지에서 가장 확실히 뜬다 — 텍스트가 섞이면 생략되는 경우가 있다."*).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ★ 끝에 `?t=HHmmss`(KST)를 붙인다 — **도배 방지와 카드를 함께 살리는 길**
 * ─────────────────────────────────────────────────────────────────────────────
 * 토큰은 (사용자, 주차, 범위)에 대해 **결정적**이다. 그래서 같은 주에 `!숙제` 를 두 번
 * 치면 답장이 글자 하나까지 같고, 그 순간 라우트의 `differentiate()`(`bot/lib/plaintext.ts`)
 * 가 도배 방지로 문자열을 바꾼다. 2026-10-07 당시 그것은 끝에 붙는 `· HH:mm` 이었고
 * **메시지가 URL 단독이 아니게 되어 카드가 사라졌다.** 2026-12-02 부터는 맨 앞의 폭 0
 * 공백(U+200B) 하나라 보이는 것은 URL 한 줄이지만, 카카오가 그런 메시지에도 카드를
 * 띄우는지는 **실기 확인 전**이다. `!환산` 은 *"같은 닉네임을 연속으로 두 번 치는 일이
 * 드물다"* 며 그 표지를 감수하지만, `!숙제` 는 **진행을 확인하려고 반복해서 치는 명령**이라
 * 그 가정이 성립하지 않는다.
 * → 글자를 덧붙이는 대신 **주소 자체가 달라지게** 한다. 쿼리가 붙은 메시지는 여전히
 *   URL 단독이라 카드가 뜨고, 직전 답장과는 다른 문자열이라 `differentiate` 가 아예
 *   발동하지 않는다 — 표지가 카드에 영향을 주는지와 무관하게 안전하다.
 *
 * ★ 값이 **시각**인 이유: 사람이 봐도 뜻이 있다 — 방에 남은 주소를 보고 "몇 시에 뽑은
 *   그림인가"를 읽을 수 있다. 난수였다면 그 자리는 그냥 쓰레기다.
 * ★ **초까지 넣는다.** 분까지만 넣으면 1분 안에 두 번 친 경우가 그대로 같은 문자열이
 *   되는데, 하필 그게 이 명령에서 가장 흔한 반복이다(막 잡고 와서 다시 확인).
 * ★ 곁가지 이득이 **본업이 되었다**: 카카오는 주소별로 미리보기를 캐시하므로, 쿼리가
 *   다르면 착지 화면을 새로 긁는다.
 *   ⚠️ 2026-10-07 에 밝혀진 것 — **그것만으로는 그림이 갱신되지 않았다.** 발주 보고:
 *      *"이미지 캐싱때문에 갱신이 안되는듯함"*. 크롤러가 페이지를 새로 긁어도 그 페이지가
 *      내려주던 `og:image` 는 쿼리 없는 **고정 주소**(`.../card.png`)였고, 카톡과 브라우저는
 *      **그림을 그 주소로** 캐시한다. 즉 페이지는 매번 새것, 그림은 매번 옛것이었다.
 *      → 그래서 착지 화면이 이제 `t` 를 **읽어서 `og:image` 주소로 흘려보낸다**
 *      (`app/s/[token]/page.tsx`). 캐시를 가르는 값은 **두 주소에 다 있어야** 한다.
 *
 * ⚠️ **자격증명은 토큰에만 있다.** `t` 는 서명 대상이 아니고 만료와도 무관하다. 착지
 *    화면이 `t` 를 읽기는 하지만 **캐시를 가르는 데만** 쓴다 — 누가 볼 수 있는지, 무엇이
 *    담기는지는 전부 `params.token` 이 혼자 정하고, `card.png` 는 `t` 를 아예 보지 않는다.
 *    그래서 사용자가 `t` 를 고쳐도 바뀌는 것은 **그림 주소의 글자뿐**이고, 그 글자마저
 *    `sanitizeShareBust` 가 형식을 본다. 만료를 쿼리로 내보내지 않는 이유는 이 파일
 *    머리말과 같다 — 쿼리는 사용자가 고칠 수 있고, 고칠 수 있는 만료는 만료가 아니다.
 */
export function buildShareUrl(
  origin: string,
  userId: string,
  scope: ShareScope,
  now: Date = new Date(),
): string {
  const token = signShareToken(userId, scope, now);
  return `${origin}/s/${token}?${SHARE_BUST_PARAM}=${formatShareBust(now)}`;
}

/** 데이터 없는 박수 카드의 착지 화면. 정적 세그먼트라 `/s/[token]` 보다 먼저 잡힌다. */
export const PUBLIC_CLAP_PATH = "/s/clap";

/**
 * `!숙제 <닉네임>` 이 **그 캐릭터의 남은 보스 0** 일 때 보내는 한 줄 — `/s/clap?t=HHmmss`.
 *
 * ★ 토큰이 없다. 아무의 데이터도 싣지 않는 그림이라 자물쇠가 지킬 것이 없다(머리말 끝 문단).
 * ★ `t` 는 `buildShareUrl` 과 같은 이유로 붙인다 — 같은 답장이 두 번 나가면 도배 방지가 글자를
 *   바꾸고, 주소가 매번 다르면 그 일이 아예 일어나지 않는다(그 함수 머리말).
 * ⚠️ **문구를 쿼리로 넘기지 않는다.** 주소에 글자를 실을 수 있게 되면 누구나 우리 도메인으로
 *    아무 말이나 적힌 카드를 만든다. 문구는 `clap-card-view.ts` 의 상수 하나다.
 */
export function buildClapUrl(origin: string, now: Date = new Date()): string {
  return `${origin}${PUBLIC_CLAP_PATH}?${SHARE_BUST_PARAM}=${formatShareBust(now)}`;
}

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * `t` — **만드는 자리와 검사하는 자리를 한 파일에 둔다**
 * ═════════════════════════════════════════════════════════════════════════════
 * 붙이는 쪽(`buildShareUrl`)과 받아서 그림 주소로 옮기는 쪽
 * (`app/s/[token]/page.tsx` → `og:image`)이 갈렸으므로, **형식을 아는 곳을 한
 * 군데로 모은다.** 한쪽에서 초를 떼면 다른 쪽 검사가 조용히 전부 탈락시키고,
 * 그러면 캐시 깨기가 멈춘 줄도 모르게 멈춘다.
 */

/** 쿼리 이름. 주소를 조립하는 두 자리가 같은 상수를 본다. */
export const SHARE_BUST_PARAM = "t";

/** `t` 의 형식 — KST `HHmmss`, 숫자 6자. 생산과 검사가 같은 정규식을 본다. */
const SHARE_BUST_PATTERN = /^[0-9]{6}$/u;

/** 지금 시각을 `t` 로. 생산자는 이 함수 하나다. */
export function formatShareBust(now: Date): string {
  return formatKst(now, "HHmmss");
}

/**
 * 들어온 `t` 를 **그림 주소에 이어 붙여도 안전한 값으로** 정리한다.
 *
 * ⚠️ **`t` 는 사용자가 고칠 수 있는 입력이다.** 자격증명에는 전혀 쓰이지 않지만
 *    (자물쇠는 언제나 토큰 하나다), 호출부가 이 값을 `og:image` 주소에 그대로
 *    이어 붙인다. 그래서 아는 모양이 아니면 **통과시키지 않고 우리 값으로
 *    갈아 끼운다.** 인코딩해서 실어 보내는 쪽을 고르지 않은 이유: `t` 는 **사람이
 *    읽어서 뜻을 알 수 있어야 하는 시각**이다(`buildShareUrl` 머리말). `%2F..%2F`
 *    가 박힌 채 살아남는 주소는 살린 것이 아니라 쓰레기를 충실히 보존한 것이고,
 *    카톡에 뜨는 카드 주소에 그런 글자가 박힐 이유가 없다.
 *
 * ★ 기본값이 **지금 시각**인 이유: `t` 가 없을 때(사람이 쿼리를 지우고 열었거나,
 *   `?t=` 이 없던 옛 링크이거나, 크롤러가 쿼리를 떼고 열었거나) **아무것도 붙이지
 *   않는 것은 답이 아니다** — 쿼리 없는 고정 주소가 바로 이번에 고치는 버그다.
 *   난수를 넣으면 주소가 사람에게 아무 뜻이 없어지고, 토큰을 다시 쓰면 고정값이라
 *   버그 그대로다. 생산자와 같은 `HHmmss` 를 넣으면 뜻도 같고(몇 시에 뽑은 그림인가)
 *   요청마다 달라진다 — 착지 화면이 `force-dynamic` 이라 그게 실제로 성립한다.
 *
 * ⚠️ `searchParams` 는 같은 이름이 두 번 오면(`?t=1&t=2`) 배열을 준다. 배열은 형식을
 *    따질 값이 아니므로 기본값으로 보낸다.
 */
export function sanitizeShareBust(
  raw: string | readonly string[] | undefined,
  now: Date = new Date(),
): string {
  if (typeof raw === "string" && SHARE_BUST_PATTERN.test(raw)) return raw;
  return formatShareBust(now);
}

/**
 * 토큰을 푼다. **위조든 만료든 `null` 하나로 접는다.**
 *
 * ★ 둘을 구분해 알려 주면 공격자가 "서명은 맞는데 만료됐다"를 신호로 쓸 수 있고, 무엇보다
 *   호출부가 둘을 다른 화면으로 가르고 싶어진다. 사용자가 할 일은 어느 쪽이든 같다 —
 *   **`!숙제`(`!일정`) 를 다시 친다.** 그래서 라우트는 둘 다 404 로 접는다.
 * ★ 길이부터 본다. 틀린 길이는 HMAC 을 계산할 가치도 없다.
 * ★ 모르는 scope 바이트도 `null` 이다 — 서명은 맞지만 이 배포가 모르는 값이면(되돌린 배포
 *   위에서 새 링크를 연 경우) 엉뚱한 화면으로 떨어뜨리는 대신 닫는다.
 */
export function verifyShareToken(
  token: string,
  now: Date = new Date(),
): ShareClaim | null {
  if (token.length !== SHARE_TOKEN_LENGTH) return null;
  if (token[0] !== TOKEN_VERSION) return null;

  // base64url 밖의 글자가 섞이면 Buffer 가 조용히 버린다 → 길이로 걸러진다.
  const raw = Buffer.from(token.slice(1), "base64url");
  if (raw.length !== TOKEN_BYTES) return null;

  const body = raw.subarray(0, BODY_BYTES);
  const presented = raw.subarray(BODY_BYTES);
  const expected = macOf(body);
  // 길이가 같음이 보장된 자리에서만 상수시간 비교를 쓴다.
  if (!timingSafeEqual(presented, expected)) return null;

  const expiresAt = new Date(body.readUInt32BE(UID_BYTES) * 1000);
  if (expiresAt.getTime() <= now.getTime()) return null;

  const target = decodeScope(body.readUInt8(UID_BYTES + EXP_BYTES), expiresAt);
  if (target === null) return null;

  const userId = bytesToUuid(body.subarray(0, UID_BYTES));
  return target.kind === "homework"
    ? { kind: "homework", scope: target.scope, userId, expiresAt }
    : { kind: "schedule", range: target.range, userId, expiresAt };
}
