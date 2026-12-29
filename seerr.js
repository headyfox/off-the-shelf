// Seerr: asking for movies that aren't in the library yet. Each request is made as the person's own Seerr account,
// so Seerr's own rules apply to it, such as approval and how many each person can ask for.
// get(): {url, key}, or null when it isn't connected. Fail: the server's error.

const AVAILABLE = [4, 5], ON_ITS_WAY = [2, 3];          // Seerr's media states: 4 partly there, 5 there, 2 pending, 3 processing
const PENDING = 1;                                      // a request still waiting for approval

module.exports = ({get, Fail}) => {
  const users = {list: null, at: 0}, states = new Map();

  async function ask(route, {key, url, as, body} = {}, timeout = 15000){
    const s = url ? {url, key} : get();
    if (!s) throw new Fail(400, 'Seerr isn’t connected.');
    let r;
    try {
      r = await fetch(`${s.url}/api/v1${route}`, {method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: {...(s.key && {'X-Api-Key': s.key}), Accept: 'application/json', ...(as && {'X-Api-User': String(as)}), ...(body && {'Content-Type': 'application/json'})},
        body: body && JSON.stringify(body)});
    } catch (err) { throw new Fail(502, reach(err, s.url)); }
    const data = await r.json().catch(() => null);
    return {status: r.status, data};
  }
  function reach(err, url){
    const code = err.cause?.code || err.code || err.name || '', host = new URL(url).hostname;
    if (['localhost', '127.0.0.1', '[::1]'].includes(host)) return 'Inside a container, “localhost” means the container itself. Use Seerr’s network address instead, such as 192.168.1.50:5055.';
    if (/ENOTFOUND|EAI_AGAIN/.test(code)) return `Can’t find a device called ${host}. Try its IP address instead, such as 192.168.1.50:5055.`;
    if (/ECONNREFUSED/.test(code)) return `${host} is there, but nothing answered on that port. Seerr normally uses 5055.`;
    if (/TimeoutError|ABORT/i.test(code)) return `Seerr at ${host} didn’t answer in time.`;
    return `Can’t reach Seerr at ${url}. Check the address, and that Seerr is running.`;
  }

  // Before saving: is it Seerr, and does the key work?
  async function check(url, key){
    const about = await ask('/status', {url, key: ''});
    if (about.status !== 200 || typeof about.data?.version !== 'string') throw new Fail(400, 'Something answered at that address, but it isn’t Seerr. Check the port, which is normally 5055.');
    const {status, data} = await ask('/settings/main', {url, key});
    if (status === 401 || status === 403) throw new Fail(400, 'Seerr didn’t accept that API key. Copy it again from Seerr’s Settings > General.');
    if (status !== 200 || !data || (typeof data.apiKey !== 'string' && !('applicationTitle' in data))) throw new Fail(400, 'Something answered at that address, but it isn’t Seerr. Check the port, which is normally 5055.');
    users.list = null; states.clear();
  }

  // Who someone is in Seerr. Seerr knows people by the same Jellyfin, Emby or Plex account they sign in here with.
  const plain = x => String(x ?? '').trim().toLowerCase().replace(/-/g, '');
  async function seerrUser(p, again = true){
    if (!users.list || Date.now() - users.at > 5 * 60000) {
      const {status, data} = await ask('/user?take=1000&skip=0');
      if (status !== 200 || !Array.isArray(data?.results)) throw new Fail(502, 'Seerr wouldn’t say who its users are. Check that the API key is still right.');
      users.list = data.results; users.at = Date.now();
    }
    const id = plain(p.userId), name = plain(p.user);
    const found = (id && users.list.find(u => [u.jellyfinUserId, u.plexId].some(x => x != null && plain(x) === id)))
      || (name && users.list.find(u => [u.jellyfinUsername, u.plexUsername, u.username, u.email].some(x => x && plain(x) === name)));
    if (!found && again) { users.list = null; return seerrUser(p, false); }      // they may have only just been added
    return found || null;
  }

  // available, requested (waiting: still needs approval), or none. Kept for a minute.
  async function state(tmdb, fresh){
    const known = states.get(tmdb);
    if (known && !fresh && Date.now() - known.at < 60000) return known.state;
    const {status, data} = await ask(`/movie/${tmdb}`);
    if (status === 404) return {state: 'none'};
    if (status !== 200 || !data) throw new Fail(502, 'Seerr couldn’t look that movie up.');
    const info = data.mediaInfo || {}, open = (info.requests || []).filter(r => r.status === PENDING || r.status === 2);
    const now = AVAILABLE.includes(info.status) ? {state: 'available'} : ON_ITS_WAY.includes(info.status) || open.length ? {state: 'requested', waiting: open.length > 0 && open.every(r => r.status === PENDING)} : {state: 'none'};
    if (states.size > 2000) states.clear();
    states.set(tmdb, {state: now, at: Date.now()});
    return now;
  }

  async function request(tmdb, p){
    const user = await seerrUser(p);
    if (!user) throw new Fail(403, `Seerr doesn’t have an account for ${p.name}. Sign in to Seerr once with the same account, or ask whoever runs it to add you.`);
    const {status, data} = await ask('/request', {as: user.id, body: {mediaType: 'movie', mediaId: Number(tmdb)}}, 30000);
    if (status === 201) {
      const now = {state: 'requested', waiting: data?.status === PENDING};
      states.set(tmdb, {state: now, at: Date.now()});
      return now;
    }
    if (status === 409) return state(tmdb, true);           // someone asked for it already
    if (status === 401) throw new Fail(502, 'Seerr didn’t accept the API key. An administrator can check it in Settings.');
    const said = typeof data?.message === 'string' ? data.message.slice(0, 200) : '';
    throw new Fail(status === 403 ? 403 : 502, said ? `Seerr said: ${said}` : 'Seerr couldn’t make the request. Try again later.');
  }

  // A movie for search and voting, when nothing else has it.
  async function movie(tmdb){
    const {status, data: d} = await ask(`/movie/${tmdb}`);
    if (status !== 200 || !d?.title) return null;
    const trailers = (d.relatedVideos || []).filter(v => v.site === 'YouTube' && v.type === 'Trailer' && /^[\w-]{11}$/.test(v.key || '')).map(v => v.key).slice(0, 3);
    return fromSeerr(d, trailers);
  }
  const fromSeerr = (d, trailers = []) => ({
    id: `tmdb-${d.id}`, tmdb: String(d.id), title: String(d.title), year: +String(d.releaseDate || '').slice(0, 4) || null, minutes: d.runtime || 0, rating: '',
    overview: d.overview || '', trailers, services: [], link: `https://www.themoviedb.org/movie/${d.id}`,
    poster: d.posterPath || null, backdrop: d.backdropPath || null,          // TMDB's own paths, as for streaming movies
  });
  async function search(typed){
    const {status, data} = await ask(`/search?query=${encodeURIComponent(typed)}&page=1`);
    if (status !== 200 || !Array.isArray(data?.results)) throw new Fail(502, 'Seerr couldn’t search right now.');
    return data.results.filter(r => r.mediaType === 'movie' && Number.isInteger(r.id) && r.title).slice(0, 12).map(r => fromSeerr(r));
  }

  // Everything Seerr has about a movie, which includes TMDB's cast and crew
  async function details(tmdb){
    const {status, data} = await ask(`/movie/${tmdb}`);
    return status === 200 && data ? data : {};
  }

  // {imdb, rt}: IMDb out of 10 and Rotten Tomatoes' critics out of 100, or null for one that isn't known
  async function ratings(tmdb){
    const {status, data} = await ask(`/movie/${tmdb}/ratingscombined`);
    if (status === 404) return {imdb: null, rt: null};
    if (status !== 200 || !data) throw new Fail(502, 'Seerr couldn’t look up the ratings.');
    const imdb = data.imdb?.criticsScore, rt = data.rt?.criticsScore;
    return {imdb: imdb > 0 && imdb <= 10 ? Math.round(imdb * 10) / 10 : null, rt: Number.isFinite(rt) && rt >= 0 && rt <= 100 ? Math.round(rt) : null};
  }

  return {check, state, request, movie, search, details, ratings};
};
