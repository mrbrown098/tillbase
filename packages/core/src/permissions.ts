export type Role = "owner" | "manager" | "cashier";

export type Permission =
  | "sell"
  | "discount"
  | "price.override"
  | "void"
  | "refund"
  | "cash.movement"
  | "products.manage"
  | "stock.adjust"
  | "reports.view"
  | "shifts.manage_all"
  | "users.manage"
  | "settings.manage"
  | "audit.view"
  | "purchases.manage"
  | "expenses.manage"
  | "attendance.manage"
  | "finance.view"
  | "labour.manage"
  | "customers.use"
  | "customers.manage"
  | "customers.view_spend"
  | "khata.use"
  | "khata.manage"
  | "installments.view"
  | "installments.collect"
  | "installments.create"
  | "installments.manage"
  | "installments.settings";

// Cashiers can find, add and attach customers (they are serving them). Changing or correcting a customer is a manager's job.
const cashier: Permission[] = ["sell", "customers.use", "khata.use", "installments.view", "installments.collect"];

const manager: Permission[] = [
  ...cashier,
  "discount",
  "price.override",
  "void",
  "refund",
  "cash.movement",
  "products.manage",
  "stock.adjust",
  "reports.view",
  "shifts.manage_all",
  "purchases.manage",
  "expenses.manage",
  "attendance.manage",
  "customers.manage",
  "khata.manage",
  // Signing, changing or ending an agreement is a manager's job; only the owner sets the terms and the late fee rules.
  "installments.create",
  "installments.manage",
];

// Profit figures and payroll are the owner's business: wages and margins are private.
const owner: Permission[] = [...manager, "users.manage", "settings.manage", "audit.view", "finance.view", "labour.manage", "customers.view_spend", "installments.settings"];

const grants: Record<Role, ReadonlySet<Permission>> = {
  cashier: new Set(cashier),
  manager: new Set(manager),
  owner: new Set(owner),
};

export const roles: Role[] = ["owner", "manager", "cashier"];

export function can(role: Role, permission: Permission): boolean {
  return grants[role].has(permission);
}

export function permissionsOf(role: Role): Permission[] {
  return [...grants[role]];
}
