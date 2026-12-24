import type { FromSlot, ToSlot } from '../../shared/remote';
import { SignalQueue, tuneOpus } from './rtc';

/** Runs inside an OBS browser source. It plays one commentator; OBS turns that into a mixer channel. */
const slot = new URLSearchParams(location.search).get('slot') ?? '1', token = location.hash.slice(1);
const player = new Audio(); player.autoplay = true;
let pc: RTCPeerConnection | undefined, attempt = 0;
function connect() {
  const socket = new WebSocket(`ws://${location.host}/ws/remote-slot?slot=${encodeURIComponent(slot)}&token=${encodeURIComponent(token)}`);
  const send = (message: FromSlot) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };
  let signals: SignalQueue | undefined;
  socket.onopen = () => { attempt = 0; };
  socket.onmessage = event => {
    const { data } = JSON.parse(event.data as string) as ToSlot;
    if (data.description?.type === 'offer') {
      pc?.close();
      const next = pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle' });
      next.ontrack = e => { player.srcObject = new MediaStream([e.track]); void player.play().catch(() => {}); };
      next.onicecandidate = e => send({ type: 'signal', data: { candidate: e.candidate ? e.candidate.toJSON() as Record<string, unknown> : null } });
      signals = new SignalQueue(next, async () => {
        const answer = await next.createAnswer();
        answer.sdp = tuneOpus(answer.sdp!, { maxaveragebitrate: 160000, useinbandfec: 1 });
        await next.setLocalDescription(answer);
        send({ type: 'signal', data: { description: { type: 'answer', sdp: next.localDescription!.sdp } } });
      }, () => {});
    }
    signals?.push(data);
  };
  // The voice keeps playing over the existing peer connection while the service link comes back.
  socket.onclose = () => setTimeout(connect, Math.min(5000, 500 * 2 ** attempt++));
}
connect();
