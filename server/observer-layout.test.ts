import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

test('native reader compiles on Windows PowerShell and decodes captured 16.21 buff expiry values', {skip:process.platform!=='win32'}, async()=>{
  const script=`
$ErrorActionPreference='Stop'
Add-Type -Path './scripts/native/observer-reader.cs'
$flags=[Reflection.BindingFlags]'NonPublic,Static'
$decode=[RiftCastObserverReader].GetMethod('DecodeBuffExpiry',$flags)
$select=[RiftCastObserverReader].GetMethod('SelectLayout',$flags)
$values=@(0x8f8d539dL,0x5813ef9cL,0x1ce25f89L) | ForEach-Object { $decode.Invoke($null,@([uint32]$_)) }
$rejected=0
foreach($bits in @(0x2e225eedL,0x2e225eeeL)) {try {$null=$decode.Invoke($null,@([uint32]$bits))} catch {$rejected++}}
$old=$select.Invoke($null,@('EE3C887B4579AEAB12CA77B2A43CC1CC3411A8AA30BC43D2DFEA856F6CE497C8'))
$current=$select.Invoke($null,@('6CA9446AC4E65A311CB0796B72A459097CDF912A337619D1D1FD207E01AEDD6F'))
$patch=$select.Invoke($null,@('8DD49307106F45F65288425CE5291B9DE4D0AD50E721D9255C0F63B888BAF0EE'))
$next=$select.Invoke($null,@('0A3DB62E27BB20E88B9FA1111EDC5BD9F80F6D1969B70D7FA3739B9CE3C0691D'))
$latest=$select.Invoke($null,@('D98CCE8AD7863925C3B85D19A2F7C573506B08A738B5547A37697838E6060A5E'))
$unknown=$select.Invoke($null,@('6CA9446AC4E65A311CB0796B72A459097CDF912A337619D1D1FD207E01AEDD60'))
@{values=$values;rejected=$rejected;old=$old.Profile;current=$current.Profile;patch=$patch.Profile;heroes=$patch.Heroes;gameTime=$patch.GameTime;next=$next.Profile;nextHeroes=$next.Heroes;latest=$latest.Profile;latestHeroes=$latest.Heroes;latestBuffDuration=$latest.BuffDuration;latestSpellReadyAt=$latest.SpellReadyAt;unknown=($null -eq $unknown)}|ConvertTo-Json -Compress
`;
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:20000});
  const result=JSON.parse(stdout);
  [463.3028259277344,594.064697265625,25000].forEach((value,i)=>assert(Math.abs(result.values[i]-value)<.001));
  assert.equal(result.rejected,2);
  assert.equal(result.old,'cn-16.20.824.8524');assert.equal(result.current,'cn-16.21.829.9102');assert.equal(result.patch,'cn-16.21.832.5350');assert.equal(result.heroes,0x1c7afb0);assert.equal(result.gameTime,0x1c87618);assert.equal(result.unknown,true);
  assert.equal(result.next,'cn-16.22.836.1077');assert.equal(result.nextHeroes,0x1cbc590);
  assert.equal(result.latest,'cn-16.23.840.6595');assert.equal(result.latestHeroes,0x1cd0b70);
  assert.equal(result.latestBuffDuration,0x20);assert.equal(result.latestSpellReadyAt,0x3c);
});

test('CN 16.24 selects the exact replay layout and retains absolute buff deadlines across seeks', {skip:process.platform!=='win32'}, async()=>{
  const script=`
$ErrorActionPreference='Stop'
Add-Type -Path './scripts/native/observer-reader.cs'
$select=[RiftCastObserverReader].GetMethod('SelectLayout',[Reflection.BindingFlags]'NonPublic,Static')
$hash='D47821F560DC6C217695A62CC542C79FE9E54DE44634C0264DF2302AAAAFB0B8'
$layout=$select.Invoke($null,@($hash))
$unknown=$select.Invoke($null,@($hash.Substring(0,63)+'0'))
$hotfixHash='970D2B6BCE9E10B697877500B15BD86A2ABEB1BC7156B0EEC07D77E752BFCD78'
$december=$select.Invoke($null,@('D41F64380883456E42D6245F417BFA9B36EB5DFDC256F65FAE85C9A9F3A33AB5'))
$decemberMiss=$select.Invoke($null,@('D41F64380883456E42D6245F417BFA9B36EB5DFDC256F65FAE85C9A9F3A33AB0'))
$hotfix=$select.Invoke($null,@($hotfixHash))
$nearMiss=$select.Invoke($null,@($hotfixHash.Substring(0,63)+'0'))
$deadlines=@(0x6923bd2cL,0x6063bf6cL,0x7af3bef6L,0x2f7bbebeL) | ForEach-Object { $layout.DecodeExpiry.Invoke([uint32]$_) }
$rejected=0
foreach($bits in @(0xd5db69b2L,0xd5db67b2L)) {
  try {$null=$layout.DecodeExpiry.Invoke([uint32]$bits)} catch {$rejected++}
}
@{
  december=$december.Profile; decemberMiss=($null -eq $decemberMiss); hotfix=$hotfix.Profile; sameHeroes=($layout.Heroes -eq $hotfix.Heroes); nearMiss=($null -eq $nearMiss)
  profile=$layout.Profile; unknown=($null -eq $unknown); deadlines=$deadlines; rejected=$rejected
  globals=@($layout.GameTime,$layout.Heroes,$layout.Minions,$layout.Scores,$layout.Objectives,$layout.Turrets)
  identity=@($layout.Champion,$layout.Team,$layout.NetworkId,$layout.Runes)
  vitals=@($layout.Health,$layout.MaxHealth,$layout.Resource,$layout.MaxResource,$layout.Level,$layout.Experience)
  economy=@($layout.CurrentGold,$layout.TotalGold,$layout.Vision)
  timers=@($layout.Spells,$layout.SpellReadyAt,$layout.SpellDuration,$layout.BuffStart,$layout.BuffEnd,$layout.BuffDuration)
  position=@($layout.PositionX,$layout.PositionZ)
} | ConvertTo-Json -Compress
`;
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:20000});
  const layout=JSON.parse(stdout);
  assert.equal(layout.profile,'cn-16.24.847.6386');
  assert.equal(layout.december,layout.hotfix);
  assert.equal(layout.decemberMiss,true);
  assert.equal(layout.hotfix,'cn-16.24.848.5056');
  assert.equal(layout.sameHeroes,true);
  assert.equal(layout.nearMiss,true);
  assert.equal(layout.unknown,true);
  assert.deepEqual(layout.globals,[0x1cc03c8,0x1cb6130,0x1cb6170,0x1cb61e0,0x1cb6058,0x1cc0108]);
  assert.deepEqual(layout.identity,[0x38b8,0x154,0x78,0x43e0]);
  assert.deepEqual(layout.vitals,[0x928,0x950,0x238,0x260,0x40a8,0x4080]);
  assert.deepEqual(layout.economy,[0x2058,0x2080,0x4850]);
  assert.deepEqual(layout.timers,[0x33b0,0x38,0x7c,0x2620,0x2628,0]);
  assert.deepEqual(layout.position,[0xf0,0xf8]);
  [581.28864,1610.60364,1732.64832,1852.91553].forEach((value,i)=>assert(Math.abs(layout.deadlines[i]-value)<.001));
  assert.equal(layout.rejected,2);
});
