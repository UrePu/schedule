/**
 * ═════════════════════════════════════════════════════════════════════════════
 * `!vs` 뽑기 — 후보 가르기 · 정리 · 고르기 (순수 함수)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-12-02): *"루미 vs 듀블 vs 메르 처럼 그냥 심심할때 쓰는 vs ㄱㄱ 그냥 셋중 한개 보여주기"*.
 *
 * 이 파일은 **텍스트 → 후보 → 하나**만 안다. 어떤 입력이 뽑기인지(기존 명령이 먼저인지)는 봇 디스패처가
 * 정한다(`features/bot/server/commands.ts` `parseIncoming`). 무작위는 인자로 받는다 — 시험에서 결과를
 * 고정할 수 있어야 하고, 이 파일이 `node:crypto` 를 끌고 들어오면 순수 함수가 아니게 된다.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 가르는 규칙 — **`vs` 가 보이면 거기서 자른다. 그것뿐이다**
 * ─────────────────────────────────────────────────────────────────────────────
 * 발주 지시(2026-12-02): *"복잡하게 하지말고 그냥 vs기준으로 앞 뒤 해서 그냥 짜르면안됨?"*.
 *   · 구분자 = 어디든 나오는 `vs`, 대소문자만 무시한다(`VS_SEPARATOR`). 양옆 글자 · 띄어쓰기 · 뒤 `.` 는 보지 않는다.
 *       `루미 vs 듀블 vs 메르` · `루미vs듀블VS메르` · `1vs2vs3` → 셋.
 *   · `vs` 가 없으면 공백으로 가른다 — `!vs 루미 듀블 메르` 처럼 이름 뒤에 후보만 적은 경우다.
 *   · 그 뒤: 조각마다 공백을 한 칸으로 접고 앞뒤를 자르고, 빈 조각은 버리고, 앞 20개만 쓴다. 둘 미만이면 사용법이다.
 *   ⚠️ 대가(소유자 수용): 단어 안의 `vs` 도 자른다 — `devs 모임` → `[de, 모임]` · `obvs 맞음` → `[ob, 맞음]`.
 *      후보 안에 든 `vs` 도 자른다 — `1vs1 vs 2vs2` → `[1, 1, 2, 2]`. `!vs루미 듀블 메르` 는 맨 앞 `vs` 에서
 *      잘려 후보가 하나라 사용법이다. 런너가 `!` 없는 줄도 넘기므로(`scripts/OpenchatbotR.js`) 이런 일반 대화에도 답한다.
 *
 * 같은 후보가 여러 번 적혔으면 **그대로 둔다** — 적은 만큼 가중된다(`루미 vs 루미 vs 메르` 는 2:1).
 */

/** 이만큼까지만 후보로 쓴다. 넘으면 앞에서부터 이만큼. */
export const VS_MAX_CANDIDATES = 20;

/**
 * 고른 후보를 답장에 실을 때의 최대 길이(코드 포인트). 넘으면 잘라 `…` 를 붙인다.
 *
 * ★ UTF-16 길이가 아니라 **코드 포인트**로 센다 — 이모지 후보를 반쪽 서로게이트에서 자르면 깨진 글자가
 *   방에 찍힌다.
 */
export const VS_MAX_CHOICE_LENGTH = 40;

/**
 * 구분자 — `vs` 의 대소문자 네 가지.
 *
 * ★ **플래그를 쓰지 않는다**(`i` · `u` 없음). 대소문자 접기는 엔진마다 다를 수 있다(`iu` 는 U+017F 를 `s` 로 친다).
 *   런너(`scripts/OpenchatbotR.js`, Rhino)가 이 글자 집합을 그대로 들고 `!` 없는 줄을 넘길지 정하므로, 글자로 적어야
 *   같은 줄에서 서버와 런너가 같은 수를 센다. 여기를 바꾸면 런너 `VS_SEPARATOR` 도 바꾼다.
 * ★ `g` 를 붙이지 않는다. `test()` 가 `lastIndex` 를 들고 다니게 되면 같은 입력이 번갈아 참 · 거짓이 된다.
 *   `split()` 은 `g` 없이도 모든 자리에서 가른다.
 */
const VS_SEPARATOR = /[vV][sS]/;

/** `0 ≤ 결과 < n` 인 정수를 균등하게 돌려주는 함수. 봇은 `node:crypto` `randomInt(0, n)` 을 넘긴다. */
export type RandomIndex = (n: number) => number;

export type VsPick =
  | {
      readonly kind: "pick";
      /** 답장에 실을 후보 — 이미 `VS_MAX_CHOICE_LENGTH` 로 잘려 있다. */
      readonly choice: string;
      /** 뽑기에 쓴 후보 수(20 상한 적용 후). */
      readonly candidateCount: number;
    }
  | { readonly kind: "usage" };

/** 공백 덩어리를 한 칸으로 접고 앞뒤를 자른다. */
function collapseSpaces(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** `text` 어디든 `vs`(대소문자 무시)가 있는가. `루미vs듀블` · `1vs2` · `devs` 모두 참. */
export function hasVsSeparator(text: string): boolean {
  return VS_SEPARATOR.test(text);
}

/**
 * 후보 목록. 빈 후보를 버리고 앞 `VS_MAX_CANDIDATES` 개만 남긴 뒤다 — 2개 미만일 수 있다.
 *
 * 공백은 한 칸으로 접힌다(`하드  루시드` → `하드 루시드`). 봇 파서가 이미 접어서 들어오지만, 이 함수만
 * 따로 불러도 같은 결과가 나와야 한다.
 *
 * ⚠️ `scripts/OpenchatbotR.js` `vsCandidateCount` 가 이 함수의 **후보 수**를 손으로 옮겨 들고 있다(런너가 `!` 없는
 *    줄을 넘길지 정한다). 여기 규칙을 바꾸면 그쪽도 같이 바꿔야 한다.
 */
export function splitVsCandidates(text: string): string[] {
  const pieces = hasVsSeparator(text) ? text.split(VS_SEPARATOR) : text.split(/\s+/u);
  return pieces
    .map(collapseSpaces)
    .filter((candidate) => candidate !== "")
    .slice(0, VS_MAX_CANDIDATES);
}

/** 답장용으로 자른다. 넘치면 `VS_MAX_CHOICE_LENGTH` 코드 포인트 + `…`. */
export function clipVsChoice(choice: string): string {
  const codePoints = Array.from(choice);
  if (codePoints.length <= VS_MAX_CHOICE_LENGTH) return choice;
  return `${codePoints.slice(0, VS_MAX_CHOICE_LENGTH).join("").trimEnd()}…`;
}

/**
 * `text` 의 후보 중 하나를 고른다. 후보가 둘 미만이면 `usage`.
 *
 * ⚠️ `randomIndex` 가 범위 밖 값을 주면 던진다. 조용히 0 으로 접으면 첫 후보만 나오는 치우침이
 *    아무 신호 없이 숨는다.
 */
export function pickVs(text: string, randomIndex: RandomIndex): VsPick {
  const candidates = splitVsCandidates(text);
  if (candidates.length < 2) return { kind: "usage" };

  const index = randomIndex(candidates.length);
  const chosen = Number.isInteger(index) ? candidates[index] : undefined;
  if (chosen === undefined) {
    throw new RangeError(
      `randomIndex(${String(candidates.length)}) 가 범위 밖 값을 줬다: ${String(index)}`,
    );
  }
  return { kind: "pick", choice: clipVsChoice(chosen), candidateCount: candidates.length };
}
