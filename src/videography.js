/*!
 * SÄHV Studio — Videograafia spatial canvas
 * Desktop: fixed 100vw × 100vh composition. Mobile: vertical-only native scroll.
 * Scatter (tight, overlapping) and grid (variable-aspect masonry) layouts packed
 * around #center-hub, instant outward push on menu open, mouse tilt, click-to-zoom,
 * mosaic reveal.
 */
(function () {
  'use strict';

  var SCRIPT = document.currentScript;
  var DEFAULT_BASE = SCRIPT && SCRIPT.src
    ? SCRIPT.src.replace(/\/src\/[^\/?#]*([?#].*)?$/, '/assets/videos/')
    : 'assets/videos/';
  var STORAGE_KEY = 'svp-layout';
  var REVEAL_MS = 500;
  var MOSAIC_COLS = [4, 6, 9, 13, 19, 28, 40, 58, 84];
  var MOBILE_MAX = 767;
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
  function readLayout() {
    try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
  }
  function saveLayout(v) {
    try { localStorage.setItem(STORAGE_KEY, v); } catch (e) { /* private mode */ }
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

    var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    var ds = root.dataset;
    var base = ds.svpSrc || DEFAULT_BASE;
    if (base.slice(-1) !== '/') base += '/';
    var pattern = ds.svpPattern || 'clip-{nn}.webp';
    var count = parseInt(ds.svpCount, 10) || 24;
    var aspects = (ds.svpAspects || '').split(',').map(parseAspect);
    var layout = (root.querySelector('[data-svp-set-layout]') && readLayout()) || ds.svpDefaultLayout || 'scatter';
    if (layout !== 'grid' && layout !== 'scatter') layout = 'scatter';

    document.documentElement.classList.add('svp-lock');
    root.classList.add('svp-no-anim');

    var vw = 0, vh = 0, mobile = false, gap = 13, hubGap = 12, margin = 14;
    var hubBase = { w: 0, h: 0 };
    var hubNow = { w: 0, h: 0 };
    var openPanel = null;
    var zoom = null;
    var mouse = { x: 0, y: 0, active: false };
    var tiltDirty = true;
    var originY = 0;
    var sizer = null;

    /* ---------- Tiles (DOM order = placement order) ---------- */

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
        el: el, inner: inner, img: img, canvas: canvas, src: src, idx: i,
        order: isFinite(order) ? order : i,
        zone: ZONES[(el.getAttribute('data-svp-zone') || '').trim().toLowerCase()] || null,
        aspect: aspect || 16 / 9, fixedAspect: !!aspect,
        sizeF: 0.82 + rand() * 0.36, depth: 0.35 + rand() * 0.65,
        w: 0, h: 0, hx: 0, hy: 0, tx: 0, ty: 0,
        hover: false, loaded: false, lastT: ''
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

    /* ---------- Packing ---------- */

    function hubBox(hb, g) { return { x0: -hb.w / 2 - g, x1: hb.w / 2 + g, y0: -hb.h / 2 - g, y1: hb.h / 2 + g }; }
    function hitsHub(x, y, w, h, hb) {
      return x + w / 2 > hb.x0 && x - w / 2 < hb.x1 && y + h / 2 > hb.y0 && y - h / 2 < hb.y1;
    }
    function zonePenalty(t, x, y) {
      if (!t.zone) return 0;
      var p = 0;
      if (t.zone[0] && Math.sign(x) !== t.zone[0]) p += 1;
      if (t.zone[1] && Math.sign(y) !== t.zone[1]) p += 1;
      return p;
    }

    function okOverlap(x, y, w, h, p) {
      var ix = Math.min(x + w / 2, p.hx + p.w / 2) - Math.max(x - w / 2, p.hx - p.w / 2);
      var iy = Math.min(y + h / 2, p.hy + p.h / 2) - Math.max(y - h / 2, p.hy - p.h / 2);
      if (ix <= 0.5 || iy <= 0.5) return true;
      var thin = ix <= 0.21 * Math.min(w, p.w) || iy <= 0.21 * Math.min(h, p.h);
      return thin && ix * iy <= 0.2 * Math.min(w * h, p.w * p.h);
    }

    function sizeScatter(t, u) {
      var area = u * u * (9 / 16) * t.sizeF;
      t.w = Math.sqrt(area * t.aspect);
      t.h = t.w / t.aspect;
    }

    function packScatter(u, lim) {
      var r = rng(1337), hb = hubBox(hubBase, hubGap), placed = [];
      var hubA = { hx: 0, hy: 0, w: hubBase.w + hubGap * 2, h: hubBase.h + hubGap * 2, isHub: true };
      for (var n = 0; n < ordered.length; n++) {
        var t = ordered[n];
        sizeScatter(t, u);
        var w = t.w, h = t.h, best = null, bestS = Infinity;
        var anchors = [hubA].concat(placed);
        for (var a = 0; a < anchors.length; a++) {
          var A = anchors[a];
          var ovx = A.isHub ? 0 : -(0.1 + r() * 0.1) * Math.min(w, A.w);
          var ovy = A.isHub ? 0 : -(0.1 + r() * 0.1) * Math.min(h, A.h);
          for (var s = -1; s <= 1; s++) {
            var jy = (r() - 0.5) * h * 0.16, jx = (r() - 0.5) * w * 0.16;
            var cy = A.hy + s * (A.h / 2 - h / 2) + jy, cx = A.hx + s * (A.w / 2 - w / 2) + jx;
            var cands = [
              [A.hx + A.w / 2 + w / 2 + ovx, cy], [A.hx - A.w / 2 - w / 2 - ovx, cy],
              [cx, A.hy + A.h / 2 + h / 2 + ovy], [cx, A.hy - A.h / 2 - h / 2 - ovy]
            ];
            for (var c = 0; c < 4; c++) {
              var x = cands[c][0], y = cands[c][1];
              var ex = Math.abs(x) + w / 2, ey = Math.abs(y) + h / 2;
              if (ex > lim.x || ey > lim.y || hitsHub(x, y, w, h, hb)) continue;
              var sc = Math.max(ex / lim.sx, ey / lim.sy) + zonePenalty(t, x, y) + r() * 0.03;
              if (sc >= bestS) continue;
              var ok = true;
              for (var k = 0; k < placed.length && ok; k++) ok = okOverlap(x, y, w, h, placed[k]);
              if (ok) { best = [x, y]; bestS = sc; }
            }
          }
        }
        if (!best) return false;
        t.hx = best[0]; t.hy = best[1];
        placed.push(t);
      }
      return true;
    }

    function packGrid(rowH, lim) {
      var g = gap, py = rowH + g;
      var hw = hubBase.w / 2 + hubGap, hh = hubBase.h / 2 + hubGap;
      // Rows beside the hub (band), then rows stacked directly above / below it.
      var nb = lim.x - hw < rowH * 0.6 ? 0 : Math.max(1, Math.round((hubBase.h + g) / py));
      var bandTop = nb ? -((nb - 1) / 2) * py - rowH / 2 : 0, bandBottom = -bandTop;
      var top0 = Math.min(-hh, bandTop - g) - rowH / 2, bottom0 = Math.max(hh, bandBottom + g) + rowH / 2;
      var rows = {};
      function row(k) {
        if (!rows[k]) {
          var inHub = k >= 0 && k < nb;
          var y = inHub ? (k - (nb - 1) / 2) * py : k < 0 ? top0 + (k + 1) * py : bottom0 + (k - nb) * py;
          rows[k] = { y: y, R: inHub ? hw - g : -g / 2, L: inHub ? -hw + g : g / 2, empty: !inHub };
        }
        return rows[k];
      }
      var K = Math.ceil((lim.y === Infinity ? 4000 : lim.y) / py) + 1;
      for (var n = 0; n < ordered.length; n++) {
        var t = ordered[n];
        var span = t.aspect < 0.8 ? 2 : 1;
        t.h = span * rowH + (span - 1) * g;
        t.w = t.h * t.aspect;
        var best = null, bestS = Infinity;
        for (var k = -K; k <= nb - 1 + K - span + 1; k++) {
          var rs = [];
          for (var q = 0; q < span; q++) rs.push(row(k + q));
          var y = (rs[0].y + rs[span - 1].y) / 2, ey = Math.abs(y) + t.h / 2;
          if (ey > lim.y) continue;
          var allEmpty = rs.every(function (o) { return o.empty; });
          for (var side = 0; side < 3; side++) {
            var x0, x1;
            if (side === 0) { x0 = Math.max.apply(null, rs.map(function (o) { return o.R; })) + g; x1 = x0 + t.w; }
            else if (side === 1) { x1 = Math.min.apply(null, rs.map(function (o) { return o.L; })) - g; x0 = x1 - t.w; }
            else if (allEmpty && t.w + g / 2 > lim.x + 0.5) { x0 = -t.w / 2; x1 = t.w / 2; }
            else continue;
            var x = (x0 + x1) / 2, ex = Math.max(Math.abs(x0), Math.abs(x1));
            if (ex > lim.x) continue;
            var sc = (lim.lex ? ey / lim.sy + ex / lim.sx * 1e-3 : Math.max(ex / lim.sx, ey / lim.sy)) + zonePenalty(t, x, y) * 10 + Math.abs(k) * 1e-4;
            if (sc < bestS) { bestS = sc; best = { x: x, y: y, x0: x0, x1: x1, rs: rs, side: side }; }
          }
        }
        if (!best) return false;
        t.hx = best.x; t.hy = best.y;
        best.rs.forEach(function (o) {
          if (best.side !== 1) o.R = Math.max(o.R, best.x1);
          if (best.side !== 0) o.L = Math.min(o.L, best.x0);
          o.empty = false;
        });
      }
      return true;
    }

    function limits() {
      if (mobile) return { x: vw / 2 - 8, y: Infinity, sx: vw / 2 - 8, sy: vw * 1.1, lex: layout === 'grid' };
      return { x: vw / 2 - margin, y: vh / 2 - margin, sx: vw / 2 - margin, sy: vh / 2 - margin };
    }

    function layoutAll() {
      var lim = limits();
      var pack = layout === 'grid' ? packGrid : packScatter;
      if (mobile) {
        var s = layout === 'grid' ? (lim.x - gap / 2 - 1) * 9 / 16 : vw * 0.46;
        for (var tries = 0; tries < 10 && !pack(s, lim); tries++) s *= 0.9;
      } else {
        var lo = 20, hi = layout === 'grid' ? vh * 0.5 : vw * 0.45, good = lo;
        for (var it = 0; it < 16; it++) {
          var mid = (lo + hi) / 2;
          if (pack(mid, lim)) { good = mid; lo = mid; } else hi = mid;
        }
        pack(good, lim);
      }
      root.setAttribute('data-svp-layout', layout);
      root.querySelectorAll('[data-svp-set-layout]').forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-svp-set-layout') === layout);
      });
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

    function separate(a, b, tol) {
      var dx = b.tx - a.tx, dy = b.ty - a.ty;
      var ox = (a.w + b.w) / 2 - Math.abs(dx) - tol * Math.min(a.w, b.w);
      var oy = (a.h + b.h) / 2 - Math.abs(dy) - tol * Math.min(a.h, b.h);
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
      var tol = layout === 'grid' ? -gap / Math.max(1, tiles[0].w) : 0.18;
      for (i = 0; i < n; i++) pushOut(tiles[i], hw, hh);
      for (var it = 0; it < 8; it++) {
        for (i = 0; i < n; i++) for (j = i + 1; j < n; j++) separate(tiles[i], tiles[j], tol);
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
      tiltDirty = true;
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

    /* ---------- Tilt + parallax (desktop) ---------- */

    function updateTilt() {
      if (!finePointer || reducedMotion || mobile || !tiltDirty) return;
      tiltDirty = false;
      var nx = mouse.active ? (mouse.x - vw / 2) / (vw / 2) : 0;
      var ny = mouse.active ? (mouse.y - vh / 2) / (vh / 2) : 0;
      for (var i = 0; i < tiles.length; i++) {
        var t = tiles[i], tr = '';
        if (t.hover) tr = 'translate3d(0,0,0) rotateX(0deg) rotateY(0deg) scale(1.06)';
        else if (mouse.active) {
          var cx = vw / 2 + t.tx, cy = vh / 2 + t.ty;
          var ry = clamp((mouse.x - cx) / (vw / 2), -1, 1) * 8;
          var rx = -clamp((mouse.y - cy) / (vh / 2), -1, 1) * 8;
          var sx = -nx * t.depth * 10, sy = -ny * t.depth * 10;
          tr = 'translate3d(' + sx.toFixed(2) + 'px,' + sy.toFixed(2) + 'px,0) rotateX(' + rx.toFixed(2) + 'deg) rotateY(' + ry.toFixed(2) + 'deg)';
        }
        if (t.inner.__tr !== tr) { t.inner.__tr = tr; t.inner.style.transform = tr; }
      }
    }

    function frame() {
      updateTilt();
      requestAnimationFrame(frame);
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

    /* ---------- Layout toggle ---------- */

    root.querySelectorAll('[data-svp-set-layout]').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.preventDefault();
        var v = b.getAttribute('data-svp-set-layout');
        if (v === layout) return;
        layout = v;
        saveLayout(v);
        layoutAll();
      });
    });

    /* ---------- Pointer (hover / tilt only; no drag panning) ---------- */

    viewport.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'mouse') return;
      mouse.x = e.clientX; mouse.y = e.clientY; mouse.active = true; tiltDirty = true;
    });
    viewport.addEventListener('mouseleave', function () { mouse.active = false; tiltDirty = true; });
    viewport.addEventListener('dragstart', function (e) { e.preventDefault(); });

    tiles.forEach(function (t) {
      t.el.addEventListener('pointerenter', function (e) {
        if (e.pointerType !== 'mouse') return;
        t.hover = true; t.el.classList.add('is-hover'); tiltDirty = true;
      });
      t.el.addEventListener('pointerleave', function () { t.hover = false; t.el.classList.remove('is-hover'); tiltDirty = true; });
      t.el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openZoom(t); }
      });
    });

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
      gap = 13;
      hubGap = mobile ? 10 : 12;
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
      requestAnimationFrame(frame);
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
