/** OBS fits the game into the programme without stretching or cropping it. All
 * coordinates here are in the same 1920 x 1080 space as the browser source. */
export type GameCaptureSize = { width: number; height: number };
export type GameRect = GameCaptureSize & { x: number; y: number };
const canvas = { width: 1920, height: 1080 };
// The opaque roster also hides the native scoreboard. Keep this height until a
// clean spectator capture confirms that a shorter table still covers it.
const stripHeight = 300.72;
const rosterWidth = 928, wideRosterWidth = 1264, feedWidth = 190, rosterGap = 22;
const corner = (canvas.width - rosterWidth - 2 * feedWidth) / 2;

/** OBS can report a 0x0 or 1x1 texture before hooking, or while minimised. */
export function captureSize(width: unknown, height: unknown): GameCaptureSize | undefined {
  if (typeof width !== 'number' || typeof height !== 'number' ||
      !Number.isInteger(width) || !Number.isInteger(height) ||
      width < 320 || height < 180 || width > 16384 || height > 16384 ||
      width < height || width > 4 * height) return;
  return { width, height };
}

/** `feeds` is false when no player pictures are shown; the roster then takes their space. */
export function gameLayout(source?: GameCaptureSize, feeds = true) {
  const size = captureSize(source?.width, source?.height) ?? canvas;
  const fit = Math.min(canvas.width / size.width, canvas.height / size.height);
  const width = size.width * fit, height = size.height * fit;
  const x = (canvas.width - width) / 2, y = (canvas.height - height) / 2;
  const game: GameRect = { x, y, width, height };
  // The native minimap scales with game HEIGHT. Preserve the original 288px
  // map plus 18px clearance even when there are black bars at both sides.
  const native = height / canvas.height;
  const reserve = corner * native;
  const available = width - 2 * reserve;
  const scale = Math.min(native, available / (feeds ? rosterWidth + 2 * feedWidth : rosterWidth));
  const tableWidth = feeds ? rosterWidth : Math.min(wideRosterWidth, Math.max(rosterWidth, available / scale - 2 * rosterGap));
  const left = (canvas.width - tableWidth * scale) / 2 - feedWidth * scale;
  const top = y + height - stripHeight * scale;
  const blue = { x: left, y: top, width: feedWidth * scale, height: stripHeight * scale };
  const red = { ...blue, x: canvas.width - left - blue.width };
  const roster = { ...blue, x: left + blue.width, width: tableWidth * scale };
  // The native camera-control panel occupies this corner, frame included. This
  // plate has to stay opaque and flush with both edges of the game.
  const patch = { x, y: y + height - 121 * native, width: Math.min((corner + 2) * native, (feeds ? blue.x : roster.x) - x), height: 121 * native };
  // A 16:9 container gives all roster fonts, icons and corners a single scale.
  const strip = { x: (canvas.width - canvas.width * scale) / 2, y: y + height - canvas.height * scale,
    width: canvas.width * scale, height: canvas.height * scale };
  /** Six items fit on one line only in the full-width table. */
  const wide = tableWidth >= 1200;
  return { game, reserve, scale, blue, red, roster, strip, patch, native, wide };
}

/** Express an OBS rectangle in the local coordinates of the HTML container. */
export function relativeRect(rect: GameRect, parent: GameRect = { ...canvas, x: 0, y: 0 }) {
  return {
    left: (rect.x - parent.x) / parent.width * 100 + '%',
    top: (rect.y - parent.y) / parent.height * 100 + '%',
    width: rect.width / parent.width * 100 + '%',
    height: rect.height / parent.height * 100 + '%',
  };
}
