// Group polls (beta): three or more people decide on a movie together. Two people keep the vote in votes.js.
//
// One movie: most say I'm in, it's tonight's movie. Most say Not this one, a random movie goes out instead
// (or the poll ends, for one somebody chose themselves). An even split hands the choice to the next person in a turn order.
// Options: everyone ticks the ones they'd watch, and the most ticks wins.
// Whoever hasn't answered when time runs out counts as in. Anyone can be out tonight, and then they don't count.
const crypto = require('node:crypto');
const LIFE = 12 * 3600e3, MINUTES = [15, 30, 60], MOST = 3;

// saved, save: polls kept across restarts. visible, person: who may see whom. lookUp(me, people, id): one movie.
// another(me, people, filters, rejected): a random one, as {movie, problem}. notify(id, {title, body, tag}). minute: how long a minute is (tests make it short).
module.exports = ({saved, save, visible, person, lookUp, another, notify, Fail, minute = 60e3}) => {
  // {id, by, people: [ids, the starter first], out: [ids], state: open | agreed | ended, phase: voting | choosing | cycle,
  //  round: {movie, options, specific, by, answers: {id: 'in' | 'no' | [movie ids]}}, minutes, filters, rejected, order, at, chooser,
  //  deadline, history: [{titles, by}], reason, hidden: [ids], until}
  const polls = new Map(saved.map(p => [p.id, p])), busy = new Set();
  const keep = () => save([...polls.values()]);
  const touch = p => { p.until = Date.now() + LIFE; keep(); };
  const name = id => person(id)?.name || 'Someone';
  const and = list => list.length > 2 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list.join(' and ');
  const voters = p => p.people.filter(id => !p.out.includes(id));
  const tell = (p, ids, title, body = 'Open Off the Shelf.') => ids.forEach(id => notify(id, {title, body, tag: p.id}));
  const titlesOf = r => r.options ? r.options.map(m => m.title) : [r.movie.title];

  function current(){
    for (const p of polls.values()) if (p.until < Date.now() || p.people.some(id => !person(id)?.share)) polls.delete(p.id);
    return [...polls.values()];
  }
  const mine = me => current().filter(p => p.people.includes(me.id) && !p.hidden.includes(me.id) && p.people.every(id => id === me.id || visible(me).some(x => x.id === id)));
  function find(me, id){
    const p = mine(me).find(x => x.id === id);
    if (!p) throw new Fail(404, 'That poll has ended.', {over: true});
    return p;
  }

  // What one person sees: everyone's answers, but not what they ticked.
  function view(p, me){
    const r = p.round, answer = id => p.out.includes(id) ? 'out' : r.answers[id] === undefined ? 'waiting' : Array.isArray(r.answers[id]) ? 'answered' : r.answers[id];
    const counts = count(p);
    return {
      id: p.id, kind: 'poll', state: p.state, phase: p.phase, reason: p.reason || null, by: {id: p.by, name: name(p.by)}, mine: p.by === me.id,
      people: p.people.map(id => ({id, name: name(id), answer: answer(id), me: id === me.id})),
      movie: r.movie || null, options: r.options || null, specific: !!r.specific, sentBy: {id: r.by, name: name(r.by)},
      answer: answer(me.id), picks: Array.isArray(r.answers[me.id]) ? r.answers[me.id] : [], need: counts.need, ins: counts.ins, nos: counts.nos,
      chooser: p.chooser ? {id: p.chooser, name: name(p.chooser)} : null, next: p.chooser ? nextChooser(p) : null,
      order: p.order ? p.order.map((id, i) => ({id, name: name(id), done: i < p.at || i === 0})) : null,
      history: p.history, minutes: p.minutes, deadline: p.deadline,
    };
  }
  const list = me => mine(me).map(p => view(p, me));
  // A household key sees every poll that's still going, without anyone's picks
  const everyone = () => current().filter(p => p.state === 'open' || p.state === 'agreed').map(p => ({...view(p, {id: null}), mine: false}));

  function count(p){
    const v = voters(p), need = Math.floor(v.length / 2) + 1, a = p.round.answers;
    return {voters: v, need, ins: v.filter(id => a[id] === 'in').length, nos: v.filter(id => a[id] === 'no').length, answered: v.filter(id => a[id] !== undefined).length};
  }

  async function movies(me, people, ids){
    ids = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String))];
    if (!ids.length || ids.length > MOST) throw new Fail(400, `Send between one and ${MOST} movies.`);
    const found = await Promise.all(ids.map(id => lookUp(me, people, id)));
    if (found.some(m => !m)) throw new Fail(404, 'That movie isn’t there any more. Pick another one.');
    return found;
  }
  function newRound(p, found, specific, by){
    const several = found.length > 1;
    p.round = {movie: several ? null : found[0], options: several ? found : null, specific: !!specific || several, by,
      answers: by && !several ? {[by]: 'in'} : {}};      // whoever chose a movie is in
    p.phase = 'voting'; p.chooser = null;
    p.deadline = Date.now() + p.minutes * minute;
    touch(p);
    const who = voters(p).filter(id => id !== by), list = titlesOf(p.round);
    tell(p, who, several ? `${name(by)} sent ${list.length} ideas to the group` : by ? `${name(by)} wants to watch ${list[0]}` : `How about ${list[0]}?`,
      several ? `${and(list)}. Tick the ones you’d watch.` : 'Open Off the Shelf to vote.');
  }

  // to: everyone else who's watching. movie, or movies for options. minutes: how long to wait.
  async function start({to, movie, movies: several, specific, minutes, filters}, req, me){
    const others = [...new Set(Array.isArray(to) ? to.map(String) : [])].filter(id => id !== me.id);
    const people = others.map(id => visible(me).find(p => p.id === id && p.share));
    if (others.length < 2) throw new Fail(400, 'A poll needs at least two other people. For one, send it as a vote.');
    if (people.some(p => !p)) throw new Fail(404, 'Someone in that list can’t pick together any more. Reload the page.');
    if (!MINUTES.includes(+minutes)) throw new Fail(400, 'Choose 15, 30 or 60 minutes.');
    const everybody = [me, ...people], found = await movies(me, everybody, several || movie);
    for (const p of polls.values()) if (p.by === me.id) polls.delete(p.id);      // one at a time: a new poll replaces your last one
    const p = {id: crypto.randomUUID(), by: me.id, people: everybody.map(x => x.id), out: [], state: 'open', minutes: +minutes, filters,
      rejected: [], order: null, at: 0, chooser: null, history: [], hidden: []};
    polls.set(p.id, p);
    newRound(p, found, specific === true, me.id);
    return list(me);
  }

  // answer: in, no or out. For options: picks, the ones they'd watch.
  async function answer({id, answer: said, picks}, req, me){
    const p = find(me, id), r = p.round;
    if (p.state !== 'open' || p.phase !== 'voting') throw new Fail(409, 'That poll has moved on.', {over: true});
    if (said === 'out') {
      if (me.id === p.by) throw new Fail(400, 'You started this poll. Cancel it instead.');
      if (!p.out.includes(me.id)) p.out.push(me.id);
      delete r.answers[me.id];
    } else if (r.options) {
      if (!Array.isArray(picks) || picks.some(x => !r.options.some(m => m.id === x))) throw new Fail(409, 'That poll has moved on.', {over: true});
      r.answers[me.id] = [...new Set(picks)];
    } else if (said === 'in' || said === 'no') r.answers[me.id] = said;
    else throw new Fail(400, 'Answer in, no or out.');
    touch(p);
    await settle(p, false);
    return list(me);
  }

  // Works out whether the round is decided. late: time's up, so whoever hasn't answered is in.
  async function settle(p, late){
    if (p.state !== 'open' || busy.has(p.id)) return;
    if (p.phase !== 'voting') { if (late) passTurn(p, true); return; }
    const r = p.round, c = count(p);
    if (r.options) {
      if (!late && c.answered < c.voters.length) return;
      const ticks = r.options.map(m => c.voters.filter(id => Array.isArray(r.answers[id]) && r.answers[id].includes(m.id)).length), most = Math.max(...ticks);
      if (!most) return tryAnother(p);
      const top = r.options.filter((m, i) => ticks[i] === most), theirs = r.answers[r.by];
      return agree(p, top.find(m => Array.isArray(theirs) && theirs.includes(m.id)) || top[0]);      // a tie goes to whoever sent them
    }
    const ins = c.ins + (late ? c.voters.length - c.answered : 0);
    if (ins >= c.need) return agree(p, r.movie);
    if (c.nos >= c.need) return r.specific ? finish(p, 'passed', `Most of you passed on ${r.movie.title}`) : tryAnother(p);
    if (late || c.answered === c.voters.length) return tie(p);
  }
  function agree(p, movie){
    Object.assign(p, {state: 'agreed', phase: null, chooser: null, deadline: null, movie});
    p.round.movie = movie;
    touch(p);
    tell(p, voters(p), `Tonight: ${movie.title}`, 'Most of you said yes.');
  }
  function finish(p, reason, title){
    Object.assign(p, {state: 'ended', phase: null, chooser: null, deadline: null, reason});
    touch(p);
    tell(p, p.people, title, reason === 'cancelled' ? '' : 'No movie tonight from this poll.');
  }
  async function tryAnother(p){
    busy.add(p.id);
    try {
      const r = p.round, rejected = [...p.rejected, ...(r.options || [r.movie]).map(m => ({id: m.id, tmdb: m.tmdb}))];
      const next = await another(person(p.by), voters(p).map(person).filter(Boolean), p.filters, rejected);
      if (polls.get(p.id) !== p || p.state !== 'open') return;
      p.rejected = rejected;
      p.history.push({titles: titlesOf(r), by: r.by ? name(r.by) : 'Off the Shelf'});
      if (!next.movie) return finish(p, 'none', next.problem ? `Couldn’t find another movie: ${next.problem}` : 'Nothing else matches for this poll');
      newRound(p, [next.movie], false, null);
    } finally { busy.delete(p.id); }
  }

  // An even split: the next person in a random turn order chooses. Whoever started has had their turn.
  function tie(p){
    p.history.push({titles: titlesOf(p.round), by: p.round.by ? name(p.round.by) : 'Off the Shelf'});
    if (!p.order) {
      const rest = voters(p).filter(id => id !== p.by);
      for (let i = rest.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [rest[i], rest[j]] = [rest[j], rest[i]]; }
      Object.assign(p, {order: [p.by, ...rest], at: 0});
    }
    passTurn(p, false);
    tell(p, voters(p).filter(id => id !== p.chooser), `It’s a tie on ${and(titlesOf(p.round))}`, `${name(p.chooser)} picks what’s next.`);
  }
  const usable = (p, i) => i > 0 && i < p.order.length && !p.out.includes(p.order[i]) && person(p.order[i]);
  function nextChooser(p){
    for (let i = p.at + 1; i < p.order.length; i++) if (usable(p, i)) return {id: p.order[i], name: name(p.order[i])};
    return null;
  }
  // To the next person in the order. Once everyone has had a turn, the first chooser decides what happens.
  function passTurn(p, timedOut){
    let i = p.at + 1;
    while (i < p.order.length && !usable(p, i)) i++;
    if (i < p.order.length) {
      Object.assign(p, {phase: 'choosing', at: i, chooser: p.order[i], deadline: Date.now() + p.minutes * minute});
      touch(p);
      tell(p, [p.chooser], timedOut ? 'Your turn to pick' : 'It’s a tie. You pick what’s next.', 'Open Off the Shelf to choose a movie for the group.');
      return;
    }
    const first = p.order.findIndex((id, n) => usable(p, n));
    if (first < 0 || p.phase === 'cycle') return finish(p, 'no-movie', 'No movie tonight');      // nobody left, or the first chooser didn't answer
    Object.assign(p, {phase: 'cycle', at: first, chooser: p.order[first], deadline: Date.now() + p.minutes * minute});
    touch(p);
    tell(p, [p.chooser], 'Everyone’s had a turn', 'Pick again, pass it on, or end for tonight.');
  }

  // The chooser sends what's next: one movie, or a few options.
  async function next({id, movie, movies: several, specific}, req, me){
    const p = find(me, id);
    if (p.state !== 'open' || !['choosing', 'cycle'].includes(p.phase) || p.chooser !== me.id) throw new Fail(409, 'It’s not your turn any more.', {over: true});
    const found = await movies(me, voters(p).map(person).filter(Boolean), several || movie);
    newRound(p, found, specific === true, me.id);
    return list(me);
  }
  // Pick one at random for the group
  async function surprise({id}, req, me){
    const p = find(me, id);
    if (p.state !== 'open' || !['choosing', 'cycle'].includes(p.phase) || p.chooser !== me.id) throw new Fail(409, 'It’s not your turn any more.', {over: true});
    const found = await another(me, voters(p).map(person).filter(Boolean), p.filters, p.rejected);
    if (!found.movie) throw new Fail(502, found.problem || 'Nothing else matches. Search for one instead.');
    p.rejected.push({id: found.movie.id, tmdb: found.movie.tmdb});
    newRound(p, [found.movie], false, me.id);
    return list(me);
  }
  // After a full round: again (the same person picks), pass, or end.
  function decide({id, choice}, req, me){
    const p = find(me, id);
    if (p.state !== 'open' || !['choosing', 'cycle'].includes(p.phase) || p.chooser !== me.id) throw new Fail(409, 'It’s not your turn any more.', {over: true});
    if (choice === 'pass') { const was = p.phase; p.phase = 'choosing'; passTurn(p, false); if (was === 'cycle' && p.phase === 'cycle') finish(p, 'no-movie', 'No movie tonight'); }
    else if (choice === 'again' && p.phase === 'cycle') { p.phase = 'choosing'; p.deadline = Date.now() + p.minutes * minute; touch(p); }
    else if (choice === 'end' && p.phase === 'cycle') finish(p, 'no-movie', 'No movie tonight');
    else throw new Fail(400, 'Choose again, pass or end.');
    return list(me);
  }

  // The starter: go with the answers so far, or cancel.
  async function now({id}, req, me){
    const p = find(me, id);
    if (p.by !== me.id || p.state !== 'open' || p.phase !== 'voting') throw new Fail(409, 'That poll has moved on.', {over: true});
    await settle(p, true);
    return list(me);
  }
  function cancel({id}, req, me){
    const p = find(me, id);
    if (p.by !== me.id) throw new Fail(403, 'Only whoever started the poll can cancel it.');
    if (p.state === 'open') finish(p, 'cancelled', `${me.name} cancelled the poll`);
    return list(me);
  }
  // Clears tonight's movie for everyone, or puts away an ended poll for you.
  function end({id}, req, me){
    const p = find(me, id);
    if (p.state === 'agreed') { tell(p, p.people.filter(x => x !== me.id), `${me.name} cleared tonight’s movie`, p.movie.title); polls.delete(p.id); keep(); }
    else if (p.state === 'ended') { p.hidden.push(me.id); if (p.hidden.length >= p.people.length) polls.delete(p.id); keep(); }
    else throw new Fail(409, 'That poll is still going.');
    return list(me);
  }

  // Time limits
  async function tick(){
    for (const p of current()) if (p.state === 'open' && p.deadline && p.deadline <= Date.now()) await settle(p, true).catch(err => console.error(err));
  }
  setInterval(tick, Math.min(5000, minute)).unref();

  return {list, everyone, start, answer, next, surprise, decide, now, cancel, end, tick};
};
