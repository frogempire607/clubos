// Split the AthletixOS platform fee out of stripeFeeAmount on existing rows.
//
// WHY THIS EXISTS: until 2026-12-03 every Stripe-paid Transaction stored the
// balance transaction's TOTAL fee as `stripeFeeAmount`. On a direct charge that
// total is Stripe processing PLUS our application fee, so `stripeFeeAmount` was
// overstated by exactly the platform fee and `platformFee` stayed null. Reports
// could not show what a club paid AthletixOS. New rows are now split at write
// time (lib/stripeTruth.splitBalanceFees); this script fixes the old ones.
//
// WHAT IT CHANGES: `stripeFeeAmount` (lowered by the platform fee) and
// `platformFee` (set). It never touches `amount`, `netAmount`, status, member,
// or Stripe itself. Net is unchanged because bt.net was already after both.
//
//   npx tsx scripts/split-platform-fee.ts                      # dry run, all clubs
//   npx tsx scripts/split-platform-fee.ts --club <clubId>      # dry run, one club
//   npx tsx scripts/split-platform-fee.ts --apply --club <clubId>
//
// --apply REFUSES to run without --club. Idempotent: only rows whose
// platformFee is still null are considered, and each row is re-read from Stripe.
// Every change writes a BillingAuditLog row.
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { splitBalanceFees } from "../lib/stripeTruth";

const prisma = new PrismaClient();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || "", {
  apiVersion: "2023-10-16" as Stripe.LatestApiVersion,
});

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const clubArg = args.includes("--club") ? args[args.indexOf("--club") + 1] : null;

if (APPLY && !clubArg) {
  console.error("--apply requires --club <clubId>. Run the dry run first.");
  process.exit(1);
}

async function main() {
  const clubs = await prisma.club.findMany({
    where: { stripeAccountId: { not: null }, ...(clubArg ? { id: clubArg } : {}) },
    select: { id: true, name: true, stripeAccountId: true },
  });

  let totalRows = 0;
  let totalPlatform = 0;
  for (const club of clubs) {
    const rows = await prisma.transaction.findMany({
      where: { clubId: club.id, stripeChargeId: { not: null }, platformFee: null },
      select: { id: true, memberId: true, stripeChargeId: true, stripeFeeAmount: true, amount: true, txDate: true, createdAt: true },
      orderBy: { txDate: "asc" },
    });
    console.log(`\n== ${club.name} (${club.id}) — ${rows.length} rows with no platformFee`);

    let clubPlatform = 0;
    let changed = 0;
    for (const r of rows) {
      let charge: Stripe.Charge;
      try {
        charge = await stripe.charges.retrieve(
          r.stripeChargeId!,
          { expand: ["balance_transaction"] },
          { stripeAccount: club.stripeAccountId! },
        );
      } catch (err) {
        console.log(`  SKIP ${r.id} ${r.stripeChargeId}: ${(err as Error).message}`);
        continue;
      }
      const bt = typeof charge.balance_transaction === "object" ? charge.balance_transaction : null;
      const split = splitBalanceFees(bt);
      if (split.platformFee == null) continue; // no application fee on this charge
      const oldStripe = r.stripeFeeAmount == null ? null : Number(r.stripeFeeAmount);
      console.log(
        `  ${(r.txDate ?? r.createdAt).toISOString().slice(0, 10)} ${r.stripeChargeId} amount $${Number(r.amount).toFixed(2)}  stripeFee $${oldStripe?.toFixed(2) ?? "—"} -> $${split.stripeFee?.toFixed(2)}  platformFee -> $${split.platformFee.toFixed(2)}`,
      );
      clubPlatform += split.platformFee;
      changed++;
      if (APPLY) {
        await prisma.transaction.update({
          where: { id: r.id },
          data: { stripeFeeAmount: split.stripeFee, platformFee: split.platformFee },
        });
        await prisma.billingAuditLog.create({
          data: {
            clubId: club.id,
            memberId: r.memberId,
            actorUserId: null,
            action: "TRANSACTION_PLATFORM_FEE_SPLIT",
            before: { transactionId: r.id, stripeFeeAmount: oldStripe, platformFee: null },
            after: { transactionId: r.id, stripeFeeAmount: split.stripeFee, platformFee: split.platformFee },
            note: "Platform fee split out of the combined balance-transaction fee (scripts/split-platform-fee.ts).",
          },
        });
      }
    }
    console.log(`  ${changed} rows, platform fees $${clubPlatform.toFixed(2)}${APPLY ? " — APPLIED" : " — dry run, nothing written"}`);
    totalRows += changed;
    totalPlatform += clubPlatform;
  }
  console.log(`\nTOTAL ${totalRows} rows, platform fees $${totalPlatform.toFixed(2)}${APPLY ? " — APPLIED" : " — dry run"}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
