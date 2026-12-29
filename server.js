// Off the Shelf: serves the pages, and talks to Jellyfin, Emby or Plex, and TMDB, for them.
// Everything except signing in needs a session. Tokens and keys stay in /data and are never sent to the browser. No dependencies.
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const picker = require('./picker.js');
const originalLanguages = require('./languages.js');
const voting = require('./votes.js');
const polling = require('./polls.js');
const push = require('./push.js');
const connectSeerr = require('./seerr.js');
const nowPlaying = require('./nowplaying.js');

const PORT = +(process.env.PORT || 8095);
const DATA = process.env.DATA_DIR || '/data';
const ALLOW_HTTP = /^(1|true|yes)$/i.test(process.env.ALLOW_HTTP || '');
const TMDB = process.env.TMDB_URL || 'https://api.themoviedb.org/3';
const PLEX_TV = process.env.PLEX_TV_URL || 'https://plex.tv/api/v2';
const YOUTUBE = process.env.YOUTUBE_URL || 'https://www.youtube.com';
const PUSH = process.env.PUSH_URL || '';          // only for the tests
const VERSION = require('./package.json').version;
const PUBLIC = path.join(__dirname, 'public');
const MINUTE = 60e3, DAY = 864e5;

class Fail extends Error { constructor(status, message, extra){ super(message); this.status = status; Object.assign(this, extra); } }

/* ---------- files in /data ---------- */
function readFile(name, fallback){
  const file = path.join(DATA, name);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) {
    if (err.code === 'ENOENT') return fallback;
    console.error(`Could not read ${file}: ${err.message}`);      // starting empty here would let a stranger set the app up again
    process.exit(1);
  }
}
function writeFile(name, data){
  const file = path.join(DATA, name);
  try {
    fs.mkdirSync(DATA, {recursive: true});
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), {mode: 0o600});
    fs.renameSync(file + '.tmp', file);
  } catch (err) {
    console.error(err);
    throw new Fail(500, 'The container can’t write to its data folder. Check the volume in docker-compose.yml.');
  }
}

/* ---------- settings ---------- */
// server: the one media server everybody signs in to. people: {id, name, user, userId, token, deviceId, admin, owner, share, stale}
let settings = {deviceId: crypto.randomUUID(), server: null, people: [], allowNew: true, tmdbKey: '', region: 'US', services: [], ...upgrade(readFile('settings.json', {}))};
function save(changes){ const next = {...settings, ...changes}; writeFile('settings.json', next); settings = next; }

// Settings from before people signed in. Everyone on the first person's server is kept, and has to sign in once.
function upgrade(old){
  if (old.people) return old;
  const {jellyfin, library, profiles, pin, password, sessionSecret, ...rest} = old;
  let list = profiles || [];
  const single = library || (jellyfin && {type: 'jellyfin', ...jellyfin});
  if (!list.length && single) list = [{id: crypto.randomUUID(), name: single.user, library: single}];
  if (!list.length) return rest;
  const {type, server, link, name, serverId} = list[0].library;
  return {...rest, upgraded: true, server: {type, server, link: link || server, name, serverId}, people: list.filter(p => p.library.type === type && p.library.serverId === serverId).map((p, i) => ({
    id: p.id, name: p.name, user: p.library.user, userId: p.library.userId || null, token: p.library.token, deviceId: p.library.deviceId || old.deviceId, admin: false,
    owner: i === 0 && !!p.library.userId, share: list.length > 1 ? true : null, stale: false}))};
}

const LABEL = {jellyfin: 'Jellyfin', emby: 'Emby', plex: 'Plex'};
const serverLabel = () => LABEL[settings.server?.type];
const ready = () => !!settings.server && settings.people.length > 0;
const person = id => settings.people.find(p => p.id === id);
const library = p => ({...settings.server, token: p.token, userId: p.userId, deviceId: p.deviceId});
const changePerson = (id, changes) => save({people: settings.people.map(p => p.id === id ? {...p, ...changes} : p)});
const isAdmin = p => p.admin || p.owner;

/* ---------- where a request comes from ---------- */
function isPrivate(ip){
  ip = String(ip).trim().toLowerCase().replace(/^::ffff:/, '').replace(/^\[|\]$/g, '');
  return /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) || ip === '::1' || /^f([cd]|e[89ab])[0-9a-f]*:/.test(ip);
}
const LOCAL_NAME = /(^|\.)(localhost|local|lan|home|internal|localdomain|home\.arpa|ts\.net)$/i;
function origin(req){
  const h = req.headers, remote = req.socket.remoteAddress || '', proxied = isPrivate(remote);
  let ip = remote;
  if (proxied) {
    // Proxies add the address they saw on the right, so anything a visitor made up is further left.
    const via = String(h['x-forwarded-for'] || h['x-real-ip'] || '').split(',').map(x => x.trim().replace(/^\[(.*)\](:\d+)?$/, '$1').replace(/^(\d+(?:\.\d+){3}):\d+$/, '$1')).filter(x => net.isIP(x));
    ip = via.reverse().find(x => !isPrivate(x)) || via[0] || remote;
  }
  const https = proxied && String(h['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
  const host = String((proxied && h['x-forwarded-host']) || h.host || '').split(',')[0].trim().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const homeHost = net.isIP(host) ? isPrivate(host) : !host.includes('.') || LOCAL_NAME.test(host);
  const home = isPrivate(ip) && homeHost;
  return {ip, https, home, needsHttps: !https && !home && !ALLOW_HTTP};
}
const HTTPS_MESSAGE = 'Signing in from outside your home needs a secure (https) address. If you already have one, set your proxy to send the X-Forwarded-Proto header.';
function checkHttps(req){ if (origin(req).needsHttps) throw new Fail(403, HTTPS_MESSAGE); }
function checkFirstSetup(req){
  if (!origin(req).home) throw new Fail(403, 'The first setup has to be done from your home network. Open this page at the computer’s local address, such as http://192.168.1.20:8095.');
}

/* ---------- limits on guessing ---------- */
const tries = new Map();                      // key -> {count, until}
function attempt(...limits){                  // each limit is [key, how many, for how long]. Counted before checking, so a burst can't slip through
  const now = Date.now();
  if (tries.size > 20000) for (const [k, t] of tries) if (t.until < now) tries.delete(k);
  const list = limits.map(([key, max, time]) => { const t = tries.get(key); return [key, max, t && t.until > now ? t : {count: 0, until: now + time}]; });
  const full = list.find(([, max, t]) => t.count >= max);
  if (full) throw new Fail(429, `Too many tries. Wait ${Math.max(1, Math.ceil((full[2].until - now) / MINUTE))} minutes, then try again.`);
  for (const [key, , t] of list) { t.count++; tries.set(key, t); }
  return () => { for (const [key, , t] of list) if (--t.count <= 0) tries.delete(key); };      // give the try back
}

/* ---------- failed sign-ins, for the log and for administrators in Settings ---------- */
const failures = [];                          // newest first: {at, from, what, count}. Kept until the container restarts
function failed(req, what, quiet){
  const from = origin(req).ip, at = Date.now(), same = failures.find(x => x.from === from && x.what === what && at - x.at < 10 * MINUTE);
  if (same) { same.count++; same.at = at; } else failures.unshift({at, from, what, count: 1});
  failures.sort((a, b) => b.at - a.at).splice(50);
  if (!same || !quiet) console.log(`${new Date(at).toISOString()} Failed sign-in from ${from}: ${what}`);      // a steady format, so tools like fail2ban can read it
}
// Names only accounts this app knows. People sometimes type their password in the wrong box.
const accountName = user => { const p = settings.people.find(x => x.user.toLowerCase() === user.toLowerCase()); return p ? p.user : 'an account that isn’t here'; };

/* ---------- sessions: one for each signed-in device ---------- */
const SESSION_LIFE = 90 * DAY;
let sessions = readFile('sessions.json', {});  // only a hash of each key is kept, so the file can't be used to sign in
const saveSessions = () => writeFile('sessions.json', sessions);
const hashKey = key => crypto.createHash('sha256').update(key).digest('hex');
function newSession(p){
  const key = crypto.randomBytes(32).toString('base64url'), now = Date.now();
  for (const [k, s] of Object.entries(sessions)) if (s.expires < now) delete sessions[k];
  sessions[hashKey(key)] = {person: p.id, expires: now + SESSION_LIFE};
  saveSessions();
  return key;
}
function endSessions(id){
  for (const [k, s] of Object.entries(sessions)) if (!id || s.person === id) delete sessions[k];
  saveSessions();
}
const sessionKey = req => hashKey(String(req.headers['x-session'] || ''));
function sessionPerson(req){
  const key = sessionKey(req), s = Object.hasOwn(sessions, key) && sessions[key];
  if (!s || s.expires < Date.now()) return null;
  if (s.expires < Date.now() + SESSION_LIFE - DAY) { s.expires = Date.now() + SESSION_LIFE; saveSessions(); }      // stays alive while it's used
  return person(s.person) || null;
}

/* ---------- keys, for other apps such as Home Assistant ---------- */
// A key picks and votes as the person who made it, and can't reach any settings. Only a hash of each is kept.
// A household key, which only administrators can make, does that for everyone who picks together. The app using it says who with ?as=.
let keys = readFile('keys.json', []);          // {id, person, name, household, hash, created, used}
const saveKeys = next => { writeFile('keys.json', next); keys = next; };
const manages = (me, k) => k.person === me.id || (!!k.household && isAdmin(me));
const keysOf = me => keys.filter(k => manages(me, k)).map(k => ({id: k.id, name: k.name, created: k.created, used: k.used, household: !!k.household, by: k.person === me.id ? '' : person(k.person)?.name || ''}));
const household = () => settings.people.filter(p => p.share && !p.stale);
function newKey({name, household: forAll}, req, me){
  if (forAll === true && !isAdmin(me)) throw new Fail(403, 'Only an administrator can make a key for everyone.');
  name = cleanName(name);
  if (!name) throw new Fail(400, 'Give the key a name, such as Home Assistant.');
  if (keys.filter(k => k.person === me.id).length >= 10) throw new Fail(400, 'You have 10 keys already. Cancel one you don’t use first.');
  const key = 'ots_' + crypto.randomBytes(32).toString('base64url');
  saveKeys([...keys, {id: crypto.randomUUID(), person: me.id, name, household: forAll === true, hash: hashKey(key), created: Date.now(), used: 0}]);
  return {key, keys: keysOf(me)};
}
function cancelKey({id}, req, me){ saveKeys(keys.filter(k => k.id !== id || !manages(me, k))); return {keys: keysOf(me)}; }
const givenKey = req => /^Bearer (ots_[\w-]+)$/i.exec(req.headers.authorization || '')?.[1];
async function keyPerson(req, key){
  const hash = hashKey(key), k = keys.find(x => x.hash === hash);
  if (!k) { failed(req, 'a key that doesn’t work', true); throw new Fail(401, 'That key doesn’t work. It may have been cancelled.'); }
  if (origin(req).needsHttps) throw new Fail(403, 'Keys need a secure (https) address from outside your home.');
  const p = person(k.person);
  if (!p || p.stale || !await stillWelcome(p)) throw new Fail(401, `Whoever made that key has to sign in to ${serverLabel()} here again.`);
  const owner = person(k.person), as = new URL(req.url, 'http://x').searchParams.get('as');
  if (k.household && !isAdmin(owner)) throw new Fail(401, 'Whoever made that key isn’t an administrator any more, so it stopped working.');
  if (Date.now() - k.used > 60 * MINUTE) { k.used = Date.now(); saveKeys(keys); }
  req.household = !!k.household; req.as = as; req.keyName = k.name;
  if (!as || as === owner.id) return owner;
  if (!k.household) throw new Fail(403, 'This key only works for the person who made it.');
  const member = household().find(x => x.id === as);
  if (!member || !await stillWelcome(member)) throw new Fail(404, 'That person isn’t picking together here any more.');
  return person(as);
}
// With a household key, it has to be clear whose vote it is.
const named = run => (b, req, me) => {
  if (req.household && !req.as) throw new Fail(400, 'Say who this is for by adding ?as= and their id.');
  return run(b, req, me);
};

// Asks the media server now and then whether this person is still welcome, so removing them there ends their access here.
const checked = new Map(), checking = new Map();
function stillWelcome(p, maxAge = 5 * MINUTE){
  if (Date.now() - (checked.get(p.id) || 0) < maxAge) return true;
  if (!checking.has(p.id)) checking.set(p.id, ask().finally(() => checking.delete(p.id)));
  return checking.get(p.id);
  async function ask(){
    const l = library(p);
    let r, me = {};
    try {
      r = l.type === 'plex' ? await fetch(l.server + '/library/sections', {headers: plexHeaders(l.token), signal: AbortSignal.timeout(10000)})
        : await media(l.type, l.server, l.type === 'emby' ? '/Users/' + l.userId : '/Users/Me', l);
      if (r.ok && l.type !== 'plex') me = await r.json();
    } catch { return true; }                  // the server is down, which says nothing about this person
    if (person(p.id)?.token !== p.token) return true;         // they signed in again meanwhile
    if (r.status === 401 || r.status === 403 || me.Policy?.IsDisabled) { turnAway(p); return false; }
    if (!r.ok) return true;
    checked.set(p.id, Date.now());
    if (me.Policy && !!me.Policy.IsAdministrator !== p.admin) changePerson(p.id, {admin: !!me.Policy.IsAdministrator});
    return true;
  }
}
function turnAway(p){ if (person(p.id)) changePerson(p.id, {stale: true, admin: false}); endSessions(p.id); checked.delete(p.id); }

/* ---------- people ---------- */
const MAX_PEOPLE = 50;
const cleanName = x => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 30);
const nameTaken = (name, id) => settings.people.some(p => p.id !== id && p.name.toLowerCase() === name.toLowerCase());
function freeName(name){ name = cleanName(name) || 'Someone'; let n = name, i = 2; while (nameTaken(n)) n = `${name.slice(0, 26)} ${i++}`; return n; }

// People see each other, and can pick together, only if both have agreed to it.
const visible = me => [me, ...(me.share ? settings.people.filter(p => p !== me && p.share && !p.stale) : [])];

function signOutThere(p){                      // ends the sign-in on the media server itself
  if (p?.token && settings.server.type !== 'plex') media(settings.server.type, settings.server.server, '/Sessions/Logout', {method: 'POST', token: p.token, deviceId: p.deviceId}).catch(() => {});
}

// Called once the media server has confirmed who this is: {userId, user, token, deviceId, admin}
function admit(info, owner = false){
  const lower = info.user.toLowerCase(), old = settings.people.find(p => p.userId === info.userId) || settings.people.find(p => !p.userId && p.user.toLowerCase() === lower);
  if (old) {
    if (old.token !== info.token) signOutThere(old);
    changePerson(old.id, {...info, stale: false});
    checked.set(old.id, Date.now());
    return person(old.id);
  }
  if (!owner && !settings.allowNew) { signOutThere(info); throw new Fail(403, 'This picker isn’t taking new people. Ask whoever runs it to let you in.'); }
  if (settings.people.length >= MAX_PEOPLE) { signOutThere(info); throw new Fail(403, 'This picker is full.'); }
  const p = {id: crypto.randomUUID(), name: freeName(info.user), ...info, owner, share: null, stale: false};
  save({people: [...settings.people, p]});
  checked.set(p.id, Date.now());
  return p;
}

async function status(req){
  const key = givenKey(req);
  if (key) { const me = await keyPerson(req, key), all = req.household && !req.as;
    return {me: {id: me.id, name: me.name}, version: VERSION, people: (all ? household() : visible(me)).map(({id, name}) => ({id, name})), together: !!me.share, streaming: streaming()?.services || [],
      household: req.household ? crypto.createHash('sha256').update('household ' + settings.deviceId).digest('hex').slice(0, 32) : null};      // the same for every household key here
  }
  const me = sessionPerson(req), base = {ready: ready(), signedIn: false, label: serverLabel(), type: settings.server?.type, needsHttps: origin(req).needsHttps};
  if (!ready() || !me || !await stillWelcome(me)) return base;
  const now = person(me.id);
  return {...base, signedIn: true, ...details(now), notifyKey: notifyKeys().public, notify: !!sessions[sessionKey(req)]?.device};
}
function details(me){
  const s = settings.server, d = {
    me: {id: me.id, name: me.name, admin: isAdmin(me), share: me.share}, version: VERSION, serverName: s.name,
    profiles: visible(me).map(({id, name}) => ({id, name, label: LABEL[s.type]})),
    keys: keysOf(me), askShare: me.share === null && settings.people.length > 1,
    hasTmdbKey: !!settings.tmdbKey, region: settings.region, services: settings.services, hasSeerr: !!settings.seerr,
  };
  if (seesPlaying(me)) d.nowPlaying = true;
  if (isAdmin(me)) Object.assign(d, {failures, allowNew: settings.allowNew, server: s.server, link: s.link, seerr: settings.seerr?.url || '',
    people: settings.people.map(p => ({id: p.id, name: p.name, user: p.user, owner: p.owner, admin: p.admin, stale: p.stale, devices: Object.values(sessions).filter(x => x.person === p.id && x.expires > Date.now()).length}))});
  return d;
}
const itemLink = s => ({
  jellyfin: `${s.link}/web/#/details?id={id}&serverId=${s.serverId}`,
  emby: `${s.link}/web/index.html#!/item?id={id}&serverId=${s.serverId}`,
  plex: `https://app.plex.tv/desktop/#!/server/${s.serverId}/details?key=%2Flibrary%2Fmetadata%2F{id}`,
})[s.type];

/* ---------- what each person has already been shown ---------- */
const shown = new Map(Object.entries(readFile('shown.json', {})).map(([k, ids]) => [k, new Set(ids)]));      // oldest first
const shownKey = (me, who) => {
  if (who === 'together' && me.share) return who;
  if (visible(me).some(p => p.id === who)) return who;
  throw new Fail(404, 'That person isn’t here any more. Reload the page.');
};
const shownTo = key => { if (!shown.has(key)) shown.set(key, new Set()); return shown.get(key); };
function saveShown(){
  for (const k of shown.keys()) if (k !== 'together' && !person(k)) shown.delete(k);
  try { writeFile('shown.json', Object.fromEntries([...shown].map(([k, ids]) => [k, [...ids].slice(-20000)]))); } catch {}      // only costs a possible repeat
}

/* ---------- Jellyfin and Emby (close relatives, so they share most calls) ---------- */
function cleanServer(s, example = '192.168.1.20:8096'){
  s = String(s || '').trim();
  if (!s) throw new Fail(400, 'Enter the server’s address.');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  s = s.replace(/[?#].*$/, '').replace(/\/web(\/.*)?$/i, '').replace(/\/+$/, '');
  if (!URL.canParse(s)) throw new Fail(400, `That doesn’t look like an address. Try something like ${example}.`);
  return s;
}

function reachError(err, server, label){
  const code = err.cause?.code || err.code || err.name || '', host = new URL(server).hostname, port = label === 'Plex' ? 32400 : 8096;
  if (['localhost', '127.0.0.1', '[::1]'].includes(host))
    return `Inside a container, “localhost” means the container itself. Use the computer’s network address instead, such as 192.168.1.20:${port}.`;
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return `Can’t find a device called ${host}. Try its IP address instead, such as 192.168.1.20:${port}.`;
  if (/ECONNREFUSED/.test(code)) return `${host} is there, but nothing answered on that port. ${label} normally uses ${port}.`;
  if (/CERT|SSL|TLS|SELF_SIGNED/.test(code)) return `That https address has a certificate this app can’t trust. Try the http address, usually port ${port}.`;
  return `Can’t reach ${server}. Check the address, and that ${label} is running.`;
}

async function media(type, server, route, {token, deviceId, body, method} = {}){
  let auth = `Client="Off the Shelf", Device="Movie picker", DeviceId="${deviceId || settings.deviceId}", Version="1.0"`;
  const headers = {};
  if (type === 'emby') {
    headers.Authorization = headers['X-Emby-Authorization'] = 'Emby ' + auth;
    if (token) headers['X-Emby-Token'] = token;
  } else headers.Authorization = 'MediaBrowser ' + auth + (token ? `, Token="${token}"` : '');
  if (body) headers['Content-Type'] = 'application/json';
  try {
    return await fetch(server + (type === 'emby' ? '/emby' : '') + route,
      {method: method || (body ? 'POST' : 'GET'), headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000)});
  } catch (err) { throw new Fail(502, reachError(err, server, LABEL[type])); }
}

async function findServer({type, server: input}){
  if (type !== 'jellyfin' && type !== 'emby') throw new Fail(400, 'Choose Jellyfin, Emby or Plex.');
  let server = cleanServer(input);
  if (type === 'emby') server = server.replace(/\/emby$/i, '');
  let r = await media(type, server, '/System/Info/Public');
  let info = await r.json().catch(() => null);
  if (type === 'emby' && !info?.Version) {     // Jellyfin has no /emby address, so check whether that's what this is
    const other = await (await media('jellyfin', server, '/System/Info/Public')).json().catch(() => null);
    if (/jellyfin/i.test(other?.ProductName)) info = other;
  }
  const actual = /jellyfin/i.test(info?.ProductName) ? 'jellyfin' : !info?.ProductName && /^[34]\./.test(info?.Version) ? 'emby' : type;
  if (!info?.Version) throw new Fail(400, `Something answered at that address, but it isn’t ${LABEL[type]}. Check the port, which is normally 8096.`);
  if (actual !== type) throw new Fail(400, `That address is ${actual === 'emby' ? 'an Emby' : 'a Jellyfin'} server. Choose ${LABEL[actual]} above and try again.`);
  // if the server redirected (http to https, say), remember where it ended up
  return {type, label: LABEL[type], server: r.url.replace(/(\/emby)?\/System\/Info\/Public.*$/i, ''), name: info.ServerName || LABEL[type]};
}

// Checks a username and password with the media server. The password isn't kept.
async function passwordSignIn(type, server, user, password, deviceId){
  const r = await media(type, server, '/Users/AuthenticateByName', {deviceId, body: {Username: user, Pw: String(password || '')}});
  if (r.status === 401 || r.status === 403) return null;
  if (!r.ok) throw new Fail(502, `${LABEL[type]} answered with error ${r.status}. Try again in a minute.`);
  const d = await r.json();
  return {serverId: d.ServerId, info: {userId: d.User.Id, user: d.User.Name || user, token: d.AccessToken, deviceId, admin: !!d.User.Policy?.IsAdministrator}};
}

async function login({user, password}, req){
  checkHttps(req);
  if (!ready()) throw new Fail(409, 'Setup isn’t finished.');
  const s = settings.server;
  if (s.type === 'plex') throw new Fail(400, 'Sign in with Plex instead.');
  user = String(user || '').trim().slice(0, 200);
  if (!user) throw new Fail(400, 'Enter your username.');
  let giveBack;
  try { giveBack = attempt([`address ${origin(req).ip}`, 10, 10 * MINUTE], [`account ${user.toLowerCase()}`, 10, 15 * MINUTE]); }
  catch (err) { failed(req, `too many tries for ${accountName(user)}`, true); throw err; }
  // Jellyfin allows one sign-in per device id, so each person needs one of their own
  const deviceId = settings.people.find(p => p.user.toLowerCase() === user.toLowerCase())?.deviceId || crypto.randomUUID();
  let found;
  try { found = await passwordSignIn(s.type, s.server, user, password, deviceId); }
  catch (err) {
    giveBack();
    console.error(`Sign-in failed: ${err.message}`);          // the details name the server's address, which strangers shouldn't see
    throw new Fail(502, `Can’t reach ${serverLabel()} right now. Try again in a minute.`);
  }
  if (!found) { failed(req, `wrong password for ${accountName(user)}`); throw new Fail(400, 'Wrong username or password.'); }
  giveBack();
  return {session: newSession(admit(found.info))};
}

const movieQuery = (l, start, limit) => (l.type === 'emby' ? `/Users/${l.userId}/Items?` : '/Items?') + new URLSearchParams({
  userId: l.userId, includeItemTypes: 'Movie', recursive: 'true', collapseBoxSetItems: 'false', fields: 'Genres,Overview,ProviderIds,RemoteTrailers,ProductionYear,CommunityRating,OfficialRating',
  enableImageTypes: 'Primary,Backdrop', imageTypeLimit: 1, sortBy: 'SortName', startIndex: start, limit});

async function mediaMovies(l, start, limit){
  const r = await media(l.type, l.server, movieQuery(l, start, limit), {token: l.token, deviceId: l.deviceId});
  if (r.status === 401) throw new Fail(401, 'Signed out');
  if (!r.ok) throw new Fail(502, `${LABEL[l.type]} answered with error ${r.status} while loading movies.`);
  return r.json();
}

async function peopleIn(l, id){
  const r = await media(l.type, l.server, (l.type === 'emby' ? `/Users/${l.userId}/Items?` : `/Items?userId=${l.userId}&`) + new URLSearchParams({ids: id, recursive: true, fields: 'People'}), {token: l.token, deviceId: l.deviceId});
  if (!r.ok) throw new Fail(502, `${LABEL[l.type]} answered with error ${r.status}.`);
  return (await r.json()).Items?.[0]?.People || [];
}

/* ---------- Plex ---------- */
const plexHeaders = token => ({Accept: 'application/json', 'X-Plex-Product': 'Off the Shelf', 'X-Plex-Device-Name': 'Movie picker',
  'X-Plex-Client-Identifier': settings.deviceId, ...(token && {'X-Plex-Token': token})});

async function plexTv(route, {token, method} = {}){
  let r;
  try { r = await fetch(PLEX_TV + route, {method, headers: plexHeaders(token), signal: AbortSignal.timeout(15000)}); }
  catch { throw new Fail(502, 'Can’t reach plex.tv. Check that the container has internet access.'); }
  if (r.status === 404) throw new Fail(400, 'That Plex sign-in expired. Start it again.');
  if (!r.ok) throw new Fail(502, `plex.tv answered with error ${r.status}. Try again in a minute.`);
  return r.json();
}

const flows = new Map();                      // sign-ins in progress, kept in memory only
function flow(id){
  const f = flows.get(String(id));
  if (!f) throw new Fail(400, 'That Plex sign-in expired. Start it again.');
  return f;
}

async function plexStart(b, req){
  attempt([`plex ${origin(req).ip}`, 20, 10 * MINUTE]);
  if (flows.size > 500) throw new Fail(429, 'Too many sign-ins at once. Try again in a few minutes.');
  const pin = await plexTv('/pins?strong=true', {method: 'POST'}), id = crypto.randomUUID();
  flows.set(id, {pin: pin.id});
  setTimeout(() => flows.delete(id), 15 * MINUTE).unref();
  const q = new URLSearchParams({clientID: settings.deviceId, code: pin.code, 'context[device][product]': 'Off the Shelf'});
  return {flow: id, url: 'https://app.plex.tv/auth#?' + q};
}

// Null until the person has finished on Plex's page. Then who they are, and which servers they can use.
async function plexAccount(id){
  const f = flow(id);
  if (!f.token) {
    const pin = await plexTv('/pins/' + f.pin);
    if (!pin.authToken) return null;
    f.token = pin.authToken;
  }
  const [user, list] = await Promise.all([plexTv('/user', {token: f.token}), plexTv('/resources?includeHttps=1&includeRelay=0', {token: f.token})]);
  f.userId = String(user.uuid || user.id);
  f.user = user.friendlyName || user.title || user.username || 'Plex user';
  f.servers = list.filter(x => String(x.provides).split(',').includes('server'));
  return f;
}
const plexInfo = (f, s) => ({userId: f.userId, user: f.user, token: s.accessToken || f.token, deviceId: settings.deviceId, admin: !!s.owned});

async function plexLoginStart(b, req){
  checkHttps(req);
  if (settings.server?.type !== 'plex') throw new Fail(400, 'This picker doesn’t use Plex.');
  return plexStart(b, req);
}
async function plexLoginCheck(b, req){
  checkHttps(req);
  if (settings.server?.type !== 'plex') throw new Fail(400, 'This picker doesn’t use Plex.');
  const f = await plexAccount(b.flow);
  if (!f) return {waiting: true};
  flows.delete(String(b.flow));
  const s = f.servers.find(x => x.clientIdentifier === settings.server.serverId);
  if (!s) throw new Fail(403, 'This Plex account can’t use this server. Sign in with one that can.');
  return {session: newSession(admit(plexInfo(f, s)))};
}
async function plexSetupCheck(b){
  const f = await plexAccount(b.flow);
  if (!f) return {waiting: true};
  if (!f.servers.length) throw new Fail(400, 'This Plex account has no servers. Sign in with the account that can see your movies.');
  return {servers: f.servers.map(x => ({id: x.clientIdentifier, name: x.name}))};
}

async function plexGet(l, route, timeout = 20000){
  let r;
  try { r = await fetch(l.server + route, {headers: plexHeaders(l.token), signal: AbortSignal.timeout(timeout)}); }
  catch (err) { throw new Fail(502, reachError(err, l.server, 'Plex')); }
  if (r.status === 401) throw new Fail(401, 'Signed out');
  if (!r.ok) throw new Fail(502, `Plex answered with error ${r.status}.`);
  const d = await r.json().catch(() => null);
  if (!d?.MediaContainer) throw new Fail(400, 'Something answered at that address, but it isn’t Plex. Check the port, which is normally 32400.');
  return d.MediaContainer;
}

async function plexConnect(b){
  const f = flow(b.flow), s = f.servers?.find(x => x.clientIdentifier === b.server);
  if (!s) throw new Fail(400, 'Choose a Plex server.');
  const l = {type: 'plex', token: s.accessToken || f.token};
  if (b.address) {
    l.server = cleanServer(b.address, '192.168.1.20:32400');
    await plexGet(l, '/library/sections');
  } else {
    // Plex lists several addresses for a server. Try them together and keep the best one that answers, local first.
    const c = s.connections || [], local = c.filter(x => x.local);
    const tries = [...new Set([...local.map(x => x.uri), ...local.map(x => `http://${x.address.includes(':') ? `[${x.address}]` : x.address}:${x.port}`), ...c.filter(x => !x.local).map(x => x.uri)])];
    const results = await Promise.allSettled(tries.map(server => plexGet({...l, server}, '/library/sections', 6000)));
    const best = results.findIndex(x => x.status === 'fulfilled');
    if (best < 0) throw new Fail(400, `Plex knows about ${s.name}, but this app can’t reach it. Type its address below, such as 192.168.1.20:32400.`);
    l.server = tries[best];
  }
  const movies = (await plexMovies(l, false)).length;
  if (ready()) throw new Fail(409, 'This picker has already been set up. Reload the page.');
  save({server: {type: 'plex', server: l.server, link: l.server, name: s.name, serverId: s.clientIdentifier}});
  flows.delete(String(b.flow));
  return {session: newSession(admit(plexInfo(f, s), true)), movies};
}

async function plexAll(l, route){
  const all = [];
  for (;;) {
    const c = await plexGet(l, `${route}&X-Plex-Container-Start=${all.length}&X-Plex-Container-Size=500`);
    const page = c.Metadata || [];
    all.push(...page);
    if (!page.length || all.length >= (c.totalSize ?? c.size)) return all;
  }
}

async function plexMovies(l, details = true){
  const sections = ((await plexGet(l, '/library/sections')).Directory || []).filter(x => x.type === 'movie'), byId = new Map();
  for (const {key} of sections) {
    for (const m of await plexAll(l, `/library/sections/${key}/all?type=1&includeGuids=1`)) byId.set(String(m.ratingKey), {
      Id: String(m.ratingKey), Name: m.title, ProductionYear: m.year, Overview: m.summary, OfficialRating: m.contentRating,
      RunTimeTicks: (m.duration || 0) * 1e4, CommunityRating: m.audienceRating || m.rating, Genres: (m.Genre || []).map(g => g.tag),
      BackdropImageTags: m.art ? ['art'] : [], ImageTags: m.thumb ? {Primary: String(m.thumb).split('/').pop()} : {}, UserData: {Played: m.viewCount > 0},
      ProviderIds: {Tmdb: (m.Guid || []).map(g => /^tmdb:\/\/(\d+)/.exec(g.id)?.[1]).find(Boolean)},
    });
    if (!details) continue;
    // Plex shortens each movie's genre list here, so ask which movies belong to each genre
    const genres = (await plexGet(l, `/library/sections/${key}/genre?type=1`).catch(() => ({}))).Directory || [];
    const work = async () => {
      for (let g; (g = genres.shift());) {
        const list = await plexAll(l, `/library/sections/${key}/all?type=1&genre=${encodeURIComponent(g.key)}&includeFields=ratingKey`).catch(() => []);
        for (const x of list) { const m = byId.get(String(x.ratingKey)); if (m && !m.Genres.includes(g.title)) m.Genres.push(g.title); }
      }
    };
    await Promise.all(Array.from({length: 5}, work));
  }
  return [...byId.values()];
}

/* ---------- movies and pictures ---------- */
function seen(me, id){
  const p = visible(me).find(x => x.id === id);
  if (!p) throw new Fail(404, 'That person isn’t here any more. Reload the page.');
  return p;
}

async function loadMovies(p){
  const l = library(p), all = [];
  if (l.type === 'plex') return (await plexMovies(l)).map(picker.fromLibrary);
  for (;;) {
    const page = await mediaMovies(l, all.length, 500);
    all.push(...page.Items.map(picker.fromLibrary));
    if (!page.Items.length || all.length >= page.TotalRecordCount) return all;
  }
}

// Each person's movies are kept in memory for an hour, so picking again is quick. Opening the picker loads them afresh.
const libraries = new Map();
async function moviesOf(p, me, fresh){
  let kept = libraries.get(p.id);
  if (!kept || kept.token !== p.token || (fresh && !kept.loading)) {
    const entry = kept = {token: p.token, loading: true}, forget = () => { if (libraries.get(p.id) === entry) libraries.delete(p.id); };
    libraries.set(p.id, entry);
    entry.list = loadMovies(p).finally(() => { entry.loading = false; });
    entry.list.then(() => setTimeout(forget, 60 * MINUTE).unref(), forget);
  }
  try { return await kept.list; }
  catch (err) {
    if (err.status !== 401) throw err;
    if (person(p.id)?.token === p.token) turnAway(p);
    if (p.id === me.id) throw new Fail(401, 'Sign in again.', {login: true});
    throw new Fail(409, `${p.name} has been signed out of ${serverLabel()}. Reload the page to carry on without them.`);
  }
}
function peopleFor(me, who){
  shownKey(me, who);                           // refuses anyone this person can't see
  return visible(me).filter(p => who === 'together' || p.id === who);
}
async function moviesFor(me, people, fresh){
  return languages.mark(picker.combine(await Promise.all(people.map(async p => ({person: p, movies: await moviesOf(p, me, fresh)})))));
}

/* ---------- picking ---------- */
const {catalog, choose, onStreaming, details: tmdbDetails, search: searchStreaming} = picker((route, params) => tmdb(route, params));
const seerr = connectSeerr({get: () => settings.seerr || null, Fail});
const streaming = () => settings.tmdbKey && settings.services.length ? {region: settings.region, services: settings.services} : null;

const languages = originalLanguages({ask: id => tmdb('/movie/' + id), on: () => !!settings.tmdbKey, gap: +process.env.LANGUAGE_GAP_MS || 100,
  saved: readFile('languages.json', {}), save: all => { try { writeFile('languages.json', all); } catch {} }});      // without the file, they're only looked up again

async function filterOptions(url, me){
  const movies = await moviesFor(me, peopleFor(me, url.searchParams.get('who') ?? me.id), true);
  return {...picker.options(movies, !!streaming()), languages: languages.choices(movies)};
}

// Counts the movies that match and chooses one: {library, streaming, empty, trouble, movie, problem}
// rejected: movies that can't come up, as {id, tmdb}. count: how many to choose. With more than one, all of them are in movies.
async function search({me, people, filters: f, seen, rejected = [], count = 1, gone = () => false}){
  const {library: both, streaming: stream} = picker.places(f, streaming()), ids = new Set(rejected.map(x => x.id)), not = new Set(rejected.map(x => x.tmdb).filter(Boolean));
  const movies = await moviesFor(me, people), fits = picker.matches(f), pool = both ? movies.filter(m => fits(m) && !ids.has(m.id) && !not.has(m.tmdb)) : [];
  const known = fn => fn.catch(err => { if (!(err instanceof Fail)) console.error(err); return {failed: err instanceof Fail ? err.message : 'Something went wrong. Check the container’s log.'}; });
  const c = stream && await known(catalog(f, stream));
  const answer = {library: pool.length, streaming: stream ? c.total || 0 : null, empty: !movies.length, trouble: c?.failed || '', movie: null, problem: ''};
  if (gone() || !answer.library && !answer.streaming) return answer;
  const chosen = [];
  while (chosen.length < count && !gone()) {      // one after another, so none can come up twice
    const left = pool.filter(m => !ids.has(m.id) && !not.has(m.tmdb));
    if (!left.length && !c?.total) break;
    const m = await known(choose({movies, pool: left, both, not, catalog: c, filters: f, seen, gone}).then(movie => ({movie})));
    if (m.failed && !chosen.length) answer.problem = m.failed;
    if (!m.movie) break;
    if (!m.movie.services && await languages.rulesOut(m.movie, f.language)) { seen.delete(m.movie.id); ids.add(m.movie.id); answer.library--; continue; }      // not looked up until now
    chosen.push(m.movie); ids.add(m.movie.id); if (m.movie.tmdb) not.add(m.movie.tmdb);
  }
  saveShown();
  if (chosen.length) answer.movie = describe(chosen[0], people.length);
  if (count > 1) answer.movies = chosen.map(m => describe(m, people.length));
  return answer;
}

// count: up to three at once. not: the ones already on screen, as {id, tmdb}, so changing one doesn't bring back another.
async function pick({who, filters, count, not}, req, me){
  who ??= me.id;
  const onScreen = (Array.isArray(not) ? not : []).slice(0, 3).map(x => ({id: String(x?.id), tmdb: String(x?.tmdb || '')}));
  const people = peopleFor(me, who), answer = await search({me, people, rejected: onScreen, count: [2, 3].includes(count) ? count : 1, filters: picker.cleanFilters(filters), seen: shownTo(shownKey(me, who)), gone: () => req.socket.destroyed});
  if (!answer.movie && !answer.problem && (answer.library || answer.streaming)) answer.problem = 'Nothing on your services matches. Loosen a filter.';
  return answer;
}

// Who made a movie and who's in it: {directors: [names], cast: [{name, role}]}. Asked for only when someone opens it.
const CAST = 6;
async function credits(url, me){
  const id = (url.searchParams.get('movie') || '').slice(0, 40), on = /^tmdb-(\d{1,9})$/.exec(id)?.[1];
  const named = list => list.map(x => ({name: String(x.name || '').slice(0, 100), role: String(x.role || '').slice(0, 100)})).filter(x => x.name);
  const from = d => ({directors: (d.credits?.crew || []).filter(x => x.job === 'Director').map(x => x.name).slice(0, 3), cast: named((d.credits?.cast || []).slice(0, CAST).map(x => ({name: x.name, role: x.character})))});
  const online = async n => settings.tmdbKey ? from(await tmdb('/movie/' + n, new URLSearchParams({append_to_response: 'credits'}))) : settings.seerr ? from(await seerr.details(n)) : {directors: [], cast: []};
  if (on) return online(on);
  const m = (await moviesFor(me, visible(me))).find(x => x.id === id);
  if (!m) throw new Fail(404, 'That movie isn’t there any more. Pick another one.');
  const l = library([...m.owners][0]);
  let directors, cast;
  if (l.type === 'plex') {
    const d = (await plexGet(l, '/library/metadata/' + encodeURIComponent(id))).Metadata?.[0] || {};
    directors = (d.Director || []).map(x => x.tag); cast = named((d.Role || []).slice(0, CAST).map(x => ({name: x.tag, role: x.role})));
  } else {
    const all = await peopleIn(l, id);
    directors = all.filter(x => x.Type === 'Director').map(x => x.Name); cast = named(all.filter(x => x.Type === 'Actor').slice(0, CAST).map(x => ({name: x.Name, role: x.Role})));
  }
  if (!directors.length && !cast.length && m.tmdb) return online(m.tmdb).catch(() => ({directors: [], cast: []}));
  return {directors: directors.filter(Boolean).slice(0, 3), cast};
}

// Finds a movie by name, in the libraries of everyone who shares and on their services: {movies, trouble}
// also: services that have a movie from the library too. A movie with no services isn't on any of them, and comes last.
async function findMovies(url, me){
  const typed = (url.searchParams.get('q') || '').slice(0, 100), people = visible(me), stream = streaming(), by = new Map();
  if (typed.trim().length < 2) return {movies: [], trouble: ''};
  const elsewhere = stream ? searchStreaming(typed, stream) : settings.seerr ? seerr.search(typed).then(list => list.map(m => ({m, fits: Math.max(1, picker.fit(m.title, typed))}))) : [];
  const [movies, online] = await Promise.all([moviesFor(me, people), Promise.resolve(elsewhere).catch(err => { if (!(err instanceof Fail)) throw err; return err; })]);
  for (const m of movies) if (m.tmdb && !by.has(m.tmdb)) by.set(m.tmdb, m);
  const rows = new Map(picker.searchLibrary(movies, typed).slice(0, 40).map(({m, fits}) => [m, {movie: describe(m, people.length), also: [], fits, place: 99}]));
  if (!(online instanceof Fail)) online.forEach(({m, fits}, place) => {
    const mine = by.get(m.tmdb), row = mine && rows.get(mine);
    if (row) Object.assign(row, {place, also: m.services});
    else rows.set(mine || m, {movie: describe(mine || m, people.length), also: mine ? m.services : [], fits, place});
  });
  const missing = r => r.movie.services?.length === 0;
  const sorted = [...rows.values()].sort((a, b) => missing(a) - missing(b) || b.fits - a.fits || a.place - b.place);
  return {movies: sorted.slice(0, 24).map(r => ({...r.movie, also: r.also})), trouble: online instanceof Fail ? online.message : ''};
}

// A movie as the browser gets it. "from" is who has it, when not everyone watching does.
function describe(m, watching){
  const {id, tmdb, title, year, minutes, rating, overview, trailers, services} = m, facts = {id, tmdb, title, year, minutes, rating, overview, trailers};
  if (services) return {...facts, services, link: m.link, watched: false, seenBy: [], from: '', poster: m.poster && 'https://image.tmdb.org/t/p/w780' + m.poster, backdrop: m.backdrop && 'https://image.tmdb.org/t/p/w1280' + m.backdrop};
  const [p] = m.owners, image = (kind, tag) => tag && `api/${kind}/${p.id}/${encodeURIComponent(id)}?tag=${encodeURIComponent(tag)}`;
  return {...facts, services: null, link: itemLink(settings.server).replace('{id}', id), watched: m.watched, seenBy: m.seenBy.map(x => x.name), from: m.owners.size < watching ? p.name : '',
    poster: image('poster', m.poster), backdrop: image('backdrop', m.backdrop)};
}

async function picture(kind, who, id, me, res, small){
  const l = library(seen(me, who));
  let r;
  if (l.type === 'plex') {
    r = await fetch(`${l.server}/library/metadata/${id}/${kind === 'backdrop' ? 'art' : 'thumb'}`, {headers: {...plexHeaders(l.token), Accept: 'image/*'}, signal: AbortSignal.timeout(20000)})
      .catch(() => { throw new Fail(404, 'No poster'); });
  } else r = await media(l.type, l.server, `/Items/${id}/Images/${kind === 'backdrop' ? 'Backdrop/0?maxWidth=1920&quality=85' : `Primary?maxWidth=${small ? 200 : 1000}&quality=90`}`, l);
  const type = r.headers.get('content-type') || '';
  if (!r.ok || !type.startsWith('image/')) throw new Fail(404, 'No poster');
  res.writeHead(200, {'Content-Type': type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox'});
  await pipeline(Readable.fromWeb(r.body), res);
}

/* ---------- what people are watching (Jellyfin only, for its administrators) ---------- */
const seesPlaying = p => settings.server?.type === 'jellyfin' && p.admin;      // whoever did the setup may not be an administrator there
const now = nowPlaying({isPrivate, Fail, jellyfin: (me, route, options) => media('jellyfin', settings.server.server, route, {...library(me), ...options})});
const forAdmins = run => (b, req, me) => {
  if (!seesPlaying(me)) throw new Fail(403, 'Only a Jellyfin administrator can see what people are watching.');
  return run(b, req, me);
};

/* ---------- notifications ---------- */
// A device is kept with its session, so signing out, or being removed, ends its notifications too.
function notifyKeys(){ if (!settings.notifyKeys) save({notifyKeys: push.newKeys()}); return settings.notifyKeys; }
function notifyOn({device}, req){
  const d = push.cleanDevice(device, PUSH);
  if (!d) throw new Fail(400, 'This browser’s notification service isn’t one this app knows.');
  for (const s of Object.values(sessions)) if (s.device?.endpoint === d.endpoint) delete s.device;
  sessions[sessionKey(req)].device = d;
  saveSessions();
  return {};
}
function notifyOff(b, req){ delete sessions[sessionKey(req)].device; saveSessions(); return {}; }
async function notifyDevice(session, message){
  const {device} = session;
  try {
    const status = await push.send(device, message, notifyKeys(), message.tag.replace(/-/g, '').slice(0, 32));
    if ((status === 404 || status === 410) && session.device === device) { delete session.device; saveSessions(); }
    if (status >= 400) console.error(`A notification was refused by ${new URL(device.endpoint).host} with status ${status}.`);
    return status;
  } catch (err) { console.error(`Couldn’t reach ${new URL(device.endpoint).host} to send a notification: ${err.cause?.code || err.name}`); return 0; }
}
function notify(id, message){ for (const s of Object.values(sessions)) if (s.person === id && s.device && s.expires > Date.now()) notifyDevice(s, message); }
async function notifyTest(b, req, me){
  attempt([`notify ${me.id}`, 10, 10 * MINUTE]);
  const s = sessions[sessionKey(req)];
  if (!s.device) throw new Fail(409, 'Notifications are off on this device.');
  const {host} = new URL(s.device.endpoint), status = await notifyDevice(s, {title: 'Off the Shelf', body: 'Notifications are working on this device.', tag: 'test'});
  if (!status) throw new Fail(502, `The container couldn’t reach ${host}, which delivers this device’s notifications. If you use an ad blocker such as Pi-hole or AdGuard Home, allow that address. Otherwise, check that the container has internet access.`);
  if (status >= 400) throw new Fail(502, s.device ? `This device’s notification service answered with error ${status}. Try again in a minute.` : 'This device has stopped taking notifications. Turn them off here, then on again.');
  return {};
}

/* ---------- voting ---------- */
async function oneMovie(me, people, id){
  const on = /^tmdb-(\d{1,9})$/.exec(id);
  const m = on ? await elsewhere(on[1]) : (await moviesFor(me, people)).find(x => x.id === id);
  return m ? describe(m, people.length) : null;
}
// A movie that isn't in the library. Without Seerr, it has to be on a streaming service to be worth voting on.
async function elsewhere(tmdbId){
  const stream = streaming();
  if (!settings.seerr) return stream && await onStreaming(tmdbId, stream);
  if (settings.tmdbKey) return tmdbDetails(tmdbId, stream || {region: settings.region, services: []});
  return seerr.movie(tmdbId);
}
const votes = voting({
  saved: readFile('votes.json', []), save: list => { try { writeFile('votes.json', list); } catch {} }, visible, person, notify, Fail,      // without the file, votes only last until a restart
  savedOptions: readFile('options.json', {}), saveOptions: all => { try { writeFile('options.json', all); } catch {} },
  find: (me, id) => oneMovie(me, visible(me), id),
  async lookUp(me, them, id){
    const m = await oneMovie(me, [me, them], id);
    if (m) { shownTo('together').add(m.id); saveShown(); }
    return m;
  },
  async another(me, them, filters, rejected){
    const {movie, problem, trouble} = await search({me, people: [me, them], filters, rejected, seen: shownTo('together')});
    return {movie, problem: problem || trouble};
  },
});
// Group polls (beta)
const polls = polling({
  saved: readFile('polls.json', []), save: list => { try { writeFile('polls.json', list); } catch {} }, visible, person, notify, Fail,
  minute: +process.env.POLL_MINUTE_MS || 60e3,
  async lookUp(me, people, id){
    const m = await oneMovie(me, people, id);
    if (m) { shownTo('together').add(m.id); saveShown(); }
    return m;
  },
  async another(me, people, filters, rejected){
    const {movie, problem, trouble} = await search({me, people, filters: picker.cleanFilters(filters), rejected, seen: shownTo('together')});
    return {movie, problem: problem || trouble};
  },
});
const startPoll = (b, req, me) => polls.start({...b, filters: picker.cleanFilters(b.filters)}, req, me);
// Keys only see polls when they ask, so older Home Assistant integrations aren't surprised by them
const withPolls = (d, me, req, url) => req.keyName && !url.searchParams.has('polls') ? d : {...d, polls: req.household && !req.as ? polls.everyone() : polls.list(me)};
const pollRoute = run => named(async (b, req, me) => ({...votes.list(me), polls: await run(b, req, me)}));
const withoutNotes = d => ({...d, votes: d.votes.filter(v => !['cleared', 'passed'].includes(v.state))});      // those are for the person, in the app
const sendMovie = (b, req, me) => votes.send({...b, filters: picker.cleanFilters(b.filters)}, req, me);

/* ---------- TMDB ---------- */
const TMDB_OPEN = /^\/watch\/providers\/(movie|regions)$/;      // what setup may ask for directly
async function tmdb(route, params = new URLSearchParams(), key = settings.tmdbKey){
  if (!key) throw new Fail(409, 'No TMDB key has been added.');
  const q = new URLSearchParams(params), headers = {};
  q.delete('api_key');
  if (key.length > 40) headers.Authorization = 'Bearer ' + key; else q.set('api_key', key);
  let r;
  try { r = await fetch(`${TMDB}${route}?${q}`, {headers, signal: AbortSignal.timeout(15000)}); }
  catch { throw new Fail(502, 'Can’t reach TMDB. Check that the container has internet access.'); }
  if (r.status === 401) throw new Fail(400, 'TMDB didn’t accept the key. Copy it again from your TMDB settings.');
  if (!r.ok) throw new Fail(502, `TMDB answered with error ${r.status}. Try again in a minute.`, {from: r.status});
  return r.json();
}

/* ---------- trailers ---------- */
const trailers = new Map();                   // remembered until the container restarts, or the list gets long
const YOUTUBE_ID = /^[\w-]{11}$/;

// YouTube's own lookup fails for videos that were removed, made private, or can't be played on other sites.
async function playable(id){
  try {
    const r = await fetch(`${YOUTUBE}/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`, {signal: AbortSignal.timeout(5000)});
    if (r.ok) return true;
    return r.status === 429 || r.status >= 500 ? null : false;
  } catch { return null; }                    // couldn't ask
}

async function tmdbTrailers(id){
  const {results = []} = await tmdb(`/movie/${id}/videos`, new URLSearchParams({include_video_language: 'en,null'}));
  return results.filter(v => v.site === 'YouTube' && v.type === 'Trailer')
    .sort((a, b) => !!b.official - !!a.official || (b.size || 0) - (a.size || 0)).map(v => v.key);
}

// The library's own trailer links come first, because they need no lookup. TMDB fills the gaps.
async function trailer(url){
  const own = (url.searchParams.get('ids') || '').split(',').filter(x => YOUTUBE_ID.test(x)).slice(0, 3);
  const tmdbId = /^\d+$/.exec(url.searchParams.get('tmdb') || '')?.[0], key = `${own} ${tmdbId} ${!!settings.tmdbKey}`;
  if (trailers.has(key)) return {id: trailers.get(key)};
  let unsure = null;                          // YouTube couldn't be asked: worth a try, but not worth remembering
  const sources = [() => own, () => tmdbId && settings.tmdbKey ? tmdbTrailers(tmdbId) : []];
  for (const source of sources) {
    for (const id of (await source()).filter(x => YOUTUBE_ID.test(x)).slice(0, 4)) {
      const ok = await playable(id);
      if (ok) { remember(key, id); return {id}; }
      if (ok === null) unsure ||= id;
    }
    if (unsure) return {id: unsure};
  }
  remember(key, null);
  return {id: null};
}
function remember(key, id){ if (trailers.size > 5000) trailers.clear(); trailers.set(key, id); }

/* ---------- first setup and settings ---------- */
async function setupAccount({type, server, link, user, password}, req){
  const found = await findServer({type, server});
  user = String(user || '').trim();
  link = link ? cleanServer(link) : found.server;
  if (!user) throw new Fail(400, 'Enter your username.');
  const giveBack = attempt([`address ${origin(req).ip}`, 10, 10 * MINUTE]);
  const r = await passwordSignIn(type, found.server, user, password, crypto.randomUUID());
  if (!r) throw new Fail(400, 'Wrong username or password.');
  giveBack();
  const l = {type, server: found.server, link, name: found.name, serverId: r.serverId}, movies = (await mediaMovies({...l, ...r.info}, 0, 1)).TotalRecordCount;
  if (ready()) throw new Fail(409, 'This picker has already been set up. Reload the page.');
  save({server: l});
  return {session: newSession(admit(r.info, true)), movies};
}

async function changeAddress({server, link}, req, me){
  const s = settings.server;
  let next = cleanServer(server);
  if (s.type === 'plex') {
    await plexGet({...library(me), server: next}, '/library/sections');
  } else {
    const found = await findServer({type: s.type, server: next});
    next = found.server;
    // the same account has to work there, so this can't quietly point everyone at a different server
    if (!(await media(s.type, next, s.type === 'emby' ? '/Users/' + me.userId : '/Users/Me', library(me))).ok) throw new Fail(400, `That’s a different ${LABEL[s.type]} server. To switch servers, start over with a fresh install.`);
  }
  save({server: {...s, server: next, link: link ? cleanServer(link) : next}});
  return details(person(me.id));
}

function updateMe({name, share}, req, me){
  const changes = {};
  if (name !== undefined) {
    changes.name = cleanName(name);
    if (!changes.name) throw new Fail(400, 'Enter a name.');
    if (nameTaken(changes.name, me.id)) throw new Fail(400, 'Someone here already has that name. Use a different one.');
  }
  if (share !== undefined) changes.share = !!share;
  changePerson(me.id, changes);
  return details(person(me.id));
}

function removePerson({id}, req, me){
  const p = person(id);
  if (p?.id === me.id) throw new Fail(400, 'You can’t remove yourself.');
  if (p?.owner) throw new Fail(400, 'The person who set this up can’t be removed.');
  if (p) { save({people: settings.people.filter(x => x.id !== id)}); endSessions(id); saveKeys(keys.filter(k => k.person !== id)); signOutThere(p); }
  return details(person(me.id));
}

async function setTmdbKey({key}, req, me){
  key = String(key || '').trim();
  if (!key) throw new Fail(400, 'Paste your TMDB key, or skip this step.');
  if (!/^[\w.-]+$/.test(key)) throw new Fail(400, 'That key has characters a TMDB key wouldn’t have. Copy it again.');
  await tmdb('/watch/providers/regions', undefined, key);
  save({tmdbKey: key});
  return details(person(me.id));
}
async function setSeerr({url, key}, req, me){
  url = cleanServer(url, '192.168.1.50:5055'); key = String(key || '').trim();
  if (!/^[\w+/=-]{6,200}$/.test(key)) throw new Fail(400, 'Paste the API key from Seerr’s Settings > General.');
  await seerr.check(url, key);
  save({seerr: {url, key}});
  return details(person(me.id));
}
async function seerrState(url, me){
  const tmdbId = /^\d{1,9}$/.exec(url.searchParams.get('tmdb') || '')?.[0];
  if (!tmdbId) throw new Fail(400, 'Which movie?');
  if (!settings.seerr) return {state: null};
  return seerr.state(tmdbId);
}
// IMDb and Rotten Tomatoes, through Seerr. Kept for a week, or a day when there were none, as for a new movie.
const ratings = new Map(Object.entries(readFile('ratings.json', {}))), rating = new Map();      // rating: being looked up right now
async function ratingsOf(url){
  const id = /^\d{1,9}$/.exec(url.searchParams.get('tmdb') || '')?.[0], known = ratings.get(id), said = r => ({imdb: r.imdb, rt: r.rt});
  if (!id) throw new Fail(400, 'Which movie?');
  if (!settings.seerr) return {imdb: null, rt: null};
  if (known && Date.now() - known.at < (known.imdb === null && known.rt === null ? DAY : 7 * DAY)) return said(known);
  if (!rating.has(id)) rating.set(id, seerr.ratings(id).then(found => {
    ratings.delete(id); ratings.set(id, {...found, at: Date.now()});
    while (ratings.size > 5000) ratings.delete(ratings.keys().next().value);
    try { writeFile('ratings.json', Object.fromEntries(ratings)); } catch {}      // without the file, they're only looked up again
    return found;
  }).finally(() => rating.delete(id)));
  return rating.get(id).catch(err => { if (known) return said(known); throw err; });
}
async function requestMovie({tmdb: tmdbId}, req, me){
  if (!/^\d{1,9}$/.test(String(tmdbId))) throw new Fail(400, 'Which movie?');
  return seerr.request(String(tmdbId), me);
}
function setServices({region, services}, req, me){
  if (!/^[A-Z]{2}$/.test(region) || !Array.isArray(services)) throw new Fail(400, 'Choose a country and services.');
  save({region, services: services.slice(0, 100).map(x => ({id: +x?.id, name: String(x?.name).slice(0, 100)})).filter(x => Number.isInteger(x.id))});
  return details(person(me.id));
}

/* ---------- web server ---------- */
// A key can be used only where it says so here, and for reading what the picker shows.
// open: anyone. setup: only before the app is set up, from home. person: signed in. admin: signed in and allowed to change settings.
const POST = {
  '/api/login': ['open', login],
  '/api/login/plex/start': ['open', plexLoginStart],
  '/api/login/plex/check': ['open', plexLoginCheck],
  '/api/setup/server': ['setup', findServer],
  '/api/setup/account': ['setup', setupAccount],
  '/api/setup/plex/start': ['setup', plexStart],
  '/api/setup/plex/check': ['setup', plexSetupCheck],
  '/api/setup/plex/connect': ['setup', plexConnect],
  '/api/logout': ['person', (b, req) => { delete sessions[sessionKey(req)]; saveSessions(); return {}; }],
  '/api/me': ['person', updateMe],
  '/api/pick': ['person', pick, 'key'],
  '/api/votes/add': ['person', named(votes.add), 'key'],
  '/api/votes/remove': ['person', named(votes.remove), 'key'],
  '/api/votes/send': ['person', named(sendMovie), 'key'],
  '/api/votes/answer': ['person', named(votes.answer), 'key'],
  '/api/votes/end': ['person', votes.end, 'key'],
  '/api/polls/start': ['person', pollRoute(startPoll), 'key'],
  '/api/polls/answer': ['person', pollRoute(polls.answer), 'key'],
  '/api/polls/next': ['person', pollRoute(polls.next), 'key'],
  '/api/polls/surprise': ['person', pollRoute(polls.surprise), 'key'],
  '/api/polls/decide': ['person', pollRoute(polls.decide), 'key'],
  '/api/polls/now': ['person', pollRoute(polls.now), 'key'],
  '/api/polls/cancel': ['person', pollRoute(polls.cancel), 'key'],
  '/api/polls/end': ['person', pollRoute(polls.end), 'key'],
  '/api/keys/new': ['person', newKey],
  '/api/keys/cancel': ['person', cancelKey],
  '/api/notify/on': ['person', notifyOn],
  '/api/notify/off': ['person', notifyOff],
  '/api/notify/test': ['person', notifyTest],
  '/api/now/stop': ['admin', forAdmins(now.stop)],
  '/api/now/message': ['admin', forAdmins(now.message)],
  '/api/settings/tmdb': ['admin', setTmdbKey],
  '/api/settings/seerr': ['admin', setSeerr],
  '/api/settings/no-seerr': ['admin', (b, req, me) => { save({seerr: null}); return details(me); }],
  '/api/seerr/request': ['person', requestMovie, 'key'],
  '/api/settings/services': ['admin', setServices],
  '/api/settings/no-streaming': ['admin', (b, req, me) => { save({tmdbKey: '', services: []}); return details(me); }],
  '/api/settings/address': ['admin', changeAddress],
  '/api/settings/new-people': ['admin', (b, req, me) => { save({allowNew: !!b.allow}); return details(me); }],
  '/api/settings/remove': ['admin', removePerson],
  '/api/settings/sign-out-all': ['admin', () => { endSessions(); saveKeys([]); return {}; }],
};

const PAGES = {'/': 'index.html', '/signin': 'signin.html', '/setup': 'setup.html', '/settings': 'settings.html', '/now': 'now.html'};
for (const f of ['style.css', 'picker.css', 'forms.css', 'common.js', 'index.js', 'votes.js', 'polls.js', 'search.js', 'three.js', 'device.js', 'sw.js', 'app.webmanifest', 'signin.js', 'setup.js', 'settings.js', 'now.css', 'now.js', 'cases.svg', 'tmdb.svg', 'logo.svg', 'icon.svg', 'touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-mask.png', 'badge.png']) PAGES['/' + f] = f;
// Pages, styles and the app's manifest name each file with a code made from its contents, such as picker.css?v=1a2b3c4d5e.
// After an update the address changes, so a browser or proxy that kept the old file asks for the new one.
const NAMES = {'.html': /((?:href|src)=")(\/?[\w-]+\.\w+)(?=")/g, '.css': /(url\()([\w-]+\.\w+)(?=\))/g, '.webmanifest': /("src":\s*")([\w-]+\.\w+)(?=")/g};
const files = new Map();                       // name -> {body, code}. Read once, because they only change with an update
function file(name){
  if (!files.has(name)) {
    let body = fs.readFileSync(path.join(PUBLIC, name));
    const names = NAMES[path.extname(name)];
    if (names) body = Buffer.from(body.toString().replace(names, (all, before, x) => { const f = x.replace('/', ''); return Object.hasOwn(PAGES, '/' + f) ? `${before}${x}?v=${file(f).code}` : all; }));
    files.set(name, {body, code: crypto.createHash('sha256').update(body).digest('hex').slice(0, 10)});
  }
  return files.get(name);
}
const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json'};
const PAGE_HEADERS = {
  'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  // framing is allowed on purpose, so the picker can sit in a Home Assistant dashboard
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: https://image.tmdb.org; frame-src https://www.youtube-nocookie.com; object-src 'none'; base-uri 'none'; form-action 'none'",
};

async function readJson(req, limit){
  // requiring JSON stops other websites from posting here through your browser
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new Fail(415, 'Expected JSON');
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > limit) throw new Fail(413, 'Too large'); }
  let d;
  try { d = JSON.parse(text); } catch {}
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Fail(400, 'Expected JSON');
  return d;
}

// The signed-in person, or a refusal. Admins are checked with the media server more often.
async function need(req, admin, keyAllowed){
  const key = givenKey(req);
  if (key) { const me = await keyPerson(req, key); if (!keyAllowed) throw new Fail(403, 'Keys can’t be used for this.'); return me; }
  const me = ready() && sessionPerson(req);
  if (!me || !await stillWelcome(me, admin ? MINUTE / 2 : undefined)) throw new Fail(401, 'Sign in first.', {login: true});
  const now = person(me.id);
  if (!now) throw new Fail(401, 'Sign in first.', {login: true});
  if (admin && !isAdmin(now)) throw new Fail(403, 'Only an administrator can change this.');
  return now;
}

async function handle(req, res){
  if (!URL.canParse('http://x' + req.url)) throw new Fail(400, 'Bad address');
  const url = new URL('http://x' + req.url), p = url.pathname;
  const json = d => { res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}); res.end(JSON.stringify(d)); };
  if (req.method === 'POST' && Object.hasOwn(POST, p)) {
    const [who, run, key] = POST[p];
    let me;
    if (who === 'setup') { if (ready()) throw new Fail(403, 'This picker has already been set up.'); checkFirstSetup(req); }
    else if (who !== 'open') me = await need(req, who === 'admin', key);
    return json(await run(await readJson(req, me ? 2e6 : 1e4), req, me));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new Fail(405, 'Not allowed');
  if (Object.hasOwn(PAGES, p)) {
    res.writeHead(200, {'Content-Type': TYPES[path.extname(PAGES[p])], ...PAGE_HEADERS});
    return res.end(file(PAGES[p]).body);
  }
  if (p === '/api/health') return json({ok: true});
  if (p === '/api/status') return json(await status(req));
  if (!p.startsWith('/api/')) throw new Fail(404, 'Not found');
  if (p === '/api/now') { const admin = await need(req, true); return json(await forAdmins((b, r, a) => now.list(a))(null, req, admin)); }
  const me = await need(req, false, !p.startsWith('/api/tmdb/'));      // everything below needs a signed-in person
  if (p === '/api/votes') return json(withPolls(req.household && !req.as ? votes.everyone() : req.keyName ? withoutNotes(votes.list(me)) : votes.list(me), me, req, url));
  if (p === '/api/search') return json(await findMovies(url, me));
  if (p === '/api/options') return json(await filterOptions(url, me));
  const image = p.match(/^\/api\/(poster|backdrop)\/([0-9a-f-]{36})\/([0-9a-z-]{1,36})$/i);
  if (image) return picture(image[1], image[2], image[3], req.household && household().find(x => x.id === image[2]) || me, res, url.searchParams.has('small'));
  if (p === '/api/credits') return json(await credits(url, me));
  if (p === '/api/trailer') return json(await trailer(url));
  if (p === '/api/seerr') return json(await seerrState(url, me));
  if (p === '/api/ratings') return json(await ratingsOf(url));
  if (p.startsWith('/api/tmdb/') && TMDB_OPEN.test(p.slice(9))) return json(await tmdb(p.slice(9), url.searchParams));
  throw new Fail(404, 'Not found');
}

const server = http.createServer((req, res) => handle(req, res).catch(err => {
  if (!(err instanceof Fail)) console.error(err);
  if (res.headersSent) return res.destroy();
  res.writeHead(err instanceof Fail ? err.status : 500, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify({error: err instanceof Fail ? err.message : 'Something went wrong. Check the container’s log.', login: err.login, over: err.over}));
}));

/* ---------- commands, for when nobody can sign in ---------- */
const COMMANDS = {
  'sign-out-all': () => { endSessions(); saveKeys([]); return 'Every device has been signed out, and every key cancelled.'; },
  'set-address': address => {
    if (!settings.server) return 'The picker hasn’t been set up yet.';
    const next = cleanServer(address);
    save({server: {...settings.server, link: settings.server.link === settings.server.server ? next : settings.server.link, server: next}});
    return `The media server’s address is now ${next}.`;
  },
};
const [, , command, argument] = process.argv;
if (command) {
  try { console.log(Object.hasOwn(COMMANDS, command) ? COMMANDS[command](argument) + ' Now restart the container.' : `Commands: ${Object.keys(COMMANDS).join(', ')}`); }
  catch (err) { console.log(err.message); }
} else {
  if (settings.upgraded) { delete settings.upgraded; save({}); }
  server.requestTimeout = MINUTE;              // slow, half-sent requests can't pile up
  server.listen(PORT, () => console.log(`Off the Shelf ${VERSION} is running on port ${server.address().port}`));
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
}
