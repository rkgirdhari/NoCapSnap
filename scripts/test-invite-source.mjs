#!/usr/bin/env node
// Focused source/control-flow checks, not browser or native-device proof.
// The harness executes the actual route script; $derived becomes a getter and
// effects are explicitly flushed. It does not emulate Svelte's DOM renderer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(`${root}app/package.json`);
const ts = require('typescript');
const { compile } = require('svelte/compiler');
const filename = `${root}app/src/routes/invite/+page.svelte`;
const source = fs.readFileSync(filename, 'utf8');
const script = source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile(filename, script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const transformed = ast.statements.map((statement) => {
  if (ts.isImportDeclaration(statement)) return '';
  if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1) {
    const declaration = statement.declarationList.declarations[0];
    if (declaration.initializer && ts.isCallExpression(declaration.initializer)
        && declaration.initializer.expression.getText(ast) === '$derived') {
      const name = declaration.name.getText(ast);
      const expression = declaration.initializer.arguments[0].getText(ast);
      return `Object.defineProperty(derived, ${JSON.stringify(name)}, { get: () => (${expression}) });`;
    }
  }
  return statement.getText(ast);
}).join('\n');
const javascript = ts.transpileModule(transformed, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;
const execute = new Function('bridge', 'page', 'onMount', '$effect', '$state', 'untrack',
  'window', 'document', 'Date', 'setTimeout', 'clearTimeout', `
  const derived = {};
  with (derived) {
    ${javascript}
    return {
      load,
      get snapshot() { return { capture, profile, loaded, refreshing, error,
        profileUnavailable, updatesUnavailable, expired, showQr, status, fromCapture, expiresAt }; }
    };
  }
`);

const epoch = Date.parse('2026-12-10T18:00:00Z');
const plate = (clientId = 'A', overrides = {}) => ({
  clientId, sha256: clientId, capturedAt: new Date(epoch).toISOString(), syncState: 'synced',
  dishName: `Dish ${clientId}`, locationId: 'restaurant', isDemo: false,
  guestUrl: `https://test.invalid/g/#${clientId}`, guestExpiresAt: new Date(epoch + 5000).toISOString(),
  lastSyncError: null, tableLabel: null, ...overrides,
});
const profile = { signedIn: true, locationId: 'restaurant', locationName: 'Restaurant' };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const events = () => {
  const listeners = new Map();
  return {
    addEventListener(name, callback) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(callback);
    },
    removeEventListener(name, callback) { listeners.get(name)?.delete(callback); },
    emit(name) { for (const callback of listeners.get(name) ?? []) callback(); },
    count(name) { return listeners.get(name)?.size ?? 0; },
  };
};
function fixture(overrides = {}, query = '?c=A') {
  const page = { url: new URL(`https://test.invalid/invite${query}`) };
  const window = events();
  const document = { ...events(), visibilityState: 'visible' };
  let time = epoch;
  let nextTimer = 0;
  const timers = new Map();
  class ClockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  }
  let syncCallback;
  let unsubscribed = 0;
  const calls = { get: [], profile: 0 };
  const bridge = {
    get: (id) => { calls.get.push(id); return (overrides.get ?? (async () => plate(id)))(id); },
    profile: () => { calls.profile += 1; return (overrides.profile ?? (async () => profile))(); },
    onSyncUpdated: (callback) => {
      syncCallback = callback;
      return (overrides.onSyncUpdated ?? (async () => () => { unsubscribed += 1; }))(callback);
    },
  };
  const effects = [];
  const effectCleanup = new Map();
  let mount;
  let cleanup;
  const instance = execute(bridge, page, (callback) => { mount = callback; },
    (callback) => effects.push(callback), (value) => value, (callback) => callback(),
    window, document, ClockDate,
    (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, due: time + delay, delay }); return id; },
    (id) => timers.delete(id));
  const effect = (index) => {
    effectCleanup.get(index)?.();
    effectCleanup.set(index, effects[index]());
  };
  return {
    instance, page, window, document, calls, timers,
    mount() { cleanup = mount(); effect(0); },
    effect,
    dispose() { cleanup?.(); for (const fn of effectCleanup.values()) fn?.(); },
    sync() { syncCallback?.(); },
    get unsubscribed() { return unsubscribed; },
    jump(timestamp) { time = timestamp; },
    advance(timestamp) {
      // Timers execute at their scheduled instant; suppressed/suspended timers
      // are covered separately through jump() and the resume handlers.
      while (true) {
        const entry = [...timers.entries()].filter(([, timer]) => timer.due <= timestamp)
          .sort((a, b) => a[1].due - b[1].due)[0];
        if (!entry) break;
        time = entry[1].due;
        timers.delete(entry[0]);
        entry[1].callback();
      }
      time = timestamp;
    },
  };
}

test('assigned component compiles without warnings; one persistent polite status and semantic retry actions', () => {
  const result = compile(source, { filename, generate: 'client' });
  assert.deepEqual(result.warnings, []);
  assert.equal((source.match(/role="status"/g) ?? []).length, 1);
  assert.match(source, /<p class="visually-hidden" role="status" aria-live="polite" aria-atomic="true">\{status\}<\/p>/);
  assert.match(source, /<button[^>]+disabled=\{refreshing\}[^>]+onclick=/);
  assert.match(source, /\{#if profile && !profile\.signedIn\}/);
  assert.match(source, /<GuestQr url=\{capture\.guestUrl\}/);
});

test('query-only A to B hides A immediately and ignores delayed A capture/profile results; from is reactive', async () => {
  const a = deferred();
  const oldProfile = deferred();
  let profileRead = 0;
  const f = fixture({ get: (id) => id === 'A' ? a.promise : Promise.resolve(plate('B')),
    profile: () => ++profileRead === 1 ? oldProfile.promise : Promise.resolve(profile) });
  f.mount();
  await flush();
  f.page.url = new URL('https://test.invalid/invite?c=B&from=capture');
  assert.equal(f.instance.snapshot.loaded, false);
  assert.equal(f.instance.snapshot.capture, null);
  assert.equal(f.instance.snapshot.showQr, false);
  assert.equal(f.instance.snapshot.fromCapture, true);
  f.effect(0);
  await flush();
  assert.equal(f.instance.snapshot.capture.dishName, 'Dish B');
  assert.equal(f.instance.snapshot.capture.guestUrl, 'https://test.invalid/g/#B');
  a.resolve(plate('A'));
  oldProfile.resolve({ ...profile, locationName: 'Old restaurant' });
  await flush();
  assert.equal(f.instance.snapshot.capture.clientId, 'B');
  assert.equal(f.instance.snapshot.profile.locationName, 'Restaurant');
  f.page.url = new URL('https://test.invalid/invite?c=B');
  assert.equal(f.instance.snapshot.fromCapture, false);
  assert.deepEqual(f.calls.get, ['A', 'B']);
  f.dispose();
});

test('already-loaded A is hidden synchronously during query-only navigation while B is loading', async () => {
  const b = deferred();
  const f = fixture({ get: (id) => id === 'B' ? b.promise : Promise.resolve(plate(id)) });
  f.mount();
  await flush();
  assert.equal(f.instance.snapshot.showQr, true);
  f.page.url = new URL('https://test.invalid/invite?c=B');
  assert.equal(f.instance.snapshot.capture, null);
  assert.equal(f.instance.snapshot.showQr, false);
  assert.match(f.instance.snapshot.status, /Loading guest invitation/);
  f.effect(0);
  assert.equal(f.instance.snapshot.loaded, false);
  b.resolve(plate('B'));
  await flush();
  assert.equal(f.instance.snapshot.capture.dishName, 'Dish B');
  assert.equal(f.instance.snapshot.showQr, true);
  f.dispose();
});

test('same-identity overlapping refreshes reject obsolete capture errors and profile failures', async () => {
  const old = deferred();
  const oldMetadata = deferred();
  let read = 0;
  let metadata = 0;
  const f = fixture({ get: () => ++read === 1 ? old.promise : Promise.resolve(plate('A', { dishName: 'Newest dish' })),
    profile: () => ++metadata === 1 ? oldMetadata.promise : Promise.resolve(profile) });
  f.mount();
  await flush();
  await f.instance.load();
  await flush();
  old.reject(new Error('obsolete capture failure'));
  oldMetadata.reject(new Error('obsolete profile failure'));
  await flush();
  assert.equal(f.instance.snapshot.capture.dishName, 'Newest dish');
  assert.equal(f.instance.snapshot.error, null);
  assert.equal(f.instance.snapshot.profileUnavailable, false);
  assert.equal(f.instance.snapshot.showQr, true);
  f.dispose();
});

test('profile rejection never turns a valid capture into missing/error or blocks its QR; metadata retries recover', async () => {
  let fail = true;
  const f = fixture({ profile: async () => { if (fail) throw new Error('profile failed'); return profile; } });
  f.mount();
  await flush();
  assert.equal(f.instance.snapshot.loaded, true);
  assert.equal(f.instance.snapshot.capture.clientId, 'A');
  assert.equal(f.instance.snapshot.error, null);
  assert.equal(f.instance.snapshot.showQr, true);
  assert.equal(f.instance.snapshot.profile, null);
  assert.match(f.instance.snapshot.status, /Restaurant details are unavailable/);
  fail = false;
  await f.instance.load();
  await flush();
  assert.equal(f.instance.snapshot.profileUnavailable, false);
  assert.equal(f.instance.snapshot.profile.signedIn, true);
  f.dispose();
});

test('slow profile does not delay capture loading or readiness', async () => {
  const metadata = deferred();
  const f = fixture({ profile: () => metadata.promise });
  f.mount();
  await flush();
  assert.equal(f.instance.snapshot.loaded, true);
  assert.equal(f.instance.snapshot.showQr, true);
  assert.equal(f.instance.snapshot.profile, null);
  metadata.resolve(profile);
  await flush();
  assert.equal(f.instance.snapshot.profile.locationName, 'Restaurant');
  f.dispose();
});

test('initial retrieval failure is an error, not missing; successful retry clears it', async () => {
  let fail = true;
  const f = fixture({ get: async () => { if (fail) throw new Error('store unavailable'); return plate(); } });
  f.mount();
  await flush();
  assert.equal(f.instance.snapshot.loaded, true);
  assert.equal(f.instance.snapshot.capture, null);
  assert.equal(f.instance.snapshot.error, 'store unavailable');
  assert.match(f.instance.snapshot.status, /Could not load/);
  assert.doesNotMatch(f.instance.snapshot.status, /Plate not found/);
  fail = false;
  await f.instance.load();
  await flush();
  assert.equal(f.instance.snapshot.error, null);
  assert.equal(f.instance.snapshot.showQr, true);
  f.dispose();
});

test('blank failure messages still create a visible error and suppress a previously ready QR', async () => {
  let fail = false;
  const f = fixture({ get: async () => { if (fail) throw new Error(''); return plate(); } });
  f.mount();
  await flush();
  fail = true;
  await f.instance.load();
  assert.match(f.instance.snapshot.error, /device store could not be read/);
  assert.equal(f.instance.snapshot.showQr, false);
  f.dispose();
});

test('refresh failure retains explicitly stale dish but hides QR through retry until recovery', async () => {
  let read = 0;
  const recovery = deferred();
  const f = fixture({ get: async () => {
    read += 1;
    if (read === 2) throw new Error('refresh failed');
    if (read === 3) return recovery.promise;
    return plate();
  } });
  f.mount();
  await flush();
  const ready = f.instance.snapshot.status;
  assert.match(ready, /Guest QR ready/);
  f.sync();
  await flush();
  assert.equal(f.instance.snapshot.capture.dishName, 'Dish A');
  assert.equal(f.instance.snapshot.showQr, false);
  assert.match(f.instance.snapshot.status, /Saved plate details may be out of date/);
  assert.doesNotMatch(f.instance.snapshot.status, /Guest QR ready/);
  const retry = f.instance.load();
  assert.equal(f.instance.snapshot.showQr, false);
  assert.equal(f.instance.snapshot.refreshing, true);
  recovery.resolve(plate());
  await retry;
  await flush();
  assert.equal(f.instance.snapshot.error, null);
  assert.equal(f.instance.snapshot.status, ready);
  f.sync();
  assert.equal(f.instance.snapshot.status, ready, 'unchanged background sync must not announce loading');
  await flush();
  assert.equal(f.instance.snapshot.status, ready);
  f.dispose();
});

test('genuine null record and absent c remain missing states, with no spurious bridge read for absent c', async () => {
  for (const query of ['?c=missing', '']) {
    const f = fixture({ get: async () => null }, query);
    f.mount();
    await flush();
    assert.equal(f.instance.snapshot.capture, null);
    assert.equal(f.instance.snapshot.error, null);
    assert.equal(f.instance.snapshot.loaded, true);
    assert.match(f.instance.snapshot.status, /Plate not found/);
    assert.equal(f.calls.get.length, query ? 1 : 0);
    if (!query) assert.equal(f.calls.profile, 0);
    f.dispose();
  }
});

test('pending to synced changes polite status exactly when meaningful readiness changes', async () => {
  let synced = false;
  const f = fixture({ get: async () => plate('A', synced ? {} : { syncState: 'pending', guestUrl: null, guestExpiresAt: null }) });
  f.mount();
  await flush();
  const waiting = f.instance.snapshot.status;
  assert.match(waiting, /Guest QR not ready/);
  f.sync();
  assert.equal(f.instance.snapshot.status, waiting);
  await flush();
  assert.equal(f.instance.snapshot.status, waiting);
  synced = true;
  f.sync();
  await flush();
  assert.match(f.instance.snapshot.status, /Guest QR ready/);
  f.dispose();
});

test('expiry timer hides QR at the exact deadline without a sync event, including signed-out profiles', async () => {
  const f = fixture({ profile: async () => ({ ...profile, signedIn: false }) });
  f.mount();
  await flush();
  f.effect(1);
  assert.equal(f.timers.size, 1);
  assert.equal([...f.timers.values()][0].delay, 5000);
  f.advance(epoch + 4999);
  assert.equal(f.instance.snapshot.showQr, true);
  f.advance(epoch + 5000);
  assert.equal(f.instance.snapshot.expired, true);
  assert.equal(f.instance.snapshot.showQr, false);
  assert.match(f.instance.snapshot.status, /Guest invitation expired/);
  assert.equal(f.calls.get.length, 1);
  assert.equal(f.timers.size, 0);
  f.dispose();
});

test('visibility/focus resume refresh clock immediately and reload, ignore hidden events, and clean up', async () => {
  const f = fixture();
  f.mount();
  await flush();
  f.effect(1);
  f.jump(epoch + 6000); // Model suspended timers without firing them.
  f.document.visibilityState = 'hidden';
  f.document.emit('visibilitychange');
  f.window.emit('focus');
  assert.equal(f.calls.get.length, 1);
  f.document.visibilityState = 'visible';
  f.document.emit('visibilitychange');
  assert.equal(f.instance.snapshot.showQr, false, 'resume must expire before the read resolves');
  assert.equal(f.calls.get.length, 2);
  await flush();
  f.window.emit('focus');
  assert.equal(f.calls.get.length, 3);
  await flush();
  f.effect(1);
  f.dispose();
  assert.equal(f.window.count('focus'), 0);
  assert.equal(f.document.count('visibilitychange'), 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.unsubscribed, 1);
  f.sync();
  assert.equal(f.calls.get.length, 3);
});

test('timer is cancelled/replaced when capture identity changes and on disposal; long delays are capped', async () => {
  const f = fixture({ get: async (id) => plate(id, { guestExpiresAt: new Date(epoch + (id === 'A' ? 5000 : 3_000_000_000)).toISOString() }) });
  f.mount();
  await flush();
  f.effect(1);
  const originalId = [...f.timers.keys()][0];
  f.page.url = new URL('https://test.invalid/invite?c=B');
  f.effect(0);
  await flush();
  f.effect(1);
  assert.equal(f.timers.has(originalId), false);
  assert.equal(f.timers.size, 1);
  assert.equal([...f.timers.values()][0].delay, 2_147_483_647);
  f.dispose();
  assert.equal(f.timers.size, 0);
});

test('late native listener registration is unsubscribed exactly once; pending loads cannot update disposal', async () => {
  const registration = deferred();
  const capture = deferred();
  const metadata = deferred();
  let off = 0;
  const f = fixture({ get: () => capture.promise, profile: () => metadata.promise,
    onSyncUpdated: () => registration.promise });
  f.mount();
  await flush();
  f.dispose();
  registration.resolve(() => { off += 1; });
  capture.resolve(plate());
  metadata.resolve(profile);
  await flush();
  assert.equal(off, 1);
  assert.equal(f.instance.snapshot.capture, null);
  assert.equal(f.instance.snapshot.profile, null);
  assert.equal(f.instance.snapshot.loaded, false);
  f.sync();
  assert.equal(f.calls.get.length, 1);
});

test('listener registration rejection is handled and visibly represented in persistent status', async () => {
  const f = fixture({ onSyncUpdated: async () => { throw new Error('listen failed'); } });
  f.mount();
  await flush();
  assert.equal(f.instance.snapshot.updatesUnavailable, true);
  assert.match(f.instance.snapshot.status, /Automatic updates are unavailable; refresh manually/);
  assert.equal(f.instance.snapshot.showQr, true, 'listener failure is not a capture retrieval failure');
  assert.match(source, /Automatic updates are unavailable; check manually\./);
  f.dispose();
});

test('demo, expired, invalid-expiry and missing-URL plates cannot show a QR', async () => {
  for (const overrides of [{ isDemo: true }, { guestExpiresAt: new Date(epoch).toISOString() },
    { guestExpiresAt: 'invalid' }, { guestUrl: null }]) {
    const f = fixture({ get: async () => plate('A', overrides) });
    f.mount();
    await flush();
    assert.equal(f.instance.snapshot.showQr, false);
    f.effect(1);
    const futureDeadline = Number.isFinite(f.instance.snapshot.expiresAt) && f.instance.snapshot.expiresAt > epoch;
    assert.equal(f.timers.size, futureDeadline ? 1 : 0);
    f.dispose();
  }
});
