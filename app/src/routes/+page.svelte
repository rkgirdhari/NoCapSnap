<script lang="ts">
  import { onMount } from "svelte";
  import { bridge, type CaptureRecord, type Profile, type StoreStatus } from "$lib/bridge";
  import Icon from "$lib/components/Icon.svelte";
  import PlateRow from "$lib/components/PlateRow.svelte";
  import Thumb from "$lib/components/Thumb.svelte";
  import TopBar from "$lib/components/TopBar.svelte";
  import { greeting, isSameLocalDay, serviceLine } from "$lib/format";

  type ReadState<T> = { data: T | null; loading: boolean; loaded: boolean; error: string | null };
  const initialRead = <T,>(): ReadState<T> => ({ data: null, loading: true, loaded: false, error: null });
  let profileRead = $state(initialRead<Profile>());
  let statusRead = $state(initialRead<StoreStatus>());
  let recentRead = $state(initialRead<CaptureRecord[]>());
  let activityRead = $state(initialRead<Awaited<ReturnType<typeof bridge.activity>>>());
  let activityDay = $state<string | null>(null);
  let syncError = $state<string | null>(null);
  let now = $state(new Date());

  const profile = $derived(profileRead.data);
  const status = $derived(statusRead.data);
  const captures = $derived(recentRead.data ?? []);
  // The bounded list supplies artwork and recent rows only, never a whole-store count.
  const hero = $derived(captures.find((c) => isSameLocalDay(new Date(c.capturedAt), now)) ?? null);
  const serviceWord = $derived(now.getHours() >= 16 || now.getHours() < 5 ? "Tonight's service" : "Today's service");
  const firstName = $derived(profile?.displayName?.split(/\s+/)[0] ?? null);
  const activityCurrent = $derived(activityRead.loaded && activityDay === dayStart(now).toISOString());
  const loading = $derived(profileRead.loading || statusRead.loading || recentRead.loading || activityRead.loading);
  const failures = $derived([
    profileRead.error && `Could not load your profile. ${profileRead.loaded ? "Showing the last loaded profile. " : ""}${profileRead.error}`,
    statusRead.error && `Could not load sync totals. ${statusRead.loaded ? "Showing the last loaded totals. " : ""}${statusRead.error}`,
    recentRead.error && `Could not load recent plates. ${recentRead.loaded ? "Showing the last loaded plates. " : ""}${recentRead.error}`,
    activityRead.error && `Could not load today's capture count. ${activityCurrent ? "Showing the last loaded count. " : activityRead.loaded ? "The previous day's count is not shown. " : ""}${activityRead.error}`,
    syncError,
  ].filter((message): message is string => Boolean(message)));

  let disposed = false;
  let readVersion = 0;
  let offSync: (() => void) | undefined;
  let subscribing = false;

  function dayStart(reference: Date) {
    const start = new Date(reference);
    start.setHours(0, 0, 0, 0);
    return start;
  }

  async function read<T>(state: ReadState<T>, request: () => Promise<T>, version: number, accepted?: () => void) {
    state.loading = true;
    state.error = null;
    try {
      const data = await request();
      if (disposed || version !== readVersion) return;
      state.data = data;
      state.loaded = true;
      state.error = null;
      accepted?.();
    } catch (e) {
      if (disposed || version !== readVersion) return;
      state.error = e instanceof Error ? e.message : String(e);
    } finally {
      if (!disposed && version === readVersion) state.loading = false;
    }
  }

  function load() {
    if (disposed || bridge.mode === "none") return;
    const reference = new Date();
    now = reference;
    const start = dayStart(reference);
    const end = new Date(start);
    // Local calendar boundaries, not a fixed 24 hours (including DST changes).
    end.setDate(end.getDate() + 1);
    const startISO = start.toISOString();
    const weekStartISO = new Date(reference.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const version = ++readVersion;
    // Independent commits: one failed read must not discard other successful data.
    void read(profileRead, () => bridge.profile(), version);
    void read(statusRead, () => bridge.status(), version);
    void read(recentRead, () => bridge.list(200), version);
    void read(activityRead, () => bridge.activity(startISO, end.toISOString(), weekStartISO, reference.toISOString()), version, () => {
      activityDay = startISO;
    });
  }

  async function subscribe() {
    if (disposed || subscribing || offSync || bridge.mode === "none") return;
    subscribing = true;
    try {
      const unsubscribe = await bridge.onSyncUpdated(load);
      if (disposed) unsubscribe();
      else {
        offSync = unsubscribe;
        syncError = null;
      }
    } catch (e) {
      if (!disposed) syncError = `Live updates are unavailable. Use Retry to refresh. ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      subscribing = false;
    }
  }

  function retry() {
    load();
    if (syncError) void subscribe();
  }

  onMount(() => {
    if (bridge.mode === "none") return;
    load();
    void subscribe();
    let timer: ReturnType<typeof setTimeout>;
    function scheduleClock() {
      timer = setTimeout(() => {
        if (disposed) return;
        const next = new Date();
        const changedDay = !isSameLocalDay(now, next);
        now = next;
        if (changedDay) load();
        scheduleClock();
      }, 60_000 - (Date.now() % 60_000));
    }
    function resume() {
      if (!document.hidden) load();
    }
    scheduleClock();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    return () => {
      disposed = true;
      ++readVersion;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      offSync?.();
      offSync = undefined;
    };
  });
</script>

<TopBar status />

<main class="page">
  <p class="kicker">{serviceLine(now)}</p>
  <h1 class="display greet">{greeting(now)}{firstName ? `, ${firstName}` : ""}.</h1>

  {#if profile?.locationName}
    <p class="location caps">
      {profile.locationName}{#if profile.isDemo}<span class="demo">Demo</span>{/if}
    </p>
  {/if}

  <section class="hero" aria-label={serviceWord} aria-busy={activityRead.loading}>
    {#if hero}
      <Thumb sha256={hero.sha256} thumb={false} radius="var(--radius-lg)" alt={hero.dishName ?? "Latest plate"} />
    {:else}
      <div class="hero-empty" aria-hidden="true">
        <svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" /><circle cx="50" cy="50" r="28" /></svg>
      </div>
    {/if}
    <div class="hero-text">
      <span>{serviceWord}</span>
      <strong>
        {#if activityCurrent && activityRead.data}
          {#if activityRead.data.today === 0}No captures yet{:else}{activityRead.data.today}
            {activityRead.data.today === 1 ? "capture" : "captures"}{/if}
        {:else if activityRead.loading}
          Loading captures…
        {:else}
          Capture count unavailable
        {/if}
      </strong>
    </div>
  </section>

  <a class="btn primary block tall cta" href="/capture">
    <Icon name="camera" size={26} stroke={1.7} /> Capture a dish
  </a>

  <div class="stats" aria-busy={statusRead.loading}>
    <a class="stat" href="/history">
      <Icon name="stack" size={22} stroke={1.4} />
      <span><strong>{status?.pending ?? "–"}</strong>saved offline</span>
      <Icon name="chevron-right" size={16} stroke={1.6} />
    </a>
    <a class="stat" href="/history">
      <Icon name="qr" size={22} stroke={1.4} />
      <span><strong>{status?.synced ?? "–"}</strong>Synced</span>
      <Icon name="chevron-right" size={16} stroke={1.6} />
    </a>
  </div>

  {#if loading}
    <p class="helper load-notice" role="status">Loading Home… Previously loaded data, if shown, is being refreshed.</p>
  {/if}
  {#if failures.length}
    <div class="load-notice">
      <div role="alert">
        {#each failures as failure}
          <p class="error">{failure}</p>
        {/each}
      </div>
      <button class="btn" type="button" onclick={retry}>Retry</button>
    </div>
  {/if}

  <div class="recent-head">
    <h2 class="title">Recent plates</h2>
    {#if captures.length}
      <a class="caps see-all" href="/history">See all <Icon name="chevron-right" size={18} /></a>
    {/if}
  </div>

  <div aria-busy={recentRead.loading}>
    {#if captures.length}
      <div class="recent">
        {#each captures.slice(0, 3) as capture (capture.clientId)}
          <PlateRow {capture} withDay />
        {/each}
      </div>
    {:else if recentRead.loading}
      <p class="helper">Loading recent plates…</p>
    {:else if recentRead.error || !recentRead.loaded}
      <p class="helper">Recent plates are unavailable. Try again with Retry.</p>
    {:else}
      <p class="helper">Plates you capture appear here, saved on this device first.</p>
    {/if}
  </div>
</main>

<style>
  .greet {
    margin-top: 8px;
  }

  .location {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    margin: 14px 0 0;
    padding: 7px 12px;
    border-radius: 8px;
    background: var(--stat);
    border: 1px solid var(--edge);
    color: var(--text);
  }
  .demo {
    padding: 2px 7px;
    border-radius: 5px;
    background: var(--wait-bg);
    color: var(--wait);
    font-size: 11px;
    letter-spacing: 0.14em;
  }

  .hero {
    position: relative;
    margin-top: 16px;
    aspect-ratio: 1.58;
    border-radius: var(--radius-lg);
    overflow: hidden;
    border: 1px solid var(--hairline);
  }
  .hero-empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: radial-gradient(circle at 50% 40%, #33222f, #1b1020 70%);
  }
  .hero-empty svg {
    width: 44%;
    fill: none;
    stroke: var(--muted);
    stroke-width: 0.8;
    opacity: 0.6;
  }
  .hero-text {
    position: absolute;
    inset: auto 0 0 0;
    display: grid;
    gap: 2px;
    padding: 40px 18px 16px;
    background: linear-gradient(transparent, rgba(16, 7, 12, 0.82));
    color: var(--headline);
  }
  .hero-text span {
    font-size: 15px;
    letter-spacing: 0.02em;
  }
  .hero-text strong {
    font-family: var(--serif);
    font-size: 25px;
    font-weight: 700;
    line-height: 1.1;
  }

  .cta {
    margin-top: 12px;
    font-size: 17.5px;
  }

  .stats {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-top: 10px;
  }
  .stat {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 8px;
    min-height: 64px;
    padding: 8px 8px 8px 10px;
    border-radius: var(--radius);
    background: var(--stat);
    border: 1px solid var(--edge);
    color: var(--stat-label);
    text-decoration: none;
    font-size: 13px;
    line-height: 1.2;
    white-space: nowrap;
  }
  .stat strong {
    display: block;
    font-size: 19px;
    font-weight: 600;
    color: var(--text);
  }

  .load-notice {
    margin-top: 14px;
  }
  .load-notice .error {
    margin: 0 0 10px;
  }

  .recent-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin: 24px 0 10px;
  }
  .see-all {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text);
    text-decoration: none;
  }
  .recent {
    display: grid;
    gap: 10px;
  }
</style>
