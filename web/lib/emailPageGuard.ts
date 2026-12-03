// The gate every New-email route shares: the same checks as the
// Members-page bulk composer — messages:send plus the messages.bulk
// sub-scope. Who a staff sender may address is enforced separately, per
// pick, by lib/emailRecipientPickServer (messages.audience_all_club),
// against the sender's permissions as stored NOW rather than the copy in
// their login token.
//
// Each handler does its own `if (!session) 401` and
// `requirePermission(session, "messages", "send")` inline — the build's
// permission guards read them at the handler — then calls this for the
// bulk sub-scope and the live sender.

import type { NextResponse } from "next/server";
import type { Session } from "next-auth";
import { requirePermission, requireMessagesSubScope } from "@/lib/apiGuard";
import { loadSenderContext, type SenderContext } from "@/lib/emailRecipientPickServer";

export type EmailPageAuth =
  | { session: Session; sender: SenderContext; denied: null }
  | { session: null; sender: null; denied: NextResponse };

export async function emailPageSession(session: Session): Promise<EmailPageAuth> {
  const denied = requirePermission(session, "messages", "send") ?? requireMessagesSubScope(session, "bulk");
  if (denied) return { session: null, sender: null, denied };
  const sender = await loadSenderContext(session.user.id, session.user.clubId);
  return { session, sender, denied: null };
}
