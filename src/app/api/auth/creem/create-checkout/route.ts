import { getProductById } from "@/config/credits";
import { CREEM_VERIFICATION_PACK } from "@/config/pricing-user";
import { requireAuth } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/error";
import { handleApiError } from "@/lib/api/response";
import { getSiteUrl } from "@/lib/site-url";
import { checkoutProductId, generationClient, isSubscriber, remote, walletFor } from "@/services/creem-generation";

// Keep the Better Auth client contract, but never accept customer or referenceId from the browser.
export async function POST(request: Request) {
  try {
    const origin = new URL(getSiteUrl()).origin;
    if (request.headers.get("origin") !== origin) throw new ApiError("Invalid origin", 403);
    const user = await requireAuth(request);
    const body = await request.json().catch(() => null);
    const plan = getProductById(body?.productId);
    if (!plan) throw new ApiError("Unknown product", 400);
    if (plan.id === CREEM_VERIFICATION_PACK.id && !user.isAdmin) {
      throw new ApiError("Forbidden", 403);
    }
    const client = generationClient();
    const productId = checkoutProductId(plan.id);
    const { result } = await remote(() => client.products.get({ id: productId }));
    const grants = result.features?.filter(f => f.customerCredits) ?? [];
    const grant = grants[0]?.customerCredits;
    if (result.status !== "active" || grants.length !== 1 || !grant?.requiresModeration ||
      Boolean(grant.resetsEachPeriod) !== Boolean(plan.billingPeriod) || grant.amount !== String(plan.credits) ||
      result.price !== plan.price.amount || result.currency !== "USD" ||
      result.billingType !== (plan.billingPeriod ? "recurring" : "onetime") ||
      result.billingPeriod !== (plan.billingPeriod ? `every-${plan.billingPeriod}` : "once")) {
      throw new ApiError("This product is temporarily unavailable. Please contact support.", 503);
    }
    const { customerId } = await walletFor(user.id, client);
    if (plan.billingPeriod || plan.allowFreeUser === false) {
      const subscribed = await isSubscriber(client, customerId);
      if (plan.billingPeriod && subscribed) throw new ApiError("Manage your existing subscription in the billing portal", 409);
      if (plan.allowFreeUser === false && !subscribed) throw new ApiError("Active subscription required", 403);
    }
    const success = new URL("/credits?payment=success", origin);
    if (typeof body.successUrl === "string" && URL.canParse(body.successUrl)) {
      const path = new URL(body.successUrl).searchParams.get("returnTo");
      if (path && /^\/[\w/-]+$/.test(path) && !path.startsWith("//")) success.searchParams.set("returnTo", path);
    }
    const checkout = await remote(() => client.checkouts.create({
      productId, customer: { id: customerId }, successUrl: success.href,
      metadata: { referenceId: user.id, plan: plan.id },
    }));
    return Response.json({ url: checkout.checkoutUrl, redirect: true });
  } catch (error) {
    return handleApiError(error);
  }
}
