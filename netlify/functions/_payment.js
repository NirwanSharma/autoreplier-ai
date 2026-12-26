const { getDb, admin } = require("./_shared");

const PLANS = {
  starter: {
    id: "starter",
    name: "Starter Pack",
    inr: 149,
    usd: 5,
    credits: 300,
    dailyLimit: 30,
  },
  pro: {
    id: "pro",
    name: "Pro Pack",
    inr: 399,
    usd: 12,
    credits: 1000,
    dailyLimit: 100,
  },
};

function getCashfreeBaseUrl() {
  return (process.env.CASHFREE_ENV || "PRODUCTION").toUpperCase() === "SANDBOX"
    ? "https://sandbox.cashfree.com/pg"
    : "https://api.cashfree.com/pg";
}

function getDodoBaseUrl() {
  return (process.env.DODO_ENV || "TEST").toUpperCase() === "LIVE"
    ? "https://live.dodopayments.com"
    : "https://test.dodopayments.com";
}

function getDodoProductId(planId) {
  if (planId === "starter") return process.env.DODO_PRODUCT_STARTER;
  if (planId === "pro") return process.env.DODO_PRODUCT_PRO;
  return null;
}

// Idempotent Firestore Transaction: ek orderId par sirf 1 baar credits add honge
async function fulfillPayment({ orderId, provider, channelId, planId, amount, currency }) {
  const plan = PLANS[planId];
  if (!plan || !channelId || !orderId) {
    throw new Error("Missing orderId, channelId, or valid planId");
  }

  const db = getDb();
  const paymentRef = db.collection("payments").doc(String(orderId));
  const userRef = db.collection("users").doc(String(channelId));

  return db.runTransaction(async (tx) => {
    const paySnap = await tx.get(paymentRef);
    if (paySnap.exists && paySnap.data().status === "PAID") {
      return { alreadyProcessed: true, plan: planId, creditsAdded: 0 };
    }

    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) {
      throw new Error(`User channel ${channelId} not found in Firestore`);
    }

    const userData = userSnap.data();
    const oldCredits = Number(userData.credits || 0);
    const oldMax = Number(userData.max_credits || 20);
    const oldDaily = Number(userData.daily_limit || 5);

    const newCredits = oldCredits + plan.credits;
    const newMax = Math.max(oldMax, newCredits);
    const newDaily = Math.max(oldDaily, plan.dailyLimit);

    tx.update(userRef, {
      plan: plan.id,
      credits: newCredits,
      max_credits: newMax,
      daily_limit: newDaily,
      bot_active: true,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    });

    tx.set(paymentRef, {
      order_id: String(orderId),
      provider,
      channel_id: String(channelId),
      plan_id: plan.id,
      credits_added: plan.credits,
      amount: amount || null,
      currency: currency || null,
      status: "PAID",
      processed_at: admin.firestore.FieldValue.serverTimestamp(),
    });

    return {
      alreadyProcessed: false,
      plan: plan.id,
      creditsAdded: plan.credits,
      newCredits,
      newDaily,
    };
  });
}

module.exports = {
  PLANS,
  getCashfreeBaseUrl,
  getDodoBaseUrl,
  getDodoProductId,
  fulfillPayment,
};
