import type {
  OwnerViewStatus,
  Station,
  StationKind,
  PrinterTarget,
  PrinterInput,
  PrintRoute,
  JobKind,
  StationServerStatus,
  DataCheckResult,
  ComputerCheck,
  VariantStockView,
  AvailabilityRule,
  AvailabilityRuleInput,
  AvailabilityTarget,
  Bundle,
  BundleInput,
  QuoteComponent,
  BulkPriceInput,
  CatalogCsvResult,
  PosCatalog,
  PosVariant,
  ItemLookup,
  CatalogImportBatch,
  CatalogUndoResult,
  CategoryInput,
  GridRowInput,
  ItemFieldsPatch,
  ItemTemplateInput,
  OptionGroupInput,
  PriceEditResult,
  PriceGridResult,
  VariantInput,
  InstallmentPlan, InstallmentPlanInput, InstallmentQuote, Terms as InstallmentTerms, InstallmentCreateInput, AgreementDetail, AgreementSummary, AgreementStatus, DueListRow, FeeSuggestion, InstallmentReceipt, InstallmentPayment,
  ItemBarcode, Weighing, CountStatus, CountLine, CountSummary, CountDetail, CountScope,
} from "@tillbase/core";
import type { AdView } from "../electron/ads.js";
import type { UpdateInfo } from "../electron/updates.js";
import type {
  BackupStatus,
  BackupWhere,
  AttendanceRecord,
  KitchenStatus,
  KitchenTicket,
  Modifier,
  ModifierInput,
  Order,
  Customer,
  CustomerHistory,
  Debtor,
  Statement,
  CustomerInput,
  LedgerEntry,
  LoyaltyConfig,
  OrderInput,
  PaymentInput,
  PrinterConfig,
  BusinessProfile,
  BusinessProfilePatch,
  CheckoutInput,
  Employee,
  EmployeeInput,
  Expense,
  ExpenseCategory,
  ExpenseInput,
  ImportIssue,
  ImportRowResult,
  PayMethod,
  Payables,
  Payslip,
  PayslipLineInput,
  PayrollPreviewLine,
  ProfitAndLoss,
  ReportCentre,
  ReportKind,
  Purchase,
  PurchaseInput,
  PurchaseOrder,
  PurchaseOrderInput,
  PurchaseOrderStatus,
  ReceiveInput,
  VersionQty,
  SupplierStatement,
  Recipe,
  LowStockItem,
  NewProduct,
  Permission,
  Product,
  ProductPatch,
  Role,
  Sale,
  SalesSummary,
  Shift,
  ShiftSummary,
  ShopSettings,
  User,
} from "@tillbase/core";

export type ProductWithStock = Product & { stock: number };

/** An item and, when a code or search found a particular variant, that variant (null otherwise: ask which one). */
export interface ItemMatch {
  product: ProductWithStock;
  variant: PosVariant | null;
  matchedOn: ItemLookup["matchedOn"];
}

export interface CheckoutResult {
  sale: Sale;
  receipt: string;
}

/** Who is signed in, what they may do, and whether a shift is open. */
export interface SessionInfo {
  /** True on first run, before any staff account exists. */
  needsSetup: boolean;
  user: Pick<User, "id" | "name" | "role" | "pinLength"> | null;
  permissions: Permission[];
  shift: Shift | null;
}

/**
 * Shift totals. People without the `reports.view` permission get
 * `expectedCashMinor: null` while the shift is open, so they count the drawer
 * "blind" instead of counting up to a number they were shown.
 */
export type ShiftSummaryView = Omit<ShiftSummary, "expectedCashMinor"> & {
  expectedCashMinor: number | null;
};

/** Stock and menu items. "all" lists both kinds. */
export type ItemKind = "product" | "ingredient" | "all";

/** Someone who can be clocked in or out. Pay details are left out on purpose. */
export interface RosterEntry {
  id: string;
  name: string;
  clockedIn: boolean;
  since: string | null;
}

export type StaffInput = { name: string; pin: string; role: Role };

/** A .csv file the person picked in the open dialog. The main process read it; the page never sees a path. */
export interface ProductCsvFile {
  name: string;
  text: string;
}

/** The choices on the import screen. Anything left out takes the safe default. */
export interface ProductCsvOptions {
  /** Change items that are already in Tillbase. Default true. */
  updateExisting?: boolean;
  /** Also correct stock counts of items already in Tillbase. Default false. */
  fixStock?: boolean;
  /** Save the good rows and skip the bad ones. Default false: one bad row means nothing is saved. */
  skipBadRows?: boolean;
}

/** What a preview says would happen, or what an import did. Row numbers count the header as row 1. */
export interface ProductCsvReport {
  /** True for a preview. */
  dryRun: boolean;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  stockAdjustments: number;
  rows: ImportRowResult[];
  issues: ImportIssue[];
  /** True when nothing was saved (a preview, or an import that was refused or rolled back). */
  nothingWritten: boolean;
}

// ---------------------------------------------------------------------------------------------------------
// Contract for the first-customer backend work (refunds, audit trail, day-close report, bank transfer).
// These are types only. The API methods that use them are added, with their handlers and tests, in the
// pull request that builds each feature, so nothing here can be called yet. Money is integer minor units.
// ---------------------------------------------------------------------------------------------------------

/** How money is handed back on a refund. Wallet and account (khata) sales cannot be part-refunded. */
export type RefundMethod = "cash" | "card" | "bank_transfer" | "other";

/** One line of a refund: a line of the original sale and how much of it comes back. */
export interface RefundLineInput {
  saleItemId: string;
  /** Quantity coming back. Must be above 0 and no more than what is left unrefunded on that line. */
  qty: number;
}

export interface RefundInput {
  saleId: string;
  lines: RefundLineInput[];
  /** Required. Shown in the audit trail and the day-close report. */
  reason: string;
  /** Put the goods back in stock (at the cost they were sold at). False when they cannot be resold. */
  restock: boolean;
  method: RefundMethod;
  /** For a bank transfer: the transaction number or note. */
  reference?: string | null;
  /** Created by the screen once per attempt, so a double click cannot refund twice. */
  requestId?: string;
}

export interface RefundLine {
  saleItemId: string;
  productId: string;
  name: string;
  qty: number;
  /** What this line returns to the customer, tax included. */
  amountMinor: number;
  /** The tax part of `amountMinor`. */
  taxMinor: number;
  restocked: boolean;
}

export interface Refund {
  id: string;
  saleId: string;
  receiptNo: string;
  /** The shift that was open when the refund was made (not necessarily the shift of the sale). */
  shiftId: string | null;
  userId: string;
  userName: string;
  reason: string;
  method: RefundMethod;
  reference: string | null;
  restock: boolean;
  /** Total handed back, tax included. */
  amountMinor: number;
  taxMinor: number;
  lines: RefundLine[];
  createdAt: string;
}

/** What the audit trail records. New kinds may be added; screens must show an unknown kind as plain text. */
export type AuditAction =
  | "sale.void"
  | "sale.refund"
  | "sale.discount"
  | "product.price"
  | "stock.adjust"
  | "user.create"
  | "user.update"
  | "user.pin_reset"
  | "settings.update"
  | "backup.restore"
  | "login.failed"
  | "shift.close"
  | "price.override"
  | "catalog.category"
  | "catalog.option_group"
  | "catalog.item_options"
  | "catalog.item"
  | "catalog.bundle"
  | "catalog.availability"
  | "ownerview.enable"
  | "ownerview.network"
  | "ownerview.disable"
  | "ownerview.code"
  | "ownerview.revoke"
  | "ownerview.pair"
  | "ownerview.signin"
  | "ownerview.read"
  | "ownerview.denied"
  | "stock.variant"
  | "catalog.variant"
  | "catalog.template"
  | "catalog.bulk_price"
  | "catalog.price_grid"
  | "catalog.import"
  | "catalog.import_undo";

export interface AuditEntry {
  /** Rises with every entry; entries are never changed or removed. */
  seq: number;
  at: string;
  /** Who did it. Null for something with no signed-in person, such as a failed sign-in. */
  userId: string | null;
  userName: string | null;
  action: AuditAction | (string & {});
  /** What it was done to, e.g. "sale", "product", "user", "settings". */
  entity: string;
  entityId: string | null;
  /** One plain sentence. Never contains a PIN. */
  summary: string;
  /** Before and after values and amounts, where there are any. */
  detail: Record<string, unknown> | null;
}

export interface AuditQuery {
  /** Business days, YYYY-MM-DD, inclusive. */
  from?: string;
  to?: string;
  action?: string;
  userId?: string;
  /** Newest first. Default 200, most 1000. */
  limit?: number;
  /** Return entries older than this `seq`, to page backwards. */
  beforeSeq?: number;
}

/** What is left to refund on one line of a sale. */
export interface RefundableLine {
  saleItemId: string;
  productId: string;
  name: string;
  qty: number;
  refundedQty: number;
  remainingQty: number;
  /** The whole line, tax included, after its own discount. */
  lineTotalMinor: number;
  /** What the remaining quantity would hand back, tax included. */
  remainingMinor: number;
}

export interface RefundableSale {
  saleId: string;
  receiptNo: string;
  /** False when the sale cannot be part-refunded; `blockedReason` says why in plain words. */
  allowed: boolean;
  blockedReason: string | null;
  lines: RefundableLine[];
  refunds: Refund[];
}

/** One shift as it appears on the day-close report. Cash figures for a closed shift never change afterwards. */
export interface DayCloseShift {
  shiftId: string;
  userName: string;
  status: "open" | "closed";
  openedAt: string;
  closedAt: string | null;
  openingCashMinor: number;
  cashSalesMinor: number;
  cashInMinor: number;
  cashOutMinor: number;
  /** Cash handed back to customers during this shift for sales or refunds. Part of `cashOutMinor`. */
  refundCashOutMinor: number;
  expectedCashMinor: number;
  /** Null while the shift is open. */
  countedCashMinor: number | null;
  varianceMinor: number | null;
  note: string | null;
}

/** All the figures for one business day, computed in the core. Screens only lay them out. */
export interface DayCloseReport {
  /** The business day, YYYY-MM-DD. */
  date: string;
  /** The UTC instants the day covers: `from` inclusive, `to` exclusive. */
  from: string;
  to: string;
  generatedAt: string;

  salesCount: number;
  /** Items at list price before discounts. */
  grossSalesMinor: number;
  discountsMinor: number;
  taxMinor: number;
  /** Total billed on completed sales, tax included, before refunds. */
  billedMinor: number;
  voidCount: number;
  voidedMinor: number;
  /** Sales rung on an earlier day and voided during this one. They come off this day, not the day they were rung. */
  earlierSaleVoids: { count: number; amountMinor: number };
  refundCount: number;
  refundedMinor: number;
  /** `billedMinor` minus `refundedMinor` minus the earlier-day voids. */
  netTakingsMinor: number;

  /** Money actually received, by method, after change given and refunds paid out. */
  receivedByMethod: { cash: number; card: number; bank_transfer: number; other: number };
  /** The part of bills put on a customer's account (khata). Income, but not received. */
  onAccountMinor: number;
  refundsByMethod: { cash: number; card: number; bank_transfer: number; other: number };

  shifts: DayCloseShift[];
  /** Totals across `shifts`. */
  cash: {
    openingMinor: number;
    salesMinor: number;
    inMinor: number;
    outMinor: number;
    expectedMinor: number;
    /** Null if any shift is still open. */
    countedMinor: number | null;
    varianceMinor: number | null;
  };

  /** Null unless the signed-in person may see profit (`finance.view`). */
  profit: { cogsMinor: number; grossProfitMinor: number; costMissing: boolean } | null;

  /** Plain sentences the owner should read before closing: open shifts, missing costs, sales voided after their shift closed. */
  warnings: string[];
}

// ---- Catalog: option groups, variants and quotes (contract, Stage 1) -------------------------------------------------
// These are shapes only. They describe a general catalogue for any kind of business (retail, restaurant, grocery,
// clothing, wholesale...). Nothing here names a product, a brand or a price. Money is whole minor units everywhere.

/** How an item is sold. `standard`: stock sold as it is. `made_to_order`: prepared per order. `service`: no stock. */
export type SellType = "standard" | "made_to_order" | "service";

export interface CatalogCategory {
  id: string;
  name: string;
  /** Null for a top-level category. */
  parentId: string | null;
  active: boolean;
  sort: number;
}

/** One choice inside an option group, e.g. "Large" or "Extra topping". */
export interface OptionValue {
  id: string;
  groupId: string;
  name: string;
  /** Added to the unit price when chosen. May be negative (a discount choice) or zero. */
  priceDeltaMinor: number;
  sort: number;
  active: boolean;
  /** Temporarily out (sold out today) without being archived. */
  available: boolean;
  /** The stock this choice uses when sold, or null if it uses none. Checkout uses it up and a refund gives it back. */
  ingredient: OptionIngredient | null;
}

/** What a choice does to stock. add: uses `qty` more of the ingredient. remove: uses `qty` less of it than the item normally does. replace: uses `replacesQty` less of the replaced ingredient and `qty` more of this one. All per unit sold and per time chosen. */
export interface OptionIngredient {
  mode: "add" | "replace" | "remove";
  productId: string;
  qty: number;
  replacesProductId: string | null;
  replacesQty: number;
}

/** A question asked when selling an item: size, extras, cooking style. */
export interface OptionGroup {
  id: string;
  name: string;
  /** `single`: pick one value. `multiple`: pick several. */
  mode: "single" | "multiple";
  /** At least `minSelect` values must be chosen (a required group has minSelect >= 1). */
  required: boolean;
  minSelect: number;
  /** Null means no upper limit (a `single` group is always limited to 1). */
  maxSelect: number | null;
  sort: number;
  active: boolean;
  values: OptionValue[];
}

/** One axis value of a variant, e.g. { axis: "Size", value: "S" }. */
export interface VariantAxisValue {
  axis: string;
  value: string;
}

/** One sellable combination of an item (every axis chosen). The axis combination is unique within the item. */
export interface Variant {
  id: string;
  productId: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  /** The price of this variant before options, discounts and tax. */
  priceMinor: number;
  costMinor: number;
  axes: VariantAxisValue[];
  sort: number;
  active: boolean;
  available: boolean;
}

/** A reusable starting point for new items: sell type, attributes, the option groups and axes to begin with. */
export interface ItemTemplate {
  id: string;
  name: string;
  sellType: SellType;
  /** Axis names for variants, e.g. ["Size", "Colour"]. Empty for an item without variants. */
  axes: string[];
  optionGroupIds: string[];
  attributes: Record<string, string>;
}

/** What one chosen option looks like in a request. */
export interface QuoteSelection {
  groupId: string;
  valueId: string;
  /** How many of this value (default 1). Only more than 1 for `multiple` groups. */
  qty?: number;
}

export type QuoteDiscount = { kind: "amount"; amountMinor: number } | { kind: "percent"; basisPoints: number };

/** What the till asks to be priced. The caller never sends a price: the core works it out from the catalogue. */
/** Schedules and sold-out-today state of one item, as `getAvailability` returns them. */
export interface ItemAvailability {
  item: AvailabilityRule[];
  variants: Record<string, AvailabilityRule[]>;
  soldOutToday: boolean;
  variantsSoldOutToday: string[];
}

export interface QuoteInput {
  productId: string;
  /** Required when the item has variants, and must be null when it has none. */
  variantId: string | null;
  /** Units sold. May be fractional for items sold by weight or length. */
  qty: number;
  selections: QuoteSelection[];
  /** For a bundle (deal): the choice picked for each slot. A slot left out gets its default choice. */
  components?: BundlePick[];
  discount?: QuoteDiscount | null;
}

/** The choice made for one slot of a bundle. */
export interface BundlePick {
  slotId: string;
  choiceId: string;
}

/** One line of the price explanation, in the order the price is built. */
export interface QuoteBreakdownLine {
  kind: "base" | "variant" | "option" | "upcharge" | "discount" | "tax";
  label: string;
  /** Per unit for `base`, `variant` and `option`; for the whole line for `discount` and `tax`. */
  amountMinor: number;
}

/** The server's price for a line. Stages: base or variant price, options, discount, tax, rounding. */
export interface Quote {
  productId: string;
  variantId: string | null;
  qty: number;
  /** Price of one unit before options: the item's price, or the variant's price. */
  unitBaseMinor: number;
  /** Sum of the chosen options' price changes for one unit. */
  optionsPerUnitMinor: number;
  /** `unitBaseMinor` + `optionsPerUnitMinor`. */
  unitPriceMinor: number;
  /** `round(qty * unitPriceMinor)`, before discount and tax. */
  grossMinor: number;
  discountMinor: number;
  /** `grossMinor` - `discountMinor`. Tax is worked out on this. */
  netMinor: number;
  taxRateBp: number;
  taxMinor: number;
  /** `netMinor` + `taxMinor`. */
  totalMinor: number;
  breakdown: QuoteBreakdownLine[];
  /** What a bundle contains for this quote (empty for an ordinary item). Components are never charged on top of the bundle price. */
  components: QuoteComponent[];
}

/**
 * Stable codes for catalogue and pricing failures. The message of a thrown Error starts with the code and a colon
 * ("PRICE_MISMATCH: ..."), because only the message crosses from the main process to the page; use `errorCodeOf`.
 */
export const QUOTE_ERROR_CODES = [
  "PRODUCT_NOT_FOUND",
  "PRODUCT_INACTIVE",
  "NOT_SELLABLE",
  "INVALID_QTY",
  "VARIANT_REQUIRED",
  "VARIANT_NOT_ALLOWED",
  "VARIANT_NOT_FOUND",
  "VARIANT_INACTIVE",
  "VARIANT_UNAVAILABLE",
  "OPTION_GROUP_NOT_ALLOWED",
  "OPTION_NOT_FOUND",
  "OPTION_INACTIVE",
  "OPTION_UNAVAILABLE",
  "OPTION_REQUIRED",
  "OPTION_MIN",
  "OPTION_MAX",
  "OPTION_DUPLICATE",
  "OPTION_QTY",
  "INVALID_DISCOUNT",
  "DISCOUNT_TOO_LARGE",
  "NEGATIVE_PRICE",
  "PRICE_MISMATCH",
  "PRICE_OVERRIDE_NOT_ALLOWED",
  "BUNDLE_SLOT_REQUIRED",
  "BUNDLE_SLOT_NOT_FOUND",
  "BUNDLE_SLOT_DUPLICATE",
  "BUNDLE_CHOICE_NOT_FOUND",
  "BUNDLE_CHOICE_UNAVAILABLE",
  "BUNDLE_MIXED_TAX",
  "ITEM_NOT_AVAILABLE",
  "VARIANT_NOT_AVAILABLE",
] as const;
export type QuoteErrorCode = (typeof QUOTE_ERROR_CODES)[number];

/** A problem found while pricing, with where it was found (the group or value that caused it, when there is one). */
export type {
  BulkPriceInput, CategoryInput, GridResultRow, GridRowInput, ItemFieldsPatch, ItemTemplateInput, OptionGroupInput, OptionValueInput,
  PriceChange, PriceEditResult, PriceEditRow, PriceGridResult, VariantInput,
  PrinterTarget, PrinterInput, PrintRoute, JobKind, PrinterTransport, PrinterProtocol, Station, StationKind, StationListKind, StationServerStatus, AvailabilityRule, AvailabilityRuleInput, AvailabilityTarget, OwnerViewStatus, VariantStockView, OwnerViewDevice, OwnerViewRequest, OwnerViewResult, SalesTodayView, DayCloseView, TopItemsView, QuoteComponent, Bundle, BundleSlot, BundleChoice, BundleInput, BundleSlotInput, BundleChoiceInput, SaleItemComponent,
  PosCatalog, PosCategory, PosItem, PosBundle, PosBundleSlot, PosBundleChoice, PosOptionGroup, PosOptionValue, PosVariant,
  CatalogCsvAction, CatalogCsvIssue, CatalogCsvResult, CatalogCsvRow, CatalogImportBatch, CatalogUndoResult,
  DataCheckResult,
  ComputerCheck,
  InstallmentPlan, InstallmentPlanInput, InstallmentQuote, Terms as InstallmentTerms, InstallmentCreateInput, AgreementDetail, AgreementSummary, AgreementStatus, DueListRow, FeeSuggestion, InstallmentReceipt, InstallmentPayment,
  ItemBarcode, Weighing, CountStatus, CountLine, CountSummary, CountDetail, CountScope,
} from "@tillbase/core";

/** The choices on the catalogue import screen. */
export interface CatalogCsvChoices {
  /** Change items and variants that already exist. Default true. */
  updateExisting?: boolean;
  /** Save the good rows and skip the bad ones. Default false: one bad row means nothing is saved. */
  skipBadRows?: boolean;
}

/** An item as the catalogue screens see it: how it is sold, the option groups that apply, and its variants. */
export interface ItemCatalog {
  productId: string;
  name: string;
  sellType: SellType;
  hasVariants: boolean;
  available: boolean;
  /** False when archived. */
  active: boolean;
  attributes: Record<string, string>;
  /** The groups that apply: the item's own, then its category's (and those above it). */
  optionGroups: OptionGroup[];
  /** Active variants only; use `listVariants(id, true)` to include archived ones. */
  variants: Variant[];
}

export interface QuoteIssue {
  code: QuoteErrorCode;
  message: string;
  groupId?: string;
  valueId?: string;
}

/** The code at the start of an error message ("PRICE_MISMATCH: ..."), or null for any other error. */
export function errorCodeOf(message: string): QuoteErrorCode | null {
  const m = /^([A-Z][A-Z_]+):/.exec(message);
  return m && (QUOTE_ERROR_CODES as readonly string[]).includes(m[1]!) ? (m[1] as QuoteErrorCode) : null;
}

/**
 * Everything the user interface may ask the app to do. The main process
 * implements it over @tillbase/core and checks the signed-in user's
 * permissions on every call; the preload script exposes it to the page as
 * `window.tillbase`. Every method rejects with a plain Error whose message is
 * safe to show to the cashier.
 */
/**
 * Which report to make. Daily uses the "to" day; monthly uses the whole calendar month that "to" falls in;
 * the others use from..to. Statements also need a customer (customerId) or a supplier name.
 */
export interface ReportRequest {
  kind: ReportKind;
  from: string;
  to: string;
  customerId?: string;
  supplier?: string;
}

export interface TillbaseApi {
  // Session (usable before signing in)
  session(): Promise<SessionInfo>;
  loginUsers(): Promise<Pick<User, "id" | "name" | "role" | "pinLength">[]>;
  setupOwner(name: string, pin: string): Promise<SessionInfo>;
  login(userId: string, pin: string): Promise<SessionInfo>;
  logout(): Promise<SessionInfo>;
  getSettings(): Promise<ShopSettings>;

  // Selling
  listProducts(): Promise<ProductWithStock[]>;
  searchProducts(query: string): Promise<ProductWithStock[]>;
  findByBarcode(barcode: string): Promise<ProductWithStock | null>;
  /** Scan or type a barcode or SKU: finds items and variants alike. Null when nothing sold here has that code. */
  lookupCode(code: string): Promise<ItemMatch | null>;
  /** Search by words over item and variant names, SKUs and barcodes. A variant comes back as its own row. */
  searchItems(query: string): Promise<ItemMatch[]>;
  /**
   * The server's price for one line, exactly as checkout will work it out (permission "sell"). The till shows this
   * and never adds prices up itself. Errors start with a QuoteErrorCode ("OPTION_REQUIRED: ...").
   * A `discount` needs the "discount" permission.
   */
  quoteItem(input: QuoteInput): Promise<Quote>;
  /** Owner only (settings.manage). Whether the read-only phone view is on, and the phones paired with it. Off by default. */
  getOwnerView(): Promise<OwnerViewStatus>;
  /** Owner only. Switch the phone view on or off (off also ends every phone's session). Audited. */
  setOwnerView(enabled: boolean): Promise<OwnerViewStatus>;
  /** Owner only. The port the phone view listens on (1024 to 65535) and whether other devices on the shop's WiFi may connect (`lan`) or only this computer. Audited. */
  setOwnerViewNetwork(port: number, lan: boolean): Promise<OwnerViewStatus>;
  /**
   * Owner only. Optional tunnel mode, for opening the phone view from outside the shop through the owner's own Cloudflare Tunnel or Tailscale.
   * `host` is the tunnel's public name (for example "shop.example.com"; a pasted https:// address is cleaned up), or null to switch tunnel mode off (the default).
   * Only while a host is set are the tunnel's forwarded headers believed (and only from this computer), each phone then gets its own lock-out, and the
   * request must arrive over https for exactly that host. `sessionHours` 1 to 72 is how long a phone stays signed in; `idleMinutes` 0 or 5 to 1440 signs out an unused phone.
   * Audited. The status then reports `tunnelHost`, `sessionHours` and `idleMinutes`.
   */
  setOwnerViewTunnel(host: string | null, sessionHours: number, idleMinutes: number): Promise<OwnerViewStatus>;
  /** Owner only. A one-time code to type on the phone, valid 5 minutes. Needs the view to be on. Audited. */
  /** Stations (ADR 0001): screens that connect to this computer. All owner only (settings.manage) and audited. */
  listStations(): Promise<Station[]>;
  /** Adds a station and makes its first pairing code, to be typed on the device within 5 minutes. */
  addStation(input: { name: string; kind: StationKind }): Promise<{ station: Station; code: string; expiresAt: string }>;
  /** A new code for a station (also for a paired one whose device was lost: pairing again replaces its token). */
  newStationCode(stationId: string): Promise<{ code: string; expiresAt: string }>;
  renameStation(stationId: string, name: string): Promise<Station>;
  /** Printers and where each kind of slip goes (ADR 0001, print routing). Owner only (settings.manage) and audited. `defaultPrinter` is the single printer from the printer settings, if set. */
  listPrinters(): Promise<{ printers: PrinterTarget[]; defaultPrinter: PrinterTarget | null; routes: PrintRoute[]; pdfFallback: boolean }>;
  /** `id` null adds a printer; an id changes that printer. */
  savePrinter(id: string | null, input: PrinterInput): Promise<PrinterTarget>;
  removePrinter(id: string): Promise<PrinterTarget[]>;
  /** Send a kind of slip (receipt, kitchen, report), optionally for one station or one category (kitchen only), to a printer; `printerId` null clears that route. */
  setPrintRoute(route: { jobKind: JobKind; stationId?: string | null; categoryId?: string | null; printerId: string | null }): Promise<PrintRoute[]>;
  /** Save slips that have no printer (or whose printer failed) as PDF files in the printouts folder. Off by default. */
  setPrintPdfFallback(on: boolean): Promise<boolean>;
  /** Prints a test slip on one printer (`id` "default" for the one in the printer settings). Never throws for printer trouble. */
  testPrinter(id: string, openDrawer?: boolean): Promise<PrintResult>;
  /** Ports and devices that could be a printer: COM ports on Windows, /dev/... on Mac and Linux. */
  listDevicePorts(): Promise<string[]>;
  /** The switch for stations, the port, shop network or this computer only, an optional tunnel host, and whether the listener is really up. Owner only. */
  getStationServer(): Promise<StationServerStatus>;
  setStationServer(input: { enabled: boolean; port: number; lan: boolean; tunnelHost?: string | null }): Promise<StationServerStatus>;
  /** Kitchen and bar screens: show only these categories (none chosen means everything). */
  setStationCategories(stationId: string, categoryIds: string[]): Promise<Station>;
  /** Removes a station (or an owner phone): it stops working at once. Returns the list that is left. */
  removeStation(stationId: string): Promise<Station[]>;
  createOwnerPairing(): Promise<{ code: string; expiresAt: string }>;
  /** Owner only. Remove a paired phone: its credential and sessions stop working at once. Audited. */
  revokeOwnerDevice(deviceId: string): Promise<OwnerViewStatus>;
  /** When an item and its variants can be sold: schedules, and whether they are sold out today (permission "sell"). */
  getAvailability(productId: string): Promise<ItemAvailability>;
  /** Manager or owner. Replaces the schedule of an item (variantId null) or one variant; an empty list means always on. Audited. */
  saveAvailabilityRules(productId: string, variantId: string | null, rules: AvailabilityRuleInput[]): Promise<AvailabilityRule[]>;
  /**
   * Bulk sold-out switch for the counter (permission "sell", audited). `scope` "today" (default) ends at midnight shop time;
   * "until_restocked" stays until someone turns it back on. All or nothing; `changed` counts what actually changed.
   */
  setSoldOut(input: { targets: AvailabilityTarget[]; soldOut: boolean; scope?: "today" | "until_restocked" }): Promise<{ changed: number; names: string[] }>;
  /** The slots and choices of a bundle, or null when the item is not one (permission "sell"). */
  getBundle(productId: string): Promise<Bundle | null>;
  /** Manager or owner. Replaces the slots of a bundle and makes the item one. Audited. */
  saveBundle(productId: string, input: BundleInput): Promise<Bundle>;
  /** Manager or owner. The item stops being a bundle (past sales keep their snapshot). Audited. */
  clearBundle(productId: string): Promise<void>;
  /** Every sellable item with its variants, option groups and availability, in one call (permission "sell"). */
  posCatalog(): Promise<PosCatalog>;
  checkout(input: Omit<CheckoutInput, "shiftId" | "userId" | "cashier">): Promise<CheckoutResult>;
  recentSales(limit?: number): Promise<Sale[]>;
  receiptText(saleId: string): Promise<string>;
  /** The slip for a refund: the lines returned with their version, options and deal contents (permission "refund"). */
  refundReceiptText(refundId: string): Promise<string>;
  voidSale(saleId: string, reason: string): Promise<Sale>;
  /** Manager or owner. The money comes out of the open shift; closed shifts are never changed. */
  refundSale(input: RefundInput): Promise<Refund>;
  /** What is left to refund on a sale and why a sale cannot be part-refunded. */
  refundableSale(saleId: string): Promise<RefundableSale>;
  recentRefunds(limit?: number): Promise<Refund[]>;
  /** Owner only. Newest first. */
  listAudit(query?: AuditQuery): Promise<AuditEntry[]>;
  /** Everything for one business day, computed in the core. Profit is null unless the user has `finance.view`. Needs `reports.view`. */
  dayCloseReport(date: string): Promise<DayCloseReport>;
  /** Prints the day-close slip on the receipt printer (profit lines only for people who may see profit). */
  printDayClose(date: string): Promise<PrintResult>;
  /** Every kind of action in the audit log, for a filter list. Needs audit.view. */
  auditActions(): Promise<string[]>;

  // ---- Catalogue: categories, option groups, variants, templates, price tools ----
  // Reading needs a signed-in user (the till needs variants and options to sell). Every change needs `products.manage`
  // and is written to the audit trail.
  listCatalogCategories(includeInactive?: boolean): Promise<CatalogCategory[]>;
  saveCatalogCategory(input: CategoryInput): Promise<CatalogCategory>;
  setCatalogCategoryActive(id: string, active: boolean): Promise<CatalogCategory>;
  listOptionGroups(includeInactive?: boolean): Promise<OptionGroup[]>;
  saveOptionGroup(input: OptionGroupInput): Promise<OptionGroup>;
  setOptionGroupActive(id: string, active: boolean): Promise<OptionGroup>;
  /** Replace the groups an item asks directly. Returns the groups that now apply to it. */
  setItemOptionGroups(productId: string, groupIds: string[]): Promise<OptionGroup[]>;
  setCategoryOptionGroups(categoryId: string, groupIds: string[]): Promise<void>;
  getItemCatalog(productId: string): Promise<ItemCatalog>;
  saveItemCatalog(productId: string, patch: ItemFieldsPatch): Promise<ItemCatalog>;
  archiveItem(productId: string): Promise<ItemCatalog>;
  restoreItem(productId: string): Promise<ItemCatalog>;
  duplicateItem(productId: string, opts?: { name?: string; withVariants?: boolean; withOptions?: boolean }): Promise<{ productId: string; variants: number }>;
  listVariants(productId: string, includeInactive?: boolean): Promise<Variant[]>;
  saveVariant(input: VariantInput): Promise<Variant>;
  setVariantActive(id: string, active: boolean): Promise<Variant>;
  listItemTemplates(includeInactive?: boolean): Promise<ItemTemplate[]>;
  saveItemTemplate(input: ItemTemplateInput): Promise<ItemTemplate>;
  setItemTemplateActive(id: string, active: boolean): Promise<ItemTemplate>;
  /** What a bulk price change would do. Saves nothing. */
  previewBulkPrice(input: BulkPriceInput): Promise<PriceEditResult>;
  /** Does exactly what `previewBulkPrice` showed for the same input, all or nothing. */
  applyBulkPrice(input: BulkPriceInput): Promise<PriceEditResult>;
  previewPriceGrid(productId: string, rows: GridRowInput[]): Promise<PriceGridResult>;
  applyPriceGrid(productId: string, rows: GridRowInput[]): Promise<PriceGridResult>;

  // Catalogue CSV v2 (products.manage): one row per variant. See docs/catalog-csv.md.
  catalogCsvTemplate(): Promise<string>;
  /** The whole catalogue as CSV. `versionStock: true` adds the optional `version_stock` column (each version's stock level, for items that keep stock per version; blank for the rest). Off by default. */
  exportCatalogCsv(opts?: { versionStock?: boolean }): Promise<string>;
  /** What importing this file would do. Saves nothing. An import is only allowed for a file and choices that were previewed. */
  previewCatalogCsv(text: string, options?: CatalogCsvChoices): Promise<CatalogCsvResult>;
  /** Takes a backup first, then imports in one transaction. If the backup fails nothing is imported. */
  importCatalogCsv(text: string, options?: CatalogCsvChoices, fileName?: string): Promise<CatalogCsvResult>;
  /** The last import that can still be undone, or null. */
  lastCatalogImport(): Promise<CatalogImportBatch | null>;
  /** Puts the catalogue back as it was before the last import, or refuses and changes nothing. */
  undoCatalogImport(): Promise<CatalogUndoResult>;

  // Shifts and cash
  openShift(openingCashMinor: number): Promise<SessionInfo>;
  shiftSummary(shiftId?: string): Promise<ShiftSummaryView>;
  cashMovement(amountMinor: number, reason: string): Promise<ShiftSummaryView>;
  closeShift(countedCashMinor: number, note?: string): Promise<ShiftSummaryView>;
  recentShifts(): Promise<Shift[]>;

  // Catalogue and stock
  createProduct(input: NewProduct, openingStock?: number): Promise<ProductWithStock>;
  updateProduct(id: string, patch: ProductPatch): Promise<ProductWithStock>;
  /** `variantId` is required for an item that keeps stock per version, and refused for any other item. */
  adjustStock(productId: string, qtyDelta: number, reason: string, variantId?: string | null): Promise<void>;
  /** The stock of each version of an item, and whether the item keeps stock per version (permission "sell"). */
  getVariantStock(productId: string): Promise<VariantStockView>;
  /** Start keeping stock per version, giving each version a share of the stock the item has now (the rest stays unassigned). Audited. */
  enableVariantStock(productId: string, allocations: { variantId: string; qty: number }[]): Promise<VariantStockView>;
  /** Put all versions' stock back into one stock. Audited. */
  disableVariantStock(productId: string): Promise<VariantStockView>;
  lowStock(): Promise<LowStockItem[]>;

  // Orders: held orders, tokens, add-ons and the kitchen
  modifiers(includeInactive?: boolean): Promise<Modifier[]>;
  addModifier(input: ModifierInput): Promise<Modifier>;
  updateModifier(id: string, patch: Partial<ModifierInput> & { active?: boolean }): Promise<Modifier>;
  openOrders(): Promise<Order[]>;
  createOrder(input: Omit<OrderInput, "userId">): Promise<Order>;
  updateOrder(id: string, patch: Partial<Omit<OrderInput, "userId">>): Promise<Order>;
  addOrderItem(
    orderId: string,
    input: {
      productId: string; qty: number; modifierIds?: string[]; note?: string | null;
      variantId?: string | null;
      options?: { groupId: string; valueId: string; qty?: number }[];
      components?: BundlePick[];
    },
  ): Promise<Order>;
  setOrderItemQty(itemId: string, qty: number): Promise<Order>;
  removeOrderItem(itemId: string): Promise<Order>;
  sendToKitchen(orderId: string): Promise<KitchenTicket>;
  kitchenBoard(): Promise<Order[]>;
  setKitchenStatus(orderId: string, status: KitchenStatus): Promise<Order>;
  cancelOrder(orderId: string, reason: string): Promise<Order>;
  payOrder(
    orderId: string,
    payments: PaymentInput[],
    /** Points to use as a discount and wallet money to spend, for the customer attached to the order. */
    loyalty?: { redeemPoints?: number; walletMinor?: number; onAccountMinor?: number },
  ): Promise<CheckoutResult>;
  /** Move the chosen items (or part of a line's quantity) to a new open bill for the same table. */
  // Customers, points and wallet
  searchCustomers(query: string): Promise<Customer[]>;
  getCustomer(id: string): Promise<Customer>;
  createCustomer(input: CustomerInput): Promise<Customer>;
  updateCustomer(id: string, patch: Partial<CustomerInput>): Promise<Customer>;
  /** Orders and spend. `totalSpentMinor` is null unless the signed-in person is the owner. */
  customerHistory(id: string): Promise<CustomerHistory>;
  customerLedger(id: string): Promise<LedgerEntry[]>;
  adjustCustomerPoints(id: string, delta: number, note: string): Promise<Customer>;
  adjustCustomerWallet(id: string, deltaMinor: number, note: string): Promise<Customer>;
  /** Cash goes into the open shift's drawer record; card does not touch the drawer. */
  topUpWallet(id: string, amountMinor: number, method: "cash" | "card", note?: string): Promise<Customer>;
  // Khata: customers buying on account
  /** Everyone who owes money, largest first. */
  owingCustomers(): Promise<Debtor[]>;
  customerStatement(id: string): Promise<Statement>;
  /** The statement as plain text for printing: 32 characters wide for 58 mm paper, 48 for 80 mm. */
  customerStatementText(id: string, width: 32 | 48): Promise<string>;
  /** Record money paid back. Cash goes into the open shift's drawer record. */
  repayCustomer(id: string, amountMinor: number, method: "cash" | "card", note?: string): Promise<Customer>;
  /** Manager: the most a customer may owe, or null for no limit. */
  setCreditLimit(id: string, limitMinor: number | null): Promise<Customer>;
  /** Manager: forgive some (or all, when no amount is given) of what a customer owes. */
  writeOffCustomer(id: string, note: string, amountMinor?: number): Promise<Customer>;
  getLoyalty(): Promise<LoyaltyConfig>;
  setLoyalty(config: LoyaltyConfig): Promise<LoyaltyConfig>;
  splitOrder(orderId: string, picks: { itemId: string; qty: number }[]): Promise<{ original: Order; created: Order }>;

  // Menu, ingredients and recipes
  /**
   * Manager: the menu and/or ingredients. Archived items are left out unless `includeArchived` is true; they then come
   * back with `active: false`, so the catalogue screen can offer `restoreItem` on them. (Ingredients are not part of the item catalogue: archive and
   * restore those with `updateProduct(id, { active })`.)
   */
  listItems(kind?: ItemKind, opts?: { includeArchived?: boolean }): Promise<ProductWithStock[]>;
  getRecipe(productId: string): Promise<Recipe>;
  setRecipe(productId: string, lines: { ingredientId: string; qty: number }[]): Promise<Recipe>;
  recipeCosts(): Promise<Record<string, number>>;

  // Purchases. `fromDrawer` takes the cash out of the open shift's drawer.
  recordPurchase(input: Omit<PurchaseInput, "userId">, fromDrawer?: boolean): Promise<Purchase>;
  payPurchase(id: string, amountMinor: number, method: PayMethod, fromDrawer?: boolean): Promise<Purchase>;
  listPurchases(onlyUnpaid?: boolean): Promise<Purchase[]>;
  payables(): Promise<Payables>;

  // Supplier purchase orders. Receiving goes through the purchasing service (stock, cost, what is owed).
  createPurchaseOrder(input: Omit<PurchaseOrderInput, "userId">): Promise<PurchaseOrder>;
  listPurchaseOrders(status?: PurchaseOrderStatus): Promise<PurchaseOrder[]>;
  receivePurchaseOrder(id: string, input: Omit<ReceiveInput, "userId">, fromDrawer?: boolean): Promise<PurchaseOrder>;
  cancelPurchaseOrder(id: string, reason?: string): Promise<PurchaseOrder>;
  supplierNames(): Promise<string[]>;
  supplierStatement(supplier: string, from?: string, to?: string): Promise<SupplierStatement>;

  // Running costs
  expenseCategories(): Promise<ExpenseCategory[]>;
  addExpenseCategory(name: string): Promise<ExpenseCategory>;
  addExpense(input: Omit<ExpenseInput, "userId">, fromDrawer?: boolean): Promise<Expense>;
  voidExpense(id: string, reason: string): Promise<Expense>;
  listExpenses(from: string, to: string): Promise<Expense[]>;

  // Attendance (managers) and payroll (owner)
  roster(): Promise<RosterEntry[]>;
  clockIn(employeeId: string): Promise<AttendanceRecord>;
  clockOut(employeeId: string): Promise<AttendanceRecord>;
  attendance(from: string, to: string, employeeId?: string): Promise<AttendanceRecord[]>;
  addShiftRecord(employeeId: string, clockIn: string, clockOut: string, note?: string): Promise<AttendanceRecord>;
  removeShiftRecord(id: string): Promise<void>;
  listEmployees(includeInactive?: boolean): Promise<Employee[]>;
  createEmployee(input: EmployeeInput): Promise<Employee>;
  updateEmployee(id: string, patch: Partial<EmployeeInput> & { active?: boolean }): Promise<Employee>;
  giveAdvance(employeeId: string, amountMinor: number, note?: string, fromDrawer?: boolean): Promise<void>;
  payrollPreview(start: string, end: string): Promise<PayrollPreviewLine[]>;
  runPayroll(start: string, end: string, lines?: PayslipLineInput[]): Promise<Payslip[]>;
  payPayslip(id: string, method: PayMethod, fromDrawer?: boolean): Promise<Payslip>;
  payslips(from?: string, to?: string): Promise<Payslip[]>;

  // Money: where it comes from and where it goes
  profitAndLoss(from: string, to: string): Promise<ProfitAndLoss>;

  // Report centre (owner). Statements follow the permission of the screen they belong to.
  reportCentre(from: string, to: string): Promise<ReportCentre>;
  /** The A4 report as an HTML page, for the on-screen preview. */
  reportHtml(request: ReportRequest): Promise<string>;
  /** Makes the A4 PDF and opens it in the computer's PDF viewer, where it can be printed. Returns the file's name. */
  printReport(request: ReportRequest): Promise<string>;
  /** Makes the A4 PDF and asks where to save it. Null if cancelled. */
  saveReportPdf(request: ReportRequest): Promise<string | null>;
  /** Save the five accountant CSV files for a date range into a folder the person picks. Null if they cancel. */
  exportAccounting(from: string, to: string): Promise<{ folder: string; names: string[] } | null>;
  backupNow(): Promise<string>;
  /** Read-only health check of the shop's data, in plain words. Owner only (settings.manage). Audited. */
  checkMyData(): Promise<DataCheckResult>;
  /** Is this computer a safe home for the data? Not in a cloud-synced folder or on a network share, disk writable and not nearly full. Owner only. */
  checkThisComputer(): Promise<ComputerCheck>;

  // Sponsor line and "is there a newer Tillbase?". Neither sends anything about the shop.
  sponsorBanner(): Promise<AdView | null>;
  openSponsor(id: string): Promise<void>;
  appVersion(): Promise<string>;
  checkForUpdate(force?: boolean): Promise<UpdateInfo | null>;
  openDownloadPage(): Promise<void>;
  // Backups screen (owner only)
  backupStatus(): Promise<BackupStatus>;
  chooseBackupFolder(): Promise<BackupStatus | null>;
  clearBackupFolder(): Promise<BackupStatus>;
  restoreBackup(name: string, where: BackupWhere): Promise<void>;

  // Reports and settings
  salesSummary(from: string, to: string): Promise<SalesSummary>;
  updateSettings(patch: Partial<ShopSettings>): Promise<ShopSettings>;

  // Staff
  listStaff(): Promise<User[]>;
  createStaff(input: StaffInput): Promise<User>;
  updateStaff(id: string, patch: { name?: string; role?: Role; active?: boolean }): Promise<User>;
  resetPin(userId: string, newPin: string): Promise<void>;
  changeOwnPin(currentPin: string, newPin: string): Promise<void>;

  // Menu items as CSV (products.manage). Ingredients are not part of the file.
  chooseProductCsv(): Promise<ProductCsvFile | null>;
  productCsvTemplate(): Promise<string>;
  exportProductCsv(): Promise<string>;
  saveCsvFile(suggestedName: string, text: string): Promise<string | null>;
  previewProductCsv(text: string, options?: ProductCsvOptions): Promise<ProductCsvReport>;
  importProductCsv(text: string, options?: ProductCsvOptions): Promise<ProductCsvReport>;

  // Direct receipt printing. A print never throws for printer trouble: it answers with a PrintResult, so a sale is never blocked.
  /** Where receipts go (any signed-in user can read it, so screens know whether to print by themselves). */
  getPrinter(): Promise<PrinterConfig>;
  setPrinter(config: Partial<PrinterConfig>): Promise<PrinterConfig>;
  /** Printers installed on this computer (needs `settings.manage`). Empty when the list cannot be read. */
  listSystemPrinters(): Promise<{ name: string; isDefault: boolean }[]>;
  /** Print a sale's receipt (with the shop logo). Opens the cash drawer when the printer is set to and the sale took cash. */
  printReceipt(saleId: string): Promise<PrintResult>;
  printRefundReceipt(refundId: string): Promise<PrintResult>;
  printKitchenTicket(ticket: KitchenTicket): Promise<PrintResult>;
  printStatement(customerId: string): Promise<PrintResult>;

  // ---- Installment / credit sales (docs/INSTALLMENTS.md, phase 1) ----
  /** Saved terms. Needs installments.view. */
  listInstallmentPlans(includeInactive?: boolean): Promise<InstallmentPlan[]>;
  /** Owner only (installments.settings). Late fee rules must stay inside the band `LATE_LIMITS`. */
  saveInstallmentPlan(input: InstallmentPlanInput): Promise<InstallmentPlan>;
  /** What the customer would pay and when. Saves nothing. */
  quoteInstallment(input: { totalMinor: number; advanceMinor: number; planId?: string | null; terms?: Partial<InstallmentTerms>; firstDueDate: string }): Promise<InstallmentQuote & { terms: InstallmentTerms }>;
  /**
   * Put installment terms on a credit sale that was just made (`checkout` with `onAccountMinor` and a customer). If this is refused, the sale stands
   * as an ordinary credit sale and this can be tried again with the same saleId. Needs installments.create.
   */
  createInstallment(input: InstallmentCreateInput): Promise<AgreementDetail>;
  listInstallments(filter?: { status?: AgreementStatus | "open"; customerId?: string; limit?: number }): Promise<AgreementSummary[]>;
  getInstallment(id: string): Promise<AgreementDetail>;
  /** Everything still owed, soonest first; `daysLate` is negative when not yet due. */
  listInstallmentDues(opts?: { asOf?: string; withinDays?: number }): Promise<DueListRow[]>;
  /** Take a payment. Cash goes into the open shift's drawer. `requestId` makes a repeat harmless. Needs installments.collect. */
  collectInstallment(id: string, amountMinor: number, method: "cash" | "card", opts?: { reference?: string | null; note?: string | null; requestId?: string | null }): Promise<{ payment: InstallmentPayment; agreement: AgreementDetail }>;
  installmentReceiptText(paymentId: string, width?: number): Promise<string>;
  installmentReceipt(paymentId: string): Promise<InstallmentReceipt>;
  printInstallmentReceipt(paymentId: string): Promise<PrintResult>;
  /** Late fees due as of a date. With `apply`, writes them for "automatic" agreements, or for the agreementIds given. Applying needs installments.manage. */
  assessInstallmentFees(opts?: { asOf?: string; apply?: boolean; agreementIds?: string[] }): Promise<FeeSuggestion[]>;
  waiveInstallmentFee(feeId: string, reason: string): Promise<AgreementDetail>;
  /** Only while no payment has been taken: the charge and fees come off the customer's account. The credit sale itself is undone by voiding the sale. */
  cancelInstallment(id: string, reason: string): Promise<AgreementDetail>;

  // ---- Retail pack, phase 1 ----
  /** Extra barcodes of an item (its own code is on the item). Needs sell. */
  listItemBarcodes(productId: string): Promise<ItemBarcode[]>;
  /** One code belongs to one thing only. Needs products.manage. */
  addItemBarcode(productId: string, code: string, variantId?: string | null): Promise<ItemBarcode>;
  removeItemBarcode(code: string): Promise<void>;
  /** Price is then per unit (kg, g, lb, oz, l, ml) and the till takes a weight. Needs products.manage. */
  setSoldByWeight(productId: string, on: boolean): Promise<ProductWithStock>;
  /** Turn what a scale sent (text or a number in the item's unit) into a quantity and a line total. Sells nothing. Needs sell. */
  weighItem(productId: string, reading: string | number): Promise<Weighing>;
  /** Stock count: a sheet, counted quantities, then one adjustment per difference. All need stock.adjust. */
  createStockCount(input: Omit<CountScope, "userId">): Promise<CountDetail>;
  listStockCounts(status?: CountStatus): Promise<CountSummary[]>;
  getStockCount(id: string): Promise<CountDetail>;
  recordStockCount(countId: string, key: { lineId?: string; productId?: string; variantId?: string | null }, qty: number, opts?: { add?: boolean }): Promise<CountLine>;
  clearStockCountLine(countId: string, lineId: string): Promise<CountDetail>;
  postStockCount(id: string, opts?: { uncountedAsZero?: boolean }): Promise<CountDetail>;
  cancelStockCount(id: string): Promise<CountDetail>;
  stockCountSheetText(id: string, width?: number): Promise<string>;
  printStockCountSheet(id: string): Promise<PrintResult>;
  /** Settings: print a short test page (optionally opening the drawer too). */
  printTestPage(openDrawer?: boolean): Promise<PrintResult>;
  /** Open the cash drawer without a sale. Managers only, because it is a "no sale" drawer opening. */
  openCashDrawer(): Promise<PrintResult>;

  // First-run setup and the business profile (what kind of business this is, and what the menu shows).
  /** Any signed-in user can read it (the menu and Home follow it). */
  getBusinessProfile(): Promise<BusinessProfile>;
  /** Save setup answers. Owner only. */
  saveBusinessProfile(patch: BusinessProfilePatch): Promise<BusinessProfile>;
  /** First run only: create the owner account AND mark setup as started, in one step, so an interrupted setup can be resumed. */
  beginOnboarding(name: string, pin: string): Promise<SessionInfo>;
  /** Setup is finished (or skipped): the wizard is not shown again. Owner only. */
  finishOnboarding(): Promise<BusinessProfile>;
  /** The owner chose to go through setup again. Keeps all answers and all data. Owner only. */
  restartOnboarding(): Promise<BusinessProfile>;
}

/**
 * What happened when something was sent to the receipt printer. `no_printer`: none is set up, so the screen uses
 * the system print window. `failed`: one is set up but could not be used; `message` says why, in plain words.
 */
/** `savedTo` is set when the PDF fallback is on and a copy of the slip was saved as a PDF (the path on the shop computer). */
export type PrintResult = { status: "printed" } | { status: "no_printer"; savedTo?: string } | { status: "failed"; message: string; savedTo?: string };

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** The IPC channel names, one per API method. */
export const channels: (keyof TillbaseApi)[] = [
  "session",
  "loginUsers",
  "setupOwner",
  "login",
  "logout",
  "getSettings",
  "listProducts",
  "searchProducts",
  "findByBarcode",
  "lookupCode",
  "searchItems",
  "quoteItem",
  "getBundle",
  "getAvailability",
  "getOwnerView",
  "setOwnerView",
  "setOwnerViewNetwork",
  "setOwnerViewTunnel",
  "createOwnerPairing","listStations","addStation","newStationCode","renameStation","listPrinters","savePrinter","removePrinter","setPrintRoute","setPrintPdfFallback","testPrinter","listDevicePorts","getStationServer","setStationServer","setStationCategories","removeStation",
  "revokeOwnerDevice",
  "saveAvailabilityRules",
  "setSoldOut",
  "saveBundle",
  "clearBundle",
  "posCatalog",
  "checkout",
  "recentSales",
  "receiptText",
  "refundReceiptText",
  "voidSale","refundSale","refundableSale","recentRefunds","listAudit","dayCloseReport","printDayClose","auditActions",
  "listCatalogCategories","saveCatalogCategory","setCatalogCategoryActive","listOptionGroups","saveOptionGroup","setOptionGroupActive",
  "setItemOptionGroups","setCategoryOptionGroups","getItemCatalog","saveItemCatalog","archiveItem","restoreItem","duplicateItem","listVariants",
  "saveVariant","setVariantActive","listItemTemplates","saveItemTemplate","setItemTemplateActive","previewBulkPrice","applyBulkPrice","previewPriceGrid","applyPriceGrid","catalogCsvTemplate","exportCatalogCsv","previewCatalogCsv","importCatalogCsv","lastCatalogImport","undoCatalogImport",
  "openShift",
  "shiftSummary",
  "cashMovement",
  "closeShift",
  "recentShifts",
  "createProduct",
  "updateProduct",
  "adjustStock",
  "getVariantStock",
  "enableVariantStock",
  "disableVariantStock",
  "lowStock",
  "modifiers","addModifier","updateModifier","openOrders","createOrder","updateOrder",
  "addOrderItem","setOrderItemQty","removeOrderItem","sendToKitchen","kitchenBoard",
  "setKitchenStatus","cancelOrder","payOrder","splitOrder",
  "searchCustomers","getCustomer","createCustomer","updateCustomer","customerHistory","customerLedger",
  "adjustCustomerPoints","adjustCustomerWallet","topUpWallet","getLoyalty","setLoyalty",
  "owingCustomers","customerStatement","customerStatementText","repayCustomer","setCreditLimit","writeOffCustomer",
  "listInstallmentPlans","saveInstallmentPlan","quoteInstallment","createInstallment","listInstallments","getInstallment","listInstallmentDues","collectInstallment",
  "installmentReceiptText","installmentReceipt","printInstallmentReceipt","assessInstallmentFees","waiveInstallmentFee","cancelInstallment",
  "listItemBarcodes","addItemBarcode","removeItemBarcode","setSoldByWeight","weighItem","createStockCount","listStockCounts","getStockCount","recordStockCount","clearStockCountLine","postStockCount","cancelStockCount","stockCountSheetText","printStockCountSheet",
  "listItems","getRecipe","setRecipe","recipeCosts",
  "recordPurchase","payPurchase","listPurchases","payables",
  "createPurchaseOrder","listPurchaseOrders","receivePurchaseOrder","cancelPurchaseOrder","supplierNames","supplierStatement","reportCentre","reportHtml","printReport","saveReportPdf",
  "expenseCategories","addExpenseCategory","addExpense","voidExpense","listExpenses",
  "roster","clockIn","clockOut","attendance","addShiftRecord","removeShiftRecord",
  "listEmployees","createEmployee","updateEmployee","giveAdvance",
  "payrollPreview","runPayroll","payPayslip","payslips",
  "profitAndLoss","backupNow","checkMyData","checkThisComputer",
  "sponsorBanner","openSponsor","appVersion","checkForUpdate","openDownloadPage",
  "backupStatus","chooseBackupFolder","clearBackupFolder","restoreBackup",
  "exportAccounting",
  "salesSummary",
  "updateSettings",
  "listStaff",
  "createStaff",
  "updateStaff",
  "resetPin",
  "changeOwnPin",
  "chooseProductCsv","productCsvTemplate","exportProductCsv","saveCsvFile","previewProductCsv","importProductCsv",
  "getPrinter","setPrinter","listSystemPrinters","printReceipt","printRefundReceipt","printKitchenTicket","printStatement","printTestPage","openCashDrawer",
  "getBusinessProfile","saveBusinessProfile","beginOnboarding","finishOnboarding","restartOnboarding",
];

// ---- The same contract over HTTP (ADR 0002) ---------------------------------------------------------------------------------------

/**
 * The methods a counter or office station may call over HTTP. Everything else answers "not available on a station". What a station
 * may do among these is narrowed again by its kind and by the signed-in person's role (see `stationAllows` in the core).
 * Never listed: settings, staff and PINs of others, backups and restore, the audit log, stations and printer setup, owner-view pairing,
 * updates, first-run setup, "check this computer", and anything that opens a file dialog or takes a path on the shop computer.
 */
export const stationApiSurface: (keyof TillbaseApi)[] = [
  // person
  "session", "loginUsers", "login", "logout", "changeOwnPin", "getSettings", "appVersion",
  // selling
  "listProducts", "posCatalog", "checkout", "recentSales", "receiptText", "refundReceiptText", "voidSale", "refundSale", "refundableSale", "recentRefunds",
  "lowStock", "getVariantStock", "listVariants", "modifiers",
  // orders and the kitchen
  "openOrders", "createOrder", "updateOrder", "addOrderItem", "setOrderItemQty", "removeOrderItem", "sendToKitchen", "kitchenBoard", "setKitchenStatus", "cancelOrder", "payOrder", "splitOrder",
  // shifts
  "openShift", "shiftSummary", "cashMovement", "closeShift", "recentShifts",
  // customers and khata
  "searchCustomers", "getCustomer", "createCustomer", "updateCustomer", "customerHistory", "customerLedger", "adjustCustomerPoints", "adjustCustomerWallet", "topUpWallet",
  "getLoyalty", "owingCustomers", "customerStatement", "customerStatementText", "repayCustomer", "setCreditLimit", "writeOffCustomer",
  // reports
  "reportCentre", "reportHtml", "salesSummary", "dayCloseReport", "profitAndLoss",
  // catalogue and stock
  "createProduct", "updateProduct", "adjustStock", "enableVariantStock", "disableVariantStock", "listItems", "getRecipe", "setRecipe", "recipeCosts",
  "listCatalogCategories", "saveCatalogCategory", "setCatalogCategoryActive", "listOptionGroups", "saveOptionGroup", "setOptionGroupActive",
  "setItemOptionGroups", "setCategoryOptionGroups", "getItemCatalog", "saveItemCatalog", "archiveItem", "restoreItem", "duplicateItem", "saveVariant", "setVariantActive",
  // purchases, expenses, attendance
  "recordPurchase", "payPurchase", "listPurchases", "payables", "createPurchaseOrder", "listPurchaseOrders", "receivePurchaseOrder", "cancelPurchaseOrder", "supplierNames", "supplierStatement",
  "expenseCategories", "addExpenseCategory", "addExpense", "voidExpense", "listExpenses",
  "roster", "clockIn", "clockOut", "attendance", "addShiftRecord", "removeShiftRecord",
  // printing, through the shop computer's routed printers
  "printReceipt", "printRefundReceipt", "printKitchenTicket", "printStatement", "printDayClose", "printReport", "openCashDrawer",
];

/** Methods that only read. The typed client does not attach a request id to these; every other call carries one so a retry cannot run twice. */
const READS = /^(session|loginUsers|getSettings|appVersion|list[A-Z]|get[A-Z]|search[A-Z]|recent[A-Z]|posCatalog|lowStock|modifiers|openOrders|kitchenBoard|owingCustomers|payables|supplierNames|expenseCategories|receiptText|refundReceiptText|refundableSale|customerHistory|customerLedger|customerStatement|customerStatementText|reportCentre|reportHtml|salesSummary|dayCloseReport|profitAndLoss|shiftSummary|recipeCosts|roster|attendance)/;
export const isReadMethod = (method: string): boolean => READS.test(method);

/** What the HTTP endpoint answers. `REJECTED` is an ordinary "no" from the shop's rules ("Not enough stock"); the message is the same text the window would show. */
export type PosErrorCode = "REJECTED" | "NOT_AVAILABLE" | "UNAUTHORIZED" | "FORBIDDEN" | "RATE_LIMITED" | "BAD_REQUEST" | "DISABLED" | "SERVER_UNREACHABLE";
export type PosResult = { ok: true; data: unknown } | { ok: false; code: PosErrorCode; message: string; retryAfterSec?: number };

export class ApiError extends Error {
  constructor(public readonly code: PosErrorCode, message: string, public readonly retryAfterSec?: number) {
    super(message);
    this.name = "ApiError";
  }
}

/** Carries one call to wherever the API runs. Resolves with the data, rejects with an Error (an `ApiError` when the transport knows why). */
export type ApiTransport = (method: string, args: unknown[], requestId: string | undefined) => Promise<unknown>;

/** A `TillbaseApi` whose every method goes through `transport`. A call that changes something gets a request id, kept across `retries`. */
export function createRemoteApi(transport: ApiTransport, opts: { newId?: () => string } = {}): TillbaseApi {
  const newId = opts.newId ?? (() => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`);
  const api = {} as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const name of stationApiSurface) {
    api[name] = (...args: unknown[]) => transport(name, args, isReadMethod(name) ? undefined : newId());
  }
  return new Proxy(api, {
    // Not "then": an awaited API object must not look like a promise.
    get: (t, k) => (typeof k === "string" && k !== "then" && !(k in t) ? () => Promise.reject(new ApiError("NOT_AVAILABLE", "That is not available on this screen")) : t[k as string]),
  }) as unknown as TillbaseApi;
}

/** The slice of `fetch` the HTTP transport needs, so it runs in a browser, in Node 22 and in tests. */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

/**
 * POST /api/pos/<method>. `session` returns the current station session (or null). A failed connection becomes SERVER_UNREACHABLE in words a
 * shop owner can act on. Nothing is queued: a sale that did not reach the shop computer was not made.
 * A call that changes something is tried again once on a dropped connection, with the same request id, so it cannot be applied twice.
 */
export function createHttpTransport(opts: { baseUrl: string; session: () => string | null; fetch: FetchLike }): ApiTransport {
  const unreachable = () => new ApiError("SERVER_UNREACHABLE", "Cannot reach the shop computer. Check that it is on and that this device is on the same network.");
  return async (method, args, requestId) => {
    const send = async (): Promise<PosResult> => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const s = opts.session();
      if (s) headers.Authorization = `Bearer ${s}`;
      let r: { status: number; json(): Promise<unknown> };
      try {
        r = await opts.fetch(`${opts.baseUrl.replace(/\/+$/, "")}/api/pos/${encodeURIComponent(method)}`, { method: "POST", headers, body: JSON.stringify({ args, ...(requestId ? { requestId } : {}) }) });
      } catch {
        throw unreachable();
      }
      try {
        return (await r.json()) as PosResult;
      } catch {
        throw new ApiError("BAD_REQUEST", "The shop computer sent an answer this screen could not read. Update the app on both.");
      }
    };
    let res: PosResult;
    try {
      res = await send();
    } catch (e) {
      if (!requestId || !(e instanceof ApiError) || e.code !== "SERVER_UNREACHABLE") throw e;
      res = await send(); // the first answer may have been lost after the shop computer did the work: the same id gets the same answer
    }
    if (res.ok) return res.data;
    throw new ApiError(res.code, res.message, res.retryAfterSec);
  };
}
