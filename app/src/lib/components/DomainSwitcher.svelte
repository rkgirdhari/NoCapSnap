<nav class="switcher" aria-label="Product areas">
  <a class:active={active === "restaurant"} href="/restaurant" aria-current={active === "restaurant" ? "page" : undefined}>Restaurant</a>
  <a class:active={active === "guest"} href="/guest" aria-current={active === "guest" ? "page" : undefined}>Guest</a>
</nav>

<script lang="ts">
  let { active }: { active: "restaurant" | "guest" } = $props();
</script>

<style>
  .switcher {
    display: inline-flex;
    gap: 4px;
    padding: 4px;
    border: 1px solid var(--hairline);
    border-radius: 999px;
    background: var(--list);
  }
  a {
    padding: 9px 14px;
    border-radius: 999px;
    color: var(--secondary);
    font-size: 12px;
    font-weight: 650;
    letter-spacing: 0.08em;
    text-decoration: none;
    text-transform: uppercase;
  }
  a.active {
    background: var(--cta);
    color: var(--on-cta);
  }
</style>
