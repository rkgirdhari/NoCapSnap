import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const requireApp = createRequire(path.join(root, "app/package.json"));
const ts = requireApp("typescript");
const { compile } = requireApp("svelte/compiler");
const source = fs.readFileSync(path.join(root, "app/src/routes/settings/+page.svelte"), "utf8");
const compiled = compile(source, { filename: "settings/+page.svelte", generate: "client" });
assert.equal(compiled.warnings.length, 0, compiled.warnings.map((w) => w.message).join("\n"));
console.log("PASS: Settings Svelte compiler reports zero warnings");

// Run the page's actual TypeScript handlers. Plain variables stand in for $state;
// only the derived busy flag needs a dynamic getter in this non-DOM harness.
const script = source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1]
  .replace(/^\s*import .*;$/gm, "")
  .replace(/const contextBusy = \$derived\((.*)\);/, "const contextBusy = () => ($1);")
  .replace(/if \(contextBusy\)/g, "if (contextBusy())");
const js = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const signed = (extra = {}) => ({ displayName: "Chef", accountDisplayName: "Maya", signedIn: true,
  locationId: "a", locationName: "A", serverUrl: "https://test.invalid", role: "manager",
  organizationName: "Kitchen", isDemo: false, ...extra });
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

function rig(overrides = {}) {
  const data = { profile: signed(), menu: [{ id: "a1", name: "A dish" }], status: { pending: 2, synced: 1 }, refreshCalls: 0, syncCallback: null, unsubscribed: 0 };
  const bridge = {
    appInfo: async () => ({ version: "test", debug: false }),
    profile: async () => ({ ...data.profile }), menu: async () => [...data.menu], status: async () => ({ ...data.status }),
    refreshSession: async () => { data.refreshCalls++; return { profile: { ...data.profile }, locations: [{ id: "a", name: "A" }, { id: "b", name: "B" }] }; },
    onSyncUpdated: async (callback) => { data.syncCallback = callback; return () => data.unsubscribed++; },
    syncNow: async () => ({ synced: 1, remaining: 0, stopped: null }),
    signOut: async () => { data.profile = signed({ signedIn: false, locationId: "demo", role: null }); return { ...data.profile }; },
    chooseLocation: async () => { throw new Error("B menu failed"); },
    setDisplayName: async (name) => { data.profile.displayName = name.trim(); return { ...data.profile }; },
    ...overrides,
  };
  let mount;
  const api = new Function("bridge", "onMount", "$state", "cameraRoute", "setCameraRoute", `${js}\nreturn {
    state: () => ({ profile, menu, status, name, nameDirty, locations, sessionNote, loading, importBusy, sessionBusy, syncing }),
    editName: (value) => { name = value; nameDirty = true; },
    busy: (value) => { importBusy = value; },
    reconcileLocal, syncNow, signOut, pickLocation, saveName,
  };`)(bridge, (callback) => { mount = callback; }, (value) => value, () => "phone", () => {});
  return { api, data, bridge, mount: () => mount() };
}

{
  const r = rig();
  const cleanup = r.mount();
  assert.equal(typeof cleanup, "function", "mount must return synchronous teardown");
  await settle();
  assert.equal(r.api.state().loading, false);
  assert.equal(r.api.state().name, "Chef");
  assert.equal(r.api.state().locations.length, 2);
  r.data.profile = signed({ signedIn: false, locationId: "demo", role: null });
  r.data.menu = [{ id: "demo1", name: "Demo dish" }];
  r.data.status = { pending: 1, synced: 2 };
  r.data.syncCallback();
  await settle();
  assert.equal(r.api.state().profile.signedIn, false);
  assert.deepEqual(r.api.state().locations, []);
  assert.equal(r.api.state().menu[0].name, "Demo dish");
  assert.deepEqual(r.api.state().status, { pending: 1, synced: 2 });
  assert.equal(r.data.refreshCalls, 1, "sync event must not call online refresh");
  cleanup();
  assert.equal(r.data.unsubscribed, 1);
  console.log("PASS: sync event reconciles revoked session, menu and counts without online refresh");
}
{
  const subscription = deferred();
  let stops = 0;
  const r = rig({ onSyncUpdated: () => subscription.promise });
  const cleanup = r.mount();
  cleanup();
  subscription.resolve(() => stops++);
  await settle();
  assert.equal(stops, 1);
  console.log("PASS: deferred listener cleans up when registration resolves after unmount");
}
{
  const r = rig(); const cleanup = r.mount(); await settle();
  const select = { value: "b" };
  await r.api.pickLocation({ currentTarget: select });
  assert.equal(select.value, "a");
  assert.equal(r.api.state().profile.locationId, "a");
  assert.equal(r.api.state().sessionBusy, false);
  assert.match(r.api.state().sessionNote, /B menu failed/);
  let signouts = 0; let syncs = 0; let switches = 0;
  r.bridge.signOut = async () => { signouts++; };
  r.bridge.syncNow = async () => { syncs++; };
  r.bridge.chooseLocation = async () => { switches++; };
  r.api.busy(true); select.value = "b";
  await r.api.signOut(); await r.api.syncNow(); await r.api.pickLocation({ currentTarget: select });
  assert.equal(signouts + syncs + switches, 0);
  assert.equal(select.value, "a");
  cleanup();
  console.log("PASS: rejected selection resets DOM/local state and imports block context mutations");
}
{
  const r = rig(); const cleanup = r.mount(); await settle();
  r.api.editName("Unsaved edit");
  r.data.profile = signed({ displayName: "New saved value" });
  r.data.status = { pending: 0, synced: 3 };
  r.data.syncCallback(); await settle();
  assert.equal(r.api.state().name, "Unsaved edit");
  assert.equal(r.api.state().profile.displayName, "New saved value");
  r.bridge.syncNow = async () => { r.data.profile = signed({ signedIn: false, locationId: "demo", role: null }); throw new Error("sync failed"); };
  await r.api.syncNow();
  assert.equal(r.api.state().profile.signedIn, false);
  assert.equal(r.api.state().syncing, false);
  assert.equal(r.api.state().name, "Unsaved edit");
  cleanup();
  console.log("PASS: dirty greeting edits survive sync and failed sync still reconciles sign-out");
}
{
  const r = rig(); const cleanup = r.mount(); await settle();
  const older = deferred();
  r.bridge.profile = () => older.promise;
  const oldRead = r.api.reconcileLocal();
  r.bridge.profile = async () => signed({ locationId: "b", locationName: "B" });
  await r.api.reconcileLocal();
  older.resolve(signed({ locationId: "a", locationName: "A" })); await oldRead;
  assert.equal(r.api.state().profile.locationId, "b");
  r.bridge.profile = async () => signed({ signedIn: false, locationId: "demo", role: null });
  r.bridge.menu = async () => { throw new Error("menu unavailable"); };
  await assert.rejects(r.api.reconcileLocal(), /menu unavailable/);
  assert.equal(r.api.state().profile.signedIn, false);
  cleanup();
  console.log("PASS: older refresh cannot overwrite newer state; failed menu read does not hide revoked session");
}
{
  const r = rig(); const cleanup = r.mount(); await settle();
  const save = deferred(); r.bridge.setDisplayName = () => save.promise;
  r.api.editName("First edit"); const saving = r.api.saveName({ preventDefault() {} });
  r.api.editName("Later edit"); save.resolve(signed({ displayName: "First edit" })); await saving;
  assert.equal(r.api.state().name, "Later edit");
  assert.equal(r.api.state().nameDirty, true);
  cleanup();
  console.log("PASS: save response does not erase typing started while saving");
}
assert.match(source, /\{#key `\$\{profile\.serverUrl[^\n]+profile\.locationId/);
assert.match(source, /destination=\{profile\.locationName/);
assert.match(source, /onbusychange=\{importBusyChanged\}/);
assert.match(source, /Signed in as \{profile\.accountDisplayName/);
const native = fs.readFileSync(path.join(root, "app/src-tauri/src/lib.rs"), "utf8");
for (const name of ["profile_set_name", "menu_import_save", "session_sign_in", "session_sign_out", "session_refresh", "session_choose_location"]) {
  const body = native.split(`async fn ${name}(`)[1].split("\n}\n")[0];
  assert.match(body, /state\.sync_lock\.lock\(\)\.await/, `${name} must share the native mutation lock`);
}
assert.match(native, /save_menu_for_location\(&state\.store, items, &expected_location_id\)/);
assert.match(native, /set_setting\(Setting::GreetingName, name\)/);
console.log("PASS: keyed import, destination, account label and native lock/save contracts are wired");
