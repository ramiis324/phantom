/* Topographic background — flat 2D contour lines drawn on a WebGL2 canvas.
   A slowly drifting height field is sliced into thin elevation lines in one
   accent colour, with every fourth line drawn a little bolder like an index
   contour on a real map. The colour comes from the active site theme and can
   be changed live. The pointer gently pushes the lines around it. */
(function () {
  "use strict";

  const VERTEX = `#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

  const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uView;
uniform float uTime;
uniform float uScale;
uniform float uLevels;
uniform float uWidth;
uniform float uRatio;
uniform vec3 uColor;
uniform float uOpacity;
uniform float uReveal;
uniform vec4 uPointer;
out vec4 outColor;

float hash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

vec2 grad(vec2 p) {
  float a = hash(p) * 6.2831853;
  return vec2(cos(a), sin(a));
}

/* Gradient noise with a quintic curve keeps the contour shapes round. */
float gnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(grad(i), f);
  float b = dot(grad(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float c = dot(grad(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
  float d = dot(grad(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 0.75 + 0.5;
}

float fbm(vec2 p) {
  float sum = 0.0;
  float norm = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 3; i++) {
    sum += amp * gnoise(p);
    norm += amp;
    p = rot * p * 1.9;
    amp *= 0.42;
  }
  return sum / norm;
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uView) / uView.y;

  /* Hovering over the map makes the contour lines nearby bolder. */
  vec2 d = p - uPointer.xy;
  float hover = exp(-dot(d, d) / (uPointer.w * uPointer.w)) * uPointer.z;

  vec2 q = p * (2.05 * uScale) + vec2(uTime * 0.045, -uTime * 0.03);
  float h = fbm(q) * uLevels;

  float nearest = floor(h + 0.5);
  float dist = abs(h - nearest);
  float fw = max(fwidth(h), 0.0001);
  float pxDist = dist / fw;

  float major = step(mod(abs(nearest) + 0.5, 4.0), 1.0);
  float baseHalf = mix(uWidth * 0.5, uWidth * 0.95, major) * uRatio;
  float halfW = baseHalf * (1.0 + hover * 2.6);
  float cover = 1.0 - smoothstep(halfW - 0.75, halfW + 0.75, pxDist);
  float spacingFade = 1.0 - smoothstep(0.24, 0.52, fw);
  float alpha = cover * spacingFade * uOpacity * mix(0.62, 1.0, major) * mix(1.0, 1.25, hover) * uReveal;
  if (alpha < 0.002) discard;
  outColor = vec4(uColor * alpha, alpha);
}`;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  const compile = (gl, type, source) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    gl.deleteShader(shader);
    return null;
  };

  const link = (gl) => {
    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    const program = gl.createProgram();
    if (!vertex || !fragment || !program) return null;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, "aPosition");
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    const uniforms = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i);
      if (info) uniforms[info.name.replace(/\[0\]$/, "")] = gl.getUniformLocation(program, info.name);
    }
    return { program, uniforms };
  };

  function createTopo(container, options) {
    if (!container) return null;
    const opts = Object.assign(
      {
        color: "#9aa7ff",
        speed: 1,
        scale: 1,
        levels: 10,
        lineWidth: 1.15,
        opacity: 0.55,
        mouseInteraction: true,
        mouseStrength: 1,
        mouseRadius: 0.3,
        intro: true,
        lightMode: false,
        paused: false,
        dpr: undefined
      },
      options || {}
    );

    const settings = {
      color: String(opts.color),
      speed: opts.speed,
      scale: Math.max(0.1, opts.scale),
      levels: Math.max(1, opts.levels),
      lineWidth: Math.max(0.25, opts.lineWidth),
      opacity: clamp(opts.opacity, 0, 1),
      mouseInteraction: !!opts.mouseInteraction,
      mouseStrength: Math.max(0, opts.mouseStrength),
      mouseRadius: Math.max(0.02, opts.mouseRadius),
      intro: !!opts.intro,
      lightMode: !!opts.lightMode,
      paused: !!opts.paused,
      dpr: opts.dpr
    };

    container.classList.add("topo-container");
    const canvas = document.createElement("canvas");
    canvas.className = "topo-canvas";
    canvas.setAttribute("aria-hidden", "true");
    container.appendChild(canvas);

    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false
    });
    if (!gl) {
      container.removeChild(canvas);
      container.classList.remove("topo-container");
      return null;
    }

    const program = link(gl);
    if (!program) {
      container.removeChild(canvas);
      container.classList.remove("topo-container");
      return null;
    }

    const buffer = gl.createBuffer();
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const colorCache = new Map();
    const toRgb = (value) => {
      if (colorCache.has(value)) return colorCache.get(value);
      let rgb = [0.6, 0.65, 1];
      if (probe) {
        probe.clearRect(0, 0, 1, 1);
        probe.fillStyle = "#010203";
        probe.fillStyle = value;
        probe.fillRect(0, 0, 1, 1);
        const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
        if (!(r === 1 && g === 2 && b === 3)) rgb = [r / 255, g / 255, b / 255];
      }
      colorCache.set(value, rgb);
      return rgb;
    };

    const reduce = (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) || false;
    const view = { width: 1, height: 1, ratio: 1 };
    const state = { time: 0, intro: settings.intro && !reduce ? 0 : 1, push: 0 };
    const pointer = { x: 0, y: 0, inside: false };
    let raf = 0;
    let last = 0;
    let visible = true;

    const render = () => {
      const s = settings;
      const u = program.uniforms;
      const reveal = 1 - Math.pow(1 - state.intro, 3);
      const p = view.height > 0 ? view.height : 1;
      const px = (pointer.x - view.width / 2) / p;
      const py = (view.height - pointer.y - view.height / 2) / p;
      gl.bindVertexArray(vao);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program.program);
      gl.uniform2f(u.uView, canvas.width, canvas.height);
      gl.uniform1f(u.uTime, state.time);
      gl.uniform1f(u.uScale, s.scale);
      gl.uniform1f(u.uLevels, s.levels);
      gl.uniform1f(u.uWidth, s.lineWidth);
      gl.uniform1f(u.uRatio, view.ratio);
      gl.uniform3fv(u.uColor, toRgb(s.color));
      gl.uniform1f(u.uOpacity, s.opacity * (s.lightMode ? 1.22 : 1));
      gl.uniform1f(u.uReveal, reveal);
      gl.uniform4f(u.uPointer, px, py, state.push * s.mouseStrength, s.mouseRadius);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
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
      if (!s.intro || reduce) state.intro = 1;
      else if (state.intro < 1) state.intro = Math.min(1, state.intro + dt / 1.8);
      if (moving) state.time += dt * s.speed;
      render();
      if (moving || state.intro < 1 || Math.abs(goal - state.push) > 0.001) {
        raf = requestAnimationFrame(frame);
      } else {
        last = 0;
      }
    };

    const wake = () => {
      if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame);
    };

    const resize = () => {
      const width = Math.max(1, container.clientWidth);
      const height = Math.max(1, container.clientHeight);
      const ratio = Math.min(settings.dpr || window.devicePixelRatio || 1, 2);
      view.width = width;
      view.height = height;
      view.ratio = ratio;
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      render();
      wake();
    };

    const onPointerMove = (event) => {
      const rect = container.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      pointer.x = x;
      pointer.y = y;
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
    document.documentElement.addEventListener("pointerleave", onPointerLeave);
    document.addEventListener("visibilitychange", onVisibility);
    resize();

    return {
      resize,
      width: () => view.width,
      setColor(value) {
        settings.color = String(value);
        render();
        wake();
      },
      setLightMode(on) {
        const light = !!on;
        if (settings.lightMode === light) return;
        settings.lightMode = light;
        render();
        wake();
      },
      destroy() {
        cancelAnimationFrame(raf);
        resizeObserver.disconnect();
        intersection.disconnect();
        window.removeEventListener("pointermove", onPointerMove);
        document.documentElement.removeEventListener("pointerleave", onPointerLeave);
        document.removeEventListener("visibilitychange", onVisibility);
        gl.deleteProgram(program.program);
        gl.deleteBuffer(buffer);
        gl.deleteVertexArray(vao);
        const lose = gl.getExtension("WEBGL_lose_context");
        if (lose) lose.loseContext();
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
        container.classList.remove("topo-container");
      }
    };
  }

  window.createTopo = createTopo;
})();
