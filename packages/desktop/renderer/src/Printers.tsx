import { useCallback, useEffect, useState } from "react";
import type { PrinterConfig } from "@tillbase/core";
import type { CatalogCategory, PrinterTarget, PrintResult, PrintRoute, Station } from "../../shared/api";
import { api } from "./api";
import { useApp } from "./context";
import { Modal } from "./Modal";
import { connectionWords, emptyForm, formFrom, formToInput, plain, routeChoice, type PrinterForm } from "./printer-model";

type Result = { id: string; status: PrintResult["status"]; message: string };

function resultLine(r: PrintResult): string {
  if (r.status === "printed") return "Sent to the printer. If nothing came out, check that it is on, has paper and the cover is shut.";
  if (r.status === "no_printer") return "No printer is set up for this yet.";
  return r.message || "The printer did not take it.";
}

/** Printers: the main receipt printer, extra named printers, which slip goes where, and the PDF copy. Owner only (settings.manage). */
export function Printers() {
  const { can, toast } = useApp();
  const allowed = can("settings.manage");
  const [main, setMain] = useState<PrinterConfig | null>(null);
  const [printers, setPrinters] = useState<PrinterTarget[]>([]);
  const [routes, setRoutes] = useState<PrintRoute[]>([]);
  const [pdf, setPdf] = useState(false);
  const [installed, setInstalled] = useState<string[]>([]);
  const [ports, setPorts] = useState<string[]>([]);
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState("");
  const [editing, setEditing] = useState<{ id: string | null; form: PrinterForm } | null>(null);
  const [removing, setRemoving] = useState<PrinterTarget | null>(null);
  const [error, setError] = useState("");

  // The main printer's form
  const [mTransport, setMTransport] = useState<"system" | "network">("system");
  const [mSystem, setMSystem] = useState("");
  const [mHost, setMHost] = useState("");
  const [mPort, setMPort] = useState("9100");
  const [mDrawer, setMDrawer] = useState(false);
  const [mPin, setMPin] = useState<"2" | "5">("2");
  const [mPulse, setMPulse] = useState("50");
  const [mError, setMError] = useState("");

  const applyMain = (c: PrinterConfig) => {
    setMain(c);
    setMTransport(c.transport);
    setMSystem(c.systemName);
    setMHost(c.host);
    setMPort(String(c.port));
    setMDrawer(c.openDrawer);
    setMPin(String(c.drawerPin) as "2" | "5");
    setMPulse(String(c.drawerPulseMs));
  };

  const reload = useCallback(async () => {
    try {
      const [cfg, list] = await Promise.all([api.getPrinter(), api.listPrinters()]);
      applyMain(cfg);
      setPrinters(list.printers);
      setRoutes(list.routes);
      setPdf(list.pdfFallback);
      setError("");
    } catch (e) {
      setError(plain((e as Error).message));
    }
  }, []);

  useEffect(() => {
    if (!allowed) return;
    void reload();
    api.listSystemPrinters().then((l) => setInstalled(l.map((p) => p.name))).catch(() => undefined);
    api.listDevicePorts().then(setPorts).catch(() => undefined);
    api.listCatalogCategories().then(setCategories).catch(() => undefined);
    api.listStations().then(setStations).catch(() => undefined);
  }, [allowed, reload]);

  if (!allowed) {
    return (
      <div className="page">
        <h1>Printers</h1>
        <p role="alert">Only the owner can change the printers.</p>
      </div>
    );
  }
  if (!main) return <div className="page"><h1>Printers</h1>{error ? <p className="form-error" role="alert">{error}</p> : <p className="muted" role="status">Loading…</p>}</div>;

  const run = async (key: string, job: () => Promise<void>) => {
    setBusy(key);
    try {
      await job();
    } catch (e) {
      toast(plain((e as Error).message), "error");
    } finally {
      setBusy("");
    }
  };
  const test = (key: string, id: string, drawer: boolean) =>
    run(key, async () => {
      setResult(null);
      const r = await api.testPrinter(id, drawer);
      setResult({ id: key, status: r.status, message: resultLine(r) });
    });

  const mainDirty =
    mTransport !== main.transport || mSystem !== main.systemName || mHost.trim() !== main.host || Number(mPort) !== main.port || mDrawer !== main.openDrawer || Number(mPin) !== main.drawerPin || Number(mPulse) !== main.drawerPulseMs;
  const saveMain = () =>
    run("main-save", async () => {
      setMError("");
      const pulse = Number(mPulse);
      if (!/^\d+$/.test(mPulse) || pulse < 20 || pulse > 500) return setMError("The drawer pulse is a number from 20 to 500 (the usual is 50).");
      try {
        applyMain(await api.setPrinter({ transport: mTransport, systemName: mSystem, host: mHost.trim(), port: Number(mPort), openDrawer: mDrawer, drawerPin: Number(mPin) as 2 | 5, drawerPulseMs: pulse }));
        toast("Main printer saved");
        void reload();
      } catch (e) {
        setMError(plain((e as Error).message));
      }
    });

  const setRoute = (jobKind: PrintRoute["jobKind"], printerId: string, stationId: string | null = null, categoryId: string | null = null) =>
    run(`route-${jobKind}-${stationId ?? ""}-${categoryId ?? ""}`, async () => {
      setRoutes(await api.setPrintRoute({ jobKind, stationId, categoryId, printerId: printerId === "" ? null : printerId }));
    });

  const savePrinter = () =>
    run("printer-save", async () => {
      if (!editing) return;
      const parsed = formToInput(editing.form);
      if ("error" in parsed) {
        setError(parsed.error);
        return;
      }
      try {
        await api.savePrinter(editing.id, parsed.input);
        setEditing(null);
        setError("");
        toast(editing.id ? "Printer saved" : "Printer added");
        await reload();
      } catch (e) {
        setError(plain((e as Error).message));
      }
    });

  const options = (
    <>
      <option value="">Main printer</option>
      {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </>
  );
  const routeSelect = (label: string, jobKind: PrintRoute["jobKind"], stationId: string | null = null, categoryId: string | null = null) => (
    <label className="pr-route" key={`${jobKind}-${stationId}-${categoryId}`}>
      <span>{label}</span>
      <select className="input" aria-label={label} value={routeChoice(routes, jobKind, stationId, categoryId)} disabled={busy !== ""} onChange={(e) => void setRoute(jobKind, e.target.value, stationId, categoryId)}>
        {options}
      </select>
    </label>
  );
  const status = (key: string) => result?.id === key && <p role={result.status === "printed" ? "status" : "alert"} className={result.status === "printed" ? "pr-ok" : "form-error"}>{result.message}</p>;

  return (
    <div className="page pr" data-screen="printers">
      <div className="page-head">
        <div>
          <h1>Printers</h1>
          <p className="muted">Where receipts, kitchen slips and reports are printed, and how the cash drawer opens. A sale is never held up by a printer problem.</p>
        </div>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}

      <section className="panel pr-card" aria-labelledby="pr-main">
        <h2 id="pr-main">Main receipt printer</h2>
        <fieldset className="pr-choice">
          <legend>How is it connected?</legend>
          <label><input type="radio" name="m-transport" checked={mTransport === "system"} onChange={() => setMTransport("system")} /> Plugged into this computer (installed printer, USB)</label>
          <label><input type="radio" name="m-transport" checked={mTransport === "network"} onChange={() => setMTransport("network")} /> On the network (cable or WiFi)</label>
        </fieldset>
        {mTransport === "system" ? (
          <label className="pr-field">
            <span>Printer</span>
            {installed.length > 0 ? (
              <select className="input" value={mSystem} onChange={(e) => setMSystem(e.target.value)}>
                <option value="">Choose a printer…</option>
                {installed.map((n) => <option key={n} value={n}>{n}</option>)}
                {mSystem !== "" && !installed.includes(mSystem) && <option value={mSystem}>{mSystem} (not found now)</option>}
              </select>
            ) : (
              <input className="input" value={mSystem} onChange={(e) => setMSystem(e.target.value)} placeholder="Type the name exactly as the computer lists it" />
            )}
            {installed.length === 0 && <small className="muted">The computer did not list any printers. Type the name exactly as it shows in the system's printer list.</small>}
          </label>
        ) : (
          <div className="pr-two">
            <label className="pr-field"><span>Printer address</span><input className="input" value={mHost} placeholder="192.168.1.50" onChange={(e) => setMHost(e.target.value)} autoComplete="off" spellCheck={false} /></label>
            <label className="pr-field"><span>Port</span><input className="input" inputMode="numeric" value={mPort} onChange={(e) => setMPort(e.target.value.replace(/\D/g, ""))} /></label>
          </div>
        )}
        <Drawer open={mDrawer} setOpen={setMDrawer} pin={mPin} setPin={setMPin} pulse={mPulse} setPulse={setMPulse} />
        {mError && <p className="form-error" role="alert">{mError}</p>}
        <div className="pr-actions">
          <button className="btn btn-primary" disabled={!mainDirty || busy !== ""} onClick={() => void saveMain()}>Save main printer</button>
          <button className="btn" disabled={mainDirty || busy !== ""} onClick={() => void test("main-test", "default", false)} title={mainDirty ? "Save first" : undefined}>Print a test page</button>
          <button className="btn" disabled={mainDirty || busy !== "" || !mDrawer} onClick={() => void test("main-drawer", "default", true)}>Test page and open drawer</button>
        </div>
        {status("main-test")}
        {status("main-drawer")}
        <p className="muted small">With no main printer, receipts use this computer's normal print window.</p>
      </section>

      <section className="panel pr-card" aria-labelledby="pr-more">
        <div className="pr-head">
          <h2 id="pr-more">More printers</h2>
          <button className="btn btn-primary" onClick={() => { setError(""); setEditing({ id: null, form: emptyForm() }); }}>Add a printer</button>
        </div>
        {printers.length === 0 ? <p className="muted">None yet. Add one for the kitchen, the bar or a second counter.</p> : (
          <ul className="pr-list" aria-label="Extra printers">
            {printers.map((p) => (
              <li key={p.id} className="pr-item">
                <div><strong>{p.name}</strong><div className="muted small">{connectionWords(p)}{p.paperMm ? ` · ${p.paperMm} mm paper` : ""}{p.protocol === "text" ? " · plain text" : ""}{p.openDrawer ? " · opens the drawer" : ""}</div></div>
                <div className="pr-actions">
                  <button className="btn" disabled={busy !== ""} onClick={() => void test(`t-${p.id}`, p.id, false)}>Test<span className="sr-only"> {p.name}</span></button>
                  <button className="btn" onClick={() => { setError(""); setEditing({ id: p.id, form: formFrom(p) }); }}>Edit<span className="sr-only"> {p.name}</span></button>
                  <button className="btn btn-danger" onClick={() => setRemoving(p)}>Remove<span className="sr-only"> {p.name}</span></button>
                </div>
                {status(`t-${p.id}`)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel pr-card" aria-labelledby="pr-routes">
        <h2 id="pr-routes">Which printer prints what</h2>
        <p className="muted small">"Main printer" is the one above. The most specific choice wins: kitchen category, then station, then the kind of slip.</p>
        <div className="pr-routes">
          {routeSelect("Receipts, refunds and statements", "receipt")}
          {routeSelect("Kitchen tickets", "kitchen")}
          {routeSelect("Day-close reports", "report")}
        </div>
        {categories.length > 0 && printers.length > 0 && (
          <>
            <h3>Kitchen tickets by category</h3>
            <div className="pr-routes">{categories.map((c) => routeSelect(c.name, "kitchen", null, c.id))}</div>
          </>
        )}
        {stations.length > 0 && printers.length > 0 && (
          <>
            <h3>Receipts by station</h3>
            <div className="pr-routes">{stations.map((s) => routeSelect(s.name, "receipt", s.id))}</div>
          </>
        )}
        {printers.length === 0 && <p className="muted small">Add a second printer to send kitchen or report slips somewhere else.</p>}
      </section>

      <section className="panel pr-card">
        <label className="pr-check">
          <input type="checkbox" checked={pdf} disabled={busy !== ""} onChange={(e) => void run("pdf", async () => setPdf(await api.setPrintPdfFallback(e.target.checked)))} />
          <span>Save a PDF copy when there is no printer, or the printer fails</span>
        </label>
        <p className="muted small">PDFs go in the "printouts" folder in Tillbase's data folder; the newest 200 are kept. Latin letters only.</p>
      </section>

      {editing && (
        <Modal title={editing.id ? "Edit printer" : "Add a printer"} onClose={() => setEditing(null)}>
          <PrinterFormFields form={editing.form} set={(f) => setEditing({ ...editing, form: f })} installed={installed} ports={ports} />
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="pr-actions">
            <button className="btn btn-primary" disabled={busy !== ""} onClick={() => void savePrinter()}>{editing.id ? "Save printer" : "Add printer"}</button>
            <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </Modal>
      )}
      {removing && (
        <Modal title={`Remove ${removing.name}?`} onClose={() => setRemoving(null)}>
          <p>Slips that were going to this printer will go to the main printer instead.</p>
          <div className="pr-actions">
            <button className="btn btn-danger" onClick={() => void run("remove", async () => { await api.removePrinter(removing.id); setRemoving(null); await reload(); toast("Printer removed"); })}>Remove printer</button>
            <button className="btn" onClick={() => setRemoving(null)}>Keep it</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Drawer(p: { open: boolean; setOpen: (b: boolean) => void; pin: "2" | "5"; setPin: (v: "2" | "5") => void; pulse: string; setPulse: (v: string) => void}) {
  return (
    <fieldset className="pr-choice">
      <legend>Cash drawer</legend>
      <label className="pr-check"><input type="checkbox" checked={p.open} onChange={(e) => p.setOpen(e.target.checked)} /><span>Open the drawer when a sale includes cash (the drawer plugs into the printer)</span></label>
      {p.open && (
        <div className="pr-two">
          <label className="pr-field">
            <span>Drawer wired to</span>
            <select className="input" value={p.pin} onChange={(e) => p.setPin(e.target.value as "2" | "5")}>
              <option value="2">Pin 2 (nearly every drawer)</option>
              <option value="5">Pin 5</option>
            </select>
          </label>
          <label className="pr-field">
            <span>Pulse length (milliseconds)</span>
            <input className="input" inputMode="numeric" value={p.pulse} onChange={(e) => p.setPulse(e.target.value.replace(/\D/g, ""))} />
            <small className="muted">20 to 500. If the drawer clicks but stays shut, try 100 to 200.</small>
          </label>
        </div>
      )}
    </fieldset>
  );
}

function PrinterFormFields({ form, set, installed, ports }: { form: PrinterForm; set: (f: PrinterForm) => void; installed: string[]; ports: string[] }) {
  const up = (patch: Partial<PrinterForm>) => set({ ...form, ...patch });
  return (
    <div className="pr-form">
      <label className="pr-field"><span>Name</span><input className="input" value={form.name} maxLength={60} placeholder="Kitchen" onChange={(e) => up({ name: e.target.value })} /></label>
      <fieldset className="pr-choice">
        <legend>How is it connected?</legend>
        <label><input type="radio" name="f-transport" checked={form.transport === "system"} onChange={() => up({ transport: "system" })} /> Installed on this computer (USB, or paired Bluetooth)</label>
        <label><input type="radio" name="f-transport" checked={form.transport === "network"} onChange={() => up({ transport: "network" })} /> On the network (cable or WiFi)</label>
        <label><input type="radio" name="f-transport" checked={form.transport === "device"} onChange={() => up({ transport: "device" })} /> A port or device (COM3, /dev/usb/lp0)</label>
      </fieldset>
      {form.transport === "system" && (
        <label className="pr-field">
          <span>Installed printer</span>
          {installed.length > 0 ? (
            <select className="input" value={form.systemName} onChange={(e) => up({ systemName: e.target.value })}>
              <option value="">Choose a printer…</option>
              {installed.map((n) => <option key={n} value={n}>{n}</option>)}
              {form.systemName !== "" && !installed.includes(form.systemName) && <option value={form.systemName}>{form.systemName} (not found now)</option>}
            </select>
          ) : (
            <input className="input" value={form.systemName} onChange={(e) => up({ systemName: e.target.value })} placeholder="Name exactly as the computer lists it" />
          )}
        </label>
      )}
      {form.transport === "network" && (
        <div className="pr-two">
          <label className="pr-field"><span>Printer address</span><input className="input" value={form.host} placeholder="192.168.1.51" autoComplete="off" spellCheck={false} onChange={(e) => up({ host: e.target.value })} /></label>
          <label className="pr-field"><span>Port</span><input className="input" inputMode="numeric" value={form.port} onChange={(e) => up({ port: e.target.value.replace(/\D/g, "") })} /></label>
        </div>
      )}
      {form.transport === "device" && (
        <label className="pr-field">
          <span>Port or device</span>
          <input className="input" list="pr-ports" value={form.devicePath} placeholder="COM3" autoComplete="off" spellCheck={false} onChange={(e) => up({ devicePath: e.target.value })} />
          <datalist id="pr-ports">{ports.map((p) => <option key={p} value={p} />)}</datalist>
          {ports.length === 0 && <small className="muted">No ports were found. You can still type one.</small>}
        </label>
      )}
      <div className="pr-two">
        <label className="pr-field">
          <span>Paper</span>
          <select className="input" value={form.paperMm} onChange={(e) => up({ paperMm: e.target.value as PrinterForm["paperMm"] })}>
            <option value="">Same as the receipt width</option>
            <option value="58">58 mm</option>
            <option value="80">80 mm</option>
          </select>
        </label>
        <label className="pr-field">
          <span>Printer language</span>
          <select className="input" value={form.protocol} onChange={(e) => up({ protocol: e.target.value as PrinterForm["protocol"] })}>
            <option value="escpos">ESC/POS (nearly every receipt printer)</option>
            <option value="text">Plain text (no cutter, no drawer)</option>
          </select>
        </label>
      </div>
      <Drawer open={form.openDrawer} setOpen={(b) => up({ openDrawer: b })} pin={form.drawerPin} setPin={(v) => up({ drawerPin: v })} pulse={form.pulse} setPulse={(v) => up({ pulse: v })} />
    </div>
  );
}
