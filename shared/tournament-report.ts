import type { BroadcastState, GameResult } from './types';
import type { Tournament } from './tournament-types';
import { tournamentStandings, tournamentStates } from './tournaments';
import { currentTeamIds, referencedTeamIds } from './tournament-sources';
import { resultMatchId } from './tournament-edit';
import { reportDamage } from './postgame-damage';

export function tournamentResults(s: BroadcastState, t: Tournament): GameResult[] {
  const ids = new Set(s.schedule.filter(m => m.tournament?.tournamentId === t.id).map(m => m.id));
  return (s.gameResults ?? []).filter(r => r.tournamentId === t.id || ids.has(resultMatchId(r) ?? ''));
}
export function tournamentAssets(s: BroadcastState, t: Tournament) {
  const used = new Set(referencedTeamIds(t, s.schedule));
  const teams = [...t.teams, ...s.teams.filter(team => used.has(team.id)), ...tournamentResults(s, t).flatMap(r => r.teams.filter(team => [r.blueTeamId, r.redTeamId].includes(team.id)))];
  const urls = new Set([...teams.flatMap(team => [team.logo, ...team.players.map(p => p.portrait)]), ...tournamentResults(s, t).flatMap(r => r.snapshot.players.map(p => p.portrait))].filter((url): url is string => !!url));
  const assets = [...new Map([...(t.assets ?? []), ...s.assets.filter(a => t.assetIds.includes(a.id) || urls.has(a.url))].map(a => [a.url, a])).values()];
  for (const url of urls) if (!assets.some(a => a.url === url)) assets.push({ id: `reference-${assets.length}`, name: url.split('/').at(-1) ?? '资料图片', url, type: '', createdAt: t.createdAt });
  return assets;
}
export function tournamentReport(s: BroadcastState, t: Tournament) {
  const results = tournamentResults(s, t), matches = s.schedule.filter(m => m.tournament?.tournamentId === t.id);
  const matchIds = new Set(matches.map(m => m.id));
  const invalidAttempts = s.production?.invalidAttempts.filter(attempt => attempt.result && matchIds.has(resultMatchId(attempt.result) ?? '')) ?? [];
  type Row = { id: string; teamId: string; name: string; games: number; wins: number; kills: number; deaths: number; assists: number; cs: number; gold: number; damage: number; vision: number; scoreGames: number; goldGames: number; damageGames: number; visionGames: number };
  const players = new Map<string, Row>();
  for (const r of results) for (const p of r.snapshot.players) {
    const teamId = r[`${p.team}TeamId`], id = `${teamId}:${p.registeredPlayerId || p.name}`;
    const row = players.get(id) ?? { id, teamId, name: p.name, games: 0, wins: 0, kills: 0, deaths: 0, assists: 0, cs: 0, gold: 0, damage: 0, vision: 0, scoreGames: 0, goldGames: 0, damageGames: 0, visionGames: 0 };
    row.games++; if (r.winnerTeamId === teamId) row.wins++;
    if (p.statsAvailable !== false) { row.scoreGames++; row.kills += p.kills; row.deaths += p.deaths; row.assists += p.assists; row.cs += p.cs; }
    if (p.gold !== null) { row.gold += p.gold; row.goldGames++; }
    const damage = reportDamage(p, 'damageDealt'); if (damage != null) { row.damage += damage; row.damageGames++; }
    if (p.visionScore !== undefined) { row.vision += p.visionScore; row.visionGames++; }
    players.set(id, row);
  }
  const roster = new Map([...t.teams, ...s.teams].map(team => [team.id, team]));
  const ids = currentTeamIds(t);
  const teams = ids.flatMap(id => roster.get(id) ?? []);
  const formerTeams = t.teams.filter(team => !ids.includes(team.id));
  // Both event exports spread the report over the saved event.
  const { undo, ...publicEvent } = t;
  return { ...(undo ? { tournament: publicEvent } : {}), teams, formerTeams, edits: t.edits ?? [], results, matches, invalidAttempts, standings: tournamentStandings(t, matches), groups: t.groups.map(g => ({ ...g, standings: tournamentStandings(t, matches, g.id) })), players: [...players.values()].sort((a, b) => b.games - a.games || b.kills - a.kills),
    completed: matches.filter(m => m.tournament!.state === 'complete').length,
    actual: matches.filter(m => !['bye', 'skipped'].includes(m.tournament!.state)).length,
    assets: tournamentAssets(s, t) };
}
export function tournamentCsv(s: BroadcastState, t: Tournament): string {
  const data = tournamentReport(s, t), teamName = (id: string) => s.teams.find(team => team.id === id)?.name ?? t.teams.find(team => team.id === id)?.name ?? id;
  const rows: unknown[][] = [
    ['赛事', t.config.name], ['积分规则', '胜 3 分；负 0 分；瑞士轮轮空 3 分'],
    ['排序规则', t.config.format === 'swiss' ? '积分、对手积分和、净胜局、胜局、两队相互战绩、种子顺序' : '积分、净胜局、胜局、两队相互战绩、种子顺序'],
  ];
  function table(standings: typeof data.standings) {
    rows.push(['战队', '排名', '场次', '胜', '负', '积分', '胜局', '负局', '对手积分和', '轮空', '人工加减分']);
    for (const r of standings) rows.push([teamName(r.teamId), r.rank, r.played, r.wins, r.losses, r.points, r.gameWins, r.gameLosses, r.buchholz, r.byes, r.adjustment ?? 0]);
  }
  rows.push([]);
  table(data.standings);
  for (const group of data.groups) {
    rows.push([], [group.id + ' 组积分表']);
    table(group.standings);
  }
  rows.push([], ['参赛名单'], ['状态', '战队', '简称']);
  for (const team of data.teams) rows.push(['现任', team.name, team.tag]);
  for (const team of data.formerTeams) rows.push(['历任', team.name, team.tag]);
  rows.push([], ['逐局选手数据'], ['对阵', '局号', '对局 ID', '战队', '选手', '位置', '英雄', '胜方', '击杀', '死亡', '助攻', '补刀', '金币', '英雄伤害', '承受伤害', '视野得分', '装备', '符文', '终局完整']);
  for (const r of data.results) for (const p of r.snapshot.players) rows.push([r.match.title, r.game, r.sourceGameId, teamName(r[`${p.team}TeamId`]), p.name, p.role, p.championName, r.winnerTeamId ? teamName(r.winnerTeamId) : '待确认', ...(['kills', 'deaths', 'assists', 'cs'] as const).map(k => p.statsAvailable === false ? '' : p[k]), p.gold, reportDamage(p, 'damageDealt'), reportDamage(p, 'damageTaken'), p.visionScore, JSON.stringify(p.itemSlots ?? p.items), JSON.stringify(p.fullRuneIds ?? p.runeIds ?? p.runes ?? []), r.terminalSampleComplete ? '是' : '含缺失']);
  rows.push([], ['赛程与赛果'], ['场次', '对阵', '开始时间', '场地 / 直播台', '局数', '蓝方', '蓝方胜局', '红方胜局', '红方', '状态', '场次备注']);
  for (const m of data.matches) {
    const meta = m.tournament!;
    rows.push([meta.order + 1, m.title, m.scheduledAt, meta.venue, m.format, teamName(m.blueTeamId), m.blueScore, m.redScore, teamName(m.redTeamId), meta.manualResult?.forfeit ? '弃权判负' : meta.walkoverTeamId ? '退赛判负' : tournamentStates[meta.state], meta.note]);
  }
  rows.push([], ['人工调整记录'], ['时间', '席位', '内容', '原因']);
  for (const edit of data.edits) rows.push([edit.at, edit.actor, edit.summary, edit.reason]);
  const quote = (value: unknown) => { let text = String(value ?? ''); if (/^\s*[=+@\-\t\r]/.test(text)) text = `'${text}`; return `"${text.replaceAll('"', '""')}"`; };
  return '\uFEFF' + rows.map(row => row.map(quote).join(',')).join('\r\n');
}
