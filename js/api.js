const API_BASE = "https://api.locketcamera.com";
const FIREBASE_KEY = "AIzaSyB5dTd-xiLD5dEfWq5OpptnQtnMpE0W0u8";
const IDENTITY_URL = "https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken";
const SECURE_TOKEN_URL = "https://securetoken.googleapis.com/v1/token";
const STORAGE_BASE = "https://firebasestorage.googleapis.com/v0/b";
const IMAGE_BUCKET = "locket-img";

const KEY_HEADERS = {
  "X-Android-Package": "com.locket.Locket",
  "X-Android-Cert": "187A27D3D7364A044307F56E66230F973DCCD5B7",
};

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function readJson(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

function unwrap(body) {
  if (body && typeof body === "object") {
    if (body.result && typeof body.result === "object") return body.result;
  }
  return body;
}

export async function signIn(identifier, password) {
  const res = await fetch(`${API_BASE}/signInWithPhonePassword`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ data: { phone: identifier, password } }),
  });
  const body = await readJson(res);
  const node = unwrap(body);
  const token =
    (node && node.data && node.data.token) ||
    (body && body.data && body.data.token) ||
    (node && node.token);
  if (!token) {
    const status = (node && node.status) || res.status;
    const error = new ApiError(`server từ chối đăng nhập (status ${status})`, status, body);
    error.kind = status === 400 ? "credentials" : "server";
    throw error;
  }
  return exchangeCustomToken(token);
}

export async function exchangeCustomToken(customToken) {
  const res = await fetch(`${IDENTITY_URL}?key=${FIREBASE_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...KEY_HEADERS },
    body: JSON.stringify({ token: customToken, returnSecureToken: true }),
  });
  const body = await readJson(res);
  if (!res.ok || !body.idToken) {
    throw new ApiError(`đổi token thất bại (${res.status})`, res.status, body);
  }
  return {
    uid: body.localId,
    idToken: body.idToken,
    refreshToken: body.refreshToken,
    expiresAt: Date.now() + Number(body.expiresIn || 3600) * 1000,
  };
}

export async function refreshSession(session) {
  const res = await fetch(`${SECURE_TOKEN_URL}?key=${FIREBASE_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...KEY_HEADERS },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: session.refreshToken,
    }),
  });
  const body = await readJson(res);
  if (!res.ok || !body.id_token) {
    throw new ApiError(`refresh thất bại (${res.status})`, res.status, body);
  }
  return {
    ...session,
    idToken: body.id_token,
    refreshToken: body.refresh_token,
    expiresAt: Date.now() + Number(body.expires_in || 3600) * 1000,
  };
}

export async function sessionFromIdToken(idToken) {
  const payload = JSON.parse(atob(idToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return {
    uid: payload.user_id || payload.sub,
    idToken,
    refreshToken: null,
    expiresAt: Number(payload.exp || 0) * 1000,
  };
}

export async function call(endpoint, payload, idToken) {
  const res = await fetch(`${API_BASE}/${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ data: payload || {} }),
  });
  const body = await readJson(res);
  return { http: res.status, body };
}

export async function uploadImage(blob, idToken) {
  const path = `thumbnails/${crypto.randomUUID()}.${blob.type === "image/png" ? "png" : "jpg"}`;
  const url = `${STORAGE_BASE}/${IMAGE_BUCKET}/o?name=${encodeURIComponent(path)}&uploadType=media`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": blob.type || "image/jpeg",
    },
    body: blob,
  });
  const body = await readJson(res);
  if (!res.ok) {
    throw new ApiError(`upload thất bại (${res.status})`, res.status, body);
  }
  const token = body.downloadTokens || body.metadata?.downloadTokens;
  if (!token) {
    throw new ApiError("upload không trả download token", res.status, body);
  }
  const bucket = body.bucket || IMAGE_BUCKET;
  const name = body.name || path;
  return `${STORAGE_BASE}/${bucket}/o/${encodeURIComponent(name)}?alt=media&token=${token}`;
}


export async function sendLoginCode(phone) {
  let res;
  try {
    res = await fetch(`${API_BASE}/sendVerificationCode`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        data: {
          phone,
          operation: "sign_in",
          device_model: navigator.userAgentData?.platform || navigator.platform || "web",
          use_password_if_available: false,
        },
      }),
    });
  } catch {
    const error = new ApiError("trình duyệt không gọi được endpoint gửi SMS", 0, null);
    error.kind = "cors";
    throw error;
  }
  const body = await readJson(res);
  const node = unwrap(body) || {};
  if (body.raw || res.status >= 500) {
    const error = new ApiError(`gateway trả ${res.status}`, res.status, body);
    error.kind = "gateway";
    throw error;
  }
  if (!res.ok || (node.status && node.status !== 200)) {
    const error = new ApiError(node.error || `không gửi được mã (status ${node.status || res.status})`, node.status || res.status, body);
    error.kind = node.status === 601 ? "no_account" : "server";
    throw error;
  }
  return node;
}

export async function verifyLoginCode(phone, code) {
  const res = await fetch(`${API_BASE}/checkVerificationCode`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ data: { phone, verification_code: code } }),
  });
  const body = await readJson(res);
  const node = unwrap(body) || {};
  const token = node?.data?.token || body?.data?.token || node?.token;
  if (!token) {
    const error = new ApiError(node.error || `mã không đúng (status ${node.status || res.status})`, node.status || res.status, body);
    error.kind = "code";
    throw error;
  }
  return exchangeCustomToken(token);
}

export async function fetchFriends(uid, idToken) {
  const { body } = await call("fetchUserV2", { user_uid: uid }, idToken);
  const node = unwrap(body);
  const user = (node && node.data) || node || {};
  const friends = Array.isArray(user.friends) ? user.friends.filter((f) => typeof f === "string") : [];
  return { user, friends };
}
