let app, shownPeople;
const when = t => new Date(t).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
function row(title, small, ...more){
  const li = document.createElement('li'), box = document.createElement('div'), a = document.createElement('strong'), b = document.createElement('small');
  a.textContent = title; b.textContent = small; box.append(a, b); li.append(box, ...more);
  return li;
}
const problem = text => $('problem').textContent = text;
// Saves a change, shows the result, and puts things back if it didn't work.
async function change(path, body){
  problem('');
  try { app = {...app, ...await api(path, body)}; show(); return true; }
  catch (e) { show(); problem(e.message); return false; }
}

// A button that asks once more before doing something that can't be undone.
function confirmButton(text, sure, run){
  const b = Object.assign(document.createElement('button'), {type: 'button', className: 'quiet', textContent: text});
  b.onclick = () => { if (b.dataset.sure) { delete b.dataset.sure; b.textContent = text; return run(); } b.dataset.sure = 1; b.textContent = sure; };
  return b;
}

function show(){
  const {me} = app;
  document.querySelectorAll('.kind').forEach(x => x.textContent = app.label);
  $('nameForm').elements.name.value = me.name;
  $('share').checked = !!me.share;
  $('version').textContent = 'Version ' + app.version;
  $('admin').hidden = !me.admin;
  $('all').hidden = false;
  $('keys').replaceChildren(...app.keys.map(k => row(k.name, `${k.household ? 'For everyone who picks together' : 'For you'}. Made ${k.by ? `by ${k.by}, ` : ''}${when(k.created)}, ${k.used ? 'last used ' + when(k.used) : 'not used yet'}`, confirmButton('Cancel', `Yes, cancel ${k.name}`, () => change('/keys/cancel', {id: k.id})))));
  $('householdKey').hidden = !me.admin;
  $('nowLink').hidden = !app.nowPlaying;
  if (!me.admin) return;
  $('noFailures').hidden = app.failures.length > 0;
  $('failures').replaceChildren(...app.failures.map(f => row(f.what[0].toUpperCase() + f.what.slice(1), `${f.count > 1 ? f.count + ' times, last' : 'Once,'} ${when(f.at)}, from ${f.from}`)));
  $('serverName').textContent = app.serverName;
  $('allowNew').checked = app.allowNew;
  // left alone when nothing changed, so saving something else doesn't undo a half-answered Remove
  const people = JSON.stringify([app.people, me.id]);
  if (people !== shownPeople) $('people').replaceChildren(...app.people.map(p => {
    const li = row(p.name + (p.id === me.id ? ' (you)' : ''), [p.user, p.owner ? 'set this up' : p.admin ? 'administrator' : '', p.stale ? `signed out by ${app.label}` : p.devices === 1 ? '1 device' : `${p.devices} devices`].filter(Boolean).join(', '));
    if (p.id !== me.id && !p.owner) li.append(confirmButton('Remove', `Yes, remove ${p.name}`, () => change('/settings/remove', {id: p.id})));
    return li;
  }));
  shownPeople = people;
  $('serviceList').textContent = app.hasTmdbKey && app.services.length ? app.services.map(x => x.name).join(', ') + '.' : 'No streaming services yet.';
  $('streamingLink').href = app.hasTmdbKey ? 'setup#services' : 'setup#tmdb';
  $('seerrOn').hidden = !app.seerr; $('seerrAddress').textContent = app.seerr;
  $('seerrForm').querySelector('.main-btn').textContent = app.seerr ? 'Save' : 'Connect Seerr';
  if (!$('seerrOff').children.length) $('seerrOff').append(confirmButton('Disconnect', 'Yes, disconnect Seerr', () => change('/settings/no-seerr', {})));
  if (!$('seerrForm').elements.url.value) $('seerrForm').elements.url.value = app.seerr;
  const f = $('addressForm').elements;
  f.server.value = app.server; f.link.value = app.link === app.server ? '' : app.link;
  f.link.placeholder = 'Same as above'; $('linkPart').hidden = app.type === 'plex';
}

/* ---------- keys for other apps ---------- */
onSubmit($('keyForm'), async f => {
  const d = await api('/keys/new', {name: f.name.value, household: f.household.checked});
  $('keyFor').textContent = f.household.checked ? 'as anyone who picks together' : 'as you';
  app.keys = d.keys; show(); $('keyForm').reset();
  $('newKeyText').value = d.key; $('newKey').hidden = false; $('keyForm').hidden = true; $('newKeyText').select();
});
$('copyKey').onclick = async () => {
  $('newKeyText').select();
  const ok = await navigator.clipboard?.writeText($('newKeyText').value).then(() => true, () => false) || document.execCommand('copy');      // the old way, for http addresses
  $('copyKey').textContent = ok ? 'Copied' : 'Select it and copy';
};
$('keyDone').onclick = () => { $('newKeyText').value = ''; $('newKey').hidden = true; $('keyForm').hidden = false; $('copyKey').textContent = 'Copy'; };

/* ---------- this device ---------- */
const DEVICE_TEXT = {
  on: 'Notifications are on. You’ll hear when someone sends you a movie, or says yes to yours.',
  off: 'Get a notification when someone sends you a movie to vote on, or says yes to yours.',
  blocked: 'Notifications are blocked for Off the Shelf. Allow them in this device’s settings, then reload this page.',
  install: 'For notifications on an iPhone or iPad, tap Share, then Add to Home Screen. Open Off the Shelf from its new icon, sign in there, and come back to this page.',
  insecure: 'Notifications and installing the app need a secure (https) address. If you have one for Off the Shelf, open it there.',
  framed: 'To turn on notifications, open Off the Shelf in a window of its own.',
  unsupported: 'This browser can’t show notifications from Off the Shelf.',
};
function showDevice(){
  const s = device.state();
  $('deviceText').textContent = DEVICE_TEXT[s];
  $('notifyOn').hidden = s !== 'off'; $('notifyOff').hidden = $('notifyTest').hidden = s !== 'on';
  $('install').hidden = !device.install;
}
async function deviceButton(b, busy, work){
  const label = b.textContent;
  $('deviceError').textContent = ''; b.disabled = true; b.textContent = busy;
  try { await work(); } catch (e) { $('deviceError').textContent = e.message; }
  b.disabled = false; b.textContent = label;
  showDevice();
}
$('notifyOn').onclick = () => deviceButton($('notifyOn'), 'Turning on…', () => device.turnOn(app.notifyKey));
$('notifyOff').onclick = () => deviceButton($('notifyOff'), 'Turning off…', () => device.turnOff());
$('notifyTest').onclick = () => deviceButton($('notifyTest'), 'Sending…', () => api('/notify/test', {}));
$('install').onclick = async () => { const e = device.install; device.install = null; await e.prompt(); showDevice(); };
addEventListener('installable', showDevice);
device.start(m => { if (m === 'open') location.href = './'; });

onSubmit($('nameForm'), async f => { app = {...app, ...await api('/me', {name: f.name.value})}; show(); });
$('share').onchange = () => change('/me', {share: $('share').checked});
$('allowNew').onchange = () => change('/settings/new-people', {allow: $('allowNew').checked});
$('signOut').onclick = async () => { await api('/logout', {}).catch(() => {}); toSignIn(); };
$('signOutAll').replaceWith(confirmButton('Sign out every device', 'Yes, sign out everyone, including me', async () => { await api('/settings/sign-out-all', {}).catch(e => problem(e.message)); toSignIn(); }));
onSubmit($('seerrForm'), async f => { app = {...app, ...await api('/settings/seerr', {url: f.url.value, key: f.key.value})}; f.key.value = ''; show(); });
onSubmit($('addressForm'), async f => { app = {...app, ...await api('/settings/address', {server: f.server.value, link: f.link.value.trim()})}; show(); });

api('/status').then(s => {
  if (!s.ready) return location.replace('setup');
  if (!s.signedIn) return toSignIn();
  app = s; show(); showDevice();
  if (location.hash === '#device') $('device').scrollIntoView();
  device.keepOn(app).catch(() => {});
}).catch(e => problem(e.message));
