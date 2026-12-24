import { useState } from 'react';
import { RundownTask, type TaskContext } from '../components/ProductionDesk';
import type { PanelContext } from './DirectorPanels';

/** The workbench's own rundown, driven through the remote connection. */
export default function RundownPanel({ ctx }: { ctx: PanelContext }) {
  const [busy, setBusy] = useState(false);
  const run: TaskContext['run'] = async work => { if (busy) return; setBusy(true); try { await work(); } catch { /* reported by send */ } finally { setBusy(false); } };
  return <fieldset className="task-fieldset" disabled={!ctx.connected}><RundownTask {...ctx} status={null} engine={null} busy={busy} host={false} canOutput={false} run={run} command={command => void run(() => ctx.send({ type: 'production', command }))} obs={() => {}}/></fieldset>;
}
