<script lang="ts">
  import "../app.css";
  import { page } from "$app/state";
  import { bridge } from "$lib/bridge";
  import Icon, { type IconName } from "$lib/components/Icon.svelte";
  import TopBar from "$lib/components/TopBar.svelte";

  let { children } = $props();

  // Lets app.css reserve room for Android's status and gesture bars (device only).
  if (typeof document !== "undefined") document.documentElement.dataset.shell = bridge.mode;

  const tabs: { href: string; label: string; icon: IconName }[] = [
    { href: "/", label: "Home", icon: "home" },
    { href: "/history", label: "History", icon: "history" },
    { href: "/insights", label: "Insights", icon: "insights" },
    { href: "/settings", label: "Settings", icon: "settings" },
  ];

  // Capture belongs to Home. The camera, review and invitation screens take
  // the whole screen, as in the mockups.
  const section = $derived.by(() => {
    const path = page.url.pathname;
    if (path === "/" || path.startsWith("/capture")) return "/";
    return tabs.find((t) => t.href !== "/" && path.startsWith(t.href))?.href ?? null;
  });
  const publicPath = $derived(page.url.pathname.replace(/\/+$/, "") || "/");
  const publicArea = $derived(publicPath === "/restaurant" || publicPath === "/guest");
  const showTabs = $derived(
    bridge.mode !== "none" && section !== null && !(page.url.pathname.startsWith("/capture") && page.state.step),
  );
</script>

<svelte:head>
  {#if bridge.mode === "none" && publicPath === "/"}
    <title>No Cap Snap · Restaurant & Guest</title>
    <meta name="description" content="Choose the restaurant entrypoint or open private guest feedback with No Cap Snap." />
  {/if}
</svelte:head>

<div class="shell" class:with-tabs={showTabs}>
  {#if bridge.mode === "preview"}
    <aside class="ribbon" aria-label="Browser preview">Browser preview · nothing is saved</aside>
  {/if}

  {#if bridge.mode === "none" && publicPath === "/"}
    <TopBar />
    <main class="page public-home">
      <p class="kicker">Private by design</p>
      <h1 class="display">The plate.<br />Your perspective.</h1>
      <p class="muted">Choose your side of the table. Staff capture and service tools live in the CapSnap Android app; guests can share feedback in their browser.</p>
      <nav class="product-areas" aria-label="Product areas">
        <a class="card product-area" href="/restaurant">
          <Icon name="plate" size={28} />
          <h2 class="title">Restaurant</h2>
          <p>Learn about the native staff workspace for capture, offline history, and insights.</p>
          <span>Restaurant entrypoint <Icon name="chevron-right" size={18} /></span>
        </a>
        <a class="card product-area" href="/guest">
          <Icon name="qr" size={28} />
          <h2 class="title">Guest</h2>
          <p>Open your private feedback invitation. No app or account required.</p>
          <span>Guest entrypoint <Icon name="chevron-right" size={18} /></span>
        </a>
      </nav>
    </main>
  {:else if bridge.mode === "none" && !publicArea}
    <main class="page none">
      <p class="kicker">NO CAP SNAP</p>
      <h1 class="display">Open CapSnap on the phone.</h1>
      <p class="muted">This page is the staff app's shell. It only works inside the CapSnap Android app.</p>
      <a class="btn primary" href="/restaurant">Restaurant entrypoint</a>
      <a class="btn outline" href="/guest">Guest entrypoint</a>
    </main>
  {:else}
    {@render children()}
  {/if}

  {#if showTabs}
    <nav class="tabbar" aria-label="Sections">
      {#each tabs as tab (tab.href)}
        {@const active = section === tab.href}
        <a class="tab" class:active href={tab.href} aria-current={active ? "page" : undefined}>
          <Icon name={tab.icon} size={24} stroke={1.5} filled={active && tab.icon === "home"} />
          <span>{tab.label}</span>
        </a>
      {/each}
    </nav>
  {/if}
</div>

<style>
  .shell {
    min-height: 100dvh;
  }
  .shell.with-tabs {
    padding-bottom: calc(var(--tabbar) + var(--safe-bottom));
  }
  /* Full-screen steps (camera, review, invitation) still end above Android's navigation bar. */
  .shell:not(.with-tabs) {
    padding-bottom: var(--safe-bottom);
  }

  .ribbon {
    margin: 0;
    padding: calc(4px + var(--safe-top)) 12px 4px;
    background: var(--wait-bg);
    color: var(--wait);
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-align: center;
    text-transform: uppercase;
  }

  .none {
    padding-top: 20vh;
  }
  .none > * + * {
    margin-top: 16px;
  }

  .public-home {
    padding-top: 34px;
    padding-bottom: 48px;
  }
  .public-home > * + * {
    margin-top: 20px;
  }
  .product-areas {
    display: grid;
    gap: 12px;
  }
  .product-area {
    display: grid;
    gap: 12px;
    padding: 24px;
    text-decoration: none;
  }
  .product-area > :global(svg),
  .product-area span {
    color: var(--cta);
  }
  .product-area p {
    margin: 0;
    color: var(--secondary);
    font-size: 14px;
  }
  .product-area span {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    font-weight: 650;
  }

  .tabbar {
    position: fixed;
    inset: auto 0 0 0;
    z-index: 10;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    height: calc(var(--tabbar) + var(--safe-bottom));
    padding-bottom: var(--safe-bottom);
    background: color-mix(in srgb, var(--bg-bar) 94%, transparent);
    backdrop-filter: blur(12px);
  }

  .tab {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    color: var(--tab-idle);
    font-size: 12.5px;
    font-weight: 500;
    letter-spacing: 0.02em;
    text-decoration: none;
  }

  .tab.active {
    color: var(--tab-active);
    font-weight: 650;
  }

  .tab.active::after {
    content: "";
    position: absolute;
    bottom: 6px;
    width: 36px;
    height: 3px;
    border-radius: 2px;
    background: var(--tab-active);
  }
</style>
