import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPatch, diff } from '../shared/remote-patch';
import { createFixture } from './test-support/fixture';
import { captureProgram, programState } from '../shared/production';
import { directorState, remoteConsole, summary } from './remote-view';
import { RemoteStream, type Viewer } from './remote-stream';
import type { StoredLink } from './remote-access';
import type { ToRemote } from '../shared/remote';

test('random JSON round trips, null, missing fields, structural sharing and hostile paths', () => {
  let seed = 1218;
  function rand(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 2 ** 32);
  }
  function value(depth: number): unknown {
    if (!depth || !rand(3)) return [null,undefined,true,false,rand(40),'x'+rand(20)][rand(6)];
    if (rand(2)) return Array.from({length:rand(5)},()=>value(depth-1));
    return Object.fromEntries(Array.from({length:rand(6)},()=>['k'+rand(5),value(depth-1)]));
  }
  for (let i=0; i<1500; i++) {
    const a = value(4), b = value(4), before = JSON.stringify(a);
    const result = applyPatch(a, diff(a,b));
    assert.equal(JSON.stringify(a),before);
    assert.deepEqual(diff(result,b),[]);
    const [x,y] = JSON.parse(JSON.stringify([a,b]));
    assert.deepEqual(applyPatch(x,JSON.parse(JSON.stringify(diff(x,y)))),y);
  }
  const old = { x: [{ n: 1 },{ n: 2 }], other: { a: 1 } };
  const next = applyPatch(old, [[['x',0,'n'],3]]);
  assert.equal(next.x[1], old.x[1]); assert.equal(next.other, old.other);
  assert.notEqual(next.x, old.x); assert.equal(old.x[0].n,1);
  assert.deepEqual(diff({a:undefined},{}),[]);
  assert.deepEqual(diff({a:1},{a:null}),[[['a'],null]]);
  for (const key of ['__proto__','prototype','constructor']) {
    assert.throws(()=>applyPatch({},[[[key,'unsafe'],true]]));
    assert.throws(()=>diff({},JSON.parse('{"'+key+'":1}')));
  }
});

test('whitelist every nested level, remove secrets, paths, source settings, raw receipts and unknown future fields', () => {
  const source = createFixture();
  source.teams[0].players[0].account = 'SECRET-account';
  source.teams[0].logo = '/uploads/logo.png';
  source.overlay.sponsorLogo = '/api/resources/asset?url=https%3A%2F%2Fexample.org';
  source.overlay.playerFeeds = {
    blue: { cameraDeviceId:'SECRET-camera', mode:'camera', imageUrl:'',label:'A' },
    red: { cameraDeviceId:'SECRET-camera', mode:'image', imageUrl:'/api/style-packs/a/b/assets/c', label:'B' },
  };
  Object.assign(source.settings, { lockfilePath:'SECRET-user', gamePath:'SECRET-path', obsUrl:'SECRET-obs', obsPassword:'SECRET-pass' });
  for (const c of Object.values(source.connections)) c.detail = 'SECRET-obs';
  Object.assign(source, {
    customScenes:[{id:'custom:a',name:'场景',background:'#000000',sources:[{window:'SECRET-title',inputName:'SECRET-source',url:'SECRET-link'}]}],
    assets:[{name:'SECRET-file'}], tournaments:[{id:'event',config:{name:'T'},undo:{data:'SECRET-undo'},history:[{reason:'SECRET'}]}],
    recordings:[{id:'rec',ocrMatch:{raw:'SECRET-raw'}}],
    gameResults:[{id:'result',key:'k',snapshot:{players:source.players,ocrMatch:{raw:'SECRET'}},archive:{sources:{details:{file:'SECRET-archive'}}}}],
    economyFeed:{raw:{red:'SECRET-ocr'},detail:'SECRET-local'}, replayReview:{session:'SECRET-session'},
  });
  Object.assign(source.production!, {
    clips:[{id:'clip',title:'clip-title',file:'SECRET-file'}], videos:[{file:'SECRET-video'}],
    audit:[{actor:'SECRET-name'}],control:{name:'席位',owner:'SECRET-token'},checks:{data:{fingerprint:'SECRET-id'}},
    application:{detail:'SECRET-stack',status:'failed'}, alerts:[{text:'SECRET-alert'}],
  });
  source.production!.program = captureProgram(source);
  source.match.title = 'pending';
  source.production!.program.match.title = 'on-air';
  source.match.subtitle = 'C:\\Users\\SECRET-user\\game';
  function stamp(node: unknown) {
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') (node as Record<string, unknown>)[k] = v + '_tag_' + k;
      else stamp(v);
    }
    if (!Array.isArray(node)) Object.assign(node,{ unknownFuture:'SECRET-future', credentials:{password:'SECRET-pass'} });
  }
  stamp(source);
  const state = directorState(source), live = summary(source,{streaming:true,recording:false});
  const consoleView = remoteConsole({disk:{directory:'SECRET'},audio:[{name:'mic',label:'A',db:3,device:'SECRET'}], playback:{id:'clip',file:'SECRET'}});
  assert.doesNotMatch(JSON.stringify({state,live,consoleView}),/SECRET|unknownFuture|cameraDeviceId|credentials/);
  assert.equal(state.match.title,'pending_tag_title');
  assert.equal(live.title,'on-air_tag_title');
  assert.equal(programState(state).match.title,live.title);
  assert.ok(state.teams[0].logo?.startsWith('/uploads/'));
  assert.ok(state.overlay.sponsorLogo?.startsWith('/api/resources/asset'));
  assert.ok(state.overlay.playerFeeds?.red.imageUrl.startsWith('/api/style-packs/'));
  assert.deepEqual(Object.keys(state.customScenes![0]),['id','name']);
  assert.deepEqual(Object.keys(state.connections.obs),['status']);
  assert.deepEqual(Object.keys(state.production!.control!),['name']);
  assert.ok(!('videos' in state.production!) && !('audit' in state.production!));
  assert.ok(state.production!.clips[0].title);
});

test('shared frames, cadence, console gating, slow consumer recovery and full-state threshold', async () => {
  const state = createFixture(); state.connections.obs.status = 'connected';
  let polls = 0, reads = 0;
  const stream = new RemoteStream({
    getState:()=>{reads++;return state;}, outputs:async()=>({streaming:true,recording:false}),
    productionStatus:async()=>{polls++;if(polls===2)throw Error();return { audio:[],bufferActive:true,playback:null };},
  });
  const make = (kind:string, caps:string[]) => {
    const sent: ToRemote[] = [];
    const viewer: Viewer = { link:{kind, capabilities:caps} as StoredLink, queued:0, sendText:text=>sent.push(JSON.parse(text)) };
    return {viewer,sent};
  };
  stream.dirty(); stream.flush([],0); assert.equal(reads,0);
  const a = make('director',['mix']), b = make('director',['mix']), c = make('commentator',['take']), d = make('director',['preview']);
  const viewers = [a.viewer,b.viewer,c.viewer,d.viewer];
  stream.flush(viewers,0); await new Promise(r => setImmediate(r));
  assert.deepEqual(a.sent,b.sent); assert.equal(polls,1);
  const small = c.sent[0]; assert.ok(small.type==='state' && !small.view.state && !small.view.console);
  for (let i=1; i<=5; i++) {
    state.gameTime++; state.production!.program!.telemetry.gameTime++; stream.dirty();
    stream.flush(viewers,i*50);
  }
  assert.equal(a.sent.length,2); assert.equal(c.sent.length,1);
  const delta = a.sent[1], first = a.sent[0];
  assert.ok(delta.type==='patch' && first.type==='state' && delta.base===first.rev);
  const updated = applyPatch(first.view,delta.ops);
  assert.equal(updated.state!.gameTime,state.gameTime);
  assert.ok(updated.console); assert.ok(!JSON.stringify(d.sent).includes('"console"'));
  b.viewer.queued=262145;
  state.revision++; stream.dirty(); stream.flush(viewers,500);
  assert.equal(b.sent.length,2); assert.equal(c.sent.length,2);
  b.viewer.queued=0; stream.flush(viewers,550);
  assert.equal(b.sent.at(-1)!.type,'state');
  state.overlay.tickerText='文'.repeat(40000); stream.dirty(); stream.flush(viewers,1000);
  assert.equal(a.sent.at(-1)!.type,'state'); assert.equal(polls,2);
  await new Promise(r=>setImmediate(r));
  stream.flush(viewers,1250);
  assert.match(JSON.stringify(a.sent.at(-1)),/console/);
  stream.flush([d.viewer,c.viewer],2000); assert.equal(polls,2);
  state.connections.obs.status='disconnected'; stream.flush(viewers,3000); assert.equal(polls,2);
});

test('projected draft statistics and observed objectives work without raw OCR data', async () => {
  const { draftStatistics } = await import('../shared/draft-statistics');
  const { objectiveCount } = await import('../shared/objective-counts');
  const { ocrMatchKey } = await import('../shared/hud-ocr');
  const source = createFixture();
  source.overlay.draftStatistics = {source:'all'};
  source.stats.blue.objectivesSource = undefined;
  source.ocrMatch = {
    key:ocrMatchKey(source),players:{},economy:[],
    objectives:{blue:{towers:{value:6,sampledAt:'now',gameTime:10,raw:'SECRET'}},red:{}},
  };
  const projected = directorState(source);
  assert.deepEqual(draftStatistics(projected),draftStatistics(source));
  assert.equal(objectiveCount(projected,'blue','towers'),6);
  assert.doesNotMatch(JSON.stringify(projected),/SECRET/);
});

test('director projection keeps BP undo and supplies missing lists for the shared desks',()=>{
  const state=createFixture(), p=state.production!;
  p.draftUndo=[{...state.draft,action:'人工 BP'}];
  Object.assign(p.draftUndo[0],{extra:'private'});
  Reflect.deleteProperty(p.draftUndo[0],'redBans');
  Reflect.deleteProperty(state.draft,'bluePicks');
  Reflect.deleteProperty(state,'events');
  Reflect.deleteProperty(state,'economy');
  for (const key of ['assignments','marks','rundown','clips','invalidAttempts','objectives'] as const) Reflect.deleteProperty(p,key);
  delete state.draftHistory;delete state.tournaments;delete state.customScenes;
  const view=directorState(state), shown=view.production!;
  assert.equal(shown.draftUndo[0].action,'人工 BP');
  for (const list of [shown.draftUndo[0].redBans,view.draft.bluePicks,view.events,view.economy,remoteConsole({})?.audio]) assert.deepEqual(list,[]);
  assert.ok(!('extra' in shown.draftUndo[0]));
  for(const list of [shown.assignments,shown.marks,shown.rundown,shown.clips,shown.invalidAttempts,shown.objectives,view.draftHistory,view.tournaments,view.customScenes]) assert.deepEqual(list,[]);
  Reflect.deleteProperty(p,'draftUndo');
  assert.deepEqual(directorState(state).production!.draftUndo,[]);
  assert.ok(!Object.hasOwn(p,'draftUndo'));
});
