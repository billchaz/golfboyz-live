import express from 'express';
import { installAccessGate } from './access.js';

const app = express();
const PORT = process.env.PORT || 5177;

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'golfboyz-live' });
});

installAccessGate(app);
app.use(express.static(new URL('../public', import.meta.url).pathname));

function parseRoundRelativeToPar(displayValue) {
  if (displayValue == null) return null;
  const s = String(displayValue).trim();
  if (s === 'E') return 0;
  // ESPN uses e.g. "+1", "-7"
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function countHolesInOneFromHoleLinescores(holeLinescores) {
  if (!Array.isArray(holeLinescores)) return 0;
  let aces = 0;
  for (const hole of holeLinescores) {
    // ESPN gives stroke count as hole.value
    if (Number.isFinite(hole?.value) && hole.value === 1) aces++;
  }
  return aces;
}

function countEaglesFromHoleLinescores(holeLinescores) {
  if (!Array.isArray(holeLinescores)) return 0;
  let eagles = 0;
  for (const hole of holeLinescores) {
    // If it's an ace (stroke count 1), we treat it as a separate category
    // so we don't double-count as an eagle.
    if (Number.isFinite(hole?.value) && hole.value === 1) continue;

    const dv = hole?.scoreType?.displayValue;
    if (dv == null) continue;
    const n = Number(String(dv).trim());
    // Treat eagle OR better (albatross) as an eagle for contest purposes
    if (Number.isFinite(n) && n <= -2) eagles++;
  }
  return eagles;
}

function countHolesPlayedFromHoleLinescores(holeLinescores) {
  if (!Array.isArray(holeLinescores)) return 0;
  let played = 0;
  for (const hole of holeLinescores) {
    // Prefer the raw stroke count if available.
    if (Number.isFinite(hole?.value)) {
      played++;
      continue;
    }
    // Fallback: sometimes scoreType.displayValue can be non-numeric (e.g. "OTHER"),
    // so try the hole's own displayValue.
    const dv = hole?.displayValue;
    const n = Number(String(dv ?? '').trim());
    if (Number.isFinite(n)) {
      played++;
      continue;
    }
    // Last fallback: numeric scoreType.displayValue (rare for holes).
    const st = hole?.scoreType?.displayValue;
    const n2 = Number(String(st ?? '').trim());
    if (Number.isFinite(n2)) played++;
  }
  return played;
}

function hasScheduledStartTime(linescore) {
  const stats = linescore?.statistics?.categories || [];
  for (const category of stats) {
    for (const stat of category?.stats || []) {
      const dv = String(stat?.displayValue || '');
      if (/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/.test(dv)) return true;
    }
  }
  return false;
}

function normalizeName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // strip accents
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function lastNameKey(fullName) {
  const parts = normalizeName(fullName).split(' ').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function competitorName(competitor) {
  return competitor?.athlete?.fullName
    || competitor?.team?.displayName
    || competitor?.team?.name
    || competitor?.displayName
    || '';
}

async function fetchJson(url, { timeoutMs = 12000 } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (golf-dashboard; +local)',
      'Accept': 'application/json,text/plain,*/*',
    },
    signal: controller.signal,
  }).catch(err => {
    if (err?.name === 'AbortError') {
      throw new Error(`Fetch timed out after ${timeoutMs}ms for ${url}`);
    }
    throw err;
  }).finally(() => clearTimeout(timeout));
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Fetch failed ${res.status} for ${url}: ${text.slice(0, 200)}`);
  }
  return await res.json();
}


function selectEvent(scoreboardJson, { eventId, eventName } = {}) {
  const events = scoreboardJson?.events || [];
  if (!events.length) return null;
  if (eventId) {
    const byId = events.find(e => String(e?.id) === String(eventId));
    if (byId) return byId;
  }
  if (eventName) {
    const wanted = normalizeName(eventName);
    const byName = events.find(e => normalizeName(e?.name) === wanted || normalizeName(e?.shortName) === wanted);
    if (byName) return byName;
  }
  return events[0];
}

app.get('/api/espn/pga/scoreboard', async (req, res) => {
  try {
    const dates = req.query.dates;
    if (!dates) return res.status(400).json({ error: 'Missing required query param: dates=YYYYMMDD' });

    const url = `https://site.web.api.espn.com/apis/site/v2/sports/golf/pga/scoreboard?dates=${encodeURIComponent(dates)}`;
    const json = await fetchJson(url);
    res.json(json);
  } catch (err) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

app.get('/api/event/players', async (req, res) => {
  try {
    const dates = req.query.dates;
    const playersParam = req.query.players;
    if (!dates) return res.status(400).json({ error: 'Missing required query param: dates=YYYYMMDD' });
    if (!playersParam) return res.status(400).json({ error: 'Missing required query param: players=comma-separated list' });

    const wanted = playersParam.split(',').map(s => s.trim()).filter(Boolean);

    const url = `https://site.web.api.espn.com/apis/site/v2/sports/golf/pga/scoreboard?dates=${encodeURIComponent(dates)}`;
    const json = await fetchJson(url);
    const event = selectEvent(json, { eventId: req.query.eventId, eventName: req.query.eventName });
    const competition = event?.competitions?.[0];
    const competitors = competition?.competitors || [];

    const byNormalizedFull = new Map();
    const byLastName = new Map();
    for (const c of competitors) {
      const fullName = competitorName(c);
      if (!fullName) continue;
      byNormalizedFull.set(normalizeName(fullName), c);
      const ln = lastNameKey(fullName);
      if (!byLastName.has(ln)) byLastName.set(ln, []);
      byLastName.get(ln).push(c);
    }

    function findCompetitor(wantedName) {
      const exact = byNormalizedFull.get(normalizeName(wantedName));
      if (exact) return { competitor: exact, method: 'exact' };
      const ln = lastNameKey(wantedName);
      const candidates = byLastName.get(ln) || [];
      if (candidates.length === 1) return { competitor: candidates[0], method: 'lastName' };
      return { competitor: null, method: null, candidates: candidates.map(c => competitorName(c)).filter(Boolean) };
    }

    const out = [];
    const missing = [];
    const ambiguous = [];

    for (const name of wanted) {
      const found = findCompetitor(name);
      if (!found.competitor) {
        missing.push(name);
        if (found.candidates?.length) ambiguous.push({ wanted: name, candidates: found.candidates });
        continue;
      }
      const c = found.competitor;
      const fullName = competitorName(c);

      const rounds = (c?.linescores || []).map(ls => {
        const rel = parseRoundRelativeToPar(ls?.displayValue);
        const eagles = countEaglesFromHoleLinescores(ls?.linescores);
        const holesPlayed = countHolesPlayedFromHoleLinescores(ls?.linescores);
        const holesLeft = Math.max(0, 18 - holesPlayed);
        return {
          period: ls?.period,
          relativeToPar: rel,
          eagles,
          holesPlayed,
          holesLeft,
        };
      });

      out.push({
        athleteId: c?.id,
        name: fullName,
        matchedFrom: name,
        matchMethod: found.method,
        totalRelativeToPar: parseRoundRelativeToPar(c?.score),
        rounds,
      });
    }

    res.json({
      event: {
        id: event?.id,
        name: event?.name,
        date: event?.date,
      },
      players: out,
      missing,
      ambiguous,
    });
  } catch (err) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

import fs from 'node:fs/promises';
import path from 'node:path';

async function loadContestConfig(slug) {
  const file = new URL(`../data/${slug}.json`, import.meta.url);
  const raw = await fs.readFile(file, 'utf8');
  return JSON.parse(raw);
}

function loadArchivedContests() {
  return JSON.parse(process.env.GOLFBOYZ_HISTORY_JSON || '{}');
}

async function listContestConfigs() {
  const dir = new URL('../data/', import.meta.url);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const configs = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const slug = entry.name.replace(/\.json$/, '');
      const raw = await fs.readFile(new URL(`../data/${entry.name}`, import.meta.url), 'utf8');
      const cfg = JSON.parse(raw);
      const tournament = cfg.tournament || {};
      if (!tournament.dates) continue;
      configs.push({
        slug,
        name: tournament.name || slug,
        dates: String(tournament.dates),
        eventId: tournament.eventId || null,
        timezone: tournament.timezone || tournament.timeZone || tournament.localTimezone || 'America/New_York',
        refreshMinutes: tournament.refreshMinutes || 5,
      });
    } catch (_err) {
      // Ignore malformed scratch configs.
    }
  }
  const bySlug = new Map(configs.map(contest => [contest.slug, contest]));
  for (const entry of Object.values(loadArchivedContests())) {
    bySlug.set(entry.metadata.slug, entry.metadata);
  }
  return [...bySlug.values()].sort((a, b) => b.dates.localeCompare(a.dates) || a.name.localeCompare(b.name));
}

async function contestsHandler(_req, res) {
  try {
    const contests = await listContestConfigs();
    res.json({ contests, current: contests[0] || null });
  } catch (err) {
    res.status(500).json({ error: String(err?.message || err) });
  }
}

app.get(['/api/contests', '/data/contests'], contestsHandler);

function getActiveRound(competition) {
  const p = competition?.status?.period;
  return Number.isFinite(p) ? p : null;
}

function computeCutLine(competitors, activeRound) {
  if (!Number.isFinite(activeRound) || activeRound < 2) return null;
  const rows = (competitors || [])
    .map(c => ({
      name: competitorName(c),
      order: Number(c?.order),
      total: parseRoundRelativeToPar(c?.score),
    }))
    .filter(c => Number.isFinite(c.order) && Number.isFinite(c.total))
    .sort((a, b) => a.order - b.order);

  const target = rows[64];
  if (!target) return null;
  const playersAtOrBelow = rows.filter(c => c.total <= target.total).length;
  return {
    type: activeRound <= 2 ? 'projected' : 'actual',
    line: target.total,
    playersAtOrBelow,
    basis: 'top 65 and ties',
  };
}

function bestK(values, k) {
  const vs = values.filter(v => v != null && Number.isFinite(v)).slice().sort((a, b) => a - b);
  return vs.slice(0, k);
}

function computeMadeCutBonuses(participants, activeRound, playersPerParticipant = 4, eligible = true) {
  const N = participants.length;
  const madeCutValue = 10;
  const cutHasHappened = Number.isFinite(activeRound) && activeRound >= 3;
  if (!eligible || !cutHasHappened || !N) {
    return participants.map(p => ({ ...p, allMadeCut: false, madeCutBonusNet: 0 }));
  }

  const allMadeCutNames = participants
    .filter(p => {
      const players = p.players || [];
      return players.length === playersPerParticipant && players.every(pl => pl && pl.inactive === false);
    })
    .map(p => p.name);
  const allMadeCutSet = new Set(allMadeCutNames);
  const winnerCount = allMadeCutNames.length;

  return participants.map(p => {
    const allMadeCut = allMadeCutSet.has(p.name);
    const madeCutBonusNet = allMadeCut
      ? madeCutValue * (N - winnerCount)
      : -madeCutValue * winnerCount;
    return { ...p, allMadeCut, madeCutBonusNet };
  });
}

function computeDailyPayouts(participantsForDay) {
  // participantsForDay: [{ name, todayScore, teamEagles }]
  // Default ladders by entrant count
  const ladderByN = {
    5: [60, 30, 0, -30, -60],
    6: [60, 40, 20, -20, -40, -60],
  };
  const payoutsByPlace = ladderByN[participantsForDay.length] || ladderByN[5];
  const ranked = participantsForDay
    .slice()
    .filter(p => p.todayScore != null)
    .sort((a, b) => a.todayScore - b.todayScore);

  // tie split: average the occupied payout slots
  const placeMap = new Map();
  let i = 0;
  while (i < ranked.length) {
    const score = ranked[i].todayScore;
    let j = i + 1;
    while (j < ranked.length && ranked[j].todayScore === score) j++;
    const placeStart = i + 1;
    const placeEnd = j;
    const slice = payoutsByPlace.slice(placeStart - 1, placeEnd);
    const placePayout = slice.length ? slice.reduce((a, b) => a + b, 0) / slice.length : 0;
    for (let k = i; k < j; k++) {
      placeMap.set(ranked[k].name, { placeStart, placeEnd, placePayout });
    }
    i = j;
  }

  const N = participantsForDay.length;
  const eagleValue = 5;
  const hioValue = 50;
  const totalEagles = participantsForDay.reduce((sum, p) => sum + (Number.isFinite(p.teamEagles) ? p.teamEagles : 0), 0);
  const totalHio = participantsForDay.reduce((sum, p) => sum + (Number.isFinite(p.teamHolesInOne) ? p.teamHolesInOne : 0), 0);

  return participantsForDay.map(p => {
    const e = Number.isFinite(p.teamEagles) ? p.teamEagles : 0;
    const h = Number.isFinite(p.teamHolesInOne) ? p.teamHolesInOne : 0;
    const place = placeMap.get(p.name) || null;
    const placePayout = place?.placePayout ?? null;
    const eagleNet = eagleValue * (N * e - totalEagles);
    const hioNet = hioValue * (N * h - totalHio);
    const dailyNet = (placePayout ?? 0) + eagleNet + hioNet;
    return { ...p, place, placePayout, eagleNet, hioNet, dailyNet };
  });
}

async function contestHandler(req, res) {
  try {
    const dates = req.query.dates;
    const slug = req.query.slug;
    if (!dates) return res.status(400).json({ error: 'Missing required query param: dates=YYYYMMDD' });
    if (!slug) return res.status(400).json({ error: 'Missing required query param: slug (e.g. cognizant-classic)' });

    const archive = loadArchivedContests();
    if (Object.hasOwn(archive, slug)) {
      const entry = archive[slug];
      if (dates !== entry.metadata.dates) return res.status(400).json({ error: 'Date does not match archived contest.' });
      return res.json(entry.result);
    }

    const cfg = await loadContestConfig(slug);

    const url = `https://site.web.api.espn.com/apis/site/v2/sports/golf/pga/scoreboard?dates=${encodeURIComponent(dates)}`;
    const json = await fetchJson(url);
    const event = selectEvent(json, { eventId: cfg.tournament?.eventId, eventName: cfg.tournament?.eventName || cfg.tournament?.name });
    const competition = event?.competitions?.[0];
    const competitors = competition?.competitors || [];
    const cutLine = computeCutLine(competitors, getActiveRound(competition));

    // Build quick lookup maps
    const byNormalizedFull = new Map();
    const byLastName = new Map();
    for (const c of competitors) {
      const fullName = competitorName(c);
      if (!fullName) continue;
      byNormalizedFull.set(normalizeName(fullName), c);
      const ln = lastNameKey(fullName);
      if (!byLastName.has(ln)) byLastName.set(ln, []);
      byLastName.get(ln).push(c);
    }

    function findCompetitor(name) {
      const exact = byNormalizedFull.get(normalizeName(name));
      if (exact) return { competitor: exact, method: 'exact' };
      const ln = lastNameKey(name);
      const candidates = byLastName.get(ln) || [];
      if (candidates.length === 1) return { competitor: candidates[0], method: 'lastName' };
      return { competitor: null, method: null, candidates: candidates.map(c => competitorName(c)).filter(Boolean) };
    }

    const activeRound = getActiveRound(competition);

    const participants = [];
    const problems = [];

    // Determine max round present in data (for aggregate)
    const maxRound = competitors.reduce((m, c) => {
      const ls = (c?.linescores || []).filter(x =>
        Number.isFinite(x?.period) && parseRoundRelativeToPar(x?.displayValue) != null
      );
      const lp = ls.length ? Math.max(...ls.map(x => x.period)) : 0;
      return Math.max(m, lp);
    }, 0);

    for (const p of cfg.participants || []) {
      const roster = p.players || [];
      const playerRows = [];

      for (const wantedName of roster) {
        const found = findCompetitor(wantedName);
        if (!found.competitor) {
          problems.push({ participant: p.name, player: wantedName, issue: 'notFound', candidates: found.candidates || [] });
          playerRows.push({ wantedName, name: null, nameDisplay: wantedName, round: null, holesLeft: null, eagles: null, inactive: null, lastPeriod: null });
          continue;
        }
        const c = found.competitor;
        const fullName = competitorName(c);

        const allLs = (c?.linescores || []).filter(ls => ls && Number.isFinite(ls?.period));
        const lastPeriod = allLs.length ? Math.max(...allLs.map(ls => ls.period)) : null;

        const roundLs = allLs.find(ls => ls?.period === activeRound) || null;
        const parsedRoundRel = parseRoundRelativeToPar(roundLs?.displayValue);
        const roundDv = String(roundLs?.displayValue || '').trim().toUpperCase();
        const holesPlayed = countHolesPlayedFromHoleLinescores(roundLs?.linescores);
        const scheduledThisRound = !!(roundLs && roundDv === '-' && holesPlayed === 0 && hasScheduledStartTime(roundLs));
        const roundRel = parsedRoundRel ?? (scheduledThisRound ? 0 : null);
        const hasPriorRoundScore = allLs.some(ls => ls?.period && ls.period < activeRound && parseRoundRelativeToPar(ls?.displayValue) != null);
        // NOTE: ESPN uses displayValue "-" for "hasn't started this round yet".
        // Only treat "-" as WD-like if they have no prior-round score AND they do NOT have a scheduled start time.
        const wdLike = ['WD', 'DQ', 'CUT'].includes(roundDv) || (roundDv === '-' && !hasPriorRoundScore && !scheduledThisRound);
        const cutLike = !!(activeRound >= 3 && hasPriorRoundScore && roundDv === '-' && holesPlayed === 0 && !scheduledThisRound);


        // If the event has advanced to activeRound, but this player has no linescore for it,
        // treat them as inactive for this round (likely missed cut / WD / not in field).
        const inactive = !!(wdLike || cutLike || (activeRound && !roundLs && lastPeriod && lastPeriod < activeRound));

        // If player has no data for this round yet (hasn't teed off), treat as 18 holes left.
        const hasStartedThisRound = roundLs && holesPlayed > 0;
        const holesLeft = !activeRound
          ? 18
          : inactive
            ? null
            : hasStartedThisRound
              ? Math.max(0, 18 - holesPlayed)
              : 18;
        const eagles = inactive ? null : countEaglesFromHoleLinescores(roundLs?.linescores);
        const holesInOne = inactive ? null : countHolesInOneFromHoleLinescores(roundLs?.linescores);

        playerRows.push({
          wantedName,
          name: fullName,
          nameDisplay: inactive ? (wdLike && !cutLike ? `[WD] ${fullName}` : `[CUT] ${fullName}`) : fullName,
          matchMethod: found.method,
          round: inactive ? null : roundRel,
          holesLeft,
          eagles,
          holesInOne,
          inactive,
          lastPeriod,
          linescores: allLs, // used for aggregate
        });
      }

      // Best 2 (lowest) of the available round scores (including in-progress)
      const counting = bestK(playerRows.map(r => r.round), cfg.rules?.countingScoresPerRound ?? 2);
      let todayScore = counting.reduce((a, b) => a + b, 0);

      // Weekend rule: if fewer than 2 golfers are active on Sat/Sun (round 3/4),
      // the team is automatically last place for placement payout purposes.
      const activePlayers = playerRows.filter(r => r.inactive === false).length;
      const forcedLast = !!(activeRound && activeRound >= 3 && activePlayers < 2);
      if (forcedLast) {
        todayScore = 9999;
      }

      const teamHolesLeft = playerRows.reduce((sum, r) => sum + (Number.isFinite(r.holesLeft) ? r.holesLeft : 0), 0);
      const teamEagles = playerRows.reduce((sum, r) => sum + (Number.isFinite(r.eagles) ? r.eagles : 0), 0);
      const teamHolesInOne = playerRows.reduce((sum, r) => sum + (Number.isFinite(r.holesInOne) ? r.holesInOne : 0), 0);

      participants.push({
        name: p.name,
        rosterCount: roster.length,
        players: playerRows.map(({ linescores, ...rest }) => rest),
        _playersWithLinescores: playerRows,
        counting,
        todayScore: Number.isFinite(todayScore) ? todayScore : null,
        teamHolesLeft,
        teamEagles,
        teamHolesInOne,
        forcedLast,
      });

      if ((cfg.rules?.playersPerParticipant ?? 4) !== roster.length) {
        problems.push({ participant: p.name, issue: 'rosterSize', expected: cfg.rules?.playersPerParticipant ?? 4, actual: roster.length });
      }
    }

    // Rank: lowest todayScore wins (golf)
    const ranked = participants
      .slice()
      .filter(p => p.todayScore != null)
      .sort((a, b) => a.todayScore - b.todayScore);

    // Add daily payout fields for the current active round, plus one-time made-cut bonus.
    const playersPerParticipant = cfg.rules?.playersPerParticipant ?? 4;
    const participantsWithDailyPayouts = computeDailyPayouts(participants);
    const madeCutBonusEligible = cfg.rules?.madeCutBonusEligible !== false;
    const participantsWithPayouts = computeMadeCutBonuses(participantsWithDailyPayouts, activeRound, playersPerParticipant, madeCutBonusEligible);

    // Aggregate payouts across rounds 1..maxRound (or 1..activeRound if maxRound not present)
    const aggMax = maxRound || activeRound || 0;
    const aggregate = {
      throughRound: aggMax,
      rounds: [],
      totals: {},
    };
    for (const p of participantsWithPayouts) {
      aggregate.totals[p.name] = { placePayout: 0, eagleNet: 0, hioNet: 0, madeCutBonusNet: 0, dailyNet: 0, totalNet: 0 };
    }

    for (let r = 1; r <= aggMax; r++) {
      const perRound = participants.map(team => {
        const rows = team._playersWithLinescores.map(pr => {
          const ls = (pr.linescores || []).find(x => x?.period === r) || null;
          const rel = parseRoundRelativeToPar(ls?.displayValue);
          const holesPlayedR = countHolesPlayedFromHoleLinescores(ls?.linescores);
          const roundDvR = String(ls?.displayValue || '').trim().toUpperCase();
          const scheduledRoundR = !!(ls && roundDvR === '-' && holesPlayedR === 0 && hasScheduledStartTime(ls));
          const hasPriorRoundScoreR = (pr.linescores || []).some(x => x?.period && x.period < r && parseRoundRelativeToPar(x?.displayValue) != null);
          const cutRound = !!(r >= 3 && hasPriorRoundScoreR && roundDvR === '-' && holesPlayedR === 0 && !scheduledRoundR);
          const inactiveRound = !!(cutRound || (r && !ls && pr.lastPeriod && pr.lastPeriod < r));
          const eaglesR = inactiveRound ? 0 : countEaglesFromHoleLinescores(ls?.linescores);
          const hioR = inactiveRound ? 0 : countHolesInOneFromHoleLinescores(ls?.linescores);
          return { rel: inactiveRound ? null : (rel ?? (scheduledRoundR ? 0 : null)), inactive: inactiveRound, eagles: inactiveRound ? 0 : eaglesR, hio: inactiveRound ? 0 : hioR };
        });

        const activeCountR = rows.filter(x => x.inactive === false).length;
        const forcedLastR = (r >= 3 && activeCountR < 2);

        const countingR = bestK(rows.map(x => x.rel), cfg.rules?.countingScoresPerRound ?? 2);
        let scoreR = countingR.length ? countingR.reduce((a, b) => a + b, 0) : null;
        if (forcedLastR) scoreR = 9999;

        const eaglesTeamR = rows.reduce((s, x) => s + (Number.isFinite(x.eagles) ? x.eagles : 0), 0);
        const hioTeamR = rows.reduce((s, x) => s + (Number.isFinite(x.hio) ? x.hio : 0), 0);
        return { name: team.name, todayScore: scoreR, teamEagles: eaglesTeamR, teamHolesInOne: hioTeamR, forcedLast: forcedLastR };
      });

      const perRoundWith = computeDailyPayouts(perRound);
      aggregate.rounds.push({ round: r, participants: perRoundWith });
      for (const t of perRoundWith) {
        aggregate.totals[t.name].placePayout += t.placePayout ?? 0;
        aggregate.totals[t.name].eagleNet += t.eagleNet ?? 0;
        aggregate.totals[t.name].hioNet += t.hioNet ?? 0;
        aggregate.totals[t.name].dailyNet += t.dailyNet ?? 0;
      }
    }

    // One-time made-cut bonus once the cut has happened.
    const madeCutByName = new Map(participantsWithPayouts.map(p => [p.name, p.madeCutBonusNet ?? 0]));
    for (const teamName of Object.keys(aggregate.totals)) {
      const madeCutBonusNet = madeCutByName.get(teamName) ?? 0;
      aggregate.totals[teamName].madeCutBonusNet = madeCutBonusNet;
      aggregate.totals[teamName].totalNet = (aggregate.totals[teamName].dailyNet ?? 0) + madeCutBonusNet;
    }

    // Champion bonus (final only)
    const N = participantsWithPayouts.length;
    const championPerPerson = (N === 6 ? 30 : 50);
    const isFinal = (
      competition?.status?.type?.state === 'post'
      && Number.isFinite(activeRound)
      && activeRound >= 4
    ) || cfg?.champion?.bonusApplied === true;

    let champion = null;
    if (isFinal) {
      const champComp = (competitors || []).find(c => c?.order === 1) || null;
      const champName = competitorName(champComp) || null;

      if (champName) {
        const champNorm = normalizeName(champName);
        const teamsWithChamp = participantsWithPayouts.filter(team =>
          (team.players || []).some(pl => {
            const n = pl?.name || pl?.wantedName;
            return n && normalizeName(n) === champNorm;
          })
        );

        if (teamsWithChamp.length === 1) {
          const winnerTeam = teamsWithChamp[0].name;
          const winnerNet = championPerPerson * (N - 1);

          champion = {
            name: champName,
            team: winnerTeam,
            perPerson: championPerPerson,
            net: winnerNet,
            bonusApplied: true,
          };

          // Apply to aggregate totals
          for (const teamName of Object.keys(aggregate.totals)) {
            const championNet = (teamName === winnerTeam) ? winnerNet : -championPerPerson;
            aggregate.totals[teamName].championNet = championNet;
            aggregate.totals[teamName].finalNet = (aggregate.totals[teamName].totalNet ?? aggregate.totals[teamName].dailyNet ?? 0) + championNet;
          }
        } else {
          champion = {
            name: champName,
            bonusApplied: false,
            reason: teamsWithChamp.length === 0 ? 'notRostered' : 'ambiguousRoster',
            teams: teamsWithChamp.map(t => t.name),
          };
        }
      } else {
        champion = { bonusApplied: false, reason: 'noChampionFound' };
      }
    }

    // cleanup internal
    for (const p of participantsWithPayouts) delete p._playersWithLinescores;


    res.json({
      event: {
        id: event?.id,
        name: event?.name,
        date: event?.date,
        activeRound,
        cutLine,
      },
      contest: {
        slug,
        name: cfg?.tournament?.name,
        rules: cfg?.rules,
      },
      participants: participantsWithPayouts,
      ranked,
      champion,
      payouts: {
        placement: (participantsWithPayouts.length === 6
          ? [60, 40, 20, -20, -40, -60]
          : [60, 30, 0, -30, -60]
        ).slice(0, participantsWithPayouts.length),
        eagleValue: 5,
        hioValue: 50,
        madeCutValue: 10,
        madeCutBonusEligible,
        madeCutFormula: "allMadeCut teams receive $10 from every non-allMadeCut entrant; perfect teams cancel against each other",
        eagleNetFormula: "5 * (N * teamEagles - totalEagles)",
        hioNetFormula: "50 * (N * teamHolesInOne - totalHio)",
        tournamentChampionPerPerson: championPerPerson,
      },
      aggregate,
      problems,
    });
  } catch (err) {
    res.status(500).json({ error: String(err?.message || err) });
  }
}

app.get(['/api/contest', '/data/contest'], contestHandler);

app.listen(PORT, () => {
  console.log(`golf-dashboard running: http://localhost:${PORT}`);
});
