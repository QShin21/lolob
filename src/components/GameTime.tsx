import { usePageVisible } from '../ui/keep-alive';
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { BroadcastState } from '../../shared/types';
import { DisplayGameClock, displayClockInput } from '../../shared/game-clock';
import { time } from '../lib';

const GameClockConnection = createContext(true);
export const GameClockConnectionProvider = GameClockConnection.Provider;

export function useGameClock(state: BroadcastState, smooth = false): number {
  const connected = useContext(GameClockConnection);
  const controller = useRef<DisplayGameClock | null>(null);
  if (!controller.current) controller.current = new DisplayGameClock();
  const input = displayClockInput(state, connected);
  const signature = JSON.stringify(input);
  const quantize = (time: number) => smooth ? Math.round(time * 20) / 20 : Math.floor(time);
  const [seconds, setSeconds] = useState(() => quantize(input.time));
  useEffect(() => {
    controller.current!.update(input, performance.now(), Date.now());
    setSeconds(quantize(controller.current!.read(performance.now())));
  }, [signature]);
  const visible = usePageVisible();
  useEffect(() => {
    if (!visible) return;
    const read = () => setSeconds(quantize(controller.current!.read(performance.now())));
    read(); const timer = window.setInterval(read, 50);
    return () => window.clearInterval(timer);
  }, [smooth, visible]);
  return seconds;
}

/** A text-only component keeps existing clock typography and avoids rerendering the whole HUD. */
export function GameTime({ state }: { state: BroadcastState }) {
  return <>{time(useGameClock(state))}</>;
}

/** The smooth clock of one overlay. A tick reaches only the values that read it, never the overlay around them. */
export class LiveClock {
  private controller = new DisplayGameClock();
  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setInterval>;
  resting = false;
  constructor(public now: number) {}
  update(input: Parameters<DisplayGameClock['update']>[0]) { this.controller.update(input, performance.now(), Date.now()); this.tick(); }
  tick = () => {
    if (this.resting) return;
    this.now = Math.round(this.controller.read(performance.now()) * 20) / 20;
    for (const listener of [...this.listeners]) listener();
  };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener); this.timer ??= setInterval(this.tick, 50);
    return () => { this.listeners.delete(listener); if (!this.listeners.size) { clearInterval(this.timer); this.timer = undefined; } };
  };
}
export function useLiveClock(state: BroadcastState): LiveClock {
  const connected = useContext(GameClockConnection), visible = usePageVisible();
  const input = displayClockInput(state, connected), clock = useRef<LiveClock | null>(null);
  clock.current ??= new LiveClock(Math.round(input.time * 20) / 20);
  useEffect(() => { clock.current!.update(input); }, [JSON.stringify(input)]);
  useEffect(() => { clock.current!.resting = !visible; clock.current!.tick(); }, [visible]);
  return clock.current;
}
const idle = () => () => {};
/** Reads one plain value from the clock; the component renders again only when that value changes. */
export function useClockValue<T extends string | number | boolean | null | undefined>(clock: LiveClock | undefined, read: (time: number) => T): T {
  const value = () => read(clock?.now ?? 0);
  return useSyncExternalStore(clock?.subscribe ?? idle, value, value);
}
