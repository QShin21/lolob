// Facts about the version in package.json, shared by the build and publish steps.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parts = value => value.split('.').map(Number);
const compare = (a, b) => parts(a).reduce((order, part, i) => order || part - parts(b)[i], 0);

export const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
/** The newest PDF up to this version; releases without manual changes reuse it unchanged. */
export const manualVersion = readdirSync(path.join(root, 'docs')).map(name => name.match(/^user-manual-(\d+\.\d+\.\d+)$/)?.[1])
  .filter(value => value && compare(value, version) <= 0).sort(compare).at(-1);
export const manualSource = `docs/user-manual-${manualVersion}/观澜-${manualVersion}-用户使用手册.pdf`;
export const notesSource = `docs/Windows-Release-${version}.md`;
export const prefix = `GuanLan-${version}`;
export const setupName = `RiftCast-${version}-Setup-x64.exe`;
export const portableName = `${prefix}-Windows-x64.zip`;
export const manualName = `${prefix}-User-Manual.pdf`;
export const artifactNames = [
  setupName, `${setupName}.blockmap`, portableName, manualName,
  ...JSON.parse(readFileSync(path.join(root, 'shared/style-pack-catalog.json'), 'utf8')).entries.map(entry => `${prefix}-${entry.manifest.id}.riftstyle.zip`),
  ...['Compact', 'Expanded', 'LockReveal'].map(label => `${prefix}-Draft-Art-${label}.zip`),
  ...['Windows-x64', 'Linux-x64', 'Linux-arm64'].map(target => `${prefix}-Relay-${target}.zip`),
];
