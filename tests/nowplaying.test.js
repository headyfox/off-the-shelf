const {test} = require('node:test');
const assert = require('node:assert/strict');
const {world} = require('./app.js');
const {viewers, finished, title} = require('./mocks.js');
const {playback} = require('../nowplaying.js');

const check = (name, fn) => test(name, async () => { const w = await world(); try { await fn(w); } finally { await w.close(); } });
const start = async w => { await w.setUp(); w.jellyfin.state.sessions = viewers(); w.jellyfin.state.activity = finished(); };

check('now playing: what each person is watching, hardest work first', async w => {
  await start(w);
  assert.equal((await w.call('/status')).nowPlaying, true);
  const {playing, recent} = await w.call('/now'), [video, sound, direct] = playing;
  assert.deepEqual(playing.map(s => [s.who, s.how]), [['sam', 'video'], ['kim', 'sound'], ['alex', 'direct']]);
  assert.deepEqual([video.title, video.note, video.device], [title(12), String(1958 + (12 * 37) % 67), 'Living room Roku']);
  assert.deepEqual([video.why, video.video, video.sound, video.speed, video.by, video.mbps, video.away], ['this device can’t play HEVC video', '4K HEVC to 1080p H.264', 'Dolby Digital 5.1', 3, 'Intel graphics', 8, true]);
  assert.deepEqual([sound.title, sound.note, sound.why, sound.sound, sound.canMessage, sound.away], ['Orbit Nine', 'Season 1, episode 4: The Long Way Round', 'this device can’t play Dolby Digital Plus sound', 'Dolby Digital Plus 5.1 to AAC stereo', false, false]);
  assert.deepEqual([direct.paused, direct.video, direct.sound, direct.at], [true, '1080p H.264', 'AAC stereo', 4200]);
  assert.deepEqual(recent.map(x => x.text), ['alex has finished playing Salt Road on iPad']);
  const text = JSON.stringify(playing);
  for (const secret of ['secret-of-this-device', '203.0.113.7', '192.168.1.44']) assert.ok(!text.includes(secret), secret);
});

check('now playing: only for Jellyfin administrators, and never with a key', async w => {
  await start(w);
  const alex = await w.as('alex');
  assert.equal((await alex('/status')).nowPlaying, undefined);
  for (const [route, body] of [['/now'], ['/now/stop', {id: 's-video'}], ['/now/message', {id: 's-video', text: 'hi'}]]) {
    assert.equal((await alex(route, body)).status, 403, route);
    assert.equal((await w.call(route, body, {'X-Session': ''})).status, 401, route);
  }
  const {key} = await w.call('/keys/new', {name: 'Home Assistant', household: true});
  for (const [route, body] of [['/now'], ['/now/stop', {id: 's-video'}], ['/now/message', {id: 's-video', text: 'hi'}]]) assert.equal((await w.call(route, body, {'X-Session': '', Authorization: `Bearer ${key}`})).status, 403, route);
  // whoever set the app up can still change its settings, but Jellyfin's say decides this
  w.jellyfin.state.admins.delete('sam'); await w.down(); await w.up();
  assert.equal((await w.call('/now')).status, 403);
  assert.equal((await w.call('/settings/new-people', {allow: true})).status, 200);
  assert.deepEqual(w.jellyfin.state.commands, []);
});

check('now playing: stopping something, and sending a message', async w => {
  await start(w);
  assert.match((await w.call('/now/message', {id: 's-video', text: '  '})).error, /Write something/);
  assert.equal((await w.call('/now/message', {id: 's-video', text: ' Dinner\n is ready '})).status, 200);
  assert.deepEqual(w.jellyfin.state.commands.pop(), {session: 's-video', what: 'Message', body: {Header: 'From sam', Text: 'Dinner is ready', TimeoutMs: 10000}});
  for (const id of ['s-idle', 'nope', '../Users', undefined]) assert.equal((await w.call('/now/stop', {id})).status, 404, String(id));
  assert.equal((await w.call('/now/stop', {id: 's-video'})).status, 200);
  assert.equal(w.jellyfin.state.commands.pop().what, 'Playing/Stop');
  assert.deepEqual((await w.call('/now')).playing.map(s => s.id), ['s-sound', 's-direct']);
  assert.match(w.log, /sam stopped what sam was watching/);
});

test('now playing: puts Jellyfin’s reasons in plain words', () => {
  const base = viewers().find(s => s.Id === 's-video'), how = (info, state) => playback({...base, PlayState: {...base.PlayState, ...state}, TranscodingInfo: {...base.TranscodingInfo, ...info}});
  assert.match(how({TranscodeReasons: ['SubtitleCodecNotSupported']}).why, /subtitles, so they’re being added/);
  assert.match(how({TranscodeReasons: ['ContainerBitrateExceedsLimit']}).why, /over the quality limit/);
  assert.match(how({TranscodeReasons: 'ContainerNotSupported, AudioCodecNotSupported'}).why, /Dolby Digital sound/);
  assert.equal(how({TranscodeReasons: ['SomethingNew']}).why, '');
  assert.equal(how({TranscodeReasons: null, HardwareAccelerationType: null, Framerate: null}).by, 'Processor');
  assert.equal(how({Framerate: 12}).speed, .5);
  assert.equal(how({IsVideoDirect: true}).how, 'repackaged');
  assert.equal(how({}, {PlayMethod: 'DirectStream'}).how, 'direct');
  assert.equal(playback({NowPlayingItem: {Name: 'A song'}}).how, 'direct');
});
