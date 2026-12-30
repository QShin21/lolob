import test from 'node:test';
import assert from 'node:assert/strict';
import type { BroadcastAction } from '../shared/types';
import type { ProductionCommand } from '../shared/production-types';
import { remoteCapabilities, type RemoteCapability, type FromRemote } from '../shared/remote';
import { allowed, Conflict, genericFailure, RemoteActions, type ActionHost } from './remote-actions';
import type { StoredLink } from './remote-access';
import { ValidationError } from './state';

const action = (type: string, extra = {}) => ({ type: 'action' as const, id: 'a', version: 2, action: { type, ...extra } });
const control = (action: string, extra = {}) => ({ type: 'control' as const, id: 'c', command: { action, ...extra } });
const all = Object.keys(remoteCapabilities) as RemoteCapability[];
function check(request: Extract<FromRemote, { type: 'action'|'control' }>, ...required: RemoteCapability[]) {
  for (const caps of [all, [], ...all.map(c => [c])]) {
    assert.equal(!!allowed(request, caps), caps.some(c => required.includes(c)), JSON.stringify({ request, caps }));
  }
}
test('permission matrix covers every action, production op and OBS control', () => {
  const actions: Record<BroadcastAction['type'], RemoteCapability | null> = {
    'create-tournament': null, 'set-tournament-result': null, 'clear-tournament-result': null, 'archive-tournament': null,
    'update-tournament': null, 'arrange-tournament': null, 'adjust-tournament': null, 'reschedule-tournament-match': null,
    'retry-game-archive': null, 'set-style-pack': null, 'save-custom-scene': null, 'delete-custom-scene': null,
    production: null, 'correct-result': null, 'set-mode': null, 'set-phase': null, 'preview-scene': 'preview', take: 'take',
    'set-overlay': 'preview', 'set-match': 'match', 'set-settings': null, 'set-teams': null, 'set-schedule': null,
    'set-draft': 'match', 'select-player': 'preview', 'set-player-feed-control': 'preview', 'save-recording': null,
    'finalize-game': null, 'next-game': null, 'load-match': null, 'quick-match': null, 'adopt-roster': null,
  };
  const ops: Record<ProductionCommand['op'], RemoteCapability | null> = {
    check: null, rules: null, 'draft-mode': 'match', 'draft-undo': null, 'draft-clear': null, assign: 'match', pause: null,
    resume: null, remake: null, 'accept-final': null, mark: 'replay', objective: null, 'objective-rules': null, settings: null,
    'ack-alert': null, immediate: 'take', 'confirm-picture': null, rundown: 'replay',
  };
  for (const [type, cap] of Object.entries(actions)) {
    const extra = type === 'production' ? {command:{ op:'unknown' }} : type === 'set-overlay' ? {patch:{scoreboard:true}} : type === 'set-match' ? {patch:{title:'A'}} : {};
    check(action(type, extra), ...cap ? [cap] : []);
  }
  for (const [op, cap] of Object.entries(ops)) check(action('production', {command:{op,...op === 'immediate' ? {action:'live'} : {}}}), ...cap ? [cap] : []);
  for (const name of ['live','analysis-off','feeds-off','ticker','undo']) check(action('production',{command:{op:'immediate',action:name}}),'take');
  for (const name of ['play-clip','return-live','emergency']) check(control(name), 'take');
  for (const name of ['save-clip','edit-clip','prepare-clip']) check(control(name), 'replay');
  check(control('audio',{name:'mic',db:0,muted:false}), 'mix');
  for (const name of ['tracks','start-buffer','stop-buffer','start-record','stop-record','start-stream','stop-stream','stream-key','obs-settings','connect','update','file','remote','toString','constructor','unknown']) {
    check(control(name)); check(action(name));
  }
});
test('field restrictions apply even with every capability', () => {
  for (const key of 'preset scoreboard players objectives goldDiff bottomTitle scheduleView interview postgamePage analysisMode draftLayout championTabs lFrame killFeed inhibitorTimers fullScoreboard playerFeedsEnabled countdownEnd accent scale'.split(' ')) check(action('set-overlay',{patch:{[key]:1}}),'preview');
  for (const key of ['ticker','tickerText']) check(action('set-overlay',{patch:{[key]:1}}),'ticker','preview');
  for (const key of ['title','subtitle','blueScore','redScore']) check(action('set-match',{patch:{[key]:1}}),'match');
  for (const key of ['monitor','syncOffset','device']) check(control('audio',{name:'a',muted:true,[key]:1}));
  for (const key of ['playerFeeds','playerFeedPairs','sponsorLogo','stylePack','announcer','nativeHud','unknown']) check(action('set-overlay',{patch:{ticker:true,[key]:1}}));
  for (const key of ['game','seriesId','blueTeamId','format']) check(action('set-match',{patch:{[key]:1}}));
  check(action('production',{command:{op:'immediate',action:'settings'}}));
  check(control('audio',{name:'a',muted:true, action:['audio']}));
});

test('queue reauthorizes, deduplicates IDs, passes version and actor, sanitizes errors', async () => {
  let calls = 0;
  const link = { name:'甲',capabilities:['preview'] } as StoredLink;
  const host: ActionHost = {
    enqueue: work => Promise.resolve().then(work),
    runAction: async (a, p) => {
      assert.equal(a.expectedConfigVersion, 2); assert.equal(p.authorize(), '远端 · 甲');
      calls++;
      if (a.scene === 'version') throw new Conflict();
      if (a.scene === 'error') throw new Error('C:\\Users\\private');
      if (a.scene === 'invalid') throw new ValidationError('选手不存在');
      if (a.scene === 'path') throw new ValidationError('/home/private');
    },
    runControl: async () => { throw new Error(); },
  };
  const queue = new RemoteActions(host);
  const submit = (id: string, scene = id) => queue.submit({...action('preview-scene',{scene}),id}, () => link, () => {});
  const pending = submit('a'); link.capabilities = [];
  assert.equal((await pending).code,'forbidden'); assert.equal(calls,0);
  link.capabilities = ['preview'];
  const results = await Promise.all([submit('b'),submit('b')]);
  assert.ok(results.every(v => v.ok)); assert.equal(calls,1);
  assert.equal((await submit('b','c')).code,'conflict');
  assert.equal((await submit('version')).code,'conflict');
  assert.equal((await submit('error')).error,genericFailure);
  assert.equal((await submit('path')).error,genericFailure);
  assert.equal((await submit('invalid')).error,'选手不存在');
});
test('burst and outstanding caps cover action and control together', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const queue = new RemoteActions({ enqueue: f => gate.then(f), runAction: async()=>{}, runControl: async()=>{} });
  const send = (i:number, now:number) => queue.submit({...i%2 ? control('return-live') : action('take'), id:String(i)},()=>({capabilities:all} as StoredLink),()=>{},now);
  const pending = Array.from({length:10},(_,i)=>send(i,0));
  assert.equal((await send(11,999)).code,'busy');
  pending.push(...Array.from({length:10},(_,i)=>send(i+12,1000)));
  assert.equal((await send(23,2000)).code,'busy');
  release(); assert.ok((await Promise.all(pending)).every(v=>v.ok));
});

test('remote BP and player-feed controls require the exact component payload and capability', () => {
  const production = (command: Record<string,unknown>) => action('production',{command});
  for (const op of ['draft-undo','draft-clear']) {
    check(production({op,reason:'裁判确认'}),'match');
    for (const reason of [1,' ','x'.repeat(301)]) check(production({op,reason}));
    check(production({op,reason:'valid',settings:{}}));
  }
  const rules={mode:'fearless',scope:'team',remakeHistory:'retain',exceptionGames:[1,99]};
  const change=(patch:object,reason:unknown='裁判确认')=>production({op:'rules',rules:{...rules,...patch},reason});
  check(change({}),'match');
  check(production({op:'rules',rules:{mode:'standard',scope:'all',remakeHistory:'discard',exceptionGames:[]}}),'match');
  for (const patch of [{mode:['fearless']},{mode:'other'},{scope:'secret'},{remakeHistory:'other'},{nested:{}},
    ...[[0],[100],[1.1],['1'],Array(100).fill(1),{}].map(exceptionGames=>({exceptionGames}))]) check(change(patch));
  for (const reason of [null,[],false,'','a'.repeat(301)]) check(change({},reason));
  check(production({op:'rules',rules}));
  const stats=(draftStatistics:unknown)=>action('set-overlay',{patch:{draftStatistics}});
  for (const source of ['off','all','current']) check(stats({source}),'match');
  check(stats({source:'tournament',tournamentId:'id'}),'match');
  for (const value of [{source:'tournament'},{source:'tournament',tournamentId:'x'.repeat(151)},{source:['off']},{source:'all',extra:true}]) check(stats(value));
  check(action('set-overlay',{patch:{draftStatistics:{source:'all'},sponsor:'unsafe'}}));
  for(const feedHold of [true,false]) check(production({op:'settings',feedHold}),'preview');
  for(const extra of [{feedHold:'yes'},{layout:'dual'},{dynamicPreview:true},{autoSides:true},{hotkeys:{}},{unknown:1}]) {
    check(production({op:'settings',feedHold:false,...extra}));
  }
});
