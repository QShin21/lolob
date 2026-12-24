// Cross-compiles the relay program and packs one ZIP per machine type.
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import archiver from 'archiver';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = [['windows', 'amd64', 'Windows-x64'], ['linux', 'amd64', 'Linux-x64'], ['linux', 'arm64', 'Linux-arm64']];

export async function buildRelay(output, version) {
  const work = await mkdtemp(path.join(os.tmpdir(), 'guanlan-relay-build-'));
  try {
    await mkdir(output, { recursive: true });
    for (const [GOOS, GOARCH, label] of targets) {
      const name = GOOS === 'windows' ? 'guanlan-relay.exe' : 'guanlan-relay', binary = path.join(work, `${label}-${name}`);
      const result = spawnSync('go', ['build', '-trimpath', '-buildvcs=false', '-ldflags', `-s -w -X main.version=${version}`, '-o', binary, '.'],
        { cwd: path.join(root, 'relay'), stdio: 'inherit', windowsHide: true, timeout: 300000, env: { ...process.env, GOOS, GOARCH, CGO_ENABLED: '0' } });
      if (result.error || result.status !== 0) throw new Error(`中转程序编译失败（${label}），请确认已安装 Go 1.27`);
      const archive = archiver('zip', { zlib: { level: 9 } }), folder = `guanlan-relay-${version}`;
      const written = pipeline(archive, createWriteStream(path.join(output, `GuanLan-${version}-Relay-${label}.zip`)));
      // The executable bit survives unzip on Linux.
      archive.file(binary, { name: `${folder}/${name}`, mode: 0o755 });
      archive.file(path.join(root, 'relay/README.md'), { name: `${folder}/部署说明.md`, mode: 0o644 });
      await archive.finalize(); await written;
    }
  } finally { await rm(work, { recursive: true, force: true }); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await buildRelay(path.resolve(process.argv[2]), process.argv[3]);
