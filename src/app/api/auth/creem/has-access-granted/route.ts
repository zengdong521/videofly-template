import { requireAuth } from "@/lib/api/auth";
import { handleApiError } from "@/lib/api/response";
import { activeSubscription, catalogProductId, generationClient, walletFor } from "@/services/creem-generation";

export async function GET(request: Request) {
  try {
    const user = await requireAuth(request);
    const client = generationClient();
    const { customerId } = await walletFor(user.id, client);
    const sub = await activeSubscription(client, customerId);
    return Response.json({ hasAccessGranted: !!sub, subscription: sub && {
      productId: catalogProductId(typeof sub.product === "string" ? sub.product : sub.product.id),
      periodEnd: sub.currentPeriodEndDate, status: sub.status,
    } });
  } catch (error) {
    return handleApiError(error);
  }
}
