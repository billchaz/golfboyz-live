const state = { contests: [], current: null, timer: null };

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
  const json = await fetchJson('/api/contests');
  state.contests = json.contests || [];
  els.select.innerHTML = '';
  for (const contest of state.contests) {
    const option = document.createElement('option');
    option.value = contest.slug;
    option.textContent = contest.dates + ' - ' + contest.name;
    els.select.appendChild(option);
  }
  const params = new URLSearchParams(location.search);
  const wanted = params.get('slug');
  state.current = state.contests.find(c => c.slug === wanted) || json.current || state.contests[0] || null;
  if (state.current) els.select.value = state.current.slug;
}

function renderSummary(contest) {
  const rows = [...(contest.participants || [])].sort((a, b) => {
    const an = (a.dailyNet || 0) + (a.madeCutBonusNet || 0);
    const bn = (b.dailyNet || 0) + (b.madeCutBonusNet || 0);
    return bn - an || (a.todayScore ?? 9999) - (b.todayScore ?? 9999) || String(a.name).localeCompare(String(b.name));
  });
  els.summary.innerHTML = '';
  rows.forEach((team, idx) => {
    const net = (team.dailyNet || 0) + (team.madeCutBonusNet || 0);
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
  const table = document.createElement('table');
  table.innerHTML = '<thead><tr><th>Player</th><th>Team</th><th>Today</th><th>HL</th><th>E</th><th>HIO</th><th class="hide-mobile">Status</th></tr></thead>';
  const body = document.createElement('tbody');
  for (const team of contest.participants || []) {
    const players = [...(team.players || [])].sort((a, b) => (a.round ?? 999) - (b.round ?? 999));
    for (const player of players) {
      const tr = document.createElement('tr');
      const name = player.nameDisplay || player.name || player.wantedName || '--';
      const nameCell = cell(name);
      nameCell.innerHTML = name + '<div class="player-team">' + team.name + '</div>';
      tr.appendChild(nameCell);
      tr.appendChild(cell(team.name));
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
  }
  table.appendChild(body);
  els.players.innerHTML = '';
  els.players.appendChild(table);
}

function renderAggregate(contest) {
  const totals = contest.aggregate?.totals || {};
  const rows = Object.entries(totals).map(([team, t]) => {
    const net = t.finalNet ?? t.totalNet ?? ((t.dailyNet || 0) + (t.madeCutBonusNet || 0));
    return { team, ...t, net };
  }).sort((a, b) => b.net - a.net || a.team.localeCompare(b.team));
  const table = document.createElement('table');
  table.innerHTML = '<thead><tr><th>Team</th><th>Place</th><th>Eagles</th><th>HIO</th><th>Cut</th><th>Champ</th><th>Net</th></tr></thead>';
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
}

async function loadContest() {
  if (!state.current) return;
  els.error.textContent = '';
  const contest = await fetchJson('/api/contest?dates=' + encodeURIComponent(state.current.dates) + '&slug=' + encodeURIComponent(state.current.slug));
  const active = contest.event?.activeRound ?? '--';
  const now = new Date();
  els.meta.textContent = (contest.contest?.name || state.current.name) + ' · R' + active + ' · refreshed ' + now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  renderSummary(contest);
  renderPlayers(contest);
  renderAggregate(contest);
}

async function boot() {
  try {
    await loadContests();
    await loadContest();
    clearInterval(state.timer);
    state.timer = setInterval(() => loadContest().catch(err => { els.error.textContent = String(err.message || err); }), 60 * 1000);
  } catch (err) {
    els.error.textContent = String(err.message || err);
    els.meta.textContent = 'Could not load dashboard';
  }
}

els.refresh.addEventListener('click', () => loadContest().catch(err => { els.error.textContent = String(err.message || err); }));
els.select.addEventListener('change', () => {
  state.current = state.contests.find(c => c.slug === els.select.value) || state.current;
  const url = new URL(location.href);
  url.searchParams.set('slug', state.current.slug);
  history.replaceState(null, '', url);
  loadContest().catch(err => { els.error.textContent = String(err.message || err); });
});

boot();
