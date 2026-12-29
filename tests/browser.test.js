// Clicks through the real pages. Needs Playwright: npm install && npx playwright install chromium
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {world} = require('./app.js');
const {title, viewers, finished} = require('./mocks.js');

let browser;
// the full browser, because the cut-down one Playwright normally uses can't show notifications
before(async () => { browser = await chromium.launch(process.env.CHROME_PATH ? {executablePath: process.env.CHROME_PATH} : {channel: 'chromium'}); });
after(() => browser.close());

const problems = [];
const check = (name, options, fn) => test(name, async () => {
  const w = await world(options); problems.length = 0;
  try { await fn(w); assert.deepEqual(problems, []); } finally { await w.close(); }
});
// each call is a separate device
async function device(w, options = {}){
  const context = await browser.newContext({locale: 'en-US', reducedMotion: 'reduce', viewport: {width: 1280, height: 800}, ...options}), page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', m => { if (/Content Security Policy/.test(m.text())) problems.push(m.text()); });
  await context.route('https://app.plex.tv/**', r => r.fulfill({body: 'Plex'}));
  await page.goto(w.url);
  return page;
}
const ready = page => page.locator('#result:not(.changing) #pick:enabled').waitFor();
const pick = async page => { await ready(page); await page.locator('#pick').click(); await ready(page); };
const signIn = async (page, user, password = 'correct') => { await page.locator('#password [name=user]').fill(user); await page.locator('#password [name=password]').fill(password); await page.locator('#password .main-btn').click(); };
const tab = (page, name) => page.locator('#who label', {hasText: name}).locator('input').check({force: true});
// ticks only these in the menu of places to look
const look = async (page, ...names) => {
  await page.locator('#places').click(); await page.locator('#everywhere').check(); await page.locator('#everywhere').uncheck();
  for (const name of names) await page.locator('#placesList label', {hasText: name}).locator('input').check();
  await page.locator('#placesDone').click(); await ready(page);
};
const text = (page, selector) => page.locator(selector).innerText();
// Answering "Pick together?" reloads the page. Waits for that, so the old page isn't mistaken for the new one.
const share = async (page, yes) => {
  await page.locator('#share').waitFor();                                       // signing in changes the page too, so let that finish first
  const reloaded = page.waitForEvent('framenavigated', f => f === page.mainFrame());
  await page.locator(yes ? '#shareYes' : '#shareNo').click();
  await reloaded; await page.waitForLoadState();
};

check('set up, two people sign in, and they pick together', {}, async w => {
  const sam = await device(w);
  await sam.waitForURL('**/setup');
  await sam.locator('[value=jellyfin]').check({force: true});
  await sam.locator('#server [name=server]').fill(w.at.jellyfin); await sam.locator('#server .main-btn').click();
  await sam.locator('#account [name=user]').fill('sam'); await sam.locator('#account [name=password]').fill('wrong'); await sam.locator('#account .main-btn').click();
  await sam.locator('#account .error', {hasText: 'Wrong username'}).waitFor();
  await sam.locator('#account [name=password]').fill('correct'); await sam.locator('#account .main-btn').click();
  await sam.locator('#tmdb').waitFor();
  assert.match(await text(sam, '#library'), /connected, with 620 movies/);
  await sam.locator('#tmdb [name=key]').fill('tmdb-key'); await sam.locator('#tmdb .main-btn').click();
  await sam.locator('#services label', {hasText: 'Netflix'}).locator('input').check(); await sam.locator('#services-step .main-btn').click();
  await sam.locator('#seerr').waitFor();
  await sam.locator('#seerr [name=url]').fill(w.at.seerr); await sam.locator('#seerr [name=key]').fill('wrong-key'); await sam.locator('#seerr .main-btn').click();
  await sam.locator('#seerr .error', {hasText: 'didn’t accept that API key'}).waitFor();
  await sam.locator('#seerr [name=key]').fill('seerr-key'); await sam.locator('#seerr .main-btn').click();
  await ready(sam);
  assert.equal((await w.call('/status', null, {'X-Session': await sam.evaluate(() => store.get('session'))})).hasSeerr, true);
  assert.equal(await text(sam, '#pick'), 'Pick something else');
  assert.ok(await sam.locator('#credit img').evaluate(i => i.decode().then(() => i.naturalWidth > 0)), 'TMDB requires its logo');
  assert.match(await text(sam, '#credit'), /not endorsed or certified by TMDB/);
  assert.equal(await sam.locator('#who').isVisible(), false);
  assert.equal(await sam.locator('#share').isVisible(), false, 'nobody to pick with yet');

  const alex = await device(w, {viewport: {width: 390, height: 780}});
  await alex.waitForURL('**/signin');
  assert.ok(await alex.locator('.logo').evaluate(i => i.decode().then(() => i.naturalWidth > 0)), 'the logo loads');
  for (const rel of ['icon', 'apple-touch-icon']) assert.equal((await alex.request.get(await alex.locator(`link[rel=${rel}]`).evaluate(l => l.href))).status(), 200, rel);
  await signIn(alex, 'alex', 'wrong'); await alex.locator('#password .error', {hasText: 'Wrong username'}).waitFor();
  assert.equal(await alex.locator('#password [name=password]').inputValue(), '');
  await signIn(alex, 'alex');
  await share(alex, true); await alex.locator('#share').waitFor({state: 'hidden'}); await ready(alex);
  assert.equal(await alex.locator('#who').isVisible(), false, 'Sam hasn’t agreed yet');
  assert.equal(await alex.evaluate(() => document.documentElement.scrollWidth), 390);

  await sam.reload(); await share(sam, true); await sam.locator('#who').waitFor(); await ready(sam);
  assert.deepEqual((await text(sam, '#who')).split(/\s+/), ['sam', 'alex', 'Together']);
  await tab(sam, 'Together'); await ready(sam);
  assert.match(await text(sam, '#count'), /^207 in Jellyfin, about 900 streaming/);          // neither every 3rd nor every 2nd of 620
  assert.equal(await sam.locator('#seenChoice').evaluate(x => x.selectedOptions[0].text), 'neither of us has seen');
  await look(sam, 'Jellyfin');
  for (let i = 0; i < 5; i++) { await pick(sam); assert.doesNotMatch(await text(sam, '#facts'), /watched/); }
  await sam.waitForTimeout(700); while (!await sam.locator('#art img').count()) { await pick(sam); await sam.waitForTimeout(700); }      // one in 77 has no pictures
  assert.ok(await sam.locator('#art img').last().evaluate(x => x.naturalWidth) > 0, 'artwork loads');
  await look(sam, 'Netflix');
  for (let i = 0; i < 5; i++) {
    await pick(sam);
    assert.match(await text(sam, '#facts'), /on Netflix$/);
    assert.equal(/movie\/(\d+)/.exec(await sam.locator('#open').getAttribute('href'))[1] % 2, 1, 'never a rental');
  }
  await look(sam, 'Jellyfin'); await sam.locator('#decade').selectOption('1920');
  await sam.locator('#count.error', {hasText: 'Loosen a filter'}).waitFor();
});

check('settings: admins see everything, others only their own', {}, async w => {
  await w.setUp(); const alexApi = await w.as('alex');
  const sam = await device(w); await signIn(sam, 'sam'); await share(sam, false); await ready(sam);
  await sam.getByRole('link', {name: 'Settings'}).click();
  await sam.locator('#people li').nth(1).waitFor();
  await sam.locator('#nameForm [name=name]').fill('Sammy'); await sam.locator('#nameForm .main-btn').click();
  await sam.locator('#people', {hasText: 'Sammy (you)'}).waitFor();

  const alex = await device(w); await signIn(alex, 'alex'); await share(alex, false); await ready(alex);
  await alex.goto(w.url + '/settings'); await alex.locator('#you').waitFor();
  assert.equal(await alex.locator('#admin').isVisible(), false);
  await alex.goto(w.url + '/setup#tmdb'); await ready(alex);                    // setup sends others back

  await sam.locator('#streamingLink').click(); await sam.locator('#tmdb [name=key]').fill('tmdb-key'); await sam.locator('#tmdb .main-btn').click();
  await sam.locator('#services label', {hasText: 'Hulu'}).locator('input').check(); await sam.locator('#services-step .main-btn').click();
  await sam.locator('#serviceList', {hasText: 'Hulu.'}).waitFor();
  let finishSaving; const held = new Promise(r => finishSaving = r);
  await sam.route('**/settings/new-people', async r => { await held; await r.continue(); });
  await sam.locator('#allowNew').uncheck();
  await sam.getByRole('button', {name: 'Remove'}).click(); assert.equal(await sam.locator('#people li').count(), 2, 'asks first');
  const saved = sam.waitForResponse('**/settings/new-people'); finishSaving(); await (await saved).finished(); await sam.waitForTimeout(100);
  assert.ok(await sam.getByRole('button', {name: 'Yes, remove alex'}).isVisible(), 'still asking after another change is saved');
  await sam.getByRole('button', {name: 'Yes, remove alex'}).click(); await sam.locator('#people li').nth(1).waitFor({state: 'detached'});
  await alex.locator('#pick').click(); await alex.waitForURL('**/signin');        // the next pick finds out
  await signIn(alex, 'alex'); await alex.locator('#password .error', {hasText: 'isn’t taking new people'}).waitFor();
  assert.equal((await alexApi('/status')).signedIn, false);

  await sam.getByRole('button', {name: 'Sign out', exact: true}).click(); await sam.waitForURL('**/signin?settings');
  await signIn(sam, 'sam'); await sam.waitForURL('**/settings');
});

check('Plex: set up, then someone else signs in', {}, async w => {
  const a = await device(w); await a.waitForURL('**/setup');
  await a.locator('[value=plex]').check({force: true}); await a.locator('#server .main-btn').click(); await a.locator('#plexGo').click();
  await a.locator('#skip').click(); await a.locator('#skipSeerr').click(); await ready(a);
  Object.assign(w.plex.state, {user: {uuid: 'px-kim', title: 'Kim'}, owned: false});
  const b = await device(w); await b.waitForURL('**/signin'); await b.locator('#plex .main-btn').click();
  await share(b, false); await ready(b);
  assert.match(await text(b, '#open'), /Open in Plex/);
  await b.goto(w.url + '/settings'); await b.locator('#you').waitFor();
  assert.equal(await b.locator('#nameForm [name=name]').inputValue(), 'Kim');
});

check('from outside without https, there is no password box to type in', {}, async w => {
  await w.setUp();
  const page = await device(w, {extraHTTPHeaders: {'X-Forwarded-For': '203.0.113.9'}});
  await page.locator('#notice .error', {hasText: 'needs a secure (https) address'}).waitFor();
  assert.equal(await page.locator('[name=password]').isVisible(), false);
});

check('trailer: opens in a window, stops when closed, and hides when there isn’t one', {count: 40}, async w => {
  await w.setUp();                                                              // no TMDB key, so only the library's own links
  const page = await device(w), asked = [];
  await page.context().route('https://www.youtube-nocookie.com/**', r => { asked.push([r.request().url(), r.request().headers().referer]); return r.fulfill({contentType: 'text/html', body: 'player'}); });
  await signIn(page, 'sam');
  const button = page.locator('#trailerButton'), closed = async () => { await page.locator('#trailer').waitFor({state: 'hidden'}); await page.locator('#player iframe').waitFor({state: 'detached'}); };
  let shown = 0, hidden = 0;
  for (let i = 0; i < 39; i++) {
    await pick(page); await page.waitForLoadState('networkidle');
    const n = Array.from({length: 40}, (_, i) => title(i)).indexOf(await text(page, '#title'));
    if (n % 4 || n % 5 === 0) { assert.equal(await button.isVisible(), false, `movie ${n}`); hidden++; continue; }
    await button.waitFor();
    if (shown++) continue;
    await button.click(); await page.frameLocator('#player iframe').getByText('player').waitFor();
    assert.match(asked[0][0], /\/embed\/lib\d{8}\?autoplay=1/);
    assert.equal(asked[0][1], w.url + '/', 'YouTube is told which site is asking, or it refuses to play');
    await page.locator('#trailerClose').click(); await closed();
    await button.click(); await page.keyboard.press('Escape'); await closed();
    await button.click(); await page.mouse.click(5, 400); await closed();
  }
  assert.ok(shown > 3 && hidden > 3);
});

check('quick filter changes end on the last one, and a lost connection says so and recovers', {}, async w => {
  await w.setUp();
  const page = await device(w); await signIn(page, 'sam'); await ready(page);
  for (const genre of ['Comedy', 'Drama', 'Horror', 'Mystery']) await page.locator('#genre').selectOption(genre);
  await page.locator('#decade').selectOption('1990'); await ready(page);
  assert.match(await text(page, '#facts'), /^199\d/);
  assert.match(await page.locator('#count').textContent(), /^\d+ movies to choose from$/);
  const before = await text(page, '#title');
  await page.route('**/api/pick', r => r.abort());
  await page.locator('#pick').click(); await page.locator('#count.error', {hasText: 'Can’t reach the Off the Shelf container'}).waitFor();
  assert.equal(await text(page, '#title'), before, 'the last movie stays');
  await page.unroute('**/api/pick'); await pick(page);
  assert.notEqual(await text(page, '#title'), before);
  assert.equal(await page.locator('#count.error').count(), 0);
});

check('choosing a language, and remembering it', {}, async w => {
  await w.setUp();
  const page = await device(w); await signIn(page, 'sam'); await ready(page);
  assert.equal(await page.locator('#language').isVisible(), false, 'nothing to choose from without a TMDB key');
  await w.call('/settings/tmdb', {key: 'tmdb-key'});
  await page.reload(); await ready(page);
  const asked = page.waitForRequest(r => r.url().endsWith('/api/pick'));
  await page.locator('#language').selectOption({label: 'English'});
  assert.equal((await asked).postDataJSON().filters.language, 'en'); await ready(page);
  await page.reload(); await ready(page);
  assert.equal(await page.locator('#language').inputValue(), 'en');
  for (const width of [320, 390, 820, 1280]) { await page.setViewportSize({width, height: 800}); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `fits at ${width}`); }
});

check('choosing where to look, and remembering it', {}, async w => {
  await w.setUp(); await w.call('/settings/tmdb', {key: 'tmdb-key'}); await w.call('/settings/services', {region: 'US', services: [{id: 8, name: 'Netflix'}, {id: 15, name: 'Hulu'}, {id: 337, name: 'Disney Plus'}]});
  const page = await device(w); await signIn(page, 'sam'); await ready(page);
  const says = () => text(page, '#places'), menu = page.locator('#placesMenu');
  let picks = 0; page.on('request', r => { if (r.url().endsWith('/api/pick')) picks++; });
  assert.equal(await says(), 'Jellyfin or streaming');
  await page.locator('#places').click();
  assert.deepEqual((await text(page, '#placesList')).split('\n').map(x => x.trim()).filter(Boolean), ['Jellyfin', 'Netflix', 'Hulu', 'Disney Plus']);
  assert.ok(await page.locator('#everywhere').isChecked());
  await page.locator('#everywhere').uncheck(); assert.ok(await page.locator('#placesDone').isDisabled(), 'something has to be ticked');
  await page.keyboard.press('Escape'); await menu.waitFor({state: 'hidden'});
  assert.equal(await says(), 'Jellyfin or streaming'); assert.equal(picks, 0, 'nothing changed, so nothing is picked');
  await look(page, 'Hulu');
  assert.equal(await says(), 'Hulu'); assert.equal(picks, 1, 'one pick, however many ticks'); assert.match(await text(page, '#facts'), /on Hulu$/);
  await look(page, 'Netflix', 'Hulu'); assert.equal(await says(), 'Netflix or Hulu');
  await look(page, 'Jellyfin', 'Netflix', 'Hulu'); assert.equal(await says(), 'Jellyfin, Netflix or Hulu');
  await look(page, 'Netflix', 'Hulu', 'Disney Plus'); assert.equal(await says(), 'streaming only');
  await page.locator('#places').click(); await page.locator('#placesList input').nth(1).uncheck(); await page.mouse.click(1270, 400);
  await menu.waitFor({state: 'hidden'}); await ready(page); assert.equal(await says(), 'Hulu or Disney Plus', 'a click outside closes it and counts');
  await look(page, 'Jellyfin'); assert.equal(await says(), 'Jellyfin only');
  await page.locator('#genre').selectOption('Comedy'); await ready(page); assert.match(await text(page, '#facts'), /on Jellyfin/, 'stays while other filters change');
  await page.reload(); await ready(page);
  assert.equal(await says(), 'Jellyfin only'); assert.equal(await page.locator('#genre').inputValue(), 'Comedy');
  await look(page, 'Netflix', 'Hulu');
  await page.getByRole('link', {name: 'Settings'}).click(); await page.locator('#you').waitFor(); await page.goto(w.url); await ready(page);
  assert.equal(await says(), 'Netflix or Hulu', 'still there after a visit to Settings'); assert.match(await text(page, '#facts'), /on Netflix/);
  await w.call('/settings/services', {region: 'US', services: [{id: 15, name: 'Hulu'}, {id: 337, name: 'Disney Plus'}]}); await page.reload(); await ready(page);
  assert.equal(await says(), 'Hulu', 'a service that was removed is dropped');
  await w.call('/settings/services', {region: 'US', services: [{id: 337, name: 'Disney Plus'}]}); await page.reload(); await ready(page);
  assert.equal(await says(), 'Jellyfin or streaming', 'and with none left it’s everything');
  await w.call('/settings/no-streaming', {}); await page.reload(); await ready(page);
  assert.equal(await page.locator('#places').isVisible(), false);
});

check('voting, from one screen to the other and back', {}, async w => {
  await w.setUp(); const alexApi = await w.as('alex'); await w.call('/me', {share: true}); await alexApi('/me', {share: true});
  const sam = await device(w), alex = await device(w, {viewport: {width: 390, height: 780}, hasTouch: true});
  const now = page => page.evaluate(() => check()), voting = page => page.locator('body.voting #result:not(.changing) #yes:enabled').waitFor(), bar = (page, like) => page.locator('#votes .vote', {hasText: like}).waitFor();
  for (const page of [sam, alex]) { await page.waitForURL('**/signin'); await page.evaluate(() => store.set('noNotify', true)); }      // some test browsers block notifications and some don't, so leave the offer out
  await signIn(sam, 'sam'); await ready(sam); await signIn(alex, 'alex'); await ready(alex);
  const first = await text(sam, '#title');
  assert.equal(await text(sam, '#send'), 'Send to alex');
  await sam.locator('#send').click(); await bar(sam, `Waiting for alex to vote on ${first}`); assert.equal(await text(sam, '#send'), 'Sent');

  // alex already has the app open, so it's a note at the top. Opening it fresh shows the movie straight away
  const hers = await text(alex, '#title');
  await now(alex); await bar(alex, `sam wants to watch ${first}`); assert.equal(await alex.title(), '(1) Off the Shelf'); assert.equal(await text(alex, '#title'), hers);
  await alex.reload(); await voting(alex);
  assert.deepEqual([await text(alex, '#ask'), await text(alex, '#title')], ['sam wants to watch this', first]);
  for (const id of ['#pick', '#filters', '#who', '#send', '#open']) assert.equal(await alex.locator(id).isVisible(), false, id);
  assert.equal(await alex.evaluate(() => document.documentElement.scrollWidth), 390);

  await alex.locator('#later').click(); await ready(alex); await bar(alex, 'sam wants to watch'); assert.ok(await alex.locator('#filters').isVisible());
  await alex.reload(); await ready(alex); await bar(alex, 'sam wants to watch');         // Later is respected
  await alex.getByRole('button', {name: 'Vote', exact: true}).click(); await voting(alex);
  await alex.locator('#no').click(); await alex.locator('#ask', {hasText: 'How about this one?'}).waitFor(); await voting(alex);
  await now(sam); await bar(sam, 'alex said no, and is choosing another movie');
  const second = await text(alex, '#title'); assert.notEqual(second, first);
  await alex.locator('#yes').click(); await bar(alex, `Waiting for sam to vote on ${second}`); await ready(alex);

  await now(sam); await bar(sam, `alex wants to watch ${second}`); await sam.getByRole('button', {name: 'Vote', exact: true}).click(); await voting(sam);
  await sam.locator('#yes').click(); await sam.locator('#ask', {hasText: 'You and alex both said yes'}).waitFor();
  assert.equal(await text(sam, '#title'), second); assert.ok(await sam.locator('#open').isVisible()); assert.equal(await sam.locator('#yes').isVisible(), false);
  await sam.locator('#later:enabled').click(); await ready(sam); assert.equal(await text(sam, '#title'), first, 'the picker is where it was'); await bar(sam, `Tonight: ${second}`);
  await alex.reload(); await alex.locator('#ask', {hasText: 'You and sam both said yes'}).waitFor(); await alex.locator('#later:enabled').click(); await ready(alex);
  await alex.getByRole('button', {name: 'Clear'}).click(); await alex.locator('#votes .vote').waitFor({state: 'detached'}); assert.equal(await alex.title(), 'Off the Shelf');

  // sam is told that alex cleared it, once
  await now(sam); await sam.locator('#cleared[open]', {hasText: 'alex cleared tonight’s movie'}).waitFor(); assert.match(await text(sam, '#clearedText'), new RegExp(`both said yes to ${second}`)); assert.equal(await sam.locator('#votes .vote').count(), 0);
  await sam.locator('#clearedOk').click(); await sam.locator('#cleared').waitFor({state: 'hidden'}); await sam.waitForTimeout(300); await now(sam); await sam.waitForTimeout(300); assert.equal(await sam.locator('#cleared').isVisible(), false);

  // ending a vote while the other is looking at it
  await sam.locator('#send').click(); await bar(sam, 'Waiting for alex'); await alex.reload(); await voting(alex);
  await sam.getByRole('button', {name: 'End vote'}).click(); await sam.locator('#votes .vote').waitFor({state: 'detached'});
  await alex.locator('#yes').click(); await bar(alex, 'The vote with sam has ended.'); await ready(alex);
});

check('the app can be installed, and tells a device when it’s their turn', {}, async w => {
  await w.setUp(); const alexApi = await w.as('alex'); await w.call('/me', {share: true}); await alexApi('/me', {share: true});
  const page = await device(w), context = page.context(); await context.grantPermissions(['notifications'], {origin: w.url});
  // the browser's own notification service can't be used in a test, so the subscription is made up and messages are handed over directly
  const phone = w.push.phone('alex');
  await context.addInitScript(d => {
    let sub = null; const made = {endpoint: d.endpoint, toJSON: () => d, unsubscribe: async () => { sub = null; return true; }};
    PushManager.prototype.subscribe = async o => { if (o.applicationServerKey.length !== 65) throw new Error('key'); return sub = made; };
    PushManager.prototype.getSubscription = async () => sub || (localStorage.getItem('shelf.notify') ?? '""') !== '""' ? made : null;
  }, phone);
  const cdp = await context.newCDPSession(page); let worker;
  cdp.on('ServiceWorker.workerRegistrationUpdated', e => { worker = e.registrations.at(-1)?.registrationId || worker; }); await cdp.send('ServiceWorker.enable');
  await signIn(page, 'alex'); await ready(page);

  const manifest = await page.evaluate(async () => { const r = await fetch(document.querySelector('link[rel=manifest]').href); return [r.headers.get('content-type'), await r.json()]; });
  assert.equal(manifest[0], 'application/manifest+json');
  for (const i of manifest[1].icons) assert.equal((await page.request.get(`${w.url}/${i.src}`)).headers()['content-type'], 'image/png');
  assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.map(e => e.errorId).filter(x => x !== 'in-incognito'), [], 'nothing but the test’s private window stops it');

  await page.locator('#votes .vote', {hasText: 'Get a notification'}).getByRole('button', {name: 'Turn on'}).click(); await page.locator('#votes .vote').waitFor({state: 'detached'});
  assert.equal((await alexApi('/status')).signedIn, true); await page.goto(w.url + '/settings'); await page.locator('#deviceText', {hasText: 'Notifications are on'}).waitFor();
  await page.locator('#notifyTest').click(); for (let i = 0; i < 50 && !w.push.got.length; i++) await page.waitForTimeout(50); assert.equal(w.push.got[0].tag, 'test'); assert.equal(await text(page, '#deviceError'), '');
  await page.goto(w.url); await ready(page);

  const {me} = await w.call('/status'), {movie} = await w.call('/pick', {who: me.id}); await w.call('/votes/send', {to: (await alexApi('/status')).me.id, movie: movie.id});
  for (let i = 0; i < 50 && w.push.got.length < 2; i++) await page.waitForTimeout(50);
  const {to, ...data} = w.push.got[1]; assert.equal(to, 'alex');
  await cdp.send('ServiceWorker.deliverPushMessage', {origin: w.url, registrationId: worker, data: JSON.stringify(data)});
  await page.locator('#votes .vote', {hasText: `sam wants to watch ${movie.title}`}).waitFor();            // without waiting for the next look
  const shown = await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(n => [n.title, n.body]));
  assert.deepEqual(shown, [[`sam wants to watch ${movie.title}`, 'Open Off the Shelf to vote.']]);

  // a container with another key at the same address
  const same = await page.evaluate(() => [app.notifyKey, 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'].map(k => device.sameKey({options: {applicationServerKey: Uint8Array.from(atob(app.notifyKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)).buffer}}, k)));
  assert.deepEqual(same, [true, false]);

  await page.goto(w.url + '/settings'); await page.locator('#notifyOff').click(); await page.locator('#notifyOn').waitFor(); assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('shelf.notify'))), '');
});

check('an iPhone is told how to add the app first', {}, async w => {
  await w.setUp();
  const page = await device(w, {userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1', viewport: {width: 390, height: 780}});
  await signIn(page, 'sam'); await ready(page); assert.equal(await page.locator('#votes .vote').count(), 0, 'nobody to vote with, so nothing is offered');
  await page.goto(w.url + '/settings#device'); await page.locator('#deviceText', {hasText: 'Add to Home Screen'}).waitFor(); assert.equal(await page.locator('#notifyOn').isVisible(), false);
});

check('keys for other apps, and failed sign-ins', {}, async w => {
  await w.setUp(); await w.call('/login', {user: 'sam', password: 'nope'}, {'X-Session': '', 'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Proto': 'https'});
  const page = await device(w); await signIn(page, 'sam'); await ready(page); await page.goto(w.url + '/settings');
  await page.locator('#keyForm [name=name]').fill('Tablet'); await page.locator('#keyForm [name=household]').check(); await page.locator('#keyForm .main-btn').click(); await page.locator('#newKey', {hasText: 'as anyone who picks together'}).waitFor();
  await page.locator('#keyDone').click(); assert.equal(await page.locator('#keyForm [name=household]').isChecked(), false); await page.locator('#keys', {hasText: 'For everyone who picks together.'}).waitFor();
  await page.locator('#keys').getByRole('button', {name: 'Cancel'}).click(); await page.locator('#keys').getByRole('button', {name: 'Yes, cancel Tablet'}).click(); await page.locator('#keys li').waitFor({state: 'detached'});
  await page.locator('#failures', {hasText: 'from 203.0.113.9'}).waitFor(); assert.match(await text(page, '#failures'), /^Wrong password for sam\s+Once, /); assert.equal(await page.locator('#noFailures').isVisible(), false);
  await page.locator('#keyForm [name=name]').fill('Home Assistant'); await page.locator('#keyForm .main-btn').click(); await page.locator('#newKey').waitFor();
  const key = await page.locator('#newKeyText').inputValue(), works = async () => (await w.call('/votes', null, {'X-Session': '', Authorization: 'Bearer ' + key})).status;
  assert.equal(await works(), 200); await page.locator('#copyKey').click(); await page.locator('#copyKey', {hasText: 'Copied'}).waitFor();
  await page.locator('#keyDone').click(); assert.equal(await page.locator('#newKeyText').inputValue(), ''); assert.ok(await page.locator('#keyForm').isVisible());
  await page.locator('#keys').getByRole('button', {name: 'Cancel'}).click(); assert.equal(await works(), 200, 'asks first');
  await page.locator('#keys').getByRole('button', {name: 'Yes, cancel Home Assistant'}).click(); await page.locator('#keys li').waitFor({state: 'detached'}); assert.equal(await works(), 401);
});

check('searching for a movie and sending it', {}, async w => {
  await w.setUp(); const alexApi = await w.as('alex'); await w.call('/me', {share: true}); await alexApi('/me', {share: true});
  await w.call('/settings/tmdb', {key: 'tmdb-key'}); await w.call('/settings/services', {region: 'US', services: [{id: 8, name: 'Netflix'}]});
  const page = await device(w, {viewport: {width: 390, height: 780}}); await signIn(page, 'sam'); await ready(page); await page.evaluate(() => store.set('noNotify', true));
  let searches = 0; page.on('request', r => { if (r.url().includes('/api/search')) searches++; });
  await page.locator('#searchButton').click(); await page.locator('#searchText').pressSequentially(title(3), {delay: 20});
  const first = page.locator('#searchResults .result').first(); await first.filter({hasText: title(3)}).waitFor(); assert.ok(searches <= 2, 'waits for a pause in typing');
  assert.match(await first.innerText(), /On Jellyfin/); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await first.click(); await ready(page); assert.equal(await text(page, '#title'), title(3)); assert.match(await text(page, '#facts'), /on Jellyfin/);
  await page.locator('#send').click(); await page.locator('#votes .vote', {hasText: `Waiting for alex to vote on ${title(3)}`}).waitFor();
  await page.locator('#pick').click(); await ready(page); assert.notEqual(await text(page, '#title'), title(3), 'picking carries on');

  await page.locator('#searchButton').click(); assert.equal(await page.locator('#searchText').inputValue(), title(3), 'the last search is still there');
  await page.locator('#searchText').fill('nothing like this'); await page.locator('#searchSays', {hasText: 'Nothing found'}).waitFor(); assert.equal(await page.locator('.result').count(), 0);
  await page.locator('#searchText').fill(title(5002)); const off = page.locator('.result.missing').first(); await off.waitFor(); assert.match(await off.innerText(), /Not in your library or on your services/);
  await off.click(); await ready(page); assert.match(await text(page, '#facts'), /not in your library or on your services/); assert.equal(await page.locator('#send').isVisible(), false); assert.equal(await text(page, '#open'), 'See it on TMDB');
  await page.route('**/api/search*', r => r.abort()); await page.locator('#searchButton').click(); await page.locator('#searchText').fill('jury'); await page.locator('#searchSays', {hasText: 'Can’t reach'}).waitFor();
  await page.unroute('**/api/search*'); await page.locator('#searchText').press('Enter'); await page.locator('.result').first().waitFor();
  await page.locator('#searchClose').click(); await page.locator('#search').waitFor({state: 'hidden'});
});

check('sending several movies to choose from', {}, async w => {
  await w.setUp(); const alexApi = await w.as('alex'); await w.call('/me', {share: true}); await alexApi('/me', {share: true});
  const sam = await device(w), alex = await device(w, {viewport: {width: 390, height: 780}, hasTouch: true}), now = page => page.evaluate(() => check());
  for (const page of [sam, alex]) { await page.waitForURL('**/signin'); await page.evaluate(() => store.set('noNotify', true)); }
  await signIn(sam, 'sam'); await ready(sam);
  const pickByName = async n => { await sam.locator('#searchButton').click(); await sam.locator('#searchText').fill(title(n)); await sam.locator('.result', {hasText: title(n)}).first().click(); await sam.locator('#title', {hasText: title(n)}).waitFor(); await ready(sam); };
  const add = async n => { await pickByName(n); await sam.locator('#add').click(); await sam.locator('#add', {hasText: 'Added as an option'}).waitFor(); };
  for (const n of [3, 7, 12]) await add(n);
  assert.equal(await sam.locator('.aside .chip').count(), 3); await pickByName(20); assert.equal(await sam.locator('#add').isVisible(), false, 'three is the most');
  await sam.reload(); await ready(sam); assert.equal(await sam.locator('.aside .chip').count(), 3, 'still there later');
  await sam.getByRole('button', {name: `Remove ${title(12)}`}).click(); await sam.getByRole('button', {name: 'Send both to alex'}).click();
  await sam.locator('#votes .vote', {hasText: `Waiting for alex to choose from ${title(3)} and ${title(7)}`}).waitFor(); assert.equal(await sam.locator('.aside').count(), 0);

  await signIn(alex, 'alex'); await alex.locator('#options').waitFor(); assert.equal(await text(alex, '#optionsTitle'), 'sam has 2 ideas for tonight'); assert.equal(await alex.locator('#optionsList .result').count(), 2);
  assert.equal(await alex.locator('#result').isVisible(), false); assert.equal(await alex.evaluate(() => document.documentElement.scrollWidth), 390);
  await alex.locator('#optionsLater').click(); await ready(alex); await alex.getByRole('button', {name: 'Choose', exact: true}).click(); await alex.locator('#options').waitFor();
  await alex.locator('#optionsList .result', {hasText: title(3)}).click(); await alex.locator('body.voting #result:not(.changing) #yes:enabled').waitFor();
  assert.deepEqual([await text(alex, '#ask'), await text(alex, '#title'), await text(alex, '#yes')], ['One of sam’s ideas', title(3), 'Choose this one']); assert.equal(await alex.locator('#no').isVisible(), false);
  await alex.locator('#later').click(); await alex.locator('#optionsList .result', {hasText: title(7)}).click(); await alex.locator('#title', {hasText: title(7)}).waitFor(); await alex.locator('#yes:enabled').click();
  await alex.locator('#ask', {hasText: 'You and sam both said yes'}).waitFor(); assert.equal(await text(alex, '#title'), title(7));
  await now(sam); await sam.locator('#votes .vote', {hasText: `Tonight: ${title(7)}`}).waitFor();

  // passing on one that was searched for
  await pickByName(20); await sam.locator('#send').click(); await sam.locator('#votes .vote', {hasText: 'Waiting for alex to vote on'}).waitFor();
  await alex.reload(); await alex.locator('body.voting #no:enabled').waitFor(); assert.equal(await text(alex, '#yes'), 'Yes'); await alex.locator('#no').click();
  await alex.locator('#votes .vote', {hasText: `You passed on ${title(20)}. sam will be told.`}).waitFor(); await ready(alex);
  await now(sam); await sam.locator('#cleared[open]', {hasText: `alex passed on ${title(20)}`}).waitFor(); await sam.locator('#clearedOk').click(); await sam.locator('#cleared').waitFor({state: 'hidden'});
  // and on both of two
  await add(3); await add(7); await sam.getByRole('button', {name: 'Send both to alex'}).click(); await sam.locator('#votes .vote', {hasText: 'Waiting for alex to choose'}).waitFor();
  await alex.reload(); await alex.locator('#none', {hasText: 'Neither of these'}).click(); await ready(alex); await now(sam); await sam.locator('#cleared[open]', {hasText: 'alex passed on both'}).waitFor();
});

check('ratings from IMDb and Rotten Tomatoes', {}, async w => {
  await w.setUp(); await w.call('/settings/seerr', {url: w.at.seerr, key: 'seerr-key'});
  const page = await device(w); await signIn(page, 'sam'); await ready(page);
  const find = async n => { await page.locator('#searchButton').click(); await page.locator('#searchText').fill(title(n)); await page.locator('.result', {hasText: title(n)}).first().click(); await page.locator('#title', {hasText: title(n)}).waitFor(); };
  await find(2); await page.locator('#ratings', {hasText: 'Rotten Tomatoes'}).waitFor();
  assert.match(await text(page, '#ratings'), /^IMDb \d\.\d\s*Rotten Tomatoes \d+%$/);
  await page.locator('#about').click(); await page.locator('body.opened #ratings', {hasText: 'IMDb'}).waitFor(); await page.locator('#back').click(); await ready(page);
  await find(4); await page.waitForFunction(() => document.querySelector('#ratings').hidden);

  await page.locator('#howMany').selectOption('3'); await page.locator('#trioList li').nth(2).waitFor(); await ready(page).catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll('#trioList .ratings')].every(p => p.hidden || p.children.length));
  for (const width of [320, 390, 820, 1280]) { await page.setViewportSize({width, height: 800}); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `fits at ${width}`); }
});
check('requesting with Seerr', {}, async w => {
  await w.setUp(); const alexApi = await w.as('alex'); await w.call('/me', {share: true}); await alexApi('/me', {share: true});
  const sam = await device(w), alex = await device(w, {viewport: {width: 390, height: 780}, hasTouch: true});
  for (const page of [sam, alex]) { await page.waitForURL('**/signin'); await page.evaluate(() => store.set('noNotify', true)); }
  await signIn(sam, 'sam'); await ready(sam);

  // connected in Settings
  await sam.goto(w.url + '/settings');
  const form = sam.locator('#seerrForm');
  await form.getByLabel('Seerr address').fill(w.at.seerr); await form.getByLabel('API key').fill('seerr-key'); await form.getByRole('button', {name: 'Connect Seerr'}).click();
  await sam.locator('#seerrOn', {hasText: `Connected to http://${w.at.seerr}`}).waitFor();
  assert.equal(await form.getByLabel('API key').inputValue(), '');
  await sam.goto(w.url); await ready(sam);

  const find = async (page, n) => { await page.locator('#searchButton').click(); await page.locator('#searchText').fill(title(n)); await page.locator('.result', {hasText: title(n)}).first().click(); await page.locator('#title', {hasText: title(n)}).waitFor(); };
  // just for yourself: a Request button straight away, and not for a movie in the library
  await sam.locator('#who input[value]').first().check();
  await find(sam, 5010);
  assert.match(await text(sam, '#facts'), /not in your library/);
  await sam.locator('#request', {hasText: /^Request$/}).click();
  await sam.locator('#request:disabled', {hasText: 'Requested, waiting for approval'}).waitFor();
  assert.deepEqual(w.seerr.requests.map(r => r.tmdb), [5010]);
  await find(sam, 3); assert.equal(await sam.locator('#request').isVisible(), false);
  await find(sam, 5003); await sam.locator('#request:disabled', {hasText: 'Already in Seerr'}).waitFor();

  // together: only once you've both said yes
  await sam.locator('#who input[value=together]').check(); await ready(sam);
  await find(sam, 5012); await sam.waitForTimeout(500);
  assert.equal(await sam.locator('#request').isVisible(), false);
  await sam.locator('#send').click(); await sam.locator('#votes .vote', {hasText: 'Waiting for alex'}).waitFor();
  await signIn(alex, 'alex'); await alex.locator('body.voting #yes:enabled').waitFor();
  assert.equal(await alex.locator('#request').isVisible(), false, 'not while voting');
  await alex.locator('#yes').click(); await alex.locator('#ask', {hasText: 'You and sam both said yes'}).waitFor();
  await alex.locator('#request', {hasText: /^Request$/}).click(); await alex.locator('#request', {hasText: /^Requested$/}).waitFor();
  assert.deepEqual(w.seerr.requests.at(-1), {by: 9, tmdb: 5012, type: 'movie'});
});

check('group polls: three people, a yes, and a tie', {env: {POLL_MINUTE_MS: '60000'}}, async w => {
  await w.setUp(); const alexApi = await w.as('alex'), kimApi = await w.as('kim');
  for (const call of [w.call, alexApi, kimApi]) await call('/me', {share: true});
  const pages = {sam: await device(w), alex: await device(w, {viewport: {width: 390, height: 844}, hasTouch: true}), kim: await device(w, {viewport: {width: 390, height: 844}, hasTouch: true})};
  for (const [who, page] of Object.entries(pages)) { await page.waitForURL('**/signin'); await page.evaluate(() => store.set('noNotify', true)); await signIn(page, who); }
  const {sam, alex, kim} = pages, now = page => page.evaluate(() => check());
  await ready(sam);
  const first = await text(sam, '#title');
  await sam.locator('#send').click();
  await sam.locator('#sendTo[open]').waitFor();
  assert.equal(await text(sam, '#pollSend'), 'Send to 2 people');
  await sam.locator('#pollPeople label', {hasText: 'kim'}).click(); assert.equal(await text(sam, '#pollSend'), 'Send to alex');
  await sam.locator('#pollPeople label', {hasText: 'kim'}).click();
  await sam.locator('#pollForm .minutes label', {hasText: '15 min'}).click(); await sam.locator('#pollSend').click();
  await sam.locator('#votes .vote', {hasText: `Your poll: ${first}`}).waitFor();
  assert.match(await text(sam, '#votes'), /alex waiting, kim waiting\. 15 min left/);

  await alex.reload(); await alex.locator('body.voting #yes:enabled').waitFor();
  assert.deepEqual([await text(alex, '#title'), await text(alex, '#yes'), await text(alex, '#no')], [first, 'I’m in', 'Not this one']);
  assert.match(await text(alex, '#ask'), /^Poll from sam · 1[45] min left$/);
  assert.match(await text(alex, '#pollStatus'), /sam\s*In[\s\S]*alex \(you\)\s*Waiting[\s\S]*One more “in” makes it tonight’s movie/);
  await alex.screenshot({path: '/tmp/poll-vote.png'});
  await alex.locator('#yes').click(); await alex.locator('#ask', {hasText: 'Tonight’s movie. Most of you said yes'}).waitFor();
  assert.equal(await alex.locator('#pollStatus').isVisible(), false);
  await alex.locator('#later').click(); await ready(alex);
  await alex.locator('#votes .vote', {hasText: `Tonight: ${first}. Most of you said yes`}).waitFor();
  await now(kim); await kim.locator('#votes .vote', {hasText: `Tonight: ${first}`}).waitFor();

  // a tie: kim's out, alex says no, so it's 1 to 1 and alex picks next
  await sam.locator('#pick').click(); await ready(sam); const second = await text(sam, '#title');
  await sam.locator('#send').click(); await sam.locator('#pollSend').click();
  await sam.locator('#votes .vote', {hasText: `Your poll: ${second}`}).waitFor();
  await now(kim); await kim.locator('#votes .vote button', {hasText: 'Vote'}).click(); await kim.locator('#out:enabled').click(); await ready(kim);
  await now(alex); await alex.locator('#votes .vote button', {hasText: 'Vote'}).click(); await alex.locator('#no:enabled').click(); await ready(alex);
  await alex.locator('#votes .vote', {hasText: 'It’s a tie. You pick what’s next'}).waitFor();
  assert.equal(await text(alex, '#send'), 'Send to the group');
  await alex.screenshot({path: '/tmp/poll-tie.png'});
  await alex.locator('#votes .vote button', {hasText: 'Pick one for me'}).click();
  await alex.locator('#votes .vote', {hasText: /Your poll|sam’s poll/}).waitFor();
  await now(sam); await sam.locator('#votes .vote button', {hasText: 'Vote'}).click(); await sam.locator('body.voting #yes:enabled').waitFor();
  assert.match(await text(sam, '#ask'), /^Poll from alex/);
  await sam.locator('#yes').click(); await sam.locator('#ask', {hasText: 'Tonight’s movie. Most of you said yes'}).waitFor();
});

check('settings fits the screen it is on', {}, async w => {
  await w.setUp(); await w.as('alex');
  const lefts = page => page.locator('section.card:visible').evaluateAll(all => [...new Set(all.map(x => Math.round(x.getBoundingClientRect().left)))].length);
  for (const [user, sizes] of [['sam', [[1920, 3], [1280, 3], [820, 2], [390, 1], [320, 1]]], ['alex', [[1280, 3], [820, 2], [390, 1]]]]) {
    const page = await device(w); await page.waitForURL('**/signin'); await signIn(page, user); await page.waitForURL(u => !u.pathname.endsWith('/signin'));
    await page.goto(w.url + '/settings'); await page.locator('#you').waitFor();
    for (const [width, columns] of sizes) {
      await page.setViewportSize({width, height: 800});
      assert.equal(await lefts(page), columns, `${user} at ${width}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `${user} at ${width} fits`);
    }
  }
});

check('now playing: an administrator watches, messages and stops', {}, async w => {
  await w.setUp(); await w.as('alex'); w.jellyfin.state.sessions = viewers(); w.jellyfin.state.activity = finished();
  const page = await device(w); await page.waitForURL('**/signin'); await page.goto(w.url + '/now'); await page.waitForURL('**/signin?now');
  await signIn(page, 'sam'); await page.waitForURL('**/now');
  await page.getByRole('heading', {name: '3 people are watching'}).waitFor();
  const lead = page.locator('.stream.lead');
  assert.equal(await lead.locator('.how').innerText(), 'Converting the video, because this device can’t play HEVC video');
  await lead.locator('.art img').waitFor(); assert.ok(await lead.locator('.art img').evaluate(i => i.decode().then(() => i.naturalWidth > 0)));
  for (const width of [1920, 1280, 820, 390, 320]) { await page.setViewportSize({width, height: 800}); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, String(width)); }
  await lead.getByRole('button', {name: 'Send a message'}).click(); await page.locator('#message [name=text]').fill('Dinner is ready'); await page.locator('#message .main-btn').click();
  await page.locator('#message').waitFor({state: 'hidden'}); assert.equal(w.jellyfin.state.commands[0].body.Text, 'Dinner is ready');
  await lead.getByRole('button', {name: 'Stop'}).click(); assert.equal(w.jellyfin.state.commands.length, 1, 'asks first');
  await lead.getByRole('button', {name: 'Yes, stop it for sam'}).click(); await page.getByRole('heading', {name: '2 people are watching'}).waitFor();
  w.jellyfin.state.sessions = []; await page.getByRole('heading', {name: 'Nobody is watching'}).waitFor();
  await page.goto(w.url); assert.ok(await page.locator('#nowLink').waitFor().then(() => true));
  const alex = await device(w); await signIn(alex, 'alex'); await alex.waitForURL(u => !u.pathname.endsWith('/signin')); await share(alex, false); await ready(alex);
  assert.equal(await alex.locator('#nowLink').isVisible(), false);
  await alex.goto(w.url + '/now'); await alex.getByText('Only a Jellyfin administrator').waitFor();
});

check('three movies: open one, swap one, send them, and go back to one', {}, async w => {
  await w.setUp(); const alex = await w.as('alex'); await w.call('/me', {share: true, name: 'Sam'}); await alex('/me', {share: true, name: 'Alex'});
  const page = await device(w); await page.waitForURL('**/signin'); await signIn(page, 'sam'); await ready(page);
  const cards = page.locator('#trioList li'), names = () => page.locator('#trioList h2').allInnerTexts(), three = () => page.locator('#trio:not(.changing) #pickThree:enabled').waitFor();
  await page.locator('#howMany').selectOption('3'); await three();
  const first = await names(); assert.equal(new Set(first).size, 3); assert.equal(await page.locator('#result').isVisible(), false);
  assert.ok(await cards.nth(0).locator('.cover img, .cover span').first().waitFor().then(() => true));
  // open, and back three ways
  await cards.nth(1).locator('.cover').click(); await page.locator('#credits', {hasText: 'Directed by Lena Morrow'}).waitFor();
  assert.equal(await text(page, '#title'), first[1]); assert.match(await text(page, '#ends'), /^(\d+h )?\d+m, ends at \d+:\d\d [AP]M/); assert.equal(await page.locator('#credits li').count(), 6);
  for (const id of ['#open', '#send', '#swap']) assert.ok(await page.locator(id).isVisible(), id);
  for (const id of ['#pick', '#add', '#filters', '#about', '#trio']) assert.equal(await page.locator(id).isVisible(), false, id);
  await page.locator('#back').click(); await cards.nth(1).waitFor(); assert.deepEqual(await names(), first);
  await cards.nth(2).locator('.cover').click(); await page.locator('#back').waitFor(); await page.goBack(); await cards.nth(2).waitFor();
  await cards.nth(0).locator('.cover').click(); await page.locator('#back').waitFor(); await page.keyboard.press('Escape'); await cards.nth(0).waitFor(); assert.deepEqual(await names(), first);
  // swap from the row, and from the closer look
  await cards.nth(0).getByRole('button', {name: /^Swap/}).click(); await three(); const second = await names();
  assert.notEqual(second[0], first[0]); assert.deepEqual(second.slice(1), first.slice(1));
  await cards.nth(2).locator('.cover').click(); await page.locator('#swap').click();
  await page.waitForFunction(old => document.getElementById('title').textContent !== old, second[2]); const swapped = await text(page, '#title');
  await page.locator('#back').click(); await cards.nth(2).waitFor(); assert.deepEqual(await names(), [second[0], second[1], swapped]);
  for (const width of [1920, 1280, 820, 390, 320]) { await page.setViewportSize({width, height: 800}); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, String(width)); }
  await page.setViewportSize({width: 1280, height: 800});
  // all three go to Alex, who chooses
  await page.locator('#sendThree').click(); await page.locator('#votes', {hasText: 'Waiting for Alex to choose from'}).waitFor(); assert.equal(await text(page, '#sendThree'), 'Sent');
  const [vote] = (await alex('/votes')).votes; assert.deepEqual(vote.options.map(m => m.title).sort(), (await names()).sort());
  await alex('/votes/answer', {id: vote.id, movie: vote.options[1].id, yes: true});
  await page.evaluate(() => check()); await page.locator('#votes', {hasText: 'Tonight:'}).getByRole('button', {name: 'See it'}).click();
  await page.locator('#ask', {hasText: 'both said yes'}).waitFor(); assert.equal(await page.locator('#trio').isVisible(), false);
  await page.locator('#later').click(); await cards.nth(0).waitFor(); assert.equal(await cards.count(), 3);
  // one card at a time
  await page.evaluate(() => change('/votes/end', {id: votes[0].id})); const one = (await names())[0];
  await cards.nth(0).getByRole('button', {name: 'Send to Alex'}).click(); await page.locator('#votes', {hasText: `Waiting for Alex to vote on ${one}`}).waitFor();
  // remembered, and back to one, which has the closer look too
  await page.reload(); await three(); assert.equal(await cards.count(), 3);
  await page.locator('#howMany').selectOption('1'); await ready(page); assert.equal(await page.locator('#trio').isVisible(), false);
  const single = await text(page, '#title'); await page.locator('#about').click(); await page.locator('#credits', {hasText: 'Cast'}).waitFor(); await page.locator('#back', {hasText: 'Back'}).click();
  await page.locator('#pick').waitFor(); assert.equal(await text(page, '#title'), single); await pick(page);
});
check('three movies: by yourself, with nothing left to swap', {count: 3}, async w => {
  await w.setUp(); const page = await device(w); await page.waitForURL('**/signin'); await signIn(page, 'sam'); await ready(page);
  await page.locator('#howMany').selectOption('3'); await page.locator('#trioList li').nth(2).waitFor();
  assert.equal(await page.locator('#sendThree').isVisible(), false); assert.equal(await page.getByRole('button', {name: /^Send to/}).count(), 0);
  await page.getByRole('button', {name: /^Swap/}).first().click(); await page.locator('#count', {hasText: 'Nothing else matches'}).waitFor(); assert.equal(await page.locator('#trioList li').count(), 3);
  await page.locator('.cover').first().click(); await page.locator('#open').waitFor(); assert.equal(await page.locator('#open').evaluate(x => getComputedStyle(x).backgroundColor), 'rgb(255, 255, 255)');
});

check('three movies and group polls: all three to the group, and a turn after a tie', {env: {POLL_MINUTE_MS: '60000'}}, async w => {
  await w.setUp(); const alex = await w.as('alex'), kim = await w.as('kim');
  for (const [call, name] of [[w.call, 'Sam'], [alex, 'Alex'], [kim, 'Kim']]) await call('/me', {share: true, name});
  const page = await device(w); await page.waitForURL('**/signin'); await page.evaluate(() => { store.set('noNotify', true); store.set('three', true); }); await signIn(page, 'sam');
  const cards = page.locator('#trioList li'), names = () => page.locator('#trioList h2').allInnerTexts(), refresh = () => page.evaluate(() => check());
  await page.locator('#pickThree:enabled').waitFor(); assert.equal(await text(page, '#sendThree'), 'Send all three to…'); const mine = await names();
  await page.locator('#sendThree').click(); await page.locator('#sendTo[open]').waitFor(); await page.locator('#sendCancel').click(); assert.equal(await page.locator('#sendThree').isEnabled(), true);
  await page.locator('#sendThree').click(); await page.locator('#pollSend', {hasText: 'Send to 2 people'}).click();
  await page.locator('#votes', {hasText: 'You sent 3 ideas to the group'}).waitFor(); assert.equal(await text(page, '#sendThree'), 'Sent');
  const [poll] = (await alex('/votes')).polls; assert.deepEqual(poll.options.map(m => m.title).sort(), mine.sort());
  // ticking them full screen, then back to the three
  await page.locator('#votes').getByRole('button', {name: 'Vote'}).click(); await page.locator('#optionsTitle', {hasText: 'Which would you watch?'}).waitFor(); assert.equal(await page.locator('#trio').isVisible(), false);
  await page.locator('#optionsList .result').first().click(); await page.locator('#picksSend').click(); await cards.nth(2).waitFor(); assert.deepEqual((await names()).sort(), mine);
  // one movie from a card, a tie, and it's sam's turn, who sends three from the picker
  await alex('/polls/start', {to: poll.people.filter(p => !p.me && p.name !== 'Alex').map(p => p.id), movie: poll.options[0].id, minutes: 15, filters: {}});
  const next = (await alex('/votes')).polls.find(p => p.mine); await kim('/polls/answer', {id: next.id, answer: 'out'}); await w.call('/polls/answer', {id: next.id, answer: 'no'});
  await refresh(); await page.locator('#votes', {hasText: 'You pick what’s next'}).waitFor(); assert.equal(await text(page, '#sendThree'), 'Send all three to the group');
  assert.equal(await cards.nth(0).locator('[data-send]').innerText(), 'Send to the group');
  await page.locator('#pickThree').click(); await page.locator('#trio:not(.changing) #pickThree:enabled').waitFor(); await page.locator('#sendThree').click();
  await page.locator('#sendThree', {hasText: 'Sent'}).waitFor(); assert.equal((await alex('/votes')).polls.find(p => p.id === next.id).options.length, 3);
  // a poll takes over from the closer look, and an agreed movie leads back to the three
  await cards.nth(1).locator('.cover').click(); await page.locator('#back').waitFor();
  await alex('/polls/answer', {id: next.id, picks: [(await alex('/votes')).polls.find(p => p.id === next.id).options[0].id]}); await w.call('/polls/answer', {id: next.id, picks: []});
  await refresh(); await page.locator('#votes', {hasText: 'Tonight:'}).getByRole('button', {name: 'See it'}).first().click(); await page.locator('#ask', {hasText: 'Most of you said yes'}).waitFor();
  assert.equal(await page.locator('#back').isVisible(), false); await page.locator('#later').click(); await cards.nth(2).waitFor();
});

check('three movies: they stand on the shelf, and picking again slides and drops them', {}, async w => {
  await w.setUp(); const page = await device(w, {reducedMotion: 'no-preference'}); await page.waitForURL('**/signin'); await page.evaluate(() => store.set('three', true)); await signIn(page, 'sam');
  const ready3 = () => page.locator('#trio:not(.changing) #pickThree:enabled').waitFor(), names = () => page.locator('#trioList h2').allInnerTexts(), still = () => page.waitForFunction(() => !document.getAnimations().length);
  await ready3(); await still();
  for (const width of [1920, 1280, 1000, 820, 770]) {
    await page.setViewportSize({width, height: 900});
    const gap = await page.evaluate(() => { const list = document.getElementById('trioList'), top = list.getBoundingClientRect().top + parseFloat(getComputedStyle(list, '::before').top); return [...list.querySelectorAll('.cover')].map(c => Math.abs(c.getBoundingClientRect().bottom - top)); });
    assert.ok(gap.every(g => g < 1.5), `${width}: ${gap}`); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, String(width));
  }
  const first = await names(); await page.locator('#pickThree').click(); await page.waitForFunction(() => document.getAnimations().length > 2); await ready3(); await still();
  const second = await names(); assert.equal(second.length, 3); assert.ok(second.every(n => !first.includes(n)));
  // opening one while the others are sliding off keeps the ones that were there
  await page.locator('#pickThree').click(); await page.waitForFunction(() => document.getAnimations().length > 2); await page.evaluate(() => openMovie(trio[1]));
  await page.locator('#back').click(); await page.locator('.cover').nth(2).waitFor(); await still(); assert.deepEqual(await names(), second);
  assert.ok(await page.locator('.cover').evaluateAll(all => all.every(c => getComputedStyle(c).opacity === '1' && getComputedStyle(c).transform === 'none')));
  await page.getByRole('button', {name: /^Swap/}).first().click(); await ready3(); await still(); const third = await names(); assert.notEqual(third[0], second[0]); assert.deepEqual(third.slice(1), second.slice(1));
});
