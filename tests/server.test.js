const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {world} = require('./app.js');

// runs a test against a fresh app and always cleans up
const check = (name, options, fn) => test(name, async () => { const w = await world(options); try { await fn(w); } finally { await w.close(); } });
const movies = async (call, who) => { const all = []; for (;;) { const d = await call(`/movies?who=${who}&start=${all.length}`); assert.equal(d.status, 200, d.error); all.push(...d.Items); if (all.length >= d.TotalRecordCount) return all; } };
const soon = async (fn, want) => { for (let i = 0; i < 40 && fn() !== want; i++) await new Promise(r => setTimeout(r, 50)); assert.equal(fn(), want); };
const INTERNET = {'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Proto': 'https'};
// moves the app's idea of "a while ago" on, by restarting it: it asks the media server about everyone again
const later = async w => { await w.down(); await w.up(); };

/* ---------- media servers ---------- */
check('Jellyfin: finds the server, signs in and lists every movie', {}, async w => {
  assert.equal((await w.call('/status')).ready, false);
  assert.match((await w.call('/setup/server', {type: 'jellyfin', server: 'localhost:1'})).error, /Inside a container/);
  assert.match((await w.call('/setup/server', {type: 'emby', server: w.at.jellyfin})).error, /a Jellyfin server/);
  assert.equal((await w.call('/setup/server', {type: 'jellyfin', server: w.at.jellyfin + '/web/#/home'})).name, 'Den');
  assert.match((await w.call('/setup/account', {type: 'jellyfin', server: w.at.jellyfin, user: 'sam', password: 'nope'})).error, /Wrong username or password/);
  assert.equal((await w.call('/status')).ready, false);
  assert.equal((await w.setUp()).movies, 620);
  const {me} = await w.call('/status'), list = await movies(w.call, me.id);
  assert.equal(new Set(list.map(m => m.Id)).size, 620);
  for (const kind of ['poster', 'backdrop']) {
    const image = await fetch(`${w.url}/api/${kind}/${me.id}/${list[0].Id}`, {headers: {'X-Session': w.session}});
    assert.equal(image.headers.get('content-type'), 'image/svg+xml');
  }
});
check('Emby: signs in and lists every movie', {}, async w => {
  assert.equal((await w.setUp('sam', 'emby')).movies, 620);
  const s = await w.call('/status');
  assert.equal((await movies(w.call, s.me.id)).length, 620);
  assert.match(s.profiles[0].itemLink, /web\/index\.html#!\/item\?id=\{id\}/);
  const alex = await w.as('alex');
  assert.equal((await alex('/status')).me.name, 'alex');
});

async function plexFlow(w, base){
  const {flow, url} = await w.call(base + '/start', {}, {'X-Session': ''});
  assert.match(url, /^https:\/\/app\.plex\.tv\/auth#\?/);
  assert.equal((await w.call(base + '/check', {flow})).waiting, true);
  return {flow, ...await w.call(base + '/check', {flow})};
}
check('Plex: PIN sign-in, finds the server, fills in genres', {}, async w => {
  const f = await plexFlow(w, '/setup/plex');
  assert.deepEqual(f.servers, [{id: 'plex-server', name: 'Basement'}]);
  const r = await w.call('/setup/plex/connect', {flow: f.flow, server: 'plex-server'});
  assert.equal(r.movies, 620, r.error);
  w.session = r.session;
  const list = await movies(w.call, (await w.call('/status')).me.id);
  assert.ok(list.every(m => m.Genres.length === 1));
  assert.equal(list[7].ProviderIds.Tmdb, '1007');
  assert.equal(list.filter(m => m.UserData.Played).length, 310);
});
check('Plex: falls back to a typed address', {}, async w => {
  w.plex.state.reachable = false;
  const {flow} = await plexFlow(w, '/setup/plex');
  assert.match((await w.call('/setup/plex/connect', {flow, server: 'plex-server'})).error, /can’t reach it/);
  assert.equal((await w.call('/setup/plex/connect', {flow, server: 'plex-server', address: w.at.plex})).movies, 620);
});
check('Plex: others sign in, only with access to this server, and lose it when it’s revoked', {}, async w => {
  const {flow} = await plexFlow(w, '/setup/plex');
  w.session = (await w.call('/setup/plex/connect', {flow, server: 'plex-server'})).session;
  Object.assign(w.plex.state, {user: {uuid: 'px-sam', title: 'Alex'}, owned: false});        // same display name, different person
  const r = await plexFlow(w, '/login/plex'), s = await w.call('/status', null, {'X-Session': r.session});
  assert.equal(s.me.name, 'Alex 2'); assert.equal(s.me.admin, false);
  w.plex.state.hasServer = false;
  assert.match((await plexFlow(w, '/login/plex')).error, /can’t use this server/);
  w.plex.state.revoked = true; await later(w);
  assert.equal((await w.call('/status', null, {'X-Session': r.session})).signedIn, false);
});

/* ---------- signing in ---------- */
check('a first sign-in creates a profile, and the next one finds it again', {}, async w => {
  await w.setUp();
  const alex = await w.as('alex'), id = (await alex('/status')).me.id, again = await w.as('ALEX');
  assert.equal((await again('/status')).me.id, id);
  assert.notEqual(again.session, alex.session);
  assert.equal((await alex('/status')).signedIn, true, 'the first device stays signed in');
  assert.equal((await movies(alex, id)).filter(m => m.UserData.Played).length, 310);
  assert.equal((await w.call('/status')).people.length, 2);
  await soon(() => w.jellyfin.tokens.size, 2);
  await alex('/logout', {});
  assert.equal((await alex('/status')).signedIn, false);
  assert.equal((await again('/status')).signedIn, true);
});

check('nothing is given away before signing in', {}, async w => {
  await w.setUp(); const id = (await w.call('/status')).me.id;
  const out = {'X-Session': ''}, s = await w.call('/status', null, out);
  assert.deepEqual(s, {ready: true, signedIn: false, label: 'Jellyfin', type: 'jellyfin', needsHttps: false, status: 200});
  for (const session of ['', 'x', w.session.slice(1), '__proto__', 'constructor'])
    for (const route of ['/movies?who=' + id, '/shown?who=' + id, `/poster/${id}/1`, `/backdrop/${id}/1`, '/trailer?ids=lib00000004', '/tmdb/discover/movie', '/nope']) {
      const d = await w.call(route, null, {'X-Session': session});
      assert.equal(d.status, 401, route); assert.equal(d.login, true);
    }
  for (const route of ['/me', '/shown', '/logout', '/settings/tmdb', '/settings/services', '/settings/no-streaming', '/settings/address', '/settings/new-people', '/settings/remove', '/settings/sign-out-all'])
    assert.equal((await w.call(route, {}, out)).status, 401, route);
  for (const route of ['/setup/server', '/setup/account', '/setup/plex/start', '/setup/plex/check', '/setup/plex/connect'])
    for (const h of [out, {}]) assert.equal((await w.call(route, {type: 'jellyfin', server: w.at.emby}, h)).status, 403, 'setup is closed: ' + route);
  w.jellyfin.state.down = true;
  const d = await w.call('/login', {user: 'sam', password: 'correct'}, out);
  assert.equal(d.status, 502); assert.ok(!d.error.includes('127.0.0.1'), 'the server’s address stays private');
});

check('secrets never reach the browser, and passwords and session keys are never saved', {}, async w => {
  await w.setUp(); await w.call('/settings/tmdb', {key: 'tmdb-key'});
  const s = await w.call('/status'), seen = JSON.stringify([s, await w.call('/movies?who=' + s.me.id), await w.call('/me', {name: 'Sammy'})]);
  for (const secret of [...w.jellyfin.tokens.keys(), 'tmdb-key']) assert.ok(!seen.includes(secret));
  for (const file of ['settings.json', 'sessions.json']) {
    assert.ok(!w.file(file).includes('correct')); assert.ok(!w.file(file).includes(w.session));
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(w.data, file)).mode & 0o777, 0o600);
  }
});

check('guessing is limited for each account and each address, even in a burst', {}, async w => {
  await w.setUp();
  const guess = (user, ip, password = 'guess') => w.call('/login', {user, password}, {'X-Session': '', 'X-Forwarded-For': ip, 'X-Forwarded-Proto': 'https'});
  const before = w.jellyfin.state.logins;
  // one account, a new address every time
  const burst = await Promise.all(Array.from({length: 40}, (_, i) => guess('sam', `203.0.113.${i}`)));
  assert.equal(burst.filter(r => r.status === 400).length, 10);
  assert.equal(w.jellyfin.state.logins - before, 10, 'the rest never reach Jellyfin');
  assert.equal((await guess('SAM ', '203.0.113.200', 'correct')).status, 429);
  assert.equal((await w.call('/status')).signedIn, true, 'devices already signed in are not affected');
  assert.ok((await guess('alex', '203.0.113.201', 'correct')).session, 'other accounts are not affected');
  // one address, a new account every time. Made-up addresses on the left don't help
  const many = []; for (let i = 0; i < 14; i++) many.push((await guess('user' + i, `198.51.100.${i}, 203.0.113.250`)).status);
  assert.deepEqual(many, [...Array(10).fill(400), ...Array(4).fill(429)]);
  // right passwords don't use up tries
  for (let i = 0; i < 15; i++) assert.ok((await guess('kim', '203.0.113.251', 'correct')).session);
});

check('signing in from outside needs https', {}, async w => {
  await w.setUp();
  const login = h => w.call('/login', {user: 'alex', password: 'correct'}, {'X-Session': '', ...h});
  for (const h of [{'X-Forwarded-For': '203.0.113.9'}, {'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Proto': 'http'}, {'X-Forwarded-Host': 'movies.example.com'}, {'X-Forwarded-Host': '203.0.113.9:8095'}]) {
    assert.equal((await w.call('/status', null, {'X-Session': '', ...h})).needsHttps, true);
    assert.equal((await login(h)).status, 403);
  }
  assert.equal(w.jellyfin.state.logins, 1, 'those passwords were never passed on');
  for (const h of [INTERNET, {'X-Forwarded-Host': 'movies.example.com', 'X-Forwarded-Proto': 'https'}, {'X-Forwarded-For': '192.168.1.9'}, {'X-Forwarded-Host': 'nas.local:8095'}, {'X-Forwarded-Host': 'nas.tail1234.ts.net'}]) assert.ok((await login(h)).session);
});
check('ALLOW_HTTP turns that off', {env: {ALLOW_HTTP: 'true'}}, async w => {
  await w.setUp();
  assert.ok((await w.call('/login', {user: 'alex', password: 'correct'}, {'X-Forwarded-For': '203.0.113.9'})).session);
});

check('first setup is refused from the internet, with or without https', {env: {ALLOW_HTTP: 'true'}}, async w => {
  for (const h of [INTERNET, {'X-Forwarded-For': '203.0.113.9, 10.0.0.2'}, {'X-Real-IP': '2001:db8::1'}, {'X-Forwarded-Host': 'movies.example.com', 'X-Forwarded-Proto': 'https'}])
    for (const route of ['/setup/server', '/setup/account', '/setup/plex/start']) assert.equal((await w.call(route, {type: 'jellyfin', server: w.at.jellyfin, user: 'sam', password: 'correct'}, h)).status, 403);
  assert.equal((await w.call('/setup/server', {type: 'jellyfin', server: w.at.jellyfin}, {'X-Forwarded-For': '192.168.1.9'})).status, 200);
});

/* ---------- losing access ---------- */
check('disabling or removing someone in Jellyfin ends their access here', {}, async w => {
  await w.setUp(); const alex = await w.as('alex'), kim = await w.as('kim');
  w.jellyfin.state.disabled.add('alex');
  for (const [t, x] of w.jellyfin.tokens) if (x.user === 'kim') w.jellyfin.tokens.delete(t);
  await later(w);
  assert.equal((await alex('/status')).signedIn, false);
  assert.equal((await kim('/me', {name: 'K'})).status, 401);
  assert.equal((await w.as('alex')).status, 400);
  const people = (await w.call('/status')).people;
  assert.deepEqual(people.map(p => [p.name, p.stale, p.devices]), [['sam', false, 1], ['alex', true, 0], ['kim', true, 0]]);
  w.jellyfin.state.disabled.delete('alex');
  assert.equal((await alex('/status')).signedIn, false, 'the old session stays ended');
  assert.equal((await (await w.as('alex'))('/status')).signedIn, true);
});
check('nobody is thrown out because the media server is down', {}, async w => {
  await w.setUp(); const alex = await w.as('alex');
  w.jellyfin.state.down = true; await later(w);
  assert.equal((await alex('/status')).signedIn, true);
  assert.equal((await w.call('/settings/new-people', {allow: false})).allowNew, false);
});

check('settings are for administrators, and follow changes in Jellyfin', {}, async w => {
  await w.setUp(); const alex = await w.as('alex');
  const s = await alex('/status');
  for (const key of ['people', 'server', 'link', 'allowNew']) assert.equal(s[key], undefined, key);
  for (const route of ['tmdb', 'services', 'no-streaming', 'address', 'new-people', 'remove', 'sign-out-all']) assert.equal((await alex('/settings/' + route, {})).status, 403, route);
  w.jellyfin.state.admins.add('alex'); await later(w);
  assert.equal((await alex('/settings/new-people', {allow: true})).status, 200);
  w.jellyfin.state.admins.delete('alex'); await later(w);
  assert.equal((await alex('/settings/new-people', {allow: true})).status, 403);
  w.jellyfin.state.admins.delete('sam'); await later(w);
  assert.equal((await w.call('/settings/new-people', {allow: true})).status, 200, 'whoever set it up keeps control');
});

check('removing people, stopping new ones, and signing everyone out', {}, async w => {
  await w.setUp(); const alex = await w.as('alex'), {people, me} = await w.call('/status'), id = people[1].id;
  assert.match((await w.call('/settings/remove', {id: me.id})).error, /yourself/);
  await w.call('/settings/new-people', {allow: false});
  assert.ok((await w.as('alex')).session, 'people already here can still sign in');
  assert.equal((await w.as('kim')).status, 403);
  assert.equal((await w.call('/settings/remove', {id})).people.length, 1);
  assert.equal((await alex('/movies?who=' + id)).status, 401);
  await soon(() => w.jellyfin.tokens.size, 1);
  assert.equal((await w.as('alex')).status, 403);
  assert.equal((await w.as('alex', 'wrong')).status, 400, 'strangers can’t tell that new people are stopped');
  await w.call('/settings/sign-out-all', {});
  assert.equal((await w.call('/status')).signedIn, false);
  assert.ok((await w.as('sam')).session);
});

/* ---------- people seeing each other ---------- */
check('watch history is private until both people agree', {}, async w => {
  await w.setUp(); const alex = await w.as('alex'), kim = await w.as('kim');
  const ids = Object.fromEntries((await w.call('/status')).people.map(p => [p.name, p.id]));
  const peeks = id => [`/movies?who=${id}`, `/shown?who=${id}`, `/poster/${id}/1`, `/backdrop/${id}/1`];
  assert.equal((await alex('/status')).askShare, true);
  await alex('/me', {share: true});
  assert.deepEqual((await alex('/status')).profiles.map(p => p.name), ['alex'], 'nobody else has agreed yet');
  for (const route of [...peeks(ids.alex), '/shown?who=together']) assert.equal((await kim(route)).status, 404, route);
  for (const route of peeks(ids.sam)) assert.equal((await alex(route)).status, 404, route);
  assert.equal((await kim('/shown', {who: ids.alex, add: ['x']})).status, 404);
  await w.call('/me', {share: true}); await kim('/me', {share: false});
  assert.deepEqual((await alex('/status')).profiles.map(p => p.name), ['alex', 'sam']);
  assert.equal((await movies(alex, ids.sam)).filter(m => m.UserData.Played).length, 207);
  assert.deepEqual((await kim('/status')).profiles.map(p => p.name), ['kim']);
  await w.call('/me', {share: false});
  assert.equal((await alex('/movies?who=' + ids.sam)).status, 404, 'changing your mind works straight away');
});
check('what each person has been shown is kept apart, and survives restarts', {}, async w => {
  await w.setUp(); const alex = await w.as('alex'), a = (await w.call('/status')).me.id, b = (await alex('/status')).me.id;
  await w.call('/shown', {who: a, add: ['x', 'y']}); await w.call('/shown', {who: a, remove: ['x']});
  await later(w);
  assert.deepEqual((await w.call('/shown?who=' + a)).list, ['y']);
  assert.deepEqual((await alex('/shown?who=' + b)).list, []);
});
check('names', {}, async w => {
  await w.setUp(); const alex = await w.as('alex');
  assert.equal((await alex('/me', {name: '  Alex   P '})).me.name, 'Alex P');
  assert.match((await alex('/me', {name: 'SAM'})).error, /already has that name/);
  assert.match((await alex('/me', {name: ' '})).error, /Enter a name/);
});

/* ---------- streaming, trailers and the rest ---------- */
check('streaming: key, services, and only the needed TMDB routes', {}, async w => {
  await w.setUp();
  assert.match((await w.call('/settings/tmdb', {key: 'wrong'})).error, /didn’t accept/);
  assert.equal((await w.call('/settings/tmdb', {key: 'tmdb-key'})).hasTmdbKey, true);
  assert.equal((await w.call('/settings/services', {region: 'US', services: [{id: 8, name: 'Netflix'}]})).services[0].name, 'Netflix');
  assert.equal((await w.call('/tmdb/discover/movie?page=1')).total_results, 900);
  assert.equal((await w.call('/tmdb/account')).status, 404);
});
check('trailers: the library first, then TMDB, and only ones that play', {}, async w => {
  await w.setUp();
  const ask = async (ids, tmdb) => (await w.call(`/trailer?ids=${ids}&tmdb=${tmdb}`)).id;
  assert.equal(await ask('lib00000004', 1005), 'lib00000004');
  assert.equal(await ask('', 1008), null, 'no TMDB key yet');
  await w.call('/settings/tmdb', {key: 'tmdb-key'});
  assert.equal(await ask('', 1008), 'tmd00001008', 'the official one wins');
  assert.equal(await ask('lib00000020', 1008), 'tmd00001008', 'the library one is blocked, so TMDB is used');
  assert.equal(await ask('', 1005), 'fan-trailer', 'the official one is blocked');
  assert.equal(await ask('', 1007), null, 'a clip is not a trailer');
  assert.equal(await ask('<script>,../../x', 'abc'), null);
});
check('trailers: still offered when YouTube can’t be asked', {env: {YOUTUBE_URL: 'http://127.0.0.1:1'}}, async w => {
  await w.setUp();
  assert.equal((await w.call('/trailer?ids=lib00000004')).id, 'lib00000004');
});

check('the media server’s address can be changed, but not to another server', {}, async w => {
  await w.setUp();
  assert.match((await w.call('/settings/address', {server: 'localhost:1'})).error, /Inside a container/);
  assert.match((await w.call('/settings/address', {server: w.at.emby})).error, /isn’t Jellyfin/);
  const other = await world();
  try { assert.match((await w.call('/settings/address', {server: other.at.jellyfin})).error, /different Jellyfin server/); } finally { await other.close(); }
  assert.equal((await w.call('/settings/address', {server: w.at.jellyfin, link: 'https://movies.example.com'})).link, 'https://movies.example.com');
});
check('commands for when nobody can sign in', {}, async w => {
  await w.setUp();
  await w.down(); assert.match(w.command('set-address', 'localhost:9'), /now http:\/\/localhost:9\. Now restart/);
  assert.match(w.command('set-address', w.at.jellyfin), /restart/);
  assert.match(w.command('sign-out-all'), /signed out/); assert.match(w.command('constructor'), /Commands:/);
  await w.up();
  assert.equal((await w.call('/status')).signedIn, false);
  assert.ok((await w.as('sam')).session);
});

check('odd requests', {}, async w => {
  for (const p of ['/../server.js', '/%2e%2e/package.json', '/settings.json', '/sessions.json', '//']) assert.equal((await fetch(w.url + p)).status, 404, p);
  const post = (body, type = 'application/json') => fetch(w.url + '/api/login', {method: 'POST', body, headers: {'Content-Type': type}});
  assert.equal((await post('a=1', 'application/x-www-form-urlencoded')).status, 415);
  for (const body of ['', 'null', '[]', '"x"', '{']) assert.equal((await post(body)).status, 400, body);
  assert.equal((await post(JSON.stringify({user: 'x'.repeat(20000)}))).status, 413);
  assert.equal((await fetch(w.url + '/api/status', {method: 'DELETE'})).status, 405);
  await w.setUp();
  for (const body of [{user: {}, password: []}, {user: ['sam'], password: 'x'}, {}]) assert.equal((await w.call('/login', body)).status, 400);
});
check('a damaged settings file stops the app instead of reopening setup', {}, async w => {
  await w.setUp(); await w.down();
  fs.writeFileSync(path.join(w.data, 'settings.json'), '{"people": [');
  await assert.rejects(w.up(), /stopped early/);
  fs.writeFileSync(path.join(w.data, 'settings.json'), '{}'); await w.up();
});

const old = server => ({deviceId: 'old', profiles: [{id: '11111111-1111-4111-8111-111111111111', name: 'Sammy', library: {type: 'jellyfin', server, link: server, user: 'sam', name: 'Den', token: 't', userId: 'u-sam', serverId: 'jellyfin-server', deviceId: 'd1'}},
  {id: '22222222-2222-4222-8222-222222222222', name: 'Al', library: {type: 'plex', server: 'http://x', user: 'al', name: 'P', token: 't', serverId: 'p'}}], tmdbKey: 'tmdb-key', region: 'US', services: [], pin: {salt: 'a', hash: 'b'}, password: null, sessionSecret: 'zzz'});
check('settings from before people signed in carry over', {settings: old}, async w => {
  assert.deepEqual([(await w.call('/status')).ready, (await w.call('/status')).signedIn], [true, false]);
  const sam = await w.as('sam'), s = await sam('/status');
  assert.equal(s.me.id, '11111111-1111-4111-8111-111111111111'); assert.equal(s.me.name, 'Sammy'); assert.equal(s.me.admin, true); assert.equal(s.hasTmdbKey, true);
  assert.equal(s.people.length, 1, 'people on a different server are left behind');
  assert.ok(!/"pin"|zzz/.test(w.file('settings.json')));
});
