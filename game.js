const LEGACY_STORAGE_KEY = "bayrak_oyunu_best_v1";
const STORAGE_KEY = "bayrak_oyunu_stats_v2";
const PROFILE_STORAGE_KEY = "bayrak_oyunu_profile_v1";

// =========================================================================
// NORMALIZATION & EQUAL-PROBABILITY SHUFFLE
// =========================================================================
function normalizeAnswer(str) {
  if (!str) return "";
  return str
    .replace(/İ/g, "i")
    .replace(/I/g, "i")
    .replace(/ı/g, "i")
    .toLowerCase()
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/[âàá]/g, "a")
    .replace(/[îìí]/g, "i")
    .replace(/[ûùú]/g, "u")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildAnswerSet(country) {
  const variants = [country.name, ...(country.aliases || [])];
  const set = new Set();
  for (const v of variants) {
    const norm = normalizeAnswer(v);
    if (norm) {
      set.add(norm);
      set.add(norm.replace(/\s+/g, ""));
    }
  }
  return set;
}

// Precompute normalized answer sets for instant O(1) lookup on keystroke
for (const c of COUNTRIES) {
  c._answerSet = buildAnswerSet(c);
}

function isGuessMatch(inputVal, country) {
  const norm = normalizeAnswer(inputVal);
  if (!norm) return false;
  const compact = norm.replace(/\s+/g, "");
  return country._answerSet.has(norm) || country._answerSet.has(compact);
}

function cryptoRandInt(maxExclusive) {
  if (window.crypto && window.crypto.getRandomValues) {
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    const buf = new Uint32Array(1);
    let r;
    do {
      window.crypto.getRandomValues(buf);
      r = buf[0];
    } while (r >= limit);
    return r % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

function shuffleEqual(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = cryptoRandInt(i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function buildWeightedDeck(difficulty, count) {
  const cfg = DIFFICULTY_CONFIG[difficulty] || DIFFICULTY_CONFIG.easy;
  const pool = COUNTRIES.filter((c) => c.tier <= cfg.maxTier);
  const target = Math.min(count, pool.length);
  if (target >= pool.length || cfg.maxTier <= 1) {
    return shuffleEqual(pool).slice(0, target);
  }

  const weights = DIFFICULTY_TIER_WEIGHTS[difficulty] || { 1: 100 };
  const buckets = [];
  for (let t = 1; t <= cfg.maxTier; t++) {
    const items = shuffleEqual(pool.filter((c) => c.tier === t));
    const weight = weights[t] || 1;
    if (items.length > 0 && weight > 0) {
      buckets.push({ items, weight });
    }
  }

  const picked = [];
  while (picked.length < target && buckets.length > 0) {
    let totalWeight = 0;
    for (const b of buckets) totalWeight += b.weight;
    let r = cryptoRandInt(totalWeight);
    let chosenIdx = buckets.length - 1;
    for (let i = 0; i < buckets.length; i++) {
      if (r < buckets[i].weight) {
        chosenIdx = i;
        break;
      }
      r -= buckets[i].weight;
    }
    picked.push(buckets[chosenIdx].items.pop());
    if (buckets[chosenIdx].items.length === 0) {
      buckets.splice(chosenIdx, 1);
    }
  }

  return shuffleEqual(picked);
}

function formatSn(sec) {
  return sec.toFixed(1).replace(".", ",");
}

// =========================================================================
// STATE & DOM REFS
// =========================================================================
const state = {
  screen: "start", // start | vs-menu | vs-join | vs-lobby | game | end | vs-end | stats
  mode: "solo", // solo | vs
  difficulty: "easy",
  roundOption: "10",
  isPractice: false,
  practiceMode: "text",
  statsTab: "scores", // scores | mistakes
  resetConfirmTimer: null,
  deck: [],
  roundIdx: 0,
  results: [], // { country, status: 'correct'|'missed', timeSec }
  roundState: "playing", // playing | resolved
  lockedInputValue: "",
  hintShown: false,
  roundStartMs: 0,
  rafId: null,
  advanceTimeoutId: null,
  lastSummary: null,
  shareOpen: false,
  shareBlob: null,
  shareDataUrl: null,
  shareToastTimer: null,
  profile: null,
  vs: {
    roomCode: null,
    roomRef: null,
    roomData: null,
    isHost: false,
    startingMatch: false,
    renderedRoundKey: null,
    myAnsweredRound: null,
    revealTimer: null,
    duelJudgeTimer: null,
    duelJudgeRoundKey: null,
    hostRoundTimer: null,
    hostAdvanceTimer: null,
    resolvingTimeoutKey: null,
    copyTimer: null,
    lastChatSig: null,
    lastChatMs: 0,
    connectedRef: null,
    connectedCb: null,
    onDisconnectMode: null,
    chatEnabled: false
  },
  tourn: {
    data: null,
    joined: false,
    isAdminUnlocked: false,
    renderedRoundKey: null,
    myAnsweredRound: null,
    revealTimer: null,
    boardRafId: null,
    adminRoundTimer: null,
    adminBoardTimer: null,
    adminTimerKey: null,
    adminBoardKey: null,
    connectedRef: null,
    connectedCb: null,
    setupDiff: "easy",
    setupRounds: 10
  }
};

const $ = (id) => document.getElementById(id);

const startScreen = $("start-screen");
const vsMenuScreen = $("vs-menu-screen");
const vsJoinScreen = $("vs-join-screen");
const vsLobbyScreen = $("vs-lobby-screen");
const gameScreen = $("game-screen");
const endScreen = $("end-screen");
const vsEndScreen = $("vs-end-screen");
const statsScreen = $("stats-screen");
const tournJoinScreen = $("tourn-join-screen");
const tournLobbyScreen = $("tourn-lobby-screen");
const tournBoardScreen = $("tourn-board-screen");
const bestBadge = $("best-badge");
const startMissedPill = $("start-missed-pill");
const vsScoreboard = $("vs-scoreboard");
const tournTopbar = $("tourn-topbar");

const roundLabel = $("round-label");
const progressCircles = $("progress-circles");
const stageCard = $("stage-card");
const flagImg = $("flag-img");
const stageInfo = $("stage-info");
const inputBox = $("input-box");
const guessInput = $("guess-input");
const submitBtn = $("submit-btn");
const choiceGrid = $("choice-grid");
const statusLine = $("status-line");
const timerFill = $("timer-fill");

function isChoiceMode() {
  return state.mode === "solo" && state.isPractice && state.practiceMode === "choice";
}

function formatMissedCount(val) {
  const rounded = Math.round(Number(val || 0) * 10) / 10;
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(1).replace(".", ",");
}

function syncChoiceTheme() {
  const practiceBtn = $("practice-mistakes-btn");
  if (practiceBtn) {
    practiceBtn.classList.toggle("choice-amber", state.practiceMode === "choice");
  }
  const inChoiceGame = isChoiceMode();
  gameScreen.classList.toggle("theme-choice", inChoiceGame);
  const inChoiceSummary = Boolean(
    state.lastSummary ? state.lastSummary.isChoice : inChoiceGame
  );
  endScreen.classList.toggle("theme-choice", inChoiceSummary);
  const shareModal = $("share-modal-backdrop");
  if (shareModal) {
    shareModal.classList.toggle("theme-choice", inChoiceSummary);
  }
}

function focusGuessInput() {
  try {
    guessInput.focus({ preventScroll: true });
  } catch {
    guessInput.focus();
  }
}

// =========================================================================
// STORAGE & STATS HELPERS
// =========================================================================
let memoryStats = null;

function createEmptyStats() {
  return { bestByMode: {}, recentGames: [], countryStats: {} };
}

function loadStats() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      memoryStats = {
        bestByMode: parsed.bestByMode || {},
        recentGames: Array.isArray(parsed.recentGames) ? parsed.recentGames : [],
        countryStats: parsed.countryStats || {}
      };
      return memoryStats;
    }
    // Migrate legacy v1 best scores if present
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      const migrated = createEmptyStats();
      for (const [diff, val] of Object.entries(legacy)) {
        if (!val || typeof val.score !== "number" || typeof val.total !== "number") continue;
        const cfg = DIFFICULTY_CONFIG[diff];
        const roundKey = cfg && val.total === cfg.poolSize ? "all" : String(val.total);
        migrated.bestByMode[`${diff}_${roundKey}`] = {
          score: val.score,
          total: val.total,
          pct: val.pct ?? (val.total > 0 ? val.score / val.total : 0),
          avgTime: null,
          date: Date.now()
        };
      }
      saveStats(migrated);
      return memoryStats;
    }
    if (!memoryStats) {
      memoryStats = createEmptyStats();
    }
    return memoryStats;
  } catch {}
  if (!memoryStats) {
    memoryStats = createEmptyStats();
  }
  return memoryStats;
}

function saveStats(stats) {
  memoryStats = stats;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
  } catch {}
}

function recordCountryOutcome(code, isCorrect, options = {}) {
  const { isPractice = false, practiceMode = "text" } = options;
  const stats = loadStats();
  const prev = stats.countryStats[code] || { seen: 0, correct: 0, missed: 0, lastMissedAt: null };
  prev.seen += 1;
  if (isCorrect) {
    prev.correct += 1;
    if (isPractice && prev.missed > 0) {
      const step = practiceMode === "choice" ? 0.5 : 1;
      prev.missed = Math.round(Math.max(0, prev.missed - step) * 10) / 10;
    }
  } else if (!isPractice) {
    prev.missed = Math.round((prev.missed + 1) * 10) / 10;
    prev.lastMissedAt = Date.now();
  }
  stats.countryStats[code] = prev;
  saveStats(stats);
  return prev.missed;
}

function recordCompletedGame(diff, roundOption, score, total, avgTime) {
  const stats = loadStats();
  const key = `${diff}_${roundOption}`;
  const prev = stats.bestByMode[key];
  const pct = total > 0 ? score / total : 0;
  const now = Date.now();

  const isNewRecord =
    score > 0 &&
    (!prev ||
      score > prev.score ||
      (score === prev.score && avgTime !== null && (prev.avgTime === null || avgTime < prev.avgTime)));

  if (isNewRecord) {
    stats.bestByMode[key] = { score, total, pct, avgTime, date: now };
  }

  stats.recentGames.unshift({ diff, roundOption, score, total, pct, avgTime, date: now });
  if (stats.recentGames.length > 20) {
    stats.recentGames.length = 20;
  }

  saveStats(stats);
  return { best: stats.bestByMode[key], isNewRecord };
}

function getMissedCountries() {
  const stats = loadStats();
  const items = [];
  for (const [code, stat] of Object.entries(stats.countryStats)) {
    if (!stat || stat.missed <= 0) continue;
    const country = COUNTRY_BY_CODE[code];
    if (!country) continue;
    const missRate = stat.seen > 0 ? stat.missed / stat.seen : 1;
    items.push({ country, stat, missRate });
  }
  items.sort((a, b) => {
    if (b.stat.missed !== a.stat.missed) return b.stat.missed - a.stat.missed;
    if (b.missRate !== a.missRate) return b.missRate - a.missRate;
    return (b.stat.lastMissedAt || 0) - (a.stat.lastMissedAt || 0);
  });
  return items;
}

function resetAllStats() {
  memoryStats = createEmptyStats();
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {}
}

function formatShortDate(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${dd}.${mm} ${hh}:${min}`;
}

function updateStartBestBadge() {
  const stats = loadStats();
  const key = `${state.difficulty}_${state.roundOption}`;
  const b = stats.bestByMode[key];
  bestBadge.innerHTML = b
    ? `En İyi: <strong>${b.score}/${b.total}</strong>`
    : `En İyi: <strong>—</strong>`;

  const missedCount = getMissedCountries().length;
  if (missedCount > 0) {
    startMissedPill.textContent = String(missedCount);
    startMissedPill.classList.remove("hidden");
  } else {
    startMissedPill.classList.add("hidden");
  }
}

// =========================================================================
// NAVIGATION, START & STATS SCREEN
// =========================================================================
function showScreen(name, opts = {}) {
  const fromPop = Boolean(opts && opts.fromPop);
  const prevScreen = state.screen;
  if (state.shareOpen) {
    closeShareModal();
  }
  state.screen = name;
  startScreen.classList.toggle("hidden", name !== "start");
  vsMenuScreen.classList.toggle("hidden", name !== "vs-menu");
  vsJoinScreen.classList.toggle("hidden", name !== "vs-join");
  vsLobbyScreen.classList.toggle("hidden", name !== "vs-lobby");
  gameScreen.classList.toggle("hidden", name !== "game");
  endScreen.classList.toggle("hidden", name !== "end");
  vsEndScreen.classList.toggle("hidden", name !== "vs-end");
  statsScreen.classList.toggle("hidden", name !== "stats");
  tournJoinScreen.classList.toggle("hidden", name !== "tourn-join");
  tournLobbyScreen.classList.toggle("hidden", name !== "tourn-lobby");
  tournBoardScreen.classList.toggle("hidden", name !== "tourn-board");
  syncKeyboardViewport();
  if (typeof syncPresenceStatus === "function") syncPresenceStatus();

  if (!fromPop && window.history && typeof window.history.pushState === "function") {
    try {
      const curState = window.history.state;
      if (name === "start") {
        if (!curState || curState.screen !== "start") {
          window.history.replaceState({ screen: "start" }, "");
        }
      } else if (prevScreen === "start" || !curState || curState.screen === "start") {
        window.history.pushState({ screen: name }, "");
      } else if (prevScreen === "vs-menu" && name === "vs-join") {
        window.history.pushState({ screen: "vs-join" }, "");
      } else if (prevScreen !== name) {
        window.history.replaceState({ screen: name }, "");
      }
    } catch {}
  }
}

function renderStatsPanel() {
  const stats = loadStats();
  const missedList = getMissedCountries();

  $("tab-btn-mistakes").textContent = missedList.length > 0
    ? `Hatalı Bayraklar (${missedList.length})`
    : "Hatalı Bayraklar";

  $("tab-btn-scores").classList.toggle("active", state.statsTab === "scores");
  $("tab-btn-mistakes").classList.toggle("active", state.statsTab === "mistakes");
  $("tab-scores").classList.toggle("hidden", state.statsTab !== "scores");
  $("tab-mistakes").classList.toggle("hidden", state.statsTab !== "mistakes");

  // 1) Full-pool records (easy_all / medium_all / hard_all)
  const fullGrid = $("full-records-grid");
  fullGrid.innerHTML = "";
  for (const diff of ["easy", "medium", "hard"]) {
    const cfg = DIFFICULTY_CONFIG[diff];
    const rec = stats.bestByMode[`${diff}_all`];
    const card = document.createElement("div");
    card.className = "record-card";
    if (rec) {
      const pct = Math.round(rec.pct * 100);
      const avgTxt = rec.avgTime !== null ? ` · ${formatSn(rec.avgTime)} sn` : "";
      card.innerHTML = `
        <div class="record-diff">${cfg.label} (${cfg.poolSize})</div>
        <div class="record-score">${rec.score}/${rec.total}</div>
        <div class="record-meta">%${pct}${avgTxt}<br />${formatShortDate(rec.date)}</div>
      `;
    } else {
      card.innerHTML = `
        <div class="record-diff">${cfg.label} (${cfg.poolSize})</div>
        <div class="record-score">—</div>
        <div class="record-meta">Henüz oynanmadı</div>
      `;
    }
    fullGrid.appendChild(card);
  }

  // 2) Matrix of all modes
  const matrixBody = $("matrix-body");
  matrixBody.innerHTML = "";
  for (const diff of ["easy", "medium", "hard"]) {
    const tr = document.createElement("tr");
    const cfg = DIFFICULTY_CONFIG[diff];
    let cells = `<td>${cfg.label}</td>`;
    for (const rOpt of ["5", "10", "20", "all"]) {
      const rec = stats.bestByMode[`${diff}_${rOpt}`];
      cells += rec
        ? `<td class="has-val">${rec.score}/${rec.total}</td>`
        : `<td>—</td>`;
    }
    tr.innerHTML = cells;
    matrixBody.appendChild(tr);
  }

  // 3) Recent games
  const recentEl = $("recent-list");
  recentEl.innerHTML = "";
  if (stats.recentGames.length === 0) {
    recentEl.innerHTML = `<div class="empty-state">Henüz tamamlanmış oyun yok.</div>`;
  } else {
    for (const g of stats.recentGames) {
      const cfg = DIFFICULTY_CONFIG[g.diff] || { label: g.diff };
      const rLabel = g.roundOption === "all" ? "Tümü" : `${g.roundOption} Tur`;
      const item = document.createElement("div");
      item.className = "recent-item";
      item.innerHTML = `
        <div class="recent-left">
          <span class="recent-mode">${cfg.label} · ${rLabel}</span>
          <span class="recent-date">${formatShortDate(g.date)}</span>
        </div>
        <div class="recent-right">
          <div class="recent-score">${g.score}/${g.total} (%${Math.round(g.pct * 100)})</div>
          <div class="recent-avg">${g.avgTime !== null ? `Ort. ${formatSn(g.avgTime)} sn` : "—"}</div>
        </div>
      `;
      recentEl.appendChild(item);
    }
  }

  // 4) Missed countries list
  const mistakesEl = $("mistakes-list");
  const practiceBtn = $("practice-mistakes-btn");
  const practiceModeRow = $("practice-mode-row");
  mistakesEl.innerHTML = "";
  if (missedList.length === 0) {
    mistakesEl.innerHTML = `<div class="empty-state">Henüz hatalı yaptığın bayrak yok. Oynadıkça zorlandığın bayraklar burada birikir.</div>`;
    practiceBtn.classList.add("hidden");
    practiceModeRow.classList.add("hidden");
  } else {
    for (const { country, stat } of missedList) {
      const acc = stat.seen > 0 ? Math.round((stat.correct / stat.seen) * 100) : 0;
      const row = document.createElement("div");
      row.className = "mistake-item";
      row.innerHTML = `
        <div class="mistake-left">
          <img class="history-flag" src="${getFlagSrc(country.code)}" alt="${country.name}" />
          <div class="mistake-info">
            <span class="history-name">${country.name}</span>
            <span class="mistake-sub">${country.capital} · ${country.continent}</span>
          </div>
        </div>
        <div class="mistake-right">
          <span class="mistake-badge ${stat.missed >= 3 ? "high" : ""}">${formatMissedCount(stat.missed)} hata</span>
          <span class="mistake-rate">${stat.correct}/${stat.seen} doğru (%${acc})</span>
        </div>
      `;
      mistakesEl.appendChild(row);
    }
    document.querySelectorAll("[data-practice-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.practiceMode === state.practiceMode);
    });
    practiceModeRow.classList.remove("hidden");
    practiceBtn.textContent = `Hatalı Bayrakları Çalış (${missedList.length})`;
    practiceBtn.classList.remove("hidden");
  }
  syncChoiceTheme();
}

function openStatsScreen(defaultTab) {
  clearTimers();
  guessInput.blur();
  if (defaultTab) state.statsTab = defaultTab;
  resetBtnConfirmState(false);
  renderStatsPanel();
  showScreen("stats");
}

function resetBtnConfirmState(confirming) {
  const btn = $("reset-stats-btn");
  if (state.resetConfirmTimer) {
    clearTimeout(state.resetConfirmTimer);
    state.resetConfirmTimer = null;
  }
  if (confirming) {
    btn.classList.add("confirming");
    btn.textContent = "Emin misin?";
    state.resetConfirmTimer = setTimeout(() => resetBtnConfirmState(false), 3000);
  } else {
    btn.classList.remove("confirming");
    btn.textContent = "Sıfırla";
  }
}

document.querySelectorAll(".diff-card").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".diff-card").forEach((b) => b.classList.remove("selected"));
    btn.classList.add("selected");
    state.difficulty = btn.dataset.diff;
    updateStartBestBadge();
  });
});

document.querySelectorAll(".round-pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".round-pill").forEach((b) => b.classList.remove("selected"));
    btn.classList.add("selected");
    state.roundOption = btn.dataset.rounds;
    updateStartBestBadge();
  });
});

document.querySelectorAll(".stats-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.statsTab = btn.dataset.tab;
    renderStatsPanel();
  });
});

$("open-vs-btn").addEventListener("click", () => {
  $("vs-menu-error").textContent = "";
  if (typeof checkOnlineEnabledOnce === "function") checkOnlineEnabledOnce();
  if (typeof isOnlineEnabled === "function" && !isOnlineEnabled()) {
    $("vs-menu-error").textContent = "1v1 modu şu an geçici olarak kapalı.";
  }
  showScreen("vs-menu");
});
$("vs-menu-back-btn").addEventListener("click", goToMenu);
$("start-btn").addEventListener("click", startGame);
$("replay-btn").addEventListener("click", () => {
  if (state.isPractice && getMissedCountries().length > 0) {
    startPracticeMistakes();
  } else {
    startGame();
  }
});
$("home-btn").addEventListener("click", () => {
  if (state.mode === "vs") {
    leaveVsRoom(true);
  } else if (state.mode === "tournament") {
    leaveTournament(true);
  } else {
    clearTimers();
    guessInput.blur();
    updateStartBestBadge();
    showScreen("start");
  }
});
$("menu-btn").addEventListener("click", goToMenu);
$("stats-back-btn").addEventListener("click", goToMenu);
$("open-stats-btn").addEventListener("click", () => openStatsScreen("scores"));
$("end-stats-btn").addEventListener("click", () => openStatsScreen(state.isPractice ? "mistakes" : "scores"));
document.querySelectorAll("[data-practice-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.practiceMode = btn.dataset.practiceMode === "choice" ? "choice" : "text";
    document.querySelectorAll("[data-practice-mode]").forEach((b) => {
      b.classList.toggle("active", b.dataset.practiceMode === state.practiceMode);
    });
    syncChoiceTheme();
  });
});
$("practice-mistakes-btn").addEventListener("click", startPracticeMistakes);
$("reset-stats-btn").addEventListener("click", () => {
  const btn = $("reset-stats-btn");
  if (!btn.classList.contains("confirming")) {
    resetBtnConfirmState(true);
  } else {
    resetAllStats();
    resetBtnConfirmState(false);
    renderStatsPanel();
    updateStartBestBadge();
  }
});

function clearTimers() {
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  if (state.advanceTimeoutId !== null) {
    clearTimeout(state.advanceTimeoutId);
    state.advanceTimeoutId = null;
  }
}

function goToMenu(opts = {}) {
  clearTimers();
  if (state.shareOpen) {
    closeShareModal();
  }
  guessInput.blur();
  updateStartBestBadge();
  showScreen("start", opts);
}

try {
  if (window.history && typeof window.history.replaceState === "function") {
    window.history.replaceState({ screen: "start" }, "");
  }
} catch {}

window.addEventListener("popstate", (e) => {
  if (state.shareOpen) {
    closeShareModal();
    return;
  }
  if (state.screen === "start") {
    return;
  }
  if (state.screen === "vs-join") {
    if (e.state && e.state.screen === "vs-menu") {
      showScreen("vs-menu", { fromPop: true });
    } else {
      goToMenu({ fromPop: true });
    }
    return;
  }
  if (state.screen === "vs-lobby" || state.screen === "vs-end" || (state.screen === "game" && state.mode === "vs")) {
    if (typeof leaveVsRoom === "function") {
      leaveVsRoom(true, { fromPop: true });
    } else {
      goToMenu({ fromPop: true });
    }
    return;
  }
  if (state.screen === "tourn-lobby" || state.screen === "tourn-board" || (state.screen === "game" && state.mode === "tournament")) {
    if (typeof leaveTournament === "function") {
      leaveTournament(true, { fromPop: true });
    } else {
      goToMenu({ fromPop: true });
    }
    return;
  }
  goToMenu({ fromPop: true });
});

// =========================================================================
// GAME LOOP (SOLO & PRACTICE)
// =========================================================================
function startGame() {
  clearTimers();
  state.mode = "solo";
  state.isPractice = false;
  vsScoreboard.classList.add("hidden");
  tournTopbar.classList.add("hidden");
  const cfg = DIFFICULTY_CONFIG[state.difficulty];
  const count = state.roundOption === "all"
    ? cfg.poolSize
    : parseInt(state.roundOption, 10);

  state.deck = buildWeightedDeck(state.difficulty, count);
  state.roundIdx = 0;
  state.results = new Array(state.deck.length).fill(null);
  syncChoiceTheme();
  showScreen("game");
  if (typeof trackUsageMetric === "function") trackUsageMetric("solo");
  loadRound();
}

function startPracticeMistakes() {
  const missedCountries = getMissedCountries().map((item) => item.country);
  if (missedCountries.length === 0) return;
  clearTimers();
  state.mode = "solo";
  state.isPractice = true;
  vsScoreboard.classList.add("hidden");
  tournTopbar.classList.add("hidden");
  state.deck = shuffleEqual(missedCountries);
  state.roundIdx = 0;
  state.results = new Array(state.deck.length).fill(null);
  syncChoiceTheme();
  showScreen("game");
  if (typeof trackUsageMetric === "function") trackUsageMetric("solo");
  loadRound();
}

function renderProgressCircles() {
  const total = state.deck.length;
  const cur = state.roundIdx;
  progressCircles.innerHTML = "";

  const isNarrow = window.innerWidth <= 520;
  const useWindow = isNarrow ? total > 5 : total > 10;
  const maxVisible = isNarrow ? 5 : 8;

  let startIdx = 0;
  let endIdx = total - 1;

  if (useWindow) {
    const offset = isNarrow ? 2 : 3;
    startIdx = Math.max(0, Math.min(cur - offset, total - maxVisible));
    endIdx = Math.min(total - 1, startIdx + maxVisible - 1);
  }

  for (let i = startIdx; i <= endIdx; i++) {
    const circle = document.createElement("span");
    circle.className = "p-circle";
    const res = state.results[i];

    if (res && res.status === "correct") {
      circle.classList.add("correct");
      circle.textContent = "✓";
    } else if (res && res.status === "missed") {
      circle.classList.add("missed");
      circle.textContent = "−";
    } else if (i === cur) {
      circle.classList.add("active");
      circle.textContent = String(i + 1);
    } else {
      circle.textContent = String(i + 1);
    }
    progressCircles.appendChild(circle);
  }

  if (useWindow) {
    const label = document.createElement("span");
    label.className = "p-counter-label";
    label.textContent = `${cur + 1}/${total}`;
    progressCircles.appendChild(label);
  }
}

function setFlagImage(country) {
  flagImg.dataset.fallbackStep = "0";
  flagImg.alt = "Ülke bayrağı";
  flagImg.onerror = () => {
    if (flagImg.dataset.fallbackStep === "0") {
      flagImg.dataset.fallbackStep = "1";
      const pngUrl = `https://flagcdn.com/w640/${country.code}.png`;
      if (flagImg.src !== pngUrl) {
        flagImg.src = pngUrl;
        return;
      }
    }
    if (flagImg.dataset.fallbackStep === "1") {
      flagImg.dataset.fallbackStep = "2";
      flagImg.src = `https://flagcdn.com/${country.code}.svg`;
    }
  };
  flagImg.src = getFlagSrc(country.code);

  // Preload next flag silently only when not already embedded
  const nextCountry = state.deck[state.roundIdx + 1];
  if (nextCountry && !FLAG_DATA[nextCountry.code]) {
    const pre = new Image();
    pre.src = `https://flagcdn.com/w640/${nextCountry.code}.png`;
  }
}

function renderPromptState() {
  stageInfo.innerHTML = `<div class="prompt-text">Bu bayrak hangi ülkeye ait?</div>`;
}

function renderHintState(country) {
  const firstLetter = country.name.charAt(0).toLocaleUpperCase("tr-TR");
  stageInfo.innerHTML = `
    <div class="hint-pill">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#d4a94e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="10" />
        <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
      </svg>
      <span>${country.continent} · Baş harf: <strong>${firstLetter}</strong></span>
    </div>
  `;
}

function buildPracticeChoices(correctCountry) {
  const sameContinent = shuffleEqual(
    COUNTRIES.filter((c) => c.code !== correctCountry.code && c.continent === correctCountry.continent)
  );
  const distractors = [];
  const picked = new Set([correctCountry.code]);
  for (const c of sameContinent) {
    if (distractors.length >= 2) break;
    distractors.push(c);
    picked.add(c.code);
  }
  if (distractors.length < 3) {
    const rest = shuffleEqual(COUNTRIES.filter((c) => !picked.has(c.code)));
    for (const c of rest) {
      if (distractors.length >= 3) break;
      distractors.push(c);
      picked.add(c.code);
    }
  }
  return shuffleEqual([correctCountry, ...distractors]);
}

function handleChoicePick(chosenCountry, btnEl) {
  if (state.roundState !== "playing") return;
  const correctCountry = state.deck[state.roundIdx];
  choiceGrid.querySelectorAll(".choice-btn").forEach((b) => {
    b.disabled = true;
  });
  if (chosenCountry.code === correctCountry.code) {
    btnEl.classList.add("correct");
    resolveCorrect();
  } else {
    btnEl.classList.add("wrong");
    const correctBtn = choiceGrid.querySelector(`[data-code="${correctCountry.code}"]`);
    if (correctBtn) correctBtn.classList.add("correct");
    resolveMissed(false, "wrong");
  }
}

function renderPracticeChoices(correctCountry) {
  const options = buildPracticeChoices(correctCountry);
  choiceGrid.innerHTML = "";
  options.forEach((country, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "choice-btn";
    btn.dataset.code = country.code;
    btn.innerHTML = `
      <span class="choice-key">${idx + 1}</span>
      <span class="choice-label">${escapeHtml(country.name)}</span>
    `;
    btn.addEventListener("click", () => handleChoicePick(country, btn));
    choiceGrid.appendChild(btn);
  });
}

function renderPlayingStatus() {
  statusLine.className = "status-line";
  if (state.mode === "vs") {
    const room = state.vs.roomData;
    const vsMode = room && room.settings ? room.settings.vsMode : "duel";
    if (vsMode === "duel") {
      statusLine.innerHTML = `<span>İlk doğru yazan puanı alır!</span>`;
      return;
    }
    statusLine.innerHTML = `
      <span>Hızlı bil, yüksek puan al</span>
      <span>·</span>
      <button type="button" class="skip-link" id="skip-btn">Pas geç</button>
    `;
  } else if (state.mode === "tournament") {
    statusLine.innerHTML = `
      <span>Hızlı bil, yüksek puan al</span>
      <span>·</span>
      <button type="button" class="skip-link" id="skip-btn">Pas geç</button>
    `;
  } else if (isChoiceMode()) {
    statusLine.innerHTML = `
      <span>Doğru ülkeyi seç</span>
      <span>·</span>
      <button type="button" class="skip-link" id="skip-btn">Pas geç</button>
    `;
  } else {
    statusLine.innerHTML = `
      <span>Doğru yazdığın an kabul edilir</span>
      <span>·</span>
      <button type="button" class="skip-link" id="skip-btn">Pas geç</button>
    `;
  }
  const skipBtn = $("skip-btn");
  skipBtn.addEventListener("mousedown", (e) => e.preventDefault());
  skipBtn.addEventListener("click", () => {
    if (state.mode === "vs") {
      submitVsKahootMiss();
    } else if (state.mode === "tournament") {
      submitTournMiss(true);
    } else {
      resolveMissed(true);
    }
    if (!isChoiceMode()) {
      focusGuessInput();
    }
  });
}

function loadRound() {
  clearTimers();
  const country = state.deck[state.roundIdx];
  state.roundState = "playing";
  state.lockedInputValue = "";
  state.hintShown = false;

  if (state.isPractice) {
    const pLabel = state.practiceMode === "choice" ? "Şıklı Çalışma" : "Açık Uçlu Çalışma";
    roundLabel.textContent = `${pLabel} · ${state.roundIdx + 1}. Tur`;
  } else {
    roundLabel.textContent = `${state.roundIdx + 1}. Tur`;
  }
  renderProgressCircles();
  syncChoiceTheme();

  stageCard.className = "stage-card";
  flagImg.style.visibility = "";
  setFlagImage(country);
  renderPromptState();

  inputBox.className = "input-box";
  guessInput.value = "";

  renderPlayingStatus();

  timerFill.style.width = "100%";
  timerFill.style.backgroundColor = "var(--sage)";

  state.roundStartMs = performance.now();
  state.rafId = requestAnimationFrame(tickTimer);

  if (isChoiceMode()) {
    inputBox.classList.add("hidden");
    choiceGrid.classList.remove("hidden");
    renderPracticeChoices(country);
    guessInput.blur();
  } else {
    inputBox.classList.remove("hidden");
    choiceGrid.classList.add("hidden");
    choiceGrid.innerHTML = "";
    // Synchronous focus inside user-gesture call stack opens & keeps mobile keyboard up
    focusGuessInput();
  }
}

function tickTimer(now) {
  if (state.roundState !== "playing") return;

  const diffKey = state.mode === "vs" && state.vs.roomData && state.vs.roomData.settings
    ? state.vs.roomData.settings.difficulty
    : (state.mode === "tournament" && state.tourn.data && state.tourn.data.settings
      ? state.tourn.data.settings.difficulty
      : state.difficulty);
  const cfg = DIFFICULTY_CONFIG[diffKey] || DIFFICULTY_CONFIG.easy;
  const totalMs = cfg.durationSec * 1000;
  const elapsedMs = Math.max(0, now - state.roundStartMs);
  const remainingRatio = Math.max(0, 1 - elapsedMs / totalMs);

  timerFill.style.width = `${(remainingRatio * 100).toFixed(2)}%`;

  if (remainingRatio > 0.35) {
    timerFill.style.backgroundColor = "var(--sage)";
  } else if (remainingRatio > 0.20) {
    timerFill.style.backgroundColor = "var(--amber-dot)";
  } else {
    timerFill.style.backgroundColor = "var(--red)";
  }

  if (!state.hintShown && cfg.hintAtRemaining !== null && remainingRatio <= cfg.hintAtRemaining) {
    state.hintShown = true;
    renderHintState(state.deck[state.roundIdx]);
  }

  if (remainingRatio <= 0) {
    if (state.mode === "vs") {
      handleVsRoundTimeout();
    } else if (state.mode === "tournament") {
      submitTournMiss(false);
    } else {
      resolveMissed(false);
    }
    return;
  }

  state.rafId = requestAnimationFrame(tickTimer);
}

function resolveCorrect() {
  if (state.roundState !== "playing") return;
  state.roundState = "resolved";
  clearTimers();

  const elapsedSec = Math.max(0.1, (performance.now() - state.roundStartMs) / 1000);
  const country = state.deck[state.roundIdx];
  state.results[state.roundIdx] = { country, status: "correct", timeSec: elapsedSec };
  const remainingMissed = recordCountryOutcome(country.code, true, {
    isPractice: state.isPractice,
    practiceMode: state.practiceMode
  });

  state.lockedInputValue = country.name;
  guessInput.value = country.name;

  stageCard.className = "stage-card state-correct";
  inputBox.className = isChoiceMode() ? "input-box locked-ok hidden" : "input-box locked-ok";
  timerFill.style.backgroundColor = "var(--sage-bright)";

  const trophyStroke = isChoiceMode() ? "#d4a94e" : "#8cb89f";
  stageInfo.innerHTML = `
    <div class="reveal-title">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="${trophyStroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
        <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
        <path d="M4 22h16" />
        <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
        <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
        <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
      </svg>
      <span>${country.name}</span>
    </div>
    <div class="reveal-sub">Başkent: ${country.capital} · ${country.continent}</div>
  `;

  statusLine.className = "status-line ok";
  if (state.isPractice) {
    const stepLabel = state.practiceMode === "choice" ? "-0,5" : "-1";
    const suffix = remainingMissed <= 0
      ? "Listeden temizlendi ✓"
      : `${stepLabel} hata · Kalan: ${formatMissedCount(remainingMissed)}`;
    statusLine.textContent = `${formatSn(elapsedSec)} sn'de bildin! (${suffix})`;
  } else {
    statusLine.textContent = `${formatSn(elapsedSec)} sn'de bildin! (+1)`;
  }
  renderProgressCircles();
  syncChoiceTheme();

  state.advanceTimeoutId = setTimeout(advanceRound, 950);
}

function resolveMissed(skipped, reason = null) {
  if (state.roundState !== "playing") return;
  state.roundState = "resolved";
  clearTimers();

  const country = state.deck[state.roundIdx];
  state.results[state.roundIdx] = { country, status: "missed", timeSec: null };
  recordCountryOutcome(country.code, false, {
    isPractice: state.isPractice,
    practiceMode: state.practiceMode
  });

  state.lockedInputValue = guessInput.value;

  stageCard.className = "stage-card state-missed";
  inputBox.className = isChoiceMode() ? "input-box locked-miss hidden" : "input-box locked-miss";
  if (isChoiceMode()) {
    choiceGrid.querySelectorAll(".choice-btn").forEach((b) => {
      b.disabled = true;
    });
    const correctBtn = choiceGrid.querySelector(`[data-code="${country.code}"]`);
    if (correctBtn) correctBtn.classList.add("correct");
  }
  if (!skipped) {
    timerFill.style.width = "0%";
  }

  stageInfo.innerHTML = `
    <div class="reveal-title"><span>${country.name}</span></div>
    <div class="reveal-sub">Başkent: ${country.capital} · ${country.continent}</div>
  `;

  const baseMsg = reason === "wrong" ? "Yanlış seçim" : (skipped ? "Pas geçildi" : "Süre doldu");
  statusLine.className = "status-line miss";
  statusLine.textContent = state.isPractice ? `${baseMsg} · Hata sayısı sabit` : baseMsg;
  renderProgressCircles();
  syncChoiceTheme();

  state.advanceTimeoutId = setTimeout(advanceRound, 1300);
}

function advanceRound() {
  clearTimers();
  if (state.roundIdx + 1 < state.deck.length) {
    state.roundIdx += 1;
    loadRound();
  } else {
    showEndScreen();
  }
}

function showEndScreen() {
  clearTimers();
  guessInput.blur();
  const total = state.results.length;
  const correctItems = state.results.filter((r) => r && r.status === "correct");
  const score = correctItems.length;
  const pct = total > 0 ? Math.round((score / total) * 100) : 0;
  const avgTime = score > 0
    ? correctItems.reduce((acc, r) => acc + r.timeSec, 0) / score
    : null;

  const cfg = DIFFICULTY_CONFIG[state.difficulty];
  let modeLabel = "Hata Çalışması";
  let isNewRecordFlag = false;
  let remainingPracticeCount = 0;
  if (state.isPractice) {
    modeLabel = state.practiceMode === "choice"
      ? "Hata Çalışması · Şıklı"
      : "Hata Çalışması · Açık Uçlu";
    remainingPracticeCount = getMissedCountries().length;
    $("end-diff-label").textContent = modeLabel;
    $("end-best-badge").innerHTML = `Çalışma: <strong>${score}/${total}</strong>`;
    $("new-record-tag").classList.add("hidden");
    $("replay-btn").textContent = remainingPracticeCount > 0 ? "Tekrar Çalış" : "Yeni Oyun";
  } else {
    const { best, isNewRecord } = recordCompletedGame(state.difficulty, state.roundOption, score, total, avgTime);
    const rLabel = state.roundOption === "all" ? "Tümü" : `${state.roundOption} Tur`;
    modeLabel = `${cfg.label} · ${rLabel}`;
    isNewRecordFlag = isNewRecord;
    $("end-diff-label").textContent = modeLabel;
    $("end-best-badge").innerHTML = best
      ? `Rekor: <strong>${best.score}/${best.total}</strong>`
      : `Rekor: <strong>${score}/${total}</strong>`;
    $("new-record-tag").classList.toggle("hidden", !isNewRecord);
    $("replay-btn").textContent = "Tekrar Oyna";
  }
  state.lastSummary = {
    score,
    total,
    pct,
    avgTime,
    modeLabel,
    isNewRecord: isNewRecordFlag,
    isPractice: state.isPractice,
    isChoice: isChoiceMode(),
    results: state.results.slice()
  };
  syncChoiceTheme();
  state.shareBlob = null;
  state.shareDataUrl = null;
  $("end-title").textContent = score === total ? "Mükemmel!" : "Oyun Bitti!";
  $("end-subtitle").textContent = state.isPractice && remainingPracticeCount === 0
    ? "Harika! Tüm hatalı bayrakları temizledin."
    : `${total} turda ${score} bayrağı doğru bildin.`;

  $("stat-score").textContent = `${score} / ${total}`;
  $("stat-acc").textContent = `%${pct}`;
  $("stat-avg").textContent = avgTime !== null ? `${formatSn(avgTime)} sn` : "—";

  const listEl = $("history-list");
  listEl.innerHTML = "";
  for (const item of state.results) {
    const row = document.createElement("div");
    row.className = "history-item";
    row.innerHTML = `
      <div class="history-left">
        <img class="history-flag" src="${getFlagSrc(item.country.code)}" alt="${item.country.name}" />
        <span class="history-name">${item.country.name}</span>
      </div>
      <span class="history-badge ${item.status === "correct" ? "ok" : "miss"}">
        ${item.status === "correct" ? `✓ ${formatSn(item.timeSec)} sn` : "−"}
      </span>
    `;
    listEl.appendChild(row);
  }

  showScreen("end");
}

// =========================================================================
// SCORE SHARE CARD & IMAGE-ONLY SHARING
// =========================================================================
function dataUrlToBlob(dataUrl) {
  try {
    const parts = dataUrl.split(",");
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : "image/png";
    const bin = atob(parts[1]);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      arr[i] = bin.charCodeAt(i);
    }
    return new Blob([arr], { type: mime });
  } catch {
    return null;
  }
}

function drawRoundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function loadImageAsync(src) {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function renderShareCard(summary) {
  const canvas = $("share-canvas");
  const ctx = canvas.getContext("2d");
  const W = 1080;
  const H = 1350;
  const font = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  const isChoice = Boolean(summary.isChoice);

  // Background + soft top glow (dark amber for choice practice, sage otherwise)
  ctx.fillStyle = "#121210";
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W / 2, 120, 40, W / 2, 180, 620);
  glow.addColorStop(0, isChoice ? "rgba(212, 169, 78, 0.17)" : "rgba(140, 184, 159, 0.14)");
  glow.addColorStop(1, "rgba(18, 18, 16, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Outer rounded matte card
  drawRoundRect(ctx, 64, 64, 952, 1222, 48);
  ctx.fillStyle = "#1a1a17";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = isChoice ? "#4a3b18" : "#2b2b26";
  ctx.stroke();

  // Top pills
  ctx.textBaseline = "middle";
  drawRoundRect(ctx, 114, 114, 272, 54, 27);
  ctx.fillStyle = isChoice ? "#28200f" : "#1e2822";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = isChoice ? "#59461a" : "#304438";
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(146, 141, 8, 0, Math.PI * 2);
  ctx.fillStyle = isChoice ? "#d4a94e" : "#8cb89f";
  ctx.fill();

  ctx.fillStyle = isChoice ? "#e8c36a" : "#9ec7ae";
  ctx.font = `600 24px ${font}`;
  ctx.textAlign = "left";
  ctx.fillText("Bayrak Oyunu", 170, 142);

  // Right mode pill
  ctx.font = `600 23px ${font}`;
  const modeWidth = Math.min(430, Math.max(190, ctx.measureText(summary.modeLabel).width + 54));
  const modeX = W - 114 - modeWidth;
  drawRoundRect(ctx, modeX, 114, modeWidth, 54, 27);
  ctx.fillStyle = isChoice ? "#28200f" : "#161614";
  ctx.fill();
  ctx.strokeStyle = isChoice ? "#59461a" : "#2c2c27";
  ctx.stroke();
  ctx.fillStyle = isChoice ? "#e8c36a" : "#d8d8ce";
  ctx.textAlign = "center";
  ctx.fillText(summary.modeLabel, modeX + modeWidth / 2, 142);

  // Optional New Record pill
  let heroCenterY = 292;
  if (summary.isNewRecord) {
    drawRoundRect(ctx, W / 2 - 124, 194, 248, 44, 22);
    ctx.fillStyle = "#1f2c25";
    ctx.fill();
    ctx.strokeStyle = "#8cb89f";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#8cb89f";
    ctx.font = `700 21px ${font}`;
    ctx.textAlign = "center";
    ctx.fillText("★ YENİ REKOR", W / 2, 217);
    heroCenterY = 314;
  }

  // Hero score
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 132px ${font}`;
  ctx.textAlign = "center";
  ctx.fillText(`${summary.score} / ${summary.total}`, W / 2, heroCenterY);

  ctx.fillStyle = "#9a9a90";
  ctx.font = `500 28px ${font}`;
  ctx.fillText(`${summary.total} turda ${summary.score} doğru tahmin`, W / 2, heroCenterY + 96);

  // 3 Metric boxes
  const boxY = 448;
  const boxW = 266;
  const boxH = 118;
  const boxGap = 24;
  const startBoxX = 114;
  const metrics = [
    { val: `%${summary.pct}`, label: "Başarı" },
    { val: summary.avgTime !== null ? `${formatSn(summary.avgTime)} sn` : "—", label: "Ort. Süre" },
    isChoice
      ? { val: "Şıklı", label: "Mod" }
      : { val: summary.isPractice ? "Çalışma" : DIFFICULTY_CONFIG[state.difficulty].label, label: "Zorluk" }
  ];

  metrics.forEach((m, idx) => {
    const bx = startBoxX + idx * (boxW + boxGap);
    drawRoundRect(ctx, bx, boxY, boxW, boxH, 24);
    ctx.fillStyle = "#161614";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#2c2c27";
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = `700 38px ${font}`;
    ctx.textAlign = "center";
    ctx.fillText(m.val, bx + boxW / 2, boxY + 46);

    ctx.fillStyle = "#9a9a90";
    ctx.font = `500 21px ${font}`;
    ctx.fillText(m.label, bx + boxW / 2, boxY + 88);
  });

  // Visual round recap box
  const recapX = 114;
  const recapY = 602;
  const recapW = 852;
  const recapH = 516;
  drawRoundRect(ctx, recapX, recapY, recapW, recapH, 30);
  ctx.fillStyle = "#161614";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#2c2c27";
  ctx.stroke();

  if (summary.total <= 20) {
    const imgs = await Promise.all(
      summary.results.map((r) => (r && r.country ? loadImageAsync(getFlagSrc(r.country.code)) : Promise.resolve(null)))
    );
    const cols = Math.min(5, Math.max(1, summary.total));
    const rows = Math.ceil(summary.total / cols);
    const padX = 36;
    const padY = 34;
    const gapX = 18;
    const gapY = 20;
    const maxCellW = (recapW - padX * 2 - gapX * (cols - 1)) / cols;
    const maxCellH = (recapH - padY * 2 - gapY * (rows - 1)) / rows;
    let cellW = Math.min(maxCellW, maxCellH * 1.45, 168);
    let cellH = cellW / 1.45;
    if (cellH * rows + gapY * (rows - 1) > recapH - padY * 2) {
      cellH = (recapH - padY * 2 - gapY * (rows - 1)) / rows;
      cellW = cellH * 1.45;
    }
    const totalGridH = rows * cellH + (rows - 1) * gapY;
    const gridTop = recapY + (recapH - totalGridH) / 2;

    for (let rowIdx = 0; rowIdx < rows; rowIdx++) {
      const rowStart = rowIdx * cols;
      const rowCount = Math.min(cols, summary.total - rowStart);
      const rowWidth = rowCount * cellW + (rowCount - 1) * gapX;
      const rowLeft = recapX + (recapW - rowWidth) / 2;
      const cy = gridTop + rowIdx * (cellH + gapY);

      for (let colIdx = 0; colIdx < rowCount; colIdx++) {
        const idx = rowStart + colIdx;
        const item = summary.results[idx];
        const ok = item && item.status === "correct";
        const cx = rowLeft + colIdx * (cellW + gapX);
        const flagImgObj = imgs[idx];

        ctx.save();
        drawRoundRect(ctx, cx, cy, cellW, cellH, 14);
        ctx.clip();
        ctx.fillStyle = "#22221e";
        ctx.fillRect(cx, cy, cellW, cellH);

        if (flagImgObj) {
          const scale = Math.max(cellW / flagImgObj.width, cellH / flagImgObj.height);
          const dw = flagImgObj.width * scale;
          const dh = flagImgObj.height * scale;
          ctx.globalAlpha = ok ? 1 : 0.62;
          ctx.drawImage(flagImgObj, cx + (cellW - dw) / 2, cy + (cellH - dh) / 2, dw, dh);
          ctx.globalAlpha = 1;
        }
        ctx.restore();

        const okColor = isChoice ? "#947427" : "#4e6f5c";
        drawRoundRect(ctx, cx, cy, cellW, cellH, 14);
        ctx.lineWidth = 4;
        ctx.strokeStyle = ok ? okColor : "#b85652";
        ctx.stroke();

        // Corner status badge
        const badgeR = Math.max(12, Math.min(16, cellH * 0.17));
        const bx = cx + cellW - badgeR + 2;
        const by = cy + cellH - badgeR + 2;
        ctx.beginPath();
        ctx.arc(bx, by, badgeR, 0, Math.PI * 2);
        ctx.fillStyle = ok ? okColor : "#b85652";
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = "#161614";
        ctx.stroke();

        ctx.fillStyle = "#ffffff";
        ctx.font = `700 ${Math.round(badgeR * 1.15)}px ${font}`;
        ctx.textAlign = "center";
        ctx.fillText(ok ? "✓" : "−", bx, by + 1);
      }
    }
  } else {
    const cols = 14;
    const rows = Math.ceil(summary.total / cols);
    const areaW = recapW - 76;
    const areaH = recapH - 116;
    const gap = Math.max(8, Math.min(14, Math.floor(areaH / (rows * 3.5))));
    const dotSize = Math.max(16, Math.min(38, Math.floor((areaW - gap * (cols - 1)) / cols), Math.floor((areaH - gap * (rows - 1)) / rows)));
    const totalH = rows * dotSize + (rows - 1) * gap;
    const topY = recapY + 34 + (areaH - totalH) / 2;

    for (let r = 0; r < rows; r++) {
      const rowStart = r * cols;
      const rowCount = Math.min(cols, summary.total - rowStart);
      const rowW = rowCount * dotSize + (rowCount - 1) * gap;
      const leftX = recapX + (recapW - rowW) / 2;
      const dy = topY + r * (dotSize + gap);

      for (let c = 0; c < rowCount; c++) {
        const item = summary.results[rowStart + c];
        const ok = item && item.status === "correct";
        const dx = leftX + c * (dotSize + gap);
        drawRoundRect(ctx, dx, dy, dotSize, dotSize, Math.round(dotSize * 0.3));
        ctx.fillStyle = ok ? (isChoice ? "#947427" : "#4e6f5c") : "#b85652";
        ctx.fill();
      }
    }

    ctx.fillStyle = "#9a9a90";
    ctx.font = `600 24px ${font}`;
    ctx.textAlign = "center";
    ctx.fillText(`${summary.score} doğru · ${summary.total - summary.score} hata`, W / 2, recapY + recapH - 42);
  }

  // Bottom CTA footer
  ctx.fillStyle = "#d8d8ce";
  ctx.font = `600 30px ${font}`;
  ctx.textAlign = "center";
  ctx.fillText("Sen kaç bayrak bilirsin?", W / 2, 1166);

  const hostLabel = (location.protocol === "https:" || location.protocol === "http:") && location.host
    ? location.host
    : "Bayrak Oyunu";
  ctx.fillStyle = isChoice ? "#e8c36a" : "#9fd1b4";
  ctx.font = `700 42px ${font}`;
  ctx.fillText(hostLabel, W / 2, 1226);

  state.shareDataUrl = canvas.toDataURL("image/png");
  state.shareBlob = (await new Promise((resolve) => canvas.toBlob(resolve, "image/png"))) || dataUrlToBlob(state.shareDataUrl);
  $("share-preview-img").src = state.shareDataUrl;
}

function showShareToast(msg) {
  const toastEl = $("share-toast");
  toastEl.textContent = msg;
  if (state.shareToastTimer) {
    clearTimeout(state.shareToastTimer);
  }
  state.shareToastTimer = setTimeout(() => {
    toastEl.textContent = "";
    state.shareToastTimer = null;
  }, 2600);
}

function downloadShareImage() {
  if (!state.shareDataUrl && !state.shareBlob) return;
  const url = state.shareDataUrl || URL.createObjectURL(state.shareBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "bayrak-oyunu-skor.png";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (!state.shareDataUrl) {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

async function openShareModal() {
  if (!state.lastSummary) return;
  state.shareOpen = true;
  syncChoiceTheme();
  $("share-toast").textContent = "";
  $("share-modal-backdrop").classList.remove("hidden");
  try {
    if (window.history && typeof window.history.pushState === "function") {
      window.history.pushState({ screen: state.screen, shareModal: true }, "");
    }
  } catch {}
  if (!state.shareDataUrl) {
    $("share-preview-img").removeAttribute("src");
    await renderShareCard(state.lastSummary);
  }
}

function closeShareModal() {
  state.shareOpen = false;
  $("share-modal-backdrop").classList.add("hidden");
}

$("open-share-btn").addEventListener("click", openShareModal);
$("share-close-btn").addEventListener("click", closeShareModal);
$("share-modal-backdrop").addEventListener("click", (e) => {
  if (e.target === $("share-modal-backdrop")) {
    closeShareModal();
  }
});

async function copyShareImageToClipboard() {
  if (!state.shareBlob && state.lastSummary) {
    await renderShareCard(state.lastSummary);
  }
  if (!state.shareBlob) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem === "function") {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": state.shareBlob })]);
      return true;
    }
  } catch {}
  return false;
}

$("share-image-btn").addEventListener("click", async () => {
  if (!state.lastSummary) return;
  if (!state.shareBlob) {
    await renderShareCard(state.lastSummary);
  }
  try {
    if (state.shareBlob && typeof File === "function") {
      const file = new File([state.shareBlob], "bayrak-oyunu-skor.png", { type: "image/png" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
    }
  } catch (err) {
    if (err && err.name === "AbortError") return;
  }
  const copied = await copyShareImageToClipboard();
  if (copied) {
    showShareToast("Görsel kopyalandı — WhatsApp / X'e direkt yapıştır (Ctrl+V).");
  } else {
    downloadShareImage();
    showShareToast("Görsel indirildi — WP / IG / X'te paylaşabilirsin.");
  }
});

$("share-copy-img-btn").addEventListener("click", async () => {
  if (!state.lastSummary) return;
  if (!state.shareBlob) {
    await renderShareCard(state.lastSummary);
  }
  const ok = await copyShareImageToClipboard();
  if (ok) {
    const btn = $("share-copy-img-btn");
    const span = btn.querySelector("span");
    btn.classList.add("copied");
    if (span) span.textContent = "✓ Kopyalandı";
    showShareToast("Görsel panoya kopyalandı — direkt yapıştırabilirsin.");
    setTimeout(() => {
      btn.classList.remove("copied");
      if (span) span.textContent = "Görseli Kopyala";
    }, 2000);
  } else {
    downloadShareImage();
    showShareToast("Tarayıcı görsel kopyalamayı desteklemiyor — PNG indirildi.");
  }
});

$("share-download-btn").addEventListener("click", async () => {
  if (!state.lastSummary) return;
  if (!state.shareDataUrl) {
    await renderShareCard(state.lastSummary);
  }
  downloadShareImage();
  showShareToast("Skor görseli PNG olarak indirildi.");
});
