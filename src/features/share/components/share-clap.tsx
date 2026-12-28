import Image from "next/image";
import Link from "next/link";

import { PAGE_SHELL_CLASS } from "@/components/layout";
import type { ClapCardView } from "@/features/share/server/clap-card-view";

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * 박수 카드의 **착지 화면** — 카톡에서 그림을 눌러 들어온 사람이 보는 곳
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 발주 지시(2026-12-28): *"!숙제 그냥 다 끝냈다고 하지말고 박수 사진 보내주는거 어떰 ㅋㅋ"*.
 * 그림(`clap-card-image.tsx`)과 **같은 모형**(`ClapCardView`)을 읽어 같은 말을 한다 — 박수 ·
 * 큰 글자 · 요약 한 줄. 네 갈래(주간 · 월간 · 일정 · 공개)가 이 한 컴포넌트를 쓴다.
 *
 * ★ **서버 컴포넌트다.** 상태도 이벤트도 없다. 쓰기도 쿼리 캐시도 없으므로 §2.4 Rule 1 에
 *   걸리지 않는다(`app/s/[token]/page.tsx` 머리말과 같은 근거).
 * ★ 세 상태(§0.3) — 이 화면 자체가 "남은 것 0" 이라는 **빈 상태의 한 모양**이다. 로딩은 서버
 *   렌더라 없고, 조회 실패는 부르는 쪽이 다룬다(숙제 목록 실패는 오류 경계, 수익 조회 실패는
 *   요약 줄 없이 박수만 — 숫자를 지어내지 않는다).
 * ⚠️ **넥슨 출처 표기를 지우지 말 것.** 박수 그림은 표기를 싣지 않으므로(발주자 2026-12-28 *"출처는
 *    필요없어 어차피 내 웹에서 보는건데"*) §1.1 의 의무가 이 화면의 바닥 한 줄에 걸려 있다.
 *    데이터가 없는 공개 카드(`/s/clap`)에도 같은 줄을 둔다 — 화면마다 있고 없고가 갈리면 다음
 *    사람이 "이 줄은 지워도 되는 것"으로 읽는다.
 * ★ 박수 그림은 `public/emoji/clap.png`(Noto Emoji, Apache-2.0 — `public/emoji/LICENSE-noto-emoji.txt`).
 *   보스 아이콘처럼 `unoptimized` 로 원본 PNG 를 그대로 내린다(`boss-icon.tsx` 의 2026-12 결정).
 */

export interface ShareClapProps {
  readonly view: ClapCardView;
  /** `이 링크는 … 에 만료됩니다.` — 토큰이 없는 공개 카드는 만료가 없어 `null`. */
  readonly expiryNote: string | null;
  /** 바닥 링크 글자. 일정은 `← 웹 일정표 열기`, 숙제는 `← M_Schedule 열기`(목록 화면과 같은 글자). */
  readonly linkLabel: string;
}

/** 화면의 박수 크기. 큰 글자(`text-display`, 최대 52px)의 세 배쯤 — 그림의 비율을 따른다. */
const EMOJI_SIZE = 160;

export function ShareClap({ view, expiryNote, linkLabel }: ShareClapProps) {
  return (
    <main className={PAGE_SHELL_CLASS}>
      <header className="flex flex-col gap-1">
        <p className="text-overline uppercase text-primary">공유 링크</p>
      </header>

      <section className="flex flex-col items-center gap-4 rounded-lg border border-border bg-surface px-5 py-10 text-center">
        <Image
          src="/emoji/clap.png"
          alt="박수"
          width={EMOJI_SIZE}
          height={EMOJI_SIZE}
          unoptimized
        />
        <h1 className="font-headline text-display text-primary">{view.title}</h1>
        {view.summary === null ? null : (
          <p className="font-headline text-headline text-ink-label tabular-nums">
            {view.summary}
          </p>
        )}
      </section>

      <footer className="flex flex-col gap-2 border-t border-border pt-6">
        {expiryNote === null ? null : (
          <p className="text-body-sm text-ink-muted">{expiryNote}</p>
        )}
        {/* ⚠️ 머리말 — 박수 그림에는 이 표기가 없다. 지우지 말 것. */}
        <p className="text-body-sm text-ink-muted">Data based on NEXON Open API</p>
        <Link
          href="/"
          className="text-body-sm text-primary underline-offset-2 hover:underline"
        >
          {linkLabel}
        </Link>
      </footer>
    </main>
  );
}
