/** Splits what live platforms hand out: one long RTMP address, or a labelled server + key pasted together. */
export function splitStreamAddress(input: string): { server: string; key: string } | null {
  const match = /rtmps?:\/\/[^\s，,；;"'<>]+/i.exec(input);
  if (!match) return null;
  const address = match[0], rest = (input.slice(0, match.index) + '\n' + input.slice(match.index + address.length));
  // A key pasted alongside the address stands on its own, usually after a label.
  const labelled = /(?:推流码|串流密钥|直播码|推流密钥|密钥|stream\s*key|key)\s*[:：=]?\s*([^\s，；"'<>]{4,})/i.exec(rest)?.[1];
  if (labelled) return { server: address, key: labelled };
  const loose = rest.split(/\s+/).filter(token => token.length >= 8 && /^[\x21-\x7e]+$/.test(token) && !/[:：]$/.test(token));
  if (loose.length === 1) return { server: address, key: loose[0] };
  let url: URL;
  try { url = new URL(address); } catch { return null; }
  const at = address.indexOf('?'), path = at < 0 ? address : address.slice(0, at);
  const segments = url.pathname.split('/').filter(Boolean);
  // rtmp://host/app is a complete server; only a further segment (or a signed query) carries the key.
  if (segments.length < 2 || path.endsWith('/')) return null;
  const cut = path.lastIndexOf('/');
  return { server: address.slice(0, cut), key: address.slice(cut + 1) };
}
