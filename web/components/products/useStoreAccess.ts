"use client";

// Store & products on the screens: the same canStore() table the server guard
// reads (lib/storePermissions.ts), fed from the session. The session's
// permissions are refreshed from the database on every getServerSession (see
// lib/auth.ts), and the server re-checks every action live regardless — this
// only decides what to show, so nobody fills a form that fails on Save.
import { useSession } from "next-auth/react";
import { canStore, type StoreAction } from "@/lib/storePermissions";

export function useStoreAccess(): { ready: boolean; can: (action: StoreAction) => boolean } {
  const { data: session, status } = useSession();
  const user = session?.user as { role?: string; permissions?: Record<string, unknown> | null } | undefined;
  // While the session loads, show nothing that would have to be taken away.
  const ready = status !== "loading";
  return { ready, can: (action) => ready && canStore(user?.role, user?.permissions ?? null, action) };
}
