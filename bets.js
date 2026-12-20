/* Bet tracker: bets you placed elsewhere (FanDuel, DraftKings…), entered by hand or read from a screenshot of the
 * bet slip. Tracks them live with ESPN scores, settles moneylines, spreads, totals and player props from the final
 * score and box score, and keeps stats. Nothing here places bets.
 * Routes: #/bets[/open|settled|stats]   #/bets/new[/<sport>/<gameId>]   #/bets/scan (a shared screenshot, Android)
 * Saved in localStorage gd:bets (synced to your account when signed in).
 */
window.Bets = (() => {
  const BASE = 'https://site.api.espn.com/apis/site/v2/sports/';
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const native = window.GDNative || null;
  const S = () => window.Scores;
  let rerender = () => {};

  /* ---------- storage ---------- */
  const load = () => { try { return JSON.parse(localStorage.getItem('gd:bets')) || []; } catch { return []; } };
  function save(list) {
    try { localStorage.setItem('gd:bets', JSON.stringify(list)); } catch {}
    syncNative(list);
    window.dispatchEvent(new Event('gd-bets-changed')); // Friends shares the new list
  }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  // The Android app watches open bets' games for alerts when a bet wins, loses or flips late.
  function syncNative(list = load()) {
    if (!native?.setBets) return;
    const legs = [];
    for (const b of list) if (b.status === 'open') for (const l of b.legs) {
      if (!l.gameId || l.result) continue;
      legs.push({
        bet: b.id, leg: l.id, sport: l.sport, path: S().sport(l.sport)?.path || '', game: l.gameId, market: l.market, pick: l.pick || '', line: l.line ?? null, ou: l.ou || '', desc: legText(l), parlay: b.legs.length > 1,
        // For the widget and alerts: the whole bet, and how to grade a prop from the box score.
        title: b.legs.length > 1 ? `${b.legs.length}-leg parlay ${fmtOdds(b.odds)}` : `${legText(l)} ${fmtOdds(b.odds)}`, legs: b.legs.length,
        done: b.legs.filter((x) => x.result === 'won' || x.result === 'push').length,
        player: l.player || '', keys: l.market === 'prop' ? STAT_KEYS[l.stat] || (l.stat === 'sGoals' || l.stat === 'anyScorer' ? ['totalGoals'] : []) : [], yes: YES_NO.has(l.stat),
      });
    }
    try { native.setBets(JSON.stringify(legs)); } catch {}
  }

  /* ---------- odds math ---------- */
  const dec = (am) => { am = +am; return !am ? null : am > 0 ? 1 + am / 100 : 1 + 100 / -am; };
  const amFromDec = (d) => (!d || d <= 1 ? null : d >= 2 ? Math.round((d - 1) * 100) : Math.round(-100 / (d - 1)));
  const fmtOdds = (am) => (am == null || am === '' || isNaN(+am) ? '' : +am > 0 ? `+${+am}` : String(+am));
  const money = (n) => `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}`;
  const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}`;
  const fmtLine = (n) => (n == null || n === '' ? '' : +n > 0 ? `+${+n}` : +n === 0 ? 'PK' : String(+n));
  const parlayOdds = (legs) => {
    if (!legs.length || legs.some((l) => !dec(l.odds))) return null;
    return amFromDec(legs.reduce((p, l) => p * dec(l.odds), 1));
  };
  // A sportsbook share link (Share → Copy link in FanDuel, DraftKings or Fanatics), which opens that app with the
  // picks on the bet slip. Only those books' own web addresses are kept.
  // Only FanDuel's own addresses are kept. Returns the clean link, or ''.
  function fdLink(text) {
    const m = String(text || '').match(/https:\/\/[^\s"'<>]+/);
    if (!m) return '';
    try {
      const u = new URL(m[0]);
      return u.protocol === 'https:' && linkBook(u.href) ? u.href : '';
    } catch { return ''; }
  }
  const BOOK_HOSTS = [['FanDuel', /(^|\.)(fanduel\.com|fndl\.co)$/], ['DraftKings', /(^|\.)(draftkings\.com|dkng\.co)$/], ['Fanatics', /(^|\.)(fanatics\.com|betfanatics\.com|fanaticsbetting\.com)$/]];
  function linkBook(url) {
    try { const h = new URL(url).hostname; return BOOK_HOSTS.find(([, re]) => re.test(h))?.[0] || ''; } catch { return ''; }
  }
  const toWin = (stake, odds) => (dec(odds) && +stake > 0 ? +stake * (dec(odds) - 1) : 0);

  /* ---------- player-prop stats, by sport kind ---------- */
  const PROPS = {
    football: [
      ['passYds', 'Passing yards'], ['passTD', 'Passing TDs'], ['completions', 'Completions'], ['passAtt', 'Pass attempts'], ['ints', 'Interceptions thrown'],
      ['rushYds', 'Rushing yards'], ['rushAtt', 'Rushing attempts'], ['recYds', 'Receiving yards'], ['receptions', 'Receptions'],
      ['rushRecYds', 'Rush + rec yards'], ['anyTD', 'Anytime touchdown'], ['kickPts', 'Kicking points'], ['tackles', 'Tackles'],
    ],
    basketball: [
      ['pts', 'Points'], ['reb', 'Rebounds'], ['ast', 'Assists'], ['threes', '3-pointers made'], ['pra', 'Pts + reb + ast'],
      ['pr', 'Pts + reb'], ['pa', 'Pts + ast'], ['ra', 'Reb + ast'], ['stl', 'Steals'], ['blk', 'Blocks'], ['tov', 'Turnovers'],
    ],
    hockey: [['goals', 'Goals'], ['anyGoal', 'Anytime goal'], ['hAst', 'Assists'], ['hPts', 'Points'], ['shots', 'Shots on goal'], ['saves', 'Saves (goalie)']],
    baseball: [['hits', 'Hits'], ['runs', 'Runs'], ['rbi', 'RBIs'], ['hr', 'Home runs'], ['hrr', 'Hits + runs + RBIs'], ['bb', 'Walks'], ['ks', 'Strikeouts (pitcher)'], ['ksBat', 'Strikeouts (batter)']],
    soccer: [['sGoals', 'Goals'], ['anyScorer', 'Anytime goalscorer'], ['sShots', 'Shots on target']],
  };
  const YES_NO = new Set(['anyTD', 'anyGoal', 'anyScorer']);
  const propName = (stat) => Object.values(PROPS).flat().find(([k]) => k === stat)?.[1] || stat;

  // One player's numbers from ESPN's box score: {"passing.passingYards": 231, "passingYards": 231, …}
  function boxLines(d) {
    const out = [];
    for (const team of d.boxscore?.players || []) {
      for (const cat of team.statistics || []) {
        const keys = cat.keys || [];
        for (const a of cat.athletes || []) {
          const name = a.athlete?.displayName || '';
          const row = { name, teamId: team.team?.id };
          keys.forEach((k, i) => {
            const raw = String(a.stats?.[i] ?? '');
            const parts = k.split(/[-/]/), vals = raw.split(/[-/]/);
            parts.forEach((p, j) => {
              const v = parseFloat(vals[j]);
              if (isNaN(v)) return;
              row[`${cat.name || cat.type || ''}.${p}`] = v;
              if (row[p] == null) row[p] = v;
            });
          });
          out.push(row);
        }
      }
    }
    return out;
  }
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, '').replace(/\b(jr|sr|ii|iii|iv)\b/g, '').replace(/\s+/g, ' ').trim();
  function playerRows(d, player) {
    const n = norm(player);
    const rows = boxLines(d);
    let hit = rows.filter((r) => norm(r.name) === n);
    if (!hit.length) {
      const [first, ...rest] = n.split(' '), last = rest.join(' ');
      hit = rows.filter((r) => { const m = norm(r.name).split(' '); return last && m.slice(1).join(' ') === last && m[0][0] === first[0]; });
    }
    return hit;
  }
  // The box-score stats each prop adds up (also sent to the Android app, which grades bets in the background).
  const STAT_KEYS = {
    passYds: ['passing.passingYards'], passTD: ['passing.passingTouchdowns'], completions: ['passing.completions'], passAtt: ['passing.passingAttempts'], ints: ['passing.interceptions'],
    rushYds: ['rushing.rushingYards'], rushAtt: ['rushing.rushingAttempts'], recYds: ['receiving.receivingYards'], receptions: ['receiving.receptions'],
    rushRecYds: ['rushing.rushingYards', 'receiving.receivingYards'],
    anyTD: ['rushing.rushingTouchdowns', 'receiving.receivingTouchdowns', 'kickReturns.kickReturnTouchdowns', 'puntReturns.puntReturnTouchdowns', 'interceptions.interceptionTouchdowns', 'defensive.defensiveTouchdowns'],
    kickPts: ['kicking.totalKickingPoints'], tackles: ['defensive.totalTackles'],
    pts: ['points'], reb: ['rebounds'], ast: ['assists'], threes: ['threePointFieldGoalsMade'], pra: ['points', 'rebounds', 'assists'], pr: ['points', 'rebounds'], pa: ['points', 'assists'], ra: ['rebounds', 'assists'],
    stl: ['steals'], blk: ['blocks'], tov: ['turnovers'],
    goals: ['goals'], anyGoal: ['goals'], hAst: ['assists'], hPts: ['goals', 'assists'], shots: ['shotsTotal'], saves: ['saves'],
    hits: ['batting.hits'], runs: ['batting.runs'], rbi: ['batting.RBIs'], hr: ['batting.homeRuns'], hrr: ['batting.hits', 'batting.runs', 'batting.RBIs'], bb: ['batting.walks'], ks: ['pitching.strikeouts'], ksBat: ['batting.strikeouts'],
    sShots: ['shotsOnTarget'],
  };
  function statValue(d, player, stat) {
    const rows = playerRows(d, player);
    if (!rows.length) return null;
    const first = (k) => { for (const r of rows) if (r[k] != null) return r[k]; return 0; };
    if (stat === 'sGoals' || stat === 'anyScorer') return first('totalGoals') || first('goals');
    return (STAT_KEYS[stat] || []).reduce((t, k) => t + first(k), 0);
  }


  /* ---------- games ---------- */
  const cache = new Map();
  function getJSON(url, ttl = 10_000) {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.t < ttl) return hit.p;
    const p = fetch(url).then((r) => { if (!r.ok) throw new Error(`ESPN returned ${r.status}`); return r.json(); });
    cache.set(url, { t: Date.now(), p });
    p.catch(() => cache.delete(url));
    return p;
  }
  const summary = (sportKey, id, ttl) => getJSON(`${BASE}${S().sport(sportKey).path}/summary?event=${encodeURIComponent(id)}`, ttl);
  const teamOf = (c) => ({ id: c.team?.id || c.id, name: c.team?.shortDisplayName || c.team?.displayName || '', full: c.team?.displayName || '', abbr: c.team?.abbreviation || '', logo: c.team?.logo || c.team?.logos?.[0]?.href || '' });
  function gameState(d) {
    const c = d.header?.competitions?.[0];
    if (!c) return null;
    const side = (h) => c.competitors.find((x) => x.homeAway === h) || {};
    const st = c.status || {};
    return { state: st.type?.state || 'pre', detail: st.type?.shortDetail || '', period: st.period || 0, date: c.date, a: +side('away').score || 0, h: +side('home').score || 0, away: teamOf(side('away')), home: teamOf(side('home')) };
  }
  // Games to pick from when adding a bet: football's current week, otherwise today and the next three days.
  async function gameList(sportKey) {
    const sp = S().sport(sportKey);
    const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    // ESPN refuses date ranges for some leagues, so fetch day by day (yesterday through three days ahead).
    const urls = sp.kind === 'football' ? [`${BASE}${sp.path}/scoreboard`]
      : [-1, 0, 1, 2, 3].map((n) => `${BASE}${sp.path}/scoreboard?dates=${ymd(new Date(Date.now() + n * 864e5))}`);
    const days = await Promise.all(urls.map((u) => getJSON(u, 60_000).catch(() => ({ events: [] }))));
    const seen = new Set();
    return days.flatMap((d) => d.events || []).filter((e) => !seen.has(e.id) && seen.add(e.id)).map((e) => {
      const c = e.competitions?.[0] || {};
      const side = (h) => (c.competitors || []).find((x) => x.homeAway === h) || {};
      return { id: e.id, date: e.date, state: (c.status || e.status)?.type?.state, away: teamOf(side('away')), home: teamOf(side('home')) };
    }).sort((a, b) => new Date(a.date) - new Date(b.date));
  }
  // ESPN's line for a game (DraftKings), used to prefill a new bet; your book's numbers replace it.
  function lines(d) {
    const p = d.pickcenter?.[0];
    if (!p) return null;
    return { provider: p.provider?.name || '', spreadHome: p.spread != null ? +p.spread : null, total: p.overUnder != null ? +p.overUnder : null, overOdds: p.overOdds, underOdds: p.underOdds,
      mlAway: p.awayTeamOdds?.moneyLine, mlHome: p.homeTeamOdds?.moneyLine, spAway: p.awayTeamOdds?.spreadOdds, spHome: p.homeTeamOdds?.spreadOdds };
  }

  /* ---------- grading ---------- */
  const teamName = (l, side) => (side === 'draw' ? 'Draw' : l[side]?.name || '');
  function legText(l) {
    if (l.market === 'ml') return l.pick === 'draw' ? `Draw (${l.away?.abbr} vs ${l.home?.abbr})` : `${teamName(l, l.pick)} moneyline`;
    if (l.market === 'spread') return `${teamName(l, l.pick)} ${fmtLine(l.line)}`;
    if (l.market === 'total') return `${l.ou === 'under' ? 'Under' : 'Over'} ${l.line ?? ''} · ${l.away?.abbr || ''} @ ${l.home?.abbr || ''}`;
    if (l.market === 'prop') return YES_NO.has(l.stat) ? `${l.player} · ${propName(l.stat)}` : `${l.player} ${l.ou === 'under' ? 'Under' : 'Over'} ${l.line ?? ''} ${propName(l.stat).toLowerCase()}`;
    return l.label || 'Bet';
  }
  // Where a leg stands: {state: 'pre'|'in'|'post', standing: 'win'|'lose'|'push'|null, text, result (at the final)}
  function evalLeg(l, d) {
    const g = gameState(d);
    if (!g) return { state: 'pre', standing: null, text: '' };
    const out = { state: g.state, g, standing: null, text: '' };
    if (g.state === 'pre' || ['other'].includes(l.market)) return out;
    const mine = l.pick === 'home' ? g.h : g.a, theirs = l.pick === 'home' ? g.a : g.h;
    let margin = null;
    if (l.market === 'ml') margin = l.pick === 'draw' ? (g.a === g.h ? 1 : -1) : mine - theirs;
    else if (l.market === 'spread') { margin = mine + (+l.line || 0) - theirs; out.text = margin > 0 ? `covering by ${margin}` : margin < 0 ? `needs ${-margin} more` : 'right on the number'; }
    else if (l.market === 'total') { const t = g.a + g.h; out.value = t; out.line = +l.line; margin = l.ou === 'under' ? +l.line - t : t - +l.line; out.text = `${t} total${l.ou === 'under' ? (margin > 0 ? `, ${margin} under` : '') : margin < 0 ? `, needs ${-margin} more` : ''}`; }
    else if (l.market === 'prop') {
      const v = statValue(d, l.player, l.stat);
      if (v == null) { out.text = g.state === 'post' ? 'player not in the box score' : 'no stats yet'; if (g.state === 'post') out.unknown = true; return out; }
      const line = YES_NO.has(l.stat) ? 0.5 : +l.line;
      margin = (l.ou === 'under' && !YES_NO.has(l.stat)) ? line - v : v - line;
      out.value = v; out.line = line;
      out.text = YES_NO.has(l.stat) ? (v >= 1 ? 'scored' : 'not yet') : `${v} so far${l.ou !== 'under' && margin < 0 ? ` · needs ${Math.ceil(-margin * 10) / 10} more` : ''}`;
    }
    if (margin != null) out.standing = margin > 0 ? 'win' : margin < 0 ? 'lose' : 'push';
    // Soccer moneylines are three-way: a draw loses a team bet.
    if (l.market === 'ml' && l.pick !== 'draw' && margin === 0 && S().sport(l.sport)?.kind === 'soccer') out.standing = 'lose';
    if (g.state === 'post' && out.standing && !out.unknown) out.result = out.standing === 'win' ? 'won' : out.standing === 'lose' ? 'lost' : 'push';
    return out;
  }
  // Settles a bet from its legs' results. Returns the new status.
  function settle(b) {
    const rs = b.legs.map((l) => l.result);
    if (rs.some((r) => r === 'lost')) return 'lost';
    if (rs.some((r) => !r)) return 'open';
    if (rs.every((r) => r === 'push')) return 'push';
    return 'won';
  }
  function profit(b) {
    if (b.status === 'lost') return -b.stake;
    if (b.status === 'push' || b.status === 'void') return 0;
    if (b.status === 'cashout') return (+b.cashout || 0) - b.stake;
    if (b.status !== 'won') return 0;
    // A parlay with a pushed leg pays on the rest, when every leg's odds are known.
    const live = b.legs.filter((l) => l.result === 'won');
    const odds = b.legs.length > 1 && live.length < b.legs.length && live.every((l) => dec(l.odds)) ? amFromDec(live.reduce((p, l) => p * dec(l.odds), 1)) : b.odds;
    return toWin(b.stake, odds);
  }
  // Fetches every open bet's games, settles what's final, and returns live info for the page.
  async function refresh() {
    const list = load();
    const info = {};
    const jobs = [];
    for (const b of list) {
      if (b.status !== 'open') continue;
      for (const l of b.legs) {
        if (!l.gameId || l.result) continue;
        jobs.push(summary(l.sport, l.gameId, 10_000).then((d) => { const e = evalLeg(l, d); info[b.id + ':' + l.id] = e; if (e.result) l.result = e.result; }).catch(() => {}));
      }
    }
    await Promise.all(jobs);
    let changed = false;
    for (const b of list) {
      if (b.status !== 'open') continue;
      const st = settle(b);
      if (st !== 'open') { b.status = st; b.settled = Date.now(); changed = true; }
    }
    if (changed || jobs.length) save(list);
    return { list, info };
  }

  /* ---------- pages ---------- */
  const state = { live: false };
  async function view(sub, a, b) {
    if (sub === 'new' || sub === 'scan') return formView(sub === 'scan' ? 'scan' : a, b);
    if (sub === 'edit' && a) return formView(null, null, a);
    if (sub === 'batch') return batchView();
    const { list, info } = await refresh();
    state.live = Object.values(info).some((e) => e.state === 'in');
    const games = liveGames(list, info);
    const tab = ['live', 'open', 'settled', 'stats'].includes(sub) ? sub : games.length ? 'live' : 'open';
    state.tab = tab;
    const open = list.filter((x) => x.status === 'open').sort((x, y) => firstDate(x) - firstDate(y));
    const done = list.filter((x) => x.status !== 'open').sort((x, y) => (y.settled || y.created) - (x.settled || x.created));
    const st = stats(done);
    const head = `<div class="band"><div><h1>Bets</h1><p class="sub">Bets you placed, tracked live.</p></div>
        <div class="tools"><a class="btn" href="#/bets/new">+ Add a bet</a></div></div>
      <div class="bt-hero">
        <div><span>Profit</span><b class="${st.profit > 0 ? 'bt-up' : st.profit < 0 ? 'bt-down' : ''}">${st.n ? signed(st.profit) : '—'}</b></div>
        <div><span>Record</span><b>${st.n ? `${st.w}-${st.l}${st.p ? '-' + st.p : ''}` : '—'}</b></div>
        <div><span>Open</span><b>${open.length}</b></div>
        <div><span>At stake</span><b>${money(open.reduce((t, x) => t + (+x.stake || 0), 0))}</b></div>
      </div>
      <nav class="tabs bt-tabs">${[['live', `Live${games.some((x) => x.g.state === 'in') ? ' ●' : ''}`], ['open', `Open (${open.length})`], ['settled', 'Settled'], ['stats', 'Stats']].map(([k, v]) => `<a href="#/bets/${k}" data-replace class="${k === tab ? 'on' : ''}">${v}</a>`).join('')}</nav>`;
    let body;
    if (tab === 'live') body = liveView(games, list, info);
    else if (tab === 'stats') body = statsView(done);
    else if (tab === 'settled') body = done.length ? done.map((x) => betCard(x, info)).join('') : '<div class="empty">No settled bets yet.</div>';
    else body = open.length ? open.map((x) => betCard(x, info)).join('') : `<div class="empty">No open bets. Tap <b>Add a bet</b>, or <b>Track a bet</b> on any game page.${native ? ' You can also share a screenshot of a bet slip to Gridiron Desk.' : ''}</div>`;
    return `${head}${body}<p class="small">${state.live ? `Live bets update every ${tab === 'live' ? 5 : 15} seconds. ` : ''}Tracks bets only: Gridiron Desk doesn't place bets. Scores from ESPN.</p>`;
  }
  // A progress bar for an over/under (player props and game totals): how far along the stat is, with a mark at the line.
  function bar(l, e) {
    if (!e || e.value == null || e.line == null || !(e.line > 0) || YES_NO.has(l.stat) || e.state === 'pre') return '';
    const v = e.value, line = e.line, under = l.ou === 'under';
    const max = Math.max(line * 1.25, v * 1.05);
    const cls = under ? (v > line ? 'lose' : 'win') : v > line ? 'win' : '';
    const fmt = (n) => (Math.round(n * 10) / 10).toString();
    return `<div class="bt-barrow"><div class="bt-bar ${cls}" role="img" aria-label="${esc(fmt(v))} of ${esc(fmt(line))}"><i style="width:${Math.min(100, (v / max) * 100).toFixed(1)}%"></i><b style="left:${((line / max) * 100).toFixed(1)}%"></b></div><span>${esc(fmt(v))} / ${esc(fmt(line))}</span></div>`;
  }

  // Games on the Live tab: every game with an unsettled leg that's live now or starts today, live games first.
  function liveGames(list, info) {
    const by = new Map();
    const today = new Date().toDateString();
    for (const b of list) {
      if (b.status !== 'open') continue;
      for (const l of b.legs) {
        const e = info[b.id + ':' + l.id];
        if (!l.gameId || l.result || !e?.g) continue;
        if (!(e.g.state === 'in' || (e.g.state === 'pre' && new Date(e.g.date).toDateString() === today) || (e.g.state === 'post' && !e.result))) continue;
        const k = l.sport + ':' + l.gameId;
        if (!by.has(k)) by.set(k, { sport: l.sport, id: l.gameId, g: e.g, legs: [] });
        by.get(k).legs.push({ b, l, e });
      }
    }
    const rank = { in: 0, post: 1, pre: 2 };
    return [...by.values()].sort((x, y) => rank[x.g.state] - rank[y.g.state] || new Date(x.g.date) - new Date(y.g.date));
  }
  function liveView(games, list, info) {
    if (!games.length) return '<div class="empty">None of your open bets are in a game today. Bets show up here once their game is on today\'s schedule.</div>';
    // Totals across the bets on this page.
    const bets = [...new Set(games.flatMap((x) => x.legs.map((y) => y.b)))];
    const winning = bets.filter((b) => b.legs.every((l) => l.result === 'won' || l.result === 'push' || info[b.id + ':' + l.id]?.standing === 'win' || (!l.result && info[b.id + ':' + l.id]?.state === 'pre'))).length;
    const atStake = bets.reduce((s, b) => s + (+b.stake || 0), 0);
    const toWinAll = bets.reduce((s, b) => s + toWin(b.stake, b.odds), 0);
    const sum = `<div class="card bt-sum"><div><b>${bets.length}</b><span class="small">bet${bets.length === 1 ? '' : 's'} today</span></div><div><b class="bt-up">${winning}</b><span class="small">on track</span></div><div><b>${money(atStake)}</b><span class="small">staked</span></div><div><b>${money(toWinAll)}</b><span class="small">to win if all hit</span></div></div>`;
    const cards = games.map(({ sport, id, g, legs }) => {
      const live = g.state === 'in';
      const head = `<a class="bt-lg-head" href="#/game/${esc(sport)}/${esc(id)}">
          <span class="bt-lg-team">${g.away.logo ? `<img src="${esc(g.away.logo)}" alt="" width="22" height="22" loading="lazy">` : ''}${esc(g.away.abbr || g.away.name)}${g.state !== 'pre' ? ` <b>${g.a}</b>` : ''}</span>
          <span class="bt-lg-mid ${live ? 'live' : ''}">${esc(g.state === 'pre' ? when(g.date) : g.detail)}</span>
          <span class="bt-lg-team r">${g.state !== 'pre' ? `<b>${g.h}</b> ` : ''}${esc(g.home.abbr || g.home.name)}${g.home.logo ? `<img src="${esc(g.home.logo)}" alt="" width="22" height="22" loading="lazy">` : ''}</span></a>`;
      const rows = legs.map(({ b, l, e }) => {
        const notYet = e.standing === 'lose' && e.state === 'in' && l.market === 'prop' && (YES_NO.has(l.stat) || l.ou !== 'under');
        const badge = e.state === 'pre' ? '' : `<span class="bt-badge ${e.standing === 'win' ? 'win' : e.standing === 'lose' && !notYet ? 'lose' : ''}">${e.standing === 'win' ? (e.state === 'post' ? 'Hit' : 'Winning') : notYet ? 'Not yet' : e.standing === 'lose' ? 'Losing' : 'Live'}</span>`;
        const hit = b.legs.filter((x) => x.result === 'won' || info[b.id + ':' + x.id]?.result === 'won').length;
        const ctx = b.legs.length > 1 ? `${b.legs.length}-leg parlay ${fmtOdds(b.odds)} · ${hit}/${b.legs.length} hit` : `Single ${fmtOdds(b.odds)}`;
        return `<div class="bt-leg"><div class="bt-l1"><b>${esc(legText(l))}</b> ${badge}</div>
          <span class="small">${esc(ctx)} · ${money(b.stake)} to win ${money(toWin(b.stake, b.odds))}${e.text ? ` · ${esc(e.text)}` : ''}</span>${bar(l, e)}</div>`;
      }).join('');
      return `<div class="card bt bt-lg ${live ? 'is-live' : ''}">${head}${rows}</div>`;
    }).join('');
    return sum + cards;
  }
  const firstDate = (b) => Math.min(...b.legs.map((l) => +new Date(l.date || b.created) || b.created));

  const BOOK_COLOR = { fanduel: '#1493ff', draftkings: '#53d337', fanatics: '#e4002b', betmgm: '#bfa36b', caesars: '#0f4c3a', espn: '#c8102e' };
  const bookDot = (name) => `<i class="bt-book" style="background:${BOOK_COLOR[String(name || 'FanDuel').toLowerCase().replace(/[^a-z]/g, '').replace(/bet$/, '')] || 'var(--mute)'}"></i>`;
  function legIcon(res, e) {
    if (res === 'won') return '<span class="bt-ic won" aria-label="Won">✓</span>';
    if (res === 'lost') return '<span class="bt-ic lost" aria-label="Lost">✕</span>';
    if (res === 'push') return '<span class="bt-ic push" aria-label="Push">–</span>';
    if (e?.state === 'in') return `<span class="bt-ic live ${e.standing === 'win' ? 'win' : e.standing === 'lose' ? 'lose' : ''}" aria-label="Live"></span>`;
    return '<span class="bt-ic" aria-label="Not started"></span>';
  }
  function betCard(b, info) {
    let anyLive = false, anyLose = false, allWin = true;
    const legs = b.legs.map((l) => {
      const e = info[b.id + ':' + l.id];
      const res = l.result || e?.result;
      if (!res && e?.state === 'in') { anyLive = true; if (e.standing === 'lose') anyLose = true; if (e.standing !== 'win') allWin = false; }
      if (res === 'lost') anyLose = true;
      const badge = res ? `<span class="bt-badge ${res}">${res === 'won' ? 'Won' : res === 'lost' ? 'Lost' : 'Push'}</span>`
        : e?.state === 'in' ? `<span class="bt-badge ${e.standing === 'win' ? 'win' : e.standing === 'lose' ? 'lose' : ''}">${e.standing === 'win' ? 'Winning' : e.standing === 'lose' ? 'Losing' : 'Live'}</span>` : '';
      const g = e?.g;
      const game = l.gameId ? `<a class="small tlink" href="#/game/${esc(l.sport)}/${esc(l.gameId)}">${esc(l.away?.abbr || l.away?.name || '')} ${g && g.state !== 'pre' ? g.a : ''} @ ${esc(l.home?.abbr || l.home?.name || '')} ${g && g.state !== 'pre' ? g.h : ''} · ${esc(g ? (g.state === 'pre' ? when(g.date) : g.detail) : when(l.date))}</a>` : '';
      const manual = !res && b.status === 'open' && (l.market === 'other' || e?.unknown || (l.market === 'prop' && e?.state === 'post'))
        ? `<span class="bt-manual">Mark: <button type="button" class="ghost" data-bt-leg="${esc(b.id)}:${esc(l.id)}:won">Won</button><button type="button" class="ghost" data-bt-leg="${esc(b.id)}:${esc(l.id)}:lost">Lost</button><button type="button" class="ghost" data-bt-leg="${esc(b.id)}:${esc(l.id)}:push">Push</button></span>` : '';
      return `<div class="bt-leg">${legIcon(res, e)}<div class="bt-lb"><div class="bt-l1"><b>${esc(legText(l))}</b>${l.odds && b.legs.length > 1 ? ` <span class="small">${fmtOdds(l.odds)}</span>` : ''} ${res ? '' : badge}</div>
        ${game}${e?.text && !res ? ` <span class="small bt-txt">· ${esc(e.text)}</span>` : ''}${res ? '' : bar(l, e)}${manual}</div></div>`;
    }).join('');
    const tone = b.status !== 'open' ? b.status : anyLose ? 'lose' : anyLive && allWin ? 'win' : anyLive ? 'live' : '';
    const p = profit(b);
    const tail = `<div class="bt-money2"><div><span>Stake</span><b>${money(b.stake)}</b></div>${b.status === 'open'
      ? `<div><span>To win</span><b>${money(toWin(b.stake, b.odds))}</b></div>`
      : `<div><span>${b.status === 'push' || b.status === 'void' ? 'Result' : 'Profit'}</span><b class="${p > 0 ? 'bt-up' : p < 0 ? 'bt-down' : ''}">${b.status === 'push' || b.status === 'void' ? 'Stake back' : signed(p)}</b></div>`}</div>`;
    const st = b.status === 'open' ? '' : `<span class="bt-badge ${b.status}">${{ won: 'Won', lost: 'Lost', push: 'Push', void: 'Void', cashout: 'Cashed out' }[b.status]}</span>`;
    return `<div class="card bt ${tone ? 'tone-' + tone : ''}">
      <div class="bt-head"><span class="bt-type">${b.legs.length > 1 ? `${b.legs.length}-leg parlay` : 'Single'}</span><span class="small bt-bk">${bookDot(b.book)}${esc(b.book || 'FanDuel')}</span>${st}<span class="bt-odds">${fmtOdds(b.odds)}</span></div>
      <div class="bt-legs">${legs}</div>
      <div class="bt-foot">${tail}<details class="bt-more"><summary aria-label="More">⋯</summary>
        <div class="row">${b.status === 'open' ? `<button type="button" class="ghost" data-bt-cashout="${esc(b.id)}">Cashed out…</button><button type="button" class="ghost" data-bt-status="${esc(b.id)}:void">Void</button>` : `<button type="button" class="ghost" data-bt-status="${esc(b.id)}:open">Reopen</button>`}
        <a class="btn ghost" href="#/bets/edit/${esc(b.id)}">Edit</a><button type="button" class="ghost" data-bt-delete="${esc(b.id)}">Delete</button>
        ${fdLink(b.fdLink) ? `<a class="btn ghost" href="${esc(fdLink(b.fdLink))}" target="_blank" rel="noopener">Open in ${linkBook(b.fdLink)}</a>` : ''}
        ${window.Friends?.active?.() ? `<button type="button" class="ghost" data-fr-send="${esc(b.id)}">Send to a friend</button><button type="button" class="ghost" data-bt-private="${esc(b.id)}">${b.private ? 'Show to friends' : 'Hide from friends'}</button>` : ''}</div></details></div>
      ${b.private && window.Friends?.active?.() ? '<p class="small">Hidden from friends.</p>' : ''}
      ${window.Friends?.reactsOn ? Friends.reactsOn(b.id) : ''}
    </div>`;
  }
  const when = (iso) => {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const today = new Date().toDateString() === d.toDateString();
    return `${today ? 'Today' : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  };

  /* ---------- stats ---------- */
  const marketOf = (b) => (b.legs.length > 1 ? 'Parlay' : { ml: 'Moneyline', spread: 'Spread', total: 'Total', prop: 'Player prop', other: 'Other' }[b.legs[0]?.market] || 'Other');
  function stats(done) {
    const graded = done.filter((b) => b.status !== 'void');
    const w = graded.filter((b) => b.status === 'won' || (b.status === 'cashout' && profit(b) > 0)).length;
    const l = graded.filter((b) => b.status === 'lost' || (b.status === 'cashout' && profit(b) < 0)).length;
    const p = graded.filter((b) => b.status === 'push').length;
    const staked = graded.reduce((t, b) => t + (+b.stake || 0), 0);
    const pr = graded.reduce((t, b) => t + profit(b), 0);
    return { n: graded.length, w, l, p, staked, profit: pr, roi: staked ? pr / staked : 0, winPct: w + l ? w / (w + l) : 0 };
  }
  function group(done, keyFn) {
    const m = new Map();
    for (const b of done) for (const k of [].concat(keyFn(b)).filter(Boolean)) { if (!m.has(k)) m.set(k, []); m.get(k).push(b); }
    return [...m.entries()].map(([k, bs]) => ({ k, ...stats(bs) })).sort((a, b) => b.profit - a.profit);
  }
  function statsView(allDone) {
    const range = statsRange;
    const since = range === '7' ? Date.now() - 7 * 864e5 : range === '30' ? Date.now() - 30 * 864e5 : 0;
    const done = allDone.filter((b) => (b.settled || b.created) >= since);
    const s = stats(done);
    if (!s.n) return `${rangeNav(range)}<div class="empty">No settled bets ${range === 'all' ? 'yet' : 'in this time'}. Stats appear once bets are settled.</div>`;
    const tile = (k, v, cls = '') => `<div class="bt-tile"><div class="small">${k}</div><div class="bt-big ${cls}">${v}</div></div>`;
    const table = (title, rows) => rows.length ? `<h3 class="bt-h">${title}</h3><div class="scroll"><table><thead><tr><th></th><th class="n">W-L-P</th><th class="n">Staked</th><th class="n">Profit</th><th class="n">ROI</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${esc(r.k)}</td><td class="n">${r.w}-${r.l}-${r.p}</td><td class="n">${money(r.staked)}</td><td class="n ${r.profit > 0 ? 'bt-up' : r.profit < 0 ? 'bt-down' : ''}">${signed(r.profit)}</td><td class="n">${(r.roi * 100).toFixed(1)}%</td></tr>`).join('')}</tbody></table></div>` : '';
    const sportLabel = (k) => S().sport(k)?.label || k;
    const teams = group(done.filter((b) => b.legs.length === 1 && ['ml', 'spread'].includes(b.legs[0].market) && b.legs[0].pick !== 'draw'), (b) => b.legs[0][b.legs[0].pick]?.full || b.legs[0][b.legs[0].pick]?.name);
    return `${rangeNav(range)}
      <div class="bt-tiles">${tile('Profit', signed(s.profit), s.profit > 0 ? 'bt-up' : s.profit < 0 ? 'bt-down' : '')}${tile('ROI', `${(s.roi * 100).toFixed(1)}%`)}${tile('Record', `${s.w}-${s.l}${s.p ? '-' + s.p : ''}`)}${tile('Win rate', `${(s.winPct * 100).toFixed(0)}%`)}${tile('Staked', money(s.staked))}${tile('Bets', s.n)}</div>
      ${chart(done)}
      ${table('By sport', group(done, (b) => (b.legs.length > 1 ? 'Parlays' : sportLabel(b.legs[0].sport))))}
      ${table('By bet type', group(done, marketOf))}
      ${teams.length ? table('Best teams to bet on', teams.slice(0, 5)) : ''}
      ${teams.length > 5 ? table('Worst teams to bet on', teams.slice(-5).reverse()) : ''}`;
  }
  let statsRange = 'all';
  const rangeNav = (r) => `<div class="seg bt-range">${[['all', 'All time'], ['30', '30 days'], ['7', '7 days']].map(([k, v]) => `<button type="button" class="${k === r ? 'on' : ''}" data-bt-range="${k}">${v}</button>`).join('')}</div>`;
  // Running profit over time.
  function chart(done) {
    const pts = [...done].sort((a, b) => (a.settled || a.created) - (b.settled || b.created));
    if (pts.length < 2) return '';
    let run = 0;
    const ys = [0, ...pts.map((b) => (run += profit(b)))];
    const W = 600, H = 160, pad = 8;
    const min = Math.min(...ys, 0), max = Math.max(...ys, 0), span = max - min || 1;
    const x = (i) => pad + (i / (ys.length - 1)) * (W - 2 * pad), y = (v) => pad + (1 - (v - min) / span) * (H - 2 * pad);
    const line = ys.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const last = ys[ys.length - 1];
    return `<h3 class="bt-h">Profit over time</h3><svg class="bt-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Running profit, now ${signed(last)}">
      <line x1="${pad}" x2="${W - pad}" y1="${y(0)}" y2="${y(0)}" class="bt-zero"/><polyline points="${line}" class="${last >= 0 ? 'up' : 'down'}"/></svg>`;
  }

  /* ---------- adding and editing ---------- */
  let draft = null;
  const blankLeg = (sport = 'nfl') => ({ id: uid(), sport, gameId: '', market: 'spread', pick: 'away', line: '', ou: 'over', odds: '', player: '', stat: '', label: '' });
  const blankBet = () => ({ id: null, stake: '', odds: '', book: 'FanDuel', legs: [blankLeg(S().lastSport?.() && S().sport(S().lastSport()) ? S().lastSport() : 'nfl')], ocr: '', note: '' });
  const games = {}; // sport → [game]

  async function formView(sportOrScan, gameId, editId) {
    if (editId) {
      const b = load().find((x) => x.id === editId);
      if (!b) return '<div class="empty">That bet is gone.</div>';
      if (!draft || draft.id !== editId) draft = JSON.parse(JSON.stringify({ ...b, ocr: '' }));
    } else if (!draft || draft.id) {
      draft = blankBet();
      if (sportOrScan && sportOrScan !== 'scan' && gameId) await prefillFromGame(draft.legs[0], sportOrScan, gameId);
    }
    await Promise.all([...new Set(draft.legs.map((l) => l.sport))].map(async (k) => { if (!games[k]) games[k] = await gameList(k).catch(() => []); }));
    await Promise.all(draft.legs.map(ensureGame));
    return formHtml();
  }
  // Make sure a leg's game is in the pick list (it may be older than the list's dates).
  async function ensureGame(l) {
    if (!l.gameId || (games[l.sport] || []).some((g) => g.id === l.gameId)) return;
    try {
      const g = gameState(await summary(l.sport, l.gameId, 60_000));
      if (g) (games[l.sport] ||= []).unshift({ id: l.gameId, date: g.date, state: g.state, away: g.away, home: g.home });
    } catch {}
  }
  async function prefillFromGame(l, sportKey, id) {
    l.sport = sportKey; l.gameId = id;
    try {
      const d = await summary(sportKey, id, 60_000);
      const g = gameState(d);
      Object.assign(l, { away: g.away, home: g.home, date: g.date });
      applyLine(l, lines(d));
      l.prefill = lines(d)?.provider || '';
    } catch {}
  }
  // Fills the line and odds for the leg's market from ESPN's line (only where the leg has none).
  function applyLine(l, ln) {
    if (!ln) return;
    if (l.market === 'spread' && ln.spreadHome != null) { l.line = l.pick === 'home' ? ln.spreadHome : -ln.spreadHome; l.odds = (l.pick === 'home' ? ln.spHome : ln.spAway) ?? -110; }
    else if (l.market === 'ml') l.odds = l.pick === 'home' ? ln.mlHome ?? '' : l.pick === 'away' ? ln.mlAway ?? '' : '';
    else if (l.market === 'total' && ln.total != null) { l.line = ln.total; l.odds = (l.ou === 'under' ? ln.underOdds : ln.overOdds) ?? -110; }
  }

  function formHtml() {
    const d = draft;
    const multi = d.legs.length > 1;
    const autoOdds = multi ? parlayOdds(d.legs) : null;
    const legHtml = d.legs.map((l, i) => {
      const sp = S().sport(l.sport) || S().SPORTS[0];
      const gs = games[l.sport] || [];
      const g = gs.find((x) => x.id === l.gameId);
      const opt = (v, t, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(t)}</option>`;
      const teamOpts = g ? opt('away', g.away.full || g.away.name, l.pick) + opt('home', g.home.full || g.home.name, l.pick) + (sp.kind === 'soccer' && l.market === 'ml' ? opt('draw', 'Draw', l.pick) : '') : '';
      const props = PROPS[sp.kind] || [];
      let detail = '';
      if (l.market === 'ml') detail = `<label>Pick<select data-bf="pick">${teamOpts}</select></label>`;
      else if (l.market === 'spread') detail = `<label>Team<select data-bf="pick">${teamOpts}</select></label><label>Line<input data-bf="line" inputmode="decimal" placeholder="-3.5" value="${esc(l.line === '' ? '' : fmtLine(l.line))}"></label>`;
      else if (l.market === 'total') detail = `<label>Over / under<select data-bf="ou">${opt('over', 'Over', l.ou)}${opt('under', 'Under', l.ou)}</select></label><label>Total<input data-bf="line" inputmode="decimal" placeholder="44.5" value="${esc(l.line)}"></label>`;
      else if (l.market === 'prop') detail = `<label class="wide">Player<input data-bf="player" placeholder="e.g. Drake Maye" value="${esc(l.player)}" list="bt-players-${esc(l.id)}" autocomplete="off"></label><datalist id="bt-players-${esc(l.id)}"></datalist>
        <label>Stat<select data-bf="stat">${opt('', 'Choose…', l.stat)}${props.map(([k, v]) => opt(k, v, l.stat)).join('')}</select></label>
        ${YES_NO.has(l.stat) ? '' : `<label>Over / under<select data-bf="ou">${opt('over', 'Over', l.ou)}${opt('under', 'Under', l.ou)}</select></label><label>Line<input data-bf="line" inputmode="decimal" placeholder="249.5" value="${esc(l.line)}"></label>`}`;
      else detail = `<label class="wide">What's the bet?<input data-bf="label" placeholder="e.g. First team to score: Chiefs" value="${esc(l.label)}"></label>`;
      return `<fieldset class="bt-legf" data-leg="${esc(l.id)}"><legend>${multi ? `Leg ${i + 1}` : 'The bet'}${multi ? ` <button type="button" class="ghost xbtn" data-bt-rmleg="${esc(l.id)}">Remove</button>` : ''}</legend>
        <div class="bt-grid">
          <label>Sport<select data-bf="sport">${S().SPORTS.map((s) => opt(s.key, s.label, l.sport)).join('')}</select></label>
          <label class="wide">Game<select data-bf="gameId">${opt('', gs.length ? 'Choose a game…' : 'No games found', l.gameId)}${gs.map((x) => opt(x.id, `${x.away.abbr || x.away.name} @ ${x.home.abbr || x.home.name} · ${when(x.date)}${x.state === 'post' ? ' (final)' : x.state === 'in' ? ' (live)' : ''}`, l.gameId)).join('')}</select></label>
          <label>Bet type<select data-bf="market">${opt('spread', 'Spread', l.market)}${opt('ml', 'Moneyline', l.market)}${opt('total', 'Total (over/under)', l.market)}${opt('prop', 'Player prop', l.market)}${opt('other', 'Other', l.market)}</select></label>
          ${detail}
          ${multi ? `<label>Leg odds<input data-bf="odds" inputmode="numeric" placeholder="-110" value="${esc(fmtOdds(l.odds))}"></label>` : ''}
        </div>
        ${l.prefill && !multi ? `<p class="small">Line filled in from ${esc(l.prefill)} via ESPN. Change it to match your ${esc(d.book || 'FanDuel')} bet slip.</p>` : ''}
      </fieldset>`;
    }).join('');
    const odds = d.odds !== '' && d.odds != null ? d.odds : multi ? autoOdds ?? '' : d.legs[0].odds ?? '';
    return `<p class="crumbs"><a href="#/bets">‹ Bets</a></p>
      <div class="band"><div><h1>${d.id ? 'Edit bet' : 'Add a bet'}</h1><p class="sub">Enter a bet you placed, or read it from a screenshot of your bet slip.</p></div></div>
      <form class="card bt-form" id="bt-form" data-bets>
        <div class="bt-scan">
          <label class="btn bt-filebtn">📷 Screenshot<input type="file" accept="image/*" id="bt-file" multiple hidden></label>
          <button type="button" class="btn ghost" data-bt-paste>📋 Paste a photo</button>
          <span class="small" id="bt-scan-msg">${esc(scanMsg)}</span>
        </div>
        ${d.ocr ? `<details class="small bt-ocr"><summary>What the app read from the screenshot</summary><pre>${esc(d.ocr)}</pre></details>` : ''}
        ${legHtml}
        <button type="button" class="ghost" data-bt-addleg>+ Add a leg (parlay)</button>
        <div class="bt-grid bt-money">
          <label>Stake ($)<input id="bt-stake" data-bm="stake" inputmode="decimal" placeholder="10.00" value="${esc(d.stake)}" required></label>
          <label>${multi ? 'Parlay odds' : 'Odds'}<input id="bt-odds" data-bm="odds" inputmode="numeric" placeholder="${multi && autoOdds ? fmtOdds(autoOdds) : '-110'}" value="${esc(fmtOdds(odds))}" required></label>
          <label>Sportsbook<input data-bm="book" value="${esc(d.book)}" list="bt-books"></label>
          <label class="wide">Bet share link (optional: FanDuel, DraftKings or Fanatics)<input id="bt-fdlink" data-bm="fdLink" inputmode="url" autocomplete="off" placeholder="In your sportsbook app: Share → Copy link, then paste" value="${esc(d.fdLink || '')}"></label>
          <datalist id="bt-books"><option>FanDuel</option><option>DraftKings</option><option>BetMGM</option><option>Caesars</option><option>ESPN BET</option><option>Fanatics</option></datalist>
          <div class="bt-towin small" id="bt-towin">${winLine(d.stake, odds)}</div>
        </div>
        <p class="err" role="alert" id="bt-err"></p>
        <div class="row"><button type="submit">${d.id ? 'Save changes' : 'Save bet'}</button><a class="btn ghost" href="#/bets" data-bt-cancel>Cancel</a></div>
      </form>`;
  }
  const winLine = (stake, odds) => (dec(odds) && +stake > 0 ? `To win <b>${money(toWin(stake, odds))}</b> · payout ${money(+stake * dec(odds))}` : 'Enter the stake and odds to see the payout.');
  const parseOdds = (s) => { s = String(s ?? '').trim().replace(/[−–—]/g, '-'); if (/^ev(en|n)?$/i.test(s)) return 100; const n = parseInt(s, 10); return isNaN(n) || Math.abs(n) < 100 ? '' : n; };
  const parseNum = (s) => { if (/^\s*(pk|pick)/i.test(String(s ?? ''))) return 0; const n = parseFloat(String(s ?? '').replace(/[−–—]/g, '-').replace(/[^0-9.+-]/g, '')); return isNaN(n) ? '' : n; };

  async function playersFor(l) {
    const list = document.getElementById(`bt-players-${l.id}`);
    if (!list || !l.gameId) return;
    const g = (games[l.sport] || []).find((x) => x.id === l.gameId);
    if (!g) return;
    const path = S().sport(l.sport).path;
    const names = [];
    await Promise.all([g.away.id, g.home.id].map(async (tid) => {
      try {
        const r = await getJSON(`${BASE}${path}/teams/${tid}/roster`, 600_000);
        const ath = r.athletes || [];
        for (const x of ath) { if (x.items) for (const p of x.items) names.push(p.displayName || p.fullName); else names.push(x.displayName || x.fullName); }
      } catch {}
    }));
    list.innerHTML = [...new Set(names.filter(Boolean))].sort().map((n) => `<option value="${esc(n)}">`).join('');
  }

  function legById(id) { return draft?.legs.find((l) => l.id === id); }
  async function onFieldChange(t) {
    const fs = t.closest('[data-leg]');
    if (t.dataset.bm) { draft[t.dataset.bm] = t.dataset.bm === 'odds' ? parseOdds(t.value) : t.dataset.bm === 'stake' ? parseNum(t.value) : t.value; updateWin(); return; }
    if (!fs) return;
    const l = legById(fs.dataset.leg), f = t.dataset.bf;
    if (!l || !f) return;
    if (f === 'odds') { l.odds = parseOdds(t.value); if (draft.legs.length > 1) { draft.odds = ''; rerenderForm(); } return; }
    if (f === 'line') { l.line = parseNum(t.value); return; }
    if (f === 'player' || f === 'label') { l[f] = t.value; return; }
    l[f] = t.value;
    if (f === 'sport') { l.gameId = ''; l.stat = ''; if (!games[l.sport]) games[l.sport] = await gameList(l.sport).catch(() => []); }
    if (f === 'gameId' || f === 'market' || f === 'pick' || f === 'ou') {
      const g = (games[l.sport] || []).find((x) => x.id === l.gameId);
      if (g) Object.assign(l, { away: g.away, home: g.home, date: g.date });
      if (f === 'market' && l.market === 'ml' && l.pick === 'draw' && S().sport(l.sport)?.kind !== 'soccer') l.pick = 'away';
      // Fresh ESPN line for the new choice (still editable).
      if (l.gameId && ['spread', 'ml', 'total'].includes(l.market) && f !== 'ou' || (f === 'ou' && l.market === 'total')) {
        try { const d = await summary(l.sport, l.gameId, 60_000); applyLine(l, lines(d)); l.prefill = lines(d)?.provider || ''; if (draft.legs.length === 1) draft.odds = ''; } catch {}
      }
    }
    rerenderForm();
  }
  function rerenderForm() {
    const form = document.getElementById('bt-form');
    if (!form) return;
    const y = window.scrollY;
    const wrap = document.createElement('div');
    wrap.innerHTML = formHtml();
    form.replaceWith(wrap.querySelector('#bt-form'));
    window.scrollTo(0, y);
    draft.legs.filter((l) => l.market === 'prop').forEach(playersFor);
  }
  function updateWin() {
    const el = document.getElementById('bt-towin');
    if (!el) return;
    const odds = draft.odds !== '' ? draft.odds : draft.legs.length > 1 ? parlayOdds(draft.legs) : draft.legs[0].odds;
    el.innerHTML = winLine(draft.stake, odds);
  }
  // What's missing before a bet can be saved, or '' when it's complete.
  function problem(d, stake, odds) {
    if (!(stake > 0)) return 'Enter how much you bet.';
    if (!odds) return 'Enter the odds, like -110 or +150.';
    if (String(d.fdLink || '').trim() && !fdLink(d.fdLink)) return 'That isn\'t a FanDuel, DraftKings or Fanatics link. In the app, open the bet, tap Share, then Copy link.';
    for (const [i, l] of d.legs.entries()) {
      const n = d.legs.length > 1 ? `Leg ${i + 1}: ` : '';
      if (l.market !== 'other' && !l.gameId) return `${n}choose the game.`;
      if (['spread', 'total'].includes(l.market) && l.line === '') return `${n}enter the line.`;
      if (l.market === 'prop' && (!l.player || !l.stat)) return `${n}enter the player and stat.`;
      if (l.market === 'prop' && !YES_NO.has(l.stat) && l.line === '') return `${n}enter the line.`;
      if (l.market === 'other' && !l.label) return `${n}describe the bet.`;
    }
    return '';
  }
  function store1(d, stake, odds) {
    const legs = d.legs.map(({ prefill, ...l }) => { void prefill; return { ...l, result: l.result || null }; });
    const bet = { id: d.id || uid(), created: d.created || Date.now(), stake, odds, book: d.book || 'FanDuel', legs, status: d.status || 'open' };
    if (fdLink(d.fdLink)) bet.fdLink = fdLink(d.fdLink);
    if (d.private) bet.private = true;
    if (d.settled && bet.status !== 'open') bet.settled = d.settled;
    if (d.cashout != null && bet.status === 'cashout') bet.cashout = d.cashout;
    if (bet.status === 'open') { const s = settle(bet); if (s !== 'open') { bet.status = s; bet.settled = Date.now(); } }
    const list = load().filter((x) => x.id !== bet.id);
    list.push(bet);
    save(list);
  }
  function submit() {
    const d = draft, err = (m) => { const e = document.getElementById('bt-err'); if (e) e.textContent = m; };
    const stake = parseNum(document.getElementById('bt-stake')?.value);
    const odds = parseOdds(document.getElementById('bt-odds')?.value) || (d.legs.length > 1 ? parlayOdds(d.legs) : '');
    const p = problem(d, stake, odds);
    if (p) return err(p);
    store1(d, stake, odds);
    const fromBatch = d.batchId;
    draft = null; scanMsg = '';
    if (fromBatch) { batch = batch.filter((x) => x.id !== fromBatch); if (batch.length) { location.hash = '#/bets/batch'; return; } }
    location.hash = '#/bets/open';
  }

  /* ---------- several screenshots at once ---------- */
  let batch = [], batchMsg = '';
  const readyOdds = (d) => d.odds || (d.legs.length > 1 ? parlayOdds(d.legs) : d.legs[0]?.odds) || '';
  async function readMany(srcs) {
    batch = [];
    batchMsg = `Reading ${srcs.length} screenshots…`;
    if (location.hash !== '#/bets/batch') location.hash = '#/bets/batch'; else rerender();
    for (const [i, src] of srcs.entries()) {
      batchMsg = `Reading screenshot ${i + 1} of ${srcs.length}…`;
      drawBatch();
      try {
        const { parsed, text } = await parseImage(src);
        const d = { ...blankBet(), id: null, batchId: uid(), ocr: text.trim() };
        if (parsed.legs.length) { d.legs = parsed.legs; await Promise.all(d.legs.map(async (l) => { if (!games[l.sport]) games[l.sport] = await gameList(l.sport).catch(() => []); })); }
        d.stake = parsed.stake || ''; d.odds = parsed.odds || ''; if (parsed.book) d.book = parsed.book;
        batch.push({ id: d.batchId, d, found: parsed.legs.length > 0 });
      } catch (e) {
        batch.push({ id: uid(), d: { ...blankBet(), batchId: null }, found: false, err: e.message });
      }
      drawBatch();
    }
    batchMsg = '';
    drawBatch();
  }
  function drawBatch() {
    const el = document.getElementById('bt-batch');
    if (el) el.innerHTML = batchHtml();
  }
  function batchHtml() {
    const items = batch.map((x) => {
      const d = x.d, odds = readyOdds(d), p = x.found ? problem(d, +d.stake, odds) : 'Couldn\'t find a bet in this screenshot.';
      return `<div class="card bt-bi ${p ? 'todo' : 'ok'}"><div class="bt-l1"><b>${x.found ? esc(d.legs.length > 1 ? `${d.legs.length}-leg parlay` : legText(d.legs[0])) : 'Screenshot'}</b> ${odds ? `<span class="small">${fmtOdds(odds)}</span>` : ''}</div>
        ${x.found && d.legs.length > 1 ? `<div class="small">${d.legs.map((l) => esc(legText(l))).join(' · ')}</div>` : ''}
        <div class="small">${d.stake ? `Stake ${money(+d.stake)}` : 'No stake read'}${p ? ` · <span class="inj">${esc(p)}</span>` : ' · Ready'}</div>
        <div class="bt-acts">${x.found ? `<button type="button" class="ghost" data-bt-batch="edit:${esc(x.id)}">${p ? 'Fix and save' : 'Edit'}</button>` : ''}${!p ? `<button type="button" data-bt-batch="save:${esc(x.id)}">Save</button>` : ''}<button type="button" class="ghost" data-bt-batch="drop:${esc(x.id)}">Skip</button></div></div>`;
    }).join('');
    const ready = batch.filter((x) => x.found && !problem(x.d, +x.d.stake, readyOdds(x.d)));
    return `${batchMsg ? `<p class="note">${esc(batchMsg)}</p>` : ''}${items || (batchMsg ? '' : '<div class="empty">Nothing left to review.</div>')}
      ${ready.length > 1 && !batchMsg ? `<button type="button" data-bt-batch="all">Save all ${ready.length} ready bets</button>` : ''}`;
  }
  function batchView() {
    return `<p class="crumbs"><a href="#/bets">‹ Bets</a></p><div class="band"><div><h1>Review bets</h1><p class="sub">Bets read from your screenshots. Check each one before saving.</p></div></div>
      <div id="bt-batch">${batchHtml()}</div>`;
  }
  function batchAction(act, id) {
    const x = batch.find((y) => y.id === id);
    if (act === 'all') {
      for (const y of [...batch]) if (y.found && !problem(y.d, +y.d.stake, readyOdds(y.d))) { store1(y.d, +y.d.stake, readyOdds(y.d)); batch = batch.filter((z) => z !== y); }
    } else if (act === 'save' && x) { store1(x.d, +x.d.stake, readyOdds(x.d)); batch = batch.filter((z) => z !== x); }
    else if (act === 'drop' && x) batch = batch.filter((z) => z !== x);
    else if (act === 'edit' && x) { draft = x.d; scanMsg = ''; location.hash = '#/bets/new'; return; }
    if (!batch.length) { location.hash = '#/bets/open'; return; }
    drawBatch();
  }

  /* ---------- reading a screenshot ---------- */
  let scanMsg = '', ocrWorker = null;
  const OCR_BASE = new URL('vendor/ocr/', location.href).href;
  async function ocr(image, mode) {
    if (!window.Tesseract) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = OCR_BASE + 'tesseract.min.js'; s.onload = res; s.onerror = () => rej(new Error('Couldn\'t load the screenshot reader.')); document.head.appendChild(s); });
    if (!ocrWorker) {
      ocrWorker = await window.Tesseract.createWorker('eng', 1, {
        workerPath: OCR_BASE + 'worker.min.js', corePath: OCR_BASE + 'tesseract-core-simd-lstm.wasm.js', langPath: OCR_BASE.replace(/\/$/, ''), workerBlobURL: false, gzip: true,
        logger: (m) => { if (m.status === 'recognizing text') setScan(`Reading the screenshot… ${Math.round(m.progress * 100)}%`); },
      });
    }
    // Phone screenshots are tall and narrow; a larger, grayscale copy reads more reliably.
    const { data } = await ocrWorker.recognize(await prep(image, mode));
    return data.text || '';
  }
  async function prep(src, mode) {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That file isn\'t an image.')); i.src = src; });
    // mode 'top': just the banner across the top, where shared bets put the parlay's odds.
    const sh = mode === 'top' ? Math.round(img.height * 0.16) : img.height;
    const scale = mode === 'top' ? 2 : img.width < 1000 ? 2 : 1;
    const c = document.createElement('canvas');
    c.width = img.width * scale; c.height = sh * scale;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0, img.width, sh, 0, 0, c.width, c.height);
    const px = x.getImageData(0, 0, c.width, c.height), a = px.data;
    // Grayscale, then flip dark-mode screenshots to dark text on light.
    let sum = 0;
    for (let i = 0; i < a.length; i += 4) { const g = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2]; a[i] = a[i + 1] = a[i + 2] = g; sum += g; }
    if (mode !== 'keep' && sum / (a.length / 4) < 110) for (let i = 0; i < a.length; i += 4) a[i] = a[i + 1] = a[i + 2] = 255 - a[i];
    x.putImageData(px, 0, 0);
    return c.toDataURL('image/png');
  }
  function setScan(m) { scanMsg = m; const el = document.getElementById('bt-scan-msg'); if (el) el.textContent = m; }
  async function parseImage(src) {
    if (typeof WebAssembly !== 'object') throw new Error('This phone can\'t read screenshots. Enter the bet by hand.');
    let text = await ocr(src);
    // Shared bets put the parlay's odds in a colored banner the full read can skip: read it alone.
    if (!/(parlay|\bleg|same\s*game|sgp)[^\n]*[+\-−–]\d{3,5}/i.test(text)) {
      const top = await ocr(src, 'top').catch(() => '');
      if (/(parlay|\bleg|same\s*game|sgp)/i.test(top) && ODDS_RE.test(` ${top} `)) text = top.trim() + '\n' + text;
    }
    setScan('Matching teams and games…');
    return { parsed: await parseSlip(text), text };
  }
  async function readImage(src) {
    if (!draft) draft = blankBet();
    try {
      if (typeof WebAssembly !== 'object') throw new Error('This phone can\'t read screenshots. Enter the bet by hand.');
      setScan('Getting the screenshot reader ready…');
      const { parsed, text } = await parseImage(src);
      draft.ocr = text.trim();
      if (parsed.legs.length) {
        draft.legs = parsed.legs;
        await Promise.all(draft.legs.map(async (l) => { if (!games[l.sport]) games[l.sport] = await gameList(l.sport).catch(() => []); await ensureGame(l); }));
      }
      if (parsed.stake) draft.stake = parsed.stake;
      draft.odds = parsed.odds || '';
      if (parsed.book) draft.book = parsed.book;
      const missing = parsed.legs.filter((l) => !l.gameId && l.market !== 'other').length;
      scanMsg = !parsed.legs.length ? 'Couldn\'t find a bet in that screenshot. Enter it below, or try a closer crop of the bet slip.'
        : `Read ${parsed.legs.length > 1 ? `${parsed.legs.length} legs` : 'the bet'}. ${missing ? `Pick the game for ${missing === 1 ? 'one leg' : `${missing} legs`}, then check` : 'Check'} everything${parsed.stake ? '' : ', add your stake,'} before saving.`;
    } catch (e) {
      scanMsg = e.message || 'Couldn\'t read that screenshot.';
    }
    if (/^#\/bets\/(new|scan|edit)/.test(location.hash)) rerenderForm(); else { location.hash = '#/bets/new'; }
  }

  // A bet slip image copied in another app (FanDuel's Share → Copy, or a copied screenshot).
  async function pasteImage() {
    const none = 'No copied photo found. In FanDuel, tap Share on the bet, then Copy (or copy a screenshot), and try again.';
    if (native?.clipboardImage) {
      setScan('Getting the copied photo…');
      let img = '';
      try { img = native.clipboardImage(); } catch {}
      return img ? readImage(img) : setScan(none);
    }
    try {
      if (!navigator.clipboard?.read) throw new Error();
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (!type) continue;
        const blob = await item.getType(type);
        const url = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
        return readImage(url);
      }
      const text = await navigator.clipboard.readText?.().catch(() => '');
      if (fdLink(text)) { draft.fdLink = fdLink(text); const i = document.getElementById('bt-fdlink'); if (i) i.value = draft.fdLink; return setScan(`Added the ${linkBook(draft.fdLink)} link. Fill in the picks, or copy the bet's photo and paste that too.`); }
      setScan(none);
    } catch {
      setScan('This browser won\'t share copied photos. Save the photo and use 📷 Screenshot instead.');
    }
  }

  /* ---------- turning bet-slip text into bets ---------- */
  // Team names by sport, for matching what the screenshot says.
  const teamIndex = {};
  async function teamsFor(k) {
    if (teamIndex[k]) return teamIndex[k];
    const list = (await S().teams(k).catch(() => [])) || [];
    return (teamIndex[k] = list.map((t) => {
      const full = t.full || t.displayName || '', name = t.name || t.shortDisplayName || '';
      // The nickname: "Philadelphia Eagles" → "Eagles" (pro teams' short names usually are already).
      const nick = full.includes(' ') ? full.split(' ').slice(-1)[0] : '';
      return { sport: k, id: String(t.id), full, name, nick: nick !== name ? nick : '', abbr: t.abbreviation || '' };
    }));
  }
  const PRO = ['nfl', 'nba', 'nhl', 'mlb', 'epl', 'mls'];
  const COLLEGE = ['cfb', 'cbb'];
  function findTeams(text, all) {
    const hits = [];
    const low = ' ' + text.toLowerCase().replace(/[^a-z0-9&.' ]/g, ' ').replace(/\s+/g, ' ') + ' ';
    for (const t of all) {
      const names = [[t.full, 3], [t.name, 2], [t.nick, 1]].filter(([n]) => n && n.length > 2);
      for (const [n, w] of names) {
        const i = low.indexOf(' ' + n.toLowerCase() + ' ');
        if (i >= 0) { hits.push({ t, at: i, len: n.length, w }); break; }
      }
      if (t.abbr && t.abbr.length >= 2 && new RegExp(`(^|[^A-Z])${t.abbr}([^A-Z]|$)`).test(text)) hits.push({ t, at: 999, len: t.abbr.length, w: 0 });
    }
    // Longest, most specific names win; one team per spot in the text.
    hits.sort((a, b) => b.w - a.w || b.len - a.len);
    const taken = [], out = [];
    for (const h of hits) {
      if (h.at !== 999 && taken.some(([s, e]) => h.at < e && h.at + h.len > s)) continue;
      if (h.at !== 999) taken.push([h.at, h.at + h.len]);
      if (!out.some((x) => x.t.sport === h.t.sport && x.t.id === h.t.id)) out.push(h);
    }
    return out.sort((a, b) => a.at - b.at).map((h) => ({ ...h.t, hitLen: h.len }));
  }
  const STAT_WORDS = [
    [/passing\s*(yds|yards)|pass\s*yds/i, 'passYds'], [/passing\s*(tds?|touchdowns)/i, 'passTD'], [/pass\s*completions|completions/i, 'completions'], [/pass(ing)?\s*attempts/i, 'passAtt'],
    [/rush(ing)?\s*\+\s*rec(eiving)?\s*(yds|yards)/i, 'rushRecYds'], [/rushing\s*(yds|yards)|rush\s*yds/i, 'rushYds'], [/rushing\s*attempts|carries/i, 'rushAtt'],
    [/receiving\s*(yds|yards)|rec\s*yds/i, 'recYds'], [/receptions|total\s*catches/i, 'receptions'], [/interceptions\s*thrown/i, 'ints'],
    [/(any\s*time|anytime)\s*(td|touchdown)|to\s*score\s*(a\s*)?(td|touchdown)/i, 'anyTD'], [/kicking\s*points/i, 'kickPts'],
    [/pts\s*\+\s*reb\s*\+\s*ast|points?\s*\+\s*rebounds\s*\+\s*assists|\bpra\b/i, 'pra'], [/points?\s*\+\s*rebounds|pts\s*\+\s*reb/i, 'pr'], [/points?\s*\+\s*assists|pts\s*\+\s*ast/i, 'pa'], [/rebounds\s*\+\s*assists|reb\s*\+\s*ast/i, 'ra'],
    [/made\s*threes|3-?pt|three\s*point|threes/i, 'threes'], [/rebounds|\breb\b/i, 'reb'], [/assists|\bast\b/i, 'ast'], [/steals/i, 'stl'], [/blocks/i, 'blk'], [/turnovers/i, 'tov'],
    [/shots\s*on\s*goal|\bsog\b/i, 'shots'], [/(any\s*time|anytime)\s*goal\s*scorer|to\s*score\s*a\s*goal/i, 'anyGoal'], [/saves/i, 'saves'],
    [/hits\s*\+\s*runs\s*\+\s*rbis?/i, 'hrr'], [/home\s*runs?|to\s*hit\s*a\s*hr/i, 'hr'], [/\brbis?\b/i, 'rbi'], [/strikeouts|\bks\b/i, 'ks'], [/\bhits\b/i, 'hits'], [/\bruns\b/i, 'runs'], [/walks/i, 'bb'],
    [/\bpoints\b|\bpts\b/i, 'pts'], [/\bgoals\b/i, 'goals'],
  ];
  const ODDS_RE = /(?:^|[\s(])([+\-−–]\d{3,5}|EVEN|EVN)(?=$|[\s)])/i;
  const BOOKS = [['fanduel', 'FanDuel'], ['draftkings', 'DraftKings'], ['betmgm', 'BetMGM'], ['caesars', 'Caesars'], ['espn bet', 'ESPN BET'], ['fanatics', 'Fanatics']];

  async function parseSlip(text) {
    const raw = text.split(/\n/).map((s) => s.replace(/[|]/g, ' ').replace(/\s+/g, ' ').trim()
      .replace(/^[^A-Za-z0-9+\-−–$]+/, '').replace(/^\d{1,2}[.)]\s+(?=[A-Z])/, '') // stray marks the reader picks up from icons
      .replace(/^(?![A-Z]{2,}\s)\S{1,4}\s+(?=(?:[A-Z]{2,}\s+){1,}[A-Z]{2,}$)/, '') // "Cre ANY TIME TOUCHDOWN SCORER"
      .replace(/\s(?:lll|Ill|IIl|lIl|1ll)(?=\s|$)/, ' III').replace(/\s(?:ll|Il|lI)(?=\s|$)/, ' II')).filter(Boolean);
    // "James Cook" over "ANY TIME TOUCHDOWN SCORER": one selection.
    const YES_LINE = /^(any\s*time|anytime|first|1st|last)\s*(td|touchdown|goal)\s*(scorer)?$|^to\s*score(\s*a)?\s*(td|touchdown|goal)$/i;
    const NAME_LINE = /^[A-Z][A-Za-z.'’-]+(\s[A-Z][A-Za-z.'’-]+){1,3}$/;
    // The player's name in a line with icon marks around it ("We D'Andre Swift ®", "40% Luther Burden III ®").
    const nameIn = (s) => {
      const ms = s.match(/[A-Z][A-Za-z.'’-]*[a-z][A-Za-z.'’-]*(?:\s(?:[A-Z][A-Za-z.'’-]+|III|II|IV|Jr\.?|Sr\.?)){1,3}/g) || [];
      let n = ms.sort((x, y) => y.length - x.length)[0] || '';
      if (/^[A-Z][a-z]\s/.test(n) && n.split(' ').length > 2) n = n.slice(3); // a stray "We" or "Or" before the name
      return n;
    };
    const STAT_PHRASE = /(any\s*time|anytime)\s*(td|touchdown|goal)|over\s*\d|under\s*\d/i;
    const lines = [];
    for (let i = 0; i < raw.length; i++) {
      // A summary of the picks on one line ("James Cook Any Time Touchdown Scorer, Josh Allen Any…"): the legs follow.
      if (STAT_PHRASE.test(raw[i]) && (/,/.test(raw[i]) || /(\.\.\.|…)$/.test(raw[i]))) continue;
      if (YES_LINE.test(raw[i + 1] || '') && nameIn(raw[i])) { lines.push(`${nameIn(raw[i])} ${raw[i + 1]}`); i++; continue; }
      // A jersey number or icon read as its own line can sit between the name and the pick.
      if (YES_LINE.test(raw[i + 2] || '') && nameIn(raw[i]) && !/[a-z]{3}/i.test(raw[i + 1])) { lines.push(`${nameIn(raw[i])} ${raw[i + 2]}`); i += 2; continue; }
      if (YES_LINE.test(raw[i]) || (!/[a-z]{3}/i.test(raw[i]) && YES_LINE.test(raw[i + 1] || ''))) continue; // a pick whose name wasn't read: don't guess
      lines.push(raw[i]);
    }
    const full = lines.join('\n');
    const lowFull = full.toLowerCase();
    const out = { legs: [], stake: '', odds: '', book: '' };
    out.book = (BOOKS.find(([k]) => lowFull.replace(/\s/g, '').includes(k.replace(/\s/g, ''))) || [])[1] || '';
    const money = (re) => { const m = full.match(re); return m ? parseFloat(m[1].replace(/,/g, '')) : ''; };
    out.stake = money(/(?:total\s*)?(?:wager|stake|risk|bet\s*amount|wagered)\s*:?\s*\$\s?([\d,]+(?:\.\d{1,2})?)/i) || money(/\$\s?([\d,]+(?:\.\d{2})?)[ \t]*(?:total[ \t]*)?(?:wager|stake|bet(?![ \t]*id)\b)/i);
    let payout = money(/(?:to\s*win|potential\s*(?:win|payout)|total\s*payout|payout|returns?)\s*:?\s*\$\s?([\d,]+(?:\.\d{1,2})?)/i);
    // FanDuel's My Bets: "$4.85   $59.70" over "TOTAL CHARGED: $5.00   TOTAL PAYOUT". The first is the wager.
    const li = lines.findIndex((s, i) => i > 0 && /charged|wager|stake/i.test(s) && /payout|to\s*win/i.test(s) && /^\$\s?[\d,]+\.\d{2}\s+\$\s?[\d,]+\.\d{2}$/.test(lines[i - 1]));
    if (li > 0) { const [a, b] = lines[li - 1].match(/[\d,]+\.\d{2}/g).map((x) => parseFloat(x.replace(/,/g, ''))); out.stake = a; payout = b; }
    const isParlay = /parlay|\b\d+\s*leg|same\s*game|\bsgp\b/i.test(full);

    const all = (await Promise.all([...PRO, ...COLLEGE].map(teamsFor))).flat();
    const pro = all.filter((t) => PRO.includes(t.sport));

    // A new leg starts on a line that names a selection: odds, a spread, Over/Under, or "50+".
    const isSel = (s) => /(any\s*time|anytime)\s*(td|touchdown|goal)/i.test(s) || ODDS_RE.test(` ${s} `) || /^(over|under|o|u)\s*\d/i.test(s) || /\b(over|under)\s+\d/i.test(s) || /\s[+\-−–]\d{1,2}(\.5)?(\s|$)/.test(` ${s} `) || /\d+\+\s*(yds|yards|pts|points|rec|receptions|reb|ast)/i.test(s);
    const blocks = [];
    const MATCHUP = /\s(@|at|vs\.?|v)\s/i;
    let lastMatchup = '';
    for (const s of lines) {
      if (MATCHUP.test(s) && !isSel(s)) lastMatchup = s;
      if (/^(\d+\s*leg|parlay|same\s*game|sgp)/i.test(s) && ODDS_RE.test(` ${s} `)) { out.odds ||= oddsOf(s); continue; }
      if (/wager|stake|payout|to\s*win|bet\s*id|placed|cash\s*out/i.test(s)) { if (!out.odds && /odds/i.test(s)) out.odds = oddsOf(s); continue; }
      if (isSel(s) && !/^@|^at\s/i.test(s)) blocks.push({ sel: s, ctx: [], shared: lastMatchup });
      else if (blocks.length) blocks[blocks.length - 1].ctx.push(s);
    }
    for (const b of blocks) {
      // A same game parlay names the game once, above its legs.
      if (b.shared && !b.ctx.some((x) => MATCHUP.test(x))) b.ctx.push(b.shared);
      const leg = await legFrom(b, all, pro);
      if (leg) out.legs.push(leg);
    }
    if (out.legs.length === 1 && !out.odds) out.odds = out.legs[0].odds || '';
    if (out.legs.length > 1 && !out.odds) out.odds = parlayOdds(out.legs) || '';
    if (!out.odds && out.stake && payout) {
      // "To win" or "payout" gives the odds when the slip doesn't show them.
      const win = payout > out.stake * 1.01 && /payout|returns?/i.test(full) ? payout - out.stake : payout;
      out.odds = amFromDec(1 + win / out.stake) || '';
    }
    void isParlay;
    return out;
  }
  const oddsOf = (s) => { const m = ` ${s} `.match(ODDS_RE); return m ? parseOdds(m[1]) : ''; };

  async function legFrom(b, all, pro) {
    const ctx = b.ctx.join(' ');
    const text = `${b.sel} ${ctx}`;
    const leg = blankLeg();
    leg.odds = oddsOf(b.sel) || oddsOf(ctx);
    const selNoOdds = b.sel.replace(ODDS_RE, ' ').trim();
    // Which game: a matchup line ("Patriots @ Chiefs"), else any team named.
    const matchup = b.ctx.find((s) => /\s(@|at|vs\.?|v)\s/i.test(s)) || '';
    let teams = findTeams(matchup || text, pro);
    if (teams.length < (matchup ? 2 : 1)) teams = findTeams(matchup || text, all);
    // Teams from one sport: the sport with the most, then the longest, names matched ("Philadelphia Eagles" beats "Philadelphia").
    const sameSport = (ts) => { const by = {}; for (const t of ts) (by[t.sport] ||= []).push(t); const score = (g) => g.length * 1000 + g.reduce((n, t) => n + (t.hitLen || 0), 0); return Object.values(by).sort((x, y) => score(y) - score(x))[0] || []; };
    teams = sameSport(teams);
    const selTeams = findTeams(selNoOdds, teams.length ? teams : pro);
    const pickTeam = selTeams[0] || null;
    // Market
    const lowT = text.toLowerCase();
    const ou = b.sel.match(/\b(over|under|o|u)\s*(\d+(?:\.\d)?)/i);
    const plus = b.sel.match(/(\d+)\+/);
    const stat = (STAT_WORDS.find(([re]) => re.test(text)) || [])[1];
    const spread = ` ${selNoOdds} `.match(/\s([+\-−–]\d{1,2}(?:\.5)?)(?=\s)/);
    const playerName = (selNoOdds.split(/\s(over|under|o\d|u\d|\d+\+|to\s+score|any\s*time|first|1st|last)\b/i)[0] || '').trim();
    const looksPlayer = /^[A-Z][A-Za-z.'’-]+(\s[A-Z][A-Za-z.'’-]+){1,3}$/.test(playerName) && !findTeams(playerName, all).length;
    if (stat && (looksPlayer || /player|prop/i.test(lowT))) {
      Object.assign(leg, { market: 'prop', player: playerName, stat, ou: ou && /^u/i.test(ou[1]) ? 'under' : 'over', line: ou ? +ou[2] : plus ? +plus[1] - 0.5 : '' });
    } else if (/total|over|under/i.test(lowT) && ou) {
      Object.assign(leg, { market: 'total', ou: /^u/i.test(ou[1]) ? 'under' : 'over', line: +ou[2] });
    } else if (/spread|run\s*line|puck\s*line|handicap/i.test(lowT) || (spread && pickTeam && !/moneyline/i.test(lowT))) {
      Object.assign(leg, { market: 'spread', line: spread ? parseNum(spread[1]) : '' });
    } else if (pickTeam || /moneyline|to\s*win|\bml\b/i.test(lowT)) {
      leg.market = 'ml';
    } else if (/draw|tie/i.test(selNoOdds)) {
      Object.assign(leg, { market: 'ml', pick: 'draw' });
    } else if (stat && playerName) {
      Object.assign(leg, { market: 'prop', player: playerName, stat, ou: 'over', line: plus ? +plus[1] - 0.5 : ou ? +ou[2] : '' });
    } else {
      Object.assign(leg, { market: 'other', label: b.sel });
    }
    // Find the game on ESPN.
    const t0 = pickTeam || teams[0];
    if (t0) {
      leg.sport = t0.sport;
      const gs = (games[t0.sport] ||= await gameList(t0.sport).catch(() => []));
      const others = teams.filter((t) => t.id !== t0.id).map((t) => t.id);
      const cands = gs.filter((g) => [g.away.id, g.home.id].includes(t0.id) && (!others.length || others.some((o) => [g.away.id, g.home.id].includes(o))));
      const g = cands.find((x) => x.state !== 'post') || cands[0];
      if (g) {
        Object.assign(leg, { gameId: g.id, away: g.away, home: g.home, date: g.date });
        if (pickTeam && (leg.market === 'ml' || leg.market === 'spread') && leg.pick !== 'draw') leg.pick = g.home.id === pickTeam.id ? 'home' : 'away';
      }
    } else if (leg.market === 'prop') {
      leg.sport = { pts: 'nba', reb: 'nba', ast: 'nba', threes: 'nba', pra: 'nba', pr: 'nba', pa: 'nba', ra: 'nba', stl: 'nba', blk: 'nba', tov: 'nba', shots: 'nhl', anyGoal: 'nhl', saves: 'nhl', goals: 'nhl', hits: 'mlb', runs: 'mlb', rbi: 'mlb', hr: 'mlb', hrr: 'mlb', ks: 'mlb', bb: 'mlb' }[leg.stat] || 'nfl';
    }
    return leg;
  }

  /* ---------- a game page's bets ---------- */
  function forGame(sportKey, id) {
    const mine = load().filter((b) => b.legs.some((l) => l.sport === sportKey && l.gameId === String(id)));
    const add = `<a class="btn ghost bt-track" href="#/bets/new/${esc(sportKey)}/${esc(id)}">+ Track a bet</a>`;
    if (!mine.length) return `<div class="bt-game">${add}</div>`;
    return `<div class="bt-game"><span class="small">Your bets on this game:</span> ${mine.map((b) => `<a class="bt-chip ${b.status}" href="#/bets/${b.status === 'open' ? 'live' : 'settled'}" data-bt-jump>${esc(b.legs.length > 1 ? `${b.legs.length}-leg parlay` : legText(b.legs[0]))}</a>`).join('')} ${add}</div>`;
  }
  // "Your bets on this game", at the bottom of a game page (every tab): each bet with its picks in this game
  // (live status and progress bars) and the rest of a parlay's picks.
  function gameSection(sportKey, id, d) {
    const here = (l) => l.sport === sportKey && l.gameId === String(id);
    const mine = load().filter((b) => b.legs.some(here)).sort((x, y) => (x.status === 'open' ? 0 : 1) - (y.status === 'open' ? 0 : 1) || y.created - x.created);
    if (!mine.length) return '';
    const cards = mine.map((b) => {
      const legs = b.legs.map((l) => {
        if (here(l)) {
          const e = d ? evalLeg(l, d) : null;
          const res = l.result || e?.result;
          const notYet = !res && e?.standing === 'lose' && e.state === 'in' && l.market === 'prop' && (YES_NO.has(l.stat) || l.ou !== 'under');
          const badge = res ? `<span class="bt-badge ${res}">${res === 'won' ? 'Won' : res === 'lost' ? 'Lost' : 'Push'}</span>`
            : !e || e.state === 'pre' ? '' : `<span class="bt-badge ${e.standing === 'win' ? 'win' : e.standing === 'lose' && !notYet ? 'lose' : ''}">${e.standing === 'win' ? 'Winning' : notYet ? 'Not yet' : e.standing === 'lose' ? 'Losing' : 'Live'}</span>`;
          return `<div class="bt-leg"><div class="bt-l1"><b>${esc(legText(l))}</b>${l.odds && b.legs.length > 1 ? ` <span class="small">${fmtOdds(l.odds)}</span>` : ''} ${badge}</div>
            ${e?.text && !res ? `<span class="small bt-txt">${esc(e.text)}</span>` : e?.state === 'pre' && e.g ? `<span class="small bt-txt">Starts ${esc(when(e.g.date))}</span>` : ''}${res ? '' : bar(l, e)}</div>`;
        }
        const res = l.result;
        const other = l.gameId ? `<a class="small tlink" href="#/game/${esc(l.sport)}/${esc(l.gameId)}">${esc(l.away?.abbr || l.away?.name || '')} @ ${esc(l.home?.abbr || l.home?.name || '')}${l.date && !res ? ` · ${esc(when(l.date))}` : ''}</a>` : '';
        return `<div class="bt-leg bt-other"><div class="bt-l1"><span>${esc(legText(l))}</span>${res ? ` <span class="bt-badge ${res}">${res === 'won' ? 'Won' : res === 'lost' ? 'Lost' : 'Push'}</span>` : ''}</div>${other}</div>`;
      }).join('');
      const p = profit(b);
      const tail = b.status === 'open' ? `Stake ${money(b.stake)} · to win ${money(toWin(b.stake, b.odds))}`
        : `Stake ${money(b.stake)} · <b class="${p > 0 ? 'bt-up' : p < 0 ? 'bt-down' : ''}">${b.status === 'push' || b.status === 'void' ? 'Push, stake back' : signed(p)}</b>`;
      const st = b.status === 'open' ? '' : `<span class="bt-badge ${b.status}">${{ won: 'Won', lost: 'Lost', push: 'Push', void: 'Void', cashout: 'Cashed out' }[b.status]}</span>`;
      return `<div class="card bt"><div class="bt-head"><span class="small">${b.legs.length > 1 ? `${b.legs.length}-leg parlay` : 'Single'} · ${esc(b.book || 'FanDuel')}${b.legs.length > 1 ? ` · ${b.legs.filter(here).length} in this game` : ''}</span><span class="bt-odds">${fmtOdds(b.odds)}</span>${st}</div>
        ${legs}<div class="bt-foot"><span>${tail}</span><a class="small tlink" href="#/bets/${b.status === 'open' ? 'live' : 'settled'}">All bets ›</a></div></div>`;
    }).join('');
    return `<section id="bt-here" class="bt-here"><h2>Your bets on this game</h2>${cards}</section>`;
  }

  /* ---------- events ---------- */
  function onClick(e) {
    const jump = e.target.closest('[data-bt-jump]');
    if (jump && document.getElementById('bt-here')) { e.preventDefault(); document.getElementById('bt-here').scrollIntoView({ behavior: 'smooth', block: 'start' }); return true; }
    const t = e.target;
    if (t.closest('[data-bt-paste]')) { pasteImage(); return true; }
    const bb = t.closest('[data-bt-batch]');
    if (bb) { const [act, id] = bb.dataset.btBatch.split(':'); batchAction(act, id); return true; }
    const legBtn = t.closest('[data-bt-leg]');
    if (legBtn) {
      const [bid, lid, res] = legBtn.dataset.btLeg.split(':');
      const list = load(), b = list.find((x) => x.id === bid), l = b?.legs.find((x) => x.id === lid);
      if (l) { l.result = res; l.manual = true; const s = settle(b); if (s !== 'open') { b.status = s; b.settled = Date.now(); } save(list); rerender(); }
      return true;
    }
    const stBtn = t.closest('[data-bt-status]');
    if (stBtn) {
      const [bid, st] = stBtn.dataset.btStatus.split(':');
      const list = load(), b = list.find((x) => x.id === bid);
      if (b) { b.status = st; if (st === 'open') { delete b.settled; b.legs.forEach((l) => { if (!l.manual) l.result = null; }); } else b.settled = Date.now(); save(list); rerender(); }
      return true;
    }
    const co = t.closest('[data-bt-cashout]');
    if (co) {
      const v = parseNum(prompt('How much did you get back from cashing out? ($)'));
      if (v !== '' && v >= 0) { const list = load(), b = list.find((x) => x.id === co.dataset.btCashout); if (b) { b.status = 'cashout'; b.cashout = v; b.settled = Date.now(); save(list); rerender(); } }
      return true;
    }
    const tl = t.closest('[data-bt-tailbet]');
    if (tl) {
      // "Tail in FanDuel" (or DraftKings, Fanatics) is a link: let it open FanDuel, and start tracking the bet here a moment later.
      let src; try { src = JSON.parse(tl.dataset.btTailbet); } catch { return true; }
      if (tl.dataset.btFd) { src.opened = true; setTimeout(() => tail(src), 300); return false; }
      tail(src); return true;
    }
    const pv = t.closest('[data-bt-private]');
    if (pv) { const list = load(), b = list.find((x) => x.id === pv.dataset.btPrivate); if (b) { b.private = !b.private; save(list); rerender(); } return true; }
    const del = t.closest('[data-bt-delete]');
    if (del) { if (confirm('Delete this bet?')) { save(load().filter((x) => x.id !== del.dataset.btDelete)); rerender(); } return true; }
    const rg = t.closest('[data-bt-range]');
    if (rg) { statsRange = rg.dataset.btRange; rerender(); return true; }
    if (t.closest('[data-bt-addleg]')) {
      const last = draft.legs[draft.legs.length - 1];
      if (draft.legs.length === 1 && !last.odds && draft.odds) last.odds = draft.odds;
      draft.legs.push({ ...blankLeg(last.sport), gameId: last.gameId, away: last.away, home: last.home, date: last.date });
      draft.odds = '';
      rerenderForm(); return true;
    }
    const rm = t.closest('[data-bt-rmleg]');
    if (rm) { draft.legs = draft.legs.filter((l) => l.id !== rm.dataset.btRmleg); draft.odds = ''; rerenderForm(); return true; }
    if (t.closest('[data-bt-cancel]')) { draft = null; scanMsg = ''; return false; }
    return false;
  }
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'bt-file' && t.files?.[0]) {
      const files = [...t.files];
      t.value = '';
      Promise.all(files.map((f) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); })))
        .then((srcs) => (srcs.length > 1 ? readMany(srcs) : readImage(srcs[0])));
      return;
    }
    if (t.closest('#bt-form') && (t.dataset.bf || t.dataset.bm)) onFieldChange(t);
  });
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (!t.closest('#bt-form')) return;
    if (t.dataset.bm) { draft[t.dataset.bm] = t.dataset.bm === 'odds' ? parseOdds(t.value) : t.dataset.bm === 'stake' ? parseNum(t.value) : t.value; updateWin(); }
    else if (t.dataset.bf && ['player', 'label', 'line'].includes(t.dataset.bf)) { const l = legById(t.closest('[data-leg]')?.dataset.leg); if (l) l[t.dataset.bf] = t.dataset.bf === 'line' ? parseNum(t.value) : t.value; }
    else if (t.dataset.bf === 'odds') { const l = legById(t.closest('[data-leg]')?.dataset.leg); if (l) { l.odds = parseOdds(t.value); if (draft.legs.length > 1 && !draft.oddsTyped) { const el = document.getElementById('bt-odds'); const o = parlayOdds(draft.legs); if (el && o) el.placeholder = fmtOdds(o); } updateWin(); } }
  });
  document.addEventListener('submit', (e) => { if (e.target.id === 'bt-form') { e.preventDefault(); submit(); } });
  // After the page draws a form, fill player suggestions for props.
  let sharedImage = null;
  function afterRender() {
    if (document.getElementById('bt-form') && draft) draft.legs.filter((l) => l.market === 'prop').forEach(playersFor);
    if (sharedImage && document.getElementById('bt-form')) { const img = sharedImage; sharedImage = null; readImage(img); }
  }

  function init(opts) {
    rerender = opts.route;
    syncNative();
    if (location.hash === '#/bets/scan') { // opened by Share → Gridiron Desk
      let imgs = [];
      try { imgs = native?.takeSharedImages ? JSON.parse(native.takeSharedImages()) : []; } catch {}
      if (imgs.length > 1) setTimeout(() => readMany(imgs), 0);
      else sharedImage = imgs[0] || native?.takeSharedImage?.() || null;
    }
  }
  // Android: a screenshot shared to the app.
  // Pasting (Ctrl+V, or Paste from the keyboard) an image anywhere on the bet form.
  document.addEventListener('paste', (e) => {
    if (!document.getElementById('bt-form')) return;
    const f = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'))?.getAsFile();
    if (!f) return;
    e.preventDefault();
    const r = new FileReader();
    r.onload = () => readImage(r.result);
    r.readAsDataURL(f);
  });
  // Android: a screenshot picked in "Read a screenshot" or shared to the app (Share → Gridiron Desk).
  window.addEventListener('gd-shared-image', () => {
    let imgs = [];
    try { imgs = native?.takeSharedImages ? JSON.parse(native.takeSharedImages()) : []; } catch {}
    if (imgs.length > 1) { readMany(imgs); return; }
    const img = imgs[0] || native?.takeSharedImage?.();
    if (!img) return;
    if (document.getElementById('bt-form')) readImage(img);
    else { sharedImage = img; if (location.hash === '#/bets/scan') rerender(); else location.hash = '#/bets/scan'; }
  });

  // For the box score: is this player in one of your bets on this game? Returns the pick's text, or ''.
  function myPick(sportKey, id, ath) {
    const full = norm(ath?.displayName), short = norm(ath?.shortName);
    for (const b of load()) {
      if (b.status !== 'open' && (b.settled || 0) < Date.now() - 3 * 864e5) continue;
      for (const l of b.legs) {
        if (l.market !== 'prop' || l.sport !== sportKey || l.gameId !== String(id) || !l.player) continue;
        const n = norm(l.player);
        if (n === full) return legText(l);
        const [first, ...rest] = n.split(' '), last = rest.join(' ');
        const m = full.split(' ');
        if (last && m.slice(1).join(' ') === last && m[0]?.[0] === first[0]) return legText(l);
        if (short && last && short.replace(/^[a-z] /, '') === last && short[0] === first[0]) return legText(l);
      }
    }
    return '';
  }

  /* ---------- friends ---------- */
  // What friends see of your bets: picks, odds and results. Never the stake, payout or cash-out amount.
  function shareable(list = load()) {
    const since = Date.now() - 60 * 864e5;
    return list.filter((b) => !b.private && (b.status === 'open' || (b.settled || b.created) > since))
      .sort((x, y) => (y.settled || y.created) - (x.settled || x.created)).slice(0, 120).map(clean);
  }
  // One bet as friends see it (Send to a friend works for hidden bets too: you chose to send it).
  const shareOne = (id) => { const b = load().find((x) => x.id === id); return b ? clean(b) : null; };
  function clean(b) {
    const pick = (t) => t && { abbr: t.abbr || '', name: t.name || '', logo: t.logo || '' };
    return ({ id: b.id, status: b.status, odds: b.odds, book: b.book || '', created: b.created, settled: b.settled || null, u: unitsOf(b), fd: fdLink(b.fdLink) || '',
        legs: b.legs.map((l) => ({ id: l.id, sport: l.sport, gameId: l.gameId || '', market: l.market, pick: l.pick, line: l.line, ou: l.ou, stat: l.stat, player: l.player || '', label: l.label || '',
          odds: l.odds || '', date: l.date || '', result: l.result || null, away: pick(l.away), home: pick(l.home) })) });
  }
  // A settled bet's result in units (1 unit staked): from the odds alone, so no amounts are shared.
  function unitsOf(b) {
    if (b.status === 'open') return null;
    if (b.status === 'lost') return -1;
    if (b.status === 'push' || b.status === 'void') return 0;
    if (+b.stake > 0) return Math.round((profit(b) / +b.stake) * 100) / 100;
    return b.status === 'won' ? Math.round(((dec(b.odds) || 1) - 1) * 100) / 100 : 0;
  }
  function unitStats(list, since = 0) {
    const done = list.filter((b) => b.status !== 'open' && b.status !== 'void' && (b.settled || b.created) >= since);
    const w = done.filter((b) => b.u > 0).length, l = done.filter((b) => b.u < 0).length;
    return { n: done.length, w, l, p: done.length - w - l, units: Math.round(done.reduce((t, b) => t + (+b.u || 0), 0) * 100) / 100, winPct: w + l ? w / (w + l) : 0, open: list.filter((b) => b.status === 'open').length };
  }
  // Live status for someone's bets (a friend's): {betId:legId → evalLeg result}.
  async function evalBets(list) {
    const info = {};
    await Promise.all(list.filter((b) => b.status === 'open').flatMap((b) => b.legs.filter((l) => l.gameId && !l.result).map((l) =>
      summary(l.sport, l.gameId, 10_000).then((d) => { info[b.id + ':' + l.id] = evalLeg(l, d); }).catch(() => {}))));
    return info;
  }
  // A friend's bet: picks, odds, live status and progress bars, and a button to track the same bet yourself.
  function friendCard(b, info, who, owner) {
    const legs = b.legs.map((l) => {
      const e = info[b.id + ':' + l.id];
      const res = l.result || e?.result;
      const notYet = !res && e?.standing === 'lose' && e.state === 'in' && l.market === 'prop' && (YES_NO.has(l.stat) || l.ou !== 'under');
      const badge = res ? `<span class="bt-badge ${res}">${res === 'won' ? 'Won' : res === 'lost' ? 'Lost' : 'Push'}</span>`
        : !e || e.state === 'pre' ? '' : `<span class="bt-badge ${e.standing === 'win' ? 'win' : e.standing === 'lose' && !notYet ? 'lose' : ''}">${e.standing === 'win' ? 'Winning' : notYet ? 'Not yet' : e.standing === 'lose' ? 'Losing' : 'Live'}</span>`;
      const g = e?.g;
      const game = l.gameId ? `<a class="small tlink" href="#/game/${esc(l.sport)}/${esc(l.gameId)}">${esc(l.away?.abbr || l.away?.name || '')} ${g && g.state !== 'pre' ? g.a : ''} @ ${esc(l.home?.abbr || l.home?.name || '')} ${g && g.state !== 'pre' ? g.h : ''}${(() => { const w = g ? (g.state === 'pre' ? when(g.date) : g.detail) : when(l.date); return w ? ` · ${esc(w)}` : ''; })()}</a>` : '';
      return `<div class="bt-leg">${legIcon(res, e)}<div class="bt-lb"><div class="bt-l1"><b>${esc(legText(l))}</b>${l.odds && b.legs.length > 1 ? ` <span class="small">${fmtOdds(l.odds)}</span>` : ''} ${res ? '' : badge}</div>
        ${game}${e?.text && !res ? ` <span class="small bt-txt">· ${esc(e.text)}</span>` : ''}${res ? '' : bar(l, e)}</div></div>`;
    }).join('');
    const st = b.status === 'open' ? '' : `<span class="bt-badge ${b.status}">${{ won: 'Won', lost: 'Lost', push: 'Push', void: 'Void', cashout: 'Cashed out' }[b.status] || ''}</span>`;
    const u = b.u != null && b.status !== 'open' ? `<b class="${b.u > 0 ? 'bt-up' : b.u < 0 ? 'bt-down' : ''}">${b.u > 0 ? '+' : ''}${b.u}u</b>` : '';
    return `<div class="card bt fr-bet ${b.status !== 'open' ? 'tone-' + b.status : ''}"><div class="bt-head"><span class="small">${who ? `<b>${esc(who)}</b> · ` : ''}${b.legs.length > 1 ? `${b.legs.length}-leg parlay` : 'Single'}${b.book ? ` · ${esc(b.book)}` : ''}</span><span class="bt-odds">${fmtOdds(b.odds)}</span>${st}</div>
      <div class="bt-legs">${legs}</div><div class="bt-foot"><span class="small">${u || (b.status === 'open' ? (dec(b.odds) ? `Pays +${Math.round((dec(b.odds) - 1) * 100) / 100}u` : '') : '')}</span>${b.status === 'open' ? tailButtons(b) : ''}</div>${owner && window.Friends ? Friends.reactBar(owner, b) : ''}</div>`;
  }
  // With a share link: "Tail in FanDuel" (or DraftKings, Fanatics) opens that app with the picks on your slip and starts tracking the bet here.
  function tailButtons(b) {
    const src = esc(JSON.stringify({ odds: b.odds, book: linkBook(b.fd) || b.book, legs: b.legs, fd: fdLink(b.fd) }));
    const fd = fdLink(b.fd);
    if (fd) return `<span class="row bt-tails"><a class="btn" href="${esc(fd)}" target="_blank" rel="noopener" data-bt-tailbet='${src}' data-bt-fd="1">Tail in ${linkBook(fd)}</a><button type="button" class="ghost" data-bt-tailbet='${src}'>Just track it</button></span>`;
    return `<span class="row bt-tails">${(() => { const home = { fanduel: ['FanDuel', 'https://sportsbook.fanduel.com/'], draftkings: ['DraftKings', 'https://sportsbook.draftkings.com/'], fanatics: ['Fanatics', 'https://sportsbook.fanatics.com/'] }[String(b.book || 'FanDuel').toLowerCase().replace(/[^a-z]/g, '')];
      return home ? `<a class="btn ghost" href="${home[1]}" target="_blank" rel="noopener">Open ${home[0]}</a>` : ''; })()}<button type="button" class="ghost" data-bt-tailbet='${src}'>Tail this bet</button></span>
      <p class="small bt-nolink">No bet link on this one, so the app opens without the picks. To fill your slip, they share the bet in their sportsbook (Share → Copy link) and paste it into this bet (⋯ → Edit → Bet share link).</p>`;
  }
  // "Tail": start a new bet of your own with the same picks and odds; you add your stake.
  function tail(src) {
    draft = { ...blankBet(), odds: src.odds ?? '', book: src.book || 'FanDuel', note: '', fdLink: fdLink(src.fd),
      legs: src.legs.map((l) => ({ ...blankLeg(l.sport), ...l, id: uid(), result: null })) };
    scanMsg = src.opened ? `${linkBook(src.fd) || 'Your sportsbook'} opened with the picks on your bet slip. Once you\'ve placed it, come back, check the odds you got and add your stake.`
      : 'Tailing a friend\'s bet: check the odds you get, then add your stake.';
    location.hash = '#/bets/new';
  }

  return { init, view, forGame, gameSection, myPick, shareable, shareOne, unitStats, evalBets, friendCard, tail, onClick, afterRender, state, legText, evalLeg, settle, profit, parseSlip, _draft: () => draft, readImage, _ocr: ocr };
})();
