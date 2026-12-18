const FILTERS = ['source', 'genre', 'length', 'decade', 'unwatched'];

/* ---------- this app's server ---------- */
let app = null;                               // {profiles: [{id, name, label, itemLink}], hasTmdbKey, region, services}
async function fetchMovies(person){
  const all = [];
  for (;;) {
    const page = await api(`/movies?who=${person.id}&start=${all.length}`);
    all.push(...page.Items);
    if (!page.Items.length || all.length >= page.TotalRecordCount) break;
  }
  return all.map(m => ({...m, from: person, seenBy: m.UserData?.Played ? [person.name] : []}));
}

// One list for everyone: a movie counts as watched if anyone has watched it.
function combine(lists){
  const out = [], index = new Map();
  for (const m of lists.flat()) {
    const keys = [`${m.from.serverId}:${m.Id}`, m.ProviderIds?.Tmdb && 'tmdb:' + m.ProviderIds.Tmdb].filter(Boolean);
    let hit = keys.map(k => index.get(k)).find(Boolean);
    // two copies in one person's library are still two entries
    if (hit && hit.owners.has(m.from.id)) hit = keys[0] && index.get(keys[0]);
    if (hit) { hit.owners.add(m.from.id); hit.seenBy.push(...m.seenBy.filter(n => !hit.seenBy.includes(n))); if (hit.seenBy.length) hit.UserData = {Played: true}; }
    else out.push(hit = {...m, seenBy: [...m.seenBy], owners: new Set([m.from.id])});
    for (const k of keys) if (!index.has(k)) index.set(k, hit);
  }
  return out;
}

/* ---------- movies already shown, remembered for each person on the server ---------- */
const seen = {
  ids: new Set(), who: null, add_: new Set(), remove_: new Set(), timer: 0,
  has(id){ return this.ids.has(id); },
  add(id){ this.ids.add(id); this.remove_.delete(id); this.add_.add(id); this.later(); },
  delete(id){ if (this.ids.delete(id)) { this.add_.delete(id); this.remove_.add(id); this.later(); } },
  later(){ clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 300); },
  flush(){
    clearTimeout(this.timer);
    if (!this.add_.size && !this.remove_.size) return;
    api('/shown', {who: this.who, add: [...this.add_], remove: [...this.remove_]}).catch(() => {});   // only costs a possible repeat
    this.add_.clear(); this.remove_.clear();
  },
  load(who, ids){ this.flush(); this.who = who; this.ids = new Set(ids); },
};

/* ---------- streaming (TMDB) ---------- */
const TMDB_GENRES = {Action:28, Adventure:12, Animation:16, Comedy:35, Crime:80, Documentary:99, Drama:18, Family:10751, Fantasy:14, History:36, Horror:27,
  Music:10402, Mystery:9648, Romance:10749, 'Science Fiction':878, Thriller:53, 'TV Movie':10770, War:10752, Western:37};
const GENRE_ALIASES = {'Sci-Fi':878, 'SciFi':878, Musical:10402};
let stream = {region: 'US', services: []}, catalog = null, catalogError = '', rejected = new Set();
const streamingOn = () => stream.services.length > 0;
const tmdb = (path, params = {}) => api('/tmdb' + path + '?' + new URLSearchParams(params));

function catalogQuery(){
  const genre = $('genre').value, max = $('length').value, decade = +$('decade').value;
  const q = {watch_region: stream.region, with_watch_providers: stream.services.map(x => x.id).join('|'), with_watch_monetization_types: 'flatrate|free|ads',
    include_adult: false, 'vote_count.gte': 50, sort_by: 'popularity.desc'};
  if (genre) { q.with_genres = TMDB_GENRES[genre] || GENRE_ALIASES[genre]; if (!q.with_genres) return null; }
  if (max) { q['with_runtime.gte'] = 1; q['with_runtime.lte'] = max; }
  if (decade) { q['primary_release_date.gte'] = `${decade}-01-01`; q['primary_release_date.lte'] = `${decade + 9}-12-31`; }
  return q;
}

const fromTmdb = m => ({Id: 'tmdb-' + m.id, tmdb: m.id, Name: m.title, ProductionYear: +(m.release_date || '').slice(0, 4) || 0,
  Overview: m.overview, CommunityRating: m.vote_average, posterPath: m.poster_path, backdropPath: m.backdrop_path});

function catalogPage(c, n){
  if (!c.pages.has(n)) {
    const p = tmdb('/discover/movie', {...c.query, page: n}).then(d => { c.total = Math.min(d.total_results, 10000); return d.results.map(fromTmdb); });
    c.pages.set(n, p);
    p.catch(() => c.pages.delete(n));
  }
  return c.pages.get(n);
}

async function loadCatalog(){
  const query = catalogQuery(), c = {query, total: 0, pages: new Map()};
  if (query) await catalogPage(c, 1);
  return c;
}

// TMDB can match a movie that your service only rents, so check each pick before showing it.
async function verify(m){
  const d = await tmdb('/movie/' + m.tmdb, {append_to_response: 'watch/providers,release_dates'});
  const here = d['watch/providers']?.results?.[stream.region] || {}, mine = new Set(stream.services.map(x => x.id));
  const on = [...new Set(['flatrate', 'free', 'ads'].flatMap(k => here[k] || []).filter(x => mine.has(x.provider_id)).map(x => x.provider_name))];
  if (!on.length) return null;
  const cert = d.release_dates?.results?.find(x => x.iso_3166_1 === stream.region)?.release_dates.map(x => x.certification).find(Boolean);
  return {...m, RunTimeTicks: (d.runtime || 0) * 6e8, Genres: d.genres.map(g => g.name), OfficialRating: cert, services: on,
    link: here.link || `https://www.themoviedb.org/movie/${m.tmdb}/watch?locale=${stream.region}`};
}

async function chooseStreaming(c, both){
  const skip = new Set(movies.filter(m => both || ($('unwatched').checked && m.UserData?.Played)).map(m => String(m.ProviderIds?.Tmdb)));
  const usable = m => m && !rejected.has(m.Id) && !skip.has(String(m.tmdb));
  const accept = async m => {
    const full = await verify(m);
    if (!full) { rejected.add(m.Id); return null; }
    seen.add(full.Id); lastId = full.Id;
    return full;
  };
  if (c.total > 400) {
    for (let i = 0, checks = 0; i < 80 && checks < 20; i++) {
      const n = randomInt(c.total), m = (await catalogPage(c, Math.floor(n / 20) + 1))[n % 20];
      if (!usable(m) || seen.has(m.Id)) continue;
      checks++;
      const full = await accept(m);
      if (full) return full;
    }
    return null;
  }
  const pages = await Promise.all(Array.from({length: Math.ceil(c.total / 20)}, (_, i) => catalogPage(c, i + 1)));
  const all = [...new Map(pages.flat().map(m => [m.Id, m])).values()].filter(usable);
  for (const again of [false, true]) {
    if (again) all.forEach(m => seen.delete(m.Id));
    const left = all.filter(m => !seen.has(m.Id) && !(again && all.length > 1 && m.Id === lastId));
    while (left.length) {
      const full = await accept(left.splice(randomInt(left.length), 1)[0]);
      if (full) return full;
    }
  }
  return null;
}

/* ---------- library and filters ---------- */
// Trouble and progress always show. How many movies match shows only while the filters are open.
function say(text, kind = ''){
  const c = $('count');
  c.textContent = text;
  c.className = kind || 'idle';
}

let movies = [], pool = [], run = 0, lastId = null, who = null, switching = 0;
const libraryLabel = () => { const l = new Set((who === 'together' ? app.profiles : app.profiles.filter(p => p.id === who)).map(p => p.label)); return l.size === 1 ? [...l][0] : 'your libraries'; };
const minutes = m => m.RunTimeTicks ? Math.round(m.RunTimeTicks / 6e8) : 0;

async function start(){
  $('retry').hidden = true;
  say('Loading your movies…', 'busy');
  try {
    app = await api('/status');
    if (!app.ready) return location.replace('setup');
    if (!app.signedIn) return toSignIn();
    stream = {region: app.region, services: app.hasTmdbKey ? app.services : []};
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
  loadPerson();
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
  const mine = ++switching, w = who;
  run++; lookup++;                            // abandon any pick or lookup for the previous person
  $('retry').hidden = true; $('result').hidden = true; $('filters').hidden = true; $('pick').disabled = true;
  lastId = null; movies = []; pool = [];
  say('Loading movies…', 'busy');
  try {
    const people = app.profiles.filter(p => w === 'together' || p.id === w);
    const [ids, ...lists] = await Promise.all([api('/shown?who=' + w), ...people.map(fetchMovies)]);
    if (mine !== switching) return;
    seen.load(w, ids);
    movies = w === 'together' ? combine(lists) : lists[0];
  } catch (err) {
    if (mine === switching) loadFailed(err);
    return;
  }
  const label = libraryLabel(), group = w === 'together', two = app.profiles.length === 2, seenOptions = $('seenChoice').options;
  $('lead').textContent = group ? 'Show us' : 'Show me';
  seenOptions[0].textContent = group ? (two ? 'neither of us has seen' : 'none of us has seen') : 'I haven’t seen';
  seenOptions[1].textContent = group ? 'we may have seen' : 'I may have seen';
  $('both').textContent = `${label} or streaming`; $('only').textContent = `${label} only`;
  setupFilters();
}

function setupFilters(){
  const on = streamingOn(), thisYear = new Date().getFullYear();
  const genres = new Set(movies.flatMap(m => m.Genres || [])), decades = new Set(movies.filter(m => m.ProductionYear).map(m => Math.floor(m.ProductionYear / 10) * 10));
  if (on) { Object.keys(TMDB_GENRES).forEach(g => genres.add(g)); for (let d = 1920; d <= thisYear; d += 10) decades.add(d); }
  fill('genre', 'any genre', [...genres].sort().map(g => [g, g.toLowerCase()]));
  fill('decade', 'any decade', [...decades].sort((a, b) => b - a).map(d => [d, `the ${d}s`]));
  $('sourcePart').hidden = $('credit').hidden = !on; $('filters').hidden = false;
  const saved = store.get('filters.' + who) || (who === 'together' ? {unwatched: true} : store.get('filters') || {});
  for (const f of FILTERS) {
    if (f === 'unwatched') { $(f).checked = !!saved[f]; $('seenChoice').value = saved[f] ? '1' : ''; }
    else { $(f).value = saved[f] || ''; if ($(f).selectedIndex < 0) $(f).value = ''; }
  }
  applyFilters();
}
$('retry').onclick = () => start();

function fill(id, any, options){
  $(id).replaceChildren(new Option(any, ''), ...options.map(([v, t]) => new Option(t, v)));
}

function applyFilters(){
  const genre = $('genre').value, max = +$('length').value, decade = +$('decade').value, fresh = $('unwatched').checked;
  pool = movies.filter(m =>
    (!genre || (m.Genres || []).includes(genre)) &&
    (!max || (minutes(m) > 0 && minutes(m) <= max)) &&
    (!decade || Math.floor((m.ProductionYear || 0) / 10) * 10 === decade) &&
    (!fresh || !m.UserData?.Played));
  updateCatalog();
}

const wantLibrary = () => !streamingOn() || $('source').value !== 'streaming';
const wantStreaming = () => streamingOn() && $('source').value !== 'library';
const available = () => (wantLibrary() ? pool.length : 0) + (wantStreaming() && catalog ? catalog.total : 0);

let lookup = 0;
async function updateCatalog(){
  const id = ++lookup;
  catalog = null; catalogError = '';
  $('retry').hidden = true;
  if (wantStreaming()) {
    $('pick').disabled = true;
    say('Checking your streaming services…', 'busy');
    try {
      const c = await loadCatalog();
      if (id !== lookup) return;
      catalog = c;
    } catch (err) {
      if (id !== lookup) return;
      catalogError = err.message;
    }
  }
  showCount();
  if (available()) pickOne(); else if ($('result').hidden) openFilters(true);
}

function showCount(){
  const n = available(), num = pool.length.toLocaleString();
  $('pick').disabled = !n;
  say(catalogError ? catalogError + (n ? ` Choosing from ${libraryLabel()} for now.` : '') :
    !movies.length && !wantStreaming() ? 'No movies found. Check that this account can see a movie library.' :
    !n ? 'No movies match. Loosen a filter.' :
    !wantStreaming() ? (n === 1 ? '1 movie to choose from' : `${num} movies to choose from`) :
    (wantLibrary() ? `${num} in ${libraryLabel()}, about ` : 'About ') + `${catalog.total.toLocaleString()}${catalog.total === 10000 ? '+' : ''} streaming`,
    catalogError || !n ? 'error' : '');
}
const openFilters = () => {};                  // the filters are a sentence that's always there
$('seenChoice').onchange = () => { $('unwatched').checked = !!$('seenChoice').value; $('unwatched').dispatchEvent(new Event('change')); };

for (const f of FILTERS) $(f).addEventListener('change', () => {
  store.set('filters.' + who, Object.fromEntries(FILTERS.map(k => [k, k === 'unwatched' ? $(k).checked : $(k).value])));
  applyFilters();
});

/* ---------- picking ---------- */
function randomInt(n){                        // even odds for every movie
  const limit = Math.floor(2 ** 32 / n) * n, a = new Uint32Array(1);
  do crypto.getRandomValues(a); while (a[0] >= limit);
  return a[0] % n;
}
const sample = list => list[randomInt(list.length)];

function choose(){                            // no repeats until everything matching has come up once
  let left = pool.filter(m => !seen.has(m.Id));
  if (!left.length) {
    pool.forEach(m => seen.delete(m.Id));
    left = pool.length > 1 ? pool.filter(m => m.Id !== lastId) : pool;
  }
  const m = sample(left);
  seen.add(m.Id); lastId = m.Id;
  return m;
}

async function chooseAny(){                   // a coin flip between your library and streaming, then even odds within it
  const jelly = wantLibrary() && pool.length, c = wantStreaming() && catalog?.total ? catalog : null;
  if (c && (!jelly || randomInt(2))) {
    const m = await chooseStreaming(c, wantLibrary());
    if (m || !jelly) return m;
  }
  return choose();
}

async function pickOne(){
  const id = ++run;
  $('pick').disabled = true; $('result').classList.add('changing');
  let movie, problem = 'Nothing on your services matches. Loosen a filter.';
  try {
    movie = await chooseAny();
    if (movie && id === run) {
      const art = await Promise.race([loadArt(movie), new Promise(r => setTimeout(r, 4000, null))]);
      if (id === run) { show(movie, art); findTrailer(movie, id); }
    }
  } catch (err) { problem = err.message; }
  if (id !== run) return;
  $('result').classList.remove('changing');
  showCount();
  if (!movie) { say(problem, 'error'); if ($('result').hidden) openFilters(true); }
}
$('pick').onclick = pickOne;

/* ---------- trailer ---------- */
let trailerId = null;
async function findTrailer(m, id){            // the button appears only once a playable trailer is found
  const ids = (m.RemoteTrailers || []).map(t => /(?:youtu\.be\/|[?&]v=|\/embed\/)([\w-]{11})/.exec(t.Url)?.[1]).filter(Boolean);
  const tmdbId = m.tmdb || m.ProviderIds?.Tmdb || '';
  if (!ids.length && !(tmdbId && app.hasTmdbKey)) return;
  const found = await api(`/trailer?ids=${ids.join()}&tmdb=${tmdbId}`).catch(() => null);
  if (id !== run || !found?.id) return;
  trailerId = found.id;
  $('trailerButton').hidden = false;
}
$('trailerButton').onclick = () => {
  const frame = document.createElement('iframe');
  frame.title = `Trailer for ${$('title').textContent}`;
  frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  frame.allowFullscreen = true;
  frame.referrerPolicy = 'strict-origin-when-cross-origin';     // YouTube refuses to play (error 153) without it
  frame.src = `https://www.youtube-nocookie.com/embed/${trailerId}?autoplay=1&rel=0&playsinline=1`;
  $('trailerTitle').textContent = $('title').textContent;
  $('player').replaceChildren(frame);
  $('trailer').showModal();
};
$('trailerClose').onclick = () => $('trailer').close();
$('trailer').onclick = e => { if (e.target === $('trailer')) $('trailer').close(); };       // a click outside the window
$('trailer').addEventListener('close', () => $('player').replaceChildren());                // stops the video

// Gets the picture ready before the movie is shown. Wide screens get the wide artwork, upright ones the poster.
// With only a poster on a wide screen, it's blurred into a backdrop. Null means there's no picture at all.
async function loadPicture(m, kind){
  const path = kind === 'backdrop' ? m.backdropPath : m.posterPath, tag = kind === 'backdrop' ? m.BackdropImageTags?.[0] : m.ImageTags?.Primary, img = new Image();
  try {
    if (path) img.src = `https://image.tmdb.org/t/p/${kind === 'backdrop' ? 'w1280' : 'w780'}${path}`;
    else if (tag) {
      const r = await fetch(`api/${kind}/${m.from.id}/${m.Id}?tag=${encodeURIComponent(tag)}`, {headers: sessionHeader()});
      if (!r.ok) return null;
      img.src = URL.createObjectURL(await r.blob());
    } else return null;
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

function show(m, art){
  trailerId = null; $('trailerButton').hidden = true;
  showArt(art);

  const min = minutes(m), h = Math.floor(min / 60), where = m.services ? m.services.join(' and ') : m.from.label;
  const others = m.owners && m.owners.size < app.profiles.length;       // only some of the people watching have it
  $('title').textContent = m.Name; $('title').className = m.Name.length > 26 ? 'long' : '';
  $('facts').textContent = [m.ProductionYear, min && (h ? `${h}h ${min % 60}m` : `${min}m`), m.OfficialRating, others ? `on ${m.from.name}’s ${where}` : `on ${where}`,
    m.UserData?.Played && (who === 'together' ? 'watched by ' + m.seenBy.join(' and ') : 'watched before')].filter(Boolean).join(', ');
  $('overview').textContent = m.Overview || 'No description available.';
  $('open').textContent = m.services ? 'Where to stream it' : `Open in ${m.from.label}`;
  $('open').href = m.services ? m.link : m.from.itemLink.replace('{id}', m.Id);
  $('result').hidden = false;
}

start();
