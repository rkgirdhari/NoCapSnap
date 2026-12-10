<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { page } from "$app/state";
  import { bridge, type CaptureRecord, type Profile } from "$lib/bridge";
  import Chip from "$lib/components/Chip.svelte";
  import GuestQr from "$lib/components/GuestQr.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import Thumb from "$lib/components/Thumb.svelte";
  import TopBar from "$lib/components/TopBar.svelte";
  import { whenLabel } from "$lib/format";

  // One capture's guest invitation. Only use the server-issued guest URL.
  const clientId = $derived(page.url.searchParams.get("c"));
  const fromCapture = $derived(page.url.searchParams.get("from") === "capture");

  let activeClientId = $state<string | null | undefined>(undefined);
  let savedCapture = $state<CaptureRecord | null>(null);
  let profile = $state<Profile | null>(null);
  let settled = $state(false);
  let refreshing = $state(false);
  let loadError = $state<string | null>(null);
  let profileUnavailable = $state(false);
  let updatesUnavailable = $state(false);
  let mounted = $state(false);
  let now = $state(Date.now());
  let clockRefresh = $state(0);
  let disposed = false;
  let generation = 0;

  // Hide the previous identity even before the query-change effect runs.
  const capture = $derived(activeClientId === clientId ? savedCapture : null);
  const loaded = $derived(activeClientId === clientId && settled);
  const error = $derived(activeClientId === clientId ? loadError : null);

  async function load(id: string | null = clientId) {
    if (disposed || !mounted) return;
    const request = ++generation;
    if (activeClientId !== id) {
      savedCapture = null;
      profile = null;
      settled = false;
      loadError = null;
      profileUnavailable = false;
    }
    activeClientId = id;
    refreshing = true;
    const current = () => !disposed && request === generation && id === clientId;

    // Restaurant metadata is optional: neither a failure nor a slow profile
    // read may prevent a successfully retrieved plate from being displayed.
    if (id) {
      void Promise.resolve().then(() => bridge.profile()).then(
        (value) => {
          if (!current()) return;
          profile = value;
          profileUnavailable = false;
        },
        () => {
          if (!current()) return;
          profile = null;
          profileUnavailable = true;
        },
      );
    }
    try {
      const value = id ? await bridge.get(id) : null;
      if (!current()) return;
      savedCapture = value;
      loadError = null;
      now = Date.now();
    } catch (e) {
      if (!current()) return;
      // Retain the dish as explicitly stale context, but never its ready QR.
      const message = e instanceof Error ? e.message : String(e);
      loadError = message.trim() || "The device store could not be read. Please try again.";
    } finally {
      if (current()) {
        settled = true;
        refreshing = false;
      }
    }
  }

  $effect(() => {
    const id = clientId;
    if (mounted) untrack(() => void load(id));
  });

  onMount(() => {
    mounted = true;
    let off: (() => void) | undefined;
    // A plate that syncs while this screen is open turns into its QR.
    void Promise.resolve().then(() => {
      if (disposed) return;
      return bridge.onSyncUpdated(() => { void load(); });
    }).then((unsubscribe) => {
      if (!unsubscribe) return;
      if (disposed) unsubscribe();
      else off = unsubscribe;
    }).catch(() => {
      if (!disposed) updatesUnavailable = true;
    });

    const resume = () => {
      if (disposed || document.visibilityState === "hidden") return;
      now = Date.now();
      clockRefresh += 1;
      void load();
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      disposed = true;
      mounted = false;
      generation += 1;
      off?.();
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  });

  const expiry = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" });
  const expiresAt = $derived(capture?.guestExpiresAt ? Date.parse(capture.guestExpiresAt) : null);
  const validExpiry = $derived(!capture?.guestExpiresAt || (expiresAt !== null && Number.isFinite(expiresAt)));
  const synced = $derived(capture?.syncState === "synced");
  const expired = $derived(expiresAt !== null && Number.isFinite(expiresAt) && now >= expiresAt);
  const showQr = $derived(synced && !capture?.isDemo && !!capture?.guestUrl && validExpiry && !expired && !error);

  $effect(() => {
    const deadline = expiresAt;
    clockRefresh;
    if (!mounted || deadline === null || !Number.isFinite(deadline)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      if (disposed) return;
      const timestamp = Date.now();
      now = timestamp;
      const remaining = deadline - timestamp;
      if (remaining > 0) timer = setTimeout(tick, Math.min(remaining, 2_147_483_647));
    };
    tick();
    return () => { if (timer !== undefined) clearTimeout(timer); };
  });

  // Background reads do not announce loading on every unchanged sync event.
  const invitationStatus = $derived(
    !loaded ? "Loading guest invitation."
      : error ? capture
        ? "Invitation refresh failed. Saved plate details may be out of date. The QR is hidden; retry to refresh."
        : "Could not load the guest invitation. Retry to try again."
      : !capture ? "Plate not found on this device."
      : capture.isDemo ? "Demo plate. It stays on this phone and has no guest QR."
      : expired ? "Guest invitation expired. Its QR is no longer available."
      : showQr ? "Synced. Guest QR ready to share."
      : synced ? "Plate synced. Its guest link is not available on this phone."
      : "Saved on this device. Guest QR not ready; waiting for sync.",
  );
  const status = $derived(invitationStatus + (loaded && capture && profileUnavailable ? " Restaurant details are unavailable." : "")
    + (loaded && updatesUnavailable ? " Automatic updates are unavailable; refresh manually." : ""));
  const where = $derived(
    [
      capture?.isDemo ? "Demo" : profile && capture?.locationId === profile.locationId ? profile.locationName : null,
      capture?.tableLabel ? `Table ${capture.tableLabel}` : null,
    ].filter((p): p is string => !!p),
  );
</script>

<TopBar center label="Guest invitation" back={fromCapture ? undefined : "/history"} />

<main class="page invite">
  <p class="visually-hidden" role="status" aria-live="polite" aria-atomic="true">{status}</p>
  {#if fromCapture}
    <p class="kicker center">03 / 03 <span class="sep">·</span> Share</p>
  {/if}

  {#if !loaded}
    <p class="helper center">Loading…</p>
  {:else if error && !capture}
    <h1 class="display center">Couldn't load this invitation.</h1>
    <p class="error center">{error}</p>
    <button class="btn primary block tall" disabled={refreshing} onclick={() => { void load(); }}>{refreshing ? "Retrying…" : "Retry"}</button>
    <a class="btn outline block" href="/history">Back to history</a>
  {:else if !capture}
    <h1 class="display center">Plate not found.</h1>
    <p class="muted center">{clientId ? "It isn't on this device." : "No plate was selected."}</p>
    {#if clientId}
      <button class="btn outline block" disabled={refreshing} onclick={() => { void load(); }}>{refreshing ? "Checking…" : "Retry"}</button>
    {/if}
    <a class="btn primary block tall" href="/history">Back to history</a>
  {:else}
    <h1 class="display center">{error ? "Couldn't refresh." : showQr ? "Ready to share." : expired ? "Invitation expired." : synced ? "Synced." : "Saved on this device."}</h1>

    {#if error}
      <p class="error center">Couldn't refresh this invitation. Saved plate details may be out of date; its QR is hidden. {error}</p>
      <button class="btn outline block" disabled={refreshing} onclick={() => { void load(); }}>{refreshing ? "Retrying…" : "Retry"}</button>
    {/if}

    <div class="state-line">
      {#if error}
        <p class="state plain">Saved details · refresh failed</p>
      {:else if showQr}
        <p class="state synced">
          <span class="badge" aria-hidden="true"><Icon name="check" size={22} stroke={2.2} /></span> Synced · QR ready
        </p>
      {:else if expired}
        <p class="state plain">Guest link expired</p>
      {:else if synced && !capture.isDemo}
        <p class="state plain">Synced with your restaurant</p>
      {:else}
        <Chip state={capture.syncState} demo={capture.isDemo} />
      {/if}
    </div>

    <div class="card dish">
      <span class="pic"><Thumb sha256={capture.sha256} alt="" /></span>
      <span>
        <span class="dish-name">{capture.dishName ?? "Unlabelled dish"}</span>
        <span class="caps where">
          {#if where.length}
            {#each where as part, i (part)}{#if i}<span class="dot">·</span>{/if}<span class="nowrap">{part}</span>{/each}
          {:else}{whenLabel(capture.capturedAt)}{/if}
        </span>
      </span>
    </div>

    {#if error}
      <p class="ask small">Retry to check whether this invitation is still available.</p>
    {:else if showQr && capture.guestUrl}
      <div class="qr"><GuestQr url={capture.guestUrl} /></div>
      {#if capture.guestExpiresAt && validExpiry}
        <p class="concept">One use · expires {expiry.format(new Date(capture.guestExpiresAt))}</p>
      {/if}
      <p class="ask">Ask your guest to scan for private feedback.</p>
    {:else if capture.isDemo}
      <div class="qr-wait">
        <Icon name="plate" size={34} stroke={1.3} />
        <p>Demo plates stay on this phone and never get a guest QR.</p>
      </div>
      <p class="ask small">Sign in to your restaurant in Settings to share plates with guests.</p>
    {:else if synced}
      <p class="ask small">
        {expired && capture.guestExpiresAt
          ? `This plate's guest link expired on ${expiry.format(new Date(capture.guestExpiresAt))}.`
          : "This plate's guest link isn't on this phone; its feedback may already be in."}
      </p>
    {:else}
      <div class="qr-wait">
        <Icon name="hourglass" size={34} stroke={1.3} />
        <p>The guest QR appears here once this plate syncs.</p>
      </div>
      <p class="ask small">
        {#if profile && !profile.signedIn}
          Sign in to your restaurant in Settings to sync.
        {:else if capture.lastSyncError}
          Last try: {capture.lastSyncError}. It will try again automatically.
        {:else}
          It syncs as soon as the restaurant's server can be reached.
        {/if}
      </p>
    {/if}

    <div class="actions">
      {#if fromCapture}
        <a class="btn primary block tall" href="/capture">Capture the next plate</a>
        <a class="btn outline block" href="/">Done</a>
      {:else}
        <a class="btn primary block tall done" href="/history">Done</a>
      {/if}
    </div>
    <p class="helper center foot">
      {error ? "Refresh needed before sharing." : showQr ? "This invitation can expire or be revoked." : "Saved on this device first."}
    </p>
  {/if}

  {#if loaded && ((capture && profileUnavailable) || updatesUnavailable)}
    <p class="helper center">
      {#if capture && profileUnavailable}Restaurant details are unavailable.{/if}
      {#if updatesUnavailable}Automatic updates are unavailable; check manually.{/if}
    </p>
    {#if !error}
      <button class="btn outline block" disabled={refreshing} onclick={() => { void load(); }}>{refreshing ? "Refreshing…" : "Refresh invitation"}</button>
    {/if}
  {/if}
</main>

<style>
  .center {
    text-align: center;
  }
  .sep {
    margin: 0 0.6em;
  }
  .invite .display {
    margin-top: 10px;
  }
  .state-line {
    display: flex;
    justify-content: center;
    margin: 16px 0;
  }
  .state {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 0;
    font-size: 18px;
    font-weight: 600;
    letter-spacing: 0.01em;
  }
  .state.synced {
    color: var(--select);
  }
  .state.plain {
    color: var(--ok);
    font-size: 16px;
  }
  .badge {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--select);
    color: var(--on-cta);
  }

  .dish {
    display: grid;
    grid-template-columns: 88px minmax(0, 1fr);
    align-items: center;
    gap: 18px;
    padding: 10px;
  }
  .dish .pic {
    height: 68px;
  }
  .dish-name {
    display: block;
    font-family: var(--serif);
    font-size: 21px;
    font-weight: 700;
    line-height: 1.15;
    color: var(--headline);
    overflow-wrap: anywhere;
  }
  .where {
    display: block;
    margin-top: 8px;
    color: var(--muted);
  }
  .nowrap {
    display: inline-block;
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .where .dot {
    margin: 0 0.8em;
  }

  .qr {
    width: min(70%, 280px);
    margin: 22px auto 0;
  }
  .concept {
    margin: 10px 0 0;
    text-align: center;
    font-size: 13px;
    letter-spacing: 0.14em;
    color: var(--muted);
  }
  .qr-wait {
    display: grid;
    justify-items: center;
    gap: 10px;
    width: min(64%, 260px);
    aspect-ratio: 1;
    margin: 22px auto 0;
    padding: 22px;
    place-content: center;
    border-radius: 18px;
    border: 1.5px dashed var(--edge);
    color: var(--wait);
    text-align: center;
  }
  .qr-wait p {
    margin: 0;
    color: var(--secondary);
    font-size: 14.5px;
  }
  .ask {
    margin: 18px 0 0;
    text-align: center;
    font-family: var(--serif);
    font-size: 19px;
    color: var(--text);
  }
  .ask.small {
    font-family: var(--sans);
    font-size: 14.5px;
    color: var(--secondary);
  }
  .actions {
    display: grid;
    gap: 10px;
    margin-top: 22px;
  }
  .done {
    font-family: var(--serif);
    font-size: 22px;
  }
  .foot {
    margin: 16px 0 0;
    letter-spacing: 0.06em;
  }
</style>
