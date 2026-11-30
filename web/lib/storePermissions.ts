// Store & products — what each level of the `store` permission allows.
//
// ONE table, read by both sides so they cannot drift:
//   - the server guard  requireStoreAccess() in lib/apiGuard.ts
//   - the screens       canStore() below (products, inventory, bookings, Sell)
//
// Pure: no prisma, no next — safe to import from a client component.
//
// History (2026-11-30): before this key existed the product routes checked
// `finances:edit` (create, edit, sell, stock), `finances:view` (inventory) and
// `events` (delete, bookings), while the staff editor told the owner that
// "Events & purchase options" covered products. A staff member with
// Events:full and Finances:view (Sal) could open the product form and was
// refused on Save. scripts/store-permission-guard.ts fails the build if a
// product route checks finances or events again.
import { hasPermission, type PermissionKey, type PermissionLevel } from "./permissions";

export type StoreAction =
  | "list"            // see products (the Products page, the tags page)
  | "inventory"       // see stock across products, units sold in 30 days
  | "bookings_list"   // see product bookings
  | "create"          // add a product
  | "edit"            // change a product's details or price
  | "sell"            // the Sell button: cash sale or card checkout
  | "stock"           // −/+ and Receive stock
  | "booking_add"     // + Add booking at the front desk (optionally cash now)
  | "booking_manage"  // approve · decline · cancel · record cash on a booking
  | "archive"         // Activate / Deactivate a product
  | "delete"          // Remove a product (soft delete)
  | "refund";         // decline/cancel a booking WITH a card refund

export const STORE_ACTION_LEVEL: Record<StoreAction, PermissionLevel> = {
  list: "view",
  inventory: "view",
  bookings_list: "view",
  create: "edit",
  edit: "edit",
  sell: "edit",
  stock: "edit",
  booking_add: "edit",
  // Owner decision 2026-11-30: booking approve/decline/cancel/record-cash sit at
  // EDIT, not full. Events:full used to allow them, and Events:full maps to
  // store:edit, so putting them at full would have taken them away from Sal,
  // Justin and Vincent. Refunds stay at full.
  booking_manage: "edit",
  archive: "full",
  delete: "full",
  refund: "full",
};

/**
 * Actions that move a member's money back out (a card refund) also need the
 * existing `billing` permission. Store & products alone never refunds a card.
 */
export const STORE_ALSO_NEEDS: Partial<Record<StoreAction, { key: PermissionKey; level: PermissionLevel }>> = {
  refund: { key: "billing", level: "full" },
};

/** The short note a screen shows instead of a control the person can't use. */
export const STORE_ACCESS_NOTE = "Ask the owner for Store & products access";
export const STORE_REFUND_NOTE = "Refunds need Store & products full and Billing management full";

/** May this person do this store action? OWNER always; MEMBER never. */
export function canStore(
  role: string | undefined,
  perms: Record<string, unknown> | null | undefined,
  action: StoreAction,
): boolean {
  if (role === "OWNER") return true;
  if (role !== "STAFF") return false;
  if (!hasPermission(perms, "store", STORE_ACTION_LEVEL[action])) return false;
  const extra = STORE_ALSO_NEEDS[action];
  return !extra || hasPermission(perms, extra.key, extra.level);
}
