import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { damageBlocks, damageBuildCompatible, decodeDamageBlock, parseReplayDamage, ReplayDamageIndex, type DamageHero } from './replay-damage';
import { ReplayDamageTelemetry } from './replay-damage-telemetry';
import { decodeCnDamageParameters } from './protocol/cn-16.20-damage';
import { decodeCn1621DamageParameters } from './protocol/cn-16.21-damage';

const fixture=JSON.parse(await readFile(new URL('./fixtures/cn-damage-16.20.json',import.meta.url),'utf8'));
const current=JSON.parse(await readFile(new URL('./fixtures/cn-damage-16.21.json',import.meta.url),'utf8'));
const patch832=JSON.parse(await readFile(new URL('./fixtures/cn-damage-16.21.832.json',import.meta.url),'utf8'));
const patch1622=JSON.parse(await readFile(new URL('./fixtures/cn-damage-16.22.json',import.meta.url),'utf8'));
const patch1623=JSON.parse(await readFile(new URL('./fixtures/cn-damage-16.23.json',import.meta.url),'utf8'));
const patch1624=JSON.parse(await readFile(new URL('./fixtures/cn-damage-16.24.json',import.meta.url),'utf8'));
const heroes:DamageHero[]=Array.from({length:10},(_,i)=>({networkId:1073741998+i,champion:`Hero${i}`,team:i<5?'blue':'red',officialTotal:0}));
const events=fixture.samples.map((s:any)=>({time:s.time,source:s.source,target:s.target,amount:s.amount,type:s.type}));
function block(id:number,param:number,time:number,payload:number[]=[],secondaryTime=false){
  const extra=secondaryTime?4:0,b=Buffer.alloc(15+extra+payload.length);
  b[0]=secondaryTime?2:0;b.writeFloatLE(time,1);
  if(secondaryTime)b.writeFloatLE(time+90,5);
  b.writeUInt32LE(payload.length,5+extra);b.writeUInt16LE(id,9+extra);
  b.writeUInt32LE(param,11+extra);Buffer.from(payload).copy(b,15+extra);return b;
}
function chunk(id:number,type:number,blocks:Buffer[],marker=false){
  const body=Buffer.concat(blocks),head=Buffer.alloc(17);head.writeUInt32LE(id);head.writeUInt32LE(id+1,4);
  head[8]=type;head.writeUInt32LE(body.length,9);return Buffer.concat([head,...marker?[Buffer.from([4])]:[],body]);
}
function replay(extraGameChunk?:Buffer,input=fixture,roster=heroes){
  const version=Buffer.from(input.build),header=Buffer.alloc(15);header.write('RIOT');header.writeUInt16LE(2,4);header[14]=version.length;
  const secondary=input.build===patch1623.build||input.build.startsWith('16.24.');
  const newer=input.build.startsWith('16.22.'),modern=input.build.startsWith('16.21.');
  const marker=input.build==='16.21.832.5350'||newer||secondary;
  const [avatar,statsId,damage]=input.build.startsWith('16.24.')?[36,608,128]:secondary?[282,726,840]:newer?[1205,1036,12]:modern?[929,267,978]:[1093,853,359];
  const keyframe=chunk(1,2,roster.flatMap(h=>[block(avatar,h.networkId,0,[],secondary),block(statsId,h.networkId,0,[],secondary)]),marker);
  const game=chunk(1,1,input.samples.map((s:any)=>block(damage,s.param,s.time,s.payload,secondary)),marker);
  const events=input.samples;
  const stats=roster.map(h=>({SKIN:h.champion,TEAM:h.team==='blue'?100:200,
    TOTAL_DAMAGE_TAKEN:Math.floor(events.filter((e:any)=>e.target===h.networkId).reduce((sum:number,e:any)=>sum+e.amount,0)),
    TOTAL_DAMAGE_DEALT_TO_CHAMPIONS:Math.floor(events.filter((e:any)=>e.source===h.networkId).reduce((sum:number,e:any)=>sum+e.amount,0))}));
  const footer=Buffer.from(JSON.stringify({gameLength:newer||secondary?3000000:modern?600000:200000,statsJson:JSON.stringify(stats)})),size=Buffer.alloc(4);size.writeUInt32LE(footer.length);
  return Buffer.concat([header,version,keyframe,game,...extraGameChunk?[extraGameChunk]:[],Buffer.alloc(256),footer,size]);
}
test('captured CN packets decode physical, magic and true damage with exact source and target',()=>{
  for(const sample of fixture.samples){
    assert.deepEqual(decodeDamageBlock({id:359,param:sample.param,time:sample.time,payload:Uint8Array.from(sample.payload)}),
      {time:sample.time,source:sample.source,target:sample.target,amount:sample.amount,type:sample.type});
    assert.throws(()=>decodeCnDamageParameters(Uint8Array.from(sample.payload.slice(0,-1))));
    assert.throws(()=>decodeCnDamageParameters(Uint8Array.from([...sample.payload,0])));
  }
});
test('16.21.832 replay validates its extra chunk marker and preserves separate official and enemy damage',async()=>{
  const patch={...current,build:'16.21.832.5350'};
  const data=replay(undefined,patch),index=await parseReplayDamage(data);
  assert.equal(index.build,patch.build);
  for(const h of index.heroes)assert(Math.abs(index.at(h.networkId,600)!.toChampions!-h.officialTotal)<1.1);
  const malformed=Buffer.from(data);malformed[15+Buffer.byteLength(patch.build)+17]=0;
  await assert.rejects(parseReplayDamage(malformed),/标记/);
  const subject=heroes[0],friendly=heroes[1],opponent=heroes[5];
  const isolated=new ReplayDamageIndex(heroes,200,[
    {time:10,source:subject.networkId,target:opponent.networkId,amount:100,type:0},
    {time:20,source:subject.networkId,target:friendly.networkId,amount:30,type:1},
    {time:30,source:subject.networkId,target:subject.networkId,amount:20,type:2},
  ],patch.build);
  assert.equal(isolated.at(subject.networkId,30)?.toChampions,150);
  assert.equal(isolated.at(subject.networkId,30)?.enemyToChampions,100);
  assert.equal(isolated.enemyAt(subject.networkId,15),100);
  assert.equal(isolated.at(subject.networkId,15)?.toChampions,100);
});
test('16.21.832 captured enemy, self and same-team packets retain their decoded values',()=>{
  assert.deepEqual(patch832.samples.map((s:any)=>s.category).sort(),['enemy0','enemy1','enemy2','friendly','self']);
  for(const s of patch832.samples){
    const packet={id:978,param:s.param,time:s.time,payload:Uint8Array.from(s.payload)};
    assert.deepEqual(decodeDamageBlock(packet,patch832.build),{time:s.time,source:s.source,target:s.target,amount:s.amount,type:s.type});
    assert.throws(()=>decodeDamageBlock({...packet,payload:packet.payload.subarray(0,-1)},patch832.build));
  }
});
test('16.22 captured damage validates real packet types and exact-build replay compatibility',async()=>{
  assert.deepEqual([...new Set(patch1622.samples.map((s:any)=>s.type))].sort(),[0,1,2]);
  for(const s of patch1622.samples){
    const packet={id:12,param:s.param,time:s.time,payload:Uint8Array.from(s.payload)};
    assert.deepEqual(decodeDamageBlock(packet,patch1622.build),{time:s.time,source:s.source,target:s.target,amount:s.amount,type:s.type});
    assert.throws(()=>decodeDamageBlock({...packet,payload:packet.payload.subarray(0,-1)},patch1622.build));
    assert.throws(()=>decodeDamageBlock({...packet,payload:Uint8Array.from([...packet.payload,0])},patch1622.build));
  }
  const index=await parseReplayDamage(replay(undefined,patch1622));
  assert.equal(index.build,patch1622.build);
  assert.equal(damageBuildCompatible('cn-16.22.836.1077',index.build),true);
  assert.equal(damageBuildCompatible('cn-16.21.832.5350',index.build),false);
  assert.equal(damageBuildCompatible('cn-16.22.834.9083','16.22.836.1077'),false);
});

for (const patch of [patch1623,patch1624,{...patch1624,build:'16.24.848.5056'}])
test(`${patch.build} ROFL validates its two identity packets, secondary time and official terminal damage`,async()=>{
  const roster=heroes.map((h,i)=>({...h,networkId:1073742161+i,champion:`Hero${i%5}`}));
  const bytes=replay(undefined,patch,roster);
  const index=await parseReplayDamage(bytes);
  assert.deepEqual(index.heroes.map(h=>[h.networkId,h.team,h.champion]),roster.map(h=>[h.networkId,h.team,h.champion]));
  assert.equal(index.damageEvents.length,patch.samples.length);
  const times=patch.samples.map((s:{time:number})=>s.time).sort((a:number,b:number)=>a-b);
  assert(index.damageEvents.every((e,i)=>Math.abs(e.time-times[i])<.001));
  assert(damageBuildCompatible(`cn-${patch.build}`,index.build));
  assert.equal(damageBuildCompatible(`cn-${patch.build.slice(0,-1)}0`,index.build),false);
  const other=patch.build.startsWith('16.24.')?patch1623:patch1624;
  if(patch.build==='16.24.848.5056'){
    assert(damageBuildCompatible('cn-16.24.848.5056',patch1624.build));
    assert(!damageBuildCompatible('cn-'+patch1624.build,index.build));
  }
  assert.equal(damageBuildCompatible(`cn-${other.build}`,index.build),false);
  const first=patch.samples[0];
  assert.equal(index.at(first.source,0)?.toChampions,0);
  assert(index.at(first.source,index.duration)!.toChampions!>=first.amount);
  assert.equal(index.at(first.source,0)?.toChampions,0);
  const badTotals=structuredClone(patch);
  badTotals.samples[0].amount+=10;
  await assert.rejects(parseReplayDamage(replay(undefined,badTotals,roster)),/与官方赛后数据不一致/);
  const mismatchedRoster=Buffer.from(bytes);
  mismatchedRoster.writeUInt16LE(1036,15+Buffer.byteLength(index.build)+18+19+13);
  await assert.rejects(parseReplayDamage(mismatchedRoster),/英雄标识/);
});

test('16.24 rejects malformed or cross-build packet 128 payloads',()=>{
  for(const sample of patch1624.samples){
    const packet={id:128,param:sample.param,time:sample.time,payload:Uint8Array.from(sample.payload)};
    assert.equal(decodeDamageBlock(packet,patch1623.build),undefined);
    for(let end=0;end<packet.payload.length;end++){
      assert.throws(()=>decodeDamageBlock({...packet,payload:packet.payload.subarray(0,end)},patch1624.build),/truncated/);
    }
  }
  // Selector zero reads a target varuint32. Encoded byte 0 maps to 203, with continuation set.
  assert.throws(()=>decodeDamageBlock({id:128,param:0,time:10,payload:new Uint8Array(9)},patch1624.build),/overflow/);
});

test('16.21 captured damage matches native deserialization for all three damage types and proxy targets',()=>{
  assert.deepEqual([...new Set(current.samples.map((s:any)=>s.type))].sort(),[0,1,2]);
  assert(current.samples.some((s:any)=>s.param!==s.target));
  for(const s of current.samples){
    const block={id:978,param:s.param,time:s.time,payload:Uint8Array.from(s.payload)};
    assert.deepEqual(decodeDamageBlock(block,current.build),{time:s.time,source:s.source,target:s.target,amount:s.amount,type:s.type});
    assert.equal(decodeDamageBlock(block,fixture.build),undefined);
    assert.throws(()=>decodeCn1621DamageParameters(block.payload.subarray(0,-1)));
    assert.throws(()=>decodeCn1621DamageParameters(Uint8Array.from([...s.payload,0])));
    assert.throws(()=>decodeDamageBlock(block,'16.21.829.9999'),/版本/);
  }
  assert.throws(()=>decodeCn1621DamageParameters(Uint8Array.from([0,0,0,0,16,16,16,16,16])),/varuint/);
});

test('16.21 replay uses its own snapshot IDs, validates totals, and cannot attach to another build',async()=>{
  const index=await parseReplayDamage(replay(undefined,current));
  assert.equal(index.build,current.build);
  for(const h of index.heroes)assert(Math.abs(index.at(h.networkId,600)!.toChampions!-h.officialTotal)<1.1);
  const reader=new ReplayDamageTelemetry(async()=>index),s=sample();s.profile=`cn-${current.build}`;s.gameTime=600;
  assert.equal(reader.enrich(s),false);await reader.settled();assert.equal(reader.enrich(s),true);
  const old=sample();assert.equal(reader.enrich(old),false);await reader.settled();assert.equal(reader.enrich(old),false);
  const sameRosterWrongIds=replay(undefined,current);
  sameRosterWrongIds.writeUInt16LE(1093,15+Buffer.byteLength(current.build)+17+9);
  await assert.rejects(parseReplayDamage(sameRosterWrongIds),/英雄标识/);
});
test('ROFL2 relative timestamp, inherited packet id and relative param retain exact packet boundaries',()=>{
  const absolute=block(359,1073741998,60,[1,2]);
  const relative=Buffer.from([0xf0,100,2,3,4,5]);
  const blocks=[...damageBlocks(Buffer.concat([absolute,relative]))];
  assert.equal(blocks[1].time,60.1);assert.equal(blocks[1].id,359);assert.equal(blocks[1].param,1073742001);
  assert.deepEqual([...blocks[1].payload],[4,5]);assert.throws(()=>[...damageBlocks(absolute.subarray(0,-1))]);
});
test('complete replay checks roster and official totals; snapshots do not contribute damage',async()=>{
  const index=await parseReplayDamage(replay());
  assert.equal(index.at(1073742003,60)?.toChampions,0);
  assert.equal(index.at(1073742003,62)?.toChampions,fixture.samples[0].amount);
  assert.equal(index.at(1073742001,200)?.magicToChampions,fixture.samples[1].amount);
  assert.equal(index.at(1073742002,200)?.trueToChampions,14);
  assert.equal(index.at(1073742003,60)?.toChampions,0,'seeking backwards must not retain future output');
  assert.equal(index.at(1073742003,203),undefined);
  const wrongVersion=replay();wrongVersion[15]='0'.charCodeAt(0);await assert.rejects(parseReplayDamage(wrongVersion),/版本/);
  await assert.rejects(parseReplayDamage(replay(chunk(1,1,[]))),/重复/);
  await assert.rejects(parseReplayDamage(replay(),()=>true),/更换/);
  const bad=replay();bad.writeUInt32LE(0xffffffff,bad.length-4);await assert.rejects(parseReplayDamage(bad),/范围/);
});
test('enemy hero filtering excludes pets, minions, self damage and friendly fire',()=>{
  const index=new ReplayDamageIndex(heroes,200,[...events,
    {time:100,source:1073741998,target:1073741999,amount:500,type:0},
    {time:100,source:1073741998,target:1073741998,amount:500,type:0},
    {time:100,source:1073741998,target:123,amount:500,type:0},
    {time:100,source:123,target:1073742003,amount:500,type:0}]);
  assert.equal(index.at(1073741998,200)?.toChampions,0);
});
function sample(pid=10){return {ok:true,pid,processSession:'session',profile:'cn-16.20.824.8524',replayPath:'C:/replay.rofl',
  gameTime:100,players:heroes.map(h=>({...h}))} as any;}
test('background telemetry binds every hero and process, exports current-time totals, and rejects a mismatched roster',async()=>{
  const index=await parseReplayDamage(replay()),reader=new ReplayDamageTelemetry(async()=>index),s=sample();
  assert.equal(reader.enrich(s),false);await reader.settled();assert.equal(reader.enrich(s),true);
  assert.equal(s.players[5].damageStats.toChampions,fixture.samples[0].amount);
  assert.equal(s.players[5].damageStatsSource,'packets');
  const bad=sample();bad.players[0].champion='Wrong';assert.equal(reader.enrich(bad),false);
  assert.equal(bad.players[5].damageStats,undefined);
  const sought=sample();sought.gameTime=10;assert.equal(reader.enrich(sought),true);assert.equal(sought.players[5].damageStats.toChampions,0);
  assert.equal(reader.enrich(sample(11)),false);
});
test('a slow result from a closed process cannot become the next match damage',async()=>{
  const index=await parseReplayDamage(replay());let release!:(value:ReplayDamageIndex)=>void;
  const reader=new ReplayDamageTelemetry(()=>new Promise(resolve=>{release=resolve;}));
  reader.enrich(sample());const old=reader.settled();reader.reset();release(index);await old;
  assert.equal(reader.enrich(sample(12)),false);
  assert.equal(reader.detail,'正在解析回放逐次伤害');reader.reset();
});

test('received damage includes minions, towers and self damage, follows seeks and matches the target',()=>{
 const index=new ReplayDamageIndex(heroes,200,[
 {time:10,source:heroes[5].networkId,target:heroes[0].networkId,amount:120,type:0},
 {time:20,source:123,target:heroes[0].networkId,amount:50,type:1},
 {time:30,source:heroes[0].networkId,target:heroes[0].networkId,amount:10,type:2}]);
 assert.equal(index.at(heroes[0].networkId,30)?.taken,180);
 assert.equal(index.at(heroes[0].networkId,15)?.taken,120);
 assert.equal(index.at(heroes[0].networkId,5)?.taken,0);
 assert.equal(index.at(heroes[5].networkId,30)?.toChampions,120);
 assert.equal(index.at(heroes[5].networkId,30)?.taken,0);
});
