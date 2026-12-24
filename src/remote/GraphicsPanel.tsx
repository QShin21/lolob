import { GraphicControls } from '../components/GraphicControls';
import { PlayerFeedSwitcher } from '../components/PlayerFeedSwitcher';
import type { PanelContext } from './DirectorPanels';

export default function GraphicsPanel({ ctx, onDirty }: { ctx: PanelContext; onDirty: (dirty: boolean) => void }) {
  return <div className="remote-form"><GraphicControls {...ctx} onDirty={onDirty}/><PlayerFeedSwitcher {...ctx}/></div>;
}
