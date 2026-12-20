// Voting: two people pass movies back and forth until they've both said yes to the same one.
const crypto = require('node:crypto');
const LIFE = 12 * 3600e3;                     // a vote is forgotten this long after the last answer, so last night's is gone by tonight

// saved: votes from before a restart. save: keeps them. visible, person: who may see whom.
// lookUp(me, them, id): one movie. another(me, them, filters, rejected): the next one to try, as {movie, problem}.
// notify(person id, {title, body, tag}): tells their phones.
module.exports = ({saved, save, visible, person, lookUp, another, notify, Fail}) => {
  // {id, people: [two ids], state: open | agreed | none | cleared, by: who cleared it, turn, movie, yes: [ids], filters, rejected: [{id, tmdb}], hidden: [ids], until}
  const votes = new Map(saved.map(v => [v.id, v])), busy = new Set();
  const keep = () => save([...votes.values()]);
  const touch = (v, changes) => { Object.assign(v, changes, {until: Date.now() + LIFE}); keep(); };
  const otherId = (v, me) => v.people.find(id => id !== me.id);

  function current(){
    for (const v of votes.values()) if (v.until < Date.now() || !v.people.every(id => person(id)?.share)) votes.delete(v.id);
    return [...votes.values()];
  }
  function mine(me){
    return current().filter(v => v.people.includes(me.id) && !v.hidden.includes(me.id) && visible(me).some(p => p.id === otherId(v, me)));
  }
  function find(me, id){
    const v = mine(me).find(x => x.id === id);
    if (!v) throw new Fail(404, 'That vote has ended.', {over: true});
    return v;
  }

  // What one of the two gets to see. While the other is still looking, the movies they go through stay with them.
  function view(v, me){
    const them = person(otherId(v, me)), state = v.state !== 'open' ? v.state : v.turn === me.id ? 'yours' : 'theirs';
    return {id: v.id, with: {id: them.id, name: them.name}, state, wanted: state === 'yours' && v.yes.includes(them.id), by: v.by, movie: state === 'none' || (state === 'theirs' && !v.yes.includes(me.id)) ? null : v.movie};
  }
  const wants = (v, me, them) => notify(them.id, {title: `${me.name} wants to watch ${v.movie.title}`, body: 'Open Off the Shelf to vote.', tag: v.id});
  const list = me => ({votes: mine(me).map(v => view(v, me))});

  // What a household key sees: every vote, without taking sides. Once anyone has cleared one away, it's gone from here.
  const shared = () => current().filter(v => v.state !== 'cleared' && !v.hidden.length && v.people.every(id => !person(id).stale));
  const everyone = () => ({votes: shared().map(v => ({id: v.id, people: v.people.map(id => ({id, name: person(id).name, yes: v.state === 'agreed' || v.yes.includes(id)})),
    state: v.state, turn: v.state === 'open' ? v.turn : null, movie: v.state === 'none' || !v.yes.length ? null : v.movie}))});

  async function send({to, movie, filters}, req, me){
    const them = visible(me).find(p => p.id === to && p.id !== me.id);
    if (!them) throw new Fail(404, 'That person isn’t here any more. Reload the page.');
    const found = await lookUp(me, them, String(movie));
    if (!found) throw new Fail(404, 'That movie isn’t there any more. Pick another one.');
    for (const v of votes.values()) if (v.people.includes(me.id) && v.people.includes(them.id)) votes.delete(v.id);        // one at a time: a new movie replaces the old vote
    const v = {id: crypto.randomUUID(), people: [me.id, them.id], state: 'open', turn: them.id, movie: found, yes: [me.id], filters, rejected: [], hidden: []};
    votes.set(v.id, v);
    touch(v, {});
    wants(v, me, them);
    return list(me);
  }

  async function answer({id, movie, yes}, req, me){
    const v = find(me, id), them = person(otherId(v, me));
    if (v.state !== 'open' || v.turn !== me.id || v.movie.id !== movie || busy.has(v.id)) throw new Fail(409, 'That vote has moved on.', {over: true});
    if (yes === true) {
      if (v.yes.includes(them.id)) {
        touch(v, {yes: [...v.yes, me.id], state: 'agreed'});
        notify(them.id, {title: `Tonight: ${v.movie.title}`, body: `${me.name} said yes too.`, tag: v.id});
      } else { touch(v, {yes: [me.id], turn: them.id}); wants(v, me, them); }
      return list(me);
    }
    busy.add(v.id);
    try {
      const rejected = [...v.rejected, {id: v.movie.id, tmdb: v.movie.tmdb}], next = await another(me, them, v.filters, rejected);
      if (!next.movie && next.problem) throw new Fail(502, next.problem);          // couldn't look, so nothing changes and they can try again
      if (votes.get(v.id) !== v) throw new Fail(404, 'That vote has ended.', {over: true});
      touch(v, next.movie ? {movie: next.movie, yes: [], rejected} : {state: 'none', rejected});
    } finally { busy.delete(v.id); }
    return list(me);
  }

  // Ends a vote for both. Tonight's movie leaves a note for whoever didn't clear it, saying who did, until they've seen it.
  function end({id}, req, me){
    const all = req.household && !req.as, v = all ? shared().find(x => x.id === id) : find(me, id);
    if (!v) throw new Fail(404, 'That vote has ended.', {over: true});
    const hidden = all ? [] : [...v.hidden, me.id];
    if (v.state === 'agreed') touch(v, {state: 'cleared', by: all ? req.keyName : me.name, hidden});
    else if (v.state === 'open' || all || hidden.length === v.people.length) { votes.delete(id); keep(); }
    else touch(v, {hidden});
    return all ? everyone() : list(me);
  }

  return {list, everyone, send, answer, end};
};
