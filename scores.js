/* Live scores from ESPN's public site API (no key, sends CORS headers).
 * Routes:
 *   #/scores/<sport>[/<day or week>]  one sport's scoreboard (YYYYMMDD for daily sports, week number for football)
 *   #/game/<sport>/<id>[/<tab>]       one game: summary | box | plays
 */
window.Scores = (() => {
  const BASE = 'https://site.api.espn.com/apis/site/v2/sports/';
  const SPORTS = [
    { key: 'nfl', label: 'NFL', path: 'football/nfl', kind: 'football' },
    { key: 'cfb', label: 'College football', path: 'football/college-football', kind: 'football' },
    { key: 'nba', label: 'NBA', path: 'basketball/nba', kind: 'basketball' },
    { key: 'cbb', label: 'College basketball', path: 'basketball/mens-college-basketball', kind: 'basketball' },
    { key: 'nhl', label: 'NHL', path: 'hockey/nhl', kind: 'hockey' },
    { key: 'mlb', label: 'MLB', path: 'baseball/mlb', kind: 'baseball' },
    { key: 'mls', label: 'MLS', path: 'soccer/usa.1', kind: 'soccer' },
    { key: 'epl', label: 'Premier League', path: 'soccer/eng.1', kind: 'soccer' },
  ];
  const sport = (k) => SPORTS.find((s) => s.key === k);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const logo = (url, cls = 'lg') =>
    url ? `<img class="${cls}" src="${esc(url)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : `<span class="${cls}"></span>`;
  const remember = (k, v) => { try { v === undefined ? (v = JSON.parse(localStorage.getItem('gd:' + k))) : localStorage.setItem('gd:' + k, JSON.stringify(v)); } catch {} return v; };

  // Tiny cache so tab switches don't refetch; live data is refreshed by the caller every 10 s.
  const cache = new Map();
  function get(url, ttl = 5_000) {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.t < ttl) return hit.p;
    const p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`ESPN returned ${r.status}`);
      return r.json();
    });
    cache.set(url, { t: Date.now(), p });
    p.catch(() => cache.delete(url));
    return p;
  }

  const state = { live: false, boxTeam: {} };

  /* ---------- score alerts (Android app only: window.GDNative comes from the app) ---------- */
  const native = window.GDNative || null;
  function follows() {
    try { return native ? JSON.parse(native.follows()) : []; } catch { return []; }
  }
  const isFollowed = (sp, id) => follows().some((f) => f.sport === sp.key && f.id === id);
  const BELL = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/></svg>';
  const BELL_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" d="M12 21.2a1.7 1.7 0 0 0 1.7-1.7h-3.4a1.7 1.7 0 0 0 1.7 1.7zM17.2 16.2v-5c0-2.8-1.5-5-4.2-5.6V4a1 1 0 0 0-2 0v.6c-2.7.6-4.2 2.8-4.2 5.6v5L5 18h14z"/></svg>';
  function bell(sp, t) {
    if (!native || !t.id) return '';
    const on = isFollowed(sp, t.id);
    return `<button type="button" class="bell ${on ? 'on' : ''}" data-bell="${esc(t.id)}" data-sport="${sp.key}" data-name="${esc(t.name)}" aria-pressed="${on}"
      aria-label="${on ? 'Stop score alerts for' : 'Get score alerts for'} ${esc(t.name)}" title="${on ? 'Score alerts on' : 'Get score alerts'}">${on ? BELL : BELL_OFF}<span>${on ? 'Alerts on' : 'Alerts'}</span></button>`;
  }
  // Alerts need notification permission; exact alarms make them arrive within a minute while the phone sleeps.
  function alertBanner() {
    if (!native || !follows().length) return '';
    let st = {};
    try { st = JSON.parse(native.status()); } catch {}
    if (st.notify === false) return `<div class="note bad">Score alerts can't pop up: notifications are off for Gridiron Desk. <button type="button" data-native="notify">Turn on notifications</button></div>`;
    if (st.battery === false) return `<div class="note">Android's battery saving can hold back score alerts until you open the app. Let Gridiron Desk check scores in the background. <button type="button" data-native="battery">Allow</button></div>`;
    if (st.exact === false) return `<div class="note">While your phone is asleep, Android may hold score alerts for up to 10 minutes. Allow "Alarms &amp; reminders" to get them within about a minute. <button type="button" class="ghost" data-native="alarm">Allow</button></div>`;
    return '';
  }
  /* ---------- favorite teams: [{sport, id, name, logo}], kept on this device ---------- */
  const favorites = () => remember('favs') || [];
  const isFav = (sportKey, id) => favorites().some((f) => f.sport === sportKey && f.id === id);
  function saveFav(f) {
    if (isFav(f.sport, f.id)) return;
    remember('favs', [...favorites(), f]);
    syncFavs();
  }
  // The home-screen widget's "My teams" page reads favorites from the app.
  function syncFavs() {
    try { native?.setFavorites?.(JSON.stringify(favorites().map((f) => ({ sport: f.sport, id: f.id, name: f.name })))); } catch {}
  }
  syncFavs();
  async function addFavorite(sportKey, id) {
    const t = ((await teams(sportKey).catch(() => [])) || []).find((x) => x.id === id);
    saveFav({ sport: sportKey, id, name: t?.name || id, logo: t?.logo || '' });
  }
  function removeFavorite(sportKey, id) {
    remember('favs', favorites().filter((f) => !(f.sport === sportKey && f.id === id)));
    syncFavs();
    const sp = sport(sportKey);
    if (native && sp && isFollowed(sp, id)) native.follow(sp.key, sp.path, id, '', false);
  }
  // Every team in a league, for the Settings picker. ESPN's /teams endpoint sends no CORS header, so the
  // app can't read it; the standings endpoint does, and lists every team, nested by conference and division.
  async function teams(sportKey) {
    const sp = sport(sportKey);
    if (!sp) return [];
    const d = await get(`https://site.api.espn.com/apis/v2/sports/${sp.path}/standings`, 24 * 3600e3);
    const byId = new Map();
    (function walk(n) {
      for (const e of n?.standings?.entries || []) if (e.team?.id) byId.set(e.team.id, e.team);
      for (const c of n?.children || []) walk(c);
    })(d);
    if (!byId.size) throw new Error('no teams');
    return [...byId.values()]
      .map((t) => ({ id: t.id, name: t.shortDisplayName || t.name || t.displayName, full: t.displayName || t.shortDisplayName, abbreviation: t.abbreviation || '', logo: t.logos?.[0]?.href || '' }))
      .sort((a, b) => a.full.localeCompare(b.full));
  }
  // Teams with alerts on from older versions become favorites too.
  for (const f of follows()) if (sport(f.sport)) saveFav({ sport: f.sport, id: f.id, name: f.name, logo: '' });

  /* ---------- dates ---------- */
  const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const fromYmd = (s) => new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  const shiftDay = (s, n) => { const d = fromYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
  function dayLabel(s) {
    const diff = Math.round((fromYmd(s) - fromYmd(ymd(new Date()))) / 864e5);
    if (diff === 0) return 'Today';
    if (diff === -1) return 'Yesterday';
    if (diff === 1) return 'Tomorrow';
    return fromYmd(s).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  }
  function startText(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return 'TBD';
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const diff = Math.round((fromYmd(ymd(d)) - fromYmd(ymd(new Date()))) / 864e5);
    if (diff === 0) return time;
    if (diff === 1) return `Tomorrow ${time}`;
    if (diff > 1 && diff < 7) return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
    return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
  }
  const statusText = (st, date) => (st?.type?.state === 'pre' && !/TBD|Postponed|Canceled/i.test(st.type.shortDetail || '') ? startText(date) : st?.type?.shortDetail || st?.type?.detail || '');

  /* ---------- one team in a game ---------- */
  function side(c, ha) {
    const x = (c.competitors || []).find((t) => t.homeAway === ha) || (c.competitors || [])[ha === 'home' ? 0 : 1] || {};
    const tm = x.team || {};
    const rec = Array.isArray(x.records) ? x.records : Array.isArray(x.record) ? x.record : [];
    const rank = x.curatedRank?.current || x.rank;
    return {
      id: tm.id, abbr: tm.abbreviation || '', name: tm.shortDisplayName || tm.name || tm.displayName || tm.abbreviation || 'TBD',
      full: tm.displayName || tm.shortDisplayName || 'TBD',
      logo: tm.logo || tm.logos?.[0]?.href || '', rec: rec[0]?.summary || '', score: typeof x.score === 'object' && x.score ? x.score.displayValue ?? '' : x.score ?? '',
      win: !!x.winner, rank: rank && rank <= 25 ? rank : null, lines: (x.linescores || []).map((l) => l.displayValue ?? l.value ?? ''),
      hits: x.hits, errors: x.errors, color: tm.color,
    };
  }

  // Down and distance, count and bases, or the last play.
  function situation(s, kind, teams) {
    if (!s) return { text: '', poss: null };
    const poss = s.possession || null;
    if (kind === 'football' && s.downDistanceText) {
      const who = teams.find((t) => t.id === poss);
      return { text: `${who ? who.abbr + ' ball · ' : ''}${s.downDistanceText}${s.isRedZone ? ' · Red zone' : ''}`, poss };
    }
    if (kind === 'baseball' && s.outs != null) {
      const on = [s.onFirst && '1st', s.onSecond && '2nd', s.onThird && '3rd'].filter(Boolean);
      return { text: `${s.balls ?? 0}-${s.strikes ?? 0}, ${s.outs} out${s.outs === 1 ? '' : 's'} · ${on.length ? 'On ' + on.join(', ') : 'Bases empty'}`, poss };
    }
    return { text: '', poss };
  }

  function parseEvent(e, kind) {
    const c = e.competitions?.[0] || {};
    const st = c.status || e.status || {};
    const away = side(c, 'away'), home = side(c, 'home');
    const sit = situation(c.situation, kind, [away, home]);
    return {
      id: e.id, state: st.type?.state || 'pre', status: statusText(st, e.date || c.date), date: e.date,
      away, home, sit: sit.text, poss: sit.poss,
      tv: (c.broadcasts || []).flatMap((b) => b.names || []).join(', '),
      note: c.notes?.[0]?.headline || '',
    };
  }

  /* ---------- Favorites: every favorite team's game, across sports ---------- */
  async function favList() {
    remember('sport', 'fav');
    const favs = favorites().filter((f) => sport(f.sport));
    if (!favs.length) {
      state.live = false;
      return `${tabs(null)}<div class="band"><div><h1>Favorites</h1><p class="sub">Your teams' games from every sport, in one place.</p></div></div>
        <div class="card connect"><h3>No favorite teams yet</h3><p>Pick your teams in Settings and their games show up here: live scores first, then what's next.</p>
        <a class="btn" href="#/settings">Open Settings</a></div>`;
    }
    const sports = [...new Set(favs.map((f) => f.sport))].map(sport);
    // Today's scoreboards for live scores, and each team's schedule for its next and last game.
    const boards = Object.fromEntries(await Promise.all(sports.map(async (sp) =>
      [sp.key, ((await get(`${BASE}${sp.path}/scoreboard`).catch(() => ({}))).events || []).map((e) => parseEvent(e, sp.kind))])));
    const seen = new Set(), now = [], next = [], last = [];
    const add = (bucket, sp, g, team) => { const k = sp.key + g.id; if (seen.has(k)) return; seen.add(k); bucket.push({ sp, g, team }); };
    await Promise.all(favs.map(async (f) => {
      const sp = sport(f.sport);
      const today = boards[sp.key].find((g) => g.away.id === f.id || g.home.id === f.id);
      if (today) return add(now, sp, today, f);
      const sched = await get(`${BASE}${sp.path}/teams/${encodeURIComponent(f.id)}/schedule`, 600_000).catch(() => null);
      const games = (sched?.events || []).map((e) => parseEvent(e, sp.kind));
      const upcoming = games.filter((g) => g.state === 'pre' && g.date && new Date(g.date) > Date.now() - 6 * 3600e3)
        .sort((a, b) => new Date(a.date) - new Date(b.date))[0];
      const prev = games.filter((g) => g.state === 'post').sort((a, b) => new Date(b.date) - new Date(a.date))[0];
      if (upcoming) add(next, sp, upcoming, f);
      if (prev) add(last, sp, prev, f);
    }));
    const order = { in: 0, pre: 1, post: 2 };
    const byDate = (a, b) => new Date(a.g.date) - new Date(b.g.date);
    now.sort((a, b) => order[a.g.state] - order[b.g.state] || byDate(a, b));
    next.sort(byDate);
    last.sort((a, b) => -byDate(a, b));
    state.live = now.some((x) => x.g.state === 'in');
    const groups = [
      ['Live', now.filter((x) => x.g.state === 'in')],
      ['Coming up', [...now.filter((x) => x.g.state === 'pre'), ...next].sort(byDate)],
      ['Final', [...now.filter((x) => x.g.state === 'post'), ...last].sort((a, b) => -byDate(a, b))],
    ].filter(([, xs]) => xs.length);
    const body = groups.length
      ? groups.map(([title, xs]) => `<h2 class="sg-h">${title} <span class="small">${xs.length}</span></h2><div class="sg-grid">${xs.map((x) => card(x.sp, x.g, true)).join('')}</div>`).join('')
      : '<div class="empty">No games found for your teams right now.</div>';
    return `${tabs(null)}
      <div class="band"><div><h1>Favorites</h1><p class="sub">${favs.length} team${favs.length === 1 ? '' : 's'}${state.live ? ' · live scores refresh every 5 seconds' : ''}</p></div>
        <div class="tools"><a class="btn ghost" href="#/settings">Edit teams</a></div></div>
      ${alertBanner()}
      ${body}
      <p class="small">Swipe left or right to change sports. Scores from ESPN.</p>`;
  }

  /* ---------- standings ---------- */
  // Columns per sport: [heading, stat name (the first, overall value is used), sort key].
  const COLS = {
    nfl: [['W', 'wins'], ['L', 'losses'], ['T', 'ties'], ['PCT', 'winPercent'], ['PF', 'pointsFor'], ['PA', 'pointsAgainst'], ['DIFF', 'pointDifferential'], ['STRK', 'streak']],
    cfb: [['Overall', 'overall'], ['PF', 'pointsFor'], ['PA', 'pointsAgainst'], ['STRK', 'streak']],
    nba: [['W', 'wins'], ['L', 'losses'], ['PCT', 'winPercent'], ['GB', 'gamesBehind'], ['L10', 'Last Ten Games'], ['STRK', 'streak']],
    cbb: [['Overall', 'overall'], ['PPG', 'avgPointsFor'], ['OPP', 'avgPointsAgainst'], ['STRK', 'streak']],
    nhl: [['GP', 'gamesPlayed'], ['W', 'wins'], ['L', 'losses'], ['OTL', 'otLosses'], ['PTS', 'points'], ['DIFF', 'pointDifferential'], ['STRK', 'streak']],
    mlb: [['W', 'wins'], ['L', 'losses'], ['PCT', 'winPercent'], ['GB', 'gamesBehind'], ['DIFF', 'pointDifferential'], ['STRK', 'streak']],
    soccer: [['GP', 'gamesPlayed'], ['W', 'wins'], ['D', 'ties'], ['L', 'losses'], ['GD', 'pointDifferential'], ['P', 'points']],
  };
  async function standings(sp) {
    const d = await get(`https://site.api.espn.com/apis/v2/sports/${sp.path}/standings`, 600_000);
    const groups = [];
    (function walk(n) {
      if (n?.standings?.entries?.length) groups.push({ name: n.name || n.abbreviation || '', entries: n.standings.entries });
      for (const c of n?.children || []) walk(c);
    })(d);
    const cols = COLS[sp.kind === 'soccer' ? 'soccer' : sp.key] || COLS.nfl;
    const stat = (e, name) => { const x = (e.stats || []).find((s) => s.name === name || s.type === name); return x ? x.displayValue ?? x.value ?? '' : ''; };
    const num = (e, name) => +((e.stats || []).find((s) => s.name === name)?.value ?? NaN);
    const showTies = cols.some(([h]) => h === 'T') && groups.some((g) => g.entries.some((e) => num(e, 'ties') > 0));
    const use = cols.filter(([h]) => h !== 'T' || showTies);
    const order = (es) => {
      const seeds = es.map((e) => num(e, 'playoffSeed'));
      if (sp.kind === 'soccer') return [...es].sort((a, b) => (num(a, 'rank') || 99) - (num(b, 'rank') || 99) || num(b, 'points') - num(a, 'points'));
      if (sp.key === 'nhl') return [...es].sort((a, b) => num(b, 'points') - num(a, 'points'));
      if (seeds.every((x) => x > 0)) return [...es].sort((a, b) => num(a, 'playoffSeed') - num(b, 'playoffSeed'));
      return es;
    };
    const body = groups.length ? groups.map((g) => `<h2 class="sg-h">${esc(g.name)}</h2>
      <div class="scroll"><table class="stand"><thead><tr><th>#</th><th>Team</th>${use.map(([h]) => `<th class="n">${h}</th>`).join('')}</tr></thead><tbody>
      ${order(g.entries).map((e, i) => { const t = e.team || {}; const fav = isFav(sp.key, t.id);
        return `<tr class="${fav ? 'fav-row' : ''}"><td class="small">${i + 1}</td><td><a class="st-team tlink" href="#/team/${sp.key}/${esc(t.id)}">${logo(t.logos?.[0]?.href)}${esc(t.shortDisplayName || t.displayName || '')}${fav ? ' <span class="fbell">★</span>' : ''}${stat(e, 'clincher') ? ` <span class="small">${esc(stat(e, 'clincher'))}</span>` : ''}</a></td>
          ${use.map(([, n]) => `<td class="n">${esc(stat(e, n))}</td>`).join('')}</tr>`; }).join('')}
      </tbody></table></div>`).join('') : `<div class="empty">ESPN has no ${esc(sp.label)} standings right now.</div>`;
    state.live = false;
    return `${tabs(sp)}
      <div class="band"><div><h1>${esc(sp.label)} standings</h1><p class="sub">${esc(d.seasons?.[0]?.displayName || d.season?.displayName || '')}${groups.some((g) => g.entries.some((e) => isFav(sp.key, e.team?.id))) ? ' · your teams are highlighted' : ''}</p></div>
        <div class="tools">${viewSwitch(sp, true)}</div></div>
      ${body}
      <p class="small">Standings from ESPN.</p>`;
  }
  const viewSwitch = (sp, st) => `<div class="seg"><a class="btn-seg ${st ? '' : 'on'}" href="#/scores/${sp.key}" data-replace>Scores</a><a class="btn-seg ${st ? 'on' : ''}" href="#/scores/${sp.key}/standings" data-replace>Standings</a></div>`;

  /* ---------- the scoreboard ---------- */
  async function list(key, when) {
    if (key === 'fav' || (!key && remember('sport') === 'fav')) return favList();
    const sp = sport(key) || sport(remember('sport')) || SPORTS[0];
    remember('sport', sp.key);
    if (when === 'standings') return standings(sp);
    const football = sp.kind === 'football';
    let q = '';
    if (when && football && /^\d{1,2}$/.test(when)) q = `?week=${when}`;
    else if (when && !football && /^\d{8}$/.test(when)) q = `?dates=${when}`;
    const d = await get(`${BASE}${sp.path}/scoreboard${q}`);
    const games = (d.events || []).map((e) => parseEvent(e, sp.kind));
    state.live = games.some((g) => g.state === 'in');

    let strip;
    if (football) {
      const wk = d.week?.number || +when || 1;
      const st = d.leagues?.[0]?.season?.type?.type;
      const wq = (n) => `#/scores/${sp.key}/${n}`;
      strip = `<div class="daystrip">${wk > 1 && st !== 3 ? `<a href="${wq(wk - 1)}" data-replace aria-label="Previous week">‹</a>` : '<span></span>'}
        <b>${st === 3 ? 'Postseason' : st === 1 ? `Preseason week ${wk}` : `Week ${wk}`}</b>
        ${st !== 3 ? `<a href="${wq(wk + 1)}" data-replace aria-label="Next week">›</a>` : '<span></span>'}</div>`;
    } else {
      const day = /^\d{8}$/.test(when || '') ? when : (d.day?.date || '').replace(/-/g, '') || ymd(new Date());
      strip = `<div class="daystrip"><a href="#/scores/${sp.key}/${shiftDay(day, -1)}" data-replace aria-label="Previous day">‹</a>
        <b>${esc(dayLabel(day))}</b><a href="#/scores/${sp.key}/${shiftDay(day, 1)}" data-replace aria-label="Next day">›</a></div>`;
    }

    // Games with a favorite team go first, under "Your teams".
    const fav = (g) => isFav(sp.key, g.away.id) || isFav(sp.key, g.home.id);
    const order = { in: 0, pre: 1, post: 2 };
    const groups = [
      ['Your teams', games.filter(fav).sort((a, b) => order[a.state] - order[b.state])],
      ...[['Live', 'in'], ['Upcoming', 'pre'], ['Final', 'post']].map(([title, s]) => [title, games.filter((g) => g.state === s && !fav(g))]),
    ].filter(([, gs]) => gs.length);
    const body = groups.length
      ? groups.map(([title, gs]) => `<h2 class="sg-h">${title} <span class="small">${gs.length}</span></h2><div class="sg-grid">${gs.map((g) => card(sp, g)).join('')}</div>`).join('')
      : `<div class="empty">No ${esc(sp.label)} games ${football ? 'this week' : 'on this day'}.</div>`;

    return `${tabs(sp)}
      <div class="band"><div><h1>${esc(sp.label)}</h1><p class="sub">${games.length} game${games.length === 1 ? '' : 's'}${state.live ? ' · live scores refresh every 5 seconds' : ''}</p></div>
        <div class="tools">${viewSwitch(sp, false)}${strip}</div></div>
      ${alertBanner()}
      ${body}
      <p class="small">Swipe left or right to change sports. Scores from ESPN.</p>`;
  }

  const tabs = (sp) =>
    `<nav class="sport-tabs" aria-label="Sports"><a href="#/scores/fav" data-replace class="${sp ? '' : 'on'}" ${sp ? '' : 'aria-current="page"'}>★ Favorites</a>${SPORTS.map((s) => `<a href="#/scores/${s.key}" data-replace class="${s === sp ? 'on' : ''}" ${s === sp ? 'aria-current="page"' : ''}>${esc(s.label)}</a>`).join('')}</nav>`;

  function card(sp, g, showSport = false) {
    const done = g.state === 'post';
    const row = (t, o) => `<div class="sg-t ${done && (o.win && !t.win) ? 'lose' : ''}">
      ${logo(t.logo)}<span class="sg-n">${t.rank ? `<span class="rk">${t.rank}</span>` : ''}${esc(t.name)}${isFav(sp.key, t.id) ? ` <span class="fbell" title="${native && isFollowed(sp, t.id) ? 'Favorite, score alerts on' : 'Favorite'}">${native && isFollowed(sp, t.id) ? BELL : '★'}</span>` : ''}${g.poss && g.poss === t.id ? ' <span class="poss" title="Has the ball">●</span>' : ''}</span>
      <span class="small sg-r">${esc(t.rec)}</span><b class="sg-s">${g.state === 'pre' ? '' : esc(t.score)}</b></div>`;
    return `<a class="sg ${g.state === 'in' ? 'live' : ''}" href="#/game/${sp.key}/${esc(g.id)}">
      <div class="sg-top"><span class="sg-st">${g.state === 'in' ? '<i class="dot"></i>' : ''}${esc(g.status)}</span><span class="small">${showSport ? esc(sp.label) + (g.tv && g.state !== 'post' ? ' · 📺 ' + esc(g.tv) : '') : g.tv && g.state !== 'post' ? '📺 ' + esc(g.tv) : ''}</span></div>
      ${row(g.away, g.home)}${row(g.home, g.away)}
      ${g.sit ? `<div class="sg-sit">${esc(g.sit)}</div>` : g.note ? `<div class="sg-sit small">${esc(g.note)}</div>` : ''}</a>`;
  }

  /* ---------- one game ---------- */
  async function game(key, id, tab) {
    const sp = sport(key) || SPORTS[0];
    const d = await get(`${BASE}${sp.path}/summary?event=${encodeURIComponent(id)}`, 5_000);
    const c = d.header?.competitions?.[0];
    if (!c) throw new Error('ESPN has no details for this game');
    const st = c.status || {};
    const s = st.type?.state || 'pre';
    state.live = s === 'in';
    const away = side(c, 'away'), home = side(c, 'home');
    const sit = situation(d.situation, sp.kind, [away, home]);
    const lastPlay = d.situation?.lastPlay?.text || (s === 'in' ? [...(d.plays || [])].reverse().find((p) => p.text)?.text : '');

    const hasBox = (d.boxscore?.players || []).length || (sp.kind === 'soccer' && (d.rosters || []).some((r) => (r.roster || []).length));
    const hasPlays = (d.drives?.previous || d.drives?.current) || (d.plays || []).length || (d.keyEvents || []).length || (d.commentary || []).length;
    const TABS = [['summary', 'Summary'], hasBox && ['box', 'Box score'], hasPlays && ['plays', sp.kind === 'football' ? 'Drives' : 'Plays']].filter(Boolean);
    if (!TABS.some(([k]) => k === tab)) tab = 'summary';

    const tvList = [...new Set((c.broadcasts || []).map((b) => b.media?.shortName || b.media?.name).filter(Boolean))];
    const tvNow = tvList.length ? `<div class="gh-tv">📺 ${esc(tvList.join(', '))}</div>` : '';
    const big = (t, other) => `<div class="gh-t ${s === 'post' && other.win && !t.win ? 'lose' : ''}">
      <a class="tlink" href="#/team/${sp.key}/${esc(t.id)}">${logo(t.logo, 'lg big')}</a><div class="gh-n">${t.rank ? `<span class="rk">${t.rank}</span> ` : ''}<a class="tlink" href="#/team/${sp.key}/${esc(t.id)}">${esc(t.name)}</a>${sit.poss && sit.poss === t.id ? ' <span class="poss" title="Has the ball">●</span>' : ''}</div>
      <div class="small">${esc(t.rec)}</div>${bell(sp, t)}</div>`;
    const score = s === 'pre'
      ? `<div class="gh-mid"><div class="gh-st">${esc(statusText(st, c.date))}</div>${tvNow}</div>`
      : `<div class="gh-mid"><div class="gh-sc"><span class="${s === 'post' && home.win ? 'lose' : ''}">${esc(away.score)}</span><span class="dash">–</span><span class="${s === 'post' && away.win ? 'lose' : ''}">${esc(home.score)}</span></div>
          <div class="gh-st ${s === 'in' ? 'live' : ''}">${s === 'in' ? '<i class="dot"></i>' : ''}${esc(st.type?.shortDetail || st.type?.detail || '')}</div>${s === 'in' ? tvNow : ''}</div>`;

    let body = '';
    if (tab === 'box') body = sp.kind === 'soccer' && !(d.boxscore?.players || []).length ? lineups(d, away, home, id) : boxScore(d, away, home, id, sp);
    else if (tab === 'plays') body = plays(d, sp, away, home);
    else body = summary(d, sp, s, away, home) + (await history(sp, d, away, home, id).catch(() => ''));

    return `<p class="crumbs"><a href="#/scores/${sp.key}">‹ ${esc(sp.label)} scores</a></p>
      ${alertBanner()}
      <section class="gh">
        ${big(away, home)}${score}${big(home, away)}
      </section>
      ${sit.text || lastPlay ? `<div class="gh-sit">${sit.text ? `<b>${esc(sit.text)}</b>` : ''}${lastPlay ? `<span>${sit.text ? 'Last play: ' : ''}${esc(lastPlay)}</span>` : ''}</div>` : ''}
      ${window.Bets ? Bets.forGame(sp.key, id) : ''}
      ${winProb(d, s, away, home)}
      ${lineScore(sp, c, away, home)}
      ${TABS.length > 1 ? `<nav class="tabs">${TABS.map(([k, v]) => `<a href="#/game/${sp.key}/${esc(id)}/${k}" data-replace class="${k === tab ? 'on' : ''}">${v}</a>`).join('')}</nav>` : ''}
      ${body}
      ${window.Bets ? Bets.gameSection(sp.key, id, d) : ''}
      <p class="small">${state.live ? 'Updates every 5 seconds. ' : ''}Stats from ESPN.</p>`;
  }

  function winProb(d, s, away, home) {
    let p = null;
    if (s === 'in' && d.winprobability?.length) p = d.winprobability[d.winprobability.length - 1].homeWinPercentage;
    else if (s === 'pre' && d.predictor?.homeTeam?.gameProjection) p = +d.predictor.homeTeam.gameProjection / 100;
    if (p == null || isNaN(p)) return '';
    const h = Math.round(p * 1000) / 10, a = Math.round((100 - h) * 10) / 10;
    return `<div class="wp"><div class="wp-l"><span>${esc(away.abbr)} ${a}%</span><span class="small">${s === 'pre' ? 'ESPN pregame projection' : 'Win probability'}</span><span>${h}% ${esc(home.abbr)}</span></div>
      <div class="wp-bar"><i style="width:${a}%"></i></div></div>`;
  }

  function lineScore(sp, c, away, home) {
    const n = Math.max(away.lines.length, home.lines.length);
    if (!n) return '';
    const reg = { football: 4, basketball: sp.key === 'cbb' ? 2 : 4, hockey: 3, baseball: 9, soccer: 2 }[sp.kind] || n;
    const extra = { hockey: ['OT', 'SO'], soccer: ['ET', 'ET', 'PK'] }[sp.kind] || [];
    const head = Array.from({ length: n }, (_, i) =>
      i < reg || sp.kind === 'baseball' ? i + 1 : extra[i - reg] || (i === reg ? 'OT' : `${i - reg + 1}OT`));
    const rhe = sp.kind === 'baseball' && away.hits != null;
    const row = (t) => `<tr><td><b>${esc(t.abbr)}</b></td>${head.map((_, i) => `<td class="n">${esc(t.lines[i] ?? '')}</td>`).join('')}<td class="n"><b>${esc(t.score)}</b></td>${rhe ? `<td class="n">${esc(t.hits)}</td><td class="n">${esc(t.errors)}</td>` : ''}</tr>`;
    return `<div class="scroll ls"><table><thead><tr><th></th>${head.map((h) => `<th class="n">${h}</th>`).join('')}<th class="n">${sp.kind === 'baseball' ? 'R' : 'T'}</th>${rhe ? '<th class="n">H</th><th class="n">E</th>' : ''}</tr></thead>
      <tbody>${row(away)}${row(home)}</tbody></table></div>`;
  }

  function summary(d, sp, s, away, home) {
    const parts = [];
    const sc = scoring(d, sp, away, home);
    if (sc) parts.push(sc);
    const ld = leaders(d, s, away, home, sp);
    if (ld) parts.push(ld);
    const ts = teamStats(d, s, away, home);
    if (ts) parts.push(ts);
    parts.push(info(d, s));
    return parts.join('') || '<div class="empty">No details yet. Check back closer to game time.</div>';
  }

  /* ---------- head to head and recent form ---------- */
  // A team's schedule for a season (regular season, or 3 = postseason); null season means the current one.
  const schedule = (sp, teamId, season, type) =>
    get(`${BASE}${sp.path}/teams/${encodeURIComponent(teamId)}/schedule${season ? `?season=${season}${type ? `&seasontype=${type}` : ''}` : ''}`, season ? 6 * 3600e3 : 300_000);

  async function history(sp, d, away, home, gameId) {
    if (!away.id || !home.id) return '';
    const cur = await schedule(sp, away.id).catch(() => null);
    const y = cur?.season?.year || cur?.requestedSeason?.year;
    // Football teams meet rarely, so look further back there.
    const back = sp.kind === 'football' ? 5 : 2;
    const asks = y ? [schedule(sp, away.id, y, 3)] : [];
    for (let i = 1; y && i <= back; i++) asks.push(schedule(sp, away.id, y - i), schedule(sp, away.id, y - i, 3));
    const more = await Promise.all(asks.map((p) => p.catch(() => null)));
    const seen = new Set([String(gameId)]);
    const meetings = [cur, ...more].flatMap((x) => x?.events || [])
      .filter((e) => { if (seen.has(e.id)) return false; seen.add(e.id); const c = e.competitions?.[0]; return (c?.status?.type?.state === 'post') && (c.competitors || []).some((t) => t.team?.id === home.id); })
      .map((e) => parseEvent(e, sp.kind)).sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 6);
    let h2h = '';
    if (meetings.length) {
      const wins = (t) => meetings.filter((g) => (g.away.id === t.id ? g.away : g.home).win).length;
      const wa = wins(away), wh = wins(home);
      const lead = wa === wh ? `Series tied ${wa}-${wh}` : `${esc(wa > wh ? away.name : home.name)} lead ${Math.max(wa, wh)}-${Math.min(wa, wh)}`;
      h2h = `<h2 class="gs-h">Head to head</h2><p class="small">${meetings.length === 1 ? (wa === wh ? 'Their last meeting was a draw.' : `${esc((wa > wh ? away : home).name)} won their last meeting.`) : `${lead} in their last ${meetings.length} meetings.`}</p>
        <div class="h2h">${meetings.map((g) => { const w = g.away.win ? g.away : g.home.win ? g.home : null;
          return `<a class="h2h-row" href="#/game/${sp.key}/${esc(g.id)}"><span class="small">${esc(new Date(g.date).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }))}</span>
            <span>${logo(g.away.logo, 'lg sm')} <b class="${w === g.away ? '' : 'mute'}">${esc(g.away.abbr)} ${esc(g.away.score)}</b> <span class="small">@</span> <b class="${w === g.home ? '' : 'mute'}">${esc(g.home.abbr)} ${esc(g.home.score)}</b> ${logo(g.home.logo, 'lg sm')}</span></a>`; }).join('')}</div>`;
    }
    // Each team's last five results, from the game summary.
    const forms = (d.lastFiveGames || []).map((x) => {
      const t = teamOf(x.team?.id, away, home);
      if (!t || !(x.events || []).length) return '';
      return `<div class="form-row">${logo(t.logo, 'lg sm')}<b>${esc(t.abbr)}</b>${x.events.map((e) => `<a class="form ${e.gameResult === 'W' ? 'w' : e.gameResult === 'L' ? 'l' : ''}" href="#/game/${sp.key}/${esc(e.id)}" title="${esc(e.atVs)} ${esc(e.opponent?.abbreviation || '')} ${esc(e.score || '')}">${esc(e.gameResult || '–')}</a>`).join('')}</div>`;
    }).join('');
    return h2h + (forms ? `<h2 class="gs-h">Last five games</h2><div class="forms">${forms}</div>` : '');
  }

  /* ---------- team page: schedule and roster ---------- */
  async function team(key, id, tab = 'schedule') {
    const sp = sport(key) || SPORTS[0];
    const cur = await schedule(sp, id);
    const T = cur.team || {};
    let events = cur.events || [];
    const y = cur.season?.year;
    if (y) { const post = await schedule(sp, id, y, 3).catch(() => null); if (post?.events?.length) events = events.concat(post.events); }
    const games = events.map((e) => parseEvent(e, sp.kind)).sort((a, b) => new Date(a.date) - new Date(b.date));
    state.live = games.some((g) => g.state === 'in');
    const fav = isFav(sp.key, T.id || id);
    const tabsHtml = `<nav class="tabs">${[['schedule', 'Schedule'], ['roster', 'Roster']].map(([k, v]) => `<a href="#/team/${sp.key}/${esc(id)}/${k}" data-replace class="${k === tab ? 'on' : ''}">${v}</a>`).join('')}</nav>`;
    let body;
    if (tab === 'roster') body = await roster(sp, id);
    else {
      const row = (g) => {
        const me = g.away.id === String(id) ? g.away : g.home, opp = me === g.away ? g.home : g.away;
        const res = g.state === 'post' ? `<b class="${me.win ? 'wl-w' : opp.win ? 'wl-l' : ''}">${me.win ? 'W' : opp.win ? 'L' : sp.kind === 'soccer' ? 'D' : 'T'}</b> ${esc(me.score)}-${esc(opp.score)}`
          : g.state === 'in' ? `<span class="live-t"><i class="dot"></i>${esc(me.score)}-${esc(opp.score)} · ${esc(g.status)}</span>`
          : /TBD|Postponed|Canceled/i.test(g.status) || !g.date ? esc(g.status) : esc(new Date(g.date).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
        return `<a class="sch-row ${g.state === 'in' ? 'live' : ''}" href="#/game/${sp.key}/${esc(g.id)}"><span class="small sch-d">${esc(new Date(g.date).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}</span>
          <span class="sch-o"><span class="small">${me === g.away ? '@' : 'vs'}</span> ${logo(opp.logo, 'lg sm')} ${esc(opp.name)}</span><span class="sch-r">${res}</span></a>`;
      };
      const past = games.filter((g) => g.state === 'post'), next = games.filter((g) => g.state !== 'post');
      body = (next.length ? `<h2 class="gs-h">Coming up</h2><div class="sch">${next.map(row).join('')}</div>` : '')
        + (past.length ? `<h2 class="gs-h">Results</h2><div class="sch">${past.reverse().map(row).join('')}</div>` : '')
        || '<div class="empty">No games on the schedule.</div>';
    }
    return `<p class="crumbs"><a href="#/scores/${sp.key}">‹ ${esc(sp.label)} scores</a> · <a href="#/scores/${sp.key}/standings">Standings</a></p>
      <div class="band team-band">${logo(T.logo, 'lg big')}<div><h1>${esc(T.displayName || 'Team')}</h1>
        <p class="sub">${[T.recordSummary, T.standingSummary, cur.season?.displayName].filter(Boolean).map(esc).join(' · ')}</p></div>
        <div class="tools">${bell(sp, { id: T.id || String(id), name: T.name || T.displayName })}<button type="button" class="ghost" data-fav-toggle="${esc(T.id || id)}" data-sport="${sp.key}" data-name="${esc(T.name || T.displayName || '')}" data-logo="${esc(T.logo || '')}">${fav ? '★ Favorite' : '☆ Add to favorites'}</button></div></div>
      ${tabsHtml}${body}
      <p class="small">${state.live ? 'Updates every 5 seconds. ' : ''}From ESPN.</p>`;
  }

  async function roster(sp, id) {
    const d = await get(`${BASE}${sp.path}/teams/${encodeURIComponent(id)}/roster`, 3600e3);
    const at = d.athletes || [];
    const LABEL = { offense: 'Offense', defense: 'Defense', specialTeam: 'Special teams', injuredReserveOrOut: 'Injured reserve / out', suspended: 'Suspended', practiceSquad: 'Practice squad' };
    const groups = at.length && at[0].items ? at.filter((g) => (g.items || []).length).map((g) => [LABEL[g.position] || g.position, g.items]) : [['Roster', at]];
    if (!groups.some(([, xs]) => xs.length)) return '<div class="empty">ESPN has no roster for this team.</div>';
    return groups.map(([title, xs]) => `<h2 class="gs-h">${esc(title)} <span class="small">${xs.length}</span></h2>
      <div class="scroll"><table><thead><tr><th>Player</th><th>Pos</th><th class="n">#</th><th class="n">Age</th><th>Status</th></tr></thead><tbody>
      ${xs.map((a) => { const inj = (a.injuries || [])[0]; return `<tr><td><span class="ld">${a.headshot?.href ? logo(a.headshot.href, 'hs sm') : ''}<b>${athLink(sp, a, esc(a.displayName || a.fullName))}</b></span></td>
        <td>${esc(a.position?.abbreviation || '')}</td><td class="n">${esc(a.jersey || '')}</td><td class="n">${esc(a.age || '')}</td>
        <td class="small">${inj ? `<span class="inj">${esc(inj.status || inj.type?.description || 'Injured')}</span>` : ''}</td></tr>`; }).join('')}
      </tbody></table></div>`).join('');
  }

  /* ---------- player page: bio, season, next game, game log ---------- */
  const ATH = 'https://site.api.espn.com/apis/common/v3/sports/';
  const athLink = (sp, a, text) => (a?.id ? `<a class="tlink" href="#/athlete/${sp.key}/${esc(a.id)}">${text}</a>` : text);
  async function athlete(key, id) {
    const sp = sport(key) || SPORTS[0];
    const [info, over, log] = await Promise.all([
      get(`${ATH}${sp.path}/athletes/${encodeURIComponent(id)}`, 600e3),
      get(`${ATH}${sp.path}/athletes/${encodeURIComponent(id)}/overview`, 120e3).catch(() => ({})),
      get(`${ATH}${sp.path}/athletes/${encodeURIComponent(id)}/gamelog`, 120e3).catch(() => ({})),
    ]);
    const a = info.athlete || {};
    if (!a.id) throw new Error('ESPN has no page for this player');
    const T = a.team || {};
    const inj = (a.injuries || [])[0];
    const sub = [a.position?.displayName || a.position?.abbreviation, a.displayJersey || (a.jersey ? '#' + a.jersey : ''), T.displayName, a.age && `Age ${a.age}`, a.displayHeight, a.displayWeight, a.displayExperience].filter(Boolean);
    const news = over.rotowire?.headline ? `<div class="note">${esc(over.rotowire.headline)}</div>` : '';
    // Season stats from the overview: one row per split (season, career, projected).
    const st = over.statistics;
    const season = st?.labels && (st.splits || []).length ? `<h2 class="gs-h">${esc(st.displayName || 'Season')}</h2><div class="scroll"><table class="box"><thead><tr><th></th>${st.labels.map((l) => `<th class="n">${esc(l)}</th>`).join('')}</tr></thead><tbody>
      ${st.splits.map((x) => `<tr><td class="pn">${esc(x.displayName)}</td>${(x.stats || []).map((v) => `<td class="n">${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '';
    // Next game
    const ng = over.nextGame?.league?.events?.[0];
    let next = '';
    if (ng) {
      const opp = (ng.competitors || []).find((c) => c.id !== T.id) || {};
      const me = (ng.competitors || []).find((c) => c.id === T.id) || {};
      next = `<h2 class="gs-h">Next game</h2><div class="sch"><a class="sch-row" href="#/game/${sp.key}/${esc(ng.id)}"><span class="small sch-d">${esc(startText(ng.date))}</span>
        <span class="sch-o"><span class="small">${me.homeAway === 'away' ? '@' : 'vs'}</span> ${logo(opp.logo, 'lg sm')} ${esc(opp.displayName || opp.name || '')}</span><span class="sch-r small">${esc((ng.broadcasts || []).map((b) => b.media?.shortName || b.name || b).filter((x) => typeof x === 'string').join(', '))}</span></a></div>`;
    }
    // Game log: the latest season type with games, newest first.
    let games = '';
    const stype = (log.seasonTypes || []).find((t) => (t.categories || []).some((c) => (c.events || []).length));
    if (stype && log.labels) {
      const rows = new Map();
      for (const c of stype.categories || []) for (const e of c.events || []) if (!rows.has(e.eventId)) rows.set(e.eventId, e.stats || []);
      const evs = [...rows.entries()].map(([eid, stats]) => ({ ev: log.events?.[eid] || {}, eid, stats })).sort((x, y) => new Date(y.ev.gameDate) - new Date(x.ev.gameDate)).slice(0, 10);
      games = `<h2 class="gs-h">Game log <span class="small">${esc(stype.displayName || '')}</span></h2><div class="scroll"><table class="box"><thead><tr><th>Game</th>${log.labels.map((l) => `<th class="n">${esc(l)}</th>`).join('')}</tr></thead><tbody>
        ${evs.map(({ ev, eid, stats }) => `<tr><td class="pn"><a class="tlink" href="#/game/${sp.key}/${esc(eid)}">${esc(ev.gameDate ? new Date(ev.gameDate).toLocaleDateString([], { month: 'numeric', day: 'numeric' }) : '')} ${esc(ev.atVs || '')} ${esc(ev.opponent?.abbreviation || '')}</a> <span class="small ${ev.gameResult === 'W' ? 'wl-w' : ev.gameResult === 'L' ? 'wl-l' : ''}">${esc(ev.gameResult || '')} ${esc(ev.score || '')}</span></td>${stats.map((v) => `<td class="n">${esc(v)}</td>`).join('')}</tr>`).join('')}
        </tbody></table></div>`;
    }
    const fantasy = window.App?.sleeperIdFor?.(sp.key, a.displayName, T.abbreviation);
    return `<p class="crumbs">${T.id ? `<a href="#/team/${sp.key}/${esc(T.id)}/roster">‹ ${esc(T.displayName || 'Team')}</a>` : `<a href="#/scores/${sp.key}">‹ ${esc(sp.label)} scores</a>`}</p>
      <div class="band team-band">${a.headshot?.href ? logo(a.headshot.href, 'hs big') : logo(T.logos?.[0]?.href, 'lg big')}<div><h1>${esc(a.displayName)}</h1>
        <p class="sub">${sub.map(esc).join(' · ')}</p>${inj ? `<p class="sub"><span class="inj">${esc(inj.status || 'Injured')}</span> ${esc(inj.details?.type || inj.type?.description || '')}</p>` : ''}</div>
        ${fantasy ? `<div class="tools"><button type="button" class="ghost" data-pid="${esc(fantasy)}">Fantasy stats</button></div>` : ''}</div>
      ${news}${next}${season}${games || (!season ? '<div class="empty">ESPN has no stats for this player yet.</div>' : '')}
      <p class="small">From ESPN.</p>`;
  }

  const teamOf = (id, away, home) => (id === away.id ? away : id === home.id ? home : null);

  function scoring(d, sp, away, home) {
    let rows = [];
    if (sp.kind === 'football') rows = (d.scoringPlays || []).map((p) => ({ team: p.team?.id, tag: p.type?.abbreviation || '', text: p.text, when: `Q${p.period?.number} ${p.clock?.displayValue || ''}`, a: p.awayScore, h: p.homeScore }));
    else if (sp.kind === 'soccer') rows = (d.keyEvents || []).filter((k) => k.scoringPlay || /card/i.test(k.type?.text || '')).map((k) => ({ team: k.team?.id, tag: k.scoringPlay ? 'Goal' : /red/i.test(k.type.text) ? 'Red' : 'Yellow', text: k.text || k.type?.text, when: k.clock?.displayValue || '' }));
    else if (sp.kind === 'hockey' || sp.kind === 'baseball') rows = (d.plays || []).filter((p) => p.scoringPlay && p.text).map((p) => ({ team: p.team?.id, tag: '', text: p.text, when: `${p.period?.displayValue || ''} ${p.clock?.displayValue && sp.kind === 'hockey' ? p.clock.displayValue : ''}`, a: p.awayScore, h: p.homeScore }));
    if (!rows.length) return '';
    const title = sp.kind === 'soccer' ? 'Goals and cards' : 'Scoring';
    return `<h2 class="gs-h">${title}</h2><div class="plays">${rows.map((r) => {
      const t = teamOf(r.team, away, home);
      return `<div class="play ${r.tag === 'Red' ? 'bad' : ''}">${logo(t?.logo, 'lg sm')}<div><div>${r.tag ? `<span class="chip ${r.tag === 'Goal' || r.tag === 'TD' ? 'hot' : ''}">${esc(r.tag)}</span> ` : ''}${esc(r.text)}</div>
        <div class="small">${esc(r.when)}${r.a != null ? ` · ${esc(away.abbr)} ${r.a}, ${esc(home.abbr)} ${r.h}` : ''}</div></div></div>`;
    }).join('')}</div>`;
  }

  function leaders(d, s, away, home, sp) {
    const L = d.leaders || [];
    if (!L.length) return '';
    const by = (t) => L.find((x) => x.team?.id === t.id) || L[t === away ? 0 : 1];
    const A = by(away), H = by(home);
    const cats = (A?.leaders || H?.leaders || []).map((c) => c.name || c.displayName);
    const pick = (T, name) => (T?.leaders || []).find((c) => (c.name || c.displayName) === name);
    const who = (cat) => {
      const l = cat?.leaders?.[0];
      if (!l) return '<div class="ld"><span class="small">—</span></div>';
      const a = l.athlete || {};
      return `<div class="ld">${a.headshot?.href ? logo(a.headshot.href, 'hs') : ''}<div><b>${athLink(sp, a, esc(a.shortName || a.displayName))}</b><div class="small">${esc(l.displayValue)}</div></div></div>`;
    };
    const rows = cats.slice(0, 6).map((name) => {
      const ca = pick(A, name), ch = pick(H, name);
      return `<div class="ld-row"><div class="ld-cat small">${esc((ca || ch)?.displayName || name)}</div>${who(ca)}${who(ch)}</div>`;
    }).join('');
    return `<h2 class="gs-h">${s === 'pre' ? 'Season leaders' : 'Game leaders'}</h2>
      <div class="ld-wrap"><div class="ld-row ld-head"><div></div><div>${logo(away.logo, 'lg sm')} ${esc(away.abbr)}</div><div>${logo(home.logo, 'lg sm')} ${esc(home.abbr)}</div></div>${rows}</div>`;
  }

  function teamStats(d, s, away, home) {
    const T = d.boxscore?.teams || [];
    const by = (t) => T.find((x) => x.team?.id === t.id);
    const A = by(away), H = by(home);
    if (!A || !H) return '';
    const flat = (x) => (x.statistics || []).flatMap((g) => (g.stats ? [] : [g])).filter((g) => g.label && g.displayValue != null);
    const fa = flat(A), fh = flat(H);
    if (!fa.length) return '';
    const hv = Object.fromEntries(fh.map((g) => [g.name || g.label, g.displayValue]));
    return `<h2 class="gs-h">${s === 'pre' ? 'Season averages' : 'Team stats'}</h2>
      <div class="scroll"><table class="cmp"><thead><tr><th class="n">${esc(away.abbr)}</th><th></th><th class="n">${esc(home.abbr)}</th></tr></thead><tbody>
      ${fa.map((g) => `<tr><td class="n">${esc(g.displayValue)}</td><td class="c small">${esc(g.label)}</td><td class="n">${esc(hv[g.name || g.label] ?? '')}</td></tr>`).join('')}
      </tbody></table></div>`;
  }

  function info(d, s) {
    const gi = d.gameInfo || {};
    const c = d.header?.competitions?.[0] || {};
    const v = gi.venue;
    const tv = (c.broadcasts || []).map((b) => b.media?.shortName || b.media?.name).filter(Boolean);
    const odds = d.pickcenter?.[0];
    const bits = [
      v?.fullName && `<div><span class="small">Venue</span><b>${esc(v.fullName)}</b>${v.address?.city ? `<span class="small">${esc([v.address.city, v.address.state || v.address.country].filter(Boolean).join(', '))}</span>` : ''}</div>`,
      tv.length && `<div><span class="small">TV</span><b>${esc([...new Set(tv)].join(', '))}</b></div>`,
      gi.attendance && `<div><span class="small">Attendance</span><b>${(+gi.attendance).toLocaleString()}</b></div>`,
      s === 'pre' && odds?.details && `<div><span class="small">Line</span><b>${esc(odds.details)}</b>${odds.overUnder ? `<span class="small">Over/under ${esc(odds.overUnder)}</span>` : ''}</div>`,
    ].filter(Boolean);
    return bits.length ? `<h2 class="gs-h">Game info</h2><div class="gi">${bits.join('')}</div>` : '';
  }

  function teamPick(id, away, home, cur) {
    return `<div class="filters">${[away, home].map((t) => `<button type="button" data-boxteam="${esc(t.id)}" data-game="${esc(id)}" aria-pressed="${t.id === cur}">${esc(t.name)}</button>`).join('')}</div>`;
  }

  function boxScore(d, away, home, id, sp) {
    const P = d.boxscore?.players || [];
    const cur = state.boxTeam[id] || away.id;
    const team = P.find((x) => x.team?.id === cur) || P[0];
    if (!team) return '<div class="empty">No box score yet.</div>';
    const tables = (team.statistics || []).filter((g) => (g.athletes || []).length).map((g) => {
      const title = g.text?.replace(team.team?.displayName || '', '').trim() || g.displayName || (g.name ? g.name[0].toUpperCase() + g.name.slice(1) : '');
      const players = g.athletes.map((a) => {
        const ath = a.athlete || {};
        const pos = ath.position?.abbreviation || '';
        const row = a.didNotPlay || !(a.stats || []).length
          ? `<td colspan="${g.labels.length}" class="small">${esc(a.reason || 'Did not play')}</td>`
          : a.stats.map((v) => `<td class="n">${esc(v)}</td>`).join('');
        const bet = window.Bets ? Bets.myPick(sp.key, id, ath) : '';
        return `<tr class="${a.starter ? 'st' : ''}${bet ? ' bt-mine' : ''}"><td class="pn">${bet ? `<span class="bt-dot" title="${esc(bet)}" aria-label="Your bet: ${esc(bet)}">🎯</span> ` : ''}${athLink(sp, ath, esc(ath.shortName || ath.displayName))}${pos ? ` <span class="small">${esc(pos)}</span>` : ''}</td>${row}</tr>`;
      }).join('');
      const tot = (g.totals || []).length ? `<tr class="tot"><td>Team</td>${g.totals.map((v) => `<td class="n">${esc(v)}</td>`).join('')}</tr>` : '';
      return `${title ? `<h3 class="gs-h3">${esc(title)}</h3>` : ''}<div class="scroll"><table class="box"><thead><tr><th>Player</th>${g.labels.map((l) => `<th class="n">${esc(l)}</th>`).join('')}</tr></thead><tbody>${players}${tot}</tbody></table></div>`;
    }).join('');
    return teamPick(id, away, home, team.team?.id) + (tables || '<div class="empty">No player stats yet.</div>');
  }

  function lineups(d, away, home, id) {
    const cur = state.boxTeam[id] || away.id;
    const R = (d.rosters || []).find((r) => r.team?.id === cur) || d.rosters?.[0];
    const list = R?.roster || [];
    if (!list.length) return '<div class="empty">Lineups aren\'t out yet.</div>';
    const stat = (p, ab) => (p.stats || []).find((x) => x.abbreviation === ab)?.value || 0;
    const row = (p) => {
      const marks = [['G', '⚽'], ['A', 'A'], ['YC', '🟨'], ['RC', '🟥']].map(([ab, sym]) => { const n = stat(p, ab); return n ? `<span class="chip">${sym}${n > 1 ? '×' + n : ''}</span>` : ''; }).join('');
      return `<tr><td class="n small">${esc(p.jersey)}</td><td class="pn">${esc(p.athlete?.displayName)} <span class="small">${esc(p.position?.abbreviation || '')}</span>${p.subbedIn ? ' <span class="small">(sub)</span>' : ''}</td><td>${marks}</td></tr>`;
    };
    const starters = list.filter((p) => p.starter), subs = list.filter((p) => !p.starter);
    return teamPick(id, away, home, R.team?.id) +
      `${R.formation ? `<p class="small">Formation ${esc(R.formation)}</p>` : ''}
      <h3 class="gs-h3">Starting lineup</h3><table class="box"><tbody>${starters.map(row).join('')}</tbody></table>
      ${subs.length ? `<h3 class="gs-h3">Bench</h3><table class="box"><tbody>${subs.map(row).join('')}</tbody></table>` : ''}`;
  }

  function plays(d, sp, away, home) {
    if (sp.kind === 'football') {
      const drives = [...(d.drives?.current ? [d.drives.current] : []), ...[...(d.drives?.previous || [])].reverse()]
        .filter((dr, i, a) => a.findIndex((x) => x.id === dr.id) === i);
      if (!drives.length) return '<div class="empty">No drives yet.</div>';
      return `<div class="plays">${drives.map((dr, i) => {
        const t = teamOf(dr.team?.id, away, home);
        const live = i === 0 && d.drives?.current && dr.id === d.drives.current.id && !dr.displayResult;
        return `<details class="drive" id="dr-${esc(dr.id)}" ${live ? 'open' : ''}><summary>${logo(t?.logo || dr.team?.logos?.[0]?.href, 'lg sm')}
          <div><b>${esc(live ? 'Current drive' : dr.displayResult || dr.result || 'Drive')}</b>${dr.isScore ? ' <span class="chip hot">Score</span>' : ''}<div class="small">${esc(dr.team?.abbreviation || '')} · ${esc(dr.description || '')}</div></div></summary>
          <ol class="dplays">${[...(dr.plays || [])].reverse().map((p) => `<li><span class="small">Q${p.period?.number || ''} ${esc(p.clock?.displayValue || '')}</span> ${esc(p.text)}</li>`).join('')}</ol></details>`;
      }).join('')}</div>`;
    }
    let rows;
    if (sp.kind === 'soccer') {
      const src = (d.keyEvents || []).length ? d.keyEvents : (d.commentary || []).map((x) => ({ text: x.text, clock: x.time, scoringPlay: false }));
      rows = [...src].reverse().filter((k) => k.text).map((k) => ({ text: k.text, when: k.clock?.displayValue || '', team: k.team?.id, score: k.scoringPlay }));
    } else {
      rows = [...(d.plays || [])].reverse().filter((p) => p.text).slice(0, 150).map((p) => ({
        text: p.text, team: p.team?.id, score: p.scoringPlay,
        when: `${p.period?.displayValue || (p.period?.number ? 'P' + p.period.number : '')} ${sp.kind === 'baseball' ? '' : p.clock?.displayValue || ''}`,
        tally: p.awayScore != null ? `${p.awayScore}-${p.homeScore}` : '',
      }));
    }
    if (!rows.length) return '<div class="empty">No plays yet.</div>';
    return `<div class="plays">${rows.map((r) => {
      const t = teamOf(r.team, away, home);
      return `<div class="play ${r.score ? 'scored' : ''}">${logo(t?.logo, 'lg sm')}<div><div>${esc(r.text)}</div><div class="small">${esc(r.when)}${r.tally ? ` · ${esc(r.tally)}` : ''}</div></div></div>`;
    }).join('')}</div>`;
  }

  /* ---------- interaction ---------- */
  // Returns true when the view needs to re-render.
  function onClick(e) {
    const b = e.target.closest('[data-boxteam]');
    if (b) { state.boxTeam[b.dataset.game] = b.dataset.boxteam; return true; }
    const bl = e.target.closest('[data-bell]');
    if (bl && native) {
      e.preventDefault();
      const sp = sport(bl.dataset.sport), on = bl.getAttribute('aria-pressed') !== 'true';
      if (sp) {
        native.follow(sp.key, sp.path, bl.dataset.bell, bl.dataset.name, on);
        // Turning alerts on makes the team a favorite; the logo comes from the game header when there is one.
        if (on) saveFav({ sport: sp.key, id: bl.dataset.bell, name: bl.dataset.name, logo: bl.closest('.gh-t')?.querySelector('img')?.getAttribute('src') || '' });
      }
      return true;
    }
    const ft = e.target.closest('[data-fav-toggle]');
    if (ft) {
      const k = ft.dataset.sport, id = ft.dataset.favToggle;
      if (isFav(k, id)) removeFavorite(k, id);
      else saveFav({ sport: k, id, name: ft.dataset.name, logo: ft.dataset.logo });
      return true;
    }
    const nb = e.target.closest('[data-native]');
    if (nb && native) {
      if (nb.dataset.native === 'notify') native.openNotificationSettings();
      else if (nb.dataset.native === 'battery') native.openBatterySettings?.();
      else native.openAlarmSettings();
      return false;
    }
    return false;
  }

  // Swipe sideways on a scoreboard to flip sports.
  let touch = null;
  document.addEventListener('touchstart', (e) => {
    if (!location.hash.startsWith('#/scores') || e.touches.length !== 1 || e.target.closest('.sport-tabs, .scroll, input, select')) { touch = null; return; }
    touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!touch) return;
    const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
    const quick = Date.now() - touch.t < 600;
    touch = null;
    if (!quick || Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 2) return;
    const keys = ['fav', ...SPORTS.map((s) => s.key)];
    const k = location.hash.split('/')[2];
    const i = Math.max(0, keys.indexOf(keys.includes(k) ? k : SPORTS[0].key));
    const nk = keys[(i + (dx < 0 ? 1 : -1) + keys.length) % keys.length];
    location.replace(`#/scores/${nk}${/\/standings$/.test(location.hash) && nk !== 'fav' ? '/standings' : ''}`);
  }, { passive: true });

  const lastSport = () => (remember('sport') === 'fav' ? 'fav' : (sport(remember('sport')) || SPORTS[0]).key);
  const clear = () => cache.clear();

  const isFollowedKey = (sportKey, id) => { const sp = sport(sportKey); return !!(native && sp && isFollowed(sp, id)); };
  // Alert mode for a followed team: 'all', 'big' (start and final), 'periods' (end of each period) or 'close' (late in close games).
  const alertMode = (sportKey, id) => follows().find((f) => f.sport === sportKey && f.id === id)?.mode || 'all';
  const setAlertMode = (sportKey, id, mode) => { try { native?.setAlertMode?.(sportKey, id, mode); } catch {} };
  return { list, game, team, athlete, state, onClick, lastSport, clear, SPORTS, sport, favorites, addFavorite, removeFavorite, teams, isFollowedKey, alertBanner, alertMode, setAlertMode };
})();
