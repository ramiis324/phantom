/* PixelPetals background — seasonal stand-in for the PixelSnow backdrop.
   Pixel-art blossom petals blow in from the left edge, glide across the
   wind, and fade out a little below the search bar. Draws on a plain 2D
   canvas, so it adds no extra WebGL context. pixel-snow.js stays untouched
   so the snow effect can come back by switching HOME_BACKDROP in index.html. */
(function () {
  "use strict";

  const SHAPES = [
    [
      "..#.#..",
      "..###..",
      ".#####.",
      "o#####o",
      "o##o##o",
      ".ooxoo.",
      "..oxo..",
      "...x..."
    ],
    [
      "..#..",
      ".o#o.",
      ".o#o.",
      "o##xo",
      "o#xxo",
      ".oxo.",
      "..o.."
    ],
    [
      ".##...",
      "o##o..",
      "o#xxo.",
      ".oxxxo",
      "..oox."
    ]
  ];

  const PALETTES = {
    night: { light: "#fff1f7", mid: "#fbcfe8", dark: "#f472b6" },
    day: { light: "#fbcfe8", mid: "#f472b6", dark: "#be185d" }
  };

  const FRAMES = 12;
  const GRID = 13;
  const LEVELS = 3;
  const LEVEL_WEIGHTS = [0.42, 0.36, 0.22];
  const LEVEL_PARALLAX = [0.62, 0.85, 1.12];
  const LEVEL_FALL = [9, 14, 20];
  const LEVEL_BOB = [14, 20, 28];
  const LEVEL_SIZE = [0.7, 1, 1.4];
  const MAX_PETALS = 180;
  const WIND_SPEED = 118;

  const clampValue = (value, min, max) => Math.min(max, Math.max(min, value));

  const seeded = (seed) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  function createPixelPetals(container, options) {
    if (!container) return null;
    const opts = Object.assign(
      {
        density: 0.65,
        speed: 1,
        wind: 1,
        pixelSize: 3,
        fadeOffset: 34,
        mouseInteraction: true,
        light: false,
        paused: false,
        dpr: undefined
      },
      options || {}
    );

    const settings = {
      density: clampValue(opts.density, 0, 1),
      speed: opts.speed,
      wind: opts.wind,
      pixelSize: Math.round(clampValue(opts.pixelSize, 1, 12)),
      fadeOffset: Math.max(0, opts.fadeOffset),
      mouseInteraction: !!opts.mouseInteraction,
      light: !!opts.light,
      paused: !!opts.paused,
      dpr: opts.dpr
    };

    container.classList.add("pixel-petals-container", "petals-host");
    const canvas = document.createElement("canvas");
    canvas.className = "pixel-petals-canvas";
    canvas.setAttribute("aria-hidden", "true");
    container.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      container.removeChild(canvas);
      container.classList.remove("pixel-petals-container", "petals-host");
      return null;
    }

    const reduce = (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) || false;
    const rng = seeded(8821);
    const petals = [];
    const view = { width: 1, height: 1, ratio: 1, cutoff: 200, fade: 60 };
    const pointer = { x: 0, y: 0, vx: 0, vy: 0, inside: false, time: 0 };
    const state = { time: 0, push: 0 };
    let atlases = [];
    let atlasKey = "";
    let raf = 0;
    let last = 0;
    let visible = true;

    /* Pre-render each shape at FRAMES rotations for every depth level and
       for the current theme. One atlas per level keeps drawImage 1:1. */
    const ensureAtlases = () => {
      const key = view.ratio + "|" + settings.pixelSize + "|" + (settings.light ? "day" : "night");
      if (key === atlasKey) return;
      atlasKey = key;
      const palette = settings.light ? PALETTES.day : PALETTES.night;
      const cols = SHAPES.length * FRAMES;
      atlases = [];
      for (let level = 0; level < LEVELS; level++) {
        const cell = Math.max(1, Math.round(settings.pixelSize * LEVEL_SIZE[level] * view.ratio));
        const frameW = GRID * cell;
        const frameH = GRID * cell;
        const atlas = document.createElement("canvas");
        atlas.width = cols * frameW;
        atlas.height = frameH;
        const actx = atlas.getContext("2d");
        if (!actx) {
          atlases.push(null);
          continue;
        }
        SHAPES.forEach((shape, shapeIndex) => {
          const rows = shape.length;
          const width = shape[0].length;
          for (let f = 0; f < FRAMES; f++) {
            const angle = (f / FRAMES) * Math.PI * 2;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            const ox = (shapeIndex * FRAMES + f) * frameW;
            for (let gy = 0; gy < GRID; gy++) {
              for (let gx = 0; gx < GRID; gx++) {
                const dx = gx - (GRID - 1) / 2;
                const dy = gy - (GRID - 1) / 2;
                const sx = Math.round(dx * cos + dy * sin + (width - 1) / 2);
                const sy = Math.round(-dx * sin + dy * cos + (rows - 1) / 2);
                if (sx < 0 || sy < 0 || sx >= width || sy >= rows) continue;
                const mark = shape[sy][sx];
                if (mark === ".") continue;
                actx.fillStyle = palette[mark === "#" ? "light" : mark === "o" ? "mid" : "dark"];
                actx.fillRect(ox + gx * cell, gy * cell, cell, cell);
              }
            }
          }
        });
        atlases.push({ canvas: atlas, frameW, frameH });
      }
    };

    const pickLevel = (r) => {
      let total = 0;
      for (let level = 0; level < LEVELS; level++) {
        total += LEVEL_WEIGHTS[level];
        if (r <= total) return level;
      }
      return LEVELS - 1;
    };

    const spawn = (petal, initial) => {
      petal.level = pickLevel(rng());
      if (initial) {
        petal.x = rng() * view.width;
        petal.y = rng() * view.cutoff;
        petal.vy = 0;
      } else if (rng() < 0.3) {
        /* Some petals blow in from the top, left of centre. */
        petal.x = rng() * view.width * 0.55;
        petal.y = -30 - rng() * 30;
        petal.vy = 0;
      } else {
        /* Most come in from the left edge, at any height above the fade. */
        petal.x = -40 - rng() * 70;
        petal.y = rng() * Math.max(20, view.cutoff - view.fade * 0.5);
        petal.vy = 0;
      }
      petal.vx = initial ? WIND_SPEED * LEVEL_PARALLAX[petal.level] * 0.5 : 0;
      const shapeRoll = rng();
      petal.shape = shapeRoll < 0.5 ? 0 : shapeRoll < 0.82 ? 1 : 2;
      petal.phase = rng() * Math.PI * 2;
      petal.bobRate = 0.45 + rng() * 0.55;
      petal.gustRate = 0.35 + rng() * 0.45;
      petal.flutterRate = 0.8 + rng() * 1.4;
      petal.drift = 0.78 + rng() * 0.5;
      petal.frame0 = rng() * FRAMES;
      petal.swingAmp = 1.4 + rng() * 2.4;
      petal.spin = rng() < 0.25;
      petal.spinRate = (rng() < 0.5 ? -1 : 1) * (4 + rng() * 6);
      petal.frame = rng() * FRAMES;
    };

    const populate = () => {
      const target = Math.round(
        clampValue((view.width * view.cutoff * settings.density) / 2400, 0, MAX_PETALS)
      );
      while (petals.length < target) {
        const petal = {};
        spawn(petal, true);
        petals.push(petal);
      }
      if (petals.length > target) petals.length = target;
    };

    const simulate = (s, dt) => {
      const windSpeed = s.wind * WIND_SPEED;
      const fall = s.speed;
      const radius = 120;
      const pushing = state.push > 0.001 && pointer.inside;
      const ease = 1 - Math.exp(-dt * 1.6);
      for (const petal of petals) {
        const level = petal.level;
        const parallax = LEVEL_PARALLAX[level];
        /* Steady wind from the left with soft gusts. */
        const gust = 1 + 0.28 * Math.sin(state.time * petal.gustRate + petal.phase * 1.7);
        const targetX = windSpeed * parallax * petal.drift * gust;
        /* Glide: slow sink plus a gentle lift, so petals float up and down. */
        const bob = Math.sin(state.time * petal.bobRate * 2.2 + petal.phase) * LEVEL_BOB[level];
        const targetY = (LEVEL_FALL[level] * parallax + bob) * fall;
        petal.vx += (targetX - petal.vx) * ease;
        petal.vy += (targetY - petal.vy) * ease;
        if (pushing) {
          const dx = petal.x - pointer.x;
          const dy = petal.y - pointer.y;
          const distance = Math.hypot(dx, dy);
          if (distance < radius && distance > 0.001) {
            const near = 1 - distance / radius;
            const repel = near * near * near * state.push * 1200 * dt;
            const carry = near * near * state.push * dt * 3;
            petal.vx += (dx / distance) * repel + pointer.vx * carry;
            petal.vy += (dy / distance) * repel + pointer.vy * carry;
          }
        }
        petal.x += petal.vx * dt;
        petal.y += petal.vy * dt;
        if (petal.spin) petal.frame = (((petal.frame + petal.spinRate * dt) % FRAMES) + FRAMES) % FRAMES;

        /* Respawn at the windward edges once a petal is gone. */
        if (petal.x > view.width + 50 || petal.y > view.cutoff + 12 || petal.y < -130) {
          spawn(petal, false);
        } else if (petal.x < -120) {
          petal.x = -40 - rng() * 40;
        }
      }
    };

    const alphaAt = (y) => {
      const start = view.cutoff - view.fade;
      if (y <= start) return 1;
      if (y >= view.cutoff) return 0;
      const t = (view.cutoff - y) / view.fade;
      return t * t * (3 - 2 * t);
    };

    const render = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = false;
      if (!atlases.length) return;
      for (const petal of petals) {
        const alpha = alphaAt(petal.y);
        if (alpha <= 0.001) continue;
        const entry = atlases[petal.level];
        if (!entry) continue;
        let frame = petal.spin
          ? petal.frame
          : petal.frame0 + Math.sin(state.time * petal.flutterRate + petal.phase) * petal.swingAmp;
        frame = ((Math.round(frame) % FRAMES) + FRAMES) % FRAMES;
        const sx = (petal.shape * FRAMES + frame) * entry.frameW;
        const dx = Math.round(petal.x * view.ratio - entry.frameW / 2);
        const dy = Math.round(petal.y * view.ratio - entry.frameH / 2);
        ctx.globalAlpha = alpha * 0.95;
        ctx.drawImage(
          entry.canvas,
          sx,
          0,
          entry.frameW,
          entry.frameH,
          dx,
          dy,
          entry.frameW,
          entry.frameH
        );
      }
      ctx.globalAlpha = 1;
    };

    const frame = (now) => {
      raf = 0;
      if (!visible || document.hidden) return;
      const s = settings;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      const moving = !s.paused && !reduce;
      const goal = s.mouseInteraction && pointer.inside && !reduce ? 1 : 0;
      state.push += (goal - state.push) * (1 - Math.exp(-dt * (goal ? 6 : 3)));
      pointer.vx *= Math.exp(-dt * 6);
      pointer.vy *= Math.exp(-dt * 6);
      populate();
      if (moving) {
        state.time += dt;
        simulate(s, dt);
      }
      render();
      if (moving || Math.abs(goal - state.push) > 0.001) raf = requestAnimationFrame(frame);
      else last = 0;
    };

    const wake = () => {
      if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame);
    };

    /* The fade line sits a little under the search bar in host coordinates. */
    const measureCutoff = () => {
      const hostRect = container.getBoundingClientRect();
      let cutoff = view.height * 0.36;
      const bar =
        document.querySelector("#games-view .search-wrap") ||
        document.querySelector("#games-view .game-bar");
      if (bar) {
        const rect = bar.getBoundingClientRect();
        if (rect.height > 0 && hostRect.height > 0) {
          cutoff = rect.bottom - hostRect.top + settings.fadeOffset;
        }
      }
      return clampValue(cutoff, 90, view.height);
    };

    const resize = () => {
      const s = settings;
      const width = Math.max(1, container.clientWidth);
      const height = Math.max(1, container.clientHeight);
      const ratio = Math.min(s.dpr || window.devicePixelRatio || 1, 2);
      view.width = width;
      view.height = height;
      view.ratio = ratio;
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      view.cutoff = measureCutoff();
      view.fade = clampValue(view.cutoff * 0.3, 24, 72);
      ensureAtlases();
      populate();
      render();
      wake();
    };

    const onPointerMove = (event) => {
      const rect = container.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const now = performance.now();
      if (pointer.inside && pointer.time) {
        const elapsed = Math.max(1, now - pointer.time) / 1000;
        pointer.vx = clampValue((x - pointer.x) / elapsed, -3000, 3000);
        pointer.vy = clampValue((y - pointer.y) / elapsed, -3000, 3000);
      }
      pointer.x = x;
      pointer.y = y;
      pointer.time = now;
      pointer.inside = x >= 0 && y >= 0 && x <= rect.width && y <= rect.height;
      wake();
    };

    const onPointerLeave = () => {
      pointer.inside = false;
      wake();
    };

    const onVisibility = () => {
      last = 0;
      wake();
    };

    const onWindowResize = () => resize();

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(container);
    const intersection = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible) {
        last = 0;
        wake();
      }
    });
    intersection.observe(container);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("resize", onWindowResize, { passive: true });
    document.documentElement.addEventListener("pointerleave", onPointerLeave);
    document.addEventListener("visibilitychange", onVisibility);
    resize();

    return {
      resize,
      width: () => view.width,
      cutoff: () => view.cutoff,
      setLightMode(on) {
        const light = !!on;
        if (settings.light === light) return;
        settings.light = light;
        ensureAtlases();
        render();
        wake();
      },
      destroy() {
        cancelAnimationFrame(raf);
        resizeObserver.disconnect();
        intersection.disconnect();
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("resize", onWindowResize);
        document.documentElement.removeEventListener("pointerleave", onPointerLeave);
        document.removeEventListener("visibilitychange", onVisibility);
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
        container.classList.remove("pixel-petals-container", "petals-host");
      }
    };
  }

  window.createPixelPetals = createPixelPetals;
})();
