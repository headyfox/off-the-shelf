// The choosing itself, without a server.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const picker = require('../picker.js');

const lib = (id, x = {}) => ({id: String(id), tmdb: '', title: 'M' + id, year: 1990, minutes: 100, genres: ['Drama'], watched: false, trailers: [], ...x});
const sam = {id: 's', name: 'sam'}, alex = {id: 'a', name: 'alex'};

test('one list from two libraries', () => {
  const list = picker.combine([
    {person: sam, movies: [lib(1), lib(2, {tmdb: '20', watched: true}), lib(3, {tmdb: '30'}), lib(4, {tmdb: '30'})]},
    {person: alex, movies: [lib(1, {watched: true}), lib(9, {tmdb: '20', watched: true}), lib(5)]}]);
  assert.deepEqual(list.map(m => [m.id, m.watched, m.owners.size, m.seenBy.map(p => p.name).join()]),
    [['1', true, 2, 'alex'], ['2', true, 2, 'sam,alex'], ['3', false, 1, ''], ['4', false, 1, ''], ['5', false, 1, '']], 'the same movie joins up by id or TMDB id, but two copies in one library stay two');
});

test('filters', () => {
  const list = [lib(1), lib(2, {minutes: 0}), lib(3, {year: 1989, genres: ['Comedy', 'Horror']}), lib(4, {watched: true, minutes: 91}), lib(5, {year: 0, genres: []})];
  const ids = f => list.filter(picker.matches(picker.cleanFilters(f))).map(m => m.id).join('');
  assert.equal(ids({}), '12345'); assert.equal(ids({genre: 'Horror'}), '3'); assert.equal(ids({decade: '1980'}), '3'); assert.equal(ids({unwatched: true}), '1235');
  assert.equal(ids({length: '90'}), '', 'unknown lengths don’t count as short'); assert.equal(ids({length: 120}), '1345');
  for (const f of [null, 'x', [], {where: 'x', genre: {}, length: '-1', decade: 'x', unwatched: 'yes'}]) assert.deepEqual(picker.cleanFilters(f), {where: null, genre: '', length: 0, decade: 0, language: '', unwatched: false});
  assert.deepEqual(picker.options(list, false), {genres: ['Comedy', 'Drama', 'Horror'], decades: [1990, 1980]});
  assert.ok(picker.options(list, true).genres.includes('Western'));
});

test('where to look', () => {
  const streaming = {region: 'US', services: [{id: 8}, {id: 15}]}, at = where => { const p = picker.places(picker.cleanFilters({where}), streaming); return [p.library, p.streaming?.services.map(x => x.id).join()]; };
  assert.deepEqual(at(undefined), [true, '8,15']); assert.deepEqual(at(['library']), [true, undefined]); assert.deepEqual(at(['15']), [false, '15']); assert.deepEqual(at(['library', 8]), [true, '8']);
  for (const nothing of [[], ['999'], [null, {}]]) assert.deepEqual(at(nothing), [true, '8,15'], 'a service that’s gone can’t leave you with nothing');
  assert.deepEqual(picker.places({where: ['8']}, null), {library: true, streaming: null});
});

test('searching the library by name', () => {
  const list = ['Amélie', 'The Spider-Man Story', 'Spider', 'Ocean’s Eleven', 'Fast & Loud', '1917', 'Blade Runner 2049', 'Blade Runner', 'Her Night Out', 'Other Night'].map((title, i) => lib(i, {title, year: 2000 + i}));
  const find = q => picker.searchLibrary([...list, lib('d1', {title: 'Dune', year: 1984}), lib('d2', {title: 'Dune', year: 2021})], q).map(x => `${x.m.title} ${x.m.year}`);
  assert.deepEqual(find('amelie'), ['Amélie 2000']); assert.deepEqual(find('spider man'), ['The Spider-Man Story 2001']); assert.deepEqual(find('SPIDER'), ['Spider 2002', 'The Spider-Man Story 2001'], 'exact first');
  assert.deepEqual(find('oceans'), ['Ocean’s Eleven 2003']); assert.deepEqual(find('fast and'), ['Fast & Loud 2004']); assert.deepEqual(find('1917'), ['1917 2005']);
  assert.deepEqual(find('blade runner 2049'), ['Blade Runner 2049 2006']); assert.deepEqual(find('dune 1984'), ['Dune 1984']); assert.deepEqual(find('dune (2021)'), ['Dune 2021']); assert.deepEqual(find('dune'), ['Dune 2021', 'Dune 1984']);
  assert.deepEqual(find('her'), ['Her Night Out 2008'], 'not the middle of “Other”'); for (const none of ['', '  ', '!!', 'zzz']) assert.deepEqual(find(none), []);
});

test('nothing repeats until everything has come up, and never twice in a row', () => {
  const pool = [1, 2, 3, 4].map(i => lib(i)), seen = new Set(), order = Array.from({length: 400}, () => picker.chooseLibrary(pool, seen).id);
  for (let i = 0; i < 400; i += 4) assert.equal(new Set(order.slice(i, i + 4)).size, 4);
  for (let i = 1; i < 400; i++) assert.notEqual(order[i], order[i - 1]);
  assert.equal(picker.chooseLibrary([lib(1)], seen).id, '1'); assert.equal(picker.chooseLibrary([lib(1)], seen).id, '1');
});

test('even odds', () => {
  const pool = [1, 2, 3, 4, 5].map(i => lib(i)), times = {};
  for (let i = 0; i < 10000; i++) { const {id} = picker.chooseLibrary(pool, new Set()); times[id] = (times[id] || 0) + 1; }
  for (const n of Object.values(times)) assert.ok(n > 1750 && n < 2250, JSON.stringify(times));       // 2000 each. 250 off is over six standard deviations
});

// total movies on TMDB, of which the even ids can only be rented
const fakeTmdb = (total, asked = []) => async (route, q) => {
  asked.push(route);
  if (route === '/discover/movie') { const start = (q.get('page') - 1) * 20; return {total_results: total, results: Array.from({length: Math.max(0, Math.min(20, total - start))}, (_, i) => ({id: start + i + 1, title: 'S' + (start + i + 1)}))}; }
  const id = +route.split('/')[2];
  return {runtime: 90, genres: [], 'watch/providers': {results: {US: {[id % 2 ? 'flatrate' : 'rent']: [{provider_id: 8, provider_name: 'Netflix'}]}}}};
};
const stream = {region: 'US', services: [{id: 8, name: 'Netflix'}]};
for (const total of [30, 900]) test(`streaming: ${total} to choose from, never a rental, a repeat or a library movie`, async () => {
  const p = picker(fakeTmdb(total)), filters = picker.cleanFilters({}), catalog = await p.catalog(filters, stream), seen = new Set(), got = [];
  for (let i = 0; i < 14; i++) got.push((await p.choose({movies: [lib(1, {tmdb: '3'})], pool: [], both: true, catalog, filters, seen})).tmdb);
  assert.equal(new Set(got).size, 14); assert.ok(got.every(id => id % 2 === 1 && id !== '3'));
  if (total === 30) assert.notEqual((await p.choose({movies: [lib(1, {tmdb: '3'})], pool: [], both: true, catalog, filters, seen})).tmdb, got.at(-1), 'starts over once all 14 have come up');
});
test('streaming: about half the picks when the library matches too, and what TMDB said is remembered', async () => {
  const asked = [], p = picker(fakeTmdb(900, asked)), filters = picker.cleanFilters({}), pool = Array.from({length: 2000}, (_, i) => lib('l' + i)), seen = new Set();
  let streamed = 0;
  for (let i = 0; i < 400; i++) if ((await p.choose({movies: pool, pool, both: true, catalog: await p.catalog(filters, stream), filters, seen})).services) streamed++;
  assert.ok(streamed > 130 && streamed < 270, String(streamed));
  assert.ok(asked.filter(x => x === '/discover/movie').length <= 45);
});
test('language: a movie in another one is out, and one nobody can place stays in', async () => {
  const list = [lib(1, {language: 'en'}), lib(2, {language: 'fr'}), lib(3, {language: ''})], ids = f => list.filter(picker.matches(picker.cleanFilters(f))).map(m => m.id).join('');
  assert.equal(ids({}), '123'); assert.equal(ids({language: 'en'}), '13'); assert.equal(ids({language: 'fr'}), '23');
  for (const language of ['English', 'e', 5, ['en', 'fr'], 'en|fr']) assert.equal(picker.cleanFilters({language}).language, '');
  const queries = [], p = picker(async (route, q) => { queries.push(q.get('with_original_language')); return {total_results: 0, results: []}; });
  for (const f of [{}, {language: 'en'}]) await p.catalog(picker.cleanFilters(f), stream);
  assert.deepEqual(queries, [null, 'en']);
});
test('streaming: nothing is marked as shown once nobody is waiting', async () => {
  const p = picker(fakeTmdb(30)), filters = picker.cleanFilters({}), catalog = await p.catalog(filters, stream), seen = new Set();
  await p.choose({movies: [], pool: [], both: true, catalog, filters, seen, gone: () => true});
  assert.equal(seen.size, 0);
});
test('streaming: a genre TMDB doesn’t have matches nothing', async () => {
  for (const genre of ['Nope', 'constructor']) assert.equal((await picker(fakeTmdb(30)).catalog(picker.cleanFilters({genre}), stream)).total, 0);
});
