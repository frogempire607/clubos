// Version-safe Stripe webhook/object field access + exact fee/net capture.
//
// The club's Stripe webhook endpoints deliver events on API version
// 2026-02-25.clover. Since 2025-03 "basil", invoice payloads no longer carry
// top-level `subscription` / `payment_intent` — the subscription id and its
// metadata live at `invoice.parent.subscription_details.*`, and payments are
// listed under `invoice.payments`. Our pinned stripe-node SDK still *retrieves*
// objects on its own pinned (older) API version, so server-side retrieves may
// return the LEGACY shape. Every helper here therefore accepts BOTH shapes —
// never read those fields directly off an invoice anywhere else.
import { stripe } from "@/lib/stripe";
import type Stripe from "stripe";

export type StripeMoneyFacts = {
  paymentIntentId: string | null;
  chargeId: string | null;
  /** Exact Stripe processing fee in dollars, from the balance transaction. */
  feeAmount: number | null;
  /** Exact net in dollars, from the balance transaction. */
  netAmount: number | null;
  /** AthletixOS application fee in dollars (the fee_details line of type
   *  application_fee). Null when the charge carried no application fee. */
  platformFeeAmount: number | null;
};

const EMPTY_MONEY: StripeMoneyFacts = {
  paymentIntentId: null,
  chargeId: null,
  feeAmount: null,
  netAmount: null,
  platformFeeAmount: null,
};

/**
 * Split a connected account's balance transaction into Stripe's own fee and
 * the AthletixOS application fee.
 *
 * On a direct charge, `bt.fee` is the SUM of every fee taken from the club:
 * Stripe processing AND our application fee. Recording `bt.fee` as
 * `stripeFeeAmount` (what we did until 2026-12-03) overstated the Stripe fee by
 * exactly the platform fee and left `platformFee` null on every row, so no
 * report could show what a club paid AthletixOS. `fee_details` itemizes it:
 * lines of type "application_fee" are ours, everything else is Stripe's.
 *
 * Net is unaffected (bt.net is already after both).
 */
export function splitBalanceFees(
  bt: Pick<Stripe.BalanceTransaction, "fee" | "net"> & {
    fee_details?: Array<{ amount: number; type: string }> | null;
  } | null | undefined,
): { stripeFee: number | null; platformFee: number | null; net: number | null } {
  if (!bt) return { stripeFee: null, platformFee: null, net: null };
  const details = Array.isArray(bt.fee_details) ? bt.fee_details : null;
  if (!details || details.length === 0) {
    return { stripeFee: bt.fee / 100, platformFee: null, net: bt.net / 100 };
  }
  let appCents = 0;
  for (const d of details) if (d.type === "application_fee") appCents += d.amount;
  return {
    stripeFee: (bt.fee - appCents) / 100,
    platformFee: appCents > 0 ? appCents / 100 : null,
    net: bt.net / 100,
  };
}

/** Transaction fields for a balance transaction: exact Stripe fee, platform fee, net. */
export function balanceFeeTxFields(
  bt: Parameters<typeof splitBalanceFees>[0],
): { stripeFeeAmount?: number; platformFee?: number; netAmount?: number } {
  if (!bt) return {};
  const s = splitBalanceFees(bt);
  return {
    ...(s.stripeFee != null ? { stripeFeeAmount: s.stripeFee } : {}),
    ...(s.platformFee != null ? { platformFee: s.platformFee } : {}),
    ...(s.net != null ? { netAmount: s.net } : {}),
  };
}

function idOf(value: unknown): string | null {
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
    return (value as { id: string }).id;
  }
  return null;
}

/** Subscription id from an invoice — legacy `invoice.subscription` OR clover `invoice.parent.subscription_details.subscription`. */
export function invoiceSubscriptionId(invoice: unknown): string | null {
  const inv = invoice as Record<string, any>;
  return idOf(inv?.subscription) ?? idOf(inv?.parent?.subscription_details?.subscription);
}

/** Subscription metadata embedded in a clover invoice payload (memberId / migrationMemberId / clubId / memberSubscriptionId). */
export function invoiceSubscriptionMetadata(invoice: unknown): Record<string, string> {
  const inv = invoice as Record<string, any>;
  const meta = inv?.parent?.subscription_details?.metadata;
  return meta && typeof meta === "object" ? meta : {};
}

/** Payment intent id from an invoice — legacy `invoice.payment_intent` OR clover `invoice.payments.data[].payment.payment_intent`. */
export function invoicePaymentIntentId(invoice: unknown): string | null {
  const inv = invoice as Record<string, any>;
  const legacy = idOf(inv?.payment_intent);
  if (legacy) return legacy;
  const payments = inv?.payments?.data;
  if (Array.isArray(payments)) {
    for (const p of payments) {
      const pi = idOf(p?.payment?.payment_intent);
      if (pi) return pi;
    }
  }
  return null;
}

/**
 * Exact charge id + Stripe fee/net for a payment intent, from the expanded
 * balance transaction. Read-only; NEVER throws (fee capture must never block
 * recording the payment itself — a row without fee data gets backfilled by
 * reconciliation later).
 */
export async function moneyFactsForPaymentIntent(
  paymentIntentId: string | null | undefined,
  stripeAccount?: string | null,
): Promise<StripeMoneyFacts> {
  if (!paymentIntentId) return EMPTY_MONEY;
  try {
    const pi = await stripe.paymentIntents.retrieve(
      paymentIntentId,
      { expand: ["latest_charge.balance_transaction"] },
      stripeAccount ? { stripeAccount } : undefined,
    );
    const rawCharge = (pi as unknown as { latest_charge?: unknown }).latest_charge;
    const charge =
      rawCharge && typeof rawCharge === "object" ? (rawCharge as Stripe.Charge) : null;
    const rawBt = charge?.balance_transaction;
    const bt = rawBt && typeof rawBt === "object" ? (rawBt as Stripe.BalanceTransaction) : null;
    const split = splitBalanceFees(bt);
    return {
      paymentIntentId,
      chargeId: charge?.id ?? idOf(rawCharge),
      feeAmount: split.stripeFee,
      netAmount: split.net,
      platformFeeAmount: split.platformFee,
    };
  } catch (err) {
    console.error("stripeTruth: moneyFactsForPaymentIntent failed", paymentIntentId, err);
    return { ...EMPTY_MONEY, paymentIntentId };
  }
}

/**
 * Money facts for an invoice. Tries the payload first (both shapes); if the
 * payload has no payment intent (clover webhook payloads usually don't embed
 * payments), retrieves the invoice with payments expanded. NEVER throws.
 */
export async function moneyFactsForInvoice(
  invoice: unknown,
  stripeAccount?: string | null,
): Promise<StripeMoneyFacts> {
  let piId = invoicePaymentIntentId(invoice);
  const invId = idOf((invoice as Record<string, unknown>)?.id ?? null) ?? (invoice as { id?: string })?.id ?? null;
  if (!piId && invId) {
    try {
      const fresh = await stripe.invoices.retrieve(
        invId,
        { expand: ["payments"] } as never,
        stripeAccount ? { stripeAccount } : undefined,
      );
      piId = invoicePaymentIntentId(fresh);
    } catch (err) {
      console.error("stripeTruth: invoice retrieve for payments failed", invId, err);
    }
  }
  return moneyFactsForPaymentIntent(piId, stripeAccount);
}

/**
 * Spreadable Transaction fields for a Stripe-CONFIRMED payment. Only rows
 * created through this helper may carry paymentSource STRIPE +
 * reconciliationStatus VERIFIED.
 */
/**
 * The fee movement on a REFUND, in dollars, positive when the club got fee
 * money back. Null when Stripe reports none, which is the common case.
 *
 * Phase 12 built the posting path for this (planRefund puts the movement
 * against 6400 Payment Processing Fees) and documented that nothing filled the
 * figure. This fills it.
 *
 * ── SIGN ────────────────────────────────────────────────────────────────────
 * A balance transaction's `fee` is what Stripe took, i.e. an expense. On a
 * refund balance transaction a NEGATIVE `fee` means fee money came back. So
 * the club's gain is `-fee`, and that is what this returns: positive = the
 * club is better off, which is what `Transaction.refundFeeAmount` means.
 *
 * Sums every refund on the charge, because a partially refunded charge can be
 * refunded again and each refund carries its own balance transaction.
 *
 * NEVER THROWS. A refund must still be recorded if this lookup fails; the
 * figure is an improvement to the entry, not a precondition for it.
 */
export async function refundFeeFactsForCharge(
  chargeId: string | null | undefined,
  stripeAccount?: string | null,
): Promise<{ refundFeeAmount: number | null; refundCount: number }> {
  if (!chargeId) return { refundFeeAmount: null, refundCount: 0 };
  try {
    const refunds = await stripe.refunds.list(
      { charge: chargeId, limit: 100, expand: ["data.balance_transaction"] },
      stripeAccount ? { stripeAccount } : undefined,
    );
    let feeCents = 0;
    let seen = 0;
    for (const r of refunds.data) {
      const raw = (r as unknown as { balance_transaction?: unknown }).balance_transaction;
      const bt = raw && typeof raw === "object" ? (raw as Stripe.BalanceTransaction) : null;
      if (!bt) continue;
      seen += 1;
      feeCents += -bt.fee;
    }
    // Zero is reported as null: "Stripe returned no fee" and "the fee movement
    // was exactly nothing" are the same thing here, and a zero would make the
    // ledger write a pointless zero-value line.
    return { refundFeeAmount: feeCents === 0 ? null : feeCents / 100, refundCount: seen };
  } catch (err) {
    console.error("stripeTruth: refundFeeFactsForCharge failed", chargeId, err);
    return { refundFeeAmount: null, refundCount: 0 };
  }
}

export function verifiedStripeTxFields(money: StripeMoneyFacts | null) {
  return {
    paymentSource: "STRIPE" as const,
    reconciliationStatus: "VERIFIED" as const,
    ...(money?.chargeId ? { stripeChargeId: money.chargeId } : {}),
    ...(money?.feeAmount != null ? { stripeFeeAmount: money.feeAmount } : {}),
    ...(money?.netAmount != null ? { netAmount: money.netAmount } : {}),
    ...(money?.platformFeeAmount != null ? { platformFee: money.platformFeeAmount } : {}),
  };
}

/**
 * When the period this invoice paid for RUNS OUT — i.e. the member's next
 * billing date.
 *
 * ── Why this is here and not computed locally ───────────────────────────────
 *
 * `MemberSubscription.currentPeriodEnd` was written in exactly two places: at
 * creation by the OFFLINE paths, and by `reconcileClubBilling`, which only runs
 * when an owner clicks Reconcile. `invoice.paid` — the one event that knows a
 * period just advanced — wrote none of it.
 *
 * So for a card-billed member the local mirror was null from birth and stayed
 * null, and every "next billing" surface fell through to `billingAnchorDate`:
 * a one-time MIGRATION input that is never advanced. Joseph Bower was charged
 * on 2026-07-30 and his profile went on saying "next billing 7/31/2026" — a
 * date in the past — because that anchor is all there was to read.
 *
 * Read from the invoice LINE, not from `invoice.period_end`. On subscription
 * invoices the top-level period describes the invoice document; the line item
 * carries the service period actually purchased, which is the one that answers
 * "when does their coverage run out". Both clover and legacy shapes put it in
 * the same place.
 */
export function invoicePeriodEnd(invoice: unknown): Date | null {
  const inv = invoice as {
    lines?: { data?: Array<{ period?: { end?: number | null } | null }> | null } | null;
    period_end?: number | null;
  } | null;
  const line = inv?.lines?.data?.find((l) => l?.period?.end);
  const secs = line?.period?.end ?? inv?.period_end ?? null;
  if (!secs || !Number.isFinite(secs)) return null;
  const d = new Date(secs * 1000);
  return Number.isNaN(d.getTime()) ? null : d;
}
