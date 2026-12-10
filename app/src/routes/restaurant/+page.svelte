<script lang="ts">
  import { bridge } from "$lib/bridge";
  import DomainSwitcher from "$lib/components/DomainSwitcher.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import TopBar from "$lib/components/TopBar.svelte";
</script>

<svelte:head>
  <title>Restaurant · No Cap Snap</title>
  <meta name="description" content="The No Cap Snap restaurant web entrypoint. Capture, offline history, and device-local capture insights are staff features in the native Android app." />
</svelte:head>

<TopBar label="Restaurant" />

<main class="page domain-page">
  <DomainSwitcher active="restaurant" />
  <p class="kicker">Restaurant · web entrypoint</p>
  <h1 class="display">Keep the room<br /><em>moving.</em></h1>
  <p class="lede">Your team captures plates in the CapSnap Android app. Your guests share private feedback in their browser.</p>

  <section class="hero card" aria-labelledby="restaurant-title">
    <div class="hero-copy">
      <span class="eyebrow">Native staff app</span>
      <h2 id="restaurant-title">From the pass to the table, on your staff device.</h2>
      <p>Capture, offline history, device-local capture insights, and QR-ready guest invitations run in the native Android app. This web entrypoint does not access your device store or camera.</p>
      <div class="actions">
        {#if bridge.mode === "device"}
          <a class="btn primary" href="/">Open staff workspace <Icon name="chevron-right" size={18} /></a>
          <a class="btn outline" href="/capture"><Icon name="camera" size={18} /> Capture a dish</a>
        {:else}
          <p class="device-note">Staff: open the installed CapSnap app on your Android device.</p>
          <a class="btn primary" href="/guest">Guest entrypoint <Icon name="chevron-right" size={18} /></a>
        {/if}
      </div>
    </div>
    <div class="signal" aria-hidden="true">
      <span class="signal-ring ring-one"></span>
      <span class="signal-ring ring-two"></span>
      <span class="signal-core"><Icon name="plate" size={42} stroke={1.2} /></span>
    </div>
  </section>

  <section class="tiles" aria-label="Native Android staff capabilities">
    {#if bridge.mode === "device"}
      <a class="tile" href="/capture"><Icon name="camera" size={22} /><strong>Capture</strong><span>Document the plate as served.</span></a>
      <a class="tile" href="/history"><Icon name="history" size={22} /><strong>History</strong><span>See what is waiting to sync.</span></a>
      <a class="tile" href="/insights"><Icon name="insights" size={22} /><strong>Insights</strong><span>See this device’s capture counts and most-captured dishes.</span></a>
    {:else}
      <div class="tile"><Icon name="camera" size={22} /><strong>Capture</strong><span>Photograph and save plates in the Android app.</span></div>
      <div class="tile"><Icon name="history" size={22} /><strong>History</strong><span>Review your device's offline captures in the Android app.</span></div>
      <div class="tile"><Icon name="insights" size={22} /><strong>Insights</strong><span>See device-local capture counts and most-captured dishes in the Android app.</span></div>
    {/if}
  </section>

  <p class="privacy-note"><span>Private by design.</span> Guest feedback stays with the restaurant and is never redirected to public reviews.</p>
</main>

<style>
  .domain-page { padding-bottom: 48px; }
  .domain-page > :global(.switcher) { margin-bottom: 34px; }
  .kicker { margin: 0 0 12px; }
  h1 { margin: 0; }
  h1 em { color: var(--cta); font-style: normal; }
  .lede { max-width: 430px; margin: 18px 0 28px; color: var(--secondary); font-size: 16px; }
  .hero { display: grid; grid-template-columns: 1fr 170px; align-items: center; gap: 22px; padding: 24px; }
  .eyebrow { color: var(--wait-hi); font-size: 11px; font-weight: 650; letter-spacing: .16em; text-transform: uppercase; }
  h2 { margin: 10px 0; font-family: var(--serif); font-size: 28px; line-height: 1.05; letter-spacing: -.03em; color: var(--headline); }
  .hero p { margin: 0; color: var(--secondary); font-size: 14px; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 22px; }
  .actions .btn { min-height: 48px; padding-inline: 16px; font-size: 14px; }
  .signal { display: grid; place-items: center; position: relative; width: 150px; height: 150px; margin-inline: auto; border-radius: 50%; background: radial-gradient(circle, rgba(253,207,16,.2), rgba(253,207,16,.02) 62%, transparent 63%); }
  .signal-ring { position: absolute; border: 1px solid rgba(253,207,16,.42); border-radius: 50%; }
  .ring-one { inset: 16px; }
  .ring-two { inset: 34px; border-color: rgba(253,207,16,.72); }
  .signal-core { position: relative; color: var(--headline); font-family: var(--serif); font-size: 38px; }
  .tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 12px; }
  .tile { display: grid; gap: 8px; min-height: 126px; padding: 16px; background: var(--list); border: 1px solid var(--hairline); border-radius: var(--radius-lg); color: var(--text); text-decoration: none; }
  .tile :global(svg) { color: var(--cta); }
  .tile strong { font-family: var(--serif); font-size: 20px; }
  .tile span { color: var(--secondary); font-size: 12px; line-height: 1.35; }
  .privacy-note { margin: 24px 0 0; color: var(--helper); font-size: 12px; text-align: center; }
  .privacy-note span { color: var(--headline); }
  @media (max-width: 520px) {
    .hero { grid-template-columns: 1fr; }
    .signal { margin-top: 4px; }
    .tiles { grid-template-columns: 1fr; }
  }
</style>
