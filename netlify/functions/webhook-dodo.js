const crypto = require("crypto");
const { fulfillPayment } = require("./_payment");

function verifyDodoSignature(rawBody, headers, secret) {
  if (!secret) return false;
  const whId = headers["webhook-id"];
  const whTs = headers["webhook-timestamp"];
  const whSig = headers["webhook-signature"];
  if (!whId || !whTs || !whSig) return false;

  const keyStr = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const key = Buffer.from(keyStr, "base64");
  const expected = crypto
    .createHmac("sha256", key)
    .update(`${whId}.${whTs}.${rawBody}`)
    .digest("base64");

  const signatures = whSig.split(" ");
  for (const part of signatures) {
    const [version, sig] = part.split(",");
    if (version === "v1" && sig && sig.length === expected.length) {
      if (crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
        return true;
      }
    }
  }
  return false;
}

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

  if (process.env.DODO_WEBHOOK_SECRET) {
    const valid = verifyDodoSignature(rawBody, headers, process.env.DODO_WEBHOOK_SECRET);
    if (!valid) {
      console.error("Dodo invalid webhook signature");
      return { statusCode: 401, body: JSON.stringify({ error: "Invalid signature" }) };
    }
  }

  try {
    const payload = JSON.parse(rawBody);
    const eventType = payload?.type;
    const data = payload?.data || {};
    const meta = data.metadata || {};

    if (eventType === "payment.succeeded" && data.payment_id && meta.channelId && meta.planId) {
      await fulfillPayment({
        orderId: data.payment_id,
        provider: "dodo",
        channelId: meta.channelId,
        planId: meta.planId,
        amount: data.total_amount,
        currency: data.currency || "USD",
      });
    }

    return { statusCode: 200, body: JSON.stringify({ ok: true }) };
  } catch (err) {
    console.error("webhook-dodo error:", err);
    return { statusCode: 500, body: JSON.stringify({ error: "Webhook error" }) };
  }
};
