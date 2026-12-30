import { createContext, useContext, useRef, type ReactNode } from 'react';

const PageVisible = createContext(true);
/** False inside a page or settings section that stays mounted but is not on screen; timers that only refresh the view can rest. */
export const usePageVisible = () => useContext(PageVisible);

/**
 * Keeps a page, its unsaved input and its scroll position mounted while hidden, without rendering it for every
 * new sample. It renders once when it is hidden, then again with the latest state as soon as it is shown.
 */
export function KeepAlive({ active, className, children }: { active: boolean; className: string; children: ReactNode }) {
  const visible = useContext(PageVisible) && active;
  const kept = useRef(children), shown = useRef(active);
  if (active || shown.current) kept.current = children;
  shown.current = active;
  return <div className={className} hidden={!active}><PageVisible.Provider value={visible}>{kept.current}</PageVisible.Provider></div>;
}
