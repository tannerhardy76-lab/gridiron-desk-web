/* Yahoo fantasy leagues (football, basketball, baseball).
 * Yahoo only shares league data after you sign in, through the owner's own small server (a Cloudflare Worker,
 * see yahoo-worker/ in the app's repository). The Worker holds the Yahoo app secret; this phone keeps only
 * the sign-in tokens.
 * Routes: #/yahoo/<leagueKey>[/<tab>[/<teamKey>]]   tab: matchups | standings | roster
 *         #/yahoo-auth?rt=…&at=…&exp=…   where the Worker sends you back after signing in
 */
window.Yahoo = (() => {
  const SPORT_OF = { nfl: 'nfl', nba: 'nba', mlb: 'mlb' };
  const GAME_NAME = { nfl: 'Football', nba: 'Basketball', mlb: 'Baseball' };
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('gd:' + k)); } catch { return null; } },
    set(k, v) { try { if (v == null) localStorage.removeItem('gd:' + k); else localStorage.setItem('gd:' + k, JSON.stringify(v)); } catch {} },
  };
  const fmt = (n) => (Math.round((+n || 0) * 100) / 100).toFixed(2);
  const ord = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

  // The app's own Yahoo helper (the owner's Cloudflare Worker). Settings can point at a different one.
  const DEFAULT_WORKER = 'https://gridiron-yahoo.tannerhardy76.workers.dev';
  const worker = () => (store.get('yahoo-worker') || DEFAULT_WORKER).replace(/\/+$/, '');
  const tokens = () => store.get('yahoo-auth');
  const signedIn = () => !!(worker() && tokens()?.rt);
  // Leagues found at sign-in: [{key, sport, season, name, teams, myTeam, scoring}]
  const leagues = () => store.get('yahoo-leagues') || [];
  const forSport = (sportKey) => (signedIn() ? leagues().filter((l) => l.sport === sportKey) : []);
  const has = (sportKey) => forSport(sportKey).length > 0;

  /* ---------- Yahoo's JSON ----------
   * Yahoo nests everything: a list is {"0": {...}, "1": {...}, "count": 2}, and a thing is an array of pieces
   * ([[{team_key}, {name}, …], {team_points}]). norm() turns that into plain objects and arrays. */
  function norm(v) {
    if (Array.isArray(v)) {
      const o = {};
      for (const part of v) { const n = norm(part); if (n && typeof n === 'object' && !Array.isArray(n)) Object.assign(o, n); }
      return o;
    }
    if (v && typeof v === 'object') {
      const keys = Object.keys(v);
      const num = keys.filter((k) => /^\d+$/.test(k));
      if ('count' in v && keys.every((k) => k === 'count' || /^\d+$/.test(k))) return num.sort((a, b) => a - b).map((k) => norm(v[k]));
      const o = {};
      for (const k of keys) if (!/^\d+$/.test(k)) o[k] = norm(v[k]);
      for (const k of num) { const n = norm(v[k]); if (n && typeof n === 'object' && !Array.isArray(n)) Object.assign(o, n); }
      return o;
    }
    return v;
  }
  const list = (x, key) => (Array.isArray(x) ? x : x && typeof x === 'object' && Object.keys(x).length ? [x] : []).map((i) => (i && i[key]) || i).filter((i) => i && Object.keys(i).length);

  /* ---------- fetching ---------- */
  async function accessToken(force) {
    const t = tokens();
    if (!t?.rt) throw needSignIn();
    if (!force && t.at && Date.now() < (+t.exp || 0) - 60_000) return t.at;
    const r = await fetch(`${worker()}/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: t.rt }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.access_token) {
      if (r.status === 401) { store.set('yahoo-auth', null); throw needSignIn(); }
      throw new Error(body.error ? `Yahoo sign-in: ${body.error}` : `Your Yahoo helper returned ${r.status}.`);
    }
    store.set('yahoo-auth', { rt: body.refresh_token || t.rt, at: body.access_token, exp: Date.now() + (body.expires_in || 3600) * 1000 });
    return body.access_token;
  }
  function needSignIn() { const e = new Error('Sign in to Yahoo again in Settings.'); e.signin = true; return e; }

  const cache = new Map();
  function get(path, ttl = 15_000) {
    const hit = cache.get(path);
    if (hit && Date.now() - hit.t < ttl) return hit.p;
    const p = (async () => {
      if (!worker()) throw new Error('Add your Yahoo helper address in Settings.');
      let at = await accessToken();
      let r;
      for (let i = 0; i < 2; i++) {
        try { r = await fetch(`${worker()}/api/${path}`, { headers: { Authorization: `Bearer ${at}` } }); }
        catch { throw new Error('Couldn\'t reach your Yahoo helper. Check its address in Settings.'); }
        if (r.status !== 401 || i) break;
        at = await accessToken(true);
      }
      if (r.status === 401) throw needSignIn();
      if (!r.ok) throw new Error(r.status === 403 ? 'Yahoo says you can\'t see this league.' : `Yahoo returned ${r.status}.`);
      return norm((await r.json()).fantasy_content);
    })();
    cache.set(path, { t: Date.now(), p });
    p.catch(() => cache.delete(path));
    return p;
  }

  /* ---------- signing in ---------- */
  function signIn() {
    const back = location.origin + location.pathname + location.search;
    const url = `${worker()}/login?return=${encodeURIComponent(back)}`;
    // In the Android app, sign in on its own screen (with a Back button), which hands the result back.
    if (window.GDNative?.yahooSignIn) window.GDNative.yahooSignIn(url);
    else location.href = url;
  }
  // Called by the app for #/yahoo-auth?…; saves the tokens, drops them from the address, and finds the leagues.
  async function finishSignIn(query, rerender) {
    const q = new URLSearchParams(query || '');
    if (q.get('error')) ui.err = `Yahoo sign-in didn't finish: ${q.get('error')}`;
    else if (q.get('rt')) { store.set('yahoo-auth', { rt: q.get('rt'), at: q.get('at'), exp: +q.get('exp') || 0 }); ui.err = ''; ui.busy = true; }
    location.replace('#/settings'); // drops the tokens from the address
    if (q.get('rt')) { await refreshLeagues().catch((e) => { ui.err = e.message; }); ui.busy = false; rerender?.(); }
  }

  async function refreshLeagues() {
    cache.clear();
    const [lg, tm] = await Promise.all([
      get('users;use_login=1/games;game_keys=nfl,nba,mlb/leagues', 0),
      get('users;use_login=1/games;game_keys=nfl,nba,mlb/teams', 0),
    ]);
    const games = (d) => list(list(d.users, 'user')[0]?.games, 'game');
    const mine = {};
    for (const g of games(tm)) for (const t of list(g.teams, 'team')) mine[String(t.team_key).split('.t.')[0]] = t.team_key;
    const out = [];
    for (const g of games(lg)) {
      if (!SPORT_OF[g.code]) continue;
      for (const l of list(g.leagues, 'league')) {
        out.push({ key: l.league_key, sport: SPORT_OF[g.code], season: l.season || g.season, name: l.name || 'Yahoo league', teams: +l.num_teams || 0, myTeam: mine[l.league_key] || null, scoring: l.scoring_type || '' });
      }
    }
    // Newest season first, so last year's leagues sit below this year's.
    out.sort((a, b) => (b.season || 0) - (a.season || 0) || a.name.localeCompare(b.name));
    store.set('yahoo-leagues', out);
    return out;
  }

  /* ---------- one league's data ---------- */
  const teamPts = (t) => +(t?.team_points?.total ?? 0);
  const teamProj = (t) => (t?.team_projected_points?.total != null ? +t.team_projected_points.total : null);
  const isCats = (l) => l.scoring === 'head' || l.scoring === 'roto';
  const mineOf = (l, t) => !!t && (t.is_owned_by_current_login == 1 || t.managers?.manager?.is_current_login == 1 || t.team_key === l.myTeam);

  async function scoreboard(l, week) {
    const d = await get(`league/${l.key}/scoreboard${week ? `;week=${week}` : ''}`);
    const lg = d.league || {};
    const games = list(lg.scoreboard?.matchups, 'matchup').map((m) => ({ ...m, teams: list(m.teams, 'team') }));
    return { lg, games, week: lg.scoreboard?.week || lg.current_week };
  }
  async function standings(l) {
    const d = await get(`league/${l.key}/standings`, 60_000);
    const lg = d.league || {};
    const teams = list(lg.standings?.teams, 'team');
    teams.sort((a, b) => (+a.team_standings?.rank || 99) - (+b.team_standings?.rank || 99));
    return { lg, teams };
  }
  const wlt = (t) => { const o = t?.team_standings?.outcome_totals || {}; return `${o.wins || 0}-${o.losses || 0}${+o.ties ? '-' + o.ties : ''}`; };

  /* ---------- cards on the Fantasy page ---------- */
  async function cards(sportKey) {
    const ls = forSport(sportKey);
    if (!ls.length) return '';
    const out = await Promise.all(ls.map(async (l) => {
      const head = (meta) => `<div class="card-head"><span class="yahoo-badge">Y!</span><div><h3>${esc(l.name)}</h3>${meta ? `<div class="meta">${meta}</div>` : ''}</div></div>`;
      try {
        const [{ games, week }, st] = await Promise.all([scoreboard(l), standings(l).catch(() => null)]);
        const g = games.find((m) => m.teams.some((t) => mineOf(l, t)));
        const me = g && g.teams.find((t) => mineOf(l, t)), op = g && g.teams.find((t) => t !== me);
        const meSt = st?.teams.find((t) => mineOf(l, t));
        const a = teamPts(me), b = teamPts(op), share = a + b > 0 ? (a / (a + b)) * 100 : 50;
        const show = isCats(l) ? (n) => String(n) : fmt;
        const body = g && op
          ? `<div class="vs"><div class="side ${a > b ? 'lead' : ''}"><span class="name">${esc(me.name)}</span><span class="pts">${show(a)}</span></div>
              <span class="dash">vs</span><div class="side r ${b > a ? 'lead' : ''}"><span class="name">${esc(op.name)}</span><span class="pts">${show(b)}</span></div></div>
              <div class="bar"><i style="width:${share}%"></i></div>${isCats(l) ? '<p class="small">Categories won</p>' : ''}`
          : `<p class="small">No matchup for you this ${sportKey === 'nfl' ? 'week' : 'period'}.</p>`;
        const meta = [`${l.teams} teams`, `${sportKey === 'nfl' ? 'Week' : 'Matchup'} ${week}`, meSt ? `${ord(+meSt.team_standings?.rank || 0)} place · ${wlt(meSt)}` : '', l.season].filter(Boolean).join(' · ');
        return `<a class="card" href="#/yahoo/${esc(l.key)}/matchups">${head(esc(meta))}${body}</a>`;
      } catch (e) {
        return `<a class="card" href="${e.signin ? '#/settings' : `#/yahoo/${esc(l.key)}/matchups`}">${head('')}<p class="small">Couldn't load: ${esc(e.message)}</p></a>`;
      }
    }));
    return out.join('');
  }

  /* ---------- league page ---------- */
  const TABS = [['matchups', 'Matchups'], ['standings', 'Standings'], ['roster', 'Rosters']];
  async function leagueView(key, tab = 'matchups', extra) {
    const l = leagues().find((x) => x.key === key);
    if (!l) return `<div class="empty">This Yahoo league isn't in your list. Sign in to Yahoo in Settings.</div>`;
    let body, week;
    if (tab === 'standings') body = await standingsTab(l);
    else if (tab === 'roster') body = await rosterTab(l, extra);
    else { const sb = await scoreboard(l); week = sb.week; body = matchupsTab(l, sb); }
    return `<div class="band"><span class="yahoo-badge big">Y!</span><div><h1>${esc(l.name)}</h1>
        <p class="sub">${l.teams} teams · ${GAME_NAME[l.sport]} · ${esc(l.season)}${week ? ` · ${l.sport === 'nfl' ? 'Week' : 'Matchup'} ${esc(week)}` : ''}</p></div>
        <div class="tools"><button class="ghost" type="button" data-act="refresh">Refresh</button></div></div>
      <nav class="tabs">${TABS.map(([k, v]) => `<a href="#/yahoo/${esc(l.key)}/${k}" class="${k === tab ? 'on' : ''}">${v}</a>`).join('')}</nav>
      ${body}
      <p class="small">From Yahoo Fantasy.</p>`;
  }

  function matchupsTab(l, { games }) {
    if (!games.length) return `<div class="empty">No matchups this ${l.sport === 'nfl' ? 'week' : 'period'}.</div>`;
    const show = isCats(l) ? (n) => String(n) : fmt;
    const sorted = [...games].sort((a, b) => b.teams.some((t) => mineOf(l, t)) - a.teams.some((t) => mineOf(l, t)));
    return sorted.map((m) => {
      const [A, H] = m.teams, a = teamPts(A), h = teamPts(H);
      const proj = (t) => (teamProj(t) != null ? `<span class="small">proj ${fmt(teamProj(t))}</span>` : '');
      const side = (t, pts, lead, r) => `<div class="side ${r ? 'r ' : ''}${lead ? 'lead' : ''}"><a class="name tlink" href="#/yahoo/${esc(l.key)}/roster/${esc(t.team_key)}">${esc(t.name)}</a><span class="pts">${show(pts)}</span>${proj(t)}</div>`;
      const status = m.status === 'postevent' ? 'Final' : m.status === 'midevent' ? 'Live' : 'Not started';
      return `<div class="card mu ${m.teams.some((t) => mineOf(l, t)) ? 'mine' : ''}" style="padding:14px 16px">
        <div class="vs">${A ? side(A, a, a > h) : ''}<span class="dash">vs</span>${H ? side(H, h, h > a, true) : '<div class="side r"><span class="name">Bye</span></div>'}</div>
        <p class="small">${status}${m.is_playoffs == 1 ? ' · Playoffs' : ''}${isCats(l) ? ' · categories won' : ''}</p></div>`;
    }).join('');
  }

  async function standingsTab(l) {
    const { teams } = await standings(l);
    if (!teams.length) return '<div class="empty">No standings yet.</div>';
    return `<div class="scroll"><table><thead><tr><th>#</th><th>Team</th><th class="n">W-L</th><th class="n">PF</th><th class="n">PA</th><th class="n">Streak</th></tr></thead><tbody>
      ${teams.map((t) => { const s = t.team_standings || {}; const k = s.streak || {}; return `<tr class="${mineOf(l, t) ? 'fav-row' : ''}"><td>${esc(s.rank || '')}</td>
        <td><a class="tlink" href="#/yahoo/${esc(l.key)}/roster/${esc(t.team_key)}"><b>${esc(t.name)}</b></a></td><td class="n">${wlt(t)}</td>
        <td class="n">${s.points_for != null ? fmt(s.points_for) : ''}</td><td class="n">${s.points_against != null ? fmt(s.points_against) : ''}</td>
        <td class="n">${k.value ? `${k.type === 'win' ? 'W' : k.type === 'loss' ? 'L' : 'T'}${esc(k.value)}` : ''}</td></tr>`; }).join('')}
      </tbody></table></div>`;
  }

  const INJ = { O: 'OUT', IR: 'IR', Q: 'Q', D: 'D', PUP: 'PUP', SUSP: 'SUS', 'DTD': 'DTD', NA: 'NA', 'IL10': 'IL10', 'IL15': 'IL15', 'IL60': 'IL60' };
  async function rosterTab(l, teamKey) {
    const st = await standings(l).catch(() => ({ teams: [] }));
    const key = teamKey || l.myTeam || st.teams[0]?.team_key;
    if (!key) return '<div class="empty">No teams.</div>';
    const statsPath = l.sport === 'nfl' ? '/players/stats;type=week' : '/players/stats;type=season';
    const d = await get(`team/${key}/roster${statsPath}`, 60_000).catch(() => get(`team/${key}/roster/players`, 60_000));
    const team = d.team || {};
    const players = list(team.roster?.players, 'player');
    const benchSlots = ['BN', 'IR', 'IR+', 'IL', 'IL+', 'NA'];
    const row = (p) => {
      const slot = p.selected_position?.position || '';
      const pos = p.display_position || p.primary_position || '';
      const inj = p.status && INJ[p.status] ? INJ[p.status] : p.status || '';
      const pts = p.player_points?.total;
      return `<tr class="${benchSlots.includes(slot) ? 'bench' : ''}"><td class="small">${esc(slot)}</td>
        <td><span class="pl"><span class="pos ${esc(pos.split(',')[0].replace('/', ''))}">${esc(pos.split(',')[0] || '?')}</span><span><span class="pname">${esc(p.name?.full || '')}</span> <span class="small">${esc((p.editorial_team_abbr || '').toUpperCase())}</span>${inj ? ` <span class="inj">${esc(inj)}</span>` : ''}</span></span></td>
        <td class="n">${pts != null ? fmt(pts) : ''}</td></tr>`;
    };
    return `<div class="row" style="margin:8px 0 14px"><label class="small" for="yahoo-team">Team</label>
      <select id="yahoo-team" data-yahoo-league="${esc(l.key)}">${(st.teams.length ? st.teams : [team]).map((t) => `<option value="${esc(t.team_key)}" ${t.team_key === key ? 'selected' : ''}>${esc(t.name)}${mineOf(l, t) ? ' (you)' : ''}</option>`).join('')}</select></div>
      <div class="scroll"><table><thead><tr><th>Slot</th><th>Player</th><th class="n">${l.sport === 'nfl' ? 'This week' : 'Season'} pts</th></tr></thead><tbody>
      ${players.map(row).join('') || '<tr><td colspan="3" class="small">No players.</td></tr>'}</tbody></table></div>`;
  }

  /* ---------- Settings section ---------- */
  const ui = { err: '', busy: false };
  function settingsSection() {
    const w = worker();
    const ls = leagues();
    const rows = ls.map((l) => `<div class="fav espn-row"><span class="yahoo-badge">Y!</span>
      <div class="fav-n"><a class="tlink" href="#/yahoo/${esc(l.key)}/matchups"><b>${esc(l.name)}</b></a><div class="small">${GAME_NAME[l.sport]} · ${esc(l.season)} · ${l.teams} teams</div></div></div>`).join('');
    return `<section class="set"><h2>Yahoo leagues</h2>
      <p class="small">Sign in with your Yahoo account to see your Yahoo football, basketball and baseball leagues here.</p>
      ${w ? (signedIn()
        ? `<div class="favs">${rows || `<p class="small">${ui.busy ? 'Signed in. Finding your leagues…' : 'You\'re signed in, but Yahoo lists no football, basketball or baseball leagues for you this season.'}</p>`}</div>
           <div class="row"><button type="button" class="ghost" data-yahoo-reload>${ui.busy ? 'Checking…' : 'Find my leagues again'}</button><button type="button" class="ghost" data-yahoo-out>Sign out of Yahoo</button></div>`
        : `<button type="button" data-yahoo-in>Sign in with Yahoo</button>`) : ''}
      <p class="err" role="alert">${esc(ui.err)}</p>
      <details class="espn-private"><summary>Use a different Yahoo helper</summary>
        <p class="small">Only if you run your own Yahoo helper (a Cloudflare Worker; see <b>yahoo-worker/README.md</b> in the app's GitHub repo). Leave it empty to use the app's own.</p>
        <form id="yahoo-form" class="row"><input id="yahoo-worker" type="url" placeholder="${esc(DEFAULT_WORKER)}" value="${esc(store.get('yahoo-worker') || '')}" autocomplete="off"><button type="submit">Save</button></form>
      </details>
    </section>`;
  }

  function saveWorker(value, rerender) {
    let v = String(value || '').trim();
    if (!v) v = DEFAULT_WORKER;
    if (!/^https?:\/\//.test(v)) v = 'https://' + v;
    try { const u = new URL(v); v = u.origin; ui.err = ''; } catch { ui.err = 'That isn\'t a web address.'; return rerender(); }
    if (v !== worker()) { store.set('yahoo-auth', null); store.set('yahoo-leagues', null); }
    store.set('yahoo-worker', v === DEFAULT_WORKER ? null : v);
    cache.clear();
    rerender();
  }

  function onClick(e, rerender) {
    if (e.target.closest('[data-yahoo-in]')) { signIn(); return true; }
    if (e.target.closest('[data-yahoo-out]')) { store.set('yahoo-auth', null); store.set('yahoo-leagues', null); cache.clear(); rerender(); return true; }
    if (e.target.closest('[data-yahoo-reload]')) {
      ui.busy = true; ui.err = ''; rerender();
      refreshLeagues().catch((err) => { ui.err = err.message; }).finally(() => { ui.busy = false; rerender(); });
      return true;
    }
    return false;
  }
  function onChange(t) {
    if (t.id === 'yahoo-team') { location.replace(`#/yahoo/${t.dataset.yahooLeague}/roster/${t.value}`); return true; }
    return false;
  }

  const clear = () => cache.clear();
  return { has, cards, leagueView, settingsSection, saveWorker, finishSignIn, onClick, onChange, clear, norm, _refreshLeagues: refreshLeagues };
})();
