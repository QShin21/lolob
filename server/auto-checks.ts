import type { BroadcastState } from '../shared/types';
import type { CheckId } from '../shared/production-types';
import { checkFingerprint, dataHealth, ensureProduction } from '../shared/production';
import { automation } from '../shared/automation';

export const AUTO_CHECK_ACTOR = '系统自动核对';
const AUTO_CHECKS = ['identity', 'game', 'data', 'disk'] as const satisfies readonly CheckId[];
const diskReserve = 20 * 1024 ** 3;

/** Only facts the service measures itself. Sound, programme and platform are never inferred. */
export function checkEvidence(s: BroadcastState, freeBytes?: number, now = Date.now()): Partial<Record<CheckId, string>> {
  const evidence: Partial<Record<CheckId, string>> = {};
  const registered = s.players.map(p => p.registeredPlayerId);
  if (s.players.length === 10 && registered.every(Boolean) && new Set(registered).size === 10) evidence.identity = '十个游戏账号与双方名单一致';
  const live = s.connections.live, age = now - Date.parse(live.updatedAt ?? '');
  if (s.gameCaptureSize && live.status === 'connected' && age <= 10000 && s.connections.obs.status === 'connected') evidence.game = `已采集游戏窗口 ${s.gameCaptureSize.width}×${s.gameCaptureSize.height}，数据来自本机客户端`;
  if (s.players.length === 10 && !s.awaitingNextGame && dataHealth(s, now).stats === 10) evidence.data = '十名选手的实时数据完整';
  if (freeBytes !== undefined && freeBytes >= diskReserve) evidence.disk = `录制磁盘可用 ${Math.floor(freeBytes / 1024 ** 3)} GB`;
  return evidence;
}
/** Human confirmations always stand. A machine check lapses once its evidence has been gone for a while. */
export class AutoChecks {
  private seen = new Map<CheckId, number>();
  apply(s: BroadcastState, freeBytes?: number, now = Date.now()): boolean {
    const p = ensureProduction(s), enabled = automation(s).checks, evidence = enabled ? checkEvidence(s, freeBytes, now) : {};
    let changed = false;
    for (const id of AUTO_CHECKS) {
      const current = p.checks[id], fingerprint = checkFingerprint(s, id), automatic = current?.actor === AUTO_CHECK_ACTOR, note = evidence[id];
      if (note) {
        this.seen.set(id, now);
        if (current?.fingerprint === fingerprint) continue;
        p.checks[id] = { fingerprint, actor: AUTO_CHECK_ACTOR, at: new Date(now).toISOString(), note };
        changed = true;
      } else if (automatic && (!enabled || now - (this.seen.get(id) ?? 0) > 15000)) { delete p.checks[id]; changed = true; }
    }
    return changed;
  }
}
