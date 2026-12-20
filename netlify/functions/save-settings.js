const { getDb, verifySession } = require("./_shared");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: "Method Not Allowed" };
  }

  const channelId = verifySession(event.headers.cookie);
  if (!channelId) {
    return { statusCode: 401, body: JSON.stringify({ error: "Not connected" }) };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const allowedTones = ["friendly", "witty", "hinglish", "pro", "custom"];
    const updates = {};

    if (typeof body.bot_active === "boolean") updates.bot_active = body.bot_active;
    if (typeof body.spam_filter === "boolean") updates.spam_filter = body.spam_filter;
    if (typeof body.smart_delay === "boolean") updates.smart_delay = body.smart_delay;
    if (allowedTones.includes(body.reply_tone)) updates.reply_tone = body.reply_tone;
    if (typeof body.special_instructions === "string") {
      updates.special_instructions = body.special_instructions.slice(0, 300);
    }

    if (Object.keys(updates).length === 0) {
      return { statusCode: 400, body: JSON.stringify({ error: "No valid fields" }) };
    }

    const db = getDb();
    await db.collection("users").doc(channelId).update(updates);

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok: true }),
    };
  } catch (err) {
    console.error("save-settings error:", err.message);
    return { statusCode: 500, body: JSON.stringify({ error: "Update failed" }) };
  }
};
