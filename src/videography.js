/*!
 * SÄHV Studio — Videograafia spatial canvas + reusable accordion menu
 *
 * Two modes:
 *  - Full canvas: [data-svp-root] with viewport/world/hub + tiles. Desktop gets a
 *    fixed 100vw × 100vh "outer-in" scatter (corners/edges first, even fill, ≤10%
 *    overlap). Mobile gets a single full-width column above and below the hub
 *    with vertical-only native scrolling.
 *  - Standalone menu: any [data-svp-hub] (e.g. #center-hub pasted on another
 *    page) wires the accordion with no videos required.
 *
 * Extras: ?layout=1 drag mode with a "Copy positions" toolbar, manual placement via
 * data-svp-positions="x,y;x,y;…" (percentages, DOM order), instant outward push on
 * menu open, click-to-zoom, 500 ms mosaic reveal.
 */
(function () {
  'use strict';

  var SCRIPT = document.currentScript;
  var DEFAULT_BASE = SCRIPT && SCRIPT.src
    ? SCRIPT.src.replace(/\/src\/[^\/?#]*([?#].*)?$/, '/assets/videos/')
    : 'assets/videos/';
  var REVEAL_MS = 500;
  var MOSAIC_COLS = [4, 6, 9, 13, 19, 28, 40, 58, 84];
  var MOBILE_MAX = 767;
  var MAX_OVERLAP = 0.1;
  var ZONES = {
    top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0],
    'top-left': [-1, -1], 'top-right': [1, -1], 'bottom-left': [-1, 1], 'bottom-right': [1, 1]
  };
  var ITEM = '[data-svp-item], .svp-menu-item';
  var PANEL = '[data-svp-panel], .svp-panel';
  var TRIGGER = '[data-svp-trigger], .svp-menu-link';

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function rng(seed) {
    return function () {
      seed = (seed + 0x6d2b79f5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function parseAspect(v) {
    if (!v) return 0;
    var p = String(v).trim().split(/[:\/x]/);
    var a = p.length === 2 ? parseFloat(p[0]) / parseFloat(p[1]) : parseFloat(p[0]);
    return a > 0 && isFinite(a) ? a : 0;
  }
  function resolveSrc(src, base) {
    return /^(https?:)?\/\/|^\/|^data:/.test(src) ? src : base + src;
  }

  /* ---------- Accordion menu (shared by canvas + standalone pages) ---------- */

  function panelFor(scope, trigger) {
    var item = trigger.closest && trigger.closest(ITEM);
    if (item && scope.contains(item)) {
      var own = Array.prototype.find.call(item.querySelectorAll(PANEL), function (p) { return p.closest(ITEM) === item; });
      if (own) return own;
    }
    var key = trigger.getAttribute('data-svp-trigger');
    if (!key) return null;
    return Array.prototype.find.call(scope.querySelectorAll(PANEL), function (p) { return p.getAttribute('data-svp-panel') === key; }) || null;
  }

  function wireMenu(scope, hub, opts) {
    opts = opts || {};
    var openPanel = null;

    // Keep overflow hidden while a panel animates open; enable scrolling only
    // afterwards and only if the content actually exceeds the max height.
    function armScroll(panel) {
      var inner = panel && panel.querySelector('.svp-panel__inner');
      if (!inner) return;
      clearTimeout(inner.__svpScrollT);
      inner.__svpScrollT = setTimeout(function () {
        if (panel.classList.contains('is-open') && inner.scrollHeight > inner.clientHeight + 1) {
          inner.classList.add('svp-can-scroll');
        }
      }, 450);
    }

    function setOpen(panel) {
      openPanel = panel;
      scope.querySelectorAll(PANEL).forEach(function (p) {
        var on = p === panel;
        p.classList.toggle('is-open', on);
        p.setAttribute('aria-hidden', on ? 'false' : 'true');
        var inner = p.querySelector('.svp-panel__inner');
        if (inner && !on) { inner.classList.remove('svp-can-scroll'); clearTimeout(inner.__svpScrollT); }
        var item = p.closest(ITEM);
        if (item) item.classList.toggle('is-open', on);
      });
      scope.querySelectorAll(TRIGGER).forEach(function (b) {
        var on = !!panel && panelFor(scope, b) === panel;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-expanded', on ? 'true' : 'false');
      });
      hub.classList.toggle('is-expanded', !!panel);
      armScroll(panel);
      if (opts.onToggle) opts.onToggle(panel);
    }

    scope.addEventListener('click', function (e) {
      var trigger = e.target.closest && e.target.closest(TRIGGER);
      if (!trigger || !scope.contains(trigger)) return;
      var panel = panelFor(scope, trigger);
      if (!panel) return;
      e.preventDefault();
      setOpen(openPanel === panel ? null : panel);
    });
    scope.querySelectorAll(TRIGGER).forEach(function (b) { if (panelFor(scope, b)) b.setAttribute('aria-expanded', 'false'); });
    scope.querySelectorAll(PANEL).forEach(function (p) { p.setAttribute('aria-hidden', 'true'); });
    if (opts.esc !== false) {
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && openPanel) setOpen(null); });
    }
    return { setOpen: setOpen, isOpen: function () { return openPanel; } };
  }

  /* ---------- Full canvas ---------- */

  function init(root) {
    if (root.__svp) return;
    root.__svp = true;

    var viewport = root.querySelector('[data-svp-viewport]');
    var world = root.querySelector('[data-svp-world]');
    var hub = root.querySelector('[data-svp-hub]');
    if (!hub) return;
    var hasCanvas = !!(viewport && world);

    var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var editMode = /[?&]layout=1/i.test(location.search);

    var ds = root.dataset;
    var base = ds.svpSrc || DEFAULT_BASE;
    if (base.slice(-1) !== '/') base += '/';
    var pattern = ds.svpPattern || 'clip-{nn}.webp';
    var count = parseInt(ds.svpCount, 10) || 24;
    var aspects = (ds.svpAspects || '').split(',').map(parseAspect);

    if (hasCanvas) {
      document.documentElement.classList.add('svp-lock');
      root.classList.add('svp-no-anim');
    }

    var vw = 0, vh = 0, mobile = false, hubGap = 28, margin = 14;
    var hubBase = { w: 0, h: 0 };
    var hubNow = { w: 0, h: 0 };
    var zoom = null;
    var originY = 0;
    var sizer = null;
    var lastR = null;

    /* ---------- Tiles (Navigator / DOM order = placement order) ---------- */

    var rand = rng(20210);
    var tiles = [];

    function buildTile(el, src, aspect, title, i) {
      el.classList.add('svp-tile');
      el.setAttribute('data-svp-tile', '');
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('aria-label', title || 'Video ' + (i + 1));
      var inner = el.querySelector('.svp-tile__inner');
      if (!inner) { inner = document.createElement('div'); inner.className = 'svp-tile__inner'; el.appendChild(inner); }
      var img = document.createElement('img');
      img.className = 'svp-tile__img';
      img.alt = title || '';
      img.decoding = 'async';
      img.draggable = false;
      var canvas = document.createElement('canvas');
      canvas.className = 'svp-tile__mosaic';
      canvas.setAttribute('aria-hidden', 'true');
      inner.appendChild(img);
      inner.appendChild(canvas);
      var order = parseFloat(el.getAttribute('data-svp-order'));
      return {
        el: el, img: img, canvas: canvas, src: src, idx: i,
        order: isFinite(order) ? order : i,
        zone: ZONES[(el.getAttribute('data-svp-zone') || '').trim().toLowerCase()] || null,
        aspect: aspect || 16 / 9, fixedAspect: !!aspect,
        sizeF: 0.92 + rand() * 0.16,
        jx: rand(), jy: rand(), sx: rand() < 0.5 ? -1 : 1, sy: rand() < 0.5 ? -1 : 1,
        w: 0, h: 0, hx: 0, hy: 0, tx: 0, ty: 0, scale: 1, z: 0, wAuto: 0, loaded: false, lastT: ''
      };
    }

    var ordered = [];
    if (hasCanvas) {
      var authored = world.querySelectorAll('[data-svp-tile]');
      if (authored.length) {
        Array.prototype.forEach.call(authored, function (el, i) {
          var src = el.getAttribute('data-src') || pattern.replace('{nn}', pad2(i + 1)).replace('{n}', String(i + 1));
          tiles.push(buildTile(el, resolveSrc(src, base), parseAspect(el.getAttribute('data-aspect')), el.getAttribute('data-title'), i));
          world.appendChild(el);
        });
      } else {
        var frag = document.createDocumentFragment();
        for (var i = 0; i < count; i++) {
          var el = document.createElement('div');
          tiles.push(buildTile(el, base + pattern.replace('{nn}', pad2(i + 1)).replace('{n}', String(i + 1)), aspects[i], '', i));
          frag.appendChild(el);
        }
        world.appendChild(frag);
      }
      ordered = tiles.slice().sort(function (a, b) { return a.order - b.order || a.idx - b.idx; });
    }

    /* ---------- Hub measuring (predicts the final size before CSS transitions run) ---------- */

    function measureHub(panel) {
      var clone = hub.cloneNode(true);
      clone.removeAttribute('id');
      clone.querySelectorAll('[id]').forEach(function (n) { n.removeAttribute('id'); });
      clone.classList.add('svp-hub--measure');
      clone.classList.toggle('is-expanded', !!panel);
      clone.setAttribute('aria-hidden', 'true');
      var panels = clone.querySelectorAll(PANEL);
      var real = hub.querySelectorAll(PANEL);
      Array.prototype.forEach.call(panels, function (p, k) { p.classList.toggle('is-open', real[k] === panel); });
      (world || document.body).appendChild(clone);
      var r = { w: clone.offsetWidth, h: clone.offsetHeight };
      (world || document.body).removeChild(clone);
      return r;
    }

    /* ---------- Outer-in scatter layout (desktop) ---------- */

    function layoutRect() {
      var w = vw - 2 * margin;
      if (!mobile) return { w: w, h: vh - 2 * margin };
      var tw = vw * 0.42, th = tw * 9 / 16;
      var need = ordered.length * tw * th / 0.5 + (hubBase.w + 2 * hubGap) * (hubBase.h + 2 * hubGap);
      return { w: w, h: Math.max(vh - 2 * margin, need / w) };
    }

    function makeSlots(R, w0, h0, n) {
      var dx = R.w / 2 - w0 / 2, dy = R.h / 2 - h0 / 2;
      var ex = (hubBase.w / 2 + hubGap) + w0 / 2, ey = (hubBase.h / 2 + hubGap) + h0 / 2;
      var ox = w0 * 0.42, oy = h0 * 0.42;
      var step = Math.max(6, Math.sqrt(((R.w + 2 * ox) * (R.h + 2 * oy)) / 2600));
      var S = [];
      for (var x = -dx - ox; x <= dx + ox + 0.01; x += step) {
        for (var y = -dy - oy; y <= dy + oy + 0.01; y += step) {
          if (Math.abs(x) < ex && Math.abs(y) < ey) continue;
          S.push(x, y);
        }
      }
      var ns = S.length / 2;
      var r = rng(4242);
      var P = [[-dx, -dy, 1], [dx, -dy, 1], [dx, dy, 1], [-dx, dy, 1]];
      while (P.length < n) { var k = Math.floor(r() * ns) * 2; P.push([S[k] + r(), S[k + 1] + r(), 0]); }
      var m = P.length, sx = new Float64Array(m), sy = new Float64Array(m), sc = new Float64Array(m);
      for (var it = 0; it < 36; it++) {
        sx.fill(0); sy.fill(0); sc.fill(0);
        for (var s = 0; s < ns; s++) {
          var px = S[2 * s], py = S[2 * s + 1], best = 0, bd = Infinity;
          for (var q = 0; q < m; q++) {
            var ddx = (px - P[q][0]) / w0, ddy = (py - P[q][1]) / h0, d = ddx * ddx + ddy * ddy;
            if (d < bd) { bd = d; best = q; }
          }
          sx[best] += px; sy[best] += py; sc[best]++;
        }
        for (q = 0; q < m; q++) {
          if (P[q][2] || !sc[q]) continue;
          P[q][0] = clamp(sx[q] / sc[q], -dx, dx);
          P[q][1] = clamp(sy[q] / sc[q], -dy, dy);
        }
      }
      return P.map(function (p) {
        var e = { x: p[0], y: p[1], left: p[0] <= -dx + w0 * 0.3, right: p[0] >= dx - w0 * 0.3,
          top: p[1] <= -dy + h0 * 0.3, bottom: p[1] >= dy - h0 * 0.3 };
        e.outer = e.left || e.right || e.top || e.bottom;
        return e;
      });
    }

    function orderSlots(slots, R) {
      var a0 = Math.atan2(-R.h, -R.w);
      function ang(s) { var a = Math.atan2(s.y, s.x) - a0; return a < 0 ? a + Math.PI * 2 : a; }
      return slots.slice().sort(function (a, b) { return (b.outer - a.outer) || (ang(a) - ang(b)); });
    }

    function sizeTile(t, area) {
      var a = area * t.sizeF;
      t.w = Math.sqrt(a * t.aspect) * t.scale;
      t.h = t.w / t.aspect;
      t.wAuto = t.w / t.scale;
    }

    function overlapArea(a, b) {
      var ix = Math.min(a.hx + a.w / 2, b.hx + b.w / 2) - Math.max(a.hx - a.w / 2, b.hx - b.w / 2);
      var iy = Math.min(a.hy + a.h / 2, b.hy + b.h / 2) - Math.max(a.hy - a.h / 2, b.hy - b.h / 2);
      return ix > 0 && iy > 0 ? { ix: ix, iy: iy } : null;
    }

    function relax(R, hw, hh, iterations) {
      var n = ordered.length, i, j, it;
      for (it = 0; it < iterations; it++) {
        for (i = 0; i < n; i++) {
          for (j = i + 1; j < n; j++) {
            var a = ordered[i], b = ordered[j], o = overlapArea(a, b);
            if (!o) continue;
            var minA = Math.min(a.w * a.h, b.w * b.h);
            if (o.ix * o.iy <= MAX_OVERLAP * minA * 0.8) continue;
            if (o.ix < o.iy) {
              var mx = (o.ix - MAX_OVERLAP * 0.8 * minA / o.iy) / 2 + 0.5, s1 = a.hx < b.hx ? -1 : 1;
              a.hx += s1 * mx; b.hx -= s1 * mx;
            } else {
              var my = (o.iy - MAX_OVERLAP * 0.8 * minA / o.ix) / 2 + 0.5, s2 = a.hy < b.hy ? -1 : 1;
              a.hy += s2 * my; b.hy -= s2 * my;
            }
          }
        }
        for (i = 0; i < n; i++) {
          var t = ordered[i];
          var px = hw + t.w / 2 - Math.abs(t.hx), py = hh + t.h / 2 - Math.abs(t.hy);
          if (px > 0 && py > 0) {
            if (px < py) t.hx += (t.hx < 0 ? -1 : 1) * px; else t.hy += (t.hy < 0 ? -1 : 1) * py;
          }
          t.hx = clamp(t.hx, -R.w / 2 + t.w / 2, R.w / 2 - t.w / 2);
          t.hy = clamp(t.hy, -R.h / 2 + t.h / 2, R.h / 2 - t.h / 2);
        }
      }
    }

    function gapBetween(x, y, w, h, o) {
      return Math.max(Math.abs(x - o.hx) - (w + o.w) / 2, Math.abs(y - o.hy) - (h + o.h) / 2);
    }

    // Grow tiles into the free space around them so the frame fills evenly.
    function grow(R, hw, hh, minGap) {
      var n = ordered.length;
      for (var pass = 0; pass < 14; pass++) {
        var changed = false;
        for (var i = 0; i < n; i++) {
          var t = ordered[i];
          if (t.w >= t.w0 * 1.8) continue;
          var w = t.w * 1.04, h = t.h * 1.04, x = t.hx, y = t.hy, s = t.slot;
          if (s.left) x = -R.w / 2 + (t.hx - t.w / 2 + R.w / 2) + w / 2;
          else if (s.right) x = R.w / 2 - (R.w / 2 - t.hx - t.w / 2) - w / 2;
          if (s.top) y = -R.h / 2 + (t.hy - t.h / 2 + R.h / 2) + h / 2;
          else if (s.bottom) y = R.h / 2 - (R.h / 2 - t.hy - t.h / 2) - h / 2;
          if (Math.abs(x) + w / 2 > R.w / 2 + 0.5 || Math.abs(y) + h / 2 > R.h / 2 + 0.5) continue;
          if (Math.abs(x) < hw + w / 2 && Math.abs(y) < hh + h / 2) continue;
          var ok = true;
          for (var j = 0; j < n && ok; j++) {
            if (j === i) continue;
            var o = ordered[j], before = gapBetween(t.hx, t.hy, t.w, t.h, o), after = gapBetween(x, y, w, h, o);
            if (before >= minGap) ok = after >= minGap;
            else ok = after >= before;
          }
          if (ok) { t.w = w; t.h = h; t.hx = x; t.hy = y; changed = true; }
        }
        if (!changed) break;
      }
    }

    function valid(hw, hh) {
      var n = ordered.length;
      for (var i = 0; i < n; i++) {
        var t = ordered[i];
        if (Math.abs(t.hx) < hw + t.w / 2 - 0.5 && Math.abs(t.hy) < hh + t.h / 2 - 0.5) return false;
        for (var j = i + 1; j < n; j++) {
          var o = overlapArea(t, ordered[j]);
          if (o && o.ix * o.iy > MAX_OVERLAP * Math.min(t.w * t.h, ordered[j].w * ordered[j].h)) return false;
        }
      }
      return true;
    }

    function packOuterIn(R, fill) {
      var n = ordered.length;
      var hw = hubBase.w / 2 + hubGap, hh = hubBase.h / 2 + hubGap;
      var area = fill * (R.w * R.h - 4 * hw * hh) / n;
      var w0 = Math.sqrt(area * 16 / 9), h0 = w0 * 9 / 16;
      var slots = orderSlots(makeSlots(R, w0, h0, n), R);
      var free = slots.slice(), assign = new Array(n);

      ordered.forEach(function (t, k) {
        if (!t.zone) return;
        var zl = Math.hypot(t.zone[0], t.zone[1]), best = -1, bs = -Infinity;
        free.forEach(function (s, q) {
          var sc = (s.x / R.w * t.zone[0] + s.y / R.h * t.zone[1]) / zl;
          if (sc > bs) { bs = sc; best = q; }
        });
        assign[k] = free.splice(best, 1)[0];
      });
      ordered.forEach(function (t, k) { if (!assign[k]) assign[k] = free.shift(); });

      ordered.forEach(function (t, k) {
        var s = assign[k];
        t.slot = s;
        sizeTile(t, area);
        t.w0 = t.w;
        var jx = (15 + t.jx * 15) * t.sx, jy = (15 + t.jy * 15) * t.sy;
        var x0 = -R.w / 2 + t.w / 2, x1 = R.w / 2 - t.w / 2, y0 = -R.h / 2 + t.h / 2, y1 = R.h / 2 - t.h / 2;
        t.hx = s.left ? x0 + t.jx * 6 : s.right ? x1 - t.jx * 6 : s.x + jx;
        t.hy = s.top ? y0 + t.jy * 6 : s.bottom ? y1 - t.jy * 6 : s.y + jy;
        t.hx = clamp(t.hx, x0, x1);
        t.hy = clamp(t.hy, y0, y1);
      });
      relax(R, hw, hh, 60);
      if (!valid(hw, hh)) return false;
      grow(R, hw, hh, mobile ? 10 : 18);
      return true;
    }

    /* ---------- Manual placement via data-svp-positions="x,y;x,y;…" ---------- */

    function parsePositions(str) {
      if (!str) return null;
      var out = String(str).split(/[;|]/).map(function (p) {
        var q = p.split(','), x = parseFloat(q[0]), y = parseFloat(q[1]);
        if (!isFinite(x) || !isFinite(y)) return null;
        var scale = parseFloat(q[2]), z = parseInt(q[3], 10);
        return {
          x: x, y: y,
          scale: isFinite(scale) ? clamp(scale, 20, 400) / 100 : 1,
          z: isFinite(z) ? clamp(z, -30, 30) : 0
        };
      });
      return out.every(Boolean) ? out : null;
    }

    function layoutManual(R, positions) {
      var n = ordered.length;
      var hw = hubBase.w / 2 + hubGap, hh = hubBase.h / 2 + hubGap;
      var area = 0.85 * (R.w * R.h - 4 * hw * hh) / n;
      ordered.forEach(function (t, k) {
        var p = positions[t.idx];
        t.scale = p.scale;
        t.z = p.z;
        sizeTile(t, area);
        t.w0 = t.w;
        t.slot = {};
        t.hx = clamp((p.x / 100 - 0.5) * R.w, -R.w / 2 + t.w / 2, R.w / 2 - t.w / 2);
        t.hy = clamp((p.y / 100 - 0.5) * R.h, -R.h / 2 + t.h / 2, R.h / 2 - t.h / 2);
      });
      relax(R, hw, hh, 60);
      return valid(hw, hh);
    }

    /* ---------- Mobile: single full-width column above and below the hub ---------- */

    function layoutColumn() {
      var n = ordered.length, half = Math.ceil(n / 2);
      var gapY = 14, w = vw - 2 * margin, i, t;
      var y = -hubBase.h / 2 - hubGap;
      for (i = 0; i < half; i++) {
        t = ordered[i];
        t.w = w; t.h = w / t.aspect; t.hx = 0;
        y -= t.h; t.hy = y + t.h / 2; y -= gapY;
      }
      y = hubBase.h / 2 + hubGap;
      for (i = half; i < n; i++) {
        t = ordered[i];
        t.w = w; t.h = w / t.aspect; t.hx = 0;
        t.hy = y + t.h / 2; y += t.h + gapY;
      }
    }

    function layoutAll() {
      lastR = layoutRect();
      if (mobile) {
        layoutColumn();
      } else {
        var done = false;
        var positions = parsePositions(ds.svpPositions);
        if (positions && positions.length >= ordered.length) done = layoutManual(lastR, positions);
        if (!done) {
          var fill = 0.85;
          for (var tries = 0; tries < 14; tries++) {
            if (packOuterIn(lastR, fill)) break;
            fill *= 0.95;
          }
        }
      }
      applyTargets();
      applyZAll();
    }

    /* ---------- Resting z-index layering + hover boost ---------- */

    function restZ(t) { return String(1 + (t.z || 0)); }
    function boostZ() {
      var m = 0;
      for (var i = 0; i < tiles.length; i++) if (tiles[i].z > m) m = tiles[i].z;
      return String(m + 12);
    }
    function applyZAll() {
      for (var i = 0; i < tiles.length; i++) tiles[i].el.style.zIndex = restZ(tiles[i]);
    }

    /* ---------- Outward push (computed instantly from the predicted hub size) ---------- */

    function pushOut(t, hw, hh) {
      var ex = hw + t.w / 2, ey = hh + t.h / 2;
      var x = t.tx, y = t.ty;
      if (Math.abs(x) >= ex || Math.abs(y) >= ey) return;
      var len = Math.hypot(x, y), dx = 0, dy = -1;
      if (len > 0.001) { dx = x / len; dy = y / len; }
      var s = Math.min(dx ? ex / Math.abs(dx) : Infinity, dy ? ey / Math.abs(dy) : Infinity);
      t.tx = dx * s; t.ty = dy * s;
    }

    function separate(a, b) {
      var dx = b.tx - a.tx, dy = b.ty - a.ty;
      var ox = (a.w + b.w) / 2 - Math.abs(dx) - MAX_OVERLAP * Math.min(a.w, b.w);
      var oy = (a.h + b.h) / 2 - Math.abs(dy) - MAX_OVERLAP * Math.min(a.h, b.h);
      if (ox <= 0 || oy <= 0) return;
      var da = Math.hypot(a.tx, a.ty) + 1, db = Math.hypot(b.tx, b.ty) + 1;
      var wa = da / (da + db), wb = 1 - wa;
      if (ox < oy) { var sx = dx < 0 ? -1 : 1; a.tx -= sx * ox * wa; b.tx += sx * ox * wb; }
      else { var sy = dy < 0 ? -1 : 1; a.ty -= sy * oy * wa; b.ty += sy * oy * wb; }
    }

    function solveTargets() {
      var gx = Math.max(0, (hubNow.w - hubBase.w) / 2), gy = Math.max(0, (hubNow.h - hubBase.h) / 2);
      var bw = hubBase.w / 2 || 1, bh = hubBase.h / 2 || 1;
      var n = tiles.length, i, j;
      for (i = 0; i < n; i++) {
        var t = tiles[i];
        t.tx = t.hx + Math.sign(t.hx) * gx * clamp(Math.abs(t.hx) / bw, 0, 1);
        t.ty = t.hy + Math.sign(t.hy) * gy * clamp(Math.abs(t.hy) / bh, 0, 1);
      }
      if (!gx && !gy) return;
      var hw = hubNow.w / 2 + hubGap, hh = hubNow.h / 2 + hubGap;
      for (i = 0; i < n; i++) pushOut(tiles[i], hw, hh);
      for (var it = 0; it < 8; it++) {
        for (i = 0; i < n; i++) for (j = i + 1; j < n; j++) separate(tiles[i], tiles[j]);
        for (i = 0; i < n; i++) pushOut(tiles[i], hw, hh);
      }
    }

    function applyTargets() {
      solveTargets();
      for (var i = 0; i < tiles.length; i++) {
        var t = tiles[i];
        var key = (t.tx - t.w / 2).toFixed(1) + ',' + (t.ty - t.h / 2).toFixed(1) + ',' + t.w.toFixed(1) + ',' + t.h.toFixed(1);
        if (key === t.lastT) continue;
        t.lastT = key;
        t.el.style.width = t.w.toFixed(1) + 'px';
        t.el.style.height = t.h.toFixed(1) + 'px';
        t.el.style.transform = 'translate3d(' + (t.tx - t.w / 2).toFixed(1) + 'px,' + (t.ty - t.h / 2).toFixed(1) + 'px,0)';
      }
      if (mobile) updateScrollExtent();
    }

    /* ---------- Mobile: vertical-only native scrolling ---------- */

    function updateScrollExtent() {
      var y0 = -hubNow.h / 2, y1 = hubNow.h / 2;
      tiles.forEach(function (t) { y0 = Math.min(y0, t.ty - t.h / 2); y1 = Math.max(y1, t.ty + t.h / 2); });
      var top = Math.max(-y0 + margin, vh / 2), bottom = Math.max(y1 + margin, vh / 2);
      var d = top - originY;
      originY = top;
      world.style.top = originY + 'px';
      sizer.style.height = Math.ceil(top + bottom) + 'px';
      if (d) viewport.scrollTop += d;
    }

    function setMode() {
      root.classList.toggle('is-scroll', mobile);
      if (mobile) {
        if (!sizer) { sizer = document.createElement('div'); sizer.className = 'svp-sizer'; viewport.insertBefore(sizer, viewport.firstChild); }
      } else {
        if (sizer) { sizer.remove(); sizer = null; }
        world.style.top = '';
        originY = 0;
      }
    }

    function centerOnHub(smooth) {
      if (!mobile) return;
      var top = originY - vh / 2;
      if (smooth && !reducedMotion && viewport.scrollTo) viewport.scrollTo({ top: top, behavior: 'smooth' });
      else viewport.scrollTop = top;
    }

    /* ---------- Loading + mosaic reveal ---------- */

    function coverRect(nw, nh, w, h) {
      var ta = w / h, ia = nw / nh;
      if (ia > ta) { var sw = nh * ta; return [(nw - sw) / 2, 0, sw, nh]; }
      var sh = nw / ta; return [0, (nh - sh) / 2, nw, sh];
    }

    function reveal(t) {
      var img = t.img, nw = img.naturalWidth, nh = img.naturalHeight;
      var W = Math.max(2, Math.round(t.w)), H = Math.max(2, Math.round(t.h));
      var c = t.canvas, ctx = c.getContext('2d');
      var off = document.createElement('canvas'), octx = off.getContext('2d');
      var src = coverRect(nw, nh, W, H);
      c.width = W; c.height = H;
      t.el.classList.add('is-decoding');
      var t0 = performance.now(), lastLevel = -1;
      function step(now) {
        var p = (now - t0) / REVEAL_MS;
        if (p >= 1) {
          t.el.classList.add('is-revealed');
          t.el.classList.remove('is-decoding');
          return;
        }
        var lv = Math.min(MOSAIC_COLS.length - 1, Math.floor(p * MOSAIC_COLS.length));
        if (lv !== lastLevel) {
          lastLevel = lv;
          var cols = MOSAIC_COLS[lv], rows = Math.max(1, Math.round(cols * H / W));
          off.width = cols; off.height = rows;
          try {
            octx.drawImage(img, src[0], src[1], src[2], src[3], 0, 0, cols, rows);
            ctx.imageSmoothingEnabled = false;
            ctx.clearRect(0, 0, W, H);
            ctx.drawImage(off, 0, 0, cols, rows, 0, 0, W, H);
          } catch (e) { t0 = -Infinity; }
        }
        requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    }

    var relayoutTimer = 0;
    function onLoaded(t) {
      if (t.loaded) return;
      t.loaded = true;
      var a = t.img.naturalWidth / t.img.naturalHeight;
      if (!t.fixedAspect && a > 0 && Math.abs(a - t.aspect) > 0.01) {
        t.aspect = a;
        clearTimeout(relayoutTimer);
        relayoutTimer = setTimeout(layoutAll, 120);
      }
      (t.img.decode ? t.img.decode() : Promise.resolve()).catch(function () {}).then(function () { reveal(t); });
    }

    function loadTile(t) {
      var img = t.img;
      img.onload = function () { onLoaded(t); };
      img.onerror = function () { t.el.classList.add('is-error'); };
      img.src = t.src;
      if (img.complete && img.naturalWidth) onLoaded(t);
    }

    function scheduleLoads() {
      tiles.slice().sort(function (a, b) { return Math.hypot(a.hx, a.hy) - Math.hypot(b.hx, b.hy); })
        .forEach(function (t, i) { setTimeout(function () { loadTile(t); }, 100 + i * 60); });
    }

    /* ---------- Click-to-zoom ---------- */

    var backdrop = null;
    if (hasCanvas) {
      backdrop = document.createElement('div');
      backdrop.className = 'svp-zoom-backdrop';
      root.appendChild(backdrop);
    }

    function setRect(el, x, y, w, h) {
      el.style.left = x + 'px'; el.style.top = y + 'px';
      el.style.width = w + 'px'; el.style.height = h + 'px';
    }

    function openZoom(t) {
      if (editMode) return;
      if (zoom) { closeZoom(); return; }
      var rr = root.getBoundingClientRect(), r = t.el.getBoundingClientRect();
      var a = t.img.naturalWidth ? t.img.naturalWidth / t.img.naturalHeight : t.aspect;
      var maxW = mobile ? vw * 0.92 : Math.max(vw * 0.5, Math.min(480, vw * 0.9)), maxH = vh * (mobile ? 0.7 : 0.78);
      var W = maxW, H = W / a;
      if (H > maxH) { H = maxH; W = H * a; }
      var clone = document.createElement('div');
      clone.className = 'svp-zoom';
      clone.setAttribute('role', 'button');
      clone.setAttribute('aria-label', 'Sulge');
      var im = document.createElement('img');
      im.src = t.img.currentSrc || t.src;
      im.alt = t.img.alt;
      clone.appendChild(im);
      setRect(clone, r.left - rr.left, r.top - rr.top, r.width, r.height);
      root.appendChild(clone);
      clone.getBoundingClientRect();
      root.classList.add('is-zoomed');
      t.el.classList.add('is-zoom-source');
      setRect(clone, (vw - W) / 2, (vh - H) / 2, W, H);
      clone.addEventListener('click', closeZoom);
      zoom = { t: t, clone: clone };
    }

    function closeZoom() {
      var z = zoom;
      if (!z) return;
      zoom = null;
      var rr = root.getBoundingClientRect(), r = z.t.el.getBoundingClientRect();
      setRect(z.clone, r.left - rr.left, r.top - rr.top, r.width, r.height);
      root.classList.remove('is-zoomed');
      setTimeout(function () {
        z.clone.remove();
        z.t.el.classList.remove('is-zoom-source');
      }, reducedMotion ? 0 : 620);
    }

    if (hasCanvas) {
      tiles.forEach(function (t) {
        t.el.addEventListener('mouseenter', function () { t.el.style.zIndex = boostZ(); });
        t.el.addEventListener('mouseleave', function () { if (dragging !== t) t.el.style.zIndex = restZ(t); });
      });
      backdrop.addEventListener('click', closeZoom);
      world.addEventListener('click', function (e) {
        if (editMode) return;
        var tileEl = e.target.closest && e.target.closest('[data-svp-tile]');
        if (!tileEl) return;
        var t = tiles.find(function (x) { return x.el === tileEl; });
        if (t) openZoom(t);
      });
      viewport.addEventListener('dragstart', function (e) { e.preventDefault(); });
      tiles.forEach(function (t) {
        t.el.addEventListener('keydown', function (e) {
          if (editMode) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openZoom(t); }
        });
      });
    }

    /* ---------- ?layout=1 drag mode + Copy Positions toolbar ---------- */

    function copyText(s, cb) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(s).then(function () { cb(true); }, function () { cb(false); });
        return;
      }
      try {
        var ta = document.createElement('textarea');
        ta.value = s; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); ta.remove(); cb(true);
      } catch (e) { cb(false); }
    }

    var dragging = null;
    function writeTile(t) {
      t.el.style.width = t.w.toFixed(1) + 'px';
      t.el.style.height = t.h.toFixed(1) + 'px';
      t.el.style.transform = 'translate3d(' + (t.tx - t.w / 2).toFixed(1) + 'px,' + (t.ty - t.h / 2).toFixed(1) + 'px,0)';
    }
    function updateBadge(t) {
      if (t.badge) t.badge.textContent = Math.round(t.scale * 100) + '% · z:' + t.z;
    }
    function setupEditor() {
      if (!editMode || !hasCanvas) return;
      root.classList.add('svp-editing');
      var bar = document.createElement('div');
      bar.className = 'svp-editbar';
      var hint = document.createElement('span');
      hint.className = 'svp-editbar__hint';
      hint.textContent = 'Drag = move · wheel = resize · shift+wheel or [ ] = layer · then copy positions';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'svp-editbar__btn';
      btn.textContent = 'Copy positions';
      bar.appendChild(hint);
      bar.appendChild(btn);
      root.appendChild(bar);
      btn.addEventListener('click', function () {
        if (!lastR) return;
        var out = tiles.map(function (t) {
          return ((t.hx + lastR.w / 2) / lastR.w * 100).toFixed(1) + ',' + ((t.hy + lastR.h / 2) / lastR.h * 100).toFixed(1) + ',' + Math.round(t.scale * 100) + ',' + t.z;
        }).join(';');
        copyText(out, function (ok) {
          btn.textContent = ok ? 'Copied!' : 'Copy failed — select manually';
          if (!ok) window.prompt('data-svp-positions:', out);
          setTimeout(function () { btn.textContent = 'Copy positions'; }, 1600);
        });
      });

      // Hover readout badges: scale percentage + z-index.
      tiles.forEach(function (t) {
        var badge = document.createElement('div');
        badge.className = 'svp-editbadge';
        t.badge = badge;
        t.el.appendChild(badge);
        updateBadge(t);
      });

      // Wheel over a clip resizes proportionally (aspect locked);
      // shift+wheel (or [ / ] while hovering) moves it in z-order.
      function rescale(t, factor) {
        t.scale = clamp(t.scale * factor, 0.2, 4);
        t.w = t.wAuto * t.scale;
        t.h = t.w / t.aspect;
        writeTile(t);
        updateBadge(t);
      }
      function rezone(t, dz) {
        t.z = clamp(t.z + dz, -30, 30);
        t.el.style.zIndex = restZ(t);
        updateBadge(t);
      }
      var hovered = null;
      tiles.forEach(function (t) {
        t.el.addEventListener('mouseenter', function () { hovered = t; });
        t.el.addEventListener('mouseleave', function () { if (hovered === t) hovered = null; });
      });
      viewport.addEventListener('wheel', function (e) {
        var el = e.target.closest && e.target.closest('[data-svp-tile]');
        if (!el) return;
        var t = tiles.find(function (x) { return x.el === el; });
        if (!t) return;
        e.preventDefault();
        var dir = e.deltaY < 0 ? 1 : -1;
        if (e.shiftKey) rezone(t, dir); else rescale(t, dir > 0 ? 1.06 : 1 / 1.06);
      }, { passive: false });
      document.addEventListener('keydown', function (e) {
        if (!hovered) return;
        if (e.key === '[') { e.preventDefault(); rezone(hovered, -1); }
        else if (e.key === ']') { e.preventDefault(); rezone(hovered, 1); }
      });

      var wc = null;
      viewport.addEventListener('pointerdown', function (e) {
        if (mobile) return;
        var el = e.target.closest && e.target.closest('[data-svp-tile]');
        if (!el) return;
        var t = tiles.find(function (x) { return x.el === el; });
        if (!t) return;
        e.preventDefault();
        var wr = world.getBoundingClientRect();
        wc = { x: wr.left + wr.width / 2, y: wr.top + wr.height / 2 };
        dragging = t;
        t.el.classList.add('is-dragging');
      });
      window.addEventListener('pointermove', function (e) {
        if (!dragging || !wc) return;
        dragging.hx = e.clientX - wc.x;
        dragging.hy = e.clientY - wc.y;
        dragging.tx = dragging.hx;
        dragging.ty = dragging.hy;
        dragging.el.style.transform = 'translate3d(' + (dragging.tx - dragging.w / 2).toFixed(1) + 'px,' + (dragging.ty - dragging.h / 2).toFixed(1) + 'px,0)';
      });
      window.addEventListener('pointerup', function () {
        if (dragging) { dragging.el.classList.remove('is-dragging'); dragging = null; }
      });
    }

    /* ---------- Menu wiring ---------- */

    var menu = wireMenu(hasCanvas ? root : hub, hub, {
      esc: false,
      onToggle: function (panel) {
        if (hasCanvas) {
          hubNow = panel ? measureHub(panel) : hubBase;
          root.classList.toggle('is-open', !!panel);
          applyTargets();
          if (panel) centerOnHub(true);
        }
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (zoom) closeZoom(); else if (menu.isOpen()) menu.setOpen(null);
    });

    /* ---------- Measure / resize / boot ---------- */

    function measure() {
      vw = viewport.clientWidth;
      vh = viewport.clientHeight;
      mobile = vw <= MOBILE_MAX;
      margin = mobile ? 8 : 14;
      hubGap = mobile ? 18 : 28;
      setMode();
      hubBase = measureHub(null);
      hubNow = menu.isOpen() ? measureHub(menu.isOpen()) : hubBase;
    }

    var resizeTimer = 0, lastW = 0, lastH = 0;
    if (hasCanvas) {
      window.addEventListener('resize', function () {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(function () {
          var w = viewport.clientWidth, h = viewport.clientHeight;
          if (w === lastW && (h === lastH || w <= MOBILE_MAX)) return;
          lastW = w; lastH = h;
          if (zoom) closeZoom();
          measure();
          layoutAll();
        }, 150);
      });
    }

    function boot() {
      measure();
      lastW = vw; lastH = vh;
      layoutAll();
      centerOnHub(false);
      setupEditor();
      root.classList.add('is-ready');
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { root.classList.remove('svp-no-anim'); });
      });
      scheduleLoads();
    }
    if (!hasCanvas) return;
    if (document.fonts && document.fonts.ready) {
      var booted = false;
      setTimeout(function () { if (!booted) { booted = true; boot(); } }, 800);
      document.fonts.ready.then(function () {
        if (!booted) { booted = true; boot(); return; }
        measure();
        layoutAll();
      });
    } else boot();
  }

  function start() {
    document.querySelectorAll('[data-svp-root]').forEach(init);
    // Standalone accordion: any [data-svp-hub] without a canvas root still gets the menu.
    document.querySelectorAll('[data-svp-hub]').forEach(function (h) {
      if (h.__svpMenu || h.closest('[data-svp-root]')) return;
      h.__svpMenu = true;
      wireMenu(h, h, {});
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
