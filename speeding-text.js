/* speeding-text.js — Speeding Text counter for the home page.
 *
 * A small standalone version of the React Bits Pro "Speeding Text" component.
 * It counts from `from` (0) to `value` (2027) over `duration` (2200 ms). Each
 * digit gets a horizontal blur that grows with how fast that digit is
 * changing, so the last digits smear the longest. It starts when it scrolls
 * into view, replays on click, and a swipe across it smears and leans it.
 *
 * Markup:
 *   <div data-speeding-text data-value="2027"></div>
 *
 * Optional data-* overrides: data-from, data-duration, data-decimals,
 * data-prefix, data-suffix, data-blur-strength, data-max-blur, data-lean,
 * data-separator="true", data-interactive="false", data-replay-on-click="false",
 * data-start-on-view="false".
 *
 * Screen readers get the final value once (aria-label); the moving digits
 * stay aria-hidden. With prefers-reduced-motion the final number shows at
 * once, with no count and no blur.
 */
(function () {
  "use strict";

  var SVG_NS = "http://www.w3.org/2000/svg";
  var uid = 0;

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function num(v, fallback) {
    if (v === null || v === undefined || v === "") return fallback;
    var n = Number(v);
    return isFinite(n) ? n : fallback;
  }

  /* Fast start, soft landing: what makes the number feel like it is racing. */
  function easeOutExpo(t) {
    return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
  }

  function formatNumber(v, decimals, group) {
    try {
      return Number(v).toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
        useGrouping: !!group
      });
    } catch (e) {
      return Number(v).toFixed(decimals);
    }
  }

  function digitAt(value, place, decimals) {
    var shifted = Math.floor(Math.abs(value) * Math.pow(10, decimals) + 1e-6);
    var div = Math.pow(10, place);
    return Math.floor(shifted / div) % 10;
  }

  function SpeedingText(el) {
    if (!el || el.__speedingText) return;
    el.__speedingText = true;

    var opts = {
      value: num(el.getAttribute("data-value"), 2027),
      from: num(el.getAttribute("data-from"), 0),
      duration: Math.max(0, num(el.getAttribute("data-duration"), 2200)),
      decimals: Math.max(0, Math.round(num(el.getAttribute("data-decimals"), 0))),
      prefix: el.getAttribute("data-prefix") || "",
      suffix: el.getAttribute("data-suffix") || "",
      blurStrength: num(el.getAttribute("data-blur-strength"), 1),
      maxBlur: num(el.getAttribute("data-max-blur"), 14),
      lean: num(el.getAttribute("data-lean"), 4),
      group: el.getAttribute("data-separator") === "true",
      interactive: el.getAttribute("data-interactive") !== "false",
      replayOnClick: el.getAttribute("data-replay-on-click") !== "false",
      startOnView: el.getAttribute("data-start-on-view") !== "false"
    };

    var id = ++uid;
    var finalNumber = formatNumber(opts.value, opts.decimals, opts.group);
    var finalText = opts.prefix + finalNumber + opts.suffix;
    var places = Math.max(finalNumber.replace(/\D/g, "").length, 1) + 2;

    el.classList.add("speeding-text");
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", finalText);

    /* Hidden sizer keeps the width and height of the final number, so the
       digits beside it do not jump around while the count grows. */
    var sizer = document.createElement("span");
    sizer.className = "st-sizer";
    sizer.setAttribute("aria-hidden", "true");
    sizer.textContent = finalText;

    var visual = document.createElement("span");
    visual.className = "st-visual";
    visual.setAttribute("aria-hidden", "true");

    /* One horizontal-only blur filter per digit position, plus one for the
       swipe smear on the whole line. */
    var defs = document.createElementNS(SVG_NS, "svg");
    defs.setAttribute("class", "st-defs");
    defs.setAttribute("width", "0");
    defs.setAttribute("height", "0");
    defs.setAttribute("aria-hidden", "true");
    defs.setAttribute("focusable", "false");
    var defsRoot = document.createElementNS(SVG_NS, "defs");
    defs.appendChild(defsRoot);

    function makeFilter(filterId) {
      var f = document.createElementNS(SVG_NS, "filter");
      f.setAttribute("id", filterId);
      f.setAttribute("x", "-200%");
      f.setAttribute("y", "-60%");
      f.setAttribute("width", "500%");
      f.setAttribute("height", "220%");
      f.setAttribute("color-interpolation-filters", "sRGB");
      var blur = document.createElementNS(SVG_NS, "feGaussianBlur");
      blur.setAttribute("stdDeviation", "0 0");
      f.appendChild(blur);
      defsRoot.appendChild(f);
      return blur;
    }

    var digitFilters = [];
    for (var p = 0; p < places; p++) {
      digitFilters.push(makeFilter("stf-" + id + "-" + p));
    }
    var swipeBlur = makeFilter("stsw-" + id);

    el.textContent = "";
    el.appendChild(sizer);
    el.appendChild(visual);
    el.appendChild(defs);

    var digitSpans = [];
    var lastNumberText = "";
    var raf = 0;
    var running = false;
    var started = false;
    var startTime = 0;
    var prevValue = opts.from;
    var prevFrameTime = 0;
    var swipe = { blur: 0, lean: 0, raf: 0 };
    var pointer = { x: 0, t: 0, active: false };

    function applySwipe() {
      swipeBlur.setAttribute("stdDeviation", swipe.blur.toFixed(2) + " 0");
      visual.style.filter = swipe.blur > 0.05 ? "url(#stsw-" + id + ")" : "none";
      visual.style.transform = Math.abs(swipe.lean) > 0.03
        ? "skewX(" + (-swipe.lean).toFixed(2) + "deg)"
        : "none";
    }

    function setDigitBlur(place, px) {
      var f = digitFilters[place];
      if (f) f.setAttribute("stdDeviation", px.toFixed(2) + " 0");
      var span = digitSpans[place];
      if (!span) return;
      span.style.filter = px > 0.05 ? "url(#stf-" + id + "-" + place + ")" : "none";
    }

    function clearBlur() {
      for (var i = 0; i < digitFilters.length; i++) {
        digitFilters[i].setAttribute("stdDeviation", "0 0");
      }
      for (var j = 0; j < digitSpans.length; j++) {
        if (digitSpans[j]) digitSpans[j].style.filter = "none";
      }
    }

    function render(numberText) {
      if (numberText === lastNumberText) return;
      lastNumberText = numberText;
      digitSpans = [];
      visual.textContent = "";

      function addText(cls, text) {
        if (!text) return;
        var span = document.createElement("span");
        span.className = cls;
        span.textContent = text;
        visual.appendChild(span);
      }

      addText("st-char st-affix", opts.prefix);

      var digits = numberText.replace(/\D/g, "");
      var place = digits.length - 1;
      for (var i = 0; i < numberText.length; i++) {
        var ch = numberText.charAt(i);
        var span = document.createElement("span");
        if (/[0-9]/.test(ch)) {
          span.className = "st-char st-digit";
          span.textContent = ch;
          digitSpans[place] = span;
          place--;
        } else {
          span.className = "st-char st-sep";
          span.textContent = ch;
        }
        visual.appendChild(span);
      }

      addText("st-char st-affix", opts.suffix);
    }

    function shapeBlur(value, frameDt) {
      var dt = frameDt > 0 ? frameDt : 16.7;
      var scale = 16.7 / Math.max(4, dt);
      var digitCount = lastNumberText.replace(/\D/g, "").length;
      for (var place = 0; place < digitCount; place++) {
        var cur = digitAt(value, place, opts.decimals);
        var old = digitAt(prevValue, place, opts.decimals);
        var diff = Math.abs(cur - old);
        if (diff > 5) diff = 10 - diff;
        var amount = Math.min(9, diff * scale);
        var px = Math.min(opts.maxBlur, amount * 2.4 * opts.blurStrength);
        setDigitBlur(place, px);
      }
    }

    function finish() {
      running = false;
      raf = 0;
      if (swipe.raf) { cancelAnimationFrame(swipe.raf); swipe.raf = 0; }
      swipe.blur = 0;
      swipe.lean = 0;
      applySwipe();
      render(finalNumber);
      clearBlur();
      el.setAttribute("data-state", "done");
    }

    function tick(now) {
      if (!running) return;
      var t = opts.duration > 0 ? clamp((now - startTime) / opts.duration, 0, 1) : 1;
      var value = opts.from + (opts.value - opts.from) * easeOutExpo(t);
      var text = formatNumber(value, opts.decimals, opts.group);
      var frameDt = prevFrameTime ? Math.min(80, now - prevFrameTime) : 16.7;

      render(text);
      shapeBlur(value, frameDt);

      prevValue = value;
      prevFrameTime = now;

      if (t < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        finish();
      }
    }

    function replay() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      running = true;
      prevValue = opts.from;
      prevFrameTime = 0;
      el.setAttribute("data-state", "running");
      startTime = performance.now();
      if (swipe.raf) { cancelAnimationFrame(swipe.raf); swipe.raf = 0; }
      swipe.blur = 0;
      swipe.lean = 0;
      applySwipe();
      render(formatNumber(opts.from, opts.decimals, opts.group));
      clearBlur();
      raf = requestAnimationFrame(tick);
    }

    var reduced = false;
    try {
      reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (e) {}

    function begin() {
      if (started) return;
      started = true;
      if (reduced || opts.duration <= 0) {
        render(finalNumber);
        clearBlur();
        el.setAttribute("data-state", "done");
        return;
      }
      replay();
    }

    /* ---- Swipe smear and lean ---- */
    function swipeStep() {
      swipe.raf = 0;
      swipe.blur *= 0.86;
      swipe.lean *= 0.86;
      if (swipe.blur < 0.05) swipe.blur = 0;
      if (Math.abs(swipe.lean) < 0.03) swipe.lean = 0;
      applySwipe();
      if (swipe.blur > 0 || swipe.lean !== 0) {
        swipe.raf = requestAnimationFrame(swipeStep);
      }
      pointer.active = false;
    }

    function onPointerMove(ev) {
      if (!opts.interactive || reduced) return;
      var now = performance.now();
      var x = ev.clientX;
      if (!pointer.active) {
        pointer.active = true;
        pointer.x = x;
        pointer.t = now;
        return;
      }
      var dt = now - pointer.t;
      if (dt < 1) return;
      var vx = (x - pointer.x) / dt;
      pointer.x = x;
      pointer.t = now;

      var motion = clamp(Math.abs(vx) * 12 * opts.blurStrength, 0, 10);
      swipe.blur = Math.max(swipe.blur, motion);
      swipe.lean = clamp(vx * 2.6, -opts.lean, opts.lean);
      applySwipe();
      if (!swipe.raf) swipe.raf = requestAnimationFrame(swipeStep);
    }

    function onPointerEnd() {
      pointer.active = false;
    }

    if (opts.interactive) {
      el.addEventListener("pointermove", onPointerMove, { passive: true });
      el.addEventListener("pointerleave", onPointerEnd, { passive: true });
      el.addEventListener("pointerup", onPointerEnd, { passive: true });
      el.addEventListener("pointercancel", onPointerEnd, { passive: true });
    }

    if (opts.replayOnClick) {
      el.addEventListener("click", function () {
        if (reduced) return;
        started = true;
        replay();
      });
    }

    /* Show the starting number right away, then wait for the viewport. */
    render(formatNumber(opts.from, opts.decimals, opts.group));
    el.setAttribute("data-state", "idle");

    if (!opts.startOnView || reduced || typeof IntersectionObserver !== "function") {
      begin();
      return;
    }

    var seen = false;
    try {
      var io = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting && !seen) {
            seen = true;
            io.disconnect();
            begin();
          }
        }
      }, { threshold: 0.15 });
      io.observe(el);
    } catch (e) {
      begin();
    }
  }

  function initAll() {
    var nodes = document.querySelectorAll("[data-speeding-text]");
    for (var i = 0; i < nodes.length; i++) SpeedingText(nodes[i]);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initAll);
  } else {
    initAll();
  }
})();
