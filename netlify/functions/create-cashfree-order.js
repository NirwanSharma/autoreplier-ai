const crypto = require("crypto");
const { getDb, verifySession } = require("./_shared");
const { PLANS, getCashfreeBaseUrl } = require("./_payment");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const channelId = verifySession(event.headers);
  if (!channelId) {
    return { statusCode: 401, body: JSON.stringify({ error: "LOGIN_REQUIRED" }) };
  }

  let planId, rawPhone;
  try {
    const body = JSON.parse(event.body || "{}");
    planId = body.planId;
    rawPhone = body.phone;
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON" }) };
  }

  const plan = PLANS[planId];
  if (!plan) {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid plan" }) };
  }

  try {
    const db = getDb();
    const userRef = db.collection("users").doc(channelId);
    const userDoc = await userRef.get();
    if (!userDoc.exists) {
      return { statusCode: 404, body: JSON.stringify({ error: "Channel not found" }) };
    }
    const user = userDoc.data();

    const cleanPhone = String(rawPhone || user.phone || "").replace(/\D/g, "").slice(-10);
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      return {
        statusCode: 400,
        body: JSON.stringify({ error: "Valid 10-digit Indian mobile number required" }),
      };
    }

    if (cleanPhone !== user.phone) {
      await userRef.update({ phone: cleanPhone });
    }

    const siteUrl = (process.env.SITE_URL || "https://autoreplierai.netlify.app").replace(/\/$/, "");
    const shortRand = crypto.randomBytes(4).toString("hex");
    const orderId = `ar_${plan.id}_${Date.now()}_${shortRand}`;
    const safeCustomerId = channelId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 45) || "creator";

    const cfRes = await fetch(`${getCashfreeBaseUrl()}/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-version": "2023-08-01",
        "x-client-id": process.env.CASHFREE_APP_ID,
        "x-client-secret": process.env.CASHFREE_SECRET_KEY,
      },
      body: JSON.stringify({
        order_id: orderId,
        order_amount: plan.inr,
        order_currency: "INR",
        customer_details: {
          customer_id: safeCustomerId,
          customer_email: user.email || "creator@autoreplier.ai",
          customer_phone: cleanPhone,
          customer_name: (user.channel_title || "YouTube Creator").slice(0, 50),
        },
        order_meta: {
          return_url: `${siteUrl}/?payment=check&provider=cashfree&order_id={order_id}`,
          notify_url: `${siteUrl}/api/webhook-cashfree`,
        },
        order_tags: {
          channelId: channelId,
          planId: plan.id,
        },
        order_note: `AutoReplier.AI ${plan.name} (${plan.credits} credits)`,
      }),
    });

    const data = await cfRes.json();
    if (!cfRes.ok || !data.payment_session_id) {
      console.error("Cashfree create order failed:", data);
      return {
        statusCode: 500,
        body: JSON.stringify({ error: data.message || "Cashfree order creation failed" }),
      };
    }

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderId: data.order_id,
        paymentSessionId: data.payment_session_id,
        mode: (process.env.CASHFREE_ENV || "PRODUCTION").toUpperCase() === "SANDBOX" ? "sandbox" : "production",
      }),
    };
  } catch (err) {
    console.error("create-cashfree-order error:", err);
    return { statusCode: 500, body: JSON.stringify({ error: "Server error" }) };
  }
};
