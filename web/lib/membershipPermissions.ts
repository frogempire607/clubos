// Memberships — what each level of the `memberships` permission allows over
// membership PLANS. Same shape as lib/storePermissions.ts and for the same
// reason: one table that the server guard (requireMembershipAccess in
// lib/apiGuard.ts) and the Memberships screen (canMembership) both read.
//
// Pure: no prisma, no next — safe to import from a client component.
//
// History (2026-11-30): plan create/edit checked finances:edit, duplicate
// checked members:edit and delete checked events:full, while the staff editor
// told the owner that "Events & purchase options" covered memberships.
// scripts/membership-permission-guard.ts fails the build if a plan route
// checks finances, events or members again.
//
// Deliberately NOT here:
//   - GET /api/memberships (the plan list) stays open to any owner/staff login
//     (requireStaff): the class, event, member and migration screens all read
//     it to show plan names, and gating it would break them.
//   - Moving EXISTING members onto a new price (price-change preview/apply)
//     stays owner-only. It changes what members are charged; an owner-only
//     check is already stricter than billing:full.
//   - Discounts and the free-trial offer stay on `events`.
import { hasPermission, type PermissionLevel } from "./permissions";

export type MembershipAction =
  | "list"       // open the Memberships page
  | "create"     // add a plan
  | "edit"       // change a plan's name, options, prices, terms
  | "duplicate"  // copy a plan (the copy starts inactive)
  | "archive"    // Activate / Deactivate a plan
  | "delete";    // Delete a plan (soft delete; members on it are unaffected)

export const MEMBERSHIP_ACTION_LEVEL: Record<MembershipAction, PermissionLevel> = {
  list: "view",
  create: "edit",
  edit: "edit",
  duplicate: "edit",
  archive: "full",
  delete: "full",
};

export const MEMBERSHIP_ACCESS_NOTE = "Ask the owner for Memberships access";

/** May this person do this to membership plans? OWNER always; MEMBER never. */
export function canMembership(
  role: string | undefined,
  perms: Record<string, unknown> | null | undefined,
  action: MembershipAction,
): boolean {
  if (role === "OWNER") return true;
  if (role !== "STAFF") return false;
  return hasPermission(perms, "memberships", MEMBERSHIP_ACTION_LEVEL[action]);
}
