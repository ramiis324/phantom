/* PixelClouds background — seasonal stand-in for the PixelSnow backdrop.
   White pixel-art clouds drift slowly across the top of the page and small
   white pixel birds cross in loose flocks now and then. Everything is drawn
   in white only (opacity gives the shading). Uses a plain 2D canvas, so it
   adds no extra WebGL context. pixel-snow.js stays untouched so the snow
   effect can come back by switching HOME_BACKDROP in index.html. */
(function () {
  "use strict";

  const CLOUD_SHAPES = [
    [
      "..........####............",
      "........########..........",
      "......###########..####...",
      "...#####################..",
      "..#######################.",
      ".#########################",
      "##########################",
      "oooooooooooooooooooooooooo",
      ".ooooooooooooooooooooooooo"
    ],
    [
      "......####........",
      "....########......",
      "..############....",
      ".############ooo..",
      "##############oooo",
      "oooooooooooooooooo",
      ".oooooooooooooooo."
    ],
    [
      "....####....",
      "..########..",
      ".##########.",
      "############",
      "oooooooooooo",
      ".oooooooooo."
    ]
  ];

  const BIRD_FRAMES = [
    [
      "##...##",
      ".##.##.",
      "..###..",
      "...#...",
      "......."
    ],
    [
      ".......",
      ".......",
      "###.###",
      "..###..",
      "...#..."
    ],
    [
      ".......",
      "...#...",
      "..###..",
      ".##.##.",
      "##...##"
    ]
  ];

  const LEVELS = 3;
  const LEVEL_SIZE = [0.75, 1, 1.35];
  const LEVEL_SPEED = [7, 11, 16];
  const LAYER_ALPHA = [0.42, 0.6, 0.78];
  const CLOUD_TONES = { "#": 255, o: 110 };
  const BIRD_TONES = { "#": 255 };
  const MAX_CLOUDS = 10;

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

  function createPixelClouds(container, options) {
    if (!container) return null;
    const opts = Object.assign(
      {
        density: 1,
        speed: 1,
        pixelSize: 4,
        birdSize: 3,
        light: false,
        paused: false,
        dpr: undefined
      },
      options || {}
    );

    const settings = {
      density: clampValue(opts.density, 0, 1),
      speed: opts.speed,
      pixelSize: Math.round(clampValue(opts.pixelSize, 1, 12)),
      birdSize: Math.round(clampValue(opts.birdSize, 1, 12)),
      light: !!opts.light,
      paused: !!opts.paused,
      dpr: opts.dpr
    };

    container.classList.add("pixel-clouds-container", "clouds-host");
    const canvas = document.createElement("canvas");
    canvas.className = "pixel-clouds-canvas";
    canvas.setAttribute("aria-hidden", "true");
    container.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      container.removeChild(canvas);
      container.classList.remove("pixel-clouds-container", "clouds-host");
      return null;
    }

    const reduce = (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) || false;
    const rng = seeded(3167);
    const clouds = [];
    let flock = null;
    let flockStarted = false;
    let nextFlockAt = 0;
    const view = { width: 1, height: 1, ratio: 1, skyBottom: 240, fade: 80 };
    const state = { time: 0 };
    let cloudAtlases = [];
    let cloudAtlasKey = "";
    let birdAtlases = [];
    let birdAtlasKey = "";
    let raf = 0;
    let last = 0;
    let visible = true;

    /* Cloud atlas: every shape (normal + mirrored) at one pixel size and
       depth level, baked as white with two opacity tones. */
    const buildCloudAtlas = (level) => {
      const cell = Math.max(1, Math.round(settings.pixelSize * LEVEL_SIZE[level] * view.ratio));
      const frames = [];
      let totalWidth = 0;
      let maxHeight = 0;
      const entries = [];
      CLOUD_SHAPES.forEach((shape, shapeIndex) => {
        const rows = shape.length;
        const cols = shape[0].length;
        for (let flip = 0; flip < 2; flip++) {
          const w = cols * cell;
          const h = rows * cell;
          entries.push({ shapeIndex, flip, sx: totalWidth, w, h });
          frames.push({ shapeIndex, flip, sx: totalWidth, w, h, cols, rows, shape });
          totalWidth += w;
          if (h > maxHeight) maxHeight = h;
        }
      });
      const atlas = document.createElement("canvas");
      atlas.width = Math.max(1, totalWidth);
      atlas.height = Math.max(1, maxHeight);
      const actx = atlas.getContext("2d");
      if (!actx) return null;
      for (const frame of frames) {
        const { shape, cols, rows, sx, flip } = frame;
        for (let y = 0; y < rows; y++) {
          for (let x = 0; x < cols; x++) {
            const mark = shape[y][flip ? cols - 1 - x : x];
            const tone = CLOUD_TONES[mark];
            if (!tone) continue;
            actx.fillStyle = "rgba(255,255,255," + (tone / 255) + ")";
            actx.fillRect(sx + x * cell, y * cell, cell, cell);
          }
        }
      }
      return { canvas: atlas, frames: entries, cell };
    };

    const ensureCloudAtlases = () => {
      const key = view.ratio + "|" + settings.pixelSize + "|" + (settings.light ? 1 : 0);
      if (key === cloudAtlasKey) return;
      cloudAtlasKey = key;
      cloudAtlases = [];
      for (let level = 0; level < LEVELS; level++) cloudAtlases.push(buildCloudAtlas(level));
    };

    /* Bird atlas: 3 flap frames per pixel size, white silhouettes. */
    const buildBirdAtlas = (cell) => {
      const rows = BIRD_FRAMES[0].length;
      const cols = BIRD_FRAMES[0][0].length;
      const fw = cols * cell;
      const fh = rows * cell;
      const atlas = document.createElement("canvas");
      atlas.width = Math.max(1, fw * BIRD_FRAMES.length);
      atlas.height = Math.max(1, fh);
      const actx = atlas.getContext("2d");
      if (!actx) return null;
      BIRD_FRAMES.forEach((frame, index) => {
        for (let y = 0; y < rows; y++) {
          for (let x = 0; x < cols; x++) {
            const tone = BIRD_TONES[frame[y][x]];
            if (!tone) continue;
            actx.fillStyle = "rgba(255,255,255," + (tone / 255) + ")";
            actx.fillRect(index * fw + x * cell, y * cell, cell, cell);
          }
        }
      });
      return { canvas: atlas, fw, fh };
    };

    const ensureBirdAtlases = () => {
      const key = view.ratio + "|" + settings.birdSize;
      if (key === birdAtlasKey) return;
      birdAtlasKey = key;
      const small = Math.max(1, Math.round(settings.birdSize * view.ratio));
      const big = Math.max(1, Math.round((settings.birdSize + 1) * view.ratio));
      birdAtlases = [buildBirdAtlas(small), buildBirdAtlas(big)];
    };

    const cloudFrame = (cloud) => {
      const entry = cloudAtlases[cloud.level];
      if (!entry) return null;
      return entry.frames[cloud.shape * 2 + cloud.flip];
    };

    const cloudAlpha = (level) => {
      const base = LAYER_ALPHA[level] * (settings.light ? 1.2 : 1);
      return Math.min(1, base) * settings.density;
    };

    const placeCloud = (cloud, index, count) => {
      const roll = rng();
      cloud.level = roll < 0.38 ? 0 : roll < 0.74 ? 1 : 2;
      cloud.shape = Math.floor(rng() * CLOUD_SHAPES.length);
      cloud.flip = rng() < 0.5 ? 1 : 0;
      cloud.drift = 0.8 + rng() * 0.45;
      cloud.x = ((index + 0.2 + rng() * 0.6) / count) * (view.width + 260) - 130;
      cloud.y = view.skyBottom * (0.08 + rng() * 0.58);
      cloud.alpha = cloudAlpha(cloud.level);
      return cloud;
    };

    const resetClouds = () => {
      clouds.length = 0;
      const target = Math.round(clampValue(view.width / 210, 4, MAX_CLOUDS));
      for (let i = 0; i < target; i++) clouds.push(placeCloud({}, i, target));
    };

    const respawnCloud = (cloud) => {
      const frame = cloudFrame(cloud);
      const half = frame ? frame.w / (2 * view.ratio) : 40;
      cloud.x = -half - 30 - rng() * 150;
      cloud.y = view.skyBottom * (0.08 + rng() * 0.58);
      const shape = Math.floor(rng() * CLOUD_SHAPES.length);
      cloud.shape = shape;
      cloud.flip = rng() < 0.5 ? 1 : 0;
    };

    const spawnFlock = (initial) => {
      const dir = initial ? 1 : rng() < 0.75 ? 1 : -1;
      const count = 3 + Math.floor(rng() * 4);
      const baseY = view.skyBottom * (0.16 + rng() * 0.44);
      const speed = 62 + rng() * 34;
      const x0 = initial
        ? view.width * (0.22 + rng() * 0.32)
        : dir > 0
          ? -50 - rng() * 60
          : view.width + 50 + rng() * 60;
      const big = rng() < 0.35;
      const birds = [];
      for (let i = 0; i < count; i++) {
        const bird = {
          phase: rng() * 4,
          flapRate: 2.2 + rng() * 1.2,
          glideSeed: rng() * Math.PI * 2,
          ox: 0,
          oy: 0,
          level: i === 0 && big ? 1 : rng() < 0.25 ? 1 : 0
        };
        if (i > 0) {
          const row = Math.ceil(i / 2);
          const side = i % 2 === 1 ? -1 : 1;
          bird.ox = -dir * row * (15 + rng() * 8);
          bird.oy = side * row * (7 + rng() * 4) + rng() * 5 - 2.5;
        }
        birds.push(bird);
      }
      flock = { dir, speed, baseY, x: x0, birds };
    };

    const cloudFade = (y) => {
      const start = view.skyBottom * 0.65;
      if (y <= start) return 1;
      if (y >= view.skyBottom) return 0;
      const t = (view.skyBottom - y) / (view.skyBottom - start);
      return t * t * (3 - 2 * t);
    };

    const edgeFade = (x) => {
      const edge = 70;
      const near = Math.min(x, view.width - x);
      if (near >= edge) return 1;
      return clampValue(near / edge, 0, 1);
    };

    const simulate = (s, dt) => {
      for (const cloud of clouds) {
        cloud.x += LEVEL_SPEED[cloud.level] * cloud.drift * s.speed * dt;
        const frame = cloudFrame(cloud);
        const half = frame ? frame.w / (2 * view.ratio) : 40;
        if (cloud.x - half > view.width + 30) respawnCloud(cloud);
      }
      if (!flock) {
        if (state.time >= nextFlockAt) spawnFlock(false);
      } else {
        flock.x += flock.dir * flock.speed * s.speed * dt;
        const gone = flock.dir > 0 ? flock.x > view.width + 190 : flock.x < -190;
        if (gone) {
          flock = null;
          nextFlockAt = state.time + 8 + rng() * 10;
        }
      }
    };

    const render = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = false;

      for (const cloud of clouds) {
        const entry = cloudAtlases[cloud.level];
        const frame = cloudFrame(cloud);
        if (!entry || !frame) continue;
        const alpha = cloud.alpha * cloudFade(cloud.y);
        if (alpha <= 0.002) continue;
        const dx = Math.round(cloud.x * view.ratio - frame.w / 2);
        const dy = Math.round(cloud.y * view.ratio - frame.h / 2);
        ctx.globalAlpha = alpha;
        ctx.drawImage(entry.canvas, frame.sx, 0, frame.w, frame.h, dx, dy, frame.w, frame.h);
      }

      if (flock) {
        const t = state.time;
        for (const bird of flock.birds) {
          const x = flock.x + bird.ox;
          const y = flock.baseY + bird.oy + Math.sin(t * 0.8 + bird.glideSeed) * 5;
          if (x < -40 || x > view.width + 40) continue;
          const atlas = birdAtlases[bird.level];
          if (!atlas) continue;
          const gliding = reduce || Math.sin(t * 0.45 + bird.glideSeed) > 0.6;
          let frame = 1;
          if (!gliding) {
            const step = Math.floor((t * bird.flapRate + bird.phase) % 4);
            frame = [0, 1, 2, 1][step];
          }
          const alpha = 0.9 * edgeFade(x);
          if (alpha <= 0.002) continue;
          const dx = Math.round(x * view.ratio - atlas.fw / 2);
          const dy = Math.round(y * view.ratio - atlas.fh / 2);
          ctx.globalAlpha = alpha;
          ctx.drawImage(
            atlas.canvas,
            frame * atlas.fw,
            0,
            atlas.fw,
            atlas.fh,
            dx,
            dy,
            atlas.fw,
            atlas.fh
          );
        }
      }
      ctx.globalAlpha = 1;
    };

    const frame = (now) => {
      raf = 0;
      if (!visible || document.hidden) return;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      const moving = !settings.paused && !reduce;
      if (moving) {
        state.time += dt;
        simulate(settings, dt);
      }
      render();
      if (moving) raf = requestAnimationFrame(frame);
      else last = 0;
    };

    const wake = () => {
      if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame);
    };

    /* The sky band ends a little below the search bar in host coordinates. */
    const measureSkyBottom = () => {
      const hostRect = container.getBoundingClientRect();
      let bottom = view.height * 0.5;
      const bar =
        document.querySelector("#games-view .search-wrap") ||
        document.querySelector("#games-view .game-bar");
      if (bar) {
        const rect = bar.getBoundingClientRect();
        if (rect.height > 0 && hostRect.height > 0) {
          bottom = rect.bottom - hostRect.top + 90;
        }
      }
      return clampValue(bottom, 180, view.height);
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
      view.skyBottom = measureSkyBottom();
      view.fade = Math.max(40, view.skyBottom * 0.35);
      ensureCloudAtlases();
      ensureBirdAtlases();
      resetClouds();
      if (!flockStarted) {
        flockStarted = true;
        spawnFlock(true);
        nextFlockAt = 9 + rng() * 9;
      }
      render();
      wake();
    };

    const onVisibility = () => {
      last = 0;
      wake();
    };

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
    window.addEventListener("resize", resize, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    resize();

    return {
      resize,
      width: () => view.width,
      setLightMode(on) {
        const light = !!on;
        if (settings.light === light) return;
        settings.light = light;
        for (const cloud of clouds) cloud.alpha = cloudAlpha(cloud.level);
        render();
        wake();
      },
      destroy() {
        cancelAnimationFrame(raf);
        resizeObserver.disconnect();
        intersection.disconnect();
        window.removeEventListener("resize", resize);
        document.removeEventListener("visibilitychange", onVisibility);
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
        container.classList.remove("pixel-clouds-container", "clouds-host");
      }
    };
  }

  window.createPixelClouds = createPixelClouds;
})();
