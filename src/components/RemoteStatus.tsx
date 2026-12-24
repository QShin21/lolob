import { remoteHealth, useRemoteHost } from './useRemoteHost';

/** Shown only while remote collaboration runs. */
export function RemoteStatus({ open }: { open: () => void }) {
  const remote = useRemoteHost();
  if (!remote?.enabled) return null;
  const { tone, label, detail } = remoteHealth(remote);
  return <button className="control-remote" data-tone={tone} title={`${detail} · 打开远端协作`} onClick={open}><i className={`status-dot ${tone}`}/>{label}</button>;
}
