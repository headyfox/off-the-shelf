// Group polls (beta): answering, seeing where a poll stands, and taking a turn after a tie. Sending is in votes.js.
let polls = [], poll = null, pollPicks = new Set();          // poll: the one filling the screen, if any. pollPicks: what you've ticked of its options

const minutesLeft = p => Math.max(1, Math.ceil((p.deadline - Date.now()) / 60000));
const timeLeft = p => p.deadline ? (minutesLeft(p) >= 60 ? '1 hour left' : `${minutesLeft(p)} min left`) : '';
const pollTitle = p => p.options ? and(p.options.map(m => m.title)) : p.movie?.title;
const needsMe = p => p.state === 'open' && p.phase === 'voting' && p.answer === 'waiting';
const myTurn = () => polls.find(p => p.state === 'open' && ['choosing', 'cycle'].includes(p.phase) && p.chooser?.id === app.me.id);
// Whether you've just sent this one to the group. When it's your turn to pick, anything can be sent
const pollSent = m => !myTurn() && polls.some(p => p.state === 'open' && p.phase === 'voting' && p.sentBy.id === app.me.id && (p.movie?.id === m?.id || p.options?.some(o => o.id === m?.id)));
const pollsToDo = () => polls.filter(p => needsMe(p) || p.state === 'agreed' || myTurn() === p).length;
const SAID = {in: 'In', no: 'Not this one', out: 'Out tonight', answered: 'Answered', waiting: 'Waiting'};

function takePolls(list){
  polls = list;
  if (!poll) return;
  const now = polls.find(p => p.id === poll.id);
  if (!now || !needsMe(now) && now.state !== 'agreed') { const gone = poll; poll = null; closeVote(); if (!now) notice = `${gone.by.name}’s poll has ended.`; }
  else if (now.state !== poll.state || pollTitle(now) !== pollTitle(poll)) openPoll(now);
  else { poll = now; showStatus(now); }
}

// The note at the top for each poll
function pollRows(row){
  return polls.filter(p => p.id !== poll?.id).map(p => {
    const title = pollTitle(p), turn = myTurn() === p, next = p.next?.name;
    const pass = () => button(next ? `Pass to ${next}` : 'Pass', () => change('/polls/decide', {id: p.id, choice: 'pass'}));
    const answers = p.people.filter(x => !x.me).map(x => `${x.name} ${SAID[x.answer].toLowerCase()}`).join(', ');
    if (p.state === 'agreed') return row(`Tonight: ${p.movie.title}. Most of you said yes`, button('See it', () => openPoll(p), 'act'), button('Clear', () => change('/polls/end', {id: p.id})));
    if (p.state === 'ended') return row({cancelled: `${p.by.name} cancelled the poll`, passed: `Most of you passed on ${title}`, none: 'Nothing else matches for this poll', 'no-movie': 'No movie tonight from the poll'}[p.reason] || 'The poll has ended', button('OK', () => change('/polls/end', {id: p.id})));
    if (p.phase === 'choosing') return turn ? row(`It’s a tie. You pick what’s next for the group, ${timeLeft(p)}. Send one from here, or`, button('Pick one for me', () => change('/polls/surprise', {id: p.id}), 'act'), pass())
      : row(`It’s a tie on ${p.history.at(-1)?.titles.join(', ') || title}. ${p.chooser.name} is picking what’s next`);
    if (p.phase === 'cycle') return turn ? row('Everyone’s had a turn, and it’s back to you', button('Pick again', () => change('/polls/decide', {id: p.id, choice: 'again'}), 'act'), pass(), button('End for tonight', () => change('/polls/decide', {id: p.id, choice: 'end'})))
      : row(`Everyone’s had a turn. Waiting for ${p.chooser.name} to decide`);
    if (needsMe(p)) return row(`${p.sentBy.name === 'Someone' ? 'The group poll has a new movie' : `${p.sentBy.id === app.me.id ? 'You' : p.sentBy.name} sent ${p.options ? `${p.options.length} ideas` : title} to the group`}. ${timeLeft(p)}`, button('Vote', () => openPoll(p), 'act'));
    const b = [p.mine && button('Go with what we have', () => change('/polls/now', {id: p.id}), 'act'), p.mine && button('Cancel poll', () => change('/polls/cancel', {id: p.id}))].filter(Boolean);
    return row(`${p.mine ? 'Your poll' : `${p.by.name}’s poll`}: ${title}. ${answers}. ${timeLeft(p)}`, ...b);
  });
}

// Full screen, like a vote
async function openPoll(p){
  const id = ++run;
  waiting?.abort();
  vote = null; looking = null; poll = p; setOpened(false);
  document.body.classList.add('voting');
  $('retry').hidden = true; $('result').classList.add('changing'); say('');
  drawVotes();
  if (p.options && p.state === 'open') return showPicks(p);
  showOptions(null); enable(false);
  if (!await present(p.movie, id)) return;
  const agreed = p.state === 'agreed';
  showVote(agreed ? 'Tonight’s movie. Most of you said yes' : `${p.sentBy.name === 'Someone' ? 'New in the group poll' : `Poll from ${p.sentBy.name}`} · ${timeLeft(p)}`, !agreed);
  $('yes').lastChild.textContent = ' I’m in'; $('no').lastChild.textContent = ' Not this one';
  $('out').hidden = agreed || p.mine; $('out').disabled = false;
  $('later').textContent = agreed ? 'Back to picking' : 'Later';
  showStatus(p);
}
function showStatus(p){
  const list = $('pollStatus');
  list.hidden = p.state !== 'open';
  if (list.hidden) return;
  const more = p.need - p.ins, note = document.createElement('li');
  list.replaceChildren(...p.people.map(x => {
    const li = document.createElement('li'), who = document.createElement('span'), said = document.createElement('span');
    who.textContent = x.name + (x.me ? ' (you)' : ''); said.textContent = SAID[x.answer];
    if (['waiting', 'out'].includes(x.answer)) said.className = 'waiting';
    li.append(who, said);
    return li;
  }), note);
  note.className = 'note';
  note.textContent = p.options ? 'The most ticks wins.' : more > 0 ? `${more === 1 ? 'One more “in”' : `${more} more “in”`} makes it tonight’s movie.` : '';
}

// Options: tick every one you'd watch
function showPicks(p){
  pollPicks = new Set(p.picks);
  document.body.classList.add('choosing');
  $('options').hidden = false; showArt(null); trailerId = null;
  $('optionsTitle').textContent = 'Which would you watch?';
  $('optionsList').replaceChildren(...p.options.map(m => {
    const li = resultRow(m, () => { pollPicks.has(m.id) ? pollPicks.delete(m.id) : pollPicks.add(m.id); drawPicks(); }), box = document.createElement('input');
    box.type = 'checkbox'; box.tabIndex = -1; box.setAttribute('aria-hidden', 'true');
    li.firstChild.append(box); li.firstChild.dataset.id = m.id;
    return li;
  }));
  $('none').hidden = true; $('picksSend').hidden = false;
  $('optionsOut').hidden = p.mine;
  drawPicks();
  enable(true); $('picksSend').disabled = $('optionsOut').disabled = false;
  $('optionsTitle').focus();
}
function drawPicks(){
  for (const b of $('optionsList').querySelectorAll('.result')) {
    const on = pollPicks.has(b.dataset.id);
    b.classList.toggle('tick', on); b.setAttribute('aria-pressed', String(on)); b.querySelector('input').checked = on;
  }
  $('picksSend').textContent = !pollPicks.size ? 'None of these for me' : `Send my ${pollPicks.size === 1 ? 'pick' : `${pollPicks.size} picks`}`;
}

// Back to the picker. Called by closeVote.
function leavePoll(){
  poll = null;
  $('out').hidden = $('pollStatus').hidden = $('picksSend').hidden = $('optionsOut').hidden = true;
  $('none').hidden = false;
  $('yes').lastChild.textContent = ' Yes'; $('no').lastChild.textContent = ' No';
}
function openWaitingPoll(any){
  const p = polls.find(x => needsMe(x) && (any || store.get('later') !== x.id + ' ' + pollTitle(x))) || (any && polls.find(x => x.state === 'agreed'));
  if (p) openPoll(p);
  return !!p;
}

async function pollAnswer(answer, picks){
  const p = poll;
  enable(false); $('out').disabled = $('picksSend').disabled = $('optionsOut').disabled = true; say('');
  const done = await change('/polls/answer', {id: p.id, answer, picks});
  if (poll === p) {                            // still on screen: answered, so back to picking
    if (done) { poll = null; closeVote(); } else { enable(true); $('out').disabled = $('picksSend').disabled = $('optionsOut').disabled = false; }
  }
}
// The vote's buttons do the poll's work while one is open
for (const [id, run] of [['yes', () => answer(true)], ['no', () => answer(false)], ['none', () => answer(false)]]) $(id).onclick = () => poll ? pollAnswer(id === 'yes' ? 'in' : 'no') : run();
$('out').onclick = $('optionsOut').onclick = () => pollAnswer('out');
$('picksSend').onclick = () => pollAnswer(null, [...pollPicks]);
const laterVote = $('later').onclick, laterOptions = $('optionsLater').onclick;
$('later').onclick = () => { if (!poll) return laterVote(); store.set('later', poll.id + ' ' + pollTitle(poll)); closeVote(); drawVotes(); };
$('optionsLater').onclick = () => { if (!poll) return laterOptions(); store.set('later', poll.id + ' ' + pollTitle(poll)); closeVote(); drawVotes(); };
