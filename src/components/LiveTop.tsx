import type { BroadcastState, Side } from '../../shared/types';
import { getTeam } from '../lib';
import { FitName } from './FitName';
import './hud.css';
import './live-top.css';

export const seriesWinsNeeded = (format: string) => Math.min(5, Math.floor((Number(format.match(/\d+/)?.[0]) || 3) / 2) + 1);
/** Extend only the empty ends of the native spectator scoreboard. */
export function LiveTop({ state }: { state: BroadcastState }) {
  const needed = seriesWinsNeeded(state.match.format);
  return <section className="lt-native-extension hud" aria-label="队名与系列赛胜场">
    {(['blue', 'red'] as Side[]).map(side => <div key={side} className={`lt-native-team ${side}`}>
      <FitName className="hud-centered lt-tag">{getTeam(state, side)?.tag || (side === 'blue' ? 'BLUE' : 'RED')}</FitName>
      <span aria-label={`${side === 'blue' ? '蓝方' : '红方'}系列赛 ${state.match[`${side}Score`]} 胜`}>
        {Array.from({ length: needed }, (_, i) => <i key={i} className={i < state.match[`${side}Score`] ? 'won' : ''} />)}
      </span>
    </div>)}
  </section>;
}
