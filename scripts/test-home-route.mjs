#!/usr/bin/env node
// Run: node --test scripts/test-home-route.mjs
// These are source/isolated script fixtures, not DOM, native, or Android tests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

process.env.TZ = 'America/New_York';
const appRequire = createRequire(new URL('../app/package.json', import.meta.url));
const ts = appRequire('typescript');
const { compile } = appRequire('svelte/compiler');
const route = readFileSync(new URL('../app/src/routes/+page.svelte', import.meta.url), 'utf8');
const format = readFileSync(new URL('../app/src/lib/format.ts', import.meta.url), 'utf8');
const script = route.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const transpile = (input) => ts.transpileModule(input, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const formatContext = vm.createContext({ exports: {}, Intl, Date });
vm.runInContext(transpile(format), formatContext);
const { greeting, isSameLocalDay, serviceLine } = formatContext.exports;
// Model rune reads as getters. This executes the actual route script, but does
// not model Svelte DOM updates or accessibility announcements.
const fixtureScript = script
  .replace(/^\s*import .*;$/gm, '')
  .replace(/const (\w+) = \$derived\(([\s\S]*?)\);\n/g,
    (_, name, expression) => `Object.defineProperty(globalThis, "${name}", { get: () => (${expression}) });\n`);
const fixtureJS = transpile(fixtureScript) + `
  globalThis.home = {
    profileRead, statusRead, recentRead, activityRead, load, retry, dayStart,
    get now() { return now; }, get count() { return activityCurrent ? activityRead.data?.today : null; },
    get activityDay() { return activityDay; }, get failures() { return failures; },
    get loading() { return loading; }, get hero() { return hero; },
    get serviceWord() { return serviceWord; }, get syncError() { return syncError; },
    get greeting() { return greeting(now); }, get serviceLine() { return serviceLine(now); }
  };
`;

const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const profile = { displayName: 'Jamie', locationName: 'The Pass', isDemo: false };
const status = { pending: 2, synced: 3, sqliteVersion: 'fixture', journalMode: 'wal' };
const summary = (today) => ({ today, week: today, mostCaptured: [], pending: 2, lastSynced: null, total: today });
const plate = (id, capturedAt) => ({ clientId: id, sha256: id, capturedAt, dishName: id });

function fixture(overrides = {}, instant = '2026-12-10T12:00:00-05:00') {
  let clock = new Date(instant).getTime();
  let mounted, syncCallback, offCalls = 0, nextTimer = 1;
  const timers = new Map();
  const events = () => {
    const listeners = new Map();
    return {
      addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
      removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
      emit(name) { for (const fn of listeners.get(name) ?? []) fn(); },
      get listenerCount() { return [...listeners.values()].reduce((n, group) => n + group.size, 0); },
    };
  };
  const window = events();
  const document = Object.assign(events(), { hidden: false });
  class FakeDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(clock); }
    static now() { return clock; }
  }
  const implementations = {
    mode: 'preview', profile: async () => profile, status: async () => status,
    list: async () => [plate('latest', new Date(clock).toISOString())],
    activity: async () => summary(1),
    onSyncUpdated: async () => () => { offCalls++; }, ...overrides,
  };
  const calls = Object.fromEntries(['profile', 'status', 'list', 'activity', 'onSyncUpdated'].map((name) => [name, []]));
  const bridge = { mode: implementations.mode };
  for (const name of Object.keys(calls)) {
    bridge[name] = (...args) => {
      calls[name].push(args);
      if (name === 'onSyncUpdated') syncCallback = args[0];
      return implementations[name](...args);
    };
  }
  const context = vm.createContext({
    bridge, onMount: (fn) => { mounted = fn; }, $state: (value) => value,
    greeting, isSameLocalDay, serviceLine, Date: FakeDate, window, document,
    setTimeout: (fn, delay) => { const id = nextTimer++; timers.set(id, { fn, at: clock + delay }); return id; },
    clearTimeout: (id) => timers.delete(id),
  });
  vm.runInContext(fixtureJS, context);
  return {
    api: context.home, calls, window, document,
    mount: () => mounted(), sync: () => syncCallback?.(),
    get offCalls() { return offCalls; }, get timerCount() { return timers.size; },
    jump: (instant) => { clock = new Date(instant).getTime(); },
    advance(ms) {
      const target = clock + ms;
      while (true) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > target) break;
        clock = next[1].at; timers.delete(next[0]); next[1].fn();
      }
      clock = target;
    },
  };
}

test('Home-only Svelte compile is warning-free and markup uses exact/bounded truthful states', () => {
  const result = compile(route, { filename: 'app/src/routes/+page.svelte', generate: 'client' });
  assert.deepEqual(result.warnings.map((w) => w.code), []);
  assert.match(route, /bridge\.list\(200\)/);
  assert.match(route, /captures\.slice\(0, 3\)/);
  assert.match(route, /activityRead\.data\.today === 0/);
  assert.doesNotMatch(route, /today\.length|QR ready|Promise\.all/);
  assert.match(route, /status\?\.synced \?\? "–"\}<\/strong>Synced/);
  assert.match(route, /<button class="btn" type="button" onclick=\{retry\}>Retry<\/button>/);
  assert.match(route, /role="alert"/);
  assert.match(route, /role="status"/);
  assert.match(route, /aria-busy=\{recentRead\.loading\}/);
  assert.match(route, /:else if recentRead\.error \|\| !recentRead\.loaded/);
});

for (const total of [0, 1, 200, 201]) {
  test(`exact current-day total ${total} is independent of the 200-record list and adjacent day`, async () => {
    const records = [plate('yesterday', '2026-12-09T23:00:00-05:00'),
      ...Array.from({ length: total }, (_, i) => plate(`today-${i}`, '2026-12-10T11:00:00-05:00'))];
    const f = fixture({
      list: async (limit) => records.slice().reverse().slice(0, limit),
      activity: async (start, end) => summary(records.filter((p) => new Date(p.capturedAt) >= new Date(start) && new Date(p.capturedAt) < new Date(end)).length),
    });
    const cleanup = f.mount(); await flush();
    assert.equal(f.api.count, total);
    assert.equal(f.calls.list[0][0], 200);
    assert.equal(f.api.recentRead.data.length, Math.min(total + 1, 200));
    assert.ok(f.api.recentRead.data.slice(0, 3).length <= 3);
    assert.equal(Boolean(f.api.hero), total > 0);
    assert.equal(f.calls.activity[0][0], '2026-12-10T05:00:00.000Z');
    assert.equal(f.calls.activity[0][1], '2026-12-11T05:00:00.000Z');
    cleanup();
  });
}

test('slow initial reads stay unresolved, while independent successful reads commit', async () => {
  const pendingProfile = deferred(), pendingStatus = deferred(), pendingList = deferred(), pendingActivity = deferred();
  const f = fixture({ profile: () => pendingProfile.promise, status: () => pendingStatus.promise,
    list: () => pendingList.promise, activity: () => pendingActivity.promise });
  const cleanup = f.mount();
  for (const resource of ['profileRead', 'statusRead', 'recentRead', 'activityRead']) {
    assert.equal(f.api[resource].loading, true); assert.equal(f.api[resource].loaded, false); assert.equal(f.api[resource].data, null);
  }
  assert.equal(f.api.count, null); assert.equal(f.api.failures.length, 0);
  pendingProfile.resolve(profile); pendingActivity.resolve(summary(201)); await flush();
  assert.equal(f.api.profileRead.data.displayName, 'Jamie'); assert.equal(f.api.count, 201);
  assert.equal(f.api.recentRead.loaded, false);
  pendingStatus.reject(new Error('status unavailable')); pendingList.reject(new Error('list unavailable')); await flush();
  assert.equal(f.api.count, 201); assert.equal(f.api.failures.length, 2);
  assert.equal(f.api.recentRead.loaded, false); assert.equal(f.api.recentRead.loading, false);
  cleanup();
});

test('sync recovery clears every initial read failure without all-or-nothing data loss', async () => {
  let failed = true;
  const result = (value) => failed ? Promise.reject(new Error('offline fixture')) : Promise.resolve(value);
  const f = fixture({ profile: () => result(profile), status: () => result(status),
    list: () => result([plate('recovered', '2026-12-10T11:00:00-05:00')]), activity: () => result(summary(201)) });
  const cleanup = f.mount(); await flush();
  assert.equal(f.api.failures.length, 4); assert.equal(f.api.count, null);
  failed = false; f.sync(); await flush();
  assert.equal(f.api.failures.length, 0); assert.equal(f.api.count, 201);
  assert.equal(f.api.recentRead.data[0].clientId, 'recovered');
  cleanup();
});

test('failed refresh retains only disclosed last-known good data; direct Retry recovers', async () => {
  let failed = false;
  const result = (value) => failed ? Promise.reject(new Error('refresh fixture')) : Promise.resolve(value);
  const f = fixture({ profile: () => result(profile), status: () => result(status),
    list: () => result([plate('known', '2026-12-10T11:00:00-05:00')]), activity: () => result(summary(201)) });
  const cleanup = f.mount(); await flush(); failed = true; f.sync(); await flush();
  assert.equal(f.api.count, 201); assert.equal(f.api.recentRead.data[0].clientId, 'known');
  assert.equal(f.api.failures.length, 4);
  assert.ok(f.api.failures.every((message) => message.includes('Showing the last loaded')));
  failed = false; f.api.retry(); await flush();
  assert.equal(f.calls.list.length, 3); assert.equal(f.api.failures.length, 0);
  cleanup();
});

test('Retry works even while an unrelated initial read remains pending', async () => {
  const pending = deferred(); let initial = true;
  const f = fixture({ profile: () => initial ? pending.promise : Promise.resolve(profile),
    list: () => initial ? Promise.reject(new Error('retry fixture')) : Promise.resolve([]) });
  const cleanup = f.mount(); await flush();
  assert.equal(f.api.profileRead.loading, true); assert.equal(f.api.failures.length, 1);
  initial = false; f.api.retry(); await flush();
  assert.equal(f.api.failures.length, 0); assert.equal(f.api.recentRead.loaded, true);
  assert.equal(f.api.recentRead.data.length, 0);
  pending.resolve({ ...profile, displayName: 'obsolete' }); await flush();
  assert.equal(f.api.profileRead.data.displayName, 'Jamie'); cleanup();
});

test('obsolete reads cannot overwrite a newer refresh or add obsolete failures', async () => {
  const oldProfile = deferred(), oldStatus = deferred(), oldList = deferred(), oldActivity = deferred();
  let initial = true;
  const f = fixture({ profile: () => initial ? oldProfile.promise : Promise.resolve(profile),
    status: () => initial ? oldStatus.promise : Promise.resolve(status),
    list: () => initial ? oldList.promise : Promise.resolve([plate('new', '2026-12-10T11:00:00-05:00')]),
    activity: () => initial ? oldActivity.promise : Promise.resolve(summary(201)) });
  const cleanup = f.mount(); initial = false; f.api.retry(); await flush();
  oldProfile.resolve({ ...profile, displayName: 'old' }); oldStatus.reject(new Error('old error'));
  oldList.resolve([plate('old', '2026-12-09T23:00:00-05:00')]); oldActivity.resolve(summary(999)); await flush();
  assert.equal(f.api.profileRead.data.displayName, 'Jamie'); assert.equal(f.api.count, 201);
  assert.equal(f.api.recentRead.data[0].clientId, 'new'); assert.equal(f.api.failures.length, 0);
  cleanup();
});

for (const outcome of ['success', 'failure']) {
  test(`midnight updates clock and day artwork, hides the prior-day total during ${outcome}`, async () => {
    let requests = 0; const newDay = deferred();
    const records = [plate('tomorrow', '2026-12-11T00:00:00-05:00'), plate('tonight', '2026-12-10T23:00:00-05:00')];
    const f = fixture({ list: async () => records, activity: () => ++requests === 1 ? Promise.resolve(summary(201)) : newDay.promise }, '2026-12-10T23:59:30-05:00');
    const cleanup = f.mount(); await flush();
    assert.equal(f.api.count, 201); assert.equal(f.api.hero.clientId, 'tonight');
    f.advance(31_000); await flush();
    assert.equal(f.api.now.getDate(), 11); assert.equal(f.api.count, null);
    assert.equal(f.api.hero.clientId, 'tomorrow'); assert.equal(f.calls.activity.length, 2);
    assert.equal(f.calls.activity[1][0], '2026-12-11T05:00:00.000Z');
    if (outcome === 'success') { newDay.resolve(summary(1)); await flush(); assert.equal(f.api.count, 1); }
    else { newDay.reject(new Error('new-day fixture')); await flush(); assert.equal(f.api.count, null); assert.match(f.api.failures[0], /previous day's count is not shown/); }
    cleanup();
  });
}

for (const hour of [5, 11, 12, 16, 17, 22]) {
  test(`minute clock updates the existing greeting/service rules at ${String(hour).padStart(2, '0')}:00`, async () => {
    const before = `${String(hour - 1).padStart(2, '0')}:59:30`;
    const f = fixture({}, `2026-12-10T${before}-05:00`);
    const cleanup = f.mount(); await flush(); f.advance(31_000);
    assert.equal(f.api.now.getHours(), hour);
    assert.equal(f.api.greeting, greeting(new Date(`2026-12-10T${String(hour).padStart(2, '0')}:00:00-05:00`)));
    assert.equal(f.api.serviceLine, serviceLine(new Date(`2026-12-10T${String(hour).padStart(2, '0')}:00:00-05:00`)));
    assert.equal(f.api.serviceWord, hour >= 16 || hour < 5 ? "Tonight's service" : "Today's service");
    assert.equal(f.calls.activity.length, 1); cleanup();
  });
}

test('visibility/focus resume refreshes time and data, and cleanup removes callbacks/timers', async () => {
  const f = fixture(); const cleanup = f.mount(); await flush();
  f.jump('2026-12-11T05:00:00-05:00');
  f.document.hidden = true; f.document.emit('visibilitychange'); assert.equal(f.calls.activity.length, 1);
  f.document.hidden = false; f.document.emit('visibilitychange'); await flush();
  assert.equal(f.api.now.getDate(), 11); assert.equal(f.calls.activity.length, 2);
  f.window.emit('focus'); await flush(); assert.equal(f.calls.activity.length, 3);
  cleanup(); assert.equal(f.offCalls, 1); assert.equal(f.timerCount, 0);
  assert.equal(f.window.listenerCount + f.document.listenerCount, 0);
  f.window.emit('focus'); f.document.emit('visibilitychange'); f.sync(); f.advance(120_000); await flush();
  assert.equal(f.calls.activity.length, 3);
});

test('deferred native registration resolving after disposal unsubscribes exactly once', async () => {
  const registration = deferred(); let unsubscribed = 0;
  const f = fixture({ onSyncUpdated: () => registration.promise });
  const cleanup = f.mount(); cleanup();
  registration.resolve(() => { unsubscribed++; }); await flush();
  assert.equal(unsubscribed, 1); f.sync(); await flush(); assert.equal(f.calls.activity.length, 1);
});

test('registration rejection is handled and Retry re-registers successfully', async () => {
  let failed = true;
  const f = fixture({ onSyncUpdated: () => failed ? Promise.reject(new Error('registration fixture')) : Promise.resolve(() => {}) });
  const cleanup = f.mount(); await flush();
  assert.match(f.api.syncError, /Live updates are unavailable/); assert.equal(f.api.failures.length, 1);
  failed = false; f.api.retry(); await flush();
  assert.equal(f.api.syncError, null); assert.equal(f.api.failures.length, 0);
  assert.equal(f.calls.onSyncUpdated.length, 2); cleanup();
});

test('in-flight results after unmount cannot mutate dead Home state', async () => {
  const activity = deferred(), recent = deferred();
  const f = fixture({ activity: () => activity.promise, list: () => recent.promise });
  const cleanup = f.mount(); cleanup();
  activity.resolve(summary(201)); recent.reject(new Error('disposed fixture')); await flush();
  assert.equal(f.api.activityRead.loaded, false); assert.equal(f.api.activityRead.data, null);
  assert.equal(f.api.recentRead.error, null); assert.equal(f.api.activityDay, null);
});

test('unavailable browser bridge remains guarded with no reads/listeners/timers', async () => {
  const f = fixture({ mode: 'none' }); assert.equal(f.mount(), undefined);
  f.api.load(); f.api.retry(); await flush();
  assert.ok(Object.values(f.calls).every((calls) => calls.length === 0));
  assert.equal(f.timerCount, 0); assert.equal(f.document.listenerCount + f.window.listenerCount, 0);
});

for (const [instant, hours] of [['2027-03-14T12:00:00-04:00', 23], ['2027-11-07T12:00:00-05:00', 25]]) {
  test(`activity uses local-calendar midnight boundaries on a ${hours}-hour DST day`, async () => {
    const f = fixture({}, instant); const cleanup = f.mount(); await flush();
    const [start, end, weekStart, now] = f.calls.activity[0];
    assert.equal((new Date(end) - new Date(start)) / 3_600_000, hours);
    assert.equal(new Date(start).getHours(), 0); assert.equal(new Date(end).getHours(), 0);
    assert.equal(new Date(now) - new Date(weekStart), 7 * 24 * 60 * 60 * 1000);
    cleanup();
  });
}
