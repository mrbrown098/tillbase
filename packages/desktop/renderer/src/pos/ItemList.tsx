import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PosItem } from "../../../shared/api";
import { soldOutState, needsSelection, windowRange } from "./model";

export const ROW_HEIGHT = 76;

/**
 * The till's item list. Only the rows on screen (plus a few either side) are drawn, so a menu of thousands of
 * items opens and scrolls as fast as a menu of ten. Each row is one large button: one tap adds a plain item,
 * and an item with choices opens the selection sheet.
 */
export function ItemList({
  items,
  money,
  disabled,
  onPick,
}: {
  items: PosItem[];
  money: (minor: number) => string;
  disabled: boolean;
  onPick: (item: PosItem) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(600);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setViewport(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A new search or category starts at the top.
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0;
    setScrollTop(0);
  }, [items]);

  const { start, end } = windowRange({ scrollTop, viewport, rowHeight: ROW_HEIGHT, count: items.length });

  return (
    <div
      ref={box}
      className="pos-list"
      role="list"
      aria-label={`Items, ${items.length} shown`}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
    >
      <div style={{ height: items.length * ROW_HEIGHT, position: "relative" }}>
        {items.slice(start, end).map((item, i) => {
          const { out, reason } = soldOutState(item);
          const choices = needsSelection(item);
          const index = start + i;
          return (
            <div key={item.id} role="listitem" className="pos-row" style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}>
              <button
                type="button"
                className={`tile${out ? " tile-out" : ""}`}
                disabled={disabled || out}
                aria-label={`${item.name}, ${item.hasVariants ? "choose size or type" : money(item.priceMinor)}${out ? `, ${reason}` : ""}`}
                onClick={() => onPick(item)}
              >
                <span className="tile-name">{item.name}</span>
                <span className="tile-price">{item.hasVariants && item.variants.length > 0 ? `from ${money(Math.min(...item.variants.map((v) => v.priceMinor)))}` : money(item.priceMinor)}</span>
                <span className="tile-stock">
                  {out ? reason : item.bundle ? "Deal · choose" : choices ? "Choose options" : item.trackStock ? `${item.stock} in stock` : ""}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
