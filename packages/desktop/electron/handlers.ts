import { createHash } from "node:crypto";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import {
  BarcodeService,
  WeighService,
  StockCountService,
  CategoryService,
  ItemCatalogService,
  CatalogCsvService,
  loadPosCatalog,
  lookupCode,
  searchItems,
  quoteLine,
  OptionService,
  BundleService,
  AvailabilityService,
  OwnerViewService,
  StationService,
  stationAllows,
  type StationListKind,
  type Role,
  KitchenFeed,
  PrintRouting,
  splitTicket,
  type PrinterTarget,
  type JobKind,
  plainTextJob,
  textToPdf,
  writeToDevice,
  listDevicePrinters,
  type StationServerStatus,
  type OwnerViewStatus,
  VariantStockService,
  rulesFor,
  unavailableReason,
  PriceToolsService,
  TemplateService,
  VariantService,
  BackupManager,
  AccountingExportService,
  ExpenseService,
  DayCloseService,
  FinanceService,
  InventoryService,
  BusinessProfileService,
  LabourService,
  PAPER_CHARS,
  PrinterConfigService,
  CustomerService,
  OrderService,
  ProductCsvService,
  PurchaseOrderService,
  PurchaseService,
  RecipeService,
  ProductService,
  ReportService,
  ReportCentreService,
  dates,
  buildReportHtml,
  reportTitles,
  type ReportDocInput,
  SaleService,
  SettingsService,
  AuditService,
  formatMoney,
  RefundService,
  queueAuditAfterRestore,
  ShiftService,
  UserService,
  can,
  drawerKickJob,
  printerTestJob,
  formatKitchenTicket,
  formatRefundReceipt,
  withTillbaseFooter,
  formatReceipt,
  formatStatement,
  formatInstallmentReceipt,
  InstallmentService,
  kitchenTicketJob,
  paperForWidth,
  receiptJob,
  statementJob,
  permissionsOf,
  type AuditInput,
  type Db,
  type JobOptions,
  type ImportResult,
  formatDayClose,
  checkMyData,
  checkComputer,
  type ComputerCheck,
  type Permission,
  type Sale,
  type User,
} from "@tillbase/core";
import type {
  CheckoutResult,
  ItemMatch,
  ProductCsvFile,
  ProductCsvOptions,
  CatalogCsvChoices,
  ProductCsvReport,
  ProductWithStock,
  SessionInfo,
  PrintResult,
  ShiftSummaryView,
  TillbaseApi,
  ReportRequest,
} from "../shared/api.js";
import type { AdView } from "./ads.js";
import type { UpdateInfo } from "./updates.js";
import { logoRaster, sendToPrinter, sendToSystemPrinter, type DecodeFn } from "./printing.js";

/**
 * The real implementation of the app's API. It has no Electron imports, so it
 * can be tested directly against an in-memory database.
 *
 * The signed-in user lives here, in the main process. The page can only ask
 * for things through this API, and every method checks the permission it
 * needs, so a modified page cannot do more than the signed-in role allows.
 */
export function createHandlers(
  db: Db,
  receiptPrefix = "T1",
  now: () => number = Date.now,
  hooks: {
    backup?: () => Promise<string>;
    /** Backups, the second place and restore (see BackupManager). */
    backups?: BackupManager;
    /** Called after a restore has swapped the data in: the app must restart. */
    afterRestore?: () => void;
    /** Where the database file is. Needed so a restore can leave a note in the audit trail of the restored data. */
    dbPath?: string;
    afterShiftClose?: () => void;
    /** Called after the owner changes the phone view settings, so the listener can start, stop or move. */
    ownerViewChanged?: () => void | Promise<void>;
    /** Where the phone view is really listening now, and why it could not start, if that is so. */
    /** Called after the owner changes the station settings, so the listener can start, stop or move. */
    stationsChanged?: () => void | Promise<void>;
    /**
     * Set for the handler set of one station connection (ADR 0002). Every permission check then needs the station's ceiling as well as the
     * person's role, audit lines name the station, and print jobs are routed for it.
     */
    station?: { id: string; name: string; kind: StationListKind };
    /** One account service shared by every handler set, so a PIN lock-out cannot be escaped by connecting again. */
    users?: UserService;
    stationServerState?: () => { listening: { host: string; port: number } | null; problem: string | null };
    ownerViewState?: () => { listening: { host: string; port: number } | null; problem: string | null };
    /** Sponsor line and update check, supplied by the Electron main process (tests pass fakes). */
    ads?: { current: () => Promise<AdView | null>; open: (id: string) => Promise<void> };
    updates?: { check: (force?: boolean) => Promise<UpdateInfo | null>; openDownload: () => Promise<void> };
    appVersion?: string;
    /** Receipt printer plumbing. Tests replace these so no real printer or Electron is needed. */
    printing?: {
      send?: (host: string, port: number, bytes: Uint8Array) => Promise<void>;
      /** Send to a printer installed on this computer. */
      sendSystem?: (name: string, bytes: Uint8Array) => Promise<void>;
      /** Write to a port or device (COM3, /dev/usb/lp0). */
      sendDevice?: (path: string, bytes: Uint8Array) => Promise<void>;
      listDevices?: () => Promise<string[]>;
      /** Where slips are saved as PDF when the PDF fallback is on and there is no printer to use. */
      fallbackDir?: string;
      /** The printers this computer has (from Electron in the real app). */
      listSystem?: () => Promise<{ name: string; isDefault: boolean }[]>;
      decodeLogo?: DecodeFn;
    };
    /** Native file dialogs, supplied by the Electron main process. Each returns null if the person cancels. */
    /** Turns an A4 report into a PDF and opens or saves it (Electron main process). */
    reportOutput?: {
      open: (name: string, html: string) => Promise<void>;
      save: (name: string, html: string) => Promise<string | null>;
    };
    files?: {
      openCsv: () => Promise<ProductCsvFile | null>;
      saveCsv: (suggestedName: string, text: string) => Promise<string | null>;
      chooseBackupFolder?: () => Promise<string | null>;
      saveFiles?: (files: { name: string; text: string }[]) => Promise<{ folder: string; names: string[] } | null>;
    };
  } = {},
): TillbaseApi {
  const clock = () => new Date(now()); // the one clock for timestamps and availability
  const products = new ProductService(db, clock);
  const categoriesCat = new CategoryService(db);
  const optionsCat = new OptionService(db);
  const variantsCat = new VariantService(db);
  const bundles = new BundleService(db);
  const availability = new AvailabilityService(db);
  const ownerView = new OwnerViewService(db, now);
  const stations = new StationService(db, now);
  const routing = new PrintRouting(db, now);
  const feed = new KitchenFeed(db, () => new Date(now()));
  const stationStatus = (): StationServerStatus => {
    const state = hooks.stationServerState?.();
    return { ...stations.config(), stations: stations.list(), ...(state ? { listening: state.listening !== null, address: state.listening ? `${state.listening.host}:${state.listening.port}` : null, problem: state.problem } : {}) };
  };
  /** The settings status plus what the app knows about the listener: is it up, why not, and what to type on the phone. */
  const ownerViewStatus = (): OwnerViewStatus => {
    const st = ownerView.status();
    const state = hooks.ownerViewState?.();
    if (!state) return st;
    const l = state.listening;
    const urls = !l ? [] : l.host === "0.0.0.0"
      ? Object.values(networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => `http://${i!.address}:${l.port}`)
      : [`http://127.0.0.1:${l.port}`];
    return { ...st, listening: l !== null, problem: state.problem, urls };
  };
  const variantStock = new VariantStockService(db);
  const itemsCat = new ItemCatalogService(db);
  const templatesCat = new TemplateService(db);
  const priceTools = new PriceToolsService(db);
  const catalogCsv = new CatalogCsvService(db);
  const itemCatalog = (productId: string) => {
    const f = itemsCat.get(productId);
    if (!f) throw new Error("Item not found");
    return { ...f, optionGroups: optionsCat.effectiveGroups(productId), variants: variantsCat.list(productId) };
  };
  const nameOfItem = (id: string) => itemsCat.get(id)?.name ?? "an item";
  const capped = <T,>(rows: T[], n = 200) => ({ rows: rows.slice(0, n), more: Math.max(0, rows.length - n) });
  const inventory = new InventoryService(db, clock);
  const sales = new SaleService(db, receiptPrefix, clock);
  const reports = new ReportService(db);
  const settings = new SettingsService(db);
  const users = hooks.users ?? new UserService(db, now);
  const shifts = new ShiftService(db, clock);
  const recipes = new RecipeService(db);
  const purchases = new PurchaseService(db, clock);
  const purchaseOrders = new PurchaseOrderService(db, purchases, clock);
  const expenses = new ExpenseService(db, clock);
  const labour = new LabourService(db, clock);
  const finance = new FinanceService(db);
  const dayClose = new DayCloseService(db, clock);
  const accounting = new AccountingExportService(db);
  const orders = new OrderService(db, receiptPrefix, clock);
  const productCsv = new ProductCsvService(db, clock);
  const customers = new CustomerService(db, clock);
  const installments = new InstallmentService(db, clock);
  const barcodes = new BarcodeService(db, clock);
  const weighing = new WeighService(db);
  const stockCounts = new StockCountService(db, clock);
  const refunds = new RefundService(db, clock);
  const audit = new AuditService(db, clock);
  /** Write one line of the audit trail. Call it inside the transaction of the thing it describes. */
  const record = (e: AuditInput) =>
    audit.record(hooks.station ? { ...e, summary: `${e.summary} (at ${hooks.station.name})`, detail: { ...(e.detail ?? {}), station: hooks.station.id } } : e);
  const note = (user: User | null, e: Omit<AuditInput, "userId" | "userName">) =>
    record({ ...e, userId: user?.id ?? null, userName: user?.name ?? null });
  /** A person's permission, narrowed by the station's ceiling when this is a station connection. */
  const allowed = (role: Role, permission: Permission) => can(role, permission) && (!hooks.station || stationAllows(hooks.station.kind, role, permission));
  /** One entry for a settings change, listing only the values that changed (an image is noted, not stored). */
  const noteSettings = (user: User | null, before: Record<string, unknown>, after: Record<string, unknown>, what = "Settings") => {
    const changed: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of Object.keys(after)) {
      if (JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
      const big = (v: unknown) => (typeof v === "string" && v.length > 200 ? "[image or long text]" : v);
      changed[k] = { from: big(before[k]), to: big(after[k]) };
    }
    if (Object.keys(changed).length === 0) return;
    note(user, { action: "settings.update", entity: "settings", summary: `${what} changed: ${Object.keys(changed).join(", ")}`, detail: { changed } });
  };
  const moneyText = (minor: number) => {
    const s = settings.get();
    return formatMoney(minor, s.currency, s.locale);
  };
  const printerConfig = new PrinterConfigService(db);
  const business = new BusinessProfileService(db);
  /** Every report, summary and date range follows the shop's time zone and the hour its business day starts. */
  const applyCalendar = () => {
    const p = business.get();
    dates.setBusinessCalendar({ timeZone: p.timezone, cutoffHour: p.dayCutoffHour });
  };
  applyCalendar();

  let current: User | null = null;
  const needBackups = (): BackupManager => {
    if (!hooks.backups) throw new Error("Backups are not available here");
    return hooks.backups;
  };

  const reportCentre = new ReportCentreService(db, now);
  /** Checks the permission, gathers the real figures, and returns a function that builds the A4 page. */
  const reportDocument = (req: ReportRequest) => {
    const needsCentre = req.kind !== "customer-statement" && req.kind !== "supplier-statement";
    authorize(req.kind === "customer-statement" ? "khata.use" : req.kind === "supplier-statement" ? "purchases.manage" : "finance.view");
    const s = settings.get();
    const shop = { name: s.storeName, logo: s.businessLogo, currency: s.currency, locale: s.locale, timeZone: dates.getBusinessCalendar().timeZone };
    const generatedAt = new Date(now()).toISOString();
    let from = req.from;
    let to = req.to;
    if (req.kind === "daily-sales") from = to;
    if (req.kind === "monthly-sales") {
      from = dates.startOfMonth(to);
      to = dates.endOfMonth(to);
    }
    const input: ReportDocInput = { kind: req.kind, shop, generatedAt };
    let tag = `${from}${to === from ? "" : `_to_${to}`}`;
    if (needsCentre) input.centre = reportCentre.build(from, to);
    else if (req.kind === "customer-statement") {
      if (!req.customerId) throw new Error("Choose a customer");
      input.customerStatement = customers.statement(req.customerId);
      tag = input.customerStatement.customer.name;
    } else {
      if (!req.supplier) throw new Error("Choose a supplier");
      input.supplierStatement = purchaseOrders.statement(req.supplier, { from: req.from, to: req.to });
      tag = `${req.supplier}_${req.from}_to_${req.to}`;
    }
    const safe = `${reportTitles[req.kind]}_${tag}`.replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/_+/g, "_");
    return { fileName: `${safe}.pdf`, html: (o?: { forPdf?: boolean }) => buildReportHtml(input, o) };
  };

  const publicUser = (u: User) => ({ id: u.id, name: u.name, role: u.role, pinLength: u.pinLength });

  /** The signed-in user, or an error. Re-reads the account so a deactivated or demoted user loses access at once. */
  const authorize = (permission?: Permission): User => {
    if (!current) throw new Error("Please sign in");
    const fresh = users.get(current.id);
    if (!fresh || !fresh.active) {
      current = null;
      throw new Error("Please sign in");
    }
    current = fresh;
    if (permission && !allowed(fresh.role, permission)) {
      throw new Error("You do not have permission to do that");
    }
    return fresh;
  };

  const sessionInfo = (): SessionInfo => {
    const user = current ? users.get(current.id) : undefined;
    const active = user && user.active ? user : null;
    if (!active) current = null;
    return {
      needsSetup: users.count() === 0,
      user: active ? publicUser(active) : null,
      permissions: active ? permissionsOf(active.role) : [],
      shift: active ? (shifts.current() ?? null) : null,
    };
  };

  const withStock = (list: ReturnType<ProductService["list"]>): ProductWithStock[] => {
    const levels = inventory.stockLevels();
    return list.map((p) => ({ ...p, stock: levels[p.id] ?? 0 }));
  };
  const one = (id: string): ProductWithStock => {
    const p = products.get(id);
    if (!p) throw new Error("Product not found");
    return { ...p, stock: inventory.stockOf(id) };
  };
  const variantState = (v: { id: string; available: number; sold_out_on: string | null }, productId = ""): { available: boolean; unavailableReason: string | null; stock: number | null } => {
    const owner = productId || (db.prepare("SELECT product_id FROM variants WHERE id = ?").get(v.id) as { product_id: string }).product_id;
    const why = unavailableReason({ available: v.available === 1, soldOutOn: v.sold_out_on, rules: rulesFor(db, owner).variant.get(v.id) ?? [] }, new Date(now()));
    const vs = db.prepare("SELECT p.variant_stock AS on1, (SELECT COALESCE(SUM(qty_delta), 0) FROM stock_movements WHERE variant_id = ?) AS q FROM products p WHERE p.id = ?").get(v.id, owner) as { on1: number; q: number };
    return { available: why === null, unavailableReason: why, stock: vs.on1 === 1 ? Math.round(vs.q * 1e6) / 1e6 : null };
  };
  const match = (m: ReturnType<typeof lookupCode> & object): ItemMatch => {
    const v = m.variantId ? (db.prepare("SELECT id, name, sku, barcode, price_minor, available, sold_out_on FROM variants WHERE id = ?").get(m.variantId) as { id: string; name: string; sku: string | null; barcode: string | null; price_minor: number; available: number; sold_out_on: string | null }) : null;
    return {
      product: one(m.productId),
      variant: v ? { id: v.id, name: v.name, sku: v.sku, barcode: v.barcode, priceMinor: v.price_minor, ...variantState(v) } : null,
      matchedOn: m.matchedOn,
    };
  };
  const receipt = (sale: Sale): string => {
    const s = settings.get();
    return formatReceipt(sale, {
      storeName: s.storeName,
      currency: s.currency,
      locale: s.locale,
      width: s.receiptWidth,
      footer: s.receiptFooter,
    });
  };

  const refundText = (refundId: string): string => {
    const r = refunds.get(refundId);
    const sale = r ? sales.get(r.saleId) : undefined;
    if (!r || !sale) throw new Error("Refund not found");
    const st = settings.get();
    return formatRefundReceipt(r, sale, { storeName: st.storeName, currency: st.currency, locale: st.locale, width: st.receiptWidth, footer: st.receiptFooter });
  };

  const view = (summary: ReturnType<ShiftService["summary"]>, user: User): ShiftSummaryView => {
    const reveal = allowed(user.role, "reports.view") || summary.shift.status === "closed";
    return { ...summary, expectedCashMinor: reveal ? summary.expectedCashMinor : null };
  };

  const openShiftOrThrow = () => {
    const shift = shifts.current();
    if (!shift) throw new Error("Open a shift before selling");
    return shift;
  };

  /** Take cash for a business payment out of the open drawer, so the shift count stays honest. */
  const drawerOut = (user: User, amountMinor: number, reason: string) => {
    if (amountMinor <= 0) return;
    const shift = shifts.current();
    if (!shift) throw new Error("Open a shift to pay from the drawer");
    try {
      shifts.addCashMovement(shift.id, user.id, -amountMinor, reason);
    } catch {
      throw new Error("There is not enough cash in the drawer for that payment");
    }
  };


  // ---- Direct receipt printing -------------------------------------------
  /**
   * Build and send one print job. This never throws: if no printer is set up it says so (the screen then uses the
   * system print window), and if the printer cannot be reached it returns a plain message, so a sale is never held up.
   */
  const isSet = (cfg: { transport: string; systemName: string; host: string }) => (cfg.transport === "system" ? !!cfg.systemName : !!cfg.host);
  const deliver = (cfg: { transport: string; systemName: string; host: string; port: number; devicePath?: string }, bytes: Uint8Array) =>
    cfg.transport === "system"
      ? (hooks.printing?.sendSystem ?? sendToSystemPrinter)(cfg.systemName, bytes)
      : cfg.transport === "device"
        ? (hooks.printing?.sendDevice ?? writeToDevice)(cfg.devicePath ?? "", bytes)
        : (hooks.printing?.send ?? sendToPrinter)(cfg.host, cfg.port, bytes);

  interface JobOpts {
    logo?: boolean;
    drawer?: boolean;
    /** What kind of slip this is, so routing can pick the printer. Default: receipt. */
    kind?: JobKind;
    stationId?: string | null;
    /** A printer chosen by the caller (the test button, a split kitchen ticket). null means "no printer". */
    target?: PrinterTarget | null;
    /** The slip as plain text at a width, for printers that take plain text and for the PDF fallback. */
    text?: (chars: number) => string;
    title?: string;
    /** The paper of the printer or the shop, for the PDF. */
    paperMm?: 58 | 80;
  }
  /** Save a slip as a PDF in the printouts folder (the app's data folder), keeping the newest 200. Never throws. */
  const savePdf = async (text: string, title: string, paperMm: 58 | 80): Promise<string | undefined> => {
    const dir = hooks.printing?.fallbackDir;
    if (!dir) return undefined;
    try {
      const { mkdir, writeFile, readdir, unlink } = await import("node:fs/promises");
      await mkdir(dir, { recursive: true });
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
      const file = join(dir, `${title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "slip"}-${stamp}.pdf`);
      await writeFile(file, textToPdf(text, { widthMm: paperMm, title, now: new Date(now()) }));
      const old = (await readdir(dir)).filter((f) => f.endsWith(".pdf")).sort();
      for (const f of old.slice(0, Math.max(0, old.length - 200))) await unlink(join(dir, f)).catch(() => undefined);
      return file;
    } catch {
      return undefined;
    }
  };

  const sendJob = async (build: (o: JobOptions & { chars: number }) => Uint8Array, opts: JobOpts = {}): Promise<PrintResult> => {
    const target = opts.target !== undefined ? opts.target : routing.resolve(opts.kind ?? "receipt", { stationId: opts.stationId ?? hooks.station?.id });
    const s = settings.get();
    const paperMm = opts.paperMm ?? target?.paperMm ?? paperForWidth(s.receiptWidth);
    // With the PDF fallback on, a slip nobody could print is kept as a file so it is not lost.
    const keep = async (): Promise<string | undefined> => (opts.text && routing.pdfFallback() ? savePdf(opts.text(PAPER_CHARS[paperMm]), opts.title ?? opts.kind ?? "slip", paperMm) : undefined);
    if (!target) {
      const savedTo = await keep();
      return savedTo ? { status: "no_printer", savedTo } : { status: "no_printer" };
    }
    try {
      const paper = paperMm;
      const chars = PAPER_CHARS[paper];
      let bytes: Uint8Array;
      if (target.protocol === "text" && opts.text) bytes = plainTextJob(opts.text(chars));
      else {
        const logo = opts.logo ? await logoRaster(s.businessLogo, paper, hooks.printing?.decodeLogo) : null;
        bytes = build({ paper, logo, openDrawer: !!opts.drawer && target.openDrawer, drawerPin: target.drawerPin, drawerPulseMs: target.drawerPulseMs, chars });
      }
      await deliver(target, bytes);
      return { status: "printed" };
    } catch (e) {
      const savedTo = await keep();
      return { status: "failed", message: e instanceof Error && e.message ? e.message : "The receipt printer did not answer.", ...(savedTo ? { savedTo } : {}) };
    }
  };

  // ---- CSV helpers -------------------------------------------------------
  const maxCsvChars = 5_000_000;
  /** The file and choices of the last preview. An import is only allowed for exactly that. */
  let previewed: string | null = null;
  const csvFingerprint = (text: string, o: ProductCsvOptions) =>
    createHash("sha256")
      .update(JSON.stringify([text, o.updateExisting ?? true, o.fixStock === true]))
      .digest("hex");
  const csvText = (text: unknown): string => {
    if (typeof text !== "string") throw new Error("Choose a CSV file first");
    if (text.length > maxCsvChars) throw new Error("That file is too big to import at once (over 5 MB). Please split it into smaller files.");
    return text;
  };
  /** The catalogue file has a row per variant, so it is allowed to be bigger: 12 MB is about 45,000 items (see scripts/bench-catalog.mjs). */
  const maxCatalogCsvChars = 12_000_000;
  const catalogText = (text: unknown): string => {
    if (typeof text !== "string") throw new Error("Choose a CSV file first");
    if (text.length > maxCatalogCsvChars) throw new Error("That file is too big to import at once (over 12 MB). Please split it into smaller files.");
    return text;
  };
  let previewedCatalog: string | null = null;
  const catalogFingerprint = (text: string, o: CatalogCsvChoices) =>
    createHash("sha256").update(JSON.stringify(["catalog", text, o.updateExisting ?? true, o.skipBadRows === true])).digest("hex");
  const csvReport = (r: ImportResult): ProductCsvReport => ({
    dryRun: r.dryRun,
    created: r.created,
    updated: r.updated,
    skipped: r.skipped,
    failed: r.failed,
    stockAdjustments: r.stockAdjustments,
    rows: r.rows,
    issues: r.issues,
    nothingWritten: r.nothingWritten,
  });
  const csvFiles = () => {
    if (!hooks.files) throw new Error("Opening and saving files is not available here");
    return hooks.files;
  };

  return {
    // ---- Session -------------------------------------------------------
    async session() {
      return sessionInfo();
    },
    async loginUsers() {
      return users.list().map(publicUser);
    },
    async setupOwner(name, pin) {
      if (users.count() > 0) throw new Error("Setup has already been completed");
      current = users.create({ name, pin, role: "owner" });
      return sessionInfo();
    },
    async login(userId, pin) {
      try {
        current = users.authenticate(userId, pin);
      } catch (e) {
        // Wrong PINs and lock-outs are recorded (never the PIN). Nobody is signed in, so there is no actor.
        const who = users.get(userId);
        note(null, {
          action: "login.failed",
          entity: "user",
          entityId: userId,
          summary: `Failed sign-in${who ? ` for ${who.name}` : ""}: ${(e as Error).message}`,
          detail: { name: who?.name ?? null, role: who?.role ?? null },
        });
        throw e;
      }
      return sessionInfo();
    },
    async logout() {
      current = null;
      return sessionInfo();
    },
    async getSettings() {
      return settings.get();
    },

    // ---- Selling -------------------------------------------------------
    async listProducts() {
      authorize("sell");
      return withStock(products.list({ kind: "product" }));
    },
    async searchProducts(query) {
      authorize("sell");
      if (!query.trim()) return withStock(products.list({ kind: "product" }));
      // Items found through a variant's name, SKU or barcode count too.
      const ids = [...new Set(searchItems(db, query, 200).map((m) => m.productId))].slice(0, 50);
      const found = ids.map((id) => products.get(id)).filter((p): p is NonNullable<typeof p> => !!p);
      return withStock(found);
    },
    async findByBarcode(barcode) {
      authorize("sell");
      // A variant's code finds its item, so older callers do not miss it.
      const found = lookupCode(db, barcode);
      return found ? one(found.productId) : null;
    },
    async lookupCode(code) {
      authorize("sell");
      const found = lookupCode(db, code);
      return found ? match(found) : null;
    },
    async searchItems(query) {
      authorize("sell");
      return searchItems(db, query).map(match);
    },
    async quoteItem(input) {
      authorize("sell");
      if (!input || typeof input !== "object" || typeof input.productId !== "string") throw new Error("Choose an item to price");
      if (input.discount) authorize("discount");
      return quoteLine(db, input.productId, {
        variantId: typeof input.variantId === "string" ? input.variantId : null,
        qty: input.qty,
        selections: Array.isArray(input.selections) ? input.selections.map((x) => ({ groupId: x.groupId, valueId: x.valueId, ...(x.qty !== undefined ? { qty: x.qty } : {}) })) : [],
        components: Array.isArray(input.components) ? input.components.map((c) => ({ slotId: c.slotId, choiceId: c.choiceId })) : [],
        discount: input.discount ?? null,
      }, new Date(now()));
    },
    async getBundle(productId) {
      authorize("sell");
      return bundles.get(productId) ?? null;
    },
    async saveBundle(productId, input) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const before = bundles.get(productId) ?? null;
        const after = bundles.save(productId, input);
        note(user, { action: "catalog.bundle", entity: "product", entityId: productId, summary: `${before ? "Changed" : "Made"} deal ${products.get(productId)?.name ?? productId}`, detail: { before, after } });
        return after;
      })();
    },
    async clearBundle(productId) {
      const user = authorize("products.manage");
      db.transaction(() => {
        const before = bundles.get(productId) ?? null;
        bundles.clear(productId);
        note(user, { action: "catalog.bundle", entity: "product", entityId: productId, summary: `Stopped selling ${products.get(productId)?.name ?? productId} as a deal`, detail: { before, after: null } });
      })();
    },
    // ---- Owner phone view (the owner manages it here; the phone itself talks to the gateway) ----
    async getOwnerView() {
      authorize("settings.manage");
      return ownerViewStatus();
    },
    async setOwnerView(enabled) {
      const user = authorize("settings.manage");
      db.transaction(() => {
        const was = ownerView.isEnabled();
        ownerView.setEnabled(enabled === true);
        if (was !== (enabled === true)) note(user, { action: enabled ? "ownerview.enable" : "ownerview.disable", entity: "owner_view", summary: enabled ? "Switched the owner phone view on" : "Switched the owner phone view off" });
      })();
      await hooks.ownerViewChanged?.();
      return ownerViewStatus();
    },
    async setOwnerViewNetwork(port, lan) {
      const user = authorize("settings.manage");
      db.transaction(() => {
        const before = ownerView.network();
        const after = ownerView.setNetwork({ port, lan: lan === true });
        if (before.port !== after.port || before.lan !== after.lan) {
          note(user, { action: "ownerview.network", entity: "owner_view", summary: `Phone view: port ${after.port}, ${after.lan ? "other devices on the shop's WiFi may connect" : "this computer only"}`, detail: { before, after } });
        }
      })();
      await hooks.ownerViewChanged?.();
      return ownerViewStatus();
    },
    async setOwnerViewTunnel(host, sessionHours, idleMinutes) {
      const user = authorize("settings.manage");
      db.transaction(() => {
        const before = ownerView.tunnel();
        const after = ownerView.setTunnel({ host, sessionHours, idleMinutes });
        if (before.host !== after.host || before.sessionHours !== after.sessionHours || before.idleMinutes !== after.idleMinutes) {
          note(user, { action: "ownerview.tunnel", entity: "owner_view", summary: `Phone view from outside the shop: ${after.host ? `tunnel ${after.host}` : "off"}, signed in for ${after.sessionHours} h, ${after.idleMinutes ? `signed out after ${after.idleMinutes} min unused` : "no idle limit"}`, detail: { before, after } });
        }
      })();
      await hooks.ownerViewChanged?.();
      return ownerViewStatus();
    },
    async createOwnerPairing() {
      const user = authorize("settings.manage");
      return db.transaction(() => {
        const r = ownerView.createPairing(user.id);
        note(user, { action: "ownerview.code", entity: "owner_view", summary: "Made a pairing code for the owner phone view" });
        return r;
      })();
    },
    async listStations() {
      authorize("settings.manage");
      return stations.list();
    },
    async addStation(input) {
      const user = authorize("settings.manage");
      return db.transaction(() => {
        const station = stations.create(input, user.id);
        const r = stations.createPairing(station.id, user.id);
        note(user, { action: "station.add", entity: "station", entityId: station.id, summary: `Added station ${station.name} (${station.kind})`, detail: { kind: station.kind } });
        return { station, ...r };
      })();
    },
    async newStationCode(stationId) {
      const user = authorize("settings.manage");
      return db.transaction(() => {
        const s = stations.get(stationId);
        const r = stations.createPairing(stationId, user.id);
        note(user, { action: "station.code", entity: "station", entityId: stationId, summary: `Made a pairing code for station ${s?.name ?? stationId}` });
        return r;
      })();
    },
    async renameStation(stationId, name) {
      const user = authorize("settings.manage");
      return db.transaction(() => {
        const before = stations.get(stationId);
        const after = stations.rename(stationId, name);
        note(user, { action: "station.rename", entity: "station", entityId: stationId, summary: `Renamed station ${before?.name} to ${after.name}` });
        return after;
      })();
    },
    async getStationServer() {
      authorize("settings.manage");
      return stationStatus();
    },
    async setStationServer(input) {
      const user = authorize("settings.manage");
      if (!input || typeof input !== "object") throw new Error("Not a valid request");
      db.transaction(() => {
        const before = stations.config();
        if (input.port === ownerView.network().port) throw new Error("The phone view already uses that port. Choose a different one");
        const after = stations.setConfig({ enabled: input.enabled === true, port: input.port, lan: input.lan === true, tunnelHost: input.tunnelHost });
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          note(user, { action: "station.settings", entity: "station", summary: `Stations: ${after.enabled ? "on" : "off"}, port ${after.port}, ${after.lan ? "other devices on the shop's WiFi may connect" : "this computer only"}${after.tunnelHost ? `, tunnel ${after.tunnelHost}` : ""}`, detail: { before, after } });
        }
      })();
      await hooks.stationsChanged?.();
      return stationStatus();
    },
    async setStationCategories(stationId, categoryIds) {
      const user = authorize("settings.manage");
      if (!Array.isArray(categoryIds)) throw new Error("Choose the categories as a list");
      return db.transaction(() => {
        const station = stations.get(stationId);
        if (!station) throw new Error("Station not found");
        if (station.kind !== "kitchen" && station.kind !== "bar") throw new Error("Only kitchen and bar screens can be limited to categories");
        feed.setCategories(stationId, categoryIds);
        const after = stations.get(stationId)!;
        note(user, { action: "station.categories", entity: "station", entityId: stationId, summary: `${station.name} now shows ${after.categoryIds.length ? `${after.categoryIds.length} categor${after.categoryIds.length === 1 ? "y" : "ies"}` : "everything"}`, detail: { categoryIds: after.categoryIds } });
        return after;
      })();
    },
    // ---- Printers and print routing (owner only) ---------------------------
    async listPrinters() {
      authorize("settings.manage");
      return { printers: routing.list(), defaultPrinter: routing.defaultPrinter(), routes: routing.routes(), pdfFallback: routing.pdfFallback() };
    },
    async savePrinter(id, input) {
      const user = authorize("settings.manage");
      return db.transaction(() => {
        const p = id ? routing.update(id, input) : routing.add(input);
        note(user, { action: id ? "printer.update" : "printer.add", entity: "printer", entityId: p.id, summary: `${id ? "Changed" : "Added"} printer ${p.name} (${p.transport})`, detail: { transport: p.transport, protocol: p.protocol } });
        return p;
      })();
    },
    async removePrinter(id) {
      const user = authorize("settings.manage");
      return db.transaction(() => {
        const p = routing.remove(id);
        note(user, { action: "printer.remove", entity: "printer", entityId: id, summary: `Removed printer ${p.name}` });
        return routing.list();
      })();
    },
    async setPrintRoute(route) {
      const user = authorize("settings.manage");
      return db.transaction(() => {
        const out = routing.setRoute(route);
        note(user, { action: "printer.route", entity: "printer", summary: `${route.printerId ? "Set" : "Cleared"} the printer for ${route.jobKind}${route.categoryId ? " by category" : ""}${route.stationId ? " for a station" : ""}`, detail: { ...route } });
        return out;
      })();
    },
    async setPrintPdfFallback(on) {
      const user = authorize("settings.manage");
      const v = routing.setPdfFallback(on === true);
      note(user, { action: "printer.pdf", entity: "printer", summary: `Saving slips as PDF when there is no printer: ${v ? "on" : "off"}` });
      return v;
    },
    async testPrinter(id, openDrawer) {
      authorize("settings.manage");
      const target = routing.get(id);
      if (!target) throw new Error("Printer not found");
      const s = settings.get();
      const text = (w: number) => ["PRINTER TEST", `${target.name}`, `${target.transport}${target.transport === "network" ? ` ${target.host}:${target.port}` : ""}`, "1234567890".repeat(5).slice(0, w), s.storeName].join("\n");
      return sendJob((o) => printerTestJob(s.storeName, { ...o, openDrawer: !!openDrawer }), { logo: true, target, text, title: "Printer test", drawer: !!openDrawer });
    },
    async listDevicePorts() {
      authorize("settings.manage");
      return (hooks.printing?.listDevices ?? (() => listDevicePrinters()))();
    },
    async removeStation(stationId) {
      const user = authorize("settings.manage");
      return db.transaction(() => {
        const phone = ownerView.devices().find((d) => d.id === stationId && !d.revokedAt);
        if (phone) {
          ownerView.revoke(stationId);
          note(user, { action: "ownerview.revoke", entity: "owner_view", entityId: stationId, summary: `Removed phone: ${phone.name}` });
        } else {
          const s = stations.remove(stationId);
          note(user, { action: "station.remove", entity: "station", entityId: stationId, summary: `Removed station ${s.name} (${s.kind})` });
        }
        return stations.list();
      })();
    },
    async revokeOwnerDevice(deviceId) {
      const user = authorize("settings.manage");
      return db.transaction(() => {
        const before = ownerView.devices().find((d) => d.id === deviceId);
        const d = ownerView.revoke(deviceId);
        if (before && !before.revokedAt) note(user, { action: "ownerview.revoke", entity: "owner_view", entityId: deviceId, summary: `Removed phone: ${d.name}` });
        return ownerViewStatus();
      })();
    },
    async getAvailability(productId) {
      authorize("sell");
      return availability.get(productId, new Date(now()));
    },
    async saveAvailabilityRules(productId, variantId, rules) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const before = availability.get(productId);
        const saved = availability.setRules(productId, variantId, rules);
        note(user, { action: "catalog.availability", entity: "product", entityId: productId, summary: `${saved.length === 0 ? "Removed the schedule of" : "Set the schedule of"} ${products.get(productId)?.name ?? productId}`, detail: { variantId, before: variantId ? before.variants[variantId] ?? [] : before.item, after: saved } });
        return saved;
      })();
    },
    async setSoldOut(input) {
      // Marking things sold out is an everyday job at the counter, so it needs only the sell permission; every change is audited.
      const user = authorize("sell");
      if (!input || !Array.isArray(input.targets)) throw new Error("Choose at least one item");
      return db.transaction(() => {
        const scope = input.scope === "until_restocked" ? "until_restocked" : "today";
        const r = availability.setSoldOut(input.targets, input.soldOut === true, scope, new Date(now()));
        if (r.changed > 0) {
          note(user, { action: "catalog.availability", entity: "product", entityId: input.targets[0]!.productId, summary: `${input.soldOut ? "Sold out" : "Back on"}${scope === "today" ? " today" : ""}: ${r.names.slice(0, 5).join(", ")}${r.names.length > 5 ? ` and ${r.names.length - 5} more` : ""}`, detail: { scope, soldOut: input.soldOut === true, items: r.names } });
        }
        return r;
      })();
    },
    async posCatalog() {
      authorize("sell");
      return loadPosCatalog(db, new Date(now()));
    },
    async checkout(input): Promise<CheckoutResult> {
      const user = authorize("sell");
      if ((input.onAccountMinor ?? 0) > 0) authorize("khata.use");
      if (input.lines.some((l) => (l.discountMinor ?? 0) > 0)) authorize("discount");
      // Changing a price on purpose is its own permission. A price the screen merely showed is only checked
      // against the catalogue (PRICE_MISMATCH), so it needs none.
      const overriding = input.lines.some((l) => l.priceOverride !== undefined);
      if (overriding) authorize("price.override");
      const shift = openShiftOrThrow();
      const sale = db.transaction(() => {
        // The flags that skip price checks are set here and never taken from the page.
        const made = sales.checkout({
          lines: input.lines,
          payments: input.payments,
          customerId: input.customerId,
          redeemPoints: input.redeemPoints,
          walletMinor: input.walletMinor,
          onAccountMinor: input.onAccountMinor,
          allowNegativeStock: input.allowNegativeStock,
          requestId: input.requestId,
          shiftId: shift.id,
          userId: user.id,
          cashier: user.name,
          allowPriceOverride: allowed(user.role, "price.override"),
          trustedPrices: false,
        });
        const discounts = input.lines
          .filter((l) => (l.discountMinor ?? 0) > 0)
          .map((l) => {
            const p = products.get(l.productId);
            return { name: p?.name ?? l.productId, listPriceMinor: p?.priceMinor ?? null, soldAtMinor: l.unitPriceMinor ?? p?.priceMinor ?? null, discountMinor: l.discountMinor ?? 0 };
          });
        // A repeated request returns the sale that is already saved: it must not be noted twice.
        if (discounts.length > 0 && !audit.has("sale.discount", made.id)) {
          note(user, {
            action: "sale.discount",
            entity: "sale",
            entityId: made.id,
            summary: `Discount on ${made.receiptNo}`,
            detail: { receiptNo: made.receiptNo, totalMinor: made.totalMinor, lines: discounts },
          });
        }
        const changed = made.items.filter((i) => i.pricing?.override);
        if (changed.length > 0 && !audit.has("price.override", made.id)) {
          note(user, {
            action: "price.override",
            entity: "sale",
            entityId: made.id,
            summary: `Price changed on ${made.receiptNo}: ${changed.map((i) => i.name).join(", ")}`,
            detail: {
              receiptNo: made.receiptNo,
              lines: changed.map((i) => ({ name: i.name, quotedUnitMinor: i.pricing!.quotedUnitPriceMinor, soldUnitMinor: i.pricing!.soldUnitPriceMinor, reason: i.pricing!.override!.reason })),
            },
          });
        }
        return made;
      })();
      return { sale, receipt: receipt(sale) };
    },
    async recentSales(limit = 50) {
      authorize("sell");
      return sales.recent(limit);
    },
    async receiptText(saleId) {
      authorize("sell");
      const sale = sales.get(saleId);
      if (!sale) throw new Error("Sale not found");
      return receipt(sale);
    },
    async voidSale(saleId, reason) {
      const user = authorize("void");
      const shift = openShiftOrThrow();
      const sale = sales.get(saleId);
      if (!sale) throw new Error("Sale not found");
      return db.transaction(() => {
        // A sale on installments: with no payment taken yet its charge and fees come off with it; with payments it cannot be voided.
        const agreement = installments.agreementForSale(saleId);
        if (agreement && agreement.status !== "cancelled") {
          if (agreement.paymentCount > 0) throw new Error("This sale is on an installment agreement that has payments, so it cannot be voided");
          const cancelled = installments.cancel(agreement.id, `Sale ${sale.receiptNo} voided: ${reason}`, user.id);
          note(user, { action: "installment.cancel", entity: "installment", entityId: agreement.id, summary: `Cancelled ${cancelled.number} because ${sale.receiptNo} was voided`, detail: { saleId } });
        }
        // If the sale was rung up in an earlier shift, that shift's cash is already
        // counted and closed, so the refund comes out of today's drawer.
        if (sale.status === "completed" && sale.shiftId !== shift.id) {
          const cash =
            sale.payments.filter((p) => p.method === "cash").reduce((s, p) => s + p.amountMinor, 0) -
            sale.changeMinor;
          if (cash > 0) {
            try {
              shifts.addCashMovement(shift.id, user.id, -cash, `Refund for voided ${sale.receiptNo}`, { type: "void", id: sale.id });
            } catch {
              throw new Error("There is not enough cash in the drawer to refund this sale");
            }
          }
        }
        const voided = sales.voidSale(saleId, reason);
        note(user, {
          action: "sale.void",
          entity: "sale",
          entityId: saleId,
          summary: `Voided ${sale.receiptNo} (${moneyText(sale.totalMinor)}): ${reason.trim()}`,
          detail: { receiptNo: sale.receiptNo, totalMinor: sale.totalMinor, reason: reason.trim(), fromEarlierShift: sale.shiftId !== shift.id },
        });
        return voided;
      })();
    },

    async refundSale(input) {
      const user = authorize("refund");
      const shift = openShiftOrThrow();
      const onInstallments = installments.agreementForSale(String((input as { saleId?: string }).saleId ?? ""));
      if (onInstallments && onInstallments.status !== "cancelled") throw new Error("This sale is on an installment agreement, so it cannot be refunded here. Cancel the agreement first");
      return db.transaction(() => {
        const r = refunds.refund(input, { userId: user.id, userName: user.name, shiftId: shift.id });
        if (!audit.has("sale.refund", r.id)) {
          note(user, {
            action: "sale.refund",
            entity: "refund",
            entityId: r.id,
            summary: `Refunded ${moneyText(r.amountMinor)} on ${r.receiptNo} by ${r.method.replace("_", " ")}: ${r.reason}`,
            detail: { saleId: r.saleId, receiptNo: r.receiptNo, amountMinor: r.amountMinor, method: r.method, restock: r.restock, reference: r.reference, lines: r.lines.map((l) => ({ name: l.name, qty: l.qty, amountMinor: l.amountMinor })) },
          });
        }
        return r;
      })();
    },
    async refundableSale(saleId) {
      authorize("refund");
      return refunds.refundable(saleId);
    },
    async listAudit(query) {
      authorize("audit.view");
      return audit.list(query ?? {});
    },
    async refundReceiptText(refundId) {
      authorize("refund");
      return refundText(refundId);
    },
    async recentRefunds(limit = 50) {
      authorize("refund");
      return refunds.recent(limit);
    },

    // ---- Shifts and cash ----------------------------------------------
    async openShift(openingCashMinor) {
      const user = authorize("sell");
      shifts.open(user.id, openingCashMinor);
      return sessionInfo();
    },
    async shiftSummary(shiftId) {
      const user = authorize("sell");
      const id = shiftId ?? shifts.current()?.id;
      if (!id) throw new Error("No shift is open");
      const summary = shifts.summary(id);
      // Anyone selling may see the shift currently open (they are working on it);
      // other people's past shifts are for managers and owners.
      const isCurrent = summary.shift.status === "open";
      if (!isCurrent && summary.shift.userId !== user.id && !allowed(user.role, "shifts.manage_all")) {
        throw new Error("You do not have permission to do that");
      }
      return view(summary, user);
    },
    async cashMovement(amountMinor, reason) {
      const user = authorize("cash.movement");
      const shift = openShiftOrThrow();
      db.transaction(() => {
        shifts.addCashMovement(shift.id, user.id, amountMinor, reason);
        note(user, { action: "cash.movement", entity: "shift", entityId: shift.id, summary: `${amountMinor > 0 ? "Cash put in" : "Cash taken out"}: ${moneyText(Math.abs(amountMinor))} (${reason.trim()})`, detail: { amountMinor, reason: reason.trim() } });
      })();
      return view(shifts.summary(shift.id), user);
    },
    async closeShift(countedCashMinor, note) {
      const user = authorize("sell");
      const shift = openShiftOrThrow();
      if (shift.userId !== user.id && !allowed(user.role, "shifts.manage_all")) {
        throw new Error("Only the person who opened the shift, or a manager, can close it");
      }
      const closed = db.transaction(() => {
        const sum = shifts.close(shift.id, countedCashMinor, note);
        record({
          userId: user.id,
          userName: user.name,
          action: "shift.close",
          entity: "shift",
          entityId: shift.id,
          summary: `Closed shift: counted ${moneyText(countedCashMinor)}, expected ${moneyText(sum.expectedCashMinor)}`,
          detail: { expectedMinor: sum.expectedCashMinor, countedMinor: countedCashMinor, varianceMinor: countedCashMinor - sum.expectedCashMinor, note: note?.trim() || null },
        });
        return view(sum, user);
      })();
      hooks.afterShiftClose?.();
      return closed;
    },
    async recentShifts() {
      authorize("shifts.manage_all");
      return shifts.recent();
    },

    // ---- Catalogue and stock ------------------------------------------
    async createProduct(input, openingStock) {
      const user = authorize("products.manage");
      const created = db.transaction(() => {
        const p = products.create(input);
        if (openingStock !== undefined && openingStock !== 0) {
          inventory.adjust(p.id, openingStock, "opening stock");
          note(user, { action: "stock.adjust", entity: "product", entityId: p.id, summary: `Opening stock for ${p.name}: ${openingStock}`, detail: { name: p.name, qtyDelta: openingStock, reason: "opening stock" } });
        }
        return p;
      })();
      return one(created.id);
    },
    // ---- Catalogue ------------------------------------------------------
    async listCatalogCategories(includeInactive) {
      authorize();
      return categoriesCat.list(includeInactive === true);
    },
    async saveCatalogCategory(input) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const before = input.id ? categoriesCat.get(input.id) : undefined;
        const c = categoriesCat.save(input);
        note(user, { action: "catalog.category", entity: "category", entityId: c.id, summary: `${before ? "Changed" : "Added"} category ${c.name}`, detail: { before: before ?? null, after: c } });
        return c;
      })();
    },
    async setCatalogCategoryActive(id, active) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const c = categoriesCat.setActive(id, active);
        note(user, { action: "catalog.category", entity: "category", entityId: id, summary: `${active ? "Restored" : "Archived"} category ${c.name}`, detail: { active } });
        return c;
      })();
    },
    async listOptionGroups(includeInactive) {
      authorize();
      return optionsCat.list(includeInactive === true);
    },
    async saveOptionGroup(input) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const before = input.id ? optionsCat.get(input.id) : undefined;
        const g = optionsCat.save(input);
        note(user, { action: "catalog.option_group", entity: "option_group", entityId: g.id, summary: `${before ? "Changed" : "Added"} option group ${g.name}`, detail: { before: before ?? null, after: g } });
        return g;
      })();
    },
    async setOptionGroupActive(id, active) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const g = optionsCat.setActive(id, active);
        note(user, { action: "catalog.option_group", entity: "option_group", entityId: id, summary: `${active ? "Restored" : "Archived"} option group ${g.name}`, detail: { active } });
        return g;
      })();
    },
    async setItemOptionGroups(productId, groupIds) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const before = optionsCat.directGroupIds(productId);
        optionsCat.setItemGroups(productId, groupIds);
        note(user, { action: "catalog.item_options", entity: "product", entityId: productId, summary: `Changed the option groups of ${nameOfItem(productId)}`, detail: { before, after: groupIds } });
        return optionsCat.effectiveGroups(productId);
      })();
    },
    async setCategoryOptionGroups(categoryId, groupIds) {
      const user = authorize("products.manage");
      db.transaction(() => {
        const before = optionsCat.categoryGroupIds(categoryId);
        optionsCat.setCategoryGroups(categoryId, groupIds);
        note(user, { action: "catalog.item_options", entity: "category", entityId: categoryId, summary: `Changed the option groups of category ${categoriesCat.get(categoryId)?.name ?? ""}`, detail: { before, after: groupIds } });
      })();
    },
    async getItemCatalog(productId) {
      authorize();
      return itemCatalog(productId);
    },
    async saveItemCatalog(productId, patch) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const before = itemsCat.get(productId);
        itemsCat.setFields(productId, patch);
        const after = itemsCat.get(productId)!;
        note(user, { action: "catalog.item", entity: "product", entityId: productId, summary: `Changed how ${after.name} is sold`, detail: { sellType: { from: before?.sellType, to: after.sellType }, available: { from: before?.available, to: after.available }, attributes: { from: before?.attributes, to: after.attributes } } });
        return itemCatalog(productId);
      })();
    },
    async archiveItem(productId) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const f = itemsCat.archive(productId);
        note(user, { action: "catalog.item", entity: "product", entityId: productId, summary: `Archived ${f.name}`, detail: { active: false } });
        return itemCatalog(productId);
      })();
    },
    async restoreItem(productId) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const f = itemsCat.restore(productId);
        note(user, { action: "catalog.item", entity: "product", entityId: productId, summary: `Restored ${f.name}`, detail: { active: true } });
        return itemCatalog(productId);
      })();
    },
    async duplicateItem(productId, opts) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const r = itemsCat.duplicate(productId, opts);
        note(user, { action: "catalog.item", entity: "product", entityId: r.productId, summary: `Copied ${nameOfItem(productId)} as ${nameOfItem(r.productId)}`, detail: { copiedFrom: productId, variants: r.variants } });
        return r;
      })();
    },
    async listVariants(productId, includeInactive) {
      authorize();
      return variantsCat.list(productId, includeInactive === true);
    },
    async saveVariant(input) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const before = input.id ? variantsCat.get(input.id) : undefined;
        const v = variantsCat.save(input);
        note(user, {
          action: "catalog.variant", entity: "variant", entityId: v.id,
          summary: `${before ? "Changed" : "Added"} variant ${v.name} of ${nameOfItem(v.productId)}${before && before.priceMinor !== v.priceMinor ? `: price ${moneyText(before.priceMinor)} to ${moneyText(v.priceMinor)}` : ""}`,
          detail: { productId: v.productId, before: before ?? null, after: v },
        });
        return v;
      })();
    },
    async setVariantActive(id, active) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const v = variantsCat.setActive(id, active);
        note(user, { action: "catalog.variant", entity: "variant", entityId: id, summary: `${active ? "Restored" : "Archived"} variant ${v.name} of ${nameOfItem(v.productId)}`, detail: { active } });
        return v;
      })();
    },
    async listItemTemplates(includeInactive) {
      authorize();
      return templatesCat.list(includeInactive === true);
    },
    async saveItemTemplate(input) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const before = input.id ? templatesCat.get(input.id) : undefined;
        const t = templatesCat.save(input);
        note(user, { action: "catalog.template", entity: "item_template", entityId: t.id, summary: `${before ? "Changed" : "Added"} item template ${t.name}`, detail: { before: before ?? null, after: t } });
        return t;
      })();
    },
    async setItemTemplateActive(id, active) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const t = templatesCat.setActive(id, active);
        note(user, { action: "catalog.template", entity: "item_template", entityId: id, summary: `${active ? "Restored" : "Archived"} item template ${t.name}`, detail: { active } });
        return t;
      })();
    },
    async previewBulkPrice(input) {
      authorize("products.manage");
      return priceTools.previewBulk(input);
    },
    async applyBulkPrice(input) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const r = priceTools.applyBulk(input);
        const changed = r.rows.filter((x) => x.changed);
        const { rows, more } = capped(changed.map((x) => ({ kind: x.kind, id: x.id, name: x.name, from: x.fromMinor, to: x.toMinor })));
        note(user, { action: "catalog.bulk_price", entity: "product", entityId: null, summary: `Changed ${changed.length} price${changed.length === 1 ? "" : "s"} in one go`, detail: { change: input.change, roundTo: input.roundTo ?? 1, changed: changed.length, prices: rows, notListed: more } });
        return r;
      })();
    },
    async previewPriceGrid(productId, rows) {
      authorize("products.manage");
      return priceTools.previewGrid(productId, rows);
    },
    async applyPriceGrid(productId, rows) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const r = priceTools.applyGrid(productId, rows);
        const { rows: listed, more } = capped(r.rows.filter((x) => x.action !== "unchanged").map((x) => ({ name: x.name, action: x.action, from: x.fromPriceMinor, to: x.toPriceMinor })));
        note(user, { action: "catalog.price_grid", entity: "product", entityId: productId, summary: `Price grid for ${nameOfItem(productId)}: ${r.created} added, ${r.updated} changed`, detail: { created: r.created, updated: r.updated, unchanged: r.unchanged, variants: listed, notListed: more } });
        return r;
      })();
    },

    async catalogCsvTemplate() {
      authorize("products.manage");
      return catalogCsv.templateCsv({ bom: true });
    },
    async exportCatalogCsv(opts) {
      authorize("products.manage");
      return catalogCsv.exportCsv({ bom: true, versionStock: opts?.versionStock === true });
    },
    async previewCatalogCsv(text, options = {}) {
      authorize("products.manage");
      const body = catalogText(text);
      const result = catalogCsv.importCsv(body, { dryRun: true, updateExisting: options.updateExisting ?? true, onError: options.skipBadRows ? "skip" : "abort" });
      previewedCatalog = catalogFingerprint(body, options);
      return result;
    },
    async importCatalogCsv(text, options = {}, fileName) {
      const user = authorize("products.manage");
      const body = catalogText(text);
      if (previewedCatalog !== catalogFingerprint(body, options)) {
        throw new Error("Please look over the preview of this file before importing it");
      }
      previewedCatalog = null; // one preview, one import
      if (!hooks.backup) throw new Error("Backups are not available here, so the import was not started");
      let backupName: string;
      try {
        backupName = await hooks.backup();
      } catch (e) {
        throw new Error(`The import was not started because the backup before it failed${e instanceof Error && e.message ? `: ${e.message}` : ""}`);
      }
      return db.transaction(() => {
        const r = catalogCsv.importCsv(body, {
          updateExisting: options.updateExisting ?? true, onError: options.skipBadRows ? "skip" : "abort",
          fileName: typeof fileName === "string" ? fileName.replace(/[^\w.\- ]+/g, "_") : undefined, backupName: String(backupName), user: { id: user.id, name: user.name },
        });
        if (r.batchId) {
          note(user, {
            action: "catalog.import", entity: "menu_import_batch", entityId: r.batchId,
            summary: `Imported a catalogue file: ${r.itemsCreated} item${r.itemsCreated === 1 ? "" : "s"} and ${r.variantsCreated} variant${r.variantsCreated === 1 ? "" : "s"} added, ${r.itemsUpdated + r.variantsUpdated} changed${r.stockChanged ? `, stock set for ${r.stockChanged} version${r.stockChanged === 1 ? "" : "s"}` : ""}`,
            detail: { file: fileName ?? null, rows: r.rowsTotal, itemsCreated: r.itemsCreated, itemsUpdated: r.itemsUpdated, variantsCreated: r.variantsCreated, variantsUpdated: r.variantsUpdated, categoriesCreated: r.categoriesCreated, stockChanged: r.stockChanged, skipped: r.skipped, failed: r.failed, backup: String(backupName) },
          });
        }
        return r;
      })();
    },
    async lastCatalogImport() {
      authorize("products.manage");
      return catalogCsv.lastBatch() ?? null;
    },
    async undoCatalogImport() {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const r = catalogCsv.undoLast();
        note(user, { action: "catalog.import_undo", entity: "menu_import_batch", entityId: r.batchId, summary: `Undid the last catalogue import: ${r.removed} removed, ${r.restored} put back${r.stockRestored ? `, stock put back for ${r.stockRestored} version${r.stockRestored === 1 ? "" : "s"}` : ""}`, detail: { ...r } });
        return r;
      })();
    },

    async updateProduct(id, patch) {
      const user = authorize("products.manage");
      db.transaction(() => {
        const before = products.get(id);
        products.update(id, patch);
        const after = products.get(id);
        if (before && after && (before.priceMinor !== after.priceMinor || before.costMinor !== after.costMinor || before.taxRateBp !== after.taxRateBp)) {
          note(user, {
            action: "product.price",
            entity: "product",
            entityId: id,
            summary: `Changed ${after.name}${before.priceMinor !== after.priceMinor ? `: price ${moneyText(before.priceMinor)} to ${moneyText(after.priceMinor)}` : ""}`,
            detail: {
              name: after.name,
              priceMinor: { from: before.priceMinor, to: after.priceMinor },
              costMinor: { from: before.costMinor, to: after.costMinor },
              taxRateBp: { from: before.taxRateBp, to: after.taxRateBp },
            },
          });
        }
      })();
      return one(id);
    },
    async adjustStock(productId, qtyDelta, reason, variantId) {
      const user = authorize("stock.adjust");
      const product = products.get(productId);
      if (!product) throw new Error("Product not found");
      db.transaction(() => {
        inventory.adjust(productId, qtyDelta, reason, undefined, undefined, variantId ?? null);
        const vname = variantId ? (db.prepare("SELECT name FROM variants WHERE id = ?").get(variantId) as { name: string } | undefined)?.name : undefined;
        note(user, { action: "stock.adjust", entity: "product", entityId: productId, summary: `Stock of ${product.name}${vname ? ` (${vname})` : ""} changed by ${qtyDelta}: ${reason}`, detail: { name: product.name, ...(variantId ? { variantId, variant: vname } : {}), qtyDelta, reason } });
      })();
    },
    async getVariantStock(productId) {
      authorize("sell");
      return variantStock.get(productId);
    },
    async enableVariantStock(productId, allocations) {
      const user = authorize("stock.adjust");
      return db.transaction(() => {
        const before = variantStock.get(productId);
        const after = variantStock.enable(productId, allocations);
        note(user, { action: "stock.variant", entity: "product", entityId: productId, summary: `${products.get(productId)?.name ?? productId} now keeps stock per version`, detail: { before: before.total, after: after.variants.map((v) => ({ id: v.id, name: v.name, stock: v.stock })), unassigned: after.unassigned } });
        return after;
      })();
    },
    async disableVariantStock(productId) {
      const user = authorize("stock.adjust");
      return db.transaction(() => {
        const before = variantStock.get(productId);
        const after = variantStock.disable(productId);
        note(user, { action: "stock.variant", entity: "product", entityId: productId, summary: `${products.get(productId)?.name ?? productId} shares one stock again`, detail: { before: before.variants.map((v) => ({ id: v.id, name: v.name, stock: v.stock })), after: after.total } });
        return after;
      })();
    },
    async lowStock() {
      authorize("reports.view");
      return inventory.lowStock();
    },

    // ---- Orders and the kitchen -----------------------------------------
    async modifiers(includeInactive = false) {
      authorize("sell");
      return orders.modifiers({ includeInactive });
    },
    async addModifier(input) {
      authorize("products.manage");
      return orders.addModifier(input);
    },
    async updateModifier(id, patch) {
      authorize("products.manage");
      return orders.updateModifier(id, patch);
    },
    async openOrders() {
      authorize("sell");
      return orders.open();
    },
    async createOrder(input) {
      const user = authorize("sell");
      return orders.create({ ...input, userId: user.id });
    },
    async updateOrder(id, patch) {
      authorize("sell");
      return orders.update(id, patch);
    },
    async addOrderItem(orderId, input) {
      authorize("sell");
      return orders.addItem(orderId, input);
    },
    // Items already sent to the kitchen can only be changed by someone who may void.
    async setOrderItemQty(itemId, qty) {
      const user = authorize("sell");
      return orders.setItemQty(itemId, qty, { allowSent: allowed(user.role, "void") });
    },
    async removeOrderItem(itemId) {
      const user = authorize("sell");
      return orders.removeItem(itemId, { allowSent: allowed(user.role, "void") });
    },
    async sendToKitchen(orderId) {
      authorize("sell");
      return orders.sendToKitchen(orderId);
    },
    async kitchenBoard() {
      authorize("sell");
      return orders.kitchen();
    },
    async setKitchenStatus(orderId, status) {
      authorize("sell");
      return orders.setKitchenStatus(orderId, status);
    },
    async cancelOrder(orderId, reason) {
      const user = authorize("sell");
      const o = orders.get(orderId);
      // Food that is already being made is a loss, so cancelling it needs a manager.
      if (o?.items.some((i) => i.sent) && !allowed(user.role, "void")) {
        throw new Error("That order is already in the kitchen. Ask a manager to cancel it");
      }
      return orders.cancel(orderId, reason);
    },
    async payOrder(orderId, payments, loyalty) {
      const user = authorize("sell");
      if ((loyalty?.onAccountMinor ?? 0) > 0) authorize("khata.use");
      const shift = openShiftOrThrow();
      const sale = orders.pay(orderId, {
        payments, shiftId: shift.id, userId: user.id, cashier: user.name,
        redeemPoints: loyalty?.redeemPoints, walletMinor: loyalty?.walletMinor, onAccountMinor: loyalty?.onAccountMinor,
      });
      return { sale, receipt: receipt(sale) };
    },
    // ---- Customers, points and wallet ----------------------------------
    async searchCustomers(query) {
      authorize("customers.use");
      return customers.search(query);
    },
    async getCustomer(id) {
      authorize("customers.use");
      const c = customers.get(id);
      if (!c) throw new Error("Customer not found");
      return c;
    },
    // Customer audit lines name the customer and what changed, never the phone number or address themselves.
    async createCustomer(input) {
      const user = authorize("customers.use");
      return db.transaction(() => {
        const c = customers.create(input);
        note(user, { action: "customer.create", entity: "customer", entityId: c.id, summary: `Added customer ${c.name}`, detail: { fields: Object.keys(input).filter((k) => (input as unknown as Record<string, unknown>)[k]) } });
        return c;
      })();
    },
    async updateCustomer(id, patch) {
      const user = authorize("customers.manage");
      return db.transaction(() => {
        const before = customers.get(id);
        const c = customers.update(id, patch);
        const changed = Object.keys(patch).filter((k) => JSON.stringify((before as unknown as Record<string, unknown> | undefined)?.[k] ?? null) !== JSON.stringify((c as unknown as Record<string, unknown>)[k] ?? null));
        if (changed.length) note(user, { action: "customer.update", entity: "customer", entityId: id, summary: `Changed customer ${c.name}: ${changed.join(", ")}`, detail: { changed } });
        return c;
      })();
    },
    async customerHistory(id) {
      const user = authorize("customers.manage");
      return customers.history(id, allowed(user.role, "customers.view_spend"));
    },
    async customerLedger(id) {
      authorize("customers.manage");
      return customers.ledger(id);
    },
    async adjustCustomerPoints(id, delta, reason) {
      const user = authorize("customers.manage");
      return db.transaction(() => {
        const c = customers.adjustPoints(id, delta, reason, user.id);
        note(user, { action: "customer.points_adjust", entity: "customer", entityId: id, summary: `Adjusted points for ${c.name} by ${delta > 0 ? "+" : ""}${delta}: ${reason}`, detail: { delta, reason } });
        return c;
      })();
    },
    async adjustCustomerWallet(id, deltaMinor, reason) {
      const user = authorize("customers.manage");
      return db.transaction(() => {
        const c = customers.adjustWallet(id, deltaMinor, reason, user.id);
        note(user, { action: "customer.wallet_adjust", entity: "customer", entityId: id, summary: `Adjusted wallet of ${c.name} by ${deltaMinor > 0 ? "+" : "-"}${moneyText(Math.abs(deltaMinor))}: ${reason}`, detail: { deltaMinor, reason } });
        return c;
      })();
    },
    async topUpWallet(id, amountMinor, method, memo) {
      const user = authorize("customers.manage");
      if (method !== "cash" && method !== "card") throw new Error("Choose cash or card for the top-up");
      // Cash put in a wallet goes into the drawer, so it is recorded on the shift. Do both or neither.
      const shift = method === "cash" ? openShiftOrThrow() : null;
      return db.transaction(() => {
        const c = customers.topUp(id, amountMinor, [method === "cash" ? "Cash" : "Card", memo?.trim()].filter(Boolean).join(" · "), user.id);
        if (shift) shifts.addCashMovement(shift.id, user.id, amountMinor, `Wallet top-up for ${c.name}`);
        note(user, { action: "customer.wallet_topup", entity: "customer", entityId: id, summary: `Wallet top-up for ${c.name}: ${moneyText(amountMinor)} by ${method}`, detail: { amountMinor, method } });
        return c;
      })();
    },
    // ---- Khata: customers buying on account ---------------------------------------
    async owingCustomers() {
      authorize("khata.use");
      return customers.owing();
    },
    async customerStatement(id) {
      authorize("khata.use");
      return customers.statement(id);
    },
    async customerStatementText(id, width) {
      authorize("khata.use");
      const s = settings.get();
      return formatStatement(customers.statement(id), {
        storeName: s.storeName,
        currency: s.currency,
        locale: s.locale,
        width: width === 48 ? 48 : 32,
        footer: s.receiptFooter,
      });
    },
    async repayCustomer(id, amountMinor, method, memo) {
      const user = authorize("khata.use");
      if (method !== "cash" && method !== "card") throw new Error("Choose cash or card for the repayment");
      // Cash paid back goes into the drawer, so it is recorded on the shift. Do both or neither.
      const shift = method === "cash" ? openShiftOrThrow() : null;
      return db.transaction(() => {
        // Money against an installment agreement is taken on the agreement, so its dues are marked paid.
        const held = installments.outstandingForCustomer(id);
        const owes = customers.get(id)?.owedMinor ?? 0;
        if (held > 0 && owes - amountMinor < held) throw new Error(`Part of what this customer owes is on installment agreements. Take those payments on the agreement. Other khata can be paid back up to ${moneyText(Math.max(0, owes - held))}`);
        const c = customers.repay(id, amountMinor, method, memo, user.id);
        if (shift) shifts.addCashMovement(shift.id, user.id, amountMinor, `Khata repayment from ${c.name}`);
        note(user, { action: "khata.repay", entity: "customer", entityId: id, summary: `Khata repayment from ${c.name}: ${moneyText(amountMinor)} by ${method}`, detail: { amountMinor, method } });
        return c;
      })();
    },
    async setCreditLimit(id, limitMinor) {
      const user = authorize("khata.manage");
      return db.transaction(() => {
        const before = customers.get(id)?.creditLimitMinor ?? null;
        const c = customers.setCreditLimit(id, limitMinor);
        note(user, { action: "khata.credit_limit", entity: "customer", entityId: id, summary: `Credit limit of ${c.name}: ${before === null ? "none" : moneyText(before)} to ${limitMinor === null ? "none" : moneyText(limitMinor)}`, detail: { fromMinor: before, toMinor: limitMinor } });
        return c;
      })();
    },
    async writeOffCustomer(id, reason, amountMinor) {
      const user = authorize("khata.manage");
      const held = installments.outstandingForCustomer(id);
      if (held > 0 && (customers.get(id)?.owedMinor ?? 0) - (amountMinor ?? Number.MAX_SAFE_INTEGER) < held) throw new Error("Part of what this customer owes is on installment agreements, which cannot be written off here");
      return db.transaction(() => {
        const owedBefore = customers.get(id)?.owedMinor ?? 0;
        const c = customers.writeOff(id, reason, amountMinor ?? null, user.id);
        const wrote = owedBefore - c.owedMinor;
        note(user, { action: "khata.writeoff", entity: "customer", entityId: id, summary: `Wrote off ${moneyText(wrote)} owed by ${c.name}: ${reason}`, detail: { amountMinor: wrote, reason } });
        return c;
      })();
    },
    async getLoyalty() {
      authorize("customers.use");
      return customers.config();
    },
    async setLoyalty(config) {
      const me = authorize("customers.manage");
      return db.transaction(() => {
        const before = customers.config() as unknown as Record<string, unknown>;
        const after = customers.setConfig(config);
        noteSettings(me, before, after as unknown as Record<string, unknown>, "Loyalty settings");
        return after;
      })();
    },
    // Splitting does not remove any food or change a price, so any seller may do it, even for items already sent.
    async splitOrder(orderId, picks) {
      const user = authorize("sell");
      return orders.splitItems(orderId, picks, { userId: user.id });
    },

    // ---- Menu, ingredients and recipes --------------------------------
    async listItems(kind = "all", opts = {}) {
      authorize("products.manage");
      const includeInactive = opts.includeArchived === true; // archived items carry `active: false`
      if (kind === "all") return withStock([...products.list({ kind: "product", includeInactive }), ...products.list({ kind: "ingredient", includeInactive })]);
      return withStock(products.list({ kind, includeInactive }));
    },
    async getRecipe(productId) {
      authorize("products.manage");
      return recipes.get(productId);
    },
    async setRecipe(productId, lines) {
      authorize("products.manage");
      return recipes.set(productId, lines);
    },
    async recipeCosts() {
      authorize("products.manage");
      return recipes.costs();
    },

    // ---- Purchases ------------------------------------------------------
    async recordPurchase(input, fromDrawer = false) {
      const user = authorize("purchases.manage");
      return db.transaction(() => {
        const p = purchases.record({ ...input, userId: user.id });
        if (fromDrawer && (input.method ?? "cash") === "cash") {
          drawerOut(user, p.paidMinor, `Purchase${p.supplier ? ` from ${p.supplier}` : ""}`);
        }
        note(user, { action: "purchase.record", entity: "purchase", entityId: p.id, summary: `Recorded purchase${p.supplier ? ` from ${p.supplier}` : ""}: ${moneyText(p.totalMinor)}, paid ${moneyText(p.paidMinor)}`, detail: { totalMinor: p.totalMinor, paidMinor: p.paidMinor, items: input.items.length, fromDrawer } });
        return p;
      })();
    },
    async payPurchase(id, amountMinor, method, fromDrawer = false) {
      const user = authorize("purchases.manage");
      return db.transaction(() => {
        const p = purchases.pay(id, amountMinor, method);
        if (fromDrawer && method === "cash") drawerOut(user, amountMinor, `Paid supplier${p.supplier ? ` ${p.supplier}` : ""}`);
        note(user, { action: "purchase.pay", entity: "purchase", entityId: id, summary: `Paid ${moneyText(amountMinor)} to ${p.supplier ?? "supplier"} by ${method}`, detail: { amountMinor, method, fromDrawer } });
        return p;
      })();
    },
    async listPurchases(onlyUnpaid = false) {
      authorize("purchases.manage");
      return purchases.list({ onlyUnpaid });
    },
    async payables() {
      authorize("purchases.manage");
      return purchases.payables();
    },

    // ---- Supplier purchase orders --------------------------------------------
    async createPurchaseOrder(input) {
      const user = authorize("purchases.manage");
      return db.transaction(() => {
        const o = purchaseOrders.create({ ...input, userId: user.id });
        note(user, { action: "purchase_order.create", entity: "purchase_order", entityId: o.id, summary: `Created order ${o.code} for ${o.supplier}`, detail: { lines: input.lines.length } });
        return o;
      })();
    },
    async listPurchaseOrders(status) {
      authorize("purchases.manage");
      return purchaseOrders.list({ status });
    },
    async receivePurchaseOrder(id, input, fromDrawer = false) {
      const user = authorize("purchases.manage");
      return db.transaction(() => {
        const order = purchaseOrders.receive(id, { ...input, userId: user.id });
        if (fromDrawer && (input.method ?? "cash") === "cash") {
          drawerOut(user, input.paidMinor ?? 0, `Delivery ${order.code} from ${order.supplier}`);
        }
        note(user, { action: "purchase_order.receive", entity: "purchase_order", entityId: id, summary: `Received delivery for order ${order.code} from ${order.supplier}`, detail: { paidMinor: input.paidMinor ?? 0, fromDrawer } });
        return order;
      })();
    },
    async cancelPurchaseOrder(id, reason) {
      const user = authorize("purchases.manage");
      return db.transaction(() => {
        const o = purchaseOrders.cancel(id, reason);
        note(user, { action: "purchase_order.cancel", entity: "purchase_order", entityId: id, summary: `Cancelled order ${o.code}${reason ? `: ${reason}` : ""}`, detail: { reason: reason ?? null } });
        return o;
      })();
    },
    async supplierNames() {
      authorize("purchases.manage");
      return purchaseOrders.suppliers();
    },
    async supplierStatement(supplier, from, to) {
      authorize("purchases.manage");
      return purchaseOrders.statement(supplier, { from, to });
    },

    // ---- Report centre ----------------------------------------------------
    async reportCentre(from, to) {
      authorize("finance.view");
      return reportCentre.build(from, to);
    },
    async reportHtml(request) {
      return reportDocument(request).html();
    },
    async printReport(request) {
      const doc = reportDocument(request);
      if (!hooks.reportOutput) throw new Error("Printing reports is not available here");
      await hooks.reportOutput.open(doc.fileName, doc.html({ forPdf: true }));
      return doc.fileName;
    },
    async saveReportPdf(request) {
      const doc = reportDocument(request);
      if (!hooks.reportOutput) throw new Error("Saving reports is not available here");
      return hooks.reportOutput.save(doc.fileName, doc.html({ forPdf: true }));
    },

    // ---- Running costs --------------------------------------------------
    async expenseCategories() {
      authorize("expenses.manage");
      return expenses.categories();
    },
    async addExpenseCategory(name) {
      const user = authorize("expenses.manage");
      return db.transaction(() => {
        const c = expenses.addCategory(name);
        note(user, { action: "expense.category_add", entity: "expense_category", entityId: c.id, summary: `Added expense category ${c.name}` });
        return c;
      })();
    },
    async addExpense(input, fromDrawer = false) {
      const user = authorize("expenses.manage");
      return db.transaction(() => {
        const e = expenses.add({ ...input, userId: user.id });
        if (fromDrawer && e.method === "cash") drawerOut(user, e.amountMinor, e.description);
        note(user, { action: "expense.add", entity: "expense", entityId: e.id, summary: `Recorded expense ${moneyText(e.amountMinor)}: ${e.description}`, detail: { amountMinor: e.amountMinor, method: e.method, spentOn: e.spentOn, fromDrawer } });
        return e;
      })();
    },
    async voidExpense(id, reason) {
      const user = authorize("expenses.manage");
      return db.transaction(() => {
        const e = expenses.void(id, reason);
        note(user, { action: "expense.void", entity: "expense", entityId: id, summary: `Voided expense ${moneyText(e.amountMinor)} (${e.description}): ${reason}`, detail: { amountMinor: e.amountMinor, reason } });
        return e;
      })();
    },
    async listExpenses(from, to) {
      authorize("expenses.manage");
      return expenses.list(from, to);
    },

    // ---- Attendance and payroll ----------------------------------------
    async roster() {
      authorize("attendance.manage");
      const inNow = new Map(labour.whoIsIn().map((r) => [r.employeeId, r.clockIn]));
      return labour.employees().map((e) => ({
        id: e.id,
        name: e.name,
        clockedIn: inNow.has(e.id),
        since: inNow.get(e.id) ?? null,
      }));
    },
    async clockIn(employeeId) {
      authorize("attendance.manage");
      return labour.clockIn(employeeId);
    },
    async clockOut(employeeId) {
      authorize("attendance.manage");
      return labour.clockOut(employeeId);
    },
    async attendance(from, to, employeeId) {
      authorize("attendance.manage");
      return labour.attendance(from, to, employeeId);
    },
    async addShiftRecord(employeeId, clockIn, clockOut, note) {
      authorize("attendance.manage");
      return labour.addShift(employeeId, clockIn, clockOut, note);
    },
    async removeShiftRecord(id) {
      authorize("attendance.manage");
      labour.removeShift(id);
    },
    async listEmployees(includeInactive = false) {
      authorize("labour.manage");
      return labour.employees({ includeInactive });
    },
    async createEmployee(input) {
      authorize("labour.manage");
      return labour.createEmployee(input);
    },
    async updateEmployee(id, patch) {
      authorize("labour.manage");
      return labour.updateEmployee(id, patch);
    },
    async giveAdvance(employeeId, amountMinor, note, fromDrawer = false) {
      const user = authorize("labour.manage");
      db.transaction(() => {
        labour.giveAdvance(employeeId, amountMinor, undefined, note);
        if (fromDrawer) drawerOut(user, amountMinor, "Salary advance");
      })();
    },
    async payrollPreview(start, end) {
      authorize("labour.manage");
      return labour.preview(start, end);
    },
    async runPayroll(start, end, lines) {
      const user = authorize("labour.manage");
      return labour.finalize({ periodStart: start, periodEnd: end, userId: user.id, lines });
    },
    async payPayslip(id, method, fromDrawer = false) {
      const user = authorize("labour.manage");
      return db.transaction(() => {
        const slip = labour.pay(id, method);
        if (fromDrawer && method === "cash") drawerOut(user, slip.netMinor, "Wages");
        return slip;
      })();
    },
    async payslips(from, to) {
      authorize("labour.manage");
      return labour.payslips({ from, to });
    },

    // ---- Money in and out -----------------------------------------------
    async dayCloseReport(date) {
      const user = authorize("reports.view");
      return dayClose.report(date, { includeProfit: allowed(user.role, "finance.view") });
    },

    async printDayClose(date) {
      const user = authorize("reports.view");
      const report = dayClose.report(date, { includeProfit: allowed(user.role, "finance.view") });
      const s = settings.get();
      const text = (w: number) => formatDayClose(report, { storeName: s.storeName, currency: s.currency, locale: s.locale, width: w });
      return sendJob((o) => statementJob(text(o.chars), o), { logo: true, kind: "report", text, title: "Day close" });
    },
    async auditActions() {
      authorize("audit.view");
      return audit.actions();
    },

    async profitAndLoss(from, to) {
      authorize("finance.view");
      return finance.profitAndLoss(from, to);
    },
    async exportAccounting(from, to) {
      authorize("finance.view");
      if (!hooks.files?.saveFiles) throw new Error("Saving files is not available here");
      // Built first so a bad date range is reported before any folder window opens.
      const files = accounting.all(from, to).map((f) => ({ name: f.name, text: f.csv }));
      return hooks.files.saveFiles(files);
    },
    async sponsorBanner() {
      authorize();
      return hooks.ads ? hooks.ads.current() : null;
    },
    async openSponsor(id: string) {
      authorize();
      if (typeof id === "string") await hooks.ads?.open(id);
    },
    async appVersion() {
      return hooks.appVersion ?? "dev";
    },
    async checkForUpdate(force?: boolean) {
      // Only people who run the shop need to hear about new versions.
      const who = authorize();
      if (!allowed(who.role, "settings.manage")) return null;
      return hooks.updates ? hooks.updates.check(force === true) : null;
    },
    async openDownloadPage() {
      authorize("settings.manage");
      await hooks.updates?.openDownload();
    },
    async backupNow() {
      authorize("settings.manage");
      if (!hooks.backup) throw new Error("Backups are not available here");
      return hooks.backup();
    },
    async checkMyData() {
      const user = authorize("settings.manage");
      const result = checkMyData(db, now);
      const problems = result.findings.filter((f) => f.severity === "problem").length;
      note(user, {
        action: "data.check",
        entity: "database",
        summary: result.ok ? "Checked the data: healthy" : `Checked the data: ${problems} problem(s)`,
        detail: { ok: result.ok, findings: result.findings.map((f) => ({ code: f.code, count: f.count })) },
      });
      return result;
    },
    async checkThisComputer() {
      const user = authorize("settings.manage");
      const dir = hooks.dbPath && hooks.dbPath !== ":memory:" ? dirname(hooks.dbPath) : null;
      const result: ComputerCheck = dir ? checkComputer({ dataDir: dir, now }) : { ok: true, platform: process.platform, findings: [{ severity: "ok", code: "memory", message: "This is a test copy that is not saved to disk." }], summary: "This computer is fine for Tillbase." };
      note(user, { action: "computer.check", entity: "database", summary: result.ok ? "Checked this computer: fine" : "Checked this computer: problem found", detail: { findings: result.findings.filter((f) => f.severity !== "ok").map((f) => f.code) } });
      return result;
    },
    async backupStatus() {
      authorize("settings.manage");
      return needBackups().status();
    },
    async chooseBackupFolder() {
      authorize("settings.manage");
      const manager = needBackups();
      if (!hooks.files?.chooseBackupFolder) throw new Error("Choosing a folder is not available here");
      const folder = await hooks.files.chooseBackupFolder();
      return folder ? manager.setSecondFolder(folder) : null;
    },
    async clearBackupFolder() {
      authorize("settings.manage");
      return needBackups().clearSecondFolder();
    },
    async restoreBackup(name, where) {
      const me = authorize("settings.manage");
      const manager = needBackups();
      // closeLive is called only after the backup has passed every check.
      manager.restore(name, where, () => db.close());
      // The restore replaced the whole file, so the note is parked and written into the restored data on start.
      if (hooks.dbPath && hooks.dbPath !== ":memory:") {
        try {
          queueAuditAfterRestore(hooks.dbPath, {
            userId: me.id,
            userName: me.name,
            action: "backup.restore",
            entity: "backup",
            entityId: name,
            summary: `Restored data from backup ${name} (${where === "second" ? "second place" : "this computer"})`,
            detail: { name, where },
          });
        } catch {
          /* the restore itself succeeded; never fail it over the note */
        }
      }
      current = null;
      hooks.afterRestore?.();
    },

    // ---- Reports and settings -----------------------------------------
    async salesSummary(from, to) {
      authorize("reports.view");
      return reports.salesSummary(from, to, 5);
    },
    async updateSettings(patch) {
      const me = authorize("settings.manage");
      return db.transaction(() => {
        const before = settings.get() as unknown as Record<string, unknown>;
        const after = settings.update(patch);
        noteSettings(me, before, after as unknown as Record<string, unknown>);
        return after;
      })();
    },

    // ---- Staff ---------------------------------------------------------
    async listStaff() {
      authorize("users.manage");
      return users.list({ includeInactive: true });
    },
    async createStaff(input) {
      const me = authorize("users.manage");
      return db.transaction(() => {
        const created = users.create(input);
        note(me, { action: "user.create", entity: "user", entityId: created.id, summary: `Added ${created.name} as ${created.role}`, detail: { name: created.name, role: created.role } });
        return created;
      })();
    },
    async updateStaff(id, patch) {
      const me = authorize("users.manage");
      const updated = db.transaction(() => {
        const before = users.get(id);
        const after = users.update(id, patch);
        note(me, {
          action: "user.update",
          entity: "user",
          entityId: id,
          summary: `Changed ${after.name}${before && before.role !== after.role ? `: role ${before.role} to ${after.role}` : ""}${before && before.active !== after.active ? (after.active ? ": reactivated" : ": deactivated") : ""}`,
          detail: { name: { from: before?.name ?? null, to: after.name }, role: { from: before?.role ?? null, to: after.role }, active: { from: before?.active ?? null, to: after.active } },
        });
        return after;
      })();
      if (id === me.id) current = updated.active ? updated : null;
      return updated;
    },
    async resetPin(userId, newPin) {
      const me = authorize("users.manage");
      db.transaction(() => {
        users.changePin(userId, newPin);
        const who = users.get(userId);
        note(me, { action: "user.pin_reset", entity: "user", entityId: userId, summary: `PIN reset for ${who?.name ?? "a user"}` });
      })();
    },
    async changeOwnPin(currentPin, newPin) {
      const me = authorize();
      users.authenticate(me.id, currentPin);
      db.transaction(() => {
        users.changePin(me.id, newPin);
        note(me, { action: "user.pin_change", entity: "user", entityId: me.id, summary: `${me.name} changed their own PIN` });
      })();
    },

    // ---- Menu items as CSV ----------------------------------------------
    async chooseProductCsv() {
      authorize("products.manage");
      return csvFiles().openCsv();
    },
    async productCsvTemplate() {
      authorize("products.manage");
      return productCsv.templateCsv({ bom: true });
    },
    async exportProductCsv() {
      authorize("products.manage");
      // Retired items and the id column are included so the file can be brought back later and updates, not duplicates.
      return productCsv.exportCsv({ includeInactive: true, includeIds: true, bom: true });
    },
    async saveCsvFile(suggestedName, text) {
      authorize("products.manage");
      const body = csvText(text);
      const base = String(suggestedName).replace(/[^\w.\- ]+/g, "_").slice(0, 80) || "tillbase";
      return csvFiles().saveCsv(/\.csv$/i.test(base) ? base : `${base}.csv`, body);
    },
    async previewProductCsv(text, options = {}) {
      authorize("products.manage");
      const body = csvText(text);
      const result = productCsv.importCsv(body, {
        dryRun: true,
        updateExisting: options.updateExisting ?? true,
        stockMode: options.fixStock ? "set" : "ignore",
      });
      previewed = csvFingerprint(body, options);
      return csvReport(result);
    },
    async importProductCsv(text, options = {}) {
      authorize("products.manage");
      const body = csvText(text);
      if (previewed !== csvFingerprint(body, options)) {
        throw new Error("Please look over the preview of this file before importing it");
      }
      previewed = null; // one preview, one import: a second click cannot import the file twice
      const result = productCsv.importCsv(body, {
        updateExisting: options.updateExisting ?? true,
        stockMode: options.fixStock ? "set" : "ignore",
        onError: options.skipBadRows ? "skip" : "abort",
      });
      return csvReport(result);
    },
    // ---- Direct receipt printing -----------------------------------------
    async getPrinter() {
      authorize();
      return printerConfig.get();
    },
    async setPrinter(config) {
      const me = authorize("settings.manage");
      return db.transaction(() => {
        const before = printerConfig.get() as unknown as Record<string, unknown>;
        const after = printerConfig.set(config);
        noteSettings(me, before, after as unknown as Record<string, unknown>, "Printer settings");
        return after;
      })();
    },
    async listSystemPrinters() {
      authorize("settings.manage");
      try {
        return (await hooks.printing?.listSystem?.()) ?? [];
      } catch {
        return [];
      }
    },
    async printRefundReceipt(refundId) {
      authorize("refund");
      const text = refundText(refundId);
      return sendJob((o) => receiptJob(text, o), { logo: true, drawer: refunds.get(refundId)?.method === "cash", text: () => text, title: "Refund" });
    },
    async printReceipt(saleId) {
      authorize("sell");
      const sale = sales.get(saleId);
      if (!sale) throw new Error("Sale not found");
      const text = receipt(sale);
      return sendJob((o) => receiptJob(text, o), { logo: true, drawer: sale.payments.some((p) => p.method === "cash"), text: () => text, title: `Receipt ${sale.receiptNo}` });
    },
    async printKitchenTicket(ticket) {
      authorize("sell");
      // Items go to the printer their category is routed to (kitchen, bar). With no routes set, everything goes to the one printer, as before.
      const parts = splitTicket(routing, ticket);
      const single = parts.length === 1;
      const results: { label: string; r: PrintResult }[] = [];
      for (const part of parts) {
        const label = single || !part.target || part.target.isDefault ? "KITCHEN" : part.target.name.toUpperCase();
        const text = (w: number) => formatKitchenTicket(part.ticket, { width: w, label });
        results.push({ label, r: await sendJob((o) => kitchenTicketJob(text(o.chars), o), { target: part.target, text, title: `${label} ${ticket.token}` }) });
      }
      const bad = results.filter((x) => x.r.status === "failed");
      const none = results.filter((x) => x.r.status === "no_printer");
      const savedTo = results.map((x) => ("savedTo" in x.r ? x.r.savedTo : undefined)).find(Boolean);
      if (bad.length > 0) return { status: "failed", message: bad.map((x) => (x.r.status === "failed" ? `${x.label}: ${x.r.message}` : "")).join(" "), ...(savedTo ? { savedTo } : {}) };
      if (none.length === results.length) return { status: "no_printer", ...(savedTo ? { savedTo } : {}) };
      if (none.length > 0) return { status: "failed", message: "Some items have no printer to go to. Choose one for them in the printer settings.", ...(savedTo ? { savedTo } : {}) };
      return { status: "printed" };
    },
    async listInstallmentPlans(includeInactive) {
      authorize("installments.view");
      return installments.plans(includeInactive === true);
    },
    async saveInstallmentPlan(input) {
      const user = authorize("installments.settings");
      return db.transaction(() => {
        const p = installments.savePlan(input);
        note(user, { action: "installment.plan", entity: "installment_plan", entityId: p.id, summary: `${input.id ? "Changed" : "Added"} installment plan ${p.name}: ${p.installments} ${p.period === "custom_days" ? `every ${p.periodDays} days` : p.period === "week" ? "weekly" : "monthly"}, late fee ${p.latePolicy.kind}`, detail: { plan: p } });
        return p;
      })();
    },
    async quoteInstallment(input) {
      authorize("installments.view");
      return installments.quote(input);
    },
    async createInstallment(input) {
      const user = authorize("installments.create");
      return db.transaction(() => {
        const a = installments.create({ ...input, userId: user.id });
        note(user, { action: "installment.create", entity: "installment", entityId: a.id, summary: `Installment agreement ${a.number} for ${a.customerName}: ${moneyText(a.financedMinor)} in ${a.installments}, advance ${moneyText(a.advanceMinor)}${a.chargeMinor ? `, charge ${moneyText(a.chargeMinor)}` : ""}`, detail: { saleId: a.saleId, totalMinor: a.totalMinor, advanceMinor: a.advanceMinor, chargeMinor: a.chargeMinor, financedMinor: a.financedMinor } });
        return a;
      })();
    },
    async listInstallments(filter) {
      authorize("installments.view");
      return installments.list(filter ?? {});
    },
    async getInstallment(id) {
      authorize("installments.view");
      const a = installments.get(id);
      if (!a) throw new Error("Agreement not found");
      return a;
    },
    async listInstallmentDues(opts) {
      authorize("installments.view");
      return installments.dueList(opts ?? {});
    },
    async collectInstallment(id, amountMinor, method, opts) {
      const user = authorize("installments.collect");
      if (method !== "cash" && method !== "card") throw new Error("Choose cash or card");
      const shift = method === "cash" ? openShiftOrThrow() : null;
      return db.transaction(() => {
        const before = installments.get(id);
        const r = installments.collect(id, amountMinor, method, { ...(opts ?? {}), userId: user.id });
        // A repeat of the same request id returns the first payment; it must not touch the drawer or the audit trail twice.
        if (!audit.has("installment.payment", r.payment.id)) {
          if (shift) shifts.addCashMovement(shift.id, user.id, amountMinor, `Installment ${r.agreement.number} payment from ${r.agreement.customerName}`);
          note(user, { action: "installment.payment", entity: "installment_payment", entityId: r.payment.id, summary: `Took ${moneyText(amountMinor)} (${method}) on ${r.agreement.number} from ${r.agreement.customerName}, receipt ${r.payment.receiptNo}`, detail: { agreementId: id, amountMinor, method, outstandingBefore: before?.outstandingMinor, outstandingAfter: r.agreement.outstandingMinor } });
        }
        return r;
      })();
    },
    async installmentReceiptText(paymentId, width) {
      authorize("installments.view");
      const s = settings.get();
      return formatInstallmentReceipt(installments.receipt(paymentId), { storeName: s.storeName, currency: s.currency, locale: s.locale, width: width === 48 ? 48 : 32, footer: s.receiptFooter });
    },
    async installmentReceipt(paymentId) {
      authorize("installments.view");
      return installments.receipt(paymentId);
    },
    async printInstallmentReceipt(paymentId) {
      authorize("installments.collect");
      const r = installments.receipt(paymentId);
      const s = settings.get();
      const text = (w: number) => formatInstallmentReceipt(r, { storeName: s.storeName, currency: s.currency, locale: s.locale, width: w, footer: s.receiptFooter });
      return sendJob((o) => statementJob(text(o.chars), o), { logo: true, drawer: r.payment.method === "cash", text, title: `Receipt ${r.payment.receiptNo}` });
    },
    async assessInstallmentFees(opts) {
      const o = opts ?? {};
      const user = authorize(o.apply ? "installments.manage" : "installments.view");
      return db.transaction(() => {
        const list = installments.assessFees({ ...o, userId: user.id });
        if (o.apply) {
          const wrote = list.filter((s) => (o.agreementIds ? o.agreementIds.includes(s.agreementId) : s.policyApply === "automatic"));
          if (wrote.length) note(user, { action: "installment.fees", entity: "installment", summary: `Late fees added: ${wrote.length} fee${wrote.length === 1 ? "" : "s"} totalling ${moneyText(wrote.reduce((n, s) => n + s.amountMinor, 0))}`, detail: { fees: wrote.map((s) => ({ agreement: s.number, seq: s.seq, amountMinor: s.amountMinor })) } });
        }
        return list;
      })();
    },
    async waiveInstallmentFee(feeId, reason) {
      const user = authorize("installments.manage");
      return db.transaction(() => {
        const a = installments.waiveFee(feeId, reason, user.id);
        note(user, { action: "installment.fee_waive", entity: "installment_fee", entityId: feeId, summary: `Waived a late fee on ${a.number}: ${reason.trim()}`, detail: { agreementId: a.id } });
        return a;
      })();
    },
    async cancelInstallment(id, reason) {
      const user = authorize("installments.manage");
      return db.transaction(() => {
        const a = installments.cancel(id, reason, user.id);
        note(user, { action: "installment.cancel", entity: "installment", entityId: id, summary: `Cancelled ${a.number}: ${reason.trim()}`, detail: { saleId: a.saleId } });
        return a;
      })();
    },
    // ---- Retail pack, phase 1 ----
    async listItemBarcodes(productId) {
      authorize("sell");
      return barcodes.list(productId);
    },
    async addItemBarcode(productId, code, variantId) {
      const user = authorize("products.manage");
      return db.transaction(() => {
        const b = barcodes.add(productId, code, variantId);
        const name = products.get(productId)?.name ?? productId;
        note(user, { action: "product.barcode_add", entity: "product", entityId: productId, summary: `Added barcode ${b.barcode} to ${name}`, detail: { barcode: b.barcode, variantId: b.variantId } });
        return b;
      })();
    },
    async removeItemBarcode(code) {
      const user = authorize("products.manage");
      db.transaction(() => {
        const b = barcodes.remove(code);
        const name = products.get(b.productId)?.name ?? b.productId;
        note(user, { action: "product.barcode_remove", entity: "product", entityId: b.productId, summary: `Removed barcode ${b.barcode} from ${name}`, detail: { barcode: b.barcode } });
      })();
    },
    async setSoldByWeight(productId, on) {
      const user = authorize("products.manage");
      db.transaction(() => {
        weighing.setSoldByWeight(productId, on);
        const p = products.get(productId)!;
        note(user, { action: "product.sold_by_weight", entity: "product", entityId: productId, summary: `${p.name} is ${on ? "now" : "no longer"} sold by weight`, detail: { on, unit: p.unit } });
      })();
      return one(productId);
    },
    async weighItem(productId, reading) {
      authorize("sell");
      return weighing.weigh(productId, reading);
    },
    async createStockCount(input) {
      const user = authorize("stock.adjust");
      return db.transaction(() => {
        const c = stockCounts.create({ ...input, userId: user.id });
        note(user, { action: "stockcount.create", entity: "stock_count", entityId: c.id, summary: `Started stock count ${c.number} "${c.name}" (${c.lines} lines)`, detail: { lines: c.lines } });
        return c;
      })();
    },
    async listStockCounts(status) {
      authorize("stock.adjust");
      return stockCounts.list(status);
    },
    async getStockCount(id) {
      authorize("stock.adjust");
      return stockCounts.get(id);
    },
    async recordStockCount(countId, key, qty, opts) {
      const user = authorize("stock.adjust");
      return stockCounts.record(countId, key, qty, { add: opts?.add, userId: user.id });
    },
    async clearStockCountLine(countId, lineId) {
      authorize("stock.adjust");
      stockCounts.clear(countId, lineId);
      return stockCounts.get(countId);
    },
    async postStockCount(id, opts) {
      const user = authorize("stock.adjust");
      return db.transaction(() => {
        const c = stockCounts.post(id, { userId: user.id, uncountedAsZero: opts?.uncountedAsZero });
        const changed = c.rows.filter((r) => r.adjustedQty);
        note(user, { action: "stockcount.post", entity: "stock_count", entityId: id, summary: `Posted stock count ${c.number}: ${changed.length} item${changed.length === 1 ? "" : "s"} adjusted`, detail: { adjustments: changed.slice(0, 200).map((r) => ({ name: r.name, expected: r.expectedQty, counted: r.countedQty, adjusted: r.adjustedQty })), uncountedAsZero: opts?.uncountedAsZero === true } });
        return c;
      })();
    },
    async cancelStockCount(id) {
      const user = authorize("stock.adjust");
      return db.transaction(() => {
        const c = stockCounts.cancel(id, user.id);
        note(user, { action: "stockcount.cancel", entity: "stock_count", entityId: id, summary: `Cancelled stock count ${c.number}` });
        return c;
      })();
    },
    async stockCountSheetText(id, width) {
      authorize("stock.adjust");
      return stockCounts.sheetText(id, width);
    },
    async printStockCountSheet(id) {
      authorize("stock.adjust");
      const text = (w: number) => stockCounts.sheetText(id, w);
      return sendJob((o) => statementJob(text(o.chars), o), { text, title: "Stock count sheet" });
    },
    async printStatement(customerId) {
      authorize("khata.use");
      const st = customers.statement(customerId);
      const s = settings.get();
      const text = (w: number) => formatStatement(st, { storeName: s.storeName, currency: s.currency, locale: s.locale, width: w, footer: s.receiptFooter });
      return sendJob((o) => statementJob(text(o.chars), o), { logo: true, text, title: "Statement" });
    },
    async printTestPage(openDrawer) {
      authorize("settings.manage");
      const s = settings.get();
      return sendJob((o) => printerTestJob(s.storeName, { ...o, openDrawer: !!openDrawer }), { logo: true });
    },
    async openCashDrawer() {
      authorize("cash.movement");
      const cfg = routing.resolve("receipt");
      if (!cfg) return { status: "no_printer" };
      try {
        await deliver(cfg, drawerKickJob({ pin: cfg.drawerPin, pulseMs: cfg.drawerPulseMs }));
        return { status: "printed" };
      } catch (e) {
        return { status: "failed", message: e instanceof Error && e.message ? e.message : "The receipt printer did not answer." };
      }
    },
    // ---- First-run setup and the business profile -------------------------
    async getBusinessProfile() {
      authorize();
      return business.get();
    },
    async saveBusinessProfile(patch) {
      const me = authorize("settings.manage");
      const saved = db.transaction(() => {
        const before = business.get();
        const after = business.save(patch);
        // The first-run guide saves every step; only changes made once setup is finished are part of the trail.
        if (before.status === "complete") noteSettings(me, before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>, "Business profile");
        return after;
      })();
      applyCalendar();
      return saved;
    },
    async beginOnboarding(name, pin) {
      if (users.count() > 0) throw new Error("Setup has already been completed");
      // One transaction: the owner exists only together with "setup has started", so closing the app now resumes the setup.
      current = db.transaction(() => {
        const owner = users.create({ name, pin, role: "owner" });
        business.begin();
        return owner;
      })();
      return sessionInfo();
    },
    async finishOnboarding() {
      authorize("settings.manage");
      const done = business.finish();
      applyCalendar();
      return done;
    },
    async restartOnboarding() {
      authorize("settings.manage");
      return business.restart();
    },
  };
}
