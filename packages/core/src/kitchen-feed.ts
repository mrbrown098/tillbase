import type { Db } from "./db.js";
import { OrderService, kitchenStatuses, type KitchenStatus, type OrderType } from "./orders.js";

/**
 * The kitchen board a station shows (ADR 0001). Read-mostly: it reads the orders the kitchen still has to make or hand over, and the one
 * thing a station can write is an order's kitchen status. A change counter (`kitchen_events`, filled by triggers on the orders tables)
 * lets a screen ask "has anything changed since N?" cheaply instead of re-reading the board every second.
 *
 * A station with categories chosen (a bar, for example) sees only the lines of those categories, and only the orders that have such a line.
 * A station with none sees everything. Every line has its own status. A station moves only the lines it can see, so a bar marking its
 * drinks "ready" does not mark the kitchen's food ready; the order as a whole is as far along as its least advanced line.
 * A line a station has served leaves its board ("bump"); "recent" lists what it served lately so it can be brought back ("recall").
 * The board never carries customer names, phone numbers, addresses or prices.
 */

export interface KitchenBoardItem {
  /** The order line's id, for marking one line. */
  id: string;
  status: KitchenStatus;
  name: string;
  qty: number;
  variant?: string;
  modifiers: string[];
  options: { name: string; qty: number; mode: "add" | "remove" | "replace" }[];
  components: { slot: string; name: string; variantName: string | null; qty: number }[];
  note: string | null;
}
export interface KitchenBoardTicket {
  orderId: string;
  token: number;
  type: OrderType;
  tableLabel: string | null;
  note: string | null;
  sentAt: string;
  status: KitchenStatus;
  items: KitchenBoardItem[];
}
export interface KitchenBoard {
  /** Follow this: when it grows, the board changed. */
  cursor: number;
  /** The server's clock when this was read, so a screen can show ages without trusting its own clock. */
  serverTime: string;
  tickets: KitchenBoardTicket[];
}

const KEEP_EVENTS = 5_000;
/** How long a served ticket can still be recalled. */
export const RECALL_MINUTES = 30;
const RECALL_LIMIT = 20;

export class KitchenFeed {
  private readonly orders: OrderService;
  constructor(private readonly db: Db, private readonly clock: () => Date = () => new Date()) {
    this.orders = new OrderService(db, "K", clock);
  }

  cursor(): number {
    return (this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM kitchen_events").get() as { n: number }).n;
  }

  /** The categories a station handles; empty means everything. */
  categoriesOf(stationId: string | null): string[] {
    if (!stationId) return [];
    return (this.db.prepare("SELECT category_id FROM station_categories WHERE station_id = ? ORDER BY category_id").all(stationId) as { category_id: string }[]).map((r) => r.category_id);
  }

  setCategories(stationId: string, categoryIds: string[]): string[] {
    const ids = [...new Set(categoryIds.map(String))];
    if (ids.length > 200) throw new Error("Too many categories chosen");
    this.db.transaction(() => {
      if (!this.db.prepare("SELECT 1 FROM stations WHERE id = ? AND removed_at IS NULL").get(stationId)) throw new Error("Station not found");
      for (const id of ids) if (!this.db.prepare("SELECT 1 FROM categories WHERE id = ?").get(id)) throw new Error("One of the categories does not exist");
      this.db.prepare("DELETE FROM station_categories WHERE station_id = ?").run(stationId);
      const ins = this.db.prepare("INSERT INTO station_categories (station_id, category_id) VALUES (?, ?)");
      for (const id of ids) ins.run(stationId, id);
    })();
    return this.categoriesOf(stationId);
  }

  /** What this station still has to make or hand over, oldest first. */
  board(stationId: string | null): KitchenBoard {
    const cursor = this.cursor(); // read first: a change that lands while we read shows up as a higher cursor next time
    const tickets = this.tickets(stationId, this.orders.kitchen(), (i) => i.kitchenStatus !== "served");
    return { cursor, serverTime: this.clock().toISOString(), tickets };
  }

  /** Tickets this station finished lately, newest first, so a bumped ticket can be recalled. */
  recent(stationId: string | null): KitchenBoard {
    const cursor = this.cursor();
    const since = new Date(this.clock().getTime() - RECALL_MINUTES * 60_000).toISOString();
    const ids = (this.db.prepare(
      `SELECT id FROM orders WHERE sent_at IS NOT NULL AND status <> 'cancelled' AND kitchen_status IS NOT NULL
          AND kitchen_changed_at >= ? ORDER BY kitchen_changed_at DESC, rowid DESC LIMIT 100`,
    ).all(since) as { id: string }[]).map((r) => this.orders.get(r.id)!).map((o) => ({ ...o, items: o.items.filter((i) => i.sent) }));
    const all = this.tickets(stationId, ids, (i) => i.kitchenStatus === "served");
    // Only tickets where this station has nothing left to do, so it is a recall and not a duplicate of the board.
    const onBoard = new Set(this.board(stationId).tickets.map((t) => t.orderId));
    const tickets = all.filter((t) => !onBoard.has(t.orderId)).slice(0, RECALL_LIMIT);
    return { cursor, serverTime: this.clock().toISOString(), tickets };
  }

  private tickets(stationId: string | null, orders: ReturnType<OrderService["kitchen"]>, keep: (i: { kitchenStatus: KitchenStatus | null }) => boolean): KitchenBoardTicket[] {
    const cats = new Set(this.categoriesOf(stationId));
    const categoryOf = new Map((this.db.prepare("SELECT id, category_id FROM products").all() as { id: string; category_id: string | null }[]).map((r) => [r.id, r.category_id]));
    const modes = new Map((this.db.prepare("SELECT id, ingredient_mode AS mode FROM option_values").all() as { id: string; mode: "add" | "remove" | "replace" }[]).map((r) => [r.id, r.mode]));
    const out: KitchenBoardTicket[] = [];
    for (const o of orders) {
      const mine = cats.size === 0 ? o.items : o.items.filter((i) => { const c = categoryOf.get(i.productId); return c !== null && c !== undefined && cats.has(c); });
      const lines = mine.filter(keep);
      // A ticket belongs on a screen only while that screen has a line of it left to do (or, for "recent", only lines it finished).
      if (lines.length === 0 || !o.sentAt || !o.kitchenStatus) continue;
      let low = kitchenStatuses.length - 1;
      for (const i of lines) low = Math.min(low, kitchenStatuses.indexOf(i.kitchenStatus ?? o.kitchenStatus));
      out.push({
        orderId: o.id, token: o.token, type: o.type, tableLabel: o.tableLabel, note: o.note, sentAt: o.sentAt, status: kitchenStatuses[low]!,
        items: lines.map((i) => ({
          id: i.id, status: i.kitchenStatus ?? o.kitchenStatus!,
          name: i.name, qty: i.qty, modifiers: i.modifiers.map((m) => m.name), note: i.note,
          ...(i.variantName ? { variant: i.variantName } : {}),
          options: i.options.map((x) => ({ name: x.name, qty: x.qty, mode: modes.get(x.valueId) ?? "add" })),
          components: i.components.map((c) => ({ slot: c.slotName, name: c.name, variantName: c.variantName, qty: c.qtyPerUnit })),
        })),
      });
    }
    return out;
  }

  /** The lines of an order this station may touch: the ones on its board, or (for a recall) the ones it served. */
  private mine(stationId: string | null, orderId: string, which: "board" | "recent"): KitchenBoardTicket | undefined {
    return (which === "board" ? this.board(stationId) : this.recent(stationId)).tickets.find((t) => t.orderId === orderId);
  }

  /**
   * Set every line of a ticket that this station can see to one status. "Set to X" is safe to repeat. A station may only touch lines it
   * can see on its board, so a bar cannot move a kitchen-only line.
   */
  setStatus(stationId: string | null, orderId: string, status: KitchenStatus): { token: number; from: KitchenStatus | null; to: KitchenStatus } {
    if (!kitchenStatuses.includes(status)) throw new Error("Unknown status. Use new, preparing, ready or served");
    const t = this.mine(stationId, orderId, "board");
    if (!t) return this.repeat(stationId, orderId, status);
    this.orders.setItemKitchenStatus(orderId, t.items.map((i) => i.id), status);
    this.prune();
    return { token: t.token, from: t.status, to: status };
  }

  /** Set chosen lines of a ticket. Every line must be one this station can see on its board. */
  setItemStatus(stationId: string | null, orderId: string, itemIds: string[], status: KitchenStatus): { token: number; from: KitchenStatus | null; to: KitchenStatus } {
    if (!kitchenStatuses.includes(status)) throw new Error("Unknown status. Use new, preparing, ready or served");
    const t = this.mine(stationId, orderId, "board");
    const ids = [...new Set(itemIds.map(String))];
    if (!t || ids.length === 0 || ids.some((id) => !t.items.some((i) => i.id === id))) {
      const done = !t && ids.length > 0 && this.alreadyServed(orderId, ids, status);
      if (done) return { token: this.orders.get(orderId)!.token, from: status, to: status };
      throw new Error("That is not on this screen any more. Refresh");
    }
    const from = t.items.filter((i) => ids.includes(i.id)).reduce<KitchenStatus>((lo, i) => (kitchenStatuses.indexOf(i.status) < kitchenStatuses.indexOf(lo) ? i.status : lo), "served");
    this.orders.setItemKitchenStatus(orderId, ids, status);
    this.prune();
    return { token: t.token, from, to: status };
  }

  /** Done with this ticket on this screen: every line it can see becomes "served" and the ticket leaves the board. */
  bump(stationId: string | null, orderId: string): { token: number; from: KitchenStatus | null; to: KitchenStatus } {
    return this.setStatus(stationId, orderId, "served");
  }

  /** Bring a ticket this station served lately back, as "ready" (so the cook sees it again and can mark it served once it is handed over). */
  recall(stationId: string | null, orderId: string): { token: number; from: KitchenStatus | null; to: KitchenStatus } {
    const t = this.mine(stationId, orderId, "recent");
    if (!t) {
      if (this.mine(stationId, orderId, "board")) { const b = this.mine(stationId, orderId, "board")!; return { token: b.token, from: b.status, to: b.status }; } // already back
      throw new Error("That ticket cannot be recalled. It may be too old or still on the board");
    }
    this.orders.setItemKitchenStatus(orderId, t.items.map((i) => i.id), "ready");
    this.prune();
    return { token: t.token, from: "served", to: "ready" };
  }

  private alreadyServed(orderId: string, ids: string[], status: KitchenStatus): boolean {
    if (status !== "served") return false;
    const o = this.orders.get(orderId);
    return !!o && o.status !== "cancelled" && ids.every((id) => o.items.find((i) => i.id === id)?.kitchenStatus === "served");
  }

  private repeat(stationId: string | null, orderId: string, status: KitchenStatus): { token: number; from: KitchenStatus | null; to: KitchenStatus } {
    // A screen that repeats "served" (a slow connection, a double tap) gets the same answer as the first time.
    const o = this.orders.get(orderId);
    if (o && o.status !== "cancelled" && status === "served" && this.mine(stationId, orderId, "recent")) return { token: o.token, from: "served", to: "served" };
    throw new Error("That order is not on this screen any more. Refresh");
  }

  private prune(): void {
    this.db.prepare("DELETE FROM kitchen_events WHERE seq <= (SELECT COALESCE(MAX(seq), 0) FROM kitchen_events) - ?").run(KEEP_EVENTS);
  }
}
