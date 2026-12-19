/**
 * Match-end MVP banner (Defusal, the 6 s match-end phase): winning team, MVP (most kills,
 * plants break ties) and the best K/D. Names come from players, so they are escaped.
 */
import { SIDE_NAME } from './defusalRules';
import type { RoundState } from './protocol';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class MvpBanner {
  private readonly el = document.getElementById('mvpBanner');
  private key = '';

  /** Per frame: shown only while the match is over and the server sent a summary. */
  update(r: RoundState | null): void {
    if (!this.el) return;
    const m = r?.phase === 'matchEnd' && r.matchWinner ? r.mvp : undefined;
    const key = m && r ? `${r.matchWinner}|${m.mvp}|${m.kills}|${m.plants}|${m.best}|${m.k}|${m.d}` : '';
    if (key === this.key) return;
    this.key = key;
    if (!m || !r?.matchWinner) { this.el.style.display = 'none'; return; }
    const plants = m.plants ? ` · ${m.plants} plant${m.plants > 1 ? 's' : ''}` : '';
    this.el.innerHTML = `<h2>${SIDE_NAME[r.matchWinner]} WIN THE MATCH ${r.score.T} – ${r.score.CT}</h2>`
      + `<div class="mvp">★ MVP <b>${esc(m.mvp)}</b> · ${m.kills} kill${m.kills === 1 ? '' : 's'}${plants}</div>`
      + `<div>TOP K/D <b>${esc(m.best)}</b> · ${m.k} / ${m.d} (${(m.k / Math.max(1, m.d)).toFixed(2)})</div>`;
    this.el.style.display = 'block';
  }

  hide(): void { this.update(null); }
}
