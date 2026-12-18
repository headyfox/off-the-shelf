let app, shownPeople;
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
  if (!me.admin) return;
  $('serverName').textContent = app.serverName;
  $('allowNew').checked = app.allowNew;
  // left alone when nothing changed, so saving something else doesn't undo a half-answered Remove
  const people = JSON.stringify([app.people, me.id]);
  if (people !== shownPeople) $('people').replaceChildren(...app.people.map(p => {
    const li = document.createElement('li'), box = document.createElement('div'), name = document.createElement('strong'), info = document.createElement('small');
    name.textContent = p.name + (p.id === me.id ? ' (you)' : '');
    info.textContent = [p.user, p.owner ? 'set this up' : p.admin ? 'administrator' : '', p.stale ? `signed out by ${app.label}` : p.devices === 1 ? '1 device' : `${p.devices} devices`].filter(Boolean).join(', ');
    box.append(name, info); li.append(box);
    if (p.id !== me.id && !p.owner) li.append(confirmButton('Remove', `Yes, remove ${p.name}`, () => change('/settings/remove', {id: p.id})));
    return li;
  }));
  shownPeople = people;
  $('serviceList').textContent = app.hasTmdbKey && app.services.length ? app.services.map(x => x.name).join(', ') + '.' : 'No streaming services yet.';
  $('streamingLink').href = app.hasTmdbKey ? 'setup#services' : 'setup#tmdb';
  const f = $('addressForm').elements;
  f.server.value = app.server; f.link.value = app.link === app.server ? '' : app.link;
  f.link.placeholder = 'Same as above'; $('linkPart').hidden = app.type === 'plex';
}

onSubmit($('nameForm'), async f => { app = {...app, ...await api('/me', {name: f.name.value})}; show(); });
$('share').onchange = () => change('/me', {share: $('share').checked});
$('allowNew').onchange = () => change('/settings/new-people', {allow: $('allowNew').checked});
$('signOut').onclick = async () => { await api('/logout', {}).catch(() => {}); toSignIn(); };
$('signOutAll').replaceWith(confirmButton('Sign out every device', 'Yes, sign out everyone, including me', async () => { await api('/settings/sign-out-all', {}).catch(e => problem(e.message)); toSignIn(); }));
onSubmit($('addressForm'), async f => { app = {...app, ...await api('/settings/address', {server: f.server.value, link: f.link.value.trim()})}; show(); });

api('/status').then(s => {
  if (!s.ready) return location.replace('setup');
  if (!s.signedIn) return toSignIn();
  app = s; show();
}).catch(e => problem(e.message));
