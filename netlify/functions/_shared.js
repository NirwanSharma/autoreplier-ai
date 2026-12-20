const admin = require("firebase-admin");
const crypto = require("crypto");

function getDb() {
  if (!admin.apps.length) {
    let rawKey = (process.env.FIREBASE_PRIVATE_KEY || "").trim();
    if (rawKey.startsWith('"') && rawKey.endsWith('"')) {
      rawKey = rawKey.slice(1, -1);
    }
    rawKey = rawKey.replace(/\\n/g, "\n");

    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: (process.env.FIREBASE_PROJECT_ID || "").trim(),
        clientEmail: (process.env.FIREBASE_CLIENT_EMAIL || "").trim(),
        privateKey: rawKey,
      }),
    });
  }
  return admin.firestore();
}

function signSession(channelId) {
  const secret = process.env.SESSION_SECRET || "change-this-secret-key";
  const payload = Buffer.from(JSON.stringify({ cid: channelId, iat: Date.now() })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifySession(input) {
  let cookieHeader = "";
  if (typeof input === "string") {
    cookieHeader = input;
  } else if (input && typeof input === "object") {
    cookieHeader = input.cookie || input.Cookie || "";
  }
  if (!cookieHeader || typeof cookieHeader !== "string") return null;

  const match = cookieHeader.match(/(?:^|;\s*)ar_session=([^;]+)/);
  if (!match) return null;

  const [payload, sig] = match[1].split(".");
  if (!payload || !sig) return null;

  const secret = process.env.SESSION_SECRET || "change-this-secret-key";
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.cid || null;
  } catch {
    return null;
  }
}

module.exports = { getDb, signSession, verifySession, admin };
