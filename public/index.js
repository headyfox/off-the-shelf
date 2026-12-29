const FILTERS = ['genre', 'length', 'decade', 'language', 'unwatched'];

let app = null;                               // {profiles: [{id, name, label}], hasTmdbKey, services}
const lockPick = off => { $('pick').disabled = $('pickThree').disabled = off; };
const streamingOn = () => app.hasTmdbKey && app.services.length > 0;

/* ---------- library and filters ---------- */
// Trouble and progress always show. How many movies match shows only while the filters are open.
function say(text, kind = ''){
  const c = $('count');
  c.textContent = text;
  c.className = kind || 'idle';
}

let found = null, run = 0, who = null, waiting = null, current = null;      // found: how many movies match, and whether anything went wrong. current: the movie on screen
const libraryLabel = () => { const l = new Set((who === 'together' ? app.profiles : app.profiles.filter(p => p.id === who)).map(p => p.label)); return l.size === 1 ? [...l][0] : 'your libraries'; };

async function start(){
  $('retry').hidden = true;
  say('Loading your movies…', 'busy');
  try {
    app = await api('/status');
    if (!app.ready) return location.replace('setup');
    if (!app.signedIn) return toSignIn();
    $('nowLink').hidden = !app.nowPlaying;
  } catch (err) { return loadFailed(err); }
  const choices = app.profiles.map(p => [p.id, p.name]);
  if (choices.length > 1) choices.push(['together', 'Together']);
  const saved = store.get('who');
  who = choices.some(([id]) => id === saved) ? saved : choices[0][0];
  $('who').hidden = choices.length < 2;
  $('who').replaceChildren(...choices.map(([id, name]) => {
    const label = document.createElement('label'), input = document.createElement('input'), span = document.createElement('span');
    input.type = 'radio'; input.name = 'who'; input.value = id; input.checked = id === who;
    input.onchange = () => { who = id; store.set('who', id); loadPerson(); };
    span.textContent = name;
    label.append(input, span);
    return label;
  }));
  if (app.askShare) $('share').showModal();
  if (!await startVotes()) loadPerson();       // a movie waiting for your vote comes first
}

// Asked once, when there's someone else to pick with. Settings can change it later.
for (const [id, share] of [['shareYes', true], ['shareNo', false]]) $(id).onclick = async () => {
  try { await api('/me', {share}); location.reload(); } catch (err) { $('share').querySelector('.error').textContent = err.message; }
};
$('share').addEventListener('cancel', e => e.preventDefault());

function loadFailed(err){
  say(err.message, 'error');
  $('retry').hidden = false;
}

async function loadPerson(){
  const id = ++run, w = who;                  // abandons any pick for the previous person
  waiting?.abort();
  $('retry').hidden = true; $('result').hidden = true; $('filters').hidden = true; lockPick(true);
  found = current = trio = null; $('searchButton').disabled = true; $('trioList').replaceChildren(); setOpened(false);
  say('Loading movies…', 'busy');
  let choices;
  try { choices = await api('/options?who=' + w); } catch (err) { if (id === run) loadFailed(err); return; }
  if (id !== run) return;
  const group = w === 'together', two = app.profiles.length === 2, seenOptions = $('seenChoice').options;
  $('lead').textContent = group ? 'Show us' : 'Show me';
  seenOptions[0].textContent = group ? (two ? 'neither of us has seen' : 'none of us has seen') : 'I haven’t seen';
  seenOptions[1].textContent = group ? 'we may have seen' : 'I may have seen';
  setupFilters(choices);
}

function setupFilters({genres, decades, languages}){
  const on = streamingOn();
  fill('genre', 'any genre', genres.map(g => [g, g.toLowerCase()]));
  fill('decade', 'any decade', decades.map(d => [d, `the ${d}s`]));
  fill('language', 'any language', languages.map(l => [l.code, l.name])); $('languagePart').hidden = !languages.length;
  $('sourcePart').hidden = $('credit').hidden = !on; $('filters').hidden = false;
  const saved = store.get('filters.' + who) || (who === 'together' ? {unwatched: true} : store.get('filters') || {});
  for (const f of FILTERS) {
    if (f === 'unwatched') { $(f).checked = !!saved[f]; $('seenChoice').value = saved[f] ? '1' : ''; }
    else { $(f).value = saved[f] || ''; if ($(f).selectedIndex < 0) $(f).value = ''; }
  }
  const still = allPlaces().map(([id]) => id), kept = Array.isArray(saved.where) ? still.filter(id => saved.where.includes(id)) : [];      // without services that are gone
  where = kept.length && kept.length < still.length ? kept : null;
  namePlaces();
  pickOne(true);
}
$('retry').onclick = () => start();

function fill(id, any, options){
  $(id).replaceChildren(new Option(any, ''), ...options.map(([v, t]) => new Option(t, v)));
}

/* ---------- where to look: the library, and which streaming services ---------- */
// Remembered on this device with the other filters. null means everything, including services added later.
let where = null;
const allPlaces = () => [['library', libraryLabel()], ...app.services.map(x => [String(x.id), x.name])];
const wantLibrary = () => !streamingOn() || !where || where.includes('library');
const wantStreaming = () => streamingOn() && (!where || where.some(x => x !== 'library'));
const ticks = () => [...$('placesList').querySelectorAll('input')];

function namePlaces(){
  const label = libraryLabel(), some = app.services.filter(x => !where || where.includes(String(x.id)));
  const streaming = some.length === app.services.length ? 'streaming' : some.length < 3 ? some.map(x => x.name).join(' or ') : `${some.length} services`;
  $('places').textContent = !wantStreaming() ? `${label} only` : wantLibrary() ? (/ or /.test(streaming) ? `${label}, ${streaming}` : `${label} or ${streaming}`) : streaming === 'streaming' ? 'streaming only' : streaming;
}

function openPlaces(){
  $('placesList').replaceChildren(...allPlaces().map(([id, name]) => {
    const label = document.createElement('label'), input = document.createElement('input');
    input.type = 'checkbox'; input.value = id; input.checked = !where || where.includes(id);
    input.onchange = showTicks;
    label.append(input, ' ' + name);
    return label;
  }));
  const menu = $('placesMenu'), b = $('places').getBoundingClientRect();
  menu.hidden = false; $('places').setAttribute('aria-expanded', 'true');
  const above = b.top - 16, below = innerHeight - b.bottom - 16, up = above > below;
  menu.style.maxHeight = Math.max(200, up ? above : below) + 'px';
  menu.style.left = Math.max(12, Math.min(b.left, document.documentElement.clientWidth - menu.offsetWidth - 12)) + scrollX + 'px';
  menu.style.top = Math.max(8, up ? b.top + scrollY - menu.offsetHeight - 8 : b.bottom + scrollY + 8) + 'px';
  showTicks();
  $('everywhere').focus();
}
function showTicks(){
  const on = ticks().filter(x => x.checked).length;
  $('everywhere').checked = on === ticks().length; $('everywhere').indeterminate = on > 0 && on < ticks().length;
  $('placesDone').disabled = !on;
}
$('everywhere').onchange = () => { ticks().forEach(x => x.checked = $('everywhere').checked); showTicks(); };

// Picks again once, when the menu closes, so each tick doesn't use up a movie. With nothing ticked, the choice stays as it was.
function closePlaces(focus){
  if ($('placesMenu').hidden) return;
  const all = ticks(), on = all.filter(x => x.checked).map(x => x.value), before = JSON.stringify(where);
  $('placesMenu').hidden = true; $('places').setAttribute('aria-expanded', 'false');
  if (focus) $('places').focus();
  if (on.length) where = on.length === all.length ? null : on;
  if (JSON.stringify(where) !== before) { namePlaces(); remember(); pickOne(true); }
}
$('places').onclick = () => $('placesMenu').hidden ? openPlaces() : closePlaces(true);
$('placesDone').onclick = () => closePlaces(true);
$('placesMenu').onkeydown = e => { if (e.key === 'Escape') closePlaces(true); };
document.addEventListener('pointerdown', e => { if (!$('placesMenu').contains(e.target) && e.target !== $('places')) closePlaces(); });
$('placesMenu').addEventListener('focusout', e => { if (e.relatedTarget && !$('placesMenu').contains(e.relatedTarget) && e.relatedTarget !== $('places')) closePlaces(); });


function showCount(){
  const n = found.library + (found.streaming || 0), num = found.library.toLocaleString(), total = found.streaming || 0;
  lockPick(!n);
  say(found.trouble ? found.trouble + (n ? ` Choosing from ${libraryLabel()} for now.` : '') :
    found.empty && !wantStreaming() ? 'No movies found. Check that this account can see a movie library.' :
    !n ? 'No movies match. Loosen a filter.' :
    !wantStreaming() ? (n === 1 ? '1 movie to choose from' : `${num} movies to choose from`) :
    (wantLibrary() ? `${num} in ${libraryLabel()}, about ` : 'About ') + `${total.toLocaleString()}${total === 10000 ? '+' : ''} streaming`,
    found.trouble || !n ? 'error' : '');
}
$('seenChoice').onchange = () => { $('unwatched').checked = !!$('seenChoice').value; $('unwatched').dispatchEvent(new Event('change')); };

const chosen = () => ({...Object.fromEntries(FILTERS.map(k => [k, k === 'unwatched' ? $(k).checked : $(k).value])), where});
const remember = () => store.set('filters.' + who, chosen());
for (const f of FILTERS) $(f).addEventListener('change', () => {
  remember();
  pickOne(true);
});

/* ---------- picking ---------- */
// The server counts what matches and chooses. changed: the filters are new, so the old count no longer applies.
async function pickOne(changed){
  const id = ++run;
  if (opened) setOpened(false);
  waiting?.abort(); waiting = new AbortController();           // the server doesn't mark a movie as shown if nobody is waiting for it
  lockPick(true); $('retry').hidden = true; $('result').classList.add('changing'); $('trio').classList.add('changing');
  if (three && !trio) say('Picking three movies…', 'busy');
  if (changed && wantStreaming()) say('Checking your streaming services…', 'busy');
  let problem = '';
  try {
    const answer = await api('/pick', {who, filters: chosen(), ...(three && {count: 3})}, waiting.signal);
    if (id !== run) return;
    found = answer; $('searchButton').disabled = false;
    if (changed) { showCount(); lockPick(true); }
    if (three) { if (answer.movies.length && !await drawTrio(answer.movies, id)) return; }
    else if (answer.movie) {
      if (!await present(answer.movie, id)) return;
      current = answer.movie; offerToSend();
    }
    problem = answer.problem;
  } catch (err) { problem = err.message; }
  if (id !== run) return;
  $('result').classList.remove('changing'); $('trio').classList.remove('changing');
  if (found) showCount();
  if (problem) { say(problem, 'error'); lockPick(false); $('retry').hidden = three ? !!trio : !$('result').hidden; }
}
$('pick').onclick = () => pickOne();

// Shows a movie once its picture is ready. False if something else was asked for meanwhile.
async function present(m, id){
  const art = await Promise.race([loadArt(m), new Promise(r => setTimeout(r, 4000, null))]);
  if (id !== run) return false;
  show(m, art); findTrailer(m, id); offerRequest(m, id); showRatings(m, $('ratings'));
  return true;
}

/* ---------- ratings ---------- */
// IMDb and Rotten Tomatoes, through Seerr. The line keeps its place while they're looked up, and goes if there are none.
async function showRatings(m, line){
  line.movie = m; line.replaceChildren(); line.hidden = !app.hasSeerr || !m.tmdb;
  if (line.hidden) return;
  const found = m.ratings ||= await api('/ratings?tmdb=' + m.tmdb).catch(() => null);
  if (line.movie !== m) return;
  const say = (site, score) => { const s = document.createElement('span'), b = document.createElement('strong'); b.textContent = score; s.append(site + ' ', b); return s; };
  line.append(...[found?.imdb != null && say('IMDb', found.imdb.toFixed(1)), found?.rt != null && say('Rotten Tomatoes', found.rt + '%')].filter(Boolean));
  line.hidden = !line.children.length;
}

/* ---------- trailer ---------- */
let trailerId = null;
const hasTrailer = m => m.trailers.length || (m.tmdb && app.hasTmdbKey) ? api(`/trailer?ids=${m.trailers.join()}&tmdb=${m.tmdb}`).then(t => t.id, () => null) : Promise.resolve(null);
async function findTrailer(m, id){            // the button appears only once a playable trailer is found
  const found = await hasTrailer(m);
  if (id !== run || !found) return;
  trailerId = found;
  $('trailerButton').hidden = false;
}
$('trailerButton').onclick = () => playTrailer(trailerId, $('title').textContent);
function playTrailer(id, title){
  const frame = document.createElement('iframe');
  frame.title = `Trailer for ${title}`;
  frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  frame.allowFullscreen = true;
  frame.referrerPolicy = 'strict-origin-when-cross-origin';     // YouTube refuses to play (error 153) without it
  frame.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&playsinline=1`;
  $('trailerTitle').textContent = title;
  $('player').replaceChildren(frame);
  $('trailer').showModal();
}
$('trailerClose').onclick = () => $('trailer').close();
$('trailer').onclick = e => { if (e.target === $('trailer')) $('trailer').close(); };       // a click outside the window
$('trailer').addEventListener('close', () => $('player').replaceChildren());                // stops the video

// Gets the picture ready before the movie is shown. Wide screens get the wide artwork, upright ones the poster.
// With only a poster on a wide screen, it's blurred into a backdrop. Null means there's no picture at all.
async function loadPicture(m, kind){
  const address = m[kind], img = new Image();
  if (!address) return null;
  try {
    if (/^https:/.test(address)) img.src = address;
    else {
      const r = await fetch(address, {headers: sessionHeader()});
      if (!r.ok) return null;
      img.src = URL.createObjectURL(await r.blob());
    }
    img.alt = '';
    await img.decode();
    return img;
  } catch { return null; }
}
async function loadArt(m){
  const upright = innerHeight > innerWidth, first = await loadPicture(m, upright ? 'poster' : 'backdrop');
  if (first) return first;
  const other = await loadPicture(m, upright ? 'backdrop' : 'poster');
  if (other && !upright) other.className = 'soft';
  return other;
}

function showArt(img){
  const old = [...$('art').children];
  if (img) $('art').append(img);
  setTimeout(() => old.forEach(x => { if (x.src.startsWith('blob:')) URL.revokeObjectURL(x.src); x.remove(); }), img ? 650 : 0);   // after the new one has faded in
}

/* ---------- requesting with Seerr ---------- */
// Only for a movie that's nowhere you can watch it now. Picking together, only once you've both said yes.
const onTicked = m => m.services === null || m.services?.some(name => { const s = app.services.find(x => x.name === name); return !where || !s || where.includes(String(s.id)); });
let requestFor = null;
async function offerRequest(m, id){
  $('request').hidden = true;
  const together = vote || poll ? (vote || poll).state !== 'agreed' : who === 'together';
  if (!app.hasSeerr || !m.tmdb || onTicked(m) || together) return;
  const now = await api('/seerr?tmdb=' + m.tmdb).catch(() => null);
  if (id !== run || !now?.state) return;
  showRequest(now); requestFor = m;
}
function showRequest({state, waiting}){
  $('request').hidden = false;
  $('request').disabled = state !== 'none';
  $('request').textContent = state === 'available' ? 'Already in Seerr' : state === 'requested' ? (waiting ? 'Requested, waiting for approval' : 'Requested') : 'Request';
}
$('request').onclick = async () => {
  const m = requestFor, id = run;
  $('request').disabled = true; $('request').textContent = 'Requesting…';
  try { const now = await api('/seerr/request', {tmdb: m.tmdb}); if (id === run) showRequest(now); }
  catch (err) { if (id !== run) return; showRequest({state: 'none'}); say(err.message, 'error'); }
};

const lasts = min => min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`;
const notHere = () => streamingOn() ? 'not in your library or on your services' : 'not in your library';
const and = list => list.length > 2 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list.join(' and ');
function show(m, art){
  trailerId = null; $('trailerButton').hidden = true;
  showArt(art);

  const min = m.minutes, label = app.profiles[0].label, where = and(m.services || [label, ...(m.also || [])]), missing = m.services?.length === 0;
  $('title').textContent = m.title; $('title').className = m.title.length > 26 ? 'long' : '';
  $('facts').textContent = [m.year, !opened && min && lasts(min), m.rating, missing ? notHere() : m.from ? `on ${m.from}’s ${where}` : `on ${where}`,
    m.watched && (vote || who === 'together' || m.searched && others().length ? 'watched by ' + m.seenBy.join(' and ') : 'watched before')].filter(Boolean).join(', ');
  $('overview').textContent = m.overview || 'No description available.';
  $('open').textContent = missing ? 'See it on TMDB' : m.services ? 'Where to stream it' : `Open in ${label}`;
  $('open').href = m.link;
  $('result').hidden = false;
}

