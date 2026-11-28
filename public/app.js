const LIFETIME_VALUE = '__lifetime__';
const LIFETIME_TEAM_NAMES = new Map([
  ['doug', 'Doug'], ['douglas', 'Doug'],
  ['greg', 'Greg'], ['gregory', 'Greg'],
  ['dave', 'Dave'], ['david', 'Dave'], ['david hunt', 'Dave'],
  ['phil', 'Phil'], ['philip', 'Phil'],
  ['mark', 'Mark'], ['scott', 'Scott'],
]);

const state = {
  contests: [],
  current: null,
  timer: null,
  sort: {
    summary: { key: 'net', dir: 'desc' },
    players: { key: 'round', dir: 'asc' },
    aggregate: { key: 'net', dir: 'desc' },
    lifetime: { key: 'net', dir: 'desc' },
  },
};

const els = {
  select: document.getElementById('contestSelect'),
  refresh: document.getElementById('refresh'),
  meta: document.getElementById('meta'),
  error: document.getElementById('error'),
  summary: document.getElementById('summary'),
  players: document.getElementById('players'),
  aggregate: document.getElementById('aggregate'),
};

function score(n) {
  if (n == null) return '--';
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n);
  if (v === 0) return 'E';
  return v > 0 ? '+' + v : String(v);
}

function money(n) {
  if (n == null) return '--';
  const v = Number(n);
  if (!Number.isFinite(v)) return '--';
  if (Math.abs(v) < 1e-9) return '$0';
  const sign = v > 0 ? '+' : '-';
  const abs = Math.abs(v);
  const amount = Math.abs(abs - Math.round(abs)) < 1e-9 ? String(Math.round(abs)) : abs.toFixed(1);
  return sign + '$' + amount;
}

function moneyClass(n) {
  const v = Number(n || 0);
  return v > 0 ? 'pos' : v < 0 ? 'neg' : '';
}

function scoreClass(n) {
  const v = Number(n || 0);
  return v < 0 ? 'neg' : v > 0 ? 'pos' : '';
}

function cell(text, className = '') {
  const td = document.createElement('td');
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

function numeric(value, fallback = 999999) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function totalNet(team) {
  return team.finalNet ?? team.totalNet ?? ((team.dailyNet || 0) + (team.madeCutBonusNet || 0));
}

function compareRows(a, b, key, dir, getters) {
  const get = getters[key] || getters.name || (row => row[key]);
  const av = get(a);
  const bv = get(b);
  let cmp;
  if (typeof av === 'string' || typeof bv === 'string') {
    cmp = String(av ?? '').localeCompare(String(bv ?? ''));
  } else {
    cmp = numeric(av, key === 'holesLeft' ? -1 : 999999) - numeric(bv, key === 'holesLeft' ? -1 : 999999);
  }
  return dir === 'desc' ? -cmp : cmp;
}

function setSort(scope, key) {
  const current = state.sort[scope];
  current.dir = current.key === key && current.dir === 'asc' ? 'desc' : 'asc';
  current.key = key;
}

function sortButton(scope, key, label) {
  const active = state.sort[scope].key === key ? state.sort[scope].dir : '';
  return '<button type="button" data-sort-scope="' + scope + '" data-sort-key="' + key + '" data-active="' + active + '">' + label + '</button>';
}

function wireSort(container, scope, rerender) {
  container.querySelectorAll('[data-sort-scope="' + scope + '"]').forEach(button => {
    button.addEventListener('click', () => {
      setSort(scope, button.dataset.sortKey);
      rerender();
    });
  });
}

function statusPill(player) {
  if (player.inactive) return '<span class="pill bad">cut/wd</span>';
  const hl = player.holesLeft;
  if (hl === 0) return '<span class="pill good">done</span>';
  if (hl == null) return '<span class="pill">--</span>';
  return '<span class="pill">' + hl + ' left</span>';
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error || 'HTTP ' + res.status);
  return json;
}

async function loadContests() {
  const json = await fetchJson('/data/contests');
  state.contests = json.contests || [];
  els.select.innerHTML = '';

  const lifetime = document.createElement('option');
  lifetime.value = LIFETIME_VALUE;
  lifetime.textContent = 'Lifetime';
  els.select.appendChild(lifetime);

  for (const contest of state.contests) {
    const option = document.createElement('option');
    option.value = contest.slug;
    option.textContent = contest.dates + ' - ' + contest.name;
    els.select.appendChild(option);
  }

  const params = new URLSearchParams(location.search);
  const wanted = params.get('slug');
  if (wanted === LIFETIME_VALUE) {
    state.current = { slug: LIFETIME_VALUE, name: 'Lifetime' };
  } else {
    state.current = state.contests.find(c => c.slug === wanted) || json.current || state.contests[0] || null;
  }
  if (state.current) els.select.value = state.current.slug;
}

function renderCutLine(cutLine) {
  if (!cutLine) return '';
  const label = cutLine.type === 'projected' ? 'Projected cut' : 'Cut line';
  return '<span class="cutline">' + label + ' ' + score(cutLine.line) + ' (' + cutLine.basis + ')</span>';
}

function renderSummary(contest) {
  const sort = state.sort.summary;
  const rows = [...(contest.participants || [])].sort((a, b) => compareRows(a, b, sort.key, sort.dir, {
    name: row => row.name,
    today: row => row.todayScore,
    holesLeft: row => row.teamHolesLeft,
    eagles: row => row.teamEagles,
    hio: row => row.teamHolesInOne,
    cut: row => row.madeCutBonusNet,
    net: row => totalNet(row),
  }) || String(a.name).localeCompare(String(b.name)));

  els.summary.innerHTML = '';
  rows.forEach((team, idx) => {
    const net = totalNet(team);
    const div = document.createElement('article');
    div.className = 'team';
    div.innerHTML = '<div class="rank">#' + (idx + 1) + '</div>' +
      '<h2>' + team.name + '</h2>' +
      '<div class="big score ' + scoreClass(team.todayScore) + '">' + score(team.todayScore) + '</div>' +
      '<div class="money ' + moneyClass(net) + '">' + money(net) + '</div>' +
      '<div class="smallgrid">' +
        '<div>HL ' + (team.teamHolesLeft ?? '--') + '</div>' +
        '<div>E ' + (team.teamEagles ?? '--') + '</div>' +
        '<div>Cut ' + money(team.madeCutBonusNet || 0) + '</div>' +
        '<div>HIO ' + (team.teamHolesInOne ?? 0) + '</div>' +
      '</div>';
    els.summary.appendChild(div);
  });
}

function renderPlayers(contest) {
  const rows = [];
  for (const team of contest.participants || []) {
    for (const player of team.players || []) rows.push({ team: team.name, ...player });
  }

  const sort = state.sort.players;
  rows.sort((a, b) => compareRows(a, b, sort.key, sort.dir, {
    player: row => row.nameDisplay || row.name || row.wantedName || '',
    team: row => row.team,
    round: row => row.round,
    holesLeft: row => row.holesLeft,
    eagles: row => row.eagles,
    hio: row => row.holesInOne,
    status: row => row.inactive ? 1 : 0,
  }));

  const table = document.createElement('table');
  table.innerHTML = '<thead><tr>' +
    '<th>' + sortButton('players', 'player', 'Player') + '</th>' +
    '<th>' + sortButton('players', 'team', 'Team') + '</th>' +
    '<th>' + sortButton('players', 'round', 'Today') + '</th>' +
    '<th>' + sortButton('players', 'holesLeft', 'HL') + '</th>' +
    '<th>' + sortButton('players', 'eagles', 'E') + '</th>' +
    '<th>' + sortButton('players', 'hio', 'HIO') + '</th>' +
    '<th class="hide-mobile">' + sortButton('players', 'status', 'Status') + '</th>' +
    '</tr></thead>';
  const body = document.createElement('tbody');
  for (const player of rows) {
    const tr = document.createElement('tr');
    const name = player.nameDisplay || player.name || player.wantedName || '--';
    const nameCell = cell(name);
    nameCell.innerHTML = name + '<div class="player-team">' + player.team + '</div>';
    tr.appendChild(nameCell);
    tr.appendChild(cell(player.team));
    tr.appendChild(cell(score(player.round), 'score ' + scoreClass(player.round)));
    tr.appendChild(cell(player.holesLeft ?? '--'));
    tr.appendChild(cell(player.eagles ?? '--'));
    tr.appendChild(cell(player.holesInOne ?? '--'));
    const status = document.createElement('td');
    status.className = 'hide-mobile';
    status.innerHTML = statusPill(player);
    tr.appendChild(status);
    body.appendChild(tr);
  }
  table.appendChild(body);
  els.players.innerHTML = '';
  els.players.appendChild(table);
  wireSort(els.players, 'players', () => renderPlayers(contest));
}

function renderAggregate(contest) {
  const totals = contest.aggregate?.totals || {};
  const sort = state.sort.aggregate;
  const rows = Object.entries(totals).map(([team, t]) => ({ team, ...t, net: totalNet(t) }))
    .sort((a, b) => compareRows(a, b, sort.key, sort.dir, {
      team: row => row.team,
      place: row => row.placePayout,
      eagles: row => row.eagleNet,
      hio: row => row.hioNet,
      cut: row => row.madeCutBonusNet,
      champ: row => row.championNet,
      net: row => row.net,
    }));

  const table = document.createElement('table');
  table.innerHTML = '<thead><tr>' +
    '<th>' + sortButton('aggregate', 'team', 'Team') + '</th>' +
    '<th>' + sortButton('aggregate', 'place', 'Place') + '</th>' +
    '<th>' + sortButton('aggregate', 'eagles', 'Eagles') + '</th>' +
    '<th>' + sortButton('aggregate', 'hio', 'HIO') + '</th>' +
    '<th>' + sortButton('aggregate', 'cut', 'Cut') + '</th>' +
    '<th>' + sortButton('aggregate', 'champ', 'Champ') + '</th>' +
    '<th>' + sortButton('aggregate', 'net', 'Net') + '</th>' +
    '</tr></thead>';
  const body = document.createElement('tbody');
  for (const row of rows) {
    const tr = document.createElement('tr');
    tr.appendChild(cell(row.team));
    tr.appendChild(cell(money(row.placePayout)));
    tr.appendChild(cell(money(row.eagleNet)));
    tr.appendChild(cell(money(row.hioNet)));
    tr.appendChild(cell(money(row.madeCutBonusNet)));
    tr.appendChild(cell(row.championNet == null ? '--' : money(row.championNet)));
    tr.appendChild(cell(money(row.net), 'money ' + moneyClass(row.net)));
    body.appendChild(tr);
  }
  table.appendChild(body);
  els.aggregate.innerHTML = '';
  els.aggregate.appendChild(table);
  wireSort(els.aggregate, 'aggregate', () => renderAggregate(contest));
}

function emptySections() {
  els.summary.innerHTML = '';
  els.players.innerHTML = '';
  els.aggregate.innerHTML = '';
}

async function loadContest() {
  if (!state.current) return;
  if (state.current.slug === LIFETIME_VALUE) return loadLifetime();

  els.error.textContent = '';
  els.meta.textContent = 'Loading ' + state.current.name + '...';
  emptySections();

  const contest = await fetchJson('/data/contest?dates=' + encodeURIComponent(state.current.dates) + '&slug=' + encodeURIComponent(state.current.slug));
  const active = contest.event?.activeRound ?? '--';
  const now = new Date();
  els.meta.innerHTML = (contest.contest?.name || state.current.name) + ' · R' + active + ' · refreshed ' +
    now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ' ' + renderCutLine(contest.event?.cutLine);
  renderSummary(contest);
  renderPlayers(contest);
  renderAggregate(contest);
}

function addLifetimeTotals(target, source) {
  target.placePayout += source.placePayout || 0;
  target.eagleNet += source.eagleNet || 0;
  target.hioNet += source.hioNet || 0;
  target.madeCutBonusNet += source.madeCutBonusNet || 0;
  target.championNet += source.championNet || 0;
  target.net += source.finalNet ?? source.totalNet ?? ((source.dailyNet || 0) + (source.madeCutBonusNet || 0));
}

async function loadLifetime() {
  els.error.textContent = '';
  els.meta.textContent = 'Loading lifetime totals...';
  emptySections();

  const totals = new Map();
  const failures = [];
  for (const contest of state.contests) {
    try {
      const data = await fetchJson('/data/contest?dates=' + encodeURIComponent(contest.dates) + '&slug=' + encodeURIComponent(contest.slug));
      const eventTeams = new Set();
      for (const [name, t] of Object.entries(data.aggregate?.totals || {})) {
        const trimmed = name.trim();
        const team = LIFETIME_TEAM_NAMES.get(trimmed.toLowerCase().replace(/\s+/g, ' ')) ?? trimmed;
        if (!totals.has(team)) {
          totals.set(team, { team, placePayout: 0, eagleNet: 0, hioNet: 0, madeCutBonusNet: 0, championNet: 0, net: 0, events: 0 });
        }
        addLifetimeTotals(totals.get(team), t);
        eventTeams.add(team);
      }
      for (const team of eventTeams) totals.get(team).events += 1;
    } catch (err) {
      failures.push(contest.name + ': ' + String(err.message || err));
    }
  }

  const now = new Date();
  els.meta.textContent = 'Lifetime · ' + totals.size + ' teams · refreshed ' + now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (failures.length) els.error.textContent = 'Some events could not load: ' + failures.slice(0, 3).join('; ');
  renderLifetime([...totals.values()]);
}

function renderLifetime(rows) {
  const sort = state.sort.lifetime;
  rows.sort((a, b) => compareRows(a, b, sort.key, sort.dir, {
    team: row => row.team,
    events: row => row.events,
    place: row => row.placePayout,
    eagles: row => row.eagleNet,
    hio: row => row.hioNet,
    cut: row => row.madeCutBonusNet,
    champ: row => row.championNet,
    net: row => row.net,
  }));

  els.summary.innerHTML = '';
  rows.forEach((team, idx) => {
    const div = document.createElement('article');
    div.className = 'team';
    div.innerHTML = '<div class="rank">#' + (idx + 1) + '</div>' +
      '<h2>' + team.team + '</h2>' +
      '<div class="big money ' + moneyClass(team.net) + '">' + money(team.net) + '</div>' +
      '<div class="smallgrid">' +
        '<div>Events ' + team.events + '</div>' +
        '<div>Place ' + money(team.placePayout) + '</div>' +
        '<div>E ' + money(team.eagleNet) + '</div>' +
        '<div>HIO ' + money(team.hioNet) + '</div>' +
      '</div>';
    els.summary.appendChild(div);
  });

  els.players.innerHTML = '';
  const table = document.createElement('table');
  table.innerHTML = '<thead><tr>' +
    '<th>' + sortButton('lifetime', 'team', 'Team') + '</th>' +
    '<th>' + sortButton('lifetime', 'events', 'Events') + '</th>' +
    '<th>' + sortButton('lifetime', 'place', 'Place') + '</th>' +
    '<th>' + sortButton('lifetime', 'eagles', 'Eagles') + '</th>' +
    '<th>' + sortButton('lifetime', 'hio', 'HIO') + '</th>' +
    '<th>' + sortButton('lifetime', 'cut', 'Cut') + '</th>' +
    '<th>' + sortButton('lifetime', 'champ', 'Champ') + '</th>' +
    '<th>' + sortButton('lifetime', 'net', 'Net') + '</th>' +
    '</tr></thead>';
  const body = document.createElement('tbody');
  for (const row of rows) {
    const tr = document.createElement('tr');
    tr.appendChild(cell(row.team));
    tr.appendChild(cell(row.events));
    tr.appendChild(cell(money(row.placePayout)));
    tr.appendChild(cell(money(row.eagleNet)));
    tr.appendChild(cell(money(row.hioNet)));
    tr.appendChild(cell(money(row.madeCutBonusNet)));
    tr.appendChild(cell(money(row.championNet)));
    tr.appendChild(cell(money(row.net), 'money ' + moneyClass(row.net)));
    body.appendChild(tr);
  }
  table.appendChild(body);
  els.aggregate.innerHTML = '';
  els.aggregate.appendChild(table);
  wireSort(els.aggregate, 'lifetime', () => renderLifetime(rows));
}

async function boot() {
  try {
    await loadContests();
    await loadContest();
    clearInterval(state.timer);
    state.timer = setInterval(() => {
      if (state.current?.slug === LIFETIME_VALUE) return;
      loadContest().catch(err => { els.error.textContent = String(err.message || err); });
    }, 60 * 1000);
  } catch (err) {
    els.error.textContent = String(err.message || err);
    els.meta.textContent = 'Could not load dashboard';
  }
}

els.refresh.addEventListener('click', () => loadContest().catch(err => { els.error.textContent = String(err.message || err); }));
els.select.addEventListener('change', () => {
  state.current = els.select.value === LIFETIME_VALUE
    ? { slug: LIFETIME_VALUE, name: 'Lifetime' }
    : state.contests.find(c => c.slug === els.select.value) || state.current;
  const url = new URL(location.href);
  url.searchParams.set('slug', state.current.slug);
  history.replaceState(null, '', url);
  loadContest().catch(err => { els.error.textContent = String(err.message || err); });
});

boot();
