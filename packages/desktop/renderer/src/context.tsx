import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { BusinessProfile, Permission, ShopSettings } from "@tillbase/core";
import { formatMoney } from "@tillbase/core/money";
import type { SessionInfo } from "../../shared/api";
import { api } from "./api";
import { setBusinessCalendar } from "./shop-clock";

interface Toast {
  id: number;
  kind: "ok" | "error";
  text: string;
}

interface AppContextValue {
  settings: ShopSettings;
  setSettings: (s: ShopSettings) => void;
  session: SessionInfo;
  setSession: (s: SessionInfo) => void;
  /** The business profile (what kind of business, which parts of the menu show). Null until the signed-in user's profile has loaded. */
  profile: BusinessProfile | null;
  setProfile: (p: BusinessProfile) => void;
  /** Whether the signed-in user may do something. The main process enforces this too. */
  can: (permission: Permission) => boolean;
  money: (minor: number) => string;
  toast: (text: string, kind?: "ok" | "error") => void;
}

const defaults: ShopSettings = {
  storeName: "Tillbase",
  currency: "USD",
  locale: "en-US",
  receiptFooter: "Thank you!",
  receiptWidth: 32,
  businessLogo: "",
  showSponsors: true,
};

const signedOut: SessionInfo = { needsSetup: false, user: null, permissions: [], shift: null };

const Ctx = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp must be used inside AppProvider");
  return v;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<ShopSettings>(defaults);
  const [session, setSession] = useState<SessionInfo>(signedOut);
  const [profile, setProfileState] = useState<BusinessProfile | null>(null);
  // The shop's calendar is set in the same step as the profile, so no screen ever reads a day before it is known.
  const setProfile = useCallback((p: BusinessProfile | null) => {
    setBusinessCalendar(p ? { timeZone: p.timezone, cutoffHour: p.dayCutoffHour } : {});
    setProfileState(p);
  }, []);
  const [ready, setReady] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    Promise.all([api.getSettings(), api.session()])
      .then(([s, sess]) => {
        setSettings(s);
        setSession(sess);
      })
      .catch(() => undefined)
      .finally(() => setReady(true));
  }, []);

  // The profile is read once someone is signed in (the menu and Home follow it).
  const userId = session.user?.id ?? null;
  useEffect(() => {
    if (!userId) {
      setProfile(null);
      return;
    }
    api.getBusinessProfile().then(setProfile).catch(() => undefined);
  }, [userId]);

  const toast = useCallback((text: string, kind: "ok" | "error" = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }].slice(-3));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6000 : 2500);
  }, []);

  const money = useCallback(
    (minor: number) => formatMoney(minor, settings.currency, settings.locale),
    [settings.currency, settings.locale],
  );

  const can = useCallback(
    (permission: Permission) => session.permissions.includes(permission),
    [session.permissions],
  );

  if (!ready) return null;

  return (
    <Ctx.Provider value={{ settings, setSettings, session, setSession, profile, setProfile, can, money, toast }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
