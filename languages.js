// Which language each movie was made in. A library doesn't say, so TMDB is asked about each movie once and the answer is kept.
// ask(id): what TMDB says about a movie. on(): whether TMDB can be asked. gap: how long each of the four askers waits between movies, to stay within TMDB's limit.
const COMMON = ['ar', 'cn', 'da', 'de', 'en', 'es', 'fa', 'fi', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko', 'ml', 'nl', 'no', 'pl', 'pt', 'ru', 'sv', 'ta', 'te', 'th', 'tr', 'zh'];
const names = new Intl.DisplayNames(['en'], {type: 'language'});
const nameOf = code => code === 'cn' ? 'Cantonese' : code === 'zh' ? 'Mandarin' : names.of(code);      // TMDB's own codes for these two
const PAUSE = 60e3;

module.exports = ({ask, on, saved, save, gap = 100}) => {
  const known = new Map(Object.entries(saved)), waiting = new Set();          // '' when TMDB has no language for it
  let running = false, resume = 0, unsaved = 0;
  const keep = () => { if (unsaved) { unsaved = 0; save(Object.fromEntries(known)); } };

  async function look(id){
    if (known.has(id)) return known.get(id);
    let code = '';
    try { code = String((await ask(id)).original_language || ''); }
    catch (err) { if (err.from !== 404) throw err; }
    known.set(id, /^[a-z]{2}$/.test(code) && code !== 'xx' ? code : '');      // xx is a movie without words
    waiting.delete(id);
    if (++unsaved >= 200) keep();
    return known.get(id);
  }

  async function run(){
    if (running || !on() || Date.now() < resume) return;
    running = true;
    let stop = false;
    await Promise.all(Array.from({length: 4}, async () => {
      for (const id of waiting) {
        if (stop) return;
        waiting.delete(id);
        try { await look(id); } catch { waiting.add(id); stop = true; return; }
        await new Promise(r => setTimeout(r, gap).unref());
      }
    }));
    keep();
    running = false;
    if (stop) { resume = Date.now() + PAUSE; setTimeout(run, PAUSE + 100).unref(); }      // TMDB is busy or can't be reached
    else if (waiting.size) run();
  }

  return {
    // Notes each movie's language where it's known, and looks up the rest in the background.
    mark(movies){
      for (const m of movies) {
        m.language = known.get(m.tmdb) || '';
        if (/^\d{1,9}$/.test(m.tmdb) && !known.has(m.tmdb)) waiting.add(m.tmdb);
      }
      if (waiting.size) run();
      return movies;
    },
    // Whether a movie from the library turns out to be in another language. One nobody can place stays in.
    async rulesOut(m, language){
      if (!language || m.language || !/^\d{1,9}$/.test(m.tmdb) || !on()) return false;
      const code = await look(m.tmdb).catch(() => '');
      return !!code && code !== language;
    },
    choices: movies => on() ? [...new Set([...COMMON, ...movies.map(m => m.language).filter(Boolean)])].map(code => ({code, name: nameOf(code)})).sort((a, b) => a.name.localeCompare(b.name)) : [],
  };
};
