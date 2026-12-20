const { getDb, verifySession } = require("./_shared");

exports.handler = async (event) => {
  const channelId = verifySession(event.headers);
  if (!channelId) {
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ loggedIn: false }),
    };
  }

  try {
    const db = getDb();
    const doc = await db.collection("users").doc(channelId).get();
    if (!doc.exists) {
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loggedIn: false }),
      };
    }

    const d = doc.data();
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        loggedIn: true,
        channel_title: d.channel_title,
        channel_handle: d.channel_handle,
        plan: d.plan || "Free Trial",
        credits: d.credits || 0,
        max_credits: d.max_credits || 20,
        daily_limit: d.daily_limit || 5,
        daily_used: d.daily_used || 0,
        total_replies: d.total_replies || 0,
        bot_active: Boolean(d.bot_active),
        reply_tone: d.reply_tone || "friendly",
        spam_filter: d.spam_filter !== false,
        smart_delay: d.smart_delay !== false,
        special_instructions: d.special_instructions || "",
        recent_replies: Array.isArray(d.recent_replies) ? d.recent_replies.slice(0, 6) : [],
      }),
    };
  } catch (err) {
    console.error("user-me error:", err);
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: err.message || "Server error" }),
    };
  }
};
