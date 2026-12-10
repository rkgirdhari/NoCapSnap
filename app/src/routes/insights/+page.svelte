<script lang="ts">
  import { onMount } from "svelte";
  import { bridge } from "$lib/bridge";
  import Icon from "$lib/components/Icon.svelte";
  import TopBar from "$lib/components/TopBar.svelte";

  // Full-store aggregates, not a sample of the most recent captures.
  type ActivitySummary = Awaited<ReturnType<typeof bridge.activity>>;
  let summary = $state<ActivitySummary | null>(null);
  let loadState = $state<"loading" | "ready" | "error">("loading");
  let error = $state<string | null>(null);
  let syncWarning = $state<string | null>(null);
  let now = $state(new Date());
  let active = false;
  let requestId = 0;

  const topDishes = $derived(summary?.mostCaptured.slice(0, 5) ?? []);
  const most = $derived(Math.max(1, ...topDishes.map((dish) => dish.count)));

  async function load() {
    if (!active) return;
    const request = ++requestId;
    now = new Date();
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    // Calendar arithmetic preserves local-day semantics across DST changes.
    dayEnd.setDate(dayEnd.getDate() + 1);
    const weekStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    loadState = "loading";
    error = null;
    try {
      const next = await bridge.activity(
        dayStart.toISOString(), dayEnd.toISOString(), weekStart.toISOString(), now.toISOString(),
      );
      if (!active || request !== requestId) return;
      summary = next;
      loadState = "ready";
    } catch (e) {
      if (!active || request !== requestId) return;
      error = e instanceof Error ? e.message : String(e);
      loadState = "error";
    }
  }

  onMount(() => {
    active = true;
    void load();
    const refresh = () => {
      if (document.visibilityState !== "hidden") void load();
    };
    // Align to clock minutes, including local midnight, instead of mount time.
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (!active) return;
        refresh();
        schedule();
      }, 60_000 - (Date.now() % 60_000));
    };
    schedule();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);

    let off: (() => void) | undefined;
    bridge.onSyncUpdated(refresh).then((unsubscribe) => {
      // A native listener may finish registering after navigation away.
      if (active) off = unsubscribe;
      else unsubscribe();
    }).catch(() => {
      if (active) syncWarning = "Live sync updates are unavailable. Use Refresh to update activity.";
    });

    return () => {
      active = false;
      requestId += 1;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      off?.();
    };
  });
</script>

<TopBar status />

<main class="page">
  <p class="kicker">Insights · this device</p>
  <h1 class="display">The week at the pass.</h1>
  <p class="helper scope">Capture activity saved on this device, not restaurant-wide totals.</p>

  <section aria-label="Device-local capture activity" aria-busy={loadState === "loading"}>
    <div class="activity-status">
      <p class="helper" role="status" aria-live="polite">
        {#if loadState === "loading"}
          Loading capture activity…
        {:else if loadState === "ready"}
          Updated {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Today uses this device’s local date.
        {/if}
      </p>
      {#if loadState !== "error"}
        <button class="btn outline refresh" onclick={load} disabled={loadState === "loading"}>Refresh</button>
      {/if}
    </div>

    {#if loadState === "error"}
      <p class="error" role="alert">Could not load capture activity. {error}</p>
      <button class="btn primary refresh" onclick={load}>Retry</button>
    {:else if loadState === "ready" && summary}
      <div class="nums">
        <div class="num card"><strong>{summary.today}</strong><span>captured today</span></div>
        <div class="num card"><strong>{summary.week}</strong><span>in the last 7 days</span></div>
      </div>

      <h2 class="title sec">Most captured</h2>
      <p class="helper ranking-scope">On this device in the last 7 days.</p>
      {#if topDishes.length}
        <ol class="bars">
          {#each topDishes as { name, count } (name)}
            <li>
              <span class="bar-name">{name}</span>
              <span class="bar-count">{count}</span>
              <span class="bar" style:width="{(count / most) * 100}%" aria-hidden="true"></span>
            </li>
          {/each}
        </ol>
      {:else if summary.week === 0}
        <p class="helper">Nothing captured on this device in the last 7 days.</p>
      {:else}
        <p class="helper">No dish rankings available.</p>
      {/if}
    {/if}
  </section>
  {#if syncWarning}
    <p class="helper" role="status">{syncWarning}</p>
  {/if}

  <div class="card soon">
    <Icon name="insights" size={28} stroke={1.4} />
    <div>
      <strong>Guest feedback</strong>
      <p class="muted">Viewing guest ratings and comments here is not yet available.</p>
    </div>
  </div>
</main>

<style>
  .display {
    margin-top: 8px;
  }
  .scope {
    margin: 12px 0;
  }
  .activity-status {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .activity-status p {
    margin: 0;
  }
  .refresh {
    min-height: 44px;
    flex-shrink: 0;
  }
  .nums {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-top: 22px;
  }
  .num {
    display: grid;
    gap: 2px;
    padding: 16px;
  }
  .num strong {
    font-family: var(--serif);
    font-size: 34px;
    line-height: 1.1;
    color: var(--headline);
  }
  .num span {
    color: var(--muted);
    font-size: 14.5px;
  }
  .sec {
    margin: 28px 0 8px;
  }
  .ranking-scope {
    margin: 0 0 12px;
  }
  .bars {
    display: grid;
    gap: 14px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .bars li {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 6px 12px;
  }
  .bar-name {
    font-size: 16px;
    overflow-wrap: anywhere;
  }
  .bar-count {
    color: var(--secondary);
    font-variant-numeric: tabular-nums;
  }
  .bar {
    grid-column: 1 / -1;
    height: 6px;
    border-radius: 3px;
    background: var(--tab-active);
  }
  .soon {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 14px;
    margin-top: 28px;
    padding: 16px 18px;
    color: var(--muted);
  }
  .soon strong {
    color: var(--text);
    font-weight: 600;
  }
  .soon p {
    margin: 4px 0 0;
  }
</style>
