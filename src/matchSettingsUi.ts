/**
 * ESC-menu "Match Settings": preset (CS:GO / Valorant), recoil, spatial sounds,
 * auto-reload, gravity and the Defusal match length (first to 5 / 7 / 13). Offline the menu owns the rules; online only the host
 * may change them (everyone else sees them read-only) and the server echoes the result.
 */
import type { RoomSettings } from './presets';

export interface MatchSettingsHost {
  rules(): RoomSettings; // what is in force right now
  editable(): boolean;
  hint(): string;
  change(patch: Partial<RoomSettings>): void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export class MatchSettingsPanel {
  private readonly buttons = [
    ['msCsgo', { preset: 'csgo' }], ['msValo', { preset: 'valorant' }],
    ['msGravN', { gravity: 'normal' }], ['msGravL', { gravity: 'low' }],
    ['msFt5', { roundsToWin: 5 }], ['msFt7', { roundsToWin: 7 }], ['msFt13', { roundsToWin: 13 }],
  ] as const;
  private readonly checks = [['msRecoil', 'recoil'], ['msSounds', 'sounds'], ['msAuto', 'autoReload']] as const;

  constructor(private readonly host: MatchSettingsHost) {
    for (const [id, patch] of this.buttons) $(id).addEventListener('click', () => this.host.editable() && this.host.change(patch));
    for (const [id, key] of this.checks) {
      const box = $<HTMLInputElement>(id);
      box.addEventListener('change', () => (this.host.editable() ? this.host.change({ [key]: box.checked }) : this.refresh()));
    }
  }

  refresh(): void {
    const r = this.host.rules(), on = this.host.editable();
    for (const [id, patch] of this.buttons) {
      const b = $<HTMLButtonElement>(id);
      b.classList.toggle('active', Object.entries(patch).every(([k, v]) => r[k as keyof RoomSettings] === v));
      b.disabled = !on;
    }
    for (const [id, key] of this.checks) {
      const box = $<HTMLInputElement>(id);
      box.checked = r[key];
      box.disabled = !on;
    }
    $('msHint').textContent = this.host.hint();
  }
}
