import { and, eq } from "drizzle-orm";
import { db, generationCharges, videos } from "../src/db";
import { generationClient, reverseCharge, walletFor } from "../src/services/creem-generation";

async function main() {
  const [action, id, amount, confirmation] = process.argv.slice(2);
  if (!id || confirmation !== `--confirm-${process.env.CREEM_GENERATION_MODE}`) {
    throw new Error("Expected migrate USER_ID AMOUNT or refund VIDEO_UUID AMOUNT, followed by --confirm-test or --confirm-live");
  }
  const client = generationClient();
  if (!Number.isSafeInteger(Number(amount)) || Number(amount) <= 0) throw new Error("Check amount");
  if (action === "migrate") {
    await walletFor(id, client, Number(amount));
    console.log("Wallet linked or already present. Confirm wallet balance before reopening access.");
    return;
  }
  if (action !== "refund") throw new Error("Unknown action");
  const [row] = await db.select({ charge: generationCharges }).from(generationCharges)
    .innerJoin(videos, eq(generationCharges.videoUuid, videos.uuid))
    .where(and(eq(videos.uuid, id), eq(videos.status, "FAILED")));
  if (!row || !["debit_pending", "refund_pending"].includes(row.charge.state)) throw new Error("No pending failed charge");
  const { data } = await client.customerCredits.listTransactionsByReference({ reference: `gen:${id}` });
  const matches = data.filter(t => t.moderationId === row.charge.moderationId && t.idempotencyKey === `debit_${id}` &&
    t.entries.some(e => e.accountId === row.charge.accountId && e.side === "debit" && e.amount === amount));
  if (matches.length !== 1 || (row.charge.debitId && row.charge.debitId !== matches[0].id)) throw new Error("Check original transaction");
  await reverseCharge({ ...row.charge, debitId: matches[0].id });
  console.log("Reversed original debit");
}

main().catch(() => {
  console.error("Not confirmed. Verify mode, account, amount, pending status and Creem ledger before retrying.");
  process.exitCode = 1;
});
