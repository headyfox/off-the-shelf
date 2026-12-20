// Voting. A picked movie goes back and forth until both people have said yes to the same one.
// Movies someone chose themselves, one to three of them, are options instead: the other person takes one or passes, and that's that.
const crypto = require('node:crypto');
const LIFE = 12 * 3600e3;                     // a vote is forgotten this long after the last answer, so last night's is gone by tonight

// saved: votes from before a restart. save: keeps them. visible, person: who may see whom.
// savedOptions, saveOptions: what each person has put aside to send, as {person id: [movies]}. find(me, id): one movie, for putting aside.
// lookUp(me, them, id): one movie. another(me, them, filters, rejected): the next one to try, as {movie, problem}.
// notify(person id, {title, body, tag}): tells their phones.
module.exports = ({saved, save, savedOptions, saveOptions, find: findMovie, visible, person, lookUp, another, notify, Fail}) => {
  // {id, people: [two ids], state: open | agreed | none | cleared | passed, by: who cleared it or passed, options: [movies] if they were chosen, turn, movie, yes: [ids], filters, rejected: [{id, tmdb}], hidden: [ids], until}
  const votes = new Map(saved.map(v => [v.id, v])), busy = new Set();
  const keep = () => save([...votes.values()]);
  const touch = (v, changes) => { Object.assign(v, changes, {until: Date.now() + LIFE}); keep(); };
  const asides = new Map(Object.entries(savedOptions)), MOST = 3;
  const keepAsides = () => { for (const [k, x] of asides) if (!x.length || !person(k)) asides.delete(k); saveOptions(Object.fromEntries(asides)); };
  const titles = list => list.length > 2 ? `${list.slice(0, -1).map(m => m.title).join(', ')} and ${list.at(-1).title}` : list.map(m => m.title).join(' and ');
  const several = v => v.options?.length > 1;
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
    return {id: v.id, with: {id: them.id, name: them.name}, state, wanted: state === 'yours' && v.yes.includes(them.id), by: v.by, options: v.options || null, movie: state === 'none' || (v.state === 'open' && several(v)) || (state === 'theirs' && !v.yes.includes(me.id)) ? null : v.movie};
  }
  const wants = (v, me, them) => notify(them.id, {title: `${me.name} wants to watch ${v.movie.title}`, body: 'Open Off the Shelf to vote.', tag: v.id});
  const list = me => ({votes: mine(me).map(v => view(v, me)), aside: asides.get(me.id) || []});

  // What a household key sees: every vote, without taking sides. Once anyone has cleared one away, it's gone from here.
  const shared = () => current().filter(v => !['cleared', 'passed'].includes(v.state) && !v.hidden.length && v.people.every(id => !person(id).stale));
  const everyone = () => ({votes: shared().map(v => ({id: v.id, people: v.people.map(id => ({id, name: person(id).name, yes: v.state === 'agreed' || v.yes.includes(id)})),
    state: v.state, turn: v.state === 'open' ? v.turn : null, options: v.options || null, movie: v.state === 'none' || !v.yes.length || (v.state === 'open' && several(v)) ? null : v.movie}))});

  // Puts a movie aside, to send later with others or by itself.
  async function add({movie}, req, me){
    const now = asides.get(me.id) || [];
    if (now.some(m => m.id === movie)) return list(me);
    if (now.length >= MOST) throw new Fail(400, `You can send up to ${MOST} options at once. Remove one first.`);
    const found = await findMovie(me, String(movie));
    if (!found) throw new Fail(404, 'That movie isn’t there any more. Pick another one.');
    const latest = asides.get(me.id) || [];
    if (latest.length < MOST && !latest.some(m => m.id === found.id)) { asides.set(me.id, [...latest, found]); keepAsides(); }
    return list(me);
  }
  function remove({movie}, req, me){
    asides.set(me.id, (asides.get(me.id) || []).filter(m => m.id !== movie));
    keepAsides();
    return list(me);
  }

  // movie: one movie. movies: up to three, to choose from. specific: the sender chose it themselves, so a no doesn't bring up another one.
  async function send({to, movie, movies, specific, filters}, req, me){
    const them = visible(me).find(p => p.id === to && p.id !== me.id);
    if (!them) throw new Fail(404, 'That person isn’t here any more. Reload the page.');
    const ids = [...new Set((Array.isArray(movies) ? movies : [movie]).map(String))];
    if (!ids.length || ids.length > MOST) throw new Fail(400, `Send between one and ${MOST} movies.`);
    const found = await Promise.all(ids.map(id => lookUp(me, them, id))), gone = ids.find((id, i) => !found[i]);
    if (gone) {
      const title = (asides.get(me.id) || []).find(m => m.id === gone)?.title;
      throw new Fail(404, title ? `${title} isn’t there any more. Remove it and try again.` : 'That movie isn’t there any more. Pick another one.');
    }
    for (const v of votes.values()) if (v.people.includes(me.id) && v.people.includes(them.id)) votes.delete(v.id);        // one at a time: a new movie replaces the old vote
    const v = {id: crypto.randomUUID(), people: [me.id, them.id], state: 'open', turn: them.id, movie: found[0], yes: [me.id], filters, rejected: [], hidden: []};
    if (specific === true || found.length > 1) v.options = found;
    votes.set(v.id, v);
    touch(v, {});
    asides.set(me.id, (asides.get(me.id) || []).filter(m => !ids.includes(m.id)));
    keepAsides();
    if (several(v)) notify(them.id, {title: `${me.name} has ${found.length} ideas for tonight`, body: `${titles(found)}. Open Off the Shelf to choose.`, tag: v.id});
    else wants(v, me, them);
    return list(me);
  }

  async function answer({id, movie, yes}, req, me){
    const v = find(me, id), them = person(otherId(v, me)), chosen = v.options && v.options.find(m => m.id === movie);
    if (v.state !== 'open' || v.turn !== me.id || (v.options ? yes === true && !chosen : v.movie.id !== movie) || busy.has(v.id)) throw new Fail(409, 'That vote has moved on.', {over: true});
    if (yes === true) {
      if (v.yes.includes(them.id)) {
        touch(v, {yes: [...v.yes, me.id], state: 'agreed', ...(chosen && {movie: chosen})});
        notify(them.id, {title: `Tonight: ${v.movie.title}`, body: several(v) ? `${me.name} chose it.` : `${me.name} said yes too.`, tag: v.id});
      } else { touch(v, {yes: [me.id], turn: them.id}); wants(v, me, them); }
      return list(me);
    }
    if (v.options) {
      touch(v, {state: 'passed', by: me.name, hidden: [me.id]});
      notify(them.id, {title: `${me.name} passed on ${several(v) ? `your ${v.options.length} ideas` : v.movie.title}`, body: 'Open Off the Shelf to find something else.', tag: v.id});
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

  return {list, everyone, add, remove, send, answer, end};
};
