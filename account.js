/* Accounts: sign in with an email and password, and your settings are saved to your account and
 * synced to your other devices (Firebase Authentication + Cloud Firestore, through their REST APIs).
 * Saved: Sleeper account, favorite teams, colors, ESPN leagues, Yahoo helper address.
 * Not saved: ESPN cookies and Yahoo sign-ins, which are logins and stay on each device. */
window.Account = (() => {
  const CFG = window.GD_FIREBASE && window.GD_FIREBASE.apiKey && window.GD_FIREBASE.projectId ? window.GD_FIREBASE : null;
  const SYNC = ['user', 'favs', 'theme', 'espn', 'yahoo-worker', 'bets'];
  const AUTH = 'https://identitytoolkit.googleapis.com/v1/accounts:';
  const TOKEN = 'https://securetoken.googleapis.com/v1/token';
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ls = localStorage;
  const read = (k) => { try { return JSON.parse(ls.getItem('gd:' + k)); } catch { return null; } };
  const write = (k, v) => { try { if (v == null) ls.removeItem('gd:' + k); else ls.setItem('gd:' + k, JSON.stringify(v)); } catch {} };
  const session = () => read('acct');
  const signedIn = () => !!(CFG && session()?.rt);
  const ui = { err: '', note: '', busy: false, mode: 'in' };

  /* ---------- Firebase calls ---------- */
  const MSG = {
    EMAIL_EXISTS: 'That email already has an account. Sign in instead.',
    EMAIL_NOT_FOUND: 'Wrong email or password.', INVALID_PASSWORD: 'Wrong email or password.', INVALID_LOGIN_CREDENTIALS: 'Wrong email or password.',
    INVALID_EMAIL: 'That isn\'t a valid email address.', MISSING_PASSWORD: 'Enter a password.', USER_DISABLED: 'This account has been turned off.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many tries. Wait a few minutes and try again.', OPERATION_NOT_ALLOWED: 'Email sign-in isn\'t turned on yet (Firebase → Authentication → Email/Password).',
    TOKEN_EXPIRED: 'Please sign in again.', USER_NOT_FOUND: 'Please sign in again.', INVALID_REFRESH_TOKEN: 'Please sign in again.', CREDENTIAL_TOO_OLD_LOGIN_AGAIN: 'Sign out and in again first, then try once more.',
  };
  async function call(url, body, form) {
    let r;
    try {
      r = await fetch(url, form
        ? { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch { throw new Error('Couldn\'t connect. Check your internet connection.'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      const code = String(d.error?.message || '').split(' ')[0].split(':')[0];
      const e = new Error(code.startsWith('WEAK_PASSWORD') ? 'Use a password with at least 6 characters.' : MSG[code] || `Sign-in failed (${code || r.status}).`);
      e.code = code; throw e;
    }
    return d;
  }
  const saveSession = (email, uid, idt, rt, exp) => write('acct', { email, uid, idt, rt, exp: Date.now() + (+exp || 3600) * 1000 });
  async function idToken(force) {
    const s = session();
    if (!s?.rt) throw new Error('Signed out.');
    if (!force && s.idt && Date.now() < s.exp - 60_000) return s.idt;
    try {
      const d = await call(`${TOKEN}?key=${CFG.apiKey}`, { grant_type: 'refresh_token', refresh_token: s.rt }, true);
      saveSession(s.email, d.user_id || s.uid, d.id_token, d.refresh_token, d.expires_in);
      return d.id_token;
    } catch (e) {
      if (MSG[e.code] === MSG.TOKEN_EXPIRED) { write('acct', null); ui.err = 'Your sign-in ended. Sign in again to keep saving.'; }
      throw e;
    }
  }
  const docUrl = () => `https://firestore.googleapis.com/v1/projects/${CFG.projectId}/databases/(default)/documents/users/${session().uid}`;
  async function db(method, body) {
    for (let i = 0; i < 2; i++) {
      const r = await fetch(docUrl(), { method, headers: { Authorization: `Bearer ${await idToken(i > 0)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
      if ((r.status === 401 || r.status === 403) && !i) continue;
      if (r.status === 404 && method === 'GET') return null;
      if (!r.ok) throw new Error(`Couldn't reach your saved settings (${r.status}).`);
      return method === 'DELETE' ? null : r.json();
    }
  }

  // Any Firestore document or collection (used by Friends). path like 'profiles/<uid>'. Returns null for a missing
  // document; throws an Error with .status for anything else that fails.
  async function fs(path, method = 'GET', body, query = '') {
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`https://firestore.googleapis.com/v1/projects/${CFG.projectId}/databases/(default)/documents/${path}${query}`,
        { method, headers: { Authorization: `Bearer ${await idToken(i > 0)}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
      if (r.status === 401 && !i) continue;
      if (r.status === 404 && (method === 'GET' || method === 'DELETE')) return null;
      if (!r.ok) { const e = new Error(`Couldn't reach Gridiron Desk's servers (${r.status}).`); e.status = r.status; throw e; }
      return method === 'DELETE' ? null : r.json();
    }
  }

  /* ---------- syncing ---------- */
  let applying = false, timer = null, lastPull = 0;
  const snapshot = () => Object.fromEntries(SYNC.map((k) => [k, ls.getItem('gd:' + k)]));
  async function push() {
    clearTimeout(timer); timer = null;
    if (!signedIn()) return;
    const at = Date.now();
    await db('PATCH', { fields: { data: { stringValue: JSON.stringify(snapshot()) }, updated: { integerValue: String(at) } } });
    write('acct-at', at);
  }
  const schedulePush = () => { if (!signedIn() || applying) return; clearTimeout(timer); timer = setTimeout(() => push().catch(() => {}), 1500); };
  // Anything the app saves to one of the synced keys is uploaded a moment later.
  const watch = (name) => {
    const orig = Storage.prototype[name];
    Storage.prototype[name] = function (k, ...rest) {
      const out = orig.call(this, k, ...rest);
      if (this === localStorage && typeof k === 'string' && k.startsWith('gd:') && SYNC.includes(k.slice(3))) schedulePush();
      return out;
    };
  };
  if (CFG) { watch('setItem'); watch('removeItem'); }

  // Downloads the saved settings when they're newer than this device's. Returns true when it changed anything.
  async function pull({ uploadIfEmpty = true } = {}) {
    if (!signedIn()) return false;
    lastPull = Date.now();
    const doc = await db('GET');
    const at = +(doc?.fields?.updated?.integerValue || 0);
    if (!doc || !doc.fields?.data) { if (uploadIfEmpty) await push(); return false; }
    if (at <= (+read('acct-at') || 0)) return false;
    let data = {};
    try { data = JSON.parse(doc.fields.data.stringValue || '{}'); } catch {}
    const before = JSON.stringify(snapshot());
    applying = true;
    try { for (const k of SYNC) { const v = data[k]; if (v == null) ls.removeItem('gd:' + k); else ls.setItem('gd:' + k, v); } }
    finally { applying = false; }
    write('acct-at', at);
    return JSON.stringify(snapshot()) !== before;
  }

  // On opening the app and on coming back to it: fetch newer settings saved on another device, then reload to show them.
  function start() {
    if (!signedIn()) return;
    const check = () => pull().then((changed) => { if (changed) location.reload(); }).catch(() => {});
    check();
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastPull > 30_000) check(); });
  }

  /* ---------- signing in and out ---------- */
  async function signIn(email, password, create, rerender) {
    ui.err = ''; ui.note = ''; ui.busy = true; rerender();
    try {
      const d = await call(`${AUTH}${create ? 'signUp' : 'signInWithPassword'}?key=${CFG.apiKey}`, { email: email.trim(), password, returnSecureToken: true });
      saveSession(d.email || email.trim(), d.localId, d.idToken, d.refreshToken, d.expiresIn);
      write('acct-at', 0);
      // A new account starts from this device's settings; signing in brings back the saved ones.
      const changed = create ? (await push(), false) : await pull();
      ui.busy = false;
      if (changed) { location.reload(); return; }
      ui.note = create ? 'Account created. Your settings are saved.' : 'Signed in. Your settings are saved.';
    } catch (e) { ui.err = e.message; ui.busy = false; }
    rerender();
  }
  async function resetPassword(email, rerender) {
    ui.err = ''; ui.note = '';
    if (!email.trim()) { ui.err = 'Type your email above first.'; return rerender(); }
    try { await call(`${AUTH}sendOobCode?key=${CFG.apiKey}`, { requestType: 'PASSWORD_RESET', email: email.trim() }); ui.note = `If ${email.trim()} has an account, a reset link is on its way. Check your email.`; }
    catch (e) { ui.err = e.message; }
    rerender();
  }
  function signOut(rerender) { clearTimeout(timer); write('acct', null); write('acct-at', null); window.Friends?.syncNative?.(); window.Friends?.badge?.(0); ui.note = 'Signed out. Your settings stay on this device.'; ui.err = ''; rerender(); }
  async function deleteAccount(rerender) {
    if (!confirm('Delete your Gridiron Desk account and the settings saved to it? Settings on this device stay.')) return;
    ui.err = '';
    try {
      await window.Friends?.cleanup?.().catch?.(() => {});
      await db('DELETE');
      await call(`${AUTH}delete?key=${CFG.apiKey}`, { idToken: await idToken(true) });
      write('acct', null); write('acct-at', null); ui.note = 'Your account and its saved settings were deleted.';
    } catch (e) { ui.err = e.message; }
    rerender();
  }

  /* ---------- Settings section ---------- */
  function settingsSection() {
    if (!CFG) return '';
    const s = session();
    const at = +read('acct-at') || 0;
    const msgs = `${ui.note ? `<p class="small ok-note">${esc(ui.note)}</p>` : ''}<p class="err" role="alert">${esc(ui.err)}</p>`;
    if (signedIn()) {
      return `<section class="set"><h2>Your account</h2>
        <p>Signed in as <b>${esc(s.email)}</b>.</p>
        <p class="small">Your Sleeper account, favorite teams, colors, bets, ESPN leagues and Yahoo helper are saved to your account and come back on any phone you sign in on. ESPN cookies and Yahoo sign-ins stay on each device.${at ? ` Last saved ${esc(new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}.` : ''}</p>
        <div class="row"><button type="button" class="ghost" data-cloud-out>Sign out</button><button type="button" class="ghost" data-cloud-delete>Delete account</button></div>
        ${msgs}</section>`;
    }
    const create = ui.mode === 'up';
    return `<section class="set"><h2>Your account</h2>
      <p class="small">${create ? 'Create an account with your email so your settings are saved and come back on any phone.' : 'Sign in with your email to save your settings and get them back on any phone.'}</p>
      <form id="cloud-form" class="cloud-form">
        <input id="cloud-email" type="email" placeholder="Email" autocomplete="email" required>
        <input id="cloud-pass" type="password" placeholder="Password${create ? ' (6 or more characters)' : ''}" autocomplete="${create ? 'new-password' : 'current-password'}" minlength="6" required>
        <button type="submit" ${ui.busy ? 'disabled' : ''}>${ui.busy ? 'One moment…' : create ? 'Create account' : 'Sign in'}</button>
      </form>
      <p class="small">${create ? 'Have an account? <a href="#" data-cloud-mode="in">Sign in</a>' : 'New here? <a href="#" data-cloud-mode="up">Create an account</a> · <a href="#" data-cloud-reset>Forgot password?</a>'}</p>
      ${msgs}</section>`;
  }
  function onSubmit(e, rerender) {
    if (e.target.id !== 'cloud-form') return false;
    e.preventDefault();
    signIn(document.getElementById('cloud-email').value, document.getElementById('cloud-pass').value, ui.mode === 'up', rerender);
    return true;
  }
  function onClick(e, rerender) {
    const m = e.target.closest('[data-cloud-mode]');
    if (m) { e.preventDefault(); ui.mode = m.dataset.cloudMode; ui.err = ''; ui.note = ''; rerender(); return true; }
    if (e.target.closest('[data-cloud-reset]')) { e.preventDefault(); resetPassword(document.getElementById('cloud-email')?.value || '', rerender); return true; }
    if (e.target.closest('[data-cloud-out]')) { signOut(rerender); return true; }
    if (e.target.closest('[data-cloud-delete]')) { deleteAccount(rerender); return true; }
    return false;
  }

  return { enabled: !!CFG, signedIn, uid: () => session()?.uid || null, fs, start, settingsSection, onSubmit, onClick, push, pull };
})();
