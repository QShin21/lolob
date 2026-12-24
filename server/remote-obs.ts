import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { OBSRequestTypes, OBSResponseTypes } from 'obs-websocket-js';
import type { ObsClient } from './obs-client';
import { writeDurableState } from './durable-state';
import { ValidationError } from './state';
import { emergencyScene } from './obs-emergency';

export const localAudio = ['RiftCast 桌面音频', 'RiftCast 解说麦克风', 'RiftCast 采访', 'RiftCast 音乐', 'RiftCast 回放片段'];
export const slotNames = [1,2,3,4].map(i => 'RiftCast 远端解说 ' + i);
const main = 'RiftCast 节目', filterName = 'RiftCast 节目延后';
export interface AirSlot { slot: number; owner: string; label: string; url: string }
export interface RemoteAudio { slots: AirSlot[]; delay: number }
interface Offset { delay: number; pending?: { target: number; delay: number } }
interface Journal { owners: Record<string, string>; offsets: Record<string, Offset>; delay: number }
export function slotTracks(slot: number) {
  return { '1': true, '2': false, '3': false, '4': slot === 1, '5': slot === 2, '6': slot === 3 };
}

export class RemoteObs {
  private journal: Journal = { owners: {}, offsets: {}, delay: 0 };
  private file: string;
  private desired: RemoteAudio = { slots: [], delay: 0 };
  private synced = false;
  private serial = Promise.resolve();
  private active = false;
  private applied = new Map<string, number>();
  private loaded = false;
  constructor(private obs: ObsClient, dir: string, private connected: () => boolean,
    private requireDelayWindow?: () => Promise<void>) {
    this.file = path.join(dir, 'remote-obs.json');
    obs.on('ConnectionClosed', () => { this.synced = false; });
    obs.on('Identified', () => { this.synced = false; });
    obs.on('InputCreated', event => {
      if (this.desired.delay && localAudio.includes(event.inputName) && this.connected()) void this.refresh().catch(() => {});
    });
  }
  private async call<T extends keyof OBSRequestTypes>(op: T, args?: OBSRequestTypes[T]): Promise<OBSResponseTypes[T]> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([this.obs.call(op, args), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('OBS 请求超时')), 8000);
      })]);
    } finally { clearTimeout(timer); }
  }
  get slots() { return this.desired.slots; }
  names() { return this.slots.map(s => slotNames[s.slot - 1]); }
  offset(name: string) { return this.applied.get(name) ?? 0; }
  private save() { return writeDurableState(this.file, this.journal); }
  private async load() {
    if (this.loaded) return;
    try { this.journal = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('节目延后记录读取失败'); }
    this.loaded = true;
  }
  async outputs() {
    const [stream, record] = await Promise.all([this.call('GetStreamStatus'), this.call('GetRecordStatus')]);
    if (typeof stream.outputActive !== 'boolean' || typeof record.outputActive !== 'boolean') throw new ValidationError('无法确认 OBS 输出状态');
    return { streaming: stream.outputActive || !!stream.outputReconnecting, recording: record.outputActive };
  }
  configure(config: RemoteAudio, checkDelay = false) {
    const run = this.serial.catch(() => {}).then(async () => {
      const previous = this.desired;
      if (checkDelay && this.connected() && config.delay !== previous.delay) {
        if (this.requireDelayWindow) await this.requireDelayWindow();
        else {
          const output = await this.outputs();
          if (output.streaming || output.recording) throw new ValidationError('请在停播时调整节目延后');
        }
      }
      this.desired = config;
      this.active = true;
      if (!this.connected()) return;
      try { await this.sync(previous); }
      catch (e) {
        this.synced = false;
        if (checkDelay) {
          this.desired = previous;
          await this.sync(config).catch(() => {});
        }
        throw e;
      }
    });
    this.serial = run;
    return run;
  }
  refresh() {
    if (!this.active) return Promise.resolve();
    const run = this.serial.catch(() => {}).then(async () => {
      if (!this.connected()) return;
      try { await this.sync(this.desired); }
      catch (e) { this.synced = false; throw e; }
    });
    this.serial = run;
    return run;
  }
  private async sync(previous: RemoteAudio) {
    await this.load();
    const { inputs } = await this.call('GetInputList');
    const { slots, delay } = this.desired;
    const existing = (name: string) => inputs.find(i => i.inputName === name);
    // A missing scene or a stale item in another slot must not block silencing a released source.
    const released = slotNames.filter((name, index) =>
      existing(name)?.inputKind === 'browser_source' && !slots.some(s => s.slot === index + 1) &&
      (!this.synced || previous.slots.some(s => s.slot === index + 1)));
    const resets = await Promise.allSettled(released.map(inputName => this.call('SetInputSettings', {
      inputName, inputSettings: { url: 'about:blank' }, overlay: true,
    })));
    if (resets.some(r => r.status === 'rejected')) throw new Error('远端声音来源清理失败');
    const syncDelay = delay || previous.delay || this.journal.delay || Object.keys(this.journal.offsets).length;
    if (!slots.length && !syncDelay) { this.synced = true; return; }
    const list = await this.call('GetSceneList');
    const scenes = list.scenes.map(s => String(s.sceneName));
    const programme = scenes.filter(s => s === main || s.startsWith('RiftCast 自定义 program '));
    const targets = new Set([...programme, emergencyScene, 'RiftCast 回放', list.currentProgramSceneName].filter(s => scenes.includes(s)));
    const base = scenes.includes(main) ? main : list.currentProgramSceneName;
    for (const slot of slots) {
      const inputName = slotNames[slot.slot - 1], input = existing(inputName);
      if (input && input.inputKind !== 'browser_source') throw new Error('远端声音来源名称被占用');
      const last = previous.slots.find(s => s.slot === slot.slot);
      const inputSettings = { url: slot.url, width: 16, height: 16, reroute_audio: true, shutdown: false, restart_when_active: false };
      const changed = this.journal.owners[inputName] && this.journal.owners[inputName] !== slot.owner;
      if (!input) await this.call('CreateInput', { sceneName: base, inputName, inputKind: 'browser_source', inputSettings, sceneItemEnabled: true });
      else if (!this.synced || last?.url !== slot.url || changed) await this.call('SetInputSettings', { inputName, inputSettings, overlay: true });
      if (!input || changed) {
        await this.call('SetInputVolume', { inputName, inputVolumeDb: 0 });
        await this.call('SetInputMute', { inputName, inputMuted: false });
      }
      if (!input || !this.synced || !last) await this.call('SetInputAudioTracks', { inputName, inputAudioTracks: slotTracks(slot.slot) });
      if (this.journal.owners[inputName] !== slot.owner) {
        this.journal.owners[inputName] = slot.owner;
        await this.save();
      }
      for (const sceneName of targets) {
        if (!input && sceneName === base) continue;
        const { sceneItems } = await this.call('GetSceneItemList', { sceneName });
        const item = sceneItems.find(item => item.sourceName === inputName);
        if (!item) await this.call('CreateSceneItem', { sceneName, sourceName: inputName, sceneItemEnabled: true });
        else if (item.sceneItemEnabled === false) await this.call('SetSceneItemEnabled', { sceneName, sceneItemId: Number(item.sceneItemId), sceneItemEnabled: true });
      }
    }
    if (syncDelay) {
      if (delay && this.journal.delay !== delay) { this.journal.delay = delay; await this.save(); }
      if (!this.synced || previous.delay !== delay) {
        for (const name of scenes.filter(s => s === main || s.startsWith('RiftCast 自定义 '))) await this.filter(name);
      }
      for (const inputName of localAudio) {
        const input = existing(inputName);
        if (input) await this.adjust(inputName, String(input.inputUuid || inputName));
      }
      if (!delay && this.journal.delay) { this.journal.delay = 0; await this.save(); }
    }
    this.synced = true;
  }
  async filter(sourceName: string, newScene = false) {
    const delay = this.desired.delay;
    if (newScene && !delay) return;
    const target = { sourceName, filterName };
    const found = !newScene && (await this.call('GetSourceFilterList', { sourceName })).filters.find(f => f.filterName === filterName);
    if (found && delay && (found.filterSettings as { delay_ms?: number } | undefined)?.delay_ms === delay) return;
    if (found && !delay) await this.call('RemoveSourceFilter', target);
    else if (found) await this.call('SetSourceFilterSettings', { ...target, filterSettings: { delay_ms: delay }, overlay: true });
    else if (delay) await this.call('CreateSourceFilter', { ...target, filterKind: 'gpu_delay', filterSettings: { delay_ms: delay } });
  }
  private async adjust(inputName: string, id: string) {
    const offset = this.journal.offsets[id] ?? { delay: 0 };
    const current = (await this.call('GetInputAudioSyncOffset', { inputName })).inputAudioSyncOffset;
    // A crash between the OBS write and the durable acknowledgement must not add the same delay twice.
    if (offset.pending?.target === current) offset.delay = offset.pending.delay;
    const delay = this.desired.delay;
    if (offset.delay !== delay) {
      const target = current - offset.delay + delay;
      this.journal.offsets[id] = { delay: offset.delay, pending: { target, delay } };
      await this.save();
      await this.call('SetInputAudioSyncOffset', { inputName, inputAudioSyncOffset: target });
    } else if (!offset.pending) { this.applied.set(inputName, delay); return; }
    this.applied.set(inputName, delay);
    if (delay) this.journal.offsets[id] = { delay };
    else delete this.journal.offsets[id];
    await this.save();
  }
}
