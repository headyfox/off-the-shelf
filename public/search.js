// Finding a movie by name. The one you choose takes the place of the picked one, so everything else works the same.
let asking = null, typing = 0, lastSearch = '';

const searchSays = text => { $('searchSays').textContent = text; };
$('searchButton').onclick = () => { $('search').showModal(); $('searchText').select(); };
$('searchClose').onclick = () => $('search').close();
$('searchText').oninput = () => { clearTimeout(typing); typing = setTimeout(searchNow, 300); };
$('searchForm').onsubmit = e => { e.preventDefault(); clearTimeout(typing); searchNow(); };

async function searchNow(){
  const q = $('searchText').value.trim();
  if (q === lastSearch) return;
  lastSearch = q;
  asking?.abort();
  if (q.length < 2) { $('searchResults').replaceChildren(); searchSays(''); return; }
  const mine = asking = new AbortController();
  searchSays('Searching…');
  try {
    const {movies, trouble} = await api('/search?q=' + encodeURIComponent(q), null, mine.signal);
    if (mine !== asking) return;
    $('searchResults').replaceChildren(...movies.map(m => resultRow(m)));
    $('search').scrollTop = 0;
    searchSays(trouble ? `${trouble} Showing ${libraryLabel()} only.` : movies.length ? '' : `Nothing found for “${q}”. Check the spelling, or try fewer words.`);
  } catch (err) {
    if (mine !== asking || mine.signal.aborted) return;
    lastSearch = '';                          // so pressing Enter tries again
    $('searchResults').replaceChildren(); searchSays(err.message);
  }
}

// Also used for choosing between options.
function resultRow(m, choose = () => { $('search').close(); showFound({...m, searched: true}); }){
  const li = document.createElement('li'), b = document.createElement('button'), box = document.createElement('div'), title = document.createElement('strong'), where = document.createElement('small'), poster = document.createElement('span');
  const missing = m.services?.length === 0, places = and(m.services || [libraryLabel(), ...(m.also || [])]);
  b.type = 'button'; b.className = missing ? 'result missing' : 'result'; poster.className = 'thumb-poster';
  title.textContent = m.title + (m.year ? ` (${m.year})` : '');
  where.textContent = [missing ? notHere().replace(/^n/, 'N') : m.from ? `On ${m.from}’s ${places}` : `On ${places}`, m.watched && (others().length ? `watched by ${and(m.seenBy)}` : 'watched before')].filter(Boolean).join(', ');
  box.append(title, where); b.append(poster, box); li.append(b);
  b.onclick = choose;
  if (m.poster) loadPicture({poster: /^https:/.test(m.poster) ? m.poster.replace('/w780/', '/w185/') : m.poster + '&small'}, 'poster').then(img => { if (img) poster.append(img); });
  return li;
}

async function showFound(m){
  const id = ++run;
  waiting?.abort();
  if (three) { showCount(); lockPick(false); return openMovie(m); }
  if (opened) setOpened(false);
  lockPick(true); $('result').classList.add('changing');
  if (!await present(m, id)) return;
  current = m;
  $('result').classList.remove('changing');
  showCount(); lockPick(false); offerToSend();
}
