import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import type { Express, Request, Response } from 'express';
import { mountRemote } from './remote-local';
import { ValidationError } from './state';
import type { WebSocket } from 'ws';
import { REMOTE_MAX_ONLINE } from '../shared/remote';
import { RemoteGateway, type GatewayHost } from './remote-gateway';
import { parseRelayCode } from './remote-tunnel';
import { RemoteHttp } from './remote-http';
import { RemoteRelay } from './remote-relays';
import type { TunnelHandlers, TunnelRequest, TunnelResponse, TunnelSocket, RelayCode } from './remote-transport';
import type { RemoteAudio } from './remote-obs';
import { createSeed } from './state';

class Wire implements TunnelSocket {
  queued = 0;
  closed?: number;
  messages: any[] = [];
  onClose = (_code: number, _reason: string) => {};
  onMessage = (_text: string) => {};
  close(code = 1000, reason = '') { this.closed = code; this.onClose(code,reason); }
  send(text:string) { this.messages.push(JSON.parse(text)); return 0; }
  last(type:string) { return this.messages.slice().reverse().find(m=>m.type===type); }
  receive(value:unknown) { this.onMessage(JSON.stringify(value)); }
}
class Local extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  wire = new Wire();
  send(text:string) { this.wire.send(text); }
  close() { this.readyState = 3; this.emit('close'); }
  terminate() { this.close(); }
  receive(m:unknown) { this.emit('message', Buffer.from(JSON.stringify(m)), false); }
  ws() { return this as unknown as WebSocket; }
}
async function until(fn:()=>unknown) {
  const end = performance.now() + 3000;
  while (!fn()) {
    assert.ok(performance.now()<end,'timed out');
    await new Promise(r=>setImmediate(r));
  }
}
const relay: RelayCode = { name:'edge',entry:{url:'https://example.org',key:'SECRET-entry'},turn:{host:'192.0.2.1',port:3478,secret:'SECRET-turn',tcp:true} };
const request = (path:string, query=''):TunnelRequest=>({ method:'GET',path,query,headers:{origin:relay.entry!.url},ip:'test' });
async function setup(t:test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(),'gateway-'));
  const state = createSeed(), audio:RemoteAudio[] = [], notices:unknown[] = [], handlers:TunnelHandlers[] = [];
  let stopped = 0, calls = 0, probes = 0;
  const host:GatewayHost = {
    root:dir, dataDir:dir, uploadDir:dir, port:3888, appVersion:'test', getState:()=>state,
    resources:{read:async url=>({bytes:Buffer.from(String(url)),type:'image/png'})},
    stylePacks:{get:()=>({id:'test'} as never),asset:async()=>Buffer.from('asset')},
    champions:async()=>({champions:['A']}), parent:m=>notices.push(m), audio:async config=>{audio.push(config);},
    enqueue:work=>Promise.resolve().then(work), runAction:async()=>{calls++;},runControl:async()=>{calls++;},
    productionStatus:async()=>({}), outputs:async()=>({recording:false,streaming:false}),
    transport:{
      parseRelayCode:code=>{if(!code)throw Error('SECRET-entry');return code as RelayCode;},
      createTunnel:(_,h)=>{handlers.push(h);return {start:()=>h.status('online'),stop:async()=>{stopped++;}};},
      turnCredential:(_,label,ttl,now)=>({username:label+'-'+ttl+'-'+now,credential:'temporary'}),
      stunProbe:async(address,port)=>{probes++;return {address,port};},
    },
  };
  const g = new RemoteGateway(host);
  t.after(async()=>{await g.shutdown();await rm(dir,{recursive:true,force:true});});
  await g.initialize();
  const post=(route:string,body?:unknown)=>g.update('POST',route,body);
  const start=async()=>{await post('/relays',{code:relay});await post('/start');};
  const invite=async(preset='director')=>{
    const response = await post('/links',{name:'张三',preset});
    return response.links.at(-1)!;
  };
  let page=0;
  const connect=(url?:string,device?:string,session='session-'+(++page))=>{
    const s = new Wire();
    assert.notEqual(handlers[0].socket(request('/r/ws'),()=>s),null);
    if(url)s.receive({type:'hello',protocol:1,session,token:url.split('#')[1],device});
    return s;
  };
  return { dir, g, host, handlers, post, start, invite, connect, notices, audio, counts:()=>({stopped,calls,probes}) };
}

test('opt-out does no work, startup is durable, shutdown awaits tunnel and blanking',async t=>{
  const timer=t.mock.method(globalThis,'setInterval');
  const {dir,g,start,invite,host,handlers,notices,audio,counts,post}=await setup(t);
  const reads=t.mock.method(host,'getState');
  for(let i=0;i<30;i++)g.broadcast();
  assert.equal(reads.mock.calls.length,0);
  assert.equal(timer.mock.calls.length,0);
  assert.deepEqual(await readdir(dir),[]);
  assert.equal(handlers.length+notices.length+audio.length,0);
  await assert.rejects(post('/start'),/请先添加带网页入口的中转机/);
  await assert.rejects(post('/relays',{}),/中转机代码无效/);
  await start(); const link=await invite('commentator');
  assert.equal(audio.at(-1)!.slots[0].url,'http://127.0.0.1:3888/remote-slot.html?slot=1#'+g.engineToken);
  assert.deepEqual(notices[0],{type:'riftcast-remote-engine',active:true,url:g.engineUrl});
  assert.ok(!JSON.stringify(g.snapshot()).includes('SECRET'));
  const text=await readFile(path.join(dir,'remote-access.json'),'utf8');
  assert.ok(text.includes('SECRET-entry') && !text.includes(link.url!.split('#')[1].split('.')[1]));
  await g.shutdown();
  assert.equal(counts().stopped,1);
  assert.deepEqual(audio.at(-1)!.slots,[]);
  const restored=new RemoteGateway(host);
  try {
    await restored.initialize();
    assert.notEqual(restored.engineToken,g.engineToken);
    assert.ok(restored.snapshot().enabled);
    assert.equal(restored.snapshot().links[0].url,undefined);
    assert.equal(handlers.length,2);
    await restored.update('POST','/stop',{});
    assert.equal(restored.snapshot().status,'off');
  } finally { await restored.shutdown(); }
});

test('origin, timer expiry, online entry selection and relay replacement',async t=>{
  const {g,start,post,handlers,invite,connect,notices}=await setup(t);
  t.mock.timers.enable({apis:['Date','setInterval','setTimeout'],now:200000});
  await start();
  const r = handlers[0];
  for(const origin of ['','https://example.org.bad','http://example.org','https://example.org:8888']) {
    assert.equal(r.socket({...request('/r/ws'),headers:{origin}},()=>{throw Error();}),null);
  }
  assert.equal(r.socket(request('/ws'),()=>{throw Error();}),null);
  const timeout = connect(); t.mock.timers.tick(8000);
  assert.equal(timeout.last('bye').code,'invalid');
  t.mock.timers.tick(2000); assert.equal(g.snapshot().detail,'通话引擎未启动');
  t.mock.timers.tick(5000); assert.equal(notices.length,2);
  await post('/relays',{code:{name:'other',entry:{url:'https://other.net',key:'SECRET-b'}}});
  r.status('offline','SECRET-entry');
  assert.match((await invite()).url!,/^https:\/\/other.net\/r\/#/);
  assert.doesNotMatch(JSON.stringify(g.snapshot()),/SECRET/);
  r.status('online'); assert.match(g.snapshot().links[0].url!,/^https:\/\/example.org\//);
  await post('/relays',{code:{...relay,name:'new'}});
  assert.equal(g.snapshot().relays.length,2);
  assert.equal(g.snapshot().relays[0].name,'new');
  assert.equal(r.socket(request('/r/ws'),()=>new Wire()),null);
  await g.update('DELETE','/relays/'+g.snapshot().relays[0].id,{});
  assert.equal(g.snapshot().relays.length,1);
});

test('reconnect, revoke, isolated invalid message, activity and live permission changes', async t=>{
  const {g,start,invite,connect,post,counts}=await setup(t); await start();
  const first=await invite(), other=await invite('commentator');
  const a=connect(first.url), b=connect(other.url);
  await until(()=>a.last('state')&&b.last('people'));
  const welcome=a.last('welcome');
  a.receive({type:'mic',muted:true});
  assert.ok(welcome.device && welcome.assetKey && welcome.self.id!==first.id);
  assert.doesNotMatch(JSON.stringify(a.messages),new RegExp(first.id+'|'+other.id+'|SECRET'));
  const rejected=connect(first.url);
  await until(()=>rejected.closed);
  assert.equal(rejected.last('bye').code,'bound-elsewhere');
  const next=connect(first.url,welcome.device);
  await until(()=>next.last('welcome'));
  assert.equal(a.last('bye').code,'replaced');
  assert.notEqual(next.last('welcome').self.id,welcome.self.id);
  b.receive({type:'signal',data:{description:{type:'offer',sdp:'x'.repeat(33000)}}});
  assert.equal(b.last('bye').code,'invalid');
  next.receive({type:'ping',t:123}); assert.equal(next.last('pong').t,123);
  await g.update('PATCH','/links/'+first.id,{name:'乙',capabilities:['ticker']});
  assert.deepEqual(next.last('capabilities').capabilities,['ticker']);
  const change={type:'action',id:'one',action:{type:'set-overlay',patch:{ticker:true}},version:1};
  next.receive(change);next.receive(change);
  await until(()=>next.last('result'));assert.equal(counts().calls,1);
  for(let i=0;i<54;i++)next.receive({...change,id:'f'+i,action:{type:'take'}});
  await until(()=>next.last('result').code==='busy');
  assert.equal(counts().calls,1);
  const renewed = await post('/links/'+first.id+'/renew');
  assert.equal(next.last('bye').code,'revoked');
  const bad=connect(first.url,welcome.device);await until(()=>bad.closed);
  assert.equal(bad.last('bye').code,'bad-link');
  const fresh=connect(renewed.links[0].url);await until(()=>fresh.last('welcome'));
  assert.ok(fresh.last('welcome').device);
  await g.update('DELETE','/links/'+first.id,{});
  assert.equal(fresh.last('bye').code,'revoked');
  assert.ok(g.snapshot().activity.some(e=>e.text==='登录被拒绝'));
  for(let i=0;i<55;i++)connect().onMessage('{');
  assert.equal(g.snapshot().activity.length,50);
});

test('engine and slot routing, replacement, reports, priority mute and engine recovery',async t=>{
  const {g,start,invite,connect,post,counts}=await setup(t);await start();
  const link=await invite('commentator'), person=connect(link.url);
  await until(()=>person.last('welcome'));
  const id=person.last('welcome').self.id;
  const engine=new Local(), slot=new Local();
  g.attachLocal(slot.ws(),1);g.attachLocal(engine.ws());
  assert.equal(engine.wire.messages[0].type,'config');
  assert.equal(engine.wire.last('slot-ready').slot,1);
  assert.equal(person.last('engine').ready,true);
  const offer={description:{type:'offer',sdp:'offer'}};
  slot.receive({type:'signal',data:offer});assert.equal(engine.wire.last('slot-signal').slot,1);
  engine.receive({type:'slot-signal',slot:1,data:offer});assert.deepEqual(slot.wire.last('signal').data,offer);
  person.receive({type:'signal',data:offer});assert.equal(engine.wire.last('signal').peer,id);
  engine.receive({type:'signal',peer:id,data:offer});assert.deepEqual(person.last('signal').data,offer);
  const report={capture:{state:'running',gameAudio:true,unknown:'SECRET'},devices:[],peers:{[id]:{state:'connected',level:.4}},slots:{1:'connected'}};
  engine.receive({type:'report',report});
  assert.equal(person.last('engine').video,true);
  assert.ok(!JSON.stringify(g.snapshot()).includes('SECRET'));
  await g.update('PATCH','/settings',{returnQuality:'off'});assert.equal(person.last('engine').video,false);
  await post('/relays/'+g.snapshot().relays[0].id+'/check');
  assert.ok(counts().probes>=2);
  assert.equal(engine.wire.last('test-relay').ice[1].urls[1],'turn:192.0.2.1:3478?transport=tcp');
  const peer=()=>engine.wire.last('config').peers[0];
  await post('/links/'+link.id+'/mute',{muted:true});
  person.receive({type:'mic',muted:true});person.receive({type:'mic',muted:false});assert.equal(peer().micMuted,true);
  await post('/links/'+link.id+'/mute',{muted:false});assert.equal(peer().micMuted,false);
  person.receive({type:'video',wanted:false});assert.equal(peer().video,false);
  await g.update('PATCH','/links/'+link.id,{capabilities:[]});assert.equal(peer().micMuted,true);
  const replacement=new Local();g.attachLocal(replacement.ws());
  assert.equal(engine.readyState,3);assert.ok(replacement.wire.last('slot-ready'));
  replacement.receive({type:'report',report:{...report,peers:{[id]:{state:'connected',level:2}}}});
  assert.equal(person.last('engine').ready,false);
  const again=new Local();g.attachLocal(again.ws());assert.equal(person.last('engine').ready,true);
  for(let i=0;i<40;i++)person.receive({type:'signal',data:{restart:true}});
  assert.equal(person.last('bye').code,'invalid');
});

test('DNS changes, temporary failure, credential refresh and STUN failure',async t=>{
  const {host}=await setup(t);
  let ip='192.0.2.2', updates=0;
  const r=new RemoteRelay({...relay,id:'relay'},host.transport!,changed=>{if(changed)updates++;},async()=>{if(!ip)throw Error();return ip;});
  await r.check();const now=Date.now(), ice=r.ice('peer',now);
  assert.equal(ice[0].urls[0],'stun:192.0.2.2:3478');
  assert.equal(ice[1].username,'peer-86400-'+now);
  assert.deepEqual(r.ice('peer',now+18*3600000),ice);
  assert.notEqual(r.ice('peer',now+18*3600000+1)[1].username,ice[1].username);
  ip='';await r.check();assert.ok(r.status.detail);assert.equal(r.status.turnAddress,'192.0.2.2');
  ip='192.0.2.3';host.transport!.stunProbe=async()=>{throw Error('SECRET');};await r.check();
  assert.equal(r.status.turn,'unreachable');assert.equal(updates,2);
  assert.equal(r.ice('peer')[0].urls[0],'stun:192.0.2.3:3478');
});

test('an address invented by a local proxy is never handed out; the name is, until a real address returns',async t=>{
  const {host}=await setup(t);
  let ip='198.18.3.222', updates=0;const probed:string[]=[];
  host.transport!.stunProbe=async address=>{probed.push(address);throw Error('no UDP through the proxy');};
  const r=new RemoteRelay({...relay,id:'relay',turn:{...relay.turn!,host:'turn.example.com'}},host.transport!,changed=>{if(changed)updates++;},async()=>ip);
  await r.check();
  assert.ok(r.ice('peer').flatMap(item=>item.urls).every(url=>/^(stun|turn):turn\.example\.com:3478/.test(url)));
  assert.equal(r.status.turnAddress,undefined);assert.equal(r.status.turn,'unknown');assert.match(r.status.detail!,/代理/);
  await r.check();assert.equal(updates,1);
  ip='198.19.0.7';await r.check();assert.equal(updates,1);assert.equal(probed.at(-1),'198.19.0.7');
  ip='192.0.2.9';host.transport!.stunProbe=async(address,port)=>({address,port});await r.check();
  assert.equal(r.status.turnAddress,'192.0.2.9');assert.equal(r.status.turn,'reachable');assert.equal(r.status.detail,undefined);
  assert.equal(r.ice('peer')[0].urls[0],'stun:192.0.2.9:3478');assert.equal(updates,2);
  const fixed=new RemoteRelay({...relay,id:'fixed',turn:{...relay.turn!,host:'198.18.0.5'}},host.transport!,()=>{},async host=>host);
  await fixed.check();assert.equal(fixed.status.turnAddress,'198.18.0.5');
});

test('isolated HTTP allowlist, realpath, asset authentication, cache validators, compression and HEAD',async t=>{
  const {host,dir}=await setup(t);
  const dist=path.join(dir,'dist');
  await mkdir(path.join(dist,'assets'),{recursive:true});
  await writeFile(path.join(dist,'remote.html'),'remote');
  await writeFile(path.join(dist,'assets','a.js'),'code');
  const uuid='12345678-1234-1234-1234-123456789012.png';
  await writeFile(path.join(dir,uuid),'image');
  await symlink(path.join(dir,uuid),path.join(dist,'assets','escape.js'));
  const http=new RemoteHttp(host,key=>key==='valid');
  async function get(route:string,query='',headers:Record<string,string>={},method:'GET'|'HEAD'='GET'){
    let status=0, h:Record<string,string>={};const chunks:Buffer[]=[];
    const res:TunnelResponse={aborted:false,head(s,headers){status=s;h=headers;},write:async b=>{chunks.push(b);return true;},end(){}};
    await http.serve({...request(route,query),headers,method},res);
    assert.equal(h['X-Frame-Options'],'DENY');assert.equal(h['Referrer-Policy'],'no-referrer');
    return {status,h,bytes:Buffer.concat(chunks)};
  }
  assert.equal((await get('/')).h.Location,'/r/');
  for(const route of ['/api/state','/api/remote','/remote-engine.html','/assets/escape.js','/assets/../remote.html','/assets/%2e%2e%2fsecret','/assets/a.js/','/uploads/foo.png','/api/style-packs/a/b/export']) assert.equal((await get(route,'k=valid')).status,404);
  for(const route of ['/api/champions','/api/style-packs/a/b','/api/style-packs/a/b/assets/x','/api/resources/asset','/uploads/'+uuid]){
    assert.equal((await get(route)).status,404);
    assert.equal((await get(route,'url=a%2Fb&k=valid')).status,200);
  }
  const keyHeaders={'x-guanlan-key':'valid'};
  const protectedFile=await get('/api/champions','k=wrong',keyHeaders);
  assert.equal(protectedFile.status,200);
  assert.doesNotMatch(JSON.stringify(protectedFile.h)+protectedFile.bytes.toString(),/valid|wrong/);
  assert.equal((await get('/api/champions','k=valid',{'x-guanlan-key':'wrong'})).status,404);
  for (const route of ['/champion-art/A_1.png','/lineup-banners/a-b.webp','/runes/123.jpg','/style-packs/bundle/v1.2/icon.svg']) {
    const target=path.join(dist,route);
    await mkdir(path.dirname(target),{recursive:true});
    await writeFile(target,'art');
    const hit=await get(route);
    assert.equal(hit.status,200);
    assert.equal(hit.h['Cache-Control'],'public, max-age=86400');
    assert.ok(hit.h.ETag);
    assert.equal((await get(route,'',{'if-none-match':hit.h.ETag})).status,304);
  }
  for(const route of ['/champion-art/a/b.png','/runes/a.js','/style-packs/pack/file.json','/style-packs/.hidden/a.svg','/lineup-banners/x.gif']){
    const target=path.join(dist,route);
    await mkdir(path.dirname(target),{recursive:true});
    await writeFile(target,'hidden');
    assert.equal((await get(route,'k=valid')).status,404);
  }
  await symlink(path.join(dir,uuid),path.join(dist,'runes','escape.png'));
  for(const route of ['/runes/escape.png','/style-packs/bundle/../bundle/v1.2/icon.svg','/runes/../champion-art/A_1.png','/style-packs/bundle/%2e%2e/a.svg']) {
    assert.equal((await get(route)).status,404);
  }
  const html=await get('/r/','',{'accept-encoding':'gzip, br'});
  assert.match(html.h['Content-Security-Policy'],/frame-ancestors 'none'/);
  assert.equal(brotliDecompressSync(html.bytes).toString(),'remote');
  const js=await get('/assets/a.js','',{'accept-encoding':'br;q=0, gzip'});
  assert.equal(gunzipSync(js.bytes).toString(),'code');
  assert.match(js.h['Cache-Control'],/immutable/);
  assert.equal((await get('/assets/a.js','',{'accept-encoding':'gzip','if-none-match':js.h.ETag})).status,304);
  assert.equal((await get('/assets/a.js','',{},'HEAD')).bytes.length,0);
});

test('local router enforces loopback, no-store and output authorization for mutations', async t => {
  const {host}=await setup(t);
  let handler!: (req:Request,res:Response)=>Promise<void>;
  const app={use(prefix:string,fn:typeof handler){assert.equal(prefix,'/api/remote');handler=fn;}} as Express;
  const mounted=await mountRemote(app,host,token=>{if(token!=='owner')throw new ValidationError('拒绝');});
  t.after(()=>mounted.shutdown());
  async function call(method:string,path:string,remoteAddress='127.0.0.1',token?:string) {
    const req={method,path,socket:{remoteAddress},headers:{'x-seat-token':token},body:{gameAudio:false}} as unknown as Request;
    let status=200, result:any, cache='';
    const res={setHeader(key:string,v:string){if(key==='Cache-Control')cache=v;},status(n:number){status=n;return this;},json(value:unknown){result=value;}} as unknown as Response;
    await handler(req,res);assert.equal(cache,'no-store');
    return {status,result};
  }
  assert.equal((await call('GET','/','192.0.2.2')).status,403);
  assert.equal((await call('GET','/engine','192.0.2.2')).status,403);
  const info=(await call('GET','/engine')).result;
  assert.equal(info.url,'http://127.0.0.1:3888/remote-engine.html#'+info.token);
  assert.equal((await call('GET','/')).result.enabled,false);
  assert.equal((await call('PATCH','/settings')).status,400);
  assert.equal((await call('PATCH','/settings','127.0.0.1','owner')).result.settings.gameAudio,false);
  for(const [route,ip,origin] of [
    ['/ws/remote-host','192.0.2.2','http://127.0.0.1:3888'],
    ['/ws/remote-host','127.0.0.1','https://other.org'],
    ['/ws/remote-engine?token=wrong','127.0.0.1','http://127.0.0.1:3888'],
    ['/ws/remote-slot?slot=5&token='+info.token,'127.0.0.1','http://127.0.0.1:3888'],
  ]) {
    let reply='';
    mounted.upgrade(new URL(route,'http://127.0.0.1:3888'),{socket:{remoteAddress:ip},headers:{origin}} as never,
      {end:(text:string)=>{reply=text;}} as never,Buffer.alloc(0));
    assert.match(reply,/403/);
  }
});

test('queued operation loses permission before execution, host snapshots coalesce and failed relay affects only its own connections',async t=>{
  const {host,g,start,invite,connect,handlers,post,counts}=await setup(t);
  t.mock.timers.enable({apis:['Date','setInterval','setTimeout'],now:200000});
  const local=new Local();g.attachHost(local.ws());
  await start();
  const a=await invite(), b=await invite();
  await post('/relays',{code:{name:'B',entry:{url:'https://other.net',key:'SECRET-other'}}});
  const one=connect(a.url), two=new Wire();
  handlers[1].socket({...request('/r/ws'),headers:{origin:'https://other.net'}},()=>two);
  two.receive({type:'hello',protocol:1,session:'page-two',token:b.url!.split('#')[1]});
  await until(()=>one.last('welcome')&&two.last('welcome'));
  assert.equal(local.wire.messages.length,1);
  t.mock.timers.tick(250);assert.equal(local.wire.messages.length,2);
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  host.enqueue=work=>gate.then(work);
  one.receive({type:'action',id:'pending',version:1,action:{type:'take'}});
  await g.update('PATCH','/links/'+a.id,{capabilities:[]});
  release();await until(()=>one.last('result'));
  assert.equal(one.last('result').code,'forbidden');
  assert.equal(counts().calls,0);
  handlers[0].status('offline','SECRET');
  assert.ok(one.closed);assert.ok(!two.closed);
  two.receive({type:'ping',t:1});assert.equal(two.last('pong').t,1);
  const probes=counts().probes;
  t.mock.timers.tick(60000);
  await until(()=>counts().probes>probes);
});

test('control loss retains media, identity, mute, video and occupancy until the grace period expires', async t => {
  const {g,start,invite,connect,handlers}=await setup(t);
  t.mock.timers.enable({apis:['Date','setInterval','setTimeout'],now:200000});
  await start();
  const engine=new Local();g.attachLocal(engine.ws());
  const link=await invite(), second=await invite();
  const a=connect(link.url,undefined,'same-page'), observer=connect(second.url);
  await until(()=>a.last('welcome') && observer.last('welcome'));
  const {device,self}=a.last('welcome');
  const configs=()=>engine.wire.messages.filter(m=>m.type==='config');
  assert.equal(configs().find(m=>m.peers.length).peers[0].micMuted,true);
  a.receive({type:'mic',muted:false});a.receive({type:'video',wanted:false});
  const before=configs();
  a.close(1006);
  const signal={type:'signal',peer:self.id,data:{restart:true}};
  engine.receive(signal);
  assert.equal(a.last('signal'),undefined);
  t.mock.timers.tick(10000);
  assert.ok(g.snapshot().links[0].online);
  assert.ok(observer.last('people').people.some((p:any)=>p.id===self.id && !p.micMuted));
  const b=connect(link.url,device,'same-page');
  await until(()=>b.last('welcome'));
  assert.equal(b.last('welcome').self.id,self.id);
  assert.equal(g.snapshot().links[0].micMuted,false);
  engine.receive(signal);
  assert.deepEqual(b.last('signal').data,signal.data);
  b.receive({type:'mic',muted:false});
  b.receive({type:'video',wanted:false});
  t.mock.timers.tick(45000);
  assert.deepEqual(configs(),before);
  assert.ok(b.last('people') && b.last('state'));
  handlers[0].status('offline');
  assert.equal(b.last('bye'),undefined);
  t.mock.timers.tick(44999);
  assert.deepEqual(configs(),before);
  t.mock.timers.tick(1);
  assert.ok(!g.snapshot().links.some(l=>l.online));
  assert.deepEqual(engine.wire.last('config').peers,[]);
});

test('a welcome lost on the way does not lock the link, and one address cannot hold every place', async t => {
  const {start,invite,connect,handlers}=await setup(t); await start();
  const link=await invite(), lost=connect(link.url);
  await until(()=>lost.last('welcome')); lost.close(1006);
  const retry=connect(link.url); await until(()=>retry.last('welcome'));
  assert.ok(retry.last('welcome').device); retry.receive({type:'mic',muted:true});
  const thief=connect(link.url,lost.last('welcome').device); await until(()=>thief.closed);
  assert.equal(thief.last('bye').code,'bound-elsewhere');
  const visit=(ip:string)=>handlers[0].socket({...request('/r/ws'),ip},()=>new Wire());
  for(let i=0;i<16;i++)assert.notEqual(visit('crowd'),null);
  assert.equal(visit('crowd'),null); assert.notEqual(visit('someone else'),null);
});

test('a disconnected peer keeps its place at capacity and only its bound device can resume', async t => {
  const {start,invite,connect}=await setup(t);
  t.mock.timers.enable({apis:['Date','setInterval','setTimeout'],now:200000});
  await start();
  const link=await invite(), first=connect(link.url,undefined,'one-page');
  await until(()=>first.last('welcome'));
  const {device,self}=first.last('welcome');
  first.receive({type:'mic',muted:true});
  first.close(1006);
  for (let i=1;i<REMOTE_MAX_ONLINE;i++) {
    const other=connect((await invite()).url);
    await until(()=>other.last('welcome'));
  }
  const extra=await invite(), full=connect(extra.url);
  await until(()=>full.closed);
  assert.equal(full.last('bye').code,'full');
  const unbound=connect(link.url,undefined,'one-page');
  await until(()=>unbound.closed);
  assert.equal(unbound.last('bye').code,'bound-elsewhere');
  const back=connect(link.url,device,'one-page');
  await until(()=>back.last('welcome'));
  assert.equal(back.last('welcome').self.id,self.id);
  back.close(1006);
  t.mock.timers.tick(45000);
  const admitted=connect(extra.url);
  await until(()=>admitted.last('welcome'));
});

test('session validation, same-page takeover, new page, explicit leave, revocation and stop', async t => {
  const {g,start,invite,connect,post}=await setup(t);
  await start();
  const engine=new Local();g.attachLocal(engine.ws());
  const link=await invite();
  for (const session of [undefined, 'short', 'A'.repeat(65), 'abcdefgh/', 12345678]) {
    const s=connect();
    s.receive({type:'hello',protocol:1,token:link.url!.split('#')[1],session});
    assert.equal(s.last('bye').code,'invalid');
  }
  const first=connect(link.url,undefined,'page-one');
  await until(()=>first.last('welcome'));
  const {device,self}=first.last('welcome');
  first.receive({type:'mic',muted:false});
  const same=connect(link.url,device,'page-one');
  await until(()=>same.last('welcome'));
  assert.equal(same.last('welcome').self.id,self.id);
  assert.ok(first.closed);
  assert.equal(g.snapshot().links[0].micMuted,false);
  same.close();
  const next=connect(link.url,device,'page-two');
  await until(()=>next.last('welcome'));
  assert.notEqual(next.last('welcome').self.id,self.id);
  assert.equal(g.snapshot().links[0].micMuted,true);
  next.receive({type:'leave'});
  assert.deepEqual(engine.wire.last('config').peers,[]);
  const back=connect(link.url,device,'page-two');
  await until(()=>back.last('welcome'));
  back.close(); await post('/links/'+link.id+'/renew');
  assert.deepEqual(engine.wire.last('config').peers,[]);
  const renewed=connect(g.snapshot().links[0].url);
  await until(()=>renewed.last('welcome'));
  renewed.close();await g.update('DELETE','/links/'+link.id,{});
  assert.deepEqual(engine.wire.last('config').peers,[]);
  const a=connect((await invite()).url), b=connect((await invite()).url);
  await until(()=>a.last('welcome') && b.last('welcome'));
  b.close();await post('/stop');
  assert.equal(a.last('bye').code,'stopped');assert.equal(a.closed,4013);
  assert.ok(!g.snapshot().links.some(l=>l.online));
});

test('host block and effective mute are independent, game audio requires both setting and capture', async t=>{
  const {g,start,invite,connect,post}=await setup(t);
  t.mock.timers.enable({apis:['Date','setInterval','setTimeout'],now:200000});
  await start();
  const engine=new Local();g.attachLocal(engine.ws());
  const link=await invite(), a=connect(link.url);
  await until(()=>a.last('welcome'));
  const check=(muted:boolean,blocked:boolean)=>{
    t.mock.timers.tick(200);
    const person=a.last('people').people.find((p:any)=>p.id===a.last('welcome').self.id);
    for (const row of [person,g.snapshot().links[0]]) {
      assert.equal(row.micMuted,muted);assert.equal(row.blocked,blocked);
    }
    assert.equal(engine.wire.last('config').peers[0].micMuted,muted);
  };
  check(true,false);
  a.receive({type:'mic',muted:false});check(false,false);
  await post('/links/'+link.id+'/mute',{muted:true});check(true,true);
  a.receive({type:'mic',muted:true});
  await post('/links/'+link.id+'/mute',{muted:false});check(true,false);
  await g.update('PATCH','/links/'+link.id,{capabilities:[]});
  a.receive({type:'mic',muted:false});check(true,false);
  assert.equal(a.last('engine').game,false);
  engine.receive({type:'report',report:{capture:{state:'running',gameAudio:true},devices:[],peers:{},slots:{}}});
  assert.equal(a.last('engine').game,true);
  await g.update('PATCH','/settings',{gameAudio:false});
  assert.equal(a.last('engine').game,false);
});

test('real tunnel parser validation messages reach the host without exposing relay codes', async t=>{
  const {host,post}=await setup(t);
  host.transport.parseRelayCode=parseRelayCode;
  await assert.rejects(post('/relays',{code:'broken'}),/中转连接码格式无效，请复制完整的 GLR1 连接码/);
  const code='GLR1.'+Buffer.from(JSON.stringify({v:1,name:'test',entry:{url:'http://example.org',key:Buffer.alloc(32).toString('base64url')}})).toString('base64url');
  await assert.rejects(post('/relays',{code}),/网页入口须使用 HTTPS 根地址，仅回环地址可使用 HTTP/);
});
