// Invitation tokens stay in memory; only a non-credential session ID is retained
// in this tab for reload recovery. Matching HttpOnly cookies authenticate calls.
"use strict";
(function () {
  var token = location.hash.length > 1 ? location.hash.slice(1) : "";
  history.replaceState(null, "", location.pathname);
  var key = "capsnap-guest-session", sessionId = "", submitting = false, completed = false, opening = false;
  try {
    if (token) sessionStorage.removeItem(key);
    else sessionId = sessionStorage.getItem(key) || "";
  } catch (_) { /* Storage may be blocked. */ }
  var $ = function (id) { return document.getElementById(id); };
  var form = $("form");
  function remember(id) {
    sessionId = id;
    try { if (id) sessionStorage.setItem(key, id); else sessionStorage.removeItem(key); } catch (_) { /* Session still works without reload recovery. */ }
  }
  function show(id) {
    ["loading", "gone", "offline", "form", "thanks"].forEach(function (s) { $(s).hidden = s !== id; });
    var messages = {loading: "Opening your invitation…", gone: "This link is no longer available.", offline: "We couldn't reach the restaurant.", form: "Your invitation is ready.", thanks: "Thank you. Your feedback was sent privately."};
    $("status").textContent = messages[id];
    var heading = $(id).querySelector("h1");
    if (heading) { heading.tabIndex = -1; heading.focus(); }
    if (id === "gone" || id === "thanks") remember("");
  }
  function endpoint(suffix) { return "/api/v1/guest/sessions/" + encodeURIComponent(sessionId) + (suffix || ""); }
  function exchange() {
    if (opening || completed) return;
    if (token && !/^[A-Za-z0-9_-]{43}$/.test(token)) { token = ""; show("gone"); return; }
    if (!token && !/^[a-f0-9-]{36}$/i.test(sessionId)) { show("gone"); return; }
    opening = true;
    show("loading");
    var request = token ? fetch("/api/v1/guest/session", {
      method: "POST", headers: {"Content-Type": "application/json"}, credentials: "same-origin", body: JSON.stringify({token: token})
    }) : fetch(endpoint(), {credentials: "same-origin"});
    request.then(function (r) {
      if (r.status === 404) { token = ""; show("gone"); return null; }
      if (!r.ok) throw new Error("status " + r.status);
      return r.json();
    }).then(function (view) {
      if (!view) return;
      if (!/^[a-f0-9-]{36}$/i.test(view.sessionId)) throw new Error("Invalid invitation response");
      remember(view.sessionId);
      token = ""; // Only clear the capability after the complete response is usable.
      $("dish").textContent = view.dishName || "Your dish";
      $("place").textContent = view.locationName;
      $("photo").hidden = !view.hasPhoto;
      if (view.hasPhoto) $("photo").src = endpoint("/photo");
      else $("photo").removeAttribute("src");
      show("form");
    }).catch(function () { show("offline"); }).finally(function () { opening = false; });
  }
  $("retry").addEventListener("click", exchange);
  function updateSend() { $("send").disabled = submitting || completed || !form.querySelector("input[name=rating]:checked"); }
  form.addEventListener("change", updateSend);
  $("comment").addEventListener("input", function () { $("count").textContent = String($("comment").value.length); });
  function busy(value) {
    submitting = value;
    form.setAttribute("aria-busy", String(value));
    form.querySelectorAll("input,textarea").forEach(function (control) { control.disabled = value; });
    $("send").textContent = value ? "Sending privately…" : "Send privately";
    updateSend();
  }
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (submitting || completed || !sessionId) return;
    var picked = form.querySelector("input[name=rating]:checked");
    if (!picked) return;
    var comment = $("comment").value.trim();
    busy(true);
    $("error").hidden = true;
    fetch(endpoint("/feedback"), {
      method: "POST", headers: {"Content-Type": "application/json"}, credentials: "same-origin",
      body: JSON.stringify({rating: Number(picked.value), comment: comment || null})
    }).then(function (r) {
      if (r.status === 201) { completed = true; show("thanks"); return; }
      if (r.status === 404) { completed = true; show("gone"); return; }
      return r.json().then(function (body) { throw new Error(body.message || "Could not send. Try again."); });
    }).catch(function () {
      if (completed) return;
      $("error").textContent = "Could not send. Check your connection and try again.";
      $("error").hidden = false;
    }).finally(function () { if (!completed) busy(false); });
  });
  exchange();
})();
