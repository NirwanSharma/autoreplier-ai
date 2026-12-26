const { getDb, verifySession } = require("./_shared");
const { PLANS, getDodoBaseUrl, getDodoProductId } = require("./_payment");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const channelId = verifySession(event.headers);
  if (!channelId) {
    return { statusCode: 401, body: JSON.stringify({ error: "LOGIN_REQUIRED" }) };
  }

  let planId;
  try {
    const body = JSON.parse(event.body || "{}");
    planId = body.planId;
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON" }) };
  }

  const plan = PLANS[planId];
  const productId = getDodoProductId(planId);
  if (!plan || !productId) {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid plan or missing Dodo product ID" }) };
  }

  try {
    const db = getDb();
    const userDoc = await db.collection("users").doc(channelId).get();
    const user = userDoc.exists ? userDoc.data() : {};
    const siteUrl = (process.env.SITE_URL || "https://autoreplierai.netlify.app").replace(/\/$/, "");

    const payload = {
      product_cart: [{ product_id: productId, quantity: 1 }],
      return_url: `${siteUrl}/?payment=check&provider=dodo`,
      metadata: {
        channelId: String(channelId),
        planId: String(plan.id),
      },
    };

    if (user.email) {
      payload.customer = {
        email: user.email,
        name: (user.channel_title || "YouTube Creator").slice(0, 60),
      };
    }

    const dodoRes = await fetch(`${getDodoBaseUrl()}/checkouts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.DODO_API_KEY}`,
      },
      body: JSON.stringify(payload),
    });

    const data = await dodoRes.json();
    if (!dodoRes.ok || !data.checkout_url) {
      console.error("Dodo checkout error:", data);
      return {
        statusCode: 500,
        body: JSON.stringify({ error: data.message || "Dodo checkout creation failed" }),
      };
    }

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        checkoutUrl: data.checkout_url,
        sessionId: data.session_id,
      }),
    };
  } catch (err) {
    console.error("create-dodo-checkout error:", err);
    return { statusCode: 500, body: JSON.stringify({ error: "Server error" }) };
  }
};
