import fs from 'node:fs';
import { mkdir, readFile, writeFile, readdir, stat, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'esbuild';
import sharp from 'sharp';
import { tsImport } from 'tsx/esm/api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const output = path.join(root, 'release', pkg.version);
const buildRoot = path.join(root, 'build');
const evidence = path.join(root, 'verification-output', `release-${pkg.version}`);
await mkdir(buildRoot, { recursive: true });
await mkdir(evidence, { recursive: true });
function run(script, args = []) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, stdio: 'inherit', windowsHide: true, timeout: 180000 });
  if (result.error || result.status !== 0) throw new Error(`Release 构建未完成：${path.basename(script)} (${result.status ?? result.error?.code})`);
}
const digest = async file => { const hash = createHash('sha256'); for await (const part of fs.createReadStream(file)) hash.update(part); return hash.digest('hex'); };
function git(args) { const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }); if (result.status !== 0) throw new Error('无法读取 Release 源码版本'); return result.stdout.trim(); }

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('请在 Windows x64 上构建此 Release。');
run(path.join(root, 'scripts', 'ensure-electron.cjs'));
await require('./ensure-obs.cjs').ensureObs({ onProgress: console.log });
require('./build-obs-projector-helper.cjs').ensureProjectorHelper();
await require('./build-audio-bridge.cjs').ensureAudioBridge();
await require('./ensure-vbcable.cjs').ensureVbCable();
run(path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), ['--noEmit']);
run(path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), ['build']);
// The pages for remote guests are a second build into the same folder.
run(path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), ['build', '--mode', 'remote']);
for (const page of ['remote.html', 'remote-engine.html', 'remote-slot.html']) if (!fs.existsSync(path.join(root, 'dist', page))) throw new Error(`远端页面未生成：${page}`);
const serviceBundle = await bundle({ entryPoints: [path.join(root, 'server/index.ts')], outfile: path.join(buildRoot, 'service/index.mjs'), bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22', sourcemap: false, legalComments: 'eof', metafile: true });
if (Object.keys(serviceBundle.metafile.inputs).some(file => /(?:test-support|\.test\.[cm]?[jt]sx?$)/.test(file))) throw new Error('测试文件进入服务打包输入，已阻止发布。');
const runtimeImports = [...new Set(Object.values(serviceBundle.metafile.outputs).flatMap(output => output.imports).filter(item => item.external && !item.path.startsWith('node:')).map(item => item.path.startsWith('@') ? item.path.split('/').slice(0, 2).join('/') : item.path.split('/')[0]))];
for (const dependency of runtimeImports) if (!pkg.dependencies?.[dependency]) throw new Error(`Release 运行时依赖 ${dependency} 尚未列入 dependencies，请先修复后再打包。`);

const builderConfig = require('../electron-builder.cjs');
// Generate the Windows application icon from the committed brand masters.
await (await import('./build-brand-assets.mjs')).writeBuildResources(buildRoot);

const obsRelease = require('./obs-runtime.json');
const licenseRoot = path.join(buildRoot, 'third-party');
await mkdir(licenseRoot, { recursive: true });
const sourceArchive = path.join(licenseRoot, `OBS-Studio-${obsRelease.version}-Sources.tar.gz`);
if (!fs.existsSync(sourceArchive) || await digest(sourceArchive) !== obsRelease.sourceSha256) {
  console.log('准备随包分发的同版本 OBS 完整对应源码。');
  const response = await fetch(obsRelease.sourceUrl, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`OBS 对应源码下载失败 (${response.status})`);
  const temporary = `${sourceArchive}.partial`;
  const { pipeline } = await import('node:stream/promises');
  await pipeline(response.body, fs.createWriteStream(temporary));
  if (await digest(temporary) !== obsRelease.sourceSha256) throw new Error('OBS 完整对应源码校验失败');
  fs.renameSync(temporary, sourceArchive);
}
await copyFile(path.join(root, 'third-party/OBS-COPYING'), path.join(licenseRoot, 'OBS-COPYING'));
await copyFile(path.join(root, 'THIRD_PARTY_OBS.md'), path.join(licenseRoot, 'THIRD_PARTY_OBS.md'));
await copyFile(path.join(root, 'THIRD_PARTY_AUDIO.md'), path.join(licenseRoot, 'THIRD_PARTY_AUDIO.md'));
await copyFile(path.join(root, 'THIRD_PARTY_REPLAY.md'), path.join(licenseRoot, 'THIRD_PARTY_REPLAY.md'));
const audioSources = path.join(licenseRoot, 'GuanLan-Audio-Source');
await mkdir(audioSources, { recursive: true });
await mkdir(path.join(audioSources, 'scripts/native'), { recursive: true });
for (const file of ['audio-endpoints.hpp', 'audio-device-tool.cpp', 'obs-audio-bridge.cpp', 'riftcast-audio.lua']) await copyFile(path.join(root, 'scripts/native', file), path.join(audioSources, 'scripts/native', file));
await copyFile(path.join(root, 'scripts/build-audio-bridge.cjs'), path.join(audioSources, 'scripts/build-audio-bridge.cjs'));
await copyFile(path.join(root, 'scripts/obs-runtime.json'), path.join(audioSources, 'scripts/obs-runtime.json'));
await copyFile(path.join(root, 'third-party/OBS-COPYING'), path.join(audioSources, 'COPYING'));
await writeFile(path.join(audioSources, 'BUILDING.md'), '# Build the GUANLAN audio components\n\nInstall Windows x64 Node.js and a MinGW-w64 g++ compiler (the release uses Strawberry C toolchain). Extract the unmodified OBS Studio 32.2.2 Windows x64 runtime to runtime/obs-studio. Place the matching OBS-Studio-32.2.2-Sources.tar.gz included beside this source directory in build/third-party, or let the script download the pinned official source archive. Keep this directory layout and run node scripts/build-audio-bridge.cjs. RIFTCAST_CXX can name the compiler executable; gendef.exe and dlltool.exe must be in its directory. The script extracts the exact headers, generates an import library from the official obs.dll, compiles both native programs and checks their source and binary SHA-256. It copies only the owned extension into the portable runtime. The OBS runtime marker is normally created by scripts/ensure-obs.cjs in the full GUANLAN source repository; for an independent component build provide its owner/version/archiveSha256/files marker from the supplied runtime.\n');
const sources = {};
for (const file of git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean)) {
  if (fs.existsSync(path.join(root, file)) && fs.statSync(path.join(root, file)).isFile()) sources[file] = await digest(path.join(root, file));
}
const manifest = { product: builderConfig.productName, version: pkg.version, platform: 'Windows x64', builtAt: new Date().toISOString(), sourceRevision: git(['rev-parse', 'HEAD']), workingTreeDirty: Boolean(git(['status', '--porcelain'])), sourceDigest: createHash('sha256').update(JSON.stringify(sources)).digest('hex'), electronVersion: require('electron/package.json').version, obsVersion: obsRelease.version, runtimeImports, sourceFiles: sources };
await writeFile(path.join(buildRoot, 'release-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
const { build } = require('electron-builder');
await build({ config: { ...builderConfig, extraMetadata: { riftcastRelease: { builtAt: manifest.builtAt, sourceRevision: manifest.sourceRevision, workingTreeDirty: manifest.workingTreeDirty, sourceDigest: manifest.sourceDigest } } }, publish: 'never' });
const { builtinStyleArchive } = await tsImport('../server/style-packs.ts', import.meta.url);
const { BUILTIN_RUNTIME_STYLES } = await tsImport('../shared/style-packs.ts', import.meta.url);
for (const pack of BUILTIN_RUNTIME_STYLES) await writeFile(path.join(output, `GuanLan-${pkg.version}-${pack.id}.riftstyle.zip`), builtinStyleArchive(pack));
run(path.join(root,'scripts/export-draft-art.mjs'),[output]);
await (await import('./build-relay.mjs')).buildRelay(output, pkg.version);
const manualAsset = `GuanLan-${pkg.version}-User-Manual.pdf`;
// Reader-only updates reuse the reviewed PDF byte for byte.
const manualVersion = pkg.version === '2.1.1' ? '2.1.0' : ['2.4.1', '2.4.2'].includes(pkg.version) ? '2.4.0' : pkg.version;
await copyFile(path.join(root, 'docs', `user-manual-${manualVersion}`, `观澜-${manualVersion}-用户使用手册.pdf`), path.join(output, manualAsset));
const artifacts = [];
for (const name of (await readdir(output)).sort()) {
  if (name !== manualAsset && !/\.(exe|zip|blockmap)$/.test(name)) continue;
  const file = path.join(output, name);
  artifacts.push({ name, bytes: (await stat(file)).size, sha256: await digest(file) });
}
await writeFile(path.join(output, 'release-manifest.json'), JSON.stringify({ ...manifest, artifacts }, null, 2) + '\n');
await writeFile(path.join(output, 'SHA256SUMS.txt'), artifacts.map(file => `${file.sha256}  ${file.name}`).join('\n') + '\n');
await copyFile(path.join(root, 'docs', `Windows-Release-${pkg.version}.md`), path.join(output, '使用说明.md'));
await writeFile(path.join(evidence, 'build-report.json'), JSON.stringify({ status: 'passed', ...manifest, artifacts }, null, 2) + '\n');
console.log(JSON.stringify({ version: pkg.version, output, artifacts }, null, 2));
