<script lang="ts">
  import Icon from "./Icon.svelte";
  import NetStatus from "./NetStatus.svelte";

  let {
    back,
    label,
    status = false,
    center = false,
  }: {
    /** Where the back arrow goes; a function for in-page steps. */
    back?: string | (() => void);
    /** Appended to the wordmark: "NO CAP SNAP · GUEST INVITATION". */
    label?: string;
    status?: boolean;
    center?: boolean;
  } = $props();
</script>

<header class="bar" class:center>
  <div class="left">
    {#if typeof back === "string"}
      <a class="back" href={back} aria-label="Back"><Icon name="arrow-left" size={26} stroke={1.5} /></a>
    {:else if back}
      <button class="back" onclick={back} aria-label="Back"><Icon name="arrow-left" size={26} stroke={1.5} /></button>
    {/if}
    <span class="wordmark">NO CAP SNAP{#if label}<span class="label"><span class="separator" aria-hidden="true">&ensp;·&ensp;</span>{label}</span>{/if}</span>
  </div>
  {#if status}
    <NetStatus />
  {/if}
</header>

<style>
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    max-width: var(--maxw);
    margin: 0 auto;
    padding: calc(14px + var(--safe-top)) var(--gutter) 10px;
    min-height: 64px;
  }
  .center {
    justify-content: center;
  }
  .left {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
    max-width: 100%;
    flex: 0 1 auto;
  }
  .back {
    display: inline-grid;
    place-items: center;
    flex: 0 0 44px;
    min-width: 44px;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--text);
    cursor: pointer;
  }
  .wordmark {
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0.3em;
    min-width: 0;
    white-space: normal;
    overflow-wrap: anywhere;
    line-height: 1.6;
    color: var(--text);
  }
  .label {
    text-transform: uppercase;
  }
  .center .wordmark {
    font-size: 12px;
    letter-spacing: 0.24em;
  }
  @media (max-width: 420px) {
    .label {
      display: block;
    }
    .separator {
      display: none;
    }
  }
</style>
