import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RemoteObs, localAudio, slotNames } from './remote-obs';
import { ObsCustomScenes } from './obs-custom-scenes';
import { ObsProduction } from './obs-production';
import { programAudioNames } from './companion-audio';
import type { ObsClient } from './obs-client';
import { emergencyScene, engineScene, ObsEngine } from './obs-engine';
import { createFixture } from './test-support/fixture';
import { productionKey, programState } from '../shared/production';

const custom='RiftCast 自定义 program old', replay='RiftCast 回放';
class FakeObs extends EventEmitter {
  inputs = new Map<string,any>(localAudio.map(name=>[name,{inputKind:'audio'}]));
  scenes = new Map([engineScene,emergencyScene,custom,replay,'external'].map(name=>[name,new Set<string>()]));
  muted = new Map<string,boolean>();
  db = new Map<string,number>();
  offsets = new Map<string,number>([[localAudio[0],-40]]);
  filters = new Map<string,number>();
  tracks = new Map<string,Record<string,boolean>>();
  parameters = new Map<string,string>();
  programme = 'external';
  recording = false;
  streaming = false;
  camera = false;
  companion = false;
  calls:string[]=[];
  asClient(){return this as unknown as ObsClient;}
  async call(op:string, p:any={}):Promise<any>{
    this.calls.push(op);
    const n=p.inputName, scene=this.scenes.get(p.sceneName);
    switch(op){
      case 'GetInputList':return {inputs:[...this.inputs].map(([inputName,data])=>({inputName,inputKind:data.inputKind,inputUuid:'uuid-'+inputName}))};
      case 'GetSceneList':return {scenes:[...this.scenes.keys()].map(sceneName=>({sceneName})),currentProgramSceneName:this.programme};
      case 'CreateScene':this.scenes.set(p.sceneName,new Set());break;
      case 'GetSceneItemList':return {sceneItems:[...scene!].map((sourceName,sceneItemId)=>({sourceName,sceneItemId}))};
      case 'CreateSceneItem':assert.ok(!scene!.has(p.sourceName));scene!.add(p.sourceName);return {sceneItemId:scene!.size};
      case 'CreateInput':assert.ok(!this.inputs.has(n));this.inputs.set(n,{...p.inputSettings,inputKind:p.inputKind});scene!.add(n);return {sceneItemId:scene!.size};
      case 'SetInputSettings':Object.assign(this.inputs.get(n),p.inputSettings);break;
      case 'SetInputAudioTracks':this.tracks.set(n,p.inputAudioTracks);break;
      case 'SetProfileParameter':this.parameters.set(p.parameterName,p.parameterValue);break;
      case 'SetInputMute':this.muted.set(n,p.inputMuted);break;
      case 'GetInputMute':return {inputMuted:this.muted.get(n)??false};
      case 'SetInputVolume':this.db.set(n,p.inputVolumeDb);break;
      case 'GetInputVolume':return {inputVolumeDb:this.db.get(n)??0};
      case 'GetInputAudioMonitorType':return {monitorType:'NONE'};
      case 'SetInputAudioSyncOffset':this.offsets.set(n,p.inputAudioSyncOffset);break;
      case 'GetInputAudioSyncOffset':return {inputAudioSyncOffset:this.offsets.get(n)??0};
      case 'GetSourceFilterList':return {filters:this.filters.has(p.sourceName)?[{filterName:'RiftCast 节目延后'}]:[]};
      case 'CreateSourceFilter':assert.equal(p.filterKind,'gpu_delay');assert.ok(!this.filters.has(p.sourceName));
      case 'SetSourceFilterSettings':assert.equal(p.filterName,'RiftCast 节目延后');this.filters.set(p.sourceName,p.filterSettings.delay_ms);break;
      case 'RemoveSourceFilter':this.filters.delete(p.sourceName);break;
      case 'GetCurrentProgramScene':return {sceneName:this.programme};
      case 'SetCurrentProgramScene':this.programme=p.sceneName;break;
      case 'GetVideoSettings':return {baseWidth:1920,baseHeight:1080};
      case 'GetMediaInputStatus':return {mediaDuration:9000,mediaCursor:0};
      case 'GetRecordStatus':return {outputActive:this.recording};
      case 'GetStreamStatus':return {outputActive:this.streaming,outputReconnecting:false};
      case 'GetVirtualCamStatus':return {outputActive:this.camera};
      case 'GetRecordDirectory':return {};
      case 'GetReplayBufferStatus':return {outputActive:false};
      case 'TriggerMediaInputAction':case 'SetMediaInputCursor':case 'SetSceneItemTransform':break;
      default:throw Error(op);
    }
  }
}
const slots=slotNames.map((label,i)=>({label:'解说'+i,slot:i+1,owner:'user'+i,url:'http://127.0.0.1:3888/remote-slot.html?slot='+(i+1)+'#token'}));
async function setup(t:test.TestContext){
  const dir=await mkdtemp(path.join(tmpdir(),'remote-obs-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const obs=new FakeObs(), state=createFixture();
  let connected=true;
  const remote=new RemoteObs(obs.asClient(),dir,()=>connected);
  const production=new ObsProduction(obs.asClient(),()=>state,fn=>fn(state),()=>false,remote);
  return {dir,obs,state,remote,production,connect:(v:boolean)=>{connected=v;}};
}
test('idle and disconnected OBS, on-air insertion, mixer, channel reuse, track masks and shutdown',async t=>{
  const {obs,remote,production,connect}=await setup(t);
  await remote.refresh();assert.equal(obs.calls.length,0);
  connect(false);await remote.configure({slots,delay:0});assert.equal(obs.calls.length,0);
  connect(true);await remote.refresh();
  for(const [i,n] of slotNames.entries()){
    for(const scene of obs.scenes.values())assert.ok(scene.has(n));
    assert.deepEqual(obs.inputs.get(n),{inputKind:'browser_source',url:slots[i].url,width:16,height:16,reroute_audio:true,shutdown:false,restart_when_active:false});
    assert.equal(obs.db.get(n),0);assert.equal(obs.muted.get(n),false);
    assert.ok(programAudioNames.includes(n));
  }
  const n=slotNames[0];
  await production.control({action:'audio',name:n,db:-8,muted:true});
  const bus=(await production.status()).audio.find(b=>b.name===n)!;
  assert.equal(bus.slot,1);assert.equal(bus.label,slots[0].label);assert.ok('db' in bus);assert.equal(bus.db,-8);
  obs.emit('ConnectionClosed');obs.inputs.get(n).url='old';
  await remote.refresh();assert.equal(obs.inputs.get(n).url,slots[0].url);assert.equal(obs.db.get(n),-8);assert.equal(obs.muted.get(n),true);
  await production.control({action:'tracks'});assert.equal(obs.parameters.get('RecTracks'),'63');
  for(const [i,name] of slotNames.entries()){
    const tracks=obs.tracks.get(name)!;
    assert.deepEqual(Object.keys(tracks).filter(k=>tracks[k]),i<3?['1',String(i+4)]:['1']);
  }
  await remote.configure({slots:slots.slice(1),delay:0});assert.equal(obs.inputs.get(n).url,'about:blank');
  await assert.rejects(production.control({action:'audio',name:n,db:0}));
  await remote.configure({slots:[{...slots[0],owner:'other'}],delay:0});
  assert.equal(obs.db.get(n),0);assert.equal(obs.muted.get(n),false);
  await production.control({action:'tracks'});assert.equal(obs.parameters.get('RecTracks'),'15');
  await remote.configure({slots:[],delay:0});
  for(const name of slotNames)assert.equal(obs.inputs.get(name).url,'about:blank');
  assert.equal(obs.programme,'external');
});

test('program delay preserves manual mix across updates and restart, no changes during output',async t=>{
  const {dir,obs,state,remote,production}=await setup(t);
  await remote.configure({slots,delay:200},true);
  assert.equal(obs.filters.get(engineScene),200); assert.equal(obs.filters.get(custom),200);
  assert.equal(obs.filters.has(replay),false);assert.equal(obs.offsets.get(localAudio[0]),160);
  assert.equal(obs.offsets.has(slotNames[0]),false);
  const customScenes=new ObsCustomScenes(obs.call.bind(obs),dir,remote);
  const created=await customScenes.prepare({id:'custom:1',name:'画面',background:'#000000',sources:[]},state,'program');
  assert.equal(obs.filters.get(created),200);
  for(const n of slotNames)assert.ok(obs.scenes.get(created)!.has(n));
  const edited=await production.control({action:'audio',name:localAudio[0],syncOffset:35});
  assert.ok('syncOffset' in edited.audio[0]);assert.equal(edited.audio[0].syncOffset,35);assert.equal(obs.offsets.get(localAudio[0]),235);
  const restarted=new RemoteObs(obs.asClient(),dir,()=>true);
  await restarted.configure({slots,delay:200});assert.equal(obs.offsets.get(localAudio[0]),235);
  await restarted.configure({slots,delay:350},true);assert.equal(obs.offsets.get(localAudio[0]),385);
  for(const key of ['recording','streaming'] as const){
    obs[key]=true;await assert.rejects(restarted.configure({slots,delay:0},true),/请在停播时调整节目延后/);
    assert.equal(obs.filters.get(engineScene),350);assert.equal(obs.offsets.get(localAudio[0]),385);obs[key]=false;
  }
  await restarted.configure({slots,delay:0},true);
  assert.equal(obs.filters.size,0);assert.equal(obs.offsets.get(localAudio[0]),35);
  assert.equal(obs.offsets.get(localAudio[1]),0);
});

test('new replay scene includes commentators and original audio mutes then restores the exact mix',async t=>{
  const {dir,obs,state,remote,production}=await setup(t);
  obs.scenes.delete(replay);
  await remote.configure({slots,delay:0});
  const file=path.join(dir,'clip.mkv');await writeFile(file,Buffer.alloc(1024));
  const clip={id:'clip',key:productionKey(programState(state)),title:'A',file,savedAt:'',gameTime:0,duration:9,inPoint:0,outPoint:8,status:'saved' as const,audio:'original' as const};
  state.production!.clips=[clip];
  obs.muted.set(slotNames[1],true);
  await production.control({action:'prepare-clip',id:'clip'});
  for(const name of slotNames)assert.ok(obs.scenes.get(replay)!.has(name));
  await production.control({action:'play-clip',id:'clip'});
  assert.equal(obs.programme,replay);
  for(const name of slotNames)assert.equal(obs.muted.get(name),true);
  await production.returnLive();
  for(const [i,name] of slotNames.entries())assert.equal(obs.muted.get(name),i===1);
});

test('restart resolves a pending offset when OBS applied the write before losing its reply', async t=>{
  const {dir,obs,remote}=await setup(t);
  const call=obs.call.bind(obs);
  let interrupt=true;
  obs.call=async (op,p)=>{
    const result=await call(op,p);
    if(op==='SetInputAudioSyncOffset' && interrupt) {
      interrupt=false;
      throw new Error('connection closed');
    }
    return result;
  };
  await assert.rejects(remote.configure({slots:[],delay:250}));
  assert.equal(obs.offsets.get(localAudio[0]),210);
  const restarted=new RemoteObs(obs.asClient(),dir,()=>true);
  await restarted.configure({slots:[],delay:250});
  assert.equal(obs.offsets.get(localAudio[0]),210);
  await restarted.configure({slots:[],delay:0});
  assert.equal(obs.offsets.get(localAudio[0]),-40);
});

test('program delay checks stream, recording, virtual camera and companion mix before changing OBS', async t => {
  const { obs, dir } = await setup(t);
  const engine = new ObsEngine(obs.asClient(), { root: dir, dataDir: dir, overlayUrl: '', onConnection() {} });
  Object.defineProperty(engine.companionAudio, 'managing', { get: () => obs.companion });
  const remote = new RemoteObs(obs.asClient(), dir, () => true, () => engine.requireDelayWindow());
  const change = (delay: number) => engine.exclusive(() => remote.configure({ slots: [], delay }, true));
  await change(200);
  for (const key of ['streaming', 'recording', 'camera', 'companion'] as const) {
    obs[key] = true;
    obs.calls = [];
    await assert.rejects(change(0), { message: '请先停止推流、伴侣音画和录制，再调整节目延后' });
    assert.ok(obs.calls.every(op => op.startsWith('Get')));
    assert.equal(obs.filters.get(engineScene), 200);
    assert.equal(obs.offsets.get(localAudio[0]), 160);
    obs[key] = false;
  }
  await change(0);
  assert.equal(obs.filters.size, 0);
  assert.equal(obs.offsets.get(localAudio[0]), -40);
});
