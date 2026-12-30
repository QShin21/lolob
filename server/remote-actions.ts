import { validateDraftStatistics } from '../shared/draft-statistics';
import { createHash } from 'node:crypto';
import { remotePresets, type FromRemote, type RemoteCapability, type ToRemote } from '../shared/remote';
import type { StoredLink } from './remote-access';
import { record, ValidationError } from './state';

type Body = Record<string, unknown>;
type Request = Extract<FromRemote, {type:'action'|'control'}>;
type Result = Extract<ToRemote, {type:'result'}>;
export type RemotePrincipal = { authorize: () => string };
export interface ActionHost {
  enqueue: (execute: () => Promise<void>) => Promise<void>;
  runAction: (action: Body, principal: RemotePrincipal) => Promise<void>;
  runControl: (command: Body, actor: string) => Promise<void>;
}

const overlayKeys = 'preset scoreboard players objectives ticker goldDiff tickerText bottomTitle scheduleView interview postgamePage analysisMode draftLayout championTabs lFrame killFeed inhibitorTimers fullScoreboard playerFeedsEnabled countdownEnd accent scale';
const only = (body: Body, keys: string) => Object.keys(body).every(k => keys.split(' ').includes(k));
const actions: Record<string, [RemoteCapability, string, string]> = {
  'preview-scene': ['preview', '选择预监', 'scene'],
  'select-player': ['preview', '选择选手', 'playerId'],
  'set-player-feed-control': ['preview', '切换选手画面', 'mode activeIndex'],
  'set-draft': ['match', '修改 BP', 'patch'],
  take: ['take', '切换节目', 'scene'],
};
const production: typeof actions = {
  'draft-undo': ['match', '回退 BP', 'reason'],
  'draft-clear': ['match', '清空 BP', 'reason'],
  rules: ['match', '修改 BP 规则', 'rules reason'],
  settings: ['preview', '切换选手画面保持', 'feedHold'],
  'draft-mode': ['match', '切换 BP 模式', 'mode resolution'],
  assign: ['match', '分配阵容', 'assignments'],
  mark: ['replay', '添加标记', 'kind text'],
  rundown: ['replay', '修改播单', 'items'],
  immediate: ['take', '应急切换', 'action text'],
};
const controls: typeof actions = {
  'save-clip': ['replay', '保存片段', 'title'],
  'prepare-clip': ['replay', '预监片段', 'id'],
  'edit-clip': ['replay', '编辑片段', 'id inPoint outPoint audio'],
  'play-clip': ['take', '播放片段', 'id'],
  'return-live': ['take', '返回比赛', ''],
  emergency: ['take', '备用画面', 'reason'],
  audio: ['mix', '调节混音', 'name db muted'],
};

function rule(table: typeof actions, body: Body, key: string, caps: RemoteCapability[]) {
  const value = body[key];
  if (typeof value !== 'string' || !Object.hasOwn(table, value)) return;
  const [cap, text, keys] = table[value];
  if (caps.includes(cap) && only(body, key + ' ' + keys)) return text;
}

function validReason(reason: unknown) {
  return typeof reason === 'string' && reason.length <= 300 && !!reason.trim();
}

function validRules(command: Body) {
  const r = command.rules;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const rules = record(r);
  const { mode, scope, remakeHistory, exceptionGames } = rules;
  return only(rules, 'mode scope remakeHistory exceptionGames') &&
    (mode === 'standard' || mode === 'fearless' || mode === 'custom') &&
    (scope === 'all' || scope === 'team') &&
    (remakeHistory === 'discard' || remakeHistory === 'retain') &&
    Array.isArray(exceptionGames) && exceptionGames.length <= 99 &&
    exceptionGames.every(n => Number.isInteger(n) && n >= 1 && n <= 99) &&
    (command.reason === undefined && !exceptionGames.length || validReason(command.reason));
}

function validStatistics(value: unknown) {
  try {
    const { source, tournamentId } = record(value);
    if (typeof source !== 'string' || (tournamentId !== undefined && source !== 'tournament')) return false;
    validateDraftStatistics(value);
    return true;
  } catch { return false; }
}

export function allowed(request: Request, caps: RemoteCapability[]): string | undefined {
  if (request.type === 'control') return rule(controls, request.command, 'action', caps);
  const a = request.action;
  if (a.type === 'production') {
    if (!only(a, 'type command')) return;
    const c = record(a.command);
    if ((c.op === 'draft-undo' || c.op === 'draft-clear') && !validReason(c.reason)) return;
    if (c.op === 'rules' && !validRules(c)) return;
    if (c.op === 'settings' && typeof c.feedHold !== 'boolean') return;
    if (c.op === 'immediate' && !['live','analysis-off','feeds-off','ticker','undo'].some(v => c.action === v)) return;
    return rule(production, c, 'op', caps);
  }
  if (a.type === 'set-match' || a.type === 'set-overlay') {
    if (!only(a, 'type patch')) return;
    const p = record(a.patch);
    if (a.type === 'set-match') return caps.includes('match') && only(p, 'title subtitle blueScore redScore') ? '修改赛事资料' : undefined;
    if (caps.includes('match') && only(p, 'draftStatistics') && validStatistics(p.draftStatistics)) return '修改 BP 统计来源';
    if (caps.includes('preview') && only(p, overlayKeys)) return '修改预监包装';
    if (caps.includes('ticker') && only(p, 'ticker tickerText')) return '编辑字幕';
    return;
  }
  return rule(actions, a, 'type', caps);
}

// Validate nested shapes before enqueueing. The shared executor checks match-dependent constraints.
export function validateCommand(request: Request) {
  const invalid = () => { throw new Error('invalid'); };
  if (request.type === 'control') {
    const c = request.command;
    if (c.action === 'audio' && (typeof c.name !== 'string' || (c.db === undefined && c.muted === undefined) ||
      c.db !== undefined && (typeof c.db !== 'number' || c.db < -60 || c.db > 6) || c.muted !== undefined && typeof c.muted !== 'boolean')) invalid();
    if (['prepare-clip','play-clip','edit-clip'].includes(String(c.action)) && (typeof c.id !== 'string' || c.id.length > 100)) invalid();
    if (c.action === 'edit-clip' && (typeof c.inPoint !== 'number' || typeof c.outPoint !== 'number')) invalid();
    if (c.action === 'edit-clip' && c.audio !== 'original' && c.audio !== 'commentary') invalid();
    if (c.title !== undefined && (typeof c.title !== 'string' || c.title.length > 150)) invalid();
    if (c.reason !== undefined && (typeof c.reason !== 'string' || c.reason.length > 300)) invalid();
    return;
  }
  const a = request.action;
  if (a.type === 'set-draft' && !only(record(a.patch), 'bluePicks redPicks blueBans redBans bluePreselect redPreselect timer activeTeam action locked')) invalid();
  if (a.type === 'set-overlay') {
    const patch = record(a.patch);
    if (patch.interview !== undefined && !only(record(patch.interview), 'name team role topic dock')) invalid();
    if (patch.scheduleView !== undefined && !only(record(patch.scheduleView), 'page filter day tournamentId')) invalid();
  }
  if (a.type === 'production') {
    const c = record(a.command);
    if (c.op === 'immediate' && c.text !== undefined && (typeof c.text !== 'string' || c.text.length > 500)) invalid();
    if (c.op === 'draft-mode' && c.resolution !== undefined && c.resolution !== 'client' && c.resolution !== 'manual') invalid();
    if (c.op === 'assign' && (!Array.isArray(c.assignments) || c.assignments.some(v => !only(record(v), 'playerId championId role team locked') || typeof v.team !== 'string'))) invalid();
    if (c.op === 'rundown' && (!Array.isArray(c.items) || c.items.some(v => !only(record(v), 'id scene title seconds status') || typeof v.status !== 'string'))) invalid();
  }
}

export class Conflict extends Error {}
class Forbidden extends Error {}
export const genericFailure = '主控端操作失败，请联系主控端核对';
export function safeError(e: unknown) {
  return e instanceof ValidationError && !/[\\/]|:\d{2,5}\b/.test(e.message) ? e.message.slice(0, 300) : genericFailure;
}

export class RemoteActions {
  private times: number[] = [];
  private pending = 0;
  private requests = new Map<string, { digest: string; result: Promise<Result>; done: boolean }>();
  constructor(private host: ActionHost) {}

  submit(request: Request, current: () => StoredLink | undefined, log: (text: string, ok: boolean) => void, now = Date.now()): Promise<Result> {
    const response = (code?: Result['code'], error?: string): Result => ({ type: 'result', id: request.id, ok: !code, code, error });
    this.times = this.times.filter(t => t > now - 1000);
    if (this.times.length >= 10 || this.pending >= 20) {
      log('操作过于频繁', false);
      return Promise.resolve(response('busy'));
    }
    this.times.push(now);
    const link = current();
    const text = link && allowed(request, link.capabilities);
    if (!text) { log(allowed(request, remotePresets.director.capabilities) ?? '无权执行此操作', false); return Promise.resolve(response('forbidden')); }
    validateCommand(request);
    const digest = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const previous = this.requests.get(request.id);
    if (previous) {
      if (previous.digest === digest) return previous.result;
      log(text, false);
      return Promise.resolve(response('conflict'));
    }
    const authorize = () => {
      const latest = current();
      if (!latest || !allowed(request, latest.capabilities)) throw new Forbidden();
      return '远端 · ' + latest.name;
    };
    this.pending++;
    const result = this.host.enqueue(async () => {
      const actor = authorize();
      if (request.type === 'control') await this.host.runControl(request.command, actor);
      else await this.host.runAction({ ...request.action, expectedConfigVersion: request.version, requestId: request.id }, { authorize });
    }).then(() => response(), e => {
      if (e instanceof Conflict) return response('conflict');
      if (e instanceof Forbidden) return response('forbidden');
      return response('failed', safeError(e));
    }).then(value => {
      this.pending--;
      log(text, value.ok);
      entry.done = true;
      return value;
    });
    const entry = { digest, result, done: false };
    this.requests.set(request.id, entry);
    if (this.requests.size > 2000) for (const [key, item] of this.requests) if (item.done) { this.requests.delete(key); break; }
    return result;
  }
}
