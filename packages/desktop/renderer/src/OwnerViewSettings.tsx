import { useCallback, useEffect, useRef, useState } from "react";
import type { OwnerViewDevice, OwnerViewStatus } from "../../shared/api";
import { api } from "./api";
import { useApp } from "./context";
import { formatDateTime } from "./format";
import { countdown, parsePort, parseTunnel, phoneAddress, splitDevices, statusLine } from "./owner-view-model";

const plain = (raw: string) => raw.replace(/^Error invoking remote method '[^']*': /, "").replace(/^Error: /, "");

/**
 * The owner's page for the phone view: switch it on, say who may connect, make a one-time code, and see or remove the
 * phones. Written for someone who has never set up a network. Owner only (settings.manage), and every change is audited.
 */
export function OwnerViewSettings() {
  const { toast, can } = useApp();
  const allowed = can("settings.manage");
  const [status, setStatus] = useState<OwnerViewStatus | null>(null);
  const [lan, setLan] = useState(false);
  const [portText, setPortText] = useState("8787");
  const [host, setHost] = useState("");
  const [tunnelHost, setTunnelHost] = useState("");
  const [hoursText, setHoursText] = useState("8");
  const [idleText, setIdleText] = useState("0");
  const [tunnelError, setTunnelError] = useState("");
  const [error, setError] = useState("");
  const [netError, setNetError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [removing, setRemoving] = useState<OwnerViewDevice | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: number; known: string[] } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const loaded = useRef(false);

  const apply = useCallback((s: OwnerViewStatus, keepForm = false) => {
    setStatus(s);
    if (!keepForm || !loaded.current) {
      setLan(s.lan);
      setPortText(String(s.port));
      setTunnelHost(s.tunnelHost ?? "");
      setHoursText(String(s.sessionHours));
      setIdleText(String(s.idleMinutes));
    }
    loaded.current = true;
  }, []);

  const load = useCallback(async () => {
    try {
      apply(await api.getOwnerView());
    } catch (e) {
      setError(plain((e as Error).message));
    }
  }, [apply]);
  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  // While a code is showing: the countdown ticks every second, and every 3 seconds the list is read again so a phone that
  // just connected appears, the code is put away, and the owner is told.
  const ticks = useRef(0);
  useEffect(() => {
    if (!code) return;
    ticks.current = 0;
    const t = window.setInterval(() => {
      setNow(Date.now());
      ticks.current += 1;
      if (ticks.current % 3 !== 0) return;
      api.getOwnerView().then((s) => {
        apply(s, true);
        const fresh = s.devices.find((d) => !d.revokedAt && !code.known.includes(d.id));
        if (fresh) {
          setCode(null);
          toast(`${fresh.name} is connected`);
        }
      }).catch(() => undefined);
    }, 1000);
    return () => window.clearInterval(t);
  }, [code, apply, toast]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(plain((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  if (!allowed) {
    return (
      <div className="page">
        <h1>Phone view</h1>
        <p role="alert">Only the owner can change the phone view.</p>
      </div>
    );
  }
  if (!status) {
    return (
      <div className="page">
        <h1>Phone view</h1>
        {error ? <p className="form-error" role="alert">{error}</p> : <p className="muted">Loading…</p>}
      </div>
    );
  }

  const { active, removed } = splitDevices(status.devices);
  const line = statusLine(status);
  const left = code ? countdown(code.expiresAt, now) : null;
  const networkChanged = lan !== status.lan || portText.trim() !== String(status.port);

  const toggle = (on: boolean) =>
    run(async () => {
      setConfirmOff(false);
      const s = await api.setOwnerView(on);
      apply(s, true);
      if (!on) setCode(null);
      toast(on ? "Phone view is on" : "Phone view is off. Every phone was signed out");
    });

  const saveNetwork = () =>
    run(async () => {
      setNetError("");
      const p = parsePort(portText);
      if ("error" in p) {
        setNetError(p.error);
        return;
      }
      try {
        apply(await api.setOwnerViewNetwork(p.port, lan));
        toast("Network settings saved");
      } catch (e) {
        setNetError(plain((e as Error).message));
      }
    });

  const tunnelChanged =
    tunnelHost.trim() !== (status.tunnelHost ?? "") || hoursText.trim() !== String(status.sessionHours) || idleText.trim() !== String(status.idleMinutes);
  const saveTunnel = () =>
    run(async () => {
      setTunnelError("");
      const t = parseTunnel(tunnelHost, hoursText, idleText);
      if ("error" in t) {
        setTunnelError(t.error);
        return;
      }
      try {
        apply(await api.setOwnerViewTunnel(t.host, t.sessionHours, t.idleMinutes));
        toast(t.host ? "Outside access settings saved" : "Saved. Outside access is off");
      } catch (e) {
        setTunnelError(plain((e as Error).message));
      }
    });

  const makeCode = () =>
    run(async () => {
      const r = await api.createOwnerPairing();
      setNow(Date.now());
      setCode({ code: r.code, expiresAt: Date.parse(r.expiresAt), known: status.devices.map((d) => d.id) });
    });

  const remove = () =>
    run(async () => {
      if (!removing) return;
      apply(await api.revokeOwnerDevice(removing.id), true);
      toast(`${removing.name} was removed`);
      setRemoving(null);
    });

  return (
    <div className="page ov" data-screen="owner-view">
      <div className="page-head">
        <h1>Phone view</h1>
      </div>
      <p className="muted">
        See today's sales, the day close, your best sellers and what is running low on your phone. It only shows numbers: nobody can
        sell, refund or change anything from it. By default it works only on your shop's own WiFi, and nothing is sent to the internet.
      </p>

      {error && <p className="form-error" role="alert">{error}</p>}

      <div className="panel ov-card">
        <h2>1. Switch it on</h2>
        <div className="ov-switch">
          <button
            type="button"
            role="switch"
            aria-checked={status.enabled}
            aria-label="Phone view"
            className={`ov-toggle${status.enabled ? " on" : ""}`}
            disabled={busy}
            onClick={() => (status.enabled ? setConfirmOff(true) : void toggle(true))}
          >
            <span className="ov-knob" aria-hidden="true" />
          </button>
          <strong>{status.enabled ? "On" : "Off"}</strong>
        </div>
        {!status.enabled && <p className="muted">It is off, so no phone can see anything. Nothing is listening on the network.</p>}
        {confirmOff && (
          <div className="ov-confirm" role="group" aria-label="Confirm switching off">
            <p>
              Switch the phone view off? Every phone is signed out now. They stay on your list, and work again when you switch it back
              on.
            </p>
            <button className="btn btn-danger" disabled={busy} onClick={() => void toggle(false)}>Yes, switch it off</button>{" "}
            <button className="btn" onClick={() => setConfirmOff(false)}>Keep it on</button>
          </div>
        )}
      </div>

      <div className="panel ov-card" data-testid="ov-status">
        <h2>Status</h2>
        <p className={`ov-status ov-${line.tone}`} role="status">{line.text}</p>
        {status.enabled && status.listening && (status.urls?.length ?? 0) > 0 && (
          <>
            <p>Type one of these addresses in the phone's browser:</p>
            <ul className="ov-urls" aria-label="Addresses for the phone">
              {status.urls!.map((u) => <li key={u}><code>{u}</code></li>)}
            </ul>
          </>
        )}
        {status.enabled && status.tunnelHost && <p className="muted small">Outside the shop: <code>https://{status.tunnelHost}</code></p>}
      </div>

      <div className="panel ov-card">
        <h2>2. Who can connect</h2>
        <fieldset className="ov-choices">
          <legend className="sr-only">Who can connect</legend>
          <label className="ov-choice">
            <input type="radio" name="who" checked={!lan} onChange={() => setLan(false)} />
            <span>
              <strong>Only this computer</strong> (safest)
              <span className="muted small ov-sub">Choose this if you will use a private tunnel, or if you are only trying it out.</span>
            </span>
          </label>
          <label className="ov-choice">
            <input type="radio" name="who" checked={lan} onChange={() => setLan(true)} />
            <span>
              <strong>Phones on this shop's WiFi</strong>
              <span className="muted small ov-sub">The phone must be on the same WiFi as this computer.</span>
            </span>
          </label>
        </fieldset>
        {lan && (
          <p className="warn-box" role="note">
            On the shop's WiFi the page is not encrypted. Use this only on a WiFi you trust, keep its password private, and never on a
            public or shared WiFi.
          </p>
        )}
        <label className="ov-field">
          <span>Port number</span>
          <input
            className="input"
            inputMode="numeric"
            value={portText}
            onChange={(e) => setPortText(e.target.value)}
            aria-describedby="ov-port-help"
            aria-invalid={netError ? true : undefined}
          />
          <span id="ov-port-help" className="muted small">Leave it as 8787 unless another program on this computer already uses it. Allowed: 1024 to 65535.</span>
        </label>
        {netError && <p className="form-error" role="alert">{netError}</p>}
        <button className="btn btn-primary" disabled={busy || !networkChanged} onClick={() => void saveNetwork()}>Save network settings</button>

        {status.enabled && (
          <>
            <h3>Open it on the phone</h3>
            {!status.lan ? (
              <p>Right now only this computer can open it, at <strong>{phoneAddress("localhost", status.port)}</strong>. To use it on a phone, choose "Phones on this shop's WiFi" and save.</p>
            ) : (
              <>
                <p>
                  On the phone's browser type <strong>{phoneAddress(host, status.port)}</strong>.
                </p>
                <label className="ov-field">
                  <span>This computer's address on the WiFi (to fill in the line above)</span>
                  <input className="input" value={host} onChange={(e) => setHost(e.target.value)} placeholder="for example 192.168.1.20" autoComplete="off" />
                </label>
                <details>
                  <summary>How do I find the address?</summary>
                  <p><strong>Windows:</strong> Settings, Network and internet, Wi-Fi, click your network, and look for "IPv4 address".</p>
                  <p><strong>Mac:</strong> System Settings, Wi-Fi, Details next to your network, and look for "IP address".</p>
                  <p className="muted small">The first time, Windows or macOS may ask whether Tillbase may accept connections. Allow it on private networks only. If the page does not open, another program may be using the port: choose a different port number and save.</p>
                </details>
              </>
            )}
          </>
        )}
      </div>

      <div className="panel ov-card">
        <h2>3. Connect a phone</h2>
        <ol className="ov-steps">
          <li>Make sure the phone is on the same WiFi as this computer (or use your outside address, below).</li>
          <li>Open the phone's browser and type the address shown under Status.</li>
          <li>Press "Make a code" here, then type the code on the phone. A code works once and lasts 5 minutes.</li>
        </ol>
        <button className="btn btn-primary" disabled={busy || !status.enabled} onClick={() => void makeCode()}>Make a code</button>
        {!status.enabled && <p className="muted small">Switch the phone view on first.</p>}
        {code && (
          <div className="ov-code" role="status" aria-live="polite">
            {left ? (
              <>
                <div className="ov-digits" data-testid="pairing-code">{code.code}</div>
                <p>Expires in <strong>{left}</strong></p>
              </>
            ) : (
              <p><strong>This code has expired.</strong> Make a new one.</p>
            )}
          </div>
        )}
      </div>

      <div className="panel ov-card" data-testid="ov-tunnel">
        <h2>Open it from outside the shop (optional)</h2>
        <p className="muted">
          Only if you already have your own private tunnel, such as a Cloudflare Tunnel or Tailscale, pointing at this computer. Type its
          web name below. Leave it empty to keep the phone view inside the shop.
        </p>
        <label className="ov-field">
          <span>Tunnel web name</span>
          <input className="input" value={tunnelHost} onChange={(e) => setTunnelHost(e.target.value)} placeholder="for example shop.example.com" autoComplete="off" spellCheck={false} />
        </label>
        <label className="ov-field">
          <span>Stay signed in for (hours, 1 to 72)</span>
          <input className="input" inputMode="numeric" value={hoursText} onChange={(e) => setHoursText(e.target.value)} />
        </label>
        <label className="ov-field">
          <span>Sign out an unused phone after (minutes; 0 means never, otherwise 5 to 1440)</span>
          <input className="input" inputMode="numeric" value={idleText} onChange={(e) => setIdleText(e.target.value)} />
        </label>
        <p className="muted small">The phone signs in again by itself when time runs out. With a tunnel on, each phone locks itself out after wrong codes, and the page only opens over https.</p>
        {tunnelError && <p className="form-error" role="alert">{tunnelError}</p>}
        <button className="btn btn-primary" disabled={busy || !tunnelChanged} onClick={() => void saveTunnel()}>Save outside access settings</button>
      </div>

      <div className="panel ov-card">
        <h2>Phones that can connect</h2>
        {active.length === 0 ? (
          <p className="muted">No phone is connected yet.</p>
        ) : (
          <ul className="ov-list" aria-label="Connected phones">
            {active.map((d) => (
              <li key={d.id} className="ov-row">
                <div className="ov-main">
                  <strong>{d.name}</strong>
                  <span className="muted small">
                    Added {formatDateTime(d.createdAt)} · {d.lastUsedAt ? `last used ${formatDateTime(d.lastUsedAt)}` : "never used yet"}
                  </span>
                </div>
                <button className="btn" disabled={busy} onClick={() => setRemoving(d)}>Remove<span className="sr-only"> {d.name}</span></button>
              </li>
            ))}
          </ul>
        )}
        {removing && (
          <div className="ov-confirm" role="group" aria-label="Confirm removing a phone">
            <p>Remove <strong>{removing.name}</strong>? It stops working straight away. To use it again you will need to make a new code.</p>
            <button className="btn btn-danger" disabled={busy} onClick={() => void remove()}>Yes, remove it</button>{" "}
            <button className="btn" onClick={() => setRemoving(null)}>Keep it</button>
          </div>
        )}
        {removed.length > 0 && (
          <details>
            <summary>Removed phones ({removed.length})</summary>
            <ul className="ov-list" aria-label="Removed phones">
              {removed.map((d) => (
                <li key={d.id} className="ov-row ov-removed">
                  <span>{d.name}</span>
                  <span className="muted small">removed {formatDateTime(d.revokedAt ?? "")}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        <p className="muted small">Up to 10 phones. Everything a phone looks at is written to the audit log.</p>
      </div>
    </div>
  );
}
