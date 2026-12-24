import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { patchSettings, RemoteAccess } from './remote-access';
import { defaultRemoteSettings, REMOTE_MAX_LINKS, REMOTE_MAX_ONLINE } from '../shared/remote';

async function setup(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), 'gateway-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const access = new RemoteAccess(dir);
  const create = (preset = 'subtitle') => access.create({ name: '客席', preset });
  const token = (id: string) => access.url(id, 'https://entry/')!.split('#')[1];
  return { dir, access, create, token };
}

test('one-time device binding survives restart without exposing invitations', async t => {
  const { dir, access, create, token } = await setup(t);
  const id = await create(), invitation = token(id);
  assert.match(invitation, /^[\w-]{16}\.[\w-]{43}$/);
  const login = (device?: string) => access.login('A', invitation, device, new Set());
  const first = await login();
  assert.match(first.device!, /^[\w-]{43}$/);
  access.confirm(id);
  assert.equal((await login()).code, 'bound-elsewhere');
  assert.equal((await login('x')).code, 'bound-elsewhere');
  const again = await login(first.device);
  assert.equal(again.device, undefined);
  assert.equal(again.id, id);
  for (const bad of ['other.secret', id + '.bad', invitation + '.more']) {
    assert.equal((await access.login('B', bad, first.device, new Set())).code, 'bad-link');
  }
  const file = path.join(dir, 'remote-access.json');
  const text = await readFile(file, 'utf8');
  for (const secret of [invitation.split('.')[1], first.device!, first.assetKey!]) assert.ok(!text.includes(secret));
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  const restored = new RemoteAccess(dir);
  await restored.load();
  assert.equal(restored.url(id, 'https://entry'), undefined);
  assert.equal((await restored.login('A', invitation, first.device, new Set())).id, id);
  access.disconnect(first.assetKey!, 1);
  assert.equal(access.validAsset(first.assetKey!, 60000), true);
  assert.equal(access.validAsset(first.assetKey!, 60001), false);
  await access.revoke(id, true);
  assert.ok(!access.validAsset(again.assetKey!));
  assert.equal((await login(first.device)).code, 'bad-link');
  assert.ok((await access.login('B', token(id), undefined, new Set())).device);
});

test('air implies voice, reuses lowest free slot, limits links and online without binding overflow', async t => {
  const { access, create, token } = await setup(t);
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push(await create('commentator'));
  await assert.rejects(create('commentator'), /节目声音通道已满，最多 4 位解说/);
  await access.edit(ids[1], { capabilities: [] });
  await access.revoke(ids[3], false);
  const fresh = await create();
  await access.edit(fresh, { capabilities: ['air'] });
  assert.deepEqual(access.link(fresh).capabilities, ['voice','air']);
  assert.equal(access.link(fresh).slot, 2);
  assert.equal(access.link(await create('commentator')).slot, 4);
  while (access.current.links.length < REMOTE_MAX_LINKS) await create();
  await assert.rejects(create(), /数量已满/);
  const online = new Set(access.current.links.slice(0, REMOTE_MAX_ONLINE).map(l => l.id));
  const id = access.current.links.at(-1)!.id;
  assert.equal((await access.login('A', token(id), undefined, online)).code, 'full');
  assert.ok(!access.link(id).deviceHash);
  assert.ok((await access.login('A', token(ids[0]), undefined, online)).device);
});

test('noise from one address is limited for 60s and never holds back a valid link', async t => {
  const { access, create, token } = await setup(t);
  const one = token(await create()), two = token(await create());
  const login = (ip: string, value: string, time: number, device?: string) => access.login(ip, value, device, new Set(), time);
  const device = (await login('A', one, 1)).device!;
  for (let i = 0; i < 10; i++) assert.equal((await login('A','bad',10)).code, 'bad-link');
  assert.equal((await login('A','bad',60009)).code, 'too-many-attempts');
  assert.equal((await login('A',one,60009,device)).id, one.split('.')[0]);
  assert.ok((await login('A',two,60009)).device);
  assert.equal((await login('A','bad',60010)).code, 'bad-link');
});
test('a first device key that never arrived can be issued again until it is confirmed', async t => {
  const { access, create, token } = await setup(t);
  const id = await create(), login = (device?: string) => access.login('A', token(id), device, new Set());
  const lost = (await login()).device!, second = (await login()).device!;
  assert.ok(second && second !== lost);
  assert.equal((await login(second)).device, undefined);
  access.confirm(id);
  assert.equal((await login()).code, 'bound-elsewhere');
  assert.equal((await login(lost)).code, 'bound-elsewhere');
  assert.equal((await login(second)).id, id);
});
test('strict settings reject unknown fields and coercion', () => {
  const d = defaultRemoteSettings();
  for (const bad of [{ monitorDevice: null },{ talkbackDevice: 'a'.repeat(513) },{ returnQuality: '1080p' },{ returnSource: ['game'] },
    { gameAudio: 1 },{ monitorGame: 'yes' },{ extra: true }, ...[-1,501,3.5,'42'].map(programDelayMs => ({ programDelayMs }))]) {
    assert.throws(() => patchSettings(d, bad));
  }
  assert.equal(patchSettings(d, { programDelayMs: 500 }).programDelayMs, 500);
});
