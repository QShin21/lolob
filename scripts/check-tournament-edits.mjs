import assert from 'node:assert/strict';
import path from 'node:path';

/** Runs against the throwaway service and test teams created by verify-tournaments-130. */
export async function checkTournamentEdits({ page, action, state, base, evidence, checks, dataToken }) {
  const btn = name => page.getByRole('button', { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const tab = name => page.getByRole('tab', { name, exact: typeof name === 'string' });
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const capture = async name => {
    await page.evaluate(() => document.fonts.ready);
    await page.locator('.toast.notice-success button').evaluateAll(buttons => buttons.forEach(b => b.click()));
    await frame(); await page.screenshot({ path: path.join(evidence, name + '.png'), animations: 'disabled' });
  };
  /** Clicks a button that saves, and returns the state afterwards. */
  const save = async (name, scope = page) => {
    const response = page.waitForResponse(res => res.url() === base + '/api/action' && res.request().method() === 'POST');
    await scope.getByRole('button', { name, exact: true }).click();
    const res = await response; if (!res.ok()) throw new Error(name + ' ' + await res.text());
    const saved = await state();
    await page.waitForFunction(() => !document.querySelector('.tc [aria-busy="true"]')); await frame();
    return saved;
  };
  const fits = async (view, sizes = [1600, 1366, 1024, 640, 414]) => {
    for (const width of sizes) {
      await page.setViewportSize({ width, height: 900 }); await frame(); await capture(`${view}-${width}`);
      const result = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth > innerWidth + 2,
        clipped: [...document.querySelectorAll('.tc-head, .tc-bar, .tc-panel-body, .tc-row > button, .tc-batch, .tc-dialog-body, .tc-setup-main, .tc-setup > footer, .tc-teams, .tc-group-editor, .manage-team-form, .manage-save')]
          .filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 3).map(el => [el.className, el.scrollWidth, el.clientWidth]),
        small: [...document.querySelectorAll('.tc button, .tc-dialog button, .tc select')].filter(el => el.offsetWidth && el.offsetHeight < 24 && !el.classList.contains('text-button')).map(el => [el.className, el.offsetHeight, el.textContent.slice(0, 20)]),
      }));
      assert.deepEqual(result, { overflow: false, clipped: [], small: [] }, `${view} at ${width}px ${JSON.stringify(result)}`);
    }
    await page.setViewportSize({ width: 1600, height: 1000 });
  };
  const show = async name => { await page.getByRole('button', { name: /^切换赛事/ }).click(); await page.locator('.tc-menu-list button').filter({ hasText: name }).first().click(); await frame(); };
  const rowOf = id => page.locator(`.tc-row[data-match-id="${id}"] > button`);
  const fold = async name => { const details = page.locator('.tc-fold').filter({ has: page.locator('summary strong', { hasText: name }) }); if (!await details.evaluate(el => el.open)) await details.locator('summary').click(); return details; };
  page.setDefaultTimeout(7000); await page.setViewportSize({ width: 1600, height: 1000 });
  const before = await state(), original = before.tournaments[0], ids = original.config.teamIds;

  await btn('编辑赛事').click();
  // A started event opens on the step that can still be edited.
  assert.ok(await field('赛事名称').isEnabled()); await page.locator('.tc-setup > header').getByRole('button', { name: /队伍/ }).click();
  assert.match(await page.locator('.tc-setup').innerText(), /已有赛果/); assert.ok(await btn('随机抽签').isDisabled());
  await page.locator('.tc-setup > header').getByRole('button', { name: /名称与时间/ }).click();
  await field('赛事名称').fill('冬季邀请赛 · 正赛'); await field('常规局数').selectOption('BO3'); await field('决赛局数').selectOption('BO5');
  let s = await save('保存修改');
  assert.deepEqual([0, 1, 2, 6].map(i => s.schedule[i].format), ['BO1', 'BO1', 'BO3', 'BO5']);
  assert.deepEqual(s.gameResults, before.gameResults); assert.deepEqual(s.production.program, before.production.program);
  checks.push('editing a running event keeps the programme, archived game, recorded scores and the BO of played matches');

  await page.getByRole('button', { name: '更多赛事操作', exact: true }).click(); await btn('复制新建').click();
  await btn('移出远帆').click(); await btn('移出白露').click();
  await btn('下一步：赛制').click(); await page.locator('.tc-formats label').filter({ hasText: '小组循环' }).click();
  assert.equal(await page.locator('.tc-groups > section').count(), 2); await btn('调整青山的分组').click(); await btn('与流水互换').click();
  // The first team of one group trades places with the last of the other, so the order no longer follows the entry list.
  const groupNames = () => page.locator('.tc-groups > section').evaluateAll(list => list.map(g => [...g.querySelectorAll('li > span')].map(el => el.title)));
  // A number being typed keeps every team on the board, and an exchange still works.
  await field('组数').fill('2.5'); assert.equal((await groupNames()).flat().length, 6); await btn('调整流水的分组').click(); await btn('与青山互换').click(); assert.equal((await groupNames()).flat().length, 6);
  await btn('调整青山的分组').click(); await btn('与流水互换').click(); await field('组数').fill('2'); await btn('按种子分组').click(); await btn('调整青山的分组').click(); await btn('与流水互换').click();
  const listed = await groupNames(), [firstA, lastB] = [listed[0], listed[1].slice().reverse()].map(g => g.find(name => !['流水', '青山'].includes(name)));
  const planned = listed.map(g => g.map(name => name === firstA ? lastB : name === lastB ? firstA : name));
  await btn(`调整${firstA}的分组`).click(); await btn(`与${lastB}互换`).click(); assert.deepEqual(await groupNames(), planned, 'an exchange keeps both places'); await fits('setup-groups');
  await btn('下一步：名称与时间').click(); await field('赛事名称').fill('冬季邀请赛 · 公开组'); await field('首场时间').fill('2027-01-16T13:00'); await field('每日开始').fill('12:00'); await field('每日结束').fill('22:00');
  await btn('添加直播台').click(); assert.match(await page.locator('.tc-preview').innerText(), /每天安排/); await fits('setup-time');
  s = await save('生成赛事');
  const event = s => s.tournaments[1], eventId = event(s).id, rows = s => s.schedule.filter(m => m.tournament?.tournamentId === eventId), named = (s, name) => s.teams.find(t => t.name === name).id;
  await page.locator('.tc-head').getByText('公开组').waitFor();
  assert.deepEqual(event(s).groups.map(g => g.teamIds.map(id => s.teams.find(t => t.id === id).name)), planned, 'the order inside each group is kept');
  assert.equal(event(s).config.teamIds.length, 6); assert.ok(event(s).groups[0].teamIds.includes(named(s, '流水'))); assert.ok(event(s).groups[1].teamIds.includes(named(s, '青山')));
  assert.equal(new Set(rows(s).map(m => m.tournament.venue)).size, 2); assert.ok(rows(s).every(m => { const hour = new Date(m.scheduledAt).getHours(); return hour >= 12 && hour < 22; }));
  checks.push('copying an event, choosing groups by hand, a daily window and two stages all reach the generated schedule');

  await tab('队伍').click(); await fits('teams');
  await btn('调整分组').click(); await btn('调整青山的分组').click(); await btn('与流水互换').click();
  assert.match(await page.locator('.tc-impact').innerText(), /将改变[\s\S]*青山/); assert.doesNotMatch(await page.locator('.tc-impact').innerText(), /[0-9a-f]{8}-/); await fits('group-editor');
  s = await save('应用分组'); assert.ok(event(s).groups[0].teamIds.includes(named(s, '青山')));
  await btn('青山的更多操作').click(); await btn('退赛').click(); await field('原因').fill('队伍未能到场');
  assert.match(await page.locator('.tc-dialog').innerText(), /将改变|判对手获胜/); await capture('withdraw-1600');
  s = await save('确认退赛'); assert.equal(rows(s).filter(m => m.tournament.walkoverTeamId).length, 2);
  await tab('数据与归档').click(); await tab(/^调整记录/).click(); assert.match(await page.locator('.tc-edits').innerText(), /队伍未能到场/); await fits('edits', [1600, 414]);
  await btn('撤销这次改动').click(); s = await save('确认撤销'); assert.equal(rows(s).filter(m => m.tournament.walkoverTeamId).length, 0); assert.equal(event(s).adjustments?.withdrawn?.length ?? 0, 0);
  await tab('队伍').click(); await btn('青山的更多操作').click(); await btn('换队').click(); await field('由哪支队接替').selectOption({ label: '远帆' }); await field('原因').fill('名单变更');
  s = await save('确认换队'); assert.ok(rows(s).some(m => [m.blueTeamId, m.redTeamId].includes(named(s, '远帆')))); assert.ok(!rows(s).some(m => [m.blueTeamId, m.redTeamId].includes(named(s, '青山'))));
  await btn('流水的更多操作').click(); await btn('加减分').click(); await field('分数（减分填负数）').fill('-1'); await field('原因').fill('迟到处罚');
  s = await save('确认加减分'); assert.match(await page.locator('.tc-adjustments').innerText(), /-1 分/);
  await tab('赛程').click(); await btn('加一场').click(); await field('场次名称').fill('表演赛'); const dialog = page.locator('.tc-dialog');
  await dialog.getByLabel('蓝方', { exact: true }).selectOption({ label: '流水' }); await dialog.getByLabel('红方', { exact: true }).selectOption({ label: '星河' }); await dialog.getByLabel('原因', { exact: true }).fill('赞助商活动');
  await capture('add-match-1600'); s = await save('加入赛程', dialog); assert.equal(rows(s).filter(m => m.tournament.stage === 'extra').length, 1);
  checks.push('regroup, withdraw, undo, replace a team, deduct points and add a match, each with a preview and a reason in the log');

  await tab('队伍').click(); await btn('远帆的更多操作').waitFor(); await page.locator('.tc-teams-list li > button').filter({ hasText: '远帆' }).click();
  await btn('补齐五路').click(); const players = ['云岫', '南星', '风起', '晨光', '听潮'];
  for (const [i, name] of players.entries()) await field(`选手 ${i + 1} 名称`).fill(name);
  await fits('roster', [1366, 640, 414]); s = await save('保存战队');
  assert.deepEqual(s.teams.find(t => t.name === '远帆').players.map(p => p.name), players);
  await field('选手 2 名称').fill('过期草稿');
  // The draft stays while another team is looked at, and unrelated changes elsewhere leave it alone.
  const openTeam = name => page.locator('.tc-teams-list li > button').filter({ hasText: name }).click();
  await openTeam('流水'); assert.match(await page.locator('.tc-teams-list li').filter({ hasText: '远帆' }).innerText(), /未保存/);
  await action({ type: 'update-tournament', tournamentId: eventId, name: '冬季邀请赛 · 公开组 A' }, dataToken);
  await openTeam('远帆'); assert.equal(await field('选手 2 名称').inputValue(), '过期草稿'); assert.ok(await btn('保存战队').isEnabled());
  await openTeam('流水'); s = await state();
  await action({ type: 'set-teams', teams: s.teams.map(t => t.name === '远帆' ? { ...t, color: '#3366aa' } : t) }, dataToken);
  await openTeam('远帆');
  await btn('放弃修改并载入最新').waitFor(); assert.ok(await btn('保存战队').isDisabled()); await btn('放弃修改并载入最新').click();
  assert.equal(await field('选手 2 名称').inputValue(), players[1]); assert.deepEqual((await state()).production.program, before.production.program);
  checks.push('rosters save with stable players and drafts survive looking at another team; a stale draft is stopped after another seat edits that team');

  await tab('赛程').click(); await fits('schedule');
  const day = page.locator('.tc-day').first(); await day.locator('header > input').check(); await btn('改直播台').click(); await page.locator('.tc-batch').getByLabel('直播台', { exact: true }).fill('线上赛区'); await fits('batch');
  const count = Number((await page.locator('.tc-batch > strong').innerText()).match(/\d+/)[0]); s = await save(`应用到 ${count} 场`); assert.equal(rows(s).filter(m => m.tournament.venue === '线上赛区').length, count);
  await field('搜索场次').fill('线上赛区'); await frame(); assert.equal(await page.locator('.tc-row').count(), count); await field('搜索场次').fill('');
  // Bulk changes cover what is on screen, and stop when another seat moved one of the matches.
  await day.locator('header > button').click(); assert.equal(await page.locator('.tc-batch').count(), 0); await day.locator('header > button').click();
  assert.equal(await day.locator('.tc-rows input:checked').count(), 0);
  // Closing a tool forgets what was typed into it.
  await day.locator('header > input').check(); await btn('改直播台').click(); await page.locator('.tc-batch').getByLabel('直播台', { exact: true }).fill('旧直播台'); await btn('改直播台').click(); await btn('改直播台').click();
  assert.equal(await page.locator('.tc-batch').getByLabel('直播台', { exact: true }).inputValue(), ''); await btn('平移时间').click();
  const movedId = await day.locator('.tc-row').first().getAttribute('data-match-id'), moved = rows(s).find(m => m.id === movedId);
  await action({ type: 'reschedule-tournament-match', matchId: movedId, scheduledAt: moved.scheduledAt, format: moved.format, venue: '副舞台' }, dataToken);
  await btn('放弃修改并载入最新').waitFor(); assert.ok(await btn(`应用到 ${count} 场`).isDisabled()); await capture('batch-stale-1600'); await btn('放弃修改并载入最新').click(); await btn('取消选择').click();
  await action({ type: 'reschedule-tournament-match', matchId: movedId, scheduledAt: moved.scheduledAt, format: moved.format, venue: moved.tournament.venue }, dataToken);
  await btn('重排未赛场次').click(); await field('从这个时间开始').fill('2027-01-20T18:00'); await field('每日开始').fill('18:00'); await field('每日结束').fill('23:00'); await fits('reflow');
  s = await save('应用新赛程'); assert.ok(rows(s).filter(m => m.status !== 'finished').every(m => new Date(m.scheduledAt) >= new Date('2027-01-20T18:00')));
  const busySlots = new Map(); for (const m of rows(s)) { const key = `${m.scheduledAt}@${m.tournament.venue}`; assert.ok(!busySlots.has(key), key); busySlots.set(key, m.id); }
  checks.push('select a day, move it to another stage, search it, then reflow everything into evening sessions without double-booking a stage');

  const first = rows(s).find(m => m.tournament.stage === 'group' && m.tournament.state === 'ready'); await rowOf(first.id).click();
  let part = await fold('场次安排'); await part.getByLabel('场次名称', { exact: true }).fill('开幕战'); await part.getByLabel('备注', { exact: true }).fill('开场前核对双方名单');
  await fits('match-panel'); s = await save('保存安排'); part = await fold('对阵双方'); s = await save('交换蓝红方');
  assert.equal(rows(s).find(m => m.id === first.id).blueTeamId, first.redTeamId);
  const other = rows(s).find(m => m.id !== first.id && m.tournament.group === first.tournament.group && m.tournament.state === 'ready' && m.tournament.stage === 'group');
  const bye = [other.blueTeamId, other.redTeamId].find(id => ![first.blueTeamId, first.redTeamId].includes(id));
  await part.getByLabel('红方', { exact: true }).selectOption({ label: s.teams.find(t => t.id === bye).name }); assert.match(await part.innerText(), /将改变/); await capture('pairing-1600');
  s = await save('应用对阵'); assert.equal(rows(s).find(m => m.id === first.id).redTeamId, bye); await part.getByRole('button', { name: '恢复自动对阵', exact: true }).waitFor();
  s = await save('恢复自动对阵'); assert.equal(rows(s).find(m => m.id === first.id).redTeamId, first.blueTeamId);
  const csv = await (await fetch(`${base}/api/tournaments/${eventId}/export?format=csv`)).text(); assert.match(csv, /开幕战/); assert.match(csv, /开场前核对双方名单/);
  // A value typed back is no draft: a later change elsewhere raises no false alarm.
  part = await fold('场次安排'); const saved = await part.getByLabel('直播台', { exact: true }).inputValue();
  await part.getByLabel('直播台', { exact: true }).fill('改了又改'); await part.getByLabel('直播台', { exact: true }).fill(saved); s = await state();
  const kept = rows(s).find(m => m.id === first.id); await action({ type: 'reschedule-tournament-match', matchId: first.id, scheduledAt: kept.scheduledAt, format: 'BO5', venue: saved }, dataToken);
  await page.waitForFunction(() => document.querySelector('.tc-panel-head')?.parentElement?.textContent.includes('BO5')); await part.getByLabel('直播台', { exact: true }).fill('新直播台');
  assert.equal(await btn('放弃修改并载入最新').count(), 0); assert.ok(await btn('保存安排').isEnabled()); await part.getByRole('button', { name: '放弃修改', exact: true }).click();
  await action({ type: 'reschedule-tournament-match', matchId: first.id, scheduledAt: kept.scheduledAt, format: kept.format, venue: saved }, dataToken);
  // A draft left behind for another match still notices what another seat did in the meantime.
  part = await fold('场次安排'); await part.getByLabel('备注', { exact: true }).fill('离开前写的备注'); await rowOf(other.id).click(); s = await state();
  const now = rows(s).find(m => m.id === first.id), later = new Date(Date.parse(now.scheduledAt) + 24 * 3600_000).toISOString();
  await action({ type: 'reschedule-tournament-match', matchId: first.id, scheduledAt: later, format: now.format, venue: now.tournament.venue }, dataToken);
  await rowOf(first.id).click(); part = await fold('场次安排'); await btn('放弃修改并载入最新').waitFor(); assert.ok(await btn('保存安排').isDisabled()); await capture('panel-stale-1600');
  await btn('放弃修改并载入最新').click(); assert.equal(await part.getByLabel('备注', { exact: true }).inputValue(), '开场前核对双方名单'); assert.equal(rows(await state()).find(m => m.id === first.id).scheduledAt, later);
  await action({ type: 'reschedule-tournament-match', matchId: first.id, scheduledAt: now.scheduledAt, format: now.format, venue: now.tournament.venue }, dataToken);
  checks.push('rename, annotate, swap sides, change opponents with a preview, return to the automatic pairing, and stop drafts that another seat has overtaken');

  await page.locator('.tc-score').last().focus(); await page.keyboard.press('Enter'); await page.keyboard.press('Tab'); await btn('确认赛果').press('Enter');
  await page.locator('.tc-recorded').waitFor(); s = await state(); const recorded = rows(s).find(m => m.id === first.id); assert.equal(recorded.tournament.state, 'complete'); assert.ok(recorded.blueScore < recorded.redScore);
  await btn('撤销赛果').click(); assert.ok(await btn('确认撤销').isDisabled()); await field('原因').fill('副台记录属于另一场'); s = await save('确认撤销'); assert.equal(rows(s).find(m => m.id === first.id).tournament.state, 'ready');
  await btn('弃权判负').click(); await page.locator('.tc-choice button').first().click(); await field('原因').fill('蓝方未到场'); s = await save('确认判负');
  assert.equal(rows(s).find(m => m.id === first.id).tournament.manualResult.forfeit, 'blue');
  await tab('对阵图').click(); assert.ok(await page.locator('.tc-matrix').count() >= 2); assert.ok(await page.locator('.tc-bracket .tc-card').count() >= 1); await fits('draw');
  await page.locator('.tc-bracket .tc-card').first().click(); await page.locator('.tc-panel-head').waitFor(); await btn('关闭场次').click();
  checks.push('record by keyboard, undo with a reason, record a forfeit, then read tables, the results grid and the bracket');

  s = await state(); await action({ type: 'create-tournament', config: { ...original.config, name: '轮空验证赛', format: 'single-elimination', teamIds: ids.slice(0, 3), startAt: '2027-03-01T10:00:00.000Z' } }, dataToken);
  await show('轮空验证赛'); await tab('赛程').click(); assert.equal(await page.locator('.tc-row').count(), 2);
  await field('筛选状态').selectOption({ label: '轮空与无需进行' }); assert.equal(await page.locator('.tc-row').count(), 1); await page.locator('.tc-row > button').click();
  part = await fold('对阵双方'); assert.ok(await part.getByLabel('蓝方', { exact: true }).isVisible()); await fits('byes');
  // An exchange touches a second match; a change made there stops the draft as well.
  const partner = (await state()).schedule.find(m => m.title.startsWith('轮空验证赛') && m.tournament.state === 'ready'), swap = { type: 'reschedule-tournament-match', matchId: partner.id, scheduledAt: partner.scheduledAt, format: partner.format, swapSides: true };
  await part.getByLabel('红方', { exact: true }).selectOption({ label: s.teams.find(t => t.id === partner.blueTeamId).name }); await part.getByLabel('与原场次互换').waitFor(); assert.ok(await btn('应用对阵').isEnabled());
  await action(swap, dataToken); await btn('放弃修改并载入最新').waitFor(); assert.ok(await btn('应用对阵').isDisabled()); await btn('放弃修改并载入最新').click(); await btn('关闭场次').click(); await field('筛选状态').selectOption({ label: '全部场次' });
  checks.push('byes stay out of the daily list, are reachable by the status filter and open their pairing');

  await show('正赛'); await tab('对阵图').click(); await page.locator('.tc-bracket .tc-card').nth(4).click(); assert.ok(await page.locator('.tc-bracket path[data-on]').count() >= 2); await fits('bracket');
  await show('公开组 A'); await page.getByRole('button', { name: '更多赛事操作', exact: true }).click(); s = await save('收起赛事'); assert.ok(event(s).archivedAt);
  await show('公开组 A'); await page.getByRole('button', { name: '更多赛事操作', exact: true }).click(); s = await save('恢复显示'); assert.equal(event(s).archivedAt, undefined);
  await page.emulateMedia({ reducedMotion: 'reduce' }); const theme = await page.locator('html').getAttribute('data-ui-theme');
  const setTheme = async value => { await page.evaluate(v => { localStorage.setItem('riftcast-ui-theme', v); window.dispatchEvent(new StorageEvent('storage', { key: 'riftcast-ui-theme', newValue: v, storageArea: localStorage })); }, value); await page.waitForFunction(v => document.documentElement.dataset.uiTheme === v, value); };
  await setTheme(theme === 'light' ? 'dark' : 'light'); await page.locator('.tc-row > button').nth(1).click(); await fits('other-theme', [1600, 640]);
  await tab('对阵图').click(); await fits('other-theme-draw', [1600]); await setTheme(theme);
  assert.equal(s.tournaments[0].history.length, original.history.length); assert.deepEqual(s.gameResults, before.gameResults); assert.deepEqual(s.production.program, before.production.program); assert.deepEqual(s.tournaments[0].config.teamIds, ids);
  await page.getByRole('tab', { name: /战队与选手/ }).first().click(); await page.locator('.manage-object[data-kind="team"]').filter({ hasText: '远帆' }).click(); assert.equal(await field('选手 1 名称').inputValue(), players[0]);
  checks.push('archive and restore keep every fixture; the first event, its archive and the live output never change; all views fit 414–1600px in both themes');
}
