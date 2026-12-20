const { getDb, signSession, admin } = require("./_shared");

exports.handler = async (event) => {
  const code = event.queryStringParameters && event.queryStringParameters.code;
  const siteUrl = process.env.SITE_URL;

  if (!code) {
    return { statusCode: 302, headers: { Location: `${siteUrl}/?error=auth_cancelled` } };
  }

  try {
    // 1. Exchange authorization code for tokens
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${siteUrl}/api/callback`,
        grant_type: "authorization_code",
      }),
    });
    const tokens = await tokenRes.json();
    if (!tokens.access_token) {
      return { statusCode: 302, headers: { Location: `${siteUrl}/?error=token_failed` } };
    }

    // 2. Fetch YouTube Channel info
    const ytRes = await fetch(
      "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true",
      { headers: { Authorization: `Bearer ${tokens.access_token}` } }
    );
    const ytData = await ytRes.json();
    const channel = ytData.items && ytData.items[0];

    if (!channel) {
      return { statusCode: 302, headers: { Location: `${siteUrl}/?error=no_channel` } };
    }

    // 3. Fetch email
    const userRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    const userInfo = await userRes.json();

    const channelId = channel.id;
    const db = getDb();
    const docRef = db.collection("users").doc(channelId);
    const existing = await docRef.get();
    const today = new Date().toISOString().slice(0, 10);

    const baseProfile = {
      channel_id: channelId,
      channel_title: channel.snippet.title || "My Channel",
      channel_handle: channel.snippet.customUrl || channel.snippet.title,
      subscriber_count: Number(channel.statistics.subscriberCount || 0),
      email: userInfo.email || "",
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    };

    if (tokens.refresh_token) {
      baseProfile.refresh_token = tokens.refresh_token;
    }

    if (!existing.exists) {
      await docRef.set({
        ...baseProfile,
        plan: "Free Trial",
        credits: 20,
        max_credits: 20,
        daily_limit: 5,
        daily_used: 0,
        last_reset_date: today,
        total_replies: 0,
        bot_active: true,
        reply_tone: "friendly",
        spam_filter: true,
        smart_delay: true,
        special_instructions: "Always thank viewers warmly and keep replies natural and concise.",
        replied_comment_ids: [],
        recent_replies: [],
        created_at: admin.firestore.FieldValue.serverTimestamp(),
      });
    } else {
      await docRef.set(baseProfile, { merge: true });
    }

    const sessionCookie = signSession(channelId);
    return {
      statusCode: 302,
      headers: {
        Location: `${siteUrl}/?connected=1#workspace`,
        "Set-Cookie": `ar_session=${sessionCookie}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`,
      },
    };
  } catch (err) {
    console.error("OAuth callback error:", err.message);
    return { statusCode: 302, headers: { Location: `${siteUrl}/?error=server_error` } };
  }
};
