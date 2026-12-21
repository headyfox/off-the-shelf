// First setup. Settings also sends admins here for the two streaming steps (setup#tmdb and setup#services).
const STEPS = {server: 'server', account: 'account', plex: 'plex', tmdb: 'tmdb', services: 'services-step', seerr: 'seerr'};
const LABEL = {jellyfin: 'Jellyfin', emby: 'Emby', plex: 'Plex'};
let app = {ready: false, hasTmdbKey: false, services: []}, address = null, chosen = new Map();     // address: {type, server, name} once checked
let fromSettings = false, plexRun = 0, plexFlow = null;
const type = () => $('server').elements.type.value;
const finish = () => location.replace(fromSettings ? 'settings' : './');
const afterStreaming = () => fromSettings ? finish() : go('seerr');          // Seerr comes next only the first time

function showType(){
  const t = type() || app.type;
  document.querySelectorAll('.kind').forEach(x => x.textContent = LABEL[t] || 'library');
  $('addressPart').hidden = !t || t === 'plex'; $('plexPart').hidden = t !== 'plex';
  const b = $('server').querySelector('.main-btn');
  b.disabled = !t; b.textContent = t === 'plex' ? 'Continue' : 'Connect';
}
document.querySelectorAll('[name=type]').forEach(x => x.onchange = () => { address = null; showType(); $('server').querySelector('.error').textContent = ''; });

function go(step){
  plexRun++;                                       // stop waiting on Plex if the person moved elsewhere
  if (step === 'account' && address.type === 'plex') step = 'plex';
  const done = {server: !!address || app.ready, account: app.ready, tmdb: app.hasTmdbKey, services: app.hasTmdbKey && app.services.length > 0, seerr: !!app.hasSeerr};
  const open = {server: !app.ready, account: !app.ready && !!address, tmdb: app.ready, services: app.hasTmdbKey, seerr: app.ready};
  document.querySelector('.steps').hidden = fromSettings;
  for (const b of document.querySelectorAll('.steps button')) {
    const s = b.dataset.go, li = b.parentElement;
    li.classList.toggle('done', !!done[s]); b.disabled = !open[s];
    s === (step === 'plex' ? 'account' : step) ? li.setAttribute('aria-current', 'step') : li.removeAttribute('aria-current');
  }
  for (const [s, id] of Object.entries(STEPS)) $(id).hidden = s !== step;
  const box = $(STEPS[step]), err = box.querySelector('.error');
  err.textContent = '';
  if (step === 'account') $('found').textContent = `Found “${address.name}”. Use the account you watch movies with.`;
  if (step === 'tmdb') $('tmdb').elements.key.placeholder = app.hasTmdbKey ? 'Saved. Leave blank to keep it.' : '';
  if (step === 'plex') resetPlex();
  if (step === 'services') loadRegions().catch(e => err.textContent = e.message);
  ([...box.querySelectorAll('input:not([type=search],[type=radio]),#plexGo')].find(x => x.offsetParent) || box.querySelector('h1')).focus();
}
document.querySelectorAll('.steps button').forEach(b => b.onclick = () => go(b.dataset.go));

onSubmit($('server'), async f => {
  address = type() === 'plex' ? {type: 'plex'} : {...await api('/setup/server', {type: type(), server: f.server.value}), link: f.link.value.trim()};
  go('account');
});
onSubmit($('account'), async f => {
  const r = await api('/setup/account', {type: address.type, server: address.server, link: address.link, user: f.user.value, password: f.password.value});
  f.password.value = '';
  await connected(r);
});
async function connected(r){
  store.set('session', r.session);
  app = await api('/status');
  const n = r.movies;
  $('library').textContent = n ? `${app.label} is connected, with ${n.toLocaleString()} ${n === 1 ? 'movie' : 'movies'}.` :
    `${app.label} is connected, but this account can’t see any movies. Check its library access in ${app.label}.`;
  go('tmdb');
}

/* ---------- Plex: sign in on its page, then connect to a server ---------- */
function resetPlex(){
  plexFlow = null;
  $('plexServers').hidden = $('plexAddress').hidden = $('plexWait').hidden = true;
  $('plex').elements.address.value = '';
  $('plexGo').hidden = false; $('plexGo').textContent = 'Sign in with Plex';
}
async function connectPlex(){
  const f = $('plex').elements;
  let r;
  try { r = await api('/setup/plex/connect', {flow: plexFlow, server: f.server.value, address: f.address.value.trim()}); }
  catch (e) { $('plexAddress').hidden = false; throw e; }
  await connected(r);
}
$('plex').onsubmit = async e => {
  e.preventDefault();
  const err = $('plex').querySelector('.error'), btn = $('plexGo'), run = ++plexRun;
  err.textContent = ''; btn.disabled = true;
  try {
    if (plexFlow) return await connectPlex();
    const r = await signInWithPlex('/setup/plex', url => { $('plexLink').href = url; $('plexWait').hidden = false; btn.hidden = true; }, () => run === plexRun);
    if (!r) return;
    plexFlow = r.flow;
    $('plexWait').hidden = true; btn.hidden = false; btn.textContent = 'Connect';
    $('plex').elements.server.replaceChildren(...r.servers.map(x => new Option(x.name, x.id)));
    $('plexServers').hidden = r.servers.length < 2;
    if (r.servers.length === 1) await connectPlex(); else $('plex').elements.server.focus();
  } catch (x) {
    if (!plexFlow) resetPlex();
    err.textContent = x.message;
  } finally { btn.disabled = false; }
};

/* ---------- streaming ---------- */
onSubmit($('tmdb'), async f => {
  if (f.key.value.trim() || !app.hasTmdbKey) Object.assign(app, await api('/settings/tmdb', {key: f.key.value}));
  f.key.value = '';
  go('services');
});
$('skip').onclick = async () => {
  try { Object.assign(app, await api('/settings/no-streaming', {})); afterStreaming(); }
  catch (e) { $('tmdb').querySelector('.error').textContent = e.message; }
};
onSubmit($('services-step'), async () => {
  if (!chosen.size) throw new Error(`Tick at least one service, or go back to Streaming and choose “Use ${app.label} only”.`);
  Object.assign(app, await api('/settings/services', {region: $('region').value, services: [...chosen].map(([id, name]) => ({id, name}))}));
  afterStreaming();
});

/* ---------- Seerr ---------- */
onSubmit($('seerr'), async f => {
  await api('/settings/seerr', {url: f.url.value, key: f.key.value});
  f.key.value = '';
  finish();
});
$('skipSeerr').onclick = finish;

async function loadRegions(){
  if ($('region').options.length) return;
  const {results} = await api('/tmdb/watch/providers/regions');
  results.sort((a, b) => a.english_name.localeCompare(b.english_name));
  $('region').replaceChildren(...results.map(x => new Option(x.english_name, x.iso_3166_1)));
  const guess = (navigator.language.split('-')[1] || '').toUpperCase();
  for (const c of [app.services.length ? app.region : guess, 'US']) { $('region').value = c; if ($('region').selectedIndex >= 0) break; }
  chosen = new Map(app.services.map(x => [x.id, x.name]));
  await loadServices();
}
async function loadServices(){
  const region = $('region').value, {results} = await api('/tmdb/watch/providers/movie?watch_region=' + region);
  if (region !== $('region').value) return;
  const ids = new Set(results.map(x => x.provider_id)), rank = x => x.display_priorities?.[region] ?? x.display_priority ?? 999;
  for (const id of chosen.keys()) if (!ids.has(id)) chosen.delete(id);
  results.sort((a, b) => chosen.has(b.provider_id) - chosen.has(a.provider_id) || rank(a) - rank(b));
  $('find').value = '';
  $('services').replaceChildren(...results.map(x => {
    const label = document.createElement('label'), box = document.createElement('input'), img = document.createElement('img');
    box.type = 'checkbox'; box.checked = chosen.has(x.provider_id);
    box.onchange = () => box.checked ? chosen.set(x.provider_id, x.provider_name) : chosen.delete(x.provider_id);
    img.alt = ''; img.loading = 'lazy';
    if (x.logo_path) img.src = 'https://image.tmdb.org/t/p/w92' + x.logo_path; else img.hidden = true;
    label.append(box, img, x.provider_name);
    return label;
  }));
}
$('region').onchange = () => loadServices().catch(e => $('services-step').querySelector('.error').textContent = e.message);
$('find').oninput = () => { const q = $('find').value.trim().toLowerCase();
  for (const l of $('services').children) l.hidden = !l.textContent.toLowerCase().includes(q); };
$('find').onkeydown = e => { if (e.key === 'Enter') e.preventDefault(); };
$('changeKey').onclick = () => go('tmdb');

api('/status').then(s => {
  const step = location.hash.slice(1);
  if (s.ready) {
    if (!s.signedIn) return toSignIn();
    if (!s.me.admin || !['tmdb', 'services'].includes(step)) return location.replace('./');
    fromSettings = true;
  }
  Object.assign(app, s);
  showType();
  go(!s.ready ? 'server' : step === 'services' && s.hasTmdbKey ? 'services' : 'tmdb');
}).catch(e => { showType(); go('server'); $('server').querySelector('.error').textContent = e.message; });
