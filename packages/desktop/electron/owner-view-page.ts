/**
 * A small built-in page for the owner phone view, served only when the portal's built folder is not there.
 * It follows the page rules of the server (no inline script or style, no external files) and writes server
 * data with textContent, never as HTML. Amounts arrive in minor units and are shown with two decimals
 * and the shop's currency code.
 */
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Shop today</title><link rel="stylesheet" href="/owner.css"></head>
<body><main>
<h1>Shop today</h1>
<p id="msg" role="status"></p>
<section id="pair" hidden>
  <p>Type the code shown on the shop computer (Settings, Phone view).</p>
  <form id="pairForm"><label>Code <input id="code" inputmode="numeric" autocomplete="off" placeholder="123-456-789" required></label>
  <label>Name of this phone <input id="name" value="My phone" maxlength="40"></label><button>Connect</button></form>
</section>
<section id="data" hidden>
  <div class="row"><button id="refresh">Refresh</button><button id="out" class="quiet">Disconnect this phone</button></div>
  <h2>Today <small id="date"></small></h2><dl id="today"></dl>
  <h2>Top items</h2><ul id="top"></ul>
  <h2>Low stock</h2><ul id="low"></ul>
  <h2>Day close</h2><dl id="close"></dl><ul id="shifts"></ul>
</section>
</main><script src="/owner.js"></script></body></html>`;

const css = `body{margin:0;font:16px/1.4 system-ui,sans-serif;background:#f6f6f4;color:#1c1c1a}
main{max-width:34rem;margin:0 auto;padding:16px}
h1{font-size:1.4rem}h2{font-size:1.05rem;margin:1.4rem 0 .4rem}small{font-weight:400;color:#666}
dl{display:grid;grid-template-columns:1fr auto;gap:.3rem 1rem;margin:0}dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
ul{list-style:none;padding:0;margin:0}li{display:flex;justify-content:space-between;gap:1rem;padding:.35rem 0;border-bottom:1px solid #ddd}
form{display:grid;gap:.7rem}input{display:block;width:100%;box-sizing:border-box;padding:.6rem;font:inherit;margin-top:.2rem}
button{padding:.65rem 1rem;font:inherit;border:0;border-radius:.4rem;background:#1f5f4a;color:#fff}button.quiet{background:#ddd;color:#222}
.row{display:flex;gap:.6rem;justify-content:space-between}#msg{min-height:1.4em;color:#8a1c1c}
@media (prefers-color-scheme:dark){body{background:#161614;color:#eee}small{color:#aaa}li{border-color:#333}button.quiet{background:#333;color:#eee}#msg{color:#ff9b9b}}`;

const js = `(() => {
  const $ = (id) => document.getElementById(id);
  const KEY = "tillbase.owner.device";
  let session = null;
  let cur = "";
  const money = (n) => (n / 100).toFixed(2) + (cur ? " " + cur : "");
  const say = (t) => { $("msg").textContent = t || ""; };
  const store = { get: () => { try { return localStorage.getItem(KEY); } catch { return null; } }, set: (v) => { try { v === null ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, v); } catch { /* storage blocked: sign in again next time */ } } };
  async function call(op, body) {
    const h = { "Content-Type": "application/json" };
    if (session && op !== "signIn" && op !== "pair") h.Authorization = "Bearer " + session;
    const r = await fetch("/api/owner/" + op, { method: "POST", headers: h, body: JSON.stringify(body || {}), cache: "no-store" });
    const j = await r.json().catch(() => ({ ok: false, message: "No answer" }));
    if (!j.ok) { const e = new Error(j.message || "Something went wrong"); e.code = j.code; throw e; }
    return j.data;
  }
  function rows(el, pairs) { el.replaceChildren(); for (const [k, v] of pairs) { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; el.append(dt, dd); } }
  function list(el, items) { el.replaceChildren(); if (!items.length) { const li = document.createElement("li"); li.textContent = "Nothing"; el.append(li); } for (const [a, b] of items) { const li = document.createElement("li"); const x = document.createElement("span"); x.textContent = a; const y = document.createElement("span"); y.textContent = b; li.append(x, y); el.append(li); } }
  async function load() {
    say("");
    const [t, top, low, close] = await Promise.all([call("salesToday"), call("topItems", { limit: 5 }), call("lowStock"), call("dayClose")]);
    cur = t.currency || "";
    $("date").textContent = t.date;
    rows($("today"), [["Sales", String(t.salesCount)], ["Billed", money(t.billedMinor)], ["Refunds", money(t.refundedMinor)], ["Net takings", money(t.netTakingsMinor)], ...Object.entries(t.receivedByMethod).map(([m, v]) => ["Received, " + m, money(v)])]);
    list($("top"), top.items.map((i) => [i.name + " x " + i.qty, money(i.totalMinor)]));
    list($("low"), low.items.map((i) => [i.name, i.stock + " " + i.unit + " (reorder at " + i.reorderLevel + ")"]));
    rows($("close"), [["Billed", money(close.billedMinor)], ["Tax", money(close.taxMinor)], ["Net takings", money(close.netTakingsMinor)], ["Cash expected", money(close.cash.expectedMinor)]]);
    list($("shifts"), close.shifts.map((s) => [s.userName + " (" + s.status + ")", money(s.expectedCashMinor)]).concat(close.warnings.map((w) => [w, ""])));
  }
  async function signIn() {
    const token = store.get();
    if (!token) return show(false);
    try { session = (await call("signIn", { deviceToken: token })).session; show(true); await load(); }
    catch (e) { if (e.code === "UNAUTHORIZED") { store.set(null); show(false); say("This phone was removed. Connect it again."); } else { show(false); say(e.message); } }
  }
  function show(ok) { $("pair").hidden = ok; $("data").hidden = !ok; }
  $("pairForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try { const r = await call("pair", { code: $("code").value.trim(), deviceName: $("name").value.trim() || "My phone" }); store.set(r.deviceToken); await signIn(); }
    catch (e) { say(e.message); }
  });
  $("refresh").addEventListener("click", () => load().catch((e) => { if (e.code === "UNAUTHORIZED") signIn(); else say(e.message); }));
  $("out").addEventListener("click", async () => { try { await call("signOut", { session }); } catch { /* already gone */ } session = null; store.set(null); show(false); say("Disconnected."); });
  signIn();
})();`;

export const fallbackPage: Record<string, { body: string; type: string }> = {
  "/index.html": { body: html, type: "text/html; charset=utf-8" },
  "/owner.css": { body: css, type: "text/css; charset=utf-8" },
  "/owner.js": { body: js, type: "text/javascript; charset=utf-8" },
};
