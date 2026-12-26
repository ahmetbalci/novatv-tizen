// Run with node --test tests/tv.test.mjs after npm ci. No TV or credentials required.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
globalThis.window = { addEventListener() {} };
globalThis.document = { hidden: true };
const { TizenAvPlayEngine } = await vite.ssrLoadModule('/src/player/tizenAvPlay.ts');
const { searchCatalog } = await vite.ssrLoadModule('/src/services/catalogSearch.ts');
const { matchActorInCatalog } = await vite.ssrLoadModule('/src/services/actorService.ts');

function player(t) {
  const loads = [];
  const errors = [];
  const seeks = [];
  let state = 'NONE';
  const av = {
    getState: () => state,
    open(url) { state = 'IDLE'; loads.push({ url }); },
    setListener(listener) { loads.at(-1).listener = listener; },
    seekTo(ms, done) { seeks.push([state, ms]); done(); },
    prepareAsync(done, fail) { Object.assign(loads.at(-1), { done, fail }); },
    getDuration: () => 600000,
    setDisplayRect() {}, setDisplayMethod() {}, setBufferingParam() {},
    getTotalTrackInfo: () => [], getCurrentStreamInfo: () => [],
    play() { state = 'PLAYING'; },
    pause() { state = 'PAUSED'; },
    stop() { state = 'IDLE'; },
    close() { state = 'NONE'; },
  };
  window.webapis = { avplay: av };
  const engine = new TizenAvPlayEngine({
    onStateChange() {}, onTracksUpdate() {}, onTimeUpdate() {}, onStatsUpdate() {},
    onSubtitleCue() {}, onBufferingProgress() {}, onEnded() {},
    onError(message) { errors.push(message); },
  });
  t.after(() => engine.destroy());
  return { engine, av, loads, errors, seeks };
}

test('seek waits for prepare, uses the latest target and preserves pause', async t => {
  const { engine, av, loads, seeks } = player(t);
  await engine.load({ url: 'movie', isLive: false, startPositionSec: 32 });
  engine.seekTo(50);
  engine.seekTo(70);
  assert.deepEqual(seeks, [['IDLE', 32000]]);
  loads[0].done();
  engine.pause();
  await wait(120);
  assert.deepEqual(seeks, [['IDLE', 32000], ['IDLE', 70000]]);
  loads[1].done();
  assert.equal(av.getState(), 'PAUSED');
  engine.seekTo(120);
  engine.destroy();
  await wait(120);
  assert.equal(loads.length, 2);
});

test('duplicate native failures trigger a single fallback and bounded retries', async t => {
  const { engine, loads, errors } = player(t);
  await engine.load({ url: 'ts', fallbackUrl: 'hls', isLive: true });
  loads[0].listener.onerror();
  loads[0].fail();
  await wait(120);
  loads[0].done();
  loads[1].fail();
  await wait(520);
  loads[2].fail();
  loads[2].listener.onerror();
  assert.deepEqual(loads.map(l => l.url), ['ts', 'hls', 'ts']);
  assert.equal(errors.length, 1);
});

test('switching channel cancels pending retries and ignores stale events', async t => {
  const { engine, av, loads, errors } = player(t);
  await engine.load({ url: 'one', fallbackUrl: 'two', isLive: true });
  loads[0].fail();
  await engine.load({ url: 'three', isLive: true });
  loads[1].done();
  loads[0].listener.onstreamcompleted();
  await wait(130);
  assert.equal(loads.length, 2);
  assert.equal(av.getState(), 'PLAYING');
  assert.deepEqual(errors, []);
});

test('Turkish search handles block boundaries, caps, and cancellation', async () => {
  const movies = Array.from({ length: 45000 }, (_, id) => ({ id, name: 'Örnek ' + id }));
  for (const i of [255, 256, 44999]) movies[i].name = 'IŞIK';
  const catalog = { liveChannels: [], vodMovies: movies, seriesList: [] };
  let stale = false;
  const cancel = searchCatalog(catalog, 'missing', () => { stale = true; });
  cancel();
  const search = q => new Promise(resolve => searchCatalog(catalog, q, resolve));
  assert.deepEqual((await search(' ışık ')).movies.map(m => m.id), [255, 256, 44999]);
  assert.equal((await search('ör')).movies.length, 36);
  assert.equal(stale, false);
});

test('concurrent cast and credit lookups match independently', async () => {
  const movie = { id: 'movie', tmdbId: '42', name: 'Örnek film' };
  const show = { id: 'show', cast: 'Ada Kaya', name: 'Dizi' };
  const catalog = { vodMovies: [movie], seriesList: [show] };
  const [cast, credit] = await Promise.all([
    matchActorInCatalog('Ada Kaya', catalog),
    matchActorInCatalog('Başka Oyuncu', catalog, { credits: [{ tmdbId: '42', aliases: [] }] }),
  ]);
  assert.deepEqual(cast.series, [show]);
  assert.deepEqual(credit.movies, [movie]);
});

const { keepTop, sortInBatches } = await vite.ssrLoadModule('/src/services/ranking.ts');

test('home rankings preserve provider order on ties and cap each rail', () => {
  const items = Array.from({ length: 30000 }, (_, id) => ({ id, value: id * 29 % 115 }));
  const compare = (a, b) => b.value - a.value;
  const expected = items.slice().sort(compare);
  for (const limit of [10, 16, 18]) {
    const top = [];
    for (const item of items) keepTop(top, item, limit, compare);
    assert.deepEqual(top, expected.slice(0, limit));
  }
});

test('background sort yields and agrees with a stable sort including partial blocks', () => {
  for (const size of [0, 1, 127, 128, 129, 512, 513, 30001]) {
    const items = Array.from({ length: size }, (_, i) => i);
    const rank = n => n * 31 % 257;
    const job = sortInBatches(items, rank, (a, b) => b - a);
    let step = job.next();
    if (size > 128) assert.equal(step.done, false);
    while (!step.done) step = job.next();
    assert.deepEqual(step.value, items.slice().sort((a, b) => rank(b) - rank(a)));
    assert.ok(items.every((value, i) => value === i));
  }
});
