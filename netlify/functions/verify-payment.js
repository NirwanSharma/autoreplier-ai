const { verifySession } = require("./_shared");
const { getCashfreeBaseUrl, getDodoBaseUrl, fulfillPayment } = require("./_payment");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const sessionChannelId = verifySession(event.headers);
  if (!sessionChannelId) {
    return { statusCode: 401, body: JSON.stringify({ error: "Unauthorized" }) };
  }

  let provider, orderId, paymentId;
  try {
    const body = JSON.parse(event.body || "{}");
    provider = body.provider;
    orderId = body.orderId;
    paymentId = body.paymentId;
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON" }) };
  }

  try {
    if (provider === "cashfree" && orderId) {
      const res = await fetch(`${getCashfreeBaseUrl()}/orders/${encodeURIComponent(orderId)}`, {
        headers: {
          "x-api-version": "2023-08-01",
          "x-client-id": process.env.CASHFREE_APP_ID,
          "x-client-secret": process.env.CASHFREE_SECRET_KEY,
        },
      });
      const order = await res.json();
      if (!res.ok) {
        return { statusCode: 400, body: JSON.stringify({ ok: false, error: "Order lookup failed" }) };
      }

      if (order.order_status !== "PAID") {
        return {
          statusCode: 200,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ok: false, status: order.order_status }),
        };
      }

      const tags = order.order_tags || {};
      if (tags.channelId !== sessionChannelId) {
        return { statusCode: 403, body: JSON.stringify({ ok: false, error: "Channel mismatch" }) };
      }

      const result = await fulfillPayment({
        orderId: order.order_id,
        provider: "cashfree",
        channelId: tags.channelId,
        planId: tags.planId,
        amount: order.order_amount,
        currency: order.order_currency || "INR",
      });

      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: true, ...result }),
      };
    }

    if (provider === "dodo" && paymentId) {
      const res = await fetch(`${getDodoBaseUrl()}/payments/${encodeURIComponent(paymentId)}`, {
        headers: {
          Authorization: `Bearer ${process.env.DODO_API_KEY}`,
        },
      });
      const payment = await res.json();
      if (!res.ok) {
        return { statusCode: 400, body: JSON.stringify({ ok: false, error: "Dodo payment lookup failed" }) };
      }

      if (payment.status !== "succeeded") {
        return {
          statusCode: 200,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ok: false, status: payment.status }),
        };
      }

      const meta = payment.metadata || {};
      if (meta.channelId !== sessionChannelId) {
        return { statusCode: 403, body: JSON.stringify({ ok: false, error: "Channel mismatch" }) };
      }

      const result = await fulfillPayment({
        orderId: payment.payment_id,
        provider: "dodo",
        channelId: meta.channelId,
        planId: meta.planId,
        amount: payment.total_amount,
        currency: payment.currency || "USD",
      });

      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: true, ...result }),
      };
    }

    return { statusCode: 400, body: JSON.stringify({ ok: false, error: "Invalid parameters" }) };
  } catch (err) {
    console.error("verify-payment error:", err);
    return { statusCode: 500, body: JSON.stringify({ ok: false, error: "Verification failed" }) };
  }
};
