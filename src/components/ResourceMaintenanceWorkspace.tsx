import { usePageVisible } from '../ui/keep-alive';
import { useEffect,useState } from 'react';
import { api } from '../lib';
import { resourceRealms,type ResourceProgress,type ResourceVersions,type ResourceCleanup } from '../../shared/resource-maintenance';
import { bundledChampionVersion } from '../../shared/champion-art';
import './task-panels.css';
import './resource-maintenance.css';

export function ResourceMaintenanceWorkspace(){
  const [progress,setProgress]=useState<ResourceProgress>(),[versions,setVersions]=useState<ResourceVersions>(),[realm,setRealm]=useState(''),[selected,setSelected]=useState(bundledChampionVersion),[error,setError]=useState(''),[busy,setBusy]=useState(false),[cleanup,setCleanup]=useState<ResourceCleanup>();
  const visible=usePageVisible();
  useEffect(()=>{if(!visible)return;let live=true;const poll=()=>api<{progress:ResourceProgress}>('/api/resources/maintenance').then(d=>{if(live)setProgress(d.progress);}).catch(e=>{if(live)setError(e.message);});void poll();const timer=setInterval(poll,700);return()=>{live=false;clearInterval(timer);};},[visible]);
  async function lookup(){setBusy(true);try{const next=await api<ResourceVersions>('/api/resources/versions'+(realm?'?realm='+realm:''));setVersions(next);setError('');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  async function command(op:string){setBusy(true);try{const result=await api<{progress?:ResourceProgress}&ResourceCleanup>('/api/resources/maintenance',{method:'POST',body:JSON.stringify({op,version:selected})});if(result.progress)setProgress(result.progress);if(op.startsWith('cleanup'))setCleanup(result);setError('');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  const running=progress&&['catalog','champions','assets'].includes(progress.phase);
  return <section className="resource-maintenance panel tpanel">
    <div className="tpanel-heading"><h2 className="tpanel-title">离线素材准备与维护</h2><p className="tpanel-note">按当前游戏版本查询官方静态素材目录。下载期间显示当前阶段的完成数；所有操作保留当前选择版本。素材更新和清理请在停播时进行。</p></div>
    <div className="resource-maintenance-controls"><label className="field"><span>区服目录</span><select aria-label="素材区服" value={realm} onChange={e=>setRealm(e.target.value)}><option value="">按游戏版本匹配 / 国服</option>{resourceRealms.map(r=><option key={r} value={r}>{r.toUpperCase()}</option>)}</select></label><button className="button" disabled={busy} onClick={()=>void lookup()}>查询官方版本</button><label className="field"><span>准备版本</span><input className="tpanel-mono" aria-label="素材准备版本" list="resource-version-options" value={selected} onChange={e=>setSelected(e.target.value)}/><datalist id="resource-version-options">{versions?.versions.map(v=><option key={v} value={v}/>)}</datalist></label>{versions?.recommended&&<button className="button" onClick={()=>setSelected(versions.recommended!)}>采用建议 {versions.recommended}</button>}<button className="button primary" disabled={busy||!!running||!/^\d+\.\d+\.\d+$/.test(selected)} onClick={()=>void command('prepare')}>准备离线素材</button></div>
    {versions&&<p className="tpanel-readout">{versions.detail}{versions.realmVersion?` · 区服目录 ${versions.realmVersion}`:''}</p>}
    {progress&&<div className="resource-progress" role="status" data-phase={progress.phase}><strong>{{idle:'待准备',catalog:'基础目录',champions:'英雄目录',assets:'静态图标',complete:'准备完成',error:'准备失败'}[progress.phase]}{progress.version?` · ${progress.version}`:''}</strong><progress value={progress.completed} max={Math.max(1,progress.total)}/><span className="tpanel-mono">{progress.completed} / {progress.total} · 待补齐 {progress.failed}</span><p>{progress.detail}</p></div>}
    <div className="resource-cleanup tpanel-divide"><h3 className="tpanel-subtitle">清理超过 14 天未使用的受管缓存</h3><p className="tpanel-note">保护当前制作版本、当前准备版本和随软件打包版本。未建立使用记录的旧缓存、上传素材和本地打包资源继续保留。</p><div className="tpanel-actions"><button className="button" disabled={busy||!!running} onClick={()=>void command('cleanup-preview')}>检查可清理缓存</button>{cleanup&&<><span className="tpanel-mono">{cleanup.removed?'已清理':'可清理'} {cleanup.files} 项 · {(cleanup.bytes/1024/1024).toFixed(2)} MB</span>{!cleanup.removed&&cleanup.files>0&&<button className="button danger" disabled={busy||!!running} onClick={()=>void command('cleanup')}>清理已过期缓存</button>}</>}</div></div>
    {error&&<p className="gl-callout" data-tone="error" role="alert">{error}</p>}
  </section>;
}
