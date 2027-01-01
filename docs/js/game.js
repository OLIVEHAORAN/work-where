// 《工作去哪儿》海风镇 · 60 Hz 跑酷与场景反馈
(function () {
  "use strict";

  const FIXED_DT = 1 / 60;
  const JUMP_V = 472;
  const JUMP_V2 = 442;
  const GRAVITY = 1135;
  const JUMP_BUFFER = 0.14;
  const COYOTE_TIME = 0.08;
  const SLIDE_BUFFER = 0.12;
  const INVINCIBLE_DUR = 1.5;
  const STUMBLE_DUR = 0.56;
  const PLANE_FLIGHT = 0.24;
  const FLOAT_TEXT_DUR = 0.85;
  const SLIDE_MIN_DUR = 0.52;
  const SLIDE_MAX_DUR = 1.25;
  const ATTACK_LAUNCH_DELAY = 0.35;

  // Bright enamel, midtone, rim, dark stroke. Same sequence as the phase pill.
  const PHASE_PAINT = [
    ["#91ffe6","#1dd3ae","#038174","#084f58"],
    ["#ffe17d","#ff8d36","#de4828","#913827"],
    ["#f6beff","#bd71ff","#763ce0","#552485"]
  ];

  const ASSET_MANIFEST = {
    bay: "assets/ui/summer-bay.webp",
    quay: "assets/ui/waterfront.webp",
    heroRun1: "assets/hero/run1.webp",
    heroRun2: "assets/hero/run2.webp",
    heroRun3: "assets/hero/run3.webp",
    heroJumpRise: "assets/hero/jump_rise.webp",
    heroJump: "assets/hero/jump.webp",
    heroJumpFall: "assets/hero/jump_fall.webp",
    heroSlide1: "assets/hero/slide1.webp",
    heroSlide2: "assets/hero/slide2.webp",
    heroStumble: "assets/hero/stumble.webp",
    bossIdle: "assets/boss/idle.webp",
    bossCharge: "assets/boss/charge.webp",
    bossHit: "assets/boss/hit.webp",
    powerMagnet: "assets/props/power_magnet.webp",
    powerShield: "assets/props/power_shield.webp",
    powerBoost: "assets/props/power_boost.svg",
  };

  // The team shares a single job budget. HP weight changes each encounter's
  // length, not the total to clear. Heroes always face just one enemy at a time.
  const INK = { id: "ink", name: "墨团怪", trait: "普通", weight: 10, hit: 1, pace: 1, color: "#e95530", size: 1 };
  function drawLineup(count, total, candidates) {
    if (count === 1) return [{ ...INK, max: total, floor: 0 }];
    const pool = candidates.slice();
    const team = [];
    for (let i = 0; i < count; i++) {
      const pick = Math.floor(Math.random() * pool.length);
      team.push(pool.splice(pick, 1)[0]);
    }
    let weight = team.reduce((sum, type) => sum + type.weight, 0);
    let left = total;
    return team.map(type => {
      const max = 10 * Math.round(left * type.weight / weight / 10);
      left -= max;
      weight -= type.weight;
      return { ...type, max, floor: left };
    });
  }

  // Normalize by opaque area, so a narrow pencil tip and a wide book
  // fill by the same fraction. Sample once per item, never during rendering.
  function measureVessel(sprite) {
    const side = 64;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext("2d");
    const k = side / Math.max(sprite.width, sprite.height);
    const w = sprite.width * k, h = sprite.height * k;
    ctx.drawImage(sprite, (side-w)/2, (side-h)/2, w, h);
    const pixels = ctx.getImageData(0, 0, side, side).data;
    const levels = [0];
    for (let y = side - 1; y >= 0; y--) {
      let area = 0;
      for (let x = 0; x < side; x++) area += pixels[(y * side + x) * 4 + 3];
      levels.push(levels[levels.length - 1] + area);
    }
    const total = levels[side];
    return fraction => {
      if (!total || fraction <= 0 || fraction >= 1) return 100 * (1 - fraction);
      const amount = fraction * total;
      const y = levels.findIndex(sum => sum >= amount);
      const rows = y - (levels[y] - amount) / (levels[y] - levels[y - 1]);
      return (1 - rows / side) * 100;
    };
  }

  class RunnerEngine {
    constructor(canvas, callbacks) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.cb = callbacks || {};

      this.assets = {};
      this.scenery = createScenery();
      this.images = new Map();
      this.packs = new Map();

      this.rafId = null;
      this.lastTs = 0;
      this.acc = 0;

      this.viewportW = 1366;
      this.viewportH = 768;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.layout = "web";
      this.cameraScale = 1.0;
      this.groundScreenY = 0.76 * 768;
      this.playerScreenX = 0.22 * 1366;
      this.bossScreenX = 0.80 * 1366;

      this.reducedMotion = false;
      this.job = null;
      this.tier = null;
      this.combat = { normalDamage: 10, magnetRadius: 300, phase2Ratio: 0.65 };

      this.mode = "idle";
      this.prevActiveMode = "running";
      this.tutorialStandalone = false;
      this.countdownLeft = 0;

      // Offscreen white flash helper canvas for crisp Boss hit-flash
      this.flashCanvas = document.createElement("canvas");
      this.flashCanvas.width = 260;
      this.flashCanvas.height = 240;
      this.flashCtx = this.flashCanvas.getContext("2d");

      this.resetEntities();
    }

    async loadAssets(job) {
      if (this.packs.has(job.id)) return;
      const art = job.art;
      const sources = { ...ASSET_MANIFEST, school: art.building, atkBlocks: art.low,
        atkMegaphone: art.high, obsBox: art.box, healCard: art.heal };
      if (job.relay) {
        for (const foe of this.combat.relayBosses) sources[foe.id] = foe.sprite;
      }
      for (const item of job.items) sources[item.code] = item.sprite;
      const pack = {};
      await Promise.all(Object.entries(sources).map(async ([key, src]) => {
        if (!this.images.has(src)) {
          const img = new Image();
          img.src = src;
          this.images.set(src, img.decode().then(() => {
            // Rasterize SVG once. Scrolling and afterimages reuse the same pixels.
            if (!src.endsWith(".svg")) return img;
            const bitmap = document.createElement("canvas");
            bitmap.width = img.naturalWidth; bitmap.height = img.naturalHeight;
            bitmap.getContext("2d").drawImage(img, 0, 0);
            return bitmap;
          }).catch(error => { this.images.delete(src); throw error; }));
        }
        pack[key] = await this.images.get(src);
      }));
      pack.levels = {};
      for (const item of job.items) pack.levels[item.code] = measureVessel(pack[item.code]);
      this.packs.set(job.id, pack);
    }

    setCombatConfig(cfg) {
      if (cfg) this.combat = { ...this.combat, ...cfg };
    }

    // Active difficulty helpers
    getBaseSpeed() { return (this.tier && this.tier.speed) || 195; }
    getHealAmount() { return (this.tier && this.tier.healAmount) || 1; }
    getHealLabel() { return (this.tier && this.tier.healLabel) || "+1"; }
    getPhase3Ratio() { return (this.tier && this.tier.phase3Ratio) || 0.10; }
    getPhase3Damage() { return (this.tier && this.tier.phase3Damage) || 4; }
    getMagnetDuration() { return (this.tier && this.tier.magnetDuration) || 7.0; }
    getBoostDuration() { return (this.tier && this.tier.boostDuration) || 4.5; }

    resetEntities() {
      this.time = 0;
      this.distance = 0;
      this.speedMult = 1.0;
      this.hearts = 3.0;
      this.maxHearts = 3.0;
      this.invincible = 0;

      this.stumbleTimer = 0;
      this.stumbleTilt = 0;
      this.visualTilt = 0;
      this.squashX = 1;
      this.squashY = 1;
      this.throwAnim = 0;
      this.hurtAnim = 0;
      this.cheerAnim = 0;
      this.dashWindTimer = 0;
      this.shake = 0;

      this.magnetTimer = 0;
      this.boostTimer = 0;
      this.padBoostTimer = 0;
      this.portalRingTimer = 0;
      this.bossHitRingTimer = 0;
      this.phaseFlare = 0;
      this.boostTrail = [];
      this.boostTrailTick = 0;
      this.hasBubbleShield = false;

      this.playerY = 0;
      this.playerVy = 0;
      this.onGround = true;
      this.coyoteTimer = 0;
      this.jumpBuffer = 0;
      this.jumpHeld = false;
      this.jumpsUsed = 0;
      this.jumpHoldTime = 0;
      this.airFlipAngle = 0;
      this.airFlipTimer = 0;
      this.slideTimer = 0;
      this.slideBuffer = 0;
      this.slideHeld = false;
      this.slideDuration = 0;
      this.slidePending = false;
      this.slideDustTimer = 0;
      this.skidMarks = [];
      this.lastRunStep = -1;

      // Victory walk finale (Boss disperses -> 6 skills land -> hero walks & collects -> F05)
      this.victoryWalkTimer = 0;
      this.victoryDrops = [];
      this.victoryCollected = 0;
      this.victoryStoryText = "";
      this.victoryFinishedSent = false;
      this.victoryPlayerOffsetX = 0;

      this.bossState = "float";
      this.bossStateTimer = 0;
      this.bossHitFlash = 0;
      this.bossKnockX = 0;
      this.bossPhase = 1;
      this.bossHpMax = 360;
      this.bossHp = 360;
      this.bossHpTrail = 360;
      this.boss = { ...INK, max: this.bossHpMax, floor: 0 };
      this.bossIndex = 0; this.lineup = [this.boss]; this.relay = false; this.entryTime = 0;
      this.bossSegments = [];
      this.collection = [];
      this.collectionRevision = 0;
      this.killShotLocked = false;
      this.killShotDelay = 0;
      this.bossHideTimer = 0;
      this.swapBannerTimer = 0;
      this.swapBannerText = "";
      this.pendingDoubleAttack = null; // { timer, type }

      this.formation = "normal";
      this.swapT = 0;
      this.nextSwapTimer = 20;

      this.nextWaveTimer = 1.5;
      this.patterns = [];
      this.nextAttackTimer = 7.2;
      this.nextHealTimer = 12;
      this.nextMagnetTimer = 13.0;
      this.nextBoostTimer = 9.0;
      this.nextPadTimer = 8.0;
      this.nextShieldTimer = 22.0;

      this.tutHint = "";
      this.tutBanner = "";
      this.tutCue = null;
      this.tutScheduled = [];

      this.items = [];
      this.obstacles = [];
      this.attacks = [];
      this.heals = [];
      this.powerups = [];
      this.speedPads = [];
      this.planes = [];
      this.flyingPickups = [];
      this.floatTexts = [];
      this.particles = [];
      this.shockwaves = [];
      this.soundRings = [];
      this.magnetArcs = [];

      this.nextEntityId = 1;
      this.collectedIds = new Set();
      this.activeWarning = null;

      this.birds = [];
      this.petals = [];
      this.initAmbient();

      this.checkpoint = null;
      this.savedPhase2Checkpoint = false;
      this.stats = {
        validHits: 0,
        damageTaken: 0,
        healsUsed: 0,
        healTotalAmount: 0,
        magnetsUsed: 0,
        shieldsBlocked: 0,
        checkpointsUsed: 0,
        bossSwaps: 0,
        perfectDodges: 0,
      };
      this.failReason = null;
    }

    initAmbient() {
      this.birds = [];
      for (let i = 0; i < 4; i++) {
        this.birds.push({
          x: Math.random() * 1200,
          y: 52 + Math.random() * 115,
          speed: 32 + Math.random() * 28,
          flapOffset: Math.random() * Math.PI * 2,
          scale: 0.78 + Math.random() * 0.45,
        });
      }
      this.companionY = 0;
      this.companionV = 0;
      this.splashAge = 10;
      this.fishAge = 10;
      this.pickupChain = 0;
      this.lastPickup = -10;
      this.petals = [];
      for (let i = 0; i < 16; i++) {
        this.petals.push({
          x: Math.random() * 1300,
          y: Math.random() * 520,
          vx: -28 - Math.random() * 24,
          vy: 14 + Math.random() * 18,
          size: 3 + Math.random() * 3,
          sway: Math.random() * Math.PI * 2,
        });
      }
    }

    setReducedMotion(flag) { this.reducedMotion = !!flag; }

    detectLayout(w, h) {
      if (w < 760 && h > w) return "tall";
      if (h < 520) return "wide";
      return "web";
    }

    updateFormationCoords() {
      const w = this.viewportW;
      const h = this.viewportH;
      const t = this.swapT;
      if (this.layout === "tall") {
        this.cameraScale = 0.72;
        this.groundScreenY = Math.round(h * 0.64);
        this.playerScreenX = w * (0.16 + (0.46 - 0.16) * t);
        this.bossScreenX = w * (0.86 + (0.14 - 0.86) * t);
      } else {
        this.cameraScale = 1.0;
        this.groundScreenY = Math.round(h * 0.76);
        this.playerScreenX = w * (0.22 + (0.58 - 0.22) * t);
        this.bossScreenX = w * (0.80 + (0.14 - 0.80) * t);
      }
    }

    resize(initial = false) {
      const rect = this.canvas.parentElement
        ? this.canvas.parentElement.getBoundingClientRect()
        : { width: window.innerWidth, height: window.innerHeight };
      const w = Math.max(320, Math.round(rect.width || window.innerWidth));
      const h = Math.max(320, Math.round(rect.height || window.innerHeight));
      const nextLayout = this.detectLayout(w, h);
      const crossedOrientation =
        !initial &&
        ((this.layout === "tall") !== (nextLayout === "tall")) &&
        (this.mode === "running" || this.mode === "tutorial");

      this.viewportW = w;
      this.viewportH = h;
      this.layout = nextLayout;
      // Preserve 2x on phones. Limit the backing store on large high-DPI screens.
      this.dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(3000000 / (w*h)));
      const width = Math.round(w * this.dpr), height = Math.round(h * this.dpr);
      if (this.canvas.width !== width) this.canvas.width = width;
      if (this.canvas.height !== height) this.canvas.height = height;
      this.canvas.style.width = w + "px";
      this.canvas.style.height = h + "px";
      this.updateFormationCoords();

      if (crossedOrientation) {
        this.triggerFreeze("已切换屏幕方向，画面已为你冻结。点击继续后倒数 3 秒从原帧恢复。");
      }
      if (this.cb.onLayoutChange) this.cb.onLayoutChange(this.layout);
      if (this.mode !== "idle" && this.mode !== "won" && this.mode !== "failed") this.render();
    }

    getVisibleAheadSeconds() {
      const aheadPx = this.viewportW - this.playerScreenX;
      return (aheadPx / this.cameraScale) / this.getBaseSpeed();
    }

    initBossSegments(training = false) {
      this.assets = this.packs.get(this.job.id);
      this.relay = !training && this.job.relay && this.tier.stars > 1;
      this.nextHealTimer = this.rand(this.tier.healMin, this.tier.healMax);
      const mult = this.tier.multiplier * (this.relay ? this.combat.relayScale : 1);
      this.bossSegments = this.job.items.map((it) => {
        const maxHp = it.weight * mult * 10;
        return {
          id: it.id,
          code: it.code,
          sprite: it.sprite,
          label: it.label,
          shortName: it.shortName || it.label,
          stageIndex: it.stageIndex,
          kind: it.kind,
          weight: it.weight,
          color: it.color,
          accent: it.accent,
          maxHp,
          hpLeft: maxHp,
          flash: 0,
        };
      });
      // Collection records what was picked up, independently of projectile
      // arrival, shield damage and redirection to another Boss segment.
      this.collection = this.bossSegments.map(seg => ({
        label: seg.label, sprite: seg.sprite, capacity: seg.maxHp, value: 0, level: this.assets?.levels[seg.code]
      }));
      this.collectionRevision = 0;
      this.bossHpMax = this.bossSegments.reduce((s, seg) => s + seg.maxHp, 0);
      this.bossHp = this.bossHpMax;
      this.bossHpTrail = this.bossHpMax;
      this.bossPhase = 1;
      this.lineup = drawLineup(this.relay ? this.tier.stars : 1, this.bossHpMax, this.combat.relayBosses);
      this.bossIndex = 0;
      this.boss = this.lineup[0];
      this.entryTime = 0;
    }

    buildTutorialSchedule() {
      this.tutScheduled = [
        { at: 2.2, kind: "tut_cue", cue: "jump_arc", duration: 2.2 },
        { at: 3.1, kind: "spawn_obstacle", variant: "box" },
        { at: 7.2, kind: "spawn_item", segIdx: 3, lane: "air" },
        { at: 12.2, kind: "warn", attackType: "low" },
        { at: 12.0, kind: "spawn_attack", attackType: "low" },
        { at: 17.6, kind: "tut_cue", cue: "safe_feet", duration: 2.5 },
        { at: 18.2, kind: "warn", attackType: "high" },
        { at: 18.0, kind: "spawn_attack", attackType: "high" },
        { at: 23.6, kind: "spawn_heal" },
        { at: 25.8, kind: "spawn_powerup", ptype: "magnet" },
      ].sort((a, b) => a.at - b.at);
    }

    startLoop() {
      if (this.rafId !== null) return;
      this.lastTs = performance.now();
      const tick = (ts) => {
        const dt = Math.min(0.05, Math.max(0, (ts - this.lastTs) / 1000));
        this.lastTs = ts;
        this.acc += dt;
        // A fast display can request several repaints per simulation step.
        // Do not repaint the same world state at 120/144/165 Hz.
        if (this.acc < FIXED_DT - .00035 && dt < .9 * FIXED_DT &&
            this.mode !== "paused" && this.mode !== "frozen") {
          this.rafId = requestAnimationFrame(tick);
          return;
        }
        while (this.acc >= FIXED_DT - .00035) {
          this.step(FIXED_DT);
          this.acc -= FIXED_DT;
        }
        // Menus, results and paused overlays keep the last frame at no idle cost.
        if (this.mode === "won" || this.mode === "failed" || this.mode === "idle") {
          this.rafId = null;
          return;
        }
        this.render();
        this.rafId = (this.mode === "paused" || this.mode === "frozen") ? null : requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    stopLoop() {
      if (this.rafId !== null) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    }

    startTutorial(job, tier, standalone = false) {
      this.job = job; this.tier = tier; this.tutorialStandalone = standalone;
      this.tutBanner = "";
      this.resetEntities(); this.initBossSegments(true);
      this.mode = "tutorial"; this.prevActiveMode = "tutorial";
      this.tutHint = "1/5  跳过障碍，空中再按一次可以二段跳";
      this.buildTutorialSchedule(); this.startLoop(); this.emitHUD();
    }

    startFormalRun(job, tier) {
      this.job = job; this.tier = tier; this.tutorialStandalone = false;
      this.resetEntities(); this.initBossSegments();
      this.nextSwapTimer = this.rand(tier.swapMin || 18, tier.swapMax || 22);
      this.mode = "running"; this.prevActiveMode = "running";
      if (this.relay) this.announceBoss();
      this.startLoop(); this.emitHUD();
    }

    announceBoss() {
      this.swapBannerText = this.boss.name + " · " + this.boss.tip;
      this.swapBannerTimer = 2.5;
      this.entryTime = .46;
    }

    skipTutorial() {
      if (this.mode !== "tutorial" && this.prevActiveMode !== "tutorial") return;
      if (this.tutorialStandalone) {
        this.mode = "idle";
        if (this.cb.onTutorialDone) this.cb.onTutorialDone(true);
      } else {
        this.startFormalRun(this.job, this.tier);
      }
    }

    savePhaseCheckpoint() {
      if (!this.tier.checkpoints || this.tier.checkpoints.length === 0) return;
      this.savedPhase2Checkpoint = true;
      this.checkpoint = {
        phase: this.bossPhase, bossIndex: this.bossIndex, patterns: this.patterns.slice(),
        magnet: this.magnetTimer, shield: this.hasBubbleShield,
        nextMagnet: this.nextMagnetTimer, nextShield: this.nextShieldTimer,
        bossHpLeft: this.bossSegments.map((s) => s.hpLeft),
        collected: this.collection.map(item => item.value),
        statsSnapshot: { ...this.stats },
      };
      this.addFloatText(this.playerScreenX, this.groundScreenY - 102, this.relay ? "首领检查点 ★" : "二阶段检查点 ★", "#FFD454");
    }

    resumeFromCheckpoint() {
      if (!this.checkpoint) { this.startFormalRun(this.job, this.tier); return; }
      const cp = this.checkpoint;
      const usedCount = this.stats.checkpointsUsed + 1;
      this.hearts = this.maxHearts;
      this.invincible = 1.0;
      this.stumbleTimer = 0;
      this.speedMult = 1.0;
      this.playerY = 0; this.playerVy = 0; this.onGround = true;
      this.items = []; this.obstacles = []; this.attacks = []; this.heals = []; this.powerups = []; this.speedPads = []; this.planes = []; this.flyingPickups = [];
      this.pickupChain = 0; this.lastPickup = -10; this.fishAge = this.splashAge = 10;
      this.activeWarning = null; this.pendingDoubleAttack = null;
      this.killShotLocked = false; this.failReason = null;
      this.formation = "swapped"; this.swapT = 1;
      this.updateFormationCoords();
      this.bossSegments.forEach((seg, idx) => { seg.hpLeft = cp.bossHpLeft[idx]; seg.flash = 0; });
      this.collection.forEach((item, i) => { item.value = cp.collected[i]; });
      this.collectionRevision++;
      this.recalcBossHp(); this.bossHpTrail = this.bossHp;
      this.patterns = cp.patterns.slice();
      this.bossIndex = cp.bossIndex;
      this.boss = this.lineup[this.bossIndex];
      this.bossPhase = cp.phase;
      this.phaseFlare = 0;
      this.bossState = "float"; this.bossHitFlash = this.bossHideTimer = this.bossStateTimer = 0;
      this.bossKnockX = this.swapBannerTimer = this.entryTime = 0;
      this.magnetTimer = cp.magnet; this.hasBubbleShield = cp.shield;
      this.boostTimer = 0; this.padBoostTimer = 0; this.portalRingTimer = 0; this.bossHitRingTimer = 0; this.boostTrail = [];
      this.nextMagnetTimer = cp.nextMagnet; this.nextShieldTimer = cp.nextShield;
      this.nextBoostTimer = 8.0; this.nextPadTimer = 7.0;
      this.slideTimer = this.shake = this.hurtAnim = this.slideBuffer = this.jumpBuffer = 0;
      this.slidePending = this.slideHeld = this.jumpHeld = false;
      this.soundRings = []; this.magnetArcs = [];
      this.particles = []; this.floatTexts = []; this.shockwaves = [];
      this.nextAttackTimer = 4; this.nextWaveTimer = .8;
      this.nextHealTimer = this.rand(this.tier.healMin, this.tier.healMax);
      this.nextSwapTimer = this.rand(this.tier.swapMin, this.tier.swapMax);
      if (this.relay) this.announceBoss();
      this.stats = { ...cp.statsSnapshot, checkpointsUsed: usedCount };
      this.mode = "running"; this.prevActiveMode = "running";
      this.startLoop(); this.emitHUD();
    }

    pause() {
      if (this.mode !== "running" && this.mode !== "tutorial") return;
      this.prevActiveMode = this.mode; this.mode = "paused"; this.jumpHeld = false; this.emitHUD();
    }

    triggerFreeze(msg) {
      if (this.mode !== "running" && this.mode !== "tutorial") return;
      this.prevActiveMode = this.mode; this.mode = "frozen"; this.jumpHeld = false;
      if (this.cb.onFreeze) this.cb.onFreeze(msg || "已切换屏幕方向，画面已冻结。");
    }

    resumeWithCountdown() {
      if (this.mode !== "paused" && this.mode !== "frozen") return;
      this.mode = "countdown"; this.countdownLeft = 3.0; this.jumpHeld = false;
      this.startLoop();
      if (this.cb.onCountdown) this.cb.onCountdown(3);
    }

    stopToMenu() { this.mode = "idle"; this.jumpHeld = false; this.stopLoop(); }

    pressJump() {
      if (window.GameAudio) window.GameAudio.unlock();
      if (this.mode !== "running" && this.mode !== "tutorial" && this.mode !== "victory_walk") return;
      if (this.jumpHeld) return;
      this.jumpHeld = true;
      this.jumpHoldTime = 0;
      // Zero-lag cancel: jump cancels slide AND stumble immediately!
      if (this.slideTimer > 0 || this.slidePending || this.slideBuffer > 0) {
        this.slideTimer = 0;
        this.slidePending = false;
        this.slideBuffer = 0;
      }
      if (this.stumbleTimer > 0) {
        this.stumbleTimer = 0;
        this.stumbleTilt = 0;
        this.speedMult = Math.max(this.speedMult, 0.96);
      }
      if (this.onGround || (this.coyoteTimer > 0 && this.jumpsUsed === 0)) {
        this.doJump(1);
      } else if (!this.onGround && this.jumpsUsed < 2) {
        this.doJump(2);
      } else {
        this.jumpBuffer = JUMP_BUFFER;
      }
    }

    releaseJump() {
      this.jumpHeld = false;
      this.jumpHoldTime = 0;
    }

    pressSlide() {
      if (window.GameAudio) window.GameAudio.unlock();
      if (this.mode !== "running" && this.mode !== "tutorial" && this.mode !== "victory_walk") return;
      this.slideHeld = true;
      this.jumpBuffer = 0;
      // Cancel stumble immediately on slide!
      if (this.stumbleTimer > 0) {
        this.stumbleTimer = 0;
        this.stumbleTilt = 0;
        this.speedMult = Math.max(this.speedMult, 0.96);
      }
      if (!this.onGround) {
        // Snappy fast-fall cancel straight into ground slide!
        this.playerVy = Math.min(this.playerVy, -620);
        this.slidePending = true;
        this.slideBuffer = SLIDE_BUFFER;
      } else if (this.slideTimer <= 0) {
        this.startSlide();
      } else {
        this.slideBuffer = SLIDE_BUFFER;
      }
    }

    releaseSlide() {
      this.slideHeld = false;
      this.slidePending = false;
      if (this.slideDuration >= SLIDE_MIN_DUR) {
        this.slideTimer = 0;
      }
    }

    startSlide() {
      this.slideTimer = SLIDE_MAX_DUR;
      this.slideDuration = 0;
      this.slidePending = false;
      this.slideBuffer = 0;
      this.stumbleTimer = 0;
      this.stumbleTilt = 0;
      this.speedMult = Math.max(this.speedMult, 1.02);
      this.squashX = 1.15;
      this.squashY = 0.85;
      this.spawnParticles(this.playerScreenX - 10, this.groundScreenY - 4, "#FFF4D6", 7, "dust");
      if (window.GameAudio && window.GameAudio.slide) window.GameAudio.slide();
    }

    doJump(jumpNum = 1) {
      this.jumpsUsed = jumpNum;
      this.playerVy = jumpNum === 2 ? JUMP_V2 : JUMP_V;
      this.onGround = false;
      this.coyoteTimer = 0;
      this.jumpBuffer = 0;
      this.slideBuffer = 0;
      this.stumbleTimer = 0;
      this.stumbleTilt = 0;
      this.slideTimer = 0;
      this.speedMult = Math.max(this.speedMult, 0.96);
      this.squashX = jumpNum === 2 ? 0.78 : 0.84;
      this.squashY = jumpNum === 2 ? 1.24 : 1.18;
      if (jumpNum === 2) {
        this.airFlipTimer = 0.32;
        const px = this.playerScreenX;
        const py = this.groundScreenY - this.playerY * this.cameraScale;
        this.shockwaves.push({ x: px, y: py, r: 8 * this.cameraScale, life: 0.24, maxLife: 0.24, color: "#5BBFDC", speed: 120 });
        this.spawnParticles(px, py, "#FFD454", 8, "star");
        this.addFloatText(px, py - 74 * this.cameraScale, "二段跳!", "#5BBFDC", 14, "hero", true);
        if (window.GameAudio && window.GameAudio.doubleJump) window.GameAudio.doubleJump();
      } else {
        this.spawnParticles(this.playerScreenX, this.groundScreenY - 4, "#FFF4D6", 7, "dust");
        if (window.GameAudio) window.GameAudio.jump();
      }
    }

    skipVictoryWalk() {
      if (this.mode !== "victory_walk") return;
      this.finalizeVictory();
    }

    debugSpawnCurvedAttack() {
      if (this.mode !== "running" && this.mode !== "tutorial") return;
      const styles = ["dive_curve", "wave", "bounce", "hop_curve", "boomerang"];
      const pick = styles[Math.floor(Math.random() * styles.length)];
      this.activeWarning = null;
      this.spawnBossAttack(pick, true);
    }

    // Debug helpers
    debugJumpPhase(targetPhase) {
      if (this.mode !== "running") return;
      const ratio = targetPhase === 2 ? 0.62 : Math.max(0.06, this.getPhase3Ratio() - 0.01);
      const target = Math.min(this.lineup.length, targetPhase) - 1;
      const targetTotal = this.relay ? this.lineup[target].max + this.lineup[target].floor
        : Math.max(12, Math.round(this.bossHpMax * ratio));
      if (targetTotal >= this.bossHp) return;
      let rem = targetTotal;
      for (let i = this.bossSegments.length - 1; i >= 0; i--) {
        const take = Math.min(this.bossSegments[i].maxHp, rem);
        this.bossSegments[i].hpLeft = take;
        rem -= take;
      }
      this.recalcBossHp();
      this.bossHpTrail = this.bossHp;
      this.checkBossPhaseTransition();
      this.emitHUD();
    }
    debugSpawnPowerup(type) {
      if (this.mode !== "running" && this.mode !== "tutorial") return;
      if (type === "heal") this.heals.push({ uid: this.nextEntityId++, x: 260, y: 42, collected: false });
      else this.powerups.push({ uid: this.nextEntityId++, type, x: 260, y: 52, collected: false });
    }
    debugTriggerSwap() { if (this.mode === "running") this.triggerSwap(); }
    debugTriggerDamage() { if (this.mode === "running") { this.invincible = 0; this.hasBubbleShield = false; this.applyPlayerDamage("low_attack"); } }
    debugInstantWin() {
      if (this.mode === "tutorial") { this.skipTutorial(); return; }
      if (this.mode !== "running") return;
      this.bossSegments.forEach((s) => { s.hpLeft = 0; });
      this.recalcBossHp();
      this.triggerWin();
    }

    recalcBossHp() { this.bossHp = this.bossSegments.reduce((s, seg) => s + seg.hpLeft, 0); }

    getTargetPhase() {
      const r = this.bossHpMax > 0 ? this.bossHp / this.bossHpMax : 0;
      if (r <= this.getPhase3Ratio()) return 3;
      if (r <= this.combat.phase2Ratio) return 2;
      return 1;
    }

    checkBossPhaseTransition() {
      if (this.relay) {
        // The current Boss owns only [floor, floor + max] of remaining HP.
        // Several hits in one tick carry over. No dead opponent can fire again.
        while (this.bossHp <= this.boss.floor && this.bossIndex + 1 < this.lineup.length) {
          this.spawnParticles(this.bossScreenX, this.groundScreenY - 90 * this.cameraScale, this.boss.color, 23, "confetti");
          this.boss = this.lineup[++this.bossIndex];
          this.bossPhase = this.bossIndex + 1;
          this.phaseFlare = .95;
          this.bossState = "float";
          this.bossHpTrail = this.bossHp;
          this.bossHitFlash = this.bossKnockX = this.bossStateTimer = 0;
          this.attacks = []; this.soundRings = [];
          this.activeWarning = this.pendingDoubleAttack = null;
          this.nextAttackTimer = 3.2;
          this.announceBoss();
          this.triggerSwap(this.bossIndex % 2 === 1);
          if (this.bossIndex === 1 && !this.savedPhase2Checkpoint) this.savePhaseCheckpoint();
          if (window.GameAudio) window.GameAudio.phaseShift();
        }
        return;
      }
      const next = this.getTargetPhase();
      if (next > this.bossPhase) {
        this.bossPhase = next;
        this.phaseFlare = .95;
        if (window.GameAudio) window.GameAudio.phaseShift();
        if (!this.reducedMotion) this.shake = 0.45;
        if (next === 2) {
          this.swapBannerText = "二阶段 · 留意身后的攻击";
          this.swapBannerTimer = 2.8;
          if (!this.savedPhase2Checkpoint) this.savePhaseCheckpoint();
          this.triggerSwap(true);
        } else if (next === 3) {
          this.swapBannerText = `三阶段 · 墨盾开启，每击扣 ${this.getPhase3Damage()} 点`;
          this.swapBannerTimer = 3.2;
          this.spawnParticles(this.bossScreenX, this.groundScreenY - 90 * this.cameraScale, "#C77DFF", 22, "star");
          this.triggerSwap(false);
        }
      }
    }

    triggerSwap(forceSwapped = null) {
      const target = forceSwapped === true ? "swapped" : forceSwapped === false ? "normal" : (this.formation === "normal" ? "swapped" : "normal");
      if (target === this.formation) return;
      this.formation = target;
      this.bossHideTimer = 0.52;
      this.bossState = "hide";
      this.dashWindTimer = 1.05;
      this.stats.bossSwaps++;
      this.nextSwapTimer = this.rand(this.tier.swapMin || 16, this.tier.swapMax || 22);
      if (window.GameAudio) window.GameAudio.swap();
      this.spawnParticles(this.bossScreenX, this.groundScreenY - 90 * this.cameraScale, "#15364A", 14, "ink");
      if (!this.swapBannerTimer || this.swapBannerTimer < 1.2) {
        this.swapBannerText = target === "swapped" ? "Boss 躲到身后！反向纸飞机反击！" : "Boss 跳回前方！正面迎击！";
        this.swapBannerTimer = 2.1;
      }
    }

    rand(min, max) { return min + Math.random() * (max - min); }
    addFloatText(sx, sy, text, color = "#FFF4D6", size = 15, zone = "other", cosmetic = false) {
      if (zone === "hero") {
        // Keep the threat zone in front of Xiaoman clean: suppress decorative text while a warning is active.
        if (cosmetic && this.activeWarning) return;
        this.floatTexts = this.floatTexts.filter((ft) => ft.zone !== "hero");
        sx = Math.max(46, Math.min(sx, this.playerScreenX - 8 * this.cameraScale));
      }
      let y = sy;
      for (const ft of this.floatTexts) {
        if (Math.abs(ft.sx - sx) < 62 && Math.abs(ft.sy - y) < 24) {
          y = ft.sy - 26;
        }
      }
      this.floatTexts.push({ sx, sy: y, text, color, size, zone, life: FLOAT_TEXT_DUR, maxLife: FLOAT_TEXT_DUR, pop: 0 });
    }

    addBossDamageFloat(sx, sy, dealt, isPhase3, isTut = false) {
      for (const ft of this.floatTexts) {
        if (ft.kind === "boss_dmg" && ft.isTut === !!isTut && (this.time - ft.createdAt) <= 0.30) {
          ft.amount += dealt;
          ft.text = isTut ? `-${ft.amount} 命中！` : (isPhase3 ? `-${ft.amount} 墨盾` : `-${ft.amount}`);
          ft.life = FLOAT_TEXT_DUR;
          ft.createdAt = this.time;
          ft.size = Math.min(24, (isPhase3 ? 18 : 21) + (ft.amount >= 20 ? 2 : 0));
          ft.pop = 0.16;
          ft.sy = Math.min(ft.sy, sy);
          return;
        }
      }
      const text = isTut ? `-${dealt} 命中！` : (isPhase3 ? `-${dealt} 墨盾` : `-${dealt}`);
      const color = isPhase3 ? "#E0AAFF" : "#FFD454";
      const size = isTut ? 17 : (isPhase3 ? 18 : 21);
      this.floatTexts.push({
        sx, sy, text, color, size, zone: "boss", kind: "boss_dmg",
        amount: dealt, createdAt: this.time, isTut: !!isTut,
        life: FLOAT_TEXT_DUR, maxLife: FLOAT_TEXT_DUR, pop: 0.14,
      });
    }

    spawnParticles(screenX, screenY, color, count = 10, kind = "spark") {
      // Keep a bounded number of short-lived cosmetic particles during burst hits.
      count = Math.min(count, this.reducedMotion ? 6 : 40, (this.reducedMotion ? 22 : 84) - this.particles.length);
      for (let i = 0; i < count; i++) {
        const ang = (Math.PI * 2 * i) / count + Math.random() * 0.55;
        const spd = kind === "dust" ? 30 + Math.random() * 48 : 58 + Math.random() * (kind === "confetti" ? 210 : 155);
        this.particles.push({
          x: screenX, y: screenY,
          vx: Math.cos(ang) * spd - (kind === "dust" ? 45 : 0),
          vy: Math.sin(ang) * spd - (kind === "confetti" ? 130 : kind === "dust" ? 25 : 40),
          life: kind === "confetti" ? 1.4 + Math.random() * 0.5 : kind === "dust" ? 0.35 + Math.random() * 0.15 : 0.45 + Math.random() * 0.25,
          maxLife: kind === "confetti" ? 1.7 : 0.55,
          size: kind === "confetti" ? 8 : kind === "star" ? 10 : kind === "dust" ? 6 + Math.random() * 4 : 5 + Math.random() * 3,
          color: kind === "confetti" ? ["#FFD454", "#E95530", "#5BBFDC", "#2A9D8F", "#FFF4D6"][i % 5] : color,
          rot: Math.random() * Math.PI,
          kind,
        });
      }
    }

    pickNextSegmentIndex() {
      const alive = [];
      this.bossSegments.forEach((seg, idx) => { if (seg.hpLeft > 0) alive.push({ idx, hp: seg.hpLeft }); });
      if (alive.length === 0) return 0;
      alive.sort((a, b) => b.hp - a.hp);
      const top = alive.slice(0, Math.min(3, alive.length));
      return top[Math.floor(Math.random() * top.length)].idx;
    }

    hasNearbyPickup(x, minGap = 92) {
      for (const obj of [...this.items, ...this.heals, ...this.powerups]) {
        if (!obj.collected && Math.abs(obj.x - x) < minGap) return true;
      }
      return false;
    }

    spawnRandomWave() {
      const spawnBaseX = this.viewportW / this.cameraScale + 120;
      const boosting = this.boostTimer > 0;
      const spacing = boosting ? 1.42 : 1.0;
      const minGap = boosting ? 115 : 86;
      // Shuffle in groups so a lucky streak cannot turn half a course into
      // dense clusters of free pickups, or leave only high obstacles.
      if (!this.patterns.length) this.patterns = [0, 1, 2, 3, 4];
      const pattern = this.patterns.splice(Math.floor(Math.random() * this.patterns.length), 1)[0];
      let spawnedCount = 0;
      const makeItem = (offsetX, laneY) => {
        if (boosting && spawnedCount >= 2) return;
        let x = spawnBaseX + offsetX * spacing;
        if (this.hasNearbyPickup(x, minGap)) {
          x += 105;
          if (this.hasNearbyPickup(x, minGap)) return;
        }
        const segIdx = this.pickNextSegmentIndex();
        this.items.push({ uid: this.nextEntityId++, segIdx, seg: this.bossSegments[segIdx], x, y: laneY, collected: false });
        spawnedCount++;
      };

      if (!this.relay) {
        // Brisk solo pacing: 2-3 collectible props per wave (capped & wider during boost so nothing clumps).
        if (pattern === 0) {
          if (!boosting) this.obstacles.push({ uid: this.nextEntityId++, x: spawnBaseX, variant: "box", hit: false });
          makeItem(0, 78); makeItem(96, 86);
        } else if (pattern === 1) {
          if (!boosting) this.obstacles.push({ uid: this.nextEntityId++, x: spawnBaseX, variant: "box", hit: false });
          makeItem(-22, 82); makeItem(108, 38);
        } else if (pattern === 2) {
          makeItem(0, 38); makeItem(86, 84); makeItem(172, 42);
        } else if (pattern === 3) {
          makeItem(0, 34); makeItem(92, 34);
          if (!boosting) this.obstacles.push({ uid: this.nextEntityId++, x: spawnBaseX + 195 * spacing, variant: "box", hit: false });
          makeItem(195, 86);
        } else {
          makeItem(0, 56); makeItem(92, 92);
          if (!boosting) this.obstacles.push({ uid: this.nextEntityId++, x: spawnBaseX + 195 * spacing, variant: "box", hit: false });
        }
      } else if (pattern === 0) {
        if (!boosting) this.obstacles.push({ uid: this.nextEntityId++, x: spawnBaseX, variant: "box", hit: false });
        makeItem(-35, 76); makeItem(55, 90);
      } else if (pattern === 1) {
        if (!boosting) {
          this.obstacles.push({ uid: this.nextEntityId++, x: spawnBaseX, variant: "box", hit: false });
          this.obstacles.push({ uid: this.nextEntityId++, x: spawnBaseX + 165 * spacing, variant: "box", hit: false });
        }
        makeItem(0, 88); makeItem(165, 86);
      } else if (pattern === 2) {
        makeItem(0, 34); makeItem(82, 82); makeItem(164, 42);
      } else if (pattern === 3) {
        if (!boosting) this.obstacles.push({ uid: this.nextEntityId++, x: spawnBaseX, variant: "box", hit: false });
        makeItem(96, 28); makeItem(176, 28);
      } else {
        makeItem(0, 92); makeItem(0, 26);
        if (!boosting) this.obstacles.push({ uid: this.nextEntityId++, x: spawnBaseX + 135 * spacing, variant: "box", hit: false });
        makeItem(135, 88);
      }

      const wMin = this.tier.waveMin || 2.2;
      const wMax = this.tier.waveMax || 3.2;
      const phaseMult = this.bossPhase === 3 ? 0.8 : this.bossPhase === 2 ? 0.9 : 1.0;
      const boostWaveMult = boosting ? 1.35 : 1.0;
      this.nextWaveTimer = this.rand(wMin, wMax) * phaseMult * boostWaveMult * (this.relay ? this.tier.relayWaveScale : 1);
    }

    evalAttackPos(a, progress) {
      // Parametric curved paths guaranteed to cross player (p=1.0) in fair binary dodge corridors:
      // High attacks -> [48, 62] (clean slide-under below 25 or double-jump over)
      // Low attacks  -> [18, 26] (clean single-jump over)
      const startX = a.startLogicX;
      if (a.pattern === "boomerang") {
        if (progress <= 1.18) {
          const x = startX * (1 - progress);
          const y = 56 + Math.sin(progress * Math.PI * 2) * 34;
          return { x, y: Math.max(18, y) };
        }
        const bp = progress - 1.18;
        const x = startX * (-0.18 + bp * 0.72);
        const y = 22 + Math.max(0, Math.sin((bp - 0.26) * Math.PI * 1.6)) * 34;
        return { x, y: Math.max(16, y) };
      }

      const x = startX * (1 - progress);
      let y = 22;
      if (a.pattern === "wave") {
        const dir = a.phase >= 0.45 ? 1 : -1;
        y = 55 + dir * Math.sin(progress * Math.PI * 2) * 30;
      } else if (a.pattern === "dive_curve") {
        // High dive into clear chest corridor (y=51) right before player
        if (progress < 0.36) y = 112;
        else if (progress < 0.86) {
          const k = (progress - 0.36) / 0.50;
          const ease = k * k * (3 - 2 * k);
          y = 112 - 61 * ease;
        } else y = 51;
      } else if (a.pattern === "bounce") {
        // High bouncy arc that lands cleanly at y=19 right as it passes Xiaoman
        y = 19 + Math.abs(Math.sin(progress * Math.PI * 2)) * 72;
      } else if (a.pattern === "hop_curve") {
        // Low roll, playful mid-air hop curve, dips cleanly back to y=23 at player
        if (progress < 0.28) y = 20;
        else if (progress < 0.86) {
          const k = (progress - 0.28) / 0.58;
          y = 20 + Math.sin(k * Math.PI) * 58;
        } else y = 23;
      }
      return { x, y: Math.max(14, y) };
    }

    spawnBossAttack(forcePattern = null, isFollowup = false) {
      const pool = this.bossPhase >= 2
        ? ["dive_curve", "wave", "bounce", "hop_curve", "boomerang"]
        : ["wave", "dive_curve", "bounce", "hop_curve"];
      if (this.boss.id === "boulder") pool.push("bounce", "hop_curve", "bounce");
      if (this.boss.id === "spark") pool.push("wave", "dive_curve", "wave");
      const pattern = forcePattern || pool[Math.floor(Math.random() * pool.length)];
      const isBlock = pattern === "bounce" || pattern === "hop_curve";
      const type = isBlock ? "low" : "high";
      const side = this.formation === "swapped" ? "left" : "right";
      const launchDelay = ATTACK_LAUNCH_DELAY;
      const extra = this.boss.id === "spark" ? .14 : this.boss.id === "boulder" ? .25 : 0;
      const warnLead = Math.max(1.05, this.tier.warnLead + extra - (this.bossPhase === 3 ? .1 : 0)) + launchDelay;
      const startLogicX = (this.bossScreenX - this.playerScreenX) / this.cameraScale;
      const phase = Math.random();
      const mockAtk = { pattern, startLogicX, phase };
      const playerCrossY = this.evalAttackPos(mockAtk, 1.0).y;
      const advice = type === "high" ? "↓ 滑铲" : "↑ 跳跃";

      this.activeWarning = {
        type, pattern, side, startLogicX, phase, advice,
        timer: warnLead, maxTimer: warnLead, delayLeft: launchDelay, arrowReady: false,
      };
      this.bossState = "charge";
      this.bossStateTimer = warnLead * 0.72;
      if (window.GameAudio) window.GameAudio.warning();

      const travelDur = Math.max(1.18, (warnLead - launchDelay) * 1.08);
      this.attacks.push({
        uid: this.nextEntityId++,
        type, pattern, side, phase,
        startLogicX,
        delay: launchDelay,
        progress: 0,
        progressSpeed: 1 / travelDur,
        maxProgress: pattern === "boomerang" ? 1.85 : 1.38,
        x: startLogicX,
        y: this.evalAttackPos(mockAtk, 0).y,
        trail: [],
        ringTimer: 0,
        resolved: false,
        dodged: false,
      });

      const comboChance = (this.tier.doubleAttackChance || 0) * (this.relay ? 1 : .8);
      if (!isFollowup && this.boss.id !== "spark" && this.bossPhase >= 2 && Math.random() < comboChance) {
        this.pendingDoubleAttack = {
          timer: launchDelay + travelDur + 0.56,
          pattern: isBlock ? "dive_curve" : "bounce",
        };
      }

      if (!isFollowup) {
        const aMin = this.tier.attackMin || 4.8;
        const aMax = this.tier.attackMax || 6.8;
        const phaseMult = this.relay ? [1, .88, .8][this.bossIndex] : [1, .98, .91][this.bossPhase - 1];
        const delay = this.rand(aMin, aMax) * this.boss.pace * phaseMult;
        this.nextAttackTimer = Math.max(this.pendingDoubleAttack ? launchDelay + travelDur + 2.4 : 2.95, delay);
      }
    }

    step(dt) {
      this.updateAmbient(dt);

      if (this.mode === "countdown") {
        const prevCeil = Math.ceil(this.countdownLeft);
        this.countdownLeft -= dt;
        const nextCeil = Math.ceil(this.countdownLeft);
        if (this.countdownLeft <= 0) {
          this.mode = this.prevActiveMode;
          if (this.cb.onCountdown) this.cb.onCountdown(0);
          this.emitHUD();
        } else if (nextCeil !== prevCeil && this.cb.onCountdown) {
          this.cb.onCountdown(nextCeil);
        }
        return;
      }

      if (this.mode === "won") {
        this.cheerAnim += dt;
        this.updateParticles(dt);
        return;
      }

      // Boss dispersed -> story unfolds -> 6 skills on grass -> hero walks to collect each -> F05!
      if (this.mode === "victory_walk") {
        this.stepVictoryWalk(dt);
        return;
      }

      if (this.mode !== "running" && this.mode !== "tutorial") return;

      this.time += dt;
      const baseSpeed = this.getBaseSpeed();

      // Smooth Boss opposing formation interpolation
      const targetSwap = this.formation === "swapped" ? 1 : 0;
      this.swapT += (targetSwap - this.swapT) * Math.min(1, dt * 4.8);
      this.updateFormationCoords();

      // Trailing HP damage bar
      if (this.bossHpTrail > this.bossHp) {
        this.bossHpTrail = Math.max(this.bossHp, this.bossHpTrail - Math.max(32, (this.bossHpTrail - this.bossHp) * 2.2) * dt);
      } else {
        this.bossHpTrail = this.bossHp;
      }

      // Three-stage physical stumble inertia
      if (this.stumbleTimer > 0) {
        this.stumbleTimer = Math.max(0, this.stumbleTimer - dt);
        const progress = 1 - this.stumbleTimer / STUMBLE_DUR;
        if (progress < 0.32) {
          this.speedMult = 0.35;
          this.stumbleTilt = 0.24 * (progress / 0.32);
        } else if (progress < 0.62) {
          this.speedMult = 0.16;
          this.stumbleTilt = 0.24 - 0.08 * ((progress - 0.32) / 0.3);
        } else {
          const r = (progress - 0.62) / 0.38;
          this.speedMult = 0.16 + 0.84 * r;
          this.stumbleTilt = 0.16 * (1 - r);
          if (r > 0.3) this.dashWindTimer = Math.max(this.dashWindTimer, 0.25);
        }
      } else {
        const targetMult = this.boostTimer > 0 ? 1.28 : this.padBoostTimer > 0 ? 1.18 : 1.0;
        const rate = (this.boostTimer > 0 || this.padBoostTimer > 0) ? 7 : 6;
        this.speedMult += (targetMult - this.speedMult) * Math.min(1, dt * rate);
        this.stumbleTilt *= Math.max(0, 1 - dt * 10);
      }

      const curSpeed = baseSpeed * this.speedMult;
      this.distance += curSpeed * dt;

      // Boost countdown + safe exit grace + soft afterimage trail
      if (this.padBoostTimer > 0) this.padBoostTimer = Math.max(0, this.padBoostTimer - dt);
      if (this.portalRingTimer > 0) this.portalRingTimer = Math.max(0, this.portalRingTimer - dt);
      if (this.phaseFlare > 0) this.phaseFlare = Math.max(0, this.phaseFlare - dt);
      if (this.bossHitRingTimer > 0) this.bossHitRingTimer = Math.max(0, this.bossHitRingTimer - dt);
      if (this.boostTimer > 0) {
        this.boostTimer = Math.max(0, this.boostTimer - dt);
        this.boostTrailTick -= dt;
        if (this.boostTrailTick <= 0 && !this.reducedMotion) {
          this.boostTrailTick = 0.075;
          this.boostTrail.push({ x: this.playerScreenX, y: this.groundScreenY - this.playerY * this.cameraScale, life: 0.20 });
        }
        if (this.boostTimer === 0) {
          this.invincible = Math.max(this.invincible, 0.55);
          this.addFloatText(this.playerScreenX, this.groundScreenY - 92, "冲刺结束", "#8BD3BB", 14, "hero");
        }
      }
      this.boostTrail.forEach((tr) => { tr.x -= curSpeed * this.cameraScale * dt * 0.65; tr.life -= dt; });
      this.boostTrail = this.boostTrail.filter((tr) => tr.life > 0);

      // Elastic squash & stretch
      this.squashX += (1 - this.squashX) * Math.min(1, dt * 11);
      this.squashY += (1 - this.squashY) * Math.min(1, dt * 11);

      if (this.invincible > 0) this.invincible = Math.max(0, this.invincible - dt);
      if (this.throwAnim > 0) this.throwAnim = Math.max(0, this.throwAnim - dt);
      if (this.hurtAnim > 0) this.hurtAnim = Math.max(0, this.hurtAnim - dt);
      if (this.dashWindTimer > 0) this.dashWindTimer = Math.max(0, this.dashWindTimer - dt);
      if (this.bossHitFlash > 0) this.bossHitFlash = Math.max(0, this.bossHitFlash - dt);
      if (this.entryTime > 0) this.entryTime = Math.max(0, this.entryTime - dt);
      if (this.bossHideTimer > 0) this.bossHideTimer = Math.max(0, this.bossHideTimer - dt);
      if (this.swapBannerTimer > 0) this.swapBannerTimer = Math.max(0, this.swapBannerTimer - dt);
      if (this.magnetTimer > 0) this.magnetTimer = Math.max(0, this.magnetTimer - dt);
      if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 2.8);
      this.bossKnockX *= Math.max(0, 1 - dt * 12);

      this.bossSegments.forEach((s) => { if (s.flash > 0) s.flash = Math.max(0, s.flash - dt); });
      if (this.bossStateTimer > 0) {
        this.bossStateTimer -= dt;
        if (this.bossStateTimer <= 0 && !this.killShotLocked && this.bossHideTimer <= 0) this.bossState = "float";
      } else if (this.bossHideTimer <= 0 && this.bossState === "hide") {
        this.bossState = "float";
      }

      if (this.activeWarning) {
        this.activeWarning.timer -= dt;
        if (this.activeWarning.delayLeft > 0) this.activeWarning.delayLeft = Math.max(0, this.activeWarning.delayLeft - dt);
        this.activeWarning.arrowReady = this.activeWarning.timer <= 0.4;
        if (this.activeWarning.timer <= -0.22) this.activeWarning = null;
      }

      // Pending combo attack
      if (this.pendingDoubleAttack) {
        this.pendingDoubleAttack.timer -= dt;
        if (this.pendingDoubleAttack.timer <= 0 && !this.killShotLocked) {
          const pat = this.pendingDoubleAttack.pattern || this.pendingDoubleAttack.type;
          this.pendingDoubleAttack = null;
          this.spawnBossAttack(pat, true);
        }
      }

      // Slide, coyote, buffer & air-flip timers
      if (this.coyoteTimer > 0) this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
      if (this.slideBuffer > 0) this.slideBuffer = Math.max(0, this.slideBuffer - dt);
      if (this.slideTimer > 0) {
        this.slideDuration += dt;
        this.slideTimer -= dt;
        this.slideDustTimer -= dt;
        if (this.slideDustTimer <= 0) {
          this.slideDustTimer = 0.065;
          this.spawnParticles(this.playerScreenX - 24 * this.cameraScale, this.groundScreenY - 3, "#FFF4D6", 2, "dust");
          this.skidMarks.push({ x: this.playerScreenX - 22 * this.cameraScale, life: 0.42, maxLife: 0.42 });
        }
        if (this.slideTimer <= 0 || (!this.slideHeld && this.slideDuration >= SLIDE_MIN_DUR)) {
          this.slideTimer = 0;
        }
      }
      this.skidMarks.forEach((mk) => { mk.x -= curSpeed * this.cameraScale * dt; mk.life -= dt; });
      this.skidMarks = this.skidMarks.filter((mk) => mk.life > 0);

      if (this.airFlipTimer > 0) {
        this.airFlipTimer = Math.max(0, this.airFlipTimer - dt);
        this.airFlipAngle = (1 - this.airFlipTimer / 0.32) * Math.PI * 2;
      } else {
        this.airFlipAngle = 0;
      }

      // Hold-to-chain double jump!
      if (this.jumpHeld && !this.onGround && this.jumpsUsed === 1) {
        this.jumpHoldTime += dt;
        if (this.jumpHoldTime >= 0.24 && this.playerVy < 110) {
          this.doJump(2);
        }
      }

      // Player vertical physics + coyote time + slide/jump buffers
      if (this.jumpBuffer > 0) this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);
      if (this.onGround) {
        this.coyoteTimer = COYOTE_TIME;
        if (this.slideTimer <= 0 && this.stumbleTimer <= 0) {
          const runStep = Math.floor(this.distance / 28) % 4;
          if (runStep !== this.lastRunStep) {
            this.lastRunStep = runStep;
            if ((runStep === 1 || runStep === 3) && !this.reducedMotion) {
              this.spawnParticles(this.playerScreenX - 6 * this.cameraScale, this.groundScreenY - 2, "#FFF4D6", 2, "dust");
            }
          }
        }
      } else {
        this.playerVy -= GRAVITY * dt;
        this.playerY += this.playerVy * dt;
        if (this.playerY <= 0) {
          this.playerY = 0; this.playerVy = 0; this.onGround = true;
          this.splashAge = 0;
          this.splashFrom = this.playerScreenX / this.viewportW;
          if (this.jumpsUsed === 2 && this.fishAge > .85) {
            this.fishAge = 0;
            this.fishFrom = Math.max(.32, this.splashFrom);
          }
          this.jumpsUsed = 0;
          this.coyoteTimer = COYOTE_TIME;
          this.squashX = 1.22; this.squashY = 0.80;
          this.spawnParticles(this.playerScreenX, this.groundScreenY - 2, "#8BD3BB", 7, "dust");
          if (window.GameAudio) window.GameAudio.land();
          if (this.slidePending || this.slideHeld || this.slideBuffer > 0) this.startSlide();
          else if (this.jumpBuffer > 0 || this.jumpHeld) this.doJump(1);
        }
      }

      // Smooth visual tilt interpolation (18/s)
      const targetTilt = this.stumbleTilt + (!this.onGround ? Math.max(-0.10, Math.min(0.13, -this.playerVy * 0.00024)) : 0);
      this.visualTilt += (targetTilt - this.visualTilt) * Math.min(1, dt * 18);

      if (this.mode === "tutorial") this.stepTutorial(dt);
      else this.stepFormalSpawners(dt);

      // Move entities + parametric NON-LINEAR Boss attacks (respecting launch delay pause!)
      this.items.forEach((it) => { it.x -= curSpeed * dt; });
      this.obstacles.forEach((ob) => { ob.x -= curSpeed * dt; });
      this.heals.forEach((h) => { h.x -= curSpeed * dt; });
      this.powerups.forEach((pw) => { pw.x -= curSpeed * dt; });
      this.speedPads.forEach((sp) => { sp.x -= curSpeed * dt; });
      this.attacks.forEach((a) => {
        if (a.delay && a.delay > 0) {
          a.delay = Math.max(0, a.delay - dt);
          const pos0 = this.evalAttackPos(a, 0);
          a.x = pos0.x; a.y = pos0.y;
          return;
        }
        a.progress += a.progressSpeed * dt;
        const pos = this.evalAttackPos(a, a.progress);
        a.x = pos.x;
        a.y = pos.y;
        a.trail.push({ x: a.x, y: a.y, life: 0.18 });
        a.trail = a.trail.filter((t) => { t.life -= dt; return t.life > 0; });
        if (a.type === "high") {
          a.ringTimer -= dt;
          if (a.ringTimer <= 0) {
            a.ringTimer = 0.28;
            this.soundRings.push({
              x: this.playerScreenX + a.x * this.cameraScale - 16 * this.cameraScale,
              y: this.groundScreenY - a.y * this.cameraScale,
              r: 12 * this.cameraScale,
              life: 0.36,
              maxLife: 0.36,
            });
          }
        }
      });

      // Magnet attraction + electric lightning arc VFX!
      this.magnetArcs = [];
      if (this.magnetTimer > 0) {
        const rad = this.combat.magnetRadius;
        const targetY = this.playerY + 34;
        const pullTargets = [...this.items, ...this.heals];
        for (const obj of pullTargets) {
          if (obj.collected) continue;
          const dx = -obj.x;
          const dy = targetY - obj.y;
          const dist = Math.hypot(dx, dy);
          if (dist < rad && dist > 1) {
            const pull = 460 * dt;
            obj.x += (dx / dist) * pull;
            obj.y += (dy / dist) * pull;
            this.magnetArcs.push({
              x2: this.playerScreenX + obj.x * this.cameraScale,
              y2: this.groundScreenY - obj.y * this.cameraScale,
            });
          }
        }
      }

      // Update VFX pools
      this.floatTexts.forEach((ft) => {
        ft.life -= dt;
        ft.sy -= 34 * dt;
        if (ft.pop > 0) ft.pop = Math.max(0, ft.pop - dt);
      });
      this.floatTexts = this.floatTexts.filter((ft) => ft.life > 0);
      if (this.flyingPickups.length) {
        const keep = [];
        for (const fp of this.flyingPickups) {
          fp.t += dt;
          if (fp.t >= fp.dur) {
            this.spawnParticles(fp.targetX, fp.targetY, fp.boosted ? "#69E0F7" : "#FFD454", 4, "star");
            if (window.GameAudio) window.GameAudio.pickup();
            if (this.cb.onSlotArrive) this.cb.onSlotArrive(fp.segIdx);
          } else {
            keep.push(fp);
          }
        }
        this.flyingPickups = keep;
      }
      this.shockwaves.forEach((sw) => { sw.life -= dt; sw.r += (sw.speed || 175) * dt; });
      this.shockwaves = this.shockwaves.filter((sw) => sw.life > 0);
      this.soundRings.forEach((sr) => { sr.life -= dt; sr.r += 95 * dt; });
      this.soundRings = this.soundRings.filter((sr) => sr.life > 0);
      this.updateParticles(dt);

      // Core torso collision box — dramatically lowered during SLIDE to duck under airborne curves!
      const boxHeight = this.slideTimer > 0 ? 25 : 54;
      const pBox = { x: -16, x2: 16, y: this.playerY + 2, y2: this.playerY + boxHeight };

      // 1. Collect counterattack props (generous forgiving pickup box)
      for (const it of this.items) {
        if (it.collected || this.collectedIds.has(it.uid)) continue;
        if (Math.abs(it.x) < 42 && pBox.y2 >= it.y - 26 && pBox.y <= it.y + 26) {
          it.collected = true; this.collectedIds.add(it.uid);
          this.onPickupItem(it);
        }
      }

      // 2. Collect power-ups (generous forgiving pickup box)
      for (const pw of this.powerups) {
        if (pw.collected) continue;
        if (Math.abs(pw.x) < 42 && pBox.y2 >= pw.y - 26 && pBox.y <= pw.y + 26) {
          pw.collected = true;
          if (pw.type === "magnet") {
            this.magnetTimer = this.getMagnetDuration();
            this.stats.magnetsUsed++;
            this.addFloatText(this.playerScreenX, this.groundScreenY - 96, "磁铁吸附！", "#5BBFDC", 17, "hero");
            if (window.GameAudio) window.GameAudio.magnet();
            this.spawnParticles(this.playerScreenX, this.groundScreenY - 40, "#5BBFDC", 14, "star");
          } else if (pw.type === "boost") {
            this.boostTimer = this.getBoostDuration();
            this.portalRingTimer = 0.45;
            this.stumbleTimer = 0;
            this.stumbleTilt = 0;
            this.dashWindTimer = Math.max(this.dashWindTimer, this.boostTimer);
            this.stats.boostsUsed = (this.stats.boostsUsed || 0) + 1;
            this.addFloatText(this.playerScreenX, this.groundScreenY - 102, "⚡ 极速冲刺！", "#FFE866", 19, "hero");
            if (window.GameAudio && window.GameAudio.boost) window.GameAudio.boost();
            this.spawnParticles(this.playerScreenX, this.groundScreenY - 40, "#FFD454", 12, "star");
            this.shockwaves.push({ x: this.playerScreenX, y: this.groundScreenY - 36 * this.cameraScale, r: 16, life: 0.36, maxLife: 0.36, color: "#69E0F7", speed: 220 });
            // Push incoming wave back & add at most 2 cleanly spaced reward items (no piling!)
            this.nextWaveTimer = Math.max(this.nextWaveTimer, 1.35);
            for (const [ox, oy] of [[360, 58], [530, 58]]) {
              if (!this.hasNearbyPickup(ox, 130)) {
                const segIdx = this.pickNextSegmentIndex();
                this.items.push({ uid: this.nextEntityId++, segIdx, seg: this.bossSegments[segIdx], x: ox, y: oy, collected: false });
              }
            }
          } else {
            this.hasBubbleShield = true;
            this.addFloatText(this.playerScreenX, this.groundScreenY - 96, "护盾泡泡！", "#8BD3BB", 17, "hero");
            if (window.GameAudio) window.GameAudio.heal();
            this.spawnParticles(this.playerScreenX, this.groundScreenY - 40, "#8BD3BB", 12, "spark");
          }
        }
      }

      // 3. Collect heal cards (generous forgiving pickup box)
      for (const hl of this.heals) {
        if (hl.collected) continue;
        if (Math.abs(hl.x) < 42 && pBox.y2 >= hl.y - 28 && pBox.y <= hl.y + 28) {
          hl.collected = true;
          const amt = this.getHealAmount();
          if (this.hearts < this.maxHearts) {
            const gain = Math.min(amt, this.maxHearts - this.hearts);
            this.hearts = Math.round((this.hearts + gain) * 100) / 100;
            this.stats.healsUsed++;
            this.stats.healTotalAmount = Math.round((this.stats.healTotalAmount + gain) * 100) / 100;
            this.addFloatText(this.playerScreenX, this.groundScreenY - 84, `+${gain} 心`, "#2A9D8F", 16, "hero");
            if (window.GameAudio) window.GameAudio.heal();
            this.spawnParticles(this.playerScreenX, this.groundScreenY - 40, "#2A9D8F", 9, "star");
          } else {
            this.addFloatText(this.playerScreenX, this.groundScreenY - 84, "已满", "#FFD454", 15, "hero", true);
          }
        }
      }

      // 4. Flying paper airplanes + stardust trail
      this.planes.forEach((pl) => {
        pl.t += dt;
        const pRatio = Math.min(1, pl.t / PLANE_FLIGHT);
        const ax = pl.startX + (this.bossScreenX - pl.startX) * pRatio;
        const ay = pl.startY + (this.groundScreenY - 88 * this.cameraScale - pl.startY) * pRatio - Math.sin(pRatio * Math.PI) * 44 * this.cameraScale;
        pl.trail.push({ x: ax, y: ay, life: 0.18 });
        pl.trail = pl.trail.filter((t) => { t.life -= dt; return t.life > 0; });
      });
      const landed = this.planes.filter((pl) => pl.t >= PLANE_FLIGHT);
      this.planes = this.planes.filter((pl) => pl.t < PLANE_FLIGHT);
      for (const pl of landed) this.onPlaneHitBoss(pl);

      if (this.killShotLocked) {
        this.killShotDelay -= dt;
        if (this.killShotDelay <= 0) { this.triggerWin(); return; }
      }

      // 5. Boss attacks — tighter fair hurtbox (|x|<18, y±13) + "完美闪避" detection!
      if (!this.killShotLocked) {
        const playerMidY = (pBox.y + pBox.y2) * 0.5;
        for (const a of this.attacks) {
          if (a.resolved || (a.delay && a.delay > 0)) continue;
          const aLow = a.y - 13;
          const aHigh = a.y + 13;
          if (this.boostTimer > 0 && Math.abs(a.x) < 28 && pBox.y2 >= aLow - 8 && pBox.y <= aHigh + 8) {
            a.resolved = true;
            this.addFloatText(this.playerScreenX + 20, this.groundScreenY - 76, "冲破!", "#69E0F7", 15, "hero", true);
            this.spawnParticles(this.playerScreenX + a.x * this.cameraScale, this.groundScreenY - a.y * this.cameraScale, "#FFD454", 10, "star");
            if (window.GameAudio && window.GameAudio.smash) window.GameAudio.smash();
            continue;
          }
          if (this.invincible <= 0 && Math.abs(a.x) < 18 && pBox.y2 >= aLow && pBox.y <= aHigh) {
            a.resolved = true;
            if (this.hasBubbleShield) {
              this.hasBubbleShield = false;
              this.invincible = 0.85;
              this.stats.shieldsBlocked++;
              this.addFloatText(this.playerScreenX, this.groundScreenY - 90, "护盾抵挡！", "#8BD3BB", 17, "hero");
              this.spawnParticles(this.playerScreenX, this.groundScreenY - 38, "#5BBFDC", 16, "star");
              if (window.GameAudio) window.GameAudio.shieldBreak();
            } else {
              this.applyPlayerDamage(a.type === "low" ? "low_attack" : "high_attack", this.mode === "tutorial");
            }
            break;
          }
          // Perfect dodge reward when projectile cleanly passes Xiaoman while sliding / jumping!
          const passedPlayer = a.side === "left" ? (a.x > 22 && a.progress > 0.95) : (a.x < -22 && a.progress > 0.95);
          if (!a.dodged && passedPlayer) {
            a.dodged = true;
            const activeDodge = (a.type === "high" && (this.slideTimer > 0 || this.jumpsUsed >= 2)) || (a.type === "low" && !this.onGround);
            if (activeDodge || Math.abs(playerMidY - a.y) < 58) {
              this.stats.perfectDodges++;
              this.fishAge = 0;
              this.fishFrom = .46;
              const fx = this.playerScreenX;
              const fy = this.groundScreenY - (this.playerY + 62) * this.cameraScale;
              this.addFloatText(fx, fy, "完美闪避!", "#FFD454", 16, "hero", true);
              this.spawnParticles(fx, fy + 24 * this.cameraScale, "#FFD454", 10, "star");
              if (window.GameAudio && window.GameAudio.perfectDodge) window.GameAudio.perfectDodge();
            }
          }
        }
      }
      if (this.mode === "failed") return;

      // 6. Static obstacle stumble inertia (smashed away cleanly during boost!)
      for (const ob of this.obstacles) {
        if (ob.hit) continue;
        if (Math.abs(ob.x) < 24 && pBox.y < 32) {
          ob.hit = true;
          if (this.boostTimer > 0) {
            this.spawnParticles(this.playerScreenX + 12, this.groundScreenY - 12, "#FFD454", 10, "star");
            this.addFloatText(this.playerScreenX, this.groundScreenY - 76, "冲破!", "#69E0F7", 15, "hero", true);
            if (window.GameAudio && window.GameAudio.smash) window.GameAudio.smash();
            continue;
          }
          this.stumbleTimer = STUMBLE_DUR;
          this.speedMult = 0.35;
          if (window.GameAudio) window.GameAudio.stumble();
          this.spawnParticles(this.playerScreenX + 12, this.groundScreenY - 8, "#D4A359", 9, "dust");
          this.addFloatText(this.playerScreenX, this.groundScreenY - 84, "哎呀！绊住了", "#FFF4D6", 15, "hero");
          if (this.mode === "tutorial") this.tutCue = { type: "jump_arc", timer: 1.5 };
        }
      }

      // 2b. Ground speed-boost chevron pads (smooth 1.18x burst for 1.4s)
      for (const sp of this.speedPads) {
        if (sp.used) continue;
        if (this.onGround && Math.abs(sp.x) < 74) {
          sp.used = true;
          this.padBoostTimer = Math.max(this.padBoostTimer, 1.4);
          this.dashWindTimer = Math.max(this.dashWindTimer, 1.4);
          this.addFloatText(this.playerScreenX, this.groundScreenY - 92, "加速带!", "#FFE866", 16, "hero", true);
          if (window.GameAudio && window.GameAudio.boost) window.GameAudio.boost();
          this.spawnParticles(this.playerScreenX, this.groundScreenY - 12, "#FFE866", 8, "star");
        }
      }

      this.items = this.items.filter((it) => !it.collected && it.x > -240);
      this.obstacles = this.obstacles.filter((ob) => ob.x > -240);
      this.heals = this.heals.filter((h) => !h.collected && h.x > -240);
      this.powerups = this.powerups.filter((pw) => !pw.collected && pw.x > -240);
      this.speedPads = this.speedPads.filter((sp) => sp.x > -300);
      this.attacks = this.attacks.filter((a) => !a.resolved && a.progress <= a.maxProgress);

      this.emitHUD();
    }

    stepTutorial(dt) {
      const t = this.time;
      if (t < 5) this.tutHint = "1/5  跳过障碍，空中再按一次可以二段跳";
      else if (t < 10) this.tutHint = `2/5  接住${this.job.items[3].shortName}，容器 +10，自动反击`;
      else if (t < 16) this.tutHint = `3/5  ${this.job.guide[0]}滚来了，跳过去！`;
      else if (t < 22) this.tutHint = `4/5  ${this.job.guide[1]}飞来了，按滑铲躲开！`;
      else if (t < 28.8) this.tutHint = `5/5  挂卡 ${this.getHealLabel()} 心，磁铁能吸取道具`;
      else { this.tutHint = "准备开跑！"; this.tutBanner = "准备开跑"; }

      if (this.tutCue) { this.tutCue.timer -= dt; if (this.tutCue.timer <= 0) this.tutCue = null; }
      while (this.tutScheduled.length > 0 && this.time >= this.tutScheduled[0].at - 2.4) {
        const ev = this.tutScheduled.shift();
        if (ev.kind === "tut_cue") this.tutCue = { type: ev.cue, timer: ev.duration };
        else if (ev.kind === "spawn_obstacle") this.obstacles.push({ uid: this.nextEntityId++, x: 460, variant: "box", hit: false });
        else if (ev.kind === "spawn_item") this.items.push({ uid: this.nextEntityId++, segIdx: ev.segIdx, seg: this.bossSegments[ev.segIdx], x: 460, y: 78, collected: false });
        else if (ev.kind === "warn") {
          const pat = ev.attackType === "low" ? "bounce" : "dive_curve";
          const startLogicX = (this.bossScreenX - this.playerScreenX) / this.cameraScale;
          this.activeWarning = {
            type: ev.attackType, pattern: pat, side: "right", startLogicX, phase: 0,
            advice: ev.attackType === "low" ? "↑ 跳跃" : "↓ 滑铲",
            timer: 1.5, maxTimer: 1.5, arrowReady: false,
          };
          this.bossState = "charge"; this.bossStateTimer = 1.2; if (window.GameAudio) window.GameAudio.warning();
        }
        else if (ev.kind === "spawn_attack") {
          const pat = ev.attackType === "low" ? "bounce" : "dive_curve";
          const startLogicX = (this.bossScreenX - this.playerScreenX) / this.cameraScale;
          this.attacks.push({
            uid: this.nextEntityId++, type: ev.attackType, pattern: pat, side: "right", phase: 0,
            startLogicX, progress: 0, progressSpeed: 1 / 1.65, maxProgress: 1.38,
            x: startLogicX, y: ev.attackType === "low" ? 20 : 110, trail: [], ringTimer: 0, resolved: false,
          });
        }
        else if (ev.kind === "spawn_heal") this.heals.push({ uid: this.nextEntityId++, x: 460, y: 42, collected: false });
        else if (ev.kind === "spawn_powerup") this.powerups.push({ uid: this.nextEntityId++, type: ev.ptype, x: 460, y: 52, collected: false });
      }
      if (this.time >= 30) {
        if (this.tutorialStandalone) { this.mode = "idle"; if (this.cb.onTutorialDone) this.cb.onTutorialDone(false); }
        else this.startFormalRun(this.job, this.tier);
      }
    }

    stepFormalSpawners(dt) {
      this.nextWaveTimer -= dt;
      if (this.nextWaveTimer <= 0) this.spawnRandomWave();

      this.nextAttackTimer -= dt;
      if (!this.killShotLocked && this.nextAttackTimer <= 0 && !this.activeWarning && !this.pendingDoubleAttack && this.bossHideTimer <= 0) this.spawnBossAttack();

      this.nextHealTimer -= dt;
      if (this.nextHealTimer <= 0) {
        if (this.boostTimer > 0) this.nextHealTimer = 0.85;
        else {
          const bx = this.viewportW / this.cameraScale + 90;
          this.heals.push({ uid: this.nextEntityId++, x: bx, y: Math.random() < 0.5 ? 42 : 76, collected: false });
          this.nextHealTimer = this.rand(this.tier.healMin || 12, this.tier.healMax || 18);
        }
      }

      this.nextMagnetTimer -= dt;
      if (this.nextMagnetTimer <= 0) {
        if (this.boostTimer > 0) this.nextMagnetTimer = 0.85;
        else {
          const bx = this.viewportW / this.cameraScale + 120;
          this.powerups.push({ uid: this.nextEntityId++, type: "magnet", x: bx, y: 60, collected: false });
          this.nextMagnetTimer = this.rand(this.tier.magnetMin || 20, this.tier.magnetMax || 26);
        }
      }

      this.nextBoostTimer -= dt;
      if (this.nextBoostTimer <= 0) {
        if (this.boostTimer > 0) this.nextBoostTimer = 0.85;
        else {
          const bx = this.viewportW / this.cameraScale + 130;
          this.powerups.push({ uid: this.nextEntityId++, type: "boost", x: bx, y: 58, collected: false });
          this.nextBoostTimer = this.rand(this.tier.boostMin || 12, this.tier.boostMax || 18);
        }
      }

      this.nextPadTimer -= dt;
      if (this.nextPadTimer <= 0) {
        if (this.boostTimer > 0) this.nextPadTimer = 0.85;
        else {
          const bx = this.viewportW / this.cameraScale + 160;
          this.speedPads.push({ uid: this.nextEntityId++, x: bx, w: 148, used: false });
          this.nextPadTimer = this.rand(10, 13);
        }
      }

      this.nextShieldTimer -= dt;
      if (this.nextShieldTimer <= 0) {
        if (this.boostTimer > 0) this.nextShieldTimer = 0.85;
        else {
          const bx = this.viewportW / this.cameraScale + 140;
          this.powerups.push({ uid: this.nextEntityId++, type: "shield", x: bx, y: 54, collected: false });
          this.nextShieldTimer = this.rand(this.tier.shieldMin || 26, this.tier.shieldMax || 34);
        }
      }

      if (this.bossPhase >= 2) {
        this.nextSwapTimer -= dt;
        if (this.nextSwapTimer <= 0 && !this.activeWarning) this.triggerSwap();
      }
    }

    onPickupItem(it) {
      this.throwAnim = 0.28;
      this.pickupChain = this.time - this.lastPickup < 1.65 ? this.pickupChain + 1 : 1;
      this.lastPickup = this.time;
      const boosted = this.boostTimer > 0;
      const gain = boosted ? 20 : 10;
      const item = this.collection[it.segIdx];
      if (item.value < item.capacity) {
        item.value = Math.min(item.capacity, item.value + gain);
        this.collectionRevision++;
      }
      const startX = this.playerScreenX;
      const startY = this.groundScreenY - it.y * this.cameraScale;
      this.spawnParticles(startX + 12, startY, boosted ? "#69E0F7" : it.seg.color, boosted ? 12 : 8, "star");
      if (this.reducedMotion) {
        if (window.GameAudio) window.GameAudio.pickup();
        if (this.cb.onSlotArrive) this.cb.onSlotArrive(it.segIdx);
      } else {
        const dst = (this.cb.getSlotCenter && this.cb.getSlotCenter(it.segIdx)) || {
          x: this.viewportW * (0.28 + 0.088 * it.segIdx),
          y: 34,
        };
        this.flyingPickups.push({
          segIdx: it.segIdx,
          code: it.seg.code,
          boosted,
          t: 0,
          dur: 0.35,
          startX, startY,
          ctrlX: (startX + dst.x) * 0.5 + (startX < dst.x ? -28 : 28) * this.cameraScale,
          ctrlY: Math.min(startY, dst.y) - 42 * this.cameraScale,
          targetX: dst.x,
          targetY: dst.y,
        });
      }

      const baseDmg = !this.relay && this.bossPhase === 3 ? this.getPhase3Damage() : this.combat.normalDamage;
      const dmg = boosted ? baseDmg * 2 : baseDmg;
      this.planes.push({
        t: 0,
        segIdx: it.segIdx,
        dmg,
        boosted,
        startX: this.playerScreenX,
        startY: this.groundScreenY - (this.playerY + 44) * this.cameraScale,
        trail: [],
        isTut: this.mode === "tutorial",
      });
    }

    onPlaneHitBoss(pl) {
      const isPhase3 = !this.relay && this.bossPhase === 3;
      if (window.GameAudio) window.GameAudio.hit(isPhase3);
      this.bossState = "hit";
      this.bossStateTimer = 0.28;
      this.bossHitFlash = 0.1;
      this.bossHitRingTimer = 0.36;
      this.bossKnockX = (this.formation === "swapped" ? -1 : 1) * 20 * this.cameraScale;
      if (!this.reducedMotion) this.shake = isPhase3 ? 0.16 : 0.28;

      const by = this.groundScreenY - 90 * this.cameraScale;
      // Double expanding shockwave rings + ink splashes + golden star bursts
      this.shockwaves.push({ x: this.bossScreenX, y: by, r: 16 * this.cameraScale, life: 0.3, maxLife: 0.3, color: isPhase3 ? "#C77DFF" : "#FFD454", speed: 195 });
      this.shockwaves.push({ x: this.bossScreenX, y: by, r: 8 * this.cameraScale, life: 0.24, maxLife: 0.24, color: "#FFFFFF", speed: 130 });
      this.spawnParticles(this.bossScreenX, by, "#15364A", 12, "ink");
      this.spawnParticles(this.bossScreenX, by, isPhase3 ? "#E0AAFF" : "#FFD454", 8, "star");

      if (pl.isTut) {
        const tutSeg = this.bossSegments[pl.segIdx];
        if (tutSeg && tutSeg.hpLeft > 10) {
          tutSeg.hpLeft = Math.max(10, tutSeg.hpLeft - 10);
          this.recalcBossHp();
        }
        this.addBossDamageFloat(this.bossScreenX, by - 40, 10, false, true);
        return;
      }

      let targetSeg = this.bossSegments[pl.segIdx];
      if (targetSeg.hpLeft <= 0) {
        const alt = this.bossSegments.find((s) => s.hpLeft > 0);
        if (alt) targetSeg = alt;
      }
      if (targetSeg.hpLeft > 0) {
        const dealt = Math.min(targetSeg.hpLeft, pl.dmg);
        targetSeg.hpLeft -= dealt;
        targetSeg.flash = 0.45;
        this.stats.validHits++;
        this.recalcBossHp();
        this.addBossDamageFloat(
          this.bossScreenX + (this.formation === "swapped" ? 1 : -1) * 94 * this.cameraScale,
          by - 38 * this.cameraScale,
          dealt,
          isPhase3,
          false
        );
      }
      this.checkBossPhaseTransition();
      if (this.bossHp <= 0 && !this.killShotLocked) {
        this.killShotLocked = true; this.killShotDelay = 0.22;
        this.attacks = []; this.activeWarning = null; this.pendingDoubleAttack = null;
      }
    }

    applyPlayerDamage(reasonType, isTut = false) {
      if (window.GameAudio) window.GameAudio.hurt();
      this.hurtAnim = 0.45;
      this.invincible = INVINCIBLE_DUR;
      if (!this.reducedMotion) this.shake = 0.4;

      if (isTut) {
        this.hearts = Math.max(1, this.hearts - 1);
        this.addFloatText(this.playerScreenX, this.groundScreenY - 88, reasonType === "low_attack" ? "再试：提前跳" : "再试：贴地躲", "#E95530", 15, "hero");
        this.tutCue = { type: reasonType === "low_attack" ? "jump_arc" : "safe_feet", timer: 2.0 };
        this.emitHUD();
        return;
      }

      this.hearts = Math.max(0, Math.round((this.hearts - this.boss.hit) * 100) / 100);
      this.stats.damageTaken++;
      this.addFloatText(this.playerScreenX, this.groundScreenY - 88, `-${this.boss.hit} 心`, "#E95530", 18, "hero");
      this.pickupChain = 0;
      if (this.hearts <= 0) this.triggerFail(reasonType);
      this.emitHUD();
    }

    triggerWin() {
      // Enter Boss retreat & 6-skill story loot collection walk!
      this.mode = "victory_walk";
      this.swapBannerTimer = 0; this.magnetTimer = 0; this.boostTimer = 0; this.padBoostTimer = 0; this.portalRingTimer = 0; this.bossHitRingTimer = 0; this.boostTrail = []; this.hasBubbleShield = false;
      this.bossState = "disperse";
      this.bossPhase = 1; // restores sunny golden coastal sky!
      this.killShotLocked = false;
      this.formation = "normal";
      this.swapT = 0;
      this.updateFormationCoords();
      this.items = [];
      this.obstacles = [];
      this.attacks = [];
      this.heals = [];
      this.powerups = [];
      this.speedPads = [];
      this.planes = [];
      this.flyingPickups = [];
      this.soundRings = [];
      this.magnetArcs = [];
      this.activeWarning = null;
      this.pendingDoubleAttack = null;
      this.stumbleTimer = 0;
      this.slideTimer = 0;
      this.invincible = 0;
      this.victoryWalkTimer = 0;
      this.victoryCollected = 0;
      this.victoryFinishedSent = false;
      this.victoryPlayerOffsetX = 0;
      this.victoryStoryText = (this.job && this.job.storyFinale) || "墨迹散去！走过去拾起这一岗需要的全部技能吧！";

      if (window.GameAudio) window.GameAudio.win();
      const bx = this.bossScreenX;
      const by = this.groundScreenY - 95 * this.cameraScale;
      this.shockwaves.push({ x: bx, y: by, r: 22, life: 0.55, maxLife: 0.55, color: "#FFD454", speed: 320 });
      this.spawnParticles(bx, by, "#FFD454", 38, "confetti");

      // Drop all 6 occupational skills onto the sunny meadow ahead of Xiaoman
      const spanStart = 0.34;
      const spanEnd = 0.88;
      this.victoryDrops = this.job.items.map((item, idx) => {
        const targetNormX = spanStart + (spanEnd - spanStart) * (idx / (this.job.items.length - 1));
        return {
          item,
          idx,
          startX: this.bossScreenX,
          startY: by,
          targetX: this.viewportW * targetNormX,
          x: this.bossScreenX,
          y: by,
          landed: false,
          collected: false,
          arcT: 0,
        };
      });
      this.emitHUD();
    }

    stepVictoryWalk(dt) {
      this.victoryWalkTimer += dt;
      this.cheerAnim += dt;
      this.updateParticles(dt);
      this.floatTexts.forEach((ft) => { ft.life -= dt; ft.sy -= 30 * dt; });
      this.floatTexts = this.floatTexts.filter((ft) => ft.life > 0);
      this.shockwaves.forEach((sw) => { sw.life -= dt; sw.r += (sw.speed || 175) * dt; });
      this.shockwaves = this.shockwaves.filter((sw) => sw.life > 0);

      // Keep simple jump/slide interactivity during celebration walk!
      if (!this.onGround) {
        this.playerVy -= GRAVITY * dt;
        this.playerY += this.playerVy * dt;
        if (this.playerY <= 0) { this.playerY = 0; this.playerVy = 0; this.onGround = true; this.jumpsUsed = 0; }
      }
      if (this.slideTimer > 0) this.slideTimer = Math.max(0, this.slideTimer - dt);

      // 0.0 -> 0.85s: 6 skills arc out from dispersed Boss onto grass
      for (const drop of this.victoryDrops) {
        if (drop.collected) continue;
        if (!drop.landed) {
          drop.arcT = Math.min(1, this.victoryWalkTimer / (0.62 + drop.idx * 0.06));
          const t = drop.arcT;
          drop.x = drop.startX + (drop.targetX - drop.startX) * t;
          const groundY = this.groundScreenY - 30 * this.cameraScale;
          drop.y = drop.startY + (groundY - drop.startY) * t - Math.sin(t * Math.PI) * 115 * this.cameraScale;
          if (t >= 1) {
            drop.landed = true;
            this.spawnParticles(drop.x, drop.y + 12, "#FFD454", 6, "star");
          }
        }
      }

      // 0.8s -> 5.2s: Xiaoman walks joyfully rightward picking up all 6 skills!
      if (this.victoryWalkTimer > 0.78) {
        const walkSpeed = this.viewportW * 0.165;
        this.victoryPlayerOffsetX += walkSpeed * dt;
        this.distance += 120 * dt;
        const heroX = this.playerScreenX + this.victoryPlayerOffsetX;

        for (const drop of this.victoryDrops) {
          if (drop.collected || !drop.landed) continue;
          if (heroX >= drop.x - 18) {
            drop.collected = true;
            this.victoryCollected++;
            const roleTag = drop.item.weight === 3 ? "核心" : drop.item.weight === 2 ? "常用" : "辅助";
            this.victoryStoryText = `已拾取 ${this.victoryCollected}/6 · 「${drop.item.label}」（${roleTag}）：${drop.item.desc}`;
            this.addFloatText(drop.x, drop.y - 40, `+${drop.item.shortName} (${roleTag})`, "#FFD454", 16);
            this.spawnParticles(drop.x, drop.y, drop.item.color || "#FFD454", 12, "star");
            if (window.GameAudio && window.GameAudio.skillCollect) window.GameAudio.skillCollect(drop.idx);
          }
        }
      }

      this.emitHUD();

      // Finish cleanly 0.9s after collecting all 6 skills (or safety cap 7.5s)
      if (!this.victoryFinishedSent && (this.victoryCollected >= this.victoryDrops.length || this.victoryWalkTimer > 7.5)) {
        if (!this._finishDelay) this._finishDelay = 0.85;
        this._finishDelay -= dt;
        if (this._finishDelay <= 0) {
          this._finishDelay = 0;
          this.finalizeVictory();
        }
      }
    }

    finalizeVictory() {
      if (this.victoryFinishedSent) return;
      this.victoryFinishedSent = true;
      this.mode = "won";
      if (this.cb.onWin) {
        this.cb.onWin({ jobId: this.job.id, tier: this.tier, time: this.time, heartsLeft: this.hearts, lineup: this.lineup.map(member => member.name), stats: { ...this.stats } });
      }
    }

    triggerFail(reasonType) {
      this.mode = "failed"; this.attacks = []; this.activeWarning = null; this.pendingDoubleAttack = null;
      if (window.GameAudio) window.GameAudio.fail();
      const tip = reasonType === "high_attack" ? this.job.attacks.high.failTip : this.job.attacks.low.failTip;
      this.failReason = { type: reasonType, tip: this.relay ? `${this.boss.name} · ${tip}` : tip };
      const hasCheckpoint = !!this.checkpoint && this.tier.checkpoints.length > 0;
      const checkpoint = hasCheckpoint ? {
        phase: this.checkpoint.phase,
        bossIndex: this.checkpoint.bossIndex,
        relay: !!this.relay,
        flagNumber: this.relay ? (this.checkpoint.bossIndex + 1) : this.checkpoint.phase,
        restoreHearts: this.maxHearts,
        stationName: this.job ? this.job.name : "海风镇",
      } : null;
      if (this.cb.onFail) {
        this.cb.onFail({
          title: "红心耗尽",
          reason: this.failReason,
          hasCheckpoint,
          checkpoint,
          maxHearts: this.maxHearts,
          stats: { ...this.stats },
        });
      }
    }

    updateAmbient(dt) {
      const w = this.viewportW;
      const move = this.reducedMotion ? 0 : dt;
      for (const b of this.birds) {
        b.x -= b.speed * move;
        if (b.x < -40) { b.x = w + 50 + Math.random() * 120; b.y = 48 + Math.random() * 110; }
      }
      this.splashAge += dt;
      this.fishAge += dt;
      // A damped follower jumps after Xiaoman and crouches when she slides.
      const goal = this.slideTimer > 0 ? 0 : this.playerY * .68;
      this.companionV += ((goal - this.companionY) * 145 - this.companionV * 17) * dt;
      this.companionY = Math.max(0, this.companionY + this.companionV * dt);
      for (const pt of this.petals) {
        pt.x += pt.vx * move; pt.y += pt.vy * move; pt.sway += move * 2.5;
        if (pt.y > this.groundScreenY || pt.x < -20) { pt.x = Math.random() * (w + 180); pt.y = -10; }
      }
    }

    updateParticles(dt) {
      let n = 0;
      for (const pt of this.particles) {
        pt.life -= dt;
        if (pt.life <= 0) continue;
        pt.x += pt.vx * dt; pt.y += pt.vy * dt;
        pt.vy += (pt.kind === "confetti" ? 260 : pt.kind === "dust" ? -18 : 165) * dt;
        pt.rot += 5 * dt;
        this.particles[n++] = pt;
      }
      this.particles.length = n;
    }

    emitHUD() {
      if (!this.cb.onHUD) return;
      this.cb.onHUD({
        mode: this.mode,
        time: this.time,
        hearts: this.hearts,
        maxHearts: this.maxHearts,
        bossPhase: this.bossPhase,
        opponent: this.relay ? this.boss : null,
        lineupSize: this.lineup.length,
        formation: this.formation,
        collection: this.collection,
        collectionRevision: this.collectionRevision,
        tutHint: this.tutHint,
        tutBanner: this.tutBanner,
        swapBanner: this.swapBannerTimer > 0 ? this.swapBannerText : "",
        victoryWalk: this.mode === "victory_walk",
        victoryStory: this.victoryStoryText,
        victoryCollected: this.victoryCollected,
        victoryTotal: this.victoryDrops.length || 6,
        magnetTimer: this.magnetTimer,
        magnetDuration: this.getMagnetDuration(),
        boostTimer: this.boostTimer,
        boostDuration: this.getBoostDuration(),
        hasBubbleShield: this.hasBubbleShield,
        hasCheckpoint: !!this.checkpoint,
      });
    }

    // ==================== Rendering ====================
    render() {
      const ctx = this.ctx;
      const w = this.viewportW;
      const h = this.viewportH;
      const s = this.cameraScale;
      const gy = this.groundScreenY;
      const px = this.playerScreenX;
      // Constrain only the sprite on narrow screens. Attack physics stay unchanged.
      const margin = (this.relay ? 73 : 70 + 5 * (this.bossPhase - 1)) * s;
      const bx = Math.max(margin, Math.min(w - margin, this.bossScreenX + this.bossKnockX));
      const now = performance.now() * 0.001;
      const parallax = this.reducedMotion ? 0 : this.distance;

      ctx.save();
      ctx.scale(this.dpr, this.dpr);

      if (this.shake > 0 && !this.reducedMotion) {
        const mag = this.shake * 9;
        ctx.translate((Math.random() - 0.5) * mag, (Math.random() - 0.5) * mag);
      }

      // Full-screen seamless multi-layer parallax scrolling background (zero rectangular blocks!)
      drawSeamlessParallaxBg(ctx, w, h, gy, s, parallax, this.bossPhase, this.reducedMotion ? 0 : now, this.assets);

      this.drawBalloon(ctx, w, gy);

      // Flying birds
      ctx.strokeStyle = this.bossPhase === 3 ? "#FFF4D6" : "#15364A";
      ctx.lineWidth = 2.2;
      for (const b of this.birds) {
        const wing = Math.sin(now * 9 + b.flapOffset) * 7 * b.scale;
        ctx.beginPath();
        ctx.moveTo(b.x - 10 * b.scale, b.y + wing);
        ctx.quadraticCurveTo(b.x - 4 * b.scale, b.y - 5 * b.scale, b.x, b.y);
        ctx.quadraticCurveTo(b.x + 4 * b.scale, b.y - 5 * b.scale, b.x + 10 * b.scale, b.y + wing);
        ctx.stroke();
      }

      drawWaterfront(ctx, w, h, gy, s, parallax, this.bossPhase, this.assets.quay);
      if (!this.reducedMotion) this.drawTide(ctx, w, h, gy, s);

      // Subtle golden chevron speed-lane along runway deck while boosting
      if ((this.boostTimer > 0 || this.padBoostTimer > 0) && !this.reducedMotion) {
        const laneY = gy + 4 * s;
        const step = 88 * s;
        const off = ((this.distance * s * 1.2) % step + step) % step;
        ctx.save();
        ctx.strokeStyle = this.boostTimer > 0 ? "rgba(255, 236, 102, 0.52)" : "rgba(105, 224, 247, 0.46)";
        ctx.lineWidth = 2.8 * s;
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        for (let cx = -off - step; cx < w + step; cx += step) {
          ctx.beginPath();
          ctx.moveTo(cx - 7 * s, laneY - 5.5 * s);
          ctx.lineTo(cx + 6 * s, laneY);
          ctx.lineTo(cx - 7 * s, laneY + 5.5 * s);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Ground speed-boost chevron pads (Ref 2 天天酷跑 style!)
      for (const sp of this.speedPads) {
        const sx = px + sp.x * s;
        const pw = (sp.w || 148) * s;
        ctx.save();
        ctx.fillStyle = sp.used ? "rgba(18, 92, 114, 0.55)" : "rgba(28, 62, 104, 0.84)";
        ctx.strokeStyle = "#FFF6D6";
        ctx.lineWidth = 2.2 * s;
        ctx.beginPath();
        ctx.roundRect(sx - pw / 2, gy - 8 * s, pw, 18 * s, 6 * s);
        ctx.fill(); ctx.stroke();
        ctx.strokeStyle = sp.used ? "#8BD3BB" : "#FFD454";
        ctx.lineWidth = 3.5 * s;
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        const pulse = (Math.sin(now * 10) + 1) * 0.5;
        ctx.globalAlpha = sp.used ? 0.5 : (0.72 + pulse * 0.28);
        for (let i = 0; i < 4; i++) {
          const cx = sx - pw * 0.36 + i * pw * 0.24;
          ctx.beginPath();
          ctx.moveTo(cx - 6 * s, gy - 4 * s);
          ctx.lineTo(cx + 6 * s, gy + 1 * s);
          ctx.lineTo(cx - 6 * s, gy + 6 * s);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Slide skid marks on the 2.5D runway deck
      for (const mk of this.skidMarks) {
        ctx.save();
        ctx.globalAlpha = (mk.life / mk.maxLife) * 0.55;
        ctx.fillStyle = "#B8E4E0";
        ctx.beginPath();
        ctx.ellipse(mk.x, gy + 7 * s, 18 * s, 3.8 * s, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Drifting dandelion petals
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      for (const pt of this.petals) {
        ctx.beginPath(); ctx.arc(pt.x + Math.sin(pt.sway) * 6, pt.y, pt.size * 0.65, 0, Math.PI * 2); ctx.fill();
      }

      this.drawCompanion(ctx, px, gy, s);

      // Tutorial cues
      if (this.tutCue) this.drawTutorialCue(ctx, px, gy, s, this.tutCue.type);

      // Diagonal striped hazard warning lane
      if (this.activeWarning) this.drawWarning(ctx, px, bx, gy, s, this.activeWarning, now);

      // Draw behind pickups and moving projectiles to keep their lanes readable.
      if (this.mode !== "victory_walk") this.drawBoss(ctx, bx, gy - 90 * s, s, now);

      // Sound wave rings from flying megaphone
      for (const sr of this.soundRings) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, sr.life / sr.maxLife);
        ctx.strokeStyle = "#E95530";
        ctx.lineWidth = 3.5 * s;
        ctx.beginPath();
        ctx.arc(sr.x, sr.y, sr.r, Math.PI * 0.6, Math.PI * 1.4);
        ctx.stroke();
        ctx.restore();
      }

      // Magnet electric lightning arcs!
      for (const arc of this.magnetArcs) {
        this.drawLightningArc(ctx, px, gy - (this.playerY + 34) * s, arc.x2, arc.y2, s);
      }

      // Job-specific sprites.
      for (const ob of this.obstacles) this.drawObstacle(ctx, px + ob.x * s, gy, s, ob);
      for (const it of this.items) if (!it.collected) this.drawItemSticker(ctx, px + it.x * s, gy - it.y * s, s, it.seg);
      for (const hl of this.heals) if (!hl.collected) this.drawHealCard(ctx, px + hl.x * s, gy - hl.y * s, s);
      for (const pw of this.powerups) if (!pw.collected) this.drawPowerup(ctx, px + pw.x * s, gy - pw.y * s, s, pw.type);
      for (const a of this.attacks) if (!a.resolved && !(a.delay > 0)) this.drawAttack(ctx, px, gy, s, a, now);

      // Dropped story skill loot stickers during victory_walk!
      if (this.mode === "victory_walk") {
        for (const drop of this.victoryDrops) {
          if (drop.collected) continue;
          const img = this.assets[drop.item.code];
          ctx.save();
          // Golden glowing ground pedestal
          ctx.fillStyle = "rgba(255, 212, 84, 0.35)";
          ctx.beginPath();
          ctx.ellipse(drop.x, this.groundScreenY + 2, 26 * s, 7 * s, 0, 0, Math.PI * 2);
          ctx.fill();
          if (img) {
            const sz = 58 * Math.max(0.88, s);
            const bob = drop.landed ? Math.sin(now * 6 + drop.idx) * 5 : 0;
            const tw = img.width >= img.height ? sz : sz * (img.width / img.height);
            const th = img.height > img.width ? sz : sz * (img.height / img.width);
            ctx.drawImage(img, drop.x - tw / 2, drop.y - th / 2 + bob, tw, th);
          }
          if (drop.landed) {
            ctx.font = `800 ${Math.round(11.5 * Math.max(0.88, s))}px "Microsoft YaHei", Arial, sans-serif`;
            ctx.textAlign = "center";
            ctx.strokeStyle = "#15364A"; ctx.lineWidth = 3.5;
            ctx.strokeText(drop.item.shortName, drop.x, drop.y + 34 * Math.max(0.88, s));
            ctx.fillStyle = "#FFF4D6";
            ctx.fillText(drop.item.shortName, drop.x, drop.y + 34 * Math.max(0.88, s));
          }
          ctx.restore();
        }
      }

      // Edge-band boost speed lines strictly in top sky / lower water edges (keeps middle action lane crystal clear!)
      if ((this.boostTimer > 0 || this.padBoostTimer > 0) && !this.reducedMotion) {
        ctx.save();
        ctx.lineCap = "round";
        const lineCount = this.boostTimer > 0 ? 6 : 4;
        const skyMin = 28;
        const skyMax = Math.max(skyMin + 24, gy * 0.30);
        const lowMin = gy + 26 * s;
        const lowMax = Math.max(lowMin + 20, h - 18);
        for (let i = 0; i < lineCount; i++) {
          const inSky = i % 2 === 0;
          const k = Math.floor(i / 2) / Math.max(1, Math.ceil(lineCount / 2) - 1);
          const ly = inSky
            ? skyMin + (skyMax - skyMin) * ((k + 0.18) % 1)
            : lowMin + (lowMax - lowMin) * ((k + 0.25) % 1);
          const lx = w - ((now * (this.boostTimer > 0 ? 980 : 760) + i * 290) % (w + 220));
          ctx.lineWidth = (i % 3 === 0 ? 2.4 : 1.8) * s;
          ctx.strokeStyle = i % 3 === 0 ? "rgba(255, 255, 255, 0.44)"
            : i % 3 === 1 ? "rgba(255, 232, 102, 0.38)"
            : "rgba(105, 224, 247, 0.36)";
          ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + (64 + (i % 3) * 24) * s, ly); ctx.stroke();
        }
        ctx.restore();
      }
      // Rainbow / cyan-gold boost portal ring expanding around Xiaoman on pickup (Ref 2)
      if (this.portalRingTimer > 0 && !this.reducedMotion) {
        const pf = 1 - this.portalRingTimer / 0.45;
        ctx.save();
        ctx.translate(px, gy - (this.playerY + 42) * s);
        ctx.globalAlpha = Math.max(0, 1 - pf);
        const rx = (18 + pf * 32) * s;
        const ry = (54 + pf * 48) * s;
        const pg = ctx.createLinearGradient(-rx, -ry, rx, ry);
        pg.addColorStop(0, "#FFE866");
        pg.addColorStop(0.5, "#69E0F7");
        pg.addColorStop(1, "#FF6B6B");
        ctx.strokeStyle = pg;
        ctx.lineWidth = (8 - pf * 4) * s;
        ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
      for (const tr of this.boostTrail) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, (tr.life / 0.20) * 0.22);
        const gGrad = ctx.createRadialGradient(tr.x, tr.y - 34 * s, 3, tr.x, tr.y - 34 * s, 22 * s);
        gGrad.addColorStop(0, "#FFE866");
        gGrad.addColorStop(0.55, "#69E0F7");
        gGrad.addColorStop(1, "rgba(105,224,247,0)");
        ctx.fillStyle = gGrad;
        ctx.beginPath(); ctx.arc(tr.x, tr.y - 34 * s, 22 * s, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }

      // Hero 小满 (walks rightward during victory_walk!) & Boss 墨团怪
      const drawPx = this.mode === "victory_walk" ? px + this.victoryPlayerOffsetX : px;
      this.drawPlayer(ctx, drawPx, gy - this.playerY * s, s, now);

      // Paper airplanes with bold glowing golden curved throw arc (Ref 5!)
      for (const pl of this.planes) {
        if (pl.trail.length > 1) {
          ctx.save();
          ctx.strokeStyle = pl.boosted ? "#69E0F7" : this.bossPhase === 3 ? "#E0AAFF" : "#FFD454";
          ctx.lineWidth = (pl.boosted ? 6.5 : 5.5) * s;
          ctx.lineCap = "round";
          ctx.globalAlpha = pl.boosted ? 0.72 : 0.75;
          ctx.beginPath();
          pl.trail.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(pt.x, pt.y);
            else ctx.lineTo(pt.x, pt.y);
          });
          ctx.stroke();
          ctx.strokeStyle = "#FFF9D6";
          ctx.lineWidth = (pl.boosted ? 3.5 : 2.2) * s;
          ctx.stroke();
          ctx.restore();
        }
        const pRatio = Math.min(1, pl.t / PLANE_FLIGHT);
        const ax = pl.startX + (bx - pl.startX) * pRatio;
        const ay = pl.startY + (gy - 88 * s - pl.startY) * pRatio - Math.sin(pRatio * Math.PI) * 44 * s;
        this.drawPaperPlane(ctx, ax, ay, s, bx < pl.startX);
      }

      // Flying collected icons arcing cleanly to the top collection slot (0.35s ease-out Bezier)
      for (const fp of this.flyingPickups) {
        const img = this.assets[fp.code];
        if (!img) continue;
        const p = Math.min(1, fp.t / fp.dur);
        const u = 1 - Math.pow(1 - p, 2);
        const inv = 1 - u;
        const fx = inv * inv * fp.startX + 2 * inv * u * fp.ctrlX + u * u * fp.targetX;
        const fy = inv * inv * fp.startY + 2 * inv * u * fp.ctrlY + u * u * fp.targetY;
        const sz = (46 - 18 * u) * Math.max(0.85, s);
        const tw = img.width >= img.height ? sz : sz * (img.width / img.height);
        const th = img.height > img.width ? sz : sz * (img.height / img.width);
        ctx.save();
        ctx.globalAlpha = 0.38 * (1 - u * 0.4);
        ctx.fillStyle = fp.boosted ? "#69E0F7" : "#FFE866";
        ctx.beginPath(); ctx.arc(fx, fy, sz * 0.62, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
        ctx.drawImage(img, fx - tw / 2, fy - th / 2, tw, th);
        ctx.restore();
      }

      // Shockwaves
      for (const sw of this.shockwaves) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, sw.life / sw.maxLife);
        ctx.strokeStyle = sw.color; ctx.lineWidth = 4.5 * s;
        ctx.beginPath(); ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }

      // Floating texts (with pop scale for merged Boss damage numbers)
      for (const ft of this.floatTexts) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, ft.life / 0.35));
        const popScale = ft.pop > 0 ? 1 + (ft.pop / 0.16) * 0.22 : 1;
        ctx.translate(ft.sx, ft.sy);
        if (popScale !== 1) ctx.scale(popScale, popScale);
        ctx.font = `900 ${Math.round(ft.size * Math.max(0.88, s))}px "Microsoft YaHei", Arial, sans-serif`;
        ctx.textAlign = "center";
        ctx.strokeStyle = "#15364A"; ctx.lineWidth = 4.5;
        ctx.strokeText(ft.text, 0, 0);
        ctx.fillStyle = ft.color;
        ctx.fillText(ft.text, 0, 0);
        ctx.restore();
      }

      // Particles (ink / dust / confetti / 4-point golden stars!)
      for (const pt of this.particles) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
        ctx.translate(pt.x, pt.y);
        ctx.rotate(pt.rot);
        ctx.fillStyle = pt.color;
        if (pt.kind === "confetti") ctx.fillRect(-pt.size / 2, -pt.size / 3, pt.size, pt.size * 0.66);
        else if (pt.kind === "star") this.drawStar4(ctx, pt.size);
        else { ctx.beginPath(); ctx.arc(0, 0, pt.size / 2, 0, Math.PI * 2); ctx.fill(); }
        ctx.restore();
      }

      ctx.restore();
    }

    drawBalloon(ctx, w, gy) {
      if (gy < 260) return;
      const t = this.reducedMotion ? 0 : this.time;
      const height = Math.min(112, gy * .153);
      const x = w * (.5 + .325 * Math.sin(2.55 + t*.069));
      const y = gy * (gy < 355 ? .389 : .334) + Math.sin(t * 1.4) * height * .075;
      ctx.save();
      ctx.translate(x,y);
      ctx.rotate(Math.sin(t*1.35)*.077);
      ctx.globalAlpha = this.bossPhase === 3 ? .62 : .89;
      ctx.drawImage(this.scenery.balloon,-height*.38,-height*.5,height*.76,height);
      ctx.restore();
    }

    drawCompanion(ctx, px, gy, s) {
      const t = this.time + (this.victoryWalkTimer || 0);
      const sliding = this.slideTimer > 0;
      const collected = t - this.lastPickup;
      const happy = !this.reducedMotion && collected < .64;
      const x = Math.max(24*s, px - 67*s) + (this.mode === "victory_walk" ? this.victoryPlayerOffsetX : 0);
      const hop = this.reducedMotion || sliding ? 0 : this.companionY +
        Math.abs(Math.sin(t*6.2))*8 + (happy ? 18*Math.sin(collected*4.9) : 0);
      const y = gy - (hop+4)*s;
      ctx.save();
      ctx.fillStyle = "#55473248";
      ctx.beginPath();
      ctx.ellipse(x,gy-4*s,15*s,3.5*s,0,0,Math.PI*2);
      ctx.fill();
      const sprite = sliding ? this.scenery.duck : this.scenery.bunny;
      const size = this.viewportW < 360 ? s * .8 : s;
      ctx.drawImage(sprite,x-21*size,y-46*size,42*size,46*size);
      if (happy) {
        ctx.fillStyle = "#ffbf19";
        ctx.translate(x, y - (55+collected*18)*s);
        ctx.globalAlpha = Math.min(1,(.64-collected)*5);
        this.drawStar4(ctx,7*s);
      }
      ctx.restore();
      if (this.pickupChain < 2 || collected > 1.25 || this.mode !== "running" || this.swapBannerTimer > 0) return;
      const wide = this.viewportW > 520;
      const text = "连收 ×" + this.pickupChain;
      ctx.save();
      ctx.globalAlpha = Math.min(1, (1.25-collected)*5);
      const yOffset = this.magnetTimer > 0 || this.hasBubbleShield || this.boostTimer > 0 ? 36 : 0;
      ctx.translate(wide ? 72 : 61, (this.layout === "tall" ? 150 : this.viewportH < 520 ? 92 : 108) + yOffset);
      ctx.rotate(-.07);
      ctx.font = '900 ' + (wide ? 22 : 16) + 'px "Microsoft YaHei",sans-serif';
      ctx.textAlign = "center"; ctx.lineJoin = "round";
      ctx.lineWidth = 5; ctx.strokeStyle = "#173b50"; ctx.fillStyle = "#ffda40";
      ctx.strokeText(text,0,0); ctx.fillText(text,0,0);
      ctx.restore();
    }

    drawTide(ctx, w, h, gy, s) {
      const bottom = gy + Math.round(21*s);
      const line = bottom + (h-bottom)*.575;
      const water = h-line;
      const t = this.time;
      ctx.save();
      ctx.lineCap = "round";
      ctx.strokeStyle = "#f3ffff";
      // Foam travels more slowly than the quay. Keep effects below the action.
      ctx.lineWidth = 1.65;
      for (let i=0;i<10;i++) {
        const x = (w+80) - ((i+.13)*(w+130)/10 + this.distance*s*.31)%(w+130);
        ctx.globalAlpha = .46 + .34*Math.sin(t*3+i*7);
        const y = line + water*(.09 + .17*(i%5));
        ctx.beginPath();
        ctx.moveTo(x-14,y);
        ctx.quadraticCurveTo(x,y+Math.sin(i+t*4)*3,x+14,y);
        ctx.stroke();
      }
      if (this.splashAge < .6) {
        const f = this.splashAge/.6;
        // Keep the landing response clear of either thumb zone.
        const x = Math.max(this.splashFrom*w, Math.min(154,w*.39)) - f*23*s;
        const y = line+water*.2;
        ctx.globalAlpha = 1-f;
        ctx.lineWidth = 2.5*s;
        ctx.beginPath();
        ctx.ellipse(x,y,(12+f*56)*s,3+f*6,0,0,Math.PI*2);
        ctx.stroke();
        ctx.fillStyle = "#e3ffff";
        ctx.beginPath();
        for (let i=-4;i<=4;i++) {
          const dx = x+i*f*15*s;
          const dy = y-4*f*(1-f)*(21+4*(i%3)+11*Math.cos(i))*s;
          ctx.moveTo(dx+3,dy); ctx.arc(dx,dy,3*s*(1-f*.7),0,Math.PI*2);
        }
        ctx.fill();
      }
      if (this.fishAge < .85) {
        const f = this.fishAge/.85;
        const x = this.fishFrom*w + f*Math.min(150,w*.32);
        const lift = Math.min(62*s, (line-bottom)*.83);
        const y = line+10 - 4*lift*f*(1-f);
        ctx.globalAlpha = Math.min(1,8*f,8*(1-f));
        ctx.translate(x,y);
        ctx.rotate(Math.atan((2*f-1)*1.75));
        ctx.drawImage(this.scenery.fish,-23*s,-15*s,46*s,30*s);
      }
      ctx.restore();
    }

    drawStar4(ctx, sz) {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const r = i % 2 === 0 ? sz : sz * 0.32;
        const a = (i * Math.PI) / 4;
        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fill();
    }

    drawLightningArc(ctx, x1, y1, x2, y2, s) {
      ctx.save();
      ctx.strokeStyle = "#5BBFDC";
      ctx.lineWidth = 3 * s;
      ctx.shadowColor = "#E0FBFC";
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      const steps = 4;
      for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const jx = x1 + (x2 - x1) * t + (Math.random() - 0.5) * 16 * s;
        const jy = y1 + (y2 - y1) * t + (Math.random() - 0.5) * 16 * s;
        ctx.lineTo(jx, jy);
      }
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();
    }

    drawWarning(ctx, px, bx, gy, s, warn, now) {
      // Sample the exact curved trajectory of the incoming Boss attack!
      const mock = { pattern: warn.pattern || "wave", startLogicX: warn.startLogicX || (bx - px) / s, phase: warn.phase || 0 };
      const maxP = warn.pattern === "boomerang" ? 1.8 : 1.15;
      ctx.save();
      ctx.strokeStyle = "rgba(233, 85, 48, 0.25)";
      ctx.lineWidth = 18 * s;
      ctx.lineCap = "round";
      ctx.beginPath();
      for (let i = 0; i <= 28; i++) {
        const p = (i / 28) * maxP;
        const pos = this.evalAttackPos(mock, p);
        const sx = px + pos.x * s;
        const sy = gy - pos.y * s;
        if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      }
      ctx.stroke();

      // Animated dashed prediction curve
      ctx.strokeStyle = "#E95530";
      ctx.lineWidth = 3.2 * s;
      ctx.setLineDash([10 * s, 7 * s]);
      ctx.lineDashOffset = -now * 90;
      ctx.beginPath();
      for (let i = 0; i <= 28; i++) {
        const p = (i / 28) * maxP;
        const pos = this.evalAttackPos(mock, p);
        const sx = px + pos.x * s;
        const sy = gy - pos.y * s;
        if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Target marker & crisp dodge advice at x=player
      const crossPos = this.evalAttackPos(mock, 1.0);
      const cy = gy - crossPos.y * s;
      ctx.fillStyle = "#FFD454";
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(px, cy, 8 * s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

      // Pure-warning launch telegraph pulsing ring at Boss launch hand!
      if (warn.delayLeft && warn.delayLeft > 0) {
        const launchPos = this.evalAttackPos(mock, 0);
        const lx = px + launchPos.x * s;
        const ly = gy - launchPos.y * s;
        const pulse = 1 + (warn.delayLeft / ATTACK_LAUNCH_DELAY) * 1.4;
        ctx.strokeStyle = "#FFD454";
        ctx.lineWidth = 3.5 * s;
        ctx.beginPath(); ctx.arc(lx, ly, 16 * s * pulse, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = "rgba(233, 85, 48, 0.38)";
        ctx.beginPath(); ctx.arc(lx, ly, 14 * s, 0, Math.PI * 2); ctx.fill();
      }

      if (warn.advice) {
        ctx.font = `900 ${Math.round(14 * Math.max(0.9, s))}px "Microsoft YaHei", Arial, sans-serif`;
        ctx.textAlign = "center";
        ctx.strokeStyle = "#15364A"; ctx.lineWidth = 4.2;
        const advX = Math.max(54, Math.min(this.viewportW - 54, px + (warn.side === "left" ? -56 : 112) * s));
        const advY = Math.max(82, Math.min(gy - 138 * s, cy - 42 * s));
        ctx.strokeText(warn.advice, advX, advY);
        ctx.fillStyle = "#FFD454";
        ctx.fillText(warn.advice, advX, advY);
      }
      ctx.restore();
    }

    drawTutorialCue(ctx, px, gy, s, type) {
      ctx.save();
      if (type === "jump_arc") {
        ctx.strokeStyle = "#FFF4D6"; ctx.lineWidth = 3; ctx.setLineDash([7 * s, 7 * s]);
        ctx.beginPath(); ctx.moveTo(px + 10 * s, gy - 10 * s);
        ctx.quadraticCurveTo(px + 72 * s, gy - 115 * s, px + 145 * s, gy - 10 * s); ctx.stroke();
      } else if (type === "safe_feet") {
        ctx.fillStyle = "rgba(8, 104, 94, 0.35)";
        ctx.fillRect(px - 20 * s, gy - 14 * s, 140 * s, 12 * s);
        ctx.fillStyle = "#FFF4D6";
        for (let i = 0; i < 4; i++) {
          ctx.beginPath(); ctx.ellipse(px + 12 * s + i * 32 * s, gy - 8 * s, 7 * s, 3.5 * s, 0, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.restore();
    }

    drawPlayer(ctx, x, y, s, now) {
      ctx.save();
      ctx.translate(x, y);

      // Ground contact shadow stays anchored on the ground deck and shrinks dynamically with jump height
      const shadowScale = Math.max(0.42, 1 - this.playerY / 230);
      const shadowW = (this.slideTimer > 0 ? 32 : 23) * s * shadowScale;
      ctx.fillStyle = `rgba(21,54,74,${(0.24 * shadowScale).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(0, this.playerY * s + 2, shadowW, 5.8 * s * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();

      // Magnet aura ring
      if (this.magnetTimer > 0) {
        const pulse = (now * 3) % 1;
        ctx.strokeStyle = `rgba(91, 191, 220, ${0.85 - pulse * 0.65})`;
        ctx.lineWidth = 3.5 * s;
        ctx.beginPath(); ctx.arc(0, -34 * s, (34 + pulse * 40) * s, 0, Math.PI * 2); ctx.stroke();
      }

      // Glossy Bubble Shield sticker
      if (this.hasBubbleShield) {
        if (this.assets.powerShield) {
          ctx.save(); ctx.globalAlpha = 0.52;
          ctx.drawImage(this.assets.powerShield, -44 * s, -78 * s, 88 * s, 88 * s);
          ctx.restore();
        } else {
          ctx.fillStyle = "rgba(139, 211, 187, 0.28)"; ctx.strokeStyle = "#8BD3BB"; ctx.lineWidth = 2.8 * s;
          ctx.beginPath(); ctx.arc(0, -34 * s, 40 * s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
      }

      // Speed dash wind lines
      if (this.dashWindTimer > 0 || this.formation === "swapped") {
        ctx.strokeStyle = "rgba(255, 244, 214, 0.85)"; ctx.lineWidth = 2.5 * s;
        ctx.beginPath();
        ctx.moveTo(-34 * s, -48 * s); ctx.lineTo(-68 * s, -48 * s);
        ctx.moveTo(-30 * s, -26 * s); ctx.lineTo(-76 * s, -26 * s);
        ctx.stroke();
      }

      if (this.invincible > 0 && Math.floor(this.invincible * 12) % 2 === 0) ctx.globalAlpha = 0.45;

      // Uniform reference height keeps Xiaoman's head size 100% consistent across Run, Jump, and Slide!
      const HERO_REF_H = 244;
      const baseScale = (94 * s) / HERO_REF_H;

      // 1. Hand-drawn dynamic 2-frame low ground SLIDE (replaces geometric cardboard figure!)
      if (this.slideTimer > 0) {
        const slideImg = (!this.reducedMotion && Math.floor(this.slideDuration / 0.095) % 2 === 1)
          ? (this.assets.heroSlide2 || this.assets.heroSlide1)
          : (this.assets.heroSlide1 || this.assets.heroSlide2);
        // Low-height cyan slipstream lines behind scarf showing clear duck corridor
        ctx.strokeStyle = "rgba(139, 232, 255, 0.82)";
        ctx.lineWidth = 2.8 * s;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(-30 * s, -34 * s); ctx.lineTo(-72 * s, -34 * s);
        ctx.moveTo(-22 * s, -20 * s); ctx.lineTo(-60 * s, -20 * s);
        ctx.moveTo(-32 * s, -6 * s); ctx.lineTo(-78 * s, -6 * s);
        ctx.stroke();
        if (slideImg) {
          const easeIn = Math.min(1, this.slideDuration / 0.065);
          const slideTilt = -0.20 * easeIn;
          const sc = baseScale * 0.90;
          const tw = slideImg.width * sc;
          const th = slideImg.height * sc;
          ctx.translate(0, 3 * s);
          ctx.rotate(slideTilt);
          ctx.scale(this.squashX, this.squashY);
          ctx.drawImage(slideImg, -tw * 0.48, -th + 3 * s, tw, th);
        } else {
          this.drawHeroSlide25D(ctx, s, now);
        }
        ctx.restore();
        return;
      }

      // 2. Select dynamic sprite & stride-synced physics across Stumble / Jump 3-phase / 4-beat Run Cycle
      let img = null;
      let bobY = 0;
      let strideLean = 0;
      if (this.stumbleTimer > 0) {
        img = this.assets.heroStumble;
      } else if (!this.onGround) {
        if (this.airFlipTimer > 0) {
          img = this.assets.heroJump;
        } else if (this.playerVy > 115) {
          img = this.assets.heroJumpRise || this.assets.heroJump;
        } else if (this.playerVy < -115) {
          img = this.assets.heroJumpFall || this.assets.heroJump;
        } else {
          img = this.assets.heroJump;
        }
      } else {
        const runStep = Math.floor(this.distance / 28) % 4;
        const cycle = [this.assets.heroRun1, this.assets.heroRun2, this.assets.heroRun3 || this.assets.heroRun1, this.assets.heroRun2];
        img = cycle[runStep] || this.assets.heroRun1;
        if (!this.reducedMotion) {
          bobY = [-4.5, 1.0, -3.0, 1.0][runStep] * s;
          strideLean = [0.04, 0.0, 0.06, 0.015][runStep] + (this.boostTimer > 0 ? 0.065 : 0);
        }
      }

      ctx.translate(0, bobY);

      if (img) {
        const tw = img.width * baseScale;
        const th = img.height * baseScale;
        if (!this.onGround) {
          // Rotate around center of mass (torso) instead of feet so jumps & double-jump flips feel truly airborne!
          const pivotY = -th * 0.48;
          ctx.translate(0, pivotY);
          ctx.rotate(this.visualTilt + this.airFlipAngle);
          ctx.scale(this.squashX, this.squashY);
          ctx.drawImage(img, -tw * 0.50, -th * 0.52 + 4 * s, tw, th);
        } else {
          ctx.rotate(this.visualTilt + strideLean);
          ctx.scale(this.squashX, this.squashY);
          ctx.drawImage(img, -tw * 0.50, -th + 6 * s, tw, th);
        }
      } else {
        ctx.fillStyle = "#E95530";
        ctx.fillRect(-14 * s, -54 * s, 28 * s, 54 * s);
      }
      ctx.restore();
    }

    drawHeroSlide25D(ctx, s, now) {
      // Drawn in local player coords (0,0) = feet on ground deck; low total height ~36px
      ctx.save();
      const wave = Math.sin(now * 26);

      // Ground skid aura & low-height cyan slipstream showing safe duck corridor
      ctx.strokeStyle = "rgba(139, 232, 255, 0.85)";
      ctx.lineWidth = 3 * s;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-26 * s, -34 * s); ctx.lineTo(-68 * s, -34 * s);
      ctx.moveTo(-14 * s, -22 * s); ctx.lineTo(-54 * s, -22 * s);
      ctx.moveTo(-30 * s, -6 * s); ctx.lineTo(-76 * s, -6 * s);
      ctx.stroke();

      // Rear bent leg (hugging grass, shaded cool teal-navy)
      ctx.fillStyle = "#1E4B63";
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2.4 * s;
      ctx.beginPath();
      ctx.roundRect(-22 * s, -15 * s, 24 * s, 11 * s, 5 * s);
      ctx.fill(); ctx.stroke();
      // Back boot
      ctx.fillStyle = "#7D4826";
      ctx.beginPath();
      ctx.roundRect(-28 * s, -12 * s, 11 * s, 9 * s, 4 * s);
      ctx.fill(); ctx.stroke();

      // Flowing multi-segment red scarf streaming behind in wind
      ctx.fillStyle = "#E63946";
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2 * s;
      ctx.beginPath();
      ctx.moveTo(-12 * s, -24 * s);
      ctx.quadraticCurveTo(-30 * s, -29 * s + wave * 3.5 * s, -48 * s, -21 * s - wave * 3 * s);
      ctx.lineTo(-46 * s, -13 * s - wave * 2.5 * s);
      ctx.quadraticCurveTo(-28 * s, -20 * s + wave * 2.5 * s, -10 * s, -17 * s);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      // Scarf top highlight stripe
      ctx.strokeStyle = "#FF8FA3";
      ctx.lineWidth = 1.6 * s;
      ctx.beginPath();
      ctx.moveTo(-14 * s, -22 * s);
      ctx.quadraticCurveTo(-30 * s, -26 * s + wave * 3 * s, -44 * s, -19 * s - wave * 2.5 * s);
      ctx.stroke();

      // 2.5D rounded sunny-yellow backpack sitting low behind torso
      ctx.fillStyle = "#D69E1F";
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2.4 * s;
      ctx.beginPath();
      ctx.roundRect(-30 * s, -34 * s, 18 * s, 20 * s, 6 * s);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#FFD454";
      ctx.beginPath();
      ctx.roundRect(-27 * s, -33 * s, 13 * s, 16 * s, 5 * s);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.beginPath();
      ctx.roundRect(-25 * s, -31 * s, 9 * s, 4 * s, 2 * s);
      ctx.fill();

      // Extended front sliding leg (bright cream/teal pants + forward shoe kicking sparks)
      const legG = ctx.createLinearGradient(0, -14 * s, 0, -2 * s);
      legG.addColorStop(0, "#46A0B8");
      legG.addColorStop(1, "#1D5A70");
      ctx.fillStyle = legG;
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2.4 * s;
      ctx.beginPath();
      ctx.moveTo(-4 * s, -15 * s);
      ctx.lineTo(29 * s, -10 * s);
      ctx.lineTo(27 * s, -1 * s);
      ctx.lineTo(-4 * s, -5 * s);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      // Warm rim on extended knee
      ctx.strokeStyle = "rgba(255,244,214,0.55)";
      ctx.lineWidth = 1.6 * s;
      ctx.beginPath(); ctx.moveTo(0, -13.5 * s); ctx.lineTo(26 * s, -9.2 * s); ctx.stroke();
      // Front running boot + sole glow
      ctx.fillStyle = "#E95530";
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2.3 * s;
      ctx.beginPath();
      ctx.roundRect(24 * s, -14 * s, 14 * s, 13 * s, 5 * s);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#FFF4D6";
      ctx.fillRect(35 * s, -12 * s, 3 * s, 9 * s);

      // Torso leaned back low (coral-orange jacket with 2.5D top warm rim & deep underside shadow)
      const coatG = ctx.createLinearGradient(-16 * s, -32 * s, 6 * s, -12 * s);
      coatG.addColorStop(0, "#FF7A52");
      coatG.addColorStop(0.55, "#E95530");
      coatG.addColorStop(1, "#B63517");
      ctx.fillStyle = coatG;
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2.5 * s;
      ctx.beginPath();
      ctx.roundRect(-18 * s, -28 * s, 26 * s, 16 * s, 7 * s);
      ctx.fill(); ctx.stroke();
      // Jacket collar & strap highlight
      ctx.strokeStyle = "#FFD454";
      ctx.lineWidth = 2.6 * s;
      ctx.beginPath(); ctx.moveTo(-10 * s, -27 * s); ctx.lineTo(-4 * s, -14 * s); ctx.stroke();

      // Rear balance arm touching deck
      ctx.fillStyle = "#B63517";
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2 * s;
      ctx.beginPath();
      ctx.moveTo(-10 * s, -18 * s); ctx.lineTo(-18 * s, -5 * s); ctx.lineTo(-12 * s, -4 * s); ctx.lineTo(-4 * s, -16 * s);
      ctx.closePath(); ctx.fill(); ctx.stroke();

      // Front tucked arm
      ctx.fillStyle = "#E95530";
      ctx.beginPath();
      ctx.roundRect(-2 * s, -22 * s, 15 * s, 7.5 * s, 4 * s);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#FBD4B4";
      ctx.beginPath(); ctx.arc(13 * s, -18.5 * s, 4.2 * s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

      // Head leaned back & focused forward (warm skin + rosy cheek + bright eyes)
      ctx.save();
      ctx.translate(-5 * s, -34 * s);
      ctx.rotate(-0.18);
      ctx.fillStyle = "#FBD4B4";
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2.5 * s;
      ctx.beginPath(); ctx.arc(0, 0, 12.5 * s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      // Rosy cheek & determined smile
      ctx.fillStyle = "rgba(233, 85, 48, 0.35)";
      ctx.beginPath(); ctx.ellipse(5.5 * s, 3.5 * s, 3.2 * s, 2 * s, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#15364A";
      ctx.beginPath(); ctx.ellipse(6.5 * s, -1 * s, 2 * s, 2.6 * s, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath(); ctx.arc(7.1 * s, -1.8 * s, 0.9 * s, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#15364A"; ctx.lineWidth = 1.6 * s;
      ctx.beginPath(); ctx.arc(5 * s, 4 * s, 2.8 * s, 0.15, Math.PI * 0.65); ctx.stroke();
      // Dark brown hair tuft
      ctx.fillStyle = "#4A2E20";
      ctx.beginPath(); ctx.arc(-4 * s, 1 * s, 9 * s, Math.PI * 0.45, Math.PI * 1.45); ctx.fill();
      // Iconic 2.5D orange explorer cap + paper-plane emblem + glossy visor
      const capG = ctx.createLinearGradient(-12 * s, -15 * s, 12 * s, -3 * s);
      capG.addColorStop(0, "#FF8A65");
      capG.addColorStop(0.6, "#E95530");
      capG.addColorStop(1, "#B63517");
      ctx.fillStyle = capG;
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2.3 * s;
      ctx.beginPath(); ctx.arc(-1 * s, -4 * s, 12.2 * s, Math.PI * 0.95, Math.PI * 2.08); ctx.closePath();
      ctx.fill(); ctx.stroke();
      // Cap visor pointing right
      ctx.fillStyle = "#C6401E";
      ctx.beginPath();
      ctx.moveTo(7 * s, -6 * s); ctx.lineTo(18 * s, -4 * s); ctx.quadraticCurveTo(16 * s, -1 * s, 7 * s, -2 * s);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      // Crisp tiny white paper plane patch on cap side
      ctx.fillStyle = "#FFF4D6";
      ctx.beginPath();
      ctx.moveTo(-2 * s, -11 * s); ctx.lineTo(6 * s, -9 * s); ctx.lineTo(-1 * s, -6.5 * s); ctx.lineTo(0.5 * s, -9 * s);
      ctx.closePath(); ctx.fill();
      ctx.restore();

      ctx.restore();
    }

    drawBoss(ctx, x, y, s, now) {
      if (this.bossState === "disperse") return;
      ctx.save();
      const floatY = this.reducedMotion ? 0 : Math.sin(now * 3.4) * 5 * s;
      const palette = PHASE_PAINT[this.bossPhase - 1];
      const entering = this.reducedMotion ? 0 : this.entryTime / .46;
      const phaseScale = this.relay ? this.boss.size * (1 - .3 * entering) : 1 + .065 * (this.bossPhase - 1);
      const radius = 65 * s * phaseScale;
      ctx.translate(x, y + floatY);
      ctx.globalAlpha = this.bossHideTimer > 0 ? .35 : 1;
      const charge = this.bossState === "charge";
      if (charge || (!this.relay && this.bossPhase === 3)) {
        const shielded = !this.relay && this.bossPhase === 3;
        const spin = this.reducedMotion ? 0 : now;
        ctx.save();
        ctx.rotate(spin * 1.35);
        ctx.beginPath(); ctx.arc(0, 0, radius + s * (3 + Math.sin(spin * 9) * 2), 0, Math.PI * 2);
        ctx.strokeStyle = "#fffae8"; ctx.lineWidth = 6 * s; ctx.stroke();
        ctx.lineWidth = 3.5 * s; ctx.strokeStyle = shielded ? palette[1] : "#ff6741"; ctx.stroke();
        if (shielded) {
          ctx.setLineDash([13 * s, 9 * s]);
          ctx.strokeStyle = "#ffe98a"; ctx.lineWidth = 2.5 * s;
          ctx.beginPath(); ctx.arc(0, 0, radius + 9 * s, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.restore();
      }
      const hitScale = this.bossState === "hit" ? 0.89 : this.bossState === "charge" ? 1.08 : 1.0;
      ctx.scale(phaseScale * hitScale, phaseScale * hitScale);

      let img = this.assets.bossIdle;
      if (this.bossHitFlash > 0 || this.bossState === "hit") img = this.assets.bossHit;
      else if (this.bossState === "charge" || this.bossPhase === 3) img = this.assets.bossCharge;

      if (this.boss.id !== "ink") img = this.assets[this.boss.id];
      if (img) {
        const tw = 130 * s;
        const th = tw * (img.height / img.width);
        // Flip to face player when swapped to left!
        ctx.save();
        if (this.formation === "swapped") ctx.scale(-1, 1);
        ctx.drawImage(img, -tw / 2, -th / 2, tw, th);
        // Crisp white hit flash silhouette overlay
        if (this.bossHitFlash > 0) {
          this.flashCtx.clearRect(0, 0, 260, 240);
          this.flashCtx.globalCompositeOperation = "source-over";
          this.flashCtx.drawImage(img, 0, 0, 260, 240);
          this.flashCtx.globalCompositeOperation = "source-atop";
          this.flashCtx.fillStyle = "rgba(255,255,255,0.85)";
          this.flashCtx.fillRect(0, 0, 260, 240);
          ctx.drawImage(this.flashCanvas, -tw / 2, -th / 2, tw, th);
        }
        ctx.restore();
      }
      ctx.restore();

      // Bold glowing yellow hit circle around Boss on impact (Ref 5 concept!)
      if (this.bossHitRingTimer > 0 && !this.reducedMotion) {
        const hf = 1 - this.bossHitRingTimer / 0.36;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - hf * 0.85);
        ctx.strokeStyle = "#FFD454";
        ctx.lineWidth = (5.2 - hf * 2) * Math.max(0.85, s);
        ctx.beginPath(); ctx.arc(x, y + floatY, radius + (4 + hf * 17) * s, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }

      this.drawBossMeter(ctx, x, y + floatY * .4, s, palette);
    }

    drawBossMeter(ctx, x, y, s, palette) {
      const compact = this.viewportH < 370 || this.layout === "tall";
      const width = compact ? 108 : 140;
      const height = compact ? 10 : 13;
      const left = Math.round(Math.max(10, Math.min(this.viewportW - width - 10, x - width / 2)));
      const top = Math.max(this.layout === "tall" ? 150 : 70,
        Math.round(y - (this.relay ? 79 : 76 + (this.bossPhase - 1) * 6) * s - height));
      const hp = Math.max(0, this.bossHp - this.boss.floor);
      const filled = width * hp / this.boss.max;
      const trail = Math.min(width, width * (this.bossHpTrail - this.boss.floor) / this.boss.max);
      const flash = this.reducedMotion ? 0 : this.phaseFlare / .95;
      ctx.save();
      ctx.translate(left, top);
      // A cream keyline stays visible against both sky and shop roofs.
      ctx.fillStyle = "#153647";
      ctx.strokeStyle = "#fff8dc";
      ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.roundRect(-3,-3,width + 6,height + 6,height / 2 + 3);
      ctx.fill(); ctx.stroke();
      ctx.save();
      ctx.beginPath(); ctx.roundRect(0,0,width,height,height / 2); ctx.clip();
      ctx.fillStyle = "#233b51"; ctx.fillRect(0,0,width,height);
      if (this.bossPhase > 1) {
        ctx.fillStyle = palette[2] + "55";
        ctx.fillRect(0,0,width,height);
      }
      ctx.fillStyle = "#fff0b4"; ctx.fillRect(0,0,trail,height);
      const enamel = ctx.createLinearGradient(0,0,0,height);
      enamel.addColorStop(0,palette[0]); enamel.addColorStop(.42,palette[1]); enamel.addColorStop(1,palette[2]);
      ctx.fillStyle = enamel; ctx.fillRect(0,0,filled,height);
      ctx.fillStyle = "#ffffff8a"; ctx.fillRect(0,1,filled,1.5);
      if (filled > 1 && filled < width) {
        ctx.fillStyle = "#fffce5"; ctx.fillRect(filled - 1.6,0,1.6,height);
      }
      if (flash > 0) {
        const pos = (1 - flash) * (width + 35);
        ctx.fillStyle = "#ffffffa6"; ctx.beginPath();
        ctx.moveTo(pos,0);ctx.lineTo(pos-18,0);ctx.lineTo(pos-26,height);ctx.lineTo(pos-8,height);ctx.fill();
      }
      if (!this.relay) {
        for (const ratio of [this.getPhase3Ratio(), this.combat.phase2Ratio]) {
          const at = Math.round(ratio * width);
          ctx.fillStyle = "#123346bc"; ctx.fillRect(at-1,0,2,height);
          ctx.fillStyle = "#ffffff90"; ctx.fillRect(at+1,0,1,height);
        }
      }
      ctx.restore();
      ctx.font = '900 ' + (compact ? 12 : 14) + 'px "Microsoft YaHei", sans-serif';
      ctx.textBaseline = "bottom";
      ctx.textAlign = "center"; ctx.lineJoin = "round";
      const title = this.boss.name + "  " + hp + "/" + this.boss.max;
      ctx.strokeStyle = "#fff9e6"; ctx.lineWidth = 3.5; ctx.strokeText(title,width/2,-6,width);
      ctx.fillStyle = palette[3]; ctx.fillText(title,width/2,-6,width);
      if (flash > 0) {
        ctx.globalAlpha = flash;
        ctx.lineWidth = 2; ctx.strokeStyle = palette[0];
        const pad = 5 + (1 - flash) * 8;
        ctx.beginPath();ctx.roundRect(-pad,-pad,width + pad*2,height + pad*2,height/2+pad);ctx.stroke();
      }
      ctx.restore();
    }

    drawObstacle(ctx, x, gy, s, ob) {
      ctx.save();
      ctx.translate(x, gy);
      const sq = ob.hit ? 0.34 : 1;
      ctx.scale(ob.hit ? 1.28 : 1, sq);
      const img = this.assets.obsBox;
      if (img) {
        const w = 54 * s, h = w * (img.height / img.width);
        ctx.drawImage(img, -w / 2, -h + 4 * s, w, h);
      } else {
        ctx.fillStyle = "#C49562"; ctx.fillRect(-18 * s, -30 * s, 36 * s, 30 * s);
      }
      ctx.restore();
    }

    drawAttack(ctx, px, gy, s, a, now) {
      const img = a.type === "low" ? this.assets.atkBlocks : this.assets.atkMegaphone;
      // Ghost motion afterimages along exact curved path!
      for (const tr of a.trail) {
        ctx.save();
        ctx.globalAlpha = (tr.life / 0.18) * 0.28;
        const tx = px + tr.x * this.cameraScale;
        const ty = gy - (tr.y || 26) * this.cameraScale;
        if (img) {
          const w = 62 * s, h = w * (img.height / img.width);
          ctx.drawImage(img, tx - w / 2, ty - h / 2, w, h);
        }
        ctx.restore();
      }

      ctx.save();
      const x = px + a.x * this.cameraScale;
      const y = gy - (a.y || 26) * this.cameraScale;
      ctx.translate(x, y);
      if (a.type === "low") ctx.rotate(-now * 5.2);
      else if (a.side === "left" || (a.pattern === "boomerang" && a.progress > 1.18)) ctx.scale(-1, 1);

      if (img) {
        const w = (a.type === "low" ? 66 : 72) * s;
        const h = w * (img.height / img.width);
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
      }
      ctx.restore();
    }

    drawHealCard(ctx, x, y, s) {
      ctx.save();
      ctx.translate(x, y + Math.sin(performance.now() * 0.006) * 5 * s);
      const img = this.assets.healCard;
      if (img) {
        const w = 62 * s, h = w * (img.height / img.width);
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
        // Maximum gain, capped by missing hearts.
        ctx.fillStyle = "#08685E";
        ctx.beginPath(); ctx.roundRect(-16 * s, h / 2 - 8 * s, 32 * s, 16 * s, 8 * s); ctx.fill();
        ctx.fillStyle = "#FFF4D6";
        ctx.font = `900 ${Math.round(11 * Math.max(0.88, s))}px Arial, sans-serif`;
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(this.getHealLabel(), 0, h / 2);
      }
      ctx.restore();
    }

    drawPowerup(ctx, x, y, s, type) {
      ctx.save();
      ctx.translate(x, y + Math.sin(performance.now() * 0.007) * 6 * s);
      if (type === "boost") {
        const now = performance.now() * 0.004;
        ctx.save(); ctx.rotate(now);
        ctx.strokeStyle = "#FFE866"; ctx.lineWidth = 3.2 * s; ctx.setLineDash([10 * s, 7 * s]);
        ctx.beginPath(); ctx.arc(0, 0, 34 * s, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
        ctx.fillStyle = "rgba(105, 224, 247, 0.28)";
        ctx.beginPath(); ctx.arc(0, 0, 31 * s, 0, Math.PI * 2); ctx.fill();
      }
      const img = type === "magnet" ? this.assets.powerMagnet : type === "boost" ? this.assets.powerBoost : this.assets.powerShield;
      if (img) {
        const w = 58 * s, h = w * (img.height / img.width);
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
      }
      ctx.restore();
    }

    drawItemSticker(ctx, x, y, s, seg) {
      ctx.save();
      ctx.translate(x, y + Math.sin(performance.now() * 0.006 + x * 0.03) * 4 * s);
      const img = this.assets[seg.code];
      if (img) {
        const sz = 58 * s;
        const tw = img.width >= img.height ? sz : sz * (img.width / img.height);
        const th = img.height > img.width ? sz : sz * (img.height / img.width);
        ctx.drawImage(img, -tw / 2, -th / 2, tw, th);
      }
      ctx.restore();
    }

    drawPaperPlane(ctx, x, y, s, facingLeft = false) {
      ctx.save();
      ctx.translate(x, y);
      if (facingLeft) ctx.scale(-1, 1);
      ctx.fillStyle = "#FFF4D6"; ctx.strokeStyle = "#15364A"; ctx.lineWidth = 2.4 * s;
      ctx.beginPath();
      ctx.moveTo(18 * s, 0); ctx.lineTo(-14 * s, -10 * s); ctx.lineTo(-8 * s, 0); ctx.lineTo(-14 * s, 10 * s);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = "#5BBFDC"; ctx.lineWidth = 1.6 * s;
      ctx.beginPath(); ctx.moveTo(-8 * s, 0); ctx.lineTo(14 * s, 0); ctx.stroke();
      ctx.restore();
    }
  }

  // Draw each small prop once at 2x. Reuse the canvas for the whole session.
  function createScenery() {
    function sprite(w,h,paint) {
      const c = document.createElement("canvas");
      c.width = w*2; c.height = h*2;
      const ctx = c.getContext("2d");
      ctx.scale(2,2);
      ctx.lineJoin = ctx.lineCap = "round";
      function shape(d,color,outline="",weight=1.6) {
        const path = new Path2D(d);
        ctx.fillStyle = color; ctx.fill(path);
        if (outline) { ctx.lineWidth = weight; ctx.strokeStyle = outline; ctx.stroke(path); }
      }
      function oval(x,y,rx,ry,col) {
        ctx.fillStyle = col; ctx.beginPath(); ctx.ellipse(x,y,rx,ry,0,0,Math.PI*2); ctx.fill();
      }
      paint(shape,oval);
      return c;
    }
    const ink = "#4d3c39";
    const balloon = sprite(76,100,(p,o) => {
      p("M29 71 L33 91 L44 91 L48 71 L46 71 L42 88 L34 88 L31 71 Z","#754e41");
      p("M30 86 H46 L44 96 Q38 99 32 96 Z","#b36635","#79452f");
      p("M30 87 H46 L46 90 H30 Z","#ffce6b");
      p("M38 3 C-3 3 -8 42 26 72 L29 77 H47 L50 72 C84 42 79 3 38 3Z","#ef5335","#ab4d33",1.3);
      p("M38 4 C9 6 6 37 30 73 L33 75 C21 45 20 11 38 4 M38 4 C67 6 70 37 46 73 L43 75 C55 45 56 11 38 4","#fff3c0");
      p("M38 4 Q21 25 36 73 L40 73 Q55 27 38 4","#ff9726");
      p("M5 33 Q40 48 71 33 Q70 38 68 42 Q39 56 8 42Z","#ffd054");
      p("M38 28 L42 36 L51 37 L44 43 L46 52 L38 47 L30 52 L32 43 L25 37 L34 36Z","#fff8ce","#d56f2a",1.1);
      p("M15 54 Q40 71 69 40 Q61 61 46 76 H30Z","#7c303329");
      p("M27 72 Q38 75 49 72 L47 79 H29Z","#127f83");
      p("M10 28 Q13 13 28 10 Q18 16 14 29 Z","#fffaf392");
    });
    const rabbit = crouch => sprite(42,46,(p,o) => {
      if (crouch) {
        p("M29 34 Q-2 28 4 22 Q7 18 31 28Z","#fff7dd",ink);
        p("M9 37 Q10 22 34 28 Q42 33 37 40 Q32 45 10 43Z","#fff8df",ink);
        o(30,34,2,2,ink); o(26,37,3,1.4,"#f6a485");
      } else {
        p("M8 39 Q5 29 19 25 Q33 24 33 40 Q31 45 17 43 Q5 46 8 39Z","#fff6df",ink);
        p("M16 26 L4 26 L9 30 L3 33 L16 34 L27 33 L27 29Z","#ee6340",ink,1.4);
        p("M17 16 Q6 2 13 2 Q17 1 22 14 Q20 0 26 2 Q31 3 29 15 Q39 17 39 24 Q38 32 25 31 Q11 30 12 23 Q12 18 17 16Z","#fff9e7",ink);
        p("M19 15 Q10 1 15 6 L21 15 M25 14 Q23 3 26 5 L27 14","#f4a18f");
        o(30,21,2,2.45,ink); o(37,24,1.65,1.1,ink); o(24,25,3.2,1.8,"#faad9d");
        p("M24 33 Q34 30 32 35 Q30 39 24 38","#fffbf1",ink,1.2);
      }
      o(7,37,5.6,5.6,ink); o(7,37,4,4,"#fffdf6");
    });
    const fish = sprite(46,30,(p,o) => {
      p("M14 15 Q6 4 2 6 L4 14 L2 22 Q7 25 14 16 Q26 34 44 15 Q27 -4 14 15Z","#ff8731","#813a22");
      p("M14 16 Q31 22 43 15 Q27 32 14 16Z","#ffdb73");
      p("M22 7 Q19 16 25 23 L30 23 Q25 17 27 6Z","#fff8cf");
      o(35,13,2.2,2.2,ink);
    });
    return { balloon, bunny:rabbit(false), duck:rabbit(true), fish };
  }

  // Mirror alternate tiles. One shared integer edge prevents hairlines at fractional DPR.
  function panorama(ctx, img, distance, w, y, width, height) {
    const step = Math.round(width);
    const left = Math.floor(distance / step);
    const start = left * step - Math.round(distance);
    for (let x = start, i = left; x < w; x += step, i++) {
      ctx.save();
      ctx.translate(x + (i & 1 ? step : 0), y);
      if (i & 1) ctx.scale(-1, 1);
      ctx.drawImage(img, 0, 0, step + 1, height);
      ctx.restore();
    }
  }

  function drawCoast(ctx, w, gy, s, scroll, phase, now, art) {
    ctx.save();
    // Wide open bay, with a slower scroll than the school grounds.
    const skyWidth = Math.max(w, gy * 2.48);
    panorama(ctx, art.bay, (skyWidth - w) * .37 + scroll * .047, w, 0, skyWidth, gy);
    const glow = ctx.createRadialGradient(w * .77, gy * .25, 0, w * .77, gy * .25, gy * .42);
    glow.addColorStop(0, "#ffffd783");
    glow.addColorStop(1, "#fff8c600");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, gy);
    // A few ripples at a different depth from the cliffs.
    for (let i = 0; i < 18; i++) {
      const x = ((i * 171 - scroll * .105) % (w + 50) + w + 50) % (w + 50) - 25;
      const y = gy * (.827 + ((i * 17) % 15) / 100);
      ctx.fillStyle = "rgba(255,255,241," + (.45 + .35 * Math.sin(i * 4 + now * 2)) + ")";
      ctx.beginPath();
      ctx.ellipse(x, y, (8 + i % 8) * s, s * 1.1, 0, 0, 2 * Math.PI);
      ctx.fill();
    }
    const schoolY = gy - 23 * s;
    const schoolH = Math.min(330 * s, gy * .42);
    const schoolW = schoolH * art.school.width / art.school.height;
    const stride = Math.max(920 * s, schoolW * 1.95);
    const x0 = w * .33 - schoolW * .37 - (scroll * .22 % stride);
    for (let x = x0 - stride; x < w; x += stride) {
      if (x + schoolW > 0) ctx.drawImage(art.school, x, schoolY - schoolH * .92, schoolW, schoolH);
    }
    // Low hill along the bay, with an atmospheric wash to keep play objects readable.
    const wash = ctx.createLinearGradient(0, gy * .45, 0, gy);
    wash.addColorStop(0, "rgba(255,249,219,0)");
    wash.addColorStop(1, "rgba(255,249,219,.37)");
    ctx.fillStyle = wash;
    ctx.fillRect(0, gy * .45, w, gy * .55);
    ctx.fillStyle = "#88bd43";
    ctx.beginPath();
    ctx.moveTo(0, gy);
    for (let x = 0; x <= w + 20; x += 20) {
      ctx.lineTo(x, gy - (25 + Math.sin((x / s + scroll * .38) * .022) * 3) * s);
    }
    ctx.lineTo(w, gy);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#b4d852";
    ctx.fillRect(0, gy - 21 * s, w, 22 * s);
    for (let x = -scroll * .38 % 137; x < w / s; x += 137) {
      for (const dx of [0, 7, 48, 79, 116]) {
        ctx.fillStyle = dx === 7 ? "#fff7c2" : "#6daa36";
        ctx.beginPath();
        ctx.ellipse((x + dx) * s, gy - (18 + dx % 3) * s, 4 * s, 1.5 * s, dx % 2 ? .6 : -.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (phase !== 1) {
      const tint = ctx.createLinearGradient(0, 0, 0, gy);
      tint.addColorStop(0, phase === 3 ? "#352664ec" : "#ffae6752");
      tint.addColorStop(.65, phase === 3 ? "#b3578b99" : "#ffab4566");
      tint.addColorStop(1, phase === 3 ? "#57356b80" : "#ffcb5b30");
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, w, gy);
      if (phase === 3) {
        ctx.fillStyle = "#fff0b9";
        for (let i = 0; i < 32; i++) {
          ctx.globalAlpha = .6 + .35 * Math.sin(now * 2 + i * 7);
          ctx.beginPath();
          ctx.arc(w * ((i * .183) % 1), gy * ((i * .12354) % .55), 1 + i % 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  // Ground contact stays at gy on all devices. The wall extends to the safe edge.
  function drawWaterfront(ctx, w, h, gy, s, distance, phase, quay) {
    ctx.save();
    const scroll = distance * s;
    const bottom = gy + Math.round(21 * s);
    if (quay) {
      const height = h - bottom + 2;
      panorama(ctx, quay, scroll, w, bottom, Math.max(height * 3, 392 * s), height);
    } else {
      ctx.fillStyle = "#198da5";
      ctx.fillRect(0, bottom, w, h - bottom);
    }
    const gradient = ctx.createLinearGradient(0, gy - 12 * s, 0, bottom);
    gradient.addColorStop(0, "#e8ae57");
    gradient.addColorStop(.12, "#fff2b4");
    gradient.addColorStop(.46, "#ffe09a");
    gradient.addColorStop(.8, "#f1bc72");
    gradient.addColorStop(1, "#e49643");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, gy - 12 * s, w, 34 * s);
    ctx.fillStyle = "#a36429";
    ctx.fillRect(0, bottom - 2 * s, w, 3 * s);
    const step = 88 * s;
    for (let x = -(scroll % step) - step; x < w; x += step) {
      ctx.strokeStyle = "#cf914b85";
      ctx.lineWidth = 1.8 * s;
      ctx.beginPath();
      ctx.moveTo(x, gy - 11 * s); ctx.lineTo(x + 11 * s, bottom);
      ctx.stroke();
      ctx.fillStyle = "#ffe9a6";
      ctx.fillRect(x + 11 * s, gy + 14 * s, 70 * s, 2 * s);
      ctx.fillStyle = "#d49c535f";
      ctx.beginPath();
      ctx.ellipse(x + 56 * s, gy + 6 * s, 10 * s, 2 * s, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    if (phase === 3) {
      ctx.fillStyle = "#45215e5c";
      ctx.fillRect(0,gy - 12 * s,w,h - gy + 12 * s);
    }
    ctx.restore();
  }

  // Keep the vector renderer for tools that call the public helper without textures.
  function drawSeamlessParallaxBg(ctx, w, h, gy, s, parallax, bossPhase, now, art) {
    if (art?.bay && art?.school) {
      drawCoast(ctx, w, gy, s, parallax * s, bossPhase, now, art);
      return;
    }
    const isP3 = bossPhase === 3;
    const isP2 = bossPhase === 2;
    const posMod = (v, m) => ((v % m) + m) % m;

    // 1. FULL-WIDTH SKY GRADIENT + SUN GLOW + SOFT SUNBEAMS (0x)
    const skyGrad = ctx.createLinearGradient(0, 0, 0, gy);
    if (isP3) {
      skyGrad.addColorStop(0, "#382B66");
      skyGrad.addColorStop(0.58, "#8B5799");
      skyGrad.addColorStop(1, "#F4C39A");
    } else if (isP2) {
      skyGrad.addColorStop(0, "#3A9EC4");
      skyGrad.addColorStop(0.58, "#9CD6E6");
      skyGrad.addColorStop(1, "#FCEAC8");
    } else {
      skyGrad.addColorStop(0, "#38B2DF");
      skyGrad.addColorStop(0.56, "#7BD0EC");
      skyGrad.addColorStop(1, "#DFF6FC");
    }
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, Math.max(h, gy + 12));

    const sunX = w * 0.82;
    const sunY = Math.min(gy * 0.24, 150 * Math.max(0.8, s));
    const sunG = ctx.createRadialGradient(sunX, sunY, 8 * s, sunX, sunY, 96 * s);
    sunG.addColorStop(0, isP3 ? "rgba(255, 224, 185, 0.92)" : "rgba(255, 249, 210, 0.96)");
    sunG.addColorStop(0.35, isP3 ? "rgba(255, 198, 165, 0.35)" : "rgba(255, 245, 195, 0.38)");
    sunG.addColorStop(1, "rgba(255, 245, 200, 0)");
    ctx.fillStyle = sunG;
    ctx.beginPath(); ctx.arc(sunX, sunY, 96 * s, 0, Math.PI * 2); ctx.fill();

    // Subtle soft rotating sunbeams
    ctx.save();
    ctx.translate(sunX, sunY);
    ctx.rotate(now * 0.015);
    ctx.fillStyle = isP3 ? "rgba(255, 216, 178, 0.06)" : "rgba(255, 255, 232, 0.11)";
    for (let i = 0; i < 6; i++) {
      ctx.rotate(Math.PI / 3);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(-18 * s, gy * 0.95);
      ctx.lineTo(18 * s, gy * 0.95);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Wide drifting soft cloud bank (0.05x)
    const cloudSpan = Math.max(w + 420 * s, 1280 * s);
    const cloudList = [
      [0.06, 0.16, 1.0], [0.24, 0.25, 0.85], [0.43, 0.13, 1.15],
      [0.62, 0.23, 0.9], [0.79, 0.18, 0.78], [0.93, 0.27, 1.05],
    ];
    ctx.fillStyle = isP3 ? "rgba(248, 214, 210, 0.36)" : "rgba(255, 250, 238, 0.82)";
    for (const [fx, fy, sc] of cloudList) {
      const cx = posMod(fx * cloudSpan - parallax * 0.05 * s, cloudSpan) - 180 * s;
      const cy = Math.max(46, gy * fy + 18 * s);
      const r = 24 * s * sc;
      ctx.beginPath();
      ctx.ellipse(cx + r * 1.1, cy + r * 0.32, r * 2.2, r * 0.65, 0, 0, Math.PI * 2);
      ctx.arc(cx, cy, r * 0.9, 0, Math.PI * 2);
      ctx.arc(cx + r * 0.95, cy - r * 0.35, r * 1.15, 0, Math.PI * 2);
      ctx.arc(cx + r * 2.0, cy - r * 0.08, r * 0.92, 0, Math.PI * 2);
      ctx.arc(cx + r * 2.75, cy + r * 0.18, r * 0.68, 0, Math.PI * 2);
      ctx.fill();
    }

    // 2. FAR COASTAL MOUNTAINS + SPARKLING TURQUOISE OCEAN BAY (0.10x)
    const seaTop = gy - 84 * s;
    const drawMountainRidge = (speed, baseOff, amp1, amp2, freq1, freq2, color) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      const step = 28;
      for (let x = 0; x <= w + step; x += step) {
        const wx = x / Math.max(0.6, s) + parallax * speed;
        const y = seaTop - baseOff * s
          - Math.sin(wx * freq1) * amp1 * s
          - Math.sin(wx * freq2 + 1.4) * amp2 * s
          - Math.abs(Math.cos(wx * freq1 * 0.55)) * amp2 * 0.45 * s;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, gy);
      ctx.closePath();
      ctx.fill();
    };
    drawMountainRidge(0.06, 56, 26, 15, 0.0042, 0.0115, isP3 ? "#5A4A82" : isP2 ? "#7AC3D4" : "#80CBD8");
    drawMountainRidge(0.10, 26, 22, 13, 0.0058, 0.0145, isP3 ? "#464270" : isP2 ? "#59B0AE" : "#56B2A8");

    // Continuous full-width ocean bay strip
    const seaGrad = ctx.createLinearGradient(0, seaTop, 0, gy - 16 * s);
    if (isP3) {
      seaGrad.addColorStop(0, "#4F5A8A");
      seaGrad.addColorStop(1, "#2B4666");
    } else if (isP2) {
      seaGrad.addColorStop(0, "#4CC0D6");
      seaGrad.addColorStop(1, "#1B8CA8");
    } else {
      seaGrad.addColorStop(0, "#4EC4E0");
      seaGrad.addColorStop(1, "#1F96B5");
    }
    ctx.fillStyle = seaGrad;
    ctx.fillRect(0, seaTop, w, gy - seaTop + 4);

    // Animated sparkling sunlit wave dashes across full sea width
    ctx.fillStyle = isP3 ? "rgba(255, 224, 185, 0.25)" : "rgba(255, 252, 236, 0.36)";
    const waveTile = 110 * s;
    const waveOff = posMod(parallax * 0.14 * s + now * 16 * s, waveTile);
    for (let row = 0; row < 4; row++) {
      const wy = seaTop + (8 + row * 12) * s;
      const shift = (row % 2) * waveTile * 0.5;
      for (let x = -waveOff - shift; x < w + waveTile; x += waveTile) {
        ctx.fillRect(x, wy, (22 + row * 6) * s, 2.5 * s);
      }
    }

    // Repeating coastal headland lighthouse & sailboats seamlessly across horizon
    const seaTileW = 920 * s;
    const seaStart = -posMod(parallax * 0.10 * s, seaTileW) - seaTileW;
    for (let tx = seaStart; tx < w + seaTileW; tx += seaTileW) {
      // Headland island + white/red lighthouse
      const hx = tx + 210 * s;
      ctx.fillStyle = isP3 ? "#3E5461" : "#4EA076";
      ctx.beginPath();
      ctx.moveTo(hx - 62 * s, seaTop + 26 * s);
      ctx.quadraticCurveTo(hx, seaTop - 22 * s, hx + 68 * s, seaTop + 24 * s);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = isP3 ? "#F0D8D2" : "#FFF8E8";
      ctx.beginPath();
      ctx.moveTo(hx - 6 * s, seaTop - 2 * s);
      ctx.lineTo(hx - 3.5 * s, seaTop - 32 * s);
      ctx.lineTo(hx + 3.5 * s, seaTop - 32 * s);
      ctx.lineTo(hx + 6 * s, seaTop - 2 * s);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#E95530";
      ctx.fillRect(hx - 4.5 * s, seaTop - 22 * s, 9 * s, 6 * s);
      ctx.beginPath();
      ctx.moveTo(hx - 5 * s, seaTop - 32 * s);
      ctx.lineTo(hx, seaTop - 40 * s);
      ctx.lineTo(hx + 5 * s, seaTop - 32 * s);
      ctx.closePath();
      ctx.fill();
      // Tiny beacon glow at dusk
      if (isP3) {
        ctx.fillStyle = "rgba(255, 226, 122, 0.55)";
        ctx.beginPath(); ctx.arc(hx, seaTop - 31 * s, 8 * s, 0, Math.PI * 2); ctx.fill();
      }

      // White sailboats gently bobbing
      const boats = [[440, 20, 0.95], [510, 32, 0.65], [760, 26, 0.8]];
      for (const [bxOff, byOff, bsc] of boats) {
        const bx = tx + bxOff * s;
        const bob = Math.sin(now * 2.2 + bxOff * 0.05) * 2 * s;
        const by = seaTop + byOff * s + bob;
        ctx.fillStyle = isP3 ? "#EBD8D6" : "#FFFFFF";
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx, by - 22 * s * bsc);
        ctx.lineTo(bx + 13 * s * bsc, by - 3 * s * bsc);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = isP3 ? "#8A6D7E" : "#8F5A34";
        ctx.beginPath();
        ctx.moveTo(bx - 10 * s * bsc, by);
        ctx.lineTo(bx + 16 * s * bsc, by);
        ctx.lineTo(bx + 12 * s * bsc, by + 5 * s * bsc);
        ctx.lineTo(bx - 6 * s * bsc, by + 5 * s * bsc);
        ctx.closePath();
        ctx.fill();
      }
    }

    // 3. MID-GROUND CONTINUOUS ROLLING HILLS & STORYBOOK COASTAL TOWN (0.22x)
    const hillMidY = gy - 44 * s;
    const midGrad = ctx.createLinearGradient(0, hillMidY - 26 * s, 0, gy);
    if (isP3) {
      midGrad.addColorStop(0, "#4F6A62");
      midGrad.addColorStop(1, "#3A544E");
    } else {
      midGrad.addColorStop(0, "#7EC978");
      midGrad.addColorStop(1, "#54A75D");
    }
    ctx.fillStyle = midGrad;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    for (let x = 0; x <= w + 28; x += 28) {
      const wx = x / Math.max(0.6, s) + parallax * 0.22;
      const y = hillMidY - Math.sin(wx * 0.0068) * 18 * s - Math.cos(wx * 0.015) * 7 * s;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, gy);
    ctx.closePath();
    ctx.fill();

    // Helper: 3-tone gouache clustered tree
    const drawTree = (tx, ty, sc) => {
      ctx.fillStyle = isP3 ? "#4E3A3C" : "#7A4D2B";
      ctx.fillRect(tx - 4.5 * s * sc, ty - 28 * s * sc, 9 * s * sc, 32 * s * sc);
      const r = 20 * s * sc;
      ctx.fillStyle = isP3 ? "#2F4E46" : "#3E8E4C";
      ctx.beginPath();
      ctx.arc(tx - r * 0.65, ty - 28 * s * sc, r * 0.72, 0, Math.PI * 2);
      ctx.arc(tx + r * 0.62, ty - 26 * s * sc, r * 0.68, 0, Math.PI * 2);
      ctx.arc(tx, ty - 42 * s * sc, r * 0.88, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isP3 ? "#436B58" : "#64BD5F";
      ctx.beginPath();
      ctx.arc(tx - r * 0.48, ty - 34 * s * sc, r * 0.62, 0, Math.PI * 2);
      ctx.arc(tx + r * 0.45, ty - 34 * s * sc, r * 0.56, 0, Math.PI * 2);
      ctx.arc(tx - r * 0.08, ty - 48 * s * sc, r * 0.68, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isP3 ? "#6D8E6E" : "#A2DB60";
      ctx.beginPath();
      ctx.arc(tx - r * 0.16, ty - 52 * s * sc, r * 0.42, 0, Math.PI * 2);
      ctx.arc(tx + r * 0.36, ty - 40 * s * sc, r * 0.3, 0, Math.PI * 2);
      ctx.fill();
    };

    // Helper: Coastal cottage
    const drawCottage = (cx, cy, wBase, hBase, roofCol, wallCol) => {
      const bw = wBase * s, bh = hBase * s;
      // Wall
      ctx.fillStyle = isP3 ? "#D7C5BC" : wallCol;
      ctx.fillRect(cx - bw / 2, cy - bh, bw, bh + 8 * s);
      // Roof
      ctx.fillStyle = isP3 ? "#9E5358" : roofCol;
      ctx.beginPath();
      ctx.moveTo(cx - bw * 0.62, cy - bh + 2 * s);
      ctx.lineTo(cx, cy - bh - 26 * s);
      ctx.lineTo(cx + bw * 0.62, cy - bh + 2 * s);
      ctx.closePath();
      ctx.fill();
      // Roof highlight stripe
      ctx.fillStyle = "rgba(255, 240, 210, 0.22)";
      ctx.beginPath();
      ctx.moveTo(cx - bw * 0.5, cy - bh);
      ctx.lineTo(cx, cy - bh - 24 * s);
      ctx.lineTo(cx + bw * 0.08, cy - bh);
      ctx.closePath();
      ctx.fill();
      // Door & warm windows
      ctx.fillStyle = isP3 ? "#FFD470" : "#5CA6CE";
      ctx.fillRect(cx - bw * 0.34, cy - bh * 0.66, bw * 0.22, bh * 0.28);
      ctx.fillRect(cx + bw * 0.12, cy - bh * 0.66, bw * 0.22, bh * 0.28);
      ctx.fillStyle = "#825233";
      ctx.beginPath();
      ctx.roundRect(cx - bw * 0.11, cy - bh * 0.42, bw * 0.22, bh * 0.42, [8 * s, 8 * s, 0, 0]);
      ctx.fill();
    };

    // Seamless repeating townscape tile (1120 * s) — zero cut edges!
    const townTileW = 1120 * s;
    const townStart = -posMod(parallax * 0.22 * s, townTileW) - townTileW;
    ctx.save();
    ctx.globalAlpha = isP3 ? 0.85 : 0.94;
    for (let tx = townStart; tx < w + townTileW; tx += townTileW) {
      const baseY = gy - 32 * s;

      // White picket fence segment left of school
      ctx.fillStyle = isP3 ? "#D8CBD8" : "#FFF8EA";
      for (let fx = 62; fx < 176; fx += 14) {
        ctx.fillRect(tx + fx * s, baseY - 18 * s, 4.5 * s, 22 * s);
      }
      ctx.fillRect(tx + 60 * s, baseY - 12 * s, 118 * s, 3.5 * s);

      // Yellow/red kindergarten slide
      ctx.fillStyle = "#E95530";
      ctx.fillRect(tx + 122 * s, baseY - 40 * s, 5 * s, 42 * s);
      ctx.strokeStyle = isP3 ? "#D9B25A" : "#FFD454";
      ctx.lineWidth = 7 * s;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(tx + 124 * s, baseY - 34 * s);
      ctx.quadraticCurveTo(tx + 146 * s, baseY - 28 * s, tx + 162 * s, baseY - 4 * s);
      ctx.stroke();

      // Back trees framing school
      drawTree(tx + 190 * s, baseY + 4 * s, 1.15);
      drawTree(tx + 432 * s, baseY + 4 * s, 1.25);

      // Iconic 向阳幼儿园 Clocktower Schoolhouse (centered at tx + 310*s)
      const sx = tx + 310 * s;
      const wallCol = isP3 ? "#DFCFC8" : "#FFF2D6";
      const roofCol = isP3 ? "#A64E54" : "#E66A42";
      // Left & right wings
      ctx.fillStyle = wallCol;
      ctx.fillRect(sx - 102 * s, baseY - 62 * s, 204 * s, 70 * s);
      // Wing terracotta roof
      ctx.fillStyle = roofCol;
      ctx.beginPath();
      ctx.moveTo(sx - 114 * s, baseY - 60 * s);
      ctx.lineTo(sx - 86 * s, baseY - 94 * s);
      ctx.lineTo(sx + 86 * s, baseY - 94 * s);
      ctx.lineTo(sx + 114 * s, baseY - 60 * s);
      ctx.closePath();
      ctx.fill();
      // Roof subtle highlight
      ctx.fillStyle = "rgba(255, 240, 210, 0.22)";
      ctx.fillRect(sx - 92 * s, baseY - 82 * s, 184 * s, 7 * s);
      // Wing arched windows
      ctx.fillStyle = isP3 ? "#FFD470" : "#5BB2DC";
      for (const wxOff of [-80, -50, 50, 80]) {
        ctx.beginPath();
        ctx.roundRect(sx + (wxOff - 9) * s, baseY - 44 * s, 18 * s, 24 * s, [9 * s, 9 * s, 2 * s, 2 * s]);
        ctx.fill();
        ctx.fillStyle = isP3 ? "#6F8B58" : "#FFD454";
        ctx.fillRect(sx + (wxOff - 10) * s, baseY - 22 * s, 20 * s, 5 * s);
        ctx.fillStyle = isP3 ? "#FFD470" : "#5BB2DC";
      }
      // Central Clocktower
      ctx.fillStyle = isP3 ? "#E6D5CC" : "#FFF6E3";
      ctx.fillRect(sx - 28 * s, baseY - 126 * s, 56 * s, 134 * s);
      ctx.fillStyle = roofCol;
      ctx.beginPath();
      ctx.moveTo(sx - 35 * s, baseY - 124 * s);
      ctx.lineTo(sx, baseY - 166 * s);
      ctx.lineTo(sx + 35 * s, baseY - 124 * s);
      ctx.closePath();
      ctx.fill();
      // Golden bell arch
      ctx.fillStyle = "#2E4A5C";
      ctx.beginPath();
      ctx.roundRect(sx - 12 * s, baseY - 114 * s, 24 * s, 24 * s, [12 * s, 12 * s, 0, 0]);
      ctx.fill();
      ctx.fillStyle = "#FFD454";
      ctx.beginPath();
      ctx.arc(sx, baseY - 100 * s, 8 * s, Math.PI, 0, false);
      ctx.lineTo(sx + 10 * s, baseY - 94 * s);
      ctx.lineTo(sx - 10 * s, baseY - 94 * s);
      ctx.closePath();
      ctx.fill();
      // Clock face
      ctx.fillStyle = "#FFFFFF";
      ctx.strokeStyle = "#15364A";
      ctx.lineWidth = 2 * s;
      ctx.beginPath(); ctx.arc(sx, baseY - 72 * s, 14 * s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(sx, baseY - 72 * s); ctx.lineTo(sx, baseY - 82 * s);
      ctx.moveTo(sx, baseY - 72 * s); ctx.lineTo(sx + 7 * s, baseY - 68 * s);
      ctx.stroke();
      // Arched entrance porch
      ctx.fillStyle = roofCol;
      ctx.beginPath();
      ctx.moveTo(sx - 30 * s, baseY - 36 * s);
      ctx.lineTo(sx, baseY - 54 * s);
      ctx.lineTo(sx + 30 * s, baseY - 36 * s);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#7D4E30";
      ctx.beginPath();
      ctx.roundRect(sx - 14 * s, baseY - 32 * s, 28 * s, 38 * s, [14 * s, 14 * s, 0, 0]);
      ctx.fill();

      // Park bridge / cottages / trees stretching across the rest of the tile!
      drawCottage(tx + 590 * s, baseY + 2 * s, 74, 46, "#E98A42", "#FFF0CC");
      drawTree(tx + 688 * s, baseY + 4 * s, 0.96);
      drawTree(tx + 748 * s, baseY + 6 * s, 0.82);
      drawCottage(tx + 876 * s, baseY + 2 * s, 88, 52, "#DF6B4E", "#FFF5DF");
      drawTree(tx + 990 * s, baseY + 4 * s, 1.12);
      drawTree(tx + 1068 * s, baseY + 6 * s, 0.9);
      // Warm distant stone-wall bushes bridging everything seamlessly
      ctx.fillStyle = isP3 ? "#39594D" : "#4EA658";
      for (let bx = 20; bx < 1120; bx += 58) {
        const rr = (14 + ((bx * 7) % 10)) * s;
        ctx.beginPath(); ctx.arc(tx + bx * s, baseY + 4 * s, rr, Math.PI, 0, false); ctx.fill();
      }
      // Subtle pink & yellow wildflower dots along the hill bushes
      for (let fx = 42; fx < 1120; fx += 92) {
        ctx.fillStyle = (fx % 184 === 42) ? "#FF9FB2" : "#FFE070";
        ctx.beginPath(); ctx.arc(tx + fx * s, baseY - 2 * s, 3.2 * s, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();

    // 4. NEAR ROLLING LAWN CREST (0.38x) right behind the 2.5D runway deck
    ctx.fillStyle = isP3 ? "#466E58" : "#6CC274";
    ctx.beginPath();
    ctx.moveTo(0, gy + 2);
    for (let x = 0; x <= w + 28; x += 28) {
      const wx = x / Math.max(0.6, s) + parallax * 0.38;
      ctx.lineTo(x, gy - 15 * s + Math.sin(wx * 0.014) * 6 * s);
    }
    ctx.lineTo(w, gy + 2);
    ctx.closePath();
    ctx.fill();

    // Soft atmospheric cohesion veil in Phase 3 so sprites & warning curves pop sharply
    if (isP3) {
      ctx.fillStyle = "rgba(68, 30, 108, 0.16)";
      ctx.fillRect(0, 0, w, gy);
    }
  }

  window.drawSeamlessParallaxBg = drawSeamlessParallaxBg;
  window.RunnerEngine = RunnerEngine;
})();
