// 《工作去哪儿》海风镇见习日 · HTML 界面与操作
(function () {
  "use strict";

  const SAVE_KEY = "work_where_save_v03";

  const DEFAULT_SAVE = {
    version: "0.3.1-feel-upgrade",
    tutorialSeen: false,
    stars: { teacher: 0, baker: 0, ui: 0 },
    prefs: { sfxOn: true, leftHand: false, reducedMotion: false },
  };

  let data = null;
  let save = loadSave();
  let storageOk = checkStorage();
  let activeJob = null;
  let activeTier = null;
  let engine = null;
  let prepareGame;
  let river;
  let cancelLaunch = () => {};
  let lastFocusedHeatmapCell = null;
  let lastHearts = "", lastPhase = "";
  const slotCountTimers = new Map();
  const slotPopTimers = new Map();

  const $ = (id) => document.getElementById(id);

  function checkStorage() {
    try {
      const k = "__ww_test__";
      localStorage.setItem(k, "1");
      localStorage.removeItem(k);
      return true;
    } catch {
      return false;
    }
  }

  function loadSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return structuredClone(DEFAULT_SAVE);
      const parsed = JSON.parse(raw);
      return {
        version: "0.4.0-art-upgrade",
        tutorialSeen: !!parsed.tutorialSeen,
        stars: { ...DEFAULT_SAVE.stars, ...(parsed.stars || {}) },
        prefs: { ...DEFAULT_SAVE.prefs, ...(parsed.prefs || {}) },
      };
    } catch {
      return structuredClone(DEFAULT_SAVE);
    }
  }

  function persistSave() {
    if (!storageOk) return;
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(save));
    } catch {
      storageOk = false;
      $("storage-warn").classList.remove("hidden");
    }
  }

  function showScreen(screenId) {
    document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
    // Free the hidden high-DPI drawing surface. Sprites remain cached for retries.
    const canvas = $("game-canvas");
    if (screenId !== "screen-game" && canvas.width > 1) canvas.width = canvas.height = 1;
    const screen = $(screenId);
    screen.classList.add("active");
    if (screenId !== "screen-commission") cancelLaunch();
    river?.sync();
    screen.tabIndex = -1;
    screen.focus({ preventScroll: true });
    document.body.scrollTop = 0;
    window.scrollTo(0, 0);
  }

  function icon(id, cls = "") {
    return `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
  }

  function starsHTML(count, slots = 3) {
    return Array.from({ length: slots }, (_, i) => icon("star", i < count ? "star-on" : "star-off")).join("");
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  function itemEmoji(code) {
    return { K1: "😊", T1: "🐰", K2: "📒", T2: "📕", K3: "🔍", T3: "✏️" }[code] || "★";
  }
  function rimInfo(stars) {
    if (stars >= 3) return { cls: "rim-gold", label: "金边徽章（高级 3 星）" };
    if (stars === 2) return { cls: "rim-silver", label: "银边徽章（中等 2 星）" };
    if (stars === 1) return { cls: "", label: "素边基础徽章（普通 1 星）" };
    return { cls: "", label: "未获得" };
  }

  // Precision SVG quarter-heart renderer (supports 0 / 0.25 / 0.5 / 0.75 / 1.0)
  function renderQuarterHeartsSVG(hearts, maxHearts) {
    let html = "";
    for (let i = 0; i < maxHearts; i++) {
      const frac = Math.max(0, Math.min(1, hearts - i));
      const clipId = `hclip-${i}`;
      const fillW = Math.round(frac * 24);
      html += `
        <svg class="heart-svg" viewBox="0 0 24 24" aria-hidden="true">
          <defs>
            <clipPath id="${clipId}"><rect x="0" y="0" width="${fillW}" height="24" /></clipPath>
          </defs>
          <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
            fill="#e6e9ec" stroke="#15364a" stroke-width="1.8" />
          <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
            fill="#e95530" clip-path="url(#${clipId})" stroke="#15364a" stroke-width="1.8" />
        </svg>`;
    }
    return html;
  }

  function itemIconHTML(item, cls = "hm-sprite") {
    if (item && item.sprite) return `<img class="${cls}" src="${item.sprite}" alt="${item.label}" />`;
    return `<span aria-hidden="true">${itemEmoji(item ? item.code : "")}</span>`;
  }

  function renderMetersHTML(m) {
    if (!m) return "";
    const bar = (label, val, cls) => `
      <div class="meter-row">
        <span>${label}</span>
        <span class="meter-dots">${[1, 2, 3].map((i) => `<i class="meter-dot ${i <= val ? cls : ""}"></i>`).join("")}</span>
      </div>`;
    return `<div class="meter-list">
      ${bar("跑速", m.speed, "on-speed")}
      ${bar("压迫", m.attack, "on-atk")}
      ${bar("补给", m.heal, "on-heal")}
      ${bar("墨盾", m.armor, "on-armor")}
    </div>`;
  }

  // Sequential route unlock: Station 1 open -> clear 1 to open 2 -> clear 2 to open 3
  function isJobUnlocked(job) {
    if (!job || job.order <= 1) return true;
    const prev = data.jobs.find((j) => j.order === job.order - 1);
    return !prev || (save.stars[prev.id] || 0) >= 1;
  }

  function getPrevJob(job) {
    return data.jobs.find((j) => j.order === job.order - 1) || null;
  }

  function getFrontierJob() {
    const ordered = [...data.jobs].sort((a, b) => a.order - b.order);
    const unlocked = ordered.filter((j) => j.playable && isJobUnlocked(j));
    return (
      unlocked.find((j) => (save.stars[j.id] || 0) === 0) ||
      unlocked.find((j) => (save.stars[j.id] || 0) < 3) ||
      unlocked[0] ||
      ordered[0]
    );
  }

  // F01. Each station follows the route sequentially with clear visual state separation.
  function renderMap() {
    const nodes = $("map-nodes");
    nodes.replaceChildren();
    const totalEarned = data.jobs.reduce((sum, job) => sum + (save.stars[job.id] || 0), 0);
    const totalAvail = data.jobs.length * 3;
    $("earned").textContent = totalEarned;
    $("available").textContent = "/ " + totalAvail;
    const frontier = getFrontierJob();
    const target = frontier;
    for (const job of [...data.jobs].sort((a, b) => a.order - b.order)) {
      const earned = save.stars[job.id] || 0;
      const unlocked = job.playable && isJobUnlocked(job);
      const isFrontier = unlocked && job.id === frontier.id && (earned === 0 || totalEarned < totalAvail);
      const node = document.createElement("button");
      node.type = "button";
      node.dataset.job = job.id;
      const cls = ["map-node", unlocked ? "active-node" : "locked"];
      if (isFrontier) cls.push("frontier-node");
      if (earned > 0) cls.push("cleared-node");
      node.className = cls.join(" ");
      const prev = getPrevJob(job);
      node.setAttribute("aria-label", `第 ${job.order} 站 ${job.name}，${job.role}，已获 ${earned} 星，${unlocked ? (isFrontier && earned === 0 ? "当前前沿站点，点击出发" : "选择难度") : `未解锁，需先通关${prev ? prev.name : "上一站"}`}`);
      node.innerHTML = `
        <span class="building-hit"></span>
        <span class="sign">

          <span class="star-row">${starsHTML(earned)}</span>
          <span class="medallion"><span class="keycap">${icon(unlocked ? "play" : "lock")}</span></span>
          <span class="station"><i class="station-num">${job.order}</i>${job.name}</span>
        </span>`;
      node.addEventListener("click", () => chooseJob(job));
      nodes.append(node);
    }
    $("btn-play").disabled = !target;
    const targetEarned = target ? (save.stars[target.id] || 0) : 0;
    const playLabel = !target
      ? "开始见习"
      : targetEarned === 0
        ? (totalEarned === 0 ? `出发 · ${target.name}` : `下一站 · ${target.name}`)
        : totalEarned < totalAvail
          ? `继续冲星 · ${target.name}`
          : `重温 · ${target.name}`;
    $("btn-play").querySelector("span").textContent = playLabel;
    $("btn-play").setAttribute("aria-label", playLabel);
    $("btn-play").onclick = () => chooseJob(target);
  }

  function chooseJob(job) {
    if (job.playable && isJobUnlocked(job)) {
      openCommission(job);
      return;
    }
    const prev = getPrevJob(job);
    $("preview-art").dataset.job = job.id;
    $("preview-role").textContent = `第 ${job.order} 站 · ${job.role}`;
    $("preview-task").textContent = job.commission;
    $("preview-hint").textContent = prev
      ? `🔒 请先通关第 ${prev.order} 站「${prev.name}」（任意难度获得 1 星）即可沿路线解锁本站！`
      : "这个站点正在筹备中，敬请期待！";
    showMapDialog(`${job.name} · 待解锁`, false);
  }

  function showMapDialog(title, settings) {
    $("dialog-title").textContent = title;
    $("dialog-ok").textContent = settings ? "完成" : "返回";
    $("home-settings").classList.toggle("hidden", !settings);
    $("station-preview").classList.toggle("hidden", settings);
    $("map-dialog").showModal();
    river?.sync();
  }

  // F02. Only update selected values to preserve keyboard focus.
  function selectTier(tier) {
    activeTier = tier;
    const grid = $("tier-list");
    data.tiers.forEach((item, i) => {
      const selected = item.id === tier.id;
      grid.children[i].tabIndex = selected ? 0 : -1;
      grid.children[i].setAttribute("aria-checked", String(selected));
    });
    const count = activeJob.relay ? tier.stars : 1;
    $("tier-meters").innerHTML = count === 1 ? renderMetersHTML(tier.meters) :
      '<div class="relay-guide">' + data.combat.relayBosses.map(boss => `
        <div><img src="${boss.sprite}" alt="" /><span>${boss.name}<small>${boss.trait} · ${boss.hit} 心</small></span></div>
      `).join("") + '</div>';
    const cp = tier.checkpoints.length ? (count > 1 ? "首只后可续跑" : "二阶段可续跑") : "一命通关";
    const foes = count === 1 ? `墨团怪 ${tier.totalHp} 血` : `随机出战 ${count} 只`;
    const healName = activeJob.heal?.name || "挂卡";
    $("tier-hint").textContent = `${foes}  ·  ${healName} ${tier.healLabel} 心  ·  ${cp}`;
  }

  function openCommission(job) {
    activeJob = job;
    const cover = document.querySelector(".mission-hero img");
    cover.src = job.art.cover;
    cover.alt = job.id === "teacher" ? "小满和小兔一起读绘本" : job.name;
    const guide = document.querySelectorAll(".field-guide span");
    for (const [index, src] of [job.art.low, job.art.high, job.art.heal].entries()) {
      const image = guide[index].querySelector("img");
      image.src = src;
      image.alt = index === 2 ? job.heal.name : job.guide[index];
    }
    guide[0].lastChild.textContent = "跳过" + job.guide[0];
    guide[1].lastChild.textContent = "滑铲躲避";
    $("comm-title").textContent = job.name;
    $("comm-role").textContent = `第 ${job.order} 站  ·  ${job.role}`;
    $("comm-task").textContent = job.commission;
    $("comm-meta").textContent = `最佳 ${save.stars[job.id] || 0} / 3 星`;
    const grid = $("tier-list");
    grid.replaceChildren();
    data.tiers.forEach((tier, i) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "tier-card";
      card.setAttribute("role", "radio");
      card.setAttribute("aria-label", tier.name + "，通关获得 " + tier.stars + " 星");
      card.innerHTML = `<span>${starsHTML(tier.stars, tier.stars)}</span>${tier.name}`;
      card.addEventListener("click", () => selectTier(tier));
      card.addEventListener("keydown", e => {
        const dir = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1}[e.key];
        if (!dir) return;
        e.preventDefault();
        const next = (i + dir + data.tiers.length) % data.tiers.length;
        selectTier(data.tiers[next]);
        grid.children[next].focus();
      });
      grid.append(card);
    });
    selectTier(activeTier || data.tiers[0]);
    showScreen("screen-commission");
    prepareGame();
  }

  function startSelectedRun() {
    if (!activeJob || !activeTier) return;
    if (window.GameAudio) window.GameAudio.unlock();
    showScreen("screen-game");
    engine.resize(true);
    hideAllOverlays();
    const shouldTut = activeTier.id === "intro" && !save.tutorialSeen;
    if (shouldTut) {
      save.tutorialSeen = true;
      persistSave();
      engine.startTutorial(activeJob, activeTier, false);
    } else {
      engine.startFormalRun(activeJob, activeTier);
    }
  }

  function startStandaloneTutorial() {
    if (window.GameAudio) window.GameAudio.unlock();
    if (!activeJob) activeJob = data.jobs[0];
    if (!activeTier) activeTier = data.tiers[0];
    showScreen("screen-game");
    engine.resize(true);
    hideAllOverlays();
    engine.startTutorial(activeJob, activeTier, true);
  }

  function hideAllOverlays() {
    $("pause-overlay").classList.add("hidden");
    $("freeze-overlay").classList.add("hidden");
    $("countdown-overlay").classList.add("hidden");
  }

  function pulseCollectionSlot(segIdx, bounce = true) {
    const row = $("hud-collection");
    const el = row && row.children[segIdx];
    if (!el) return;
    el.classList.add("show-count");
    clearTimeout(slotCountTimers.get(segIdx));
    slotCountTimers.set(segIdx, setTimeout(() => {
      el.classList.remove("show-count");
      slotCountTimers.delete(segIdx);
    }, 1200));
    if (bounce) {
      el.classList.add("just-pop");
      clearTimeout(slotPopTimers.get(segIdx));
      slotPopTimers.set(segIdx, setTimeout(() => {
        el.classList.remove("just-pop");
        slotPopTimers.delete(segIdx);
      }, 360));
      if (!save.prefs.reducedMotion && el.animate) {
        el.querySelector(".collect-shape").animate([
          { transform: "scale(1)" },
          { transform: "translateY(-3px) scale(1.15)", offset: .34 },
          { transform: "scale(.97)", offset: .76 },
          { transform: "scale(1)" },
        ], { duration: 340, easing: "ease-out" });
      }
    }
  }

  function syncBuffBadge(id, secId, timer, duration) {
    const el = $(id);
    if (!el) return;
    const on = timer > 0;
    el.classList.toggle("hidden", !on);
    if (!on) {
      el.classList.remove("buff-expiring");
      return;
    }
    const pct = Math.max(0, Math.min(100, (timer / (duration || 1)) * 100));
    el.style.setProperty("--pct", pct.toFixed(1) + "%");
    el.classList.toggle("buff-expiring", timer < 1.0);
    const secEl = $(secId);
    if (secEl) secEl.textContent = timer < 1.0 ? timer.toFixed(1) + "s" : Math.ceil(timer) + "s";
  }

  // One set of six item silhouettes. Rotation only changes their layout.
  function updateCollection(items, reset) {
    const row = $("hud-collection");
    if (reset) {
      for (const t of slotCountTimers.values()) clearTimeout(t);
      for (const t of slotPopTimers.values()) clearTimeout(t);
      slotCountTimers.clear();
      slotPopTimers.clear();
      row.replaceChildren();
      for (const item of items) {
        const slot = document.createElement("div");
        slot.className = "collect-slot";
        slot.setAttribute("role", "meter");
        slot.setAttribute("aria-label", item.label);
        slot.setAttribute("aria-valuemin", "0");
        slot.setAttribute("aria-valuemax", item.capacity);
        slot.style.setProperty("--art", `url("${new URL(item.sprite, document.baseURI).href}")`);
        slot.innerHTML = `
          <span class="collect-shape" aria-hidden="true">
            <span class="collect-shell"></span>
            <span class="collect-paint"></span>
            <span class="collect-glint"></span>
          </span>
          <span class="collect-count" aria-hidden="true"><b></b>/${item.capacity}</span>
          <span class="collect-tick" aria-hidden="true">✓</span>`;
        row.append(slot);
      }
    }
    items.forEach((item,i) => {
      const el = row.children[i];
      const previous = el.getAttribute("aria-valuenow");
      if (previous === String(item.value)) return;
      const full = item.value === item.capacity;
      el.setAttribute("aria-valuenow", item.value);
      el.setAttribute("aria-valuetext", `${item.value} / ${item.capacity}${full ? "，已集满" : ""}`);
      el.classList.toggle("full", full);
      el.classList.toggle("partial", item.value > 0 && !full);
      const fill = item.value / item.capacity;
      const empty = item.level ? item.level(fill) : 100 * (1 - fill);
      el.style.setProperty("--empty", empty + "%");
      el.querySelector("b").textContent = item.value;
    });
  }

  let previousHUD = null;
  function updateHUD(h) {
    // An unchanging HUD requires no layout, nodes, or HTML string assembly.
    const old = previousHUD;
    const magnetTick = h.magnetTimer > 0 ? Math.round(h.magnetTimer * 10) : 0;
    const boostTick = (h.boostTimer || 0) > 0 ? Math.round(h.boostTimer * 10) : 0;
    if (old && h.mode === old.mode && h.bossPhase === old.bossPhase &&
        h.collection === old.collection && h.hearts === old.hearts && h.formation === old.formation &&
        h.collectionRevision === old.collectionRevision && h.hasBubbleShield === old.hasBubbleShield &&
        h.tutHint === old.tutHint && h.tutBanner === old.tutBanner && h.swapBanner === old.swapBanner &&
        h.victoryStory === old.victoryStory && h.victoryCollected === old.victoryCollected &&
        h.hasCheckpoint === old.hasCheckpoint && !$("debug-panel").open) {
      if (magnetTick !== old.magnetTick) {
        syncBuffBadge("buff-magnet", "buff-magnet-sec", h.magnetTimer, h.magnetDuration);
        old.magnetTick = magnetTick;
      }
      if (boostTick !== old.boostTick) {
        syncBuffBadge("buff-boost", "buff-boost-sec", h.boostTimer || 0, h.boostDuration);
        old.boostTick = boostTick;
      }
      return;
    }
    previousHUD = h;
    h.magnetTick = magnetTick;
    h.boostTick = boostTick;
    const heartKey = h.hearts + "/" + h.maxHearts;
    if (heartKey !== lastHearts) {
      lastHearts = heartKey;
      $("hud-hearts").innerHTML = renderQuarterHeartsSVG(h.hearts, h.maxHearts);
      $("hud-hp-num").textContent = String(h.hearts);
    }
    $("game-hud").classList.toggle("training", h.mode === "tutorial");
    $("btn-pause").classList.toggle("hidden", !!h.victoryWalk);

    // Only rebuild a changing HUD. Most frames only move the game canvas.
    const phaseKey = h.mode + "/" + h.bossPhase + "/" + h.formation + "/" + h.opponent?.id + "/" + h.lineupSize;
    if (phaseKey !== lastPhase) {
      lastPhase = phaseKey;
      const pill = $("hud-phase-pill");
      let label = "阶段 1/3 · 正面", phase = 1;
      if (h.mode === "victory_walk") label = "故事展开";
      else if (h.mode === "tutorial") label = "新手练习";
      else if (h.opponent) {
        label = `阶段 ${h.bossPhase}/${h.lineupSize} · ${h.opponent.trait}`;
        phase = Math.min(3, Math.max(1, h.bossPhase));
      }
      else if (h.bossPhase === 3) { label = "阶段 3/3 · 墨盾"; phase = 3; }
      else if (h.bossPhase === 2) {
        label = h.formation === "swapped" ? "阶段 2/3 · 绕后" : "阶段 2/3 · 换位";
        phase = 2;
      }
      pill.textContent = label;
      pill.className = "phase-pill phase-" + phase;
    }
    const fresh = old?.collection !== h.collection;
    if (fresh || old.collectionRevision !== h.collectionRevision) {
      updateCollection(h.collection, fresh);
    }
    $("hud-collection").classList.toggle("hidden", h.victoryWalk);

    // Buff ring badges
    syncBuffBadge("buff-magnet", "buff-magnet-sec", h.magnetTimer, h.magnetDuration);
    $("buff-shield").classList.toggle("hidden", !h.hasBubbleShield);
    syncBuffBadge("buff-boost", "buff-boost-sec", h.boostTimer || 0, h.boostDuration);

    // Tutorial & Swap banners
    const isTut = h.mode === "tutorial";
    $("btn-skip-tutorial").classList.toggle("hidden", !isTut);
    $("hud-tut-hint").classList.toggle("hidden", !isTut || !h.tutHint || !!h.tutBanner);
    if ($("hud-tut-hint").textContent !== h.tutHint) $("hud-tut-hint").textContent = h.tutHint || "";
    $("hud-tut-banner").classList.toggle("hidden", !isTut || !h.tutBanner);
    if ($("hud-tut-banner").textContent !== h.tutBanner) $("hud-tut-banner").textContent = h.tutBanner || "";

    const isWalk = !!h.victoryWalk;
    $("btn-skip-victory").classList.toggle("hidden", !isWalk);
    $("hud-story-bar").classList.toggle("hidden", !isWalk);
    if (isWalk) {
      $("story-count").textContent = `${h.victoryCollected} / ${h.victoryTotal}`;
      $("story-text").textContent = h.victoryStory || "";
    }

    const swapOn = !!h.swapBanner && !isTut && !isWalk;
    $("hud-swap-banner").classList.toggle("hidden", !swapOn);
    if (swapOn && $("hud-swap-banner").textContent !== h.swapBanner) $("hud-swap-banner").textContent = h.swapBanner;

    if ($("debug-panel").open) {
      $("debug-info").textContent = `布局:${engine.layout} | 镜头:${engine.cameraScale}× | 前视:${engine.getVisibleAheadSeconds().toFixed(2)}s | 站位:${h.formation} | 阶段:${h.bossPhase} | 检查点:${h.hasCheckpoint ? "有" : "无"}`;
    }
  }

  // -------------------- F05 胜利结算 & 本次委托重点图 --------------------
  function renderHeatmapInto(container, job, interactive = true) {
    container.innerHTML = "";
    const ordered = [job.items[0], job.items[2], job.items[4], job.items[1], job.items[3], job.items[5]];
    ordered.forEach((item) => {
      const btn = document.createElement(interactive ? "button" : "div");
      if (interactive) btn.type = "button";
      const tierTxt = item.weight === 3 ? "核心" : item.weight === 2 ? "常用" : "辅助";
      btn.className = `hm-cell hm-w${item.weight}`;
      btn.innerHTML = `
        ${interactive ? '<span class="hm-more" aria-hidden="true">详情 ›</span>' : ""}
        ${itemIconHTML(item, "hm-sprite")}
        <span class="hm-kind">${item.stage} · ${item.kindLabel}</span>
        <span class="hm-name">${item.label}</span>
        <span class="hm-weight">${item.weight} ${tierTxt}</span>
      `;
      if (interactive) {
        btn.addEventListener("click", () => {
          lastFocusedHeatmapCell = btn;
          openDetailDrawer(item);
        });
      }
      container.appendChild(btn);
    });
  }

  function showVictory(winData) {
    const prevStars = save.stars[winData.jobId] || 0;
    const newStars = Math.max(prevStars, winData.tier.stars);
    save.stars[winData.jobId] = newStars;
    persistSave();

    const rim = rimInfo(newStars);
    $("win-stars-badge").innerHTML = starsHTML(newStars);
    $("win-stars-badge").setAttribute("aria-label", `最佳 ${newStars} 星`);
    $("win-badge-ring").className = `badge-ring ${rim.cls}`;
    $("win-badge-ring").innerHTML = itemIconHTML(activeJob.items[1]);
    $("win-badge-name").textContent = `「${activeJob.badgeName}」`;
    $("win-badge-rim").textContent = rim.label;
    const stats = winData.stats;
    const records = [
      ["本关难度", winData.tier.name], ["用时", formatTime(winData.time)],
      ["有效命中", stats.validHits], ["完美闪避", stats.perfectDodges || 0],
      ["受伤", stats.damageTaken], ["剩余红心", winData.heartsLeft],
      [winData.lineup.length > 1 ? "击败首领" : "墨团怪换位", winData.lineup.length > 1 ? winData.lineup.length : stats.bossSwaps], ["检查点续跑", stats.checkpointsUsed],
      ["磁铁吸附", stats.magnetsUsed], ["护盾挡伤", stats.shieldsBlocked],
      ["极速冲刺", stats.boostsUsed || 0], ["拾取挂卡", stats.healsUsed], ["恢复红心", "+" + stats.healTotalAmount]
    ];
    $("win-perf-text").innerHTML = records.map(([key,value]) =>
      `<span>${key}<b>${value}</b></span>`).join("");

    const nextBtn = $("btn-win-next-tier");
    const nextStation = data.jobs.find((j) => j.order === activeJob.order + 1);
    const justUnlockedNext = prevStars === 0 && newStars >= 1 && nextStation && nextStation.playable;
    if (justUnlockedNext) {
      nextBtn.textContent = `解锁下一站：${nextStation.name} →`;
      nextBtn.onclick = () => { activeJob = nextStation; activeTier = data.tiers[0]; openCommission(nextStation); };
    } else if (winData.tier.id === "intro") {
      nextBtn.textContent = "试试中等（2 星银边）";
      nextBtn.onclick = () => { activeTier = data.tiers[1]; startSelectedRun(); };
    } else if (winData.tier.id === "entry") {
      nextBtn.textContent = "挑战高级（3 星金边）";
      nextBtn.onclick = () => { activeTier = data.tiers[2]; startSelectedRun(); };
    } else {
      nextBtn.textContent = "回地图看三星荣誉";
      nextBtn.onclick = () => { renderMap(); showScreen("screen-map"); };
    }
    $("win-reference").textContent = "职业内容参考 " + activeJob.source;
    $("win-role-needs-title").textContent = activeJob.roleNeedsTitle || `${activeJob.role} · 岗位需要掌握的技能`;
    $("win-story-summary").textContent = activeJob.storySummary || `通过这 6 项知识与工具，小满顺利完成了「${activeJob.commission}」委托！`;
    const core = activeJob.items.filter((i) => i.weight === 3).map((i) => i.label).join("、");
    const common = activeJob.items.filter((i) => i.weight === 2).map((i) => i.label).join("、");
    const helper = activeJob.items.filter((i) => i.weight === 1).map((i) => i.label).join("、");
    $("win-role-needs-tags").innerHTML = `
      <span class="need-chip need-core">核心必备：${core}</span>
      <span class="need-chip need-common">常用技能：${common}</span>
      <span class="need-chip need-helper">辅助加分：${helper}</span>
    `;
    renderHeatmapInto($("win-heatmap"), activeJob, true);
    showScreen("screen-victory");
  }

  // -------------------- F06 知识详情抽屉 --------------------
  function openDetailDrawer(item) {
    $("detail-meta").textContent = `${item.stage} · ${item.kindLabel} · 权重 ${item.weight}`;
    const sp = $("detail-sprite");
    if (item.sprite) { sp.src = item.sprite; sp.alt = item.label; sp.classList.remove("hidden"); }
    else { sp.classList.add("hidden"); }
    $("detail-title").textContent = item.label;
    $("detail-quote").textContent = `“${item.quote}”`;
    $("detail-desc").textContent = item.desc;
    $("detail-exercise").textContent = item.exercise;
    $("detail-overlay").classList.remove("hidden");
    $("btn-close-detail").focus();
  }
  function closeDetailDrawer() {
    $("detail-overlay").classList.add("hidden");
    if (lastFocusedHeatmapCell) { lastFocusedHeatmapCell.focus(); lastFocusedHeatmapCell = null; }
  }

  // -------------------- F07 失败与检查点续跑（双态：明信片 / 检查站） --------------------
  function formatChineseNum(n) {
    const map = ["零", "一", "二", "三", "四", "五", "六"];
    return map[n] || String(n);
  }

  function renderFailHeartsSVG(count) {
    const total = Math.max(1, Math.min(8, Math.round(Number(count) || 3)));
    let html = "";
    for (let i = 0; i < total; i++) {
      html += `<svg class="fail-cp-heart" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.6C12 20.6 3.5 14.9 3.5 8.9C3.5 5.8 5.9 3.6 8.6 3.6C10.3 3.6 11.4 4.5 12 5.6C12.6 4.5 13.7 3.6 15.4 3.6C18.1 3.6 20.5 5.8 20.5 8.9C20.5 14.9 12 20.6 12 20.6Z" fill="#f34458" stroke="#7d1e2b" stroke-width="2" stroke-linejoin="round"/><ellipse cx="8.6" cy="7.8" rx="1.8" ry="1.1" transform="rotate(-28 8.6 7.8)" fill="#fff" opacity=".82"/></svg>`;
    }
    return html;
  }

  function hydrateFailAssets(stateName) {
    const root = $("screen-fail");
    if (!root) return;
    root.querySelectorAll("img.fail-lazy").forEach((img) => {
      if (img.dataset.state === stateName && !img.getAttribute("src") && img.dataset.src) {
        img.setAttribute("src", img.dataset.src);
      }
    });
  }

  function showFail(failData) {
    const cp = failData.hasCheckpoint
      ? (failData.checkpoint || {
          phase: engine?.checkpoint?.phase || 2,
          bossIndex: engine?.checkpoint?.bossIndex || 1,
          relay: !!engine?.relay,
          flagNumber: engine?.relay ? ((engine?.checkpoint?.bossIndex || 1) + 1) : (engine?.checkpoint?.phase || 2),
          restoreHearts: failData.maxHearts || engine?.maxHearts || 3,
          stationName: activeJob?.name || "海风镇",
        })
      : null;

    const failState = cp ? "checkpoint" : "postcard";
    const screen = $("screen-fail");
    screen.dataset.failState = failState;
    hydrateFailAssets(failState);

    $("fail-title").textContent = failData.title || "红心耗尽";
    $("fail-tip").textContent = failData.reason?.tip || "留意来袭提示，找准时机跳跃或滑铲";
    $("fail-stat-hits").textContent = String(failData.stats?.validHits ?? 0);
    $("fail-stat-hurt").textContent = String(failData.stats?.damageTaken ?? 0);
    $("fail-stat-heal").textContent = String(failData.stats?.healsUsed ?? 0);
    $("fail-meta").setAttribute(
      "aria-label",
      `命中 ${failData.stats?.validHits ?? 0}，受伤 ${failData.stats?.damageTaken ?? 0}，回血 ${failData.stats?.healsUsed ?? 0}`
    );

    const cpBtn = $("btn-fail-continue-cp");
    if (cp) {
      const flagNum = Math.max(1, Number(cp.flagNumber) || 2);
      const heartCount = Math.max(1, Math.round(Number(cp.restoreHearts) || 3));
      const label = cp.relay
        ? `从第${formatChineseNum(flagNum)}只继续`
        : `从${formatChineseNum(flagNum)}阶段继续`;
      $("fail-flag-num").textContent = String(flagNum);
      $("fail-cp-hearts").innerHTML = renderFailHeartsSVG(heartCount);
      $("fail-cp-label").textContent = label;
      cpBtn.setAttribute("aria-label", `${label}（恢复 ${heartCount} 心）`);
      cpBtn.classList.remove("hidden");
    } else {
      cpBtn.classList.add("hidden");
    }
    showScreen("screen-fail");
  }

  // -------------------- F08 图鉴 --------------------
  function openGallery() {
    const total = data.jobs.reduce((sum, job) => sum + (save.stars[job.id] || 0), 0);
    $("gallery-title").textContent = data.jobs.every(job => save.stars[job.id]) ? "我的职业展" : "我的图鉴";
    $("gallery-total-stars").textContent = `${total} / ${data.jobs.length * 3} 星`;
    const list = $("gallery-list");
    list.replaceChildren();
    [...data.jobs].sort((a, b) => a.order - b.order).forEach(job => {
      const stars = save.stars[job.id] || 0;
      const card = document.createElement("article");
      card.className = "card gallery-card";
      card.innerHTML = `
        <div class="landmark" data-job="${job.id}"></div>
        <div class="tier-head"><h3>${job.name}</h3><span class="gallery-stars" aria-label="${stars} 星">${starsHTML(stars)}</span></div>
        <b>${job.role}</b>
        <p>${job.commission}</p>`;
      if (stars && job.items.length) {
        const rim = rimInfo(stars);
        const badge = document.createElement("div");
        badge.className = "badge-show";
        badge.innerHTML = `<div class="badge-ring ${rim.cls}">${itemIconHTML(job.items[1])}</div><div><b>${job.badgeName}</b><p class="muted">${rim.label}</p></div>`;
        card.append(badge);
        const grid = document.createElement("div");
        grid.className = "heatmap-grid";
        renderHeatmapInto(grid, job);
        card.append(grid);
      }
      if (job.playable && isJobUnlocked(job)) {
        const play = document.createElement("button");
        play.className = "btn btn-secondary";
        play.textContent = stars ? "再跑一次" : "去见习，解锁图鉴";
        play.onclick = () => chooseJob(job);
        card.append(play);
      } else {
        const prev = getPrevJob(job);
        const note = document.createElement("span");
        note.className = "locked-caption";
        note.innerHTML = icon("lock") + (prev ? `先通关「${prev.name}」解锁` : "筹备中");
        card.append(note);
      }
      list.append(card);
    });
    showScreen("screen-gallery");
  }

  function applyPrefs() {
    if (window.GameAudio) window.GameAudio.setMuted(!save.prefs.sfxOn);
    document.querySelectorAll("[data-pref]").forEach(input => {
      input.checked = save.prefs[input.dataset.pref];
    });
    document.documentElement.classList.toggle("still", save.prefs.reducedMotion);
    $("touch-controls").classList.toggle("left-hand", save.prefs.leftHand);
    if (engine) engine.setReducedMotion(save.prefs.reducedMotion);
    river?.sync();
  }

  function openPause() {
    if (engine.mode !== "running" && engine.mode !== "tutorial") return;
    const training = engine.mode === "tutorial";
    engine.pause();
    const cpNum = engine.checkpoint ? (engine.relay ? engine.checkpoint.bossIndex + 1 : engine.checkpoint.phase) : 2;
    $("btn-restart-cp").textContent = engine.relay
      ? `从第${formatChineseNum(cpNum)}只重新开始`
      : `从${formatChineseNum(cpNum)}阶段检查点重来`;
    $("btn-restart-cp").classList.toggle("hidden", !engine.checkpoint || training);
    $("pause-overlay").classList.remove("hidden");
    $("btn-resume").focus();
  }

  function closePauseAndResume() {
    $("pause-overlay").classList.add("hidden");
    engine.resumeWithCountdown();
    $("screen-game").focus();
  }

  async function init() {
    if (!storageOk) $("storage-warn").classList.remove("hidden");
    const initParams = new URLSearchParams(location.search);
    if (initParams.get("debug") === "1" && initParams.get("reset") === "1") {
      try { localStorage.removeItem(SAVE_KEY); } catch {}
      save = structuredClone(DEFAULT_SAVE);
      activeJob = null; activeTier = null;
    }

    try {
      const resp = await fetch("data/jobs.json");
      if (!resp.ok) throw new Error("jobs " + resp.status);
      data = await resp.json();
    } catch (err) {
      $("map-toast").classList.remove("hidden");
      $("map-toast").textContent = "地图数据加载失败，请检查网络后重试";
      $("btn-play").disabled = false;
      $("btn-play").querySelector("span").textContent = "重新加载";
      $("btn-play").onclick = () => location.reload();
      console.error(err);
      return;
    }

    // The town does not need a full game canvas or the combat sprites.
    let boot = null;
    let lastRequest = 0;
    const play = $("btn-start-run");
    const practice = $("btn-replay-tutorial");
    const content = play.innerHTML;
    const bootEngine = async () => {
      await import("./game.js");
      engine = new window.RunnerEngine($("game-canvas"), {
        onLayoutChange: (layout) => {
          document.body.classList.remove("layout-web", "layout-wide", "layout-tall");
          document.body.classList.add(`layout-${layout}`);
        },
        onHUD: updateHUD,
        getSlotCenter: (segIdx) => {
          const row = $("hud-collection");
          if (!row || row.classList.contains("hidden")) return null;
          const shape = row.children[segIdx]?.querySelector(".collect-shape");
          if (!shape) return null;
          const sRect = shape.getBoundingClientRect();
          const cRect = $("game-canvas").getBoundingClientRect();
          if (!sRect.width || !cRect.width) return null;
          return {
            x: sRect.left - cRect.left + sRect.width / 2,
            y: sRect.top - cRect.top + sRect.height / 2,
          };
        },
        onSlotArrive: (segIdx) => pulseCollectionSlot(segIdx, true),
        onWin: showVictory,
        onFail: showFail,
        onTutorialDone: () => openCommission(activeJob || data.jobs[0]),
        onFreeze: (msg) => {
          releaseAll();
          $("pause-overlay").classList.add("hidden");
          $("freeze-msg").textContent = msg;
          $("freeze-overlay").classList.remove("hidden");
        },
        onCountdown: (n) => {
          if (n > 0) {
            $("countdown-num").textContent = String(n);
            $("countdown-overlay").classList.remove("hidden");
          } else {
            $("countdown-overlay").classList.add("hidden");
            $("screen-game").focus();
          }
        },
      });
      engine.setCombatConfig(data.combat);
      engine.setReducedMotion(save.prefs.reducedMotion);
    };
    // Warm-up and manual selection share the same in-flight pack, but a new
    // selection never waits for unrelated items in another station's pack.
    const packs = new Map();
    function ensureAssets(job) {
      if (packs.has(job.id)) return packs.get(job.id);
      if (!boot) boot = bootEngine().catch(error => { boot = null; throw error; });
      const task = boot.then(() => engine.loadAssets(job)).catch(error => {
        packs.delete(job.id);
        throw error;
      });
      packs.set(job.id, task);
      return task;
    }
    prepareGame = () => {
      cancelLaunch();
      ensureAssets(activeJob).catch(() => {}); // Manual tap retries failed files.
    };
    const practiceText = practice.textContent;
    cancelLaunch = () => {
      lastRequest++;
      play.disabled = practice.disabled = false;
      play.innerHTML = content;
      practice.textContent = practiceText;
      for (const el of [play, practice]) el.removeAttribute("aria-busy");
    };
    async function launch(training) {
      const button = training ? practice : play;
      if (button.disabled || !activeJob) return;
      window.GameAudio?.unlock();
      const request = ++lastRequest;
      play.disabled = practice.disabled = true;
      const timer = setTimeout(() => {
        if (request !== lastRequest) return;
        button.setAttribute("aria-busy", "true");
        button.textContent = "准备出发…";
      }, 100);
      try {
        await ensureAssets(activeJob);
      } catch (error) {
        if (request === lastRequest) {
          cancelLaunch();
          button.textContent = "点击重试";
        }
        console.warn("关卡素材未就绪", error);
        return;
      } finally {
        clearTimeout(timer);
      }
      if (request !== lastRequest || !$("screen-commission").classList.contains("active")) return;
      if (document.hidden) { cancelLaunch(); return; }
      if (training) startStandaloneTutorial();
      else startSelectedRun();
    }

    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches && (!storageOk || !localStorage.getItem(SAVE_KEY))) {
      save.prefs.reducedMotion = true;
    }
    $("debug-panel").classList.toggle("hidden", new URLSearchParams(location.search).get("debug") !== "1");
    const settings = $("pause-settings");
    const keys = ["sfxOn", "leftHand", "reducedMotion"];
    settings.querySelectorAll("input").forEach((el, i) => el.dataset.pref = keys[i]);
    const copy = settings.cloneNode(true);
    copy.removeAttribute("id");
    copy.querySelectorAll("input").forEach(el => el.removeAttribute("id"));
    $("home-settings").append(copy);
    document.querySelectorAll("[data-pref]").forEach(input => {
      input.addEventListener("change", () => {
        save.prefs[input.dataset.pref] = input.checked;
        applyPrefs();
        persistSave();
      });
    });
    applyPrefs();
    renderMap();

    requestAnimationFrame(() => {
      const warm = () => {
        if (!document.hidden && $("screen-map").classList.contains("active")) {
          ensureAssets(getFrontierJob()).catch(() => {});
        }
      };
      if (!navigator.connection?.saveData) {
        if (window.requestIdleCallback) requestIdleCallback(warm, { timeout: 850 });
        else setTimeout(warm, 300);
      }
    });

    $("btn-settings").addEventListener("click", () => showMapDialog("游戏设置", true));
    $("map-dialog").addEventListener("close", () => river?.sync());
    $("map-dialog").addEventListener("click", e => {
      if (e.target !== $("map-dialog")) return;
      const rect = e.target.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) e.target.close();
    });
    $("btn-open-gallery").addEventListener("click", openGallery);
    $("btn-gallery-back").addEventListener("click", () => { renderMap(); showScreen("screen-map"); });
    $("btn-back-map-from-comm").addEventListener("click", () => { renderMap(); showScreen("screen-map"); });
    $("btn-replay-tutorial").addEventListener("click", () => launch(true));
    $("btn-start-run").addEventListener("click", () => launch(false));
    $("btn-skip-tutorial").addEventListener("click", (e) => { e.stopPropagation(); engine.skipTutorial(); });
    $("btn-skip-victory").addEventListener("click", (e) => { e.stopPropagation(); engine.skipVictoryWalk(); });
    $("btn-pause").addEventListener("click", (e) => { e.stopPropagation(); releaseAll(); openPause(); });
    $("btn-resume").addEventListener("click", closePauseAndResume);
    $("btn-freeze-resume").addEventListener("click", () => { $("freeze-overlay").classList.add("hidden"); engine.resumeWithCountdown(); });
    $("btn-restart-cp").addEventListener("click", () => { hideAllOverlays(); engine.resumeFromCheckpoint(); });
    $("btn-restart-full").addEventListener("click", () => { hideAllOverlays(); engine.startFormalRun(activeJob, activeTier); });
    $("btn-pause-to-map").addEventListener("click", () => { hideAllOverlays(); engine.stopToMenu(); renderMap(); showScreen("screen-map"); });

    $("btn-win-to-map").addEventListener("click", () => { renderMap(); showScreen("screen-map"); });
    $("btn-win-replay").addEventListener("click", startSelectedRun);
    $("btn-win-open-gallery").addEventListener("click", openGallery);
    $("btn-fail-continue-cp").addEventListener("click", () => { showScreen("screen-game"); engine.resize(true); engine.resumeFromCheckpoint(); });
    $("btn-fail-retry-full").addEventListener("click", () => { showScreen("screen-game"); engine.resize(true); engine.startFormalRun(activeJob, activeTier); });
    $("btn-fail-to-map").addEventListener("click", () => { renderMap(); showScreen("screen-map"); });
    document.querySelectorAll("#screen-fail .fail-btn").forEach((btn) => {
      const clearPress = () => btn.classList.remove("is-pressed");
      btn.addEventListener("pointerdown", (e) => {
        if (e.button === 0 && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
          btn.classList.add("is-pressed");
        }
      });
      ["pointerup", "pointercancel", "pointerleave", "blur"].forEach((ev) => btn.addEventListener(ev, clearPress));
    });
    $("btn-close-detail").addEventListener("click", closeDetailDrawer);
    $("detail-overlay").addEventListener("click", (e) => { if (e.target === $("detail-overlay")) closeDetailDrawer(); });

    function triggerOrbRipple(el) {
      el.classList.remove("rippling");
      void el.offsetWidth;
      el.classList.add("rippling");
    }

    // Pointer and keyboard sources can overlap. Only release the last finger/key.
    const stage = $("game-stage");
    const held = new Map();
    const actions = {
      jump: { el: $("btn-jump"), down: () => engine.pressJump(), up: () => engine.releaseJump() },
      slide: { el: $("btn-slide"), down: () => engine.pressSlide(), up: () => engine.releaseSlide() }
    };
    const playable = () => $("screen-game").classList.contains("active") &&
      ["running", "tutorial", "victory_walk"].includes(engine.mode);
    function hold(id, action, swipeY = null) {
      if (held.has(id) || !playable()) return;
      const another = Array.from(held.values()).some(input => input.action === action);
      held.set(id, { action, swipeY });
      if (another) return;
      actions[action].el.classList.add("pressed");
      triggerOrbRipple(actions[action].el);
      actions[action].down();
    }
    function release(id) {
      const input = held.get(id);
      if (!input) return;
      held.delete(id);
      if (Array.from(held.values()).some(other => other.action === input.action)) return;
      const action = actions[input.action];
      action.el.classList.remove("pressed");
      action.up();
    }
    function releaseAll() { for (const id of held.keys()) release(id); }
    window.addEventListener("blur", releaseAll);
    stage.addEventListener("pointerdown", e => {
      if (e.button !== 0 || !playable()) return;
      const orb = e.target.closest(".orb-btn");
      if (!orb && e.target.closest("button, details, .overlay, .drawer-overlay")) return;
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const leftSide = e.clientX - rect.left < rect.width / 2;
      const jump = orb ? orb === actions.jump.el : leftSide === save.prefs.leftHand;
      (orb || stage).setPointerCapture(e.pointerId);
      hold(e.pointerId, jump ? "jump" : "slide", orb ? null : e.clientY);
    });
    stage.addEventListener("pointermove", e => {
      const input = held.get(e.pointerId);
      if (input?.action === "jump" && input.swipeY !== null && e.clientY - input.swipeY > 34) {
        release(e.pointerId);
        hold(e.pointerId, "slide");
      }
    });
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
      window.addEventListener(name, e => release(e.pointerId));
    }
    for (const [name, action] of Object.entries(actions)) {
      action.el.addEventListener("click", e => {
        if (e.detail !== 0) return;
        hold("access", name);
        release("access");
      });
    }

    window.addEventListener("keydown", e => {
      if ($("map-dialog").open) return;
      if (e.code === "Escape") {
        if (e.repeat) return;
        if (!$("detail-overlay").classList.contains("hidden")) { closeDetailDrawer(); return; }
        if ($("screen-game").classList.contains("active")) {
          if (engine.mode === "paused") closePauseAndResume();
          else { releaseAll(); openPause(); }
        } else if (!$("screen-map").classList.contains("active")) {
          renderMap();
          showScreen("screen-map");
        }
        return;
      }
      if (!playable() || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === "Space" && e.target.closest("button, details")) return;
      const jump = ["Space", "ArrowUp", "KeyW"].includes(e.code);
      const slide = ["ShiftLeft", "ShiftRight", "ArrowDown", "KeyS", "KeyC"].includes(e.code);
      if (!jump && !slide) return;
      e.preventDefault();
      if (!e.repeat) hold(e.code, jump ? "jump" : "slide");
    });
    window.addEventListener("keyup", e => release(e.code));
    document.addEventListener("visibilitychange", () => { if (document.hidden) releaseAll(); });

    // Updated debug actions
    document.querySelectorAll("[data-debug]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const act = btn.getAttribute("data-debug");
        if (act === "curve") engine.debugSpawnCurvedAttack();
        else if (act === "phase2") engine.debugJumpPhase(2);
        else if (act === "phase3") engine.debugJumpPhase(3);
        else if (act === "swap") engine.debugTriggerSwap();
        else if (act === "magnet") engine.debugSpawnPowerup("magnet");
        else if (act === "boost") engine.debugSpawnPowerup("boost");
        else if (act === "heal") engine.debugSpawnPowerup("heal");
        else if (act === "hurt") engine.debugTriggerDamage();
        else if (act === "freeze") engine.triggerFreeze("模拟横竖屏切换：已冻结当前帧，点击继续倒数 3 秒恢复。");
        else if (act === "win") engine.debugInstantWin();
        else if (act === "reset-save") {
          try { localStorage.removeItem(SAVE_KEY); } catch {}
          save = structuredClone(DEFAULT_SAVE);
          activeJob = null; activeTier = null;
          hideAllOverlays(); engine.stopToMenu(); renderMap(); showScreen("screen-map");
        }
      });
    });

    function onResize() {
      const playing = $("screen-game").classList.contains("active");

      if (engine && playing) engine.resize(false);
      else {
        const { innerWidth: w, innerHeight: h } = window;
        const layout = w < 760 && h > w ? "tall" : h < 520 ? "wide" : "web";
        document.body.classList.remove("layout-web", "layout-wide", "layout-tall");
        document.body.classList.add("layout-" + layout);
        river?.sync();
      }
    }
    onResize();
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", () => setTimeout(onResize, 120));
    document.addEventListener("visibilitychange", () => {
      river?.sync();
      if (document.hidden && engine && (engine.mode === "running" || engine.mode === "tutorial")) openPause();
    });
  }

  const logo = document.querySelector(".wordmark img");
  const showLogo = () => logo.parentNode.classList.add("loaded");
  if (logo.complete && logo.naturalWidth) showLogo();
  else logo.addEventListener("load", showLogo, { once: true });
  const coast = $("coast-img");
  const water = () => {
    coast.classList.add("ready");
    import("./river.js").then(() => {
      river = new window.TownRiver($("river"));
      river.sync();
    }).catch(() => {});
  }; // Keep the still illustration when water is unavailable.
  if (coast.complete && coast.naturalWidth) water();
  else coast.addEventListener("load", water, { once: true });
  document.querySelector('script[src="js/audio.js"]').addEventListener("load", () => {
    window.GameAudio?.setMuted(!save.prefs.sfxOn);
  });
  init();
})();
