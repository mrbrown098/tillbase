export { openDatabase } from "./db.js";
export type { Db } from "./db.js";
export { migrate, migrations } from "./migrations.js";
export { toMinor, fromMinor, taxFor, formatMoney } from "./money.js";
export { ProductService } from "./products.js";
export type { Product, NewProduct, ProductPatch } from "./products.js";
export { ProductCsvService, PRODUCT_CSV_COLUMNS, normalizeHeading } from "./product-csv.js";
export type {
  ImportAction,
  ImportIssue,
  ImportResult,
  ImportRowResult,
  ProductExportOptions,
  ProductImportOptions,
  StockMode,
} from "./product-csv.js";
export { parseCsv, formatCsv, detectDelimiter } from "./csv.js";
export type { CsvCell, CsvReadOptions, CsvWriteOptions } from "./csv.js";
export { InventoryService } from "./inventory.js";
export type { LowStockItem } from "./inventory.js";
export { SaleService } from "./sales.js";
export type {
  CartLine,
  CheckoutInput,
  PaymentInput,
  PaymentMethod,
  SalePaymentMethod,
  Payment,
  Sale,
  SaleItem,
  SaleItemOption,
  SaleItemComponent,
  SalePricing,
} from "./sales.js";
export { ReportService } from "./reports.js";
export type { SalesSummary } from "./reports.js";
export { UserService } from "./users.js";
export type { User } from "./users.js";
export { can, permissionsOf, roles } from "./permissions.js";
export type { Permission, Role } from "./permissions.js";
export { ShiftService } from "./shifts.js";
export { AuditService, flushPendingAudit, queueAuditAfterRestore } from "./audit.js";
export type { AuditEntry, AuditInput, AuditQuery } from "./audit.js";
export { RefundService } from "./refunds.js";
export type { Refund, RefundInput, RefundLine, RefundLineInput, RefundMethod, RefundableLine, RefundableSale, RefundContext } from "./refunds.js";
export type { Shift, ShiftSummary } from "./shifts.js";
export { SettingsService, defaultSettings, MAX_LOGO_BYTES } from "./settings.js";
export type { ShopSettings } from "./settings.js";
export { ReportCentreService } from "./report-centre.js";
export { presetRange } from "./report-range.js";
export type { RangePreset } from "./report-range.js";
export type { ReportCentre, MethodTotal, ProductPerformance, SlowProduct, StockLine, SupplierLine, StaffLine, ShiftLine } from "./report-centre.js";
export { buildReportHtml, reportTitles, PDF_FOOTER_TEMPLATE } from "./report-print.js";
export type { ReportKind, ReportDocInput, ReportShop } from "./report-print.js";
export { TILLBASE_FOOTER, withTillbaseFooter } from "./branding.js";
export { formatDayClose, formatReceipt, formatStatement, formatInstallmentReceipt, formatKitchenTicket, formatRefundReceipt, baseItemName, itemDetailLines, type ItemDetail } from "./receipt.js";
export type { ReceiptOptions } from "./receipt.js";
export { RecipeService } from "./recipes.js";
export type { Recipe, RecipeLine } from "./recipes.js";
export { lossReasons, tidy } from "./inventory.js";
export type { ProductKind } from "./products.js";
export { PurchaseService } from "./purchases.js";
export type { Payables, PayMethod, Purchase, PurchaseInput, PurchaseItemInput } from "./purchases.js";
export { ExpenseService } from "./expenses.js";
export type { Expense, ExpenseCategory, ExpenseInput } from "./expenses.js";
export { LabourService, computePay } from "./labour.js";
export type {
  AttendanceRecord, Employee, EmployeeInput, PayCalc, PayTerms, PayType, Payslip,
  PayslipLineInput, PayrollPreviewLine,
} from "./labour.js";
export * as dates from "./dates.js";
export * from "./catalog/index.js";
export { DayCloseService } from "./day-close.js";
export type { DayCloseReport as CoreDayCloseReport, DayCloseShift as CoreDayCloseShift } from "./day-close.js";
export { FinanceService } from "./finance.js";
export type { BreakdownLine, DailyPoint, ItemProfit, ProfitAndLoss } from "./finance.js";
export { backupDatabase } from "./backup.js";
export { OrderService, orderTypes, orderTypeLabel, kitchenStatuses } from "./orders.js";
export type { Modifier, ModifierInput, Order, OrderInput, OrderItem, OrderType, KitchenStatus, KitchenTicket } from "./orders.js";
export {
  BackupManager, backupNamePattern, preUpdateNamePattern, checkFolder, copyBackupToFolder, listBackups, readBackupConfig,
  restoreFromBackup, writeBackupConfig,
} from "./backup.js";
export type {
  BackupConfig, BackupEntry, BackupFile, BackupManagerOptions, BackupStatus, BackupWhere, RestoreOptions, RestoreResult,
} from "./backup.js";
export { AccountingExportService, decimal } from "./accounting-export.js";
export type { AccountingFile } from "./accounting-export.js";
export { CustomerService, loyaltyConfig, defaultLoyalty, pointsFor, normalizePhone } from "./customers.js";
export type { Customer, CustomerInput, CustomerSummary, CustomerHistory, CustomerVisit, LedgerEntry, LoyaltyConfig } from "./customers.js";
export { allocateDiscount, splitByWeight, totalsAfterDiscount } from "./discount.js";
export { PurchaseOrderService } from "./purchase-orders.js";
export type {
  PurchaseOrder, PurchaseOrderInput, PurchaseOrderLine, PurchaseOrderLineInput, PurchaseOrderReceipt,
  PurchaseOrderStatus, ReceiveInput, VersionQty, StatementEntry, SupplierStatement,
} from "./purchase-orders.js";
export { creditBalance } from "./customers.js";
export type { Debtor, Statement, StatementRow } from "./customers.js";
export {
  PAPER_DOTS,
  PAPER_CHARS,
  cmd as escposCommands,
  paperForWidth,
  encodeText,
  rasterFromRgba,
  rasterCommands,
  receiptJob,
  statementJob,
  kitchenTicketJob,
  plainTextJob,
  reportJob,
  drawerKickJob, drawerKickBytes,
} from "./escpos.js";
export type { PaperMm, Raster, Rgba, JobOptions } from "./escpos.js";
export { PrinterConfigService, defaultPrinterConfig, printerTestJob } from "./printer.js";
export type { PrinterConfig } from "./printer.js";
export {
  BusinessProfileService,
  profiles as businessProfiles,
  businessTypes,
  retailKinds,
  retailKindLabel,
  optionalModules,
  moduleLabel,
  countries,
  countryByCode,
  guessCountry,
  isTimeZone,
  isModuleShown,
  homeShortcuts,
  productsLabelFor,
} from "./business.js";
export type {
  BusinessProfile,
  BusinessProfilePatch,
  BusinessType,
  RetailKind,
  ModuleId,
  OnboardingStatus,
  ProfileDefinition,
  Country,
} from "./business.js";
export {
  quote, quoteIssues, QuoteError, QUOTE_ERROR_CODES,
  type Quote, type QuoteBreakdownLine, type QuoteBundleChoice, type QuoteBundleSlot, type QuoteComponent, type QuoteContext, type QuoteErrorCode, type QuoteIssue, type QuoteItem, type QuoteOptionGroup,
  type QuoteOptionValue, type QuoteRequest, type QuoteVariant,
} from "./pricing/quote.js";
export { loadQuoteContext, quoteLine } from "./pricing/context.js";
export * from "./owner-view.js";
export * from "./pre-update-backup.js";

export * from "./data-check.js";
export * from "./system-print.js";
export * from "./stations.js";
export * from "./kitchen-feed.js";
export * from "./station-gateway.js";
export * from "./device-print.js";
export * from "./pdf-text.js";
export * from "./print-routing.js";
export * from "./computer-check.js";
export { FailureLimiter } from "./device-auth.js";
export { InstallmentService, buildSchedule, dueDate, normalizeLatePolicy, normalizeTerms, defaultLatePolicy, LATE_LIMITS } from "./installments.js";
export type {
  LatePolicy, LateKind, Terms, Plan as InstallmentPlan, PlanInput as InstallmentPlanInput, Quote as InstallmentQuote, DueLine as InstallmentDueLine, Period, ChargeMode, Allocation, AgreementStatus, AgreementSummary, AgreementDetail, CreateInput as InstallmentCreateInput,
  Goods as InstallmentGoods, Guarantor as InstallmentGuarantor, Due as InstallmentDue, Fee as InstallmentFee, Payment as InstallmentPayment, DueListRow, FeeSuggestion, Receipt as InstallmentReceipt,
} from "./installments.js";
export { BarcodeService, WeighService, StockCountService, parseScaleReading, convertReading, isWeightUnit } from "./retail.js";
export type { ItemBarcode, ScaleReading, Weighing, CountStatus, CountLine, CountSummary, CountDetail, CountScope, WeightUnit } from "./retail.js";
