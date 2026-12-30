import { TEAM_SCENES } from '../shared/collaboration';
import { CLIENT_POLL_DEFAULT } from '../shared/client-poll';
import { objectiveCount } from '../shared/objective-counts';
import { programState } from '../shared/production';
import type { BroadcastState, DraftState, Side, OcrMatchData, Player } from '../shared/types';
import type { RemoteCapability, RemoteKind, RemoteSummary, RemoteView } from '../shared/remote';

type Selector = (value: unknown) => unknown;
const scalar: Selector = v => {
  if (typeof v === 'string') return /[a-z]:[\\/]|\\\\|file:|(?:rtmps?|wss?|https?):\/\/|(?:^|\s)\/(?:home|Users|tmp|var|opt|mnt)\//i.test(v) ? '' : v;
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
};
const image: Selector = v => typeof v === 'string' && /^\/(uploads\/|api\/(resources\/asset\?url=|style-packs\/))/.test(v) && !/[\\#]|\.\.|[?&]k=/.test(v) ? v : '';
const list = (item: Selector = scalar): Selector => v => Array.isArray(v) ? v.map(item) : undefined;
function fields(keys: string, children: Record<string, Selector> = {}): Selector {
  const selectors: [string, Selector][] = [...keys.split(' ').filter(Boolean).map((k): [string, Selector] => [k, scalar]), ...Object.entries(children)];
  return value => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
    const result: Record<string, unknown> = {};
    for (const [key, select] of selectors) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) result[key] = select(v);
    }
    return result;
  };
}
const sides = (select: Selector) => fields('', { blue: select, red: select });
const cooldown = fields('state readyAt totalCooldown charges');
const players = list(fields(
  'id registeredPlayerId name role team championId championName skinId kills deaths assists cs statsAvailable statsSource statsSampledAt statsGameTime statsExpiresAt level gold currentGold goldSource goldSampledAt goldGameTime goldExpiresAt health maxHealth resource maxResource resourceType experience maxExperience visionScore visionSource visionSampledAt visionExpiresAt isDead respawnTimer respawnAt damageDealt damageTaken telemetryDamageSource telemetryDamageSession telemetryDamageSince',
  {
    portrait: image, items: list(), itemSlots: list(), itemCounts: list(), runes: list(), runeIds: list(), fullRuneIds: list(), statRuneIds: list(),
    runeSelection: fields('keystoneId primaryTreeId secondaryTreeId'), roleQuest: fields('completed icon progress maxProgress'),
    ultimate: fields('state readyAt totalCooldown charges cooldownRemaining level icon'),
    summonerSpells: list(fields('id name', { cooldown })), itemCooldowns: list(fields('slot itemId', { cooldown })),
    buffs: fields('baron elder baronExpiresAt elderExpiresAt'), telemetry: fields('gameTime sampledAt validForMs source'),
    telemetryDamage: fields('toChampions enemyToChampions taken physicalToChampions magicToChampions trueToChampions'),
  }));
const teams = list(fields('id name tag color', { logo: image, players: list(fields('id name role', { portrait: image })) }));
const match = fields('title subtitle game format blueTeamId redTeamId blueScore redScore seriesId');
const stats = sides(fields('kills gold towers dragons barons elders heralds voidgrubs objectivesAvailable objectivesSource objectivesSampledAt objectivesExpiresAt'));
const events = list(fields('id time type text team actor victim objective streak', { assistants: list() }));
const sample = fields('time blue red source');
const economy = list(sample);
const economyFeed = fields('source status blue red sampledAt expiresAt');
const draftFields = fields('timer activeTeam action locked', {
  bluePicks: list(), redPicks: list(), blueBans: list(), redBans: list(), bluePreselect: list(), redPreselect: list(),
});
const draft: Selector = value => {
  const result = draftFields(value) as DraftState | undefined;
  if (!result) return;
  result.bluePicks ??= [];
  result.redPicks ??= [];
  result.blueBans ??= [];
  result.redBans ??= [];
  return result;
};
const draftHistory = list(fields('seriesId game blueTeamId redTeamId recordedAt source', { bluePicks: list(), redPicks: list() }));
const customScenes = list(fields('id name'));
const schedule = list(fields('id title blueTeamId redTeamId scheduledAt format status blueScore redScore', {
  tournament: fields('tournamentId stage round order group state label customLabel venue winnerTeamId walkoverTeamId'),
}));
const feed = sides(fields('mode label focusX focusY', { imageUrl: image }));
const overlay = fields('preset scoreboard players objectives ticker goldDiff sponsor tickerText accent scale countdownEnd nativeHud autoPatch patchVersion bottomTitle analysisMode killFeed announcer inhibitorTimers fullScoreboard playerFeedsEnabled postgamePage combatReviewMode combatMomentId lFrame championTabs draftLayout', {
  sponsorLogo: image, stylePack: fields('id revision name'), draftStatistics: fields('source tournamentId'),
  playerFeeds: feed, playerFeedPairs: list(feed), playerFeedControl: fields('mode activeIndex nextSwitchAt'),
  scheduleView: fields('page filter day tournamentId'), interview: fields('name team role topic dock'),
});
const combatant = fields('id champion team name playerId');
const damage = 'total physical magic trueDamage';
const combatReview = fields('session gameTime sampledAt validForMs coverageFrom coverageUntil flowFrom flowComplete', {
  flows: list(fields(damage, { source: combatant, target: combatant })),
  deaths: list(fields('id time from complete', { victim: combatant, sources: list(fields(damage, { source: combatant })) })),
  fights: list(fields('id start end complete', { participants: list(), rows: list(fields('damage', { player: combatant })), samples: economy })),
  objectives: list(fields('id kind from until complete total dps', { rows: list(fields('damage dps', { player: combatant })) })),
});
const telemetryFields = {
  players, stats, events, economy, economyFeed, combatReview,
  gameClock: fields('source gameTime sampledAt speed paused sessionId discontinuity matchKey validForMs awaitingLiveSample'),
  neutralObjectives: fields('gameTime sampledAt validForMs', { objectives: list(fields('kind element state dueAt')) }),
  powerPlay: fields('key clockSession discontinuity lastTime', {
    recent: economy, intervals: list(fields('id side kind startedAt endedAt expiresAt complete active', { baseline: sample, samples: economy })),
  }),
};
const observation = fields('value sampledAt gameTime');
const objectiveObservations = fields('', {
  towers: observation, dragons: observation, barons: observation, voidgrubs: observation, heralds: observation, elders: observation,
});
const ocr = fields('key sourceGameId', {
  economy, teamGold: fields('source blue red sampledAt gameTime'), objectives: sides(objectiveObservations),
});
function rowsForPlayers<T>(players: Player[], rows: Record<string,T>, select: Selector): Record<string,T> {
  return Object.fromEntries(players.filter(p => Object.hasOwn(rows, p.id) && !['__proto__','constructor','prototype'].includes(p.id))
    .map(p => [p.id, select(rows[p.id]) as T]));
}
function ocrData(source: OcrMatchData | undefined, players: Player[]) {
  if (!source?.players || !source.objectives) return;
  const result = ocr(source) as OcrMatchData;
  result.players = rowsForPlayers(players, source.players, fields('team championId value sampledAt gameTime source'));
  return result;
}
const assignments = list(fields('playerId championId role team locked'));
const content = {
  match, teams, overlay, draft, schedule, draftHistory, customScenes, assignments,
  versions: fields('game resources'), rules: fields('mode scope remakeHistory', { exceptionGames: list() }),
};
const production = fields('configVersion draftMode attempt entry analysisSeconds analysisEndsAt feedHold dynamicPreview layout playingClipId', {
  assignments, rules: content.rules, versions: content.versions, programDraftHold: draft, programRosterHold: players,
  program: fields('version key takenAt mode selectedPlayerId draftManual attempt', {
    ...content, telemetry: fields('gameTime gamePatch paused phase activeSourceGameId', telemetryFields),
  }),
  draftUndo: list(draft), invalidAttempts: list(fields('key', { result: fields('id') })),
  clientDraft: fields('at', { draft, players }),
  control: fields('name'), application: fields('id version status at'),
  pause: fields('kind at'), objectives: list(fields('id key label gameTime dueTime clockSession discontinuity gameVersion')),
  marks: list(fields('id key time at text type')), rundown: list(fields('id scene title seconds status')),
  clips: list(fields('id key title savedAt gameTime duration inPoint outPoint status audio')),
});
const recording = fields('id duration mode createdAt', {
  players, stats, events, economy, economyFeed,
  result: fields('resultId seriesId game attempt winner winnerTeamId terminalComplete seriesComplete blueScore redScore valid'),
});
const connection = fields('status');
const project = fields('revision mode phase previewScene programScene gameTime gamePatch paused selectedPlayerId finishedGameId reportGameId activeSourceGameId', {
  ...telemetryFields, match, teams, overlay, draft, schedule, draftHistory, customScenes, production,
  connections: fields('', { lcu: connection, live: connection, replay: connection, obs: connection }),
  gameCaptureSize: fields('width height'), awaitingNextGame: fields('gameTime'),
  tournaments: list(fields('id status archivedAt', { config: fields('name format'), teams })),
  recordings: list(fields('id duration mode', { result: fields('resultId game attempt valid') })),
  gameResults: list(fields('id key seriesId matchId tournamentId game blueTeamId redTeamId winner winnerTeamId endedAt source sourceGameId seriesComplete terminalSampleAccepted selectedPlayerId', {
    snapshot: recording, match, teams, draft,
  })),
});

export function directorState(source: BroadcastState): BroadcastState {
  const state = project(source) as BroadcastState;
  state.settings = { lockfilePath: '', obsUrl: '', gamePath: '', autoPhase: true, pollInterval: CLIENT_POLL_DEFAULT };
  state.assets = [];
  state.customScenes ??= [];
  state.tournaments ??= [];
  state.gameResults ??= [];
  state.recordings ??= [];
  state.draftHistory ??= [];
  state.teams ??= [];
  state.schedule ??= [];
  state.players ??= [];
  state.events ??= [];
  state.economy ??= [];
  for (const team of state.teams) team.players ??= [];
  if (state.production) {
    const p = state.production;
    p.draftUndo ??= [];
    p.assignments ??= [];
    p.invalidAttempts ??= [];
    p.objectives ??= [];
    p.marks ??= [];
    p.rundown ??= [];
    p.clips ??= [];
    if (p.rules) p.rules.exceptionGames ??= [];
    if (p.clientDraft) p.clientDraft.players ??= [];
    if (p.program) {
      p.program.assignments ??= [];
      p.program.draftHistory ??= [];
      p.program.customScenes ??= [];
      p.program.schedule ??= [];
      p.program.teams ??= [];
      for (const team of p.program.teams) team.players ??= [];
      p.program.telemetry.players ??= [];
      p.program.telemetry.events ??= [];
      p.program.telemetry.economy ??= [];
    }
    state.production.scores = {};
    state.production.baseScores = {};
    const receipt = state.production.application;
    if (receipt) receipt.detail = { requested: '正在应用节目', applied: '节目已应用', confirmed: '画面已确认', failed: '节目应用失败，请联系主控端核对' }[receipt.status];
  }
  const fightRow = fields('championId baseline previous total sampledAt invalid damageSession');
  const segment = fields('id key active startedAt endedAt clockSession discontinuity lastTime', { samples: economy });
  for (const [from, to] of [[source, state], [source.production?.program?.telemetry, state.production?.program?.telemetry]] as const) {
    if (from && to) to.ocrMatch = ocrData(from.ocrMatch, to.players);
    if (from?.fightSegment && to) {
      const rows = from.fightSegment.players;
      to.fightSegment = segment(from.fightSegment) as typeof from.fightSegment;
      to.fightSegment.players = rowsForPlayers(to.players, rows, fightRow);
    }
  }
  state.gameResults?.forEach(({snapshot}, i) => {
    snapshot.ocrMatch = ocrData(source.gameResults?.[i].snapshot.ocrMatch, snapshot.players);
  });
  return state;
}

export function summary(state: BroadcastState, live: { streaming: boolean; recording: boolean }): RemoteSummary {
  const s = programState(state);
  function team(side: Side) {
    const t = s.teams.find(t => t.id === s.match[`${side}TeamId`]), stats = s.stats[side];
    return { name: t?.name ?? '', tag: t?.tag ?? '', color: t?.color ?? '', logo: image(t?.logo), score: s.match[`${side}Score`],
      kills: stats.kills ?? null, gold: stats.gold ?? null, towers: objectiveCount(s, side, 'towers') ?? (stats.objectivesAvailable === false ? null : stats.towers),
      dragons: objectiveCount(s, side, 'dragons') ?? (stats.objectivesAvailable === false ? null : stats.dragons) };
  }
  const { title, subtitle, game, format } = s.match;
  const result = { title, subtitle, game, format, gameTime: s.gameTime, paused: s.paused,
    scene: { id: s.programScene, name: TEAM_SCENES[s.programScene] ?? s.customScenes?.find(c => c.id === s.programScene)?.name ?? '' },
    teams: { blue: team('blue'), red: team('red') },
    players: s.players.map(p => ({
      id: p.id, name: p.name, team: p.team, role: p.role, champion: p.championName || p.championId, level: p.level,
      kills: p.statsAvailable === false ? null : p.kills, deaths: p.statsAvailable === false ? null : p.deaths,
      assists: p.statsAvailable === false ? null : p.assists, cs: p.statsAvailable === false ? null : p.cs, gold: p.gold, alive: !p.isDead,
    })),
    live: { streaming: live.streaming, recording: live.recording, obs: state.connections.obs.status === 'connected' },
  };
  return fields('title subtitle game format gameTime paused', {
    scene: fields('id name'), teams: sides(fields('name tag color logo score kills gold towers dragons')),
    players: list(fields('id name team role champion level kills deaths assists cs gold alive')), live: fields('streaming recording obs'),
  })(result) as RemoteSummary;
}

export const needsConsole = (kind: RemoteKind, caps: RemoteCapability[]) =>
  kind === 'director' && caps.some(c => c === 'mix' || c === 'take' || c === 'replay');

export function remoteConsole(value: unknown): RemoteView['console'] {
  const view = fields('bufferActive', { audio: list(fields('name label available db muted peakDb slot')), playback: fields('id remainingSeconds') })(value) as RemoteView['console'];
  if (view) {
    view.audio ??= [];
    for (const bus of view.audio) bus.label ??= bus.name;
  }
  return view;
}
