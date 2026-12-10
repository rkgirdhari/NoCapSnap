import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

// Isolated route tests: no browser, server, native store, package install, or build.
process.env.TZ = 'America/New_York';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(resolve(root, 'app/package.json'));
const { compile } = require('svelte/compiler');
const ts = require('typescript');
const { render } = await import(pathToFileURL(require.resolve('svelte/server')).href);
const insightsPath = resolve(root, 'app/src/routes/insights/+page.svelte');
const restaurantPath = resolve(root, 'app/src/routes/restaurant/+page.svelte');
const insights = readFileSync(insightsPath, 'utf8');
const restaurant = readFileSync(restaurantPath, 'utf8');
const empty = { today: 0, week: 0, mostCaptured: [], pending: 0, lastSynced: null, total: 0 };
const full = { today: 2000, week: 2000, mostCaptured: [{ name: 'A', count: 1200 }, { name: 'B', count: 800 }], pending: 2000, lastSynced: null, total: 2000 };
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness({ activity = async () => empty, subscription, time = '2026-12-11T04:59:00Z' } = {}) {
  let clock = new Date(time).getTime();
  const calls = [], timers = new Map(), windowEvents = new Map(), documentEvents = new Map();
  const timerDelays = [];
  let mount, sync, unlistened = 0;
  class ClockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  const context = {
    Date: ClockDate, Error, $state: (value) => value, $derived: (value) => value,
    onMount: (callback) => { mount = callback; },
    bridge: {
      activity: (...args) => { calls.push(args); return activity(...args); },
      onSyncUpdated: (callback) => { sync = callback; return subscription ?? Promise.resolve(() => { unlistened += 1; }); },
    },
    window: {
      setTimeout: (callback, delay) => { timers.set(1, callback); timerDelays.push(delay); return 1; },
      clearTimeout: (id) => timers.delete(id),
      addEventListener: (event, callback) => windowEvents.set(event, callback),
      removeEventListener: (event) => windowEvents.delete(event),
    },
    document: {
      visibilityState: 'visible',
      addEventListener: (event, callback) => documentEvents.set(event, callback),
      removeEventListener: (event) => documentEvents.delete(event),
    },
  };
  const script = insights.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^\s*import .*;$/gm, '');
  const compiled = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  vm.runInNewContext(compiled + '\nglobalThis.route = { load, snapshot: () => ({summary, loadState, error, syncWarning, now}) };', context);
  return {
    calls, context, timers, timerDelays, windowEvents, documentEvents,
    mount: () => mount(), load: () => context.route.load(), snapshot: () => context.route.snapshot(),
    advance: (ms) => { clock += ms; },
    tick: () => { const callback = timers.get(1); timers.delete(1); callback?.(); }, sync: () => sync(),
    unlistened: () => unlistened,
  };
}

async function renderRoute(source, fixtureScript) {
  // Keep the actual route markup/styles, with fixed loadState and inert shared chrome.
  const fixture = source.replace(/<script lang="ts">[\s\S]*?<\/script>/, `<script lang="ts">${fixtureScript}</script>`);
  let code = compile(fixture, { filename: 'RouteFixture.svelte', generate: 'server' }).js.code;
  code = code.replace(/import\s+[^;]+?from\s+['"]([^'"]+)['"];?/g, (statement, specifier) => {
    if (specifier.startsWith('$lib/components/')) {
      const name = statement.match(/import\s+(\w+)/)[1];
      return `const ${name} = () => {};`;
    }
    return statement.replace(specifier, pathToFileURL(require.resolve(specifier)).href);
  });
  const { default: Component } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return render(Component).body;
}
function renderInsights(loadState, summary = null, error = null) {
  return renderRoute(insights, `
    import Icon from "$lib/components/Icon.svelte";
    import TopBar from "$lib/components/TopBar.svelte";
    const loadState = ${JSON.stringify(loadState)};
    const summary = ${JSON.stringify(summary)};
    const error = ${JSON.stringify(error)};
    const syncWarning = null;
    const now = new Date('2026-12-11T05:01:00Z');
    const topDishes = summary?.mostCaptured.slice(0, 5) ?? [];
    const most = Math.max(1, ...topDishes.map((dish) => dish.count));
    function load() {}
  `);
}

test('both assigned routes compile for client and server with no warnings', () => {
  for (const [filename, source] of [[insightsPath, insights], [restaurantPath, restaurant]]) {
    for (const generate of ['client', 'server']) {
      const result = compile(source, { filename, generate });
      assert.deepEqual(result.warnings, []);
    }
  }
  assert.doesNotMatch(insights, /bridge\.list\(/);
  assert.match(insights, /bridge\.activity\(/);
});

test('deferred failure and retry never become a successful empty response', async () => {
  const first = deferred(), second = deferred();
  let count = 0;
  const h = harness({ activity: () => (++count === 1 ? first.promise : second.promise) });
  const cleanup = h.mount();
  assert.equal(h.snapshot().loadState, 'loading');
  assert.equal(h.snapshot().summary, null);
  first.reject(new Error('Fixture IPC failure'));
  await flush();
  assert.equal(h.snapshot().loadState, 'error');
  assert.equal(h.snapshot().error, 'Fixture IPC failure');
  const retry = h.load();
  assert.equal(h.snapshot().loadState, 'loading');
  assert.equal(h.snapshot().error, null);
  second.resolve(full);
  await retry;
  assert.equal(h.snapshot().loadState, 'ready');
  assert.equal(h.snapshot().summary.today, 2000);
  assert.equal(h.snapshot().summary.mostCaptured[0].count, 1200);
  assert.equal(h.calls[0].length, 4);
  cleanup();
});

test('actual markup gates counts and empty copy, exposes Retry, and describes unavailable feedback', async () => {
  const loading = await renderInsights('loading');
  const failure = await renderInsights('error', null, 'Fixture IPC failure');
  for (const html of [loading, failure]) {
    assert.doesNotMatch(html, /captured today|Nothing captured|class="nums"/);
    assert.match(html, /Viewing guest ratings and comments here is not yet available/);
  }
  assert.match(loading, /Loading capture activity/);
  assert.match(loading, /aria-busy="true"/);
  assert.match(failure, /role="alert"/);
  assert.match(failure, />Retry<\/button>/);
  const success = await renderInsights('ready', full);
  assert.match(success, /<strong[^>]*>2000<\/strong>/);
  assert.match(success, /bar-name[^>]*>A<\/span>/);
  assert.match(success, /bar-count[^>]*>1200<\/span>/);
  assert.ok(success.indexOf('>A</span>') < success.indexOf('>B</span>'));
  assert.doesNotMatch(success, /Nothing captured/);
  assert.match(await renderInsights('ready', empty), /Nothing captured on this device in the last 7 days/);
});

test('clock refresh crosses local midnight and ages captures out of the rolling seven days', async () => {
  const latePlate = new Date('2026-12-11T04:58:00Z').getTime();
  const oldPlate = new Date('2026-12-04T05:00:00Z').getTime();
  const h = harness({ activity: async (dayStart, dayEnd, weekStart, now) => ({
    ...empty,
    today: [latePlate, oldPlate].filter((time) => time >= Date.parse(dayStart) && time < Date.parse(dayEnd) && time <= Date.parse(now)).length,
    week: [latePlate, oldPlate].filter((time) => time >= Date.parse(weekStart) && time <= Date.parse(now)).length,
  }) });
  const cleanup = h.mount();
  await flush();
  assert.equal(h.snapshot().summary.today, 1);
  assert.equal(h.snapshot().summary.week, 2);
  assert.equal(h.calls[0][0], '2026-12-10T05:00:00.000Z');
  h.advance(2 * 60_000);
  h.tick();
  await flush();
  assert.equal(h.snapshot().summary.today, 0);
  assert.equal(h.snapshot().summary.week, 1);
  assert.equal(h.calls[1][0], '2026-12-11T05:00:00.000Z');
  assert.equal(Date.parse(h.calls[1][3]) - Date.parse(h.calls[1][2]), 7 * 24 * 60 * 60_000);
  cleanup();
});

test('timer aligns to the next clock minute including local midnight', async () => {
  const h = harness({ time: '2026-12-11T04:59:55Z' });
  const cleanup = h.mount();
  await flush();
  assert.equal(h.timerDelays[0], 5000);
  h.advance(5000);
  h.tick();
  await flush();
  assert.equal(h.calls[1][0], '2026-12-11T05:00:00.000Z');
  assert.equal(h.timerDelays[1], 60_000);
  cleanup();
});

test('local calendar day bounds preserve 23-hour and 25-hour DST days', async () => {
  for (const [time, hours] of [['2026-03-08T16:00:00Z', 23], ['2026-11-01T17:00:00Z', 25]]) {
    const h = harness({ time });
    const cleanup = h.mount();
    await flush();
    assert.equal(Date.parse(h.calls[0][1]) - Date.parse(h.calls[0][0]), hours * 60 * 60_000);
    cleanup();
  }
});

test('visibility, focus, pageshow, and sync refresh and are disposed on unmount', async () => {
  const h = harness();
  const cleanup = h.mount();
  await flush();
  h.context.document.visibilityState = 'hidden';
  h.tick();
  h.sync();
  assert.equal(h.calls.length, 1);
  h.context.document.visibilityState = 'visible';
  h.documentEvents.get('visibilitychange')();
  h.windowEvents.get('focus')();
  h.windowEvents.get('pageshow')();
  h.sync();
  await flush();
  assert.equal(h.calls.length, 5);
  cleanup();
  assert.equal(h.timers.size, 0);
  assert.equal(h.windowEvents.size, 0);
  assert.equal(h.documentEvents.size, 0);
  assert.equal(h.unlistened(), 1);
  await h.load();
  assert.equal(h.calls.length, 5);
});

test('late subscriptions and late/stale reads cannot outlive or overwrite the route', async () => {
  const listener = deferred(), first = deferred(), second = deferred();
  let count = 0, stopped = 0;
  const h = harness({ subscription: listener.promise, activity: () => (++count === 1 ? first.promise : second.promise) });
  const cleanup = h.mount();
  const retry = h.load();
  second.resolve(full);
  await retry;
  first.resolve(empty);
  await flush();
  assert.equal(h.snapshot().summary.today, 2000);
  cleanup();
  listener.resolve(() => { stopped += 1; });
  await flush();
  assert.equal(stopped, 1);
  const pending = deferred();
  const h2 = harness({ activity: () => pending.promise });
  const cleanup2 = h2.mount();
  cleanup2();
  pending.resolve(full);
  await flush();
  assert.equal(h2.snapshot().summary, null);
});

test('subscription rejection is handled and leaves explicit manual refresh guidance', async () => {
  const listener = deferred();
  const h = harness({ subscription: listener.promise });
  const cleanup = h.mount();
  listener.reject(new Error('Fixture event registration failure'));
  await flush();
  assert.match(h.snapshot().syncWarning, /Use Refresh/);
  assert.equal(h.snapshot().loadState, 'ready');
  cleanup();
});

test('native and public Restaurant entrypoints advertise device capture metrics, not feedback viewing', async () => {
  for (const mode of ['device', 'none']) {
    const html = await renderRoute(restaurant, `
      import DomainSwitcher from "$lib/components/DomainSwitcher.svelte";
      import Icon from "$lib/components/Icon.svelte";
      import TopBar from "$lib/components/TopBar.svelte";
      const bridge = { mode: ${JSON.stringify(mode)} };
    `);
    assert.match(html, /capture counts and most-captured dishes/);
    assert.doesNotMatch(html, /Read private guest feedback/);
    if (mode === 'device') assert.match(html, /href="\/insights"/);
    else {
      assert.doesNotMatch(html, /href="\/insights"/);
      assert.match(html, /open the installed CapSnap app/);
    }
  }
});
