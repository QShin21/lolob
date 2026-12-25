export const quickFormats = ['BO1', 'BO3', 'BO5', 'BO7'] as const;
const normalized = (name: string) => name.normalize('NFC').trim().toLowerCase();
export const sameTeamName = (a: string, b: string) => !!normalized(a) && normalized(a) === normalized(b);
/** A short on-screen tag: initials for spaced Latin names, otherwise the first characters. */
export function teamTag(name: string): string {
  const clean = name.normalize('NFC').trim(), words = clean.split(/\s+/);
  if (/^[\x20-\x7e]+$/.test(clean)) return (words.length > 1 ? words.map(w => w[0]).join('') : clean.slice(0, 4)).toUpperCase().slice(0, 12);
  return [...clean.replace(/\s+/g, '')].slice(0, 4).join('');
}
