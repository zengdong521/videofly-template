import { NextRequest } from "next/server";

import { creditService } from "@/services/credit";
import { db, videos, generationCharges } from "@/db";
import { and, eq, sum } from "drizzle-orm";
import { activeSubscription, catalogProductId, generationClient, walletBalance, walletFor } from "@/services/creem-generation";

import { requireAuth } from "@/lib/api/auth";
import { apiSuccess, handleApiError } from "@/lib/api/response";

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth(request);
    if (process.env.CREEM_GENERATION_MODE) {
      const client = generationClient();
      const { accountId, customerId } = await walletFor(user.id, client);
      const [availableCredits, subscription, [usage]] = await Promise.all([
        walletBalance(client, accountId), activeSubscription(client, customerId),
        db.select({ used: sum(videos.creditsUsed) }).from(generationCharges)
          .innerJoin(videos, eq(videos.uuid, generationCharges.videoUuid))
          .where(and(eq(generationCharges.accountId, accountId), eq(generationCharges.state, "settled"))),
      ]);
      const usedCredits = Number(usage?.used ?? 0);
      return apiSuccess({ availableCredits, usedCredits, totalCredits: usedCredits + availableCredits,
        activeProductId: subscription && catalogProductId(
          typeof subscription.product === "string" ? subscription.product : subscription.product.id
        ),
        frozenCredits: 0, expiringSoon: 0, plan: subscription ? "PRO" : "FREE" });
    }
    const balance = await creditService.getBalance(user.id);
    return apiSuccess(balance);
  } catch (error) {
    return handleApiError(error);
  }
}
