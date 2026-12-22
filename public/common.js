// Shared by every page: small helpers, and talking to the app's server.
const $ = id => document.getElementById(id);

const store = {                               // kept on this device
  memory: {},
  get(k){ try { return JSON.parse(localStorage.getItem('shelf.' + k)) ?? this.memory[k] ?? null; } catch { return this.memory[k] ?? null; } },
  set(k, v){ this.memory[k] = v; try { localStorage.setItem('shelf.' + k, JSON.stringify(v)); } catch {} },
};

const sessionHeader = () => ({'X-Session': store.get('session') || ''});
const forever = new Promise(() => {});
function toSignIn(){
  store.set('session', '');
  location.replace('signin' + (/\/(settings|now)$/.exec(location.pathname)?.[0].replace('/', '?') || ''));
  return forever;                             // the page is being replaced, so nothing waiting on this should carry on
}

async function api(path, body, signal){
  let r;
  const headers = sessionHeader();
  if (body) headers['Content-Type'] = 'application/json';
  try { r = await fetch('api' + path, {method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), signal}); }
  catch { throw new Error('Can’t reach the Off the Shelf container. Check that it’s running.'); }
  const d = await r.json().catch(() => ({}));
  if (d.login) return toSignIn();
  if (!r.ok) throw Object.assign(new Error(d.error || `Error ${r.status}`), {status: r.status, over: d.over});
  return d;
}

// Runs a form's work with its button disabled, and shows any problem above it.
function onSubmit(form, work){
  const btn = form.querySelector('.main-btn'), err = form.querySelector('.error');
  form.onsubmit = async e => {
    e.preventDefault();
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Checking…'; err.textContent = '';
    try { await work(form.elements); } catch (x) { err.textContent = x.message; }
    btn.disabled = false; if (btn.textContent === 'Checking…') btn.textContent = label;
  };
}

// Opens Plex's sign-in page and waits for the person to finish there. Null if they went elsewhere meanwhile.
// Call it straight from a click, so the browser allows the new window.
async function signInWithPlex(base, onWait, isCurrent){
  const win = window.open('', '_blank');
  try {
    const start = await api(base + '/start', {});
    onWait(start.url);
    if (win) { win.opener = null; win.location.href = start.url; }
    for (;;) {
      await new Promise(r => setTimeout(r, 2000));
      if (!isCurrent()) return null;
      const r = await api(base + '/check', {flow: start.flow});
      if (!r.waiting) return isCurrent() ? {...r, flow: start.flow} : null;
    }
  } finally { win?.close(); }
}
