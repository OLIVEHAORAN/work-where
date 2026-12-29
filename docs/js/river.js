// Local water reflections. Coordinates follow the three illustrations, including
// independent upstream / downstream reaches so the stone bridge stays in front.
(() => {
  "use strict";
  const maps = {
    wide: {
      size: [800,450], area: [185,208,448,242],
      paths: [
        "M520 235 C569 249 535 255 508 274",
        "M537 242 Q565 252 523 271",
        "M508 314 C516 327 483 343 470 351 S453 381 367 392",
        "M522 317 Q549 339 490 350 T430 380 Q398 395 291 399",
        "M533 327 Q537 340 509 348 T479 367 Q438 399 337 410",
        "M511 353 Q489 362 496 373 M457 383 Q417 400 386 401"
      ],
      foam: [[489,369,15],[470,390,22],[517,393,14],[399,383,15]],
      eddies: [[245,414,43],[329,423,28],[392,408,20],[568,426,25],[486,336,10],[368,438,23]],
    },
    square: {
      size: [768,768], area: [168,380,466,388],
      paths: [
        "M492 404 C547 428 512 428 493 457",
        "M509 415 C547 421 505 439 510 458",
        "M496 502 Q529 522 463 543 T408 571 Q381 585 314 600",
        "M509 504 C562 548 433 531 430 573 Q415 593 300 611",
        "M518 515 Q548 534 485 549 C455 555 481 575 366 601",
        "M509 548 Q489 559 493 578 M442 588 Q413 598 378 602"
      ],
      foam: [[491,565,13],[463,594,23],[505,599,14],[402,577,16]],
      eddies: [[240,632,44],[306,659,36],[193,728,27],[553,686,29],[568,652,21],[487,530,11]],
    },
    tall: {
      size: [300,631], area: [5,387,250,231],
      paths: [
        "M90 392 C131 397 68 417 50 432 Q-3 470 41 476 Q52 494 128 528",
        "M90 397 Q112 404 65 415 T32 456 Q12 476 73 502",
        "M101 401 Q84 418 64 425 Q-3 477 68 494",
        "M19 470 Q34 479 43 483 M54 491 Q71 502 147 530"
      ],
      foam: [[48,440,10],[26,470,10],[70,489,8],[97,513,9]],
      eddies: [[94,565,30],[42,580,13],[129,548,10],[171,549,19],[208,571,17],[69,421,6]],
    }
  };

  class TownRiver {
    constructor(canvas) {
      this.el = canvas;
      this.ctx = canvas.getContext("2d");
      this.art = canvas.parentElement.querySelector("img");
      this.map = document.getElementById("screen-map");
      this.dialog = document.getElementById("map-dialog");
      this.tick = this.tick.bind(this);
      this.art.addEventListener("load", () => this.sync());
      this.map.addEventListener("pointerdown", e => {
        if (!this.running || e.target.closest("button")) return;
        const rect = this.art.getBoundingClientRect();
        const x = (e.clientX - rect.x) * this.config.size[0] / rect.width;
        const y = (e.clientY - rect.y) * this.config.size[1] / rect.height;
        const ctx = this.ctx;
        ctx.save();
        ctx.resetTransform();
        ctx.lineWidth = 21;
        const water = this.streams.some(path => ctx.isPointInStroke(path,x,y)) ||
          this.config.eddies.some(([u,v,r]) => Math.abs(x-u)<r*1.6 && Math.abs(y-v)<r*.7);
        ctx.restore();
        if (water) this.splash = { x, y, start: performance.now() };
      });
    }

    sync() {
      const canvas = this.el;
      clearTimeout(this.timer);
      cancelAnimationFrame(this.request);
      this.running = this.map.classList.contains("active") && !this.dialog.open && !document.hidden &&
        !document.documentElement.classList.contains("still") && this.art.naturalWidth > 0;
      if (!this.running) {
        if (canvas.width > 1) canvas.width = canvas.height = 1;
        this.splash = null;
        return;
      }
      const name = this.art.currentSrc.split("coast-").pop().split(".")[0];
      const cfg = this.config = maps[name] || maps.wide;
      const [w,h] = cfg.size, [x,y,width,height] = cfg.area;
      const rect = this.art.getBoundingClientRect();
      const ratio = Math.min(devicePixelRatio || 1, 740 / (rect.width * width / w), 580 / (rect.height * height / h));
      const W = Math.ceil(rect.width * width / w * ratio);
      const H = Math.ceil(rect.height * height / h * ratio);
      if (!W || !H) return;
      canvas.style.cssText = `left:${x/w*100}%;top:${y/h*100}%;width:${width/w*100}%;height:${height/h*100}%`;
      canvas.width = W;
      canvas.height = H;
      this.ctx.setTransform(W/width,0,0,H/height,-x*W/width,-y*H/height);
      this.ctx.lineCap = "round";
      this.streams = cfg.paths.map(p => new Path2D(p));
      this.request = requestAnimationFrame(this.tick);
    }

    tick(ms) {
      if (!this.running) return;
      const t = ms * .001, ctx = this.ctx, cfg = this.config;
      ctx.clearRect(...cfg.area);
      const small = cfg === maps.tall;
      ctx.setLineDash(small ? [6,11,2,8,4,18] : [12,17,3,12,8,24]);
      for (let i=0; i<this.streams.length; i++) {
        ctx.lineDashOffset = -(t*(small ? 26 : 38)*(1 + i*.08) + 19*i);
        ctx.strokeStyle = "rgba(58,244,242,.42)";
        ctx.lineWidth = small ? 3 : 5;
        ctx.stroke(this.streams[i]);
        ctx.strokeStyle = "rgba(235,255,249,.76)";
        ctx.lineWidth = small ? 1.15 : 1.45;
        ctx.stroke(this.streams[i]);
      }
      ctx.setLineDash([]);
      ctx.fillStyle = "#f2fffb";
      ctx.strokeStyle = "#e8fffb";
      for (let i=0; i<cfg.foam.length; i++) {
        const [x,y,r] = cfg.foam[i];
        for (let j=0; j<5; j++) {
          const f = (t * 1.37 + i*.56 + j*.17) % 1;
          ctx.globalAlpha = .9 - f*.85;
          ctx.beginPath();
          ctx.arc(x + (j-2)*r*.38*(1+f), y + r*(f*.32-.5*Math.sin(f*Math.PI)), (1-f*.7)*r*.125, 0, Math.PI*2);
          ctx.fill();
        }
      }
      for (let j=0; j<cfg.eddies.length; j++) {
        const [x,y,r] = cfg.eddies[j];
        const f = (t*.72 + j*.41) % 1;
        ctx.globalAlpha = .83 * Math.sin(Math.PI*f);
        ctx.lineWidth = small ? 1.15 : 1.6;
        ctx.beginPath();
        ctx.ellipse(x,y + f*4,r*(.36+f*.75),r*(.06+.17*f),0,.07*Math.PI,.91*Math.PI);
        ctx.stroke();
        ctx.fillRect(x-r*.46 + f*3,y+3,r*.43,1.1);
      }
      if (this.splash) {
        const {x,y,start} = this.splash;
        const f = Math.max(0,(ms-start)/740);
        if (f>=1) this.splash = null;
        else {
          ctx.globalAlpha = 1 - f;
          for (const k of [9,17]) {
            ctx.beginPath();
            ctx.ellipse(x,y,2+k*f,1+k*f*.34,0,0,Math.PI*2);
            ctx.stroke();
          }
          for (let i=-2;i<=2;i++) {
            ctx.beginPath();
            ctx.arc(x+i*f*8,y-(19-2*i*i)*4*f*(1-f),1.6,0,Math.PI*2);
            ctx.fill();
          }
        }
      }
      ctx.globalAlpha = 1;
      this.timer = setTimeout(() => { this.request = requestAnimationFrame(this.tick); }, 32);
    }
  }
  window.TownRiver = TownRiver;
})();
