import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,rm,readdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';import os from 'node:os';import {createHash} from 'node:crypto';
import {localDiagnosticReport} from '../shared/app-operations';
import {createFixture} from './test-support/fixture';
const {createUpdateService,releaseInfo,newer,releaseApi,mirrorUrl,mirrorHost}=createRequire(import.meta.url)('../electron/update-service.cjs');
const {createUpdateCoordinator,assertUpdateCanInstall}=createRequire(import.meta.url)('../electron/update-coordinator.cjs');
const bytes=Buffer.from('MZ-RiftCast-isolated-installer-sample');
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const release=()=>({tag_name:'v1.5.0',draft:false,prerelease:false,published_at:'2026-10-22',assets:[{name:'RiftCast-Setup-1.5.0.exe',size:bytes.length,digest:`sha256:${sha(bytes)}`,browser_download_url:'https://github.com/QShin21/lolob/releases/download/v1.5.0/RiftCast-Setup-1.5.0.exe'}]});
const temporary=()=>mkdtemp(path.join(os.tmpdir(),'rift-update-'));
const fetcher=(body=bytes)=>(async(url:string)=>url===releaseApi?new Response(JSON.stringify(release())):new Response(body)) as typeof fetch;
test('release selection requires a formal version, one repository installer, size and SHA-256',()=>{
 assert.equal(releaseInfo({...release(),assets:[...release().assets,{name:'RiftCast-1.5.0-User-Manual.pdf'}]}).name,release().assets[0].name);
 assert.equal(releaseInfo(release()).sha256,sha(bytes));assert.equal(newer('1.10.0','1.9.9'),true);assert.equal(newer('1.4.0','1.4.0'),false);
 for(const bad of [{...release(),draft:true},{...release(),prerelease:true},{...release(),tag_name:'v1.5.0-beta'},{...release(),assets:[...release().assets,...release().assets]}])assert.throws(()=>releaseInfo(bad));
 for(const patch of [{digest:null},{size:-1},{name:'../../evil.exe'},{browser_download_url:'https://evil.example/install.exe'},{browser_download_url:'https://github.com/Other/repo/releases/download/v1.5.0/RiftCast-Setup-1.5.0.exe'}])assert.throws(()=>releaseInfo({...release(),assets:[{...release().assets[0],...patch}]}));
 const asset = (name: string) => ({
   ...release().assets[0], name,
   browser_download_url: `https://github.com/QShin21/lolob/releases/download/v2.0.0/${name}`,
 });
 const legacy = asset('RiftCast-2.0.0-Setup-x64.exe');
 const renamed = asset('GuanLan-2.0.0-Setup-x64.exe');
 const current = { ...release(), tag_name: 'v2.0.0' };
 for (const installer of [legacy, renamed]) {
   assert.equal(releaseInfo({ ...current, assets: [installer, { name: 'GuanLan-2.0.0-User-Manual.pdf' }] }).name, installer.name);
 }
 assert.throws(() => releaseInfo({ ...current, assets: [legacy, renamed] }), /唯一 Windows 安装包/);
 assert.throws(() => releaseInfo({ ...current, assets: [asset('Other-2.0.0-Setup-x64.exe')] }), /文件名/);
});
test('verified download publishes once and reuses only identical existing installer',async()=>{
 const dir=await temporary();const service=createUpdateService({currentVersion:'1.4.0',downloadsDir:dir,fetch:fetcher()});
 try{service.check();assert.equal((await service.settled()).phase,'available');service.download();const result=await service.settled();assert.equal(result.phase,'ready');assert.equal(result.received,bytes.length);assert.deepEqual(await readFile(result.path),bytes);assert.deepEqual(await readdir(dir),['RiftCast-Setup-1.5.0.exe']);service.download();assert.equal((await service.settled()).phase,'ready');}finally{await rm(dir,{recursive:true,force:true});}
});
test('corruption, truncation and extra bytes leave no executable or partial file',async()=>{
 for(const bad of [Buffer.alloc(bytes.length),bytes.subarray(0,10),Buffer.concat([bytes,Buffer.from('x')])]){const dir=await temporary(),service=createUpdateService({currentVersion:'1.4.0',downloadsDir:dir,fetch:fetcher(bad)});try{service.check();await service.settled();service.download();assert.equal((await service.settled()).phase,'error');assert.deepEqual(await readdir(dir),[]);}finally{await rm(dir,{recursive:true,force:true});}}
});
test('same-name different hash remains untouched and cannot be bypassed on retry',async()=>{
 const dir=await temporary(),file=path.join(dir,release().assets[0].name);await writeFile(file,'user-installer');const service=createUpdateService({currentVersion:'1.4.0',downloadsDir:dir,fetch:fetcher()});try{service.check();await service.settled();service.download();assert.equal((await service.settled()).phase,'error');assert.equal(await readFile(file,'utf8'),'user-installer');service.download();assert.equal((await service.settled()).phase,'error');}finally{await rm(dir,{recursive:true,force:true});}
});
test('download cancellation removes its partial file and permits a clean retry',async()=>{
 const dir=await temporary();let entered!:()=>void;const starting=new Promise<void>(resolve=>entered=resolve);let pending=true;
 const service=createUpdateService({currentVersion:'1.4.0',downloadsDir:dir,fetch:async(url:string,options:{signal:AbortSignal})=>{if(url===releaseApi)return new Response(JSON.stringify(release()));if(!pending)return new Response(bytes);return new Response(new ReadableStream({start(controller){controller.enqueue(bytes.subarray(0,5));entered();options.signal.addEventListener('abort',()=>controller.error(new Error('aborted')),{once:true});}}));}});
 try{service.check();await service.settled();service.download();await starting;service.cancel();assert.equal((await service.settled()).phase,'cancelled');assert.deepEqual(await readdir(dir),[]);pending=false;service.download();assert.equal((await service.settled()).phase,'ready');}finally{await rm(dir,{recursive:true,force:true});}
});
test('without a mirror copy the updater accepts GitHub asset redirect only and rejects external redirect and concurrent requests',async()=>{
 for(const allowed of [false,true]){const dir=await temporary();let finish!:()=>void;const waiting=new Promise<void>(r=>finish=r);const service=createUpdateService({currentVersion:'1.4.0',downloadsDir:dir,fetch:async(url:string)=>{if(url===releaseApi){await waiting;return new Response(JSON.stringify(release()));}if(url.startsWith(`https://${mirrorHost}/`))return new Response('missing',{status:404});if(url.startsWith('https://github.com/'))return new Response(null,{status:302,headers:{location:allowed?'https://release-assets.githubusercontent.com/asset':'https://example.com/file'}});return new Response(bytes);}});try{service.check();assert.throws(()=>service.check(),/正在进行/);finish();await service.settled();service.download();assert.equal((await service.settled()).phase,allowed?'ready':'error');if(!allowed)assert.deepEqual(await readdir(dir),[]);}finally{finish();await rm(dir,{recursive:true,force:true});}}
});
const page=()=>new Response('<!doctype html>',{headers:{'content-type':'text/html; charset=utf-8'}});
const redirect=(location:string)=>new Response(null,{status:302,headers:{location}});
async function downloadFrom(mirror:(options:{signal:AbortSignal})=>Response,extra={}) {
 const dir=await temporary(),urls:string[]=[];
 const service=createUpdateService({currentVersion:'1.4.0',downloadsDir:dir,...extra,fetch:async(url:string,options:{signal:AbortSignal})=>{
  if(url===releaseApi)return new Response(JSON.stringify(release()));
  urls.push(url);return url.startsWith(`https://${mirrorHost}/d/`)?mirror(options):new Response(bytes);
 }});
 try{service.check();await service.settled();service.download();return {result:await service.settled(),urls,files:await readdir(dir)};}finally{await rm(dir,{recursive:true,force:true});}
}
test('updater downloads from the mirror first and does not contact GitHub for the installer',async()=>{
 const {result,urls,files}=await downloadFrom(()=>redirect(`https://${mirrorHost}/seafhttp/files/a/RiftCast-Setup-1.5.0.exe`));
 assert.equal(result.phase,'ready');assert.match(result.detail,/清华云盘/);assert.equal(urls.length,2);
 assert.equal(urls[0],mirrorUrl({version:'1.5.0',name:'RiftCast-Setup-1.5.0.exe'}));assert(urls.every(url=>new URL(url).host===mirrorHost));
 assert.deepEqual(files,['RiftCast-Setup-1.5.0.exe']);
});
test('a missing, replaced, redirected or stalled mirror copy falls back to GitHub and leaves no partial file',async()=>{
 const stalled=({signal}:{signal:AbortSignal})=>new Response(new ReadableStream({start(controller){controller.enqueue(bytes.subarray(0,5));signal.addEventListener('abort',()=>controller.error(new Error('aborted')),{once:true});}}));
 for(const mirror of [page,()=>new Response(Buffer.alloc(bytes.length)),()=>redirect('https://example.com/file'),stalled]){
  const {result,urls,files}=await downloadFrom(mirror,{stallMs:50});
  assert.equal(result.phase,'ready');assert.match(result.detail,/GitHub/);assert(urls.at(-1)!.startsWith('https://github.com/'));assert(!urls.some(url=>url.includes('example.com')));
  assert.deepEqual(files,['RiftCast-Setup-1.5.0.exe']);
 }
});
test('one update action checks, downloads, verifies and hands off the installer once',async()=>{
 const dir=await temporary(),service=createUpdateService({currentVersion:'1.4.0',downloadsDir:dir,fetch:fetcher()}),calls:any[]=[];
 const coordinator=createUpdateCoordinator(service,async(artifact:any)=>{calls.push(artifact)});
 try{coordinator.start();assert.throws(()=>coordinator.start(),/正在进行/);assert.equal((await coordinator.settled()).phase,'ready');assert.equal(calls.length,1);assert.equal(calls[0].sha256,sha(bytes));assert.deepEqual(await readFile(calls[0].path),bytes);
  await writeFile(calls[0].path,'changed');coordinator.start();assert.equal((await coordinator.settled()).phase,'error');assert.equal(calls.length,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('install handoff waits for a known idle owned output engine',()=>{
 const idle={mode:'embedded',running:true,connected:true,streamActive:false,recordActive:false,virtualCamActive:false};
 assert.doesNotThrow(()=>assertUpdateCanInstall(idle,true,false));
 for(const changed of [{streamActive:true},{recordActive:true},{virtualCamActive:true},{virtualCamActive:null},{virtualCamActive:undefined},{connected:false},{companionAudio:{active:true}}])assert.throws(()=>assertUpdateCanInstall({...idle,...changed},true,false));
 assert.throws(()=>assertUpdateCanInstall(null,true,false));assert.throws(()=>assertUpdateCanInstall(idle,false,false));assert.throws(()=>assertUpdateCanInstall(idle,true,true));
 assert.throws(()=>assertUpdateCanInstall({error:'unavailable'},true,false));
});
test('diagnostic report selects status fields while removing identity, secrets, paths and raw details',()=>{
 const state=createFixture();state.settings.obsPassword='SECRET_PASSWORD';state.settings.lockfilePath='C:\\private\\lockfile';state.connections.obs.detail='PRIVATE_STREAM_URL';state.players[0].name='PRIVATE_NAME';state.teams[0].name='PRIVATE_TEAM';state.teams[0].players[0].account='PRIVATE_ACCOUNT';
 const report=localDiagnosticReport(state,'1.4.0',0);for(const value of ['SECRET_PASSWORD','private','PRIVATE_STREAM_URL','PRIVATE_NAME','PRIVATE_TEAM','PRIVATE_ACCOUNT'])assert(!report.includes(value));const parsed=JSON.parse(report);assert.equal(parsed.version,'1.4.0');assert.equal(parsed.counts.players,10);assert.equal(parsed.connections.obs,state.connections.obs.status);assert(!('settings'in parsed));
});
