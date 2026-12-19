import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CatalogCategory, ItemCatalog, ProductWithStock, SellType, Variant } from "../../shared/api";
import { api } from "./api";
import { useApp } from "./context";
import { Modal } from "./Modal";
import { plainError } from "./catalog-csv-view";
import {
  categoryTree, draftFromVariant, draftToInput, emptyDraft, filterManagerItems, sellTypeLabels, type CategoryNode, type VariantDraft,
} from "./catalog-manager-model";

type Tab = "items" | "categories";
type View = { name: "list" } | { name: "item"; id: string } | { name: "duplicate"; item: ProductWithStock };

/** Items listed at once. Search and categories narrow the list; this only keeps a very long list from slowing the screen. */
const shownLimit = 200;

/**
 * Manage the menu: groups and subgroups, items (archive, restore, duplicate, which group they sit in) and their sizes.
 * Everything is saved straight away through the catalogue API, which enforces permissions and writes the audit trail.
 */
export function CatalogManager({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const { toast, can, money } = useApp();
  const allowed = can("products.manage");
  const [tab, setTab] = useState<Tab>("items");
  const [view, setView] = useState<View>({ name: "list" });
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [items, setItems] = useState<ProductWithStock[]>([]);
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  /** Every item seen in this window. The item list from the backend has only active items, so an item archived here is
   *  remembered and kept in the list as archived, which lets it be restored. */
  const seen = useRef(new Map<string, ProductWithStock>());
  const tree = useMemo(() => categoryTree(categories), [categories]);
  const pathOf = useMemo(() => new Map(tree.map((n) => [n.category.id, n.path])), [tree]);

  const load = useCallback(async () => {
    try {
      const [cats, all] = await Promise.all([api.listCatalogCategories(true), api.listItems("product")]);
      setCategories(cats);
      const fresh = all.filter((p) => p.kind === "product");
      const ids = new Set(fresh.map((p) => p.id));
      const gone = [...seen.current.values()].filter((p) => !ids.has(p.id)).map((p) => ({ ...p, active: false }));
      for (const p of fresh) seen.current.set(p.id, p);
      setItems([...fresh, ...gone].sort((a, b) => a.name.localeCompare(b.name)));
    } catch (e) {
      setError(plainError((e as Error).message));
    }
  }, []);
  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  /** Run a change, show a plain error if it is refused, then reload the lists. */
  const act = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError("");
    try {
      await work();
      if (done) toast(done);
      onChanged();
      await load();
      return true;
    } catch (e) {
      setError(plainError((e as Error).message));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!allowed) {
    return (
      <Modal title="Catalogue manager" onClose={onClose}>
        <p role="alert">You do not have permission to change the catalogue. Ask the owner or a manager.</p>
        <div className="modal-actions"><button className="btn" onClick={onClose}>Close</button></div>
      </Modal>
    );
  }

  const shown = filterManagerItems(items, categories, { query, categoryId, showArchived });

  return (
    <Modal title="Catalogue manager" onClose={onClose} wide>
      <div className="cm" data-screen="catalog-manager">
        {view.name === "list" && (
          <>
            <div className="seg" role="tablist" aria-label="Catalogue">
              <button role="tab" aria-selected={tab === "items"} className={tab === "items" ? "on" : ""} onClick={() => setTab("items")}>Items</button>
              <button role="tab" aria-selected={tab === "categories"} className={tab === "categories" ? "on" : ""} onClick={() => setTab("categories")}>Groups</button>
            </div>

            {tab === "items" && (
              <>
                <div className="cm-filters">
                  <label className="cm-field">
                    <span>Search</span>
                    <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, SKU or barcode" />
                  </label>
                  <label className="cm-field">
                    <span>Group</span>
                    <select className="input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                      <option value="">All groups</option>
                      <option value="none">No group</option>
                      {tree.map((n) => (
                        <option key={n.category.id} value={n.category.id}>{n.path}{n.category.active ? "" : " (hidden)"}</option>
                      ))}
                    </select>
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
                  </label>
                  {showArchived && <p className="muted small cm-note">Shows items archived since you opened this window, so they can be restored. Older archived items are not listed here yet.</p>}
                </div>
                <p className="muted small" aria-live="polite">{shown.length} {shown.length === 1 ? "item" : "items"}</p>
                <ul className="cm-list" aria-label="Items">
                  {shown.slice(0, shownLimit).map((p) => (
                    <li key={p.id} className={`cm-row${p.active ? "" : " cm-archived"}`}>
                      <div className="cm-main">
                        <strong>{p.name}</strong>
                        <span className="muted small">
                          {p.categoryId ? pathOf.get(p.categoryId) ?? "—" : "No group"} · {money(p.priceMinor)}
                          {!p.active && " · Archived"}
                        </span>
                      </div>
                      <div className="cm-actions">
                        <button className="btn" onClick={() => setView({ name: "item", id: p.id })}>Edit<span className="sr-only"> {p.name}</span></button>
                        {p.active ? (
                          <button className="btn" disabled={busy} onClick={() => void act(() => api.archiveItem(p.id), `${p.name} archived`)}>Archive<span className="sr-only"> {p.name}</span></button>
                        ) : (
                          <button className="btn" disabled={busy} onClick={() => void act(() => api.restoreItem(p.id), `${p.name} restored`)}>Restore<span className="sr-only"> {p.name}</span></button>
                        )}
                        <button className="btn" onClick={() => setView({ name: "duplicate", item: p })}>Duplicate<span className="sr-only"> {p.name}</span></button>
                      </div>
                    </li>
                  ))}
                </ul>
                {shown.length === 0 && <p className="empty">No items match.</p>}
                {shown.length > shownLimit && <p className="muted small">Showing the first {shownLimit}. Search or choose a group to see the rest.</p>}
              </>
            )}

            {tab === "categories" && <Groups tree={tree} busy={busy} act={act} />}
          </>
        )}

        {view.name === "item" && (
          <ItemPanel
            id={view.id}
            tree={tree}
            act={act}
            onBack={() => setView({ name: "list" })}
            setError={setError}
          />
        )}

        {view.name === "duplicate" && (
          <DuplicateForm
            item={view.item}
            busy={busy}
            onBack={() => setView({ name: "list" })}
            onDone={async (name, withVariants, withOptions) => {
              const ok = await act(() => api.duplicateItem(view.item.id, { name, withVariants, withOptions }), "A copy was made");
              if (ok) setView({ name: "list" });
            }}
          />
        )}

        {error && <p className="form-error" role="alert">{error}</p>}
        {view.name === "list" && (
          <div className="modal-actions"><button className="btn btn-primary" onClick={onClose}>Done</button></div>
        )}
      </div>
    </Modal>
  );
}

type Act = (work: () => Promise<unknown>, done?: string) => Promise<boolean>;

function Groups({ tree, busy, act }: { tree: CategoryNode[]; busy: boolean; act: Act }) {
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const tops = tree.filter((n) => n.depth === 0);

  return (
    <>
      <form
        className="cm-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          void act(() => api.saveCatalogCategory({ name: name.trim(), parentId: parentId || null }), "Group added").then((ok) => ok && setName(""));
        }}
      >
        <label className="cm-field">
          <span>New group or subgroup</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="For example Drinks" maxLength={60} />
        </label>
        <label className="cm-field">
          <span>Inside</span>
          <select className="input" value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">Top level (a group)</option>
            {tops.map((n) => (
              <option key={n.category.id} value={n.category.id}>{n.category.name} (as a subgroup)</option>
            ))}
          </select>
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy || !name.trim()}>Add</button>
      </form>

      <ul className="cm-list" aria-label="Groups">
        {tree.map((n) => (
          <li key={n.category.id} className={`cm-row${n.category.active ? "" : " cm-archived"}`} style={{ paddingLeft: `${n.depth * 20 + 8}px` }}>
            {renaming?.id === n.category.id ? (
              <form
                className="cm-rename"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(() => api.saveCatalogCategory({ id: n.category.id, name: renaming.name.trim(), parentId: n.category.parentId }), "Renamed").then((ok) => ok && setRenaming(null));
                }}
              >
                <label className="cm-field">
                  <span className="sr-only">New name for {n.category.name}</span>
                  <input className="input" autoFocus value={renaming.name} onChange={(e) => setRenaming({ id: renaming.id, name: e.target.value })} maxLength={60} />
                </label>
                <button className="btn btn-primary" type="submit" disabled={busy || !renaming.name.trim()}>Save</button>
                <button className="btn" type="button" onClick={() => setRenaming(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <div className="cm-main">
                  <strong>{n.category.name}</strong>
                  <span className="muted small">{n.depth === 0 ? "Group" : "Subgroup"}{n.category.active ? "" : " · Hidden"}</span>
                </div>
                <div className="cm-actions">
                  <button className="btn" onClick={() => setRenaming({ id: n.category.id, name: n.category.name })}>Rename<span className="sr-only"> {n.category.name}</span></button>
                  <button className="btn" disabled={busy} onClick={() => void act(() => api.setCatalogCategoryActive(n.category.id, !n.category.active), n.category.active ? "Group hidden" : "Group shown")}>
                    {n.category.active ? "Hide" : "Show"}<span className="sr-only"> {n.category.name}</span>
                  </button>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
      {tree.length === 0 && <p className="empty">No groups yet. Add one above, for example Drinks.</p>}
      <p className="muted small">Hiding a group takes it off the till; nothing already sold changes, and you can show it again.</p>
    </>
  );
}

function DuplicateForm({ item, busy, onBack, onDone }: { item: ProductWithStock; busy: boolean; onBack: () => void; onDone: (name: string, variants: boolean, options: boolean) => void }) {
  const [name, setName] = useState(`${item.name} copy`);
  const [variants, setVariants] = useState(true);
  const [options, setOptions] = useState(true);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onDone(name.trim(), variants, options);
      }}
    >
      <h3>Duplicate {item.name}</h3>
      <label className="cm-field">
        <span>Name of the copy</span>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
      </label>
      <label className="check"><input type="checkbox" checked={variants} onChange={(e) => setVariants(e.target.checked)} /> Copy its sizes</label>
      <label className="check"><input type="checkbox" checked={options} onChange={(e) => setOptions(e.target.checked)} /> Copy its option groups</label>
      <p className="muted small">The copy starts with no stock and no sales.</p>
      <div className="modal-actions">
        <button className="btn" type="button" onClick={onBack}>Back</button>
        <button className="btn btn-primary" type="submit" disabled={busy || !name.trim()}>Make a copy</button>
      </div>
    </form>
  );
}

function ItemPanel({ id, tree, act, onBack, setError }: { id: string; tree: CategoryNode[]; act: Act; onBack: () => void; setError: (m: string) => void }) {
  const { money } = useApp();
  const [item, setItem] = useState<ProductWithStock | null>(null);
  const [cat, setCat] = useState<ItemCatalog | null>(null);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [draft, setDraft] = useState<VariantDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [all, c, v] = await Promise.all([api.listItems("product"), api.getItemCatalog(id), api.listVariants(id, true)]);
      setItem(all.find((p) => p.id === id) ?? null);
      setCat(c);
      setVariants(v);
    } catch (e) {
      setError(plainError((e as Error).message));
    }
  }, [id, setError]);
  useEffect(() => {
    void reload();
  }, [reload]);

  /** Same as `act`, but also refreshes this panel. */
  const change = async (work: () => Promise<unknown>, done?: string) => {
    const ok = await act(work, done);
    await reload();
    return ok;
  };

  if (!item || !cat) return <p className="muted">Loading…</p>;

  const saveDraft = async () => {
    if (!draft) return;
    const r = draftToInput(id, draft, variants.find((v) => v.id === draft.id));
    if ("error" in r) return setError(r.error);
    setSaving(true);
    const ok = await change(() => api.saveVariant(r.input), draft.id ? "Size saved" : "Size added");
    setSaving(false);
    if (ok) setDraft(null);
  };
  const set = (patch: Partial<VariantDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  return (
    <div className="cm-item">
      <div className="cm-head">
        <button className="btn" onClick={onBack}>← Back to the list</button>
        <h3>{item.name}{!item.active && " (archived)"}</h3>
      </div>

      <section aria-label="About this item" className="cm-section">
        <label className="cm-field">
          <span>Group</span>
          <select className="input" value={item.categoryId ?? ""} onChange={(e) => void change(() => api.updateProduct(id, { categoryId: e.target.value || null }), "Group changed")}>
            <option value="">No group</option>
            {tree.map((n) => (
              <option key={n.category.id} value={n.category.id}>{n.path}{n.category.active ? "" : " (hidden)"}</option>
            ))}
          </select>
        </label>
        <label className="cm-field">
          <span>How it is sold</span>
          <select className="input" value={cat.sellType} onChange={(e) => void change(() => api.saveItemCatalog(id, { sellType: e.target.value as SellType }), "Saved")}>
            {(Object.keys(sellTypeLabels) as SellType[]).map((t) => (
              <option key={t} value={t}>{sellTypeLabels[t]}</option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={cat.available} onChange={(e) => void change(() => api.saveItemCatalog(id, { available: e.target.checked }), e.target.checked ? "On sale again" : "Marked sold out")} />
          Available to sell today
        </label>
        <div className="cm-actions">
          {item.active ? (
            <button className="btn" onClick={() => void change(() => api.archiveItem(id), "Archived")}>Archive this item</button>
          ) : (
            <button className="btn" onClick={() => void change(() => api.restoreItem(id), "Restored")}>Restore this item</button>
          )}
        </div>
      </section>

      <section aria-label="Sizes" className="cm-section">
        <h4>Sizes and choices</h4>
        <p className="muted small">
          Give an item sizes when each one has its own price (Small, Regular, Large). The price on each size is the price at the till.
          {variants.length === 0 && ` This item has none, so it sells at ${money(item.priceMinor)}.`}
        </p>
        <ul className="cm-list" aria-label="Sizes">
          {variants.map((v) => (
            <li key={v.id} className={`cm-row${v.active ? "" : " cm-archived"}`}>
              <div className="cm-main">
                <strong>{v.name}</strong>
                <span className="muted small">
                  {money(v.priceMinor)}{v.sku ? ` · ${v.sku}` : ""}{!v.active ? " · Archived" : !v.available ? " · Sold out" : ""}
                </span>
              </div>
              <div className="cm-actions">
                <button className="btn" onClick={() => setDraft(draftFromVariant(v))}>Edit<span className="sr-only"> {v.name}</span></button>
                {v.active && (
                  <button className="btn" onClick={() => void change(() => api.saveVariant({ id: v.id, productId: id, axes: v.axes, priceMinor: v.priceMinor, available: !v.available }), v.available ? "Marked sold out" : "On sale again")}>
                    {v.available ? "Sold out" : "On sale"}<span className="sr-only"> {v.name}</span>
                  </button>
                )}
                <button className="btn" onClick={() => void change(() => api.setVariantActive(v.id, !v.active), v.active ? "Size archived" : "Size restored")}>
                  {v.active ? "Archive" : "Restore"}<span className="sr-only"> {v.name}</span>
                </button>
              </div>
            </li>
          ))}
        </ul>

        {!draft && <button className="btn" onClick={() => setDraft(emptyDraft())}>Add a size</button>}
        {draft && (
          <form className="cm-draft" aria-label={draft.id ? "Edit size" : "Add a size"} onSubmit={(e) => { e.preventDefault(); void saveDraft(); }}>
            <label className="cm-field"><span>Choice is</span><input className="input" value={draft.axis} onChange={(e) => set({ axis: e.target.value })} maxLength={40} /></label>
            <label className="cm-field"><span>Name</span><input className="input" value={draft.value} onChange={(e) => set({ value: e.target.value })} maxLength={40} placeholder="Large" autoFocus /></label>
            <label className="cm-field"><span>Price</span><input className="input" inputMode="decimal" value={draft.price} onChange={(e) => set({ price: e.target.value })} placeholder="450.00" /></label>
            <label className="cm-field"><span>Cost (optional)</span><input className="input" inputMode="decimal" value={draft.cost} onChange={(e) => set({ cost: e.target.value })} /></label>
            <label className="cm-field"><span>SKU (optional)</span><input className="input" value={draft.sku} onChange={(e) => set({ sku: e.target.value })} maxLength={40} /></label>
            <label className="cm-field"><span>Barcode (optional)</span><input className="input" value={draft.barcode} onChange={(e) => set({ barcode: e.target.value })} maxLength={40} /></label>
            <div className="cm-actions">
              <button className="btn btn-primary" type="submit" disabled={saving}>Save size</button>
              <button className="btn" type="button" onClick={() => setDraft(null)}>Cancel</button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
