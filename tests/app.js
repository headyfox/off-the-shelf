// Starts the app with a temporary data folder, pointed at the stand-in servers.
const {spawn, spawnSync} = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const mocks = require('./mocks.js');
const ROOT = path.join(__dirname, '..'), SERVER = path.join(ROOT, 'server.js');
// the same limits as in the container, read from the Dockerfile. Node 22 needs the folders to exist already, and they do
const LIMITS = JSON.parse(/^CMD (.*)$/m.exec(fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8'))[1]).slice(1, -1).map(x => x.replace('/app', ROOT));

async function world({count = 620, env = {}, port = 0, settings} = {}){
  const jellyfin = mocks.mediaServer('jellyfin', count), emby = mocks.mediaServer('emby', count), plex = mocks.plexServer(count), push = mocks.pushService(), seerr = mocks.seerrServer();
  const [n, j, e, p, t, y, s] = await Promise.all([push.start(), jellyfin.start(), emby.start(), plex.start(), mocks.tmdbServer().start(), mocks.youtube().start(), seerr.start()]);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-'));
  if (settings) fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify(settings(`http://127.0.0.1:${j.port}`)));
  const vars = {...process.env, DATA_DIR: data, TMDB_URL: `http://127.0.0.1:${t.port}`, YOUTUBE_URL: `http://127.0.0.1:${y.port}`, PUSH_URL: `http://127.0.0.1:${n.port}/`, PLEX_TV_URL: `http://127.0.0.1:${p.port}/tv`, PORT: String(port), ...env};
  const w = {data, jellyfin, emby, plex, push, seerr, at: {jellyfin: `127.0.0.1:${j.port}`, emby: `127.0.0.1:${e.port}`, plex: `127.0.0.1:${p.port}`, seerr: `127.0.0.1:${s.port}`}, session: '', log: ''};
  let child;
  w.up = () => new Promise((done, fail) => {
    child = spawn(process.execPath, [...LIMITS.map(x => x.replace('/data', data)), SERVER], {env: vars, stdio: ['ignore', 'pipe', 'inherit']});
    child.once('exit', code => fail(new Error('The app stopped early with code ' + code)));
    child.stdout.on('data', d => { w.log += d; const m = /port (\d+)/.exec(d); if (m) { w.url = `http://127.0.0.1:${m[1]}`; done(); } });
  });
  w.down = () => new Promise(done => { child.removeAllListeners('exit'); child.once('exit', done); child.kill(); });
  w.command = (...args) => spawnSync(process.execPath, [SERVER, ...args], {env: vars, encoding: 'utf8'}).stdout;
  w.file = name => fs.readFileSync(path.join(data, name), 'utf8');
  w.close = async () => { await w.down(); [n, j, e, p, t, y, s].forEach(x => x.close()); fs.rmSync(data, {recursive: true, force: true}); };
  // returns {status, ...body}; arrays come back as {status, list}
  w.call = async (route, body, headers = {}) => {
    const r = await fetch(w.url + '/api' + route, {method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: {'Content-Type': 'application/json', 'X-Session': w.session, ...headers}});
    const d = await r.json().catch(() => ({}));
    return Array.isArray(d) ? {status: r.status, list: d} : {...d, status: r.status};
  };
  // the first person sets the app up, and w.session becomes theirs. w.as signs someone in and returns their own caller.
  w.setUp = async (user = 'sam', type = 'jellyfin') => { const r = await w.call('/setup/account', {type, server: w.at[type], user, password: 'correct'}); w.session = r.session || w.session; return r; };
  w.as = async (user, password = 'correct') => { const r = await w.call('/login', {user, password}, {'X-Session': ''}); const call = (route, body, h) => w.call(route, body, {'X-Session': r.session, ...h}); return Object.assign(call, r); };
  try { await w.up(); } catch (err) { [n, j, e, p, t, y, s].forEach(x => x.close()); throw err; }      // or the tests would wait for ever
  return w;
}
module.exports = {world, LIMITS};
