import assert from "node:assert/strict";
import test from "node:test";
import type { Creem } from "creem-genai";
import { getOnetimeProducts, getProductById } from "../src/config/credits";
import { CREDIT_PACKAGES, CREEM_VERIFICATION_PACK } from "../src/config/pricing-user";
import { catalogProductId, checkoutProductId, generationClient, hasExpectedGenerationDelivery, screenAndDebit, screenMedia } from "../src/services/creem-generation";

const charge = { accountId: "acc_1", videoUuid: "vid_1", prompt: "Morning sun", cost: 60 };
const allow = { id: "mod_1", decision: "allow", prompt: charge.prompt };

function fixture(options: { balance?: string; moderation?: unknown; debitError?: Error; intentError?: Error } = {}) {
  const calls: unknown[] = [];
  const client = {
    customerCredits: {
      async getAccountBalance(input: unknown) {
        calls.push(input);
        return { balance: options.balance ?? "60" };
      },
      async debitAccount(input: unknown) {
        calls.push(input);
        if (options.debitError) throw options.debitError;
        return { id: "txn_1" };
      },
    },
    moderation: {
      async screenPrompt(input: unknown) {
        calls.push(input);
        if (options.moderation instanceof Error) throw options.moderation;
        return options.moderation ?? allow;
      },
    },
  } as unknown as Creem;
  const run = () => screenAndDebit(client, charge, async id => {
    calls.push({ intent: id });
    if (options.intentError) throw options.intentError;
  });
  return { calls, run };
}

test("authorize the exact prompt, persist intent, then debit once per video", async () => {
  const { calls, run } = fixture();
  assert.equal((await run()).id, "txn_1");
  assert.deepEqual(calls, [
    { id: charge.accountId },
    { prompt: charge.prompt, externalId: charge.videoUuid },
    { intent: allow.id },
    { id: charge.accountId, debitRequestDto: {
      amount: "60", reference: "gen:vid_1", idempotencyKey: "debit_vid_1", moderationId: allow.id,
    } },
  ]);
});

for (const decision of ["flag", "deny", "unknown", ""]) {
  test(`no debit for decision '${decision}'`, async () => {
    const { run, calls } = fixture({ moderation: { ...allow, decision } });
    await assert.rejects(run, { status: 422 });
    assert.equal(calls.length, 2);
  });
}

test("missing ID, different prompt or timeout cannot authorize a debit", async () => {
  for (const moderation of [{ ...allow, id: " " }, { ...allow, prompt: "different" }, new Error("timeout")]) {
    const { run, calls } = fixture({ moderation });
    await assert.rejects(run, { status: moderation instanceof Error ? 503 : 422 });
    assert.equal(calls.length, 2);
  }
});

test("insufficient or invalid balance stops before authorization", async () => {
  for (const balance of ["59", "NaN", "9007199254740992"]) {
    const { run, calls } = fixture({ balance });
    await assert.rejects(run, { status: balance === "59" ? 402 : 503 });
    assert.equal(calls.length, 1);
  }
});

test("failed intent prevents billing; ambiguous debit does not authorize generation", async () => {
  const before = fixture({ intentError: new Error("storage") });
  await assert.rejects(before.run, /storage/);
  assert.equal(before.calls.length, 3);
  const after = fixture({ debitError: new Error("secret in SDK error") });
  await assert.rejects(after.run, { status: 503, message: /unavailable/ });
  assert.equal(after.calls.length, 4);
});

test("missing media service and mismatched credentials fail closed", async () => {
  const previous = process.env;
  try {
    process.env = { NODE_ENV: "test", CREEM_GENERATION_MODE: "live", CREEM_API_KEY: "creem_test_dummy" };
    assert.throws(generationClient, { status: 503 });
    process.env.CREEM_GENERATION_MODE = "test";
    process.env.VERCEL_ENV = "production";
    assert.throws(generationClient, { status: 503 });
    await screenMedia("test", []);
    await assert.rejects(screenMedia("test", ["https://example.org/asset.jpg"]), { status: 503 });
  } finally {
    process.env = previous;
  }
});

test("Vercel Preview accepts only test credentials even with production Node.js mode", () => {
  const previous = process.env;
  try {
    process.env = { NODE_ENV: "production", VERCEL_ENV: "preview", CREEM_GENERATION_MODE: "test", CREEM_API_KEY: "creem_test_dummy" };
    assert.doesNotThrow(generationClient);
    process.env.VERCEL_ENV = "production";
    assert.throws(generationClient, { status: 503 });
    delete process.env.VERCEL_ENV;
    assert.throws(generationClient, { status: 503 });
    process.env.CREEM_GENERATION_MODE = "live";
    process.env.CREEM_API_KEY = "creem_dummy";
    assert.doesNotThrow(generationClient);
    process.env.VERCEL_ENV = "preview";
    assert.throws(generationClient, { status: 503 });
  } finally {
    process.env = previous;
  }
});

test("sandbox checkout accepts mapped catalog plans without changing their display IDs", () => {
  const previous = process.env;
  const live = CREDIT_PACKAGES[0].id;
  const sandbox = "prod_fakeSandbox";
  try {
    process.env = { NODE_ENV: "test", CREEM_GENERATION_MODE: "test", CREEM_API_KEY: "creem_test_dummy" };
    assert.throws(() => checkoutProductId(live), { status: 503 });
    process.env.CREEM_TEST_PRODUCT_IDS = JSON.stringify({ [live]: sandbox });
    assert.equal(checkoutProductId(live), sandbox);
    assert.equal(catalogProductId(sandbox), live);
    assert.throws(() => checkoutProductId(CREDIT_PACKAGES[1].id), { status: 503 });
    for (const bad of ["[]", JSON.stringify({ [live]: live }), JSON.stringify({ [live]: sandbox, [CREDIT_PACKAGES[1].id]: sandbox })]) {
      process.env.CREEM_TEST_PRODUCT_IDS = bad;
      assert.throws(() => checkoutProductId(live), { status: 503 });
    }
    process.env.CREEM_GENERATION_MODE = "live";
    process.env.CREEM_API_KEY = "creem_dummy";
    assert.equal(checkoutProductId(live), live);
    assert.equal(catalogProductId(live), live);
  } finally {
    process.env = previous;
  }
});

test("the verification pack can be looked up without appearing in the public catalog", () => {
  const { id } = CREEM_VERIFICATION_PACK;
  const pack = getProductById(id);
  assert.equal(pack?.credits, 60);
  assert.deepEqual(pack?.price, { amount: 100, currency: "USD" });
  assert.ok(!getOnetimeProducts().some(product => product.id === id));
  assert.ok(!CREDIT_PACKAGES.some(product => product.id === id));
});

test("catalog preflight rejects missing, duplicate or unmoderated delivery", () => {
  const pack = getProductById(CREEM_VERIFICATION_PACK.id);
  assert.ok(pack);
  const grant = { amount: "60", unitLabel: "credits", requiresModeration: true };
  const feature = { id: "feat_verification", externalId: null, type: "customerCredits" as const, description: "Verification", customerCredits: grant };
  const product = { status: "active", price: 100, currency: "USD", billingType: "onetime", billingPeriod: "once" } as const;
  assert.ok(hasExpectedGenerationDelivery({ ...product, features: [feature] }, pack));
  assert.ok(!hasExpectedGenerationDelivery(product, pack));
  assert.ok(!hasExpectedGenerationDelivery({ ...product, features: [feature, feature] }, pack));
  for (const mismatch of [{ requiresModeration: false }, { amount: "61" }, { resetsEachPeriod: true }]) {
    assert.ok(!hasExpectedGenerationDelivery({ ...product, features: [{ ...feature, customerCredits: { ...grant, ...mismatch } }] }, pack));
  }
});
