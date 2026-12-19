/**
 * ESC-menu "Match Settings": preset (CS:GO / Valorant), recoil, spatial sounds,
 * auto-reload, gravity, the Defusal match length (first to 5 / 7 / 13) and the visual tier
 * (Minimal / Light / Heavy / Custom + per-feature flags, shown in force for every tier).
 * Offline the menu owns the rules; online only the host may change them (everyone else sees
 * them read-only) and the server echoes the result.
 */
import type { RoomSettings } from './presets';
import { flagsFor, type VisualFlags } from './visualTiers';
import type { HostKey } from './tuning';
import { TuningPanel } from './tuningUi';

export interface MatchSettingsHost {
  rules(): RoomSettings; // what is in force right now
  editable(): boolean;
  locked(): readonly HostKey[]; // online: settings the server admin keeps away from the host
  hint(): string;
  change(patch: Partial<RoomSettings>): void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export class MatchSettingsPanel {
  private readonly buttons = [
    ['msCsgo', { preset: 'csgo' }], ['msValo', { preset: 'valorant' }],
    ['msGravN', { gravity: 'normal' }], ['msGravL', { gravity: 'low' }],
    ['msFt5', { roundsToWin: 5 }], ['msFt7', { roundsToWin: 7 }], ['msFt13', { roundsToWin: 13 }],
    ['msVtMin', { visualTier: 'minimal' }], ['msVtLight', { visualTier: 'light' }], ['msVtHeavy', { visualTier: 'heavy' }],
    ['msVtCustom', { visualTier: 'custom' }],
    ['msSmS', { smokeRadius: 2.5 }], ['msSmM', { smokeRadius: 3.6 }], ['msSmL', { smokeRadius: 5 }],
  ] as const;
  private readonly flags = [
    ['msVfDetailed', 'detailedGuns'], ['msVfInspect', 'inspect'], ['msVfDecals', 'decals'], ['msVfShells', 'shells'], ['msVfFog', 'fog'],
  ] as const;
  private readonly checks = [['msRecoil', 'recoil'], ['msSounds', 'sounds'], ['msAuto', 'autoReload']] as const;
  private readonly tuning: TuningPanel;

  constructor(private readonly host: MatchSettingsHost) {
    this.tuning = new TuningPanel(host, $('matchSettings'), $('msVisHead'));
    for (const [id, patch] of this.buttons) $(id).addEventListener('click', () => this.host.editable() && this.host.change(patch));
    for (const [id, key] of this.checks) {
      const box = $<HTMLInputElement>(id);
      box.addEventListener('change', () => (this.host.editable() ? this.host.change({ [key]: box.checked }) : this.refresh()));
    }
    const smoke = $<HTMLInputElement>('msSmoke'); // diameter shown; radius stored (2.0 – 6.0 m)
    smoke.addEventListener('input', () => { $('msSmokeVal').textContent = `${(Number(smoke.value) * 2).toFixed(1)} m across`; });
    smoke.addEventListener('change', () => (this.host.editable() ? this.host.change({ smokeRadius: Number(smoke.value) }) : this.refresh()));
    for (const [id, key] of this.flags) { // ticking a flag switches to Custom, starting from the tier in force
      const box = $<HTMLInputElement>(id);
      box.addEventListener('change', () => {
        if (!this.host.editable()) return this.refresh();
        const r = this.host.rules();
        const visualFlags: VisualFlags = { ...flagsFor(r.visualTier, r.visualFlags), [key]: box.checked };
        this.host.change({ visualTier: 'custom', visualFlags });
      });
    }
  }

  refresh(): void {
    const r = this.host.rules(), locked = this.host.locked();
    const can = (k: string) => this.host.editable() && !locked.includes((k === 'visualTier' ? 'visuals' : k) as HostKey);
    for (const [id, patch] of this.buttons) {
      const b = $<HTMLButtonElement>(id);
      b.classList.toggle('active', Object.entries(patch).every(([k, v]) => r[k as keyof RoomSettings] === v));
      b.disabled = !can(Object.keys(patch)[0]);
    }
    for (const [id, key] of this.checks) {
      const box = $<HTMLInputElement>(id);
      box.checked = r[key];
      box.disabled = !can(key);
    }
    const on = can('visuals');
    const smoke = $<HTMLInputElement>('msSmoke');
    smoke.value = String(r.smokeRadius);
    smoke.disabled = !can('smokeRadius');
    $('msSmokeVal').textContent = `${(r.smokeRadius * 2).toFixed(1)} m across`;
    const vf = flagsFor(r.visualTier, r.visualFlags);
    for (const [id, key] of this.flags) {
      const box = $<HTMLInputElement>(id);
      box.checked = vf[key];
      box.disabled = !on;
    }
    $('msHint').textContent = this.host.hint();
    this.tuning.refresh();
  }
}
