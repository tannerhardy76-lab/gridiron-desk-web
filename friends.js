/* Friends: add friends with a friend code, see each other's bets live, and tail them.
 * Needs an account (Settings → Your account). Friends see your picks, odds and results, and your record in units
 * (every bet counted as 1 unit). They never see your stake, payout or cash-out amounts, and bets you hide stay private.
 * Firestore (rules in firebase/firestore.rules):
 *   codes/<CODE>                 {uid, name}   finds a person by friend code
 *   profiles/<uid>               {name, code, data, updated}   data = JSON {bets, stats}; readable by the people <uid> added
 *   profiles/<uid>/friends/<fid> {name, nick}  who <uid> shares with; nick is <uid>'s own name for them (only <uid> sees it)
 *   inbox/<uid>/requests/<from>  {name}        "<from> added you"
 *   inbox/<uid>/bets/<betId>     {from, name, data, at}   a bet a friend sent you (only friends who added <uid> can send)
 *   inbox/<uid>/reacts/<from>_<betId> {from, name, bet, emoji, what, at}   a friend's reaction to one of <uid>'s bets
 * Routes: #/friends   #/friends/<uid> */
window.Friends = (() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const A = () => window.Account;
  const B = () => window.Bets;
  const me = () => A()?.uid();
  const read = (k) => { try { return JSON.parse(localStorage.getItem('gd:' + k)); } catch { return null; } };
  const write = (k, v) => { try { if (v == null) localStorage.removeItem('gd:' + k); else localStorage.setItem('gd:' + k, JSON.stringify(v)); } catch {} };
  const ui = { err: '', note: '', busy: false, range: '30' };
  const native = window.GDNative || null;
  const state = { live: false };
  // This account's friend profile ({uid, name, code}), cached on the device.
  const profile = () => { const p = read('friends-me'); return p && p.uid === me() ? p : null; };
  const active = () => !!(A()?.signedIn() && profile());

  /* ---------- Firestore ---------- */
  const str = (f) => f?.stringValue ?? '';
  const docId = (d) => d.name.split('/').pop();
  const fields = (o) => ({ fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? { integerValue: String(Math.round(v)) } : { stringValue: String(v) }])) });
  const fs = (...a) => A().fs(...a);
  const NEEDS_RULES = 'Friends needs a one-time update to the app\'s database rules. The app\'s owner pastes them in from firebase/firestore.rules.';
  const nice = (e) => (e.status === 403 ? NEEDS_RULES : e.message);

  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => ALPHA[n % ALPHA.length]).join('');
  const showCode = (c) => `${c.slice(0, 4)}-${c.slice(4)}`;
  const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/I/g, '1').slice(0, 8);
  const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 24);

  async function loadProfile() {
    if (profile()) return profile();
    const d = await fs(`profiles/${me()}`);
    if (!d) return null;
    const p = { uid: me(), name: str(d.fields?.name), code: str(d.fields?.code) };
    write('friends-me', p);
    return p;
  }
  async function createProfile(name) {
    name = cleanName(name);
    if (!name) throw new Error('Pick a name your friends will see.');
    let code = '';
    for (let i = 0; i < 5 && !code; i++) {
      const c = newCode();
      try { await fs(`codes/${c}`, 'PATCH', fields({ uid: me(), name }), '?currentDocument.exists=false'); code = c; } catch (e) { if (e.status !== 400 && e.status !== 409) throw e; }
    }
    if (!code) throw new Error('Couldn\'t make a friend code. Try again.');
    const p = { uid: me(), name, code };
    write('friends-me', p);
    await publish(true);
    syncNative();
    return p;
  }
  async function rename(name) {
    const p = profile(); name = cleanName(name);
    if (!p || !name) return;
    await fs(`codes/${p.code}`, 'PATCH', fields({ uid: me(), name }));
    write('friends-me', { ...p, name });
    await publish(true);
  }

  // Shares your bets (without amounts) and your record with the friends you added.
  let pubTimer = null, lastPub = '';
  async function publish(force) {
    const p = profile();
    if (!p || !A()?.signedIn()) return;
    const rx = reactsByBet();
    const bets = B().shareable().map((b) => (rx[b.id] ? { ...b, rx: Object.fromEntries(Object.entries(rx[b.id]).map(([em, l]) => [em, l.map((r) => r.from)])) } : b));
    const data = JSON.stringify({ bets, stats: { all: B().unitStats(bets), d30: B().unitStats(bets, Date.now() - 30 * 864e5) } });
    if (!force && data === lastPub) return;
    await fs(`profiles/${me()}`, 'PATCH', fields({ name: p.name, code: p.code, data, updated: Date.now() }));
    lastPub = data;
  }
  window.addEventListener('gd-bets-changed', () => { if (!active()) return; clearTimeout(pubTimer); pubTimer = setTimeout(() => publish().catch(() => {}), 2500); });

  // People you added (and their bets, once they've added you back), and requests from people who added you.
  const cache = { t: 0, v: null };
  async function loadAll(force) {
    if (!force && cache.v && Date.now() - cache.t < 15_000) return cache.v;
    const [mine, inbox, sent] = await Promise.all([fs(`profiles/${me()}/friends`, 'GET', null, '?pageSize=200'), fs(`inbox/${me()}/requests`, 'GET', null, '?pageSize=200'),
      fs(`inbox/${me()}/bets`, 'GET', null, '?pageSize=50').catch(() => null)]);
    const rdocs = await fs(`inbox/${me()}/reacts`, 'GET', null, '?pageSize=300').catch(() => null);
    const reacts = (rdocs?.documents || []).map((d) => ({ key: docId(d), from: str(d.fields?.from), name: str(d.fields?.name), bet: str(d.fields?.bet), emoji: str(d.fields?.emoji), what: str(d.fields?.what), at: +(d.fields?.at?.integerValue || 0) }))
      .filter((r) => REACTS.includes(r.emoji)).sort((a, b) => b.at - a.at);
    const gifts = (sent?.documents || []).map((d) => { try { return { key: docId(d), from: str(d.fields?.from), name: str(d.fields?.name), at: +(d.fields?.at?.integerValue || 0), bet: JSON.parse(str(d.fields?.data)) }; } catch { return null; } })
      .filter(Boolean).sort((a, b) => b.at - a.at);
    const added = (mine?.documents || []).map((d) => ({ uid: docId(d), name: str(d.fields?.name), nick: str(d.fields?.nick) }));
    const addedIds = new Set(added.map((f) => f.uid));
    const requests = (inbox?.documents || []).map((d) => ({ uid: docId(d), name: str(d.fields?.name) })).filter((r) => !addedIds.has(r.uid));
    const friends = await Promise.all(added.map(async (f) => {
      try {
        const d = await fs(`profiles/${f.uid}`);
        if (!d) return { ...f, waiting: true };
        let data = {};
        try { data = JSON.parse(str(d.fields?.data) || '{}'); } catch {}
        return { ...f, name: str(d.fields?.name) || f.name, bets: data.bets || [], stats: data.stats || {}, updated: +(d.fields?.updated?.integerValue || 0) };
      } catch (e) { if (e.status === 403) return { ...f, waiting: true }; throw e; }
    }));
    // Your nickname for a friend wins everywhere you see them.
    for (const f of friends) f.show = f.nick || f.name;
    const byUid = Object.fromEntries(friends.map((f) => [f.uid, f.show]));
    for (const g of gifts) g.show = byUid[g.from] || g.name;
    for (const r of reacts) r.show = byUid[r.from] || r.name;
    const before = JSON.stringify(reactsByBet());
    cache.v = { friends, requests, gifts, reacts }; cache.t = Date.now();
    if (JSON.stringify(reactsByBet()) !== before) publish().catch(() => {});
    badge(requests.length + gifts.length + newReacts().length);
    native?.friendsSeen?.(JSON.stringify([...requests.map((r) => 'r:' + r.uid), ...gifts.map((g) => `b:${g.key}:${g.from}`), ...reacts.map((r) => `x:${r.key}:${r.emoji}`)]));
    return cache.v;
  }
  async function addByCode(raw) {
    const code = cleanCode(raw);
    if (code.length !== 8) throw new Error('A friend code has 8 letters and numbers, like ABCD-2345.');
    const p = profile();
    if (code === p.code) throw new Error('That\'s your own code. Send it to a friend instead.');
    const d = await fs(`codes/${code}`);
    if (!d) throw new Error('No one has that friend code. Check it and try again.');
    const uid = str(d.fields?.uid), name = str(d.fields?.name);
    await fs(`profiles/${me()}/friends/${uid}`, 'PATCH', fields({ name }));
    await fs(`inbox/${uid}/requests/${me()}`, 'PATCH', fields({ name: p.name })).catch(() => {});
    await fs(`inbox/${me()}/requests/${uid}`, 'DELETE').catch(() => {});
    await publish(true);
    cache.v = null;
    return name;
  }
  async function accept(uid, name) {
    await fs(`profiles/${me()}/friends/${uid}`, 'PATCH', fields({ name }));
    await fs(`inbox/${me()}/requests/${uid}`, 'DELETE');
    await fs(`inbox/${uid}/requests/${me()}`, 'PATCH', fields({ name: profile().name })).catch(() => {});
    await publish(true);
    cache.v = null;
  }
  // Send one of your bets to a friend (no amounts). They must have added you, so strangers can't send you bets.
  async function sendBet(betId, uid) {
    const bet = B().shareOne(betId);
    if (!bet) throw new Error('That bet is gone.');
    try { await fs(`inbox/${uid}/bets/${betId}`, 'PATCH', fields({ from: me(), name: profile().name, data: JSON.stringify(bet), at: Date.now() })); }
    catch (e) { if (e.status === 403) throw new Error('They need to add you back before you can send them bets.'); throw e; }
  }
  async function dropGift(key) { await fs(`inbox/${me()}/bets/${key}`, 'DELETE'); cache.v = null; }
  async function openSendSheet(betId) {
    const sheet = document.getElementById('sheet'), body = document.getElementById('sheet-body');
    if (!sheet || !body) return;
    body.innerHTML = '<h2 id="sheet-title">Send to a friend</h2><p class="loading">Loading…</p>';
    if (!sheet.open) sheet.showModal();
    try {
      const { friends } = await loadAll();
      const ok = friends.filter((f) => !f.waiting);
      body.innerHTML = `<h2 id="sheet-title">Send to a friend</h2>
        <p class="small">They'll see the picks and odds, not how much you bet, and can tail it.</p>
        ${ok.length ? `<div class="fr-pick">${ok.map((f) => `<button type="button" data-fr-sendto="${esc(f.uid)}" data-bet="${esc(betId)}" data-name="${esc(f.show)}">${esc(f.show)}</button>`).join('')}</div>`
          : `<p>No friends to send to yet. <a href="#/friends" data-fr-close>Add friends</a> first; you can send them bets once you've both added each other.</p>`}
        <p class="err" id="fr-send-msg" role="alert"></p>`;
    } catch (e) { body.innerHTML = `<h2 id="sheet-title">Send to a friend</h2><p class="err">${esc(nice(e))}</p>`; }
  }

  /* ---------- reactions ---------- */
  const REACTS = ['🔥', '💀', '😂', '🙏', '💰'];
  // Reactions friends left on your bets: {betId: {emoji: [{from, show}]}}.
  function reactsByBet() {
    const out = {};
    for (const r of cache.v?.reacts || []) ((out[r.bet] ||= {})[r.emoji] ||= []).push(r);
    return out;
  }
  const newReacts = () => (cache.v?.reacts || []).filter((r) => r.at > (read('reacts-seen') || 0));
  // Your reactions on friends' bets, kept on this device so they show at once: {"<owner>:<bet>": emoji}.
  const mine = () => read('my-reacts') || {};
  async function react(owner, betId, emoji, what) {
    const k = `${owner}:${betId}`, m = mine(), path = `inbox/${owner}/reacts/${me()}_${betId}`;
    if (m[k] === emoji) {
      delete m[k]; write('my-reacts', m);
      await fs(path, 'DELETE').catch(() => {});
      return;
    }
    const prev = m[k];
    m[k] = emoji; write('my-reacts', m);
    try { await fs(path, 'PATCH', fields({ from: me(), name: profile().name, bet: betId, emoji, what: String(what || '').slice(0, 80), at: Date.now() })); }
    catch (e) { const m2 = mine(); if (prev) m2[k] = prev; else delete m2[k]; write('my-reacts', m2); throw e; }
  }
  // The row of reaction buttons under a friend's bet (owner = the friend's uid).
  function reactBar(owner, b) {
    if (!active() || !owner || owner === me()) return '';
    const my = mine()[`${owner}:${b.id}`];
    const what = `${b.legs.length > 1 ? `${b.legs.length}-leg parlay` : B().legText(b.legs[0])} ${b.odds > 0 ? '+' : ''}${b.odds ?? ''}`.trim();
    return `<div class="fr-reacts" role="group" aria-label="React">${REACTS.map((em) => {
      const others = (b.rx?.[em] || []).filter((u) => u !== me()).length;
      const n = others + (my === em ? 1 : 0);
      return `<button type="button" class="fr-react ${my === em ? 'on' : ''}" data-fr-react="${esc(em)}" data-owner="${esc(owner)}" data-bet="${esc(b.id)}" data-what="${esc(what)}" aria-pressed="${my === em}">${em}${n ? `<span>${n}</span>` : ''}</button>`;
    }).join('')}</div>`;
  }
  // On your own bets: who reacted, by name.
  function reactsOn(betId) {
    const by = reactsByBet()[betId];
    if (!by) return '';
    return `<div class="fr-rx">${Object.entries(by).map(([em, l]) => `<span>${em} ${l.map((r) => esc(r.show)).join(', ')}</span>`).join('')}</div>`;
  }
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };

  async function setNick(uid, nick) {
    await fs(`profiles/${me()}/friends/${uid}`, 'PATCH', fields({ nick: cleanName(nick) }), '?updateMask.fieldPaths=nick');
    cache.v = null;
  }

  async function dismiss(uid) { await fs(`inbox/${me()}/requests/${uid}`, 'DELETE'); cache.v = null; }
  async function remove(uid) { await fs(`profiles/${me()}/friends/${uid}`, 'DELETE'); cache.v = null; }
  // Deleting your account: take down your friend code and shared bets.
  async function cleanup() {
    const p = profile();
    if (!p) return;
    await fs(`codes/${p.code}`, 'DELETE').catch(() => {});
    await fs(`profiles/${me()}`, 'DELETE').catch(() => {});
    write('friends-me', null);
    native?.setFriendsWatch?.('');
  }

  /* ---------- alerts and the badge ---------- */
  // Android: hand the background inbox check this account's sign-in (or stop it when signed out / no friend profile).
  function syncNative() {
    if (!native?.setFriendsWatch) return;
    const s = read('acct'), cfg = window.GD_FIREBASE;
    native.setFriendsWatch(A()?.signedIn() && profile() && s?.rt && cfg ? JSON.stringify({ apiKey: cfg.apiKey, projectId: cfg.projectId, uid: s.uid, rt: s.rt }) : '');
  }
  // The count on the Friends tab: friend requests plus bets friends sent you.
  function badge(n) {
    const a = document.querySelector('[data-nav="friends"]');
    if (!a) return;
    let b = a.querySelector('.nav-badge');
    if (!n) { b?.remove(); return; }
    if (!b) { b = document.createElement('span'); b.className = 'nav-badge'; a.appendChild(b); }
    b.textContent = n > 9 ? '9+' : String(n);
    b.setAttribute('aria-label', `${n} new`);
  }
  async function refreshBadge() {
    if (!active() || document.hidden) { if (!active()) badge(0); return; }
    try { await loadAll(); } catch {}
  }
  function init() {
    syncNative();
    refreshBadge();
    setInterval(refreshBadge, 60_000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshBadge(); });
  }

  /* ---------- pages ---------- */
  const units = (u) => `${u > 0 ? '+' : u < 0 ? '−' : ''}${Math.abs(Math.round(u * 100) / 100)}u`;
  const rec = (s) => `${s.w || 0}-${s.l || 0}${s.p ? `-${s.p}` : ''}`;
  const msgs = () => `${ui.note ? `<p class="small ok-note">${esc(ui.note)}</p>` : ''}<p class="err" role="alert">${esc(ui.err)}</p>`;
  const head = (sub) => `<div class="band"><div><h1>Friends</h1><p class="sub">${esc(sub)}</p></div></div>`;
  const PRIVACY = 'Friends see your picks, odds and results, and your record in units (every bet counted as 1 unit). They never see how much you bet or won. To keep a bet to yourself, open it in Bets, tap More, then Hide from friends.';

  async function view(sub) {
    state.live = false;
    if (!A()?.enabled) return `${head('See your friends\' bets live.')}<div class="empty">Friends isn't set up in this copy of the app.</div>`;
    if (!A().signedIn()) return `${head('See your friends\' bets live and tail them.')}<div class="card"><p>Friends uses your Gridiron Desk account, so your friends can find you.</p><p><a class="btn" href="#/settings">Sign in or create an account</a></p><p class="small">${esc(PRIVACY)}</p></div>`;
    let p;
    try { p = await loadProfile(); } catch (e) { return `${head('Friends')}<div class="empty">${esc(nice(e))}</div>`; }
    if (!p) {
      return `${head('See your friends\' bets live and tail them.')}<section class="card"><h2>Pick your name</h2>
        <p class="small">This is the name friends see. You'll get a friend code to send them.</p>
        <form id="fr-create" class="row"><input id="fr-name" name="gd-friend-display-name" maxlength="24" placeholder="Your name" autocomplete="off" autocorrect="off" autocapitalize="words" spellcheck="false" data-lpignore="true" data-1p-ignore required><button type="submit" ${ui.busy ? 'disabled' : ''}>${ui.busy ? 'One moment…' : 'Start'}</button></form>
        <p class="small">${esc(PRIVACY)}</p>${msgs()}</section>`;
    }
    publish().catch(() => {});
    syncNative();
    let all;
    try { all = await loadAll(); } catch (e) { return `${head('Friends')}<div class="empty">${esc(nice(e))}</div>`; }
    if (sub) return friendPage(all, sub);
    const { friends, requests } = all;
    const sharing = friends.filter((f) => !f.waiting);
    const myBets = B().shareable();
    const meRow = { uid: me(), show: `${p.name} (you)`, stats: { all: B().unitStats(myBets), d30: B().unitStats(myBets, Date.now() - 30 * 864e5) } };
    const key = ui.range === 'all' ? 'all' : 'd30';
    const board = [meRow, ...sharing].map((f) => ({ f, s: f.stats?.[key] || {} })).sort((a, b) => (b.s.units || 0) - (a.s.units || 0));
    const open = sharing.flatMap((f) => f.bets.filter((b) => b.status === 'open').map((b) => ({ f, b })));
    const recent = sharing.flatMap((f) => f.bets.filter((b) => b.status !== 'open' && (b.settled || b.created) > Date.now() - 7 * 864e5).map((b) => ({ f, b })))
      .sort((x, y) => (y.b.settled || 0) - (x.b.settled || 0)).slice(0, 30);
    const info = await B().evalBets(open.map((x) => x.b));
    state.live = Object.values(info).some((e) => e.state === 'in');
    const order = (x) => { const es = x.b.legs.map((l) => info[x.b.id + ':' + l.id]); return es.some((e) => e?.state === 'in') ? 0 : 1; };
    open.sort((x, y) => order(x) - order(y) || Math.min(...x.b.legs.map((l) => +new Date(l.date) || 9e15)) - Math.min(...y.b.legs.map((l) => +new Date(l.date) || 9e15)));

    const you = `<section class="card fr-you"><div><span class="small">Your friend code</span><b class="fr-code">${esc(showCode(p.code))}</b><span class="small">You're <b>${esc(p.name)}</b> · <a href="#" data-fr-rename>Change name</a></span></div>
        <div class="fr-btns"><button type="button" class="ghost" data-fr-copy="${esc(showCode(p.code))}">Copy</button><button type="button" data-fr-share="${esc(showCode(p.code))}">Share</button></div></section>
      <form id="fr-add" class="row fr-add"><input id="fr-code" placeholder="Friend's code" aria-label="Friend's code, like ABCD-2345" autocomplete="off" autocapitalize="characters" required><button type="submit" ${ui.busy ? 'disabled' : ''}>Add friend</button></form>${msgs()}`;
    const gifts = all.gifts || [];
    const giftInfo = gifts.length ? await B().evalBets(gifts.map((g) => g.bet)) : {};
    const giftHtml = gifts.length ? `<section><h2>Sent to you</h2>${gifts.map((g) => `<div class="fr-gift">${B().friendCard(g.bet, giftInfo, g.show, g.from)}<button type="button" class="ghost fr-x" data-fr-drop="${esc(g.key)}">Dismiss</button></div>`).join('')}</section>` : '';
    const reqs = requests.length ? `<section><h2>Friend requests</h2>${requests.map((r) => `<div class="card fr-req"><span><b>${esc(r.name)}</b> added you.</span><span class="row"><button type="button" data-fr-accept="${esc(r.uid)}" data-name="${esc(r.name)}">Add back</button><button type="button" class="ghost" data-fr-dismiss="${esc(r.uid)}">Not now</button></span></div>`).join('')}</section>` : '';
    const recentRx = (all.reacts || []).filter((r) => r.at > Date.now() - 7 * 864e5).slice(0, 12);
    const fresh = new Set(newReacts().map((r) => r.key));
    const rxHtml = recentRx.length ? `<section><h2>Reactions on your bets</h2><div class="card fr-rxlist">${recentRx.map((r) => `<div class="${fresh.has(r.key) ? 'new' : ''}"><span class="fr-rxem">${r.emoji}</span><span><b>${esc(r.show)}</b> on your ${esc(r.what || 'bet')}</span><span class="small">${ago(r.at)}</span></div>`).join('')}</div></section>` : '';
    if (fresh.size) { write('reacts-seen', Math.max(...(all.reacts || []).map((r) => r.at))); badge(requests.length + (all.gifts || []).length); }
    const waiting = friends.filter((f) => f.waiting);
    const wait = waiting.length ? `<p class="small">Waiting for ${waiting.map((f) => `<b>${esc(f.show)}</b>`).join(', ')} to add you back. Their bets show up once they do.</p>` : '';
    const boardHtml = `<section><div class="fr-h"><h2>Leaderboard</h2><div class="seg">${[['30', '30 days'], ['all', 'All time']].map(([k, v]) => `<button type="button" data-fr-range="${k}" class="${ui.range === k ? 'on' : ''}">${v}</button>`).join('')}</div></div>
      <div class="card"><table class="fr-board"><thead><tr><th></th><th>Name</th><th class="n">Record</th><th class="n">Win %</th><th class="n">Units</th><th class="n">Open</th></tr></thead><tbody>
      ${board.map(({ f, s }, i) => `<tr class="${f.uid === me() ? 'fr-me' : ''}"><td class="n small">${i + 1}</td><td>${f.uid === me() ? esc(f.show) : `<a href="#/friends/${esc(f.uid)}">${esc(f.show)}</a>`}</td><td class="n">${rec(s)}</td><td class="n">${s.w + s.l ? Math.round(s.winPct * 100) + '%' : '–'}</td><td class="n ${s.units > 0 ? 'bt-up' : s.units < 0 ? 'bt-down' : ''}">${units(s.units || 0)}</td><td class="n">${(f.stats?.all?.open ?? f.bets?.filter((b) => b.status === 'open').length) || 0}</td></tr>`).join('')}
      </tbody></table><p class="small">Units: every bet counted as 1 unit, so it's fair whatever anyone bets. No amounts are shared.</p></div></section>`;
    const feed = !sharing.length ? `<div class="empty">No friends yet. Send your code to a friend, or add theirs above. Once you've both added each other, their bets show up here live.</div>`
      : `<section><h2>Friends' open bets</h2>${open.length ? open.map(({ f, b }) => B().friendCard(b, info, f.show, f.uid)).join('') : '<div class="empty">None of your friends have open bets right now.</div>'}</section>
         ${recent.length ? `<section><h2>Results this week</h2>${recent.map(({ f, b }) => B().friendCard(b, {}, f.show, f.uid)).join('')}</section>` : ''}`;
    return `${head('Your friends\' bets, live. Tail any bet to track it as your own.')}${you}${reqs}${giftHtml}${rxHtml}${wait}${boardHtml}${feed}
      <p class="small">${state.live ? 'Live bets update every 15 seconds. ' : ''}${esc(PRIVACY)}</p>`;
  }

  async function friendPage(all, uid) {
    const f = all.friends.find((x) => x.uid === uid);
    if (!f) return `<p class="crumbs"><a href="#/friends">‹ Friends</a></p><div class="empty">That person isn't in your friends.</div>`;
    const crumbs = `<p class="crumbs"><a href="#/friends">‹ Friends</a></p>`;
    const rm = `<button type="button" class="ghost" data-fr-nick="${esc(f.uid)}" data-nick="${esc(f.nick || '')}" data-name="${esc(f.name)}">${f.nick ? 'Change nickname' : 'Give a nickname'}</button><button type="button" class="ghost" data-fr-remove="${esc(f.uid)}" data-name="${esc(f.show)}">Remove friend</button>`;
    const real = f.nick ? ` · goes by ${esc(f.name)}` : '';
    if (f.waiting) return `${crumbs}<div class="band"><div><h1>${esc(f.show)}</h1><p class="sub">${real ? `Your nickname${real} · ` : ''}Waiting for them to add you back.</p></div></div><div class="row">${rm}</div>`;
    const open = f.bets.filter((b) => b.status === 'open'), done = f.bets.filter((b) => b.status !== 'open');
    const info = await B().evalBets(open);
    state.live = Object.values(info).some((e) => e.state === 'in');
    const s30 = f.stats?.d30 || {}, sAll = f.stats?.all || {};
    return `${crumbs}<div class="band"><div><h1>${esc(f.show)}</h1><p class="sub">${real ? `Your nickname${real}<br>` : ''}Last 30 days ${rec(s30)} · ${units(s30.units || 0)} · All time ${rec(sAll)} · ${units(sAll.units || 0)}</p></div></div>
      <section><h2>Open bets</h2>${open.length ? open.map((b) => B().friendCard(b, info, '', f.uid)).join('') : '<div class="empty">No open bets.</div>'}</section>
      <section><h2>Settled</h2>${done.length ? done.slice(0, 40).map((b) => B().friendCard(b, {}, '', f.uid)).join('') : '<div class="empty">Nothing settled in the last 60 days.</div>'}</section>
      <div class="row">${rm}</div>`;
  }

  /* ---------- events ---------- */
  let rerender = () => {};
  async function run(fn) {
    ui.err = ''; ui.note = ''; ui.busy = true; rerender();
    try { await fn(); } catch (e) { ui.err = nice(e); }
    ui.busy = false; rerender();
  }
  function onSubmit(e, route) {
    rerender = route;
    if (e.target.id === 'fr-create') { e.preventDefault(); const v = document.getElementById('fr-name').value; run(() => createProfile(v)); return true; }
    if (e.target.id === 'fr-add') { e.preventDefault(); const v = document.getElementById('fr-code').value; run(async () => { const n = await addByCode(v); ui.note = `Added ${n}. Their bets show up once they add you back.`; }); return true; }
    return false;
  }
  function onClick(e, route) {
    rerender = route;
    const t = e.target;
    const c = t.closest('[data-fr-copy]');
    if (c) { navigator.clipboard?.writeText(c.dataset.frCopy).then(() => { ui.note = 'Copied your friend code.'; route(); }, () => {}); return true; }
    const sh = t.closest('[data-fr-share]');
    if (sh) {
      const text = `Add me on Gridiron Desk so we can see each other's bets. My friend code: ${sh.dataset.frShare}\nGet the app: https://tannerhardy76-lab.github.io/gridiron-desk-web/`;
      if (native?.shareText) native.shareText(text);
      else if (navigator.share) navigator.share({ text }).catch(() => {});
      else navigator.clipboard?.writeText(text).then(() => { ui.note = 'Copied a message with your friend code. Paste it to a friend.'; route(); }, () => {});
      return true;
    }
    if (t.closest('[data-fr-close]')) { document.getElementById('sheet')?.close(); return true; }
    const sd = t.closest('[data-fr-send]');
    if (sd) { openSendSheet(sd.dataset.frSend); return true; }
    const st = t.closest('[data-fr-sendto]');
    if (st) {
      st.disabled = true;
      sendBet(st.dataset.bet, st.dataset.frSendto).then(() => {
        const m = document.getElementById('fr-send-msg'); if (m) { m.className = 'small ok-note'; m.textContent = `Sent to ${st.dataset.name}.`; }
        setTimeout(() => document.getElementById('sheet')?.close(), 900);
      }, (e) => { st.disabled = false; const m = document.getElementById('fr-send-msg'); if (m) m.textContent = nice(e); });
      return true;
    }
    const nk = t.closest('[data-fr-nick]');
    if (nk) {
      const v = prompt(`Nickname for ${nk.dataset.name} (only you see it; leave empty to use their name)`, nk.dataset.nick || '');
      if (v != null) run(() => setNick(nk.dataset.frNick, v));
      return true;
    }
    const rb = t.closest('[data-fr-react]');
    if (rb) {
      const { frReact: em, owner, bet, what } = rb.dataset;
      const bar = rb.closest('.fr-reacts'), my = mine()[`${owner}:${bet}`];
      // Update the buttons at once; the save happens in the background.
      bar?.querySelectorAll('.fr-react').forEach((x) => {
        const was = my === x.dataset.frReact, now = em === x.dataset.frReact && my !== em;
        let n = +(x.querySelector('span')?.textContent || 0) - (was ? 1 : 0) + (now ? 1 : 0);
        x.classList.toggle('on', now); x.setAttribute('aria-pressed', String(now));
        x.innerHTML = `${x.dataset.frReact}${n > 0 ? `<span>${n}</span>` : ''}`;
      });
      react(owner, bet, em, what).catch((err) => { ui.err = err.status === 403 ? 'They need to add you back before you can react.' : nice(err); route(); });
      return true;
    }
    const dg = t.closest('[data-fr-drop]');
    if (dg) { run(() => dropGift(dg.dataset.frDrop)); return true; }
    const rg = t.closest('[data-fr-range]');
    if (rg) { ui.range = rg.dataset.frRange; route(); return true; }
    const ac = t.closest('[data-fr-accept]');
    if (ac) { run(() => accept(ac.dataset.frAccept, ac.dataset.name)); return true; }
    const di = t.closest('[data-fr-dismiss]');
    if (di) { run(() => dismiss(di.dataset.frDismiss)); return true; }
    const rm = t.closest('[data-fr-remove]');
    if (rm) { if (confirm(`Remove ${rm.dataset.name}? They'll stop seeing your bets.`)) run(async () => { await remove(rm.dataset.frRemove); location.hash = '#/friends'; }); return true; }
    if (t.closest('[data-fr-rename]')) { e.preventDefault(); const v = prompt('Your name, as friends see it', profile()?.name || ''); if (v != null) run(() => rename(v)); return true; }
    return false;
  }

  return { view, onSubmit, onClick, active, cleanup, publish, state, init, syncNative, badge, reactBar, reactsOn };
})();
