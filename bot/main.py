import json
import os
import re
import time
from datetime import datetime, timezone

import firebase_admin
import requests
from firebase_admin import credentials, firestore
from google import genai
from google.genai import types

GOOGLE_CLIENT_ID = os.environ["GOOGLE_CLIENT_ID"].strip()
GOOGLE_CLIENT_SECRET = os.environ["GOOGLE_CLIENT_SECRET"].strip()
GEMINI_API_KEY = os.environ["GEMINI_API_KEY"].strip()

TONE_MAP = {
    "friendly": "Warm, friendly, appreciative, natural with 1 light emoji",
    "witty": "Playful, clever, lighthearted and fun",
    "hinglish": "Casual Indian Hinglish (natural Roman Hindi + English mix), warm and relatable",
    "pro": "Polite, crisp, informative, professional",
    "custom": "Follow the creator's custom instructions closely",
}


def init_db():
    if not firebase_admin._apps:
        sa_json = os.environ.get("FIREBASE_SERVICE_ACCOUNT", "").strip()
        if sa_json:
            cred_dict = json.loads(sa_json)
        else:
            cred_dict = {
                "type": "service_account",
                "project_id": os.environ["FIREBASE_PROJECT_ID"].strip(),
                "client_email": os.environ["FIREBASE_CLIENT_EMAIL"].strip(),
                "private_key": os.environ["FIREBASE_PRIVATE_KEY"].replace("\\n", "\n"),
                "token_uri": "https://oauth2.googleapis.com/token",
            }
        firebase_admin.initialize_app(credentials.Certificate(cred_dict))
    return firestore.client()


def pick_gemini_models(client):
    preferred = []
    env_model = os.environ.get("GEMINI_MODEL", "").strip()
    if env_model:
        preferred.append(env_model)

    # Auto-discover active Flash models available on your API key
    try:
        discovered = []
        for m in client.models.list():
            name = (getattr(m, "name", "") or "").replace("models/", "")
            actions = getattr(m, "supported_actions", None) or []
            if "flash" in name.lower() and "image" not in name.lower() and "audio" not in name.lower():
                if not actions or "generateContent" in actions:
                    discovered.append(name)
        # Prefer newer/lite flash models first
        discovered.sort(reverse=True)
        for d in discovered:
            if d not in preferred:
                preferred.append(d)
    except Exception:
        pass

    for fallback in ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"]:
        if fallback not in preferred:
            preferred.append(fallback)
    return preferred[:5]


def get_access_token(refresh_token: str):
    res = requests.post(
        "https://oauth2.googleapis.com/token",
        data={
            "client_id": GOOGLE_CLIENT_ID,
            "client_secret": GOOGLE_CLIENT_SECRET,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        },
        timeout=20,
    )
    if res.status_code != 200:
        return None
    return res.json().get("access_token")


def fetch_unreplied_comments(access_token: str, channel_id: str, replied_ids: set, limit: int):
    url = "https://www.googleapis.com/youtube/v3/commentThreads"
    params = {
        "part": "snippet,replies",
        "allThreadsRelatedToChannelId": channel_id,
        "maxResults": 30,
        "order": "time",
        "textFormat": "plainText",
    }
    res = requests.get(
        url,
        headers={"Authorization": f"Bearer {access_token}"},
        params=params,
        timeout=20,
    )
    if res.status_code != 200:
        print(f"YouTube list error for channel {channel_id[:6]}***: HTTP {res.status_code}")
        return []

    pending = []
    for item in res.json().get("items", []):
        top = item.get("snippet", {}).get("topLevelComment", {})
        comment_id = top.get("id")
        snippet = top.get("snippet", {})
        author_cid = snippet.get("authorChannelId", {}).get("value", "")

        if not comment_id or author_cid == channel_id or comment_id in replied_ids:
            continue

        existing_replies = item.get("replies", {}).get("comments", [])
        already_replied = any(
            r.get("snippet", {}).get("authorChannelId", {}).get("value") == channel_id
            for r in existing_replies
        )
        if already_replied:
            continue

        pending.append({
            "id": comment_id,
            "author": snippet.get("authorDisplayName", "Viewer"),
            "text": (snippet.get("textDisplay") or "")[:400],
        })
        if len(pending) >= limit:
            break

    return pending


def parse_json_array(raw_text: str):
    cleaned = (raw_text or "").strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        data = json.loads(cleaned)
        return data if isinstance(data, list) else []
    except Exception:
        match = re.search(r"\[.*\]", cleaned, re.S)
        if match:
            try:
                return json.loads(match.group(0))
            except Exception:
                return []
        return []


def generate_batch_replies(client, models_list, comments, tone_key, custom_instructions, spam_filter):
    tone_desc = TONE_MAP.get(tone_key, TONE_MAP["friendly"])
    prompt = f"""
You are replying to YouTube comments as the channel creator.
Tone style: {tone_desc}
Creator special instructions: {custom_instructions}
Spam filter enabled: {spam_filter}

Rules:
- Keep every reply short (1 to 2 sentences), human, and directly relevant to the viewer's comment.
- Never mention you are an AI or bot.
- If Spam filter is True and a comment is clearly crypto/scam/bot spam or abusive hate, set "is_spam": true and "reply": "".
- Return ONLY a valid JSON array matching the input comment IDs:
  [{{"id": "...", "is_spam": false, "reply": "..."}}]

Comments:
{json.dumps(comments, ensure_ascii=False)}
"""
    for model_name in models_list:
        try:
            response = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(response_mime_type="application/json"),
            )
            parsed = parse_json_array(response.text)
            if parsed:
                print(f"AI generated {len(parsed)} replies using {model_name}")
                return parsed
        except Exception as e:
            print(f"Model {model_name} skipped: {type(e).__name__}")
            continue
    return []


def post_youtube_reply(access_token: str, parent_id: str, reply_text: str) -> bool:
    res = requests.post(
        "https://www.googleapis.com/youtube/v3/comments?part=snippet",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
        },
        json={"snippet": {"parentId": parent_id, "textOriginal": reply_text}},
        timeout=20,
    )
    if res.status_code not in (200, 201):
        print(f"Reply post failed: HTTP {res.status_code}")
        return False
    return True


def run():
    db = init_db()
    ai_client = genai.Client(api_key=GEMINI_API_KEY)
    models_list = pick_gemini_models(ai_client)
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    users_query = db.collection("users").where("bot_active", "==", True).stream()

    for doc in users_query:
        user = doc.to_dict()
        channel_id = doc.id
        credits = int(user.get("credits", 0))
        daily_limit = int(user.get("daily_limit", 5))
        daily_used = int(user.get("daily_used", 0))
        last_reset = user.get("last_reset_date", "")

        if last_reset != today:
            daily_used = 0
            doc.reference.update({"daily_used": 0, "last_reset_date": today})

        remaining_today = min(credits, daily_limit - daily_used, 15)
        if remaining_today <= 0:
            print(f"Channel {channel_id[:6]}***: no credits or daily cap reached.")
            continue

        refresh_token = user.get("refresh_token")
        if not refresh_token:
            print(f"Channel {channel_id[:6]}***: missing refresh_token.")
            continue

        access_token = get_access_token(refresh_token)
        if not access_token:
            print(f"Channel {channel_id[:6]}***: token refresh failed.")
            continue

        replied_list = list(user.get("replied_comment_ids", []))
        pending = fetch_unreplied_comments(access_token, channel_id, set(replied_list), remaining_today)
        if not pending:
            print(f"Channel {channel_id[:6]}***: no new unreplied comments.")
            continue

        ai_results = generate_batch_replies(
            ai_client,
            models_list,
            pending,
            user.get("reply_tone", "friendly"),
            user.get("special_instructions", ""),
            user.get("spam_filter", True),
        )

        comment_lookup = {c["id"]: c for c in pending}
        recent_replies = list(user.get("recent_replies", []))
        posted_count = 0

        for res_item in ai_results:
            cid = res_item.get("id")
            if cid not in comment_lookup:
                continue

            orig = comment_lookup[cid]
            if res_item.get("is_spam"):
                replied_list.append(cid)
                recent_replies.insert(0, {
                    "type": "spam",
                    "author": orig["author"],
                    "comment": orig["text"][:90],
                    "time": datetime.now(timezone.utc).strftime("%H:%M UTC"),
                })
                continue

            reply_text = (res_item.get("reply") or "").strip()
            if not reply_text:
                continue

            if post_youtube_reply(access_token, cid, reply_text):
                posted_count += 1
                replied_list.append(cid)
                recent_replies.insert(0, {
                    "type": "reply",
                    "author": orig["author"],
                    "comment": orig["text"][:140],
                    "reply": reply_text[:220],
                    "time": datetime.now(timezone.utc).strftime("%H:%M UTC"),
                })
                if user.get("smart_delay", True):
                    time.sleep(5)

        doc.reference.update({
            "credits": max(0, credits - posted_count),
            "daily_used": daily_used + posted_count,
            "total_replies": int(user.get("total_replies", 0)) + posted_count,
            "replied_comment_ids": replied_list[-100:],
            "recent_replies": recent_replies[:10],
        })
        print(f"Channel {channel_id[:6]}***: posted {posted_count} replies.")
        time.sleep(3)


if __name__ == "__main__":
    run()
