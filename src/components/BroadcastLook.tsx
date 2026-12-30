import { Camera, LayoutTemplate, Radio, Eye, PictureInPicture2 } from 'lucide-react';
import { styleRef } from '../../shared/style-packs';
import { pairHasPicture } from '../../shared/player-feeds';
import type { StateContext } from '../../shared/types';
import './broadcast-look.css';

export function BroadcastLook({state,send,notify,overlay = state.overlay,onOverlayChange}:StateContext & {overlay?:StateContext['state']['overlay'];onOverlayChange?:(patch:Partial<StateContext['state']['overlay']>)=>void}) {
  return <section className="director-look" aria-label="转播风格">
    <div className="look-heading"><LayoutTemplate size={16}/><div><strong>转播视觉</strong><span>赛前 / BP / 局内 / 赛后共用</span></div></div>
    <div className="look-identity">
      <i className="look-identity-mark" aria-hidden="true">A</i>
      <div><strong>{styleRef(state.overlay.stylePack).name}</strong><span>场景库内管理与导入 · TAKE 后上节目</span></div>
      <small>STYLE PACK V1</small>
    </div>
    <div className="look-toggles">{([{key:'scoreboard',name:'顶部计分板',icon:Radio},{key:'players',name:'底部五行计分板',icon:Eye},{key:'playerFeedsEnabled',name:'选手画面栏',icon:Camera},{key:'ticker',name:'公告字幕',icon:PictureInPicture2}] as const).map(v=><button aria-pressed={!!overlay[v.key]} className={overlay[v.key]?'enabled':''} key={v.key} onClick={()=>{const patch={[v.key]:!overlay[v.key]};if(v.key==='playerFeedsEnabled'&&patch[v.key]&&!pairHasPicture(state))notify('选手画面栏已开启，但当前对位没有照片或摄像头，配置素材或切换其他分路后才会显示','warning');if(onOverlayChange)onOverlayChange(patch);else void send({type:'set-overlay',patch}).catch(()=>{});}}><v.icon size={14}/>{v.name}<span>{overlay[v.key]?'ON':'OFF'}</span></button>)}</div>
  </section>;
}
