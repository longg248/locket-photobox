#!/usr/bin/env python3
"""Locket companion CLI: local session + direct API calls (no root, no APK patch)."""

import argparse
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API_BASE = "https://api.locketcamera.com"
FIREBASE_KEY = "AIzaSyB5dTd-xiLD5dEfWq5OpptnQtnMpE0W0u8"
IDENTITY_URL = "https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken"
SECURE_TOKEN_URL = "https://securetoken.googleapis.com/v1/token"
ANDROID_HEADERS = {
    "X-Android-Package": "com.locket.Locket",
    "X-Android-Cert": "187A27D3D7364A044307F56E66230F973DCCD5B7",
}
SESSION_PATH = os.path.join(os.path.expanduser("~"), ".locket_session.json")


class LocketError(RuntimeError):
    pass


def _request(method, url, body=None, headers=None, form=False, timeout=40):
    data = None
    hdrs = {"Accept": "application/json", "Accept-Language": "en-US"}
    if headers:
        hdrs.update(headers)
    if body is not None:
        if form:
            data = urllib.parse.urlencode(body).encode()
            hdrs["Content-Type"] = "application/x-www-form-urlencoded"
        else:
            data = json.dumps(body).encode()
            hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
            return resp.status, (json.loads(raw) if raw.strip() else {})
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            payload = json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            payload = {"raw": raw}
        return exc.code, payload
    except urllib.error.URLError as exc:
        raise LocketError(f"network error: {exc.reason}") from exc


def api_post(endpoint, payload, id_token=None):
    headers = {}
    if id_token:
        headers["Authorization"] = f"Bearer {id_token}"
    status, data = _request("POST", f"{API_BASE}/{endpoint}", {"data": payload}, headers)
    return status, data


def sign_in_with_custom_token(custom_token):
    status, data = _request(
        "POST",
        f"{IDENTITY_URL}?key={FIREBASE_KEY}",
        {"token": custom_token, "returnSecureToken": True},
        ANDROID_HEADERS,
    )
    if status != 200 or "idToken" not in data:
        raise LocketError(f"token exchange failed ({status}): {json.dumps(data, ensure_ascii=False)}")
    return data


def refresh_session(session):
    status, data = _request(
        "POST",
        f"{SECURE_TOKEN_URL}?key={FIREBASE_KEY}",
        {"grant_type": "refresh_token", "refresh_token": session["refreshToken"]},
        ANDROID_HEADERS,
        form=True,
    )
    if status != 200 or "id_token" not in data:
        raise LocketError(f"refresh failed ({status}): {json.dumps(data, ensure_ascii=False)}")
    session.update(
        idToken=data["id_token"],
        refreshToken=data["refresh_token"],
        expiresAt=time.time() + int(data.get("expires_in", 3600)),
    )
    save_session(session)
    return session


def save_session(session):
    with open(SESSION_PATH, "w", encoding="utf-8") as fh:
        json.dump(session, fh)
    try:
        os.chmod(SESSION_PATH, 0o600)
    except OSError:
        pass


def load_session():
    if not os.path.exists(SESSION_PATH):
        raise LocketError("no session; run: login")
    with open(SESSION_PATH, encoding="utf-8") as fh:
        return json.load(fh)


def valid_session():
    session = load_session()
    if session.get("expiresAt", 0) - 60 < time.time():
        session = refresh_session(session)
    return session


def decode_jwt(token):
    payload = token.split(".")[1]
    payload += "=" * (-len(payload) % 4)
    return json.loads(base64.urlsafe_b64decode(payload))


def find_token(data):
    for node in (data, data.get("result"), data.get("data"), (data.get("result") or {}).get("data")):
        if isinstance(node, dict) and node.get("token"):
            return node["token"]
    return None


def cmd_login(args):
    status, data = api_post("signInWithPhonePassword", {"phone": args.phone, "password": args.password})
    if args.debug:
        print(json.dumps({"http": status, "body": data}, indent=2, ensure_ascii=False), file=sys.stderr)
    token = find_token(data)
    if not token:
        print(f"login rejected by server (http {status}): {json.dumps(data, ensure_ascii=False)}", file=sys.stderr)
        print("status 400 = server refused these credentials / identifier; 401 malformed request.", file=sys.stderr)
        print("use the exact value the official app sends (phone in E.164, or the email if that is what you type there).",
              file=sys.stderr)
        return 1
    fb = sign_in_with_custom_token(token)
    session = {
        "uid": fb["localId"],
        "idToken": fb["idToken"],
        "refreshToken": fb["refreshToken"],
        "expiresAt": time.time() + int(fb.get("expiresIn", 3600)),
        "account": args.phone,
    }
    save_session(session)
    print(f"ok uid={session['uid']}")
    print(f"session: {SESSION_PATH}")
    return 0


def cmd_whoami(args):
    session = valid_session()
    claims = decode_jwt(session["idToken"])
    print(json.dumps({
        "uid": session["uid"],
        "account": session.get("account"),
        "aud": claims.get("aud"),
        "expires_in_s": int(claims.get("exp", 0) - time.time()),
        "session_file": SESSION_PATH,
    }, indent=2))
    return 0


def cmd_token(args):
    session = valid_session()
    print(session["idToken"])
    return 0


def cmd_api(args):
    session = valid_session()
    payload = json.loads(args.json) if args.json else {}
    status, data = api_post(args.endpoint, payload, session["idToken"])
    print(json.dumps({"http": status, "body": data}, indent=2, ensure_ascii=False))
    return 0 if status == 200 else 1


def cmd_sms(args):
    status, data = api_post(
        "sendVerificationCode",
        {
            "phone": args.phone,
            "operation": "sign_in",
            "device_model": "cli",
            "use_password_if_available": False,
        },
    )
    node = data.get("result") or data
    code_status = node.get("status")
    if status != 200 or code_status not in (None, 200):
        print(f"send failed ({code_status}): {json.dumps(node, ensure_ascii=False)}", file=sys.stderr)
        if not node.get("status"):
            print("hint: 502 usually means the SMS gateway is rate limited; wait a few minutes.", file=sys.stderr)
        return 1
    print(f"code sent to {args.phone}")
    if args.send:
        return 0

    code = input("6-digit code from the SMS: ").strip()
    status, data = api_post("checkVerificationCode", {"phone": args.phone, "verification_code": code})
    token = find_token(data)
    if not token:
        print(f"invalid code: {json.dumps(data, ensure_ascii=False)}", file=sys.stderr)
        return 1
    fb = sign_in_with_custom_token(token)
    session = {
        "uid": fb["localId"],
        "idToken": fb["idToken"],
        "refreshToken": fb["refreshToken"],
        "expiresAt": time.time() + int(fb.get("expiresIn", 3600)),
        "account": args.phone,
    }
    save_session(session)
    print(f"ok uid={session['uid']}")
    print(f"session: {SESSION_PATH}")
    return 0


def cmd_logout(args):
    if os.path.exists(SESSION_PATH):
        os.remove(SESSION_PATH)
    print("session removed")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(prog="locket_cli", description="Local Locket session + API client")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_login = sub.add_parser("login", help="sign in with the account identifier + password")
    p_login.add_argument("--phone", required=True, help="phone (E.164) or email used in the official app")
    p_login.add_argument("--password", required=True)
    p_login.add_argument("--debug", action="store_true")
    p_login.set_defaults(func=cmd_login)

    p_sms = sub.add_parser("sms", help="sign in with an SMS code (no password needed)")
    p_sms.add_argument("--phone", required=True, help="phone in E.164, e.g. +849xxxxxxxx")
    p_sms.add_argument("--send", action="store_true", help="only send the code, do not prompt for it")
    p_sms.set_defaults(func=cmd_sms)

    p_who = sub.add_parser("whoami", help="show the cached session")
    p_who.set_defaults(func=cmd_whoami)

    p_tok = sub.add_parser("token", help="print a valid Firebase idToken")
    p_tok.set_defaults(func=cmd_token)

    p_api = sub.add_parser("api", help="POST /<endpoint> with the session token")
    p_api.add_argument("endpoint")
    p_api.add_argument("json", nargs="?", default="{}")
    p_api.set_defaults(func=cmd_api)

    p_out = sub.add_parser("logout", help="delete the cached session")
    p_out.set_defaults(func=cmd_logout)

    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except LocketError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
