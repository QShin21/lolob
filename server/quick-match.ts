import { randomUUID } from 'node:crypto';
import type { BroadcastState, Player, Side, Team } from '../shared/types';
import { currentGameResult, rosterFingerprint } from '../shared/game-results';
import { applyIdentity, ensureProduction } from '../shared/production';
import { parseRiotId } from '../shared/player-identity';
import { quickFormats, sameTeamName, teamTag } from '../shared/quick-match';
import { applyAction, str, ValidationError } from './state';
import { audit } from './production';
import { swapSides } from './player-identity';

const colors = { blue: '#48b8ef', red: '#ef665e' } as const;
/** The seed's stand-ins, as long as nobody has given them a name, a player or a match. */
function unusedPlaceholder(s: BroadcastState, team: Team): boolean {
  return (team.id === 'blue' && team.name === '蓝方' || team.id === 'red' && team.name === '红方') && !team.players.length && !team.logo
    && ![s.match.blueTeamId, s.match.redTeamId].includes(team.id)
    && !s.schedule.some(m => [m.blueTeamId, m.redTeamId].includes(team.id))
    && !s.gameResults?.some(r => [r.blueTeamId, r.redTeamId].includes(team.id));
}
/** Two names and a format become teams, a schedule row and the loaded match, or nothing at all. */
export function quickMatch(current: BroadcastState, input: Record<string, unknown>, actor: string): BroadcastState {
  const names = { blue: str(input.blueName, 80).trim(), red: str(input.redName, 80).trim() };
  if (!names.blue || !names.red) throw new ValidationError('请填写双方队名');
  const format = str(input.format, 30);
  if (!(quickFormats as readonly string[]).includes(format)) throw new ValidationError('赛制无效');
  const title = str(input.title ?? '', 150).trim() || `${names.blue} vs ${names.red}`;
  const teams = structuredClone(current.teams), ids = {} as Record<Side, string>;
  for (const side of ['blue', 'red'] as const) {
    const known = teams.find(t => sameTeamName(t.name, names[side])) ?? teams.find(t => sameTeamName(t.tag, names[side]));
    if (known) ids[side] = known.id;
    else { ids[side] = `team-${randomUUID().slice(0, 8)}`; teams.push({ id: ids[side], name: names[side], tag: teamTag(names[side]), color: colors[side], players: [] }); }
  }
  if (ids.blue === ids.red) throw new ValidationError('对阵双方需为不同队伍');
  const previous = currentGameResult(current), matchId = `match-${randomUUID().slice(0, 8)}`;
  let next = teams.length === current.teams.length ? current : applyAction(current, { type: 'set-teams', teams });
  next = applyAction(next, { type: 'set-schedule', schedule: [...next.schedule, { id: matchId, title, blueTeamId: ids.blue, redTeamId: ids.red, scheduledAt: new Date().toISOString(), format, status: 'scheduled', blueScore: 0, redScore: 0 }] });
  next = applyAction(next, { type: 'load-match', matchId });
  // The finished game may still answer on this machine; its samples must not open the new series.
  if (previous) next.awaitingNextGame = { ...(previous.sourceGameId ? { sourceGameId: previous.sourceGameId } : {}), rosterFingerprint: rosterFingerprint(previous.snapshot.players), gameTime: previous.snapshot.duration };
  next.teams = next.teams.filter(team => !unusedPlaceholder(next, team));
  next.previewScene = 'standby';
  audit(next, 'quick-match', actor, `${names.blue} vs ${names.red} · ${format}`);
  next.revision = current.revision + 1;
  return next;
}

const observedAccount = (player: Player) => parseRiotId(player.id.replace(/^(live|lcu)-/, ''));
/** One answer — which team is blue — registers the ten accounts in the game and settles the sides. */
export function adoptRoster(s: BroadcastState, blueTeamId: unknown, actor: string): void {
  if (blueTeamId !== s.match.blueTeamId && blueTeamId !== s.match.redTeamId) throw new ValidationError('请选择本场对阵中的队伍');
  const players = s.players.map(player => ({ player, account: observedAccount(player) }));
  if (s.awaitingNextGame || currentGameResult(s) || players.length !== 10 || players.some(p => !p.account) || (['blue', 'red'] as const).some(side => players.filter(p => p.player.team === side).length !== 5))
    throw new ValidationError('进入对局并取得双方十个游戏账号后才能登记名单');
  if (blueTeamId !== s.match.blueTeamId) swapSides(s, actor, '人工确认蓝色方队伍');
  const owner = new Map(s.teams.flatMap(team => team.players.flatMap(p => { const id = parseRiotId(p.account); return id ? [[id.key, team.id] as const] : []; })));
  let added = 0;
  for (const { player, account } of players) {
    const team = s.teams.find(t => t.id === s.match[`${player.team}TeamId`])!, known = owner.get(account!.key);
    if (known === team.id) continue;
    if (known) throw new ValidationError(`账号 ${account!.display} 已登记在另一支战队，请先在赛事资料中核对`);
    if (team.players.length >= 20) throw new ValidationError(`${team.name} 的名单已满二十人，请先整理名单`);
    team.players.push({ id: `${team.id}:${randomUUID().slice(0, 8)}`, name: account!.gameName, account: account!.display, role: player.role === '待分路' ? '' : player.role });
    added++;
  }
  s.players = applyIdentity(s, s.players);
  ensureProduction(s).autoSides ??= true;
  audit(s, 'adopt-roster', actor, `登记 ${added} 名选手`);
}
