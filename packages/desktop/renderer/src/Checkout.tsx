import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Customer, LoyaltyConfig, PaymentInput, SalePaymentMethod } from "@tillbase/core";
import type { PosCatalog, PosItem, Quote } from "../../shared/api";
import { api } from "./api";
import { useApp } from "./context";
import { CustomerPicker } from "./CustomerPicker";
import { maxPoints, planPayment, pointsEarned, type BillLine } from "./loyalty";
import { minorToInput, parseMoney } from "./format";
import { Modal, ReceiptView, PrintArea } from "./Modal";
import { MAX_REFERENCE, buildPayment, methodLabel, saleMethods, summarizePayments } from "./payments";
import { PrintNotice, usePrinting } from "./printing";
import { ItemList } from "./pos/ItemList";
import { SelectionSheet, type Chosen } from "./pos/SelectionSheet";
import { quoteMessage } from "./pos/errors";
import {
  allQuoted, describeLine, filterItems, findByCode, needsSelection, quoteSignature, selectionKey, toCheckoutLine,
  totalsFromQuotes, unitsInCart, type CartLine,
} from "./pos/model";

export function Checkout({ onOpenShift }: { onOpenShift: () => void }) {
  const { money, toast, session, can } = useApp();
  const shiftOpen = session.shift !== null;
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<PosCatalog | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [choosingItem, setChoosingItem] = useState<PosItem | null>(null);
  const [paying, setPaying] = useState(false);
  // One id per payment attempt: if the same dialog is confirmed twice (a double tap, a retry after a
  // dropped answer) the core returns the sale it already saved instead of selling again.
  const attemptId = useRef<string | null>(null);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [config, setConfig] = useState<LoyaltyConfig | null>(null);
  const [done, setDone] = useState<{ receipt: string; change: number; no: string; saleId: string } | null>(null);
  const printing = usePrinting();
  const autoPrinted = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const refocus = useCallback(() => setTimeout(() => inputRef.current?.focus(), 0), []);

  // If a receipt printer is set up, the receipt prints by itself. If it is off, the sale is already done: a message offers "Print again".
  useEffect(() => {
    if (!done || autoPrinted.current === done.saleId) return;
    autoPrinted.current = done.saleId;
    void printing.run(() => api.printReceipt(done.saleId), { auto: true });
  }, [done, printing.run]);

  // The whole sellable menu, read once and again after each sale (stock changes). Searching and categories work on it
  // in memory, so typing never waits for the database.
  useEffect(() => {
    let cancelled = false;
    api
      .posCatalog()
      .then((c) => !cancelled && setCatalog(c))
      .catch((e: Error) => toast(e.message, "error"));
    return () => {
      cancelled = true;
    };
  }, [toast, done]);

  useEffect(() => {
    api.getLoyalty().then(setConfig).catch(() => undefined);
  }, []);

  const items = catalog?.items ?? [];
  const shown = useMemo(() => filterItems(items, catalog?.categories ?? [], query, categoryId), [items, catalog, query, categoryId]);
  // Only categories that have something to sell are offered as filters.
  const categoryChips = useMemo(() => {
    if (!catalog) return [];
    const used = new Set(items.map((i) => i.categoryId).filter((x): x is string => x !== null));
    const withParents = new Set(used);
    for (const c of catalog.categories) if (used.has(c.id)) for (let p = c.parentId; p; p = catalog.categories.find((x) => x.id === p)?.parentId ?? null) withParents.add(p);
    return catalog.categories.filter((c) => withParents.has(c.id));
  }, [catalog, items]);

  // The price of every line comes from the backend. A line is asked again whenever its quantity or discount changes.
  useEffect(() => {
    for (const l of cart) {
      const sig = quoteSignature(l.qty, l.discountMinor);
      if (l.quoteFor === sig) continue;
      void api
        .quoteItem({
          productId: l.item.id,
          variantId: l.variantId,
          qty: l.qty,
          selections: l.options,
          ...(l.item.bundle ? { components: l.components } : {}),
          ...(l.discountMinor > 0 ? { discount: { kind: "amount" as const, amountMinor: l.discountMinor } } : {}),
        })
        .then((q) => setCart((cur) => cur.map((x) => (x.key === l.key && quoteSignature(x.qty, x.discountMinor) === sig ? { ...x, quote: q, quoteFor: sig, quoteError: null } : x))))
        .catch((e: Error) =>
          setCart((cur) => cur.map((x) => (x.key === l.key && quoteSignature(x.qty, x.discountMinor) === sig ? { ...x, quote: null, quoteFor: sig, quoteError: quoteMessage(e.message) } : x))),
        );
    }
  }, [cart]);

  const totals = useMemo(() => totalsFromQuotes(cart), [cart]);
  const pricing = cart.length > 0 && !allQuoted(cart);
  const cartProblem = cart.find((l) => l.quoteError)?.quoteError ?? null;

  const billLines = useMemo(
    () => (totals ? cart.map((l) => ({ netMinor: l.quote!.netMinor, taxRateBp: l.quote!.taxRateBp })) : []),
    [cart, totals],
  );

  // The latest cart, readable from event handlers without stale closures.
  const cartRef = useRef<CartLine[]>(cart);
  cartRef.current = cart;

  /** Put a chosen item in the sale. The same item with the same choices becomes one line with a bigger quantity. */
  const addLine = useCallback(
    (item: PosItem, chosen: Chosen, quote: Quote | null = null) => {
      if (item.trackStock && unitsInCart(cartRef.current, item.id) + chosen.qty > item.stock) {
        toast(`Only ${item.stock} of ${item.name} in stock`, "error");
        return;
      }
      const key = selectionKey(item.id, chosen.variantId, chosen.options, chosen.components);
      setCart((cur) => {
        const i = cur.findIndex((l) => l.key === key);
        const existing = i >= 0 ? cur[i] : undefined;
        if (existing) {
          const copy = [...cur];
          copy[i] = { ...existing, qty: existing.qty + chosen.qty };
          return copy;
        }
        return [
          ...cur,
          {
            key, item, variantId: chosen.variantId, options: chosen.options, components: chosen.components, qty: chosen.qty, discountMinor: 0,
            quote, quoteFor: quote ? quoteSignature(chosen.qty, 0) : null, quoteError: null,
          },
        ];
      });
    },
    [toast],
  );

  /** One tap adds a plain item; an item with choices opens the selection sheet. */
  const pick = useCallback(
    (item: PosItem, variantId: string | null = null) => {
      if (needsSelection(item) && !(variantId && item.optionGroups.length === 0 && !item.bundle)) {
        setChoosingItem(item);
        return;
      }
      addLine(item, { variantId, options: [], components: [], qty: 1 });
      refocus();
    },
    [addLine, refocus],
  );

  const onEnter = () => {
    const text = query.trim();
    if (!text) return;
    const hit = findByCode(items, text);
    if (hit) {
      pick(hit.item, hit.variantId);
      setQuery("");
    } else if (shown.length === 1 && shown[0]) {
      pick(shown[0]);
      setQuery("");
    } else if (shown.length === 0) {
      toast(`No product found for "${text}"`, "error");
    }
  };

  const setQty = (key: string, qty: number) => {
    const line = cart.find((l) => l.key === key);
    if (!line) return;
    const others = unitsInCart(cart, line.item.id) - line.qty;
    if (qty > 0 && line.item.trackStock && others + qty > line.item.stock) {
      toast(`Only ${line.item.stock} of ${line.item.name} in stock`, "error");
      return;
    }
    setCart((cur) => cur.flatMap((l) => (l.key !== key ? [l] : qty <= 0 ? [] : [{ ...l, qty }])));
  };

  const setDiscount = (key: string, text: string) => {
    const minor = text.trim() === "" ? 0 : parseMoney(text);
    if (minor === null) return;
    // The backend checks the discount against the price of the line (DISCOUNT_TOO_LARGE) and says so.
    setCart((cur) => cur.map((l) => (l.key === key ? { ...l, discountMinor: minor } : l)));
  };

  const finish = async (payments: PaymentInput[], loyalty: { redeemPoints: number; walletMinor: number; onAccountMinor: number }) => {
    try {
      const { sale, receipt } = await api.checkout({
        lines: cart.map(toCheckoutLine),
        payments,
        ...(attemptId.current ? { requestId: attemptId.current } : {}),
        ...(customer ? { customerId: customer.id, redeemPoints: loyalty.redeemPoints, walletMinor: loyalty.walletMinor, onAccountMinor: loyalty.onAccountMinor } : {}),
      });
      attemptId.current = null;
      setCart([]);
      setCustomer(null);
      setPaying(false);
      setQuery("");
      setDone({ receipt, change: sale.changeMinor, no: sale.receiptNo, saleId: sale.id });
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  return (
    <div className="checkout">
      <section className="catalog">
        {!shiftOpen && (
          <div className="banner" role="alert">
            <span>No shift is open, so you cannot sell yet.</span>
            <button className="btn btn-primary" onClick={onOpenShift}>
              Open a shift
            </button>
          </div>
        )}
        <input
          ref={inputRef}
          className="scan"
          autoFocus
          placeholder="Scan barcode or type a product name, then press Enter"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void onEnter();
          }}
          aria-label="Scan barcode or search products"
        />
        {categoryChips.length > 0 && (
          <div className="pos-cats" role="group" aria-label="Categories">
            <button type="button" className={`pos-chip${categoryId === null ? " on" : ""}`} aria-pressed={categoryId === null} onClick={() => setCategoryId(null)}>
              All
            </button>
            {categoryChips.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`pos-chip${categoryId === c.id ? " on" : ""}`}
                aria-pressed={categoryId === c.id}
                onClick={() => setCategoryId(categoryId === c.id ? null : c.id)}
              >
                {c.parentId ? "› " : ""}
                {c.name}
              </button>
            ))}
          </div>
        )}
        {catalog && shown.length === 0 ? (
          <p className="empty">{query || categoryId ? "No matching items." : "Nothing to sell yet. Add items on the Menu and stock screen."}</p>
        ) : (
          <ItemList items={shown} money={money} disabled={!shiftOpen} onPick={(i) => pick(i)} />
        )}
      </section>

      <aside className="cart" aria-label="Current sale">
        <h2>Current sale</h2>
        <CustomerBar
          customer={customer}
          earnHint={customer && config && totals ? pointsEarned(totals.subtotal - totals.discount, config.spendPerPointMinor) : 0}
          onChoose={() => setChoosing(true)}
          onClear={() => setCustomer(null)}
        />
        <div className="cart-lines">
          {cart.length === 0 && <p className="empty">Scan or tap a product to begin.</p>}
          {cart.map((l) => {
            const q = l.quote;
            const stale = l.quoteFor !== quoteSignature(l.qty, l.discountMinor);
            const notes = describeLine(l);
            return (
              <div className="cart-line" key={l.key}>
                <div className="cart-line-top">
                  <span className="cart-name">{l.item.name}</span>
                  <span className="cart-total">{q && !stale ? money(q.totalMinor) : l.quoteError ? "—" : "…"}</span>
                </div>
                {notes.length > 0 && <ul className="cart-notes" aria-label={`Choices for ${l.item.name}`}>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
                {l.quoteError && <p className="error-text small" role="alert">{l.quoteError}</p>}
                <div className="cart-line-bottom">
                  <div className="stepper">
                    <button className="btn" aria-label={`Decrease ${l.item.name}`} onClick={() => setQty(l.key, l.qty - 1)}>
                      −
                    </button>
                    <span className="qty">{l.qty}</span>
                    <button className="btn" aria-label={`Increase ${l.item.name}`} onClick={() => setQty(l.key, l.qty + 1)}>
                      +
                    </button>
                  </div>
                  {q && !stale && <span className="muted">× {money(q.unitPriceMinor)}</span>}
                  {can("discount") && (
                    <label className="disc">
                      Disc
                      <input
                        inputMode="decimal"
                        defaultValue={l.discountMinor ? minorToInput(l.discountMinor) : ""}
                        placeholder="0.00"
                        onBlur={(e) => setDiscount(l.key, e.target.value)}
                        aria-label={`Discount for ${l.item.name}`}
                      />
                    </label>
                  )}
                  <button className="btn btn-ghost" aria-label={`Remove ${l.item.name}`} onClick={() => setQty(l.key, 0)}>
                    ✕
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {cartProblem && cart.length > 0 && <p className="error-text" role="alert">{cartProblem}</p>}
        <dl className="totals">
          <div>
            <dt>Subtotal</dt>
            <dd>{totals ? money(totals.subtotal) : "…"}</dd>
          </div>
          {totals && totals.discount > 0 && (
            <div>
              <dt>Discount</dt>
              <dd>−{money(totals.discount)}</dd>
            </div>
          )}
          {totals && totals.tax > 0 && (
            <div>
              <dt>Tax</dt>
              <dd>{money(totals.tax)}</dd>
            </div>
          )}
          <div className="grand">
            <dt>Total</dt>
            <dd>{totals ? money(totals.total) : "…"}</dd>
          </div>
        </dl>

        <div className="cart-actions">
          <button
            className="btn"
            disabled={cart.length === 0}
            onClick={() => {
              setCart([]);
              refocus();
            }}
          >
            Clear
          </button>
          <button
            className="btn btn-primary btn-lg"
            disabled={cart.length === 0 || !shiftOpen || totals === null}
            onClick={() => {
              attemptId.current = crypto.randomUUID();
              setPaying(true);
            }}
          >
            {pricing ? "Pricing…" : `Pay ${totals && cart.length > 0 ? money(totals.total) : ""}`}
          </button>
        </div>
      </aside>

      {choosing && (
        <CustomerPicker
          onClose={() => {
            setChoosing(false);
            refocus();
          }}
          onPick={(c) => {
            setCustomer(c);
            setChoosing(false);
            refocus();
          }}
        />
      )}

      {choosingItem && (
        <SelectionSheet
          item={choosingItem}
          money={money}
          maxQty={choosingItem.trackStock ? Math.max(0, choosingItem.stock - unitsInCart(cart, choosingItem.id)) : null}
          onClose={() => {
            setChoosingItem(null);
            refocus();
          }}
          onAdd={(chosen, quote) => {
            addLine(choosingItem, chosen, quote);
            setChoosingItem(null);
            refocus();
          }}
        />
      )}

      {paying && totals && (
        <PayModal
          lines={billLines}
          extraMinor={0}
          customer={customer}
          config={config}
          onClose={() => {
            setPaying(false);
            refocus();
          }}
          onConfirm={finish}
        />
      )}

      {done && (
        <Modal
          title={`Sale complete · ${done.no}`}
          onClose={() => {
            setDone(null);
            refocus();
          }}
        >
          {done.change > 0 && (
            <p className="change-due">
              Change due: <strong>{money(done.change)}</strong>
            </p>
          )}
          <ReceiptView text={done.receipt} />
          <PrintNotice notice={printing.notice} busy={printing.busy} onSystem={printing.useSystemWindow} onDismiss={printing.dismiss} />
          <div className="modal-actions">
            <button className="btn" disabled={printing.busy} onClick={() => void printing.run(() => api.printReceipt(done.saleId))}>
              Print receipt
            </button>
            <button
              className="btn btn-primary"
              autoFocus
              onClick={() => {
                setDone(null);
                refocus();
              }}
            >
              New sale
            </button>
          </div>
          <PrintArea text={done.receipt} />
        </Modal>
      )}
    </div>
  );
}

/**
 * Take payment. The common case stays fast: one method, exact cash or card is a single tap
 * (the amount is already filled in, and Enter completes). "Split payment" opens the longer view,
 * where cash, card and other can be added one by one until nothing remains.
 */
function PayInner({
  total,
  header,
  blocked,
  onClose,
  onConfirm,
}: {
  total: number;
  header: ReactNode;
  /** True while something above (such as the points entered) is wrong, so the sale cannot be completed. */
  blocked: boolean;
  onClose: () => void;
  onConfirm: (payments: PaymentInput[]) => Promise<void>;
}) {
  const { money } = useApp();
  const [split, setSplit] = useState(false);
  const [method, setMethod] = useState<SalePaymentMethod>("cash");
  const [reference, setReference] = useState("");
  const [text, setText] = useState(minorToInput(total));
  const [added, setAdded] = useState<PaymentInput[]>([]);
  const [busy, setBusy] = useState(false);

  // Using points or the wallet changes what is left to pay: start the amounts again from the new figure.
  const lastTotal = useRef(total);
  useEffect(() => {
    if (lastTotal.current === total) return;
    lastTotal.current = total;
    setText(minorToInput(total));
    setAdded([]);
    setSplit(false);
    setMethod("cash");
    setReference("");
  }, [total]);

  // ---- one payment ----
  const tendered = method === "cash" ? parseMoney(text) : total;
  const short = tendered !== null && tendered < total;
  const valid = tendered !== null && !short;
  const change = valid && method === "cash" ? tendered - total : 0;

  const quick = useMemo(() => {
    const steps = [5, 10, 20, 50, 100, 500, 1000, 5000].map((n) => n * 100);
    const above = steps.filter((s) => s >= total);
    const next = above.slice(0, 3);
    return [total, ...next.filter((n) => n !== total)];
  }, [total]);

  // ---- several payments ----
  const summary = summarizePayments(total, added);
  const amount = parseMoney(text);
  const canAdd = amount !== null && amount > 0 && summary.remainingMinor > 0;

  const send = async (payments: PaymentInput[]) => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm(payments);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (blocked) return;
    if (split) {
      if (summary.ok) await send(added);
      return;
    }
    if (total === 0) {
      await send([]);
      return;
    }
    if (!valid || tendered === null) return;
    await send([buildPayment(method, tendered, reference)]);
  };

  const startSplit = () => {
    setSplit(true);
    setMethod("cash");
    setReference("");
    setText(minorToInput(total));
  };
  const backToOne = () => {
    setSplit(false);
    setAdded([]);
    setMethod("cash");
    setReference("");
    setText(minorToInput(total));
  };
  const addPayment = () => {
    if (!canAdd || amount === null) return;
    const next = [...added, buildPayment(method, amount, reference)];
    setAdded(next);
    setReference("");
    const left = summarizePayments(total, next).remainingMinor;
    setText(left > 0 ? minorToInput(left) : "");
  };
  const removePayment = (index: number) => {
    const next = added.filter((_, i) => i !== index);
    setAdded(next);
    const left = summarizePayments(total, next).remainingMinor;
    setText(left > 0 ? minorToInput(left) : "");
  };

  const referenceField = method === "bank_transfer" && (
    <label className="field">
      Reference (optional)
      <input
        value={reference}
        maxLength={MAX_REFERENCE}
        placeholder="Transaction number or note"
        autoComplete="off"
        onChange={(e) => setReference(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") split ? addPayment() : void submit();
        }}
      />
    </label>
  );

  const methodButtons = (
    <div className="methods" role="group" aria-label="Payment method">
      {saleMethods.map((m) => (
        <button
          key={m}
          className={`btn btn-lg${method === m ? " btn-primary" : ""}`}
          aria-pressed={method === m}
          onClick={() => {
            setMethod(m);
            if (m !== "bank_transfer") setReference("");
            if (split && m !== method) setText(summary.remainingMinor > 0 ? minorToInput(summary.remainingMinor) : "");
          }}
        >
          {methodLabel[m]}
        </button>
      ))}
    </div>
  );

  if (split) {
    return (
      <Modal title={`Split payment · ${money(total)}`} onClose={onClose}>
        {header}
        <dl className="split-summary">
          <div>
            <dt>Total</dt>
            <dd>{money(total)}</dd>
          </div>
          <div>
            <dt>Paid so far</dt>
            <dd>{money(summary.paidMinor)}</dd>
          </div>
          <div className={summary.problem ? "split-problem" : summary.remainingMinor > 0 ? "split-remaining" : "split-covered"}>
            <dt>Remaining</dt>
            <dd>{money(summary.remainingMinor)}</dd>
          </div>
        </dl>

        {added.length > 0 && (
          <ul className="split-list" aria-label="Payments added">
            {added.map((p, i) => (
              <li key={i}>
                <span>
                  {methodLabel[p.method]}
                  {p.reference ? <span className="muted small"> · ref {p.reference}</span> : null}
                </span>
                <strong>{money(p.amountMinor)}</strong>
                <button className="btn btn-ghost" aria-label={`Remove ${methodLabel[p.method]} payment of ${money(p.amountMinor)}`} onClick={() => removePayment(i)}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}

        {summary.remainingMinor > 0 && (
          <>
            {methodButtons}
            <label className="field">
              Amount
              <input
                autoFocus
                inputMode="decimal"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") addPayment();
                }}
              />
            </label>
            {referenceField}
            <div className="quick">
              <button className="btn btn-lg" disabled={!canAdd} onClick={addPayment}>
                Add {methodLabel[method].toLowerCase()} payment
              </button>
            </div>
          </>
        )}

        <p className={`pay-status${summary.problem ? " bad" : ""}`} role={summary.problem ? "alert" : undefined}>
          {summary.problem ??
            (summary.remainingMinor > 0
              ? amount === null && text.trim() !== ""
                ? "Enter a valid amount"
                : `Still to pay: ${money(summary.remainingMinor)}`
              : summary.changeMinor > 0
                ? `Covered. Change due: ${money(summary.changeMinor)}`
                : "Covered. Ready to complete.")}
        </p>

        <div className="modal-actions">
          <button className="btn" onClick={backToOne}>
            Single payment
          </button>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary btn-lg" disabled={!summary.ok || busy || blocked} onClick={() => void submit()}>
            Complete sale
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Take payment · ${money(total)}`} onClose={onClose}>
      {header}
      {total === 0 ? (
        <p className="pay-status">Nothing to pay now. Points, wallet and account cover the whole bill.</p>
      ) : (
        methodButtons
      )}

      {total === 0 ? null : method === "cash" ? (
        <>
          <label className="field">
            Amount received
            <input
              autoFocus
              inputMode="decimal"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
              }}
            />
          </label>
          <div className="quick">
            {quick.map((q) => (
              <button key={q} className="btn" onClick={() => setText(minorToInput(q))}>
                {q === total ? "Exact" : money(q)}
              </button>
            ))}
          </div>
          <p className={`pay-status${short || tendered === null ? " bad" : ""}`}>
            {tendered === null
              ? "Enter a valid amount"
              : short
                ? `Short by ${money(total - tendered)}`
                : `Change due: ${money(change)}`}
          </p>
        </>
      ) : (
        <>
          <p className="muted">
            {method === "card"
              ? `Charge ${money(total)} on the card terminal, then confirm.`
              : method === "bank_transfer"
                ? `Check that ${money(total)} has reached the shop's account, then confirm.`
                : `Record ${money(total)} as paid by another method, then confirm.`}
          </p>
          {referenceField}
        </>
      )}

      <div className="modal-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        {total > 0 && (
          <button className="btn" onClick={startSplit}>
            Split payment
          </button>
        )}
        <button className="btn btn-primary btn-lg" disabled={(total > 0 && !valid) || busy || blocked} onClick={() => void submit()}>
          {total === 0 || method === "cash"
            ? "Complete sale"
            : method === "card"
              ? "Card approved — complete sale"
              : method === "bank_transfer"
                ? "Transfer received — complete sale"
                : "Complete sale"}
        </button>
      </div>
    </Modal>
  );
}

/** The customer on the current sale: who they are, what they have, and what this sale will earn. */
export function CustomerBar({
  customer,
  earnHint,
  onChoose,
  onClear,
}: {
  customer: { name: string; phone: string | null; points: number; walletMinor: number; owedMinor: number } | null;
  earnHint: number;
  onChoose: () => void;
  onClear: () => void;
}) {
  const { money } = useApp();
  if (!customer) {
    return (
      <button className="btn customer-add" onClick={onChoose}>
        + Add customer
      </button>
    );
  }
  return (
    <div className="customer-chip" aria-label="Customer on this sale">
      <div>
        <strong>{customer.name}</strong>
        <span className="muted small">
          {customer.points} point{customer.points === 1 ? "" : "s"}
          {customer.walletMinor > 0 ? ` · wallet ${money(customer.walletMinor)}` : ""}
          {customer.owedMinor > 0 ? ` · owes ${money(customer.owedMinor)}` : ""}
          {earnHint > 0 ? ` · earns ${earnHint}` : ""}
        </span>
      </div>
      <button className="btn btn-ghost" aria-label={`Remove customer ${customer.name}`} onClick={onClear}>
        ✕
      </button>
    </div>
  );
}

/**
 * Take payment for a bill. If a customer is on the sale, they can use points as a discount and
 * spend their wallet first; the person then pays only what is left.
 */
export function PayModal({
  lines,
  extraMinor,
  customer,
  config,
  onClose,
  onConfirm,
}: {
  lines: BillLine[];
  /** Untaxed charges that points cannot reduce, such as a delivery fee. */
  extraMinor: number;
  customer: { name: string; points: number; walletMinor: number; owedMinor: number; creditLimitMinor: number | null } | null;
  config: LoyaltyConfig | null;
  onClose: () => void;
  onConfirm: (payments: PaymentInput[], loyalty: { redeemPoints: number; walletMinor: number; onAccountMinor: number }) => Promise<void>;
}) {
  const { money, can } = useApp();
  const value = config?.pointValueMinor ?? 0;
  const items = lines.reduce((s, l) => s + l.netMinor, 0);
  const most = customer ? maxPoints(customer.points, items, value) : 0;
  const [pointsText, setPointsText] = useState("");
  const [useWallet, setUseWallet] = useState(false);
  const [onAccount, setOnAccount] = useState(false);
  const [accountText, setAccountText] = useState("");

  const typed = pointsText.trim() === "" ? 0 : Number(pointsText);
  const pointsValid = Number.isInteger(typed) && typed >= 0 && typed <= most;
  const redeem = pointsValid ? typed : 0;
  const plan = planPayment({
    lines,
    extraMinor,
    redeemPoints: redeem,
    pointValueMinor: value,
    useWallet,
    walletBalanceMinor: customer?.walletMinor ?? 0,
  });

  const pointsProblem = pointsValid
    ? null
    : !Number.isInteger(typed) || typed < 0
      ? "Enter a whole number of points"
      : customer && typed > customer.points
        ? `${customer.name} only has ${customer.points} point${customer.points === 1 ? "" : "s"}`
        : `Points can only pay for the items. The most here is ${most}`;

  // Khata: put some or all of what is left on the customer's account. Leaving the amount empty means all of it.
  const canAccount = !!customer && can("khata.use");
  const typedAccount = accountText.trim() === "" ? plan.dueMinor : parseMoney(accountText);
  const accountMinor = onAccount && typedAccount !== null ? Math.min(typedAccount, plan.dueMinor) : 0;
  const room = customer && customer.creditLimitMinor !== null ? Math.max(0, customer.creditLimitMinor - customer.owedMinor) : null;
  const accountProblem = !onAccount
    ? null
    : typedAccount === null || typedAccount < 0
      ? "Enter the amount to put on account, like 150 or 99.50"
      : typedAccount > plan.dueMinor
        ? `That is more than what is left to pay (${money(plan.dueMinor)})`
        : room !== null && typedAccount > room
          ? room === 0
            ? `${customer!.name} is at their credit limit and needs to pay something back first`
            : `Over their credit limit. The most you can put on account is ${money(room)}`
          : null;
  // While the account amount is wrong, show the normal payment screen (blocked) rather than "nothing to pay".
  const payNow = plan.dueMinor - (accountProblem ? 0 : accountMinor);

  const showLoyalty = !!customer && (most > 0 || customer.walletMinor > 0 || canAccount);
  const header = showLoyalty && customer && (
    <div className="loyalty-box" aria-label="Points and wallet">
      <p>
        <strong>{customer.name}</strong>
        <span className="muted small">
          {" "}· {customer.points} point{customer.points === 1 ? "" : "s"}
          {customer.walletMinor > 0 ? ` · wallet ${money(customer.walletMinor)}` : ""}
        </span>
      </p>
      {most > 0 && (
        <div className="loyalty-row">
          <label className="field">
            Points to use (up to {most}, {money(value)} each)
            <input
              inputMode="numeric"
              value={pointsText}
              placeholder="0"
              onChange={(e) => setPointsText(e.target.value)}
              aria-invalid={!pointsValid}
            />
          </label>
          <button className="btn" onClick={() => setPointsText(String(most))}>
            Use {most}
          </button>
        </div>
      )}
      {pointsProblem && (
        <p className="form-error" role="alert">
          {pointsProblem}
        </p>
      )}
      {customer.walletMinor > 0 && (
        <label className="check">
          <input type="checkbox" checked={useWallet} onChange={(e) => setUseWallet(e.target.checked)} />
          Use wallet ({money(Math.min(customer.walletMinor, plan.payableMinor))} of {money(customer.walletMinor)})
        </label>
      )}
      {canAccount && customer && (
        <div className="account-box">
          <label className="check">
            <input
              type="checkbox"
              checked={onAccount}
              onChange={(e) => {
                setOnAccount(e.target.checked);
                setAccountText("");
              }}
            />
            Put on account (pay later)
          </label>
          <p className="muted small">
            {customer.owedMinor > 0 ? `${customer.name} owes ${money(customer.owedMinor)} now. ` : `${customer.name} owes nothing now. `}
            {customer.creditLimitMinor !== null ? `Limit ${money(customer.creditLimitMinor)}.` : "No limit set."}
          </p>
          {onAccount && (
            <label className="field">
              Amount on account (leave empty for all {money(plan.dueMinor)})
              <input inputMode="decimal" value={accountText} placeholder={minorToInput(plan.dueMinor)} onChange={(e) => setAccountText(e.target.value)} aria-invalid={!!accountProblem} />
            </label>
          )}
          {accountProblem && (
            <p className="form-error" role="alert">
              {accountProblem}
            </p>
          )}
          {onAccount && !accountProblem && accountMinor > 0 && (
            <p className="muted small">
              {money(accountMinor)} goes on account. They will owe {money(customer.owedMinor + accountMinor)}.
              {payNow > 0 ? ` Pay ${money(payNow)} now.` : ""}
            </p>
          )}
        </div>
      )}
      {(plan.discountMinor > 0 || plan.walletMinor > 0) && (
        <p className="muted small">
          {plan.discountMinor > 0 && `Points take ${money(plan.discountMinor)} off. `}
          {plan.walletMinor > 0 && `Wallet pays ${money(plan.walletMinor)}. `}
          Bill {money(plan.payableMinor)}, still to pay {money(plan.dueMinor)}.
        </p>
      )}
    </div>
  );

  return (
    <PayInner
      total={payNow}
      header={header}
      blocked={!pointsValid || !!accountProblem}
      onClose={onClose}
      onConfirm={async (payments) => {
        await onConfirm(payments, { redeemPoints: redeem, walletMinor: plan.walletMinor, onAccountMinor: accountMinor });
      }}
    />
  );
}
