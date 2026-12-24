import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const hash = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex');
test('the committed window helper was built from the committed source', async () => {
  const saved = JSON.parse(await readFile('scripts/bin/obs-projector-window.exe.json', 'utf8'));
  assert.equal(saved.sourceSha256, await hash('scripts/native/obs-projector-window.cpp'), '源码已变，请运行 native-helper 流程并提交产物');
  assert.equal(saved.executableSha256, await hash('scripts/bin/obs-projector-window.exe'));
});
