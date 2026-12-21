import { requireAuth } from "@/lib/api/auth";
import { handleApiError } from "@/lib/api/response";
import { generationClient, remote, walletFor } from "@/services/creem-generation";

export async function POST(request: Request) {
  try {
    const user = await requireAuth(request);
    const client = generationClient();
    const { customerId } = await walletFor(user.id, client);
    const links = await remote(() => client.customers.generateBillingLinks({ customerId }));
    return Response.json({ url: links.customerPortalLink });
  } catch (error) {
    return handleApiError(error);
  }
}
