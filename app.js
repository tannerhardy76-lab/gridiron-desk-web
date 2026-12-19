/* Gridiron Desk: a Sleeper fantasy football tracker.
 * Reads everything from the public Sleeper API (https://docs.sleeper.com), no login needed.
 * Views (hash routes):
 *   #/                         start screen: Fantasy or Scores
 *   #/scores/..., #/game/...   live scores (scores.js)
 *   #/fantasy                  this week across all leagues
 *   #/league/<id>/<tab>[/<x>]  one league: matchups | standings | roster | moves | playoffs | available
 *   #/players                  your player exposure + trending adds/drops
 */
{
  const API = 'https://api.sleeper.app/v1';
  const CDN = 'https://sleepercdn.com';
  const $ = (s) => document.querySelector(s);
  const view = $('#view');
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /* ---------- small storage helpers ---------- */
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('gd:' + k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem('gd:' + k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem('gd:' + k); } catch {} },
  };

  /* ---------- API with a short in-memory cache ---------- */
  const mem = new Map();
  function api(path, ttl = 60_000) {
    const hit = mem.get(path);
    if (hit && Date.now() - hit.t < ttl) return hit.p;
    const p = fetch(path.startsWith('https://') ? path : API + path).then((r) => {
      if (!r.ok) throw new Error(`Sleeper API returned ${r.status} for ${path}`);
      return r.json();
    });
    mem.set(path, { t: Date.now(), p });
    p.catch(() => mem.delete(path));
    return p;
  }

  /* ---------- NFL player database, cached in IndexedDB for 12h ---------- */
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('gridiron-desk', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function idbGet(k) {
    const db = await idb();
    return new Promise((res, rej) => {
      const q = db.transaction('kv').objectStore('kv').get(k);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
  }
  async function idbSet(k, v) {
    const db = await idb();
    return new Promise((res, rej) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(v, k);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
  }

  let PLAYERS = {};
  // The Sleeper player matching an ESPN player, for "Fantasy stats" on player pages (when that sport's players are loaded).
  window.App = Object.assign(window.App || {}, {
    sleeperIdFor(sportKey, name, team) {
      if (sportKey !== S.sport || !name) return null;
      const n = (x) => String(x || '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, '').replace(/[^a-z]/g, '');
      const want = n(name), t = String(team || '').toUpperCase();
      const ids = Object.keys(PLAYERS).filter((id) => n(PLAYERS[id].n) === want);
      return ids.find((id) => !t || PLAYERS[id].t === t || (t === 'WSH' && PLAYERS[id].t === 'WAS')) || ids[0] || null;
    },
  });
  async function loadPlayers(force = false) {
    let cached = null;
    const key = S.sport === 'nfl' ? 'players-v2' : 'players-v2-' + S.sport;
    try { cached = await idbGet(key); } catch {}
    if (cached && !force && Date.now() - cached.t < 12 * 3600e3) {
      PLAYERS = cached.data;
      return;
    }
    view.innerHTML = `<p class="loading">Downloading the ${SPORT_NAME[S.sport]} player list from Sleeper. It's saved for 12 hours…</p>`;
    try {
      const raw = await fetch(API + '/players/' + S.sport).then((r) => r.json());
      const slim = {};
      for (const [id, p] of Object.entries(raw)) {
        slim[id] = {
          n: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(' ') || id,
          p: p.position || (p.fantasy_positions || [])[0] || '',
          fp: p.fantasy_positions || [],
          t: p.team || '',
          i: p.injury_status || '',
          a: p.age || '',
          r: p.search_rank ?? 9_999_999,
          on: !!p.active,
          no: p.number ?? '',
          x: p.years_exp ?? '',
          ib: p.injury_body_part || '',
          c: p.college || '',
        };
      }
      PLAYERS = slim;
      try { await idbSet(key, { t: Date.now(), data: slim }); } catch {}
    } catch (e) {
      if (cached) PLAYERS = cached.data; // fall back to stale data
      else throw e;
    }
  }
  const pl = (id) =>
    PLAYERS[id] || { n: id, p: /^[A-Z]{2,3}$/.test(id) ? 'DEF' : '?', fp: [], t: /^[A-Z]{2,3}$/.test(id) ? id : '', i: '' };
  const INJ = { Questionable: 'Q', Doubtful: 'D', Out: 'OUT', IR: 'IR', PUP: 'PUP', Sus: 'SUS', NA: 'NA', COV: 'COV', DNR: 'DNR' };
  const badInj = (i) => ['Out', 'IR', 'Doubtful', 'Sus', 'PUP', 'COV', 'NA', 'DNR'].includes(i);
  function playerHtml(id, { team = true } = {}) {
    if (!id || id === '0') return `<span class="pl"><span class="pos">—</span><span class="small">Empty slot</span></span>`;
    const p = pl(id);
    const inj = p.i ? ` <span class="inj" title="${esc(p.i)}">${esc(INJ[p.i] || p.i)}</span>` : '';
    return `<span class="pl tap" data-pid="${esc(id)}" role="button" tabindex="0" title="See stats"><span class="pos ${esc(p.p)}">${esc(p.p || '?')}</span><span><span class="pname">${esc(p.n)}</span>${team && p.t ? ` <span class="small">${esc(p.t)}</span>` : ''}${inj}</span></span>`;
  }

  /* ---------- formatting ---------- */
  const fmt = (n) => (Math.round((+n || 0) * 100) / 100).toFixed(2);
  const ord = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
  const when = (ms) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const img = (url, cls = 'av') =>
    url ? `<img class="${cls}" src="${esc(url)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : `<span class="${cls}"></span>`;
  const userAvatar = (u) => u?.metadata?.avatar || (u?.avatar ? `${CDN}/avatars/thumbs/${u.avatar}` : '');
  const leagueAvatar = (l) => (l?.avatar ? `${CDN}/avatars/thumbs/${l.avatar}` : '');

  /* ---------- app state ---------- */
  // Fantasy sport: Sleeper football ('nfl') or basketball ('nba'). S.nfl holds that sport's Sleeper state.
  // Baseball has no Sleeper leagues: it's there for ESPN baseball leagues only.
  const SPORT_NAME = { nfl: 'football', nba: 'basketball', mlb: 'baseball' };
  const other = (k) => ESPN.has(k) || Yahoo.has(k);
  const sportsShown = () => Object.keys(SPORT_NAME).filter((k) => k !== 'mlb' || other('mlb') || S.sport === 'mlb');
  const S = { sport: ['nba', 'mlb'].includes(store.get('fsport')) ? store.get('fsport') : 'nfl', user: null, nfl: null, season: null, leagues: [], week: {}, showFailed: false, posFilter: 'ALL', injOnly: false };
  const isMine = (r) => !!S.user && (r.owner_id === S.user.user_id || (r.co_owners || []).includes(S.user.user_id));
  const rec = (r) => {
    const s = r.settings || {};
    return {
      w: s.wins || 0, l: s.losses || 0, t: s.ties || 0,
      pf: (s.fpts || 0) + (s.fpts_decimal || 0) / 100,
      pa: (s.fpts_against || 0) + (s.fpts_against_decimal || 0) / 100,
      max: (s.ppts || 0) + (s.ppts_decimal || 0) / 100,
      streak: r.metadata?.streak || '',
    };
  };
  const wlt = (x) => `${x.w}-${x.l}${x.t ? '-' + x.t : ''}`;

  function curWeek(league) {
    const n = S.nfl;
    if (league && league.season !== n.season) return Math.max(1, league.settings?.last_scored_leg || 17);
    if (n.season_type === 'pre' || n.season_type === 'off') return 1;
    return Math.max(1, n.display_week || n.week || 1);
  }

  /* Everything about one league: teams keyed by roster_id, standings order, my roster. */
  async function leagueData(id) {
    const [league, rosters, users] = await Promise.all([
      api(`/league/${id}`, 300_000),
      api(`/league/${id}/rosters`, 60_000),
      api(`/league/${id}/users`, 300_000),
    ]);
    const byUser = Object.fromEntries(users.map((u) => [u.user_id, u]));
    const teams = {};
    for (const r of rosters) {
      const u = byUser[r.owner_id];
      teams[r.roster_id] = {
        rid: r.roster_id,
        roster: r,
        rec: rec(r),
        owner: u?.display_name || 'Open team',
        name: u?.metadata?.team_name || u?.display_name || `Team ${r.roster_id}`,
        avatar: userAvatar(u),
        mine: isMine(r),
      };
    }
    const order = Object.values(teams).sort(
      (a, b) => b.rec.w + b.rec.t / 2 - (a.rec.w + a.rec.t / 2) || b.rec.pf - a.rec.pf
    );
    order.forEach((t, i) => (t.rank = i + 1));
    const my = Object.values(teams).find((t) => t.mine) || null;
    return { league, rosters, users, teams, order, my };
  }

  /* Group a week's matchup rows into head-to-head games. */
  function pairUp(rows) {
    const games = new Map(), byes = [];
    for (const m of rows) {
      if (m.matchup_id == null) { byes.push(m); continue; }
      if (!games.has(m.matchup_id)) games.set(m.matchup_id, []);
      games.get(m.matchup_id).push(m);
    }
    return { games: [...games.values()], byes };
  }
  const pts = (m) => (m ? m.custom_points ?? m.points ?? 0 : 0);

  /* Where my team stands in the postseason. */
  async function playoffStatus(d, week) {
    const { league, my, order } = d;
    if (!my) return null;
    const start = league.settings?.playoff_week_start || 15;
    const seeds = league.settings?.playoff_teams || 6;
    if (!start || week < start) {
      return my.rank <= seeds ? { txt: `In playoff spot (${ord(my.rank)})`, cls: 'good' } : { txt: `Outside playoffs (${ord(my.rank)})`, cls: 'bad' };
    }
    let wb = [], lb = [];
    try { [wb, lb] = await Promise.all([api(`/league/${league.league_id}/winners_bracket`, 120_000), api(`/league/${league.league_id}/losers_bracket`, 120_000)]); } catch {}
    const rid = my.rid;
    if (!wb?.some((g) => g.t1 === rid || g.t2 === rid)) {
      return lb?.some((g) => g.t1 === rid || g.t2 === rid) ? { txt: 'Consolation bracket', cls: '' } : { txt: 'Missed playoffs', cls: 'bad' };
    }
    if (wb.some((g) => g.p === 1 && g.w === rid)) return { txt: 'League champion', cls: 'hot' };
    if (wb.some((g) => g.l === rid && (!g.p || g.p === 1))) return { txt: 'Out of title race', cls: 'bad' };
    return { txt: 'Alive in playoffs', cls: 'good' };
  }

  /* ---------- header & login ---------- */
  function renderHeader() {
    const who = $('#who');
    if (!S.user || !S.nfl) { who.innerHTML = ''; return; }
    const y0 = +S.nfl.league_season || +S.nfl.season;
    const years = [];
    for (let y = y0; y >= 2018; y--) years.push(y);
    who.innerHTML = `
      <label class="small" for="season" style="color:inherit">Season</label>
      <select id="season">${years.map((y) => `<option ${String(y) === S.season ? 'selected' : ''}>${y}</option>`).join('')}</select>
      <a href="#/settings" class="me" title="Sleeper account settings">${img(userAvatar(S.user))}<span class="hide-sm">${esc(S.user.display_name)}</span></a>`;
  }

  const seasonKey = () => (S.sport === 'nfl' ? 'season' : 'season-' + S.sport);
  async function nflState() {
    if (!S.nfl) {
      S.nfl = await api('/state/' + S.sport, 600_000);
      S.season = store.get(seasonKey()) || S.nfl.league_season || S.nfl.season;
    }
    return S.nfl;
  }

  async function login(username) {
    const u = await api(`/user/${encodeURIComponent(username.trim())}`, 3600e3);
    if (!u || !u.user_id) throw new Error(`No Sleeper user called “${username}”. Check the spelling of your username (not your team name).`);
    S.user = u;
    store.set('user', username.trim());
    await loadSeason();
  }
  async function loadSeason() {
    S.leagues = await api(`/user/${S.user.user_id}/leagues/${S.sport}/${S.season}`, 300_000);
    store.set(seasonKey(), S.season);
    renderHeader();
  }

  /* ---------- views ---------- */
  let token = 0;
  const areaOf = (p0) => (!p0 ? 'start' : p0 === 'scores' || p0 === 'game' || p0 === 'team' || p0 === 'athlete' ? 'scores' : p0 === 'settings' ? 'settings' : p0 === 'bets' ? 'bets' : p0 === 'friends' ? 'friends' : 'fantasy');
  async function route() {
    const my = ++token;
    if (location.hash.startsWith('#/yahoo-auth')) { await Yahoo.finishSignIn(location.hash.split('?')[1], route); return; }
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    const area = areaOf(parts[0]);
    document.body.dataset.area = area;
    document.querySelectorAll('[data-nav]').forEach((a) =>
      a.classList.toggle('on', a.dataset.nav === area)
    );
    const open = [...document.querySelectorAll('details[open][id]')].map((d) => d.id);
    const firstPaint = !view.dataset.route || view.dataset.route !== location.hash;
    if (area !== 'scores') Scores.state.live = false;
    if (area === 'fantasy') {
      if (!fantasyReady && store.get('user')) view.innerHTML = '';
      await ensureFantasy();
      if (my !== token) return;
      if (!S.user && !other(S.sport) && parts[0] !== 'espn' && parts[0] !== 'yahoo' && S.sport !== 'mlb') {
        view.innerHTML = connectView();
        view.dataset.route = location.hash;
        return;
      }
    }
    if (firstPaint) view.innerHTML = '<p class="loading">Loading…</p>';
    try {
      let html;
      if (area === 'start') html = startView();
      else if (area === 'bets') html = await Bets.view(parts[1], parts[2], parts[3]);
      else if (area === 'friends') html = await Friends.view(parts[1]);
      else if (area === 'settings') html = await settingsView();
      else if (parts[0] === 'scores') html = await Scores.list(parts[1], parts[2]);
      else if (parts[0] === 'game') html = await Scores.game(parts[1], parts[2], parts[3]);
      else if (parts[0] === 'team') html = await Scores.team(parts[1], parts[2], parts[3]);
      else if (parts[0] === 'athlete') html = await Scores.athlete(parts[1], parts[2]);
      else if (parts[0] === 'espn' && parts[1]) html = await ESPN.leagueView(parts[1], parts[2] || 'matchups', parts[3]);
      else if (parts[0] === 'yahoo' && parts[1]) html = await Yahoo.leagueView(parts[1], parts[2] || 'matchups', parts[3]);
      else if (area === 'fantasy' && (!S.user || S.sport === 'mlb') && !['players', 'compare'].includes(parts[0])) html = await espnHome();
      else if (area === 'fantasy' && S.sport === 'mlb') html = `<div class="empty">Players and Compare use Sleeper, which has no baseball. Switch to Football or Basketball for them.</div>`;
      else if (area === 'fantasy' && !S.user) html = connectView();
      else if (parts[0] === 'league' && parts[1]) html = await leagueView(parts[1], parts[2] || 'matchups', parts[3]);
      else if (parts[0] === 'players') html = await playersView();
      else if (parts[0] === 'compare') html = await compareView(parts[1], parts[2]);
      else html = await homeView();
      // Fantasy's own sections sit under the Fantasy tab instead of in the main header.
      if (area === 'fantasy') {
        const sub = parts[0] === 'players' || parts[0] === 'compare' ? parts[0] : 'leagues';
        const sw = parts[0] === 'league' || parts[0] === 'espn' ? '' : `<div class="seg fsport" role="group" aria-label="Sport">${sportsShown().map((k) => [k, SPORT_NAME[k]]).map(([k, v]) =>
          `<button type="button" data-fsport="${k}" class="${S.sport === k ? 'on' : ''}" aria-pressed="${S.sport === k}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</div>`;
        html = `<div class="fbar"><nav class="tabs ftabs" aria-label="Fantasy"><a href="#/fantasy" class="${sub === 'leagues' ? 'on' : ''}">Leagues</a><a href="#/players" class="${sub === 'players' ? 'on' : ''}">Players</a><a href="#/compare" class="${sub === 'compare' ? 'on' : ''}">Compare</a></nav>${sw}</div>${html}`;
      }
      if (my !== token) return;
      view.innerHTML = html;
      view.dataset.route = location.hash;
      if (area === 'bets') Bets.afterRender();
      open.forEach((id) => { const d = document.getElementById(id); if (d) d.open = true; });
      if (firstPaint) {
        window.scrollTo(0, 0);
        view.querySelector('.sport-tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
      }
    } catch (e) {
      if (my !== token) return;
      const src = area === 'fantasy' ? 'Sleeper' : 'ESPN';
      view.innerHTML = `<div class="empty">Couldn't load this from ${src}: ${esc(e.message)}<br><br><button type="button" data-act="retry">Try again</button></div>`;
    }
  }

  /* Start screen: pick Fantasy or Scores. */
  const APP_VERSION = new URLSearchParams(location.search).get('app');
  function startView() {
    return `<div class="start">
      <a class="door" href="#/fantasy"><span class="door-k">Fantasy</span><span class="door-d">Your Sleeper football and basketball leagues: live matchups, standings, rosters, waivers and player stats.</span></a>
      <a class="door bets" href="#/bets"><span class="door-k">Bets</span><span class="door-d">Track the bets you placed on FanDuel or anywhere else: live status, automatic settling, and your profit and record.</span></a>
      <a class="door friends" href="#/friends"><span class="door-k">Friends</span><span class="door-d">Add friends with a code, follow their bets live and tail them. They see your picks and odds, never how much you bet.</span></a>
      <a class="door alt" href="#/scores/${Scores.lastSport()}"><span class="door-k">Scores</span><span class="door-d">Live games and box scores for the NFL, college football, NBA, college basketball, NHL, MLB, MLS and the Premier League.</span></a>
    </div>
    ${APP_VERSION ? `<p class="small">To add the Live scores widget, long-press your home screen, tap Widgets, then find Gridiron Desk. App version ${esc(APP_VERSION)}.</p>` : ''}`;
  }

  /* Fantasy data (Sleeper state, the player list, the saved user) loads the first time it's needed,
     and only once a Sleeper account is set up in Settings. */
  let fantasyReady = null, fantasyErr = '';
  function ensureFantasy() {
    return (fantasyReady ||= (async () => {
      fantasyErr = '';
      const saved = store.get('user');
      if (!saved || S.sport === 'mlb') return; // no Sleeper baseball
      try {
        await nflState();
        await loadPlayers();
        await login(saved);
      } catch (e) {
        fantasyErr = e.message;
        fantasyReady = null; // try again next visit
      }
      renderHeader();
    })());
  }

  function connectView() {
    return `<div class="band"><div><h1>All your Sleeper leagues, one desk.</h1>
      <p class="sub">Matchups, standings, rosters, waivers and playoff brackets for every league you're in.</p></div></div>
      ${fantasyErr ? `<div class="note bad">Couldn't load your Sleeper account: ${esc(fantasyErr)}<button type="button" data-act="retry">Try again</button></div>` : ''}
      <div class="card connect"><h3>Connect your Sleeper account</h3>
        <p>Add your Sleeper username in Settings. It only needs your username: no password.</p>
        <a class="btn" href="#/settings">Open Settings</a></div>`;
  }

  /* ---------- settings: Sleeper account, favorite teams, colors ---------- */
  const THEME_DEFAULT = { mode: 'system', accent: '#ff5a1f', header: '#0b5e34' };
  const ACCENTS = [
    ['#ff5a1f', 'Orange'], ['#f59e0b', 'Amber'], ['#eab308', 'Gold'], ['#84cc16', 'Lime'], ['#16a34a', 'Green'], ['#10b981', 'Mint'],
    ['#0891b2', 'Teal'], ['#0ea5e9', 'Sky'], ['#2563eb', 'Blue'], ['#4f46e5', 'Indigo'], ['#7c3aed', 'Purple'], ['#c026d3', 'Magenta'],
    ['#ff4fa3', 'Hot pink'], ['#db2777', 'Pink'], ['#e11d48', 'Red'], ['#b91c1c', 'Crimson'], ['#92400e', 'Brown'], ['#64748b', 'Steel'],
  ];
  const HEADERS = [
    ['#0b5e34', 'Turf green'], ['#14532d', 'Forest'], ['#115e59', 'Teal'], ['#0369a1', 'Ocean'], ['#1e40af', 'Royal blue'], ['#1b2a4a', 'Navy'],
    ['#0f172a', 'Midnight'], ['#111713', 'Black'], ['#374151', 'Charcoal'], ['#334155', 'Slate'], ['#4c1d95', 'Purple'], ['#6b2152', 'Plum'],
    ['#7a1f2b', 'Maroon'], ['#b91c1c', 'Red'], ['#9a3412', 'Burnt orange'], ['#a16207', 'Gold'], ['#5b4636', 'Leather'], ['#f4f6f3', 'White'],
  ];
  // White or near-black text, whichever reads better on a color (for buttons on the accent and text on the header).
  function inkFor(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return '#ffffff';
    const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const n = parseInt(m[1], 16), L = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    return (1.05 / (L + 0.05)) >= ((L + 0.05) / (0.017 + 0.05)) ? '#ffffff' : '#111713';
  }
  const theme = () => ({ ...THEME_DEFAULT, ...(store.get('theme') || {}) });
  function applyTheme() {
    const t = theme(), r = document.documentElement.style;
    r.setProperty('--accent', t.accent);
    r.setProperty('--turf', t.header);
    r.setProperty('--accent-ink', inkFor(t.accent));
    r.setProperty('--turf-ink', inkFor(t.header));
    r.colorScheme = t.mode === 'system' ? '' : t.mode;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', t.header);
    try { window.GDNative?.setBarColor?.(t.header); } catch {}
  }
  applyTheme();

  const settingsState = { addSport: null, acctErr: '', editing: false };
  const ALERT_MODES = [['all', 'Every score, plus start and final'], ['big', 'Just the start and the final'], ['periods', 'The score at the end of each quarter or period, plus start and final'], ['close', 'Scores late in close games, plus the final']];
  async function settingsView() {
    const t = theme();
    const sp = Scores.sport(settingsState.addSport) || Scores.SPORTS[0];
    const favs = Scores.favorites();
    const teams = await Scores.teams(sp.key).catch(() => null);
    const native = !!window.GDNative;
    const favKeys = new Set(favs.map((f) => f.sport + ':' + f.id));

    const user = S.user;
    const acct = user && !settingsState.editing
      ? `<div class="acct">${img(userAvatar(user))}<div><b>${esc(user.display_name)}</b><div class="small">@${esc(user.username || store.get('user'))} · ${S.leagues.length} league${S.leagues.length === 1 ? '' : 's'} in ${esc(S.season)}</div></div></div>
         <div class="row"><button type="button" class="ghost" data-act="acct-edit">Change account</button><button type="button" class="ghost" id="logout">Remove account</button></div>`
      : `<form id="acct-form" class="login-form">
          <label for="username">Sleeper username</label>
          <div class="row"><input id="username" name="username" autocomplete="username" placeholder="e.g. touchdowntommy" value="${esc(store.get('user') || '')}" required>
          <button type="submit">Save</button>${user ? '<button type="button" class="ghost" data-act="acct-cancel">Cancel</button>' : ''}</div>
          <p id="acct-err" class="err" role="alert">${esc(settingsState.acctErr)}</p>
          <p class="small">Your username only, not your team name. Gridiron Desk reads Sleeper's public data, so no password is needed.</p></form>`;

    const favRows = favs.map((f) => {
      const s = Scores.sport(f.sport);
      const on = Scores.isFollowedKey(f.sport, f.id);
      return `<div class="fav">${f.logo ? `<img class="lg" src="${esc(f.logo)}" alt="">` : '<span class="lg"></span>'}
        <div class="fav-n"><a class="tlink" href="#/team/${esc(f.sport)}/${esc(f.id)}"><b>${esc(f.name)}</b></a><div class="small">${esc(s?.label || f.sport)}</div></div>
        ${native ? `<button type="button" class="bell ${on ? 'on' : ''}" data-bell="${esc(f.id)}" data-sport="${esc(f.sport)}" data-name="${esc(f.name)}" aria-pressed="${on}" aria-label="${on ? 'Stop' : 'Get'} score alerts for ${esc(f.name)}"><span>${on ? 'Alerts on' : 'Alerts off'}</span></button>` : ''}
        <button type="button" class="ghost xbtn" data-unfav="${esc(f.id)}" data-sport="${esc(f.sport)}" aria-label="Remove ${esc(f.name)} from favorites">Remove</button>
        ${native && on ? `<label class="fav-mode small">Alert me for
          <select data-alert-mode="${esc(f.id)}" data-sport="${esc(f.sport)}" aria-label="Which alerts for ${esc(f.name)}">${ALERT_MODES.map(([k, v]) =>
            `<option value="${k}" ${Scores.alertMode(f.sport, f.id) === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>` : ''}</div>`;
    }).join('');

    const swatches = (list, cur, kind) => {
      const custom = !list.some(([hex]) => hex === cur);
      return `<div class="swatches" role="radiogroup" aria-label="${kind === 'accent' ? 'Accent color' : 'Header color'}">${list.map(([hex, name]) =>
        `<button type="button" class="sw ${hex === cur ? 'on' : ''}" style="background:${hex}" data-theme-${kind}="${hex}" role="radio" aria-checked="${hex === cur}" aria-label="${name}" title="${name}"></button>`).join('')}
        <label class="sw sw-custom ${custom ? 'on' : ''}" style="${custom ? `background:${esc(cur)}` : ''}" title="Custom color"><span class="sw-plus" style="color:${custom ? inkFor(cur) : 'inherit'}">+</span><input type="color" data-theme-custom="${kind}" value="${esc(cur)}" aria-label="Custom ${kind} color"></label></div>`;
    };

    return `<div class="band"><div><h1>Settings</h1></div></div>
      ${Account.settingsSection()}
      <section class="set"><h2>Sleeper account</h2>${acct}</section>
      ${ESPN.settingsSection()}
      ${Yahoo.settingsSection()}

      <section class="set"><h2>Favorite teams</h2>
        <p class="small">Games with your teams are pinned to the top of each scoreboard.${native ? ' Turn on alerts to get a notification when a game starts, every time either team scores, and at the final, then pick which of those you want for each team.' : ' Score alerts work in the Android app.'}</p>
        ${Scores.alertBanner()}
        <div class="favs">${favRows || '<p class="small">No favorites yet.</p>'}</div>
        <div class="addfav">
          <label class="small" for="fav-sport">Sport</label>
          <select id="fav-sport">${Scores.SPORTS.map((s) => `<option value="${s.key}" ${s === sp ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select>
          <label class="small" for="fav-team">Team</label>
          <select id="fav-team">${teams ? `<option value="">Choose a team…</option>${teams.filter((x) => !favKeys.has(sp.key + ':' + x.id)).map((x) => `<option value="${esc(x.id)}">${esc(x.full)}</option>`).join('')}` : '<option value="">Couldn\'t load teams</option>'}</select>
          <button type="button" data-act="fav-add" data-sport="${sp.key}">Add</button>
        </div></section>

      <section class="set"><h2>Colors</h2>
        <div class="seg" role="radiogroup" aria-label="Light or dark">${[['system', 'Match phone'], ['light', 'Light'], ['dark', 'Dark']].map(([k, v]) =>
          `<button type="button" data-theme-mode="${k}" role="radio" aria-checked="${t.mode === k}" class="${t.mode === k ? 'on' : ''}">${v}</button>`).join('')}</div>
        <h3>Accent</h3>${swatches(ACCENTS, t.accent, 'accent')}
        <h3>Header</h3>${swatches(HEADERS, t.header, 'header')}
        <button type="button" class="ghost" data-act="theme-reset">Reset colors</button></section>

      <section class="set"><h2>About</h2>
        <p class="small">${APP_VERSION ? `App version ${esc(APP_VERSION)}. To add the Live scores widget, long-press your home screen, tap Widgets, then find Gridiron Desk. ` : ''}Fantasy data from Sleeper's public API. Scores and stats from ESPN.</p></section>`;
  }

  async function saveAccount(name) {
    settingsState.acctErr = '';
    const prev = { user: S.user, leagues: S.leagues };
    try {
      await nflState();
      await login(name);
      fantasyReady = null; // load players and leagues fresh next time Fantasy opens
      settingsState.editing = false;
    } catch (e) {
      settingsState.acctErr = e.message;
      S.user = prev.user; S.leagues = prev.leagues; // keep the account that was already working
    }
    renderHeader();
    route();
  }

  // Football or basketball: each sport has its own Sleeper season, leagues and player list.
  function resetSport(sport) {
    S.sport = sport; store.set('fsport', sport);
    S.nfl = null; S.leagues = []; S.week = {}; S.posFilter = 'ALL'; PLAYERS = {};
    fantasyReady = null;
  }
  function switchFantasySport(sport) {
    resetSport(sport);
    view.innerHTML = '<p class="loading">Loading…</p>';
    if (location.hash !== '#/fantasy' && location.hash !== '#/players') location.hash = '#/fantasy';
    else route();
  }

  /* This week, every league. */
  // ESPN and Yahoo leagues only (no Sleeper account, or baseball).
  const otherCards = async (k) => (await Promise.all([ESPN.cards(k), Yahoo.cards(k)])).join('');
  async function espnHome() {
    const cards = await otherCards(S.sport);
    if (!cards) return `<div class="band"><div><h1>No ${esc(SPORT_NAME[S.sport])} leagues</h1><p class="sub">Add an ESPN or Yahoo league in Settings${S.sport === 'mlb' ? '' : ', or your Sleeper username'}.</p></div></div>
      <div class="card connect"><a class="btn" href="#/settings">Open Settings</a></div>`;
    return `<div class="band"><div><h1>Your ${esc(SPORT_NAME[S.sport])} leagues</h1><p class="sub">Live matchups, standings and rosters from ESPN and Yahoo.</p></div>
      <div class="tools"><button class="ghost" type="button" data-act="refresh">Refresh</button></div></div><div class="grid">${cards}</div>`;
  }

  async function homeView() {
    const espnCards = await otherCards(S.sport);
    const espnBlock = espnCards ? `<h2 style="margin:28px 0 12px">ESPN and Yahoo leagues</h2><div class="grid">${espnCards}</div>` : '';
    if (!S.leagues.length && espnCards) return espnHome();
    if (!S.leagues.length) {
      return `<div class="band"><div><h1>No leagues in ${esc(S.season)}</h1><p class="sub">${esc(S.user.display_name)} isn't in any Sleeper ${S.sport === 'nba' ? 'NBA' : 'NFL'} leagues for this season. Try another season from the menu above.</p></div></div>`;
    }
    const cards = await Promise.all(
      S.leagues.map(async (l) => {
        const d = await leagueData(l.league_id);
        const week = curWeek(d.league);
        const rows = await api(`/league/${l.league_id}/matchups/${week}`, 30_000).catch(() => []);
        const mine = d.my && rows.find((m) => m.roster_id === d.my.rid);
        const opp = mine && mine.matchup_id != null && rows.find((m) => m.matchup_id === mine.matchup_id && m.roster_id !== mine.roster_id);
        const status = await playoffStatus(d, week);
        return { l, d, week, mine, opp, status };
      })
    );

    const withGame = cards.filter((c) => c.mine && c.opp);
    const leading = withGame.filter((c) => pts(c.mine) > pts(c.opp)).length;
    const live = withGame.some((c) => pts(c.mine) + pts(c.opp) > 0);
    const tot = cards.reduce((a, c) => { if (c.d.my) { a.w += c.d.my.rec.w; a.l += c.d.my.rec.l; a.t += c.d.my.rec.t; } return a; }, { w: 0, l: 0, t: 0 });
    const alerts = cards.reduce((n, c) => n + (c.mine ? (c.mine.starters || []).filter((id) => id === '0' || badInj(pl(id).i)).length : 0), 0);
    const week = curWeek(cards[0].d.league);

    cards.sort((a, b) => (!!b.opp - !!a.opp) || a.l.name.localeCompare(b.l.name));
    const title = withGame.length
      ? live ? `Leading ${leading} of ${withGame.length} matchups` : `${withGame.length} matchups on deck`
      : `Week ${week}: no matchups for you`;

    return `
      <div class="band"><div><h1>${esc(title)}</h1><p class="sub">Week ${week} · ${esc(S.season)} season · ${cards.length} league${cards.length > 1 ? 's' : ''}${live ? ' · scores refresh every minute' : ''}</p></div>
        <div class="tools"><button class="ghost" type="button" data-act="refresh">Refresh</button></div></div>
      <div class="summary">
        <div class="stat"><b>${wlt(tot)}</b><span>Combined record</span></div>
        <div class="stat"><b>${withGame.length ? `${leading}/${withGame.length}` : '—'}</b><span>Matchups leading</span></div>
        <div class="stat"><b>${cards.filter((c) => c.status?.cls === 'good' || c.status?.cls === 'hot').length}</b><span>Playoff-bound or alive</span></div>
        <div class="stat"><b style="color:${alerts ? 'var(--loss)' : 'inherit'}">${alerts}</b><span>Starters injured, out or empty</span></div>
      </div>
      <div class="grid">${cards.map(homeCard).join('')}</div>${espnBlock}`;
  }

  function homeCard({ l, d, week, mine, opp, status }) {
    const me = d.my, them = opp && d.teams[opp.roster_id];
    const a = pts(mine), b = pts(opp);
    const share = a + b > 0 ? (a / (a + b)) * 100 : 50;
    const injured = mine ? (mine.starters || []).filter((id) => id !== '0' && badInj(pl(id).i)) : [];
    const empty = mine ? (mine.starters || []).filter((id) => id === '0').length : 0;
    const faab = d.league.settings?.waiver_type === 2 && me
      ? `$${(d.league.settings.waiver_budget || 0) - (me.roster.settings?.waiver_budget_used || 0)} FAAB` : '';
    const body = !me
      ? `<p class="small">You don't own a team in this league.</p>`
      : opp
      ? `<div class="vs">
           <div class="side ${a > b ? 'lead' : ''}"><span class="name">${esc(me.name)}</span><span class="pts">${fmt(a)}</span></div>
           <span class="dash">vs</span>
           <div class="side r ${b > a ? 'lead' : ''}"><span class="name">${esc(them?.name || 'Opponent')}</span><span class="pts">${fmt(b)}</span></div>
         </div><div class="bar"><i style="width:${share}%"></i></div>`
      : `<p class="small">No game for you in week ${week}${mine ? '' : ' (bye or season over)'}.</p>`;
    return `<a class="card" href="#/league/${esc(l.league_id)}/matchups">
      <div class="card-head">${img(leagueAvatar(l))}<div><h3>${esc(l.name)}</h3>
        <div class="meta">${l.total_rosters} teams${me ? ` · ${ord(me.rank)} place · ${wlt(me.rec)}` : ''}</div></div></div>
      ${body}
      <div class="facts">
        ${status ? `<span class="chip ${status.cls}">${esc(status.txt)}</span>` : ''}
        ${me?.rec.streak ? `<span class="chip">Streak ${esc(me.rec.streak)}</span>` : ''}
        ${faab ? `<span class="chip">${esc(faab)}</span>` : ''}
        ${injured.length ? `<span class="chip bad">${injured.length} starter${injured.length > 1 ? 's' : ''} hurt: ${injured.map((id) => esc(pl(id).n.split(' ').slice(-1)[0])).join(', ')}</span>` : ''}
        ${empty ? `<span class="chip bad">${empty} empty slot${empty > 1 ? 's' : ''}</span>` : ''}
      </div></a>`;
  }

  // Weeks in a season: through the end of the playoffs (Sleeper basketball seasons run about 25 weeks).
  const lastWeek = (league) => {
    const st = league?.settings || {};
    const end = st.playoff_week_start ? st.playoff_week_start - 1 + Math.ceil(Math.log2(Math.max(2, st.playoff_teams || 6))) * (st.playoff_round_type === 1 ? 2 : 1) : 0;
    return Math.max(league?.sport === 'nba' ? 24 : 18, end);
  };

  /* One league. */
  const TABS = [['matchups', 'Matchups'], ['standings', 'Standings'], ['roster', 'Rosters'], ['moves', 'Transactions'], ['playoffs', 'Playoffs'], ['startsit', 'Start/sit'], ['available', 'Available']];
  async function leagueView(id, tab, extra) {
    let d = await leagueData(id);
    // A link to a league of the other sport switches Fantasy to that sport.
    if ((d.league.sport || 'nfl') !== S.sport && SPORT_NAME[d.league.sport]) {
      resetSport(d.league.sport);
      await ensureFantasy();
      d = await leagueData(id);
    }
    const { league } = d;
    const week = S.week[id] || curWeek(league);
    const weekSel = (lbl = 'Week') => `<label class="small" for="week">${lbl}</label>
      <select id="week" data-league="${esc(id)}">${Array.from({ length: lastWeek(league) }, (_, i) => i + 1)
        .map((w) => `<option value="${w}" ${w === week ? 'selected' : ''}>Week ${w}</option>`).join('')}</select>`;
    let body = '', tools = '';
    if (tab === 'matchups') { tools = weekSel(); body = await matchupsTab(d, week); }
    else if (tab === 'standings') body = standingsTab(d);
    else if (tab === 'roster') body = rosterTab(d, extra);
    else if (tab === 'moves') {
      tools = `${weekSel()}<button type="button" class="ghost" data-act="failed">${S.showFailed ? 'Hide' : 'Show'} failed claims</button>`;
      body = await movesTab(d, week);
    } else if (tab === 'playoffs') body = await playoffsTab(d);
    else if (tab === 'available') body = await availableTab(d);
    else if (tab === 'startsit') body = await startSitTab(d);
    const set = league.settings || {};
    const scoring = league.sport === 'nba' ? 'Points' : league.scoring_settings?.rec === 1 ? 'PPR' : league.scoring_settings?.rec === 0.5 ? 'Half PPR' : league.scoring_settings?.rec ? `${league.scoring_settings.rec} PPR` : 'Standard';
    const kind = set.type === 2 ? 'Dynasty' : set.type === 1 ? 'Keeper' : 'Redraft';
    return `
      <div class="band">${img(leagueAvatar(league))}<div><h1>${esc(league.name)}</h1>
        <p class="sub">${league.total_rosters} teams · ${kind} · ${scoring}${set.best_ball ? ' · Best ball' : ''} · ${esc(league.season)} · ${esc(league.status.replace('_', ' '))}${d.my ? ` · You: ${esc(d.my.name)}, ${ord(d.my.rank)}` : ''}</p></div>
        <div class="tools">${tools}<button class="ghost" type="button" data-act="refresh">Refresh</button></div></div>
      <nav class="tabs">${TABS.map(([k, v]) => `<a href="#/league/${esc(id)}/${k}" class="${k === tab ? 'on' : ''}">${v}</a>`).join('')}</nav>
      ${body}`;
  }

  async function matchupsTab(d, week) {
    const rows = await api(`/league/${d.league.league_id}/matchups/${week}`, 30_000);
    if (!rows.length) return `<div class="empty">No matchups for week ${week}.</div>`;
    const { games, byes } = pairUp(rows);
    games.sort((a, b) => (b.some((m) => d.teams[m.roster_id]?.mine) - a.some((m) => d.teams[m.roster_id]?.mine)) || a[0].matchup_id - b[0].matchup_id);
    const slots = (d.league.roster_positions || []).filter((p) => p !== 'BN');
    const lineup = (m) => {
      if (!m) return '';
      const t = d.teams[m.roster_id];
      const head = `<div class="lu-head ${t?.mine ? 'mine' : ''}"><span>${esc(t?.name || 'Team')}</span><b>${fmt(pts(m))}</b></div>`;
      const pp = m.players_points || {};
      const starters = (m.starters || []).map((id, i) =>
        `<div class="slot"><span class="pl"><span class="small" style="width:3.4em;flex:none">${esc((slots[i] || '').replace('SUPER_FLEX', 'SF').replace('IDP_FLEX', 'IDP'))}</span>${playerHtml(id)}</span><b>${fmt(m.starters_points?.[i] ?? pp[id])}</b></div>`).join('');
      const bench = (m.players || []).filter((id) => !(m.starters || []).includes(id))
        .map((id) => `<div class="slot small"><span>${playerHtml(id)}</span><b>${fmt(pp[id])}</b></div>`).join('');
      return `<div>${head}${starters}${bench ? `<div class="slot small" style="font-weight:600;border:0;padding-top:12px">Bench</div>${bench}` : ''}</div>`;
    };
    const game = (g) => {
      const [a, b] = d.teams[g[1]?.roster_id]?.mine ? [g[1], g[0]] : g;
      const ta = d.teams[a.roster_id], tb = b && d.teams[b.roster_id];
      const pa = pts(a), pb = pts(b);
      const mine = ta?.mine || tb?.mine;
      return `<details class="match ${mine ? 'mine' : ''}" id="m-${week}-${a.matchup_id}" ${mine ? 'open' : ''}>
        <summary><div class="vs">
          <div class="side ${pa > pb ? 'lead' : ''}"><span class="name">${esc(ta?.name)}</span><span class="small">${ta ? wlt(ta.rec) : ''}</span><span class="pts">${fmt(pa)}</span></div>
          <span class="dash">vs</span>
          <div class="side r ${pb > pa ? 'lead' : ''}"><span class="name">${esc(tb?.name || 'TBD')}</span><span class="small">${tb ? wlt(tb.rec) : ''}</span><span class="pts">${fmt(pb)}</span></div>
        </div></summary>
        <div class="lineups">${lineup(a)}${lineup(b)}</div></details>`;
    };
    return `<div class="mlist">${games.map(game).join('')}</div>
      ${byes.length ? `<p class="small" style="margin-top:16px">Not playing this week: ${byes.map((m) => esc(d.teams[m.roster_id]?.name)).join(', ')}</p>` : ''}`;
  }

  function standingsTab(d) {
    const seeds = d.league.settings?.playoff_teams || 0;
    return `<div class="scroll"><table>
      <thead><tr><th class="n">#</th><th>Team</th><th class="n">W-L</th><th class="n">PF</th><th class="n">PA</th><th class="n hide-sm">Max PF</th><th class="n hide-sm">Eff.</th><th class="hide-sm">Streak</th></tr></thead>
      <tbody>${d.order.map((t) => `<tr class="${t.mine ? 'me' : ''} ${t.rank === seeds ? 'cut' : ''}">
        <td class="n">${t.rank}</td>
        <td><a href="#/league/${esc(d.league.league_id)}/roster/${t.rid}" class="pl" style="text-decoration:none">${img(t.avatar)}<span><b>${esc(t.name)}</b><br><span class="small">${esc(t.owner)}</span></span></a></td>
        <td class="n">${wlt(t.rec)}</td><td class="n">${fmt(t.rec.pf)}</td><td class="n">${fmt(t.rec.pa)}</td>
        <td class="n hide-sm">${fmt(t.rec.max)}</td><td class="n hide-sm">${t.rec.max ? Math.round((t.rec.pf / t.rec.max) * 100) + '%' : '—'}</td>
        <td class="hide-sm">${esc(t.rec.streak)}</td></tr>`).join('')}</tbody></table></div>
      <p class="small">Sorted by record, then points for. ${seeds ? `The dashed line marks the last playoff seed (${seeds} teams make it). ` : ''}Eff. is points scored as a share of the best possible lineup. Your league's own tiebreakers may order teams differently.</p>`;
  }

  function rosterTab(d, ridArg) {
    const team = d.teams[ridArg] || d.my || d.order[0];
    if (!team) return `<div class="empty">No teams yet.</div>`;
    const r = team.roster;
    const slots = (d.league.roster_positions || []).filter((p) => p !== 'BN');
    const starters = r.starters || [];
    const sets = [
      ['Starters', starters.map((id, i) => [id, slots[i]])],
      ['Bench', (r.players || []).filter((id) => !starters.includes(id) && !(r.reserve || []).includes(id) && !(r.taxi || []).includes(id)).map((id) => [id, 'BN'])],
      ['Injured reserve', (r.reserve || []).map((id) => [id, 'IR'])],
      ['Taxi squad', (r.taxi || []).map((id) => [id, 'TAXI'])],
    ].filter(([, list]) => list.length);
    const pick = `<label class="small" for="team-pick">Team</label>
      <select id="team-pick" data-league="${esc(d.league.league_id)}">${d.order.map((t) => `<option value="${t.rid}" ${t.rid === team.rid ? 'selected' : ''}>${esc(t.name)}${t.mine ? ' (you)' : ''}</option>`).join('')}</select>`;
    return `<div class="filters" style="align-items:center">${pick}</div>
      <div class="two">${sets.map(([title, list]) => `<div><h3 style="margin-bottom:10px">${title}</h3><table><tbody>
        ${list.map(([id, slot]) => { const p = pl(id); return `<tr><td class="small" style="width:4em">${esc((slot || '').replace('SUPER_FLEX', 'SF').replace('IDP_FLEX', 'IDP'))}</td><td>${playerHtml(id)}</td><td class="n small">${p.a ? `Age ${esc(p.a)}` : ''}</td></tr>`; }).join('')}
      </tbody></table></div>`).join('')}</div>
      <p class="small">${esc(team.owner)} · ${wlt(team.rec)} · ${fmt(team.rec.pf)} points for · ${r.settings?.total_moves || 0} moves${d.league.settings?.waiver_type === 2 ? ` · $${(d.league.settings.waiver_budget || 0) - (r.settings?.waiver_budget_used || 0)} FAAB left` : ''}</p>`;
  }

  async function movesTab(d, week) {
    let list = await api(`/league/${d.league.league_id}/transactions/${week}`, 60_000);
    if (!S.showFailed) list = list.filter((t) => t.status === 'complete');
    list = [...list].sort((a, b) => (b.status_updated || b.created) - (a.status_updated || a.created));
    if (!list.length) return `<div class="empty">No ${S.showFailed ? '' : 'completed '}transactions in week ${week}.</div>`;
    const name = (rid) => esc(d.teams[rid]?.name || `Team ${rid}`);
    const LABEL = { trade: 'Trade', waiver: 'Waiver claim', free_agent: 'Free agent', commissioner: 'Commissioner' };
    return `<div class="tx">${list.map((t) => {
      const sides = (t.roster_ids || []).map((rid) => {
        const adds = Object.entries(t.adds || {}).filter(([, r]) => r === rid).map(([id]) => id);
        const drops = Object.entries(t.drops || {}).filter(([, r]) => r === rid).map(([id]) => id);
        const picks = (t.draft_picks || []).filter((p) => p.owner_id === rid);
        const faab = (t.waiver_budget || []).filter((w) => w.receiver === rid);
        const bits = [
          ...adds.map((id) => `<span class="add">+</span> ${playerHtml(id)}`),
          ...picks.map((p) => `<span class="add">+</span> ${esc(p.season)} round ${p.round} pick <span class="small">(${name(p.roster_id)})</span>`),
          ...faab.map((w) => `<span class="add">+</span> $${w.amount} FAAB`),
          ...drops.map((id) => `<span class="drop">−</span> ${playerHtml(id)}`),
        ];
        return `<div><b>${name(rid)}</b><div class="who-moves">${bits.map((b) => `<div class="pl">${b}</div>`).join('') || '<span class="small">No changes</span>'}</div></div>`;
      });
      return `<div class="card ${t.roster_ids?.some((r) => d.teams[r]?.mine) ? 'mine' : ''}">
        <div class="facts" style="margin:0"><span class="chip ${t.type === 'trade' ? 'hot' : ''}">${LABEL[t.type] || esc(t.type)}</span>
        ${t.settings?.waiver_bid != null ? `<span class="chip">$${t.settings.waiver_bid} bid</span>` : ''}
        ${t.status !== 'complete' ? `<span class="chip bad">${esc(t.status)}</span>` : ''}
        <span class="small">${when(t.status_updated || t.created)}</span></div>
        <div class="two" style="margin-top:8px">${sides.join('')}</div></div>`;
    }).join('')}</div>`;
  }

  async function playoffsTab(d) {
    const id = d.league.league_id;
    const [wb, lb] = await Promise.all([api(`/league/${id}/winners_bracket`, 120_000).catch(() => []), api(`/league/${id}/losers_bracket`, 120_000).catch(() => [])]);
    const draw = (games, title) => {
      if (!games?.length) return '';
      const rounds = {};
      games.forEach((g) => (rounds[g.r] ||= []).push(g));
      const team = (rid, g, from) => {
        const t = d.teams[rid];
        const cls = [g.w === rid && rid != null ? 'w' : '', g.l === rid && rid != null ? 'l' : '', t?.mine ? 'me' : ''].join(' ');
        const lbl = t ? `${esc(t.name)} <span class="small">${ord(t.rank)}</span>` : from ? `<span class="small">${from.w ? 'Winner' : 'Loser'} of game ${from.w || from.l}</span>` : '<span class="small">TBD</span>';
        return `<div class="t ${cls}"><span>${lbl}</span></div>`;
      };
      const PLACE = { 1: 'Championship', 3: '3rd place game', 5: '5th place game', 7: '7th place game' };
      return `<h2 style="margin:8px 0 12px">${title}</h2><div class="bracket">${Object.entries(rounds).map(([r, gs]) => `
        <div class="round"><h3>Round ${r}</h3>${gs.map((g) => `<div class="game">
          ${g.p ? `<div class="place">${PLACE[g.p] || `${ord(g.p)} place game`}</div>` : `<div class="place">Game ${g.m}</div>`}
          ${team(g.t1, g, g.t1_from)}${team(g.t2, g, g.t2_from)}</div>`).join('')}</div>`).join('')}</div>`;
    };
    const html = draw(wb, 'Winners bracket') + draw(lb, 'Consolation bracket');
    const start = d.league.settings?.playoff_week_start;
    return html || `<div class="empty">The bracket isn't set yet.${start ? ` Playoffs start in week ${start} with ${d.league.settings.playoff_teams} teams.` : ''}</div>`;
  }

  const FLEX = { FLEX: ['RB', 'WR', 'TE'], SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'], REC_FLEX: ['WR', 'TE'], WRRB_FLEX: ['WR', 'RB'], IDP_FLEX: ['DL', 'LB', 'DB'], G: ['PG', 'SG'], F: ['SF', 'PF'], UTIL: ['PG', 'SG', 'SF', 'PF', 'C'] };
  /* Waiver helper: this week's projections for my starters against the best free agents and my bench. */
  async function waiverHelper(d, pos) {
    const { league, my } = d;
    if (!my || league.status === 'complete' || !(my.roster.starters || []).length) return '';
    const week = curWeek(league);
    const q = [...pos].filter((p) => !/FLEX/.test(p)).map((p) => 'position[]=' + encodeURIComponent(p)).join('&');
    const rows = await api(`https://api.sleeper.app/projections/${S.sport}/${encodeURIComponent(league.season)}/${week}?season_type=regular&${q}`, 600_000).catch(() => []);
    if (!rows.length) return '';
    // Basketball weeks have several games per player: add them up.
    const sum = {};
    for (const x of rows) { const t = (sum[x.player_id] ||= {}); for (const [k, v] of Object.entries(x.stats || {})) if (typeof v === 'number') t[k] = (t[k] || 0) + v; }
    const score = scorer(league);
    const proj = Object.fromEntries(Object.entries(sum).map(([id, st]) => [id, score(st)]));
    const slots = (league.roster_positions || []).filter((p) => p !== 'BN');
    const starters = my.roster.starters || [];
    const reserve = new Set([...(my.roster.reserve || []), ...(my.roster.taxi || [])]);
    const owned = new Set(d.rosters.flatMap((r) => r.players || []));
    const fits = (id, slot) => (FLEX[slot] || [slot]).some((p) => pl(id).fp.includes(p) || pl(id).p === p);
    const val = (id) => (!id || id === '0' || badInj(pl(id).i) ? 0 : proj[id] || 0);
    const why = (id) => (!id || id === '0' ? 'Empty slot' : badInj(pl(id).i) ? pl(id).i : !(id in proj) ? 'No game this week' : `Projected ${fmt(proj[id])}`);
    const min = S.sport === 'nba' ? 15 : 2; // points a change has to gain to be worth showing
    const free = Object.keys(proj).filter((id) => !owned.has(id) && PLAYERS[id]?.on && PLAYERS[id].t && !badInj(PLAYERS[id].i)).sort((a, b) => proj[b] - proj[a]);
    const bench = (my.roster.players || []).filter((id) => !starters.includes(id) && !reserve.has(id) && !badInj(pl(id).i));
    const usedFa = new Set(), usedBench = new Set(), adds = [], swaps = [];
    slots.map((slot, i) => ({ slot, id: starters[i] })).sort((a, b) => val(a.id) - val(b.id)).forEach(({ slot, id }) => {
      const b = bench.filter((x) => !usedBench.has(x) && fits(x, slot)).sort((x, y) => val(y) - val(x))[0];
      if (b && val(b) - val(id) >= min / 2) { usedBench.add(b); swaps.push({ slot, out: id, in: b, gain: val(b) - val(id) }); return; }
      const f = free.find((x) => !usedFa.has(x) && fits(x, slot));
      if (f && proj[f] - val(id) >= min) { usedFa.add(f); adds.push({ slot, out: id, in: f, gain: proj[f] - val(id) }); }
    });
    if (!adds.length && !swaps.length) return `<div class="note">Waiver helper, week ${week}: your starters look set. No free agent projects at least ${min} points better than one of them.</div>`;
    const slotName = (x) => esc(x.replace('SUPER_FLEX', 'SF').replace('IDP_FLEX', 'IDP'));
    const line = (x, verb) => `<div class="wv">${playerHtml(x.in)}<div class="wv-d"><b class="wv-g">+${fmt(x.gain)}</b>
      <span class="small">${verb} ${x.out && x.out !== '0' ? `${esc(pl(x.out).n)} (${esc(why(x.out))})` : 'an empty slot'} at ${slotName(x.slot)} · projects ${fmt(val(x.in))}</span></div></div>`;
    return `<section class="card wv-card"><h3>Waiver helper · week ${week}</h3>
      ${swaps.length ? `<p class="small"><b>Lineup fixes</b> from your bench</p>${swaps.sort((a, b) => b.gain - a.gain).map((x) => line(x, 'Start over')).join('')}` : ''}
      ${adds.length ? `<p class="small"><b>Pickups</b> from free agents</p>${adds.sort((a, b) => b.gain - a.gain).slice(0, 5).map((x) => line(x, 'Add for')).join('')}` : ''}
      <p class="small">Uses Sleeper's projections for week ${week} with this league's scoring. Injured, out or bye-week starters count as 0.</p></section>`;
  }

  // This week's projected points for every player at these positions, with this league's scoring.
  async function weekProjections(league, positions) {
    const week = curWeek(league);
    const q = [...positions].filter((p) => !/FLEX/.test(p) && p !== 'BN').map((p) => 'position[]=' + encodeURIComponent(p)).join('&');
    const rows = await api(`https://api.sleeper.app/projections/${S.sport}/${encodeURIComponent(league.season)}/${week}?season_type=regular&${q}`, 600_000).catch(() => []);
    const sum = {};
    for (const x of rows) { const t = (sum[x.player_id] ||= {}); for (const [k, v] of Object.entries(x.stats || {})) if (typeof v === 'number') t[k] = (t[k] || 0) + v; }
    const score = scorer(league);
    return { week, proj: Object.fromEntries(Object.entries(sum).map(([id, st]) => [id, score(st)])) };
  }

  /* Start/sit: the best lineup from my roster by this week's projections, next to the one I've set. */
  async function startSitTab(d) {
    const { league, my } = d;
    if (!my) return '<div class="empty">Start/sit needs your team in this league.</div>';
    if (league.status === 'complete') return '<div class="empty">This season is over.</div>';
    const pos = new Set();
    for (const sl of league.roster_positions || []) (FLEX[sl] || [sl]).forEach((p) => sl !== 'BN' && pos.add(p));
    const { week, proj } = await weekProjections(league, pos);
    if (!Object.keys(proj).length) return `<div class="empty">Sleeper has no projections for week ${week} yet.</div>`;
    const slots = (league.roster_positions || []).filter((p) => p !== 'BN');
    const starters = my.roster.starters || [];
    const reserve = new Set([...(my.roster.reserve || []), ...(my.roster.taxi || [])]);
    const pool = (my.roster.players || []).filter((id) => !reserve.has(id));
    const fits = (id, slot) => (FLEX[slot] || [slot]).some((p) => pl(id).fp.includes(p) || pl(id).p === p);
    const val = (id) => (!id || id === '0' || badInj(pl(id).i) ? 0 : proj[id] || 0);
    const note = (id) => (!id || id === '0' ? 'Empty' : badInj(pl(id).i) ? pl(id).i : !(id in proj) ? 'No game' : '');
    // Fill the strictest slots first, each with the best player left who fits.
    const order = slots.map((sl, i) => ({ sl, i, n: (FLEX[sl] || [sl]).length })).sort((a, b) => a.n - b.n);
    const best = Array(slots.length).fill(null), used = new Set();
    for (const { sl, i } of order) {
      const pick = pool.filter((id) => !used.has(id) && fits(id, sl)).sort((a, b) => val(b) - val(a))[0];
      if (pick) { used.add(pick); best[i] = pick; }
    }
    // Keep my own choice where it's as good, so only real changes show.
    for (let i = 0; i < slots.length; i++) {
      const mine = starters[i];
      if (mine && mine !== '0' && best[i] !== mine && val(mine) >= val(best[i]) && fits(mine, slots[i])) {
        const j = best.indexOf(mine);
        if (j >= 0 && fits(best[i], slots[j])) [best[i], best[j]] = [best[j], best[i]];
      }
    }
    const curTotal = starters.reduce((t, id) => t + val(id), 0), bestTotal = best.reduce((t, id) => t + val(id), 0);
    const startSet = new Set(starters);
    const changes = best.map((id, i) => ({ i, id, out: starters[i] })).filter((x) => x.id && !startSet.has(x.id));
    const slotName = (x) => esc(x.replace('SUPER_FLEX', 'SF').replace('IDP_FLEX', 'IDP'));
    const cell = (id) => (id && id !== '0' ? `${playerHtml(id)}` : '<span class="small">Empty</span>');
    const rows = slots.map((sl, i) => {
      const cur = starters[i], rec = best[i], swap = rec && rec !== cur && !startSet.has(rec);
      return `<div class="ss-row ${swap ? 'swap' : ''}"><span class="small ss-slot">${slotName(sl)}</span>
        <span class="ss-p">${cell(cur)}<span class="small">${note(cur) ? `<span class="inj">${esc(note(cur))}</span>` : `proj ${fmt(val(cur))}`}</span></span>
        ${swap ? `<span class="ss-p ss-in"><span class="small">Start instead</span>${cell(rec)}<span class="small">proj ${fmt(val(rec))} · <b class="wv-g">+${fmt(val(rec) - val(cur))}</b></span></span>` : ''}</div>`;
    }).join('');
    const bench = pool.filter((id) => !best.includes(id)).sort((a, b) => val(b) - val(a));
    return `<section class="card wv-card"><h3>Start/sit · week ${week}</h3>
        <p>${changes.length ? `Your best lineup projects <b>${fmt(bestTotal)}</b>, <b class="wv-g">+${fmt(bestTotal - curTotal)}</b> over the lineup you've set (${fmt(curTotal)}).` : `Your lineup is already your best one: <b>${fmt(curTotal)}</b> projected.`}</p>
        <p class="small">Uses Sleeper's projections with this league's scoring. Out, injured reserve and bye-week players count as 0. Make changes in the Sleeper app.</p></section>
      <div class="card ss">${rows}</div>
      ${bench.length ? `<h3 class="gs-h">Bench</h3><div class="card ss">${bench.map((id) => `<div class="ss-row"><span class="ss-p">${cell(id)}<span class="small">${note(id) ? `<span class="inj">${esc(note(id))}</span>` : `proj ${fmt(val(id))}`}</span></span></div>`).join('')}</div>` : ''}`;
  }

  async function availableTab(d) {
    const pos = new Set();
    for (const s of d.league.roster_positions || []) (FLEX[s] || [s]).forEach((p) => s !== 'BN' && pos.add(p));
    const helper = await waiverHelper(d, pos).catch(() => '');
    const owned = new Set(d.rosters.flatMap((r) => r.players || []));
    const trending = await api(`/players/${S.sport}/trending/add?lookback_hours=24&limit=200`, 600_000).catch(() => []);
    const hot = Object.fromEntries(trending.map((t) => [t.player_id, t.count]));
    const f = S.posFilter;
    const list = Object.entries(PLAYERS)
      .filter(([id, p]) => p.on && p.t && !owned.has(id) && p.fp.some((x) => pos.has(x)) && (f === 'ALL' || p.fp.includes(f)))
      .sort((a, b) => a[1].r - b[1].r)
      .slice(0, 50);
    return `${helper}<div class="filters">${['ALL', ...pos].map((p) => `<button type="button" data-pos="${esc(p)}" aria-pressed="${p === f}">${p === 'ALL' ? 'All' : esc(p)}</button>`).join('')}</div>
      <div class="scroll"><table><thead><tr><th>Player</th><th class="n">Sleeper rank</th><th class="n">Adds, last 24h</th></tr></thead><tbody>
      ${list.map(([id, p]) => `<tr><td>${playerHtml(id)}</td><td class="n">${p.r < 9_000_000 ? p.r : '—'}</td><td class="n">${hot[id] ? hot[id].toLocaleString() : ''}</td></tr>`).join('') || '<tr><td colspan="3">Nobody left at this position.</td></tr>'}
      </tbody></table></div><p class="small">Unrostered players at your league's positions, sorted by Sleeper's search rank (a rough popularity order, not a projection).</p>`;
  }

  /* Exposure across all my leagues + trending. */
  async function playersView() {
    const all = await Promise.all(S.leagues.map((l) => leagueData(l.league_id)));
    const exp = {};
    for (const d of all) {
      if (!d.my) continue;
      const starters = new Set(d.my.roster.starters || []);
      for (const id of d.my.roster.players || []) {
        (exp[id] ||= { id, leagues: [], starts: 0 }).leagues.push(d.league);
        if (starters.has(id)) exp[id].starts++;
      }
    }
    let rows = Object.values(exp).sort((a, b) => b.leagues.length - a.leagues.length || pl(a.id).r - pl(b.id).r);
    if (S.injOnly) rows = rows.filter((x) => pl(x.id).i);
    const [adds, drops] = await Promise.all([
      api(`/players/${S.sport}/trending/add?lookback_hours=24&limit=15`, 600_000).catch(() => []),
      api(`/players/${S.sport}/trending/drop?lookback_hours=24&limit=15`, 600_000).catch(() => []),
    ]);
    const mineCount = (id) => exp[id]?.leagues.length || 0;
    const freeIn = (id) => all.filter((d) => !d.rosters.some((r) => (r.players || []).includes(id))).map((d) => d.league.name);
    const trend = (list, isAdd) => `<table><thead><tr><th>Player</th><th class="n">${isAdd ? 'Adds' : 'Drops'}</th><th>${isAdd ? 'Free in your leagues' : 'On your teams'}</th></tr></thead><tbody>
      ${list.map((t) => { const free = freeIn(t.player_id); return `<tr><td>${playerHtml(t.player_id)}</td><td class="n">${t.count.toLocaleString()}</td>
        <td class="small">${isAdd ? (free.length ? `<b style="color:var(--win)">${free.length}</b>: ${free.map(esc).join(', ')}` : 'Rostered everywhere') : (mineCount(t.player_id) ? `<b style="color:var(--loss)">${mineCount(t.player_id)} team${mineCount(t.player_id) > 1 ? 's' : ''}</b>` : '')}</td></tr>`; }).join('')}
      </tbody></table>`;
    const total = all.filter((d) => d.my).length;
    return `
      <div class="band"><div><h1>Your players across ${total} team${total === 1 ? '' : 's'}</h1>
        <p class="sub">${Object.keys(exp).length} different players on your ${esc(S.season)} rosters, and who's moving on the waiver wire.</p></div></div>
      <div class="two">
        <div><h2 style="margin-bottom:10px">Trending adds, last 24 hours</h2>${trend(adds, true)}</div>
        <div><h2 style="margin-bottom:10px">Trending drops, last 24 hours</h2>${trend(drops, false)}</div>
      </div>
      <h2 style="margin:32px 0 12px">Exposure</h2>
      <div class="filters"><button type="button" data-act="inj" aria-pressed="${S.injOnly}">Injured only</button></div>
      <div class="scroll"><table><thead><tr><th>Player</th><th class="n">Teams</th><th class="n">Starting</th><th>Leagues</th></tr></thead><tbody>
      ${rows.map((x) => `<tr><td>${playerHtml(x.id)}</td><td class="n">${x.leagues.length}/${total}</td><td class="n">${x.starts}</td>
        <td><div class="facts" style="margin:0">${x.leagues.map((l) => `<a class="chip" style="text-decoration:none" href="#/league/${esc(l.league_id)}/roster">${esc(l.name)}</a>`).join('')}</div></td></tr>`).join('') || '<tr><td colspan="4">No players to show.</td></tr>'}
      </tbody></table></div>`;
  }


  /* ---------- compare two players side by side ---------- */
  const CMP = { league: '' };
  const cmpLabel = (id) => { const p = pl(id); return `${p.n} (${p.p || '?'}${p.t ? ', ' + p.t : ''})`; };
  async function compareView(a, b) {
    const ids = [a, b].filter((x) => x && PLAYERS[x]);
    const pool = Object.entries(PLAYERS).filter(([, p]) => p.on && p.t && p.r < 9_000_000).sort((x, y) => x[1].r - y[1].r).slice(0, 1500);
    const pick = (i) => `<div class="cmp-pick"><label class="small" for="cmp-${i}">Player ${i + 1}</label>
      <input id="cmp-${i}" data-cmp="${i}" list="cmp-list" placeholder="Type a name…" autocomplete="off" value="${ids[i] ? esc(cmpLabel(ids[i])) : ''}"></div>`;
    const head = `<div class="band"><div><h1>Compare players</h1><p class="sub">Two players side by side: points, recent form, projections and who has them.</p></div></div>
      <div class="cmp-picks">${pick(0)}${pick(1)}
        <div class="cmp-pick"><label class="small" for="cmp-league">Score as</label>
        <select id="cmp-league"><option value="">${S.sport === 'nba' ? 'Standard points' : 'Standard PPR'}</option>${S.leagues.map((l) => `<option value="${esc(l.league_id)}" ${l.league_id === CMP.league ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div></div>
      <datalist id="cmp-list">${pool.map(([id]) => `<option value="${esc(cmpLabel(id))}"></option>`).join('')}</datalist>`;
    if (ids.length < 2) return head + `<div class="empty">${ids.length ? 'Now pick a second player.' : 'Pick two players to compare.'} Start typing a name, or tap "Compare with…" on any player's card.</div>`;

    const ctx = CMP.league ? await leagueData(CMP.league).catch(() => null) : null;
    const [seasons, all] = await Promise.all([
      Promise.all(ids.map((id) => playerSeason(id, ctx?.league || null))),
      Promise.all(S.leagues.map((l) => leagueData(l.league_id).catch(() => null))),
    ]);
    const unit = S.sport === 'nba' ? 'week' : 'game';
    const upcoming = (x) => x.rows.filter((r) => r.kind === 'proj' || r.kind === 'tbd' || (r.kind === 'bye' && r.w >= (x.next?.w || 99))).slice(0, 3)
      .map((r) => (r.kind === 'bye' ? `Wk ${r.w} bye` : `Wk ${r.w} ${esc(r.opp || '')}`)).join('<br>') || '—';
    const owners = (id) => all.filter((d) => d?.my && (d.my.roster.players || []).includes(id)).map((d) => d.league.name);
    const freeIn = (id) => all.filter((d) => d && !d.rosters.some((r) => (r.players || []).includes(id))).map((d) => d.league.name);
    // [label, value per player, number to compare (higher wins) or null]
    const rows = [
      ['Team', (i) => esc(pl(ids[i]).t || 'Free agent'), null],
      ['Age', (i) => esc(pl(ids[i]).a || '—'), null],
      ['Injury', (i) => (pl(ids[i]).i ? `<span class="inj">${esc(pl(ids[i]).i)}</span>` : 'Healthy'), null],
      [`${esc(seasons[0].season)} points`, (i) => fmt(seasons[i].totalPts), (i) => seasons[i].totalPts],
      [`Per ${unit}`, (i) => (seasons[i].played.length ? fmt(seasons[i].avg) : '—'), (i) => seasons[i].avg],
      [`Last 3 ${unit}s`, (i) => (seasons[i].last3.length ? fmt(seasons[i].l3) : '—'), (i) => seasons[i].l3],
      [`Best ${unit}`, (i) => (seasons[i].best ? `${fmt(seasons[i].best.val)} <span class="small">wk ${seasons[i].best.w}</span>` : '—'), (i) => seasons[i].best?.val || 0],
      ['Projected next', (i) => (seasons[i].next ? `${fmt(seasons[i].next.val)} <span class="small">wk ${seasons[i].next.w}</span>` : '—'), (i) => seasons[i].next?.val || 0],
      [S.sport === 'nba' ? 'Weeks played' : 'Games played', (i) => String(seasons[i].played.length), (i) => seasons[i].played.length],
      ['Coming up', (i) => upcoming(seasons[i]), null],
      ['On your teams', (i) => { const o = owners(ids[i]); return o.length ? o.map(esc).join('<br>') : '—'; }, null],
      ['Free in', (i) => { const f = freeIn(ids[i]); return f.length ? f.map(esc).join('<br>') : 'Rostered everywhere'; }, null],
    ];
    const last5 = (x) => x.played.slice(-5);
    const spark = (x, max) => `<div class="cmp-spark">${last5(x).map((r) => `<i title="Week ${r.w}: ${fmt(r.val)}" style="height:${Math.max(4, (r.val / max) * 100)}%"></i>`).join('')}</div>`;
    const max = Math.max(1, ...seasons.flatMap((x) => last5(x).map((r) => r.val)));
    return head + `
      <div class="scroll"><table class="pcmp"><thead><tr><th></th>${ids.map((id, i) => `<th>${playerHtml(id)}${spark(seasons[i], max)}<span class="small">Last ${last5(seasons[i]).length} ${unit}s</span></th>`).join('')}</tr></thead><tbody>
      ${rows.map(([label, val, n]) => { const w = n ? (n(0) > n(1) ? 0 : n(1) > n(0) ? 1 : -1) : -1;
        return `<tr><th scope="row">${label}</th>${ids.map((_, i) => `<td class="${i === w ? 'cmp-win' : ''}">${val(i)}</td>`).join('')}</tr>`; }).join('')}
      </tbody></table></div>
      <p class="small">${ctx ? `Points use ${esc(ctx.league.name)}'s scoring.` : S.sport === 'nba' ? 'Points use standard Sleeper basketball scoring.' : 'Points use standard PPR scoring.'} The better number in each row is highlighted. Stats and projections from Sleeper.</p>`;
  }

  /* ---------- player card: weekly stats, projections and fantasy points ---------- */
  const n0 = (v) => { v = +v || 0; return Number.isInteger(v) ? String(v) : v.toFixed(1); };
  const STAT_COLS = {
    QB: [['C/Att', (s) => `${n0(s.pass_cmp)}/${n0(s.pass_att)}`], ['Pass yd', 'pass_yd'], ['Pass TD', 'pass_td'], ['INT', 'pass_int'], ['Rush yd', 'rush_yd'], ['Rush TD', 'rush_td']],
    RB: [['Att', 'rush_att'], ['Rush yd', 'rush_yd'], ['Rush TD', 'rush_td'], ['Tgt', 'rec_tgt'], ['Rec', 'rec'], ['Rec yd', 'rec_yd'], ['Rec TD', 'rec_td']],
    WR: [['Tgt', 'rec_tgt'], ['Rec', 'rec'], ['Rec yd', 'rec_yd'], ['Rec TD', 'rec_td'], ['Rush yd', 'rush_yd']],
    K: [['FG', (s) => `${n0(s.fgm)}/${n0(s.fga)}`], ['Long', 'fgm_lng'], ['XP', (s) => `${n0(s.xpm)}/${n0(s.xpa)}`]],
    DEF: [['Sacks', 'sack'], ['INT', 'int'], ['Fum rec', 'fum_rec'], ['TD', 'def_td'], ['Pts allowed', 'pts_allow'], ['Yds allowed', 'yds_allow']],
    IDP: [['Tackles', 'idp_tkl'], ['Solo', 'idp_tkl_solo'], ['TFL', 'idp_tkl_loss'], ['Sacks', 'idp_sack'], ['INT', 'idp_int'], ['PD', 'idp_pass_def'], ['FF', 'idp_ff']],
  };
  STAT_COLS.TE = STAT_COLS.WR;
  STAT_COLS.NBA = [['GP', 'gp'], ['Pts', 'pts'], ['Reb', 'reb'], ['Ast', 'ast'], ['Stl', 'stl'], ['Blk', 'blk'], ['3PM', 'tpm'], ['TO', 'to'], ['Min', (s) => n0(Math.round(s.min || 0))]];
  const colsFor = (pos) => (S.sport === 'nba' ? STAT_COLS.NBA : STAT_COLS[pos]) || (['DL', 'LB', 'DB', 'DE', 'DT', 'CB', 'S'].includes(pos) ? STAT_COLS.IDP : STAT_COLS.WR);
  const statCell = (s, c) => (typeof c[1] === 'function' ? c[1](s) : n0(s[c[1]]));

  // Basketball weeks hold several games: add them up into one week, like football's single game.
  function byWeek(data) {
    if (!data || typeof data !== 'object') return data;
    const out = {};
    for (const [w, v] of Object.entries(data)) {
      if (!Array.isArray(v)) { out[w] = v; continue; }
      const games = v.filter(Boolean);
      if (!games.length) continue;
      const stats = {};
      for (const g of games) for (const [k, x] of Object.entries(g.stats || {})) if (typeof x === 'number') stats[k] = (stats[k] || 0) + x;
      // Basketball game logs have no games-played count: a game with minutes on the floor counts.
      if (!('gp' in stats)) stats.gp = games.filter((g) => (g.stats?.min || 0) > 0 || (g.stats?.pts || 0) > 0).length;
      out[w] = { stats, opponent: games.map((g) => g.opponent).filter(Boolean).join(', '), is_away_team: undefined, games: games.length };
    }
    return out;
  }

  // Fantasy points from raw stats: each stat times the league's value for it (this matches Sleeper's own totals).
  function scorer(league) {
    const sc = league?.scoring_settings;
    if (sc) return (s) => Object.keys(s).reduce((t, k) => t + (sc[k] ? s[k] * sc[k] : 0), 0);
    return (s) => s.pts_ppr ?? s.pts_idp ?? (S.sport === 'nba' ? (s.pts || 0) + 1.2 * (s.reb || 0) + 1.5 * (s.ast || 0) + 3 * ((s.stl || 0) + (s.blk || 0)) - (s.to || 0) : 0);
  }

  const sheet = $('#sheet'), sheetBody = $('#sheet-body');
  const P = { id: null, league: null, token: 0 };

  function openPlayer(id, leagueId) {
    P.id = id;
    const m = location.hash.match(/^#\/league\/(\d+)/);
    P.league = leagueId !== undefined ? leagueId : m ? m[1] : '';
    if (!sheet.open) {
      sheet.showModal();
      try { history.pushState({ sheet: 1 }, ''); } catch {}
    }
    renderSheet();
  }
  function closeSheet() {
    if (!sheet.open) return;
    if (history.state?.sheet) history.back(); // also handles the Android back button
    else sheet.close();
  }
  window.addEventListener('popstate', () => { if (sheet.open) sheet.close(); });
  // "Compare with…" on a player card: close the card first, then open the compare page.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act=to-compare]');
    if (!a) return;
    e.preventDefault();
    const go = () => { location.hash = a.getAttribute('href'); };
    if (history.state?.sheet) { history.back(); setTimeout(go, 60); } else { sheet.close(); go(); }
  });
  sheet.addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(); });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });

  async function renderSheet() {
    const my = ++P.token, id = P.id, p = pl(id);
    sheetBody.innerHTML = `<h2 id="sheet-title">${esc(p.n)}</h2><p class="loading">Loading stats…</p>`;
    try {
      const html = await sheetHtml(id, p);
      if (my === P.token) sheetBody.innerHTML = html;
    } catch (e) {
      if (my === P.token) sheetBody.innerHTML = `<h2 id="sheet-title">${esc(p.n)}</h2><div class="empty">Couldn't load stats from Sleeper: ${esc(e.message)}</div>`;
    }
  }

  /* One player's season, week by week, scored with a league's rules (or the default). */
  async function playerSeason(id, league) {
    const season = league?.season || S.season;
    const pts = scorer(league);
    const base = 'https://api.sleeper.app';
    const q = `season_type=regular&season=${encodeURIComponent(season)}`;
    const [weeks, proj, total] = await Promise.all([
      api(`${base}/stats/${S.sport}/player/${encodeURIComponent(id)}?${q}&grouping=week`, 300_000).then(byWeek).catch(() => ({})),
      api(`${base}/projections/${S.sport}/player/${encodeURIComponent(id)}?${q}&grouping=week`, 600_000).then(byWeek).catch(() => ({})),
      api(`${base}/stats/${S.sport}/player/${encodeURIComponent(id)}?${q}`, 300_000).catch(() => null),
    ]);
    const cw = league ? curWeek(league) : curWeek(null);
    const done = (w) => season !== S.nfl.season || w < cw;
    const rows = [];
    for (let w = 1; w <= (S.sport === 'nba' ? lastWeek(league) : 18); w++) {
      const g = weeks?.[w], pr = proj?.[w];
      const st = g?.stats, ps = pr?.stats;
      const opp = g?.opponent || pr?.opponent || '';
      const away = (g || pr)?.is_away_team;
      let kind, val = null;
      if (st && st.gp) { kind = 'played'; val = pts(st); }
      else if (done(w)) { kind = !g && !pr ? 'bye' : 'out'; val = 0; }
      else if (ps) { kind = 'proj'; val = pts(ps); }
      else kind = !pr && !g ? 'bye' : 'tbd';
      rows.push({ w, kind, val, st: st || ps || {}, opp: opp ? `${away ? '@' : 'vs'} ${opp}` : '', snap: st?.tm_off_snp ? Math.round((st.off_snp / st.tm_off_snp) * 100) : st?.tm_def_snp && st.def_snp ? Math.round((st.def_snp / st.tm_def_snp) * 100) : null });
    }
    const played = rows.filter((r) => r.kind === 'played');
    const totalPts = played.reduce((a, r) => a + r.val, 0);
    const avg = played.length ? totalPts / played.length : 0;
    const last3 = played.slice(-3);
    const l3 = last3.length ? last3.reduce((a, r) => a + r.val, 0) / last3.length : 0;
    const best = played.reduce((b, r) => (!b || r.val > b.val ? r : b), null);
    const next = rows.find((r) => r.kind === 'proj');
    const rank = total?.stats?.pos_rank_ppr;
    return { season, rows, played, totalPts, avg, last3, l3, best, next, rank };
  }

  async function sheetHtml(id, p) {
    const ctx = P.league ? await leagueData(P.league) : null;
    const league = ctx?.league || null;
    const [{ season, rows, played, totalPts, avg, last3, l3, best, next, rank }, mine] = await Promise.all([
      playerSeason(id, league),
      Promise.all(S.leagues.map((l) => leagueData(l.league_id).catch(() => null))),
    ]);

    // Which of my teams have him, and who has him in this league.
    const yours = mine.filter((d) => d?.my && (d.my.roster.players || []).includes(id));
    const holder = ctx && Object.values(ctx.teams).find((t) => (t.roster.players || []).includes(id));

    const max = Math.max(1, ...rows.map((r) => r.val || 0));
    const cols = colsFor(p.p);

    const facts = [
      p.t ? esc(p.t) : 'Free agent', p.no !== '' && p.no != null ? `#${esc(p.no)}` : '', p.a ? `Age ${esc(p.a)}` : '',
      p.x !== '' && p.x != null ? (p.x === 0 ? 'Rookie' : `${esc(p.x)} yr exp`) : '', p.c ? esc(p.c) : '',
    ].filter(Boolean).join(' · ');
    const scoringPick = `<label class="small" for="sheet-league">Points scored as</label>
      <select id="sheet-league"><option value="">${S.sport === 'nba' ? 'Standard points' : 'Standard PPR'}</option>${S.leagues.map((l) => `<option value="${esc(l.league_id)}" ${l.league_id === P.league ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>`;

    return `
      <div class="sheet-head">
        <span class="pos ${esc(p.p)} big">${esc(p.p || '?')}</span>
        <div><h2 id="sheet-title">${esc(p.n)}</h2><p class="small" style="margin:4px 0 0">${facts}</p>
          ${p.i ? `<p class="inj" style="margin:6px 0 0;font-size:14px">${esc(p.i)}${p.ib ? `: ${esc(p.ib)}` : ''}</p>` : ''}</div>
      </div>
      <div class="facts">
        ${holder ? `<span class="chip ${holder.mine ? 'hot' : ''}">${holder.mine ? 'On your team' : `On ${esc(holder.name)}`}</span>` : ctx ? '<span class="chip good">Available in this league</span>' : ''}
        ${yours.length ? `<span class="chip">Yours in ${yours.length} league${yours.length > 1 ? 's' : ''}: ${yours.map((d) => esc(d.league.name)).join(', ')}</span>` : ''}
      </div>
      <div class="row" style="align-items:center;margin:14px 0">${scoringPick}<a class="btn ghost" href="#/compare/${esc(id)}" data-act="to-compare">Compare with…</a></div>
      <div class="summary sheet-sum">
        <div class="stat"><b>${fmt(totalPts)}</b><span>${esc(season)} points</span></div>
        <div class="stat"><b>${played.length ? fmt(avg) : '—'}</b><span>${S.sport === 'nba' ? `Per week (${played.length} weeks)` : `Per game (${played.length} played)`}</span></div>
        <div class="stat"><b>${last3.length ? fmt(l3) : '—'}</b><span>Last ${last3.length || 3} ${S.sport === 'nba' ? 'weeks' : 'games'}</span></div>
        <div class="stat"><b>${next ? fmt(next.val) : '—'}</b><span>${next ? `Projected, week ${next.w}` : 'No projection'}</span></div>
        ${rank && rank < 999 && S.sport === 'nfl' ? `<div class="stat"><b>${esc(p.p)}${rank}</b><span>Position rank (PPR)</span></div>` : ''}
      </div>
      <div class="wkchart" style="grid-template-columns:repeat(${rows.length},minmax(0,1fr))" role="img" aria-label="Fantasy points by week">
        ${rows.map((r) => `<div class="wk ${r.kind}" title="Week ${r.w}${r.opp ? ' ' + esc(r.opp) : ''}: ${r.kind === 'bye' ? 'bye' : r.kind === 'tbd' ? 'no projection' : fmt(r.val) + (r.kind === 'proj' ? ' projected' : '')}">
          <i style="height:${r.val ? Math.max(3, (r.val / max) * 100) : 0}%"></i><span>${r.kind === 'bye' ? 'B' : r.w}</span></div>`).join('')}
      </div>
      <p class="small">Solid bars are points scored${best ? `; best week was ${best.w} with ${fmt(best.val)}` : ''}. Outlined bars are Sleeper's projections.${S.sport === 'nba' ? '' : ' B marks the bye.'}</p>
      <div class="scroll"><table class="wktable"><thead><tr><th>Wk</th><th>Opp</th><th class="n">Pts</th>${cols.map((c) => `<th class="n">${c[0]}</th>`).join('')}${S.sport === 'nba' ? '' : '<th class="n">Snap %</th>'}</tr></thead><tbody>
        ${rows.map((r) => `<tr class="${r.kind}"><td>${r.w}</td><td>${r.kind === 'bye' ? 'Bye' : esc(r.opp)}</td>
          <td class="n"><b>${r.kind === 'played' || r.kind === 'out' ? fmt(r.val) : r.kind === 'proj' ? `<span class="small">${fmt(r.val)}p</span>` : ''}</b></td>
          ${r.kind === 'played' ? cols.map((c) => `<td class="n">${esc(statCell(r.st, c))}</td>`).join('') + (S.sport === 'nba' ? '' : `<td class="n">${r.snap != null ? r.snap + '%' : ''}</td>`)
            : `<td colspan="${cols.length + (S.sport === 'nba' ? 0 : 1)}" class="small">${r.kind === 'out' ? 'Did not play' : r.kind === 'proj' ? 'Projected' : ''}</td>`}</tr>`).join('')}
      </tbody></table></div>
      <p class="small">${league ? `Points use ${esc(league.name)}'s scoring rules.` : (S.sport === 'nba' ? 'Points use standard Sleeper basketball scoring.' : 'Points use standard PPR scoring.')} A "p" marks a projection. Stats from Sleeper.</p>`;
  }

  /* ---------- events ---------- */
  document.addEventListener('submit', async (e) => {
    if (e.target.id === 'espn-form') { e.preventDefault(); await ESPN.addLeague($('#espn-id').value, route); return; }
    if (Account.onSubmit(e, route)) return;
    if (Friends.onSubmit(e, route)) return;
    if (e.target.id === 'yahoo-form') { e.preventDefault(); Yahoo.saveWorker($('#yahoo-worker').value, route); return; }
    if (e.target.id !== 'acct-form') return;
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = 'Checking…';
    await saveAccount($('#username').value);
  });

  // Settings: colors and favorites.
  function setTheme(patch) {
    store.set('theme', patch ? { ...theme(), ...patch } : null);
    applyTheme();
    route();
  }
  function settingsClick(b) {
    if (b.dataset.themeMode) setTheme({ mode: b.dataset.themeMode });
    else if (b.dataset.themeAccent) setTheme({ accent: b.dataset.themeAccent });
    else if (b.dataset.themeHeader) setTheme({ header: b.dataset.themeHeader });
    else if (b.dataset.act === 'theme-reset') setTheme(null);
    else if (b.dataset.act === 'acct-edit') { settingsState.editing = true; route(); }
    else if (b.dataset.act === 'acct-cancel') { settingsState.editing = false; settingsState.acctErr = ''; route(); }
    else if (b.dataset.act === 'fav-add') {
      const id = $('#fav-team')?.value;
      if (!id) { $('#fav-team')?.focus(); return true; }
      Scores.addFavorite(b.dataset.sport, id).then(route);
    } else if (b.dataset.unfav) { Scores.removeFavorite(b.dataset.sport, b.dataset.unfav); route(); }
    else return false;
    return true;
  }

  document.addEventListener('change', async (e) => {
    const t = e.target;
    if (ESPN.onChange(t) || Yahoo.onChange(t)) return;
    if (t.id === 'fav-sport') { settingsState.addSport = t.value; route(); }
    if (t.dataset.cmp != null) {
      const id = Object.keys(PLAYERS).find((k) => PLAYERS[k].on && cmpLabel(k) === t.value);
      if (!id) return;
      const cur = location.hash.replace(/^#\/?/, '').split('/');
      const ids = [cur[1] || '', cur[2] || ''];
      ids[+t.dataset.cmp] = id;
      location.hash = `#/compare/${ids[0] || '_'}/${ids[1] || '_'}`;
      return;
    }
    if (t.id === 'cmp-league') { CMP.league = t.value; route(); return; }
    if (t.dataset.alertMode) { Scores.setAlertMode(t.dataset.sport, t.dataset.alertMode, t.value); return; }
    if (t.dataset.themeCustom && /^#[0-9a-f]{6}$/i.test(t.value)) setTheme({ [t.dataset.themeCustom]: t.value });
    if (t.id === 'season') { S.season = t.value; view.innerHTML = '<p class="loading">Loading…</p>'; await loadSeason(); location.hash = '#/fantasy'; route(); }
    if (t.id === 'week') { S.week[t.dataset.league] = +t.value; route(); }
    if (t.id === 'sheet-league') { P.league = t.value; renderSheet(); }
    if (t.id === 'team-pick') location.hash = `#/league/${t.dataset.league}/roster/${t.value}`;
  });

  document.addEventListener('click', (e) => {
    if (Bets.onClick(e)) return;
    const pe = e.target.closest('[data-pid]');
    if (pe) { e.preventDefault(); openPlayer(pe.dataset.pid); return; }
    // Sport tabs, day arrows and game tabs replace the history entry, so Back leaves the scores instead of replaying every flip.
    const rep = e.target.closest('a[data-replace]');
    if (rep) { e.preventDefault(); location.replace(rep.getAttribute('href')); return; }
    if (Scores.onClick(e)) { route(); return; }
    if (Account.onClick(e, route) || Friends.onClick(e, route) || ESPN.onClick(e, route) || Yahoo.onClick(e, route)) return;
    const b = e.target.closest('button');
    if (!b) return;
    if (settingsClick(b)) return;
    if (b.dataset.act === 'close-sheet') closeSheet();
    else if (b.id === 'logout') {
      store.del('user'); S.user = null; S.leagues = []; fantasyReady = null; settingsState.editing = false;
      renderHeader(); route();
    } else if (b.dataset.act === 'refresh' || b.dataset.act === 'retry') { mem.clear(); Scores.clear(); ESPN.clear(); Yahoo.clear(); route(); }
    else if (b.dataset.act === 'failed') { S.showFailed = !S.showFailed; route(); }
    else if (b.dataset.act === 'inj') { S.injOnly = !S.injOnly; route(); }
    else if (b.dataset.pos) { S.posFilter = b.dataset.pos; route(); }
    else if (b.dataset.fsport && b.dataset.fsport !== S.sport) switchFantasySport(b.dataset.fsport);
  });

  document.addEventListener('keydown', (e) => {
    const pe = e.target.closest?.('[data-pid]');
    if (pe && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openPlayer(pe.dataset.pid); }
  });

  window.addEventListener('hashchange', () => { if (sheet.open) sheet.close(); route(); });

  // Live scores: quietly refresh matchup views every minute while the tab is visible.
  setInterval(() => {
    if (document.hidden || (!S.user && !other(S.sport))) return;
    const h = location.hash;
    if (h === '#/fantasy' || h.includes('/matchups')) { ESPN.clear(); Yahoo.clear(); route(); }
  }, 60_000);

  // The Android app fires this after a permission prompt or a trip to Settings, so alert banners stay current.
  window.addEventListener('gd-native', () => { if (/^#\/(scores|game|team|settings)/.test(location.hash)) route(); });

  // Live games: refresh every 5 seconds while one on screen is live.
  setInterval(() => {
    if (document.hidden || sheet.open || !Scores.state.live) return;
    if (/^#\/(scores|game|team)/.test(location.hash)) route();
  }, 5_000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Scores.state.live && /^#\/(scores|game|team)/.test(location.hash)) route();
  });
  // Bets: while one of their games is live, the Live tab refreshes every 5 seconds and the others every 15
  // (not while a bet form is open).
  let betTick = 0;
  setInterval(() => {
    betTick++;
    if (!document.hidden && Friends.state.live && /^#\/friends/.test(location.hash) && !(betTick % 3) && !document.activeElement?.matches('input')) { route(); return; }
    if (document.hidden || !Bets.state.live || !/^#\/bets(\/(live|open|settled|stats))?$/.test(location.hash)) return;
    if (Bets.state.tab !== 'live' && betTick % 3) return;
    if (document.querySelector('#view details[open]')) return; // don't close a menu the user opened
    route();
  }, 5_000);

  /* ---------- boot ---------- */
  // Bare #/scores goes to the last sport you looked at.
  if (/^#\/scores\/?$/.test(location.hash)) location.replace(`#/scores/${Scores.lastSport()}`);
  window.addEventListener('hashchange', () => {
    if (/^#\/scores\/?$/.test(location.hash)) location.replace(`#/scores/${Scores.lastSport()}`);
  });
  Bets.init({ route });
  Friends.init();
  route();
  Account.start();
}
