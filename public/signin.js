const next = () => location.replace({'?settings': 'settings', '?now': 'now'}[location.search] || './');
function done(r){ store.set('session', r.session); store.set('who', null); next(); }

onSubmit($('password'), async f => {
  try { done(await api('/login', {user: f.user.value, password: f.password.value})); }
  finally { f.password.value = ''; }
});
onSubmit($('plex'), async () => {
  const btn = $('plex').querySelector('.main-btn');
  try { done(await signInWithPlex('/login/plex', url => { $('plexLink').href = url; $('plexWait').hidden = false; btn.hidden = true; }, () => true)); }
  finally { $('plexWait').hidden = true; btn.hidden = false; }
});

function notice(text){ $('notice').hidden = false; $('notice').querySelector('.error').textContent = text; }
$('retry').onclick = () => location.reload();
api('/status').then(s => {
  if (!s.ready) return location.replace('setup');
  if (s.signedIn) return next();
  if (s.needsHttps) return notice('Signing in from outside your home needs a secure (https) address. If you run this picker and already use one, set your proxy to send the X-Forwarded-Proto header.');
  const form = $(s.type === 'plex' ? 'plex' : 'password');
  form.querySelectorAll('.kind').forEach(x => x.textContent = s.label);
  form.hidden = false;
  form.querySelector('input, .main-btn').focus();
}).catch(e => notice(e.message));
