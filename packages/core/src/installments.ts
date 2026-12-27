import { randomUUID } from "node:crypto";
import type { Db } from "./db.js";
import { addDays, isDate, localDate } from "./dates.js";
import { postLedger } from "./customers.js";

/**
 * Installment / credit sales, phase 1 (docs/INSTALLMENTS.md). Terms, schedule, payments, late fees and a receipt.
 * It makes no claim about any law, tax or interest rule: amounts are whatever the owner configured, in whole minor units,
 * and what is printed for the customer is text the owner wrote.
 *
 * The customer's money stays in the one customer ledger (account "credit"). The sale is an ordinary credit sale
 * (`onAccountMinor`); this module adds the agreement around it and posts the extras (charge, late fees, waivers, payments) to the same ledger,
 * each row tagged with the agreement.
 */

// ---- Late fee rule ---------------------------------------------------------------------------------------------------------------

export type LateKind = "none" | "flat" | "percent_of_due" | "flat_per_period";
export interface LatePolicy {
  kind: LateKind;
  /** Days after the due date with no fee. */
  graceDays: number;
  /** flat, flat_per_period: the fee in minor units. */
  amountMinor?: number;
  /** percent_of_due: basis points (100 = 1%) of what is still unpaid on that due. */
  percentBp?: number;
  /** flat_per_period: one fee for each full period this many days late. */
  periodDays?: number;
  /** The most late fees one due can collect. */
  capPerDueMinor?: number | null;
  /** The most late fees one agreement can collect. */
  capTotalMinor?: number | null;
  /** automatic: "run fees" applies them; manual: they are only suggested until the owner approves. Fees never earn fees. */
  apply: "automatic" | "manual";
}

/** The band a late-fee rule must stay inside. It stops a typing mistake (an extra zero) from becoming a customer's bill. */
export const LATE_LIMITS = { graceDaysMax: 90, percentBpMin: 1, percentBpMax: 2000, periodDaysMin: 1, periodDaysMax: 90 } as const;
export const defaultLatePolicy = (): LatePolicy => ({ kind: "none", graceDays: 0, apply: "manual" });

const int = (v: unknown) => typeof v === "number" && Number.isInteger(v);

export function normalizeLatePolicy(raw: unknown): LatePolicy {
  if (raw === undefined || raw === null) return defaultLatePolicy();
  if (typeof raw !== "object") throw new Error("The late fee rule is not valid");
  const r = raw as Record<string, unknown>;
  const kind = r.kind as LateKind;
  if (!["none", "flat", "percent_of_due", "flat_per_period"].includes(kind)) throw new Error("Choose a late fee type: none, flat, percent of the due, or flat per period");
  const apply = r.apply === "automatic" ? "automatic" : "manual";
  const graceDays = r.graceDays === undefined ? 0 : (r.graceDays as number);
  if (!int(graceDays) || graceDays < 0 || graceDays > LATE_LIMITS.graceDaysMax) throw new Error(`Days before a late fee must be from 0 to ${LATE_LIMITS.graceDaysMax}`);
  const cap = (v: unknown, label: string): number | null => {
    if (v === undefined || v === null) return null;
    if (!int(v) || (v as number) <= 0) throw new Error(`${label} must be a whole amount above 0`);
    return v as number;
  };
  const out: LatePolicy = { kind, graceDays, apply, capPerDueMinor: cap(r.capPerDueMinor, "The most per due"), capTotalMinor: cap(r.capTotalMinor, "The most per agreement") };
  if (kind === "none") return { kind, graceDays: 0, apply: "manual", capPerDueMinor: null, capTotalMinor: null };
  if (kind === "flat" || kind === "flat_per_period") {
    if (!int(r.amountMinor) || (r.amountMinor as number) <= 0) throw new Error("The late fee amount must be above 0");
    out.amountMinor = r.amountMinor as number;
  }
  if (kind === "percent_of_due") {
    if (!int(r.percentBp) || (r.percentBp as number) < LATE_LIMITS.percentBpMin || (r.percentBp as number) > LATE_LIMITS.percentBpMax) {
      throw new Error(`A percent late fee must be from 0.01% to ${LATE_LIMITS.percentBpMax / 100}% of the due`);
    }
    out.percentBp = r.percentBp as number;
  }
  if (kind === "flat_per_period") {
    if (!int(r.periodDays) || (r.periodDays as number) < LATE_LIMITS.periodDaysMin || (r.periodDays as number) > LATE_LIMITS.periodDaysMax) {
      throw new Error(`The period must be from ${LATE_LIMITS.periodDaysMin} to ${LATE_LIMITS.periodDaysMax} days`);
    }
    out.periodDays = r.periodDays as number;
    // A fee that repeats needs a ceiling, or one forgotten due keeps growing.
    if (out.capPerDueMinor == null && out.capTotalMinor == null) throw new Error("A fee that repeats each period needs a most-per-due or most-per-agreement limit");
  }
  return out;
}

// ---- Terms and schedule ----------------------------------------------------------------------------------------------------------

export type Period = "week" | "month" | "custom_days";
export type ChargeMode = "none" | "flat" | "percent_of_financed";
export type Allocation = "fees_first" | "dues_first";

export interface Terms {
  installments: number;
  period: Period;
  periodDays?: number | null;
  /** Share of the price that must be paid now, in basis points. */
  advanceMinBp?: number | null;
  chargeMode: ChargeMode;
  /** flat: minor units. percent_of_financed: basis points. */
  chargeValue: number;
  latePolicy: LatePolicy;
  allocation: Allocation;
}

export interface Plan extends Terms {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
}

export interface PlanInput extends Partial<Terms> {
  id?: string;
  name: string;
  active?: boolean;
}

export interface DueLine { seq: number; dueDate: string; amountMinor: number }
export interface Quote {
  totalMinor: number;
  advanceMinor: number;
  /** What is put on account for the goods, before any charge. */
  financedBaseMinor: number;
  chargeMinor: number;
  financedMinor: number;
  dues: DueLine[];
}

const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The date of due number `k` (0 = the first): weekly and custom steps are exact days; monthly keeps the day of the month, using the last day when the month is shorter. */
export function dueDate(first: string, period: Period, periodDays: number | null | undefined, k: number): string {
  if (period === "week") return addDays(first, 7 * k);
  if (period === "custom_days") return addDays(first, (periodDays ?? 30) * k);
  const [y, m, d] = first.split("-").map(Number) as [number, number, number];
  const idx = m - 1 + k;
  const yy = y + Math.floor(idx / 12);
  const mm = ((idx % 12) + 12) % 12 + 1;
  return `${String(yy).padStart(4, "0")}-${String(mm).padStart(2, "0")}-${String(Math.min(d, daysIn(yy, mm))).padStart(2, "0")}`;
}

/** Equal dues; the last one takes the remainder, so the dues always add up to the financed amount exactly. */
export function buildSchedule(financedMinor: number, t: Pick<Terms, "installments" | "period" | "periodDays">, firstDueDate: string): DueLine[] {
  if (!int(financedMinor) || financedMinor <= 0) throw new Error("There is nothing to put on installments");
  if (!int(t.installments) || t.installments < 1 || t.installments > 120) throw new Error("The number of installments must be from 1 to 120");
  if (!isDate(firstDueDate)) throw new Error("The first due date must be a date like 2026-11-19");
  if (t.period === "custom_days" && (!int(t.periodDays) || (t.periodDays as number) < 1 || (t.periodDays as number) > 366)) throw new Error("Days between dues must be from 1 to 366");
  const each = Math.floor(financedMinor / t.installments);
  if (each < 1) throw new Error("The amount is too small for that many installments");
  const out: DueLine[] = [];
  let left = financedMinor;
  for (let i = 0; i < t.installments; i++) {
    const amount = i === t.installments - 1 ? left : each;
    out.push({ seq: i + 1, dueDate: dueDate(firstDueDate, t.period, t.periodDays, i), amountMinor: amount });
    left -= amount;
  }
  return out;
}

function chargeFor(t: Pick<Terms, "chargeMode" | "chargeValue">, baseMinor: number): number {
  if (t.chargeMode === "none") return 0;
  if (!int(t.chargeValue) || t.chargeValue < 0) throw new Error("The charge must be a whole number");
  if (t.chargeMode === "flat") return t.chargeValue;
  if (t.chargeValue > 100_000) throw new Error("A percent charge cannot be more than 1000%");
  return Math.round((baseMinor * t.chargeValue) / 10_000);
}

export function normalizeTerms(raw: Partial<Terms> | undefined): Terms {
  const t = raw ?? {};
  const period = t.period ?? "month";
  if (!["week", "month", "custom_days"].includes(period)) throw new Error("Choose weekly, monthly or a number of days");
  const chargeMode = t.chargeMode ?? "none";
  if (!["none", "flat", "percent_of_financed"].includes(chargeMode)) throw new Error("Choose no charge, a flat charge or a percent");
  const allocation = t.allocation ?? "fees_first";
  if (!["fees_first", "dues_first"].includes(allocation)) throw new Error("Choose which is paid first: fees or dues");
  const installments = t.installments ?? 12;
  if (!int(installments) || installments < 1 || installments > 120) throw new Error("The number of installments must be from 1 to 120");
  const advanceMinBp = t.advanceMinBp ?? null;
  if (advanceMinBp !== null && (!int(advanceMinBp) || advanceMinBp < 0 || advanceMinBp > 10_000)) throw new Error("The least advance must be from 0% to 100%");
  const periodDays = period === "custom_days" ? (t.periodDays ?? 30) : null;
  if (periodDays !== null && (!int(periodDays) || periodDays < 1 || periodDays > 366)) throw new Error("Days between dues must be from 1 to 366");
  const chargeValue = t.chargeValue ?? 0;
  if (!int(chargeValue) || chargeValue < 0) throw new Error("The charge must be a whole number");
  return { installments, period, periodDays, advanceMinBp, chargeMode, chargeValue, latePolicy: normalizeLatePolicy(t.latePolicy), allocation };
}

// ---- Records ---------------------------------------------------------------------------------------------------------------------

export type AgreementStatus = "active" | "completed" | "cancelled" | "defaulted" | "repossessed" | "written_off";

export interface Goods { description: string; quantity?: number; identifierKind?: "serial" | "imei" | "chassis" | "engine" | "plate" | "other" | null; identifier?: string | null; agreedValueMinor?: number | null }
export interface Guarantor { name: string; phone?: string | null; address?: string | null; idNumber?: string | null; relation?: string | null; note?: string | null }

export interface CreateInput {
  saleId: string;
  planId?: string | null;
  /** Terms typed for this one agreement instead of a saved plan. */
  terms?: Partial<Terms>;
  firstDueDate: string;
  goods?: Goods[];
  guarantor?: Guarantor | null;
  /** What the owner wants printed on the agreement. Tillbase supplies no wording. */
  termsText?: string | null;
  note?: string | null;
  userId?: string | null;
}

export interface Due { id: string; seq: number; dueDate: string; amountMinor: number; paidMinor: number; remainingMinor: number; status: "open" | "partial" | "paid" | "waived" }
export interface Fee { id: string; dueId: string | null; dueSeq: number | null; kind: "late" | "other"; periodIndex: number; amountMinor: number; paidMinor: number; remainingMinor: number; basisDate: string; daysLate: number | null; ruleNote: string | null; createdAt: string; waivedAt: string | null; waivedReason: string | null }
export interface Payment { id: string; receiptNo: string; amountMinor: number; method: "cash" | "card"; receivedAt: string; userId: string | null; reference: string | null; note: string | null }
export interface AgreementSummary {
  id: string; number: string; saleId: string; customerId: string; customerName: string; status: AgreementStatus;
  totalMinor: number; advanceMinor: number; chargeMinor: number; financedMinor: number; paidMinor: number; feesMinor: number; outstandingMinor: number;
  installments: number; firstDueDate: string; nextDueDate: string | null; overdueMinor: number; createdAt: string;
}
export interface AgreementDetail extends AgreementSummary {
  period: Period; periodDays: number | null; latePolicy: LatePolicy; allocation: Allocation; termsText: string | null; note: string | null; closedAt: string | null;
  customerPhone: string | null; receiptNo: string | null;
  dues: Due[]; fees: Fee[]; payments: Payment[]; goods: (Required<Pick<Goods, "description">> & { id: string; quantity: number; identifierKind: string | null; identifier: string | null; agreedValueMinor: number | null })[];
  guarantor: (Guarantor & { id: string }) | null;
  events: { at: string; kind: string; userId: string | null; payload: unknown }[];
}
export interface DueListRow { agreementId: string; number: string; customerId: string; customerName: string; customerPhone: string | null; dueId: string; seq: number; dueDate: string; amountMinor: number; remainingMinor: number; daysLate: number }
export interface FeeSuggestion { agreementId: string; number: string; customerName: string; dueId: string; seq: number; periodIndex: number; amountMinor: number; daysLate: number; rule: string; policyApply: "automatic" | "manual" }
export interface Receipt { payment: Payment; agreementNumber: string; customerName: string; saleReceiptNo: string | null; covered: { label: string; amountMinor: number }[]; remainingMinor: number; nextDue: { dueDate: string; amountMinor: number } | null; totalMinor: number; paidToDateMinor: number }

interface AgreementRow {
  id: string; number: string; sale_id: string; customer_id: string; plan_id: string | null; status: AgreementStatus; total_minor: number; advance_minor: number; charge_minor: number;
  financed_minor: number; installments: number; period: Period; period_days: number | null; first_due_date: string; late_policy_json: string; allocation: Allocation;
  terms_text: string | null; note: string | null; user_id: string | null; created_at: string; closed_at: string | null;
}

const clean = (v: string | null | undefined, max = 500) => { const t = (v ?? "").trim(); return t === "" ? null : t.slice(0, max); };
const plain = (m: number) => (m / 100).toFixed(2);

export class InstallmentService {
  constructor(private readonly db: Db, private readonly clock: () => Date = () => new Date()) {}

  private today(): string { return localDate(this.clock()); }
  private event(agreementId: string, kind: string, payload: unknown, userId?: string | null): void {
    this.db.prepare("INSERT INTO installment_events (id, agreement_id, kind, payload_json, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), agreementId, kind, payload === undefined ? null : JSON.stringify(payload), userId ?? null, this.clock().toISOString());
  }

  // ---- Plans ----------------------------------------------------------------------------------------------------------------------

  private planOf(r: Record<string, unknown>): Plan {
    return {
      id: r.id as string, name: r.name as string, active: r.active === 1, createdAt: r.created_at as string,
      installments: r.installments as number, period: r.period as Period, periodDays: (r.period_days as number | null) ?? null,
      advanceMinBp: (r.advance_min_bp as number | null) ?? null, chargeMode: r.charge_mode as ChargeMode, chargeValue: r.charge_value as number,
      latePolicy: JSON.parse(r.late_policy_json as string) as LatePolicy, allocation: r.allocation as Allocation,
    };
  }

  plans(includeInactive = false): Plan[] {
    return (this.db.prepare(`SELECT * FROM installment_plans ${includeInactive ? "" : "WHERE active = 1"} ORDER BY name COLLATE NOCASE`).all() as Record<string, unknown>[]).map((r) => this.planOf(r));
  }
  plan(id: string): Plan | null {
    const r = this.db.prepare("SELECT * FROM installment_plans WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.planOf(r) : null;
  }

  savePlan(input: PlanInput): Plan {
    const name = clean(input.name, 80);
    if (!name) throw new Error("Give the plan a name");
    const t = normalizeTerms(input);
    const dup = this.db.prepare("SELECT id FROM installment_plans WHERE name = ? COLLATE NOCASE AND id <> ?").get(name, input.id ?? "") as { id: string } | undefined;
    if (dup) throw new Error(`There is already a plan called "${name}"`);
    const id = input.id ?? randomUUID();
    const vals = [name, t.installments, t.period, t.periodDays, t.advanceMinBp, t.chargeMode, t.chargeValue, JSON.stringify(t.latePolicy), t.allocation, input.active === false ? 0 : 1] as const;
    if (input.id) {
      if (!this.plan(input.id)) throw new Error("Plan not found");
      this.db.prepare("UPDATE installment_plans SET name = ?, installments = ?, period = ?, period_days = ?, advance_min_bp = ?, charge_mode = ?, charge_value = ?, late_policy_json = ?, allocation = ?, active = ? WHERE id = ?").run(...vals, id);
    } else {
      this.db.prepare("INSERT INTO installment_plans (name, installments, period, period_days, advance_min_bp, charge_mode, charge_value, late_policy_json, allocation, active, id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(...vals, id, this.clock().toISOString());
    }
    return this.plan(id)!;
  }

  // ---- Quote ----------------------------------------------------------------------------------------------------------------------

  /** Pure arithmetic, nothing is saved: what the customer would pay and when. */
  quote(input: { totalMinor: number; advanceMinor: number; planId?: string | null; terms?: Partial<Terms>; firstDueDate: string }): Quote & { terms: Terms } {
    const terms = this.termsFor(input.planId, input.terms);
    const { totalMinor, advanceMinor } = input;
    if (!int(totalMinor) || totalMinor <= 0) throw new Error("The price must be above 0");
    if (!int(advanceMinor) || advanceMinor < 0) throw new Error("The advance must be a whole amount, 0 or more");
    if (advanceMinor >= totalMinor) throw new Error("The advance is the whole price, so there is nothing to put on installments");
    return { ...this.price(terms, totalMinor, advanceMinor, input.firstDueDate), terms };
  }

  private termsFor(planId: string | null | undefined, terms: Partial<Terms> | undefined): Terms {
    if (planId) {
      const p = this.plan(planId);
      if (!p) throw new Error("Plan not found");
      if (!p.active) throw new Error(`The plan "${p.name}" is switched off`);
      return normalizeTerms({ ...p, ...(terms ?? {}) });
    }
    return normalizeTerms(terms);
  }

  private price(t: Terms, totalMinor: number, advanceMinor: number, firstDueDate: string): Quote {
    if (t.advanceMinBp !== null && t.advanceMinBp !== undefined) {
      const least = Math.ceil((totalMinor * t.advanceMinBp) / 10_000);
      if (advanceMinor < least) throw new Error(`These terms need an advance of at least ${plain(least)}`);
    }
    const financedBaseMinor = totalMinor - advanceMinor;
    const chargeMinor = chargeFor(t, financedBaseMinor);
    const financedMinor = financedBaseMinor + chargeMinor;
    return { totalMinor, advanceMinor, financedBaseMinor, chargeMinor, financedMinor, dues: buildSchedule(financedMinor, t, firstDueDate) };
  }

  // ---- Create ---------------------------------------------------------------------------------------------------------------------

  /**
   * Put installment terms on a credit sale that was just made. The sale carries the goods and the part on account; this adds the charge,
   * the schedule and the paper. Call it inside the same transaction as the sale if both must succeed together.
   */
  create(input: CreateInput): AgreementDetail {
    const sale = this.db.prepare("SELECT id, receipt_no, status, total_minor, on_account_minor, customer_id FROM sales WHERE id = ?").get(input.saleId) as
      { id: string; receipt_no: string; status: string; total_minor: number; on_account_minor: number; customer_id: string | null } | undefined;
    if (!sale) throw new Error("Sale not found");
    if (sale.status !== "completed") throw new Error("That sale was voided");
    if (!sale.customer_id) throw new Error("Choose the customer on the sale first");
    if (sale.on_account_minor <= 0) throw new Error("Put the part that will be paid later on the customer's account when you make the sale");
    if (this.db.prepare("SELECT 1 FROM installment_agreements WHERE sale_id = ?").get(sale.id)) throw new Error("That sale already has an installment agreement");
    const terms = this.termsFor(input.planId, input.terms);
    const advanceMinor = sale.total_minor - sale.on_account_minor;
    const q = this.price(terms, sale.total_minor, advanceMinor, input.firstDueDate);
    const cust = this.db.prepare("SELECT name, credit_limit_minor AS lim, (SELECT COALESCE(SUM(delta), 0) FROM customer_ledger WHERE customer_id = c.id AND account = 'credit') AS owed FROM customers c WHERE id = ?").get(sale.customer_id) as { name: string; lim: number | null; owed: number };
    if (q.chargeMinor > 0 && cust.lim !== null && cust.owed + q.chargeMinor > cust.lim) {
      throw new Error(`${cust.name}'s credit limit is ${plain(cust.lim)}. With the charge they would owe ${plain(cust.owed + q.chargeMinor)}`);
    }
    const goods = (input.goods ?? []).filter((g) => g && clean(g.description));
    for (const g of goods) {
      if (g.quantity !== undefined && (!int(g.quantity) || g.quantity < 1)) throw new Error("The quantity of goods must be a whole number above 0");
      if (g.agreedValueMinor != null && (!int(g.agreedValueMinor) || g.agreedValueMinor < 0)) throw new Error("The value of goods must be a whole amount");
    }
    const id = randomUUID();
    const now = this.clock().toISOString();
    const next = (this.db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(number, 4) AS INTEGER)), 0) + 1 AS n FROM installment_agreements").get() as { n: number }).n;
    const number = `IN-${String(next).padStart(6, "0")}`;
    this.db.prepare(`INSERT INTO installment_agreements (id, number, sale_id, customer_id, plan_id, status, total_minor, advance_minor, charge_minor, financed_minor, installments, period, period_days,
        first_due_date, late_policy_json, allocation, terms_text, note, user_id, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, number, sale.id, sale.customer_id, input.planId ?? null, q.totalMinor, q.advanceMinor, q.chargeMinor, q.financedMinor, terms.installments, terms.period, terms.periodDays,
        input.firstDueDate, JSON.stringify(terms.latePolicy), terms.allocation, clean(input.termsText, 4000), clean(input.note), input.userId ?? null, now);
    const insDue = this.db.prepare("INSERT INTO installment_dues (id, agreement_id, seq, due_date, amount_minor) VALUES (?, ?, ?, ?, ?)");
    for (const d of q.dues) insDue.run(randomUUID(), id, d.seq, d.dueDate, d.amountMinor);
    const insGood = this.db.prepare("INSERT INTO installment_goods (id, agreement_id, description, quantity, identifier_kind, identifier, agreed_value_minor) VALUES (?, ?, ?, ?, ?, ?, ?)");
    if (goods.length === 0) {
      for (const it of this.db.prepare("SELECT name, qty FROM sale_items WHERE sale_id = ? ORDER BY rowid").all(sale.id) as { name: string; qty: number }[]) insGood.run(randomUUID(), id, it.name, Math.max(1, Math.round(it.qty)), null, null, null);
    }
    for (const g of goods) insGood.run(randomUUID(), id, clean(g.description, 200), g.quantity ?? 1, g.identifierKind ?? null, clean(g.identifier, 80), g.agreedValueMinor ?? null);
    const gu = input.guarantor;
    if (gu && clean(gu.name)) {
      this.db.prepare("INSERT INTO installment_people (id, agreement_id, name, phone, address, id_number, relation, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), id, clean(gu.name, 120), clean(gu.phone, 40), clean(gu.address, 300), clean(gu.idNumber, 60), clean(gu.relation, 60), clean(gu.note));
    }
    if (q.chargeMinor > 0) {
      postLedger(this.db, { customerId: sale.customer_id, account: "credit", delta: q.chargeMinor, reason: "installment_charge", saleId: sale.id, agreementId: id, userId: input.userId, note: `Installment charge ${number}` }, this.clock);
    }
    this.event(id, "created", { number, totalMinor: q.totalMinor, advanceMinor: q.advanceMinor, chargeMinor: q.chargeMinor, financedMinor: q.financedMinor, installments: terms.installments }, input.userId);
    return this.get(id)!;
  }

  // ---- Reading --------------------------------------------------------------------------------------------------------------------

  /** What a customer still owes on live agreements: the part of their khata balance that belongs to dues and fees. */
  outstandingForCustomer(customerId: string): number {
    let sum = 0;
    for (const a of this.db.prepare("SELECT id FROM installment_agreements WHERE customer_id = ? AND status IN ('active', 'defaulted')").all(customerId) as { id: string }[]) {
      sum += this.duesOf(a.id).reduce((s, d) => s + d.remainingMinor, 0) + this.feesOf(a.id).reduce((s, f) => s + f.remainingMinor, 0);
    }
    return sum;
  }

  private rowOf(id: string): AgreementRow | undefined {
    return this.db.prepare("SELECT * FROM installment_agreements WHERE id = ?").get(id) as AgreementRow | undefined;
  }

  agreementForSale(saleId: string): { id: string; status: AgreementStatus; paymentCount: number } | null {
    const r = this.db.prepare("SELECT id, status, (SELECT COUNT(*) FROM installment_payments p WHERE p.agreement_id = a.id) AS n FROM installment_agreements a WHERE sale_id = ?").get(saleId) as { id: string; status: AgreementStatus; n: number } | undefined;
    return r ? { id: r.id, status: r.status, paymentCount: r.n } : null;
  }

  private duesOf(id: string): Due[] {
    return (this.db.prepare(`SELECT d.id, d.seq, d.due_date AS dueDate, d.amount_minor AS amountMinor, d.status,
        COALESCE((SELECT SUM(a.amount_minor) FROM installment_allocations a WHERE a.due_id = d.id), 0) AS paidMinor
        FROM installment_dues d WHERE d.agreement_id = ? ORDER BY d.seq`).all(id) as (Omit<Due, "remainingMinor">)[])
      .map((d) => ({ ...d, remainingMinor: d.status === "waived" ? 0 : d.amountMinor - d.paidMinor }));
  }

  private feesOf(id: string): Fee[] {
    return (this.db.prepare(`SELECT f.id, f.due_id AS dueId, d.seq AS dueSeq, f.kind, f.period_index AS periodIndex, f.amount_minor AS amountMinor, f.basis_date AS basisDate, f.days_late AS daysLate,
        f.rule_note AS ruleNote, f.created_at AS createdAt, f.waived_at AS waivedAt, f.waived_reason AS waivedReason,
        COALESCE((SELECT SUM(a.amount_minor) FROM installment_allocations a WHERE a.fee_id = f.id), 0) AS paidMinor
        FROM installment_fees f LEFT JOIN installment_dues d ON d.id = f.due_id WHERE f.agreement_id = ? ORDER BY f.created_at, f.rowid`).all(id) as (Omit<Fee, "remainingMinor">)[])
      .map((f) => ({ ...f, remainingMinor: f.waivedAt ? 0 : f.amountMinor - f.paidMinor }));
  }

  private summary(a: AgreementRow, dues: Due[], fees: Fee[]): AgreementSummary {
    const c = this.db.prepare("SELECT name FROM customers WHERE id = ?").get(a.customer_id) as { name: string };
    const today = this.today();
    const open = dues.filter((d) => d.remainingMinor > 0);
    const paidMinor = dues.reduce((s, d) => s + d.paidMinor, 0) + fees.reduce((s, f) => s + f.paidMinor, 0);
    const feesMinor = fees.filter((f) => !f.waivedAt).reduce((s, f) => s + f.amountMinor, 0);
    const outstanding = a.status === "cancelled" ? 0 : open.reduce((s, d) => s + d.remainingMinor, 0) + fees.reduce((s, f) => s + f.remainingMinor, 0);
    return {
      id: a.id, number: a.number, saleId: a.sale_id, customerId: a.customer_id, customerName: c.name, status: a.status,
      totalMinor: a.total_minor, advanceMinor: a.advance_minor, chargeMinor: a.charge_minor, financedMinor: a.financed_minor, paidMinor, feesMinor, outstandingMinor: outstanding,
      installments: a.installments, firstDueDate: a.first_due_date, nextDueDate: a.status === "cancelled" ? null : open[0]?.dueDate ?? null,
      overdueMinor: a.status === "cancelled" ? 0 : open.filter((d) => d.dueDate < today).reduce((s, d) => s + d.remainingMinor, 0), createdAt: a.created_at,
    };
  }

  get(id: string): AgreementDetail | null {
    const a = this.rowOf(id);
    if (!a) return null;
    const dues = this.duesOf(id);
    const fees = this.feesOf(id);
    const gu = this.db.prepare("SELECT id, name, phone, address, id_number AS idNumber, relation, note FROM installment_people WHERE agreement_id = ?").get(id) as (Guarantor & { id: string }) | undefined;
    const cust = this.db.prepare("SELECT phone FROM customers WHERE id = ?").get(a.customer_id) as { phone: string | null };
    const sale = this.db.prepare("SELECT receipt_no FROM sales WHERE id = ?").get(a.sale_id) as { receipt_no: string } | undefined;
    return {
      ...this.summary(a, dues, fees), period: a.period, periodDays: a.period_days, latePolicy: JSON.parse(a.late_policy_json) as LatePolicy, allocation: a.allocation,
      termsText: a.terms_text, note: a.note, closedAt: a.closed_at, customerPhone: cust.phone, receiptNo: sale?.receipt_no ?? null, dues, fees,
      payments: this.db.prepare("SELECT id, receipt_no AS receiptNo, amount_minor AS amountMinor, method, received_at AS receivedAt, user_id AS userId, reference, note FROM installment_payments WHERE agreement_id = ? ORDER BY received_at, rowid").all(id) as Payment[],
      goods: this.db.prepare("SELECT id, description, quantity, identifier_kind AS identifierKind, identifier, agreed_value_minor AS agreedValueMinor FROM installment_goods WHERE agreement_id = ? ORDER BY rowid").all(id) as AgreementDetail["goods"],
      guarantor: gu ?? null,
      events: (this.db.prepare("SELECT created_at AS at, kind, user_id AS userId, payload_json AS p FROM installment_events WHERE agreement_id = ? ORDER BY rowid").all(id) as { at: string; kind: string; userId: string | null; p: string | null }[])
        .map((e) => ({ at: e.at, kind: e.kind, userId: e.userId, payload: e.p ? JSON.parse(e.p) : null })),
    };
  }

  list(filter: { status?: AgreementStatus | "open"; customerId?: string; limit?: number } = {}): AgreementSummary[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (filter.status === "open") where.push("status IN ('active', 'defaulted')");
    else if (filter.status) { where.push("status = ?"); args.push(filter.status); }
    if (filter.customerId) { where.push("customer_id = ?"); args.push(filter.customerId); }
    const rows = this.db.prepare(`SELECT * FROM installment_agreements ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(...args, Math.min(500, Math.max(1, filter.limit ?? 200))) as AgreementRow[];
    return rows.map((a) => this.summary(a, this.duesOf(a.id), this.feesOf(a.id)));
  }

  /** Everything still owed, soonest first. `daysLate` is positive when overdue and negative when it is not due yet. */
  dueList(opts: { asOf?: string; withinDays?: number } = {}): DueListRow[] {
    const asOf = opts.asOf ?? this.today();
    if (!isDate(asOf)) throw new Error("The date must look like 2026-11-19");
    const limit = addDays(asOf, Math.max(0, Math.min(366, opts.withinDays ?? 7)));
    const rows = this.db.prepare(`SELECT a.id AS agreementId, a.number, c.id AS customerId, c.name AS customerName, c.phone AS customerPhone, d.id AS dueId, d.seq, d.due_date AS dueDate, d.amount_minor AS amountMinor,
        d.amount_minor - COALESCE((SELECT SUM(x.amount_minor) FROM installment_allocations x WHERE x.due_id = d.id), 0) AS remainingMinor
        FROM installment_dues d JOIN installment_agreements a ON a.id = d.agreement_id JOIN customers c ON c.id = a.customer_id
       WHERE a.status IN ('active', 'defaulted') AND d.status IN ('open', 'partial') AND d.due_date <= ?
       ORDER BY d.due_date, a.number, d.seq`).all(limit) as Omit<DueListRow, "daysLate">[];
    const day = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86_400_000;
    return rows.filter((r) => r.remainingMinor > 0).map((r) => ({ ...r, daysLate: Math.round(day(asOf) - day(r.dueDate)) }));
  }

  // ---- Payments -------------------------------------------------------------------------------------------------------------------

  /**
   * Receive money against an agreement. The caller takes the money (cash goes into the open shift's drawer record in the handler).
   * It pays late fees first and then the oldest due, or the other way round, as the agreement says. More than is owed is refused.
   * `requestId` makes a repeat harmless: the same id returns the first payment and records nothing more.
   */
  collect(agreementId: string, amountMinor: number, method: "cash" | "card", opts: { userId?: string | null; reference?: string | null; note?: string | null; requestId?: string | null } = {}): { payment: Payment; agreement: AgreementDetail } {
    if (opts.requestId) {
      const seen = this.db.prepare("SELECT id, agreement_id AS agreementId FROM installment_payments WHERE request_id = ?").get(opts.requestId) as { id: string; agreementId: string } | undefined;
      if (seen) return { payment: this.paymentOf(seen.id), agreement: this.get(seen.agreementId)! };
    }
    const a = this.rowOf(agreementId);
    if (!a) throw new Error("Agreement not found");
    if (a.status === "cancelled") throw new Error("That agreement was cancelled");
    if (a.status === "completed") throw new Error("That agreement is already paid in full");
    if (!int(amountMinor) || amountMinor <= 0) throw new Error("The amount must be above 0");
    if (method !== "cash" && method !== "card") throw new Error("Choose cash or card");
    const dues = this.duesOf(agreementId).filter((d) => d.remainingMinor > 0);
    const fees = this.feesOf(agreementId).filter((f) => f.remainingMinor > 0);
    const owed = dues.reduce((s, d) => s + d.remainingMinor, 0) + fees.reduce((s, f) => s + f.remainingMinor, 0);
    if (owed <= 0) throw new Error("Nothing is due on that agreement");
    if (amountMinor > owed) throw new Error(`${plain(owed)} is still owed on ${a.number}, so ${plain(amountMinor)} is too much`);

    const order: { due?: Due; fee?: Fee; remaining: number }[] = a.allocation === "dues_first"
      ? [...dues.map((d) => ({ due: d, remaining: d.remainingMinor })), ...fees.map((f) => ({ fee: f, remaining: f.remainingMinor }))]
      : [...fees.map((f) => ({ fee: f, remaining: f.remainingMinor })), ...dues.map((d) => ({ due: d, remaining: d.remainingMinor }))];
    const now = this.clock().toISOString();
    const next = (this.db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(receipt_no, 4) AS INTEGER)), 0) + 1 AS n FROM installment_payments").get() as { n: number }).n;
    const receiptNo = `IR-${String(next).padStart(6, "0")}`;
    const paymentId = randomUUID();
    const ledgerId = postLedger(this.db, { customerId: a.customer_id, account: "credit", delta: -amountMinor, reason: "repayment", method, agreementId, userId: opts.userId, note: `Installment ${a.number} (${receiptNo})` }, this.clock);
    this.db.prepare("INSERT INTO installment_payments (id, agreement_id, receipt_no, amount_minor, method, received_at, user_id, ledger_entry_id, reference, note, request_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(paymentId, agreementId, receiptNo, amountMinor, method, now, opts.userId ?? null, ledgerId, clean(opts.reference, 100), clean(opts.note), opts.requestId ?? null);
    let left = amountMinor;
    const insAlloc = this.db.prepare("INSERT INTO installment_allocations (id, payment_id, due_id, fee_id, amount_minor) VALUES (?, ?, ?, ?, ?)");
    for (const o of order) {
      if (left <= 0) break;
      const take = Math.min(left, o.remaining);
      insAlloc.run(randomUUID(), paymentId, o.due?.id ?? null, o.fee?.id ?? null, take);
      if (o.due) this.db.prepare("UPDATE installment_dues SET status = ? WHERE id = ?").run(take === o.remaining ? "paid" : "partial", o.due.id);
      left -= take;
    }
    this.event(agreementId, "payment", { receiptNo, amountMinor, method }, opts.userId);
    const after = this.get(agreementId)!;
    if (after.outstandingMinor === 0 && after.dues.every((d) => d.remainingMinor === 0)) {
      this.db.prepare("UPDATE installment_agreements SET status = 'completed', closed_at = ? WHERE id = ? AND status <> 'completed'").run(now, agreementId);
      this.event(agreementId, "completed", null, opts.userId);
    }
    return { payment: this.paymentOf(paymentId), agreement: this.get(agreementId)! };
  }

  private paymentOf(id: string): Payment {
    return this.db.prepare("SELECT id, receipt_no AS receiptNo, amount_minor AS amountMinor, method, received_at AS receivedAt, user_id AS userId, reference, note FROM installment_payments WHERE id = ?").get(id) as Payment;
  }

  receipt(paymentId: string): Receipt {
    const p = this.db.prepare("SELECT * FROM installment_payments WHERE id = ?").get(paymentId) as { id: string; agreement_id: string } | undefined;
    if (!p) throw new Error("Payment not found");
    const detail = this.get(p.agreement_id)!;
    const payment = this.paymentOf(paymentId);
    const covered = (this.db.prepare("SELECT due_id AS dueId, fee_id AS feeId, amount_minor AS amountMinor FROM installment_allocations WHERE payment_id = ? ORDER BY rowid").all(paymentId) as { dueId: string | null; feeId: string | null; amountMinor: number }[])
      .map((c) => {
        const d = c.dueId ? detail.dues.find((x) => x.id === c.dueId) : undefined;
        const f = c.feeId ? detail.fees.find((x) => x.id === c.feeId) : undefined;
        return { label: d ? `Installment ${d.seq} of ${detail.installments}` : `Late fee${f?.dueSeq ? ` (installment ${f.dueSeq})` : ""}`, amountMinor: c.amountMinor };
      });
    const paidThen = (this.db.prepare("SELECT COALESCE(SUM(amount_minor), 0) AS s FROM installment_payments WHERE agreement_id = ? AND rowid <= (SELECT rowid FROM installment_payments WHERE id = ?)").get(p.agreement_id, paymentId) as { s: number }).s;
    const next = detail.dues.find((d) => d.remainingMinor > 0);
    return { payment, agreementNumber: detail.number, customerName: detail.customerName, saleReceiptNo: detail.receiptNo, covered, remainingMinor: detail.outstandingMinor, nextDue: next ? { dueDate: next.dueDate, amountMinor: next.remainingMinor } : null, totalMinor: detail.financedMinor, paidToDateMinor: paidThen };
  }

  // ---- Late fees ------------------------------------------------------------------------------------------------------------------

  /**
   * Work out the late fees that are due as of a date. Without `apply` it only returns the suggestions. With `apply`, fees are written for
   * agreements whose rule says "automatic", or for the agreements named in `agreementIds` (the owner approved them), and each is posted
   * to the customer's ledger. A due is charged once per period index, so running it twice adds nothing. Fees never earn fees.
   */
  assessFees(opts: { asOf?: string; apply?: boolean; agreementIds?: string[]; userId?: string | null } = {}): FeeSuggestion[] {
    const asOf = opts.asOf ?? this.today();
    if (!isDate(asOf)) throw new Error("The date must look like 2026-11-19");
    const day = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86_400_000;
    const out: FeeSuggestion[] = [];
    const agreements = this.db.prepare("SELECT * FROM installment_agreements WHERE status IN ('active', 'defaulted') ORDER BY created_at, rowid").all() as AgreementRow[];
    for (const a of agreements) {
      const policy = JSON.parse(a.late_policy_json) as LatePolicy;
      if (policy.kind === "none") continue;
      const customerName = (this.db.prepare("SELECT name FROM customers WHERE id = ?").get(a.customer_id) as { name: string }).name;
      const existing = this.feesOf(a.id);
      let totalSoFar = existing.reduce((s, f) => s + f.amountMinor, 0);
      for (const d of this.duesOf(a.id)) {
        if (d.remainingMinor <= 0) continue;
        const late = Math.round(day(asOf) - day(d.dueDate));
        if (late <= policy.graceDays) continue;
        let periods = 1;
        if (policy.kind === "flat_per_period") periods = Math.floor((late - policy.graceDays - 1) / (policy.periodDays ?? 7)) + 1;
        let dueSoFar = existing.filter((f) => f.dueId === d.id).reduce((s, f) => s + f.amountMinor, 0);
        for (let k = 1; k <= periods; k++) {
          if (existing.some((f) => f.dueId === d.id && f.periodIndex === k)) continue;
          let amount = policy.kind === "percent_of_due" ? Math.round((d.remainingMinor * (policy.percentBp ?? 0)) / 10_000) : (policy.amountMinor ?? 0);
          if (policy.capPerDueMinor != null) amount = Math.min(amount, policy.capPerDueMinor - dueSoFar);
          if (policy.capTotalMinor != null) amount = Math.min(amount, policy.capTotalMinor - totalSoFar);
          if (amount <= 0) continue;
          dueSoFar += amount;
          totalSoFar += amount;
          const rule = policy.kind === "flat" ? "flat fee" : policy.kind === "percent_of_due" ? `${(policy.percentBp ?? 0) / 100}% of what was unpaid` : `flat fee for each ${policy.periodDays} days late (period ${k})`;
          out.push({ agreementId: a.id, number: a.number, customerName, dueId: d.id, seq: d.seq, periodIndex: k, amountMinor: amount, daysLate: late, rule, policyApply: policy.apply });
        }
      }
    }
    if (opts.apply) {
      const allowed = new Set(opts.agreementIds ?? []);
      for (const s of out) {
        if (!(opts.agreementIds ? allowed.has(s.agreementId) : s.policyApply === "automatic")) continue;
        const a = this.rowOf(s.agreementId)!;
        const feeId = randomUUID();
        this.db.prepare("INSERT INTO installment_fees (id, agreement_id, due_id, kind, period_index, amount_minor, basis_date, days_late, rule_note, created_at, user_id) VALUES (?, ?, ?, 'late', ?, ?, ?, ?, ?, ?, ?)")
          .run(feeId, s.agreementId, s.dueId, s.periodIndex, s.amountMinor, asOf, s.daysLate, s.rule, this.clock().toISOString(), opts.userId ?? null);
        postLedger(this.db, { customerId: a.customer_id, account: "credit", delta: s.amountMinor, reason: "installment_fee", agreementId: s.agreementId, userId: opts.userId, note: `Late fee ${a.number}, installment ${s.seq}` }, this.clock);
        this.event(s.agreementId, "fee", { feeId, seq: s.seq, amountMinor: s.amountMinor, daysLate: s.daysLate, rule: s.rule }, opts.userId);
      }
    }
    return out;
  }

  /** Forgive a late fee that nobody has paid anything toward. It stays in the history with the reason. */
  waiveFee(feeId: string, reason: string, userId?: string | null): AgreementDetail {
    if (!reason?.trim()) throw new Error("Please give a reason for waiving the fee");
    const f = this.db.prepare("SELECT f.*, a.customer_id AS customerId, a.number FROM installment_fees f JOIN installment_agreements a ON a.id = f.agreement_id WHERE f.id = ?").get(feeId) as
      { id: string; agreement_id: string; amount_minor: number; waived_at: string | null; customerId: string; number: string } | undefined;
    if (!f) throw new Error("Fee not found");
    if (f.waived_at) throw new Error("That fee was already waived");
    const paid = (this.db.prepare("SELECT COALESCE(SUM(amount_minor), 0) AS s FROM installment_allocations WHERE fee_id = ?").get(feeId) as { s: number }).s;
    if (paid > 0) throw new Error("Part of that fee has been paid, so it cannot be waived");
    this.db.prepare("UPDATE installment_fees SET waived_at = ?, waived_reason = ?, waived_by = ? WHERE id = ?").run(this.clock().toISOString(), reason.trim().slice(0, 300), userId ?? null, feeId);
    postLedger(this.db, { customerId: f.customerId, account: "credit", delta: -f.amount_minor, reason: "installment_fee_waiver", agreementId: f.agreement_id, userId, note: `Fee waived ${f.number}: ${reason.trim().slice(0, 100)}` }, this.clock);
    this.event(f.agreement_id, "fee_waived", { feeId, amountMinor: f.amount_minor, reason: reason.trim() }, userId);
    return this.get(f.agreement_id)!;
  }

  // ---- Cancel ---------------------------------------------------------------------------------------------------------------------

  /**
   * End an agreement that has had no payments: the charge and any late fees come off the customer's account. The credit sale itself is
   * undone by voiding the sale (which the app does next). With payments received, the agreement cannot be cancelled here.
   */
  cancel(agreementId: string, reason: string, userId?: string | null): AgreementDetail {
    if (!reason?.trim()) throw new Error("Please give a reason");
    const a = this.rowOf(agreementId);
    if (!a) throw new Error("Agreement not found");
    if (a.status === "cancelled") return this.get(agreementId)!;
    const paid = (this.db.prepare("SELECT COUNT(*) AS n FROM installment_payments WHERE agreement_id = ?").get(agreementId) as { n: number }).n;
    if (paid > 0) throw new Error(`${a.number} has payments on it, so it cannot be cancelled. Record the payments' outcome with the owner instead`);
    const live = a.charge_minor + this.feesOf(agreementId).filter((f) => !f.waivedAt).reduce((s, f) => s + f.amountMinor, 0);
    if (live > 0) postLedger(this.db, { customerId: a.customer_id, account: "credit", delta: -live, reason: "installment_void", agreementId, saleId: a.sale_id, userId, note: `Agreement ${a.number} cancelled` }, this.clock);
    this.db.prepare("UPDATE installment_agreements SET status = 'cancelled', closed_at = ? WHERE id = ?").run(this.clock().toISOString(), agreementId);
    this.event(agreementId, "cancelled", { reason: reason.trim() }, userId);
    return this.get(agreementId)!;
  }
}
