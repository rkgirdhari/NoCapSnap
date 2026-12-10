// Focused shared-component checks. No browser, server, native runtime or full build.
// Handler tests execute the actual component scripts after TypeScript erasure;
// state is plain JS and derived values become getters. This is not a DOM test.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'app/package.json'));
const ts = require('typescript');
const { compile } = require('svelte/compiler');
const source = (name) => readFileSync(path.join(root, `app/src/lib/components/${name}.svelte`), 'utf8');
const plain = (value) => JSON.parse(JSON.stringify(value));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
const event = () => ({ preventDefault() {} });
const profile = (patch = {}) => ({
  signedIn: true, isDemo: false, serverUrl: 'https://server.example', locationId: 'loc-a',
  locationName: 'Downtown', organizationName: 'Bistro', ...patch,
});
const found = (name = 'Soup') => ({
  businessName: 'Source restaurant', menu: [{ name, category: 'Starters', price: null }], notes: [], pagesRead: [],
});
const menu = [{ id: 'saved-1', name: 'Soup', category: 'Starters', source: 'server' }];

function handlers(name, bridge, props = {}) {
  const script = source(name).match(/<script lang="ts">([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import\b[^;]+;/gm, '');
  const parsed = ts.createSourceFile(`${name}.ts`, script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const derives = new Set();
  for (const statement of parsed.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.initializer && ts.isCallExpression(declaration.initializer) &&
          declaration.initializer.expression.getText(parsed).startsWith('$derived')) derives.add(declaration.name.getText(parsed));
    }
  }
  const transformer = (context) => {
    const f = context.factory;
    const visit = (node) => {
      if (ts.isImportDeclaration(node)) return undefined;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && derives.has(node.name.text)) {
        const init = node.initializer;
        const getter = init.expression.getText(parsed) === '$derived.by'
          ? init.arguments[0]
          : f.createArrowFunction(undefined, undefined, [], undefined, f.createToken(ts.SyntaxKind.EqualsGreaterThanToken), init.arguments[0]);
        return f.updateVariableDeclaration(node, f.createIdentifier(`${node.name.text}Value`), undefined, undefined, ts.visitNode(getter, visit));
      }
      if (ts.isIdentifier(node) && derives.has(node.text)) return f.createCallExpression(f.createIdentifier(`${node.text}Value`), undefined, []);
      return ts.visitEachChild(node, visit, context);
    };
    return (node) => ts.visitNode(node, visit);
  };
  const js = ts.transpileModule(script, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    transformers: { before: [transformer] },
  }).outputText;
  const states = name === 'MenuImport'
    ? ['siteUrl', 'agreed', 'confirmed', 'reading', 'saving', 'error', 'done', 'draft', 'rows', 'expectedLocationId', 'expectedServerUrl', 'draftDestination', 'destination']
    : ['syncing', 'note'];
  const methods = name === 'MenuImport' ? 'read, save, discard' : 'syncNow';
  let destroy;
  const busy = [], saved = [];
  const context = vm.createContext({
    bridge, Error, String, exports: {},
    $state: (value) => value,
    $props: () => ({ currentCount: 3, destination: 'Bistro / Downtown', onSaved: (value) => saved.push(value), onbusychange: (value) => busy.push(value), ...props }),
    onDestroy: (callback) => { destroy = callback; },
    setTimeout: () => 1, clearTimeout() {},
  });
  vm.runInContext(`${js}\nglobalThis.api = { ${methods}, state: () => ({${states.join(',')}}), set: (patch) => {${states.map((key) => `if ('${key}' in patch) ${key} = patch.${key};`).join('')}} };`, context);
  return { ...context.api, busy, saved, destroy: () => destroy() };
}
function importHarness(overrides = {}) {
  const calls = { reads: [], saves: [] };
  const h = handlers('MenuImport', {
    profile: async () => profile(),
    previewMenuImport: async (url) => { calls.reads.push(url); return found(); },
    saveMenuImport: async (items, locationId) => { calls.saves.push({ items, locationId }); return menu; },
    ...overrides,
  });
  return { ...h, calls };
}
async function draft(h) {
  h.set({ siteUrl: 'https://restaurant.example/menu', agreed: true });
  await h.read(event());
  assert.equal(h.state().draft?.menu[0].name, 'Soup');
}

for (const name of ['MenuImport', 'NetStatus', 'Chip', 'TopBar', 'PlateRow']) {
  test(`${name}: scoped Svelte client compilation has no warnings`, () => {
    const result = compile(source(name), { filename: `${name}.svelte`, generate: 'client' });
    assert.deepEqual(result.warnings, []);
  });
}

test('NetStatus: refused-only, mixed, stopped, remaining-only, success and empty reports', async () => {
  for (const report of [
    { synced: 0, refused: 1, remaining: 1, stopped: null },
    { synced: 2, refused: 1, remaining: 3, stopped: null },
    { synced: 2, refused: 1, remaining: 4, stopped: 'connection lost' },
    { synced: 0, refused: 0, remaining: 0, stopped: 'signed out' },
    { synced: 0, refused: 0, remaining: 2, stopped: null },
    { synced: 2, refused: 0, remaining: 0, stopped: null },
    { synced: 0, refused: 0, remaining: 0, stopped: null },
  ]) {
    const h = handlers('NetStatus', { syncNow: async () => report });
    await h.syncNow();
    const { note, syncing } = h.state();
    assert.equal(syncing, false);
    if (!report.synced && !report.refused && !report.remaining && !report.stopped) assert.equal(note, 'Nothing to sync');
    else {
      assert.match(note, new RegExp(`${report.synced} synced`));
      assert.match(note, new RegExp(`${report.refused} refused`));
      assert.match(note, new RegExp(`${report.remaining} remaining`));
      assert.notEqual(note, 'Nothing to sync');
      if (report.stopped) assert.ok(note.includes(`Stopped: ${report.stopped}`));
      if (report.refused || report.stopped) assert.match(note, /Settings before retrying/);
    }
    h.destroy();
  }
});

test('NetStatus: duplicate sync guarded and thrown errors retain sign-in recovery', async () => {
  const pending = deferred();
  let calls = 0;
  const h = handlers('NetStatus', { syncNow: () => { calls++; return pending.promise; }, profile: async () => profile({ signedIn: false }) });
  const run = h.syncNow();
  await h.syncNow();
  assert.equal(calls, 1);
  pending.reject(new Error('unauthorized'));
  await run;
  assert.equal(h.state().note, 'Sign in to sync (Settings)');
  const signed = handlers('NetStatus', { syncNow: async () => { throw new Error('server unavailable'); }, profile: async () => profile() });
  await signed.syncNow();
  assert.equal(signed.state().note, 'server unavailable');
});

test('MenuImport: handler guards require website permission, URL and explicit confirmation', async () => {
  const h = importHarness();
  await h.read(event());
  h.set({ siteUrl: 'https://restaurant.example' });
  await h.read(event());
  assert.equal(h.calls.reads.length, 0);
  await draft(h);
  assert.equal(h.state().confirmed, false);
  await h.save();
  assert.equal(h.calls.saves.length, 0);
  h.set({ confirmed: true, rows: [{ name: '  ', category: 'Starters', keep: true }] });
  await h.save();
  assert.equal(h.calls.saves.length, 0);
});

test('MenuImport: read and save are mutually exclusive in both directions', async () => {
  const pendingRead = deferred(), pendingSave = deferred();
  let reads = 0, saves = 0;
  const h = importHarness({
    previewMenuImport: () => { reads++; return pendingRead.promise; },
    saveMenuImport: () => { saves++; return pendingSave.promise; },
  });
  h.set({ siteUrl: 'https://restaurant.example', agreed: true });
  const readRun = h.read(event());
  await flush();
  await h.read(event());
  await h.save();
  h.discard();
  assert.equal(reads, 1);
  assert.equal(saves, 0);
  pendingRead.resolve(found());
  await readRun;
  h.set({ confirmed: true });
  const saveRun = h.save();
  await flush();
  await h.read(event());
  await h.save();
  h.discard();
  assert.equal(reads, 1);
  assert.equal(saves, 1);
  assert.equal(h.state().draft.menu[0].name, 'Soup');
  pendingSave.resolve(menu);
  await saveRun;
  assert.equal(h.state().draft, null);
  assert.equal(h.saved.length, 1);
  assert.deepEqual(h.busy, [true, false, true, false]);
});

test('MenuImport: saves trimmed snapshot with expected location and named destination', async () => {
  const h = importHarness();
  await draft(h);
  h.set({ confirmed: true, rows: [{ name: '  Soup  ', category: 'Starters', keep: true }, { name: 'Skip', category: 'Mains', keep: false }] });
  await h.save();
  assert.deepEqual(plain(h.calls.saves), [{ items: [{ name: 'Soup', category: 'Starters' }], locationId: 'loc-a' }]);
  assert.equal(h.state().done, 'Saved 1 dishes as the menu for Bistro / Downtown.');
  assert.equal(h.state().agreed, false);
  assert.equal(h.state().confirmed, false);
});

test('MenuImport: server, location, signed-in and destination changes refuse replacement', async () => {
  for (const changed of [profile({ locationId: 'loc-b' }), profile({ serverUrl: 'https://other.example' }), profile({ signedIn: false }), profile({ isDemo: true })]) {
    let active = profile();
    const h = importHarness({ profile: async () => active });
    await draft(h);
    active = changed;
    h.set({ confirmed: true });
    await h.save();
    assert.equal(h.calls.saves.length, 0);
    assert.match(h.state().error, /Nothing was saved/);
    assert.ok(h.state().draft);
    assert.equal(h.state().saving, false);
  }
  const h = importHarness();
  await draft(h);
  h.set({ confirmed: true, destination: 'Bistro / Uptown' });
  await h.save();
  assert.equal(h.calls.saves.length, 0);
  assert.match(h.state().error, /Nothing was saved/);
});

test('MenuImport: no draft can be read for a missing or demo session identity', async () => {
  for (const changed of [profile({ locationId: null }), profile({ serverUrl: null }), profile({ signedIn: false }), profile({ isDemo: true })]) {
    const h = importHarness({ profile: async () => changed });
    h.set({ siteUrl: 'https://restaurant.example', agreed: true });
    await h.read(event());
    assert.equal(h.calls.reads.length, 0);
    assert.equal(h.state().draft, null);
    assert.match(h.state().error, /Sign in and choose/);
    assert.deepEqual(h.busy, [true, false]);
  }
});

test('MenuImport: failures preserve reviewed draft and balance parent busy notification', async () => {
  const h = importHarness({ saveMenuImport: async () => { throw new Error('server refused replacement'); } });
  await draft(h);
  h.set({ confirmed: true });
  await h.save();
  assert.ok(h.state().draft);
  assert.equal(h.state().rows.length, 1);
  assert.equal(h.state().done, null);
  assert.equal(h.state().error, 'server refused replacement');
  assert.deepEqual(h.busy, [true, false, true, false]);
  h.discard();
  assert.equal(h.state().draft, null);
  assert.equal(h.state().confirmed, false);
  assert.equal(h.state().expectedLocationId, null);
});

test('MenuImport: unmounted read or save cannot publish stale completion', async () => {
  const pendingRead = deferred();
  const reader = importHarness({ previewMenuImport: () => pendingRead.promise });
  reader.set({ siteUrl: 'https://restaurant.example', agreed: true });
  const readRun = reader.read(event());
  await flush();
  reader.destroy();
  pendingRead.resolve(found('Stale dish'));
  await readRun;
  assert.equal(reader.state().draft, null);
  assert.deepEqual(reader.busy, [true, false]);
  const pendingSave = deferred();
  const saver = importHarness({ saveMenuImport: () => pendingSave.promise });
  await draft(saver);
  saver.set({ confirmed: true });
  const saveRun = saver.save();
  await flush();
  saver.destroy();
  pendingSave.resolve(menu);
  await saveRun;
  assert.ok(saver.state().draft);
  assert.equal(saver.state().done, null);
  assert.equal(saver.saved.length, 0);
  assert.deepEqual(saver.busy, [true, false, true, false]);
});

test('MenuImport: destination change during Read discards the response', async () => {
  const pending = deferred();
  const h = importHarness({ previewMenuImport: () => pending.promise });
  h.set({ siteUrl: 'https://restaurant.example', agreed: true });
  const run = h.read(event());
  await flush();
  h.set({ destination: 'Other restaurant / Other location' });
  pending.resolve(found());
  await run;
  assert.equal(h.state().draft, null);
  assert.match(h.state().error, /Read the menu again/);
});

test('MenuImport: source control states freeze all editable fields and both actions during Save', () => {
  const s = source('MenuImport');
  for (const binding of ['bind:value={siteUrl}', 'bind:checked={agreed}', 'bind:checked={r.keep}', 'bind:value={r.name}', 'bind:checked={confirmed}']) {
    const tag = s.match(new RegExp(`<input[^>]*${binding.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^>]*>`))[0];
    assert.match(tag, /disabled=\{reading \|\| saving/);
  }
  assert.match(s, /type="submit" disabled=\{reading \|\| saving \|\| !agreed/);
  assert.match(s, /onclick=\{save\} disabled=\{reading \|\| saving \|\| !confirmed/);
  assert.match(s, /I confirm: replace the menu for \$\{draftDestination\}/);
  assert.match(s, /destination: string;/);
  assert.match(s, /onbusychange\?: \(busy: boolean\) => void/);
  const nativeConsent = readFileSync(path.join(root, 'crates/capsnap-sync/src/lib.rs'), 'utf8');
  assert.ok(nativeConsent.includes('I own or manage this website and allow NO CAP SNAP to read its public pages for this setup.'));
});

test('Chip: synced state is neutral for missing or expired guest-link fixtures', () => {
  const s = source('Chip');
  assert.match(s, /state === "synced" \? "Synced"/);
  assert.match(s, /state === "synced" \? "check"/);
  assert.ok(!s.includes('Synced · QR ready'));
  for (const capture of [{ syncState: 'synced', guestUrl: null }, { syncState: 'synced', guestUrl: 'https://server.example/g/#expired', guestExpiresAt: '2000-01-01T00:00:00Z' }]) {
    const expression = s.match(/\{(state === "synced" \? "Synced"[^}]+)\}/)[1];
    assert.equal(vm.runInNewContext(expression, { state: capture.syncState }), 'Synced');
  }
  assert.match(s, /Demo · stays on this phone/);
  assert.match(s, /Saved offline · QR not ready/);
});

test('TopBar: source contract preserves 44px Back and full wrapping stacked labels at 320px', () => {
  const s = source('TopBar');
  assert.match(s, /flex: 0 0 44px/);
  assert.match(s, /min-width: 44px/);
  assert.match(s, /height: 44px/);
  assert.match(s, /white-space: normal/);
  assert.ok(!s.includes('white-space: nowrap'));
  assert.match(s, /overflow-wrap: anywhere/);
  assert.match(s, /@media \(max-width: 420px\)[\s\S]*\.label\s*\{\s*display: block/);
  assert.ok(!/overflow:\s*hidden|text-overflow:\s*ellipsis/.test(s));
});
