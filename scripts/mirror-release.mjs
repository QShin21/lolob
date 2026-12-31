// Copies the installer of a release to the download mirror used by the desktop updater,
// then downloads it again through the public link and checks its SHA-256.
// Only the installer goes there: the updater needs nothing else. GitHub keeps the complete set of files.
// usage: RELEASE_MIRROR_UPLOAD_URL=<share link with upload permission> node scripts/mirror-release.mjs <tag> [folder]
// With a build folder it runs before the GitHub release exists; without one it copies the published release.
// The upload link is a credential: keep it in the environment or a repository secret.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, openAsBlob } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { api, apiRoot, repository } from './release-api-093.mjs';

const { mirrorHost, mirrorShare } = createRequire(import.meta.url)('../electron/update-service.cjs');
const base = `https://${mirrorHost}`;
const hashStream = async stream => {
  const hash = createHash('sha256'); let bytes = 0;
  for await (const chunk of stream) { hash.update(chunk); bytes += chunk.length; }
  return { bytes, sha256: hash.digest('hex') };
};
const getJson = async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  assert.ok(response.ok, `Mirror request failed (HTTP ${response.status})`);
  return response.json();
};
async function listing(folder) {
  const root = await getJson(`${base}/api/v2.1/share-links/${mirrorShare}/dirents/?path=/`);
  if (!root.dirent_list.some(entry => entry.is_dir && entry.folder_name === folder)) return new Map();
  const inside = await getJson(`${base}/api/v2.1/share-links/${mirrorShare}/dirents/?path=${encodeURIComponent(`/${folder}/`)}`);
  return new Map(inside.dirent_list.filter(entry => !entry.is_dir).map(entry => [entry.file_name, entry.size]));
}
async function verify(folder, asset) {
  const url = `${base}/d/${mirrorShare}/files/?p=${encodeURIComponent(`/${folder}/${asset.name}`)}&dl=1`;
  const response = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) });
  assert.ok(response.ok && response.body, `${asset.name}: HTTP ${response.status}`);
  assert.deepEqual(await hashStream(response.body), { bytes: asset.size, sha256: asset.digest.slice(7) }, `Mirror copy differs: ${asset.name}`);
}
async function upload(share, folder, file, name) {
  const { upload_link: target } = await getJson(`${base}/api/v2.1/share-links/${share.token}/upload/?path=/`);
  assert.equal(new URL(target).host, mirrorHost, 'Unexpected upload host');
  const form = new FormData();
  form.append('parent_dir', share.directory);
  form.append('relative_path', folder);
  form.append('file', await openAsBlob(file), name);
  const response = await fetch(`${target}?ret-json=1`, { method: 'POST', body: form, signal: AbortSignal.timeout(20 * 60_000) });
  assert.ok(response.ok, `${name}: upload failed (HTTP ${response.status}) ${(await response.text()).slice(0, 200)}`);
}

const [tag, given] = process.argv.slice(2);
assert.match(tag ?? '', /^v\d+\.\d+\.\d+$/, 'Usage: mirror-release.mjs <tag> [folder]');
const link = new URL(process.env.RELEASE_MIRROR_UPLOAD_URL ?? 'missing:');
const token = link.pathname.match(/^\/d\/([\da-f]{20})\/?$/)?.[1];
assert.ok(link.protocol === 'https:' && link.host === mirrorHost && token, 'RELEASE_MIRROR_UPLOAD_URL must be the share link with upload permission');
const page = await (await fetch(`${base}/d/${token}/`, { signal: AbortSignal.timeout(30_000) })).text();
const directory = page.match(/dirPath: '([^'\\]+)'/)?.[1];
assert.ok(/canUpload: true/.test(page) && directory, 'This share link does not allow uploads');

const name = `RiftCast-${tag.slice(1)}-Setup-x64.exe`;
let source = given && path.resolve(given), asset;
if (source) {
  const sums = await readFile(path.join(source, 'SHA256SUMS.txt'), 'utf8');
  const sha256 = sums.split('\n').map(line => line.split('  ')).find(([, file]) => file === name)?.[0];
  assert.match(sha256 ?? '', /^[\da-f]{64}$/, `SHA256SUMS.txt does not list ${name}`);
  asset = { name, size: (await stat(path.join(source, name))).size, digest: `sha256:${sha256}` };
} else {
  const release = api(`${apiRoot}/releases/tags/${tag}`);
  assert.equal(release.draft, false);
  asset = release.assets.find(item => item.name === name);
  assert.match(asset?.digest ?? '', /^sha256:[\da-f]{64}$/, `The release has no verified ${name}`);
}
const kept = (await listing(tag)).has(name);
try {
  if (!kept) {
    if (!source) {
      source = await mkdtemp(path.join(tmpdir(), 'guanlan-mirror-'));
      execFileSync('gh', ['release', 'download', tag, '--repo', repository, '--pattern', name, '--dir', source], { stdio: 'inherit', timeout: 60 * 60_000 });
    }
    const file = path.join(source, name);
    assert.deepEqual(await hashStream(createReadStream(file)), { bytes: asset.size, sha256: asset.digest.slice(7) }, `Local file differs: ${name}`);
    await upload({ token, directory }, tag, file, name);
  }
  await verify(tag, asset);
} finally { if (!given && source) await rm(source, { recursive: true, force: true }); }
console.log(JSON.stringify({ status: 'passed', tag, installer: name, uploaded: !kept, folder: `${base}/d/${mirrorShare}/?p=/${tag}` }));
