import type { BroadcastState } from '../shared/types';

/** These objects travel field by field, so one changing number never resends their large neighbours. */
const SPLIT = new Set(['production', 'production.program', 'production.program.telemetry', 'combatReview']);
/** Finished-match history: large, and replaced rather than edited, except for a few archive details. */
const HISTORY = new Set(['gameResults', 'recordings', 'production.audit', 'production.previousProgram']);
/** Samples of the running match. They return by themselves after a restart, so they may be saved less often. */
const SAMPLED = new Set(['revision', 'connections', 'players', 'stats', 'events', 'economy', 'economyFeed', 'gameTime', 'gameClock', 'observerTelemetry', 'neutralObjectives', 'combatReview', 'fightSegment', 'powerPlay', 'ocrMatch', 'gamePatch', 'gameCaptureSize', 'nativeHudStatus', 'production.persistence', 'production.alerts', 'production.program.telemetry']);

const sampled = (path: string[]) => path.some((_, i) => SAMPLED.has(path.slice(0, i + 1).join('.')));

type Part = { path: string[]; text: string | undefined; rev: number; ref?: unknown; length?: number; last?: unknown; at: number; cost: number };
type Fields = Record<string, unknown>;
const plain = (value: unknown): value is Fields => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Keeps the serialized text of every state field. A full state is assembled from those texts, and each page
 * receives only the fields that changed since the last message it was sent.
 */
export class StateStream {
  private parts = new Map<string, Part>();
  private open = new Map<string, number>();
  private revision = 0;
  private patches = new Map<number, string>();
  constructor(private state: () => BroadcastState, private now: () => number = () => performance.now()) {}
  get rev() { return this.revision; }
  /** History was taken as unchanged without reading it; collect once more shortly. */
  unread = false;

  /** `exact` also reads history that was edited in place; otherwise such an edit is noticed within a second. */
  collect(exact = false): void {
    this.unread = false;
    const before = this.revision, seen = new Set<string>(), rev = before + 1;
    const visit = (value: Fields, path: string[]) => {
      for (const key of Object.keys(value)) {
        const at = [...path, key], id = at.join('.'), child = value[key];
        if (SPLIT.has(id) && plain(child)) {
          seen.add(id);
          if (!this.open.has(id)) { this.open.set(id, rev); this.revision = rev; this.parts.delete(id); }
          visit(child, at);
        } else {
          seen.add(id);
          if (this.open.delete(id)) this.revision = rev;
          if (this.write(id, at, child, rev, exact)) this.revision = rev;
        }
      }
    };
    visit(this.state() as unknown as Fields, []);
    for (const id of [...this.open.keys()]) if (!seen.has(id)) {
      this.open.delete(id); this.revision = rev;
      this.parts.set(id, { path: id.split('.'), text: undefined, rev, at: 0, cost: 0 });
    }
    for (const [id, part] of this.parts) if (!seen.has(id) && part.text !== undefined) { Object.assign(part, { text: undefined, rev, ref: undefined, last: undefined }); this.revision = rev; }
    if (this.revision !== before) this.patches.clear();
  }

  private write(id: string, path: string[], value: unknown, rev: number, exact: boolean): boolean {
    const part = this.parts.get(id), history = HISTORY.has(id), started = this.now();
    const length = Array.isArray(value) ? value.length : undefined, last = Array.isArray(value) ? value.at(-1) : undefined;
    if (history && !exact && part && part.ref === value && part.length === length && part.last === last && started - part.at < Math.max(1000, part.cost * 100)) { this.unread = true; return false; }
    // The OBS password stays in this process: it reaches neither a page nor the saved file.
    const text = JSON.stringify(id === 'settings' && plain(value) ? { ...value, obsPassword: undefined } : value);
    const kept = { at: started, cost: this.now() - started, ...(history ? { ref: value, length, last } : {}) };
    if (part && part.text === text) { Object.assign(part, kept); return false; }
    this.parts.set(id, { path, text, rev, ...kept });
    return true;
  }

  /** The whole public state. `replace` swaps single fields for prepared text, or leaves them out with `undefined`. */
  full(replace: Record<string, string | undefined> = {}): string {
    const build = (value: Fields, path: string): string => {
      const fields: string[] = [];
      for (const key of new Set([...Object.keys(value), ...Object.keys(replace).filter(id => id.startsWith(path) && !id.slice(path.length).includes('.')).map(id => id.slice(path.length))])) {
        const id = path + key;
        const text = Object.hasOwn(replace, id) ? replace[id] : this.open.has(id) ? build(value[key] as Fields, `${id}.`) : this.parts.get(id)?.text;
        if (text !== undefined) fields.push(`${JSON.stringify(key)}:${text}`);
      }
      return `{${fields.join(',')}}`;
    };
    return build(this.state() as unknown as Fields, '');
  }
  fullMessage(): string { return `{"type":"full","rev":${this.revision},"state":${this.full()}}`; }

  /** Everything that changed after `since`, or undefined when that page is already current. */
  patchMessage(since: number): string | undefined {
    if (since >= this.revision) return undefined;
    const known = this.patches.get(since); if (known) return known;
    const ops: string[] = [], whole: string[] = [];
    // A page cannot patch inside an object it does not have yet, so a new container is sent complete.
    for (const [id, rev] of this.open) if (rev > since || whole.some(parent => id.startsWith(`${parent}.`))) {
      whole.push(id); ops.push(`[${JSON.stringify(id.split('.'))},{}]`);
    }
    for (const [id, part] of this.parts) {
      const complete = whole.some(parent => id.startsWith(`${parent}.`));
      if (part.rev <= since && !complete) continue;
      if (part.text === undefined && (complete || this.detached(part.path))) continue;
      ops.push(part.text === undefined ? `[${JSON.stringify(part.path)}]` : `[${JSON.stringify(part.path)},${part.text}]`);
    }
    const message = `{"type":"patch","rev":${this.revision},"ops":[${ops.join(',')}]}`;
    this.patches.set(since, message);
    return message;
  }
  /** Whether the object that held this field is gone or was replaced as a whole. */
  private detached(path: string[]) { return path.length > 1 && !this.open.has(path.slice(0, -1).join('.')); }

  /** What changed after `since`: nothing worth saving, only samples of the running match, or something a person decided. */
  changedSince(since: number): 'nothing' | 'samples' | 'decisions' {
    let found: 'nothing' | 'samples' = 'nothing';
    for (const [id, part] of this.parts) if (part.rev > since) {
      if (!sampled(part.path)) return 'decisions';
      if (!['revision', 'connections', 'gameCaptureSize', 'production.persistence'].includes(id)) found = 'samples';
    }
    for (const [id, rev] of this.open) if (rev > since) { if (!sampled(id.split('.'))) return 'decisions'; found = 'samples'; }
    return found;
  }
}
