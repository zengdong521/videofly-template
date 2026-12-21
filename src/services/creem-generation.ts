import { Creem } from "creem-genai";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { getProductById, type CreditPackageConfig } from "@/config/credits";
import { NEW_USER_GIFT } from "@/config/pricing-user";
import { creditPackages, db, generationCharges, generationWallets, users } from "@/db";
import { ApiError } from "@/lib/api/error";

function generationMode() {
  const apiKey = process.env.CREEM_API_KEY;
  const mode = process.env.CREEM_GENERATION_MODE;
  const vercelEnv = process.env.VERCEL_ENV;
  const production = vercelEnv === "production" ||
    (vercelEnv !== "preview" && process.env.NODE_ENV === "production");
  if (!apiKey || (mode !== "live" && mode !== "test") ||
    apiKey.startsWith("creem_test_") !== (mode === "test") ||
    (mode === "test" && production) || (mode === "live" && vercelEnv === "preview")) {
    throw new ApiError("Generation billing is not configured", 503);
  }
  return { apiKey, mode };
}

export function generationClient() {
  const { apiKey, mode } = generationMode();
  return new Creem({ apiKey, server: mode === "test" ? "test" : "prod", timeoutMs: 8000 });
}

function sandboxProductIds() {
  if (generationMode().mode !== "test") return null;
  const config = process.env.CREEM_TEST_PRODUCT_IDS;
  try {
    const parsed: unknown = JSON.parse(config || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    const mapping = new Map<string, string>();
    const seen = new Set<string>();
    for (const [live, test] of Object.entries(parsed)) {
      if (!getProductById(live) || typeof test !== "string" || !/^prod_[a-zA-Z0-9]+$/.test(test) ||
        getProductById(test) || seen.has(test)) throw new Error();
      mapping.set(live, test);
      seen.add(test);
    }
    return mapping;
  } catch {
    throw new ApiError("Sandbox product mappings are invalid", 503);
  }
}

export function checkoutProductId(id: string) {
  const mapping = sandboxProductIds();
  if (!mapping) return id;
  const sandboxId = mapping.get(id);
  if (!sandboxId) throw new ApiError("This product is not configured in the sandbox", 503);
  return sandboxId;
}

export function catalogProductId(id: string) {
  const mapping = sandboxProductIds();
  if (mapping) {
    for (const [live, sandbox] of mapping) if (sandbox === id) return live;
  }
  return id;
}

type CheckoutProduct = Pick<Awaited<ReturnType<Creem["products"]["get"]>>["result"],
  "features" | "status" | "price" | "currency" | "billingType" | "billingPeriod">;

export function hasExpectedGenerationDelivery(
  product: CheckoutProduct,
  plan: CreditPackageConfig,
) {
  const grants = product.features?.flatMap(feature =>
    feature.customerCredits ? [feature.customerCredits] : []) ?? [];
  const [grant] = grants;
  return product.status === "active" && grants.length === 1 &&
    grant.requiresModeration === true &&
    Boolean(grant.resetsEachPeriod) === Boolean(plan.billingPeriod) &&
    grant.amount === String(plan.credits) &&
    product.price === plan.price.amount && product.currency === plan.price.currency &&
    product.billingType === (plan.billingPeriod ? "recurring" : "onetime") &&
    product.billingPeriod === (plan.billingPeriod ? `every-${plan.billingPeriod}` : "once");
}

// Never pass SDK errors (which may include complete requests) to API logging.
export async function remote<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("Billing or safety service unavailable. Please try again later.", 503);
  }
}

export async function walletFor(userId: string, client: Creem, migrationAmount?: number) {
  const [existing] = await db.select().from(generationWallets).where(eq(generationWallets.userId, userId));
  if (existing) return existing;
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user?.emailVerified) throw new ApiError("Verify your email first", 403);
    const [linked] = await tx.select().from(generationWallets).where(eq(generationWallets.userId, userId));
    if (linked) return linked;
    const legacy = await tx.select().from(creditPackages).where(and(
      eq(creditPackages.userId, userId),
      or(gt(creditPackages.frozenCredits, 0), and(eq(creditPackages.status, "ACTIVE"),
        gt(creditPackages.remainingCredits, 0), or(isNull(creditPackages.expiredAt), gt(creditPackages.expiredAt, new Date()))))
    )).for("update");
    const remaining = legacy.reduce((n, pkg) => n + pkg.remainingCredits, 0);
    if (legacy.some(pkg => pkg.frozenCredits > 0) || (remaining || migrationAmount !== undefined) && remaining !== migrationAmount) {
      throw new ApiError("Your balance needs migration. Contact support@donney.pro.", 409);
    }
    const [gift] = await tx.select({ id: creditPackages.id }).from(creditPackages)
      .where(and(eq(creditPackages.userId, userId), eq(creditPackages.transType, "NEW_USER"))).limit(1);
    return remote(async () => {
      let customer = await client.customers.retrieve({ email: user.email }).catch((error) => {
        if (error?.statusCode !== 404) throw error;
        return client.customers.create({ email: user.email, name: user.name ?? undefined, externalId: user.id });
      });
      if (customer.email.toLowerCase() !== user.email.toLowerCase() || (customer.externalId && customer.externalId !== userId)) {
        throw new ApiError("Customer link needs review", 409);
      }
      if (!customer.externalId) {
        customer = await client.customers.update({ customerId: customer.id, externalId: userId });
      }
      const customerId = customer.id;
      const accounts = await client.customerCredits.listAccounts({ customerId, limit: 100 });
      const found = accounts.result.data.find(a => a.name === "generation" && a.customerId === customerId);
      if (!found && accounts.result.hasMore) throw new ApiError("Wallet needs review", 409);
      const account = found ?? await client.customerCredits.createAccount({
        customerId, name: "generation", unitLabel: "credits",
        initialBalance: !remaining && !gift && NEW_USER_GIFT.enabled ? String(NEW_USER_GIFT.credits) : undefined,
      });
      if (remaining > 0) {
        const reference = `migration:${userId}`;
        const previous = await client.customerCredits.listTransactionsByReference({ reference });
        const alreadyTransferred = previous.data.some(t => t.idempotencyKey === reference &&
          t.entries.some(e => e.accountId === account.id && e.side === "credit" && e.amount === String(remaining)));
        if (!alreadyTransferred) {
          if (previous.data.length || await walletBalance(client, account.id) !== 0) {
            throw new ApiError("Reconcile existing credits before migration", 409);
          }
          await client.customerCredits.creditAccount({ id: account.id, creditDebitRequestDto: {
            amount: String(remaining), reference, idempotencyKey: reference,
          } });
        }
        // Keep the old packages as read-only evidence. The wallet mapping is the cutover marker.
      }
      const wallet = { userId, customerId, accountId: account.id };
      await tx.insert(generationWallets).values(wallet);
      return wallet;
    });
  });
}

export async function walletBalance(client: Creem, id: string) {
  const { balance } = await remote(() => client.customerCredits.getAccountBalance({ id }));
  if (!/^\d+$/.test(balance) || !Number.isSafeInteger(Number(balance))) throw new ApiError("Invalid wallet balance", 503);
  return Number(balance);
}

export async function activeSubscription(client: Creem, id: string) {
  const { items } = await remote(() => client.customers.listSubscriptions({ id, pageSize: 100 }));
  return items.find(s => ["active", "trialing", "scheduled_cancel"].includes(s.status));
}

export async function isSubscriber(client: Creem, id: string) {
  return Boolean(await activeSubscription(client, id));
}

export async function screenMedia(userId: string, media: string[]) {
  if (!media.length) return;
  const endpoint = process.env.MEDIA_MODERATION_URL;
  const token = process.env.MEDIA_MODERATION_TOKEN;
  if (!endpoint?.startsWith("https://") || !token) throw new ApiError("Media safety checks unavailable", 503);
  const { getStorage } = await import("@/lib/storage");
  const prefix = getStorage().getPublicUrl(`uploads/${userId}/`);
  if (media.some(url => !url.startsWith(prefix) || !/^[\w-]+\.[a-z0-9]+$/i.test(url.slice(prefix.length)))) {
    throw new ApiError("Upload your own media first", 400);
  }
  await remote(async () => {
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ media }),
    });
    if (!response.ok) throw new ApiError("Media screening unavailable", 503);
    if ((await response.json())?.decision !== "allow") throw new ApiError("Media failed safety checks", 422);
  });
}

type Charge = { accountId: string; videoUuid: string; prompt: string; cost: number };

export async function screenAndDebit(client: Creem, charge: Charge,
  remember: (moderationId: string) => Promise<void>) {
  const { accountId, videoUuid, prompt, cost } = charge;
  if (!prompt.trim() || !Number.isSafeInteger(cost) || cost <= 0) throw new ApiError("Invalid generation", 400);
  const insufficient = (availableCredits?: number) => new ApiError("Insufficient credits", 402, {
    code: "INSUFFICIENT_CREDITS", requiredCredits: cost, availableCredits,
  });
  const balance = await walletBalance(client, accountId);
  if (balance < cost) throw insufficient(balance);
  const mod = await remote(() => client.moderation.screenPrompt({ prompt, externalId: videoUuid }, { timeoutMs: 5000 }));
  if (mod.decision !== "allow" || !mod.id?.trim() || mod.prompt !== prompt) {
    throw new ApiError("Request blocked by content safety checks", 422, { code: "CONTENT_BLOCKED" });
  }
  // Persist the intent before the remote charge so a lost response can be reconciled by reference.
  await remember(mod.id);
  return remote(async () => {
    try {
      return await client.customerCredits.debitAccount({ id: accountId, debitRequestDto: {
        amount: String(cost), reference: `gen:${videoUuid}`, idempotencyKey: `debit_${videoUuid}`, moderationId: mod.id,
      } });
    } catch (error) {
      if ((error as { error?: { code?: string } })?.error?.code === "insufficient_balance") throw insufficient();
      throw error;
    }
  });
}

export async function chargeGeneration(userId: string, videoUuid: string, prompt: string, cost: number) {
  const client = generationClient();
  const { accountId } = await walletFor(userId, client);
  const debit = await screenAndDebit(client, { accountId, videoUuid, prompt, cost }, async moderationId => {
    await db.insert(generationCharges).values({ videoUuid, accountId, moderationId, state: "debit_pending" });
  });
  try {
    await db.update(generationCharges).set({ debitId: debit.id, state: "debited", updatedAt: new Date() })
      .where(eq(generationCharges.videoUuid, videoUuid));
  } catch (error) {
    await reverseCharge({ accountId, videoUuid, debitId: debit.id });
    throw error;
  }
}

export async function reverseCharge({ accountId, videoUuid, debitId }: { accountId: string; videoUuid: string; debitId: string }) {
  const reversal = await remote(() => generationClient().customerCredits.reverseTransaction({
    id: accountId, reverseTransactionRequestDto: { transactionId: debitId },
  }));
  await db.update(generationCharges).set({ state: "reversed", debitId, reversalId: reversal.id, updatedAt: new Date() })
    .where(eq(generationCharges.videoUuid, videoUuid));
}
