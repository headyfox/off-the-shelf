// Chooses the movie: filters, even odds, no repeats, and what's on streaming. server.js gives it the movies and a way to ask TMDB.
const {randomInt} = require('node:crypto');

const TMDB_GENRES = {Action:28, Adventure:12, Animation:16, Comedy:35, Crime:80, Documentary:99, Drama:18, Family:10751, Fantasy:14, History:36, Horror:27,
  Music:10402, Mystery:9648, Romance:10749, 'Science Fiction':878, Thriller:53, 'TV Movie':10770, War:10752, Western:37};
const GENRE_IDS = new Map([...Object.entries(TMDB_GENRES), ['Sci-Fi', 878], ['SciFi', 878], ['Musical', 10402]]);
const decadeOf = m => Math.floor((m.year || 0) / 10) * 10;

// A movie: {id, tmdb, title, year, minutes, genres, overview, rating, watched, poster, backdrop, trailers}
function fromLibrary(m){
  return {id: m.Id, tmdb: m.ProviderIds?.Tmdb ? String(m.ProviderIds.Tmdb) : '', title: m.Name || '', year: m.ProductionYear || 0, minutes: Math.round((m.RunTimeTicks || 0) / 6e8), genres: m.Genres || [],
    overview: m.Overview || '', rating: m.OfficialRating || '', watched: !!m.UserData?.Played, poster: m.ImageTags?.Primary || '', backdrop: m.BackdropImageTags?.[0] || '',
    trailers: (m.RemoteTrailers || []).map(t => /(?:youtu\.be\/|[?&]v=|\/embed\/)([\w-]{11})/.exec(t.Url)?.[1]).filter(Boolean)};
}

// One list from everyone's: [{person, movies}]. A movie counts as watched if anyone has watched it.
function combine(lists){
  const out = [], index = new Map();
  for (const {person, movies} of lists) for (const m of movies) {
    const keys = ['id:' + m.id, m.tmdb && 'tmdb:' + m.tmdb].filter(Boolean);
    let hit = keys.map(k => index.get(k)).find(Boolean);
    if (hit?.owners.has(person)) hit = index.get(keys[0]);               // two copies in one person's library are still two entries
    if (!hit) out.push(hit = {...m, watched: false, owners: new Set(), seenBy: []});
    hit.owners.add(person);
    if (m.watched) { hit.watched = true; if (!hit.seenBy.includes(person)) hit.seenBy.push(person); }
    for (const k of keys) if (!index.has(k)) index.set(k, hit);
  }
  return out;
}

// Filters come from outside, so anything unexpected counts as not set.
function cleanFilters(f){
  const number = x => { x = +x; return Number.isInteger(x) && x > 0 && x < 10000 ? x : 0; };
  f = f && typeof f === 'object' ? f : {};
  return {where: Array.isArray(f.where) ? f.where.slice(0, 101).map(String) : null, genre: typeof f.genre === 'string' ? f.genre.slice(0, 100) : '', length: number(f.length), decade: number(f.decade), language: /^[a-z]{2}$/.test(f.language) ? f.language : '', unwatched: f.unwatched === true};
}
// A movie whose language isn't known still matches.
const matches = f => m => (!f.language || !m.language || m.language === f.language) && (!f.genre || m.genres.includes(f.genre)) && (!f.length || (m.minutes > 0 && m.minutes <= f.length)) && (!f.decade || decadeOf(m) === f.decade) && (!f.unwatched || !m.watched);

// Where to look: the library, and which of the streaming services that were set up. With nothing chosen, or nothing that's still there, it's everywhere.
function places({where}, streaming){
  if (!streaming) return {library: true, streaming: null};
  const library = !where || where.includes('library'), services = streaming.services.filter(x => !where || where.includes(String(x.id)));
  if (!library && !services.length) return {library: true, streaming};
  return {library, streaming: services.length ? {...streaming, services} : null};
}

// What there is to filter by.
function options(movies, streaming){
  const genres = new Set(movies.flatMap(m => m.genres)), decades = new Set(movies.filter(m => m.year).map(decadeOf));
  if (streaming) { Object.keys(TMDB_GENRES).forEach(g => genres.add(g)); for (let d = 1920; d <= new Date().getFullYear(); d += 10) decades.add(d); }
  return {genres: [...genres].sort(), decades: [...decades].sort((a, b) => b - a)};
}

// seen is the Set of ids already shown, oldest first. Nothing repeats until everything matching has come up once.
const lastOf = seen => [...seen].at(-1);
function chooseLibrary(pool, seen){
  let left = pool.filter(m => !seen.has(m.id));
  if (!left.length) {
    const last = lastOf(seen);
    pool.forEach(m => seen.delete(m.id));
    left = pool.length > 1 ? pool.filter(m => m.id !== last) : pool;
  }
  const m = left[randomInt(left.length)];
  seen.add(m.id);
  return m;
}

/* ---------- searching by name ---------- */
// So "amelie" finds Amélie, and "spider man" finds Spider-Man.
const plain = s => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/['’.]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const bare = s => s.replace(/^(the|a|an) (?=.)/, '');
// How well a title fits what was typed: 0 is not at all. Every word typed has to start a word in the title.
function fit(title, typed){
  const t = plain(title), q = plain(typed);
  if (!q) return 0;
  if (t === q || bare(t) === bare(q)) return 4;
  if (bare(t).startsWith(bare(q))) return 3;
  const words = t.split(' ');
  return q.split(' ').every(w => words.some(x => x.startsWith(w))) ? 2 : 0;
}
// "dune 1984" means the one from 1984, but "blade runner 2049" is just a title.
const withYear = typed => { const m = /^(.+?)[\s(]+((?:18|19|20)\d\d)\)?$/.exec(typed.trim()); return m && {name: m[1], year: +m[2]}; };
function searchLibrary(movies, typed){
  const y = withYear(typed);
  return movies.map(m => ({m, fits: Math.max(fit(m.title, typed), y && m.year === y.year ? fit(m.title, y.name) : 0)})).filter(x => x.fits).sort((a, b) => b.fits - a.fits || b.m.year - a.m.year);
}

/* ---------- streaming ---------- */
const KEEP = 3600e3;
module.exports = tmdb => {
  const catalogs = new Map();                 // what TMDB said for each set of filters, kept for an hour
  const ask = (route, params) => tmdb(route, new URLSearchParams(params));

  function query(f, {region, services}){
    const q = {watch_region: region, with_watch_providers: services.map(x => x.id).join('|'), with_watch_monetization_types: 'flatrate|free|ads',
      include_adult: false, 'vote_count.gte': 50, sort_by: 'popularity.desc'};
    if (f.genre) { q.with_genres = GENRE_IDS.get(f.genre); if (!q.with_genres) return null; }
    if (f.length) { q['with_runtime.gte'] = 1; q['with_runtime.lte'] = f.length; }
    if (f.decade) { q['primary_release_date.gte'] = `${f.decade}-01-01`; q['primary_release_date.lte'] = `${f.decade + 9}-12-31`; }
    if (f.language) q.with_original_language = f.language;
    return q;
  }

  const fromTmdb = m => ({id: 'tmdb-' + m.id, tmdb: String(m.id), title: m.title, year: +(m.release_date || '').slice(0, 4) || 0, overview: m.overview || '', poster: m.poster_path || '', backdrop: m.backdrop_path || '', trailers: [], watched: false});

  function catalogPage(c, n){
    if (!c.pages.has(n)) {
      const p = ask('/discover/movie', {...c.query, page: n}).then(d => { c.total = Math.min(d.total_results, 10000); return d.results.map(fromTmdb); });
      c.pages.set(n, p);
      p.catch(() => c.pages.delete(n));
    }
    return c.pages.get(n);
  }

  async function catalog(f, stream){
    const q = query(f, stream), key = JSON.stringify(q);
    if (!q) return {total: 0};
    let c = catalogs.get(key);
    if (!c || c.until < Date.now()) {
      if (catalogs.size >= 200) catalogs.clear();
      catalogs.set(key, c = {query: q, stream, total: 0, pages: new Map(), rejected: new Set(), until: Date.now() + KEEP});
    }
    await catalogPage(c, 1);
    return c;
  }

  // Everything about one movie. services: which of yours have it, not counting any that only rent it.
  async function lookAt(m, {region, services}){
    const d = await ask('/movie/' + m.tmdb, {append_to_response: 'watch/providers,release_dates'});
    m = {...fromTmdb({...d, id: m.tmdb}), ...m};
    const here = d['watch/providers']?.results?.[region] || {}, mine = new Set(services.map(x => x.id));
    const on = [...new Set(['flatrate', 'free', 'ads'].flatMap(k => here[k] || []).filter(x => mine.has(x.provider_id)).map(x => x.provider_name))];
    const rating = d.release_dates?.results?.find(x => x.iso_3166_1 === region)?.release_dates.map(x => x.certification).find(Boolean) || '';
    return {...m, minutes: d.runtime || 0, genres: (d.genres || []).map(g => g.name), rating, services: on, link: on.length && here.link || `https://www.themoviedb.org/movie/${m.tmdb}${on.length ? '/watch?locale=' + region : ''}`};
  }
  // TMDB can match a movie that your service only rents, so check each pick before showing it.
  const verify = async (m, stream) => { const full = await lookAt(m, stream); return full.services.length ? full : null; };

  // What TMDB finds for a name, best first, with which of your services have each one. Kept for an hour, because people type and delete.
  const searches = new Map(), kept = new Map();
  const remember = (map, key, most, make) => {
    let x = map.get(key);
    if (!x || x.until < Date.now()) {
      if (map.size >= most) map.clear();
      map.set(key, x = {until: Date.now() + KEEP, value: make()});
      x.value.catch(() => { if (map.get(key) === x) map.delete(key); });
    }
    return x.value;
  };
  async function search(typed, stream){
    const ids = stream.region + stream.services.map(x => x.id), find = q => remember(searches, JSON.stringify(q), 500, async () => (await ask('/search/movie', {include_adult: false, ...q})).results.map(fromTmdb));
    const y = withYear(typed);
    let results = await find({query: plain(typed)});
    if (y && !results.some(m => fit(m.title, typed) > 2)) results = [...await find({query: plain(y.name), year: y.year}), ...results];
    results = [...new Map(results.map(m => [m.id, m])).values()].slice(0, 12);
    return Promise.all(results.map(async m => ({m: await remember(kept, ids + ' ' + m.id, 2000, () => lookAt(m, stream)), fits: Math.max(1, fit(m.title, typed), y && m.year === y.year ? fit(m.title, y.name) : 0)})));
  }

  // skip: TMDB ids to leave out. gone: true once nobody is waiting for the answer, so nothing is marked as shown for them.
  async function chooseStreaming(c, seen, skip, gone){
    const usable = m => m && !c.rejected.has(m.id) && !skip.has(m.tmdb);
    const accept = async m => {
      const full = await verify(m, c.stream);
      if (!full) c.rejected.add(m.id); else if (!gone()) seen.add(m.id);
      return full;
    };
    if (c.total > 400) {
      for (let i = 0, checks = 0; i < 80 && checks < 20 && !gone(); i++) {
        const n = randomInt(c.total), m = (await catalogPage(c, Math.floor(n / 20) + 1))[n % 20];
        if (!usable(m) || seen.has(m.id)) continue;
        checks++;
        const full = await accept(m);
        if (full) return full;
      }
      return null;
    }
    const pages = await Promise.all(Array.from({length: Math.ceil(c.total / 20)}, (_, i) => catalogPage(c, i + 1)));
    const all = [...new Map(pages.flat().map(m => [m.id, m])).values()].filter(usable), last = lastOf(seen);
    for (const again of [false, true]) {
      if (again && !gone()) all.forEach(m => seen.delete(m.id));
      const left = all.filter(m => !seen.has(m.id) && !(again && all.length > 1 && m.id === last));
      while (left.length && !gone()) {
        const full = await accept(left.splice(randomInt(left.length), 1)[0]);
        if (full) return full;
      }
    }
    return null;
  }

  // A coin flip between the library and streaming, then even odds within it.
  // both: whether the library is being searched too, so its movies shouldn't also come up as streaming ones. not: more TMDB ids to leave out.
  async function choose({movies, pool, both, not = [], catalog: c, filters, seen, gone = () => false}){
    const library = pool.length > 0;
    if (c?.total && (!library || randomInt(2))) {
      const skip = new Set([...not, ...movies.filter(m => m.tmdb && (both || (filters.unwatched && m.watched))).map(m => m.tmdb)]);
      const m = await chooseStreaming(c, seen, skip, gone);
      if (m || !library) return m;
    }
    return library && !gone() ? chooseLibrary(pool, seen) : null;
  }

  // One movie by its TMDB id, if it's on these services.
  const onStreaming = (id, stream) => verify({tmdb: id}, stream);

  return {catalog, choose, onStreaming, details: (id, stream) => lookAt({tmdb: id}, stream), search};
};
Object.assign(module.exports, {fit, fromLibrary, combine, cleanFilters, matches, places, options, chooseLibrary, searchLibrary});
