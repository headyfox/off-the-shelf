// Voting: sending a movie to someone, and answering the ones they send. The picker itself is in index.js.
let vote = null, votes = [], answering = false, asked = 0, notice = '';      // vote: the one filling the screen, if any. notice: something to know, until it's cleared
const others = () => app.profiles.filter(p => p.id !== app.me.id);
const voteKey = v => `${v.id} ${v.state} ${v.movie?.id}`;

/* ---------- sending ---------- */
function offerToSend(){
  const list = others(), sent = votes.some(v => v.state === 'theirs' && v.movie?.id === current?.id);
  $('send').hidden = !list.length || !current || current.services?.length === 0;      // nowhere to watch it, so nothing to vote on
  $('send').disabled = sent;
  $('send').textContent = sent ? 'Sent' : list.length === 1 ? `Send to ${list[0].name}` : 'Send to…';
}
$('send').onclick = () => {
  const list = others();
  if (list.length === 1) return send(list[0]);
  $('sendNames').replaceChildren(...list.map(p => button(p.name, () => { $('sendTo').close(); send(p); }, 'big')));
  $('sendTo').showModal();
};
$('sendCancel').onclick = () => $('sendTo').close();
async function send(p){
  $('send').disabled = true;
  await change('/votes/send', {to: p.id, movie: current.id, filters: chosen()});
  offerToSend();
}

/* ---------- keeping up to date ---------- */
// Any change answers with the latest votes. Answers to older questions are ignored.
async function change(path, body){
  answering = true;
  const n = ++asked;
  try {
    const d = await api(path, body);
    if (n === asked) take(d.votes);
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
  try { const d = await api('/votes'); if (n === asked) take(d.votes); } catch {}        // tries again soon
}
// The first look. True if there's something to answer right away.
async function startVotes(){
  if (!others().length) { take([]); return false; }
  clearInterval(startVotes.timer);
  device.keepOn(app).catch(() => {});
  startVotes.timer = setInterval(() => { if (!document.hidden) check(); }, 20000);
  await check();
  const next = votes.find(v => ['yours', 'agreed'].includes(v.state) && store.get('later') !== voteKey(v));
  if (next) openVote(next);
  return !!next;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && app?.signedIn && others().length) check(); });

function take(list){
  votes = list;
  if (vote) {
    const now = votes.find(v => v.id === vote.id);
    if (!now) { notice = `The vote with ${vote.with.name} has ended.`; closeVote(); }
    else if (!['yours', 'agreed'].includes(now.state)) closeVote();
    else if (voteKey(now) !== voteKey(vote)) openVote(now);
  }
  drawVotes();
  tellCleared();
  if (current) offerToSend();
}

// Someone cleared tonight's movie. Waits its turn if another window is open, such as a trailer.
function tellCleared(){
  const v = votes.find(x => x.state === 'cleared');
  if (!v) { $('cleared').close(); return; }
  if (document.querySelector('dialog[open]')) return;
  $('clearedTitle').textContent = `${v.by} cleared tonight’s movie`;
  $('clearedText').textContent = `You and ${v.with.name} had both said yes to ${v.movie.title}.`;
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
  const rows = votes.filter(v => v.id !== vote?.id && v.state !== 'cleared').map(v => {
    const name = v.with.name, title = v.movie?.title;
    return row(...{
      yours: () => [v.wanted ? `${name} wants to watch ${title}` : `It’s your turn to choose for you and ${name}`, button('Vote', () => openVote(v), 'act'), end(v, 'End vote')],
      theirs: () => [title ? `Waiting for ${name} to vote on ${title}` : `${name} said no, and is choosing another movie`, end(v, 'End vote')],
      agreed: () => [`Tonight: ${title}. You and ${name} both said yes`, button('See it', () => openVote(v), 'act'), end(v, 'Clear')],
      none: () => [`Nothing else matches for you and ${name}. Loosen a filter and send another movie`, end(v, 'Clear')],
    }[v.state]());
  });
  // asked once on each device
  const state = others().length && !store.get('noNotify') && device.state(), no = button('No thanks', () => { store.set('noNotify', true); drawVotes(); });
  if (state === 'off') rows.push(row('Get a notification when it’s your turn to vote?', button('Turn on', turnOnHere, 'act'), no));
  if (state === 'install') rows.push(row('Want notifications on this device? Add Off the Shelf to your Home Screen first', button('Show me how', () => { location.href = 'settings#device'; }, 'act'), no));
  if (notice) rows.unshift(row(notice, button('OK', () => { notice = ''; drawVotes(); })));
  $('votes').replaceChildren(...rows);
  const todo = votes.filter(v => v.state === 'yours' || v.state === 'agreed').length;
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
  const next = message === 'open' && !vote && votes.find(v => v.state === 'yours' || v.state === 'agreed');
  if (next) openVote(next);
});

/* ---------- voting, full screen ---------- */
async function openVote(v){
  const id = ++run, yours = v.state === 'yours';
  waiting?.abort();
  vote = v;
  document.body.classList.add('voting');
  $('retry').hidden = true; $('result').classList.add('changing');
  say('');
  drawVotes();
  enable(false);
  if (!await present(v.movie, id)) return;
  $('ask').textContent = !yours ? `Tonight’s movie. You and ${v.with.name} both said yes` : v.wanted ? `${v.with.name} wants to watch this` : 'How about this one?';
  $('ask').hidden = false;
  $('yes').hidden = $('no').hidden = !yours;
  $('open').hidden = yours;
  $('later').hidden = false; $('later').textContent = yours ? 'Later' : 'Back to picking';
  $('result').classList.remove('changing');
  enable(true);
}
const enable = on => { for (const id of ['yes', 'no', 'later']) $(id).disabled = !on; };

async function closeVote(){
  vote = null;
  document.body.classList.remove('voting');
  for (const id of ['ask', 'yes', 'no', 'later']) $(id).hidden = true;
  $('open').hidden = false;
  if (!current) { $('result').classList.remove('changing'); return loadPerson(); }           // the picker hadn't started yet
  const id = ++run;
  $('result').classList.add('changing'); $('pick').disabled = true;
  if (!await present(current, id)) return;
  $('result').classList.remove('changing');
  showCount(); offerToSend();
}
$('later').onclick = () => { store.set('later', voteKey(vote)); closeVote(); drawVotes(); };

async function answer(yes){
  const v = vote;
  enable(false); $('result').classList.add('changing'); say('');
  if (!await change('/votes/answer', {id: v.id, movie: v.movie.id, yes}) && vote === v) { $('result').classList.remove('changing'); enable(true); }
}
$('yes').onclick = () => answer(true);
$('no').onclick = () => answer(false);

start();
