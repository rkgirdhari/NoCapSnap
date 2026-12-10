<script lang="ts">
  import { onMount } from "svelte";
  import { bridge, type CaptureRecord, type Profile } from "$lib/bridge";
  import Icon from "$lib/components/Icon.svelte";
  import PlateRow from "$lib/components/PlateRow.svelte";
  import TopBar from "$lib/components/TopBar.svelte";
  import { dayLabel, whenLabel } from "$lib/format";

  const PAGE_SIZE = 500;
  let captures = $state<CaptureRecord[]>([]);
  let profile = $state<Profile | null>(null);
  let activity = $state<Awaited<ReturnType<typeof bridge.activity>> | null>(null);
  let loaded = $state(false);
  let loading = $state(false);
  let loadingOlder = $state(false);
  let profileLoading = $state(false);
  let hasMore = $state(false);
  let error = $state<string | null>(null);
  let olderError = $state<string | null>(null);
  let profileError = $state<string | null>(null);
  let activityError = $state<string | null>(null);
  let listenerError = $state<string | null>(null);
  let syncing = $state(false);
  let syncNote = $state<string | null>(null);
  let nextOffset = 0;
  let generation = 0;
  let disposed = false;

  const message = (e: unknown) => e instanceof Error ? e.message : String(e);
  const current = (request: number) => !disposed && request === generation;

  async function readCaptures(request: number) {
    try {
      const page = await bridge.list(PAGE_SIZE, 0);
      if (!current(request)) return;
      captures = page;
      nextOffset = page.length;
      hasMore = page.length === PAGE_SIZE;
      error = null;
    } catch (e) {
      if (current(request)) error = message(e);
    } finally {
      if (current(request)) {
        loaded = true;
        loading = false;
      }
    }
  }

  async function readProfile(request: number) {
    try {
      const result = await bridge.profile();
      if (!current(request)) return;
      profile = result;
      profileError = null;
    } catch (e) {
      if (current(request)) {
        profile = null;
        profileError = message(e);
      }
    } finally {
      if (current(request)) profileLoading = false;
    }
  }

  async function readActivity(request: number) {
    const now = new Date();
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);
    const weekStart = new Date(dayStart);
    weekStart.setDate(weekStart.getDate() - (weekStart.getDay() + 6) % 7);
    try {
      const result = await bridge.activity(
        dayStart.toISOString(), dayEnd.toISOString(), weekStart.toISOString(), now.toISOString(),
      );
      if (!current(request)) return;
      activity = result;
      activityError = null;
    } catch (e) {
      if (current(request)) {
        activity = null;
        activityError = message(e);
      }
    }
  }

  async function load() {
    if (disposed) return;
    const request = ++generation;
    loading = true;
    loadingOlder = false;
    profileLoading = true;
    error = null;
    olderError = null;
    profileError = null;
    activityError = null;
    // A failed or slow profile/status read must not hide readable captures.
    await Promise.all([readCaptures(request), readProfile(request), readActivity(request)]);
  }

  async function loadOlder() {
    if (disposed || loading || loadingOlder || !hasMore) return;
    const request = generation;
    const offset = nextOffset;
    loadingOlder = true;
    olderError = null;
    try {
      const page = await bridge.list(PAGE_SIZE, offset);
      if (!current(request)) return;
      const seen = new Set(captures.map((capture) => capture.clientId));
      captures = [...captures, ...page.filter((capture) => {
        if (seen.has(capture.clientId)) return false;
        seen.add(capture.clientId);
        return true;
      })];
      // Advance by the raw page size, not by deduplicated rows.
      nextOffset = offset + page.length;
      hasMore = page.length === PAGE_SIZE;
    } catch (e) {
      if (current(request)) olderError = message(e);
    } finally {
      if (current(request)) loadingOlder = false;
    }
  }

  onMount(() => {
    void load();
    let off: (() => void) | undefined;
    bridge.onSyncUpdated(() => { if (!disposed) void load(); }).then((unsubscribe) => {
      if (disposed) unsubscribe();
      else off = unsubscribe;
    }).catch((e) => {
      if (!disposed) listenerError = message(e);
    });
    return () => {
      disposed = true;
      ++generation;
      off?.();
    };
  });

  async function retry() {
    if (disposed || syncing) return;
    syncing = true;
    syncNote = null;
    try {
      const r = await bridge.syncNow();
      if (disposed) return;
      syncNote = r.stopped
        ? `Not synced: ${r.stopped}.`
        : r.refused
          ? `${r.synced} synced; ${r.refused} refused by the server (see the plate).`
          : `${r.synced} synced.`;
    } catch (e) {
      if (!disposed) syncNote = message(e);
    } finally {
      if (!disposed) {
        syncing = false;
        await load();
      }
    }
  }

  // These are exact full-store values, independent of the visible history page.
  const pending = $derived(activity?.pending ?? 0);
  const lastSynced = $derived(activity?.lastSynced ?? null);
  const groups = $derived.by(() => {
    const out: { day: string; items: CaptureRecord[] }[] = [];
    for (const c of captures) {
      const day = dayLabel(c.capturedAt);
      if (out.at(-1)?.day !== day) out.push({ day, items: [] });
      out.at(-1)!.items.push(c);
    }
    return out;
  });
</script>

<TopBar status />

<main class="page">
  <h1 class="display center">Your plates are safe here.</h1>

  {#if pending > 0}
    <div class="card banner" role="status">
      <Icon name="database" size={40} stroke={1.3} />
      <span class="rule" aria-hidden="true"></span>
      <span>
        <strong>{pending} saved offline</strong>
        <span class="muted">Saved on this device. Guest QR not ready.</span>
      </span>
    </div>
  {/if}
  {#if activity && activity.total > 0}
    <p class="last"><span>Last synced</span> <span class="muted">{lastSynced ? whenLabel(lastSynced) : "Never"}</span></p>
  {/if}

  {#if loading}
    <p class="helper center" role="status">{loaded ? "Refreshing history…" : "Loading history…"}</p>
  {/if}
  {#if error || profileError || activityError || listenerError}
    <div class="load-error">
      {#if error}<p class="error" role="alert">Couldn’t load history. {error}{captures.length ? " Showing previously loaded plates." : ""}</p>{/if}
      {#if activityError}<p class="error" role="alert">Couldn’t load device sync status. {activityError}</p>{/if}
      {#if profileError}<p class="error" role="alert">Couldn’t check sign-in. {profileError}</p>{/if}
      {#if listenerError}<p class="error" role="alert">Automatic history updates are unavailable. Reload history for current plates. {listenerError}</p>{/if}
      <button class="btn block tall" onclick={load} disabled={loading}>Reload history</button>
    </div>
  {/if}

  {#if loaded && !loading && !captures.length && !error}
    <div class="empty">
      <p class="muted">No plates yet. Captures are saved on this device first, then sync.</p>
      <a class="btn primary block tall" href="/capture"><Icon name="camera" size={26} /> Capture a dish</a>
    </div>
  {/if}

  {#each groups as group (group.day)}
    <h2 class="title day">{group.day}</h2>
    <div class="list">
      {#each group.items as capture (capture.clientId)}
        <PlateRow {capture} />
      {/each}
    </div>
  {/each}

  {#if hasMore}
    <div class="older">
      <p class="helper center">Showing {captures.length} plates. Load older to check for more on this device.</p>
      {#if olderError}<p class="error" role="alert">Couldn’t load older plates. {olderError}</p>{/if}
      <button class="btn block tall" onclick={loadOlder} disabled={loading || loadingOlder}>
        {loadingOlder ? "Loading older plates…" : olderError ? "Retry loading older" : "Load older"}
      </button>
    </div>
  {/if}

  {#if pending > 0}
    {#if profileLoading}
      <p class="helper center" role="status">Checking sign-in before syncing…</p>
    {:else if profile?.signedIn}
      <button class="btn gold block tall retry" onclick={retry} disabled={syncing}>
        <Icon name="sync" size={26} stroke={1.6} />
        {syncing ? "Syncing…" : "Retry when connected"}
      </button>
      {#if !syncNote}<p class="helper center">It also retries by itself every minute while the app is open.</p>{/if}
    {:else if profile && !profileError}
      <a class="btn gold block tall retry" href="/settings"><Icon name="sync" size={26} stroke={1.6} /> Sign in to sync</a>
      <p class="helper center">Plates wait safely on this phone until you sign in.</p>
    {/if}
  {/if}
  <!-- Outside the block above: after a full sync nothing is waiting, but the result still shows. -->
  {#if syncNote}<p class="helper center" role="status">{syncNote}</p>{/if}
</main>

<style>
  .center {
    text-align: center;
  }
  .display {
    margin-top: 12px;
    font-size: clamp(36px, 11vw, 48px);
  }
  .banner {
    display: grid;
    grid-template-columns: auto auto 1fr;
    align-items: center;
    gap: 16px;
    margin-top: 22px;
    padding: 16px 18px;
    color: var(--text);
  }
  .banner strong {
    display: block;
    font-size: 19px;
    font-weight: 550;
  }
  .banner .muted {
    font-size: 15px;
  }
  .rule {
    width: 1px;
    align-self: stretch;
    background: var(--hairline);
  }
  .last {
    display: flex;
    gap: 14px;
    margin: 12px 4px 0;
    font-size: 15px;
    letter-spacing: 0.03em;
  }
  .day {
    margin: 26px 0 12px;
    font-size: 28px;
  }
  .list {
    display: grid;
    gap: 10px;
  }
  .empty {
    display: grid;
    gap: 16px;
    margin-top: 24px;
    text-align: center;
  }
  .retry,
  .older {
    margin-top: 22px;
  }
  .load-error {
    display: grid;
    gap: 10px;
    margin-top: 16px;
  }
  .retry:disabled {
    opacity: 0.7;
  }
  .helper {
    margin: 10px 0 0;
  }
</style>
