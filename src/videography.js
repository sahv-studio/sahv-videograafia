/*!
 * SÄHV Studio — Videograafia spatial canvas
 * Desktop: fixed 100vw × 100vh composition. Mobile: vertical-only native scroll.
 * "Outer-in" scatter: clips anchor into the corners and along the edges first, then
 * fill inward with even spacing, light jitter and ≤10% overlap around #center-hub.
 * Instant outward push on menu open, CSS hover lift, click-to-zoom, mosaic reveal.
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

  function init(root) {
    if (root.__svp) return;
    root.__svp = true;

    var viewport = root.querySelector('[data-svp-viewport]');
    var world = root.querySelector('[data-svp-world]');
    var hub = root.querySelector('[data-svp-hub]');
    if (!viewport || !world || !hub) return;

    var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    var ds = root.dataset;
    var base = ds.svpSrc || DEFAULT_BASE;
    if (base.slice(-1) !== '/') base += '/';
    var pattern = ds.svpPattern || 'clip-{nn}.webp';
    var count = parseInt(ds.svpCount, 10) || 24;
    var aspects = (ds.svpAspects || '').split(',').map(parseAspect);

    document.documentElement.classList.add('svp-lock');
    root.classList.add('svp-no-anim');

    var vw = 0, vh = 0, mobile = false, hubGap = 28, margin = 14;
    var hubBase = { w: 0, h: 0 };
    var hubNow = { w: 0, h: 0 };
    var openPanel = null;
    var zoom = null;
    var originY = 0;
    var sizer = null;

    /* ---------- Tiles (Navigator / DOM order = placement order) ---------- */

    var rand = rng(20210);
    var tiles = [];
    var authored = world.querySelectorAll('[data-svp-tile]');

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
        w: 0, h: 0, hx: 0, hy: 0, tx: 0, ty: 0, loaded: false, lastT: ''
      };
    }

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
    var ordered = tiles.slice().sort(function (a, b) { return a.order - b.order || a.idx - b.idx; });

    /* ---------- Hub measuring (predicts the final size before CSS transitions run) ---------- */

    function measureHub(panel) {
      var clone = hub.cloneNode(true);
      clone.removeAttribute('id');
      clone.querySelectorAll('[id]').forEach(function (n) { n.removeAttribute('id'); });
      clone.classList.add('svp-hub--measure');
      clone.classList.toggle('is-expanded', !!panel);
      clone.setAttribute('aria-hidden', 'true');
      var panels = clone.querySelectorAll('[data-svp-panel], .svp-panel');
      var real = hub.querySelectorAll('[data-svp-panel], .svp-panel');
      Array.prototype.forEach.call(panels, function (p, k) { p.classList.toggle('is-open', real[k] === panel); });
      world.appendChild(clone);
      var r = { w: clone.offsetWidth, h: clone.offsetHeight };
      world.removeChild(clone);
      return r;
    }

    /* ---------- Outer-in scatter layout ---------- */

    // Layout rectangle centred on the hub: the viewport on desktop, a tall canvas on mobile.
    function layoutRect() {
      var w = vw - 2 * margin;
      if (!mobile) return { w: w, h: vh - 2 * margin };
      var tw = vw * 0.42, th = tw * 9 / 16;
      var need = ordered.length * tw * th / 0.5 + (hubBase.w + 2 * hubGap) * (hubBase.h + 2 * hubGap);
      return { w: w, h: Math.max(vh - 2 * margin, need / w) };
    }

    // Even, corner-anchored slot positions (centroidal relaxation with fixed corners).
    function makeSlots(R, w0, h0, n) {
      var dx = R.w / 2 - w0 / 2, dy = R.h / 2 - h0 / 2;
      var ex = (hubBase.w / 2 + hubGap) + w0 / 2, ey = (hubBase.h / 2 + hubGap) + h0 / 2;
      // Sample a slightly larger area so boundary centroids land on the frame instead of half a cell inside it.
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
      // Slots near the frame hug that edge, so corners and outer edges are filled first.
      return P.map(function (p) {
        var e = { x: p[0], y: p[1], left: p[0] <= -dx + w0 * 0.3, right: p[0] >= dx - w0 * 0.3,
          top: p[1] <= -dy + h0 * 0.3, bottom: p[1] >= dy - h0 * 0.3 };
        e.outer = e.left || e.right || e.top || e.bottom;
        return e;
      });
    }

    // Outer ring clockwise from the top-left corner, then the inner slots clockwise.
    function orderSlots(slots, R) {
      var a0 = Math.atan2(-R.h, -R.w);
      function ang(s) { var a = Math.atan2(s.y, s.x) - a0; return a < 0 ? a + Math.PI * 2 : a; }
      return slots.slice().sort(function (a, b) { return (b.outer - a.outer) || (ang(a) - ang(b)); });
    }

    function sizeTile(t, area) {
      var a = area * t.sizeF;
      t.w = Math.sqrt(a * t.aspect);
      t.h = t.w / t.aspect;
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
          // Clear the hub along the shortest axis (keeps the inner boundary uneven / "spiky").
          var px = hw + t.w / 2 - Math.abs(t.hx), py = hh + t.h / 2 - Math.abs(t.hy);
          if (px > 0 && py > 0) {
            if (px < py) t.hx += (t.hx < 0 ? -1 : 1) * px; else t.hy += (t.hy < 0 ? -1 : 1) * py;
          }
          t.hx = clamp(t.hx, -R.w / 2 + t.w / 2, R.w / 2 - t.w / 2);
          t.hy = clamp(t.hy, -R.h / 2 + t.h / 2, R.h / 2 - t.h / 2);
        }
      }
    }

    // Grow tiles into the free space around them (up to +40%) until neighbours sit roughly
    // `minGap` apart, so the frame fills evenly without forcing extra overlap.
    function gapBetween(x, y, w, h, o) {
      return Math.max(Math.abs(x - o.hx) - (w + o.w) / 2, Math.abs(y - o.hy) - (h + o.h) / 2);
    }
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

      // Zoned tiles pick first: the free slot pointing most towards their zone.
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
        // Edge slots hug their edge (tiny inward jitter) and jitter along it; inner slots jitter freely.
        t.hx = s.left ? x0 + t.jx * 6 : s.right ? x1 - t.jx * 6 : s.x + jx;
        t.hy = s.top ? y0 + t.jy * 6 : s.bottom ? y1 - t.jy * 6 : s.y + jy;
        t.hx = clamp(t.hx, x0, x1);
        t.hy = clamp(t.hy, y0, y1);
      });
      relax(R, hw, hh, 120);
      if (!valid(hw, hh)) return false;
      grow(R, hw, hh, mobile ? 10 : 18);
      return true;
    }

    function layoutAll() {
      var R = layoutRect();
      var fill = mobile ? 0.9 : 0.95;
      for (var tries = 0; tries < 14; tries++) {
        if (packOuterIn(R, fill)) break;
        fill *= 0.95;
      }
      applyTargets();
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

    var backdrop = document.createElement('div');
    backdrop.className = 'svp-zoom-backdrop';
    root.appendChild(backdrop);

    function setRect(el, x, y, w, h) {
      el.style.left = x + 'px'; el.style.top = y + 'px';
      el.style.width = w + 'px'; el.style.height = h + 'px';
    }

    function openZoom(t) {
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

    backdrop.addEventListener('click', closeZoom);
    world.addEventListener('click', function (e) {
      var tileEl = e.target.closest && e.target.closest('[data-svp-tile]');
      if (!tileEl) return;
      var t = tiles.find(function (x) { return x.el === tileEl; });
      if (t) openZoom(t);
    });
    viewport.addEventListener('dragstart', function (e) { e.preventDefault(); });
    tiles.forEach(function (t) {
      t.el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openZoom(t); }
      });
    });

    /* ---------- Hub menu: each trigger maps 1:1 to the panel in its own menu item ---------- */

    var ITEM = '[data-svp-item], .svp-menu-item';
    var PANEL = '[data-svp-panel], .svp-panel';
    var TRIGGER = '[data-svp-trigger], .svp-menu-link';

    function panelFor(trigger) {
      var item = trigger.closest(ITEM);
      if (item && root.contains(item)) {
        var own = Array.prototype.find.call(item.querySelectorAll(PANEL), function (p) { return p.closest(ITEM) === item; });
        if (own) return own;
      }
      var key = trigger.getAttribute('data-svp-trigger');
      if (!key) return null;
      return Array.prototype.find.call(root.querySelectorAll(PANEL), function (p) { return p.getAttribute('data-svp-panel') === key; }) || null;
    }

    function setOpen(panel) {
      openPanel = panel;
      root.querySelectorAll(PANEL).forEach(function (p) {
        var on = p === panel;
        p.classList.toggle('is-open', on);
        p.setAttribute('aria-hidden', on ? 'false' : 'true');
        var item = p.closest(ITEM);
        if (item) item.classList.toggle('is-open', on);
      });
      root.querySelectorAll(TRIGGER).forEach(function (b) {
        var on = !!panel && panelFor(b) === panel;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-expanded', on ? 'true' : 'false');
      });
      hubNow = panel ? measureHub(panel) : hubBase;
      hub.classList.toggle('is-expanded', !!panel);
      root.classList.toggle('is-open', !!panel);
      applyTargets();
      if (panel) centerOnHub(true);
    }

    root.addEventListener('click', function (e) {
      var trigger = e.target.closest && e.target.closest(TRIGGER);
      if (!trigger || !root.contains(trigger)) return;
      var panel = panelFor(trigger);
      if (!panel) return;
      e.preventDefault();
      setOpen(openPanel === panel ? null : panel);
    });
    root.querySelectorAll(TRIGGER).forEach(function (b) { if (panelFor(b)) b.setAttribute('aria-expanded', 'false'); });
    root.querySelectorAll(PANEL).forEach(function (p) { p.setAttribute('aria-hidden', 'true'); });

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (zoom) closeZoom(); else if (openPanel) setOpen(null);
    });

    /* ---------- Measure / resize ---------- */

    function measure() {
      vw = viewport.clientWidth;
      vh = viewport.clientHeight;
      mobile = vw <= MOBILE_MAX;
      margin = mobile ? 8 : 14;
      hubGap = mobile ? 18 : 28;
      setMode();
      hubBase = measureHub(null);
      hubNow = openPanel ? measureHub(openPanel) : hubBase;
    }

    var resizeTimer = 0, lastW = 0, lastH = 0;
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

    /* ---------- Boot ---------- */

    function boot() {
      measure();
      lastW = vw; lastH = vh;
      layoutAll();
      centerOnHub(false);
      root.classList.add('is-ready');
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { root.classList.remove('svp-no-anim'); });
      });
      scheduleLoads();
    }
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
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
