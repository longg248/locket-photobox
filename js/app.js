import {
  ApiError,
  call,
  fetchFriends,
  refreshSession,
  sendLoginCode,
  sessionFromIdToken,
  signIn,
  uploadImage,
  verifyLoginCode,
} from "./api.js";

const SESSION_KEY = "locket.photobox.session";
const SIZE = 1080;

const state = {
  session: null,
  source: null,
  filter: "none",
  frame: "none",
  friends: [],
  selected: new Set(),
  stream: null,
  busy: false,
};

const el = (id) => document.getElementById(id);

const FILTERS = [
  { id: "none", name: "Gốc", css: "none" },
  { id: "warm", name: "Ấm", css: "saturate(1.15) sepia(0.18) contrast(1.03)" },
  { id: "cool", name: "Lạnh", css: "saturate(1.05) hue-rotate(-8deg) brightness(1.02)" },
  { id: "mono", name: "Đen trắng", css: "grayscale(1) contrast(1.08)" },
  { id: "film", name: "Film", css: "sepia(0.35) contrast(1.12) saturate(0.9) brightness(1.03)" },
];

const FRAMES = [
  { id: "none", name: "Không", draw() {} },
  {
    id: "white",
    name: "Viền trắng",
    draw(ctx) {
      const b = Math.round(SIZE * 0.035);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, SIZE, b);
      ctx.fillRect(0, SIZE - b, SIZE, b);
      ctx.fillRect(0, 0, b, SIZE);
      ctx.fillRect(SIZE - b, 0, b, SIZE);
    },
  },
  {
    id: "black",
    name: "Viền đen",
    draw(ctx) {
      const b = Math.round(SIZE * 0.035);
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, SIZE, b);
      ctx.fillRect(0, SIZE - b, SIZE, b);
      ctx.fillRect(0, 0, b, SIZE);
      ctx.fillRect(SIZE - b, 0, b, SIZE);
    },
  },
  {
    id: "gold",
    name: "Viền vàng",
    draw(ctx) {
      const g = ctx.createLinearGradient(0, 0, SIZE, SIZE);
      g.addColorStop(0, "#f6e3a1");
      g.addColorStop(0.5, "#e8c56a");
      g.addColorStop(1, "#b8912f");
      const b = Math.round(SIZE * 0.04);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, SIZE, b);
      ctx.fillRect(0, SIZE - b, SIZE, b);
      ctx.fillRect(0, 0, b, SIZE);
      ctx.fillRect(SIZE - b, 0, b, SIZE);
    },
  },
  {
    id: "film",
    name: "Film",
    draw(ctx) {
      const bar = Math.round(SIZE * 0.11);
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, SIZE, bar);
      ctx.fillRect(0, SIZE - bar, SIZE, bar);
      ctx.fillStyle = "#141414";
      const holeW = SIZE * 0.045;
      const holeH = bar * 0.42;
      const gap = (SIZE - 8 * holeW) / 9;
      for (let i = 0; i < 8; i += 1) {
        const x = gap + i * (holeW + gap);
        roundRect(ctx, x, bar * 0.2, holeW, holeH, 6);
        roundRect(ctx, x, SIZE - bar * 0.2 - holeH, holeW, holeH, 6);
      }
    },
  },
  {
    id: "vignette",
    name: "Vignette",
    draw(ctx) {
      const g = ctx.createRadialGradient(SIZE / 2, SIZE / 2, SIZE * 0.25, SIZE / 2, SIZE / 2, SIZE * 0.72);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(1, "rgba(0,0,0,0.72)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, SIZE, SIZE);
    },
  },
];

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fill();
}

function log(message, data) {
  const line = data === undefined ? message : `${message} ${JSON.stringify(data)}`;
  el("log").textContent = `${new Date().toLocaleTimeString()}  ${line}\n${el("log").textContent}`.slice(0, 4000);
}

function saveSession(session) {
  if (!session) {
    localStorage.removeItem(SESSION_KEY);
    return;
  }
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  state.session = session;
}

function loadSession() {
  const raw = localStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function describeLoginError(error) {
  const raw = error.body ? JSON.stringify(error.body).slice(0, 160) : "";
  if (error.kind === "credentials") {
    return `Server từ chối tài khoản/mật khẩu (status 400). Tài khoản tạo bằng Google thường CHƯA có mật khẩu Locket — hãy đặt mật khẩu trong app chính thức, hoặc dán idToken. ${raw}`;
  }
  if (error.kind === "cors") {
    return "Trình duyệt không gửi được SMS (endpoint chặn CORS). Chạy trên máy: python locket_cli.py sms --phone <số> --send — rồi nhập mã ở đây để hoàn tất.";
  }
  if (error.kind === "gateway") {
    return `Gateway Locket trả ${error.status} — thường do rate limit, chờ vài phút rồi thử lại. ${raw}`;
  }
  if (error.kind === "no_account") {
    return `Số điện thoại này chưa có tài khoản Locket. ${raw}`;
  }
  if (error.kind === "code") {
    return `Mã không đúng hoặc đã hết hạn. ${raw}`;
  }
  if (error.kind === "server") {
    return `${error.message}. ${raw}`;
  }
  return `${error.message || error}`;
}

async function ensureToken() {
  if (!state.session) throw new ApiError("chưa đăng nhập", 401, null);
  if (state.session.expiresAt - 60000 < Date.now() && state.session.refreshToken) {
    saveSession(await refreshSession(state.session));
  }
  return state.session.idToken;
}

function showMain() {
  el("screen-login").hidden = true;
  el("screen-main").hidden = false;
  const uid = state.session?.uid || "?";
  el("uid-chip").textContent = uid.length > 18 ? `${uid.slice(0, 8)}…${uid.slice(-6)}` : uid;
  el("uid-chip").title = uid;
  compose();
}

function showLogin(message) {
  el("screen-main").hidden = true;
  el("screen-login").hidden = false;
  if (message) {
    el("login-error").textContent = message;
    el("login-error").hidden = false;
  }
}

function renderChips(container, items, activeId, onPick) {
  container.replaceChildren();
  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.name;
    button.setAttribute("aria-pressed", String(item.id === activeId));
    button.addEventListener("click", () => onPick(item.id));
    container.append(button);
  }
}

function compose() {
  const canvas = el("canvas");
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.fillStyle = "#0d0d0d";
  ctx.fillRect(0, 0, SIZE, SIZE);

  const filter = FILTERS.find((f) => f.id === state.filter) || FILTERS[0];
  const source = state.source;
  if (source) {
    const iw = source.width || source.videoWidth || 0;
    const ih = source.height || source.videoHeight || 0;
    if (iw && ih) {
      const scale = Math.max(SIZE / iw, SIZE / ih);
      const w = iw * scale;
      const h = ih * scale;
      ctx.filter = filter.css;
      ctx.drawImage(source, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
      ctx.filter = "none";
    }
  }

  const frame = FRAMES.find((f) => f.id === state.frame) || FRAMES[0];
  frame.draw(ctx, SIZE);

  const caption = el("caption-input").value.trim();
  if (caption && el("caption-toggle").checked) {
    const barHeight = Math.round(SIZE * 0.13);
    const top = SIZE - barHeight;
    const grad = ctx.createLinearGradient(0, top, 0, SIZE);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(0,0,0,0.72)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, top, SIZE, barHeight);

    let size = Math.round(SIZE * 0.072);
    ctx.font = `${size}px Anton, Inter, sans-serif`;
    while (ctx.measureText(caption).width > SIZE * 0.86 && size > 28) {
      size -= 4;
      ctx.font = `${size}px Anton, Inter, sans-serif`;
    }
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(caption, SIZE / 2, SIZE - barHeight / 2, SIZE * 0.9);
  }
  ctx.restore();
}

async function startCamera() {
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 1440 }, height: { ideal: 1440 } },
      audio: false,
    });
    const video = el("video");
    video.srcObject = state.stream;
    await video.play();
    el("camera-btn").textContent = "Tắt camera";
    log("camera bật");
  } catch (error) {
    log("không mở được camera", { message: error.message });
  }
}

function stopCamera() {
  state.stream?.getTracks().forEach((track) => track.stop());
  state.stream = null;
  el("video").srcObject = null;
  el("camera-btn").textContent = "Bật camera";
}

function shoot() {
  const video = el("video");
  if (!state.stream || !video.videoWidth) {
    log("camera chưa sẵn sàng");
    return;
  }
  const shot = document.createElement("canvas");
  shot.width = video.videoWidth;
  shot.height = video.videoHeight;
  shot.getContext("2d").drawImage(video, 0, 0);
  state.source = shot;
  compose();
  log("đã chụp", { w: shot.width, h: shot.height });
}

async function loadFile(file) {
  if (!file) return;
  try {
    const bitmap = await createImageBitmap(file);
    state.source = bitmap;
    compose();
    log("đã nạp ảnh", { name: file.name, w: bitmap.width, h: bitmap.height });
  } catch (error) {
    log("không đọc được ảnh", { message: error.message });
  }
}

async function loadFriends() {
  if (!state.session) return;
  try {
    const token = await ensureToken();
    const { user, friends } = await fetchFriends(state.session.uid, token);
    state.friends = friends;
    state.selected = new Set(friends);
    renderFriends(user);
    log("bạn bè", { count: friends.length });
  } catch (error) {
    log("không tải được bạn bè", { message: error.message, body: error.body });
  }
}

function renderFriends(user) {
  const list = el("friends-list");
  list.replaceChildren();
  if (!state.friends.length) {
    const li = document.createElement("li");
    li.textContent = "Không có bạn bè (hoặc API trả về rỗng).";
    list.append(li);
    return;
  }
  for (const uid of state.friends) {
    const li = document.createElement("li");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = state.selected.has(uid);
    box.addEventListener("change", () => {
      if (box.checked) state.selected.add(uid);
      else state.selected.delete(uid);
    });
    const label = document.createElement("span");
    label.textContent = uid;
    label.title = uid;
    li.append(box, label);
    list.append(li);
  }
  el("post-status").textContent = `${state.selected.size}/${state.friends.length} người nhận`;
}

async function post() {
  if (state.busy) return;
  if (!state.source) {
    el("post-status").textContent = "Chưa có ảnh — chụp hoặc chọn ảnh trước.";
    return;
  }
  if (!state.selected.size) {
    el("post-status").textContent = "Chọn ít nhất một người nhận.";
    return;
  }
  state.busy = true;
  el("post-btn").disabled = true;
  try {
    el("post-status").textContent = "Đang tạo ảnh...";
    const blob = await new Promise((resolve) => el("canvas").toBlob(resolve, "image/jpeg", 0.92));
    const token = await ensureToken();

    el("post-status").textContent = "Đang tải ảnh lên...";
    const thumbnailUrl = await uploadImage(blob, token);
    log("uploaded", { bytes: blob.size, url: thumbnailUrl.slice(0, 90) });

    el("post-status").textContent = "Đang đăng...";
    const payload = {
      thumbnail_url: thumbnailUrl,
      caption: el("caption-input").value.trim(),
      recipients: [...state.selected],
      overlays: [],
    };
    const res = await call("postMomentV2", payload, token);
    log("postMomentV2", res);
    el("post-status").textContent = res.http === 200 ? "Đã đăng." : `Server trả ${res.http} — xem log.`;
  } catch (error) {
    log("đăng thất bại", { message: error.message, status: error.status, body: error.body });
    el("post-status").textContent = `Lỗi: ${error.message}`;
  } finally {
    state.busy = false;
    el("post-btn").disabled = false;
  }
}

function download() {
  const link = document.createElement("a");
  link.download = `locket-${Date.now()}.png`;
  link.href = el("canvas").toDataURL("image/png");
  link.click();
}

async function sendApiConsole() {
  const endpoint = el("api-endpoint").value.trim();
  if (!endpoint) return;
  let payload = {};
  try {
    payload = JSON.parse(el("api-body").value || "{}");
  } catch (error) {
    el("api-out").textContent = `JSON lỗi: ${error.message}`;
    return;
  }
  try {
    const token = await ensureToken();
    const res = await call(endpoint, payload, token);
    el("api-out").textContent = JSON.stringify(res, null, 2).slice(0, 4000);
  } catch (error) {
    el("api-out").textContent = `Lỗi: ${error.message}`;
  }
}

function wire() {
  el("login-btn").addEventListener("click", async () => {
    const identifier = el("login-id").value.trim();
    const password = el("login-pw").value;
    if (!identifier || !password) return;
    el("login-error").hidden = true;
    el("login-btn").disabled = true;
    try {
      saveSession(await signIn(identifier, password));
      el("login-pw").value = "";
      showMain();
    } catch (error) {
      el("login-error").textContent = describeLoginError(error);
      el("login-error").hidden = false;
    } finally {
      el("login-btn").disabled = false;
    }
  });

  const selectTab = (which) => {
    const sms = which === "sms";
    el("tab-sms").classList.toggle("active", sms);
    el("tab-pw").classList.toggle("active", !sms);
    el("pane-sms").hidden = !sms;
    el("pane-pw").hidden = sms;
    el("login-error").hidden = true;
  };
  el("tab-sms").addEventListener("click", () => selectTab("sms"));
  el("tab-pw").addEventListener("click", () => selectTab("pw"));

  el("sms-send").addEventListener("click", async () => {
    const phone = el("sms-phone").value.trim();
    if (!phone) return;
    el("login-error").hidden = true;
    el("sms-send").disabled = true;
    try {
      await sendLoginCode(phone);
      el("sms-step2").hidden = false;
      el("sms-code").focus();
    } catch (error) {
      el("login-error").textContent = describeLoginError(error);
      el("login-error").hidden = false;
    } finally {
      el("sms-send").disabled = false;
    }
  });

  el("sms-verify").addEventListener("click", async () => {
    const phone = el("sms-phone").value.trim();
    const code = el("sms-code").value.trim();
    if (!phone || !code) return;
    el("login-error").hidden = true;
    el("sms-verify").disabled = true;
    try {
      saveSession(await verifyLoginCode(phone, code));
      el("sms-code").value = "";
      el("sms-step2").hidden = true;
      showMain();
    } catch (error) {
      el("login-error").textContent = describeLoginError(error);
      el("login-error").hidden = false;
    } finally {
      el("sms-verify").disabled = false;
    }
  });

  el("token-btn").addEventListener("click", async () => {
    const raw = el("token-input").value.trim();
    if (!raw) return;
    try {
      saveSession(await sessionFromIdToken(raw));
      showMain();
    } catch (error) {
      el("login-error").textContent = `Token không hợp lệ: ${error.message}`;
      el("login-error").hidden = false;
    }
  });

  el("logout-btn").addEventListener("click", () => {
    stopCamera();
    saveSession(null);
    showLogin();
  });

  const pickFilter = (id) => {
    state.filter = id;
    renderChips(el("filter-list"), FILTERS, id, pickFilter);
    compose();
  };
  const pickFrame = (id) => {
    state.frame = id;
    renderChips(el("frame-list"), FRAMES, id, pickFrame);
    compose();
  };
  renderChips(el("filter-list"), FILTERS, state.filter, pickFilter);
  renderChips(el("frame-list"), FRAMES, state.frame, pickFrame);

  el("shoot-btn").addEventListener("click", shoot);
  el("camera-btn").addEventListener("click", () => (state.stream ? stopCamera() : startCamera()));
  el("file-input").addEventListener("change", (event) => loadFile(event.target.files?.[0]));
  el("caption-input").addEventListener("input", compose);
  el("caption-toggle").addEventListener("change", compose);

  el("friends-btn").addEventListener("click", loadFriends);
  el("friends-all").addEventListener("click", () => {
    state.selected = new Set(state.friends);
    renderFriends();
    compose();
  });

  el("post-btn").addEventListener("click", post);
  el("download-btn").addEventListener("click", download);
  el("api-send").addEventListener("click", sendApiConsole);
}

async function boot() {
  wire();
  document.fonts?.ready?.then(compose);
  const session = loadSession();
  if (session?.idToken) {
    state.session = session;
    showMain();
  } else {
    showLogin();
  }
}

boot();
