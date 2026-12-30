import { usePageVisible } from '../ui/keep-alive';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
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
