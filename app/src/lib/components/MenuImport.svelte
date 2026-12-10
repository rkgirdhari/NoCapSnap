<script lang="ts">
  import { onDestroy } from "svelte";
  import { bridge, type ImportDraft, type MenuItem } from "$lib/bridge";

  // The server drafts the menu; only an explicit, destination-bound save replaces it.
  let {
    currentCount,
    destination,
    onSaved,
    onbusychange,
  }: {
    currentCount: number;
    destination: string;
    onSaved: (menu: MenuItem[]) => void;
    onbusychange?: (busy: boolean) => void;
  } = $props();

  // Word for word what the server expects (capsnap-sync's IMPORT_CONSENT; a test keeps them equal).
  const CONSENT =
    "I own or manage this website and allow NO CAP SNAP to read its public pages for this setup.";

  let siteUrl = $state("");
  let agreed = $state(false);
  let confirmed = $state(false);
  let reading = $state(false);
  let saving = $state(false);
  let error = $state<string | null>(null);
  let done = $state<string | null>(null);
  let draft = $state<ImportDraft | null>(null);
  let expectedLocationId = $state<string | null>(null);
  let expectedServerUrl = $state<string | null>(null);
  let draftDestination = $state("");
  let generation = 0;
  let disposed = false;
  // One row per dish found, so the owner can untick or rename before saving.
  let rows = $state<{ name: string; category: string; price: string | null; keep: boolean }[]>([]);

  onDestroy(() => {
    disposed = true;
    generation += 1;
    onbusychange?.(false);
  });

  const current = (request: number) => !disposed && request === generation;
  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const kept = $derived(rows.filter((r) => r.keep && r.name.trim()));
  const groups = $derived.by(() => {
    const out: { category: string; rows: typeof rows }[] = [];
    for (const r of rows) {
      let g = out.find((x) => x.category === r.category);
      if (!g) out.push((g = { category: r.category, rows: [] }));
      g.rows.push(r);
    }
    return out;
  });

  async function read(event: SubmitEvent) {
    event.preventDefault();
    if (disposed || reading || saving || !agreed || !siteUrl.trim()) return;
    const request = ++generation;
    const url = siteUrl.trim();
    const target = destination;
    reading = true;
    onbusychange?.(true);
    error = null;
    done = null;
    draft = null;
    rows = [];
    confirmed = false;
    expectedLocationId = null;
    expectedServerUrl = null;
    try {
      const profile = await bridge.profile();
      if (!current(request)) return;
      if (!profile.signedIn || profile.isDemo || !profile.locationId || !profile.serverUrl) {
        throw new Error("Sign in and choose a restaurant location before reading a menu.");
      }
      const found = await bridge.previewMenuImport(url);
      if (!current(request)) return;
      if (destination !== target) throw new Error("Restaurant or location changed. Read the menu again for the current destination.");
      expectedLocationId = profile.locationId;
      expectedServerUrl = profile.serverUrl;
      draftDestination = target;
      draft = found;
      rows = found.menu.map((d) => ({ name: d.name, category: d.category, price: d.price, keep: true }));
    } catch (e) {
      if (current(request)) error = message(e);
    } finally {
      if (current(request)) {
        reading = false;
        onbusychange?.(false);
      }
    }
  }

  async function save() {
    if (disposed || reading || saving || !draft || !confirmed || kept.length === 0 || !expectedLocationId || !expectedServerUrl) return;
    const request = ++generation;
    const locationId = expectedLocationId;
    const serverUrl = expectedServerUrl;
    const target = draftDestination;
    const items = kept.map((r) => ({ name: r.name.trim(), category: r.category }));
    saving = true;
    onbusychange?.(true);
    error = null;
    done = null;
    try {
      const profile = await bridge.profile();
      if (!current(request)) return;
      if (!profile.signedIn || profile.isDemo || profile.serverUrl !== serverUrl || profile.locationId !== locationId || destination !== target) {
        throw new Error("Restaurant or location changed. Nothing was saved. Discard this draft and read the menu again for the current destination.");
      }
      const menu = await bridge.saveMenuImport(items, locationId);
      if (!current(request)) return;
      done = `Saved ${menu.length} dishes as the menu for ${target}.`;
      draft = null;
      rows = [];
      siteUrl = "";
      agreed = false;
      confirmed = false;
      expectedLocationId = null;
      expectedServerUrl = null;
      onSaved(menu);
    } catch (e) {
      if (current(request)) error = message(e);
    } finally {
      if (current(request)) {
        saving = false;
        onbusychange?.(false);
      }
    }
  }

  function discard() {
    if (disposed || reading || saving) return;
    generation += 1;
    draft = null;
    rows = [];
    confirmed = false;
    expectedLocationId = null;
    expectedServerUrl = null;
    error = null;
  }
</script>

<div class="card pad import" aria-busy={reading || saving}>
  <p class="big">Menu from a website</p>
  <p class="muted">Paste the restaurant's own website. CapSnap finds the dishes and you check them before they're saved.</p>

  <form onsubmit={read}>
    <label class="field">
      <span>Restaurant website</span>
      <input type="url" inputmode="url" autocapitalize="none" spellcheck="false" autocomplete="url"
        placeholder="https://yourrestaurant.com" bind:value={siteUrl} required disabled={reading || saving} />
    </label>
    <label class="consent">
      <input type="checkbox" bind:checked={agreed} disabled={reading || saving} />
      <span>{CONSENT}</span>
    </label>
    <button class="btn outline" type="submit" disabled={reading || saving || !agreed || !siteUrl.trim()}>
      {reading ? "Reading the website…" : "Read the menu"}
    </button>
  </form>

  {#if error}<p class="note bad" role="alert">{error}</p>{/if}
  {#if done}<p class="note ok" role="status">{done}</p>{/if}

  {#if draft}
    <div class="review">
      <p class="muted">
        {#if draft.businessName}<strong>{draft.businessName}</strong> · {/if}
        {rows.length ? `${rows.length} dishes found. Untick any that shouldn't be on the menu, or fix a name.` : "No dishes found."}
      </p>
      {#each groups as g (g.category)}
        <h3 class="course">{g.category}</h3>
        {#each g.rows as r, i (g.category + i)}
          <div class="dish" class:off={!r.keep}>
            <input type="checkbox" bind:checked={r.keep} aria-label={`Keep ${r.name}`} disabled={reading || saving} />
            <input class="name" type="text" maxlength="120" bind:value={r.name} aria-label="Dish name" disabled={reading || saving || !r.keep} />
            {#if r.price}<span class="price">{r.price}</span>{/if}
          </div>
        {/each}
      {/each}
      {#each draft.notes as n (n)}<p class="note muted">{n}</p>{/each}

      {#if rows.length}
        <p class="note muted">
          {currentCount
            ? `This replaces the ${currentCount} dishes on the menu for ${draftDestination}. Plates already taken keep their dish name.`
            : `These become the menu for ${draftDestination}.`}
        </p>
        <label class="consent">
          <input type="checkbox" bind:checked={confirmed} disabled={reading || saving} />
          <span>{currentCount
            ? `I confirm: replace the menu for ${draftDestination} with these dishes.`
            : `I confirm: save these dishes as the menu for ${draftDestination}.`}</span>
        </label>
        <div class="actions">
          <button class="btn primary" onclick={save} disabled={reading || saving || !confirmed || kept.length === 0}>
            {saving ? "Saving…" : `Save ${kept.length} dishes`}
          </button>
          <button class="btn outline" onclick={discard} disabled={reading || saving}>Discard</button>
        </div>
      {:else}
        <button class="btn outline" onclick={discard} disabled={reading || saving}>Close</button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .import form {
    display: grid;
    gap: 12px;
  }
  .field {
    display: grid;
    gap: 8px;
  }
  .field input[type="url"] {
    min-width: 0;
    width: 100%;
    min-height: var(--tap);
    padding: 0 14px;
    border-radius: var(--radius);
    background: var(--input);
    border: 1px solid var(--edge);
    font-size: 17px;
  }
  .field input::placeholder {
    color: var(--on-input);
  }
  .consent {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr);
    gap: 12px;
    align-items: start;
    min-height: 44px;
    font-size: 14.5px;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .consent input {
    width: 20px;
    height: 20px;
    margin: 2px 0 0;
    accent-color: var(--select);
  }
  .review {
    display: grid;
    gap: 8px;
    margin-top: 6px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .course {
    margin: 10px 0 0;
    font-size: 12px;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .dish {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr) auto;
    gap: 10px;
    align-items: center;
  }
  .dish input[type="checkbox"] {
    width: 20px;
    height: 20px;
    accent-color: var(--select);
  }
  .dish .name {
    min-width: 0;
    width: 100%;
    min-height: 44px;
    padding: 0 12px;
    border-radius: var(--radius);
    background: var(--input);
    border: 1px solid var(--edge);
    font-size: 16px;
  }
  .dish.off .name {
    opacity: 0.5;
    text-decoration: line-through;
  }
  .price {
    color: var(--muted);
    font-size: 14px;
  }
  .actions {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 10px;
  }
  .note {
    font-size: 14px;
  }
  .note.bad {
    color: var(--danger);
  }
  .note.ok {
    color: var(--ok);
  }
  .big {
    font-family: var(--serif);
    font-size: 22px;
    font-weight: 700;
    color: var(--headline);
  }
  .pad {
    display: grid;
    gap: 12px;
    padding: 16px;
  }
  .pad p {
    margin: 0;
  }
</style>
