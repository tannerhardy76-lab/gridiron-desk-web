/* ESPN fantasy leagues (football, basketball, baseball), read from ESPN's fantasy API.
 * ESPN allows browsers to read it directly. Public leagues need only the league ID. Private leagues need the
 * espn_s2 and SWID cookies, which only the Android app can send (window.GDNative.espnGet).
 * Routes: #/espn/<leagueId>[/<tab>[/<teamId>]]   tab: matchups | standings | roster
 */
window.ESPN = (() => {
  const HOST = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/';
  const GAME = { nfl: 'ffl', nba: 'fba', mlb: 'flb' };
  const SPORT = { ffl: 'nfl', fba: 'nba', flb: 'mlb' };
  const GAME_NAME = { ffl: 'Football', fba: 'Basketball', flb: 'Baseball' };
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('gd:' + k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem('gd:' + k, JSON.stringify(v)); } catch {} },
  };
  const native = window.GDNative || null;
  const canPrivate = !!native?.espnGet;
  const fmt = (n) => (Math.round((+n || 0) * 100) / 100).toFixed(2);
  const ord = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

  /* ---------- saved leagues: [{id, game, season, name, team}] ---------- */
  const leagues = () => store.get('espn') || [];
  const saveLeagues = (ls) => store.set('espn', ls);
  const auth = () => store.get('espn-auth') || { s2: '', swid: '' };
  const forSport = (sportKey) => leagues().filter((l) => l.game === GAME[sportKey]);
  const has = (sportKey) => forSport(sportKey).length > 0;

  /* ---------- fetching ---------- */
  const cache = new Map();
  function get(url, ttl = 15_000) {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.t < ttl) return hit.p;
    const a = auth();
    let p;
    if (canPrivate && a.s2 && a.swid) {
      // The app sends the cookies; it answers with the body, or {"__error": status}.
      p = new Promise((res, rej) => {
        try {
          const body = JSON.parse(native.espnGet(url, a.s2, a.swid));
          if (body && '__error' in body) rej(httpError(body.__error)); else res(body);
        } catch (e) { rej(e); }
      });
    } else {
      p = fetch(url, { credentials: 'omit' }).then((r) => { if (!r.ok) throw httpError(r.status); return r.json(); });
    }
    cache.set(url, { t: Date.now(), p });
    p.catch(() => cache.delete(url));
    return p;
  }
  function httpError(status) {
    const e = new Error(status === 401 || status === 403
      ? (canPrivate ? 'This ESPN league is private. Add your espn_s2 and SWID in Settings, or make the league viewable to the public in ESPN.' : 'This ESPN league is private. Ask the league manager to make it viewable to the public in ESPN\'s league settings, or use the Android app with your ESPN login cookies.')
      : status === 404 ? 'ESPN has no league with that ID for this season.' : status ? `ESPN returned ${status}` : 'Couldn\'t reach ESPN.');
    e.status = status;
    return e;
  }
  const leagueUrl = (l, views, extra = '') => `${HOST}${l.game}/seasons/${l.season}/segments/0/leagues/${encodeURIComponent(l.id)}?${views.map((v) => 'view=' + v).join('&')}${extra}`;

  // Finds which sport and season a league ID belongs to.
  async function find(id, only) {
    const y = new Date().getFullYear();
    let lastErr = null;
    for (const game of only ? [only.game] : ['ffl', 'fba', 'flb']) {
      for (const season of only ? [only.season] : game === 'fba' ? [y + 1, y] : [y, y + 1, y - 1]) {
        try {
          const d = await get(`${HOST}${game}/seasons/${season}/segments/0/leagues/${encodeURIComponent(id)}?view=mSettings&view=mTeam`, 60_000);
          if (d?.settings) return { id: String(id), game, season, name: d.settings.name || `ESPN league ${id}`, teams: (d.teams || []).map((t) => ({ id: t.id, name: teamName(t), owners: t.owners || [] })) };
        } catch (e) { if (e.status !== 404) lastErr = e; }
      }
    }
    throw lastErr || new Error('ESPN has no football, basketball or baseball league with that ID.');
  }

  /* ---------- names and positions ---------- */
  const teamName = (t) => t.name || [t.location, t.nickname].filter(Boolean).join(' ') || t.abbrev || `Team ${t.id}`;
  const POS = {
    ffl: { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 7: 'P', 9: 'DT', 10: 'DE', 11: 'LB', 12: 'CB', 13: 'S', 14: 'HC', 16: 'D/ST' },
    fba: { 1: 'PG', 2: 'SG', 3: 'SF', 4: 'PF', 5: 'C', 6: 'G', 7: 'F', 8: 'SF' },
    flb: { 1: 'SP', 2: 'C', 3: '1B', 4: '2B', 5: '3B', 6: 'SS', 7: 'LF', 8: 'CF', 9: 'RF', 10: 'DH', 11: 'RP' },
  };
  const SLOT = {
    ffl: { 0: 'QB', 1: 'TQB', 2: 'RB', 3: 'RB/WR', 4: 'WR', 5: 'WR/TE', 6: 'TE', 7: 'OP', 8: 'DT', 9: 'DE', 10: 'LB', 11: 'DL', 12: 'CB', 13: 'S', 14: 'DB', 15: 'DP', 16: 'D/ST', 17: 'K', 18: 'P', 19: 'HC', 20: 'BN', 21: 'IR', 23: 'FLEX', 24: 'ER' },
    fba: { 0: 'PG', 1: 'SG', 2: 'SF', 3: 'PF', 4: 'C', 5: 'G', 6: 'F', 7: 'SG/SF', 8: 'G/F', 9: 'PF/C', 10: 'F/C', 11: 'UTIL', 12: 'BN', 13: 'IR' },
    flb: { 0: 'C', 1: '1B', 2: '2B', 3: '3B', 4: 'SS', 5: 'OF', 6: '2B/SS', 7: '1B/3B', 8: 'LF', 9: 'CF', 10: 'RF', 11: 'DH', 12: 'UTIL', 13: 'P', 14: 'SP', 15: 'RP', 16: 'BN', 17: 'IL', 19: 'IF' },
  };
  const BENCH = { ffl: [20, 21], fba: [12, 13], flb: [16, 17] };
  const INJ = { OUT: 'OUT', DOUBTFUL: 'D', QUESTIONABLE: 'Q', INJURY_RESERVE: 'IR', SUSPENSION: 'SUS', DAY_TO_DAY: 'DTD', FIFTEEN_DAY_DL: 'IL15', SIXTY_DAY_DL: 'IL60', TEN_DAY_DL: 'IL10', SEVEN_DAY_DL: 'IL7' };
  const BAD = ['OUT', 'DOUBTFUL', 'INJURY_RESERVE', 'SUSPENSION', 'FIFTEEN_DAY_DL', 'SIXTY_DAY_DL', 'TEN_DAY_DL', 'SEVEN_DAY_DL'];

  // ESPN's pro team IDs match its scoreboard team IDs; the Scores module has that team list.
  const proTeams = {};
  async function loadProTeams(game) {
    if (proTeams[game]) return proTeams[game];
    const list = await window.Scores.teams(SPORT[game]).catch(() => []);
    return (proTeams[game] = Object.fromEntries((list || []).map((t) => [String(t.id), t.abbreviation || t.shortDisplayName || ''])));
  }

  function playerRow(game, entry, pro, points) {
    const p = entry.playerPoolEntry?.player || entry.player || {};
    const pos = POS[game][p.defaultPositionId] || '';
    const inj = p.injuryStatus && p.injuryStatus !== 'ACTIVE' && p.injuryStatus !== 'NORMAL' ? p.injuryStatus : entry.injuryStatus && entry.injuryStatus !== 'ACTIVE' && entry.injuryStatus !== 'NORMAL' ? entry.injuryStatus : '';
    return `<span class="pl"><span class="pos ${esc(pos.replace('/', ''))}">${esc(pos || '?')}</span><span><span class="pname">${esc(p.fullName || 'Empty')}</span> <span class="small">${esc(pro[String(p.proTeamId)] || (p.proTeamId === 0 ? 'FA' : ''))}</span>${inj ? ` <span class="inj">${esc(INJ[inj] || inj)}</span>` : ''}</span></span>${points != null ? `<b class="n">${fmt(points)}</b>` : ''}`;
  }

  /* ---------- one league's data ---------- */
  async function load(l) {
    const d = await get(leagueUrl(l, ['mTeam', 'mRoster', 'mSettings', 'mStatus', 'mMatchupScore', 'mScoreboard']));
    const teams = Object.fromEntries((d.teams || []).map((t) => [t.id, t]));
    const period = d.status?.currentMatchupPeriod || d.scoringPeriodId || 1;
    const games = (d.schedule || []).filter((m) => m.matchupPeriodId === period);
    const a = auth();
    const mine = l.team != null ? teams[l.team] : a.swid ? Object.values(teams).find((t) => (t.owners || []).includes(a.swid)) : null;
    return { d, teams, period, games, mine };
  }
  const total = (side) => (side ? side.totalPointsLive ?? side.totalPoints ?? 0 : 0);
  const rec = (t) => t?.record?.overall || {};
  const wlt = (r) => `${r.wins || 0}-${r.losses || 0}${r.ties ? '-' + r.ties : ''}`;
  const standingsOrder = (teams) => Object.values(teams).sort((a, b) => (a.playoffSeed || 99) - (b.playoffSeed || 99) || (rec(b).percentage || 0) - (rec(a).percentage || 0));

  /* ---------- cards on the Fantasy page ---------- */
  async function cards(sportKey) {
    const ls = forSport(sportKey);
    if (!ls.length) return '';
    const out = await Promise.all(ls.map(async (l) => {
      try {
        const { d, teams, period, games, mine } = await load(l);
        const order = standingsOrder(teams);
        const g = mine && games.find((m) => m.home?.teamId === mine.id || m.away?.teamId === mine.id);
        const meSide = g && (g.home?.teamId === mine.id ? g.home : g.away), opSide = g && (meSide === g.home ? g.away : g.home);
        const a = total(meSide), b = total(opSide), share = a + b > 0 ? (a / (a + b)) * 100 : 50;
        const them = opSide && teams[opSide.teamId];
        const body = !mine
          ? `<p class="small">Pick your team in Settings to see your matchup here.</p>`
          : g && opSide
          ? `<div class="vs"><div class="side ${a > b ? 'lead' : ''}"><span class="name">${esc(teamName(mine))}</span><span class="pts">${fmt(a)}</span></div>
              <span class="dash">vs</span><div class="side r ${b > a ? 'lead' : ''}"><span class="name">${esc(teamName(them || {}))}</span><span class="pts">${fmt(b)}</span></div></div>
              <div class="bar"><i style="width:${share}%"></i></div>`
          : g ? `<p class="small">Bye this ${l.game === 'ffl' ? 'week' : 'period'}${d.status?.currentMatchupPeriod > (d.settings?.scheduleSettings?.matchupPeriodCount || 99) ? ' in the playoffs' : ''}. Your lineup has ${fmt(a)} points so far.</p>`
          : `<p class="small">No matchup for you this ${l.game === 'ffl' ? 'week' : 'period'}.</p>`;
        const rank = mine ? order.indexOf(mine) + 1 : 0;
        return `<a class="card" href="#/espn/${esc(l.id)}/matchups">
          <div class="card-head"><span class="espn-badge">ESPN</span><div><h3>${esc(d.settings?.name || l.name)}</h3>
            <div class="meta">${Object.keys(teams).length} teams · ${l.game === 'ffl' ? 'Week' : 'Matchup'} ${period}${mine ? ` · ${ord(rank)} place · ${wlt(rec(mine))}` : ''}</div></div></div>
          ${body}</a>`;
      } catch (e) {
        return `<a class="card" href="#/espn/${esc(l.id)}/matchups"><div class="card-head"><span class="espn-badge">ESPN</span><div><h3>${esc(l.name)}</h3></div></div><p class="small">Couldn't load: ${esc(e.message)}</p></a>`;
      }
    }));
    return out.join('');
  }

  /* ---------- league page ---------- */
  const TABS = [['matchups', 'Matchups'], ['standings', 'Standings'], ['roster', 'Rosters']];
  async function leagueView(id, tab = 'matchups', extra) {
    const l = leagues().find((x) => x.id === String(id));
    if (!l) return `<div class="empty">This ESPN league isn't in your list. Add it in Settings.</div>`;
    const data = await load(l);
    const pro = await loadProTeams(l.game);
    const { d, teams, period, mine } = data;
    let body;
    if (tab === 'standings') body = standingsTab(data);
    else if (tab === 'roster') body = rosterTab(l, data, pro, extra);
    else body = matchupsTab(l, data, pro);
    const live = data.games.some((m) => total(m.home) + total(m.away) > 0) && !data.games.every((m) => m.winner && m.winner !== 'UNDECIDED');
    return `<div class="band"><span class="espn-badge big">ESPN</span><div><h1>${esc(d.settings?.name || l.name)}</h1>
        <p class="sub">${Object.keys(teams).length} teams · ${GAME_NAME[l.game]} · ${esc(l.season)} · ${l.game === 'ffl' ? 'Week' : 'Matchup'} ${period}${mine ? ` · You: ${esc(teamName(mine))}` : ''}${live ? ' · scores refresh every minute' : ''}</p></div>
        <div class="tools"><button class="ghost" type="button" data-act="refresh">Refresh</button></div></div>
      <nav class="tabs">${TABS.map(([k, v]) => `<a href="#/espn/${esc(l.id)}/${k}" class="${k === tab ? 'on' : ''}">${v}</a>`).join('')}</nav>
      ${body}
      <p class="small">From ESPN Fantasy.</p>`;
  }

  function lineup(game, side, pro) {
    const entries = side?.rosterForCurrentScoringPeriod?.entries || [];
    if (!entries.length) return '<p class="small">No lineup yet.</p>';
    const bench = BENCH[game];
    const row = (e) => `<div class="slot"><span class="small slot-k">${esc(SLOT[game][e.lineupSlotId] || '')}</span>${playerRow(game, e, pro, e.playerPoolEntry?.appliedStatTotal ?? 0)}</div>`;
    const start = entries.filter((e) => !bench.includes(e.lineupSlotId)).sort((a, b) => a.lineupSlotId - b.lineupSlotId);
    const sit = entries.filter((e) => bench.includes(e.lineupSlotId));
    return `${start.map(row).join('')}${sit.length ? `<div class="small bench-h">Bench</div>${sit.map(row).join('')}` : ''}`;
  }

  function matchupsTab(l, { teams, games, mine, period }, pro) {
    if (!games.length) return `<div class="empty">No matchups this ${l.game === 'ffl' ? 'week' : 'period'}.</div>`;
    const sorted = [...games].sort((a, b) => (mine && (b.home?.teamId === mine.id || b.away?.teamId === mine.id)) - (mine && (a.home?.teamId === mine.id || a.away?.teamId === mine.id)));
    return sorted.map((m) => {
      const A = m.away, H = m.home, ta = A && teams[A.teamId], th = H && teams[H.teamId];
      const a = total(A), h = total(H);
      const proj = (s) => (s?.totalProjectedPointsLive != null ? `<span class="small">proj ${fmt(s.totalProjectedPointsLive)}</span>` : '');
      const isMine = mine && (A?.teamId === mine.id || H?.teamId === mine.id);
      return `<details class="card mu" ${isMine ? 'open' : ''}><summary>
        <div class="vs"><div class="side ${a > h && ta ? 'lead' : ''}"><span class="name">${esc(ta ? teamName(ta) : 'Bye week')}</span>${ta ? `<span class="pts">${fmt(a)}</span>${proj(A)}` : ''}</div>
          <span class="dash">vs</span><div class="side r ${h > a ? 'lead' : ''}"><span class="name">${esc(th ? teamName(th) : 'Bye')}</span><span class="pts">${fmt(h)}</span>${proj(H)}</div></div></summary>
        <div class="mu-lineups">${ta ? `<div><div class="lu-head ${isMine && mine?.id === ta.id ? 'mine' : ''}"><span>${esc(teamName(ta))}</span><b>${fmt(a)}</b></div>${lineup(l.game, A, pro)}</div>` : ''}<div>${th ? `<div class="lu-head ${isMine && mine?.id === th.id ? 'mine' : ''}"><span>${esc(teamName(th))}</span><b>${fmt(h)}</b></div>` : ''}${lineup(l.game, H, pro)}</div></div>
        ${l.game !== 'ffl' ? `<p class="small">Points shown per player are for today; team totals are for the whole matchup ${period}.</p>` : ''}</details>`;
    }).join('');
  }

  function standingsTab({ teams, mine }) {
    const order = standingsOrder(teams);
    return `<div class="scroll"><table><thead><tr><th>#</th><th>Team</th><th class="n">W-L</th><th class="n">PF</th><th class="n">PA</th><th class="n">Streak</th></tr></thead><tbody>
      ${order.map((t, i) => { const r = rec(t); return `<tr class="${mine && t.id === mine.id ? 'fav-row' : ''}"><td>${i + 1}</td><td><b>${esc(teamName(t))}</b></td><td class="n">${wlt(r)}</td>
        <td class="n">${fmt(r.pointsFor)}</td><td class="n">${fmt(r.pointsAgainst)}</td><td class="n">${r.streakLength ? `${r.streakType === 'WIN' ? 'W' : r.streakType === 'LOSS' ? 'L' : 'T'}${r.streakLength}` : ''}</td></tr>`; }).join('')}
      </tbody></table></div>`;
  }

  function rosterTab(l, { teams, mine }, pro, extra) {
    const t = teams[extra] || mine || standingsOrder(teams)[0];
    if (!t) return '<div class="empty">No teams.</div>';
    const season = (e) => (e.playerPoolEntry?.player?.stats || []).find((s) => s.scoringPeriodId === 0 && s.statSourceId === 0 && s.statSplitTypeId === 0)?.appliedTotal;
    const avg = (e) => (e.playerPoolEntry?.player?.stats || []).find((s) => s.scoringPeriodId === 0 && s.statSourceId === 0 && s.statSplitTypeId === 0)?.appliedAverage;
    const entries = [...(t.roster?.entries || [])].sort((a, b) => a.lineupSlotId - b.lineupSlotId);
    return `<div class="row" style="margin:8px 0 14px"><label class="small" for="espn-team">Team</label>
      <select id="espn-team" data-espn-league="${esc(l.id)}">${standingsOrder(teams).map((x) => `<option value="${x.id}" ${x === t ? 'selected' : ''}>${esc(teamName(x))}${mine && x.id === mine.id ? ' (you)' : ''}</option>`).join('')}</select></div>
      <div class="scroll"><table><thead><tr><th>Slot</th><th>Player</th><th class="n">Season pts</th><th class="n">Avg</th></tr></thead><tbody>
      ${entries.map((e) => `<tr><td class="small">${esc(SLOT[l.game][e.lineupSlotId] || '')}</td><td>${playerRow(l.game, e, pro)}</td><td class="n">${season(e) != null ? fmt(season(e)) : ''}</td><td class="n">${avg(e) != null ? fmt(avg(e)) : ''}</td></tr>`).join('')}
      </tbody></table></div>`;
  }

  /* ---------- Settings section ---------- */
  const ui = { err: '', busy: false };
  function settingsSection() {
    const ls = leagues();
    const a = auth();
    const signIn = native?.espnSignIn
      ? (a.s2 && a.swid
        ? `<div class="row espn-signed"><span>✓ Signed in to ESPN</span><button type="button" class="ghost" data-espn-find>${ui.finding ? 'Looking…' : 'Find my leagues'}</button><button type="button" class="ghost" data-espn-signout>Sign out</button></div>`
        : `<button type="button" data-espn-signin>Sign in with ESPN</button><p class="small">Signs in on ESPN's own page and adds your leagues, private ones included. Your ESPN login stays on this phone.</p>`)
      : '';
    const rows = ls.map((l) => `<div class="fav espn-row"><span class="espn-badge">ESPN</span>
      <div class="fav-n"><a class="tlink" href="#/espn/${esc(l.id)}/matchups"><b>${esc(l.name)}</b></a><div class="small">${GAME_NAME[l.game]} · ${esc(l.season)} · ID ${esc(l.id)}</div></div>
      <button type="button" class="ghost xbtn" data-espn-remove="${esc(l.id)}">Remove</button>
      <label class="fav-mode small">My team <select data-espn-myteam="${esc(l.id)}"><option value="">Not in this league</option>${(l.teams || []).map((t) => `<option value="${t.id}" ${String(l.team) === String(t.id) ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label></div>`).join('');
    return `<section class="set"><h2>ESPN leagues</h2>
      <p class="small">Add ESPN fantasy football, basketball or baseball leagues by league ID. It's the number after <b>leagueId=</b> in the league's address on espn.com; you can paste the whole address.</p>
      ${signIn}${ui.msg ? `<p class="small">${esc(ui.msg)}</p>` : ''}
      <div class="favs">${rows || '<p class="small">No ESPN leagues yet.</p>'}</div>
      <form id="espn-form" class="row"><input id="espn-id" placeholder="League ID or ESPN league link" autocomplete="off" required><button type="submit">${ui.busy ? 'Checking…' : 'Add'}</button></form>
      <p class="err" role="alert">${esc(ui.err)}</p>
      ${canPrivate ? `<details class="espn-private"><summary>${native?.espnSignIn ? 'Or enter your ESPN login cookies yourself' : 'Private league? Add your ESPN login cookies'}</summary>
        <p class="small">Private leagues need two cookies from espn.com: sign in to espn.com on a computer, open the browser's developer tools, then Application (or Storage) → Cookies → espn.com, and copy <b>espn_s2</b> and <b>SWID</b>. They stay on this phone and are only sent to ESPN. They also pick your team automatically.</p>
        <label class="small" for="espn-s2">espn_s2</label><input id="espn-s2" value="${esc(a.s2)}" autocomplete="off">
        <label class="small" for="espn-swid">SWID</label><input id="espn-swid" value="${esc(a.swid)}" placeholder="{XXXXXXXX-XXXX-…}" autocomplete="off">
        <button type="button" data-espn-auth>Save cookies</button></details>`
        : '<p class="small">Private ESPN leagues work in the Android app. Here, the league has to be viewable to the public (ESPN league settings → Basic settings).</p>'}
    </section>`;
  }

  async function addLeague(input, rerender) {
    const m = String(input).match(/leagueId=(\d+)/i) || String(input).match(/(\d{3,})/);
    ui.err = '';
    if (!m) { ui.err = 'That doesn\'t look like an ESPN league ID.'; return rerender(); }
    const id = m[1];
    if (leagues().some((l) => l.id === id)) { ui.err = 'That league is already added.'; return rerender(); }
    ui.busy = true; rerender();
    try {
      const f = await find(id);
      const a = auth();
      const me = a.swid ? f.teams.find((t) => t.owners.includes(a.swid)) : null;
      saveLeagues([...leagues(), { id: f.id, game: f.game, season: f.season, name: f.name, team: me ? me.id : null, teams: f.teams.map(({ id, name }) => ({ id, name })) }]);
    } catch (e) { ui.err = e.message; }
    ui.busy = false;
    rerender();
  }

  /* ---------- "Sign in with ESPN" (Android app) ---------- */
  let rerenderSettings = () => {};
  // Every fantasy league the signed-in person is in, from ESPN's fan API.
  async function findMine(rerender) {
    const a = auth();
    if (!a.s2 || !a.swid || !native?.espnGet) return;
    ui.finding = true; ui.msg = ''; rerender();
    try {
      const url = `https://fan.api.espn.com/apis/v2/fans/${encodeURIComponent(a.swid)}?displayHiddenPrefs=true&context=fantasy&useCookieAuth=true&source=fantasyapp-ios&featureFlags=challengeEntries`;
      const body = JSON.parse(native.espnGet(url, a.s2, a.swid));
      if (body && '__error' in body) throw httpError(body.__error);
      // Entries look like {abbrev: 'FFL', seasonId: 2026, groups: [{groupId: 123}]}; walk the whole answer for them.
      const found = new Map();
      const walk = (o) => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) { o.forEach(walk); return; }
        const game = String(o.abbrev || o.gameAbbrev || '').toLowerCase();
        if (Array.isArray(o.groups) && SPORT[game]) {
          for (const g of o.groups) if (g?.groupId) found.set(String(g.groupId), { game, season: +o.seasonId || null });
        }
        Object.values(o).forEach(walk);
      };
      walk(body);
      let added = 0;
      for (const [id, w] of found) {
        if (leagues().some((l) => l.id === id)) continue;
        try {
          const f = await find(id, w.season ? w : null);
          const me = f.teams.find((t) => t.owners.includes(a.swid));
          saveLeagues([...leagues(), { id: f.id, game: f.game, season: f.season, name: f.name, team: me ? me.id : null, teams: f.teams.map(({ id: tid, name }) => ({ id: tid, name })) }]);
          added++;
        } catch {}
      }
      ui.msg = !found.size ? 'ESPN didn\'t list any fantasy leagues for this account. You can still add a league by its ID below.'
        : added ? `Added ${added} league${added === 1 ? '' : 's'} from your ESPN account.` : 'All your ESPN leagues are already added.';
    } catch (e) {
      ui.msg = `Couldn't list your ESPN leagues (${e.message}). Add them by league ID below; private ones work now that you're signed in.`;
    }
    ui.finding = false;
    rerender();
  }
  window.addEventListener('gd-espn-signin', () => {
    let r = null;
    try { r = JSON.parse(native?.takeEspnSignIn?.() || 'null'); } catch {}
    if (!r?.s2 || !r?.swid) { ui.msg = 'ESPN sign-in was cancelled.'; rerenderSettings(); return; }
    store.set('espn-auth', { s2: r.s2, swid: r.swid });
    cache.clear();
    findMine(rerenderSettings);
  });

  // Click and change handlers; each returns true when it handled the event.
  function onClick(e, rerender) {
    rerenderSettings = rerender;
    if (e.target.closest('[data-espn-signin]')) { ui.msg = ''; native.espnSignIn(); return true; }
    if (e.target.closest('[data-espn-find]')) { findMine(rerender); return true; }
    if (e.target.closest('[data-espn-signout]')) {
      store.set('espn-auth', { s2: '', swid: '' });
      try { native.espnSignOut?.(); } catch {}
      cache.clear(); ui.msg = 'Signed out of ESPN. Public leagues still work.'; rerender(); return true;
    }
    const rm = e.target.closest('[data-espn-remove]');
    if (rm) { saveLeagues(leagues().filter((l) => l.id !== rm.dataset.espnRemove)); rerender(); return true; }
    if (e.target.closest('[data-espn-auth]')) {
      store.set('espn-auth', { s2: document.getElementById('espn-s2').value.trim(), swid: document.getElementById('espn-swid').value.trim() });
      cache.clear(); rerender(); return true;
    }
    return false;
  }
  function onChange(t) {
    if (t.dataset.espnMyteam != null) {
      saveLeagues(leagues().map((l) => (l.id === t.dataset.espnMyteam ? { ...l, team: t.value === '' ? null : +t.value } : l)));
      return true;
    }
    if (t.id === 'espn-team') { location.replace(`#/espn/${t.dataset.espnLeague}/roster/${t.value}`); return true; }
    return false;
  }

  const clear = () => cache.clear();
  return { has, cards, leagueView, settingsSection, addLeague, onClick, onChange, clear, GAME };
})();
