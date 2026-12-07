import { useEffect, useMemo, useRef, useState } from "react";
import type { BundlePick, PosItem, Quote, QuoteSelection } from "../../../shared/api";
import { errorCodeOf } from "../../../shared/api";
import { api } from "../api";
import { Modal } from "../Modal";
import { quoteMessage } from "./errors";
import { canAddValue, groupRule, stillNeeded } from "./model";

/** Codes that only mean "you have not finished choosing". They are hints, not errors. */
const GUIDANCE = new Set(["VARIANT_REQUIRED", "OPTION_REQUIRED", "OPTION_MIN", "BUNDLE_SLOT_REQUIRED"]);

export interface Chosen {
  variantId: string | null;
  options: QuoteSelection[];
  components: BundlePick[];
  qty: number;
}

/**
 * Choose a size or type, options and the parts of a deal for one item. The price at the bottom is the backend's
 * quote for exactly what is chosen; nothing on this sheet adds prices up.
 */
export function SelectionSheet({
  item,
  money,
  maxQty,
  onAdd,
  onClose,
}: {
  item: PosItem;
  money: (minor: number) => string;
  /** The most that may still be added (stock), or null for no limit. */
  maxQty: number | null;
  onAdd: (chosen: Chosen, quote: Quote) => void;
  onClose: () => void;
}) {
  const onlyVariant = item.variants.filter((v) => v.available);
  const [variantId, setVariantId] = useState<string | null>(onlyVariant.length === 1 && item.variants.length === 1 ? onlyVariant[0]!.id : null);
  const [options, setOptions] = useState<QuoteSelection[]>([]);
  const [components, setComponents] = useState<BundlePick[]>(
    () =>
      (item.bundle?.slots ?? []).flatMap((s) => {
        const d = s.choices.find((c) => c.isDefault && c.available);
        return d ? [{ slotId: s.id, choiceId: d.id }] : [];
      }),
  );
  const [qty, setQty] = useState(1);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [problem, setProblem] = useState<{ text: string; hint: boolean } | null>(null);
  const [asking, setAsking] = useState(false);
  const latest = useRef(0);

  // Ask the backend for the price whenever the choices change.
  useEffect(() => {
    const n = ++latest.current;
    setAsking(true);
    const t = setTimeout(() => {
      api
        .quoteItem({ productId: item.id, variantId, qty, selections: options, ...(item.bundle ? { components } : {}) })
        .then((q) => {
          if (n !== latest.current) return;
          setQuote(q);
          setProblem(null);
          setAsking(false);
        })
        .catch((e: Error) => {
          if (n !== latest.current) return;
          setQuote(null);
          const code = errorCodeOf(e.message.replace(/^Error: /, ""));
          setProblem({ text: quoteMessage(e.message), hint: code !== null && GUIDANCE.has(code) });
          setAsking(false);
        });
    }, 60);
    return () => clearTimeout(t);
  }, [item.id, item.bundle, variantId, options, components, qty]);

  const toggle = (groupId: string, valueId: string, mode: "single" | "multiple") => {
    setOptions((cur) => {
      const has = cur.some((s) => s.groupId === groupId && s.valueId === valueId);
      if (mode === "single") return has ? cur.filter((s) => s.groupId !== groupId) : [...cur.filter((s) => s.groupId !== groupId), { groupId, valueId }];
      return has ? cur.filter((s) => !(s.groupId === groupId && s.valueId === valueId)) : [...cur, { groupId, valueId }];
    });
  };

  const missing = useMemo(() => item.optionGroups.filter((g) => stillNeeded(g, options) > 0).length, [item.optionGroups, options]);
  const ready = quote !== null && problem === null && !asking;

  return (
    <Modal title={item.name} onClose={onClose} wide>
      <div className="sheet">
        {item.variants.length > 0 && (
          <fieldset className="sheet-group">
            <legend>
              Size or type <span className="rule rule-required">Required · choose 1</span>
            </legend>
            <div className="choices" role="radiogroup" aria-label="Size or type">
              {item.variants.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  role="radio"
                  aria-checked={variantId === v.id}
                  className={`choice${variantId === v.id ? " on" : ""}`}
                  disabled={!v.available}
                  onClick={() => setVariantId(v.id)}
                >
                  <span>{v.name}</span>
                  <span className="choice-price">{v.available ? money(v.priceMinor) : v.unavailableReason ? cap(v.unavailableReason) : "Sold out"}</span>
                </button>
              ))}
            </div>
          </fieldset>
        )}

        {item.optionGroups.map((g) => {
          const need = stillNeeded(g, options);
          return (
            <fieldset key={g.id} className="sheet-group">
              <legend>
                {g.name} <span className={`rule${g.required || g.minSelect > 0 ? " rule-required" : ""}`}>{groupRule(g)}</span>
                {need > 0 && <span className="rule-need"> · {need} more needed</span>}
              </legend>
              <div className="choices" role={g.mode === "single" ? "radiogroup" : "group"} aria-label={g.name}>
                {g.values.map((v) => {
                  const on = options.some((s) => s.groupId === g.id && s.valueId === v.id);
                  const blocked = !v.available || (!on && g.mode === "multiple" && !canAddValue(g, options));
                  return (
                    <button
                      key={v.id}
                      type="button"
                      role={g.mode === "single" ? "radio" : "checkbox"}
                      aria-checked={on}
                      className={`choice${on ? " on" : ""}`}
                      disabled={blocked}
                      onClick={() => toggle(g.id, v.id, g.mode)}
                    >
                      <span>{v.name}</span>
                      <span className="choice-price">{!v.available ? "Sold out" : v.priceDeltaMinor === 0 ? "Free" : `${v.priceDeltaMinor > 0 ? "+" : "−"}${money(Math.abs(v.priceDeltaMinor))}`}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          );
        })}

        {(item.bundle?.slots ?? []).map((s) => {
          const picked = components.find((p) => p.slotId === s.id)?.choiceId ?? null;
          return (
            <fieldset key={s.id} className="sheet-group">
              <legend>
                {s.name} <span className="rule rule-required">Required · choose 1</span>
              </legend>
              <div className="choices" role="radiogroup" aria-label={s.name}>
                {s.choices.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={picked === c.id}
                    className={`choice${picked === c.id ? " on" : ""}`}
                    disabled={!c.available}
                    onClick={() => setComponents((cur) => [...cur.filter((p) => p.slotId !== s.id), { slotId: s.id, choiceId: c.id }])}
                  >
                    <span>{c.name}</span>
                    <span className="choice-price">{!c.available ? "Sold out" : c.upchargeMinor > 0 ? `+${money(c.upchargeMinor)}` : "Included"}</span>
                  </button>
                ))}
              </div>
            </fieldset>
          );
        })}

        <div className="sheet-qty">
          <span id="sheet-qty-label">How many</span>
          <div className="stepper" role="group" aria-labelledby="sheet-qty-label">
            <button type="button" className="btn btn-big" aria-label="One fewer" disabled={qty <= 1} onClick={() => setQty((q) => Math.max(1, q - 1))}>
              −
            </button>
            <output className="qty" aria-live="polite">
              {qty}
            </output>
            <button type="button" className="btn btn-big" aria-label="One more" disabled={maxQty !== null && qty >= maxQty} onClick={() => setQty((q) => q + 1)}>
              +
            </button>
          </div>
        </div>

        <div className="sheet-quote" aria-live="polite">
          {problem ? (
            <p className={problem.hint ? "hint" : "error-text"} role={problem.hint ? undefined : "alert"}>
              {problem.hint && missing > 0 ? `Choose ${missing === 1 ? "the missing option" : `${missing} more required options`} to see the price.` : problem.text}
            </p>
          ) : quote ? (
            <>
              <ul className="breakdown">
                {quote.breakdown
                  .filter((b) => b.kind !== "tax" || b.amountMinor !== 0)
                  .map((b, i) => (
                    <li key={i}>
                      <span>{b.label}</span>
                      <span>{b.amountMinor < 0 ? "−" : ""}{money(Math.abs(b.amountMinor))}</span>
                    </li>
                  ))}
              </ul>
              <p className="quote-total">
                <span>Total{qty > 1 ? ` for ${qty}` : ""}</span>
                <strong>{money(quote.totalMinor)}</strong>
              </p>
            </>
          ) : (
            <p className="muted">Getting the price…</p>
          )}
        </div>

        <div className="sheet-actions">
          <button type="button" className="btn btn-big" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary btn-big"
            disabled={!ready}
            onClick={() => quote && onAdd({ variantId, options, components, qty }, quote)}
          >
            {ready ? `Add to sale · ${money(quote!.totalMinor)}` : "Add to sale"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const cap = (s: string) => (s === "" ? s : s[0]!.toUpperCase() + s.slice(1));
