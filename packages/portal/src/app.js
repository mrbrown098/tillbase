// The owner's phone page: pair once with a code, then look at today's sales, the day close, top items and low stock.
// Read-only. Every figure is computed by the shop's computer; this page only lays it out. Server text goes in with
// textContent, never as HTML. No external files, no inline script or style (the shop's server forbids them).
import { addDays, canGoForward, cleanCode, clockLabel, dayLabel, formatMinor, groupCode, methodLabels, problemText, unreachableText } from "./lib.mjs";

const $ = (id) => document.getElementById(id);
const KEYS = { token: "tillbase.owner.device", currency: "tillbase.owner.currency" };

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage blocked: connect again next time */ } },
};

const state = { session: null, view: "today", today: null, date: null, busy: false };

class Problem extends Error {
  constructor(reply) { super(problemText(reply)); this.reply = reply; this.code = reply?.code; }
}

function say(text, error = false) {
  const s = $("status");
  s.textContent = text || "";
  s.classList.toggle("error", Boolean(text) && error);
}

async function post(op, body, session) {
  const headers = { "Content-Type": "application/json" };
  if (session) headers.Authorization = `Bearer ${session}`;
  let res;
  try {
    res = await fetch(`/api/owner/${op}`, { method: "POST", headers, body: JSON.stringify(body ?? {}), cache: "no-store" });
  } catch {
    throw new Problem({ code: "NETWORK", message: unreachableText });
  }
  const reply = await res.json().catch(() => ({ ok: false, message: "The shop computer sent an answer this page could not read." }));
  if (!reply.ok) throw new Problem(reply);
  return reply.data;
}

async function signIn() {
  const token = store.get(KEYS.token);
  if (!token) throw new Problem({ code: "UNAUTHORIZED" });
  state.session = (await post("signIn", { deviceToken: token })).session;
}

/** A read. If the session ran out, sign in again once with the stored phone credential and repeat it. */
async function read(op, body) {
  if (!state.session) await signIn();
  try {
    return await post(op, body, state.session);
  } catch (e) {
    if (!(e instanceof Problem) || e.code !== "UNAUTHORIZED") throw e;
    state.session = null;
    await signIn();
    return post(op, body, state.session);
  }
}

// ---- small DOM helpers ----------------------------------------------------------------------------------------------------
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  if (props.class) n.className = props.class;
  if (props.text !== undefined) n.textContent = props.text;
  for (const k of kids.flat()) if (k) n.append(k);
  return n;
}
const money = (m) => formatMinor(m, store.get(KEYS.currency) ?? "");
const card = (k, v, wide) => el("div", { class: `card${wide ? " wide" : ""}` }, el("span", { class: "k", text: k }), el("span", { class: "v", text: v }));
const rows = (pairs) => el("dl", { class: "rows" }, pairs.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })]));
const list = (pairs, empty) =>
  pairs.length
    ? el("ul", { class: "list" }, pairs.map(([a, b]) => el("li", {}, el("span", { text: a }), el("span", { text: b }))))
    : el("p", { class: "empty", text: empty });
const methods = (m) => Object.entries(m ?? {}).filter(([, v]) => v).map(([k, v]) => [methodLabels[k] ?? k, money(v)]);
const show = (...nodes) => $("panel").replaceChildren(...nodes);

// ---- the four views ---------------------------------------------------------------------------------------------------------
async function viewToday() {
  const t = await read("salesToday");
  state.today = t.date;
  if (!state.date) state.date = t.date;
  $("updated").textContent = `Updated ${clockLabel(t.asOf)}`;
  show(
    el("h2", { text: dayLabel(t.date) }),
    el("div", { class: "cards" },
      card("Net takings", money(t.netTakingsMinor), true),
      card("Sales", String(t.salesCount)),
      card("Billed", money(t.billedMinor)),
      card("Refunds", `${t.refundCount} · ${money(t.refundedMinor)}`),
      card("Voided sales", String(t.voidCount)),
    ),
    el("h2", { text: "Received so far" }),
    list(methods(t.receivedByMethod), "No payments yet today."),
  );
}

async function viewClose() {
  const c = await read("dayClose", { date: state.date });
  $("updated").textContent = "";
  const parts = [
    el("div", { class: "cards" },
      card("Net takings", money(c.netTakingsMinor), true),
      card("Sales", String(c.salesCount)),
      card("Billed", money(c.billedMinor)),
      card("Discounts", money(c.discountsMinor)),
      card("Tax", money(c.taxMinor)),
      card("Refunded", money(c.refundedMinor)),
      card("Voided", money(c.voidedMinor)),
    ),
    el("h2", { text: "Received" }),
    list(methods(c.receivedByMethod), "No payments on this day."),
    el("h2", { text: "Cash drawer" }),
    rows([
      ["Opening", money(c.cash.openingMinor)],
      ["Cash sales", money(c.cash.salesMinor)],
      ["Cash in", money(c.cash.inMinor)],
      ["Cash out", money(c.cash.outMinor)],
      ["Expected", money(c.cash.expectedMinor)],
      ["Counted", c.cash.countedMinor === null ? "Not counted" : money(c.cash.countedMinor)],
      ["Difference", c.cash.varianceMinor === null ? "—" : money(c.cash.varianceMinor)],
    ]),
    el("h2", { text: "Shifts" }),
    list(
      c.shifts.map((s) => [`${s.userName} · ${s.status === "open" ? "open" : "closed"}`, s.countedCashMinor === null ? money(s.expectedCashMinor) : `${money(s.countedCashMinor)} counted`]),
      "No shifts on this day.",
    ),
  ];
  for (const w of c.warnings ?? []) parts.push(el("p", { class: "warn", text: w }));
  show(...parts);
}

async function viewTop() {
  const t = await read("topItems", { date: state.date, limit: 10 });
  $("updated").textContent = "";
  show(el("h2", { text: "Best sellers" }), list(t.items.map((i) => [`${i.name} × ${i.qty}`, money(i.totalMinor)]), "Nothing was sold on this day."));
}

async function viewLow() {
  const l = await read("lowStock");
  $("updated").textContent = "";
  show(el("h2", { text: "Running low" }), list(l.items.map((i) => [i.name, `${i.stock} ${i.unit} (reorder at ${i.reorderLevel})`]), "Nothing is below its reorder level."));
}

const views = { today: viewToday, close: viewClose, top: viewTop, low: viewLow };

function paint() {
  for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-selected", String(b.dataset.view === state.view));
  const dated = state.view === "close" || state.view === "top";
  $("day-nav").hidden = !dated;
  if (dated && state.date) {
    $("day-text").textContent = dayLabel(state.date);
    $("next").disabled = !canGoForward(state.date, state.today ?? state.date);
  }
  $("panel").setAttribute("aria-labelledby", `tab-${state.view}`);
}

async function load() {
  if (state.busy) return;
  state.busy = true;
  $("refresh").disabled = true;
  say("Loading…");
  $("panel").setAttribute("aria-busy", "true");
  $("panel").classList.add("loading");
  try {
    // The shop's own date decides what "today" is, never this phone's clock.
    if (!state.today && state.view !== "today") {
      const t = await read("salesToday");
      state.today = t.date;
      state.date = state.date ?? t.date;
    }
    paint();
    await views[state.view]();
    say("");
  } catch (e) {
    await failed(e);
  } finally {
    state.busy = false;
    $("refresh").disabled = false;
    $("panel").removeAttribute("aria-busy");
    $("panel").classList.remove("loading");
  }
}

async function failed(e) {
  if (!(e instanceof Problem)) { say("Something went wrong. Try again.", true); return; }
  if (e.code === "UNAUTHORIZED") {
    store.set(KEYS.token, null);
    state.session = null;
    showPairing();
    say(e.message, true);
    return;
  }
  say(e.message, true);
}

function showPairing() {
  $("pairing").hidden = false;
  $("views").hidden = true;
  $("out").hidden = true;
  $("code").focus({ preventScroll: true });
}
function showViews() {
  $("pairing").hidden = true;
  $("views").hidden = false;
  $("out").hidden = false;
}

// ---- events ---------------------------------------------------------------------------------------------------------------------
$("code").addEventListener("input", (e) => { e.target.value = groupCode(e.target.value); });

$("pair-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const digits = cleanCode($("code").value);
  if (!digits) { say("The code has nine digits, like 123-456-789.", true); $("code").focus(); return; }
  const button = ev.submitter ?? ev.target.querySelector("button[type=submit]");
  button.disabled = true;
  say("Connecting…");
  try {
    const r = await post("pair", { code: digits, deviceName: $("name").value.trim() || "My phone" });
    store.set(KEYS.token, r.deviceToken);
    store.set(KEYS.currency, $("currency").value.trim().slice(0, 6) || null);
    $("code").value = "";
    state.session = null;
    state.today = null;
    state.date = null;
    showViews();
    await load();
    $("panel").focus({ preventScroll: true });
  } catch (e) {
    say(e instanceof Problem ? e.message : "Something went wrong. Try again.", true);
  } finally {
    button.disabled = false;
  }
});

for (const b of document.querySelectorAll("[data-view]")) {
  b.addEventListener("click", () => { state.view = b.dataset.view; void load(); });
  b.addEventListener("keydown", (e) => {
    const tabs = [...document.querySelectorAll("[data-view]")];
    const i = tabs.indexOf(b);
    const next = e.key === "ArrowRight" ? tabs[(i + 1) % tabs.length] : e.key === "ArrowLeft" ? tabs[(i + tabs.length - 1) % tabs.length] : null;
    if (next) { e.preventDefault(); next.focus(); next.click(); }
  });
}
$("prev").addEventListener("click", () => { state.date = addDays(state.date, -1); void load(); });
$("next").addEventListener("click", () => { if (canGoForward(state.date, state.today)) { state.date = addDays(state.date, 1); void load(); } });
$("refresh").addEventListener("click", () => { state.today = null; void load(); });
$("out").addEventListener("click", async () => {
  try { if (state.session) await post("signOut", { session: state.session }); } catch { /* already gone */ }
  state.session = null;
  store.set(KEYS.token, null);
  showPairing();
  say("This phone is disconnected. To use it again, make a new code in the shop's app.");
});

// ---- start ----------------------------------------------------------------------------------------------------------------------
if (store.get(KEYS.token)) { showViews(); void load(); } else { showPairing(); }
