// Group polls (beta), against the app with minutes 40 ms long.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {world} = require('./app.js');
const {title} = require('./mocks.js');

const MINUTE = 40, wait = ms => new Promise(r => setTimeout(r, ms));
const check = (name, fn) => test(name, async () => { const w = await world({env: {POLL_MINUTE_MS: String(MINUTE)}}); try { await fn(w); } finally { await w.close(); } });
async function group(w){
  await w.setUp(); const sam = w.call, alex = await w.as('alex'), kim = await w.as('kim');
  for (const call of [sam, alex, kim]) await call('/me', {share: true});
  const id = {}; for (const [n, call] of Object.entries({sam, alex, kim})) id[n] = (await call('/status')).me.id;
  const poll = async call => (await call('/votes')).polls[0];
  const find = async n => (await sam('/search?q=' + encodeURIComponent(title(n)))).movies[0];
  const start = async (more = {}) => { const m = await find(3); const r = await sam('/polls/start', {to: [id.alex, id.kim], movie: m.id, minutes: 15, filters: {}, ...more}); assert.equal(r.status, 200, r.error); return {m, p: r.polls[0]}; };
  const say = async (call, answer, picks) => { const p = await poll(call); const r = await call('/polls/answer', {id: p.id, answer, picks}); assert.equal(r.status, 200, r.error); return r.polls[0]; };
  return {sam, alex, kim, id, poll, find, start, say};
}

check('polls: most saying in settles it, and everyone is told', async w => {
  const {sam, alex, kim, id, poll, start, say} = await group(w);
  for (const [call, who] of [[sam, 'sam'], [alex, 'alex'], [kim, 'kim']]) await call('/notify/on', {device: w.push.phone(who)});
  const {m, p} = await start();
  assert.deepEqual([p.state, p.phase, p.mine, p.need, p.ins, p.people.map(x => x.answer)], ['open', 'voting', true, 2, 1, ['in', 'waiting', 'waiting']]);
  const them = await poll(alex); assert.deepEqual([them.mine, them.answer, them.movie.id, them.by.name], [false, 'waiting', m.id, 'sam']);
  assert.equal((await say(alex, 'in')).state, 'agreed', 'sam and alex are most of three');
  assert.deepEqual((await poll(kim)).movie.id, m.id);
  for (let i = 0; i < 40 && w.push.got.filter(x => x.title === `Tonight: ${m.title}`).length < 3; i++) await wait(50);
  assert.deepEqual(w.push.got.filter(x => x.title === `Tonight: ${m.title}`).map(x => x.to).sort(), ['alex', 'kim', 'sam']);
  assert.equal(w.push.got.filter(x => x.title === `sam wants to watch ${m.title}`).length, 2);
  assert.equal((await kim('/polls/end', {id: p.id})).polls.length, 0, 'cleared for everyone');
  assert.deepEqual((await sam('/votes')).polls, []);
  assert.equal((await alex('/votes')).votes.length, 0, 'the two-person votes are separate');
});

check('polls: a majority no brings a random movie, but ends one that was searched for', async w => {
  const {sam, alex, kim, start, say, poll} = await group(w);
  const {m} = await start();
  await say(alex, 'no'); const next = await say(kim, 'no');
  assert.deepEqual([next.state, next.phase, next.ins, next.history.map(h => h.titles[0])], ['open', 'voting', 0, [m.title]]);
  assert.notEqual(next.movie.id, m.id); assert.equal(next.sentBy.name, 'Someone', 'nobody chose it');
  await start({specific: true}); await say(alex, 'no'); const done = await say(kim, 'no');
  assert.deepEqual([done.state, done.reason], ['ended', 'passed']);
  assert.equal((await sam('/polls/end', {id: done.id})).polls.length, 0); assert.equal((await poll(alex)).state, 'ended', 'each puts it away');
});

check('polls: out tonight, the time limit, and going with what we have', async w => {
  const {sam, alex, kim, id, start, say, poll} = await group(w);
  await start(); let p = await say(kim, 'out');
  assert.deepEqual([p.need, p.people.find(x => x.id === id.kim).answer], [2, 'out']);
  assert.equal((await sam('/polls/answer', {id: p.id, answer: 'out'})).status, 400, 'the starter cancels instead');
  await wait(15 * MINUTE + 300); assert.equal((await poll(alex)).state, 'agreed', 'alex didn’t answer, so counts as in');
  await start({minutes: 60}); p = await say(alex, 'no');
  assert.equal(p.state, 'open');
  assert.equal((await alex('/polls/now', {id: p.id})).status, 409, 'only the starter');
  assert.equal((await sam('/polls/now', {id: p.id})).polls[0].state, 'agreed', 'kim hadn’t answered, so 2 in to 1');
  await start(); p = (await sam('/polls/cancel', {id: (await poll(sam)).id})).polls[0];
  assert.deepEqual([p.state, p.reason], ['ended', 'cancelled']);
});

check('polls: options, with ticks and ties', async w => {
  const {sam, alex, kim, id, find, say, poll} = await group(w);
  const [a, b, c] = await Promise.all([3, 7, 12].map(find));
  const send = () => sam('/polls/start', {to: [id.alex, id.kim], movies: [a.id, b.id, c.id], minutes: 30, filters: {}});
  let p = (await send()).polls[0];
  assert.deepEqual([p.options.length, p.movie, p.ins], [3, null, 0]);
  await say(sam, null, [b.id]); await say(alex, null, [a.id, b.id]);
  assert.equal((await alex('/polls/answer', {id: p.id, picks: ['nope']})).status, 409);
  p = await say(kim, null, [a.id]);
  assert.deepEqual([p.state, p.movie.id], ['agreed', b.id], 'two ticks each for a and b; sam’s pick breaks the tie');
  p = (await send()).polls[0]; for (const call of [sam, alex, kim]) await say(call, null, []);
  p = await poll(sam); assert.deepEqual([p.state, p.options, !!p.movie], ['open', null, true], 'nobody ticked any, so a random one');
});

check('polls: an even split goes round the group, and back to the first chooser', async w => {
  await w.setUp(); const sam = w.call, others = {};
  for (const n of ['alex', 'kim', 'lee']) others[n] = await w.as(n);
  for (const call of [sam, ...Object.values(others)]) await call('/me', {share: true});
  const id = {sam: (await sam('/status')).me.id}; for (const [n, call] of Object.entries(others)) id[n] = (await call('/status')).me.id;
  const caller = {}; for (const n of Object.keys(others)) caller[id[n]] = others[n]; caller[id.sam] = sam;
  const m = (await sam('/search?q=' + encodeURIComponent(title(3)))).movies[0];
  let p = (await sam('/polls/start', {to: [id.alex, id.kim, id.lee], movie: m.id, minutes: 15, filters: {}})).polls[0];
  if (!p) assert.fail('no poll');
  await others.alex('/polls/answer', {id: p.id, answer: 'in'});
  await others.kim('/polls/answer', {id: p.id, answer: 'no'});
  p = (await others.lee('/polls/answer', {id: p.id, answer: 'no'})).polls[0];
  assert.deepEqual([p.state, p.phase, p.order[0].name, p.order.length], ['open', 'choosing', 'sam', 4], '2 in, 2 no');
  const first = p.chooser.id;
  assert.notEqual(first, id.sam);
  assert.equal((await sam('/polls/surprise', {id: p.id})).status, 409, 'not sam’s turn');
  // the first chooser lets it time out, so it passes on
  await new Promise(r => setTimeout(r, 15 * MINUTE + 300));
  p = (await sam('/votes')).polls[0]; const second = p.chooser.id;
  assert.deepEqual([p.phase, second !== first, second !== id.sam], ['choosing', true, true]);
  // the second sends a movie, it ties again, and so on to the third
  const voteAll = async (yes) => { for (const [who, call] of Object.entries(caller)) { const now = (await call('/votes')).polls[0]; if (now.answer === 'waiting' && now.phase === 'voting') await call('/polls/answer', {id: p.id, answer: yes.includes(who) ? 'in' : 'no'}); } };
  const m2 = (await sam('/search?q=' + encodeURIComponent(title(7)))).movies[0];
  p = (await caller[second]('/polls/next', {id: p.id, movie: m2.id})).polls[0];
  assert.deepEqual([p.phase, p.sentBy.id, p.ins], ['voting', second, 1]);
  await voteAll([second, id.sam]);
  p = (await sam('/votes')).polls[0]; const third = p.chooser.id;
  assert.ok(![first, second, id.sam].includes(third), 'nobody twice');
  p = (await caller[third]('/polls/surprise', {id: p.id})).polls[0]; assert.equal(p.sentBy.id, third);
  await voteAll([third, id.sam]);
  p = (await sam('/votes')).polls[0];
  assert.deepEqual([p.phase, p.chooser.id], ['cycle', first], 'everyone has had a turn, so back to the first');
  assert.equal((await caller[first]('/polls/decide', {id: p.id, choice: 'again'})).polls[0].phase, 'choosing');
  p = (await caller[first]('/polls/decide', {id: p.id, choice: 'pass'})).polls[0];
  assert.deepEqual([p.phase, p.chooser.id], ['choosing', second]);
  await caller[second]('/polls/decide', {id: p.id, choice: 'pass'});
  p = (await caller[third]('/polls/decide', {id: p.id, choice: 'pass'})).polls[0];
  assert.equal(p.phase, 'cycle');
  p = (await caller[first]('/polls/decide', {id: p.id, choice: 'end'})).polls[0];
  assert.deepEqual([p.state, p.reason], ['ended', 'no-movie']);
});

check('polls: keys see them only when they ask', async w => {
  const {sam, id, start} = await group(w);
  const {key} = await sam('/keys/new', {name: 'HA', household: true}), ha = route => w.call(route, null, {'X-Session': '', Authorization: 'Bearer ' + key});
  await start();
  assert.equal((await ha('/votes')).polls, undefined);
  assert.equal((await ha('/votes?polls=1')).polls[0].people.length, 3);
  assert.equal((await ha(`/votes?polls=1&as=${id.alex}`)).polls[0].answer, 'waiting');
  assert.equal((await sam('/polls/start', {to: [id.alex], movie: 'x', minutes: 15})).status, 400, 'two people is a vote');
  assert.equal((await sam('/polls/start', {to: [id.alex, id.kim], movie: 'x', minutes: 20})).status, 400);
});
