/**
 * Bomb Defusal on-screen cues (non-blocking, auto-fading; pure cue rules + a little DOM):
 *   round start   HALFTIME — SWITCHING SIDES (3.5 s, chime) · PISTOL ROUND · MATCH POINT — T / CT ·
 *                 LAST ROUND OF HALF
 *   bomb          BOMB PLANTED AT SITE A / B · BOMB DEFUSED · TARGET BOMBED (top-centre)
 *   side badge    your side, always shown; flashes YOU ARE NOW CT / T after the swap
 */
import type { RoundState } from './protocol';
import type { Side } from './defusalRules';
import type { Sfx } from './audio';

export interface Cue { title: string; sub: string; ms: number; kind: 'half' | 'pistol' | 'matchPoint' | 'lastOfHalf' }

/** The cue for a new round (null if `r` is not the start of a new round's freeze). */
export function roundCue(prev: RoundState | null, r: RoundState): Cue | null {
  if (r.phase !== 'freeze' || (prev && prev.phase === 'freeze' && prev.round === r.round)) return null;
  const score = `Score ${r.score.T} – ${r.score.CT}`;
  if (r.round === r.toWin) return { title: 'HALFTIME — SWITCHING SIDES', sub: `T ↔ CT · ${score} · Pistol Round ($800)`, ms: 3500, kind: 'half' };
  if (r.round === 1) return { title: 'PISTOL ROUND', sub: `Round 1 · $800 · First to ${r.toWin}`, ms: 3000, kind: 'pistol' };
  const mp = (['T', 'CT'] as const).filter((s) => r.score[s] === r.toWin - 1);
  if (mp.length) return { title: `MATCH POINT — ${mp.join(' / ')}`, sub: `Round ${r.round} · ${score}`, ms: 3000, kind: 'matchPoint' };
  if (r.round === r.toWin - 1) return { title: 'LAST ROUND OF HALF', sub: `Round ${r.round} · ${score} · sides swap next round`, ms: 3000, kind: 'lastOfHalf' };
  return null;
}

/** Top-centre bomb announcement for a C4 event. */
export function bombAnnounce(ev: string, site?: string | null): string | null {
  if (ev === 'planted') return site ? `BOMB PLANTED AT SITE ${site}` : 'BOMB PLANTED';
  if (ev === 'defused') return 'BOMB DEFUSED';
  if (ev === 'exploded') return 'TARGET BOMBED';
  return null;
}

const $ = (id: string) => document.getElementById(id);

export class RoundCues {
  private prev: RoundState | null = null;
  private side: Side | null = null;
  private readonly timers: ReturnType<typeof setTimeout>[] = [];

  constructor(private readonly sfx: Sfx) {}

  /** Every round state: maybe a round-start cue, and the side badge. */
  round(r: RoundState, side: Side): void {
    const cue = roundCue(this.prev, r);
    this.prev = r;
    if (cue) this.show(cue);
    this.setSide(side, r.phase !== 'warmup');
  }

  c4(ev: string, site?: string | null): void {
    const text = bombAnnounce(ev, site);
    if (!text) return;
    this.flash('announce', `<b>${text}</b>`, 3200);
  }

  private show(c: Cue): void {
    this.flash('cueBanner', `<div class="t">${c.title}</div><div class="s">${c.sub}</div>`, c.ms, c.kind);
    if (c.kind === 'half') [880, 660, 990].forEach((f, i) => this.later(() => this.sfx.beep(f, 0.16, 0.28), i * 190));
    else this.sfx.beep(c.kind === 'matchPoint' ? 1320 : 1040, 0.12, 0.22);
  }

  private setSide(side: Side, live: boolean): void {
    const el = $('sideBadge');
    if (!el) return;
    const swapped = this.side !== null && this.side !== side;
    this.side = side;
    el.className = side === 'T' ? 't' : 'ct';
    el.style.display = live ? 'block' : 'none';
    if (swapped) {
      el.textContent = `YOU ARE NOW ${side}`;
      el.classList.add('swap');
      this.later(() => { el.textContent = side; el.classList.remove('swap'); }, 3500);
    } else if (!el.classList.contains('swap')) el.textContent = side;
  }

  /** Show `html` in element `id`, fade it out after `ms`. */
  private flash(id: string, html: string, ms: number, kind = ''): void {
    const el = $(id);
    if (!el) return;
    el.innerHTML = html;
    el.dataset.kind = kind;
    el.classList.add('on');
    const stamp = String(performance.now());
    el.dataset.stamp = stamp;
    this.later(() => { if (el.dataset.stamp === stamp) el.classList.remove('on'); }, ms);
  }

  private later(f: () => void, ms: number): void {
    this.timers.push(setTimeout(f, ms));
    if (this.timers.length > 16) this.timers.shift();
  }

  dispose(): void {
    for (const t of this.timers) clearTimeout(t);
    for (const id of ['cueBanner', 'announce']) $(id)?.classList.remove('on');
    const b = $('sideBadge');
    if (b) b.style.display = 'none';
  }
}
