// What people are watching now. Asks again every few seconds while the page is on screen.
const EVERY = 5000, cards = new Map();
const el = (tag, className, text) => { const x = document.createElement(tag); if (className) x.className = className; if (text) x.textContent = text; return x; };
const set = (x, text) => { if (x.textContent !== text) x.textContent = text; };
const long = s => { const m = Math.round(s / 60), h = Math.floor(m / 60); return h ? `${h} hr ${m % 60} min` : `${m} min`; };
const clock = t => new Date(t).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'});
let me;

const HOW = {
  direct: () => 'Playing as it is',
  repackaged: () => 'Playing as it is, repackaged for this device',
  sound: s => `Converting only the sound${s.why ? `, because ${s.why}` : ''}`,
  video: s => `Converting the video${s.why ? `, because ${s.why}` : ''}`,
};
const speed = x => x >= 1.2 ? `${x} times playing speed, so it’s keeping up` : x >= 1 ? 'Only just keeping up' : 'Slower than it plays, so it may stop to load';

function card(id){
  const c = {id, box: el('article', 'stream'), art: el('div', 'art'), who: el('p', 'who'), title: el('h2'), note: el('p', 'note'), bar: el('div', 'bar'), fill: el('i'), times: el('div', 'times'), at: el('span'), ends: el('span'),
    how: el('p', 'how'), more: el('details'), facts: el('dl'), buttons: el('div', 'buttons'), say: el('button', 'line', 'Send a message'), stop: el('button', 'line', 'Stop'), error: el('p', 'error')};
  c.bar.setAttribute('role', 'progressbar'); c.bar.setAttribute('aria-label', 'How far in'); c.bar.append(c.fill); c.times.append(c.at, c.ends);
  c.error.setAttribute('role', 'alert'); c.art.setAttribute('aria-hidden', 'true');
  c.say.type = c.stop.type = 'button';
  c.buttons.append(c.say, c.stop); c.more.append(el('summary', '', 'Details'), c.facts, c.buttons, c.error);
  c.box.append(c.art, c.who, c.title, c.note, c.how, c.bar, c.times, c.more);
  c.say.onclick = () => write(c.s);
  c.stop.onclick = async () => {
    if (!c.sure) { c.sure = true; c.stop.textContent = `Yes, stop it for ${c.s.who}`; return; }
    c.sure = false; c.stop.disabled = true; c.error.textContent = '';
    try { await api('/now/stop', {id}); await load(); } catch (e) { c.error.textContent = e.message; }
    c.stop.disabled = false; c.stop.textContent = 'Stop';
  };
  return c;
}

async function picture(c, lead){
  const {wide, poster} = c.s.art, kind = lead && wide ? 'backdrop' : poster ? 'poster' : wide ? 'backdrop' : '', key = kind && `${kind}/${me}/${kind === 'poster' ? poster : wide}`;
  c.art.hidden = !kind; c.art.classList.toggle('tall', kind === 'poster');
  if (c.picture === key) return;
  c.picture = key; c.art.replaceChildren();
  if (!key) return;
  const r = await fetch(`api/${key}${lead ? '' : '?small'}`, {headers: sessionHeader()}).catch(() => null);
  if (!r?.ok || c.picture !== key) return;
  const img = el('img'); img.alt = ''; img.src = URL.createObjectURL(await r.blob()); img.onload = img.onerror = () => URL.revokeObjectURL(img.src);
  if (c.picture === key) c.art.replaceChildren(img);
}

function draw(c, s, lead){
  c.s = s;
  c.box.className = `stream ${s.how}${lead ? ' lead' : ''}`;
  if (lead !== c.lead) { c.lead = lead; c.more.open = lead; }
  if (c.shownWho !== s.who + s.device) { c.shownWho = s.who + s.device; c.who.replaceChildren(el('strong', '', s.who), ` on ${s.device}`); }
  set(c.title, s.title); set(c.note, s.note); c.note.hidden = !s.note; set(c.how, HOW[s.how](s));
  const part = s.length ? Math.min(100, s.at / s.length * 100) : 0;
  c.bar.hidden = !s.length; c.fill.style.width = part + '%'; c.bar.setAttribute('aria-valuenow', Math.round(part));
  set(c.at, `${long(s.at)} in`);
  set(c.ends, s.paused ? 'Paused' : s.length ? `Ends at ${clock(Date.now() + Math.max(0, s.length - s.at) * 1000)}` : '');
  const facts = [['Video', s.video], ['Sound', s.sound], ['Speed', s.speed ? speed(s.speed) : '', s.speed && s.speed < 1], ['Done by', s.by], ['Using', s.mbps ? `${s.mbps} Mbps${s.away ? ', away from home' : ''}` : s.away ? 'Away from home' : ''], ['App', s.app === s.device ? '' : s.app]].filter(x => x[1]), key = JSON.stringify(facts);
  if (c.key !== key) { c.key = key; c.facts.replaceChildren(...facts.flatMap(([k, v, slow]) => [el('dt', '', k), el('dd', slow ? 'slow' : '', v)])); }
  c.say.hidden = !s.canMessage; c.stop.hidden = !s.canStop; c.buttons.hidden = !s.canMessage && !s.canStop;
  picture(c, lead);
}

function show({playing, recent}){
  const people = [...new Set(playing.map(s => s.who))];
  set($('heading'), !playing.length ? 'Nobody is watching' : people.length === 1 ? `${people[0]} is watching` : `${people.length} people are watching`);
  for (const id of [...cards.keys()]) if (!playing.some(s => s.id === id)) { cards.get(id).box.remove(); cards.delete(id); }
  playing.forEach((s, i) => {
    if (!cards.has(s.id)) cards.set(s.id, card(s.id));
    const c = cards.get(s.id), there = $('playing').children[i];
    if (there !== c.box) $('playing').insertBefore(c.box, there || null);      // only when the order changed, so a half-typed or focused thing stays put
    draw(c, s, i === 0);
  });
  $('recent').hidden = !recent.length;
  $('recent').querySelector('ul').replaceChildren(...recent.map(x => { const li = el('li'); li.append(el('span', '', x.text), el('time', '', clock(x.at))); return li; }));
  $('page').hidden = false;
}

let timer, asking = 0;
async function load(){
  clearTimeout(timer);
  const mine = ++asking;
  try { const d = await api('/now'); if (mine !== asking) return; show(d); $('problem').textContent = ''; }
  catch (e) { if (mine !== asking) return; $('problem').textContent = e.message; if (e.status === 403) return $('page').hidden = true; }
  if (!document.hidden) timer = setTimeout(load, EVERY);
}
document.addEventListener('visibilitychange', () => { if (me && !document.hidden) load(); else clearTimeout(timer); });

/* ---------- messages ---------- */
const box = $('message'), form = box.querySelector('form');
let to;
function write(s){ to = s; $('messageTitle').textContent = `Message ${s.who}`; form.reset(); form.querySelector('.error').textContent = ''; box.showModal(); }
$('messageCancel').onclick = () => box.close();
onSubmit(form, async f => { await api('/now/message', {id: to.id, text: f.text.value}); box.close(); });

api('/status').then(s => {
  if (!s.ready) return location.replace('setup');
  if (!s.signedIn) return toSignIn();
  if (!s.nowPlaying) { $('problem').textContent = s.type === 'jellyfin' ? 'Only a Jellyfin administrator can see what people are watching.' : `Now playing works with Jellyfin, and not yet with ${s.label}.`; return; }
  me = s.me.id; load();
}).catch(e => $('problem').textContent = e.message);
