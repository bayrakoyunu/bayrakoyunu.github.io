const FIREBASE_CONFIG = {
  apiKey: "AIzaSyA2dE6bzlQm80oLH6sf6HFLbzs3dqlQABM",
  authDomain: "bayrak-oyun.firebaseapp.com",
  databaseURL: "https://bayrak-oyun-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "bayrak-oyun",
  storageBucket: "bayrak-oyun.firebasestorage.app",
  messagingSenderId: "773653154040",
  appId: "1:773653154040:web:7934be36a2456bc20ad30d"
};
const ROOM_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const VS_SYNC_LEAD_MS = 350;
const VS_DUEL_WINDOW_MS = 400;
const VS_STALE_ROOM_MS = 3 * 60 * 60 * 1000;
const VS_MAX_ACTIVE_ROOMS = 25;
const VS_ROOM_CREATE_COOLDOWN_MS = 15000;
const VS_ROOM_COOLDOWN_KEY = "bayrak_vs_create_cd_v1";
const REST_FALLBACK_DELAY_MS = 4500;
const REST_HEARTBEAT_MS = 25000;
const REST_POLL_IDLE_MS = 10000;
const REST_POLL_CHAT_MS = 3000;
const VS_CHAT_ROOM_SALT = "bayrak_chat_v1:";
const VS_CHAT_ROOM_HASHES = new Set([
  "93f9051d6892ce5370a3d13453ad75753afbdd28226ba9d32ce4809f05cd5694",
  "b48d16fcc889040eab3806c4ed0715f9c84be507978e68633084fc8550048868",
  "35bdfa84bbd993f09ade43a5e182e454ce2722a67350b42516b4db264e5e6653"
]);
const VS_CHAT_ROOM_FALLBACK_HASHES = new Set([
  "983beab1f2fa8b7d",
  "953e248f2f260613",
  "dee6a9eff7754133"
]);
const VS_MODE_INFO = {
  duel: {
    label: "İlk Bilen",
    desc: "İlk doğru yazan +1 puan alır ve direkt sonraki tura geçer."
  },
  kahoot: {
    label: "Kahoot",
    desc: "İkiniz de cevaplarsınız; hızına göre 500–1000 puan kazanılır."
  }
};

// =========================================================================
// PROFILE, FIREBASE REALTIME DB & 1v1 ENGINE
// =========================================================================
let fbDb = null;
let serverTimeOffset = 0;
const STATS_VISIT_SESSION_KEY = "bayrak_visit_counted_v1";
const ADMIN_ANN_SEEN_KEY = "bayrak_admin_ann_seen_v1";
const ADMIN_DIRECT_SEEN_KEY = "bayrak_admin_direct_seen_v1";
const ADMIN_GAME_INVITE_SEEN_KEY = "bayrak_admin_game_invite_seen_v1";
const SITE_DEVICE_ID_KEY = "bayrak_site_device_id_v1";
let cachedSiteDeviceId = null;
let onlineEnabled = true;
let tournamentEnabled = true;
let presenceInitDone = false;
let lastPresenceSig = "";
let fbWsConnected = false;
let restFallbackActive = false;
let restBootTimer = null;
let restHeartbeatTimer = null;
let restPollTimer = null;
let restUnloadBound = false;
let activeGlobalPinnedNotice = null;
let activeDirectPidPinned = null;
let activeDirectDevPinned = null;
let activeGameInviteId = null;
let playerAdminChatStatus = null;
let playerAdminChatInviteId = null;
let playerAdminChatMinimized = false;
let playerAdminChatSeenCount = 0;
let playerAdminChatSelfEnded = false;
let playerAdminChatBound = false;

function isOnlineEnabled() {
  return onlineEnabled !== false;
}

function getTurkeyDateKey() {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Istanbul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());
  } catch {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }
}

function trackUsageMetric(metric) {
  if (!["visits", "solo", "vs"].includes(metric)) return;
  if (metric === "visits") {
    try {
      if (sessionStorage.getItem(STATS_VISIT_SESSION_KEY) === "1") return;
      sessionStorage.setItem(STATS_VISIT_SESSION_KEY, "1");
    } catch {}
  }
  try {
    const base = FIREBASE_CONFIG.databaseURL.replace(/\/$/, "");
    const day = getTurkeyDateKey();
    const inc = { ".sv": { "increment": 1 } };
    fetch(`${base}/stats.json`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        [`daily/${day}/${metric}`]: inc,
        [`total/${metric}`]: inc
      })
    }).catch(() => {});
  } catch {}
}

function applyOnlineEnabledState(val) {
  onlineEnabled = val !== false;
  const openBtn = $("open-vs-btn");
  const createBtn = $("vs-create-btn");
  const openJoinBtn = $("vs-open-join-btn");
  const joinSubmitBtn = $("vs-join-submit-btn");
  if (openBtn) {
    const labelSpan = openBtn.querySelector("span");
    if (labelSpan) {
      labelSpan.textContent = onlineEnabled ? "Oda Kur / Gir (1v1)" : "Oda Kur / Gir (1v1 · Kapalı)";
    }
  }
  if (createBtn) createBtn.disabled = !onlineEnabled;
  if (openJoinBtn) openJoinBtn.disabled = !onlineEnabled;
  if (joinSubmitBtn) joinSubmitBtn.disabled = !onlineEnabled;
  if (!onlineEnabled) {
    if (state.vs.roomRef) {
      leaveVsRoom(false);
      $("vs-menu-error").textContent = "1v1 modu yönetici tarafından geçici olarak kapatıldı.";
      showScreen("vs-menu");
    } else if (state.screen === "vs-menu") {
      $("vs-menu-error").textContent = "1v1 modu şu an geçici olarak kapalı.";
    } else if (state.screen === "vs-join") {
      $("vs-join-error").textContent = "1v1 modu şu an geçici olarak kapalı.";
    }
  } else {
    if ($("vs-menu-error").textContent.includes("kapalı") || $("vs-menu-error").textContent.includes("kapatıldı")) {
      $("vs-menu-error").textContent = "";
    }
    if ($("vs-join-error").textContent.includes("kapalı")) {
      $("vs-join-error").textContent = "";
    }
  }
}

async function checkOnlineEnabledOnce() {
  try {
    const base = FIREBASE_CONFIG.databaseURL.replace(/\/$/, "");
    const res = await fetch(`${base}/config/onlineEnabled.json`);
    if (!res.ok) return onlineEnabled;
    const val = await res.json();
    applyOnlineEnabledState(val);
    return onlineEnabled;
  } catch {
    return onlineEnabled;
  }
}

function initFirebase() {
  if (fbDb) return true;
  try {
    if (typeof firebase === "undefined") return false;
    if (!firebase.apps.length) {
      firebase.initializeApp(FIREBASE_CONFIG);
    }
    fbDb = firebase.database();
    fbDb.ref(".info/serverTimeOffset").on("value", (snap) => {
      serverTimeOffset = snap.val() || 0;
    });
    fbDb.ref("config/onlineEnabled").on("value", (snap) => {
      applyOnlineEnabledState(snap.val());
    });
    return true;
  } catch {
    return false;
  }
}

function detectSiteDeviceType() {
  const ua = navigator.userAgent || "";
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua) ? "Mobil" : "PC";
}

function getSiteDeviceId() {
  if (cachedSiteDeviceId) return cachedSiteDeviceId;
  try {
    const existing = localStorage.getItem(SITE_DEVICE_ID_KEY);
    if (existing && /^[a-z0-9_]{6,32}$/i.test(existing)) {
      cachedSiteDeviceId = existing;
      return cachedSiteDeviceId;
    }
  } catch {}
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += cryptoRandInt(16).toString(16);
  }
  const id = `d_${hex}`;
  cachedSiteDeviceId = id;
  try {
    localStorage.setItem(SITE_DEVICE_ID_KEY, id);
  } catch {}
  return id;
}

function getCurrentPresenceStatus() {
  if (state.mode === "tournament" || String(state.screen || "").startsWith("tourn-")) return "tournament";
  if (state.mode === "vs" || String(state.screen || "").startsWith("vs-")) return "vs";
  if (state.screen === "game" || state.screen === "end") return "solo";
  return "menu";
}

function isWsLive() {
  return !!(fbDb && fbWsConnected);
}

function getFbRestBase() {
  return FIREBASE_CONFIG.databaseURL.replace(/\/$/, "");
}

function sendRestPresence() {
  if (!restFallbackActive) return;
  const prof = loadProfile();
  const status = getCurrentPresenceStatus();
  const roomCode = state.vs.roomCode || null;
  lastPresenceSig = `${status}|${roomCode || ""}`;
  fetch(`${getFbRestBase()}/presence/${encodeURIComponent(prof.id)}.json`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      status,
      deviceType: detectSiteDeviceType(),
      deviceId: getSiteDeviceId(),
      roomCode,
      transport: "rest",
      updatedAt: { ".sv": "timestamp" }
    })
  }).catch(() => {});
}

function sendRestCleanupOnExit() {
  if (!restFallbackActive) return;
  const prof = loadProfile();
  const base = getFbRestBase();
  fetch(`${base}/presence/${encodeURIComponent(prof.id)}.json`, {
    method: "DELETE",
    keepalive: true
  }).catch(() => {});
  if (playerAdminChatStatus === "active") {
    fetch(`${base}/adminChats/${encodeURIComponent(prof.id)}.json`, {
      method: "DELETE",
      keepalive: true
    }).catch(() => {});
  }
}

async function pollRestAdminEvents() {
  if (!restFallbackActive) return;
  if (restPollTimer) {
    clearTimeout(restPollTimer);
    restPollTimer = null;
  }
  if (document.visibilityState !== "hidden") {
    const prof = loadProfile();
    const base = getFbRestBase();
    const devKey = `dev_${getSiteDeviceId()}`;
    const getJson = (url) => fetch(url).then((r) => (r.ok ? r.json() : null));
    const [annRes, dirRes, devDirRes, chatRes] = await Promise.allSettled([
      getJson(`${base}/config/announcement.json`),
      getJson(`${base}/notifications/${encodeURIComponent(prof.id)}.json`),
      getJson(`${base}/notifications/${encodeURIComponent(devKey)}.json`),
      getJson(`${base}/adminChats/${encodeURIComponent(prof.id)}.json`)
    ]);
    if (!restFallbackActive) return;
    if (annRes.status === "fulfilled") {
      handleGlobalAnnouncementPayload(annRes.value);
    }
    if (dirRes.status === "fulfilled") {
      handlePlayerNotificationsPayload(dirRes.value, "pid");
    }
    if (devDirRes.status === "fulfilled") {
      handlePlayerNotificationsPayload(devDirRes.value, "dev");
    }
    if (chatRes.status === "fulfilled") {
      handleAdminChatSnapshot(chatRes.value);
    }
  }
  if (!restFallbackActive) return;
  const nextDelay = playerAdminChatStatus === "active" ? REST_POLL_CHAT_MS : REST_POLL_IDLE_MS;
  restPollTimer = setTimeout(pollRestAdminEvents, nextDelay);
}

function startRestFallback() {
  if (fbWsConnected || restFallbackActive) return;
  restFallbackActive = true;
  if (restBootTimer) {
    clearTimeout(restBootTimer);
    restBootTimer = null;
  }
  if (!restUnloadBound) {
    restUnloadBound = true;
    window.addEventListener("pagehide", sendRestCleanupOnExit);
    window.addEventListener("beforeunload", sendRestCleanupOnExit);
  }
  sendRestPresence();
  if (restHeartbeatTimer) clearInterval(restHeartbeatTimer);
  restHeartbeatTimer = setInterval(sendRestPresence, REST_HEARTBEAT_MS);
  pollRestAdminEvents();
}

function stopRestFallback() {
  if (restBootTimer) {
    clearTimeout(restBootTimer);
    restBootTimer = null;
  }
  if (restHeartbeatTimer) {
    clearInterval(restHeartbeatTimer);
    restHeartbeatTimer = null;
  }
  if (restPollTimer) {
    clearTimeout(restPollTimer);
    restPollTimer = null;
  }
  restFallbackActive = false;
}

function scheduleRestFallback(delay = REST_FALLBACK_DELAY_MS) {
  if (fbWsConnected || restFallbackActive) return;
  if (restBootTimer) clearTimeout(restBootTimer);
  restBootTimer = setTimeout(() => {
    restBootTimer = null;
    if (!fbWsConnected) startRestFallback();
  }, delay);
}

function syncPresenceStatus(force = false) {
  const prof = loadProfile();
  const status = getCurrentPresenceStatus();
  const roomCode = state.vs.roomCode || null;
  const sig = `${status}|${roomCode || ""}`;
  if (isWsLive()) {
    if (!force && sig === lastPresenceSig) return;
    lastPresenceSig = sig;
    try {
      fbDb.ref(`presence/${prof.id}`).update({
        status,
        deviceType: detectSiteDeviceType(),
        deviceId: getSiteDeviceId(),
        roomCode,
        transport: "ws",
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      }).catch(() => {});
    } catch {}
  } else if (restFallbackActive) {
    if (!force && sig === lastPresenceSig) return;
    sendRestPresence();
  }
}

function showAdminToast(text) {
  const wrap = $("admin-toast-container");
  if (!wrap || !text) return;
  const toast = document.createElement("div");
  toast.className = "admin-toast";
  toast.innerHTML = `
    <div class="admin-toast-head">
      <span class="admin-toast-title">🔔 Adminden bildirim</span>
      <button type="button" class="admin-toast-close" aria-label="Kapat">✕</button>
    </div>
    <div class="admin-toast-body">${escapeHtml(text)}</div>
  `;
  const dismiss = () => {
    if (toast.dataset.closing === "1") return;
    toast.dataset.closing = "1";
    toast.classList.add("out");
    setTimeout(() => {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 220);
  };
  const closeBtn = toast.querySelector(".admin-toast-close");
  if (closeBtn) closeBtn.addEventListener("click", dismiss);
  wrap.appendChild(toast);
  setTimeout(dismiss, 9000);
}

function handleIncomingAdminNotice(payload, storageKey) {
  if (!payload || !payload.id || !payload.text) return;
  if (payload.ts && (getServerNow() - Number(payload.ts)) > 120000) return;
  const idStr = String(payload.id);
  try {
    if (sessionStorage.getItem(storageKey) === idStr) return;
    sessionStorage.setItem(storageKey, idStr);
  } catch {}
  showAdminToast(payload.text);
}

function handleGlobalAnnouncementPayload(payload) {
  if (!payload || typeof payload !== "object") {
    activeGlobalPinnedNotice = null;
    renderAdminPinnedNotices();
    return;
  }
  const toastPayload = (payload.toast && payload.toast.id && payload.toast.text)
    ? payload.toast
    : ((payload.id && payload.text) ? payload : null);
  if (toastPayload) {
    handleIncomingAdminNotice(toastPayload, ADMIN_ANN_SEEN_KEY);
  }
  activeGlobalPinnedNotice = (payload.pinned && payload.pinned.text) ? payload.pinned : null;
  renderAdminPinnedNotices();
}

function renderAdminPinnedNotices() {
  const wrap = $("admin-pinned-container");
  if (!wrap) return;
  const banners = [];
  if (activeGlobalPinnedNotice && activeGlobalPinnedNotice.text) {
    banners.push({ kind: "global", badge: "📢 Duyuru", text: activeGlobalPinnedNotice.text });
  }
  const directPin = (activeDirectDevPinned && activeDirectDevPinned.text)
    ? activeDirectDevPinned
    : ((activeDirectPidPinned && activeDirectPidPinned.text) ? activeDirectPidPinned : null);
  if (directPin) {
    banners.push({ kind: "direct", badge: "📌 Admin Mesajı", text: directPin.text });
  }
  if (banners.length === 0) {
    wrap.classList.add("hidden");
    wrap.innerHTML = "";
    return;
  }
  wrap.classList.remove("hidden");
  wrap.innerHTML = banners.map((b) => `
    <div class="admin-pinned-banner${b.kind === "direct" ? " direct" : ""}">
      <span class="admin-pinned-badge">${b.badge}</span>
      <span class="admin-pinned-text">${escapeHtml(b.text)}</span>
    </div>
  `).join("");
}

function removeAdminGameInviteToast() {
  const existing = document.getElementById("admin-game-invite-toast");
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }
  activeGameInviteId = null;
}

function handleIncomingGameInvite(invite) {
  if (!invite || !invite.id || !invite.code) {
    removeAdminGameInviteToast();
    return;
  }
  if (invite.ts && (getServerNow() - Number(invite.ts)) > 120000) return;
  const code = String(invite.code).trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 5) return;
  if (state.vs && state.vs.roomCode === code) {
    removeAdminGameInviteToast();
    return;
  }
  const idStr = String(invite.id);
  try {
    if (sessionStorage.getItem(ADMIN_GAME_INVITE_SEEN_KEY) === idStr) return;
  } catch {}
  if (activeGameInviteId === idStr && document.getElementById("admin-game-invite-toast")) return;

  const wrap = $("admin-toast-container");
  if (!wrap) return;
  removeAdminGameInviteToast();
  activeGameInviteId = idStr;

  const toast = document.createElement("div");
  toast.id = "admin-game-invite-toast";
  toast.className = "admin-toast";
  toast.innerHTML = `
    <div class="admin-toast-head">
      <span class="admin-toast-title">🎮 Admin Oyuna Çağırıyor</span>
    </div>
    <div class="admin-toast-body">Admin seni 1v1 oyuna çağırıyor! (Oda: <strong>${escapeHtml(code)}</strong>)</div>
    <div class="admin-toast-actions">
      <button type="button" class="admin-toast-btn accept">Katıl</button>
      <button type="button" class="admin-toast-btn decline">Reddet</button>
    </div>
  `;
  const acceptBtn = toast.querySelector(".admin-toast-btn.accept");
  const declineBtn = toast.querySelector(".admin-toast-btn.decline");
  if (acceptBtn) {
    acceptBtn.addEventListener("click", () => {
      try { sessionStorage.setItem(ADMIN_GAME_INVITE_SEEN_KEY, idStr); } catch {}
      removeAdminGameInviteToast();
      acceptAdminGameInvite(code);
    });
  }
  if (declineBtn) {
    declineBtn.addEventListener("click", () => {
      try { sessionStorage.setItem(ADMIN_GAME_INVITE_SEEN_KEY, idStr); } catch {}
      removeAdminGameInviteToast();
    });
  }
  wrap.appendChild(toast);
}

function handlePlayerNotificationsPayload(payload, source) {
  if (!payload || typeof payload !== "object") {
    if (source === "dev") {
      activeDirectDevPinned = null;
    } else {
      activeDirectPidPinned = null;
      removeAdminGameInviteToast();
    }
    renderAdminPinnedNotices();
    return;
  }
  if (source === "pid") {
    const toastPayload = (payload.toast && payload.toast.id && payload.toast.text)
      ? payload.toast
      : ((payload.id && payload.text) ? payload : null);
    if (toastPayload) {
      handleIncomingAdminNotice(toastPayload, ADMIN_DIRECT_SEEN_KEY);
    }
    activeDirectPidPinned = (payload.pinned && payload.pinned.text) ? payload.pinned : null;
    handleIncomingGameInvite(payload.gameInvite);
  } else {
    activeDirectDevPinned = (payload.pinned && payload.pinned.text) ? payload.pinned : null;
  }
  renderAdminPinnedNotices();
}

function removeAdminChatInviteToast() {
  const existing = $("admin-chat-invite-toast");
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }
}

function showAdminChatInviteToast(chat) {
  const wrap = $("admin-toast-container");
  if (!wrap || !chat) return;
  removeAdminChatInviteToast();
  const prof = loadProfile();
  const toast = document.createElement("div");
  toast.id = "admin-chat-invite-toast";
  toast.className = "admin-toast";
  toast.innerHTML = `
    <div class="admin-toast-head">
      <span class="admin-toast-title">💬 Admin Sohbet İsteği</span>
    </div>
    <div class="admin-toast-body">Admin seninle sohbet etmek istiyor.</div>
    <div class="admin-toast-actions">
      <button type="button" class="admin-toast-btn accept" id="admin-invite-accept-btn">Kabul Et</button>
      <button type="button" class="admin-toast-btn decline" id="admin-invite-decline-btn">Reddet</button>
    </div>
  `;
  const acceptBtn = toast.querySelector("#admin-invite-accept-btn");
  const declineBtn = toast.querySelector("#admin-invite-decline-btn");
  if (acceptBtn) {
    acceptBtn.addEventListener("click", () => {
      acceptBtn.disabled = true;
      if (declineBtn) declineBtn.disabled = true;
      if (isWsLive()) {
        const chatRef = fbDb.ref(`adminChats/${prof.id}`);
        chatRef.onDisconnect().remove().then(() => {
          return chatRef.update({
            status: "active",
            acceptedAt: firebase.database.ServerValue.TIMESTAMP
          });
        }).catch(() => {});
      } else {
        fetch(`${getFbRestBase()}/adminChats/${encodeURIComponent(prof.id)}.json`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: "active",
            acceptedAt: { ".sv": "timestamp" }
          })
        }).then(() => {
          pollRestAdminEvents();
        }).catch(() => {});
      }
    });
  }
  if (declineBtn) {
    declineBtn.addEventListener("click", () => {
      if (acceptBtn) acceptBtn.disabled = true;
      declineBtn.disabled = true;
      removeAdminChatInviteToast();
      if (isWsLive()) {
        fbDb.ref(`adminChats/${prof.id}`).update({ status: "declined" }).catch(() => {});
      } else {
        fetch(`${getFbRestBase()}/adminChats/${encodeURIComponent(prof.id)}.json`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "declined" })
        }).catch(() => {});
      }
    });
  }
  wrap.appendChild(toast);
}

function bindPlayerAdminChatUI() {
  if (playerAdminChatBound) return;
  const widget = $("admin-chat-widget");
  const head = $("admin-chat-widget-head");
  const minBtn = $("admin-chat-min-btn");
  const closeBtn = $("admin-chat-close-btn");
  const form = $("player-admin-chat-form");
  const input = $("player-admin-chat-input");
  const msgsEl = $("player-admin-chat-messages");
  if (!widget || !head || !minBtn || !closeBtn || !form || !input) return;
  playerAdminChatBound = true;

  const setMinimized = (next) => {
    playerAdminChatMinimized = !!next;
    widget.classList.toggle("minimized", playerAdminChatMinimized);
    minBtn.textContent = playerAdminChatMinimized ? "+" : "—";
    minBtn.title = playerAdminChatMinimized ? "Büyüt" : "Küçült";
    minBtn.setAttribute("aria-label", minBtn.title);
    if (!playerAdminChatMinimized) {
      const dot = $("admin-chat-unread-dot");
      if (dot) dot.classList.add("hidden");
      if (msgsEl) msgsEl.scrollTop = msgsEl.scrollHeight;
      input.focus();
    }
  };

  minBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setMinimized(!playerAdminChatMinimized);
  });

  head.addEventListener("click", () => {
    if (playerAdminChatMinimized) {
      setMinimized(false);
    }
  });

  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const prof = loadProfile();
    playerAdminChatSelfEnded = true;
    widget.classList.add("hidden");
    if (isWsLive()) {
      const ref = fbDb.ref(`adminChats/${prof.id}`);
      ref.onDisconnect().cancel().catch(() => {});
      ref.remove().catch(() => {});
    } else {
      fetch(`${getFbRestBase()}/adminChats/${encodeURIComponent(prof.id)}.json`, {
        method: "DELETE"
      }).catch(() => {});
      handleAdminChatSnapshot(null);
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (playerAdminChatStatus !== "active") return;
    const text = String(input.value || "").trim().slice(0, 240);
    if (!text) return;
    const prof = loadProfile();
    input.value = "";
    try {
      if (isWsLive()) {
        await fbDb.ref(`adminChats/${prof.id}/messages`).push({
          sender: "player",
          text,
          ts: firebase.database.ServerValue.TIMESTAMP
        });
      } else {
        await fetch(`${getFbRestBase()}/adminChats/${encodeURIComponent(prof.id)}/messages.json`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sender: "player",
            text,
            ts: { ".sv": "timestamp" }
          })
        });
        pollRestAdminEvents();
      }
    } catch {}
    input.focus();
  });
}

function handleAdminChatSnapshot(chat) {
  const widget = $("admin-chat-widget");
  const msgsEl = $("player-admin-chat-messages");
  const dot = $("admin-chat-unread-dot");
  const input = $("player-admin-chat-input");
  const minBtn = $("admin-chat-min-btn");
  const prof = loadProfile();
  const chatRef = fbDb ? fbDb.ref(`adminChats/${prof.id}`) : null;

  if (!chat || chat.status === "declined") {
    removeAdminChatInviteToast();
    if (playerAdminChatStatus === "active" && !playerAdminChatSelfEnded && !chat) {
      showAdminToast("Admin sohbeti sonlandırdı.");
    }
    playerAdminChatSelfEnded = false;
    playerAdminChatStatus = null;
    playerAdminChatInviteId = null;
    playerAdminChatSeenCount = 0;
    playerAdminChatMinimized = false;
    if (widget) {
      widget.classList.add("hidden");
      widget.classList.remove("minimized");
    }
    if (dot) dot.classList.add("hidden");
    if (minBtn) minBtn.textContent = "—";
    if (chatRef && fbWsConnected) chatRef.onDisconnect().cancel().catch(() => {});
    return;
  }

  if (chat.status === "pending") {
    if (widget) widget.classList.add("hidden");
    if (chat.createdAt && (getServerNow() - Number(chat.createdAt)) > 120000) return;
    if (playerAdminChatInviteId !== chat.id) {
      playerAdminChatInviteId = chat.id;
      showAdminChatInviteToast(chat);
    }
    playerAdminChatStatus = "pending";
    return;
  }

  if (chat.status === "active") {
    removeAdminChatInviteToast();
    const justActivated = playerAdminChatStatus !== "active";
    if (justActivated) {
      if (chatRef && fbWsConnected) chatRef.onDisconnect().remove().catch(() => {});
      playerAdminChatMinimized = false;
      if (widget) {
        widget.classList.remove("minimized");
        widget.classList.remove("hidden");
      }
      if (minBtn) {
        minBtn.textContent = "—";
        minBtn.title = "Küçült";
        minBtn.setAttribute("aria-label", "Küçült");
      }
      if (dot) dot.classList.add("hidden");
      if (input && state.screen !== "game" && state.screen !== "vs-game") {
        setTimeout(() => input.focus(), 40);
      }
    }
    playerAdminChatStatus = "active";

    const rawMsgs = chat.messages && typeof chat.messages === "object"
      ? Object.entries(chat.messages).map(([k, m]) => ({ key: k, ...(m || {}) }))
      : [];
    rawMsgs.sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0) || String(a.key).localeCompare(String(b.key)));

    if (msgsEl) {
      if (rawMsgs.length === 0) {
        msgsEl.innerHTML = `<div class="vs-chat-empty">Admin ile sohbet başladı.</div>`;
      } else {
        msgsEl.innerHTML = rawMsgs.map((m) => {
          const cls = m.sender === "player" ? "me" : "other";
          return `<div class="vs-chat-msg ${cls}">${escapeHtml(m.text || "")}</div>`;
        }).join("");
      }

      if (rawMsgs.length > playerAdminChatSeenCount) {
        const latest = rawMsgs[rawMsgs.length - 1];
        if (playerAdminChatMinimized && latest && latest.sender === "admin") {
          if (dot) dot.classList.remove("hidden");
        } else if (!playerAdminChatMinimized) {
          msgsEl.scrollTop = msgsEl.scrollHeight;
        }
      } else if (justActivated && !playerAdminChatMinimized) {
        msgsEl.scrollTop = msgsEl.scrollHeight;
      }
    }
    playerAdminChatSeenCount = rawMsgs.length;
  }
}

function initLiveClientFeatures() {
  if (presenceInitDone) return;
  presenceInitDone = true;
  bindPlayerAdminChatUI();

  if (!initFirebase()) {
    startRestFallback();
    return;
  }

  const prof = loadProfile();
  const myPresenceRef = fbDb.ref(`presence/${prof.id}`);
  const myAdminChatRef = fbDb.ref(`adminChats/${prof.id}`);
  scheduleRestFallback(REST_FALLBACK_DELAY_MS);

  fbDb.ref(".info/connected").on("value", (snap) => {
    if (snap.val() === true) {
      fbWsConnected = true;
      stopRestFallback();
      myPresenceRef.onDisconnect().remove().then(() => {
        syncPresenceStatus(true);
      }).catch(() => {});
      if (playerAdminChatStatus === "active") {
        myAdminChatRef.onDisconnect().remove().catch(() => {});
      }
    } else {
      fbWsConnected = false;
      scheduleRestFallback(REST_FALLBACK_DELAY_MS);
    }
  });

  fbDb.ref("config/tournamentEnabled").on("value", (snap) => {
    tournamentEnabled = snap.val() !== false;
    if (typeof onTournamentEnabledChanged === "function") {
      onTournamentEnabledChanged(tournamentEnabled);
    }
  });

  fbDb.ref("config/announcement").on("value", (snap) => {
    handleGlobalAnnouncementPayload(snap.val());
  });

  fbDb.ref(`notifications/${prof.id}`).on("value", (snap) => {
    handlePlayerNotificationsPayload(snap.val(), "pid");
  });

  fbDb.ref(`notifications/dev_${getSiteDeviceId()}`).on("value", (snap) => {
    handlePlayerNotificationsPayload(snap.val(), "dev");
  });

  myAdminChatRef.on("value", (snap) => {
    handleAdminChatSnapshot(snap.val());
  });
}

function getServerNow() {
  return Date.now() + serverTimeOffset;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function loadProfile() {
  if (state.profile) return state.profile;
  try {
    const raw = sessionStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.id) {
        state.profile = { id: parsed.id };
        return state.profile;
      }
    }
  } catch {}
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += cryptoRandInt(16).toString(16);
  }
  state.profile = { id: `p_${hex}` };
  saveProfile(state.profile);
  return state.profile;
}

function saveProfile(prof) {
  state.profile = prof;
  try {
    sessionStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(prof));
  } catch {}
}

function generateRoomCode() {
  let code = "";
  for (let i = 0; i < 5; i++) {
    code += ROOM_CODE_CHARS[cryptoRandInt(ROOM_CODE_CHARS.length)];
  }
  return code;
}

function clearVsRevealTimer() {
  if (state.vs.revealTimer !== null) {
    clearTimeout(state.vs.revealTimer);
    state.vs.revealTimer = null;
  }
}

function clearVsDuelJudgeTimer() {
  if (state.vs.duelJudgeTimer !== null) {
    clearTimeout(state.vs.duelJudgeTimer);
    state.vs.duelJudgeTimer = null;
  }
  state.vs.duelJudgeRoundKey = null;
}

function clearVsRoundTimer() {
  clearVsRevealTimer();
  clearVsDuelJudgeTimer();
  if (state.vs.hostRoundTimer !== null) {
    clearTimeout(state.vs.hostRoundTimer);
    state.vs.hostRoundTimer = null;
  }
}

function clearVsHostTimer() {
  clearVsRoundTimer();
  if (state.vs.hostAdvanceTimer !== null) {
    clearTimeout(state.vs.hostAdvanceTimer);
    state.vs.hostAdvanceTimer = null;
  }
}

function detachVsConnectedListener() {
  if (state.vs.connectedRef && state.vs.connectedCb) {
    try {
      state.vs.connectedRef.off("value", state.vs.connectedCb);
    } catch {}
  }
  state.vs.connectedRef = null;
  state.vs.connectedCb = null;
}

function hashRoomCodeFallback(input) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i) & 0xff;
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + 17), 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

async function isChatRoomCode(rawCode) {
  const code = String(rawCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 5) return false;
  const payload = VS_CHAT_ROOM_SALT + code;
  try {
    if (window.crypto && window.crypto.subtle && typeof TextEncoder !== "undefined") {
      const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
      const hex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
      return VS_CHAT_ROOM_HASHES.has(hex);
    }
  } catch {}
  return VS_CHAT_ROOM_FALLBACK_HASHES.has(hashRoomCodeFallback(payload));
}

function syncVsChatVisibility() {
  const show = Boolean(state.vs.chatEnabled);
  $("vs-lobby-chat").classList.toggle("hidden", !show);
  $("vs-end-chat").classList.toggle("hidden", !show);
}

function hasAnyConnectedPlayer(room) {
  if (!room || !room.players) return false;
  return Object.values(room.players).some((p) => p && p.connected !== false);
}

function hasOtherConnectedPlayer(room, myId) {
  if (!room || !room.players) return false;
  return Object.entries(room.players).some(
    ([pid, p]) => pid !== myId && p && p.connected !== false
  );
}

function getRoomLastActivityMs(room) {
  let latest = Number(room && (room.lastActivityAt || room.createdAt)) || 0;
  if (room && room.match && room.match.roundStartedAt) {
    latest = Math.max(latest, Number(room.match.roundStartedAt) || 0);
  }
  if (room && room.chat && typeof room.chat === "object") {
    Object.values(room.chat).forEach((m) => {
      if (m && m.ts) latest = Math.max(latest, Number(m.ts) || 0);
    });
  }
  return latest;
}

function syncVsOnDisconnect(room, force = false) {
  if (!state.vs.roomRef || !room || !room.players) return;
  const prof = loadProfile();
  if (!room.players[prof.id]) return;
  const roomRef = state.vs.roomRef;
  const myPlayerRef = roomRef.child("players").child(prof.id);
  const desiredMode = hasOtherConnectedPlayer(room, prof.id) ? "player" : "room";
  if (!force && state.vs.onDisconnectMode === desiredMode) return;
  state.vs.onDisconnectMode = desiredMode;

  if (desiredMode === "room") {
    // Last connected player in the room: cancel child disconnect first so it cannot recreate a zombie node, then arm full room removal
    myPlayerRef.onDisconnect().cancel().then(() => {
      if (state.vs.roomRef === roomRef && state.vs.onDisconnectMode === "room") {
        roomRef.onDisconnect().remove().catch(() => {});
      }
    }).catch(() => {});
  } else {
    // Another player is connected: cancel room removal first, then arm player-only offline update
    roomRef.onDisconnect().cancel().then(() => {
      if (state.vs.roomRef === roomRef && state.vs.onDisconnectMode === "player") {
        myPlayerRef.onDisconnect().update({ connected: false, ready: false }).catch(() => {});
      }
    }).catch(() => {});
  }
}

let vsSweepStarted = false;
async function sweepStaleVsRooms() {
  if (vsSweepStarted) return;
  vsSweepStarted = true;
  try {
    const base = FIREBASE_CONFIG.databaseURL.replace(/\/$/, "");
    const res = await fetch(`${base}/rooms.json`);
    if (!res.ok) return;
    const rooms = await res.json();
    if (!rooms || typeof rooms !== "object") return;
    const now = fbDb ? getServerNow() : Date.now();
    const removals = {};
    let count = 0;
    Object.entries(rooms).forEach(([code, room]) => {
      if (!room || typeof room !== "object") {
        removals[code] = null;
        count++;
        return;
      }
      if (hasAnyConnectedPlayer(room)) return;
      const lastMs = getRoomLastActivityMs(room);
      if (!lastMs || (now - lastMs) >= VS_STALE_ROOM_MS) {
        removals[code] = null;
        count++;
      }
    });
    if (count > 0) {
      await fetch(`${base}/rooms.json`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(removals)
      });
    }
  } catch {}
}

function restoreVsPresenceIfPresent(room, forceSync = false) {
  if (!state.vs.roomRef || !room || !room.players) return;
  const prof = loadProfile();
  const me = room.players[prof.id];
  if (!me) return;
  syncVsOnDisconnect(room, forceSync);
  if (me.connected === false) {
    state.vs.roomRef.child("players").child(prof.id).update({ connected: true }).catch(() => {});
  }
}

function subscribeToRoom(code, chatAllowed = false) {
  if (state.vs.roomRef) {
    try {
      state.vs.roomRef.off();
    } catch {}
  }
  detachVsConnectedListener();
  const prof = loadProfile();
  state.vs.roomCode = code;
  state.vs.roomRef = fbDb.ref(`rooms/${code}`);
  state.vs.startingMatch = false;
  state.vs.renderedRoundKey = null;
  state.vs.myAnsweredRound = null;
  state.vs.duelJudgeRoundKey = null;
  state.vs.resolvingTimeoutKey = null;
  state.vs.lastChatSig = null;
  state.vs.lastChatMs = 0;
  state.vs.onDisconnectMode = null;
  state.vs.chatEnabled = Boolean(chatAllowed);
  syncVsChatVisibility();
  flagImg.style.visibility = "";

  state.vs.connectedRef = fbDb.ref(".info/connected");
  state.vs.connectedCb = (snap) => {
    if (snap.val() !== true || !state.vs.roomRef) return;
    const r = state.vs.roomData;
    if (r && r.players && r.players[prof.id]) {
      restoreVsPresenceIfPresent(r, true);
    } else {
      state.vs.onDisconnectMode = "player";
      state.vs.roomRef.child("players").child(prof.id)
        .onDisconnect().update({ connected: false, ready: false }).catch(() => {});
    }
  };
  state.vs.connectedRef.on("value", state.vs.connectedCb);

  state.vs.roomRef.on("value", (snap) => {
    const room = snap.val();
    if (!room) {
      // Room deleted (host left lobby)
      releaseRoomLease();
      cleanupLocalVsState();
      if (state.screen === "vs-lobby" || state.screen === "game" || state.screen === "vs-end") {
        $("vs-menu-error").textContent = "Kurucu odayı kapattı.";
        showScreen("vs-menu");
      }
      return;
    }
    handleRoomSnapshot(room);
  });
}

function releaseRoomLease() {
  const slot = state.vs.leaseSlot;
  state.vs.leaseSlot = null;
  if (slot === null || slot === undefined || !fbDb) return;
  try {
    const leaseRef = fbDb.ref(`roomLeases/${slot}`);
    leaseRef.onDisconnect().cancel().catch(() => {});
    leaseRef.remove().catch(() => {});
  } catch {}
}

async function acquireRoomLease() {
  if (!fbDb) return { ok: true, slot: null };
  try {
    const snap = await fbDb.ref("roomLeases").once("value");
    const leases = snap.val() || {};
    const now = getServerNow();
    const candidates = [];
    for (let i = 0; i < VS_MAX_ACTIVE_ROOMS; i++) {
      const ts = leases[i];
      if (!ts || (now - Number(ts)) > VS_STALE_ROOM_MS) {
        candidates.push(i);
      }
    }
    if (candidates.length === 0) {
      return { ok: false, full: true };
    }
    for (let attempt = 0; attempt < Math.min(3, candidates.length); attempt++) {
      const slot = candidates[attempt];
      const leaseRef = fbDb.ref(`roomLeases/${slot}`);
      const res = await leaseRef.transaction((curr) => {
        if (curr && (getServerNow() - Number(curr)) <= VS_STALE_ROOM_MS) return;
        return firebase.database.ServerValue.TIMESTAMP;
      });
      if (res.committed) {
        leaseRef.onDisconnect().remove().catch(() => {});
        return { ok: true, slot };
      }
    }
    return { ok: false, full: true };
  } catch (err) {
    if (err && err.code === "PERMISSION_DENIED") {
      return { ok: true, slot: null };
    }
    throw err;
  }
}

function cleanupLocalVsState() {
  clearTimers();
  clearVsHostTimer();
  detachVsConnectedListener();
  if (state.vs.roomRef) {
    try {
      const prof = loadProfile();
      state.vs.roomRef.onDisconnect().cancel();
      state.vs.roomRef.child("players").child(prof.id).onDisconnect().cancel();
      state.vs.roomRef.off();
    } catch {}
  }
  state.mode = "solo";
  state.vs.roomCode = null;
  state.vs.roomRef = null;
  state.vs.roomData = null;
  state.vs.isHost = false;
  state.vs.startingMatch = false;
  state.vs.renderedRoundKey = null;
  state.vs.myAnsweredRound = null;
  state.vs.duelJudgeRoundKey = null;
  state.vs.resolvingTimeoutKey = null;
  state.vs.lastChatSig = null;
  state.vs.lastChatMs = 0;
  state.vs.onDisconnectMode = null;
  state.vs.chatEnabled = false;
  syncVsChatVisibility();
  flagImg.style.visibility = "";
  $("vs-lobby-chat-input").value = "";
  $("vs-end-chat-input").value = "";
  $("vs-lobby-chat-list").innerHTML = `<div class="vs-chat-empty">Henüz mesaj yok...</div>`;
  $("vs-end-chat-list").innerHTML = `<div class="vs-chat-empty">Henüz mesaj yok...</div>`;
  vsScoreboard.classList.add("hidden");
}

function leaveVsRoom(returnHome = true, opts = {}) {
  const ref = state.vs.roomRef;
  const room = state.vs.roomData;
  const isHost = state.vs.isHost;
  const prof = loadProfile();

  cleanupLocalVsState();
  guessInput.blur();

  if (ref && room) {
    try {
      const otherConnected = hasOtherConnectedPlayer(room, prof.id);
      if (!otherConnected || (isHost && room.status === "lobby")) {
        ref.remove();
        releaseRoomLease();
      } else if (!isHost && room.status === "lobby") {
        const leaveUpdates = {
          guestId: null,
          [`players/${prof.id}`]: null
        };
        if (room.hostId) {
          leaveUpdates[`players/${room.hostId}/ready`] = false;
        }
        ref.update(leaveUpdates);
      } else {
        ref.child("players").child(prof.id).update({ connected: false });
      }
    } catch {}
  }

  if (returnHome) {
    updateStartBestBadge();
    showScreen("start", opts);
  }
}

async function createVsRoom() {
  $("vs-menu-error").textContent = "";
  try {
    const lastCreatedAt = Number(localStorage.getItem(VS_ROOM_COOLDOWN_KEY) || 0);
    const remainMs = VS_ROOM_CREATE_COOLDOWN_MS - (Date.now() - lastCreatedAt);
    if (lastCreatedAt > 0 && remainMs > 0) {
      const remainSec = Math.max(1, Math.ceil(remainMs / 1000));
      $("vs-menu-error").textContent = `Yeni oda açmak için ${remainSec} sn bekle.`;
      return;
    }
  } catch {}
  const allowed = await checkOnlineEnabledOnce();
  if (!allowed) {
    $("vs-menu-error").textContent = "1v1 modu şu an geçici olarak kapalı.";
    return;
  }
  if (!initFirebase()) {
    $("vs-menu-error").textContent = "Bağlantı kurulamadı. İnternetini kontrol et.";
    return;
  }
  const btn = $("vs-create-btn");
  btn.disabled = true;
  btn.textContent = "Oda kuruluyor...";

  let acquiredSlot = null;
  try {
    const lease = await acquireRoomLease();
    if (!lease.ok) {
      $("vs-menu-error").textContent = `Şu an maksimum aktif oda sayısına (${VS_MAX_ACTIVE_ROOMS}) ulaşıldı. Biraz sonra tekrar dene.`;
      return;
    }
    acquiredSlot = lease.slot;

    const prof = loadProfile();
    let createdCode = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generateRoomCode();
      if (await isChatRoomCode(candidate)) continue;
      const candidateRef = fbDb.ref(`rooms/${candidate}`);
      const res = await candidateRef.transaction((curr) => {
        if (curr !== null) return;
        return {
          code: candidate,
          createdAt: firebase.database.ServerValue.TIMESTAMP,
          lastActivityAt: firebase.database.ServerValue.TIMESTAMP,
          status: "lobby",
          hostId: prof.id,
          guestId: null,
          settings: { vsMode: "duel", difficulty: "easy", rounds: 10 },
          players: {
            [prof.id]: {
              name: "Kurucu",
              score: 0,
              correctCount: 0,
              totalTimeMs: 0,
              connected: true,
              ready: false
            }
          }
        };
      });
      if (res.committed) {
        createdCode = candidate;
        break;
      }
    }

    if (!createdCode) {
      if (acquiredSlot !== null) {
        fbDb.ref(`roomLeases/${acquiredSlot}`).onDisconnect().cancel().catch(() => {});
        fbDb.ref(`roomLeases/${acquiredSlot}`).remove().catch(() => {});
        acquiredSlot = null;
      }
      $("vs-menu-error").textContent = "Oda oluşturulamadı, tekrar dene.";
      return;
    }

    state.vs.leaseSlot = acquiredSlot;
    acquiredSlot = null;
    try { localStorage.setItem(VS_ROOM_COOLDOWN_KEY, String(Date.now())); } catch {}
    state.vs.isHost = true;
    subscribeToRoom(createdCode, false);
    showScreen("vs-lobby");
  } catch (err) {
    if (acquiredSlot !== null) {
      fbDb.ref(`roomLeases/${acquiredSlot}`).onDisconnect().cancel().catch(() => {});
      fbDb.ref(`roomLeases/${acquiredSlot}`).remove().catch(() => {});
    }
    $("vs-menu-error").textContent = (err && err.code === "PERMISSION_DENIED")
      ? "Firebase yazma/okuma izni kapalı (Rules kontrol et)."
      : "Oda kurulurken hata oluştu.";
  } finally {
    btn.disabled = false;
    btn.textContent = "+ Yeni Oda Kur";
  }
}

async function joinVsRoom(rawCode) {
  const code = String(rawCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const errEl = $("vs-join-error");
  errEl.textContent = "";

  if (code.length !== 5) {
    errEl.textContent = "5 haneli oda kodunu eksiksiz yaz.";
    return;
  }
  const allowed = await checkOnlineEnabledOnce();
  if (!allowed) {
    errEl.textContent = "1v1 modu şu an geçici olarak kapalı.";
    return;
  }
  if (!initFirebase()) {
    errEl.textContent = "Bağlantı kurulamadı. İnternetini kontrol et.";
    return;
  }

  const btn = $("vs-join-submit-btn");
  btn.disabled = true;
  btn.textContent = "Katılınıyor...";

  const prof = loadProfile();
  const ref = fbDb.ref(`rooms/${code}`);
  const keepSync = () => {};
  ref.on("value", keepSync);

  try {
    const snap = await ref.once("value");
    const existing = snap.val();
    const isSecretChat = await isChatRoomCode(code);
    const canAutoCreate = isSecretChat && (!existing || !hasAnyConnectedPlayer(existing));
    if (!canAutoCreate) {
      if (!existing) {
        errEl.textContent = "Bu koda sahip bir oda bulunamadı.";
        return;
      }
      if (existing.status !== "lobby") {
        errEl.textContent = "Bu odadaki maç çoktan başlamış.";
        return;
      }
      if (existing.hostId !== prof.id && existing.guestId && existing.guestId !== prof.id) {
        errEl.textContent = "Bu oda şu an dolu (2/2).";
        return;
      }
    }

    let rejectReason = null;

    const res = await ref.transaction((curr) => {
      if (!curr || (isSecretChat && !hasAnyConnectedPlayer(curr))) {
        if (!isSecretChat) {
          rejectReason = "Bu koda sahip bir oda bulunamadı.";
          return;
        }
        return {
          code,
          createdAt: firebase.database.ServerValue.TIMESTAMP,
          lastActivityAt: firebase.database.ServerValue.TIMESTAMP,
          status: "lobby",
          hostId: prof.id,
          guestId: null,
          settings: { vsMode: "duel", difficulty: "easy", rounds: 10 },
          players: {
            [prof.id]: {
              name: "Kurucu",
              score: 0,
              correctCount: 0,
              totalTimeMs: 0,
              connected: true,
              ready: false
            }
          }
        };
      }
      if (curr.status !== "lobby") {
        rejectReason = "Bu odadaki maç çoktan başlamış.";
        return;
      }
      if (curr.hostId !== prof.id && curr.guestId && curr.guestId !== prof.id) {
        rejectReason = "Bu oda şu an dolu (2/2).";
        return;
      }
      if (!curr.players) curr.players = {};
      if (curr.hostId !== prof.id) {
        curr.guestId = prof.id;
        curr.lastKickedId = null;
      }
      curr.players[prof.id] = {
        name: curr.hostId === prof.id ? "Kurucu" : "Oyuncu",
        score: 0,
        correctCount: 0,
        totalTimeMs: 0,
        connected: true,
        ready: false
      };
      curr.lastActivityAt = firebase.database.ServerValue.TIMESTAMP;
      return curr;
    });

    if (!res.committed) {
      errEl.textContent = rejectReason || "Odaya katılınamadı.";
      return;
    }

    const room = res.snapshot.val();
    state.vs.isHost = room && room.hostId === prof.id;
    subscribeToRoom(code, isSecretChat);
    showScreen("vs-lobby");
  } catch (err) {
    errEl.textContent = (err && err.code === "PERMISSION_DENIED")
      ? "Firebase yazma/okuma izni kapalı (Rules kontrol et)."
      : "Odaya bağlanırken hata oluştu.";
  } finally {
    ref.off("value", keepSync);
    btn.disabled = false;
    btn.textContent = "Katıl";
  }
}

async function acceptAdminGameInvite(rawCode) {
  const code = String(rawCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 5) return;
  if (!initFirebase()) {
    showAdminToast("Bağlantı kurulamadı.");
    return;
  }
  clearTimers();
  if (state.vs.roomRef) leaveVsRoom(false);
  const prof = loadProfile();
  const ref = fbDb.ref(`rooms/${code}`);
  const keepSync = () => {};
  ref.on("value", keepSync);
  try {
    const isSecretChat = await isChatRoomCode(code);
    let rejectReason = null;
    const res = await ref.transaction((curr) => {
      rejectReason = null;
      if (!curr || !hasAnyConnectedPlayer(curr)) {
        return {
          code,
          createdAt: firebase.database.ServerValue.TIMESTAMP,
          lastActivityAt: firebase.database.ServerValue.TIMESTAMP,
          status: "lobby",
          hostId: null,
          guestId: prof.id,
          settings: { vsMode: "duel", difficulty: "easy", rounds: 10 },
          players: {
            [prof.id]: {
              name: "Oyuncu",
              score: 0,
              correctCount: 0,
              totalTimeMs: 0,
              connected: true,
              ready: false
            }
          }
        };
      }
      if (curr.status !== "lobby") {
        rejectReason = "Bu odadaki maç çoktan başlamış.";
        return;
      }
      const gId = curr.guestId;
      const gPlayer = gId && curr.players ? curr.players[gId] : null;
      const gAlive = Boolean(gPlayer && gPlayer.connected !== false);
      if (gId && gId !== prof.id && gAlive && curr.hostId !== prof.id) {
        rejectReason = "Bu oda şu an dolu.";
        return;
      }
      if (!curr.players) curr.players = {};
      if (curr.hostId !== prof.id) {
        curr.guestId = prof.id;
        curr.lastKickedId = null;
      }
      curr.players[prof.id] = {
        name: curr.hostId === prof.id ? "Kurucu" : "Oyuncu",
        score: 0,
        correctCount: 0,
        totalTimeMs: 0,
        connected: true,
        ready: false
      };
      curr.lastActivityAt = firebase.database.ServerValue.TIMESTAMP;
      return curr;
    });
    if (!res.committed) {
      showAdminToast(rejectReason || "Davet edilen odaya katılınamadı.");
      return;
    }
    const room = res.snapshot.val();
    state.vs.isHost = Boolean(room && room.hostId === prof.id);
    subscribeToRoom(code, isSecretChat);
    showScreen("vs-lobby");
  } catch {
    showAdminToast("Davet edilen odaya bağlanırken hata oluştu.");
  } finally {
    ref.off("value", keepSync);
  }
}

async function createOrClaimHostedRoom(rawCode) {
  const code = String(rawCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 5 || !initFirebase()) return;
  let acquiredSlot = null;
  try {
    const lease = await acquireRoomLease();
    if (lease && lease.ok) acquiredSlot = lease.slot;
  } catch {}
  const prof = loadProfile();
  const ref = fbDb.ref(`rooms/${code}`);
  const keepSync = () => {};
  ref.on("value", keepSync);
  try {
    const isSecretChat = await isChatRoomCode(code);
    const res = await ref.transaction((curr) => {
      if (!curr || !hasAnyConnectedPlayer(curr)) {
        return {
          code,
          createdAt: firebase.database.ServerValue.TIMESTAMP,
          lastActivityAt: firebase.database.ServerValue.TIMESTAMP,
          status: "lobby",
          hostId: prof.id,
          guestId: null,
          settings: { vsMode: "duel", difficulty: "easy", rounds: 10 },
          players: {
            [prof.id]: {
              name: "Kurucu",
              score: 0,
              correctCount: 0,
              totalTimeMs: 0,
              connected: true,
              ready: false
            }
          }
        };
      }
      if (curr.status !== "lobby") return;
      if (curr.hostId && curr.hostId !== prof.id) return;
      if (!curr.players) curr.players = {};
      curr.hostId = prof.id;
      curr.players[prof.id] = {
        name: "Kurucu",
        score: 0,
        correctCount: 0,
        totalTimeMs: 0,
        connected: true,
        ready: false
      };
      curr.lastActivityAt = firebase.database.ServerValue.TIMESTAMP;
      return curr;
    });
    if (!res.committed) {
      if (acquiredSlot !== null) {
        fbDb.ref(`roomLeases/${acquiredSlot}`).onDisconnect().cancel().catch(() => {});
        fbDb.ref(`roomLeases/${acquiredSlot}`).remove().catch(() => {});
      }
      return;
    }
    state.vs.leaseSlot = acquiredSlot;
    acquiredSlot = null;
    state.vs.isHost = true;
    subscribeToRoom(code, isSecretChat);
    showScreen("vs-lobby");
  } catch {
    if (acquiredSlot !== null) {
      fbDb.ref(`roomLeases/${acquiredSlot}`).onDisconnect().cancel().catch(() => {});
      fbDb.ref(`roomLeases/${acquiredSlot}`).remove().catch(() => {});
    }
  } finally {
    ref.off("value", keepSync);
  }
}

$("vs-create-btn").addEventListener("click", createVsRoom);
$("vs-open-join-btn").addEventListener("click", () => {
  $("vs-join-error").textContent = "";
  $("vs-code-input").value = "";
  showScreen("vs-join");
  setTimeout(() => $("vs-code-input").focus(), 40);
});
$("vs-join-back-btn").addEventListener("click", () => {
  showScreen("vs-menu");
});
$("vs-join-submit-btn").addEventListener("click", () => {
  joinVsRoom($("vs-code-input").value);
});
$("vs-code-input").addEventListener("input", (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  $("vs-join-error").textContent = "";
});
$("vs-leave-btn").addEventListener("click", () => leaveVsRoom(true));
$("vs-exit-btn").addEventListener("click", () => leaveVsRoom(true));

function copyTextFallback(text, onOk) {
  const tryExec = () => {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch {}
    document.body.removeChild(ta);
    if (ok) onOk();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(onOk).catch(tryExec);
  } else {
    tryExec();
  }
}

$("vs-copy-code-btn").addEventListener("click", () => {
  const code = state.vs.roomCode;
  if (!code) return;
  copyTextFallback(code, () => {
    const ico = $("vs-copy-code-btn").querySelector(".copy-ico");
    if (ico) ico.textContent = "✓";
    if (state.vs.copyTimer) clearTimeout(state.vs.copyTimer);
    state.vs.copyTimer = setTimeout(() => {
      if (ico) ico.textContent = "📋";
    }, 1600);
  });
});

$("vs-copy-link-btn").addEventListener("click", () => {
  const code = state.vs.roomCode;
  if (!code) return;
  const base = (location.protocol === "https:" || location.protocol === "http:")
    ? `${location.origin}${location.pathname}?oda=${code}`
    : code;
  copyTextFallback(base, () => {
    const btn = $("vs-copy-link-btn");
    btn.textContent = "✓ Davet Linki Kopyalandı";
    setTimeout(() => {
      btn.textContent = "Davet Linkini Kopyala";
    }, 1800);
  });
});

// Live room rule updates (host editable even after guest joins)
function updateRoomSetting(patch) {
  const room = state.vs.roomData;
  if (!state.vs.isHost || !state.vs.roomRef || !room) return;
  if (room.status !== "lobby") return;
  const updates = {};
  Object.keys(patch).forEach((k) => {
    updates[`settings/${k}`] = patch[k];
  });
  if (room.hostId) updates[`players/${room.hostId}/ready`] = false;
  if (room.guestId) updates[`players/${room.guestId}/ready`] = false;
  state.vs.roomRef.update(updates).catch(() => {});
}

document.querySelectorAll("[data-vs-mode]").forEach((btn) => {
  btn.addEventListener("click", () => updateRoomSetting({ vsMode: btn.dataset.vsMode }));
});
document.querySelectorAll("[data-vs-diff]").forEach((btn) => {
  btn.addEventListener("click", () => updateRoomSetting({ difficulty: btn.dataset.vsDiff }));
});
document.querySelectorAll("[data-vs-rounds]").forEach((btn) => {
  btn.addEventListener("click", () => updateRoomSetting({ rounds: parseInt(btn.dataset.vsRounds, 10) }));
});

$("vs-start-match-btn").addEventListener("click", () => {
  const room = state.vs.roomData;
  if (!state.vs.isHost || !state.vs.roomRef || !room || room.status !== "lobby") return;
  const guestP = room.players && room.guestId ? room.players[room.guestId] : null;
  const guestConnected = Boolean(room.guestId && guestP && guestP.connected !== false);
  if (!guestConnected) return;
  const hostP = room.players && room.hostId ? room.players[room.hostId] : null;
  const nextReady = !(hostP && hostP.ready === true);
  const updates = {
    [`players/${room.hostId}/ready`]: nextReady
  };
  if (!nextReady && room.guestId) {
    updates[`players/${room.guestId}/ready`] = false;
  }
  state.vs.roomRef.update(updates).catch(() => {});
});

$("vs-guest-ready-btn").addEventListener("click", () => {
  const room = state.vs.roomData;
  const prof = loadProfile();
  if (state.vs.isHost || !state.vs.roomRef || !room || room.status !== "lobby") return;
  if (room.guestId !== prof.id) return;
  const hostP = room.players && room.hostId ? room.players[room.hostId] : null;
  const hostReady = Boolean(hostP && hostP.connected !== false && hostP.ready === true);
  if (!hostReady) return;
  state.vs.roomRef.update({
    [`players/${prof.id}/ready`]: true
  }).catch(() => {});
});

$("vs-rematch-btn").addEventListener("click", () => {
  if (!state.vs.roomRef || !state.vs.roomData) return;
  if (state.vs.isHost) {
    state.vs.startingMatch = false;
    const room = state.vs.roomData;
    const updates = {
      status: "lobby",
      match: null
    };
    if (room.hostId) {
      updates[`players/${room.hostId}/score`] = 0;
      updates[`players/${room.hostId}/correctCount`] = 0;
      updates[`players/${room.hostId}/totalTimeMs`] = 0;
      updates[`players/${room.hostId}/ready`] = false;
    }
    if (room.guestId) {
      updates[`players/${room.guestId}/score`] = 0;
      updates[`players/${room.guestId}/correctCount`] = 0;
      updates[`players/${room.guestId}/totalTimeMs`] = 0;
      updates[`players/${room.guestId}/ready`] = false;
    }
    state.vs.roomRef.update(updates).catch(() => {});
  } else {
    const btn = $("vs-rematch-btn");
    btn.disabled = true;
    btn.textContent = "Kurucu bekleniyor...";
  }
});

function kickVsGuest() {
  const room = state.vs.roomData;
  if (!state.vs.isHost || !state.vs.roomRef || !room || room.status !== "lobby" || !room.guestId) return;
  const kickedId = room.guestId;
  const updates = {
    guestId: null,
    [`players/${kickedId}`]: null,
    lastKickedId: kickedId,
    lastKickedAt: firebase.database.ServerValue.TIMESTAMP
  };
  if (room.hostId) {
    updates[`players/${room.hostId}/ready`] = false;
  }
  state.vs.roomRef.update(updates).catch(() => {});
}

$("vs-slot-guest").addEventListener("click", (e) => {
  if (e.target && e.target.closest(".slot-kick-btn")) {
    kickVsGuest();
  }
});

function startVsMatch() {
  const room = state.vs.roomData;
  if (!state.vs.isHost || !state.vs.roomRef || !room || !room.guestId) return;
  if (state.vs.startingMatch) return;
  state.vs.startingMatch = true;
  const settings = room.settings || { vsMode: "duel", difficulty: "easy", rounds: 10 };
  const count = Number(settings.rounds) || 10;
  const deck = buildWeightedDeck(settings.difficulty || "easy", count).map((c) => c.code);

  const updates = {
    status: "playing",
    lastActivityAt: firebase.database.ServerValue.TIMESTAMP,
    match: {
      deck,
      roundIdx: 0,
      roundStartedAt: Math.round(getServerNow() + VS_SYNC_LEAD_MS),
      roundState: "playing",
      winnerId: null,
      winnerTimeSec: null,
      answers: null,
      history: null
    }
  };
  if (room.hostId) {
    updates[`players/${room.hostId}/score`] = 0;
    updates[`players/${room.hostId}/correctCount`] = 0;
    updates[`players/${room.hostId}/totalTimeMs`] = 0;
    updates[`players/${room.hostId}/ready`] = false;
  }
  if (room.guestId) {
    updates[`players/${room.guestId}/score`] = 0;
    updates[`players/${room.guestId}/correctCount`] = 0;
    updates[`players/${room.guestId}/totalTimeMs`] = 0;
    updates[`players/${room.guestId}/ready`] = false;
  }
  state.vs.roomRef.update(updates).then(() => {
    trackUsageMetric("vs");
  }).catch(() => {
    state.vs.startingMatch = false;
  });
}

function renderVsLobby(room) {
  const prof = loadProfile();
  state.vs.isHost = room.hostId === prof.id;
  const hostP = room.players && room.hostId ? room.players[room.hostId] : null;
  const guestP = room.players && room.guestId ? room.players[room.guestId] : null;
  const hostConnected = Boolean(hostP && hostP.connected !== false);
  const guestConnected = Boolean(room.guestId && guestP && guestP.connected !== false);
  const hostReady = Boolean(hostConnected && hostP.ready === true);
  const guestReady = Boolean(guestConnected && guestP.ready === true);
  const bothReady = hostReady && guestReady;
  const iAmHost = room.hostId === prof.id;
  const iAmGuest = room.guestId === prof.id;

  $("vs-room-code").textContent = room.code || state.vs.roomCode || "-----";
  $("vs-leave-btn").textContent = state.vs.isHost ? "İptal Et" : "Odadan Çık";

  const statusEl = $("vs-lobby-status");
  if (!hostConnected) {
    statusEl.innerHTML = `<span class="pulse-dot"></span><span>Kurucu odaya katılıyor...</span>`;
  } else if (!guestConnected) {
    statusEl.innerHTML = `<span class="pulse-dot"></span><span>Oyuncu bekleniyor...</span>`;
  } else if (bothReady) {
    statusEl.innerHTML = `<span class="pulse-dot ready"></span><span>İki taraf da hazır! Maç başlıyor...</span>`;
  } else if (hostReady) {
    statusEl.innerHTML = state.vs.isHost
      ? `<span class="pulse-dot"></span><span>Oyuncunun hazır vermesi bekleniyor...</span>`
      : `<span class="pulse-dot ready"></span><span>Kurucu hazır! Sen de hazır ver.</span>`;
  } else {
    statusEl.innerHTML = state.vs.isHost
      ? `<span class="pulse-dot ready"></span><span>Oyuncu katıldı! Hazır vererek başlat.</span>`
      : `<span class="pulse-dot"></span><span>Kurucunun hazır vermesi bekleniyor...</span>`;
  }

  if (hostP) {
    $("vs-slot-host").className = `player-slot joined${hostReady ? " ready" : ""}`;
    const hostRoleText = hostReady
      ? (iAmHost ? "Sen · Hazır ✓" : "Hazır ✓")
      : (iAmHost ? "Sen · Bekliyor" : "Oda sahibi");
    $("vs-slot-host").innerHTML = `
      <div class="player-slot-info">
        <div class="player-slot-name">Kurucu</div>
        <div class="player-slot-role">${hostRoleText}</div>
      </div>
    `;
  } else {
    $("vs-slot-host").className = "player-slot empty";
    $("vs-slot-host").innerHTML = `
      <div class="player-slot-info">
        <div class="player-slot-name">Kurucu bekleniyor...</div>
        <div class="player-slot-role">Odaya giriyor</div>
      </div>
    `;
  }

  if (guestP && room.guestId) {
    $("vs-slot-guest").className = `player-slot joined${guestReady ? " ready" : ""}`;
    let guestRoleText;
    if (guestP.connected === false) {
      guestRoleText = "Bağlantı koptu";
    } else if (guestReady) {
      guestRoleText = iAmGuest ? "Sen · Hazır ✓" : "Hazır ✓";
    } else {
      guestRoleText = iAmGuest ? "Sen · Bekliyor" : (hostReady ? "Hazır bekleniyor..." : "Katıldı");
    }
    $("vs-slot-guest").innerHTML = `
      <div class="player-slot-info">
        <div class="player-slot-name">Oyuncu</div>
        <div class="player-slot-role">${guestRoleText}</div>
      </div>
      ${state.vs.isHost ? `<button type="button" class="slot-kick-btn" title="Oyuncuyu Odadan At">At</button>` : ""}
    `;
  } else {
    $("vs-slot-guest").className = "player-slot empty";
    $("vs-slot-guest").innerHTML = `
      <div class="player-slot-info">
        <div class="player-slot-name">Oyuncu bekleniyor...</div>
        <div class="player-slot-role">Boş yer</div>
      </div>
    `;
  }

  const settings = room.settings || { vsMode: "duel", difficulty: "easy", rounds: 10 };
  const rulesBox = $("vs-lobby-rules");
  rulesBox.classList.toggle("readonly", !state.vs.isHost);

  document.querySelectorAll("[data-vs-mode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.vsMode === settings.vsMode);
  });
  document.querySelectorAll("[data-vs-diff]").forEach((b) => {
    b.classList.toggle("active", b.dataset.vsDiff === settings.difficulty);
  });
  document.querySelectorAll("[data-vs-rounds]").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.vsRounds) === Number(settings.rounds));
  });

  const modeMeta = VS_MODE_INFO[settings.vsMode] || VS_MODE_INFO.duel;
  $("vs-mode-desc").textContent = state.vs.isHost
    ? modeMeta.desc
    : `${modeMeta.desc} (Kurucu kuralları değiştirebilir)`;

  const startBtn = $("vs-start-match-btn");
  const guestReadyBtn = $("vs-guest-ready-btn");
  const guestWaitBar = $("vs-guest-wait-bar");
  if (state.vs.isHost) {
    guestReadyBtn.classList.add("hidden");
    guestWaitBar.classList.add("hidden");
    startBtn.classList.remove("hidden");
    if (!guestConnected) {
      startBtn.disabled = true;
      startBtn.textContent = "Oyuncu Bekleniyor...";
      startBtn.classList.remove("ready-cancel");
    } else if (bothReady) {
      startBtn.disabled = true;
      startBtn.textContent = "Maç Başlıyor...";
      startBtn.classList.remove("ready-cancel");
    } else if (hostReady) {
      startBtn.disabled = false;
      startBtn.textContent = "Hazırsın ✓ (İptal Et)";
      startBtn.classList.add("ready-cancel");
    } else {
      startBtn.disabled = false;
      startBtn.textContent = "Hazırım";
      startBtn.classList.remove("ready-cancel");
    }
  } else {
    startBtn.classList.add("hidden");
    if (bothReady) {
      guestReadyBtn.classList.remove("hidden");
      guestReadyBtn.disabled = true;
      guestReadyBtn.textContent = "Maç Başlıyor...";
      guestWaitBar.classList.add("hidden");
    } else if (hostReady) {
      guestReadyBtn.classList.remove("hidden");
      guestReadyBtn.disabled = false;
      guestReadyBtn.textContent = "Hazırım";
      guestWaitBar.classList.add("hidden");
    } else {
      guestReadyBtn.classList.add("hidden");
      guestWaitBar.classList.remove("hidden");
      guestWaitBar.textContent = "Kurucunun hazır vermesi bekleniyor...";
    }
  }

  const rematchBtn = $("vs-rematch-btn");
  rematchBtn.disabled = false;
  rematchBtn.textContent = "Lobiye Dön (Rövanş)";
}

function sendVsChatMessage(inputEl) {
  if (!state.vs.chatEnabled || !state.vs.roomRef || !state.vs.roomData || !inputEl) return;
  const text = String(inputEl.value || "").trim().slice(0, 180);
  if (!text) return;
  const now = Date.now();
  if (now - state.vs.lastChatMs < 350) return;
  state.vs.lastChatMs = now;

  const prof = loadProfile();
  inputEl.value = "";
  state.vs.roomRef.child("chat").push({
    senderId: prof.id,
    senderName: state.vs.isHost ? "Kurucu" : "Oyuncu",
    text,
    ts: firebase.database.ServerValue.TIMESTAMP
  }).catch(() => {});
}

$("vs-lobby-chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  sendVsChatMessage($("vs-lobby-chat-input"));
});

$("vs-end-chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  sendVsChatMessage($("vs-end-chat-input"));
});

function renderVsChat(room, forceScroll = false) {
  syncVsChatVisibility();
  if (!state.vs.chatEnabled) return;
  const lobbyList = $("vs-lobby-chat-list");
  const endList = $("vs-end-chat-list");
  const chatObj = (room && room.chat) || {};
  const entries = Object.keys(chatObj)
    .map((key) => ({ key, ...(chatObj[key] || {}) }))
    .filter((m) => m.text)
    .sort((a, b) => {
      const diff = (a.ts || 0) - (b.ts || 0);
      return diff !== 0 ? diff : a.key.localeCompare(b.key);
    })
    .slice(-50);

  const sig = entries.length ? `${entries.length}_${entries[entries.length - 1].key}` : "empty";
  if (sig !== state.vs.lastChatSig) {
    state.vs.lastChatSig = sig;
    const prof = loadProfile();
    const html = entries.length
      ? entries.map((msg) => {
        const isMe = msg.senderId === prof.id;
        return `<div class="vs-chat-msg ${isMe ? "me" : "other"}">${escapeHtml(msg.text)}</div>`;
      }).join("")
      : `<div class="vs-chat-empty">Henüz mesaj yok...</div>`;
    lobbyList.innerHTML = html;
    endList.innerHTML = html;
    lobbyList.scrollTop = lobbyList.scrollHeight;
    endList.scrollTop = endList.scrollHeight;
  } else if (forceScroll) {
    lobbyList.scrollTop = lobbyList.scrollHeight;
    endList.scrollTop = endList.scrollHeight;
  }
}

function renderVsScoreboard(room) {
  const prof = loadProfile();
  const players = room.players || {};
  const hostP = players[room.hostId] || { score: 0 };
  const guestP = room.guestId && players[room.guestId] ? players[room.guestId] : { score: 0 };
  const settings = room.settings || { vsMode: "duel" };
  const match = room.match || {};
  const answers = match.answers || {};
  const isKahoot = settings.vsMode === "kahoot";
  const iAmHost = room.hostId === prof.id;

  const p1Card = $("vs-p1-card");
  const p2Card = $("vs-p2-card");
  p1Card.className = `vs-p-card${iAmHost ? " me" : ""}${isKahoot && room.hostId && answers[room.hostId] ? " answered" : ""}`;
  p2Card.className = `vs-p-card${!iAmHost ? " me" : ""}${isKahoot && room.guestId && answers[room.guestId] ? " answered" : ""}`;

  p1Card.innerHTML = `
    <div class="vs-p-left">
      <span class="vs-p-name">Kurucu${iAmHost ? " (Sen)" : ""}</span>
    </div>
    <span class="vs-p-score">${hostP.score || 0}</span>
  `;
  p2Card.innerHTML = `
    <div class="vs-p-left">
      <span class="vs-p-name">Oyuncu${!iAmHost ? " (Sen)" : ""}</span>
    </div>
    <span class="vs-p-score">${guestP.score || 0}</span>
  `;
  $("vs-mode-pill").textContent = (VS_MODE_INFO[settings.vsMode] || VS_MODE_INFO.duel).label;
}

function syncVsResultsArray(room) {
  const prof = loadProfile();
  const match = room.match || {};
  const deckCodes = Array.isArray(match.deck) ? match.deck : [];
  const history = match.history || {};
  const vsMode = (room.settings && room.settings.vsMode) || "duel";

  state.deck = deckCodes.map((c) => COUNTRY_BY_CODE[c]).filter(Boolean);
  state.roundIdx = match.roundIdx || 0;
  state.results = new Array(state.deck.length).fill(null);

  for (let i = 0; i < state.deck.length; i++) {
    const h = history[i];
    if (!h) continue;
    if (vsMode === "duel") {
      state.results[i] = {
        country: state.deck[i],
        status: h.winnerId === prof.id ? "correct" : "missed",
        timeSec: h.timeSec || null
      };
    } else {
      const myAns = h.answers && h.answers[prof.id];
      state.results[i] = {
        country: state.deck[i],
        status: myAns && myAns.correct ? "correct" : "missed",
        timeSec: myAns ? myAns.timeSec : null
      };
    }
  }
}

function handleRoomSnapshot(room) {
  const prof = loadProfile();
  if (
    room.hostId !== prof.id &&
    room.guestId !== prof.id &&
    !(room.players && room.players[prof.id])
  ) {
    cleanupLocalVsState();
    if (state.screen === "vs-lobby" || state.screen === "game" || state.screen === "vs-end") {
      $("vs-menu-error").textContent = "Kurucu seni odadan çıkardı.";
      showScreen("vs-menu");
    }
    return;
  }
  state.vs.roomData = room;
  restoreVsPresenceIfPresent(room);
  state.vs.isHost = room.hostId === prof.id;

  if (room.status === "lobby") {
    clearTimers();
    clearVsHostTimer();
    state.mode = "solo";
    state.vs.renderedRoundKey = null;
    state.vs.myAnsweredRound = null;
    vsScoreboard.classList.add("hidden");
    renderVsLobby(room);
    const entering = state.screen !== "vs-lobby";
    if (entering) {
      showScreen("vs-lobby");
    }
    renderVsChat(room, entering);
    if (state.vs.isHost && !state.vs.startingMatch) {
      const hostP = room.players && room.hostId ? room.players[room.hostId] : null;
      const guestP = room.players && room.guestId ? room.players[room.guestId] : null;
      const bothReady = Boolean(
        hostP && hostP.connected !== false && hostP.ready === true &&
        room.guestId && guestP && guestP.connected !== false && guestP.ready === true
      );
      if (bothReady) {
        startVsMatch();
      }
    }
    return;
  }

  if (room.status === "playing" && room.match) {
    state.vs.startingMatch = false;
    state.mode = "vs";
    syncChoiceTheme();
    tournTopbar.classList.add("hidden");
    vsScoreboard.classList.remove("hidden");
    if (state.screen !== "game") {
      showScreen("game");
    }
    syncVsResultsArray(room);
    renderVsScoreboard(room);
    renderProgressCircles();
  syncChoiceTheme();

    const match = room.match;
    const roundIdx = match.roundIdx || 0;
    const roundKey = `${roundIdx}_${match.roundStartedAt || 0}`;
    const country = state.deck[roundIdx];
    if (!country) return;

    // 1) New round setup (synchronized reveal at roundStartedAt)
    if (state.vs.renderedRoundKey !== roundKey && match.roundState === "playing") {
      clearTimers();
      clearVsHostTimer();
      state.vs.renderedRoundKey = roundKey;
      state.vs.myAnsweredRound = null;
      state.vs.resolvingTimeoutKey = null;
      state.lockedInputValue = "";
      state.hintShown = false;

      roundLabel.textContent = `${roundIdx + 1}. Tur`;
      stageCard.className = "stage-card";
      setFlagImage(country);
      inputBox.className = "input-box";
      inputBox.classList.remove("hidden");
      choiceGrid.classList.add("hidden");
      choiceGrid.innerHTML = "";
      guessInput.value = "";
      timerFill.style.width = "100%";
      timerFill.style.backgroundColor = "var(--sage)";

      const revealVsRound = () => {
        state.vs.revealTimer = null;
        const latest = state.vs.roomData;
        if (
          state.mode !== "vs" ||
          state.vs.renderedRoundKey !== roundKey ||
          !latest ||
          latest.status !== "playing" ||
          !latest.match ||
          latest.match.roundState !== "playing"
        ) {
          return;
        }
        flagImg.style.visibility = "";
        state.roundState = "playing";
        state.roundStartMs = performance.now();
        renderPromptState();
        renderPlayingStatus();
        timerFill.style.width = "100%";
        timerFill.style.backgroundColor = "var(--sage)";
        state.rafId = requestAnimationFrame(tickTimer);
        focusGuessInput();

        if (state.vs.isHost) {
          const diffKey = (latest.settings && latest.settings.difficulty) || "easy";
          const cfg = DIFFICULTY_CONFIG[diffKey] || DIFFICULTY_CONFIG.easy;
          const totalMs = cfg.durationSec * 1000;
          state.vs.hostRoundTimer = setTimeout(() => {
            state.vs.hostRoundTimer = null;
            const cur = state.vs.roomData;
            if (
              cur &&
              cur.status === "playing" &&
              cur.match &&
              (cur.match.roundIdx || 0) === roundIdx &&
              cur.match.roundState === "playing"
            ) {
              handleVsRoundTimeout();
            }
          }, totalMs + 300);
        }
      };

      const waitMs = Math.max(0, Math.min(800, (match.roundStartedAt || 0) - getServerNow()));
      if (waitMs > 25) {
        state.roundState = "waiting";
        flagImg.style.visibility = "hidden";
        stageInfo.innerHTML = `<div class="prompt-text">Hazır ol...</div>`;
        statusLine.className = "status-line";
        statusLine.innerHTML = `<span>Bayrak açılıyor...</span>`;
        focusGuessInput();
        state.vs.revealTimer = setTimeout(revealVsRound, waitMs);
      } else {
        revealVsRound();
      }
    }

    // 2) Host answer checks (Kahoot or fair 400ms Duel window)
    const settings = room.settings || { vsMode: "duel", difficulty: "easy" };
    if (
      state.vs.isHost &&
      settings.vsMode === "kahoot" &&
      match.roundState === "playing" &&
      match.answers &&
      room.hostId &&
      room.guestId &&
      match.answers[room.hostId] &&
      match.answers[room.guestId]
    ) {
      hostResolveKahootRound(room, roundIdx);
      return;
    }

    if (
      state.vs.isHost &&
      settings.vsMode === "duel" &&
      match.roundState === "playing" &&
      match.answers
    ) {
      const hAns = room.hostId && match.answers[room.hostId] && match.answers[room.hostId].correct
        ? match.answers[room.hostId]
        : null;
      const gAns = room.guestId && match.answers[room.guestId] && match.answers[room.guestId].correct
        ? match.answers[room.guestId]
        : null;
      if (hAns && gAns) {
        hostResolveDuelRound(room, roundIdx);
        return;
      }
      if ((hAns || gAns) && state.vs.duelJudgeRoundKey !== roundKey) {
        state.vs.duelJudgeRoundKey = roundKey;
        state.vs.duelJudgeTimer = setTimeout(() => {
          state.vs.duelJudgeTimer = null;
          const latest = state.vs.roomData;
          if (
            latest &&
            latest.status === "playing" &&
            latest.match &&
            (latest.match.roundIdx || 0) === roundIdx &&
            latest.match.roundState === "playing"
          ) {
            hostResolveDuelRound(latest, roundIdx);
          }
        }, VS_DUEL_WINDOW_MS);
      }
    }

    // 3) Round resolved UI + host advance scheduling
    if (match.roundState === "resolved") {
      clearVsRoundTimer();
      applyVsResolvedUI(room, country, roundIdx);
      if (state.vs.isHost && !state.vs.hostAdvanceTimer) {
        state.vs.hostAdvanceTimer = setTimeout(() => {
          state.vs.hostAdvanceTimer = null;
          hostAdvanceVsRound();
        }, 1200);
      }
    }
    return;
  }

  if (room.status === "finished") {
    clearTimers();
    clearVsHostTimer();
    state.mode = "vs";
    vsScoreboard.classList.add("hidden");
    renderVsEndScreen(room);
    const entering = state.screen !== "vs-end";
    if (entering) {
      showScreen("vs-end");
    }
    renderVsChat(room, entering);
  }
}

function applyVsResolvedUI(room, country, roundIdx) {
  flagImg.style.visibility = "";
  if (state.roundState !== "resolved") {
    state.roundState = "resolved";
    clearTimers();
  }
  const prof = loadProfile();
  const match = room.match || {};
  const settings = room.settings || { vsMode: "duel" };
  const players = room.players || {};

  if (settings.vsMode === "duel") {
    const winnerId = match.winnerId;
    const winnerTime = match.winnerTimeSec;
    const answers = match.answers || {};
    const oppId = room.hostId === prof.id ? room.guestId : room.hostId;
    const myAns = answers[prof.id];
    const oppAns = oppId ? answers[oppId] : null;
    if (winnerId === prof.id) {
      state.lockedInputValue = country.name;
      guessInput.value = country.name;
      stageCard.className = "stage-card state-correct";
      inputBox.className = "input-box locked-ok";
      timerFill.style.backgroundColor = "var(--sage-bright)";
      statusLine.className = "status-line ok";
      const vsSuffix = oppAns && oppAns.correct && oppAns.timeSec != null
        ? ` · ${formatSn(winnerTime || 0.1)} vs ${formatSn(oppAns.timeSec)} sn`
        : ` · ${formatSn(winnerTime || 0.1)} sn`;
      statusLine.textContent = `⚡ İlk sen bildin! (+1${vsSuffix})`;
    } else if (winnerId === "__timeout__" || !winnerId) {
      state.lockedInputValue = guessInput.value;
      stageCard.className = "stage-card state-missed";
      inputBox.className = "input-box locked-miss";
      timerFill.style.width = "0%";
      statusLine.className = "status-line miss";
      statusLine.textContent = "Süre doldu";
    } else {
      const wName = winnerId === room.hostId ? "Kurucu" : "Oyuncu";
      state.lockedInputValue = guessInput.value;
      stageCard.className = "stage-card state-missed";
      inputBox.className = "input-box locked-miss";
      statusLine.className = "status-line miss";
      const vsSuffix = myAns && myAns.correct && myAns.timeSec != null
        ? ` (${formatSn(winnerTime || 0.1)} vs ${formatSn(myAns.timeSec)} sn)`
        : ` (${formatSn(winnerTime || 0.1)} sn)`;
      statusLine.textContent = `⚡ ${wName} daha hızlı bildi!${vsSuffix}`;
    }
  } else {
    const answers = match.answers || {};
    const myAns = answers[prof.id];
    const oppId = room.hostId === prof.id ? room.guestId : room.hostId;
    const oppAns = oppId ? answers[oppId] : null;
    const oppName = room.hostId === prof.id ? "Oyuncu" : "Kurucu";

    if (myAns && myAns.correct) {
      state.lockedInputValue = country.name;
      guessInput.value = country.name;
      stageCard.className = "stage-card state-correct";
      inputBox.className = "input-box locked-ok";
      timerFill.style.backgroundColor = "var(--sage-bright)";
      statusLine.className = "status-line ok";
    } else {
      state.lockedInputValue = guessInput.value;
      stageCard.className = "stage-card state-missed";
      inputBox.className = "input-box locked-miss";
      statusLine.className = "status-line miss";
    }
    const myTxt = myAns && myAns.correct ? `+${myAns.points}` : "0";
    const oppTxt = oppAns && oppAns.correct ? `+${oppAns.points}` : "0";
    statusLine.textContent = `Sen: ${myTxt} · ${oppName}: ${oppTxt}`;
  }

  stageInfo.innerHTML = `
    <div class="reveal-title"><span>${country.name}</span></div>
    <div class="reveal-sub">Başkent: ${country.capital} · ${country.continent}</div>
  `;
}

async function submitVsGuessCorrect() {
  const room = state.vs.roomData;
  const ref = state.vs.roomRef;
  if (!room || !ref || !room.match || state.roundState !== "playing") return;

  const prof = loadProfile();
  const roundIdx = room.match.roundIdx || 0;
  if (state.vs.myAnsweredRound === roundIdx) return;
  state.vs.myAnsweredRound = roundIdx;

  const settings = room.settings || { vsMode: "duel", difficulty: "easy" };
  const cfg = DIFFICULTY_CONFIG[settings.difficulty] || DIFFICULTY_CONFIG.easy;
  const elapsedMs = Math.min(cfg.durationSec * 1000, Math.max(50, Math.round(performance.now() - state.roundStartMs)));
  const elapsedSec = elapsedMs / 1000;
  const country = state.deck[roundIdx];

  if (settings.vsMode === "duel") {
    state.roundState = "resolved";
    clearTimers();
    state.lockedInputValue = country.name;
    guessInput.value = country.name;
    inputBox.className = "input-box locked-ok";
    statusLine.className = "status-line ok";
    statusLine.textContent = `⚡ Gönderildi (${formatSn(elapsedSec)} sn) · Karşılaştırılıyor...`;

    await ref.child(`match/answers/${prof.id}`).set({
      correct: true,
      timeMs: elapsedMs,
      timeSec: elapsedSec
    }).catch(() => {});
  } else {
    // Kahoot mode: compute speed points 500..1000
    state.roundState = "resolved";
    clearTimers();
    const totalMs = cfg.durationSec * 1000;
    const remainingRatio = Math.max(0, Math.min(1, 1 - elapsedMs / totalMs));
    const points = Math.round(500 + 500 * remainingRatio);

    state.lockedInputValue = country.name;
    guessInput.value = country.name;
    stageCard.className = "stage-card state-correct";
    inputBox.className = "input-box locked-ok";
    timerFill.style.backgroundColor = "var(--sage-bright)";
    stageInfo.innerHTML = `
      <div class="reveal-title"><span>${country.name}</span></div>
      <div class="reveal-sub">Başkent: ${country.capital} · ${country.continent}</div>
    `;
    statusLine.className = "status-line ok";
    statusLine.textContent = `+${points} puan (${formatSn(elapsedSec)} sn) · Rakip bekleniyor...`;

    await ref.child(`match/answers/${prof.id}`).set({
      correct: true,
      points,
      timeSec: elapsedSec
    });
    ref.child("players").child(prof.id).transaction((p) => {
      if (!p) return p;
      p.score = (p.score || 0) + points;
      p.correctCount = (p.correctCount || 0) + 1;
      p.totalTimeMs = (p.totalTimeMs || 0) + elapsedMs;
      return p;
    });
  }
}

async function submitVsKahootMiss(skipped = true) {
  const room = state.vs.roomData;
  const ref = state.vs.roomRef;
  if (!room || !ref || !room.match || state.roundState !== "playing") return;
  const settings = room.settings || { vsMode: "duel" };
  if (settings.vsMode !== "kahoot") return;

  const prof = loadProfile();
  const roundIdx = room.match.roundIdx || 0;
  if (state.vs.myAnsweredRound === roundIdx) return;
  state.vs.myAnsweredRound = roundIdx;
  state.roundState = "resolved";
  clearTimers();

  const country = state.deck[roundIdx];
  state.lockedInputValue = guessInput.value;
  stageCard.className = "stage-card state-missed";
  inputBox.className = isChoiceMode() ? "input-box locked-miss hidden" : "input-box locked-miss";
  if (!skipped) {
    timerFill.style.width = "0%";
  }
  stageInfo.innerHTML = `
    <div class="reveal-title"><span>${country.name}</span></div>
    <div class="reveal-sub">Başkent: ${country.capital} · ${country.continent}</div>
  `;
  statusLine.className = "status-line miss";
  statusLine.textContent = skipped ? "Pas geçildi · Rakip bekleniyor..." : "Süre doldu (0 puan) · Rakip bekleniyor...";

  await ref.child(`match/answers/${prof.id}`).set({
    correct: false,
    points: 0,
    timeSec: null
  });
}

function hostResolveKahootRound(room, roundIdx) {
  const ref = state.vs.roomRef;
  if (!ref || !room || !room.match) return;
  clearVsRoundTimer();
  const key = `kahoot_${roundIdx}`;
  if (state.vs.resolvingTimeoutKey === key) return;
  state.vs.resolvingTimeoutKey = key;

  const country = state.deck[roundIdx];

  ref.child("match").transaction((m) => {
    if (!m || m.roundIdx !== roundIdx || m.roundState !== "playing") return;
    if (!m.answers) m.answers = {};
    if (room.hostId && !m.answers[room.hostId]) {
      m.answers[room.hostId] = { correct: false, points: 0, timeSec: null };
    }
    if (room.guestId && !m.answers[room.guestId]) {
      m.answers[room.guestId] = { correct: false, points: 0, timeSec: null };
    }
    const histAnswers = {};
    if (room.hostId) histAnswers[room.hostId] = m.answers[room.hostId];
    if (room.guestId) histAnswers[room.guestId] = m.answers[room.guestId];
    m.roundState = "resolved";
    if (!m.history) m.history = {};
    m.history[roundIdx] = {
      code: country ? country.code : "",
      answers: histAnswers
    };
    return m;
  }).catch(() => {
    if (state.vs.resolvingTimeoutKey === key) {
      state.vs.resolvingTimeoutKey = null;
    }
  });
}

function hostResolveDuelRound(room, roundIdx) {
  const ref = state.vs.roomRef;
  if (!ref || !room || !room.match) return;
  clearVsRoundTimer();
  const key = `duel_${roundIdx}`;
  if (state.vs.resolvingTimeoutKey === key) return;
  state.vs.resolvingTimeoutKey = key;

  const country = state.deck[roundIdx];

  ref.child("match").transaction((m) => {
    if (!m || m.roundIdx !== roundIdx || m.roundState !== "playing") return;
    const answers = m.answers || {};
    const hAns = room.hostId && answers[room.hostId] && answers[room.hostId].correct ? answers[room.hostId] : null;
    const gAns = room.guestId && answers[room.guestId] && answers[room.guestId].correct ? answers[room.guestId] : null;

    let winnerId = "__timeout__";
    let winnerTimeSec = null;
    if (hAns && gAns) {
      const hMs = Number(hAns.timeMs || Math.round((hAns.timeSec || 10) * 1000));
      const gMs = Number(gAns.timeMs || Math.round((gAns.timeSec || 10) * 1000));
      if (hMs < gMs) {
        winnerId = room.hostId;
        winnerTimeSec = hAns.timeSec || hMs / 1000;
      } else if (gMs < hMs) {
        winnerId = room.guestId;
        winnerTimeSec = gAns.timeSec || gMs / 1000;
      } else {
        winnerId = roundIdx % 2 === 0 ? room.hostId : room.guestId;
        winnerTimeSec = (winnerId === room.hostId ? hAns.timeSec : gAns.timeSec) || hMs / 1000;
      }
    } else if (hAns) {
      winnerId = room.hostId;
      winnerTimeSec = hAns.timeSec || (hAns.timeMs ? hAns.timeMs / 1000 : null);
    } else if (gAns) {
      winnerId = room.guestId;
      winnerTimeSec = gAns.timeSec || (gAns.timeMs ? gAns.timeMs / 1000 : null);
    }

    m.winnerId = winnerId;
    m.winnerTimeSec = winnerTimeSec;
    m.roundState = "resolved";
    if (!m.history) m.history = {};
    m.history[roundIdx] = {
      code: country ? country.code : "",
      winnerId,
      timeSec: winnerTimeSec
    };
    return m;
  }).then((res) => {
    if (!res || !res.committed || !res.snapshot) return;
    const resolvedMatch = res.snapshot.val();
    if (!resolvedMatch || !resolvedMatch.winnerId || resolvedMatch.winnerId === "__timeout__") return;
    const wId = resolvedMatch.winnerId;
    const wMs = Math.max(50, Math.round((resolvedMatch.winnerTimeSec || 0.1) * 1000));
    ref.child("players").child(wId).transaction((p) => {
      if (!p) return p;
      p.score = (p.score || 0) + 1;
      p.correctCount = (p.correctCount || 0) + 1;
      p.totalTimeMs = (p.totalTimeMs || 0) + wMs;
      return p;
    });
  }).catch(() => {
    if (state.vs.resolvingTimeoutKey === key) {
      state.vs.resolvingTimeoutKey = null;
    }
  });
}

function handleVsRoundTimeout() {
  const room = state.vs.roomData;
  const ref = state.vs.roomRef;
  if (!room || !ref || !room.match) return;
  const roundIdx = room.match.roundIdx || 0;
  const settings = room.settings || { vsMode: "duel" };

  if (state.vs.isHost) {
    if (settings.vsMode === "duel") {
      hostResolveDuelRound(room, roundIdx);
    } else {
      hostResolveKahootRound(room, roundIdx);
    }
  } else {
    if (settings.vsMode === "kahoot") {
      submitVsKahootMiss(false);
    } else {
      state.roundState = "resolved";
      clearTimers();
      timerFill.style.width = "0%";
    }
  }
}

function hostAdvanceVsRound() {
  const room = state.vs.roomData;
  const ref = state.vs.roomRef;
  if (!state.vs.isHost || !room || !ref || !room.match || room.status !== "playing") return;
  const deckLen = Array.isArray(room.match.deck) ? room.match.deck.length : 0;
  const nextIdx = (room.match.roundIdx || 0) + 1;

  if (nextIdx < deckLen) {
    ref.child("match").update({
      roundIdx: nextIdx,
      roundStartedAt: Math.round(getServerNow() + VS_SYNC_LEAD_MS),
      roundState: "playing",
      winnerId: null,
      winnerTimeSec: null,
      answers: null
    }).catch(() => {});
  } else {
    ref.update({ status: "finished" }).catch(() => {});
  }
}

function renderVsEndScreen(room) {
  guessInput.blur();
  const prof = loadProfile();
  const players = room.players || {};
  const hostP = players[room.hostId] || { score: 0, correctCount: 0, totalTimeMs: 0 };
  const guestP = players[room.guestId] || { score: 0, correctCount: 0, totalTimeMs: 0 };
  const settings = room.settings || { vsMode: "duel", rounds: 10 };
  const match = room.match || {};
  const deckCodes = Array.isArray(match.deck) ? match.deck : [];
  const total = deckCodes.length || settings.rounds || 10;
  const history = match.history || {};

  const myId = prof.id;
  const oppId = room.hostId === myId ? room.guestId : room.hostId;
  const iAmHost = myId === room.hostId;
  const myLabel = iAmHost ? "Kurucu (Sen)" : "Oyuncu (Sen)";
  const oppLabel = iAmHost ? "Oyuncu" : "Kurucu";
  const myP = iAmHost ? hostP : guestP;
  const oppP = iAmHost ? guestP : hostP;
  const myScore = myP.score || 0;
  const oppScore = oppP.score || 0;

  const modeName = (VS_MODE_INFO[settings.vsMode] || VS_MODE_INFO.duel).label;
  $("vs-end-mode-label").textContent = `${modeName} · ${total} Tur`;
  $("vs-end-room-badge").innerHTML = `Oda: <strong>${room.code || state.vs.roomCode || "-----"}</strong>`;

  if (myScore > oppScore) {
    $("vs-end-title").textContent = "Kazandın! 🏆";
    $("vs-end-subtitle").textContent = `${oppLabel} karşısında ${myScore} - ${oppScore} üstünlük sağladın.`;
  } else if (myScore < oppScore) {
    $("vs-end-title").textContent = "Kaybettin";
    $("vs-end-subtitle").textContent = `${oppLabel} ${oppScore} - ${myScore} önde bitirdi.`;
  } else {
    $("vs-end-title").textContent = "Berabere!";
    $("vs-end-subtitle").textContent = `İkiniz de ${myScore} puanla bitirdiniz.`;
  }

  const fmtMeta = (p) => {
    const c = p.correctCount || 0;
    const avg = c > 0 && p.totalTimeMs ? ` · Ort. ${formatSn((p.totalTimeMs / 1000) / c)} sn` : "";
    return `${c}/${total} doğru${avg}`;
  };

  const pList = [
    { label: "Kurucu" + (iAmHost ? " (Sen)" : ""), p: hostP, isWin: (hostP.score || 0) > (guestP.score || 0) },
    { label: "Oyuncu" + (!iAmHost ? " (Sen)" : ""), p: guestP, isWin: (guestP.score || 0) > (hostP.score || 0) }
  ];
  $("vs-end-scores").innerHTML = pList.map((entry) => `
    <div class="vs-end-card${entry.isWin ? " winner" : ""}">
      <div class="vs-end-head">
        <span class="vs-end-name">${entry.label}</span>
      </div>
      <div class="vs-end-pts">${entry.p.score || 0}</div>
      <div class="vs-end-meta">${fmtMeta(entry.p)}</div>
    </div>
  `).join("");

  const listEl = $("vs-history-list");
  listEl.innerHTML = "";
  for (let i = 0; i < deckCodes.length; i++) {
    const country = COUNTRY_BY_CODE[deckCodes[i]];
    if (!country) continue;
    const h = history[i];
    let badgeClass = "miss";
    let badgeTxt = "−";
    if (h) {
      if (settings.vsMode === "duel") {
        if (h.winnerId === myId) {
          badgeClass = "ok";
          badgeTxt = `✓ Sen · ${formatSn(h.timeSec || 0.1)} sn`;
        } else if (h.winnerId && h.winnerId !== "__timeout__") {
          const wName = h.winnerId === room.hostId ? "Kurucu" : "Oyuncu";
          badgeTxt = `${wName} · ${formatSn(h.timeSec || 0.1)} sn`;
        }
      } else {
        const myAns = h.answers && h.answers[myId];
        const oppAns = oppId && h.answers && h.answers[oppId];
        const myPts = myAns && myAns.correct ? `+${myAns.points}` : "0";
        const oppPts = oppAns && oppAns.correct ? `+${oppAns.points}` : "0";
        if (myAns && myAns.correct) badgeClass = "ok";
        badgeTxt = `${myPts} / ${oppPts}`;
      }
    }
    const row = document.createElement("div");
    row.className = "history-item";
    row.innerHTML = `
      <div class="history-left">
        <img class="history-flag" src="${getFlagSrc(country.code)}" alt="${country.name}" />
        <span class="history-name">${country.name}</span>
      </div>
      <span class="history-badge ${badgeClass}">${badgeTxt}</span>
    `;
    listEl.appendChild(row);
  }
}


// =========================================================================
// INPUT EVENTS (Auto-accept on every keystroke)
// =========================================================================
guessInput.addEventListener("beforeinput", (e) => {
  if (state.roundState !== "playing") {
    e.preventDefault();
  }
});

guessInput.addEventListener("input", () => {
  if (state.roundState !== "playing") {
    guessInput.value = state.lockedInputValue;
    return;
  }
  const country = state.deck[state.roundIdx];
  if (isGuessMatch(guessInput.value, country)) {
    if (state.mode === "vs") {
      submitVsGuessCorrect();
    } else if (state.mode === "tournament") {
      submitTournGuessCorrect();
    } else {
      resolveCorrect();
    }
  }
});

function triggerManualCheck() {
  if (state.roundState === "resolved") {
    if (state.mode !== "vs" && state.mode !== "tournament") {
      advanceRound();
    }
    return;
  }
  if (state.roundState !== "playing") return;
  const country = state.deck[state.roundIdx];
  if (isGuessMatch(guessInput.value, country)) {
    if (state.mode === "vs") {
      submitVsGuessCorrect();
    } else if (state.mode === "tournament") {
      submitTournGuessCorrect();
    } else {
      resolveCorrect();
    }
  } else if (guessInput.value.trim().length > 0) {
    inputBox.classList.remove("shake");
    void inputBox.offsetWidth;
    inputBox.classList.add("shake");
  }
  focusGuessInput();
}

submitBtn.addEventListener("mousedown", (e) => e.preventDefault());
submitBtn.addEventListener("click", triggerManualCheck);
stageCard.addEventListener("mousedown", (e) => e.preventDefault());
stageCard.addEventListener("click", () => {
  if (state.screen === "game") {
    focusGuessInput();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.target && e.target.classList && (e.target.classList.contains("vs-chat-input") || e.target.classList.contains("tourn-text-input"))) {
    return;
  }
  if (state.shareOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeShareModal();
    }
    return;
  }
  if (state.screen === "start" && e.key === "Enter") {
    e.preventDefault();
    startGame();
  } else if (state.screen === "vs-join" && e.key === "Enter") {
    e.preventDefault();
    joinVsRoom($("vs-code-input").value);
  } else if (state.screen === "game") {
    if (isChoiceMode() && state.roundState === "playing" && ["1", "2", "3", "4"].includes(e.key)) {
      e.preventDefault();
      const btn = choiceGrid.querySelectorAll(".choice-btn")[Number(e.key) - 1];
      if (btn && !btn.disabled) btn.click();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (isChoiceMode() && state.roundState === "resolved") {
        advanceRound();
      } else {
        triggerManualCheck();
      }
    } else if (e.key === "Escape" && state.roundState === "playing") {
      e.preventDefault();
      if (state.mode === "vs") {
        submitVsKahootMiss();
      } else if (state.mode === "tournament") {
        submitTournMiss(true);
      } else {
        resolveMissed(true);
      }
    }
  } else if (state.screen === "end" && e.key === "Enter") {
    e.preventDefault();
    if (state.isPractice && getMissedCountries().length > 0) {
      startPracticeMistakes();
    } else {
      startGame();
    }
  } else if (state.screen === "stats" && e.key === "Escape") {
    e.preventDefault();
    goToMenu();
  }
});

// =========================================================================
// MOBILE KEYBOARD / VISUAL VIEWPORT SYNC
// =========================================================================
let baseViewportHeight = window.visualViewport
  ? Math.max(window.innerHeight, window.visualViewport.height)
  : window.innerHeight;

function syncKeyboardViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  if (vv.height > baseViewportHeight) {
    baseViewportHeight = vv.height;
  }
  const isCompactOrTouch = window.innerWidth <= 768 || navigator.maxTouchPoints > 0;
  const keyboardOpen = isCompactOrTouch && vv.height < baseViewportHeight * 0.78;
  document.body.classList.toggle("kbd-open", keyboardOpen && state.screen === "game");

  if (keyboardOpen && state.screen === "game") {
    document.body.style.minHeight = `${Math.round(vv.height)}px`;
    if (window.scrollY !== 0) {
      window.scrollTo(0, 0);
    }
  } else {
    document.body.style.minHeight = "";
  }
}

if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", syncKeyboardViewport);
  window.visualViewport.addEventListener("scroll", syncKeyboardViewport);
}
window.addEventListener("resize", () => {
  if (state.screen === "game") {
    renderProgressCircles();
  syncChoiceTheme();
  }
});
window.addEventListener("orientationchange", () => {
  setTimeout(() => {
    baseViewportHeight = window.visualViewport
      ? Math.max(window.innerHeight, window.visualViewport.height)
      : window.innerHeight;
    syncKeyboardViewport();
    if (state.screen === "game") {
      renderProgressCircles();
  syncChoiceTheme();
    }
  }, 200);
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    syncPresenceStatus(true);
    if (restFallbackActive) {
      pollRestAdminEvents();
    }
    if (state.vs.roomRef && state.vs.roomData) {
      restoreVsPresenceIfPresent(state.vs.roomData, true);
    }
  }
});

// Init
loadProfile();
updateStartBestBadge();
syncKeyboardViewport();
trackUsageMetric("visits");
checkOnlineEnabledOnce();
initLiveClientFeatures();

const urlHostCode = new URLSearchParams(location.search).get("kur");
const urlRoomCode = new URLSearchParams(location.search).get("oda");
if (urlHostCode && /^[A-Za-z0-9]{5}$/.test(urlHostCode.trim())) {
  try { history.replaceState(null, "", location.pathname); } catch {}
  createOrClaimHostedRoom(urlHostCode.trim().toUpperCase());
} else if (urlRoomCode && /^[A-Za-z0-9]{5}$/.test(urlRoomCode.trim())) {
  $("vs-code-input").value = urlRoomCode.trim().toUpperCase();
  showScreen("vs-join");
  setTimeout(() => $("vs-code-input").focus(), 40);
}

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.protocol === "http:")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}
