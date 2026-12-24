import type { Db } from "./db.js";
import { OrderService, kitchenStatuses, type KitchenStatus, type OrderType } from "./orders.js";

/**
 * The kitchen board a station shows (ADR 0001). Read-mostly: it reads the orders the kitchen still has to make or hand over, and the one
 * thing a station can write is an order's kitchen status. A change counter (`kitchen_events`, filled by triggers on the orders tables)
 * lets a screen ask "has anything changed since N?" cheaply instead of re-reading the board every second.
 *
 * A station with categories chosen (a bar, for example) sees only the lines of those categories, and only the orders that have such a line.
 * A station with none sees everything. The status belongs to the whole order, so "ready" set on any station marks the whole order ready.
 * The board never carries customer names, phone numbers, addresses or prices.
 */

export interface KitchenBoardItem {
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
    const cats = new Set(this.categoriesOf(stationId));
    const categoryOf = new Map((this.db.prepare("SELECT id, category_id FROM products").all() as { id: string; category_id: string | null }[]).map((r) => [r.id, r.category_id]));
    const modes = new Map((this.db.prepare("SELECT id, ingredient_mode AS mode FROM option_values").all() as { id: string; mode: "add" | "remove" | "replace" }[]).map((r) => [r.id, r.mode]));
    const tickets: KitchenBoardTicket[] = [];
    for (const o of this.orders.kitchen()) {
      const lines = cats.size === 0 ? o.items : o.items.filter((i) => { const c = categoryOf.get(i.productId); return c !== null && c !== undefined && cats.has(c); });
      if (lines.length === 0 || !o.sentAt || !o.kitchenStatus) continue;
      tickets.push({
        orderId: o.id, token: o.token, type: o.type, tableLabel: o.tableLabel, note: o.note, sentAt: o.sentAt, status: o.kitchenStatus,
        items: lines.map((i) => ({
          name: i.name, qty: i.qty, modifiers: i.modifiers.map((m) => m.name), note: i.note,
          ...(i.variantName ? { variant: i.variantName } : {}),
          options: i.options.map((x) => ({ name: x.name, qty: x.qty, mode: modes.get(x.valueId) ?? "add" })),
          components: i.components.map((c) => ({ slot: c.slotName, name: c.name, variantName: c.variantName, qty: c.qtyPerUnit })),
        })),
      });
    }
    return { cursor, serverTime: this.clock().toISOString(), tickets };
  }

  /**
   * Set an order's kitchen status from a station. "Set to X" is safe to repeat. A station may only touch an order it can see on its board,
   * so a bar cannot move a kitchen-only order.
   */
  setStatus(stationId: string | null, orderId: string, status: KitchenStatus): { token: number; from: KitchenStatus | null; to: KitchenStatus } {
    if (!kitchenStatuses.includes(status)) throw new Error("Unknown status. Use new, preparing, ready or served");
    const visible = this.board(stationId).tickets.find((t) => t.orderId === orderId);
    if (!visible) {
      // A screen that repeats "served" (a slow connection, a double tap) gets the same answer as the first time.
      const o = this.orders.get(orderId);
      if (o && o.status !== "cancelled" && o.kitchenStatus === status && status === "served") return { token: o.token, from: "served", to: "served" };
      throw new Error("That order is not on this screen any more. Refresh");
    }
    const from = visible.status;
    this.orders.setKitchenStatus(orderId, status);
    this.prune();
    return { token: visible.token, from, to: status };
  }

  private prune(): void {
    this.db.prepare("DELETE FROM kitchen_events WHERE seq <= (SELECT COALESCE(MAX(seq), 0) FROM kitchen_events) - ?").run(KEEP_EVENTS);
  }
}
