// Three movies at a time, and the closer look at one movie. The rest of the picker is in index.js.
// three: whether to pick three at once. trio: the three on screen. opened: whether one movie is shown with everything about it.
let three = store.get('three') === true, trio = null, opened = false;

const voting = () => vote || poll;
// Which part of the page is showing. A vote or a poll always comes first.
function layout(){
  document.body.classList.toggle('three', three && !opened && !voting());
  document.body.classList.toggle('opened', opened && !voting());
  $('trio').hidden = !trio;
  $('back').querySelector('span').textContent = three ? 'All three' : 'Back';
  $('swap').hidden = !three || !trio?.includes(current);
}
$('howMany').value = three ? '3' : '1';
$('howMany').onchange = () => {
  three = $('howMany').value === '3'; store.set('three', three);
  trio = current = null; $('result').hidden = true; $('trioList').replaceChildren(); showArt(null);
  setOpened(false); pickOne(true);
};
$('pickThree').onclick = () => pickOne();

/* ---------- the three ---------- */
function drawTrio(){
  current = null;
  showArt(null); setOpened(false);
  $('trioList').replaceChildren(...trio.map(trioCard));
  drawSends();
}
const smaller = m => ({poster: /^https:/.test(m.poster) ? m.poster.replace('/w780/', '/w500/') : m.poster});
function trioCard(m){
  const li = document.createElement('li'), cover = button('', () => openMovie(m), 'cover'), box = document.createElement('div'), name = document.createElement('h2'), facts = document.createElement('p'), row = document.createElement('div');
  const send = button('', async () => { send.disabled = true; await sendOne(m); drawSends(); }, 'small'), trailer = button('Trailer', () => playTrailer(trailer.value, m.title), 'quiet'), swap = button('Swap', () => swapMovie(m), 'quiet'), missing = m.services?.length === 0;
  li.movie = m; send.dataset.send = '';
  cover.setAttribute('aria-label', `More about ${m.title}`); trailer.setAttribute('aria-label', `Trailer for ${m.title}`); swap.setAttribute('aria-label', `Swap ${m.title} for another movie`);
  name.textContent = m.title; row.className = 'row'; trailer.hidden = true;
  const where = m.services ? `on ${and(m.services)}` : m.from ? `on ${m.from}’s ${libraryLabel()}` : streamingOn() ? `on ${libraryLabel()}` : '';
  facts.textContent = [m.year, m.minutes && lasts(m.minutes), m.rating, !missing && where, m.watched && (who === 'together' ? `watched by ${and(m.seenBy)}` : 'watched before')].filter(Boolean).join(', ');
  row.append(send, trailer, swap); box.append(name, facts, row); li.append(cover, box);
  if (m.poster) loadPicture(smaller(m), 'poster').then(img => img ? cover.append(img) : cover.append(plainCover(m))); else cover.append(plainCover(m));
  hasTrailer(m).then(id => { if (id) { trailer.value = id; trailer.hidden = false; } });
  return li;
}
const plainCover = m => { const s = document.createElement('span'); s.textContent = m.title; return s; };      // for a movie with no poster

// The first button sends it. With nobody to send it to, it opens the closer look instead.
function drawSends(){
  if (!trio) return;
  const list = others(), turn = myTurn(), to = turn ? 'the group' : list.length === 1 ? list[0].name : '', sent = m => pollSent(m) || votes.some(v => v.state === 'theirs' && (v.movie?.id === m.id || v.options?.some(o => o.id === m.id)));
  for (const li of $('trioList').children) {
    const b = li.querySelector('[data-send]'), done = sent(li.movie);
    b.hidden = !list.length; b.disabled = done;
    b.textContent = done ? 'Sent' : to ? `Send to ${to}` : 'Send to…';
  }
  const all = trio.every(sent), n = trio.length === 2 ? 'both' : 'all three';
  $('sendThree').hidden = !list.length || trio.length < 2;
  $('sendThree').disabled = all;
  $('sendThree').textContent = all ? 'Sent' : to ? `Send ${n} to ${to}` : `Send ${n} to…`;
}
$('sendThree').onclick = async () => { $('sendThree').disabled = true; await chooseWho({movies: trio.map(m => m.id), specific: true}, 'Who should choose?'); drawSends(); };

// Replaces one of the three and keeps the others.
async function swapMovie(m){
  const id = ++run, place = trio.indexOf(m), was = opened, li = $('trioList').children[place];
  waiting?.abort(); waiting = new AbortController();
  li.classList.add('changing'); $('swap').disabled = true; lockPick(true);
  let problem = '';
  try {
    const {movie, problem: why} = await api('/pick', {who, filters: chosen(), not: trio.map(({id, tmdb}) => ({id, tmdb}))}, waiting.signal);
    if (id === run && movie) {
      trio[place] = movie;
      const card = trioCard(movie); li.replaceWith(card); drawSends();
      if (was) openMovie(movie, false); else card.querySelector('.cover').focus();
    } else problem = why || 'Nothing else matches. Loosen a filter.';
  } catch (err) { problem = err.message; }
  li.classList.remove('changing'); $('swap').disabled = false;
  if (id !== run && !(was && opened)) return;
  lockPick(false);
  if (problem) say(problem, 'error'); else showCount();
}
$('swap').onclick = () => swapMovie(current);

/* ---------- a closer look at one ---------- */
// The browser's own back button closes it too.
function setOpened(on){ opened = on; if (!on) $('credits').replaceChildren(); layout(); }
async function openMovie(m, remember = true){
  const id = ++run;
  waiting?.abort();
  current = m; setOpened(true); $('retry').hidden = true;
  if (remember) history.pushState({opened: true}, '');
  show(m, null); $('result').classList.remove('changing'); $('request').hidden = true;
  $('ends').hidden = !m.minutes;
  if (m.minutes) {
    const now = document.createElement('span'); now.textContent = ' if you start now';
    $('ends').replaceChildren(`${lasts(m.minutes)}, ends at ${new Date(Date.now() + m.minutes * 60000).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'})}`, now);
  }
  offerToSend(); scrollTo(0, 0); $('title').focus({preventScroll: true});
  findTrailer(m, id); offerRequest(m, id); showCredits(m, id);
  $('cover').replaceChildren();
  if (m.poster) loadPicture(m, 'poster').then(img => { if (img && id === run) $('cover').replaceChildren(img); });
  const art = await loadArt(m);
  if (id === run && art) showArt(art);
}
async function showCredits(m, id){
  const c = m.credits ||= await api('/credits?movie=' + encodeURIComponent(m.id)).catch(() => null);
  if (id !== run || !c) return;
  const parts = [], el = (tag, text) => { const x = document.createElement(tag); if (text) x.textContent = text; return x; };
  if (c.directors.length) { const p = el('p'); p.append(el('span', 'Directed by '), el('strong', and(c.directors))); parts.push(p); }
  if (c.cast.length) {
    const ul = el('ul');
    ul.append(...c.cast.map(x => { const li = el('li'); li.append(el('strong', x.name), el('span', x.role)); return li; }));
    parts.push(el('h2', 'Cast'), ul);
  }
  $('credits').replaceChildren(...parts);
}
async function closeMovie(){
  const m = current, id = ++run;
  setOpened(false);
  if (three) {
    showArt(null); $('trio').classList.remove('changing');
    if (!trio) return pickOne(true);
    current = null; showCount();
    return [...$('trioList').children].find(li => li.movie === m)?.querySelector('.cover').focus();
  }
  if (await present(m, id)) { showCount(); offerToSend(); $('about').focus(); }
}
$('about').onclick = () => openMovie(current);
$('back').onclick = () => { if (history.state?.opened) history.back(); else closeMovie(); };
addEventListener('popstate', () => { if (opened && !voting()) closeMovie(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && opened && !document.querySelector('dialog[open]')) $('back').click(); });
