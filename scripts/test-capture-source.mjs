#!/usr/bin/env node
// Focused source/logic fixtures only: no browser, device IPC, server, or build.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'node:test';

const routeURL = new URL('../app/src/routes/capture/+page.svelte', import.meta.url);
const require = createRequire(new URL('../app/package.json', import.meta.url));
const ts = require('typescript');
const { compile } = require('svelte/compiler');
const source = readFileSync(routeURL, 'utf8');
const script = source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const parsed = ts.createSourceFile('capture.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
// Use getters for derived state, and inert state/effect hooks for a deterministic
// harness. All route functions remain unchanged and are transpiled from source.
const statements = parsed.statements.map((statement) => {
  if (ts.isImportDeclaration(statement)) return '';
  if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1) {
    const declaration = statement.declarationList.declarations[0];
    const initializer = declaration.initializer;
    if (initializer && ts.isCallExpression(initializer)) {
      const callee = initializer.expression.getText(parsed);
      if (callee === '$derived' || callee === '$derived.by') {
        const expression = initializer.arguments[0].getText(parsed);
        const getter = callee === '$derived.by' ? `(${expression})()` : expression;
        return `Object.defineProperty(globalThis, ${JSON.stringify(declaration.name.getText(parsed))}, { get: () => (${getter}) });`;
      }
    }
  }
  return statement.getText(parsed);
}).join('\n');
const expose = `
globalThis.capture = {
  loadPrepare, continueToCamera, startCamera, stopStream, onVisibility,
  takeFrame, beginPhoto, usePhoto, onPicked, onPickerOpen, onPickerCancel,
  switchRoute, save, retake,
  state: () => ({ menuState, menu, profile, lastPhoto, prepareError, canContinue,
    live, starting, cameraError, photoBusy, photo, saving, saveError, route }),
  set: (values) => {
    if ('video' in values) video = values.video;
    if ('selectedId' in values) selectedId = values.selectedId;
    if ('tableLabel' in values) tableLabel = values.tableLabel;
    if ('photo' in values) photo = values.photo;
    if ('live' in values) live = values.live;
    if ('route' in values) route = values.route;
  }
};
`;
const javascript = ts.transpileModule(statements + expose, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const dish = { id: 'dish-1', name: 'Plate', category: 'Main', source: 'server' };
function media() {
  const track = { stops: 0, stop() { this.stops++; } };
  return { track, stream: { getTracks: () => [track] } };
}
function fixture(options = {}) {
  const effects = [], mounts = [], destroys = [], urls = [], revoked = [], pushes = [], navigations = [], canvases = [];
  const page = { url: { pathname: '/capture' }, state: { step: options.step } };
  const document = {
    hidden: false, addEventListener() {}, removeEventListener() {},
    createElement(name) {
      assert.equal(name, 'canvas');
      const canvas = {
        width: 0, height: 0,
        getContext: () => ({ drawImage: (...args) => { canvas.drawn = args; } }),
        toBlob: (callback) => {
          if (options.toBlob) options.toBlob(callback);
          else callback(new Blob(['frame'], { type: 'image/jpeg' }));
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  const bridge = {
    menu: async () => [dish], profile: async () => ({ locationName: 'Restaurant' }),
    list: async () => [], ingest: async () => ({ clientId: 'saved-id' }),
    ...options.bridge,
  };
  let mediaCalls = 0;
  const context = vm.createContext({
    console, Blob, Uint8Array, DOMException, Error, document, page, bridge,
    navigator: { mediaDevices: { getUserMedia: (...args) => {
      mediaCalls++;
      return options.getUserMedia ? options.getUserMedia(...args) : Promise.resolve(media().stream);
    } } },
    URL: {
      createObjectURL: () => { const url = `blob:fixture-${urls.length}`; urls.push(url); return url; },
      revokeObjectURL: (url) => revoked.push(url),
    },
    $state: (value) => value,
    $effect: (callback) => effects.push(callback),
    onMount: (callback) => mounts.push(callback),
    onDestroy: (callback) => destroys.push(callback),
    tick: options.tick ?? (async () => {}),
    pushState: (_, state) => { pushes.push(state); page.state = state; runEffects(); },
    replaceState: (_, state) => { page.state = state; runEffects(); },
    goto: async (url, settings) => { navigations.push({ url, settings }); },
    history: { back: () => { page.state = {}; runEffects(); } },
    cameraRoute: () => options.route ?? 'viewfinder', setCameraRoute() {},
    searchKey: (value) => value.toLowerCase(), tableLabelError: () => null, TABLE_LABEL_MAX: 32,
  });
  function runEffects() { for (const effect of effects) effect(); }
  vm.runInContext(javascript, context, { filename: 'capture-route-fixture.js' });
  const capture = context.capture;
  const video = { videoWidth: 2048, videoHeight: 1536, srcObject: null, play: options.play ?? (async () => {}) };
  capture.set({ video });
  return {
    capture, page, document, video, urls, revoked, pushes, navigations, canvases,
    mediaCalls: () => mediaCalls,
    effects: runEffects,
    mount: () => { for (const callback of mounts) callback(); },
    destroy: () => { for (const callback of destroys) callback(); },
    leave(step, pathname = '/capture') { page.state = { step }; page.url.pathname = pathname; runEffects(); },
  };
}

test('assigned Svelte component compiles without warnings (not a full build/typecheck)', () => {
  const result = compile(source, { filename: fileURLToPath(routeURL), generate: 'client' });
  assert.deepEqual(result.warnings.map(({ code, message }) => ({ code, message })), []);
});

test('unresolved menu gates Continue and has loading, ready-empty, error and retry branches', async () => {
  const menu = deferred();
  const f = fixture({ bridge: { menu: () => menu.promise } });
  assert.equal(f.capture.state().canContinue, false);
  f.mount();
  f.capture.continueToCamera();
  assert.equal(f.pushes.length, 0);
  assert.equal(f.capture.state().menuState, 'loading');
  assert.match(source, /role="status">Loading the menu/);
  assert.match(source, /:else if menuState === "ready"}[\s\S]*?No menu on this device yet/);
  assert.match(source, /onclick=\{loadPrepare\}[^>]*>Retry loading/);
  menu.resolve([dish]);
  await flush();
  assert.equal(f.capture.state().menuState, 'ready');
  assert.equal(f.capture.state().canContinue, false);
  f.capture.set({ selectedId: dish.id });
  assert.equal(f.capture.state().canContinue, true);
});

test('optional profile/recent failures preserve menu and selection, and retry clears errors', async () => {
  let failed = true;
  const f = fixture({ bridge: {
    profile: async () => { if (failed) throw new Error('profile offline'); return { locationName: 'Loaded' }; },
    list: async () => { if (failed) throw new Error('history offline'); return [{ menuItemId: dish.id, sha256: 'digest' }]; },
  } });
  await f.capture.loadPrepare();
  f.capture.set({ selectedId: dish.id });
  assert.equal(f.capture.state().menu[0].id, dish.id);
  assert.equal(f.capture.state().canContinue, true);
  assert.match(f.capture.state().prepareError, /Location details.*profile offline/);
  assert.match(f.capture.state().prepareError, /Recent dish photos.*history offline/);
  failed = false;
  await f.capture.loadPrepare();
  assert.equal(f.capture.state().prepareError, '');
  assert.equal(f.capture.state().lastPhoto[dish.id], 'digest');
  assert.equal(f.capture.state().canContinue, true);
});

test('optional unresolved reads do not delay successful menu readiness', async () => {
  const optional = deferred();
  const f = fixture({ bridge: { profile: () => optional.promise, list: () => optional.promise } });
  const pending = f.capture.loadPrepare();
  await flush();
  assert.equal(f.capture.state().menuState, 'ready');
  f.capture.set({ selectedId: dish.id });
  assert.equal(f.capture.state().canContinue, true);
  optional.reject(new Error('optional reads failed'));
  await pending;
});

test('menu failure stays blocked until a successful genuine-empty retry', async () => {
  let failed = true;
  const f = fixture({ bridge: { menu: async () => { if (failed) throw new Error('menu offline'); return []; } } });
  await f.capture.loadPrepare();
  assert.equal(f.capture.state().menuState, 'error');
  assert.equal(f.capture.state().canContinue, false);
  assert.match(f.capture.state().prepareError, /menu offline/);
  failed = false;
  await f.capture.loadPrepare();
  assert.equal(f.capture.state().menuState, 'ready');
  assert.equal(f.capture.state().canContinue, true);
});

test('superseded initialization cannot overwrite the retried menu', async () => {
  const old = deferred();
  let reads = 0;
  const f = fixture({ bridge: { menu: () => ++reads === 1 ? old.promise : Promise.resolve([dish]) } });
  const first = f.capture.loadPrepare();
  await f.capture.loadPrepare();
  old.resolve([]);
  await first;
  assert.equal(f.capture.state().menu[0].id, dish.id);
});

for (const reason of ['hidden-event', 'hidden-without-event', 'back', 'route', 'destroy', 'switch']) {
  test(`pending camera acquisition stops stale tracks after ${reason}`, async () => {
    const request = deferred();
    const m = media();
    const f = fixture({ step: 'camera', getUserMedia: () => request.promise });
    const pending = f.capture.startCamera();
    assert.equal(f.capture.state().live, false);
    if (reason.startsWith('hidden')) f.document.hidden = true;
    if (reason === 'hidden-event') f.capture.onVisibility();
    if (reason === 'back') f.leave(undefined);
    if (reason === 'route') f.leave('camera', '/');
    if (reason === 'destroy') f.destroy();
    if (reason === 'switch') f.capture.switchRoute();
    request.resolve(m.stream);
    await pending;
    assert.ok(m.track.stops >= 1);
    assert.equal(f.capture.state().live, false);
    assert.equal(f.video.srcObject, null);
  });
}

test('camera checks cancellation again after tick and play', async () => {
  for (const boundary of ['tick', 'play']) {
    const wait = deferred();
    const m = media();
    const f = fixture({ step: 'camera', getUserMedia: async () => m.stream,
      ...(boundary === 'tick' ? { tick: () => wait.promise } : { play: () => wait.promise }),
    });
    const pending = f.capture.startCamera();
    await flush();
    f.document.hidden = true;
    // No visibility event: completion must independently check hidden state.
    wait.resolve();
    await pending;
    assert.ok(m.track.stops >= 1);
    assert.equal(f.capture.state().live, false);
    assert.equal(f.video.srcObject, null);
  }
});

test('start gate allows one camera request and valid foreground attachment', async () => {
  const request = deferred();
  const m = media();
  const f = fixture({ step: 'camera', getUserMedia: () => request.promise });
  const pending = f.capture.startCamera();
  await f.capture.startCamera();
  assert.equal(f.mediaCalls(), 1);
  request.resolve(m.stream);
  await pending;
  assert.equal(f.capture.state().live, true);
  assert.equal(f.capture.state().starting, false);
  assert.equal(f.video.srcObject, m.stream);
  f.capture.onVisibility();
  assert.equal(m.track.stops, 0);
  f.destroy();
  assert.ok(m.track.stops >= 1);
});

test('camera start does not request permission outside the active visible viewfinder', async () => {
  for (const values of [{ step: undefined }, { step: 'camera', route: 'phone' }, { step: 'camera', hidden: true }]) {
    const f = fixture(values);
    f.document.hidden = values.hidden ?? false;
    await f.capture.startCamera();
    assert.equal(f.mediaCalls(), 0);
  }
});

for (const reason of ['back', 'route', 'destroy', 'switch', 'hidden']) {
  test(`delayed toBlob cannot create a URL or push Review after ${reason}`, async () => {
    let complete;
    const f = fixture({ step: 'camera', toBlob: (callback) => { complete = callback; } });
    f.capture.set({ live: true });
    const pending = f.capture.takeFrame();
    if (reason === 'back') f.leave(undefined);
    if (reason === 'route') f.leave('camera', '/');
    if (reason === 'destroy') f.destroy();
    if (reason === 'switch') f.capture.switchRoute();
    if (reason === 'hidden') { f.document.hidden = true; f.capture.onVisibility(); }
    complete(new Blob(['frame']));
    await pending;
    assert.equal(f.pushes.length, 0);
    assert.equal(f.urls.length, 0);
    assert.equal(f.capture.state().photo, null);
  });
}

for (const reason of ['back', 'route', 'destroy', 'switch', 'hidden']) {
  test(`delayed arrayBuffer cannot create a URL or push Review after ${reason}`, async () => {
    const bytes = deferred();
    const f = fixture({ step: 'camera' });
    const token = f.capture.beginPhoto('viewfinder');
    const pending = f.capture.usePhoto({ arrayBuffer: () => bytes.promise }, token, 'viewfinder');
    if (reason === 'back') f.leave(undefined);
    if (reason === 'route') f.leave('camera', '/');
    if (reason === 'destroy') f.destroy();
    if (reason === 'switch') f.capture.switchRoute();
    if (reason === 'hidden') f.document.hidden = true;
    bytes.resolve(new Uint8Array([1, 2]).buffer);
    await pending;
    assert.equal(f.pushes.length, 0);
    assert.equal(f.urls.length, 0);
    assert.equal(f.capture.state().photo, null);
  });
}

test('double shutter produces one full-source frame, one URL and one Review history entry', async () => {
  let complete;
  const f = fixture({ step: 'camera', toBlob: (callback) => { complete = callback; } });
  f.capture.set({ live: true });
  const pending = f.capture.takeFrame();
  await f.capture.takeFrame();
  assert.equal(f.canvases.length, 1);
  assert.equal(f.canvases[0].width, 2048);
  assert.equal(f.canvases[0].height, 1536);
  assert.deepEqual(f.canvases[0].drawn, [f.video, 0, 0]);
  complete(new Blob(['frame']));
  await pending;
  assert.equal(f.pushes.length, 1);
  assert.equal(f.pushes[0].step, 'review');
  assert.equal(f.urls.length, 1);
  assert.equal(f.capture.state().photoBusy, false);
  f.leave('camera');
  assert.deepEqual(f.revoked, f.urls);
  assert.equal(f.capture.state().photo, null);
});

test('failed photo conversion releases busy state and shows a retryable error', async () => {
  const f = fixture({ step: 'camera', toBlob: (callback) => callback(null) });
  f.capture.set({ live: true });
  await f.capture.takeFrame();
  assert.equal(f.capture.state().photoBusy, false);
  assert.match(f.capture.state().cameraError, /Try again/);
  assert.equal(f.urls.length, 0);
});

test('phone picker gates repeats but permits its expected hidden/foreground handoff', async () => {
  const f = fixture({ step: 'camera', route: 'phone' });
  let prevented = 0;
  f.capture.onPickerOpen({ preventDefault: () => prevented++ });
  f.capture.onPickerOpen({ preventDefault: () => prevented++ });
  assert.equal(prevented, 1);
  f.document.hidden = true;
  f.capture.onVisibility();
  assert.equal(f.capture.state().photoBusy, true);
  f.document.hidden = false;
  const input = { files: [new Blob(['phone-photo'])], value: 'selected' };
  await f.capture.onPicked({ currentTarget: input });
  assert.equal(input.value, '');
  assert.equal(f.urls.length, 1);
  assert.equal(f.pushes.length, 1);
});

test('picker cancel releases busy, and a handback after step exit is discarded', async () => {
  const f = fixture({ step: 'camera', route: 'phone' });
  f.capture.onPickerOpen({ preventDefault() {} });
  f.capture.onPickerCancel();
  assert.equal(f.capture.state().photoBusy, false);
  f.capture.onPickerOpen({ preventDefault() {} });
  f.leave(undefined);
  await f.capture.onPicked({ currentTarget: { files: [new Blob(['late-photo'])], value: 'selected' } });
  assert.equal(f.urls.length, 0);
  assert.equal(f.pushes.length, 0);
});

for (const reason of ['back', 'home', 'destroy', 'leave-and-return']) {
  test(`ingestion persists once but does not navigate after ${reason}`, async () => {
    const ingest = deferred();
    const records = [];
    let calls = 0;
    const f = fixture({ step: 'review', bridge: { ingest: async () => {
      calls++;
      const result = await ingest.promise;
      records.push(result);
      return result;
    } } });
    f.capture.set({ photo: { bytes: new Uint8Array([1]), url: 'blob:review' } });
    const pending = f.capture.save();
    await f.capture.save();
    assert.equal(calls, 1);
    if (reason === 'back') f.leave('camera');
    if (reason === 'home') f.leave(undefined, '/');
    if (reason === 'destroy') f.destroy();
    if (reason === 'leave-and-return') { f.leave('camera'); f.leave('review'); }
    ingest.resolve({ clientId: 'persisted-id' });
    await pending;
    assert.equal(records.length, 1);
    assert.equal(f.navigations.length, 0);
  });
}

test('valid active Review saves once and navigates to the saved capture invite', async () => {
  const f = fixture({ step: 'review' });
  f.capture.set({ photo: { bytes: new Uint8Array([1]), url: 'blob:review' } });
  await f.capture.save();
  assert.equal(f.navigations.length, 1);
  assert.equal(f.navigations[0].url, '/invite?c=saved-id&from=capture');
  assert.equal(f.navigations[0].settings.replaceState, true);
  assert.equal(f.capture.state().photo, null);
  assert.equal(f.capture.state().saving, false);
  assert.deepEqual(f.revoked, ['blob:review']);
});

test('ingest errors show only while the same Review is active', async () => {
  const ingest = deferred();
  const f = fixture({ step: 'review', bridge: { ingest: () => ingest.promise } });
  f.capture.set({ photo: { bytes: new Uint8Array([1]), url: 'blob:review' } });
  const pending = f.capture.save();
  f.leave(undefined, '/');
  ingest.reject(new Error('late store error'));
  await pending;
  assert.equal(f.capture.state().saveError, null);
  const active = fixture({ step: 'review', bridge: { ingest: async () => { throw new Error('store busy'); } } });
  active.capture.set({ photo: { bytes: new Uint8Array([1]), url: 'blob:review' } });
  await active.capture.save();
  assert.match(active.capture.state().saveError, /store busy/);
  assert.equal(active.capture.state().saving, false);
  assert.notEqual(active.capture.state().photo, null);
});

test('viewfinder contains the full source, matching full-frame capture and uncropped Review', () => {
  assert.match(source, /\.frame video\s*\{[^}]*object-fit: contain;/);
  assert.match(source, /\.shot img\s*\{[^}]*object-fit: contain;/);
  assert.match(source, /canvas\.width = video\.videoWidth;/);
  assert.match(source, /canvas\.height = video\.videoHeight;/);
  assert.doesNotMatch(source.match(/\.frame video\s*\{[^}]*\}/)[0], /object-fit: cover/);
});
