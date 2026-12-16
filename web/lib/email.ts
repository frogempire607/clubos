import { emailDate, emailDateTime, emailTimeRange, type EmailClock } from "@/lib/emailTime";
import nodemailer from "nodemailer";

const REQUIRED_SMTP_VARS = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"] as const;

/**
 * Check whether SMTP is configured. Returns the list of missing env var names
 * (empty array means ready to send). Use this when an admin action depends on
 * email actually going out — we want a real error, not a silent no-op.
 */
export function smtpMissingVars(): string[] {
  return REQUIRED_SMTP_VARS.filter((name) => !process.env[name]);
}

export function isEmailConfigured(): boolean {
  return smtpMissingVars().length === 0;
}

/**
 * One plain email address, or null.
 *
 * The mail library reads a recipient as an address LIST with display names and
 * comments. Handed `parent@family.test\r\nBcc: evil@attacker.test` it sent the
 * message to evil@attacker.test and to nobody else — on nodemailer 7 and still
 * on 10 (found by scripts/smtp-send-tests.ts, 2026-11-18). Addresses are
 * format-checked when a person types them, but imports and older rows are not
 * guaranteed to be, so the last line of defence is here: this app only ever
 * sends to ONE address at a time, and anything that is not exactly one plain
 * address is not sent to.
 */
export function plainEmailAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v.length < 3 || v.length > 254) return null;
  // no spaces, control characters, list or comment syntax, and exactly one @
  if (!/^[^\s\x00-\x1f\x7f<>(),;:"\\\[\]@]+@[^\s\x00-\x1f\x7f<>(),;:"\\\[\]@]+\.[^\s\x00-\x1f\x7f<>(),;:"\\\[\]@.]+$/.test(v)) return null;
  return v;
}

/** A header value on one line: line breaks and control characters become spaces. */
function oneLine(value: string): string {
  return value.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
}

export async function sendEmail({
  to,
  subject,
  html,
  fromName,
  replyTo,
  listUnsubscribeUrl,
}: {
  to: string;
  subject: string;
  html: string;
  // Friendly "From" name members see (e.g. the club's name). The actual
  // sending address still comes from EMAIL_FROM (the configured SMTP
  // mailbox) — only the display name is overridden, which keeps DKIM/SPF
  // valid for deliverability.
  fromName?: string | null;
  // Where member replies go (e.g. the club's contact email).
  replyTo?: string | null;
  // For bulk/announcement email (CAN-SPAM): adds RFC 8058 one-click
  // List-Unsubscribe headers. Leave unset for transactional email.
  listUnsubscribeUrl?: string | null;
}) {
  const recipient = plainEmailAddress(to);
  if (!recipient) {
    // Same outcome for the caller as a mail server refusing the address.
    throw new Error("Not sent: the recipient is not a single valid email address.");
  }
  subject = oneLine(subject);
  // A reply-to or unsubscribe link that is not what it should be is dropped
  // rather than passed on; the message itself still goes.
  const safeReplyTo = replyTo ? plainEmailAddress(replyTo) : null;
  const safeUnsubscribe = listUnsubscribeUrl && /^https?:\/\/[^\s<>"]+$/.test(listUnsubscribeUrl) ? listUnsubscribeUrl : null;

  if (!process.env.SMTP_HOST) {
    console.log(`[Email – no SMTP configured] To: ${recipient} | Subject: ${subject}`);
    return;
  }

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || "587"),
    secure: process.env.SMTP_SECURE === "true",
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  const baseFrom = process.env.EMAIL_FROM || "AthletixOS <noreply@athletix-os.com>";
  let from = baseFrom;
  if (fromName) {
    const addr = baseFrom.match(/<([^>]+)>/)?.[1] || baseFrom;
    from = `${oneLine(fromName).replace(/["<>]/g, "")} <${addr}>`;
  }

  await transporter.sendMail({
    from,
    to: recipient,
    subject,
    html,
    ...(safeReplyTo ? { replyTo: safeReplyTo } : {}),
    ...(safeUnsubscribe
      ? {
          headers: {
            "List-Unsubscribe": `<${safeUnsubscribe}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        }
      : {}),
  });
}

// ── Email templates ──────────────────────────────────────────────────────────

function baseLayout(content: string): string {
  return `
    <div style="font-family:Inter,sans-serif;max-width:540px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #E7E5E4">
      <div style="background:#1C1917;padding:20px 28px;display:flex;align-items:center;gap:10px">
        <img src="https://athletix-os.com/brand/icon.png" alt="AthletixOS" width="30" height="30" style="width:30px;height:30px;border-radius:8px;display:block;border:0;outline:none;text-decoration:none" />
        <span style="color:#fff;font-weight:600;font-size:15px;letter-spacing:0.01em">AthletixOS</span>
      </div>
      <div style="padding:28px">${content}</div>
      <div style="padding:16px 28px;border-top:1px solid #E7E5E4;background:#F5F3EE">
        <p style="color:#a8a29e;font-size:12px;margin:0">Sent via AthletixOS · <a href="https://athletix-os.com" style="color:#78716C">athletix-os.com</a></p>
      </div>
    </div>
  `;
}

export async function sendWelcomeEmail({
  to,
  firstName,
  clubName,
  loginUrl,
}: {
  to: string;
  firstName: string;
  clubName: string;
  loginUrl: string;
}) {
  await sendEmail({
    to,
    subject: `Welcome to ${clubName}!`,
    html: baseLayout(`
      <h2 style="color:#1c1917;margin:0 0 8px">Welcome, ${firstName}!</h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 20px">
        You've been added to <strong>${clubName}</strong> on AthletixOS.
        You can log in to view your schedule, documents, and more.
      </p>
      <a href="${loginUrl}" style="display:inline-block;background:#534AB7;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        Access your member portal
      </a>
      <p style="color:#a8a29e;font-size:13px;margin:20px 0 0">
        If you have any questions, contact your club directly.
      </p>
    `),
  });
}

export async function sendPasswordResetEmail({
  to,
  firstName,
  clubName,
  resetUrl,
}: {
  to: string;
  firstName: string;
  clubName: string;
  resetUrl: string;
}) {
  await sendEmail({
    to,
    subject: "Reset your AthletixOS password",
    html: baseLayout(`
      <h2 style="color:#1c1917;margin:0 0 8px">Reset your password</h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 4px">Hi ${firstName},</p>
      <p style="color:#57534e;line-height:1.6;margin:0 0 20px">
        We received a request to reset your password for <strong>${clubName}</strong> on AthletixOS.
      </p>
      <a href="${resetUrl}" style="display:inline-block;background:#534AB7;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        Reset password
      </a>
      <p style="color:#a8a29e;font-size:13px;margin:20px 0 0">
        This link expires in 1 hour. If you didn't request this, you can safely ignore this email.
      </p>
    `),
  });
}

// Sign-in address changed by club staff (session 4, D-0).
//
// Sent to BOTH the old and the new address, deliberately. The old address is
// the only channel the person still controls if this was a mistake or an abuse
// of staff access — telling only the new one would make a takeover silent. The
// old-address copy therefore names the club and the new address; the
// new-address copy confirms the change and points at sign-in.
export async function sendLoginEmailChangedEmail({
  to,
  audience,
  firstName,
  clubName,
  oldEmail,
  newEmail,
  changedBy,
  loginUrl,
}: {
  to: string;
  audience: "old" | "new";
  firstName: string;
  clubName: string;
  oldEmail: string;
  newEmail: string;
  changedBy: string;
  loginUrl: string;
}) {
  const isOld = audience === "old";
  await sendEmail({
    to,
    subject: isOld
      ? `Your sign-in email for ${clubName} was changed`
      : `You now sign in to ${clubName} with this email`,
    html: baseLayout(`
      <h2 style="color:#1c1917;margin:0 0 8px">
        ${isOld ? "Your sign-in email was changed" : "This is now your sign-in email"}
      </h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 4px">Hi ${firstName},</p>
      <p style="color:#57534e;line-height:1.6;margin:0 0 16px">
        ${changedBy} at <strong>${clubName}</strong> updated the email address used to sign in to the
        member portal.
      </p>
      <table style="width:100%;border-collapse:collapse;margin:0 0 20px;font-size:14px">
        <tr>
          <td style="color:#a8a29e;padding:6px 0;width:110px">Previously</td>
          <td style="color:#57534e;padding:6px 0"><s>${oldEmail}</s></td>
        </tr>
        <tr>
          <td style="color:#a8a29e;padding:6px 0">Now</td>
          <td style="color:#1c1917;padding:6px 0;font-weight:600">${newEmail}</td>
        </tr>
      </table>
      <p style="color:#57534e;line-height:1.6;margin:0 0 20px">
        Your password has not changed${isOld ? ", and nothing about your membership, bookings or payments has changed" : ""}.
      </p>
      <a href="${loginUrl}" style="display:inline-block;background:#534AB7;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        Go to sign in
      </a>
      <p style="color:#a8a29e;font-size:13px;margin:20px 0 0">
        ${
          isOld
            ? "If you did not expect this, contact your club straight away — this message was sent to your previous address so you would hear about it either way."
            : "If you were not expecting this, contact your club."
        }
      </p>
    `),
  });
}

// Emailed COPPA consent link. Sent to a minor's parent/guardian so they can
// review and record their explicit consent before the child's account is used.
export async function sendGuardianConsentRequestEmail({
  to,
  guardianName,
  childName,
  clubName,
  consentUrl,
  setPasswordUrl,
}: {
  to: string;
  guardianName?: string | null;
  childName: string;
  clubName: string;
  consentUrl: string;
  // Set when the signup ALSO created a portal account for this guardian
  // (§7.2 — the guardian gets their own login rather than sharing the
  // athlete's). Null when they already had one; they sign in as normal.
  setPasswordUrl?: string | null;
}) {
  const greeting = guardianName?.trim() ? `Hi ${guardianName.trim()},` : "Hi,";
  await sendEmail({
    to,
    subject: `Parental consent needed for ${childName} at ${clubName}`,
    html: baseLayout(`
      <h2 style="color:#1c1917;margin:0 0 8px">Please confirm your consent</h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 12px">
        ${greeting}
      </p>
      <p style="color:#57534e;line-height:1.6;margin:0 0 12px">
        An account for <strong>${childName}</strong> was started at <strong>${clubName}</strong> on
        AthletixOS. Because ${childName} is a minor, we need a parent or legal guardian to review and
        confirm consent before the account can be used to book, message, or make payments.
      </p>
      <p style="color:#57534e;line-height:1.6;margin:0 0 16px">
        Click below to review the Terms of Service and Privacy Policy and record your consent. This
        link is unique to you and expires in 30 days.
      </p>
      <a href="${consentUrl}" style="display:inline-block;background:#534AB7;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        Review &amp; give consent
      </a>
      ${
        setPasswordUrl
          ? `<p style="color:#57534e;line-height:1.6;margin:20px 0 8px">
        We've also started a parent account for you at <strong>${clubName}</strong>, so ${childName}'s
        schedule, documents and billing sit under your own login — not theirs. Choose a password to
        finish setting it up:
      </p>
      <p style="margin:0 0 4px">
        <a href="${setPasswordUrl}" style="color:#534AB7;font-weight:600;font-size:14px">Set your password</a>
      </p>
      <p style="color:#a8a29e;font-size:12px;margin:0">This setup link expires in 14 days.</p>`
          : ""
      }
      <p style="color:#a8a29e;font-size:12px;margin:16px 0 0">
        If you didn't expect this, you can ignore this email and no account will be activated.
      </p>
    `),
  });
}

/**
 * Phase 12.1 — "there's a document waiting for your signature."
 *
 * One email per person, naming the documents they owe. The document's CONTENT
 * is deliberately not in the email, only its title: a handbook or a
 * non-compete is read in the app, where the signature is recorded.
 */
export async function sendStaffDocumentReminderEmail({
  to,
  firstName,
  clubName,
  documents,
  signInUrl,
  fromName,
  replyTo,
}: {
  to: string;
  firstName: string;
  clubName: string;
  documents: { title: string; dueDate: string | null }[];
  signInUrl: string;
  fromName?: string | null;
  replyTo?: string | null;
}) {
  const plural = documents.length === 1 ? "a document" : documents.length + " documents";
  const list = documents
    .map(
      (d) =>
        '<li style="color:#57534e;line-height:1.6">' +
        escapeHtml(d.title) +
        (d.dueDate
          ? ' <span style="color:#a8a29e">\u2014 due ' +
            new Date(d.dueDate + "T00:00:00Z").toLocaleDateString("en-US", {
              month: "long",
              day: "numeric",
              year: "numeric",
              timeZone: "UTC",
            }) +
            "</span>"
          : "") +
        "</li>",
    )
    .join("");
  await sendEmail({
    to,
    subject: plural.charAt(0).toUpperCase() + plural.slice(1) + " to sign at " + clubName,
    html: baseLayout(
      '<h2 style="color:#1c1917;margin:0 0 8px">Hi ' + escapeHtml(firstName) + ',</h2>' +
      '<p style="color:#57534e;line-height:1.6;margin:0 0 12px">' +
      escapeHtml(clubName) + " has " + plural + " waiting for your signature." +
      "</p>" +
      '<ul style="margin:0 0 16px;padding-left:20px">' + list + "</ul>" +
      '<p style="margin:0 0 20px">' +
      '<a href="' + signInUrl + '" style="background:#1F1F23;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none;display:inline-block">Review and sign</a>' +
      "</p>" +
      '<p style="color:#a8a29e;font-size:12px;line-height:1.6;margin:0">' +
      "You can read each one in full before signing. If you think you have received this by mistake, reply and ask." +
      "</p>",
    ),
    fromName,
    replyTo,
  });
}

export async function sendStaffInviteEmail({
  to,
  firstName,
  clubName,
  inviterName,
  loginUrl,
  tempPassword,
  setupUrl,
}: {
  to: string;
  firstName: string;
  clubName: string;
  inviterName: string;
  loginUrl: string;
  tempPassword?: string;
  // When provided, the email becomes a "Set up your account" invite that
  // points the recipient at the password-setup page instead of handing
  // out a temporary password. tempPassword is ignored if setupUrl is set.
  setupUrl?: string;
}) {
  const ctaUrl = setupUrl || loginUrl;
  const ctaLabel = setupUrl ? "Set up your account" : "Sign in";
  await sendEmail({
    to,
    subject: setupUrl
      ? `Finish setting up your staff account at ${clubName}`
      : `You've been added as staff at ${clubName}`,
    html: baseLayout(`
      <h2 style="color:#1c1917;margin:0 0 8px">Welcome to the team, ${firstName}!</h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 12px">
        ${inviterName} added you as staff at <strong>${clubName}</strong> on AthletixOS.
        ${setupUrl
          ? "Click below to create your password and finish activating your account. The link expires in 14 days."
          : "You can now sign in to manage members, classes, and more."}
      </p>
      ${!setupUrl && tempPassword ? `
        <div style="background:#F5F3EE;border-radius:8px;padding:14px;margin:0 0 16px">
          <p style="color:#57534e;margin:0 0 4px;font-size:13px">Your temporary password:</p>
          <p style="font-family:monospace;font-size:15px;color:#1c1917;margin:0">${tempPassword}</p>
          <p style="color:#a8a29e;font-size:12px;margin:8px 0 0">Change it after your first login from Settings.</p>
        </div>
      ` : ""}
      <a href="${ctaUrl}" style="display:inline-block;background:#534AB7;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        ${ctaLabel}
      </a>
    `),
  });
}

export async function sendBookingConfirmationEmail({
  to,
  firstName,
  clubName,
  eventName,
  startsAt,
  endsAt,
  location,
  coveredByMembership,
  amountPaid,
  refundPolicy,
  portalUrl,
  clock,
  // 2026-12-15 — when the same guardian has other kids in the same event, the
  // email names them. Includes the just-registered athlete.
  allAthleteNames,
}: {
  to: string;
  firstName: string;
  clubName: string;
  eventName: string;
  startsAt: Date;
  endsAt?: Date | null;
  location?: string | null;
  coveredByMembership?: boolean;
  amountPaid?: string;
  /** An event's refund policy in plain lines (lib/eventRefundPolicy). */
  refundPolicy?: string[] | null;
  portalUrl: string;
  /** Which kind of time `startsAt` is. Required: see lib/emailTime.ts. */
  clock: EmailClock;
  /** When present, the email names every athlete in this family who is
   *  currently registered in this event (siblings included). */
  allAthleteNames?: string[];
}) {
  const fmtDate = emailDate(startsAt, clock);
  const fmtTime = emailTimeRange(startsAt, endsAt, clock);
  const endTime = "";
  const athletes = (allAthleteNames ?? []).filter((n) => n && n.trim().length > 0);

  await sendEmail({
    to,
    subject: `Booking confirmed: ${eventName}`,
    html: baseLayout(`
      <h2 style="color:#1c1917;margin:0 0 8px">${athletes.length > 1 ? "You're all confirmed!" : `You're confirmed, ${firstName}!`}</h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 16px">
        ${athletes.length > 1
          ? `Spots at <strong>${eventName}</strong> with ${clubName} are locked in for <strong>${athletes.join("</strong> and <strong>")}</strong>.`
          : `Your spot at <strong>${eventName}</strong> with ${clubName} is locked in.`}
      </p>
      <div style="background:#F5F3EE;border-radius:8px;padding:16px;margin:0 0 16px">
        <p style="color:#1c1917;margin:0 0 4px;font-weight:600">${eventName}</p>
        <p style="color:#57534e;margin:0;font-size:14px">${fmtDate}</p>
        <p style="color:#57534e;margin:0;font-size:14px">${fmtTime}${endTime}</p>
        ${location ? `<p style="color:#a8a29e;margin:6px 0 0;font-size:13px">${location}</p>` : ""}
        ${coveredByMembership
          ? `<p style="color:#65A30D;margin:8px 0 0;font-size:13px;font-weight:500">Covered by your membership</p>`
          : amountPaid
            ? `<p style="color:#57534e;margin:8px 0 0;font-size:13px">Paid: <strong>${amountPaid}</strong></p>`
            : ""}
      </div>
      ${refundPolicy?.length ? `<p style="color:#57534e;line-height:1.6;margin:0 0 16px;font-size:13px"><strong style="color:#1c1917">Refunds</strong><br/>${refundPolicy.map(escapeReceipt).join("<br/>")}</p>` : ""}
      <a href="${portalUrl}" style="display:inline-block;background:#534AB7;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        View in your portal
      </a>
    `),
  });
}

export async function sendMembershipActivatedEmail({
  to,
  firstName,
  clubName,
  membershipName,
  amountPaid,
  endDate,
  nextBillingDate,
  portalUrl,
}: {
  to: string;
  firstName: string;
  clubName: string;
  membershipName: string;
  amountPaid?: string;
  endDate?: Date | null;
  // The agreed first/next billing date. Surfaced so a member who requested a
  // specific billing day can confirm the club honored it.
  nextBillingDate?: Date | null;
  portalUrl: string;
}) {
  await sendEmail({
    to,
    subject: `Welcome to ${membershipName} at ${clubName}`,
    html: baseLayout(`
      <h2 style="color:#1c1917;margin:0 0 8px">You're in, ${firstName}!</h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 16px">
        Your <strong>${membershipName}</strong> membership at ${clubName} is now active.
      </p>
      <div style="background:#F5F3EE;border-radius:8px;padding:16px;margin:0 0 16px">
        <p style="color:#1c1917;margin:0 0 4px;font-weight:600">${membershipName}</p>
        ${amountPaid ? `<p style="color:#57534e;margin:0;font-size:14px">Paid: <strong>${amountPaid}</strong></p>` : ""}
        ${nextBillingDate ? `<p style="color:#57534e;margin:4px 0 0;font-size:14px">First billing date: <strong>${nextBillingDate.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</strong></p>` : ""}
        ${endDate ? `<p style="color:#57534e;margin:4px 0 0;font-size:14px">Ends ${endDate.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</p>` : ""}
      </div>
      <a href="${portalUrl}" style="display:inline-block;background:#534AB7;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        Go to your portal
      </a>
      <p style="color:#a8a29e;font-size:13px;margin:20px 0 0">
        You can manage your membership and payment method any time from the portal.
      </p>
    `),
  });
}

// Receipt for a confirmed Stripe payment (subscription first charge or
// renewal). Sent from the invoice.paid webhook — the ONLY trigger is a
// Stripe-confirmed charge; never send this for offline/external records.
export async function sendPaymentReceiptEmail({
  to,
  firstName,
  clubName,
  description,
  amountPaid,
  paidAt,
  portalUrl,
  discountLine,
}: {
  to: string;
  firstName: string;
  clubName: string;
  description: string;
  amountPaid: string;
  paidAt: Date;
  portalUrl: string;
  /** B3 slice 3 — "Sibling membership discount (2nd athlete) — $15.00 off". */
  discountLine?: string | null;
}) {
  const dateStr = paidAt.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  await sendEmail({
    to,
    subject: `Receipt: ${amountPaid} payment to ${clubName}`,
    html: baseLayout(`
      <h2 style="color:#1c1917;margin:0 0 8px">Payment received</h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 16px">
        Hi ${firstName}, this is your receipt for a payment to ${clubName}.
      </p>
      <div style="background:#F5F3EE;border-radius:8px;padding:16px;margin:0 0 16px">
        <p style="color:#1c1917;margin:0 0 4px;font-weight:600">${description}</p>
        ${discountLine ? `<p style="color:#3F6212;margin:0 0 4px;font-size:14px">Includes ${escapeReceipt(discountLine)}</p>` : ""}
        <p style="color:#57534e;margin:0;font-size:14px">Amount charged: <strong>${amountPaid}</strong></p>
        <p style="color:#57534e;margin:4px 0 0;font-size:14px">Date: <strong>${dateStr}</strong></p>
      </div>
      <a href="${portalUrl}" style="display:inline-block;background:#534AB7;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        View billing in your portal
      </a>
      <p style="color:#a8a29e;font-size:13px;margin:20px 0 0">
        Questions about this charge? Reply to this email or contact ${clubName}.
      </p>
    `),
  });
}

export async function sendCancellationDecisionEmail({
  to,
  firstName,
  clubName,
  membershipName,
  decision,
  effectiveText,
  refunded,
  portalUrl,
}: {
  to: string;
  firstName: string;
  clubName: string;
  membershipName: string;
  decision: "APPROVED" | "DECLINED";
  effectiveText?: string | null;
  refunded?: boolean;
  portalUrl: string;
}) {
  const approved = decision === "APPROVED";
  await sendEmail({
    to,
    subject: approved
      ? `Your ${membershipName} membership has been canceled`
      : `Update on your cancellation request`,
    html: baseLayout(`
      <h2 style="color:#1c1917;margin:0 0 8px">${approved ? `Cancellation confirmed, ${firstName}` : `About your request, ${firstName}`}</h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 16px">
        ${
          approved
            ? `Your <strong>${membershipName}</strong> membership at ${clubName} has been canceled.${effectiveText ? ` ${effectiveText}` : ""}${refunded ? " A refund has been issued to your card." : ""}`
            : `Your club reviewed your request to cancel <strong>${membershipName}</strong> and kept it active for now. Reach out to ${clubName} if you have any questions.`
        }
      </p>
      <a href="${portalUrl}" style="display:inline-block;background:#534AB7;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        Go to your portal
      </a>
    `),
  });
}

export async function sendPaymentFailedEmail({
  to,
  firstName,
  clubName,
  amount,
  loginUrl,
}: {
  to: string;
  firstName: string;
  clubName: string;
  amount: string;
  loginUrl: string;
}) {
  await sendEmail({
    to,
    subject: `Payment issue with your ${clubName} membership`,
    html: baseLayout(`
      <h2 style="color:#A32D2D;margin:0 0 8px">Payment failed</h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 4px">Hi ${firstName},</p>
      <p style="color:#57534e;line-height:1.6;margin:0 0 20px">
        We weren't able to process your payment of <strong>${amount}</strong> for your membership at
        <strong>${clubName}</strong>. Please update your payment method to keep your membership active.
      </p>
      <a href="${loginUrl}" style="display:inline-block;background:#A32D2D;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        Update payment method
      </a>
      <p style="color:#a8a29e;font-size:13px;margin:20px 0 0">
        If you need help, reply to this email or contact ${clubName} directly.
      </p>
    `),
  });
}

// Branded migration activation email — a "membership card reveal". Used by the
// Member Migration wizard for the first invite AND reminders. Never asks for
// card details in the email; the CTA links to the secure activation page only.
export async function sendMemberMigrationActivationEmail({
  to,
  athleteName,
  clubName,
  clubLogoUrl,
  membershipName,
  nextBillingDate,
  activationUrl,
  isReminder = false,
  fromName,
  replyTo,
}: {
  to: string;
  athleteName: string;
  clubName: string;
  clubLogoUrl?: string | null;
  membershipName?: string | null;
  nextBillingDate?: string | null;
  activationUrl: string;
  isReminder?: boolean;
  fromName?: string | null;
  replyTo?: string | null;
}) {
  const subject = isReminder
    ? `Reminder: activate your ${clubName} membership`
    : `Your ${clubName} membership is ready to continue`;

  const logoBlock = clubLogoUrl
    ? `<img src="${clubLogoUrl}" alt="${clubName}" style="width:56px;height:56px;border-radius:14px;object-fit:cover;display:block;margin:0 auto 14px" />`
    : `<div style="width:56px;height:56px;border-radius:14px;background:rgba(255,255,255,0.18);color:#fff;font-weight:700;font-size:22px;display:flex;align-items:center;justify-content:center;margin:0 auto 14px">${clubName.charAt(0).toUpperCase()}</div>`;

  const html = `
  <div style="font-family:Inter,Segoe UI,sans-serif;max-width:560px;margin:0 auto;background:#F5F3EE;padding:24px">
    <div style="background:#fff;border-radius:16px;overflow:hidden;border:1px solid #E7E5E4">
      <!-- Envelope / reveal header -->
      <div style="background:linear-gradient(135deg,#534AB7 0%,#3F3796 100%);padding:32px 28px;text-align:center">
        ${logoBlock}
        <p style="color:rgba(255,255,255,0.85);font-size:13px;margin:0 0 4px;letter-spacing:0.04em;text-transform:uppercase">${clubName}</p>
        <h1 style="color:#fff;font-size:22px;margin:0;font-weight:700">Your membership is ready to continue</h1>
      </div>

      <div style="padding:28px">
        <p style="color:#57534e;line-height:1.65;margin:0 0 18px">
          Hi ${athleteName}, <strong>${clubName}</strong> has moved to AthletixOS. We've prepared
          your account using the email from your previous club software. Activate your account and
          securely add your billing method to continue your membership without interruption.
        </p>

        <!-- Digital membership card -->
        <div style="background:#1C1917;border-radius:14px;padding:20px 22px;margin:0 0 22px">
          <p style="color:#a8a29e;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;margin:0 0 10px">Membership</p>
          <p style="color:#fff;font-size:18px;font-weight:700;margin:0 0 14px">${membershipName || "Your membership"}</p>
          <div style="display:flex;justify-content:space-between">
            <div>
              <p style="color:#a8a29e;font-size:11px;margin:0 0 2px">MEMBER</p>
              <p style="color:#fff;font-size:14px;margin:0">${athleteName}</p>
            </div>
            <div style="text-align:right">
              <p style="color:#a8a29e;font-size:11px;margin:0 0 2px">NEXT BILLING</p>
              <p style="color:#fff;font-size:14px;margin:0">${nextBillingDate || "After activation"}</p>
            </div>
          </div>
        </div>

        <div style="text-align:center;margin:0 0 20px">
          <a href="${activationUrl}" style="display:inline-block;background:#534AB7;color:#fff;padding:14px 32px;border-radius:10px;text-decoration:none;font-weight:700;font-size:15px">
            Activate My Membership
          </a>
        </div>

        <div style="background:#F5F3EE;border-radius:10px;padding:14px 16px;margin:0 0 8px">
          <p style="color:#78716C;font-size:12.5px;line-height:1.6;margin:0">
            You won't be charged until you add a payment method and accept autopay, and billing
            continues on your existing date${nextBillingDate ? ` (${nextBillingDate})` : ""} — not today.
            We never ask for card details by email; the button above opens your secure AthletixOS page.
          </p>
        </div>
      </div>

      <div style="padding:14px 28px;border-top:1px solid #E7E5E4;background:#fff;text-align:center">
        <p style="color:#a8a29e;font-size:11px;margin:0">Powered by <strong style="color:#78716C">AthletixOS</strong> · <a href="https://athletix-os.com" style="color:#78716C;text-decoration:none">athletix-os.com</a></p>
      </div>
    </div>
  </div>`;

  await sendEmail({ to, subject, html, fromName, replyTo });
}

// ── Club-branded email layout ────────────────────────────────────────────────
//
// Privates emails (coach pre-notification + outside-partner invite) carry the
// CLUB'S brand, not AthletixOS's — these are messages "from the club" to a
// coach or member, not platform housekeeping. We swap in the club logo, the
// club's primaryColor on the CTA + header accent, and use the club name as
// the visual identity. Falls back gracefully to a single-letter avatar +
// the AthletixOS purple if logo / color are missing.

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function clubBrandedLayout({
  clubName,
  clubLogoUrl,
  clubPrimaryColor,
  content,
}: {
  clubName: string;
  clubLogoUrl?: string | null;
  clubPrimaryColor?: string | null;
  content: string;
}): string {
  const brand = clubPrimaryColor && /^#[0-9a-fA-F]{6}$/.test(clubPrimaryColor)
    ? clubPrimaryColor
    : "#534AB7";
  const safeName = escapeHtml(clubName);
  const initial = (clubName.trim()[0] || "C").toUpperCase();
  const logoBlock = clubLogoUrl
    ? `<img src="${escapeHtml(clubLogoUrl)}" alt="${safeName}" style="width:56px;height:56px;border-radius:14px;object-fit:cover;display:block;margin:0 auto 12px" />`
    : `<div style="width:56px;height:56px;border-radius:14px;background:rgba(255,255,255,0.18);color:#fff;font-weight:700;font-size:22px;display:flex;align-items:center;justify-content:center;margin:0 auto 12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">${initial}</div>`;
  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;max-width:560px;margin:0 auto;background:#F5F3EE;padding:24px">
      <div style="background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #E7E5E4">
        <div style="background:${brand};padding:24px 24px 20px;text-align:center">
          ${logoBlock}
          <p style="color:rgba(255,255,255,0.92);font-size:14px;margin:0;font-weight:600;letter-spacing:0.01em">${safeName}</p>
        </div>
        <div style="padding:24px">${content}</div>
        <div style="padding:12px 24px;border-top:1px solid #E7E5E4;background:#fafaf9;text-align:center">
          <p style="color:#a8a29e;font-size:11px;margin:0">
            Sent on behalf of <strong style="color:#78716C">${safeName}</strong> · powered by AthletixOS
          </p>
        </div>
      </div>
    </div>`;
}

// Coach pre-notification: fires when a member submits a private lesson
// request that assigns this coach. Pairs with the in-app DM so coaches
// notice the request even if they don't open the portal regularly.
// Best-effort: caller wraps in try/catch so a transport failure never
// breaks the booking-create flow.
export async function sendPrivateLessonRequestedEmail({
  to,
  coachFirstName,
  clubName,
  clubLogoUrl,
  clubPrimaryColor,
  memberFirstName,
  memberLastName,
  lessonTitle,
  requestedSlots,
  notes,
  dashboardUrl,
  fromName,
  replyTo,
  unassigned = false,
}: {
  to: string;
  coachFirstName: string;
  clubName: string;
  clubLogoUrl?: string | null;
  clubPrimaryColor?: string | null;
  memberFirstName: string;
  memberLastName: string;
  lessonTitle: string;
  // [{ date: "YYYY-MM-DD", startTime: "HH:mm", endTime: "HH:mm" }, ...]
  requestedSlots: { date: string; startTime: string; endTime: string }[];
  notes?: string | null;
  dashboardUrl: string;
  fromName?: string | null;
  replyTo?: string | null;
  // When true, this request has no coach assigned yet (fan-out to every eligible
  // coach + owner). Adjusts the subject/heading to say it needs a coach claimed.
  unassigned?: boolean;
}) {
  // Render requested slots in the same "Thu, Jun 15 · 2:30 PM – 3:30 PM"
  // shape the athlete sees in the portal — coaches and athletes refer to
  // the same times in messages.
  const fmtSlot = (s: { date: string; startTime: string; endTime: string }) => {
    const d = new Date(`${s.date}T${s.startTime || "00:00"}`);
    if (Number.isNaN(d.getTime())) return `${s.date} ${s.startTime} – ${s.endTime}`;
    const dateLabel = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    const startLabel = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    const endDate = new Date(`${s.date}T${s.endTime || "00:00"}`);
    const endLabel = Number.isNaN(endDate.getTime())
      ? s.endTime
      : endDate.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    return `${dateLabel} · ${startLabel} – ${endLabel}`;
  };

  const slotItems = requestedSlots
    .map((s) => `<li style="color:#44403c;font-size:14px;margin:0 0 6px;line-height:1.5">${escapeHtml(fmtSlot(s))}</li>`)
    .join("");
  const brand = clubPrimaryColor && /^#[0-9a-fA-F]{6}$/.test(clubPrimaryColor)
    ? clubPrimaryColor
    : "#534AB7";

  const athlete = `${memberFirstName} ${memberLastName}`.trim();
  const safeAthlete = escapeHtml(athlete);
  const safeLessonTitle = escapeHtml(lessonTitle);
  const safeCoach = escapeHtml(coachFirstName);
  const safeNotes = notes ? escapeHtml(notes.trim()) : null;

  await sendEmail({
    to,
    subject: unassigned
      ? `Unassigned private request from ${athlete} — ${lessonTitle}`
      : `New private request from ${athlete} — ${lessonTitle}`,
    fromName,
    replyTo,
    html: clubBrandedLayout({
      clubName,
      clubLogoUrl,
      clubPrimaryColor,
      content: `
        <h2 style="color:#1c1917;margin:0 0 6px;font-size:20px;font-weight:700">
          ${unassigned ? "Private request — needs a coach" : "New private request"}
        </h2>
        <p style="color:#57534e;line-height:1.6;margin:0 0 18px;font-size:14px">
          ${
            unassigned
              ? `Hi ${safeCoach}, <strong>${safeAthlete}</strong> requested a private lesson but hasn’t been assigned a coach yet. If you’re available, open the dashboard to claim it.`
              : `Hi ${safeCoach}, <strong>${safeAthlete}</strong> just requested a private lesson with you.`
          }
        </p>
        <div style="background:#F5F3EE;border-radius:10px;padding:16px;margin:0 0 20px">
          <p style="color:#1c1917;margin:0 0 8px;font-weight:600;font-size:15px">
            ${safeLessonTitle}
          </p>
          <p style="color:#a8a29e;margin:0 0 6px;font-size:11px;text-transform:uppercase;letter-spacing:0.06em;font-weight:600">
            Requested times
          </p>
          <ul style="margin:0;padding:0 0 0 18px">${slotItems}</ul>
          ${safeNotes ? `<p style="color:#57534e;margin:14px 0 0;font-size:13px;line-height:1.5"><strong style="color:#1c1917">Note from athlete:</strong> ${safeNotes}</p>` : ""}
        </div>
        <a href="${dashboardUrl}" style="display:inline-block;background:${brand};color:#ffffff;padding:13px 28px;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;letter-spacing:0.01em">
          Review request
        </a>
        <p style="color:#a8a29e;font-size:12px;margin:18px 0 0;line-height:1.5">
          You can approve, propose another time, or decline from your dashboard.
        </p>
      `,
    }),
  });
}

// OUTSIDE partner invite — fires when a coach accepts a multi-athlete
// private lesson and the booker provided their outside partner's email
// at request time. The link points to the public partner-token page
// where the partner fills in their info to confirm participation.
// Best-effort: caller wraps in try/catch; if no email was collected
// at booking time, no email is sent (the booker shares the link
// manually as before).
export async function sendPartnerInviteEmail({
  to,
  partnerName,
  bookerName,
  clubName,
  clubLogoUrl,
  clubPrimaryColor,
  lessonTitle,
  confirmedStartAt,
  inviteUrl,
  fromName,
  replyTo,
  timeZone,
}: {
  to: string;
  partnerName: string | null; // may be unknown if booker only typed an email
  bookerName: string;
  clubName: string;
  clubLogoUrl?: string | null;
  clubPrimaryColor?: string | null;
  lessonTitle: string;
  confirmedStartAt: Date | null;
  inviteUrl: string;
  fromName?: string | null;
  replyTo?: string | null;
  /** The club's timezone: a lesson time is a real moment (lib/emailTime.ts). */
  timeZone: string | null | undefined;
}) {
  const whenLabel = confirmedStartAt ? emailDateTime(confirmedStartAt, { kind: "moment", timeZone }) : null;
  const safePartnerName = partnerName ? escapeHtml(partnerName.trim()) : null;
  const greeting = safePartnerName ? `Hi ${safePartnerName}` : "Hi there";
  const safeBooker = escapeHtml(bookerName);
  const safeLessonTitle = escapeHtml(lessonTitle);
  const brand = clubPrimaryColor && /^#[0-9a-fA-F]{6}$/.test(clubPrimaryColor)
    ? clubPrimaryColor
    : "#534AB7";

  await sendEmail({
    to,
    subject: `${bookerName} invited you to train at ${clubName}`,
    fromName,
    replyTo,
    html: clubBrandedLayout({
      clubName,
      clubLogoUrl,
      clubPrimaryColor,
      content: `
        <h2 style="color:#1c1917;margin:0 0 6px;font-size:20px;font-weight:700">
          You're invited to a private lesson
        </h2>
        <p style="color:#57534e;line-height:1.6;margin:0 0 18px;font-size:14px">
          ${greeting} — <strong>${safeBooker}</strong> has invited you to join them
          for a private lesson at <strong>${escapeHtml(clubName)}</strong>.
        </p>
        <div style="background:#F5F3EE;border-radius:10px;padding:16px;margin:0 0 20px">
          <p style="color:#1c1917;margin:0 0 6px;font-weight:600;font-size:15px">
            ${safeLessonTitle}
          </p>
          ${
            whenLabel
              ? `<p style="color:#57534e;margin:0;font-size:14px;line-height:1.5">${escapeHtml(whenLabel)}</p>`
              : `<p style="color:#a8a29e;margin:0;font-size:13px;line-height:1.5">Your time will be confirmed once you accept the invite.</p>`
          }
        </div>
        <a href="${inviteUrl}" style="display:inline-block;background:${brand};color:#ffffff;padding:13px 28px;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;letter-spacing:0.01em">
          Confirm &amp; add your info
        </a>
        <p style="color:#a8a29e;font-size:12px;margin:18px 0 0;line-height:1.5">
          We'll ask for a few quick details (name, phone, waiver acknowledgement)
          so the club has what they need on the day.
        </p>
      `,
    }),
  });
}

// #7: invite a non-member to create a FREE portal account via a registration
// link. Club-branded — it's a message "from the club." The link opens the
// secure activation page in JOIN mode (no membership, no payment).
export async function sendClubJoinInviteEmail({
  to,
  firstName,
  clubName,
  clubLogoUrl,
  clubPrimaryColor,
  registrationUrl,
  fromName,
  replyTo,
  athleteName,
}: {
  to: string;
  firstName: string;
  clubName: string;
  clubLogoUrl?: string | null;
  clubPrimaryColor?: string | null;
  registrationUrl: string;
  fromName?: string | null;
  replyTo?: string | null;
  /**
   * Set when the recipient is a GUARDIAN of an athlete who is already a member
   * (B15). The wording changes from "join the club" — which reads as a sales
   * pitch to a family already paying — to "set up your parent account".
   */
  athleteName?: string | null;
}) {
  const brand =
    clubPrimaryColor && /^#[0-9a-fA-F]{6}$/.test(clubPrimaryColor) ? clubPrimaryColor : "#534AB7";
  const safeName = escapeHtml(clubName);
  const safeFirst = escapeHtml(firstName || "there");
  if (athleteName) {
    const safeAthlete = escapeHtml(athleteName);
    await sendEmail({
      to,
      subject: `${clubName} — set up your parent account for ${athleteName}`,
      fromName,
      replyTo,
      html: clubBrandedLayout({
        clubName,
        clubLogoUrl,
        clubPrimaryColor,
        content: `
        <h2 style="color:#1c1917;margin:0 0 6px;font-size:20px;font-weight:700">
          Your parent account for ${safeAthlete}
        </h2>
        <p style="color:#57534e;line-height:1.6;margin:0 0 18px;font-size:14px">
          Hi ${safeFirst}, ${safeAthlete} is a member of ${safeName}. Set up your free parent
          account to see their schedule and membership, sign documents, and message the coaches.
          There is nothing to pay here — this only creates your login.
        </p>
        <a href="${registrationUrl}" style="display:inline-block;background:${brand};color:#ffffff;padding:13px 28px;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;letter-spacing:0.01em">
          Set up my parent account
        </a>
        <p style="color:#a8a29e;font-size:12px;margin:18px 0 0;line-height:1.5">
          We never ask for card details by email; the button above opens your secure
          ${safeName} page.
        </p>
      `,
      }),
    });
    return;
  }
  await sendEmail({
    to,
    subject: `Join ${clubName} — set up your free account`,
    fromName,
    replyTo,
    html: clubBrandedLayout({
      clubName,
      clubLogoUrl,
      clubPrimaryColor,
      content: `
        <h2 style="color:#1c1917;margin:0 0 6px;font-size:20px;font-weight:700">
          You're invited to join ${safeName}
        </h2>
        <p style="color:#57534e;line-height:1.6;margin:0 0 18px;font-size:14px">
          Hi ${safeFirst}, set up your free account to see ${safeName}'s memberships,
          classes, events, and more — and sign up for whatever's right for you. It's
          free to create your account; you only pay for what you choose.
        </p>
        <a href="${registrationUrl}" style="display:inline-block;background:${brand};color:#ffffff;padding:13px 28px;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;letter-spacing:0.01em">
          Set up my free account
        </a>
        <p style="color:#a8a29e;font-size:12px;margin:18px 0 0;line-height:1.5">
          We never ask for card details by email; the button above opens your secure
          ${safeName} page.
        </p>
      `,
    }),
  });
}

// Membership reactivation: the owner-approved offer a client reviews and
// confirms via a secure expiring link. AthletixOS supplies the consistent
// transactional wording, membership details, support info, and security
// language; the owner's personal note is a clearly-separated optional block.
// Charge timing is ALWAYS explicit — the CTA repeats the exact first-payment
// date (or says the charge is immediate).
export type ReactivationEmailParams = {
  to: string;
  athleteName: string;
  clubName: string;
  clubLogoUrl?: string | null;
  clubPrimaryColor?: string | null;
  membershipName: string;
  optionLabel?: string | null;
  priceLabel: string; // "$110.00" or "Free"
  // Staff-frozen discount, e.g. "SIBLING Discount Applied — $480.00 quarterly
  // (was $530.00)". Every charged-amount label below is already the
  // DISCOUNTED total; the Price row keeps the pre-discount price.
  discountLine?: string | null;
  // CASH/CHECK offers: the club collects the money offline — the CTA/summary
  // must never use charge language, and the club policy decides when the
  // membership starts. null for card/free offers.
  paymentCollection?: {
    method: "CASH" | "CHECK";
    policy: "ON_ACCEPTANCE" | "ON_PAYMENT";
    amountLabel: string; // "$480.00" — the discounted amount due
  } | null;
  // Processing-fee pass-through (club setting): the EXACT total the card is
  // charged and the fee portion, e.g. "$545.37" / "$15.37". Both null when the
  // club absorbs the fee (or the offer is free/offline) — the base price is
  // then the whole story.
  totalChargedLabel?: string | null;
  processingFeeLabel?: string | null;
  periodLabel: string; // "monthly", "quarterly", …
  startDateLabel?: string | null;
  firstChargeLabel: string | null; // "July 19, 2026"; null = no charge
  immediateCharge: boolean;
  commitmentLabel?: string | null;
  cardSummary?: string | null; // "Amex ···· 1005 (Adam Alexander)"
  payerName?: string | null;
  personalNote?: string | null;
  reactivationUrl: string;
  expiresLabel: string; // "July 24, 2026"
  supportEmail?: string | null;
  fromName?: string | null;
  replyTo?: string | null;
};

/** Render the reactivation email without sending — powers the owner preview. */
export function renderMembershipReactivationEmail({
  athleteName,
  clubName,
  clubLogoUrl,
  clubPrimaryColor,
  membershipName,
  optionLabel,
  priceLabel,
  discountLine,
  paymentCollection,
  totalChargedLabel,
  processingFeeLabel,
  periodLabel,
  startDateLabel,
  firstChargeLabel,
  immediateCharge,
  commitmentLabel,
  cardSummary,
  payerName,
  personalNote,
  reactivationUrl,
  expiresLabel,
  supportEmail,
}: ReactivationEmailParams): { subject: string; html: string } {
  const brand = clubPrimaryColor && /^#[0-9a-fA-F]{6}$/.test(clubPrimaryColor)
    ? clubPrimaryColor
    : "#534AB7";
  const safeAthlete = escapeHtml(athleteName);
  const safeClub = escapeHtml(clubName);
  const isFree = priceLabel === "Free";

  const row = (label: string, value: string) => `
    <tr>
      <td style="padding:6px 0;color:#78716c;font-size:13px;white-space:nowrap;vertical-align:top">${label}</td>
      <td style="padding:6px 0 6px 16px;color:#1c1917;font-size:13px;font-weight:600;text-align:right">${value}</td>
    </tr>`;

  const collectionMethodLabel = paymentCollection
    ? paymentCollection.method === "CHECK" ? "check" : "cash"
    : null;
  const detailRows = [
    row("Athlete", safeAthlete),
    row("Membership", escapeHtml(membershipName) + (optionLabel ? ` · ${escapeHtml(optionLabel)}` : "")),
    row("Price", isFree ? "Free" : `${escapeHtml(priceLabel)} ${escapeHtml(periodLabel)}`),
    // Staff-frozen discount — states the discounted amount actually paid.
    discountLine ? row("Discount", escapeHtml(discountLine)) : "",
    // When the club passes the processing fee, the card is charged base + fee —
    // state the exact total so the email always reconciles with Stripe.
    !isFree && totalChargedLabel && processingFeeLabel
      ? row("Total charged", `${escapeHtml(totalChargedLabel)} ${escapeHtml(periodLabel)} (includes ${escapeHtml(processingFeeLabel)} processing fee)`)
      : "",
    startDateLabel ? row("Membership start", escapeHtml(startDateLabel)) : "",
    firstChargeLabel
      ? row("First payment", immediateCharge ? `${escapeHtml(firstChargeLabel)} (charged on confirmation)` : escapeHtml(firstChargeLabel))
      : "",
    firstChargeLabel && !immediateCharge ? row("Then recurring", escapeHtml(periodLabel)) : "",
    commitmentLabel ? row("Commitment through", escapeHtml(commitmentLabel)) : "",
    // CASH/CHECK: the club collects offline — never imply a card charge, and
    // say (per the club's policy) exactly when the membership starts.
    paymentCollection
      ? row("Payment method", `${collectionMethodLabel === "check" ? "Check" : "Cash"} — collected by the club`)
      : cardSummary ? row("Payment method", escapeHtml(cardSummary)) : row("Payment method", "You'll add one securely"),
    paymentCollection
      ? row(
          "Membership starts",
          paymentCollection.policy === "ON_ACCEPTANCE"
            ? `When you confirm — ${escapeHtml(paymentCollection.amountLabel)} is still due to the club`
            : `Once the club records your ${collectionMethodLabel} payment`,
        )
      : "",
    payerName ? row("Billed to", escapeHtml(payerName)) : "",
  ].join("");

  const noteBlock = personalNote?.trim()
    ? `
      <div style="border-left:3px solid ${brand};background:#fafaf9;border-radius:0 10px 10px 0;padding:12px 16px;margin:0 0 18px">
        <p style="color:#78716c;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;margin:0 0 6px">A note from ${safeClub}</p>
        <p style="color:#44403c;font-size:14px;line-height:1.6;margin:0;white-space:pre-line">${escapeHtml(personalNote.trim())}</p>
      </div>`
    : "";

  // Charge-timing wording must state the EXACT total charged (fee-inclusive
  // when the club passes it, discount already applied) — never a base price
  // the card statement won't show. CASH/CHECK offers use collection wording:
  // confirming never pays anything online.
  const chargedAmountLabel = totalChargedLabel || priceLabel;
  const ctaLabel = paymentCollection && !isFree
    ? `Review & confirm — the club collects ${escapeHtml(paymentCollection.amountLabel)} by ${collectionMethodLabel}`
    : isFree || !firstChargeLabel
      ? "Review & confirm membership"
      : immediateCharge
        ? `Review & confirm — ${escapeHtml(chargedAmountLabel)} charged today`
        : `Review & confirm — first payment ${escapeHtml(firstChargeLabel)}`;

  const subject = `Action needed: confirm ${athleteName}'s ${clubName} membership`;
  const html = clubBrandedLayout({
    clubName,
    clubLogoUrl,
    clubPrimaryColor,
    content: `
        <h2 style="color:#1c1917;margin:0 0 6px;font-size:20px;font-weight:700">Confirm ${safeAthlete}'s membership</h2>
        <p style="color:#57534e;line-height:1.6;margin:0 0 18px;font-size:14px">
          ${safeClub} has your membership set up and ready — it just needs your review and confirmation.
          You already have an account, so this takes about a minute and ${
            paymentCollection && !isFree
              ? `nothing is paid online — the club collects your ${collectionMethodLabel} payment in person`
              : `nothing is charged until the date shown below${immediateCharge && !isFree ? ", except that confirming today starts your billing immediately" : ""}`
          }.
        </p>
        ${noteBlock}
        <div style="border:1px solid #e7e5e4;border-radius:12px;padding:14px 18px;margin:0 0 20px">
          <table style="width:100%;border-collapse:collapse">${detailRows}</table>
        </div>
        <div style="text-align:center;margin:0 0 18px">
          <a href="${escapeHtml(reactivationUrl)}"
             style="display:inline-block;background:${brand};color:#fff;font-weight:600;font-size:15px;padding:13px 28px;border-radius:10px;text-decoration:none">
            ${ctaLabel}
          </a>
        </div>
        <p style="color:#a8a29e;font-size:12px;line-height:1.6;margin:0">
          This secure link is personal to you and expires ${escapeHtml(expiresLabel)}. Nothing is charged
          until you review the details and confirm. If you weren't expecting this email or anything looks
          wrong, don't confirm — reply to this email${supportEmail ? ` or contact <a href="mailto:${escapeHtml(supportEmail)}" style="color:#78716C">${escapeHtml(supportEmail)}</a>` : ""} and the club will sort it out.
        </p>
      `,
  });
  return { subject, html };
}

export async function sendMembershipReactivationEmail(params: ReactivationEmailParams) {
  const { subject, html } = renderMembershipReactivationEmail(params);
  await sendEmail({
    to: params.to,
    subject,
    fromName: params.fromName,
    replyTo: params.replyTo,
    html,
  });
}

function escapeReceipt(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** "Lincoln High group rate — $15.00 off" from a stored snapshot; null when none. */
export function receiptDiscountLine(label: string | null | undefined, amount: unknown): string | null {
  const off = Number(amount ?? 0);
  const name = (label ?? "").trim();
  if (!name || !(off > 0)) return null;
  return `${name} — $${off.toFixed(2)} off`;
}

// ── Payday reminder digest (to the club owner) ──────────────────────────────
// One email per club per morning, sent by /api/cron/pay-reminders when a staff
// payday is due today (or went overdue without an email). Lines are already
// plain text; they are escaped here.
export async function sendPayReminderDigestEmail({
  to,
  clubName,
  lines,
  payrollUrl,
}: {
  to: string;
  clubName: string;
  lines: { heading: string; detail: string }[];
  payrollUrl: string;
}) {
  const count = lines.length;
  const subject =
    count === 1 ? `Payday today: ${lines[0].heading}` : `${count} staff paydays need you today`;
  const items = lines
    .map(
      (l) => `
      <li style="margin:0 0 12px;padding:0;list-style:none">
        <p style="color:#1C1917;font-size:15px;font-weight:600;margin:0">${escapeHtml(l.heading)}</p>
        <p style="color:#57534e;font-size:14px;margin:2px 0 0">${escapeHtml(l.detail)}</p>
      </li>`,
    )
    .join("");
  await sendEmail({
    to,
    subject,
    fromName: clubName,
    html: baseLayout(`
      <h2 style="color:#1C1917;margin:0 0 8px">Payday reminder</h2>
      <p style="color:#57534e;line-height:1.6;margin:0 0 16px">
        ${count === 1 ? "A staff member is" : `${count} staff members are`} due to be paid at <strong>${escapeHtml(clubName)}</strong>.
        Amounts are estimates from each pay plan — check them on the Payroll page before you pay.
      </p>
      <ul style="margin:0 0 20px;padding:0">${items}</ul>
      <a href="${escapeHtml(payrollUrl)}" style="display:inline-block;background:#1C1917;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        Open Payroll · Mark paid
      </a>
      <p style="color:#a8a29e;font-size:13px;margin:20px 0 0">
        You get one email per payday. Change a pay schedule from the staff member's profile → Pay.
      </p>
    `),
  });
}
