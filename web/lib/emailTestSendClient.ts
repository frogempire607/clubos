// Browser helper: send ONE test copy of the email to the signed-in sender
// (POST /api/emails/test-send renders through the real pipeline and only
// ever delivers to the caller's own address). Throws with a readable
// reason so EmailComposer and the New email preview step can show it.

import type { EmailBlock } from "@/lib/emailBlocks";

export async function sendTestEmail(state: { subject: string; previewText: string; blocks: EmailBlock[] }): Promise<{ message?: string }> {
  const res = await fetch("/api/emails/test-send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subject: state.subject, previewText: state.previewText || undefined, blocks: state.blocks }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "Test send failed.");
  // 202 SKIPPED — no mail provider configured in this environment.
  if (data?.ok === false && data?.code === "SKIPPED") {
    throw new Error(data.hint || `Skipped (${data.skippedReason ?? "unknown"}).`);
  }
  return typeof data?.deliveredTo === "string" ? { message: `Test email sent to ${data.deliveredTo}` } : {};
}
