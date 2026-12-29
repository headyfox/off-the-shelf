// Stand-ins for Jellyfin, Emby, Plex, plex.tv and TMDB, with made-up movies. Used by the tests and the demo.
const http = require('node:http');
const crypto = require('node:crypto');

const TITLES = ['The Lighthouse Ledger', 'Nine Moons Over Marrow', 'Salt Road', 'A Quiet Kind of Thunder', 'Orbit Nine', 'The Clockmaker’s Last Apprentice', 'Paper Lanterns',
  'Glass Harbor', 'Midnight at the Observatory', 'The Long Ferry', 'Harvest of Static', 'Cartographers', 'The Velvet Comet', 'Two Keys for Elba', 'Low Tide Detective', 'The Otter Conspiracy',
  'Winter Switchboard', 'Dust and Dynamos', 'A Map of the Rain', 'The Understudy', 'Signal Fires', 'Copper Canyon Waltz', 'The Last Arcade', 'Moth Season'];
const GENRES = ['Drama', 'Comedy', 'Horror', 'Science Fiction', 'Mystery'];
const cast = [['Imogen Vale', 'Dr. Ada Quill'], ['Lena Morrow', '', 'Director'], ['Tomas Reyes', 'Felix'], ['Priya Anand', 'Nora Quill'], ['Sam Writer', '', 'Writer'], ['Oskar Lindgren', 'The radio operator'], ['June Whitlock', 'Mrs. Harrow'], ['Dele Adeyemi', 'Captain Bright'], ['Seventh Person', 'Passer-by']];
const credits = {cast: [{name: 'Rosa Quintero', character: 'Marisol'}], crew: [{job: 'Producer', name: 'Someone Else'}, {job: 'Director', name: 'Callum Ashby'}, {job: 'Director', name: 'June Castellan'}]};
const PLOT = 'A lighthouse keeper finds a letter addressed to someone who has not been born yet, and sets out across three islands to deliver it on time.';
const FIRST = ['Amber', 'Borrowed', 'Crooked', 'Distant', 'Electric', 'Folded', 'Gentle', 'Hollow', 'Iron', 'Jade', 'Last', 'Lucky', 'Northern', 'Paper', 'Restless', 'Secret', 'Silver', 'Tangled', 'Unsent', 'Wandering'];
const SECOND = ['Archive', 'Bridge', 'Cathedral', 'Detour', 'Engine', 'Forecast', 'Garden', 'Horizon', 'Island', 'Jury', 'Kingdom', 'Letter', 'Meridian', 'Orchard', 'Parade', 'Quarry', 'River', 'Satellite', 'Tunnel', 'Voyage', 'Winter'];
const title = i => TITLES[i] || `The ${FIRST[i % 20]} ${SECOND[i % 21]}` + (i >= 420 ? ` ${Math.floor(i / 420) + 1}` : '');
// by TMDB id: in every five, one French and one Korean. 1007 isn't on TMDB
const language = id => ['fr', 'ko'][id % 5] || 'en';
const movie = i => ({title: title(i), year: 1958 + (i * 37) % 67, minutes: 78 + (i * 23) % 82, genre: GENRES[i % GENRES.length]});

function poster(i){
  const hue = (i * 47) % 360, x = 60 + (i * 53) % 280, y = 150 + (i * 31) % 180;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600" width="400" height="600"><rect width="400" height="600" fill="hsl(${hue} 45% 26%)"/>
    <circle cx="${x}" cy="${y}" r="${70 + i % 60}" fill="hsl(${(hue + 40) % 360} 85% 66%)"/><path d="M0 ${400 + i % 60} Q100 340 200 ${410 + i % 40} T400 390 V600 H0Z" fill="hsl(${hue} 50% 14%)"/>
    <path d="M0 500 Q120 440 240 500 T400 480 V600 H0Z" fill="hsl(${(hue + 200) % 360} 40% 20%)"/></svg>`;
}

function backdrop(i){
  const hue = (i * 47) % 360, x = 760 + (i * 53) % 620;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900"><rect width="1600" height="900" fill="hsl(${hue} 55% 46%)"/>
    <circle cx="${x}" cy="260" r="${130 + i % 70}" fill="hsl(${(hue + 40) % 360} 90% 74%)"/><path d="M0 ${430 + i % 60} Q380 300 800 ${430 + i % 40} T1600 390 V900 H0Z" fill="hsl(${hue} 48% 27%)"/>
    <path d="M0 560 Q460 470 900 560 T1600 520 V900 H0Z" fill="hsl(${(hue + 200) % 360} 40% 15%)"/></svg>`;
}

// Trailers: the library has one for every 4th movie, and TMDB for ids that divide by 3. Every 5th video can't be played on other sites.
const video = (from, i) => `${from}${String(i).padStart(8, '0')}`;
const youtube = () => ({start: () => listen(({q, send}) => {
  const i = +/v=[a-z]{3}(\d{8})$/.exec(q.url)?.[1];
  send({}, i % 5 === 0 ? 401 : 200);
})});

const listen = handler => new Promise(done => {
  const s = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const url = new URL('http://x' + req.url), send = (d, status = 200, type = 'application/json') => { res.writeHead(status, {'Content-Type': type}); res.end(type === 'application/json' ? JSON.stringify(d) : d); };
    handler({req, url, q: Object.fromEntries(url.searchParams), p: url.pathname, body: body && body[0] === '{' ? JSON.parse(body) : {}, send});
  }).listen(0, '127.0.0.1', () => done({port: s.address().port, close: () => { s.closeAllConnections(); s.close(); }}));
});

// People are "sam" (an administrator), "alex" and "kim", with the password "correct". Sam has watched every 3rd movie, Alex every 2nd.
const watched = (user, i) => i % ({sam: 3, alex: 2}[user] || 5) === 0;

function mediaServer(type, count){
  const tokens = new Map(), state = {down: false, disabled: new Set(), admins: new Set(['sam']), serverId: type + '-server', logins: 0, sessions: [], activity: [], commands: []}, prefix = type === 'emby' ? '/emby' : '';
  const id = i => type === 'emby' ? String(700 + i) : i.toString(16).padStart(32, '0');
  return {tokens, state, count, start: () => listen(({req, p, q, body, send}) => {
    if (state.down) return req.socket.destroy();
    if (!p.startsWith(prefix)) return send('not here', 404, 'text/plain');
    p = p.slice(prefix.length);
    const auth = req.headers.authorization || '', device = /DeviceId="([^"]+)"/.exec(auth)?.[1];
    if (p === '/System/Info/Public') return send({Id: state.serverId, ServerName: 'Den', ...(type === 'jellyfin' ? {ProductName: 'Jellyfin Server', Version: '10.11.0'} : {Version: '4.9.1.0'})});
    if (p === '/Users/AuthenticateByName') {
      state.logins++;
      const name = String(body.Username).toLowerCase();
      if (body.Pw !== 'correct' || !['sam', 'alex', 'kim', 'lee'].includes(name) || state.disabled.has(name)) return send({}, 401);
      for (const [t, x] of tokens) if (x.device === device) tokens.delete(t);          // one sign-in per device, as Jellyfin does
      const t = `${type}-token-${Math.random().toString(36).slice(2)}`;
      tokens.set(t, {user: name, device});
      return send({AccessToken: t, ServerId: state.serverId, User: {Id: 'u-' + name, Name: name, Policy: {IsAdministrator: state.admins.has(name)}}});
    }
    const token = type === 'emby' ? req.headers['x-emby-token'] : /Token="([^"]+)"/.exec(auth)?.[1], who = tokens.get(token);
    if (!who) return send({}, 401);
    if (p === '/Sessions/Logout') { tokens.delete(token); return send({}); }
    if (p.startsWith('/Sessions') || p.startsWith('/System/ActivityLog')) {
      if (!state.admins.has(who.user)) return send({}, 403);
      if (p === '/Sessions') return send(state.sessions);
      if (p === '/System/ActivityLog/Entries') return send({Items: state.activity});
      const [, , session, what] = p.split('/');
      if (req.method !== 'POST' || !state.sessions.some(s => s.Id === session)) return send({}, 404);
      state.commands.push({session, what: p.slice(p.indexOf(what)), body});
      if (p.endsWith('/Playing/Stop')) state.sessions = state.sessions.filter(s => s.Id !== session);
      return send('', 204);
    }
    const image = /^\/Items\/(\w+)\/Images/.exec(p);
    if (image && p.includes('/Backdrop/')) return send(backdrop(type === 'emby' ? image[1] - 700 : parseInt(image[1], 16)), 200, 'image/svg+xml');
    if (image) return send(poster(type === 'emby' ? image[1] - 700 : parseInt(image[1], 16)), 200, 'image/svg+xml');
    if (p.endsWith('/Items') && q.ids) return send({Items: [{Id: q.ids, People: q.ids === id(5) ? [] : cast.map(([Name, Role, Type = 'Actor']) => ({Name, Role, Type}))}]});
    if (p.endsWith('/Items')) {
      const start = +q.startIndex, n = Math.min(+q.limit, count - start);
      return send({TotalRecordCount: count, Items: Array.from({length: Math.max(0, n)}, (_, k) => { const i = start + k, m = movie(i); return {
        Id: id(i), Name: m.title, ProductionYear: m.year, RunTimeTicks: m.minutes * 6e8, Genres: [m.genre], Overview: PLOT, CommunityRating: 6 + i % 30 / 10, OfficialRating: 'PG-13',
        ImageTags: i % 11 === 10 ? {} : {Primary: 'x'}, BackdropImageTags: i % 7 === 6 ? [] : ['b'], ProviderIds: {Tmdb: String(1000 + i)}, RemoteTrailers: i % 4 === 0 ? [{Url: `https://www.youtube.com/watch?v=${video('lib', i)}`}] : [], UserData: {Played: watched(who.user, i)}}; })});
    }
    if (p.startsWith('/Users/')) return send({Id: 'u-' + who.user, Policy: {IsAdministrator: state.admins.has(who.user), IsDisabled: state.disabled.has(who.user)}});
    send({}, 404);
  })};
}

function plexServer(count){
  const state = {checks: 0, reachable: true, port: 0, user: {uuid: 'px-alex', title: 'Alex'}, owned: true, hasServer: true, revoked: false};
  return {state, start: async () => {
    const s = await listen(({req, p, q, send}) => {
      const token = req.headers['x-plex-token'];
      if (p === '/tv/pins') { state.checks = 0; return send({id: 42, code: 'abc'}, 201); }
      if (p === '/tv/pins/42') return send({id: 42, authToken: ++state.checks > 1 ? 'plex-account-token' : null});
      if (p === '/tv/user') return send(state.user);
      if (p === '/tv/resources') return send([
        {name: 'TV', clientIdentifier: 'tv', provides: 'client,player', connections: []},
        ...(state.hasServer ? [{name: 'Basement', clientIdentifier: 'plex-server', provides: 'server', owned: state.owned, accessToken: 'plex-server-token', connections: state.reachable ? [{uri: `https://127.0.0.1:${state.port}`, address: '127.0.0.1', port: state.port, local: true}] : []}] : [])]);
      if (token !== 'plex-server-token' || state.revoked) return send({}, 401);
      if (p === '/library/sections') return send({MediaContainer: {Directory: [{key: '1', type: 'movie'}, {key: '2', type: 'show'}]}});
      if (p === '/library/sections/1/genre') return send({MediaContainer: {Directory: GENRES.map((title, i) => ({key: String(i), title}))}});
      if (/^\/library\/metadata\/\d+$/.test(p)) return send({MediaContainer: {Metadata: [{Director: [{tag: 'Lena Morrow'}], Role: [{tag: 'Imogen Vale', role: 'Dr. Ada Quill'}]}]}});
      if (p.endsWith('/art')) return send(backdrop(+p.split('/')[3]), 200, 'image/svg+xml');
      if (p.endsWith('/thumb')) return send(poster(+p.split('/')[3]), 200, 'image/svg+xml');
      if (p === '/library/sections/1/all') {
        const ids = Array.from({length: count}, (_, i) => i).filter(i => q.genre === undefined || i % GENRES.length === +q.genre), start = +q['X-Plex-Container-Start'];
        const page = ids.slice(start, start + +q['X-Plex-Container-Size']);
        return send({MediaContainer: {size: page.length, totalSize: ids.length, Metadata: page.map(i => { const m = movie(i); return {ratingKey: String(i), title: m.title, year: m.year, duration: m.minutes * 60000,
          summary: PLOT, audienceRating: 7.1, contentRating: 'PG', thumb: `/library/metadata/${i}/thumb/1`, art: `/library/metadata/${i}/art/1`, viewCount: watched('alex', i) ? 1 : 0, Genre: [], Guid: [{id: `tmdb://${1000 + i}`}]}; })}});
      }
      send({}, 404);
    });
    state.port = s.port;
    return s;
  }};
}

// The key is "tmdb-key". Even ids can only be rented, so the app must never pick them. Netflix has the odd ids, and Hulu every third one of those.
const tmdbServer = () => ({start: () => listen(({p, q, send}) => {
  if (q.api_key !== 'tmdb-key') return send({}, 401);
  if (p === '/watch/providers/regions') return send({results: [{iso_3166_1: 'US', english_name: 'United States'}, {iso_3166_1: 'GB', english_name: 'United Kingdom'}]});
  if (p === '/watch/providers/movie') return send({results: [[8, 'Netflix'], [9, 'Amazon Prime Video'], [15, 'Hulu'], [337, 'Disney Plus'], [386, 'Peacock Premium'], [531, 'Paramount Plus']].map(([provider_id, provider_name], i) => ({provider_id, provider_name, display_priorities: {US: i, GB: i}}))});
  if (p === '/discover/movie') {
    const hulu = q.with_watch_providers === '15', start = (q.page - 1) * 20;
    const all = Array.from({length: hulu ? 60 : 900}, (_, k) => 5001 + k * (hulu ? 6 : 1)).filter(i => !q.with_original_language || language(i) === q.with_original_language);
    return send({total_results: all.length, results: all.slice(start, start + 20).map(i => { const m = movie(i); return {id: i, original_language: language(i), title: m.title, release_date: `${m.year}-03-04`, overview: PLOT, vote_average: 6.8, poster_path: null}; })});
  }
  if (p === '/search/movie') {                 // the library's movies have ids from 1000, and the rest are only online
    const words = q.query.toLowerCase().split(' '), ids = [...Array.from({length: 620}, (_, i) => [i, 1000 + i]), ...Array.from({length: 900}, (_, i) => [5001 + i, 5001 + i])];
    const hits = ids.filter(([i]) => words.every(w => title(i).toLowerCase().includes(w)) && (!q.year || movie(i).year === +q.year));
    return send({total_results: hits.length, results: hits.slice(0, 20).map(([i, id]) => ({id, title: title(i), release_date: `${movie(i).year}-03-04`, overview: PLOT, poster_path: null}))});
  }
  const i = +p.split('/')[2], m = movie(i);
  if (p.endsWith('/videos')) return send({results: i % 3 ? [{site: 'YouTube', type: 'Clip', key: 'a-clip-only'}] : [{site: 'Vimeo', type: 'Trailer', key: '123'}, {site: 'YouTube', type: 'Trailer', official: false, key: 'fan-trailer'}, {site: 'YouTube', type: 'Trailer', official: true, key: video('tmd', i)}]});
  if (i === 1007) return send({}, 404);
  send({id: i, original_language: language(i), ...(q.append_to_response?.includes('credits') && {credits}), title: m.title, release_date: `${m.year}-03-04`, overview: PLOT, poster_path: null, runtime: m.minutes, genres: [{name: m.genre}], release_dates: {results: []}, 'watch/providers': {results: {US: {link: `https://www.themoviedb.org/movie/${i}/watch?locale=US`, [i % 2 ? 'flatrate' : 'rent']: [{provider_id: 8, provider_name: 'Netflix'}, ...(i % 6 === 3 ? [{provider_id: 15, provider_name: 'Hulu'}] : [])]}}}});
})});

// Stands in for Seerr, with the API key "seerr-key". sam is known by Jellyfin id, alex only by name, and kim isn't there.
// 5003 is already available, 5004 has been asked for, and 5005 is blocked. sam's requests wait for approval, alex's don't.
function seerrServer(){
  const users = [{id: 1, displayName: 'Admin', username: 'admin'}, {id: 7, jellyfinUserId: 'u-sam', jellyfinUsername: 'sam'}, {id: 9, jellyfinUserId: 'someone-else', jellyfinUsername: 'Alex'}];
  const requests = [], ratings = [], media = new Map([[5003, {status: 5, requests: []}], [5004, {status: 2, requests: [{status: 1}]}]]);
  return {requests, ratings, start: () => listen(({req, p, q, body, send}) => {
    if (p === '/api/v1/status') return send({version: '3.0.0', commitTag: 'local'});
    if (req.headers['x-api-key'] !== 'seerr-key') return send({message: 'Unauthorized'}, 401);
    const as = +req.headers['x-api-user'] || 1;
    if (p === '/api/v1/settings/main') return send({apiKey: 'seerr-key', applicationTitle: 'Seerr'});
    if (p === '/api/v1/user') return send({pageInfo: {results: users.length}, results: users});
    if (p === '/api/v1/search') {
      const words = q.query.toLowerCase().split(' '), hits = Array.from({length: 900}, (_, i) => 5001 + i).filter(i => words.every(w => title(i).toLowerCase().includes(w)));
      return send({results: hits.slice(0, 20).map(i => ({id: i, mediaType: 'movie', title: title(i), releaseDate: `${movie(i).year}-03-04`, overview: PLOT, posterPath: null}))});
    }
    // in every four, one has no ratings and one has only IMDb's. 5006 can't be looked up
    const rated = +/^\/api\/v1\/movie\/(\d+)\/ratingscombined$/.exec(p)?.[1];
    if (rated) {
      ratings.push(rated);
      if (rated === 5006) return send({message: 'Unable to retrieve movie ratings.'}, 500);
      if (rated % 4 === 0) return send({message: 'No ratings found.'}, 404);
      const about = {title: title(rated), url: 'https://example.com'}, imdb = {...about, criticsScore: 5 + rated % 45 / 10, criticsScoreCount: 1200};
      return send(rated % 4 === 1 ? {imdb} : {rt: {...about, year: movie(rated).year, criticsRating: 'Fresh', criticsScore: rated % 101}, imdb});
    }
    const one = /^\/api\/v1\/movie\/(\d+)$/.exec(p);
    if (one) {
      const i = +one[1], m = movie(i);
      return send({id: i, title: m.title, releaseDate: `${m.year}-03-04`, runtime: m.minutes, overview: PLOT, posterPath: null, credits, relatedVideos: [{site: 'YouTube', type: 'Trailer', key: video('sre', i)}], mediaInfo: media.get(i)});
    }
    if (p === '/api/v1/request' && req.method === 'POST') {
      if (body.mediaId === 5005) return send({message: 'This media is blocklisted.'}, 403);
      if (media.get(body.mediaId)?.requests.length) return send({message: 'Request for this media already exists.'}, 409);
      const r = {status: as === 9 ? 2 : 1};
      requests.push({by: as, tmdb: body.mediaId, type: body.mediaType});
      media.set(body.mediaId, {status: 2, requests: [r]});
      return send({id: requests.length, ...r}, 201);
    }
    send({message: 'Not found'}, 404);
  })};
}

// Stands in for Apple's and Google's notification services, and for the phone that reads the message. It checks the signature and decrypts like they do.
function pushService(){
  const got = [], phones = new Map(), hmac = (key, ...parts) => crypto.createHmac('sha256', key).update(Buffer.concat(parts.map(x => Buffer.from(x, 'latin1')))).digest();
  let url;
  return {got, phones, phone(name){
    const k = crypto.createECDH('prime256v1'), auth = crypto.randomBytes(16), endpoint = `${url}${name}`;
    k.generateKeys(); phones.set('/' + name, {k, auth, status: 201});
    return {endpoint, keys: {p256dh: k.getPublicKey('base64url'), auth: auth.toString('base64url')}};
  }, start: () => new Promise(done => {
    const s = http.createServer(async (req, res) => {
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks), phone = phones.get(req.url), [, jwt, key] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(req.headers.authorization) || [];
      const [head, claims, signature] = (jwt || '..').split('.'), pub = Buffer.from(key || '', 'base64url'), b64 = x => x.toString('base64url');
      const signed = crypto.verify('sha256', Buffer.from(`${head}.${claims}`), {key: crypto.createPublicKey({format: 'jwk', key: {kty: 'EC', crv: 'P-256', x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33))}}), dsaEncoding: 'ieee-p1363'}, Buffer.from(signature, 'base64url'));
      const c = JSON.parse(Buffer.from(claims, 'base64url')), now = Date.now() / 1000;
      if (!signed || c.aud + '/' !== url || !(c.exp > now && c.exp < now + 86400) || !/^(https|mailto):/.test(c.sub) || req.headers['content-encoding'] !== 'aes128gcm' || !(req.headers.ttl > 0)) { res.writeHead(403); return res.end(); }
      if (!phone || phone.status !== 201) { res.writeHead(phone?.status || 410); return res.end(); }
      const salt = body.subarray(0, 16), theirs = body.subarray(21, 86), data = body.subarray(86, -16), mine = phone.k.getPublicKey();
      const prk = hmac(salt, hmac(hmac(phone.auth, phone.k.computeSecret(theirs)), 'WebPush: info\0', mine, theirs, '\x01'));
      const d = crypto.createDecipheriv('aes-128-gcm', hmac(prk, 'Content-Encoding: aes128gcm\0\x01').subarray(0, 16), hmac(prk, 'Content-Encoding: nonce\0\x01').subarray(0, 12));
      d.setAuthTag(body.subarray(-16));
      got.push({to: req.url.slice(1), ...JSON.parse(Buffer.concat([d.update(data), d.final()]).subarray(0, -1))});
      res.writeHead(201); res.end();
    }).listen(0, '127.0.0.1', () => { url = `http://127.0.0.1:${s.address().port}/`; done({port: s.address().port, close: () => { s.closeAllConnections(); s.close(); }}); });
  })};
}

// Three people watching: one conversion, one that plays as it is, and one with only the sound converted. Also someone who's signed in and not watching.
function viewers(){
  const id = i => i.toString(16).padStart(32, '0'), stream = (Type, Index, more) => ({Type, Index, ...more}), min = n => n * 6e8;
  const film = (i, video, audio, more) => ({Id: id(i), Name: title(i), Type: 'Movie', ProductionYear: movie(i).year, RunTimeTicks: min(movie(i).minutes), ImageTags: {Primary: 'x'}, BackdropImageTags: ['b'], MediaStreams: [video, audio], ...more});
  const can = {SupportsMediaControl: true, SupportedCommands: ['DisplayMessage'], UserId: 'u', AccessToken: 'secret-of-this-device'};
  return [
    {Id: 's-idle', UserName: 'kim', DeviceName: 'Kim’s laptop', Client: 'Jellyfin Web', ...can},
    {Id: 's-direct', UserName: 'alex', DeviceName: 'iPad', Client: 'Swiftfin', RemoteEndPoint: '192.168.1.44', ...can, PlayState: {PositionTicks: min(70), IsPaused: true, PlayMethod: 'DirectPlay', AudioStreamIndex: 1},
      NowPlayingItem: film(7, stream('Video', 0, {Codec: 'h264', Width: 1920, Height: 1080, RealFrameRate: 23.976, BitRate: 12e6}), stream('Audio', 1, {Codec: 'aac', Channels: 2}))},
    {Id: 's-sound', UserName: 'kim', DeviceName: 'Chrome', Client: 'Jellyfin Web', RemoteEndPoint: '192.168.1.45', ...can, SupportedCommands: [], PlayState: {PositionTicks: min(9), PlayMethod: 'Transcode', AudioStreamIndex: 1},
      NowPlayingItem: film(4, stream('Video', 0, {Codec: 'h264', Width: 1280, Height: 720, RealFrameRate: 25}), stream('Audio', 1, {Codec: 'eac3', Channels: 6}), {Type: 'Episode', Name: 'The Long Way Round', SeriesName: 'Orbit Nine', SeriesId: id(4), SeriesPrimaryImageTag: 'x', ParentIndexNumber: 1, IndexNumber: 4}),
      TranscodingInfo: {IsVideoDirect: true, IsAudioDirect: false, AudioCodec: 'aac', AudioChannels: 2, Bitrate: 6e6, TranscodeReasons: ['AudioCodecNotSupported']}},
    {Id: 's-video', UserName: 'sam', DeviceName: 'Living room Roku', Client: 'Roku', RemoteEndPoint: '203.0.113.7', ...can, PlayState: {PositionTicks: min(47), PlayMethod: 'Transcode', AudioStreamIndex: 1},
      NowPlayingItem: film(12, stream('Video', 0, {Codec: 'hevc', Width: 3840, Height: 1600, RealFrameRate: 23.976}), stream('Audio', 1, {Codec: 'ac3', Channels: 6})),
      TranscodingInfo: {IsVideoDirect: false, IsAudioDirect: true, VideoCodec: 'h264', AudioCodec: 'ac3', AudioChannels: 6, Width: 1920, Height: 800, Framerate: 72, Bitrate: 8e6, HardwareAccelerationType: 'qsv', TranscodeReasons: ['ContainerNotSupported', 'VideoCodecNotSupported']}},
  ];
}
const finished = () => [{Type: 'SessionStarted', Name: 'alex is online', Date: new Date(Date.now() - 6e5).toISOString()}, {Type: 'VideoPlaybackStopped', Name: 'alex has finished playing Salt Road on iPad', Date: new Date(Date.now() - 72e5).toISOString()}];

module.exports = {viewers, finished, pushService, mediaServer, plexServer, tmdbServer, seerrServer, youtube, video, watched, title};
