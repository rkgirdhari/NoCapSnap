import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { compile } from 'svelte/compiler';

const route = new URL('../src/routes/history/+page.svelte', import.meta.url);
const source = readFileSync(route, 'utf8');
const script = source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1]
  .replace(/^\s*import .*;\s*$/gm, '');
const javascript = ts.transpileModule(script, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;

// Exercise the route's real async functions with identity rune stubs. This is
// source/logic coverage, not a mounted DOM, native bridge, or Android test.
function history(overrides = {}) {
  let mount;
  const bridge = {
    list: async () => [],
    profile: async () => ({ signedIn: true }),
    activity: async () => summary([]),
    onSyncUpdated: async () => () => {},
    syncNow: async () => ({ synced: 0, refused: 0, stopped: null }),
    ...overrides,
  };
  const state = (value) => value;
  const derived = Object.assign((value) => value, { by: (read) => read() });
  const api = new Function('onMount', 'bridge', '$state', '$derived', 'dayLabel', 'whenLabel', `${javascript}
    return {
      load, loadOlder, retry,
      snapshot: () => ({ captures, profile, activity, loaded, loading, loadingOlder,
        profileLoading, hasMore, error, olderError, profileError, activityError,
        listenerError, syncing, syncNote, nextOffset }),
    };
  `)((callback) => { mount = callback; }, bridge, state, derived, (date) => date, (date) => date);
  return { ...api, mount: () => mount() };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function capture(index, syncState = 'synced', extra = {}) {
  return {
    clientId: `capture-${index}`,
    capturedAt: new Date(Date.UTC(2026, 11, 10) - index * 1000).toISOString(),
    syncState,
    syncedAt: syncState === 'synced' ? '2026-12-10T12:00:00.000Z' : null,
    isDemo: false,
    guestUrl: null,
    guestExpiresAt: null,
    ...extra,
  };
}
function summary(store) {
  return {
    pending: store.filter((item) => item.syncState === 'pending' && !item.isDemo).length,
    lastSynced: store.reduce((latest, item) => item.syncedAt && (!latest || item.syncedAt > latest) ? item.syncedAt : latest, null),
    total: store.length,
    today: 0,
    week: 0,
    mostCaptured: [],
  };
}

test('history Svelte markup compiles without warnings and exposes explicit states/actions', () => {
  const result = compile(source, { filename: route.pathname, generate: 'server' });
  assert.deepEqual(result.warnings.map((warning) => warning.code), []);
  assert.match(source, /Loading history…/);
  assert.match(source, /Refreshing history…/);
  assert.match(source, /onclick=\{load\}[^>]*>Reload history/);
  assert.match(source, /loaded && !loading && !captures.length && !error/);
  assert.match(source, /href="\/capture"/);
  assert.match(source, /onclick=\{loadOlder\}/);
  assert.match(source, /Retry loading older/);
  assert.match(source, /const pending = \$derived\(activity\?\.pending \?\? 0\)/);
  assert.match(source, /const lastSynced = \$derived\(activity\?\.lastSynced \?\? null\)/);
  assert.match(source, /\{#if activity && activity.total > 0\}/);
  assert.match(source, /\{:else if profile && !profileError\}/);
  assert.match(source, /<PlateRow \{capture\} \/>/);
});

test('a failed profile does not discard readable captures and a refresh clears its error', async () => {
  let failProfile = true;
  const plate = capture(1);
  const page = history({
    list: async () => [plate],
    profile: async () => { if (failProfile) throw new Error('profile offline'); return { signedIn: true }; },
    activity: async () => summary([plate]),
  });
  await page.load();
  assert.deepEqual(page.snapshot().captures, [plate]);
  assert.equal(page.snapshot().error, null);
  assert.equal(page.snapshot().profileError, 'profile offline');
  assert.equal(page.snapshot().profile, null);
  failProfile = false;
  await page.load();
  assert.equal(page.snapshot().profileError, null);
  assert.equal(page.snapshot().profile.signedIn, true);
});

test('captures finish loading independently of slow profile and activity reads', async () => {
  const profile = deferred();
  const activity = deferred();
  const page = history({ list: async () => [capture(1)], profile: () => profile.promise, activity: () => activity.promise });
  const reading = page.load();
  assert.equal(page.snapshot().loading, true);
  await tick();
  assert.equal(page.snapshot().loaded, true);
  assert.equal(page.snapshot().loading, false);
  assert.equal(page.snapshot().captures.length, 1);
  assert.equal(page.snapshot().profileLoading, true);
  profile.resolve({ signedIn: true });
  activity.resolve(summary([capture(1)]));
  await reading;
  assert.equal(page.snapshot().profileLoading, false);
});

test('transient list failure recovers to the empty state without a stale list alert', async () => {
  let fail = true;
  const page = history({ list: async () => { if (fail) throw new Error('store unavailable'); return []; } });
  await page.load();
  assert.equal(page.snapshot().loaded, true);
  assert.equal(page.snapshot().error, 'store unavailable');
  fail = false;
  await page.load();
  assert.equal(page.snapshot().error, null);
  assert.equal(page.snapshot().captures.length, 0);
  assert.equal(page.snapshot().loaded, true);
  assert.equal(page.snapshot().loading, false);
});

test('501-record store exposes record 501 and full-store pending outside the visible page', async () => {
  const store = Array.from({ length: 501 }, (_, index) => capture(index, index === 500 ? 'pending' : 'synced'));
  const calls = [];
  let synced = 0;
  const page = history({
    list: async (limit, offset) => { calls.push([limit, offset]); return store.slice(offset, offset + limit); },
    activity: async (...bounds) => {
      assert.equal(bounds.length, 4);
      assert.ok(bounds.every((bound) => Number.isFinite(Date.parse(bound))));
      assert.ok(Date.parse(bounds[0]) <= Date.parse(bounds[3]));
      assert.ok(Date.parse(bounds[1]) > Date.parse(bounds[3]));
      assert.ok(Date.parse(bounds[2]) <= Date.parse(bounds[0]));
      return summary(store);
    },
    syncNow: async () => { synced += 1; return { synced: 0, refused: 0, stopped: null }; },
  });
  await page.load();
  assert.equal(page.snapshot().captures.length, 500);
  assert.equal(page.snapshot().captures.filter((plate) => plate.syncState === 'pending').length, 0);
  assert.equal(page.snapshot().activity.pending, 1);
  assert.equal(page.snapshot().activity.total, 501);
  assert.equal(page.snapshot().profile.signedIn, true);
  assert.equal(page.snapshot().hasMore, true);
  await page.loadOlder();
  assert.deepEqual(calls, [[500, 0], [500, 500]]);
  assert.equal(page.snapshot().captures.at(-1).clientId, 'capture-500');
  assert.equal(page.snapshot().captures.length, 501);
  assert.equal(page.snapshot().hasMore, false);
  await page.retry();
  assert.equal(synced, 1);
});

test('last acknowledgement remains exact when all 500 visible plates are pending', async () => {
  const store = Array.from({ length: 501 }, (_, index) => capture(index, index === 500 ? 'synced' : 'pending'));
  const page = history({ list: async (limit, offset) => store.slice(offset, offset + limit), activity: async () => summary(store) });
  await page.load();
  assert.ok(page.snapshot().captures.every((plate) => plate.syncedAt === null));
  assert.equal(page.snapshot().activity.lastSynced, '2026-12-10T12:00:00.000Z');
  assert.equal(page.snapshot().activity.pending, 500);
});

test('aggregate failure is separate, never fabricates Never, and clears on recovery', async () => {
  let fail = true;
  const plate = capture(1);
  const page = history({ list: async () => [plate], activity: async () => { if (fail) throw new Error('status unavailable'); return summary([plate]); } });
  await page.load();
  assert.deepEqual(page.snapshot().captures, [plate]);
  assert.equal(page.snapshot().error, null);
  assert.equal(page.snapshot().activity, null);
  assert.equal(page.snapshot().activityError, 'status unavailable');
  fail = false;
  await page.load();
  assert.equal(page.snapshot().activityError, null);
  assert.equal(page.snapshot().activity.lastSynced, plate.syncedAt);
});

test('older-page failure preserves history and retries the same offset without duplicate rows', async () => {
  const first = Array.from({ length: 500 }, (_, index) => capture(index));
  const calls = [];
  let fail = true;
  const page = history({ list: async (limit, offset) => {
    calls.push([limit, offset]);
    if (offset === 0) return first;
    if (fail) throw new Error('older unavailable');
    return [first.at(-1), capture(500)];
  } });
  await page.load();
  await page.loadOlder();
  assert.equal(page.snapshot().captures.length, 500);
  assert.equal(page.snapshot().olderError, 'older unavailable');
  assert.equal(page.snapshot().nextOffset, 500);
  assert.equal(page.snapshot().hasMore, true);
  assert.equal(page.snapshot().loadingOlder, false);
  fail = false;
  await page.loadOlder();
  assert.deepEqual(calls, [[500, 0], [500, 500], [500, 500]]);
  assert.equal(page.snapshot().olderError, null);
  assert.equal(page.snapshot().captures.length, 501);
  assert.equal(new Set(page.snapshot().captures.map((plate) => plate.clientId)).size, 501);
  assert.equal(page.snapshot().nextOffset, 502);
});

test('exactly 500 captures end cleanly after an empty older page', async () => {
  const store = Array.from({ length: 500 }, (_, index) => capture(index));
  const page = history({ list: async (limit, offset) => store.slice(offset, offset + limit) });
  await page.load();
  assert.equal(page.snapshot().hasMore, true);
  await page.loadOlder();
  assert.equal(page.snapshot().captures.length, 500);
  assert.equal(page.snapshot().hasMore, false);
});

test('a superseded refresh cannot overwrite the newer captures, profile, or status', async () => {
  const stale = deferred();
  let lists = 0;
  const staleProfile = deferred();
  let profiles = 0;
  const staleActivity = deferred();
  let activities = 0;
  const page = history({
    list: () => ++lists === 1 ? stale.promise : Promise.resolve([capture(2)]),
    profile: () => ++profiles === 1 ? staleProfile.promise : Promise.resolve({ signedIn: true }),
    activity: () => ++activities === 1 ? staleActivity.promise : Promise.resolve(summary([capture(2)])),
  });
  const old = page.load();
  await page.load();
  stale.resolve([capture(1)]);
  staleProfile.reject(new Error('obsolete profile error'));
  staleActivity.reject(new Error('obsolete aggregate error'));
  await old;
  assert.equal(page.snapshot().captures[0].clientId, 'capture-2');
  assert.equal(page.snapshot().profile.signedIn, true);
  assert.equal(page.snapshot().profileError, null);
  assert.equal(page.snapshot().activityError, null);
  assert.equal(page.snapshot().activity.total, 1);
});

test('refresh invalidates an outstanding older-page read', async () => {
  const older = deferred();
  let firstReads = 0;
  const first = Array.from({ length: 500 }, (_, index) => capture(index));
  const page = history({ list: (limit, offset) => offset > 0 ? older.promise : Promise.resolve(++firstReads === 1 ? first : [capture(999)]) });
  await page.load();
  const old = page.loadOlder();
  await page.load();
  older.resolve([capture(500)]);
  await old;
  assert.deepEqual(page.snapshot().captures.map((plate) => plate.clientId), ['capture-999']);
  assert.equal(page.snapshot().loadingOlder, false);
});

test('deferred registration after unmount unsubscribes once and ignores future callbacks/reads', async () => {
  const listener = deferred();
  const list = deferred();
  const profile = deferred();
  const activity = deferred();
  let callback;
  let listCalls = 0;
  let unsubscribes = 0;
  const page = history({
    list: () => { listCalls += 1; return list.promise; },
    profile: () => profile.promise,
    activity: () => activity.promise,
    onSyncUpdated: (update) => { callback = update; return listener.promise; },
  });
  const cleanup = page.mount();
  cleanup();
  listener.resolve(() => { unsubscribes += 1; });
  list.resolve([capture(1)]);
  profile.resolve({ signedIn: true });
  activity.resolve(summary([capture(1)]));
  await tick();
  assert.equal(unsubscribes, 1);
  assert.equal(page.snapshot().captures.length, 0);
  assert.equal(page.snapshot().profile, null);
  assert.equal(page.snapshot().activity, null);
  assert.equal(page.snapshot().loaded, false);
  callback();
  await page.load();
  assert.equal(listCalls, 1);
});

test('normal mount/unmount cycles return the mocked listener count to baseline', async () => {
  let listeners = 0;
  for (let index = 0; index < 3; index += 1) {
    const page = history({ onSyncUpdated: async () => { listeners += 1; return () => { listeners -= 1; }; } });
    const cleanup = page.mount();
    await tick();
    assert.equal(listeners, 1);
    cleanup();
    assert.equal(listeners, 0);
  }
});

test('listener rejection is handled without hiding history or producing an unhandled rejection', async () => {
  const plate = capture(1);
  const page = history({ list: async () => [plate], onSyncUpdated: async () => { throw new Error('listener unavailable'); } });
  const cleanup = page.mount();
  await tick();
  assert.deepEqual(page.snapshot().captures, [plate]);
  assert.equal(page.snapshot().listenerError, 'listener unavailable');
  assert.equal(page.snapshot().error, null);
  cleanup();
});

test('sync completion after unmount does not set a note or reload captures', async () => {
  const sync = deferred();
  let listCalls = 0;
  const page = history({ list: async () => { listCalls += 1; return []; }, syncNow: () => sync.promise });
  const cleanup = page.mount();
  await tick();
  const retrying = page.retry();
  cleanup();
  sync.resolve({ synced: 1, refused: 0, stopped: null });
  await retrying;
  assert.equal(listCalls, 1);
  assert.equal(page.snapshot().syncNote, null);
});
