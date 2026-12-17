const TOURN_NICK_KEY = "bayrak_tourn_nick_v1";
const TOURN_LEADERBOARD_SEC = 5;

// =========================================================================
// LIVE KAHOOT TOURNAMENT & ADMIN PANEL (?admin=1)
// =========================================================================
function clearTournPlayerTimers() {
  if (state.tourn.revealTimer !== null) {
    clearTimeout(state.tourn.revealTimer);
    state.tourn.revealTimer = null;
  }
  if (state.tourn.boardRafId !== null) {
    cancelAnimationFrame(state.tourn.boardRafId);
    state.tourn.boardRafId = null;
  }
}

function detachTournConnectedListener() {
  if (state.tourn.connectedRef && state.tourn.connectedCb) {
    try {
      state.tourn.connectedRef.off("value", state.tourn.connectedCb);
    } catch {}
  }
  state.tourn.connectedRef = null;
  state.tourn.connectedCb = null;
}

function getSortedTournStandings(tourn) {
  const players = (tourn && tourn.players) || {};
  const list = Object.keys(players).map((id) => ({
    id,
    ...(players[id] || {})
  }));
  list.sort((a, b) => {
    const sDiff = (b.score || 0) - (a.score || 0);
    if (sDiff !== 0) return sDiff;
    const cDiff = (b.correctCount || 0) - (a.correctCount || 0);
    if (cDiff !== 0) return cDiff;
    const aTime = a.totalTimeMs || 999999999;
    const bTime = b.totalTimeMs || 999999999;
    if (aTime !== bTime) return aTime - bTime;
    return (a.joinedAt || 0) - (b.joinedAt || 0);
  });
  return list;
}

function restoreTournPresence(tourn) {
  if (!fbDb || !tourn || !tourn.players || !state.tourn.joined) return;
  const prof = loadProfile();
  const me = tourn.players[prof.id];
  if (!me) return;
  const myRef = fbDb.ref(`tournament/active/players/${prof.id}`);
  try {
    myRef.onDisconnect().update({ connected: false });
  } catch {}
  if (me.connected === false) {
    myRef.update({ connected: true }).catch(() => {});
  }
}

function attachTournPresence() {
  if (!fbDb) return;
  detachTournConnectedListener();
  const prof = loadProfile();
  state.tourn.connectedRef = fbDb.ref(".info/connected");
  state.tourn.connectedCb = (snap) => {
    if (snap.val() !== true || !state.tourn.joined) return;
    const myRef = fbDb.ref(`tournament/active/players/${prof.id}`);
    myRef.onDisconnect().update({ connected: false }).then(() => {
      const cur = state.tourn.data;
      if (cur && cur.players && cur.players[prof.id] && cur.players[prof.id].connected === false) {
        myRef.update({ connected: true }).catch(() => {});
      }
    }).catch(() => {});
  };
  state.tourn.connectedRef.on("value", state.tourn.connectedCb);
}

function leaveTournament(returnHome = true, opts = {}) {
  const prof = loadProfile();
  const wasJoined = state.tourn.joined;
  const t = state.tourn.data;
  clearTimers();
  clearTournPlayerTimers();
  detachTournConnectedListener();
  state.tourn.joined = false;
  state.tourn.renderedRoundKey = null;
  state.tourn.myAnsweredRound = null;
  state.mode = "solo";
  tournTopbar.classList.add("hidden");
  flagImg.style.visibility = "";
  guessInput.blur();

  if (fbDb && wasJoined) {
    const myRef = fbDb.ref(`tournament/active/players/${prof.id}`);
    try { myRef.onDisconnect().cancel(); } catch {}
    if (t && t.status === "lobby") {
      myRef.remove().catch(() => {});
    } else if (t) {
      myRef.update({ connected: false }).catch(() => {});
    }
  }

  if (returnHome) {
    updateStartBestBadge();
    showScreen("start", opts);
  }
}

function renderTournTopbar(tourn) {
  const prof = loadProfile();
  const standings = getSortedTournStandings(tourn);
  const idx = standings.findIndex((p) => p.id === prof.id);
  const myScore = idx >= 0 ? (standings[idx].score || 0) : 0;
  const myRank = idx >= 0 ? `${idx + 1}/${standings.length}` : `—/${standings.length}`;
  const match = (tourn && tourn.match) || {};
  const rIdx = match.roundIdx || 0;
  const roundAns = match.answers && match.answers[rIdx] ? match.answers[rIdx] : {};
  const ansCount = Object.keys(roundAns).length;
  const totalPlayers = standings.filter((p) => p.connected !== false).length || standings.length;

  tournTopbar.innerHTML = `
    <div class="tourn-top-cell">
      <div class="tourn-top-val">${myRank}</div>
      <div class="tourn-top-label">Sıran</div>
    </div>
    <div class="tourn-top-cell">
      <div class="tourn-top-val">${myScore}</div>
      <div class="tourn-top-label">Puanın</div>
    </div>
    <div class="tourn-top-cell">
      <div class="tourn-top-val">${ansCount}/${totalPlayers}</div>
      <div class="tourn-top-label">Yanıt</div>
    </div>
  `;
}

function renderTournLobby(tourn) {
  const prof = loadProfile();
  const settings = tourn.settings || { difficulty: "easy", rounds: 10 };
  const diffLabel = (DIFFICULTY_CONFIG[settings.difficulty] || DIFFICULTY_CONFIG.easy).label;
  $("tourn-lobby-title").textContent = tourn.title || "Canlı Bayrak Turnuvası";
  $("tourn-lobby-meta").innerHTML = `
    <span class="tourn-meta-pill">Kahoot (Toplu)</span>
    <span class="tourn-meta-pill">${diffLabel}</span>
    <span class="tourn-meta-pill">${settings.rounds || 10} Tur</span>
  `;
  const players = (tourn && tourn.players) || {};
  const list = Object.keys(players)
    .map((id) => ({ id, ...(players[id] || {}) }))
    .sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
  $("tourn-lobby-count").textContent = `Katılımcılar (${list.length})`;
  $("tourn-lobby-players").innerHTML = list.length
    ? list.map((p) => `
      <div class="tourn-player-chip${p.id === prof.id ? " me" : ""}${p.connected === false ? " off" : ""}">
        <span class="tourn-player-name">${escapeHtml(p.nick || "Oyuncu")}${p.id === prof.id ? " (Sen)" : ""}</span>
      </div>
    `).join("")
    : `<div class="empty-state" style="grid-column: 1 / -1; padding: 14px;">Henüz kimse katılmadı...</div>`;
}

function renderTournBoard(tourn, isFinished) {
  const prof = loadProfile();
  const standings = getSortedTournStandings(tourn);
  const match = (tourn && tourn.match) || {};
  const deckCodes = Array.isArray(match.deck) ? match.deck : [];
  const rIdx = match.roundIdx || 0;
  const totalRounds = deckCodes.length || ((tourn.settings && tourn.settings.rounds) || 10);

  $("tourn-board-badge").textContent = isFinished
    ? "Turnuva Bitti!"
    : `Canlı Sıralama · ${rIdx + 1}/${totalRounds}`;
  $("tourn-board-leave-btn").classList.toggle("hidden", isFinished);
  $("tourn-board-home-btn").classList.toggle("hidden", !isFinished);

  // Reveal card for last round
  const revealEl = $("tourn-board-reveal");
  const deltaEl = $("tourn-board-my-delta");
  const lastCode = deckCodes[rIdx];
  const lastCountry = lastCode ? COUNTRY_BY_CODE[lastCode] : null;
  if (!isFinished && lastCountry) {
    revealEl.classList.remove("hidden");
    revealEl.innerHTML = `
      <div class="tourn-reveal-left">
        <img class="tourn-reveal-flag" src="${getFlagSrc(lastCountry.code)}" alt="${escapeHtml(lastCountry.name)}" />
        <div>
          <div class="tourn-reveal-country">${escapeHtml(lastCountry.name)}</div>
          <div class="tourn-reveal-sub">${escapeHtml(lastCountry.capital)} · ${escapeHtml(lastCountry.continent)}</div>
        </div>
      </div>
      <span class="tourn-meta-pill">${rIdx + 1}/${totalRounds}</span>
    `;
    const roundAns = (match.answers && match.answers[rIdx]) || {};
    const myAns = roundAns[prof.id];
    deltaEl.classList.remove("hidden");
    if (myAns && myAns.correct) {
      deltaEl.className = "tourn-board-delta ok";
      deltaEl.textContent = `Bu tur: +${myAns.points} puan (${formatSn(myAns.timeSec || 0.1)} sn)`;
    } else {
      deltaEl.className = "tourn-board-delta";
      deltaEl.textContent = "Bu tur: 0 puan";
    }
  } else {
    revealEl.classList.add("hidden");
    deltaEl.classList.add("hidden");
  }

  // Countdown bar (5s auto advance)
  const cdWrap = $("tourn-board-countdown-wrap");
  if (!isFinished && match.leaderboardUntil) {
    cdWrap.classList.remove("hidden");
    const startLoop = () => {
      if (state.tourn.boardRafId !== null) cancelAnimationFrame(state.tourn.boardRafId);
      const tick = () => {
        const cur = state.tourn.data;
        if (!cur || cur.status !== "leaderboard" || state.screen !== "tourn-board") return;
        const until = (cur.match && cur.match.leaderboardUntil) || getServerNow();
        const remMs = Math.max(0, until - getServerNow());
        const secLeft = Math.ceil(remMs / 1000);
        const isLast = (rIdx + 1) >= totalRounds;
        $("tourn-board-countdown").textContent = isLast
          ? `Final tablosu ${secLeft} sn içinde...`
          : `Sonraki tur ${secLeft} sn içinde...`;
        const pct = Math.max(0, Math.min(100, (remMs / (TOURN_LEADERBOARD_SEC * 1000)) * 100));
        $("tourn-board-bar").style.width = `${pct.toFixed(1)}%`;
        if (remMs > 0) {
          state.tourn.boardRafId = requestAnimationFrame(tick);
        }
      };
      state.tourn.boardRafId = requestAnimationFrame(tick);
    };
    startLoop();
  } else {
    cdWrap.classList.add("hidden");
    if (state.tourn.boardRafId !== null) {
      cancelAnimationFrame(state.tourn.boardRafId);
      state.tourn.boardRafId = null;
    }
  }

  // Podium on finish
  const podiumEl = $("tourn-podium");
  if (isFinished && standings.length > 0) {
    podiumEl.classList.remove("hidden");
    const medals = ["🥇", "🥈", "🥉"];
    podiumEl.innerHTML = standings.slice(0, 3).map((p, i) => `
      <div class="tourn-podium-card${i === 0 ? " p1" : ""}">
        <div class="tourn-podium-medal">${medals[i]}</div>
        <div class="tourn-podium-name">${escapeHtml(p.nick || "Oyuncu")}</div>
        <div class="tourn-podium-pts">${p.score || 0} puan</div>
      </div>
    `).join("");
  } else {
    podiumEl.classList.add("hidden");
  }

  // Full leaderboard
  $("tourn-lb-list").innerHTML = standings.map((p, idx) => {
    const rank = idx + 1;
    const rankCls = rank <= 3 ? ` rank-${rank}` : "";
    const avgTxt = p.correctCount > 0 && p.totalTimeMs
      ? ` · Ort. ${formatSn((p.totalTimeMs / 1000) / p.correctCount)} sn`
      : "";
    return `
      <div class="tourn-lb-row${p.id === prof.id ? " me" : ""}${rankCls}">
        <div class="tourn-lb-left">
          <span class="tourn-lb-rank">${rank}</span>
          <div>
            <div class="tourn-lb-name">${escapeHtml(p.nick || "Oyuncu")}${p.id === prof.id ? " (Sen)" : ""}</div>
            <div class="tourn-lb-meta">${p.correctCount || 0} doğru${avgTxt}</div>
          </div>
        </div>
        <div class="tourn-lb-right">
          <div class="tourn-lb-score">${p.score || 0}</div>
        </div>
      </div>
    `;
  }).join("") || `<div class="empty-state">Katılımcı yok.</div>`;
}

async function joinTournament(rawNick) {
  const nick = String(rawNick || "").trim().slice(0, 18);
  const errEl = $("tourn-join-error");
  errEl.textContent = "";
  if (nick.length < 2) {
    errEl.textContent = "En az 2 harfli bir takma ad yaz.";
    return;
  }
  if (!initFirebase()) {
    errEl.textContent = "Bağlantı kurulamadı. İnternetini kontrol et.";
    return;
  }
  if (typeof tournamentEnabled !== "undefined" && tournamentEnabled === false) {
    errEl.textContent = "Turnuva modu şu an geçici olarak kapalı.";
    return;
  }
  try { localStorage.setItem(TOURN_NICK_KEY, nick); } catch {}
  const btn = $("tourn-join-submit-btn");
  btn.disabled = true;
  btn.textContent = "Katılınıyor...";

  try {
    const snap = await fbDb.ref("tournament/active").once("value");
    const t = snap.val();
    if (!t) {
      errEl.textContent = "Şu an açık bir canlı turnuva yok.";
      return;
    }
    const prof = loadProfile();
    const myRef = fbDb.ref(`tournament/active/players/${prof.id}`);
    const existing = t.players && t.players[prof.id] ? t.players[prof.id] : null;
    await myRef.set({
      nick,
      score: existing ? (existing.score || 0) : 0,
      correctCount: existing ? (existing.correctCount || 0) : 0,
      totalTimeMs: existing ? (existing.totalTimeMs || 0) : 0,
      connected: true,
      joinedAt: existing && existing.joinedAt ? existing.joinedAt : firebase.database.ServerValue.TIMESTAMP
    });
    state.tourn.joined = true;
    state.tourn.renderedRoundKey = null;
    state.tourn.myAnsweredRound = null;
    attachTournPresence();
    const latestSnap = await fbDb.ref("tournament/active").once("value");
    if (latestSnap.val()) {
      handleTournamentSnapshot(latestSnap.val());
    }
  } catch (err) {
    errEl.textContent = (err && err.code === "PERMISSION_DENIED")
      ? "Firebase yazma izni kapalı."
      : "Turnuvaya katılırken hata oluştu.";
  } finally {
    btn.disabled = false;
    btn.textContent = "Turnuvaya Katıl";
  }
}

async function submitTournGuessCorrect() {
  const t = state.tourn.data;
  if (!fbDb || !t || !t.match || state.roundState !== "playing") return;
  const prof = loadProfile();
  const rIdx = t.match.roundIdx || 0;
  if (state.tourn.myAnsweredRound === rIdx) return;
  state.tourn.myAnsweredRound = rIdx;
  state.roundState = "resolved";
  clearTimers();

  const settings = t.settings || { difficulty: "easy" };
  const cfg = DIFFICULTY_CONFIG[settings.difficulty] || DIFFICULTY_CONFIG.easy;
  const totalMs = cfg.durationSec * 1000;
  const elapsedMs = Math.min(totalMs, Math.max(50, Math.round(performance.now() - state.roundStartMs)));
  const elapsedSec = elapsedMs / 1000;
  const remainingRatio = Math.max(0, Math.min(1, 1 - elapsedMs / totalMs));
  const points = Math.round(500 + 500 * remainingRatio);
  const country = state.deck[rIdx];

  state.lockedInputValue = country.name;
  guessInput.value = country.name;
  stageCard.className = "stage-card state-correct";
  inputBox.className = "input-box locked-ok";
  timerFill.style.backgroundColor = "var(--sage-bright)";
  stageInfo.innerHTML = `
    <div class="reveal-title"><span>${escapeHtml(country.name)}</span></div>
    <div class="reveal-sub">Başkent: ${escapeHtml(country.capital)} · ${escapeHtml(country.continent)}</div>
  `;
  statusLine.className = "status-line ok";
  statusLine.textContent = `+${points} puan (${formatSn(elapsedSec)} sn) · Sıralama bekleniyor...`;

  try {
    await fbDb.ref(`tournament/active/match/answers/${rIdx}/${prof.id}`).set({
      correct: true,
      points,
      timeSec: elapsedSec,
      timeMs: elapsedMs
    });
    await fbDb.ref(`tournament/active/players/${prof.id}`).transaction((p) => {
      if (!p) return p;
      p.score = (p.score || 0) + points;
      p.correctCount = (p.correctCount || 0) + 1;
      p.totalTimeMs = (p.totalTimeMs || 0) + elapsedMs;
      return p;
    });
  } catch {}
}

async function submitTournMiss(skipped = true) {
  const t = state.tourn.data;
  if (!fbDb || !t || !t.match || state.roundState !== "playing") return;
  const prof = loadProfile();
  const rIdx = t.match.roundIdx || 0;
  if (state.tourn.myAnsweredRound === rIdx) return;
  state.tourn.myAnsweredRound = rIdx;
  state.roundState = "resolved";
  clearTimers();

  const country = state.deck[rIdx];
  state.lockedInputValue = guessInput.value;
  stageCard.className = "stage-card state-missed";
  inputBox.className = "input-box locked-miss";
  if (!skipped) {
    timerFill.style.width = "0%";
  }
  stageInfo.innerHTML = `
    <div class="reveal-title"><span>${escapeHtml(country.name)}</span></div>
    <div class="reveal-sub">Başkent: ${escapeHtml(country.capital)} · ${escapeHtml(country.continent)}</div>
  `;
  statusLine.className = "status-line miss";
  statusLine.textContent = skipped ? "Pas geçildi (0 puan)" : "Süre doldu (0 puan)";

  try {
    await fbDb.ref(`tournament/active/match/answers/${rIdx}/${prof.id}`).set({
      correct: false,
      points: 0,
      timeSec: null
    });
  } catch {}
}


function onTournamentEnabledChanged(enabled) {
  if (!enabled) {
    $("open-tourn-btn").classList.add("hidden");
    if (state.tourn.joined || String(state.screen || "").startsWith("tourn-")) {
      leaveTournament(true);
    }
  } else if (state.tourn.data) {
    handleTournamentSnapshot(state.tourn.data);
  }
}

function handleTournamentSnapshot(tourn) {
  state.tourn.data = tourn;

  // 1) Update start-screen live tournament CTA banner
  const openBtn = $("open-tourn-btn");
  if (tourn && (typeof tournamentEnabled === "undefined" || tournamentEnabled !== false)) {
    const pCount = tourn.players ? Object.keys(tourn.players).length : 0;
    const statusWord = tourn.status === "lobby"
      ? "Lobi Açık"
      : (tourn.status === "finished" ? "Sonuçlar" : "Devam Ediyor");
    $("open-tourn-label").textContent = `🏆 ${tourn.title || "Canlı Turnuva"} · ${statusWord} (${pCount})`;
    openBtn.classList.remove("hidden");
  } else {
    openBtn.classList.add("hidden");
  }

  // 3) Sync join screen title if user is currently on tourn-join
  if (state.screen === "tourn-join") {
    if (!tourn) {
      $("tourn-join-sub").textContent = "Şu an açık bir canlı turnuva yok.";
    } else {
      $("tourn-join-title").textContent = tourn.title || "Canlı Bayrak Turnuvası";
      $("tourn-join-sub").textContent = tourn.status === "lobby"
        ? "Takma adını yaz ve lobide yerini al."
        : "Turnuva devam ediyor — kaldığın turdan katılabilirsin!";
    }
  }

  // 4) Route joined player
  if (!state.tourn.joined) return;
  const prof = loadProfile();
  if (!tourn) {
    leaveTournament(true);
    return;
  }
  if (!tourn.players || !tourn.players[prof.id]) {
    leaveTournament(false);
    $("tourn-join-error").textContent = "Admin seni turnuvadan çıkardı.";
    showScreen("tourn-join");
    return;
  }
  restoreTournPresence(tourn);

  if (tourn.status === "lobby") {
    clearTimers();
    clearTournPlayerTimers();
    state.mode = "solo";
    state.tourn.renderedRoundKey = null;
    state.tourn.myAnsweredRound = null;
    tournTopbar.classList.add("hidden");
    renderTournLobby(tourn);
    if (state.screen !== "tourn-lobby") {
      showScreen("tourn-lobby");
    }
    return;
  }

  if (tourn.status === "playing" && tourn.match) {
    state.mode = "tournament";
    state.isPractice = false;
    syncChoiceTheme();
    vsScoreboard.classList.add("hidden");
    tournTopbar.classList.remove("hidden");
    if (state.screen !== "game") {
      showScreen("game");
    }
    const deckCodes = Array.isArray(tourn.match.deck) ? tourn.match.deck : [];
    state.deck = deckCodes.map((c) => COUNTRY_BY_CODE[c]).filter(Boolean);
    const rIdx = tourn.match.roundIdx || 0;
    state.roundIdx = rIdx;
    const roundAns = tourn.match.answers || {};
    state.results = state.deck.map((c, idx) => {
      const myA = roundAns[idx] && roundAns[idx][prof.id];
      if (!myA) return null;
      return { country: c, status: myA.correct ? "correct" : "missed", timeSec: myA.timeSec || null };
    });
    renderTournTopbar(tourn);
    renderProgressCircles();

    const country = state.deck[rIdx];
    const roundKey = `t_${rIdx}_${tourn.match.roundStartedAt || 0}`;
    if (!country) return;

    if (state.tourn.renderedRoundKey !== roundKey) {
      clearTimers();
      clearTournPlayerTimers();
      state.tourn.renderedRoundKey = roundKey;
      state.tourn.myAnsweredRound = null;
      state.lockedInputValue = "";
      state.hintShown = false;

      roundLabel.textContent = `Turnuva · ${rIdx + 1}. Tur`;
      stageCard.className = "stage-card";
      setFlagImage(country);
      inputBox.className = "input-box";
      inputBox.classList.remove("hidden");
      choiceGrid.classList.add("hidden");
      choiceGrid.innerHTML = "";
      guessInput.value = "";
      timerFill.style.width = "100%";
      timerFill.style.backgroundColor = "var(--sage)";

      const myExisting = roundAns[rIdx] && roundAns[rIdx][prof.id];
      if (myExisting) {
        state.tourn.myAnsweredRound = rIdx;
        state.roundState = "resolved";
        flagImg.style.visibility = "";
        state.lockedInputValue = myExisting.correct ? country.name : "";
        guessInput.value = state.lockedInputValue;
        stageCard.className = `stage-card ${myExisting.correct ? "state-correct" : "state-missed"}`;
        inputBox.className = `input-box ${myExisting.correct ? "locked-ok" : "locked-miss"}`;
        statusLine.className = `status-line ${myExisting.correct ? "ok" : "miss"}`;
        statusLine.textContent = myExisting.correct ? `+${myExisting.points} puan · Sıralama bekleniyor...` : "0 puan";
        return;
      }

      const revealTournRound = () => {
        state.tourn.revealTimer = null;
        const latest = state.tourn.data;
        if (
          state.mode !== "tournament" ||
          state.tourn.renderedRoundKey !== roundKey ||
          !latest ||
          latest.status !== "playing"
        ) {
          return;
        }
        flagImg.style.visibility = "";
        state.roundState = "playing";
        const settings = latest.settings || { difficulty: "easy" };
        const cfg = DIFFICULTY_CONFIG[settings.difficulty] || DIFFICULTY_CONFIG.easy;
        const lateElapsedMs = Math.max(0, getServerNow() - (latest.match.roundStartedAt || getServerNow()));
        if (lateElapsedMs >= cfg.durationSec * 1000) {
          submitTournMiss(false);
          return;
        }
        state.roundStartMs = performance.now() - lateElapsedMs;
        renderPromptState();
        renderPlayingStatus();
        state.rafId = requestAnimationFrame(tickTimer);
        focusGuessInput();
      };

      const waitMs = Math.max(0, Math.min(800, (tourn.match.roundStartedAt || 0) - getServerNow()));
      if (waitMs > 25) {
        state.roundState = "waiting";
        flagImg.style.visibility = "hidden";
        stageInfo.innerHTML = `<div class="prompt-text">Hazır ol...</div>`;
        statusLine.className = "status-line";
        statusLine.innerHTML = `<span>Bayrak açılıyor...</span>`;
        focusGuessInput();
        state.tourn.revealTimer = setTimeout(revealTournRound, waitMs);
      } else {
        revealTournRound();
      }
    }
    return;
  }

  if (tourn.status === "leaderboard" || tourn.status === "finished") {
    clearTimers();
    clearTournPlayerTimers();
    state.mode = "tournament";
    tournTopbar.classList.add("hidden");
    flagImg.style.visibility = "";
    guessInput.blur();
    renderTournBoard(tourn, tourn.status === "finished");
    if (state.screen !== "tourn-board") {
      showScreen("tourn-board");
    }
  }
}

function initTournamentWatcher() {
  if (!initFirebase() || state.tourn.watching) return;
  state.tourn.watching = true;
  fbDb.ref("tournament/active").on("value", (snap) => {
    handleTournamentSnapshot(snap.val());
  });
}

$("open-tourn-btn").addEventListener("click", () => {
  $("tourn-join-error").textContent = "";
  try {
    const saved = localStorage.getItem(TOURN_NICK_KEY);
    if (saved && !$("tourn-nick-input").value) $("tourn-nick-input").value = saved;
  } catch {}
  showScreen("tourn-join");
  if (state.tourn.data) handleTournamentSnapshot(state.tourn.data);
  setTimeout(() => $("tourn-nick-input").focus(), 40);
});
$("tourn-join-back-btn").addEventListener("click", goToMenu);
$("tourn-join-form").addEventListener("submit", (e) => {
  e.preventDefault();
  joinTournament($("tourn-nick-input").value);
});
$("tourn-leave-btn").addEventListener("click", () => leaveTournament(true));
$("tourn-board-leave-btn").addEventListener("click", () => leaveTournament(true));
$("tourn-board-home-btn").addEventListener("click", () => leaveTournament(true));

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.tourn.joined && state.tourn.data) {
    restoreTournPresence(state.tourn.data);
  }
});

initTournamentWatcher();

(() => {
  const params = new URLSearchParams(location.search);
  if (params.get("turnuva") === "1") {
    try {
      const savedNick = localStorage.getItem(TOURN_NICK_KEY);
      if (savedNick) $("tourn-nick-input").value = savedNick;
    } catch {}
    showScreen("tourn-join");
    setTimeout(() => $("tourn-nick-input").focus(), 40);
  }
})();
