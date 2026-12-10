<script lang="ts">
  import DomainSwitcher from "$lib/components/DomainSwitcher.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import TopBar from "$lib/components/TopBar.svelte";
</script>

<svelte:head>
  <title>Guest · No Cap Snap</title>
  <meta name="description" content="Private guest feedback for the exact plate you were served." />
</svelte:head>

<TopBar label="Guest" center />

<main class="page domain-page">
  <DomainSwitcher active="guest" />
  <p class="kicker">Guest · private invitation</p>
  <h1 class="display">Your perspective<br /><em>helps the kitchen.</em></h1>
  <p class="lede">No app. No account. Just a private way to tell the restaurant what you thought of this exact plate.</p>

  <section class="guest-card card" aria-labelledby="guest-title">
    <div class="guest-mark" aria-hidden="true"><Icon name="qr" size={30} stroke={1.4} /></div>
    <div>
      <span class="eyebrow">One-time guest link</span>
      <h2 id="guest-title">Scan the QR code at your table.</h2>
      <p>Your invitation opens a neutral 1–5 rating and an optional note. Every answer goes privately to the restaurant, whatever you choose.</p>
      <p class="invitation-note">You need the restaurant's QR code or invitation link to rate a plate. Opening the portal without one does not create an invitation.</p>
      <a class="btn primary" href="/g/" data-sveltekit-reload>Open guest portal <Icon name="chevron-right" size={18} /></a>
    </div>
  </section>

  <section class="guest-steps" aria-label="Guest journey">
    <div><strong>01</strong><span>Scan</span><p>Open the invitation from your table QR.</p></div>
    <div><strong>02</strong><span>Share</span><p>Rate the plate and leave a private note.</p></div>
    <div><strong>03</strong><span>Done</span><p>Your feedback goes straight to the kitchen.</p></div>
  </section>

  <p class="privacy-note"><span>Private by design.</span> No name, email, phone number, tracker, or public review request.</p>
</main>

<style>
  .domain-page { padding-bottom: 48px; }
  .domain-page > :global(.switcher) { margin-bottom: 34px; }
  .kicker { margin: 0 0 12px; }
  h1 { margin: 0; }
  h1 em { color: var(--cta); font-style: normal; }
  .lede { max-width: 450px; margin: 18px 0 28px; color: var(--secondary); font-size: 16px; }
  .guest-card { display: grid; grid-template-columns: auto 1fr; gap: 18px; padding: 24px; }
  .guest-mark { display: grid; place-items: center; width: 58px; height: 58px; border-radius: 16px; background: var(--stat); color: var(--cta); }
  .eyebrow { color: var(--wait-hi); font-size: 11px; font-weight: 650; letter-spacing: .16em; text-transform: uppercase; }
  h2 { margin: 10px 0; font-family: var(--serif); font-size: 28px; line-height: 1.05; letter-spacing: -.03em; color: var(--headline); }
  .guest-card p { margin: 0; color: var(--secondary); font-size: 14px; line-height: 1.5; }
  .guest-card .invitation-note { margin-top: 12px; font-size: 12px; }
  .guest-card .btn { margin-top: 22px; min-height: 48px; padding-inline: 16px; font-size: 14px; }
  .guest-steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 12px; }
  .guest-steps > div { display: grid; gap: 6px; padding: 16px; background: var(--list); border: 1px solid var(--hairline); border-radius: var(--radius-lg); }
  .guest-steps strong { color: var(--cta); font: 12px var(--mono); }
  .guest-steps span { font-family: var(--serif); font-size: 20px; color: var(--headline); }
  .guest-steps p { margin: 0; color: var(--secondary); font-size: 12px; line-height: 1.35; }
  .privacy-note { margin: 24px 0 0; color: var(--helper); font-size: 12px; text-align: center; }
  .privacy-note span { color: var(--headline); }
  @media (max-width: 520px) {
    .guest-card { grid-template-columns: 1fr; }
    .guest-mark { width: 52px; height: 52px; }
    .guest-steps { grid-template-columns: 1fr; }
  }
</style>
