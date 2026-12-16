// 2026-12-16 — the owner-redesign feature flag for `/dashboard/members/[id]`.
//
// Slice 2 (ID card), Slice 3 (tab consolidation) and Slice 4 (mobile sticky
// summary + overflow chip) all land behind this one flag. Frog Empire gets
// them first — we watch for a week, then flip it on for every club.
//
// ── Why an allowlist and not a feature-flag service ──────────────────────
// A static allowlist is the simplest thing that works for "roll out to this
// one club first." The plan says we flip for everyone in slice 5; at that
// point this file gets deleted and the gates come out. No analytics plumbing,
// no partial-flag targeting — a single club slug is the entire rollout state.
//
// ── Server + client ──────────────────────────────────────────────────────
// Server: `isProfileRedesignEnabledForClub({slug})`. Client: the profile page
// fetches /api/me (which already exposes club slug via session) OR just reads
// the slug the layout already loads. The flag check is deliberately NOT a
// network call — latency and empty-club-slug states would create flicker
// and mask bugs.

/**
 * Club slugs (or ids) that see the redesigned profile. Frog Empire's slug
 * today is `frogempire607` (see memory + the `scripts/member-status-counts.ts`
 * example invocation).
 *
 * To roll to another club, add its slug here.
 * To roll to everyone, delete this file and its callers.
 */
const ENABLED_CLUB_SLUGS: ReadonlySet<string> = new Set([
  "frogempire607",
]);

export function isProfileRedesignEnabledForClub(
  club: { slug?: string | null; id?: string | null } | null | undefined,
): boolean {
  if (!club) return false;
  const slug = club.slug ? club.slug.trim().toLowerCase() : null;
  if (slug && ENABLED_CLUB_SLUGS.has(slug)) return true;
  return false;
}

/** Export the raw set for tests + the slice-5 cleanup. */
export const PROFILE_REDESIGN_CLUB_SLUGS = ENABLED_CLUB_SLUGS;
