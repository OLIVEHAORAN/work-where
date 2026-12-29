// 纯净短音效（Web Audio API 合成，零 BGM，首次交互后启用）
(function () {
  "use strict";

  let ctx = null;
  let muted = false;

  function ensureCtx() {
    if (muted) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function tone({ type = "sine", freq = 440, endFreq = null, dur = 0.12, gain = 0.12, delay = 0 }) {
    const c = ensureCtx();
    if (!c) return;
    const now = c.currentTime + delay;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
    }
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(gain, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  const Sfx = {
    unlock() {
      ensureCtx();
    },
    setMuted(flag) {
      muted = !!flag;
    },
    isMuted() {
      return muted;
    },
    jump() {
      tone({ type: "triangle", freq: 270, endFreq: 580, dur: 0.12, gain: 0.1 });
    },
    doubleJump() {
      tone({ type: "triangle", freq: 440, endFreq: 880, dur: 0.11, gain: 0.1 });
      tone({ type: "sine", freq: 660, endFreq: 1120, dur: 0.09, gain: 0.08, delay: 0.03 });
    },
    slide() {
      tone({ type: "sawtooth", freq: 340, endFreq: 110, dur: 0.16, gain: 0.045 });
      tone({ type: "triangle", freq: 180, endFreq: 95, dur: 0.14, gain: 0.04, delay: 0.03 });
    },
    skillCollect(index = 0) {
      const notes = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5];
      const f = notes[Math.min(notes.length - 1, Math.max(0, index))];
      tone({ type: "triangle", freq: f, dur: 0.16, gain: 0.11 });
      tone({ type: "sine", freq: f * 1.25, dur: 0.14, gain: 0.075, delay: 0.04 });
    },
    land() {
      tone({ type: "sine", freq: 150, endFreq: 75, dur: 0.06, gain: 0.07 });
    },
    pickup() {
      tone({ type: "sine", freq: 620, endFreq: 940, dur: 0.09, gain: 0.11 });
      tone({ type: "triangle", freq: 880, endFreq: 1220, dur: 0.08, gain: 0.07, delay: 0.035 });
    },
    hit(isShielded = false) {
      if (isShielded) {
        tone({ type: "square", freq: 180, endFreq: 95, dur: 0.07, gain: 0.06 });
        tone({ type: "sine", freq: 920, endFreq: 420, dur: 0.09, gain: 0.07, delay: 0.02 });
      } else {
        tone({ type: "square", freq: 260, endFreq: 110, dur: 0.085, gain: 0.075 });
        tone({ type: "triangle", freq: 580, endFreq: 860, dur: 0.09, gain: 0.085, delay: 0.02 });
      }
    },
    stumble() {
      tone({ type: "sawtooth", freq: 190, endFreq: 105, dur: 0.12, gain: 0.06 });
    },
    hurt() {
      tone({ type: "sawtooth", freq: 230, endFreq: 80, dur: 0.24, gain: 0.11 });
    },
    win() {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        tone({ type: "triangle", freq: f, dur: 0.24, gain: 0.11, delay: i * 0.09 });
      });
    },
    fail() {
      [349.23, 311.13, 261.63].forEach((f, i) => {
        tone({ type: "triangle", freq: f, dur: 0.24, gain: 0.1, delay: i * 0.14 });
      });
    },
    warning() {
      tone({ type: "square", freq: 740, dur: 0.06, gain: 0.05 });
      tone({ type: "square", freq: 740, dur: 0.06, gain: 0.05, delay: 0.09 });
    },
    heal() {
      tone({ type: "sine", freq: 523.25, dur: 0.09, gain: 0.09 });
      tone({ type: "sine", freq: 783.99, dur: 0.13, gain: 0.09, delay: 0.05 });
    },
    magnet() {
      [440, 587, 740, 987].forEach((f, i) => {
        tone({ type: "sine", freq: f, dur: 0.1, gain: 0.08, delay: i * 0.045 });
      });
    },
    shieldBreak() {
      tone({ type: "triangle", freq: 880, endFreq: 260, dur: 0.16, gain: 0.1 });
      tone({ type: "sine", freq: 1200, endFreq: 600, dur: 0.12, gain: 0.08, delay: 0.03 });
    },
    phaseShift() {
      tone({ type: "sawtooth", freq: 160, endFreq: 420, dur: 0.22, gain: 0.075 });
      tone({ type: "triangle", freq: 520, endFreq: 240, dur: 0.18, gain: 0.08, delay: 0.14 });
    },
    swap() {
      tone({ type: "sine", freq: 320, endFreq: 680, dur: 0.16, gain: 0.085 });
      tone({ type: "triangle", freq: 640, endFreq: 300, dur: 0.14, gain: 0.06, delay: 0.12 });
    },
    perfectDodge() {
      tone({ type: "sine", freq: 784, endFreq: 1175, dur: 0.08, gain: 0.095 });
      tone({ type: "triangle", freq: 1046.5, endFreq: 1568, dur: 0.11, gain: 0.085, delay: 0.045 });
    },
    boost() {
      [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
        tone({ type: "sawtooth", freq: f, endFreq: f * 1.12, dur: 0.1, gain: 0.06, delay: i * 0.04 });
      });
    },
    smash() {
      tone({ type: "square", freq: 340, endFreq: 760, dur: 0.075, gain: 0.07 });
      tone({ type: "triangle", freq: 620, endFreq: 1180, dur: 0.09, gain: 0.07, delay: 0.025 });
    },
  };

  window.GameAudio = Sfx;
})();
