import { errorCodeOf, type QuoteErrorCode } from "../../../shared/api";

/** Plain words for each failure the catalogue and pricing can report. */
const WORDS: Record<QuoteErrorCode, string> = {
  PRODUCT_NOT_FOUND: "This item is no longer in the menu. Refresh the list and try again.",
  PRODUCT_INACTIVE: "This item has been taken off the menu.",
  NOT_SELLABLE: "This item cannot be sold at the till.",
  INVALID_QTY: "That quantity is not allowed for this item.",
  VARIANT_REQUIRED: "Choose a size or type first.",
  VARIANT_NOT_ALLOWED: "This item has no sizes or types to choose from.",
  VARIANT_NOT_FOUND: "That size or type no longer exists. Choose again.",
  VARIANT_INACTIVE: "That size or type has been taken off the menu.",
  VARIANT_UNAVAILABLE: "That size or type is sold out.",
  OPTION_GROUP_NOT_ALLOWED: "One of the choices does not belong to this item. Close this and start again.",
  OPTION_NOT_FOUND: "One of the choices no longer exists. Refresh and choose again.",
  OPTION_INACTIVE: "One of the choices has been taken off the menu.",
  OPTION_UNAVAILABLE: "One of the choices is sold out.",
  OPTION_REQUIRED: "A required choice is missing.",
  OPTION_MIN: "Choose more options in the group marked as required.",
  OPTION_MAX: "Too many options chosen in one group. Remove one.",
  OPTION_DUPLICATE: "The same option was chosen twice.",
  OPTION_QTY: "That quantity of an option is not allowed.",
  INVALID_DISCOUNT: "That discount is not valid.",
  DISCOUNT_TOO_LARGE: "The discount is more than the price of the line.",
  NEGATIVE_PRICE: "These choices would make the price negative. Ask the owner to check the menu prices.",
  PRICE_MISMATCH: "The price changed while you were selling. The sale has been repriced; check the total and try again.",
  PRICE_OVERRIDE_NOT_ALLOWED: "You are not allowed to change prices.",
  BUNDLE_SLOT_REQUIRED: "Choose an item for every part of the deal.",
  BUNDLE_SLOT_NOT_FOUND: "The deal has changed. Close this and start again.",
  BUNDLE_SLOT_DUPLICATE: "A part of the deal was chosen twice.",
  BUNDLE_CHOICE_NOT_FOUND: "One of the deal's choices no longer exists. Refresh and choose again.",
  BUNDLE_CHOICE_UNAVAILABLE: "One of the deal's choices is sold out.",
  BUNDLE_MIXED_TAX: "This deal mixes items taxed at different rates, so it cannot be sold yet. Ask the owner to check the deal.",
  ITEM_NOT_AVAILABLE: "This item is not available right now.",
  VARIANT_NOT_AVAILABLE: "That size or type is not available right now.",
};

/** What to show a cashier for an error thrown while pricing or selling. Falls back to the server's own words. */
export function quoteMessage(rawMessage: string): string {
  const raw = rawMessage.replace(/^Error invoking remote method '[^']+': /, "").replace(/^Error: /, "");
  const code = errorCodeOf(raw);
  if (!code) return raw;
  const detail = raw.slice(code.length + 1).trim();
  // The server's detail names the group or item ("Size is required"), which is more useful than the general line.
  return code === "OPTION_REQUIRED" || code === "OPTION_MIN" || code === "OPTION_MAX" || code === "BUNDLE_SLOT_REQUIRED"
    ? detail !== "" ? detail : WORDS[code]
    : WORDS[code];
}
