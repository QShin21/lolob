import { useEffect, useRef, useState } from 'react';
import { ListChecks, Download, FileText, X } from 'lucide-react';
import type { StateContext } from '../../shared/types';
import { ReadinessPanel, type GuideNavigate } from './NextStep';
import type { DesktopUpdateAction, DesktopUpdateStatus } from '../../shared/app-operations';
import { localDiagnosticReport } from '../../shared/app-operations';
import { version } from '../../package.json';
import './app-operations.css';

type Panel='report'|'update'|'guide';
const tutorialKey='riftcast-first-device-guide-v1';
export function openAppOperation(panel:Panel){window.dispatchEvent(new CustomEvent('riftcast:app-operation',{detail:panel}));}
export function AppOperations(ctx:StateContext&{onNavigate:GuideNavigate}){
  const {state}=ctx;
  const [panel,setPanel]=useState<Panel|null>(null),[guidePrompt,setGuidePrompt]=useState(false),[report,setReport]=useState(''),[message,setMessage]=useState(''),[update,setUpdate]=useState<DesktopUpdateStatus>(),[busy,setBusy]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{try{setGuidePrompt(localStorage.getItem(tutorialKey)!=='done');}catch{setGuidePrompt(true);}const listener=(event:Event)=>{const next=(event as CustomEvent).detail;if(['report','update','guide'].includes(next)){setPanel(next);setMessage('');}};window.addEventListener('riftcast:app-operation',listener);return()=>window.removeEventListener('riftcast:app-operation',listener);},[]);
  useEffect(()=>{if(panel){dialog.current?.showModal();if(panel==='report')setReport(localDiagnosticReport(state,version));}else dialog.current?.close();},[panel]);
  useEffect(()=>{if(panel!=='update'||!window.riftcastDesktop?.update)return;let live=true;const poll=()=>window.riftcastDesktop!.update('status').then(s=>{if(live)setUpdate(s);}).catch(e=>{if(live)setMessage(e.message);});void poll();const timer=setInterval(poll,500);return()=>{live=false;clearInterval(timer);};},[panel]);
  function finish(){try{localStorage.setItem(tutorialKey,'done');}catch{/* This device can retry on next launch. */}setGuidePrompt(false);setPanel(null);}
  async function command(action:DesktopUpdateAction){setBusy(true);setMessage('');try{setUpdate(await window.riftcastDesktop!.update(action));}catch(e){setMessage((e as Error).message);}finally{setBusy(false);}}
  function saveReport(){const url=URL.createObjectURL(new Blob([report],{type:'application/json;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=`GuanLan-diagnostic-${new Date().toISOString().replace(/[:.]/g,'-')}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);setMessage('已保存本机报告，请核对内容后自行发送');}
  const running=update&&['checking','downloading','verifying'].includes(update.phase);
  return <>
    {guidePrompt&&<aside className="first-device-guide" aria-label="开播准备提示"><button className="first-guide-open" onClick={()=>openAppOperation('guide')}><ListChecks size={16}/><span>开播准备</span></button><button className="first-guide-dismiss" aria-label="不再提示" title="不再提示" onClick={finish}><X size={16}/></button></aside>}
    <dialog className="app-operation-dialog" ref={dialog} onCancel={()=>setPanel(null)} onClose={()=>setPanel(null)} aria-label={panel==='report'?'本机故障报告':panel==='update'?'应用版本与下载':'开播准备'}>
      <header><h2>{panel==='report'?<><FileText size={18} aria-hidden="true"/>本机故障报告</>:panel==='update'?<><Download size={18} aria-hidden="true"/>应用版本与下载</>:<><ListChecks size={18} aria-hidden="true"/>开播准备</>}</h2><button className="button" onClick={()=>setPanel(null)}>关闭</button></header>
      {panel==='report'&&<><p>报告只包含版本、连接状态、当前阶段和数据数量，排除账号、选手姓名、路径、日志、令牌与推流配置。先查看内容，再保存或复制给维护人员。</p><textarea aria-label="脱敏故障报告内容" readOnly value={report}/><div className="app-operation-actions"><button className="button primary" onClick={saveReport}>保存报告到本机</button><button className="button" onClick={()=>void navigator.clipboard.writeText(report).then(()=>setMessage('已复制，可核对后自行发送'),()=>setMessage('复制失败，请选择内容或保存到本机'))}>复制报告</button><button className="button" onClick={()=>setReport(localDiagnosticReport(state,version))}>重新生成</button></div></>}
      {panel==='guide'&&<ReadinessPanel {...ctx} onClose={finish}/>}
      {panel==='update'&&<><p>当前版本 {update?.currentVersion||version} · 正式发布：QShin21/lolob</p>{window.riftcastDesktop?.update?<><div className="app-operation-actions"><button className="button primary" disabled={busy||!!running} onClick={()=>void command('update')}>{update?.phase==='ready'?'立即安装更新':'检查并更新'}</button>{running&&<button className="button" disabled={busy} onClick={()=>void command('cancel')}>取消操作</button>}{update?.phase==='ready'&&<button className="button" onClick={()=>void command('show-file')}>在下载目录中显示</button>}</div>{update&&<div className="app-update-status" role="status"><strong>{update.detail}</strong>{update.release&&<span>{update.release.name} · {(update.total/1024/1024).toFixed(2)} MB</span>}{['downloading','verifying','ready'].includes(update.phase)&&<><progress value={update.received} max={Math.max(1,update.total)}/><span>{(update.received/1024/1024).toFixed(2)} / {(update.total/1024/1024).toFixed(2)} MB</span></>}{update.path&&<code>{update.path}</code>}</div>}<p>点击后自动检查、下载并验证安装包，安装版将关闭导播、完成更新并重新启动；便携版会打开安装程序。请先停止推流、录制和节目输出。</p></>:<p>请在观澜桌面窗口中检查与安装更新。</p>}</>}
      {message&&<p role="status">{message}</p>}
    </dialog>
  </>;
}
