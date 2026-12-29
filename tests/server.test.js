const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {world} = require('./app.js');
const {title} = require('./mocks.js');

// runs a test against a fresh app and always cleans up
const check = (name, options, fn) => test(name, async () => { const w = await world(options); try { await fn(w); } finally { await w.close(); } });
const pick = async (call, who, filters) => { const d = await call('/pick', {who, filters}); assert.equal(d.status, 200, d.error); assert.equal(d.problem, ''); return d; };
const WATCHED = async (call, who) => (await pick(call, who)).library - (await pick(call, who, {unwatched: true})).library;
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
  const {me} = await w.call('/status'), options = await w.call('/options?who=' + me.id);
  assert.deepEqual(options.genres, ['Comedy', 'Drama', 'Horror', 'Mystery', 'Science Fiction']); assert.equal(options.decades[0], 2020);
  assert.equal((await pick(w.call, me.id, {genre: 'Comedy'})).library, 124);
  let d; do d = await pick(w.call, me.id); while (!d.movie.poster || !d.movie.backdrop);
  assert.equal(d.library, 620); assert.equal(d.streaming, null);
  assert.ok(d.movie.title && d.movie.year && d.movie.minutes && d.movie.link.includes(d.movie.id));
  for (const kind of ['poster', 'backdrop']) {
    const image = await fetch(`${w.url}/${d.movie[kind]}`, {headers: {'X-Session': w.session}});
    assert.equal(image.headers.get('content-type'), 'image/svg+xml');
  }
});
check('Emby: signs in and lists every movie', {}, async w => {
  assert.equal((await w.setUp('sam', 'emby')).movies, 620);
  const s = await w.call('/status');
  const d = await pick(w.call, s.me.id);
  assert.equal(d.library, 620);
  assert.ok(d.movie.link.includes(`/web/index.html#!/item?id=${d.movie.id}&`));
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
  const {me} = await w.call('/status');
  assert.equal((await w.call('/options?who=' + me.id)).genres.length, 5);
  for (const genre of ['Drama', 'Mystery']) assert.equal((await pick(w.call, me.id, {genre})).library, 124);
  const {movie} = await pick(w.call, me.id);
  assert.equal(+movie.tmdb, 1000 + +movie.id);
  assert.equal(await WATCHED(w.call, me.id), 310);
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
  assert.equal(await WATCHED(alex, id), 310);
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
    for (const route of ['/votes', '/search?q=jury', '/options?who=' + id, `/poster/${id}/1`, `/backdrop/${id}/1`, '/trailer?ids=lib00000004', '/tmdb/discover/movie', '/nope']) {
      const d = await w.call(route, null, {'X-Session': session});
      assert.equal(d.status, 401, route); assert.equal(d.login, true);
    }
  for (const route of ['/me', '/pick', '/votes/send', '/votes/answer', '/votes/end', '/votes/add', '/votes/remove', '/seerr/request', '/notify/on', '/notify/off', '/notify/test', '/keys/new', '/keys/cancel', '/logout', '/settings/tmdb', '/settings/services', '/settings/no-streaming', '/settings/address', '/settings/new-people', '/settings/remove', '/settings/sign-out-all'])
    assert.equal((await w.call(route, {}, out)).status, 401, route);
  for (const route of ['/setup/server', '/setup/account', '/setup/plex/start', '/setup/plex/check', '/setup/plex/connect'])
    for (const h of [out, {}]) assert.equal((await w.call(route, {type: 'jellyfin', server: w.at.emby}, h)).status, 403, 'setup is closed: ' + route);
  w.jellyfin.state.down = true;
  const d = await w.call('/login', {user: 'sam', password: 'correct'}, out);
  assert.equal(d.status, 502); assert.ok(!d.error.includes('127.0.0.1'), 'the server’s address stays private');
});

check('secrets never reach the browser, and passwords and session keys are never saved', {}, async w => {
  await w.setUp(); await w.call('/settings/tmdb', {key: 'tmdb-key'});
  const s = await w.call('/status'), seen = JSON.stringify([s, await w.call('/options?who=' + s.me.id), await pick(w.call, s.me.id), await w.call('/me', {name: 'Sammy'})]);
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
  assert.equal((await alex('/options?who=' + id)).status, 401);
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
  const peeks = id => [`/options?who=${id}`, `/poster/${id}/1`, `/backdrop/${id}/1`];
  assert.equal((await alex('/status')).askShare, true);
  await alex('/me', {share: true});
  assert.deepEqual((await alex('/status')).profiles.map(p => p.name), ['alex'], 'nobody else has agreed yet');
  for (const route of [...peeks(ids.alex), '/options?who=together']) assert.equal((await kim(route)).status, 404, route);
  for (const route of peeks(ids.sam)) assert.equal((await alex(route)).status, 404, route);
  for (const who of [ids.alex, 'together', '', '__proto__']) assert.equal((await kim('/pick', {who})).status, 404);
  assert.equal((await alex('/pick', {who: ids.sam})).status, 404);
  await w.call('/me', {share: true}); await kim('/me', {share: false});
  assert.deepEqual((await alex('/status')).profiles.map(p => p.name), ['alex', 'sam']);
  assert.equal(await WATCHED(alex, ids.sam), 207);
  const both = await pick(alex, 'together', {unwatched: true});
  assert.equal(both.library, 207, 'neither every 3rd nor every 2nd of 620'); assert.equal(both.movie.watched, false); assert.equal(both.movie.from, '');
  assert.deepEqual((await kim('/status')).profiles.map(p => p.name), ['kim']);
  await w.call('/me', {share: false});
  for (const who of [ids.sam, 'together']) assert.equal((await alex('/pick', {who})).status, who === 'together' ? 200 : 404, 'changing your mind works straight away');
  assert.equal(await WATCHED(alex, 'together'), 310, 'only Alex’s own history is left');
});
check('nothing repeats until everything has come up, even after a restart, and each person has their own list', {count: 6}, async w => {
  await w.setUp(); const alex = await w.as('alex'), a = (await w.call('/status')).me.id, b = (await alex('/status')).me.id, got = [];
  for (let i = 0; i < 3; i++) got.push((await pick(w.call, a)).movie.id);
  await later(w);
  for (let i = 0; i < 3; i++) got.push((await pick(w.call, a)).movie.id);
  assert.equal(new Set(got).size, 6);
  assert.notEqual((await pick(w.call, a)).movie.id, got[5]);
  const hers = []; for (let i = 0; i < 6; i++) hers.push((await pick(alex, b)).movie.id);
  assert.equal(new Set(hers).size, 6);
});
check('watching something is noticed the next time the picker opens', {count: 6}, async w => {
  await w.setUp(); const id = (await w.call('/status')).me.id, [, me] = [...w.jellyfin.tokens][0];
  assert.equal(await WATCHED(w.call, id), 2);
  me.user = 'alex';                            // stands in for a different watch history
  assert.equal(await WATCHED(w.call, id), 2, 'kept in memory until then');
  await w.call('/options?who=' + id);
  assert.equal(await WATCHED(w.call, id), 3);
});
check('filters that match nothing, and libraries with nothing in them', {count: 0}, async w => {
  await w.setUp(); const id = (await w.call('/status')).me.id, d = await pick(w.call, id);
  assert.deepEqual([d.library, d.streaming, d.empty, d.movie], [0, null, true, null]);
});
check('picking stops when the media server does, and says so', {}, async w => {
  await w.setUp(); const id = (await w.call('/status')).me.id;
  w.jellyfin.state.down = true;
  assert.match((await w.call('/pick', {who: id})).error, /Inside a container/);
  w.jellyfin.state.down = false;
  assert.equal((await pick(w.call, id)).library, 620, 'and works again by itself');
  for (const [t, x] of w.jellyfin.tokens) if (x.user === 'sam') w.jellyfin.tokens.delete(t);
  const d = await w.call('/options?who=' + id);
  assert.equal(d.status, 401); assert.equal(d.login, true);
});

/* ---------- voting ---------- */
// sam and alex, sharing. sam sends a movie he picked. see: what each of them is told
async function voteWorld(w){
  await w.setUp(); const sam = w.call, alex = await w.as('alex');
  await sam('/me', {share: true}); await alex('/me', {share: true});
  const ids = {sam: (await sam('/status')).me.id, alex: (await alex('/status')).me.id}, see = async call => (await call('/votes')).votes;
  const send = async filters => { const {movie} = await pick(sam, ids.sam, filters); return {movie, ...await sam('/votes/send', {to: ids.alex, movie: movie.id, filters})}; };
  const answer = async (call, yes) => { const [v] = await see(call); return call('/votes/answer', {id: v.id, movie: v.movie.id, yes}); };
  return {sam, alex, ids, see, send, answer};
}
check('voting: a yes to the first movie settles it', {}, async w => {
  const {sam, alex, see, send, answer} = await voteWorld(w), {movie, votes} = await send({});
  assert.deepEqual([votes[0].state, votes[0].with.name, votes[0].movie.id], ['theirs', 'alex', movie.id]);
  const [v] = await see(alex); assert.deepEqual([v.state, v.wanted, v.with.name, v.movie.title], ['yours', true, 'sam', movie.title]);
  assert.equal((await sam('/votes/answer', {id: v.id, movie: movie.id, yes: true})).status, 409, 'only the one whose turn it is');
  assert.equal((await alex('/votes/answer', {id: v.id, movie: 'other', yes: true})).status, 409, 'only for the movie on screen');
  assert.equal((await answer(alex, true)).votes[0].state, 'agreed');
  await later(w);
  assert.deepEqual([(await see(sam))[0].state, (await see(sam))[0].movie.id], ['agreed', movie.id], 'kept through a restart');
  assert.deepEqual((await sam('/votes/end', {id: v.id})).votes, []);
  await later(w); const [note] = await see(alex); assert.deepEqual([note.state, note.by, note.movie.id], ['cleared', 'sam', movie.id], 'alex is told who cleared it');
  assert.deepEqual((await alex('/votes/end', {id: v.id})).votes, []); assert.equal(w.file('votes.json').trim(), '[]');
});
check('voting: a no brings another movie, and the one they like goes back', {}, async w => {
  const {sam, alex, see, send, answer} = await voteWorld(w), {movie} = await send({genre: 'Comedy', unwatched: true}), seen = [movie.id];
  for (let i = 0; i < 6; i++) {
    const [v] = (await answer(alex, false)).votes;
    assert.deepEqual([v.state, v.wanted, v.movie.watched], ['yours', false, false]); assert.ok(!seen.includes(v.movie.id)); seen.push(v.movie.id);
    const [s] = await see(sam); assert.deepEqual([s.state, s.movie], ['theirs', null], 'sam isn’t shown what alex is going through');
  }
  assert.equal((await answer(alex, true)).votes[0].state, 'theirs');
  const [s] = await see(sam); assert.deepEqual([s.state, s.wanted, s.movie.id], ['yours', true, seen.at(-1)]);
  const [mine] = (await answer(sam, false)).votes; assert.equal(mine.state, 'yours'); assert.ok(!seen.includes(mine.movie.id));
  await answer(sam, true); assert.equal((await see(alex))[0].wanted, true);
  assert.equal((await answer(alex, true)).votes[0].state, 'agreed'); assert.equal((await see(sam))[0].movie.id, mine.movie.id);
});
check('voting: runs out, ends, and is replaced', {count: 3}, async w => {
  const {sam, alex, ids, see, send, answer} = await voteWorld(w);
  await send({}); await answer(alex, false); await answer(alex, false);
  assert.deepEqual([(await answer(alex, false)).votes[0].state, (await see(sam))[0].state], ['none', 'none']);
  await send({}); assert.equal((await see(alex)).length, 1, 'a new one replaces the old one'); const [v] = await see(alex); assert.equal(v.state, 'yours');
  await alex('/votes/end', {id: v.id}); assert.deepEqual(await see(sam), []);
  const gone = await alex('/votes/answer', {id: v.id, movie: v.movie.id, yes: true}); assert.deepEqual([gone.status, gone.over], [404, true]);
  assert.equal((await sam('/votes/send', {to: ids.alex, movie: 'nope'})).status, 404); assert.equal((await sam('/votes/send', {to: ids.sam, movie: v.movie.id})).status, 404);
  await send({}); await w.down();
  fs.writeFileSync(path.join(w.data, 'votes.json'), JSON.stringify(JSON.parse(w.file('votes.json')).map(x => ({...x, until: Date.now() - 1})))); await w.up();
  assert.deepEqual(await see(alex), [], 'last night’s vote is gone');
});
check('voting: only between people who both share, and only they can see it', {}, async w => {
  const {sam, alex, ids, see, send} = await voteWorld(w), kim = await w.as('kim'), k = (await kim('/status')).me.id;
  assert.equal((await sam('/votes/send', {to: k, movie: (await pick(sam, ids.sam)).movie.id})).status, 404, 'kim hasn’t agreed');
  await send({}); await kim('/me', {share: true});
  const [v] = await see(alex); assert.deepEqual(await see(kim), []);
  for (const route of ['/votes/answer', '/votes/end']) assert.equal((await kim(route, {id: v.id, movie: v.movie.id, yes: true})).status, 404);
  await sam('/me', {share: false}); assert.deepEqual(await see(alex), [], 'ends when someone stops sharing');
});
check('voting: streaming movies, and nothing is lost when TMDB is down', {}, async w => {
  const {sam, alex, ids, see, answer} = await voteWorld(w), where = ['8'];
  await sam('/settings/tmdb', {key: 'tmdb-key'}); await sam('/settings/services', {region: 'US', services: [{id: 8, name: 'Netflix'}]});
  const {movie} = await pick(sam, ids.sam, {where}); await sam('/votes/send', {to: ids.alex, movie: movie.id, filters: {where}});
  const [v] = await see(alex); assert.deepEqual(v.movie, movie, 'the same movie, looked up again');
  assert.equal((await sam('/votes/send', {to: ids.alex, movie: 'tmdb-5002', filters: {where}})).status, 404, 'a rental can’t be sent');
  const [next] = (await answer(alex, false)).votes; assert.deepEqual(next.movie.services, ['Netflix']); assert.notEqual(next.movie.id, movie.id);
  const file = JSON.parse(w.file('settings.json'));
  await w.down(); fs.writeFileSync(path.join(w.data, 'settings.json'), JSON.stringify({...file, tmdbKey: 'expired'})); await w.up();
  assert.match((await answer(alex, false)).error, /didn’t accept the key/); assert.equal((await see(alex))[0].movie.id, next.movie.id, 'still there to answer');
});
check('voting: two answers at once count as one', {}, async w => {
  const {alex, see, send} = await voteWorld(w); await send({});
  const [v] = await see(alex), body = {id: v.id, movie: v.movie.id, yes: false}, all = await Promise.all([1, 2, 3].map(() => alex('/votes/answer', body)));
  assert.deepEqual(all.map(r => r.status).sort(), [200, 409, 409]);
});

/* ---------- notifications ---------- */
const push = require('../push.js');
test('notifications: encrypted exactly as the standard’s own example', () => {      // RFC 8291, appendix A
  const b = s => Buffer.from(s, 'base64url');
  assert.equal(push.encrypt('When I grow up, I want to be a watermelon', {p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg'}, b('DGv6ra1nlYgDCS1FRnbzlw'), b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw')).toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});
test('notifications: only ever sent to the real services', () => {
  const keys = {p256dh: push.newKeys().public, auth: 'BTBZMqHH6r4Tts7J_aSIgg'}, ok = endpoint => !!push.cleanDevice({endpoint, keys});
  for (const x of ['https://web.push.apple.com/abc', 'https://fcm.googleapis.com/fcm/send/abc:def', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-by3p.notify.windows.com/w/?token=x']) assert.ok(ok(x), x);
  for (const x of ['http://web.push.apple.com/a', 'https://192.168.1.20/a', 'https://evil.com/.push.apple.com/', 'https://push.apple.com.evil.com/', 'https://x@evil.com/fcm.googleapis.com/', 'https://fcm.googleapis.com@evil.com/', 'https://fcm.googleapis.com:8080/', 'https://evil.com\\.push.apple.com/', 'file:///etc/passwd', '', undefined]) assert.ok(!ok(x), x);
  for (const k of [{}, {...keys, auth: 'x'}, {...keys, p256dh: Buffer.alloc(65, 4).toString('base64url')}]) assert.equal(push.cleanDevice({endpoint: 'https://web.push.apple.com/a', keys: k}), null);
});
check('notifications: each step of a vote reaches the right phone', {}, async w => {
  const {sam, alex, send, answer} = await voteWorld(w), {got} = w.push, some = async n => { await soon(() => got.length, n); return got.at(-1); };
  assert.equal((await sam('/status')).notify, false); assert.equal((await sam('/status')).notifyKey, (await alex('/status')).notifyKey);
  assert.equal((await sam('/notify/on', {device: {endpoint: 'https://example.com/x'}})).status, 400);
  assert.equal((await sam('/notify/test', {})).status, 409);
  await sam('/notify/on', {device: w.push.phone('sam')}); await alex('/notify/on', {device: w.push.phone('alex')});
  assert.equal((await sam('/status')).notify, true);
  assert.equal((await sam('/notify/test', {})).status, 200); assert.equal((await some(1)).to, 'sam');
  const {movie} = await send({}), first = await some(2); assert.deepEqual([first.to, first.title, first.body], ['alex', `sam wants to watch ${movie.title}`, 'Open Off the Shelf to vote.']);
  const next = (await answer(alex, false)).votes[0].movie.title; await answer(alex, true);
  const back = await some(3); assert.deepEqual([back.to, back.title, back.tag], ['sam', `alex wants to watch ${next}`, first.tag], 'a no doesn’t bother anyone');
  await answer(sam, true); const done = await some(4); assert.deepEqual([done.to, done.title, done.body], ['alex', `Tonight: ${next}`, 'sam said yes too.']);
  for (const file of ['settings.json', 'sessions.json']) assert.ok(!JSON.stringify([await sam('/status'), await alex('/status')]).includes(JSON.parse(w.file('settings.json')).notifyKeys.private), file);
});
check('notifications: end with the session, when turned off, and when the phone says so', {}, async w => {
  const {sam, alex, send} = await voteWorld(w), {got} = w.push, quiet = async n => { await new Promise(r => setTimeout(r, 150)); assert.equal(got.length, n); };
  const phone = w.push.phone('alex'); await alex('/notify/on', {device: phone});
  const again = await w.as('alex'); await again('/notify/on', {device: phone});           // the same phone, signed in again
  await send({}); await soon(() => got.length, 1); await quiet(1);
  await again('/notify/off', {}); await send({}); await quiet(1);
  await again('/notify/on', {device: phone}); await later(w); await send({}); await soon(() => got.length, 2);
  w.push.phones.get('/alex').status = 410; await send({}); await quiet(2); assert.equal((await again('/status')).notify, false);
  w.push.phones.get('/alex').status = 201; await again('/notify/on', {device: phone}); await again('/logout', {}); await send({}); await quiet(2);
  await alex('/notify/on', {device: phone}); await sam('/settings/remove', {id: (await alex('/status')).me.id}); assert.ok(!w.file('sessions.json').includes(phone.endpoint));
});

check('notifications: a blocked service is named, so it can be allowed', {env: {PUSH_URL: 'http://127.0.0.1:1/'}}, async w => {
  await w.setUp(); await w.call('/notify/on', {device: {endpoint: 'http://127.0.0.1:1/x', keys: w.push.phone('sam').keys}});
  const d = await w.call('/notify/test', {}); assert.equal(d.status, 502); assert.match(d.error, /couldn’t reach 127\.0\.0\.1:1.*Pi-hole/);
});

/* ---------- options ---------- */
check('options: one to three movies, and the other person takes one or passes', {}, async w => {
  const {sam, alex, ids, see} = await voteWorld(w), {got} = w.push, named = async n => (await sam('/search?q=' + encodeURIComponent(title(n)))).movies[0];
  await sam('/notify/on', {device: w.push.phone('sam')}); await alex('/notify/on', {device: w.push.phone('alex')});
  const [a, b, c, d] = await Promise.all([3, 7, 12, 20].map(named)), movies = [a, b, c].map(m => m.id);
  let last; for (const m of [a, b, b, c]) last = await sam('/votes/add', {movie: m.id}); assert.deepEqual(last.aside.map(m => m.id), movies, 'in order, each once');
  assert.match((await sam('/votes/add', {movie: d.id})).error, /up to 3/); assert.equal((await sam('/votes/add', {movie: 'nope'})).status, 400);
  assert.deepEqual((await alex('/votes')).aside, [], 'only the person who saved them sees them');
  await later(w); assert.equal((await sam('/votes')).aside.length, 3, 'kept through a restart');
  assert.deepEqual((await sam('/votes/remove', {movie: b.id})).aside.map(m => m.id), [a.id, c.id]); assert.equal((await sam('/votes/add', {movie: 'nope'})).status, 404); await sam('/votes/add', {movie: b.id});
  for (const bad of [[], [...movies, d.id]]) assert.equal((await sam('/votes/send', {to: ids.alex, movies: bad})).status, 400); assert.equal((await sam('/votes/send', {to: ids.alex, movies: [a.id, 'nope']})).status, 404); assert.equal((await sam('/votes')).aside.length, 3, 'a problem loses nothing');

  const sent = await sam('/votes/send', {to: ids.alex, movies, specific: true, filters: {}}); assert.deepEqual(sent.aside, []); assert.deepEqual([sent.votes[0].state, sent.votes[0].movie, sent.votes[0].options.length], ['theirs', null, 3]);
  await soon(() => got.length, 1); assert.equal(got[0].title, 'sam has 3 ideas for tonight'); assert.ok(got[0].body.includes(a.title));
  const [v] = await see(alex); assert.deepEqual([v.state, v.movie, v.options.map(m => m.id)], ['yours', null, movies]);
  assert.equal((await alex('/votes/answer', {id: v.id, movie: d.id, yes: true})).status, 409, 'only one of the options'); assert.equal((await alex('/votes/answer', {id: v.id, yes: true})).status, 409);
  await alex('/votes/answer', {id: v.id, movie: b.id, yes: true}); for (const call of [sam, alex]) assert.deepEqual((await see(call)).map(x => [x.state, x.movie.id]), [['agreed', b.id]], 'settled straight away');
  await soon(() => got.length, 2); assert.deepEqual([got[1].to, got[1].title, got[1].body], ['sam', `Tonight: ${b.title}`, 'alex chose it.']);

  await sam('/votes/send', {to: ids.alex, movies: [a.id, c.id], filters: {}}); const [w2] = await see(alex); assert.deepEqual((await alex('/votes/answer', {id: w2.id, yes: false})).votes, [], 'a no ends it');
  await soon(() => got.length, 4); assert.equal(got[3].title, 'alex passed on your 2 ideas');
  await later(w); const [note] = await see(sam); assert.deepEqual([note.state, note.by, note.options.length], ['passed', 'alex', 2]); assert.deepEqual((await sam('/votes/end', {id: note.id})).votes, []); assert.equal(w.file('votes.json').trim(), '[]');
});
check('options: a movie someone searched for isn’t replaced by another one', {}, async w => {
  const {sam, alex, ids, see, answer} = await voteWorld(w), [m] = (await sam('/search?q=' + encodeURIComponent(title(3)))).movies;
  await sam('/votes/send', {to: ids.alex, movie: m.id, specific: true, filters: {}}); const [v] = await see(alex); assert.deepEqual([v.movie.id, v.wanted, v.options.length], [m.id, true, 1]);
  assert.deepEqual((await answer(alex, false)).votes, []); assert.deepEqual((await see(sam)).map(x => [x.state, x.options[0].title]), [['passed', m.title]]);
  await sam('/votes/send', {to: ids.alex, movie: m.id, specific: true, filters: {}}); assert.equal((await answer(alex, true)).votes[0].state, 'agreed');
  await sam('/votes/send', {to: ids.alex, movie: m.id, filters: {}}); assert.equal((await answer(alex, false)).votes[0].state, 'yours', 'a picked one still is');
});
/* ---------- Seerr ---------- */
check('seerr: connecting', {}, async w => {
  await w.setUp(); const alex = await w.as('alex');
  assert.equal((await alex('/settings/seerr', {url: w.at.seerr, key: 'seerr-key'})).status, 403, 'administrators only');
  assert.match((await w.call('/settings/seerr', {url: w.at.seerr, key: 'wrong-key'})).error, /didn’t accept that API key/);
  assert.match((await w.call('/settings/seerr', {url: w.at.jellyfin, key: 'seerr-key'})).error, /isn’t Seerr/);
  assert.match((await w.call('/settings/seerr', {url: 'localhost:5055', key: 'seerr-key'})).error, /localhost/);
  const done = await w.call('/settings/seerr', {url: w.at.seerr, key: 'seerr-key'});
  assert.equal(done.seerr, 'http://' + w.at.seerr);
  assert.ok(!JSON.stringify(done).includes('seerr-key') && !JSON.stringify(await alex('/status')).includes('seerr-key'), 'the key never leaves the server');
  assert.equal((await alex('/status')).hasSeerr, true); assert.equal((await alex('/status')).seerr, undefined, 'only administrators see the address');
  assert.deepEqual((await w.call('/settings/no-seerr', {})).seerr, ''); assert.equal((await w.call('/seerr?tmdb=5001')).state, null);
});
check('seerr: finding and requesting', {}, async w => {
  await w.setUp(); await w.call('/settings/seerr', {url: w.at.seerr, key: 'seerr-key'});
  const alex = await w.as('alex'), kim = await w.as('kim'), sam = w.call;
  // without streaming, search finds the rest through Seerr
  const found = (await sam('/search?q=' + encodeURIComponent(title(5010)))).movies, gone = found.find(m => m.tmdb === '5010');
  assert.deepEqual([gone.id, gone.services, gone.title], ['tmdb-5010', [], title(5010)]);
  assert.deepEqual(await sam('/seerr?tmdb=5003'), {state: 'available', status: 200});
  assert.deepEqual(await sam('/seerr?tmdb=5004'), {state: 'requested', waiting: true, status: 200});
  assert.deepEqual(await sam('/seerr?tmdb=5010'), {state: 'none', status: 200});
  assert.equal((await sam('/seerr?tmdb=abc')).status, 400);

  assert.deepEqual(await sam('/seerr/request', {tmdb: 5010}), {state: 'requested', waiting: true, status: 200}, 'sam’s wait for approval');
  assert.deepEqual(await alex('/seerr/request', {tmdb: '5011'}), {state: 'requested', waiting: false, status: 200}, 'found by name');
  assert.deepEqual(w.seerr.requests, [{by: 7, tmdb: 5010, type: 'movie'}, {by: 9, tmdb: 5011, type: 'movie'}], 'each as themselves');
  assert.equal((await alex('/seerr/request', {tmdb: 5010})).state, 'requested', 'asking twice is fine');
  assert.match((await kim('/seerr/request', {tmdb: 5012})).error, /doesn’t have an account for kim/);
  assert.match((await sam('/seerr/request', {tmdb: 5005})).error, /Seerr said: This media is blocklisted/);
  assert.equal(w.seerr.requests.length, 2);

  // a movie nobody has can be sent to vote on, now that it can be asked for
  await sam('/me', {share: true}); await alex('/me', {share: true});
  const to = (await alex('/status')).me.id;
  await sam('/votes/send', {to, movie: 'tmdb-5012', specific: true, filters: {}});
  const [v] = (await alex('/votes')).votes;
  assert.deepEqual([v.state, v.movie.title, v.movie.services, v.movie.trailers], ['yours', title(5012), [], ['sre00005012']]);
  await alex('/votes/answer', {id: v.id, movie: v.movie.id, yes: true});
  assert.equal((await alex('/votes')).votes[0].state, 'agreed');
  // and with a key
  const {key} = await alex('/keys/new', {name: 'HA'});
  assert.equal((await w.call('/seerr/request', {tmdb: 5012}, {'X-Session': '', Authorization: 'Bearer ' + key})).state, 'requested');
  assert.equal(w.seerr.requests.at(-1).by, 9);
});
check('ratings: through Seerr, and kept', {}, async w => {
  await w.setUp();
  const score = async id => { const {status, imdb, rt} = await w.call('/ratings?tmdb=' + id); return status === 200 ? [imdb, rt] : status; };
  assert.deepEqual(await score(1002), [null, null], 'nothing without Seerr');
  await w.call('/settings/seerr', {url: w.at.seerr, key: 'seerr-key'});
  assert.deepEqual(await score(1002), [6.2, 93]); assert.deepEqual(await score(1005), [6.5, null], 'only one of them'); assert.deepEqual(await score(1004), [null, null]);
  assert.equal(await score(5006), 502); assert.equal(await score('abc'), 400); assert.equal(await score(''), 400);
  assert.equal((await w.call('/ratings?tmdb=1002', null, {'X-Session': ''})).status, 401);
  assert.deepEqual(w.seerr.ratings, [1002, 1005, 1004, 5006]);
  await Promise.all([score(1006), score(1006)]); await w.down(); await w.up();
  assert.deepEqual([await score(1002), await score(1004), w.seerr.ratings.length], [[6.2, 93], [null, null], 5], 'not asked for again, even after a restart');

  // after a week they're looked up again, and an old one is better than none
  await w.down();
  const file = path.join(w.data, 'ratings.json'), all = JSON.parse(w.file('ratings.json')), old = Date.now() - 8 * 864e5;
  all[1002] = {imdb: 1, rt: 1, at: old}; all[5006] = {imdb: 7.7, rt: 70, at: old}; fs.writeFileSync(file, JSON.stringify(all)); await w.up();
  assert.deepEqual([await score(1002), await score(5006)], [[6.2, 93], [7.7, 70]]);
});
check('seerr: without it, a movie nobody has can’t be sent', {}, async w => {
  await w.setUp(); const alex = await w.as('alex'); await w.call('/me', {share: true}); await alex('/me', {share: true});
  await w.call('/settings/tmdb', {key: 'tmdb-key'}); await w.call('/settings/services', {region: 'US', services: [{id: 8, name: 'Netflix'}]});
  assert.equal((await w.call('/votes/send', {to: (await alex('/status')).me.id, movie: 'tmdb-5002', filters: {}})).status, 404);
});

check('options: with a key for everyone', {}, async w => {
  const {sam, ids} = await voteWorld(w), {key} = await sam('/keys/new', {name: 'HA', household: true}), ha = (route, body) => w.call(route, body, {'X-Session': '', Authorization: 'Bearer ' + key});
  const [a, b] = (await ha('/search?q=jury')).movies; assert.equal((await ha('/votes/add', {movie: a.id})).status, 400, 'has to say who');
  await ha('/votes/add?as=' + ids.sam, {movie: a.id}); assert.equal((await sam('/votes')).aside.length, 1, 'the same list as in the app');
  await ha('/votes/send?as=' + ids.sam, {to: ids.alex, movies: [a.id, b.id], filters: {}}); let [v] = (await ha('/votes')).votes; assert.deepEqual([v.state, v.turn, v.movie, v.options.length], ['open', ids.alex, null, 2]);
  await ha('/votes/answer?as=' + ids.alex, {id: v.id, yes: false}); assert.deepEqual((await ha('/votes')).votes, []); assert.deepEqual((await ha('/votes?as=' + ids.sam)).votes, []); assert.equal((await sam('/votes')).votes[0].state, 'passed');
});

/* ---------- searching ---------- */
check('search: the library alone', {}, async w => {
  await w.setUp(); const find = async q => { const d = await w.call('/search?q=' + encodeURIComponent(q)); assert.equal(d.status, 200, d.error); return d.movies; };
  const [m] = await find(title(3)); assert.equal(m.title, title(3)); assert.equal(m.services, null); assert.deepEqual(m.also, []); assert.ok(m.link.includes(m.id)); assert.deepEqual(await find('x'), []); assert.deepEqual(await find('no such movie'), []);
  assert.ok((await find('the')).length <= 24);
  await pick(w.call, (await w.call('/status')).me.id); const shown = w.file('shown.json'); await find('jury'); assert.equal(w.file('shown.json'), shown, 'searching doesn’t use up a pick');
});
check('search: the library and streaming together, with where each movie is', {}, async w => {
  const {sam, alex, ids} = await voteWorld(w);
  await sam('/settings/tmdb', {key: 'tmdb-key'}); await sam('/settings/services', {region: 'US', services: [{id: 8, name: 'Netflix'}, {id: 15, name: 'Hulu'}]});
  const {movies, trouble} = await sam('/search?q=jury'); assert.equal(trouble, '');
  const kind = m => m.services ? (m.services.length ? 'streaming' : 'missing') : 'library', kinds = movies.map(kind);
  assert.ok(kinds.includes('library')); assert.equal(new Set(movies.map(m => m.tmdb)).size, movies.length, 'nothing twice');
  for (const m of movies.filter(m => !m.services && m.also.length)) assert.equal(m.tmdb % 2, 1, 'also on a service, not just to rent');
  assert.ok(movies.some(m => !m.services && m.also.includes('Netflix')));
  const name = title(5002), all = (await sam('/search?q=' + encodeURIComponent(name))).movies, online = all.filter(m => +m.tmdb > 5000);
  assert.ok(online.length); for (const m of online) assert.equal(m.services.length > 0, m.tmdb % 2 === 1); assert.equal(kinds.lastIndexOf('library') < kinds.indexOf('missing') || !kinds.includes('missing'), true);
  const on = online.find(m => m.services.length) || (await sam('/search?q=' + encodeURIComponent(title(5003)))).movies.find(m => m.services?.length);
  assert.equal((await sam('/votes/send', {to: ids.alex, movie: on.id, filters: {}})).status, 200); assert.equal((await alex('/votes')).votes[0].movie.title, on.title);
  const off = online.find(m => !m.services.length); if (off) assert.equal((await sam('/votes/send', {to: ids.alex, movie: off.id, filters: {}})).status, 404);
  const file = JSON.parse(w.file('settings.json')); await w.down(); fs.writeFileSync(path.join(w.data, 'settings.json'), JSON.stringify({...file, tmdbKey: 'expired'})); await w.up();
  const d = await sam('/search?q=jury'); assert.match(d.trouble, /didn’t accept the key/); assert.ok(d.movies.length && d.movies.every(m => !m.services), 'the library still works');
});

/* ---------- keys and the sign-in log ---------- */
check('a key picks and votes as its owner, and nothing else', {}, async w => {
  const {sam, alex, ids, see} = await voteWorld(w), {key, keys} = await sam('/keys/new', {name: 'Home Assistant'});
  const bearer = k => (route, body, h) => w.call(route, body, {'X-Session': '', Authorization: 'Bearer ' + k, ...h}), ha = bearer(key);
  assert.match(key, /^ots_[\w-]{43}$/); assert.deepEqual([keys.length, keys[0].name, keys[0].used], [1, 'Home Assistant', 0]);
  assert.ok(!w.file('keys.json').includes(key)); assert.ok(!JSON.stringify(await sam('/status')).includes(key), 'shown only once');
  const s = await ha('/status'); assert.deepEqual(s, {me: {id: ids.sam, name: 'sam'}, version: s.version, people: [{id: ids.sam, name: 'sam'}, {id: ids.alex, name: 'alex'}], together: true, streaming: [], household: null, status: 200});
  const d = await pick(ha); assert.equal(d.library, 620); assert.equal((await ha('/options')).genres.length, 5); assert.equal((await pick(ha, 'together', {unwatched: true})).library, 207);
  let p = d; while (!p.movie.poster) p = await pick(ha);
  assert.equal((await fetch(`${w.url}/${p.movie.poster}`, {headers: {Authorization: 'Bearer ' + key}})).status, 200);
  assert.equal((await ha('/votes/send', {to: ids.alex, movie: d.movie.id})).votes[0].state, 'theirs'); assert.equal((await see(alex))[0].movie.id, d.movie.id);
  for (const route of ['/me', '/logout', '/keys/new', '/keys/cancel', '/notify/on', '/notify/off', '/notify/test', '/settings/tmdb', '/settings/services', '/settings/no-streaming', '/settings/address', '/settings/new-people', '/settings/remove', '/settings/sign-out-all'])
    assert.equal((await ha(route, {name: 'x'})).status, 403, route);
  assert.equal((await ha('/tmdb/watch/providers/regions')).status, 403);
  assert.ok((await sam('/status')).keys[0].used > 0);
  assert.equal((await ha('/votes', null, {'X-Forwarded-For': '203.0.113.9'})).status, 403, 'not without https from outside'); assert.equal((await ha('/votes', null, INTERNET)).status, 200);
  for (const bad of ['ots_x', key + 'x', key.slice(0, -1)]) assert.equal((await bearer(bad)('/pick', {})).status, 401);
  assert.equal((await bearer('ots_x')('/status', null, {'X-Session': w.session})).status, 401, 'a wrong key isn’t rescued by a session');
  assert.equal((await w.call('/status', null, {Authorization: 'Basic abc'})).signedIn, true, 'other kinds of sign-in, such as a proxy’s, are ignored');
});
check('a key for everyone works for whoever picks together, and nobody else', {}, async w => {
  const {sam, alex, ids, see} = await voteWorld(w), kim = await w.as('kim'), k = (await kim('/status')).me.id;
  assert.equal((await alex('/keys/new', {name: 'x', household: true})).status, 403, 'only administrators can make one');
  const {key} = await sam('/keys/new', {name: 'Home Assistant', household: true}), ha = (route, body) => w.call(route, body, {'X-Session': '', Authorization: 'Bearer ' + key}), votes = async () => (await ha('/votes')).votes;
  const s = await ha('/status'); assert.deepEqual(s.people.map(p => p.name), ['sam', 'alex']); assert.match(s.household, /^[0-9a-f]{32}$/);
  assert.equal((await ha('/status?as=' + ids.alex)).me.name, 'alex'); assert.equal((await ha('/status')).household, s.household);
  for (const route of ['/status', '/votes', '/options']) assert.equal((await ha(`${route}?as=${k}`)).status, 404, 'kim hasn’t agreed');
  assert.equal((await ha('/pick?as=' + ids.sam, {filters: {unwatched: true}})).library, 413); assert.equal((await ha('/pick?as=' + ids.alex, {filters: {unwatched: true}})).library, 310);
  assert.equal((await ha('/settings/no-streaming?as=' + ids.sam, {})).status, 403); assert.equal((await ha('/keys/new', {name: 'x'})).status, 403);

  const {movie} = await ha('/pick?as=' + ids.sam, {}), body = {to: ids.alex, movie: movie.id, filters: {}};
  assert.equal((await ha('/votes/send', body)).status, 400, 'has to say who'); await ha('/votes/send?as=' + ids.sam, body);
  let [v] = await votes(); assert.deepEqual([v.state, v.turn, v.movie.id, v.people.map(p => [p.name, p.yes])], ['open', ids.alex, movie.id, [['sam', true], ['alex', false]]]);
  assert.equal((await ha('/votes/answer', {id: v.id, movie: movie.id, yes: true})).status, 400);
  const [next] = (await ha('/votes/answer?as=' + ids.alex, {id: v.id, movie: movie.id, yes: false})).votes; assert.equal(next.state, 'yours');
  [v] = await votes(); assert.deepEqual([v.turn, v.movie], [ids.alex, null], 'still choosing');
  await ha('/votes/answer?as=' + ids.alex, {id: v.id, movie: next.movie.id, yes: true}); assert.equal((await votes())[0].turn, ids.sam);
  await sam('/votes/answer', {id: v.id, movie: next.movie.id, yes: true});
  [v] = await votes(); assert.deepEqual([v.state, v.turn, v.movie.id, v.people.every(p => p.yes)], ['agreed', null, next.movie.id, true]);

  await alex('/votes/end', {id: v.id}); assert.deepEqual(await votes(), [], 'cleared by either'); assert.deepEqual((await see(sam)).map(x => [x.state, x.by]), [['cleared', 'alex']], 'sam is told in the app'); assert.deepEqual((await ha('/votes?as=' + ids.sam)).votes, [], 'but other apps just see it gone');
  await ha('/votes/send?as=' + ids.alex, {...body, to: ids.sam}); [v] = await votes(); await ha('/votes/answer?as=' + ids.sam, {id: v.id, movie: movie.id, yes: true});
  assert.deepEqual((await ha('/votes/end', {id: v.id})).votes, []); for (const call of [sam, alex]) { assert.deepEqual((await see(call)).map(x => [x.state, x.by]), [['cleared', 'Home Assistant']], 'both are told'); await call('/votes/end', {id: v.id}); } assert.equal(w.file('votes.json').trim(), '[]'); assert.equal((await ha('/votes/end', {id: v.id})).over, true);

  let d; do d = await ha('/pick?as=' + ids.alex, {}); while (!d.movie.poster); assert.equal((await fetch(`${w.url}/${d.movie.poster}`, {headers: {Authorization: 'Bearer ' + key}})).status, 200);
  assert.equal((await fetch(`${w.url}/api/poster/${k}/${d.movie.id}`, {headers: {Authorization: 'Bearer ' + key}})).status, 404);
  await alex('/me', {share: false}); assert.equal((await ha('/pick?as=' + ids.alex, {})).status, 404, 'stops when they stop sharing');
  const own = (await sam('/keys/new', {name: 'mine'})).key; assert.equal((await w.call('/votes?as=' + ids.alex, null, {'X-Session': '', Authorization: 'Bearer ' + own})).status, 403);
});
check('a key for everyone belongs to the administrators', {}, async w => {
  await w.setUp(); const {key, keys} = await w.call('/keys/new', {name: 'HA', household: true}), ha = () => w.call('/status', null, {'X-Session': '', Authorization: 'Bearer ' + key});
  assert.equal(keys[0].household, true); const alex = await w.as('alex'); assert.deepEqual((await alex('/status')).keys, []);
  await alex('/keys/cancel', {id: keys[0].id}); assert.equal((await ha()).status, 200, 'alex isn’t one');
  const edit = async change => { await w.down(); const s = JSON.parse(w.file('settings.json')); s.people.forEach(change); fs.writeFileSync(path.join(w.data, 'settings.json'), JSON.stringify(s)); await w.up(); };
  await edit(p => { if (p.user === 'alex') p.owner = true; });
  assert.deepEqual((await alex('/status')).keys.map(x => [x.name, x.by]), [['HA', 'sam']]); assert.equal((await ha()).status, 200);
  await alex('/keys/cancel', {id: keys[0].id}); assert.equal((await ha()).status, 401);
});

check('keys end when cancelled, with the person, and with signing everyone out', {}, async w => {
  await w.setUp(); const alex = await w.as('alex'), id = (await alex('/status')).me.id;
  const make = async (call, name) => { const {key, error} = await call('/keys/new', {name}); return Object.assign(() => w.call('/votes', null, {'X-Session': '', Authorization: 'Bearer ' + key}).then(r => r.status), {error}); };
  const a = await make(alex, 'One'), s = await make(w.call, 'Two'); await later(w); assert.deepEqual([await a(), await s()], [200, 200]);
  const [mine] = (await alex('/status')).keys; await w.call('/keys/cancel', {id: mine.id}); assert.equal(await a(), 200, 'only your own can be cancelled');
  await alex('/logout', {}); assert.equal(await a(), 200, 'signing out of a browser leaves keys alone');
  w.jellyfin.state.disabled.add('alex'); await later(w); assert.equal(await a(), 401, 'disabled in Jellyfin');
  w.jellyfin.state.disabled.delete('alex'); const back = await w.as('alex'); assert.equal(await a(), 200);
  await back('/keys/cancel', {id: mine.id}); assert.equal(await a(), 401);
  const b = await make(back, 'Three'); await w.call('/settings/remove', {id}); assert.equal(await b(), 401);
  for (let i = 0; i < 9; i++) await make(w.call, 'k' + i); assert.match((await make(w.call, 'too many')).error, /10 keys/); assert.match((await make(w.call, ' ')).error, /name/);
  await w.call('/settings/sign-out-all', {}); assert.equal(await s(), 401);
});
check('failed sign-ins are listed for administrators, without giving away what was typed', {}, async w => {
  await w.setUp(); const alex = await w.as('alex'), from = {'X-Session': '', ...INTERNET};
  for (let i = 0; i < 12; i++) await w.call('/login', {user: 'SAM', password: 'guess' + i}, from);
  await w.call('/login', {user: 'hunter2-my-password', password: ''}, from);
  await w.call('/votes', null, {...from, Authorization: 'Bearer ots_wrong', 'X-Forwarded-For': '203.0.113.50'});
  const {failures} = await w.call('/status');
  assert.deepEqual(failures.map(f => [f.from, f.what, f.count]).sort((a, b) => a[2] - b[2] || (a[1] < b[1] ? -1 : 1)), [['203.0.113.50', 'a key that doesn’t work', 1], ['203.0.113.9', 'too many tries for an account that isn’t here', 1], ['203.0.113.9', 'too many tries for sam', 2], ['203.0.113.9', 'wrong password for sam', 10]]);
  assert.equal((await alex('/status')).failures, undefined);
  assert.match(w.log, /^\S+Z Failed sign-in from 203\.0\.113\.9: wrong password for sam$/m); assert.equal(w.log.match(/Failed sign-in/g).length, 13, 'blocked tries don’t flood the log');
  assert.ok(!/hunter2|guess/.test(w.log + JSON.stringify(failures)));
});
check('the app can’t read or write outside its own folders, or start programs', {}, async w => {
  const {LIMITS} = require('./app.js'), {spawnSync} = require('node:child_process'), limits = LIMITS.map(x => x.replace('/data', w.data));
  const tries = code => { const r = spawnSync(process.execPath, [...limits, '-e', code], {encoding: 'utf8'}); return /ERR_ACCESS_DENIED/.test(r.stderr); };
  for (const code of ["fs.readFileSync('/etc/passwd')", "fs.writeFileSync(" + JSON.stringify(path.join(__dirname, 'x')) + ", '')", "child_process.execSync('id')"]) assert.ok(tries(code), code);
  assert.ok(!tries(`fs.writeFileSync(${JSON.stringify(path.join(w.data, 'x'))}, '')`));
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
  assert.ok((await w.call('/tmdb/watch/providers/movie?watch_region=US')).results.length);
  for (const route of ['/tmdb/account', '/tmdb/discover/movie', '/tmdb/movie/5001']) assert.equal((await w.call(route)).status, 404);
});
check('streaming: picks, and the library alone when TMDB can’t be used', {}, async w => {
  await w.setUp(); const id = (await w.call('/status')).me.id;
  await w.call('/settings/tmdb', {key: 'tmdb-key'}); await w.call('/settings/services', {region: 'US', services: [{id: 8, name: 'Netflix'}, {id: 15, name: 'Hulu'}]});
  for (let i = 0; i < 5; i++) {
    const d = await pick(w.call, id, {where: ['8']});
    assert.deepEqual([d.library, d.streaming, d.movie.services], [0, 900, ['Netflix']], 'names only the services being searched');
    assert.equal(d.movie.tmdb % 2, 1, 'never a rental'); assert.match(d.movie.link, /themoviedb/);
  }
  const both = await pick(w.call, id); assert.deepEqual([both.library, both.streaming], [620, 900]);
  const only = await pick(w.call, id, {where: ['library']}); assert.deepEqual([only.library, only.streaming, only.movie.services], [620, null, null]);
  const hulu = await pick(w.call, id, {where: ['15']}); assert.deepEqual([hulu.library, hulu.streaming, hulu.movie.services], [0, 60, ['Hulu']]);
  assert.equal((await pick(w.call, id, {where: ['337']})).library, 620, 'a service nobody set up is ignored');
  const file = JSON.parse(w.file('settings.json'));
  await w.down(); fs.writeFileSync(path.join(w.data, 'settings.json'), JSON.stringify({...file, tmdbKey: 'expired'})); await w.up();
  const d = await pick(w.call, id);
  assert.match(d.trouble, /didn’t accept the key/); assert.equal(d.movie.services, null); assert.ok(!JSON.stringify(d).includes('expired'));
});
check('language: works from the first pick, is remembered, and leaves search alone', {env: {LANGUAGE_GAP_MS: '3000'}}, async w => {
  await w.setUp(); const id = (await w.call('/status')).me.id, foreign = m => +m.tmdb % 5 < 2 && m.tmdb !== '1007';
  assert.deepEqual((await w.call('/options')).languages, [], 'nothing to ask without a TMDB key');
  assert.equal((await pick(w.call, id, {language: 'en'})).library, 620);
  await w.call('/settings/tmdb', {key: 'tmdb-key'});
  const {languages} = await w.call('/options');
  assert.ok(languages.some(l => l.code === 'en' && l.name === 'English') && languages.some(l => l.name === 'Cantonese') && languages.some(l => l.name === 'Mandarin'));
  for (let i = 0; i < 25; i++) assert.ok(!foreign((await pick(w.call, id, {language: 'en'})).movie), 'checked before it’s shown, while the rest are still being looked up');
  const three = await w.call('/pick', {who: id, count: 3, filters: {language: 'ko'}});
  assert.equal(three.movies.length, 3); assert.ok(three.movies.every(m => m.tmdb % 5 === 1 || m.tmdb === '1007'));
  await w.call('/settings/services', {region: 'US', services: [{id: 8, name: 'Netflix'}]});
  const online = await pick(w.call, id, {language: 'fr', where: ['8']}); assert.equal(online.streaming, 180); assert.equal(online.movie.tmdb % 5, 0);
  assert.ok((await w.call('/search?q=jury')).movies.some(foreign), 'search still finds everything');
});
check('language: the whole library is looked up once, and kept', {env: {LANGUAGE_GAP_MS: '1'}}, async w => {
  await w.setUp(); const id = (await w.call('/status')).me.id, file = path.join(w.data, 'languages.json');
  await w.call('/settings/tmdb', {key: 'tmdb-key'}); await w.call('/options');
  await soon(() => fs.existsSync(file) ? Object.keys(JSON.parse(w.file('languages.json'))).length : 0, 620);
  assert.equal((await pick(w.call, id, {language: 'en'})).library, 372); assert.equal((await pick(w.call, id, {language: 'fr'})).library, 125, 'one TMDB doesn’t have stays in every language');
  await w.down(); await w.up();
  assert.equal((await pick(w.call, id, {language: 'ko'})).library, 125, 'still known after a restart');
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

/* ---------- three at a time ---------- */
check('three movies: all different, and swapping one never brings back another', {}, async w => {
  await w.setUp();
  const ids = d => d.movies.map(m => m.id);
  for (let i = 0; i < 20; i++) { const d = await w.call('/pick', {count: 3}); assert.equal(new Set(ids(d)).size, 3); assert.equal(d.movie.id, d.movies[0].id); assert.equal(d.library, 620); }
  assert.equal((await w.call('/pick', {})).movies, undefined);
  for (const count of [0, 4, 500, '3', null]) assert.equal((await w.call('/pick', {count})).movies, undefined, String(count));
  await w.call('/settings/tmdb', {key: 'tmdb-key'}); await w.call('/settings/services', {region: 'US', services: [{id: 15, name: 'Hulu'}]});
  for (let i = 0; i < 8; i++) { const d = await w.call('/pick', {count: 3}); assert.equal(new Set(d.movies.map(m => m.tmdb)).size, 3); }
  const online = await w.call('/pick', {count: 3, filters: {where: ['15']}}); assert.ok(online.movies.length === 3 && online.movies.every(m => m.services.includes('Hulu')));
});
check('three movies: a small library gives what it has, and a swap says when nothing is left', {count: 4}, async w => {
  await w.setUp();
  let {movies} = await w.call('/pick', {count: 3}); assert.equal(movies.length, 3);
  for (let i = 0; i < 12; i++) {                 // the only one left is the fourth, every time
    const {movie} = await w.call('/pick', {not: movies.map(({id, tmdb}) => ({id, tmdb}))});
    assert.ok(movie && !movies.some(m => m.id === movie.id)); movies = [movies[1], movies[2], movie];
  }
  const few = await w.call('/pick', {count: 3, filters: {genre: movies[0] && 'Comedy'}}); assert.equal(few.movies.length, 1);
  const none = await w.call('/pick', {filters: {genre: 'Comedy'}, not: few.movies}); assert.equal(none.movie, null);
  for (const not of ['x', [null], [{}], {id: 1}]) assert.equal((await w.call('/pick', {not})).status, 200);
});
check('credits: who directed a movie and who’s in it', {}, async w => {
  await w.setUp();
  const {movie} = await w.call('/pick', {}), all = {directors: ['Lena Morrow'], cast: ['Imogen Vale', 'Tomas Reyes', 'Priya Anand', 'Oskar Lindgren', 'June Whitlock', 'Dele Adeyemi']};
  const of = async id => { const {directors, cast, status} = await w.call('/credits?movie=' + encodeURIComponent(id)); return {status, directors, cast: cast?.map(x => x.name)}; };
  const five = (5).toString(16).padStart(32, '0');
  if (movie.id !== five) assert.deepEqual(await of(movie.id), {status: 200, ...all});
  assert.deepEqual(await of(five), {status: 200, directors: [], cast: []});
  assert.equal((await of('nope')).status, 404); assert.equal((await of('')).status, 404); assert.equal((await of('../Users')).status, 404);
  assert.deepEqual(await of('tmdb-5003'), {status: 200, directors: [], cast: []});
  await w.call('/settings/seerr', {url: w.at.seerr, key: 'seerr-key'});
  const online = {status: 200, directors: ['Callum Ashby', 'June Castellan'], cast: ['Rosa Quintero']};
  assert.deepEqual(await of('tmdb-5003'), online);
  await w.call('/settings/tmdb', {key: 'tmdb-key'});
  assert.deepEqual(await of('tmdb-5007'), online); assert.deepEqual(await of(five), online);       // TMDB fills in what the library doesn't know
  assert.equal((await w.call('/credits?movie=' + movie.id, null, {'X-Session': ''})).status, 401);
});
for (const type of ['emby', 'plex']) check(`credits: from ${type}`, {}, async w => {
  if (type === 'emby') await w.setUp('sam', 'emby');
  else { const f = await w.call('/setup/plex/start', {}); await w.call('/setup/plex/check', {flow: f.flow}); const c = await w.call('/setup/plex/check', {flow: f.flow}); w.session = (await w.call('/setup/plex/connect', {flow: f.flow, server: (c.servers || [{id: 'plex-server'}])[0].id})).session; }
  const {movies} = await w.call('/pick', {count: 3}), {directors, cast} = await w.call('/credits?movie=' + movies[0].id);
  assert.deepEqual(directors, ['Lena Morrow']); assert.deepEqual(cast[0], {name: 'Imogen Vale', role: 'Dr. Ada Quill'});
});

/* ---------- updates reach everyone ---------- */
check('each file’s address changes with its contents, so nothing keeps showing an old one', {}, async w => {
  await w.setUp();
  const get = async p => { const r = await fetch(w.url + p); assert.equal(r.status, 200, p); return r.text(); };
  const hash = text => require('node:crypto').createHash('sha256').update(text).digest('hex').slice(0, 10), seen = new Set();
  const follow = async (text, pattern) => { const found = [...text.matchAll(pattern)].map(m => m[1]); for (const f of found) { assert.match(f, /^\/?[\w-]+\.\w+\?v=[0-9a-f]{10}$/); seen.add(f.replace('/', '')); } return found.length; };
  for (const page of ['/', '/signin', '/setup', '/settings', '/now']) assert.ok(await follow(await get(page), /(?:href|src)="([^"]+\.(?:css|js|svg|png|webmanifest)[^"]*)"/g) >= 5, page);
  assert.ok(await follow(await get('/picker.css'), /url\(([^)]+)\)/g) >= 2); assert.ok(await follow(await get('/app.webmanifest'), /"src":\s*"([^"]+)"/g) >= 2);
  for (const f of seen) { const r = await fetch(`${w.url}/${f}`), body = Buffer.from(await r.arrayBuffer()); assert.equal(r.status, 200, f); assert.equal(hash(body), f.split('?v=')[1], f); }
  assert.ok(!(await get('/signin')).includes(require('../package.json').version));      // strangers aren't told which version this is
});
