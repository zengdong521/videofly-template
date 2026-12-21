import { getOnetimeProducts, getProductById, getSubscriptionProducts } from "../src/config/credits";
import { CREEM_VERIFICATION_PACK } from "../src/config/pricing-user";
import { checkoutProductId, generationClient, hasExpectedGenerationDelivery } from "../src/services/creem-generation";

async function main() {
  const client = generationClient();
  const verificationPack = getProductById(CREEM_VERIFICATION_PACK.id);
  if (!verificationPack) throw new Error("Missing verification pack");
  const plans = [verificationPack, ...getOnetimeProducts(), ...getSubscriptionProducts()];

  for (const plan of plans) {
    try {
      const id = checkoutProductId(plan.id);
      const { result } = await client.products.get({ id });
      const ready = result.id === id && hasExpectedGenerationDelivery(result, plan);
      console.log(`${plan.name}: ${ready ? "OK" : "check price, billing period, and AI credit delivery"}`);
      if (!ready) process.exitCode = 1;
    } catch (error) {
      const status = (error as { statusCode?: unknown })?.statusCode;
      console.log(`${plan.name}: unavailable${typeof status === "number" ? ` (HTTP ${status})` : ""}`);
      process.exitCode = 1;
      if (status === 401 || status === 403) break;
    }
  }
}

main().catch(() => {
  console.error("Preflight could not run. Check CREEM_GENERATION_MODE and CREEM_API_KEY.");
  process.exitCode = 1;
});
