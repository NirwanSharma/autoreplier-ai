const crypto = require("crypto");
const { fulfillPayment } = require("./_payment");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 200, body: "OK" };
  }

  const rawBody = event.isBase64Encoded
    ? Buffer.from(event.body || "", "base64").toString("utf8")
    : event.body || "";

  const headers = {};
  for (const [k, v] of Object.entries(event.headers || {})) {
    headers[k.toLowerCase()] = v;
  }

  const timestamp = headers["x-webhook-timestamp"];
  const signature = headers["x-webhook-signature"];

  if (!timestamp || !signature) {
    // Cashfree test ping without payment payload
    return { statusCode: 200, body: JSON.stringify({ ok: true, note: "Ping received" }) };
  }

  const expectedSig = crypto
    .createHmac("sha256", process.env.CASHFREE_SECRET_KEY)
    .update(timestamp + rawBody)
    .digest("base64");

  if (expectedSig !== signature) {
    console.error("Cashfree invalid webhook signature");
    return { statusCode: 401, body: JSON.stringify({ error: "Invalid signature" }) };
  }

  try {
    const payload = JSON.parse(rawBody);
    const paymentStatus = payload?.data?.payment?.payment_status;
    const order = payload?.data?.order || {};
    const tags = order.order_tags || {};

    if (paymentStatus === "SUCCESS" && order.order_id && tags.channelId && tags.planId) {
      await fulfillPayment({
        orderId: order.order_id,
        provider: "cashfree",
        channelId: tags.channelId,
        planId: tags.planId,
        amount: order.order_amount,
        currency: order.order_currency || "INR",
      });
    }

    return { statusCode: 200, body: JSON.stringify({ ok: true }) };
  } catch (err) {
    console.error("webhook-cashfree error:", err);
    return { statusCode: 500, body: JSON.stringify({ error: "Webhook processing failed" }) };
  }
};
