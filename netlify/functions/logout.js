const { getDb, verifySession, admin } = require("./_shared");

exports.handler = async (event) => {
  const channelId = verifySession(event.headers);
  let removeAccount = false;

  try {
    const body = event.body ? JSON.parse(event.body) : {};
    removeAccount = Boolean(body.remove);
  } catch {
    removeAccount = false;
  }

  if (removeAccount && channelId) {
    try {
      const db = getDb();
      const docRef = db.collection("users").doc(channelId);
      const doc = await docRef.get();

      if (doc.exists) {
        const token = doc.data().refresh_token;
        // Best-effort token revoke on Google's side
        if (token) {
          await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
          }).catch(() => {});
        }

        // Bot stop + token delete (credits safe rahenge agar dubara connect karein)
        await docRef.update({
          bot_active: false,
          refresh_token: admin.firestore.FieldValue.delete(),
          updated_at: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    } catch (err) {
      console.error("Disconnect error:", err.message);
    }
  }

  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": "ar_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
    },
    body: JSON.stringify({ ok: true }),
  };
};
