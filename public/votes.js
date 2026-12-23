// Voting: sending movies to someone, and answering the ones they send. The picker itself is in index.js.
let vote = null, votes = [], aside = [], answering = false, asked = 0, notice = '', looking = null;      // vote: the one filling the screen, if any. notice: something to know, until it's cleared
// aside: movies you've put aside to send as options. looking: the option on screen, when you've opened one of several
const others = () => app.profiles.filter(p => p.id !== app.me.id);
const voteKey = v => `${v.id} ${v.state} ${v.movie?.id}`;
const several = v => v.state === 'yours' && v.options?.length > 1;
const titles = list => and(list.map(m => m.title));

/* ---------- sending ---------- */
function offerToSend(){
  const list = others(), sent = pollSent(current) || votes.some(v => v.state === 'theirs' && v.movie?.id === current?.id);
  $('send').hidden = !list.length || !current || (current.services?.length === 0 && !app.hasSeerr);      // nowhere to watch it, and no way to ask for it
  $('send').disabled = sent;
  $('send').textContent = sent ? 'Sent' : myTurn() ? 'Send to the group' : list.length === 1 ? `Send to ${list[0].name}` : 'Send to…';
  const added = aside.some(m => m.id === current?.id);
  $('add').hidden = $('send').hidden || sent || (three && trio?.includes(current)) || (!added && aside.length >= 3);
  $('add').disabled = added;
  $('add').textContent = added ? 'Added as an option' : 'Add as an option';
}
// what: {movie} or {movies}, and specific. With two or more others, ticking several makes it a group poll.
function chooseWho(what, text = 'Who should vote on it?'){
  const list = others(), turn = myTurn(), one = p => change('/votes/send', {to: p.id, ...what, filters: chosen()});
  if (turn) return change('/polls/next', {id: turn.id, ...what});
  if (list.length === 1) return one(list[0]);
  $('sendTitle').textContent = list.length > 1 ? 'Who’s watching tonight?' : text;
  $('sendNames').hidden = true; $('pollForm').hidden = false;
  const legend = $('pollPeople').querySelector('legend');
  $('pollPeople').replaceChildren(legend, ...list.map(p => {
    const label = document.createElement('label'), box = document.createElement('input');
    label.className = 'person'; box.type = 'checkbox'; box.value = p.id; box.checked = true; box.onchange = countPoll;
    label.append(box, ' ' + p.name);
    return label;
  }));
  legend.hidden = true;
  const ticked = () => [...$('pollPeople').querySelectorAll('input:checked')].map(x => list.find(p => p.id === x.value));
  function countPoll(){
    const t = ticked();
    $('pollSend').disabled = !t.length;
    $('pollSend').textContent = !t.length ? 'Choose someone' : t.length === 1 ? `Send to ${t[0].name}` : `Send to ${t.length} people`;
    $('pollForm').querySelector('.minutes').hidden = t.length < 2;
  }
  countPoll();
  $('pollForm').onsubmit = e => {
    e.preventDefault();
    const t = ticked(); $('sendTo').close();
    if (t.length === 1) return one(t[0]);
    change('/polls/start', {to: t.map(p => p.id), ...what, minutes: +$('pollForm').elements.minutes.value, filters: chosen()});
  };
  $('sendTo').showModal();
}
$('sendCancel').onclick = () => $('sendTo').close();
// a no to a movie you looked for doesn't bring up another one
const sendOne = m => chooseWho({movie: m.id, specific: !!m.searched});
$('send').onclick = async () => { $('send').disabled = true; await sendOne(current); offerToSend(); };
$('add').onclick = async () => { $('add').disabled = true; await change('/votes/add', {movie: current.id}); offerToSend(); };
const sendOptions = () => chooseWho({movies: aside.map(m => m.id), specific: true}, 'Who should choose?');

/* ---------- keeping up to date ---------- */
// Any change answers with the latest votes. Answers to older questions are ignored.
async function change(path, body){
  answering = true;
  const n = ++asked;
  try {
    const d = await api(path, body);
    if (n === asked) take(d);
    return true;
  } catch (err) {
    if (err.over) { answering = false; await check(); if (!notice) notice = err.message; drawVotes(); }
    else say(err.message, 'error');
    return false;
  } finally { answering = false; }
}
async function check(){
  if (answering) return;
  const n = ++asked;
  try { const d = await api('/votes'); if (n === asked) take(d); } catch {}        // tries again soon
}
// The first look. True if there's something to answer right away.
async function startVotes(){
  if (!others().length) { take({votes: []}); return false; }
  clearInterval(startVotes.timer);
  device.keepOn(app).catch(() => {});
  startVotes.timer = setInterval(() => { if (!document.hidden) check(); }, 20000);
  await check();
  const next = votes.find(v => ['yours', 'agreed'].includes(v.state) && store.get('later') !== voteKey(v));
  if (next) openVote(next);
  else if (openWaitingPoll()) return true;
  return !!next;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && app?.signedIn && others().length) check(); });

function take(d){
  votes = d.votes; aside = d.aside || [];
  if ('polls' in d) takePolls(d.polls);
  if (vote) {
    const now = votes.find(v => v.id === vote.id);
    if (!now) { notice = passing ? `You passed on ${titles(vote.options)}. ${vote.with.name} will be told.` : `The vote with ${vote.with.name} has ended.`; closeVote(); }
    else if (!['yours', 'agreed'].includes(now.state)) closeVote();
    else if (voteKey(now) !== voteKey(vote)) openVote(now);
  }
  drawVotes();
  tellCleared();
  if (current) offerToSend();
  drawSends();
}

// Someone cleared tonight's movie, or passed on your ideas. Waits its turn if another window is open, such as a trailer.
function tellCleared(){
  const v = votes.find(x => ['cleared', 'passed'].includes(x.state));
  if (!v) { $('cleared').close(); return; }
  if (document.querySelector('dialog[open]')) return;
  const passed = v.state === 'passed', n = v.options?.length;
  $('clearedTitle').textContent = !passed ? `${v.by} cleared tonight’s movie` : `${v.by} passed on ${n > 1 ? (n === 2 ? 'both' : 'all three') : v.options[0].title}`;
  $('clearedText').textContent = !passed ? `You and ${v.with.name} had both said yes to ${v.movie.title}.` : n > 1 ? `You suggested ${titles(v.options)}.` : 'Search for another one, or let Off the Shelf pick.';
  $('cleared').onclose = () => { if (votes.some(x => x.id === v.id)) change('/votes/end', {id: v.id}); };
  $('cleared').showModal();
}
$('clearedOk').onclick = () => $('cleared').close();

/* ---------- the notes at the top ---------- */
function button(text, run, className = ''){
  const b = Object.assign(document.createElement('button'), {type: 'button', textContent: text, className});
  b.onclick = run;
  return b;
}
function drawVotes(){
  const end = (v, text) => button(text, () => change('/votes/end', {id: v.id}));
  const row = (text, ...buttons) => { const d = document.createElement('div'), p = document.createElement('p'); p.textContent = text; d.className = 'vote'; d.append(p, ...buttons); return d; };
  const rows = votes.filter(v => v.id !== vote?.id && !['cleared', 'passed'].includes(v.state)).map(v => {
    const name = v.with.name, title = v.movie?.title;
    return row(...{
      yours: () => [several(v) ? `${name} has ${v.options.length} ideas for tonight` : v.wanted ? `${name} wants to watch ${title}` : `It’s your turn to choose for you and ${name}`, button(several(v) ? 'Choose' : 'Vote', () => openVote(v), 'act'), end(v, 'End vote')],
      theirs: () => [v.options?.length > 1 ? `Waiting for ${name} to choose from ${titles(v.options)}` : title ? `Waiting for ${name} to vote on ${title}` : `${name} said no, and is choosing another movie`, end(v, 'End vote')],
      agreed: () => [`Tonight: ${title}. You and ${name} both said yes`, button('See it', () => openVote(v), 'act'), end(v, 'Clear')],
      none: () => [`Nothing else matches for you and ${name}. Loosen a filter and send another movie`, end(v, 'Clear')],
    }[v.state]());
  });
  if (aside.length && others().length) {
    const r = row('Your options for tonight'), chips = aside.map(m => { const b = button(`${m.title} ✕`, () => change('/votes/remove', {movie: m.id}), 'chip'); b.setAttribute('aria-label', `Remove ${m.title}`); return b; });
    r.classList.add('aside');
    r.append(...chips, button(myTurn() ? 'Send to the group' : others().length === 1 ? `Send ${aside.length === 1 ? 'it' : aside.length === 2 ? 'both' : 'all three'} to ${others()[0].name}` : 'Send to…', sendOptions, 'act'));
    rows.push(r);
  }
  // asked once on each device
  const state = others().length && !store.get('noNotify') && device.state(), no = button('No thanks', () => { store.set('noNotify', true); drawVotes(); });
  if (state === 'off') rows.push(row('Get a notification when it’s your turn to vote?', button('Turn on', turnOnHere, 'act'), no));
  if (state === 'install') rows.push(row('Want notifications on this device? Add Off the Shelf to your Home Screen first', button('Show me how', () => { location.href = 'settings#device'; }, 'act'), no));
  rows.unshift(...pollRows(row));
  if (notice) rows.unshift(row(notice, button('OK', () => { notice = ''; drawVotes(); })));
  $('votes').replaceChildren(...rows);
  const todo = votes.filter(v => v.state === 'yours' || v.state === 'agreed').length + pollsToDo();
  if (todo) navigator.setAppBadge?.(todo).catch(() => {}); else navigator.clearAppBadge?.().catch(() => {});
  document.title = (todo ? `(${todo}) ` : '') + 'Off the Shelf';
}

async function turnOnHere(){
  try { if (!await device.turnOn(app.notifyKey)) store.set('noNotify', true); } catch (err) { notice = err.message; }
  drawVotes();
}
// A tap on a notification goes straight to the vote, even one put off until later.
device.start(async message => {
  if (!app?.signedIn) return;
  await check();
  const next = message === 'open' && !vote && !poll && votes.find(v => v.state === 'yours' || v.state === 'agreed');
  if (next) openVote(next); else if (message === 'open' && !vote && !poll) openWaitingPoll(true);
});

/* ---------- voting, full screen ---------- */
async function openVote(v){
  const id = ++run, yours = v.state === 'yours';
  waiting?.abort();
  vote = v; looking = null; setOpened(false);
  document.body.classList.add('voting');
  $('retry').hidden = true; $('result').classList.add('changing');
  say('');
  drawVotes();
  if (several(v)) return showOptions(v);
  showOptions(null);
  enable(false);
  if (!await present(v.movie, id)) return;
  showVote(!yours ? `Tonight’s movie. You and ${v.with.name} both said yes` : v.wanted ? `${v.with.name} wants to watch this` : 'How about this one?', yours);
  $('later').textContent = yours ? 'Later' : 'Back to picking';
}
function showVote(ask, yours, one = false){          // one: it's one of several options
  $('ask').textContent = ask;
  $('ask').hidden = $('later').hidden = false;
  $('yes').hidden = !yours; $('no').hidden = !yours || one;
  $('yes').lastChild.textContent = one ? ' Choose this one' : ' Yes';
  $('open').hidden = yours;
  $('result').classList.remove('changing');
  enable(true);
}
const enable = on => { for (const id of ['yes', 'no', 'later', 'none', 'optionsLater']) $(id).disabled = !on; };

// Two or three to choose from, side by side. Opening one shows it full screen, with its trailer.
function showOptions(v){
  document.body.classList.toggle('choosing', !!v);
  $('options').hidden = !v;
  if (!v) return;
  showArt(null); trailerId = null;
  $('optionsTitle').textContent = `${v.with.name} has ${v.options.length} ideas for tonight`;
  $('optionsList').replaceChildren(...v.options.map(m => resultRow(m, () => openOption(m))));
  $('none').replaceChildren($('no').querySelector('svg').cloneNode(true), v.options.length === 2 ? ' Neither of these' : ' None of these');
  enable(true);
  $('optionsTitle').focus();
}
async function openOption(m){
  const id = ++run, v = vote;
  showOptions(null); looking = m;
  $('result').classList.add('changing'); enable(false);
  if (!await present(m, id)) return;
  showVote(`One of ${v.with.name}’s ideas`, true, true);
  $('later').textContent = 'Back to the others';
}

async function closeVote(){
  vote = looking = null;
  leavePoll();
  document.body.classList.remove('voting');
  showOptions(null);
  for (const id of ['ask', 'yes', 'no', 'later']) $(id).hidden = true;
  $('open').hidden = false;
  layout();
  if (three && trio) { ++run; showArt(null); $('trio').classList.remove('changing'); showCount(); return drawSends(); }
  if (!current || three) { $('result').classList.remove('changing'); return loadPerson(); }           // the picker hadn't started yet
  const id = ++run;
  $('result').classList.add('changing'); lockPick(true);
  if (!await present(current, id)) return;
  $('result').classList.remove('changing');
  showCount(); offerToSend();
}
const putOff = () => { store.set('later', voteKey(vote)); closeVote(); drawVotes(); };
$('later').onclick = () => looking ? openVote(vote) : putOff();
$('optionsLater').onclick = putOff;

let passing = false;                          // you said no to someone's ideas, so the vote ending isn't news to you
async function answer(yes){
  const v = vote;
  enable(false); $('result').classList.add('changing'); say('');
  passing = !yes && !!v.options;
  const done = await change('/votes/answer', {id: v.id, movie: (looking || v.movie)?.id, yes});
  passing = false;
  if (!done && vote === v) { $('result').classList.remove('changing'); enable(true); }
}
$('yes').onclick = () => answer(true);
$('no').onclick = $('none').onclick = () => answer(false);

start();
