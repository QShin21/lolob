import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixture } from './test-support/fixture';
import { applyAction, normalizeSavedState } from './state';
import { displayPatch, publicPatch } from '../shared/game-patch';
import { captureProgram, ensureProduction, programState } from '../shared/production';
import { resolveStyleText } from '../shared/style-appearance';

test('patch label uses the season and patch only',()=>{
  assert.equal(publicPatch('cn-16.24.848.5056'),'26.24');
  assert.equal(publicPatch('17.1.100.200'),'27.1');
  assert.equal(publicPatch('26.24'),'26.24');
  for(const invalid of ['16.0','16.24foo','2.4.2',null])assert.equal(publicPatch(invalid),'');
});
test('legacy preview and program labels follow the game without editing production settings',()=>{
  const s=createFixture();s.phase='live';s.mode='live';
  const prod=ensureProduction(s);
  prod.program=captureProgram(s);
  s.observerTelemetry={status:'connected',detail:'',profile:'cn-16.24.848.5056'};
  assert.equal(displayPatch(s),'26.24');
  assert.equal(resolveStyleText('{{patch}}',programState(s)),'26.24');
  s.observerTelemetry.profile='cn-17.1.100.101';
  assert.equal(displayPatch(programState(s)),'27.1');
  assert.equal(s.overlay.patchVersion,'26.18');
  prod.program=captureProgram(s);
  s.match.game++;
  s.observerTelemetry.profile='cn-17.2.200.201';
  assert.equal(displayPatch(programState(s)),'27.1');
  assert.equal(displayPatch(s),'27.2');
});
test('manual values, hidden text and automatic settings survive reload',()=>{
  const s=createFixture();s.gamePatch='26.24';
  for(const value of ['26.18','26.19','','国服决赛']){
    const manual=applyAction(s,{type:'set-overlay',patch:{patchVersion:value,autoPatch:false}});
    assert.equal(displayPatch(normalizeSavedState(manual)),value);
    assert.equal(displayPatch(applyAction(manual,{type:'set-overlay',patch:{autoPatch:true}})),'26.24');
  }
  delete s.gamePatch;
  assert.equal(displayPatch(s),'');
  ensureProduction(s).versions.game='16.23.1';
  assert.equal(displayPatch(s),'26.23');
});
