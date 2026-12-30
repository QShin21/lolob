// Copies a published GitHub release to the download mirror used by the desktop updater,
// then downloads every file again through the public link and checks its SHA-256.
// usage: RELEASE_MIRROR_UPLOAD_URL=<share link with upload permission> node scripts/mirror-release.mjs <tag> [folder]
// The upload link is a credential: keep it in the environment or a repository secret.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, openAsBlob } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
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

const release = api(`${apiRoot}/releases/tags/${tag}`);
assert.equal(release.draft, false);
for (const asset of release.assets) assert.match(asset.digest ?? '', /^sha256:[\da-f]{64}$/, `Missing digest: ${asset.name}`);
const source = given ? path.resolve(given) : await mkdtemp(path.join(tmpdir(), 'guanlan-mirror-'));
try {
  if (!given) execFileSync('gh', ['release', 'download', tag, '--repo', repository, '--dir', source], { stdio: 'inherit', timeout: 60 * 60_000 });
  const present = await listing(tag);
  // The installer goes last: a client that finds it can rely on the rest of the folder.
  const assets = [...release.assets].sort((a, b) => Number(/\.exe$/i.test(a.name)) - Number(/\.exe$/i.test(b.name)));
  for (const asset of assets) {
    if (!present.has(asset.name)) {
      const file = path.join(source, asset.name);
      assert.equal((await stat(file)).size, asset.size, asset.name);
      assert.equal((await hashStream(createReadStream(file))).sha256, asset.digest.slice(7), `Local file differs: ${asset.name}`);
      await upload({ token, directory }, tag, file, asset.name);
    }
    await verify(tag, asset);
    console.log(`${present.has(asset.name) ? 'kept' : 'uploaded'} ${asset.name}`);
  }
} finally { if (!given) await rm(source, { recursive: true, force: true }); }
console.log(JSON.stringify({ status: 'passed', tag, assets: release.assets.length, folder: `${base}/d/${mirrorShare}/?p=/${tag}` }));
