<script lang="ts">
  import { onDestroy } from "svelte";
  import { bridge } from "$lib/bridge";
  import { connectivity } from "$lib/connectivity.svelte";
  import Icon from "./Icon.svelte";

  // Network reachability, plus a sync-now button that says what happened.
  let syncing = $state(false);
  let note = $state<string | null>(null);
  let clear: ReturnType<typeof setTimeout> | undefined;

  onDestroy(() => clearTimeout(clear));

  function show(text: string) {
    note = text;
    clearTimeout(clear);
    clear = setTimeout(() => (note = null), 8000);
  }

  async function syncNow() {
    if (syncing) return;
    syncing = true;
    try {
      const r = await bridge.syncNow();
      if (!r.synced && !r.refused && !r.remaining && !r.stopped) {
        show("Nothing to sync");
      } else {
        const counts = `${r.synced} synced · ${r.refused} refused · ${r.remaining} remaining`;
        show(`${counts}${r.stopped ? `. Stopped: ${r.stopped}` : ""}${r.stopped || r.refused ? ". Check connection and sign-in in Settings before retrying." : r.remaining ? ". Retry sync for the remaining plates." : ""}`);
      }
    } catch (e) {
      const signedIn = await bridge.profile().then((p) => p.signedIn, () => false);
      show(signedIn ? (e instanceof Error ? e.message : String(e)) : "Sign in to sync (Settings)");
    } finally {
      syncing = false;
    }
  }
</script>

<span class="net" class:offline={!connectivity.online}>
  {#if connectivity.online}
    <button class="sync" class:spinning={syncing} onclick={syncNow} disabled={syncing} aria-label="Sync now">
      <Icon name="sync" size={21} />
    </button>
  {:else}
    <Icon name="cloud-off" size={21} />
  {/if}
  <span class="dot" aria-hidden="true"></span>
  <span role="status" aria-atomic="true">{note ?? (connectivity.online ? "Online" : "Offline")}</span>
</span>

<style>
  .net {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    max-width: 100%;
    overflow-wrap: anywhere;
    font-size: 13.5px;
    font-weight: 500;
    color: var(--text);
  }
  .net :global(svg) {
    margin-right: 8px;
    color: var(--text);
  }
  .sync {
    display: inline-flex;
    flex: none;
    margin: -10px 0 -10px -10px;
    padding: 10px 2px 10px 10px;
    border: 0;
    background: none;
    color: inherit;
    cursor: pointer;
  }
  .sync:disabled {
    cursor: default;
  }
  .spinning :global(svg) {
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinning :global(svg) {
      animation: none;
      opacity: 0.5;
    }
  }
  .dot {
    width: 8px;
    height: 8px;
    flex: none;
    border-radius: 50%;
    background: var(--ok-dot);
  }
  .offline {
    color: var(--wait-hi);
  }
  .offline :global(svg) {
    color: var(--wait-hi);
  }
  .offline .dot {
    background: var(--wait-hi);
  }
</style>
