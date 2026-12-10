<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { goto, pushState, replaceState } from "$app/navigation";
  import { page } from "$app/state";
  import { bridge, type MenuItem, type Profile } from "$lib/bridge";
  import Icon from "$lib/components/Icon.svelte";
  import Thumb from "$lib/components/Thumb.svelte";
  import TopBar from "$lib/components/TopBar.svelte";
  import { TABLE_LABEL_MAX, searchKey, tableLabelError } from "$lib/format";
  import { cameraRoute, setCameraRoute, type CameraRoute } from "$lib/prefs";

  // Steps: prepare (01/03) → camera → review (02/03) → /invite (03/03).
  // Camera and review are shallow-routed so Android's back button walks them.
  const step = $derived(page.state.step ?? "prepare");

  // ---------- 01 / 03 Prepare ----------
  let profile = $state<Profile | null>(null);
  let menu = $state<MenuItem[]>([]);
  let lastPhoto = $state<Record<string, string>>({}); // menu item → latest capture digest
  let query = $state("");
  let category = $state("All");
  let selectedId = $state<string | null>(null);
  let tableLabel = $state("");
  let loadError = $state<string | null>(null);
  let profileError = $state<string | null>(null);
  let recentError = $state<string | null>(null);
  let menuState = $state<"loading" | "ready" | "error">("loading");
  let loadToken = 0;
  let destroyed = false;
  const prepareError = $derived([loadError, profileError, recentError].filter(Boolean).join(" "));

  const categories = $derived(["All", ...new Set(menu.map((m) => m.category))]);
  const visible = $derived.by(() => {
    const q = searchKey(query);
    return menu.filter(
      (m) => (category === "All" || m.category === category) && (!q || searchKey(m.name).includes(q)),
    );
  });
  const selected = $derived(menu.find((m) => m.id === selectedId) ?? null);
  const labelError = $derived(tableLabelError(tableLabel));
  const cleanLabel = $derived(tableLabel.trim() || null);
  const menuIsDemo = $derived(menu.length > 0 && menu.every((m) => m.source === "demo"));
  const canContinue = $derived(menuState === "ready" && (menu.length === 0 || selected !== null) && !labelError);

  onMount(() => {
    // Steps don't survive a reload or a return from another screen: start over.
    if (page.state.step) replaceState("", {});
    void loadPrepare();
  });

  async function loadPrepare() {
    const token = ++loadToken;
    const current = () => !destroyed && token === loadToken;
    menuState = "loading";
    loadError = profileError = recentError = null;
    // Menu readiness gates capture; location and recent thumbnails are optional.
    // Each read settles independently, so an optional failure cannot discard a menu.
    await Promise.all([
      (async () => {
        try {
          const items = await bridge.menu();
          if (!current()) return;
          menu = items;
          menuState = "ready";
        } catch (e) {
          if (!current()) return;
          menuState = "error";
          loadError = `The menu could not be loaded. ${message(e)}`;
        }
      })(),
      (async () => {
        try {
          const p = await bridge.profile();
          if (current()) profile = p;
        } catch (e) {
          if (current()) profileError = `Location details could not be loaded. ${message(e)}`;
        }
      })(),
      (async () => {
        try {
          const recent = await bridge.list(200);
          if (!current()) return;
          const latest: Record<string, string> = {};
          for (const c of recent) if (c.menuItemId && !latest[c.menuItemId]) latest[c.menuItemId] = c.sha256;
          lastPhoto = latest;
        } catch (e) {
          if (current()) recentError = `Recent dish photos could not be loaded. ${message(e)}`;
        }
      })(),
    ]);
  }

  function continueToCamera() {
    if (!canContinue) return;
    pushState("", { step: "camera" });
    // Still inside the tap, so the permission prompt belongs to it (Spec §3: ask at the moment of use).
    if (route === "viewfinder" && inAppCamera) startCamera();
  }

  // ---------- Camera ----------
  // Two routes, as compared in W1: the WebView viewfinder (getUserMedia) or the
  // phone's own camera app through a file input.
  let route = $state<CameraRoute>(cameraRoute());
  let live = $state(false);
  let starting = $state(false);
  let cameraError = $state<string | null>(null);
  let video = $state<HTMLVideoElement>();
  let stream: MediaStream | null = null;
  // Bumped by every start and stop, so a camera that finishes starting after
  // the user has moved on (switched route, went back) is shut straight away.
  let startToken = 0;
  const inAppCamera = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

  function onCaptureStep(expected: "camera" | "review") {
    return !destroyed && page.url.pathname === "/capture" && page.state.step === expected;
  }

  function stopStream() {
    startToken++;
    starting = false;
    stream?.getTracks().forEach((t) => t.stop());
    if (video) video.srcObject = null;
    stream = null;
    live = false;
  }

  function stopStarted(started: MediaStream) {
    started.getTracks().forEach((t) => t.stop());
    if (stream === started) {
      if (video?.srcObject === started) video.srcObject = null;
      stream = null;
      live = false;
    }
  }

  function cameraStartCurrent(token: number) {
    return token === startToken && onCaptureStep("camera") && route === "viewfinder" && !document.hidden;
  }

  function describeCameraError(e: unknown): string {
    const name = e instanceof DOMException ? e.name : "";
    if (name === "NotAllowedError")
      return "Camera permission was declined. Allow it in Android settings, or use the phone camera app.";
    if (name === "NotFoundError") return "No camera was found on this device.";
    if (name === "NotReadableError") return "The camera is busy in another app. Close it and try again.";
    return message(e);
  }

  async function startCamera() {
    if (!inAppCamera || route !== "viewfinder" || starting || live || photoBusy || !onCaptureStep("camera") || document.hidden) return;
    cameraError = null;
    const token = ++startToken;
    starting = true;
    let started: MediaStream | null = null;
    try {
      started = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 2048 }, height: { ideal: 1536 } },
        audio: false,
      });
      if (!cameraStartCurrent(token)) {
        stopStarted(started);
        return;
      }
      stream = started;
      live = true;
      await tick();
      if (!cameraStartCurrent(token) || !video) {
        stopStarted(started);
        return;
      }
      video.srcObject = started;
      await video.play();
      if (!cameraStartCurrent(token)) stopStarted(started);
    } catch (e) {
      if (started) stopStarted(started);
      if (!cameraStartCurrent(token)) return;
      stopStream();
      cameraError = describeCameraError(e);
    } finally {
      if (token === startToken) starting = false;
    }
  }

  let photoToken = 0;
  let photoBusy = $state(false);
  let pickerToken: number | null = null;

  function invalidatePhoto() {
    photoToken++;
    photoBusy = false;
    pickerToken = null;
  }

  function photoCurrent(token: number, sourceRoute: CameraRoute) {
    return token === photoToken && photoBusy && onCaptureStep("camera") && route === sourceRoute && !document.hidden;
  }

  function beginPhoto(sourceRoute: CameraRoute) {
    if (photoBusy || !onCaptureStep("camera") || route !== sourceRoute || document.hidden) return null;
    photoBusy = true;
    cameraError = null;
    return ++photoToken;
  }

  function finishPhoto(token: number) {
    if (token === photoToken) photoBusy = false;
  }

  async function takeFrame() {
    if (!live || !video?.videoWidth || !video.videoHeight) return;
    const token = beginPhoto("viewfinder");
    if (token === null) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("The camera frame could not be captured. Try again.");
      ctx.drawImage(video, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      if (!photoCurrent(token, "viewfinder")) return;
      if (!blob) throw new Error("The camera frame could not be captured. Try again.");
      stopStream();
      await usePhoto(blob, token, "viewfinder");
    } catch (e) {
      if (photoCurrent(token, "viewfinder")) cameraError = message(e);
    } finally {
      finishPhoto(token);
    }
  }

  function onPickerOpen(event: MouseEvent) {
    const token = beginPhoto("phone");
    if (token === null) event.preventDefault();
    else pickerToken = token;
  }

  function onPickerCancel() {
    if (pickerToken !== null) finishPhoto(pickerToken);
    pickerToken = null;
  }

  async function onPicked(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    const token = pickerToken;
    pickerToken = null;
    input.value = "";
    if (token === null) return;
    try {
      if (file && photoCurrent(token, "phone")) await usePhoto(file, token, "phone");
    } catch (e) {
      if (photoCurrent(token, "phone")) cameraError = message(e);
    } finally {
      finishPhoto(token);
    }
  }

  function switchRoute() {
    invalidatePhoto();
    stopStream();
    cameraError = null;
    route = route === "viewfinder" ? "phone" : "viewfinder";
    setCameraRoute(route);
  }

  // ---------- 02 / 03 Review ----------
  // The unprocessed photo stays in memory only; Rust processes it on save.
  let photo = $state<{ bytes: Uint8Array; url: string } | null>(null);
  let saving = $state(false);
  let saveError = $state<string | null>(null);
  let saveToken = 0;

  function clearPhoto() {
    if (photo) URL.revokeObjectURL(photo.url);
    photo = null;
  }

  async function usePhoto(blob: Blob, token: number, sourceRoute: CameraRoute) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!photoCurrent(token, sourceRoute)) return;
    clearPhoto();
    saveError = null;
    photo = { bytes, url: URL.createObjectURL(blob) };
    pushState("", { step: "review" });
  }

  // Set by Retake; the camera starts once the back navigation has landed on the camera step.
  let restartCamera = false;

  function retake() {
    restartCamera = route === "viewfinder" && inAppCamera;
    history.back(); // to the camera step, which clears the photo
  }

  async function save() {
    if (!photo || saving || !onCaptureStep("review")) return;
    const token = ++saveToken;
    const current = () => token === saveToken && onCaptureStep("review");
    saving = true;
    saveError = null;
    try {
      const capture = await bridge.ingest(photo.bytes, { menuItemId: selectedId, tableLabel: cleanLabel });
      // Ingestion has already saved locally. Back remains allowed, but a late
      // completion must not redirect from the screen the user chose instead.
      if (!current()) return;
      clearPhoto();
      await goto(`/invite?c=${encodeURIComponent(capture.clientId)}&from=capture`, { replaceState: true });
    } catch (e) {
      if (current()) saveError = message(e);
    } finally {
      if (!destroyed) saving = false;
    }
  }

  // ---------- Step bookkeeping ----------
  $effect(() => {
    const onCapture = page.url.pathname === "/capture";
    if (!onCapture || step !== "camera") {
      stopStream(); // also invalidates a permission request that is still pending
      invalidatePhoto();
    }
    if (!onCapture || step !== "review") {
      saveToken++;
      if (photo) clearPhoto(); // back from review = retake
    }
    if (onCapture && step === "camera" && restartCamera) {
      restartCamera = false;
      startCamera();
    }
  });

  function onVisibility() {
    if (document.hidden) {
      stopStream(); // hidden must invalidate pending starts even while live is false
      // The phone picker intentionally hands off to another app while hidden.
      if (route === "viewfinder") invalidatePhoto();
    }
  }
  $effect(() => {
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  });

  onDestroy(() => {
    destroyed = true;
    loadToken++;
    saveToken++;
    invalidatePhoto();
    stopStream();
    clearPhoto();
  });

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const context = $derived(
    [profile?.locationName, cleanLabel ? `Table ${cleanLabel}` : null].filter((p): p is string => !!p),
  );
</script>

{#if step === "prepare"}
  <TopBar back="/" />
  <main class="page prepare">
    <p class="kicker">01 / 03 <span class="sep">·</span> Prepare</p>
    <h1 class="display">Which dish?</h1>
    {#if profile?.locationName}
      <p class="sub">{profile.locationName} · {menuIsDemo ? "Demo menu" : "Menu"}</p>
    {/if}

    <label class="search">
      <Icon name="search" size={24} stroke={1.5} />
      <span class="visually-hidden">Search the menu</span>
      <input type="search" placeholder="Search the menu" bind:value={query} autocomplete="off" />
    </label>

    {#if categories.length > 2}
      <div class="chips" role="group" aria-label="Course">
        {#each categories as c (c)}
          <button class="chip" aria-pressed={category === c} onclick={() => (category = c)}>{c}</button>
        {/each}
      </div>
    {/if}

    {#if prepareError}
      <p class="error" role="alert">{prepareError}</p>
      <button class="btn outline" onclick={loadPrepare} disabled={menuState === "loading"}>Retry loading</button>
    {/if}

    <fieldset class="dishes" aria-busy={menuState === "loading"}>
      <legend class="visually-hidden">Dish</legend>
      {#if menuState === "loading"}
        <p class="helper" role="status">Loading the menu…</p>
      {/if}
      {#each visible as item (item.id)}
        <label class="dish" class:on={selectedId === item.id}>
          <input class="visually-hidden" type="radio" name="dish" value={item.id} bind:group={selectedId} />
          <span class="pic"><Thumb sha256={lastPhoto[item.id]} alt="" /></span>
          <span class="dish-name">{item.name}</span>
          <span class="radio" aria-hidden="true">
            {#if selectedId === item.id}<Icon name="check" size={20} stroke={2.4} />{/if}
          </span>
        </label>
      {:else}
        {#if menuState === "ready" && menu.length}
          <p class="helper">No dish matches “{query.trim()}”.</p>
        {:else if menuState === "ready"}
          <p class="helper">No menu on this device yet. You can still capture the plate.</p>
        {/if}
      {/each}
    </fieldset>

    <label class="field">
      <span class="field-label">Table label (optional)</span>
      <input
        type="text"
        placeholder="e.g. 12B"
        maxlength={TABLE_LABEL_MAX}
        autocomplete="off"
        autocapitalize="characters"
        bind:value={tableLabel}
        aria-invalid={labelError ? "true" : undefined}
        aria-describedby="table-help"
      />
      <span id="table-help" class="helper" class:bad={labelError}>
        {labelError ?? "For staff reference only · stays on this device"}
      </span>
    </label>

    <div class="dock">
      <button class="btn primary block tall" onclick={continueToCamera} disabled={!canContinue}>
        <Icon name="camera" size={28} stroke={1.7} /> Continue to camera
      </button>
    </div>
  </main>
{:else if step === "camera"}
  <TopBar back={() => history.back()} />
  <main class="page camera">
    <p class="kicker">{selected?.name ?? "New capture"}{#if cleanLabel}&ensp;·&ensp;Table {cleanLabel}{/if}</p>

    <div class="frame">
      {#if live}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video bind:this={video} playsinline muted></video>
        <button class="shutter" onclick={takeFrame} disabled={starting || photoBusy} aria-label="Take photo"><span></span></button>
      {:else}
        <div class="empty">
          <svg class="guide" viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="42" /><circle cx="50" cy="50" r="30" />
          </svg>
          {#if route === "viewfinder"}
            <p>CapSnap uses the camera only while you frame the plate.</p>
            <button class="btn primary" onclick={startCamera} disabled={!inAppCamera || starting || photoBusy}>
              <Icon name="camera" /> {starting ? "Starting camera…" : photoBusy ? "Preparing photo…" : "Start camera"}
            </button>
            {#if !inAppCamera}
              <p class="helper">No in-app camera here. Use the phone camera app instead.</p>
            {/if}
          {:else}
            <p>Opens your phone's camera app, then brings the photo back here.</p>
            <label class="btn primary picker" aria-disabled={photoBusy}>
              <Icon name="camera" /> {photoBusy ? "Preparing photo…" : "Open camera app"}
              <input class="visually-hidden" type="file" accept="image/*" capture="environment" onclick={onPickerOpen} oncancel={onPickerCancel} onchange={onPicked} />
            </label>
          {/if}
        </div>
      {/if}
    </div>

    {#if cameraError}
      <p class="error" role="alert">{cameraError}</p>
    {/if}

    <button class="switch" onclick={switchRoute}>
      {route === "viewfinder" ? "Use the phone camera app instead" : "Use the in-app viewfinder instead"}
    </button>
  </main>
{:else if step === "review"}
  <TopBar back={() => history.back()} />
  <main class="page review">
    <p class="kicker center">02 / 03 <span class="sep">·</span> Review</p>
    <h1 class="display center">The plate, as served.</h1>

    <div class="shot">
      {#if photo}
        <!-- Shown whole (not cropped) so nothing at the edges escapes the check. -->
        <img src={photo.url} alt="The plate you just photographed" />
      {/if}
    </div>

    <div class="card what">
      <p class="what-dish">{selected?.name ?? "Unlabelled dish"}</p>
      {#if context.length}
        <p class="caps what-where">
          {#each context as part, i (part)}{#if i}<span class="dot">·</span>{/if}<span class="nowrap">{part}</span>{/each}
        </p>
      {/if}
    </div>

    <p class="hint"><Icon name="info" size={22} stroke={1.4} /> Check the dish. Keep diners and receipts out of frame.</p>

    {#if saveError}
      <p class="error" role="alert">{saveError}</p>
    {/if}

    <div class="pair">
      <button class="btn outline tall" onclick={retake} disabled={saving}>
        <Icon name="sync" size={22} stroke={1.6} /> Retake
      </button>
      <button class="btn primary tall" onclick={save} disabled={saving || !photo}>
        <Icon name="save" size={22} stroke={1.7} />
        {saving ? "Saving…" : "Save this capture"}
      </button>
    </div>
    <p class="helper center">Saved on this device first.</p>
  </main>
{/if}

<style>
  .sep {
    margin: 0 0.6em;
  }
  .center {
    text-align: center;
  }

  /* ---- Prepare ---- */
  .prepare .display {
    margin-top: 6px;
  }
  .sub {
    margin: 6px 0 0;
    font-size: 15.5px;
    letter-spacing: 0.04em;
    color: var(--muted);
  }

  .search {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 20px;
    padding: 0 14px;
    min-height: var(--tap);
    border-radius: var(--radius);
    background: var(--input);
    border: 1px solid var(--edge);
    color: var(--on-input);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    outline: none;
    font-size: 16px;
    letter-spacing: 0.03em;
    color: var(--text);
  }
  .search:focus-within {
    outline: 2px solid var(--select);
    outline-offset: 2px;
  }
  input::placeholder {
    color: var(--on-input);
  }

  .chips {
    display: flex;
    gap: 8px;
    margin-top: 14px;
    overflow-x: auto;
  }
  .chip {
    flex: none;
    min-height: 44px;
    padding: 0 20px;
    border-radius: 999px;
    border: 1.5px solid transparent;
    background: var(--card);
    color: var(--text);
    font-size: 15px;
    letter-spacing: 0.02em;
    cursor: pointer;
  }
  .chip[aria-pressed="true"] {
    border-color: var(--select);
    background: var(--wait-bg);
  }

  .dishes {
    display: grid;
    gap: 10px;
    margin: 14px 0 0;
    padding: 0;
    border: 0;
  }
  .dish {
    display: grid;
    grid-template-columns: 76px 1fr 32px;
    align-items: center;
    gap: 14px;
    padding: 7px 14px 7px 7px;
    border-radius: var(--radius);
    background: var(--card);
    border: 1.5px solid var(--hairline);
    cursor: pointer;
  }
  .dish.on {
    border-color: var(--select);
  }
  .dish:focus-within {
    outline: 2px solid var(--select);
    outline-offset: 2px;
  }
  .dish .pic {
    height: 58px;
  }
  .dish-name {
    font-family: var(--serif);
    font-size: 16.5px;
    font-weight: 700;
    line-height: 1.2;
    color: var(--headline);
  }
  .radio {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    border: 1.5px solid var(--muted);
    color: var(--on-cta);
  }
  .on .radio {
    border-color: var(--select);
    background: var(--select);
  }

  .field {
    display: grid;
    gap: 8px;
    margin-top: 22px;
  }
  .field-label {
    font-size: 16px;
    letter-spacing: 0.02em;
  }
  .field input {
    min-height: var(--tap);
    padding: 0 16px;
    border-radius: var(--radius);
    background: var(--input);
    border: 1px solid var(--edge);
    font-size: 17px;
    letter-spacing: 0.06em;
  }
  .field .bad {
    color: var(--danger);
  }

  /* The next step stays reachable above the tab bar however long the menu is. */
  .dock {
    position: sticky;
    bottom: calc(var(--tabbar) + var(--safe-bottom) + 10px);
    margin-top: 18px;
    padding-top: 12px;
    background: linear-gradient(transparent, var(--bg) 40%);
  }

  /* ---- Camera ---- */
  .frame {
    position: relative;
    margin-top: 14px;
    aspect-ratio: 3 / 4;
    max-height: calc(100dvh - 230px);
    width: 100%;
    overflow: hidden;
    border-radius: var(--radius-lg);
    background: radial-gradient(circle at 50% 40%, #2c1c29, #140a19 75%);
    border: 1px solid var(--hairline);
  }
  .frame video {
    width: 100%;
    height: 100%;
    object-fit: contain; /* show every source pixel that takeFrame will save */
    display: block;
  }
  .empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    padding: 28px;
    text-align: center;
    color: var(--secondary);
  }
  .empty p {
    margin: 0;
    max-width: 28ch;
  }
  .guide {
    width: 110px;
    fill: none;
    stroke: var(--select);
    stroke-width: 1.4;
  }
  .guide circle + circle {
    stroke: var(--muted);
    stroke-width: 1;
  }
  .picker:focus-within {
    outline: 2px solid var(--select);
    outline-offset: 3px;
  }
  .shutter {
    position: absolute;
    left: 50%;
    bottom: 22px;
    translate: -50% 0;
    display: grid;
    place-items: center;
    width: 84px;
    height: 84px;
    padding: 0;
    border-radius: 50%;
    border: 4px solid var(--headline);
    background: rgba(0, 0, 0, 0.18);
    cursor: pointer;
  }
  .shutter span {
    width: 64px;
    height: 64px;
    border-radius: 50%;
    background: var(--cta);
    transition: scale 90ms ease;
  }
  .shutter:active span {
    scale: 0.9;
  }
  .switch {
    display: block;
    margin: 16px auto 0;
    min-height: 44px;
    padding: 0 12px;
    border: 0;
    background: none;
    color: var(--text);
    font-size: 15px;
    text-decoration: underline;
    text-underline-offset: 4px;
    cursor: pointer;
  }

  /* ---- Review ---- */
  .review .display {
    margin-top: 10px;
    font-size: clamp(30px, 9.2vw, 40px);
  }
  .shot {
    display: grid;
    place-items: center;
    margin-top: 18px;
    min-height: 200px;
    border-radius: var(--radius-lg);
    overflow: hidden;
    background: #0f0714;
    border: 1px solid var(--hairline);
  }
  .shot img {
    width: 100%;
    max-height: 40dvh;
    object-fit: contain;
  }
  .what {
    margin-top: 14px;
    padding: 16px 18px;
  }
  .what p {
    margin: 0;
  }
  .what-dish {
    font-family: var(--serif);
    font-size: 23px;
    font-weight: 700;
    line-height: 1.15;
    color: var(--headline);
    overflow-wrap: anywhere;
  }
  .what-where {
    margin-top: 8px !important;
    color: var(--muted);
  }
  .nowrap {
    display: inline-block;
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .what-where .dot {
    margin: 0 0.8em;
  }
  .hint {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 14px 4px;
    font-size: 13.5px;
    letter-spacing: 0.02em;
    color: var(--text);
  }
  .hint :global(svg) {
    flex: none;
    color: var(--muted);
  }
  .pair {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 10px;
  }
  .pair .btn {
    padding: 0 16px;
    gap: 8px;
    font-size: 15.5px;
    white-space: nowrap;
  }
  .review .helper {
    margin: 14px 0 0;
  }
  @media (max-width: 380px) {
    .pair {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
