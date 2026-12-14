/*!
 * SÄHV Studio — Videograafia spatial canvas
 * 2D pan/drag canvas, live bounding-box repulsion around #center-hub,
 * mouse tilt + parallax, click-to-zoom, grid/scatter layouts, mosaic reveal.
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

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function easeOutExpo(t) { return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t); }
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
    viewport.setAttribute('tabindex', '0');

    var vw = 0, vh = 0, mobile = false, unit = 0, gap = 0, hubGap = 0;
    var hubBase = { w: 0, h: 0 };
    var cam = { x: 0, y: 0, vx: 0, vy: 0, anim: null };
    var bounds = { x0: 0, x1: 0, y0: 0, y1: 0 };
    var mouse = { x: -1, y: -1, active: false };
    var drag = null;
    var zoom = null;
    var openKey = '';
    var tiltDirty = true;
    var relayoutOnClose = false;
    var lastWorld = '';

    /* ---------- Tiles ---------- */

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
      return {
        el: el, inner: inner, img: img, canvas: canvas, src: src, idx: i,
        aspect: aspect || 16 / 9, fixedAspect: !!aspect,
        sizeF: 0.72 + rand() * 0.62, depth: 0.35 + rand() * 0.65,
        w: 0, h: 0, cw: 0, ch: 0, hx: 0, hy: 0, tx: 0, ty: 0,
        x: 0, y: 0, vx: 0, vy: 0, hover: false, loaded: false, lastT: ''
      };
    }

    if (authored.length) {
      Array.prototype.forEach.call(authored, function (el, i) {
        tiles.push(buildTile(el, el.getAttribute('data-src'), parseAspect(el.getAttribute('data-aspect')), el.getAttribute('data-title'), i));
      });
    } else {
      var frag = document.createDocumentFragment();
      for (var i = 0; i < count; i++) {
        var el = document.createElement('div');
        var src = base + pattern.replace('{nn}', pad2(i + 1)).replace('{n}', String(i + 1));
        tiles.push(buildTile(el, src, aspects[i], '', i));
        frag.appendChild(el);
      }
      world.appendChild(frag);
    }

    /* ---------- Measuring & layout ---------- */

    function measure() {
      vw = viewport.clientWidth;
      vh = viewport.clientHeight;
      mobile = vw < 768;
      unit = mobile ? vw * 0.44 : clamp(vw * 0.17, 210, 340);
      gap = mobile ? 14 : 26;
      hubGap = mobile ? 14 : 30;
      if (!openKey) hubBase = { w: hub.offsetWidth, h: hub.offsetHeight };
    }

    function sizeTile(t) {
      if (layout === 'grid') {
        t.w = unit * 0.92;
        t.h = t.w * 9 / 16;
      } else {
        var area = unit * unit * (9 / 16) * t.sizeF;
        t.w = Math.sqrt(area * t.aspect);
        t.h = t.w / t.aspect;
      }
    }

    function fieldAspect() { return clamp(vw / vh, 0.8, 1.7); }

    function layoutScatter() {
      var r = rng(1337);
      var ax = fieldAspect();
      var hw = hubBase.w / 2 + hubGap, hh = hubBase.h / 2 + hubGap;
      var placed = [];
      tiles.forEach(function (t) {
        var g = gap + r() * gap * 1.4;
        var step = unit * 0.012;
        for (var k = 0; k < 2500; k++) {
          var ang = r() * Math.PI * 2;
          var rad = k * step + r() * unit * 0.5;
          var x = Math.cos(ang) * rad * ax, y = Math.sin(ang) * rad;
          if (Math.abs(x) < hw + t.w / 2 + g * 0.5 && Math.abs(y) < hh + t.h / 2 + g * 0.5) continue;
          var ok = true;
          for (var j = 0; j < placed.length; j++) {
            var p = placed[j];
            if (Math.abs(x - p.hx) < (t.w + p.w) / 2 + g && Math.abs(y - p.hy) < (t.h + p.h) / 2 + g) { ok = false; break; }
          }
          if (ok) { t.hx = x; t.hy = y; break; }
        }
        placed.push(t);
      });
    }

    function layoutGrid() {
      var cw = tiles[0].w, ch = tiles[0].h, gg = mobile ? 10 : 16;
      var px = cw + gg, py = ch + gg, ax = fieldAspect();
      var hw = hubBase.w / 2 + hubGap * 0.5 + cw / 2, hh = hubBase.h / 2 + hubGap * 0.5 + ch / 2;
      var n = Math.ceil(Math.sqrt(tiles.length)) + 4, cells = [];
      for (var i = -n; i <= n; i++) {
        for (var j = -n; j <= n; j++) {
          var x = i * px, y = j * py;
          if (Math.abs(x) < hw && Math.abs(y) < hh) continue;
          cells.push({ x: x, y: y, d: Math.hypot(x / ax, y), a: Math.atan2(y, x) });
        }
      }
      cells.sort(function (a, b) { return a.d - b.d || a.a - b.a; });
      tiles.forEach(function (t, k) { t.hx = cells[k].x; t.hy = cells[k].y; });
    }

    function layoutAll(first) {
      tiles.forEach(sizeTile);
      if (layout === 'grid') layoutGrid(); else layoutScatter();
      if (first) {
        tiles.forEach(function (t) {
          t.x = t.hx * 0.9; t.y = t.hy * 0.9; t.cw = t.w; t.ch = t.h;
        });
      }
      root.setAttribute('data-svp-layout', layout);
      root.querySelectorAll('[data-svp-set-layout]').forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-svp-set-layout') === layout);
      });
      tiltDirty = true;
    }

    /* ---------- Repulsion physics ---------- */

    function pushOut(t, hw, hh) {
      var ex = hw + t.w / 2, ey = hh + t.h / 2;
      var x = t.tx, y = t.ty;
      if (Math.abs(x) >= ex || Math.abs(y) >= ey) return;
      var len = Math.hypot(x, y), dx = 0, dy = -1;
      if (len > 0.001) { dx = x / len; dy = y / len; }
      var s = Math.min(dx ? ex / Math.abs(dx) : Infinity, dy ? ey / Math.abs(dy) : Infinity);
      t.tx = dx * s; t.ty = dy * s;
    }

    function separate(a, b, g) {
      var dx = b.tx - a.tx, dy = b.ty - a.ty;
      var ox = (a.w + b.w) / 2 + g - Math.abs(dx);
      var oy = (a.h + b.h) / 2 + g - Math.abs(dy);
      if (ox <= 0 || oy <= 0) return;
      var da = Math.hypot(a.tx, a.ty) + 1, db = Math.hypot(b.tx, b.ty) + 1;
      var wa = da / (da + db), wb = 1 - wa;
      if (ox < oy) {
        var sx = dx < 0 ? -1 : 1;
        a.tx -= sx * ox * wa; b.tx += sx * ox * wb;
      } else {
        var sy = dy < 0 ? -1 : 1;
        a.ty -= sy * oy * wa; b.ty += sy * oy * wb;
      }
    }

    function solveTargets() {
      var hw = hub.offsetWidth / 2 + hubGap, hh = hub.offsetHeight / 2 + hubGap;
      var n = tiles.length, i, j, it;
      for (i = 0; i < n; i++) { tiles[i].tx = tiles[i].hx; tiles[i].ty = tiles[i].hy; pushOut(tiles[i], hw, hh); }
      var g = (layout === 'grid' ? (mobile ? 10 : 16) : gap) * 0.6;
      for (it = 0; it < 10; it++) {
        for (i = 0; i < n; i++) for (j = i + 1; j < n; j++) separate(tiles[i], tiles[j], g);
        for (i = 0; i < n; i++) pushOut(tiles[i], hw, hh);
      }
      var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (i = 0; i < n; i++) {
        var t = tiles[i];
        x0 = Math.min(x0, t.tx - t.w / 2); x1 = Math.max(x1, t.tx + t.w / 2);
        y0 = Math.min(y0, t.ty - t.h / 2); y1 = Math.max(y1, t.ty + t.h / 2);
      }
      var mx = vw * 0.12, my = vh * 0.12;
      bounds.x0 = Math.min(0, x0 + vw / 2 - mx); bounds.x1 = Math.max(0, x1 - vw / 2 + mx);
      bounds.y0 = Math.min(0, y0 + vh / 2 - my); bounds.y1 = Math.max(0, y1 - vh / 2 + my);
    }

    function integrate(steps) {
      for (var s = 0; s < steps; s++) {
        for (var i = 0; i < tiles.length; i++) {
          var t = tiles[i];
          t.vx = (t.vx + (t.tx - t.x) * 0.075) * 0.76;
          t.vy = (t.vy + (t.ty - t.y) * 0.075) * 0.76;
          t.x += t.vx; t.y += t.vy;
          t.cw += (t.w - t.cw) * 0.2;
          t.ch += (t.h - t.ch) * 0.2;
        }
      }
    }

    function renderTiles() {
      for (var i = 0; i < tiles.length; i++) {
        var t = tiles[i];
        var key = (t.x - t.cw / 2).toFixed(2) + ',' + (t.y - t.ch / 2).toFixed(2) + ',' + t.cw.toFixed(1) + ',' + t.ch.toFixed(1);
        if (key === t.lastT) continue;
        t.lastT = key;
        t.el.style.width = t.cw.toFixed(1) + 'px';
        t.el.style.height = t.ch.toFixed(1) + 'px';
        t.el.style.transform = 'translate3d(' + (t.x - t.cw / 2).toFixed(2) + 'px,' + (t.y - t.ch / 2).toFixed(2) + 'px,0)';
      }
    }

    /* ---------- Camera ---------- */

    function clampedCam() {
      return { x: clamp(cam.x, bounds.x0, bounds.x1), y: clamp(cam.y, bounds.y0, bounds.y1) };
    }

    function animateCam(x, y, dur) {
      if (reducedMotion) dur = 1;
      cam.vx = cam.vy = 0;
      cam.anim = { fx: cam.x, fy: cam.y, tx: x, ty: y, t0: performance.now(), d: dur || 700 };
    }

    function updateCam(now, dt) {
      if (cam.anim) {
        var a = cam.anim, p = clamp((now - a.t0) / a.d, 0, 1), e = easeOutExpo(p);
        cam.x = a.fx + (a.tx - a.fx) * e;
        cam.y = a.fy + (a.ty - a.fy) * e;
        if (p >= 1) cam.anim = null;
      } else if (!drag || !drag.moved) {
        var f = Math.pow(0.93, dt);
        cam.x += cam.vx * dt; cam.y += cam.vy * dt;
        cam.vx *= f; cam.vy *= f;
        if (Math.abs(cam.vx) < 0.01) cam.vx = 0;
        if (Math.abs(cam.vy) < 0.01) cam.vy = 0;
        var c = clampedCam(), k = 1 - Math.pow(1 - 0.16, dt);
        if (c.x !== cam.x) { cam.x += (c.x - cam.x) * k; cam.vx *= 0.5; }
        if (c.y !== cam.y) { cam.y += (c.y - cam.y) * k; cam.vy *= 0.5; }
      }
      var tr = 'translate3d(' + Math.round(-cam.x) + 'px,' + Math.round(-cam.y) + 'px,0)';
      if (tr !== lastWorld) { lastWorld = tr; world.style.transform = tr; tiltDirty = true; }
    }

    /* ---------- Tilt + parallax (desktop) ---------- */

    function updateTilt() {
      if (!finePointer || reducedMotion || !tiltDirty) return;
      tiltDirty = false;
      var nx = mouse.active ? (mouse.x - vw / 2) / (vw / 2) : 0;
      var ny = mouse.active ? (mouse.y - vh / 2) / (vh / 2) : 0;
      for (var i = 0; i < tiles.length; i++) {
        var t = tiles[i];
        var cx = vw / 2 + t.x - cam.x, cy = vh / 2 + t.y - cam.y;
        if (cx < -t.cw || cx > vw + t.cw || cy < -t.ch || cy > vh + t.ch) continue;
        var tr;
        if (t.hover && !drag) {
          tr = 'translate3d(0,0,0) rotateX(0deg) rotateY(0deg) scale(1.035)';
        } else if (mouse.active) {
          var ry = clamp((mouse.x - cx) / (vw / 2), -1, 1) * 9;
          var rx = -clamp((mouse.y - cy) / (vh / 2), -1, 1) * 9;
          var sx = -nx * t.depth * 12, sy = -ny * t.depth * 12;
          tr = 'translate3d(' + sx.toFixed(2) + 'px,' + sy.toFixed(2) + 'px,0) rotateX(' + rx.toFixed(2) + 'deg) rotateY(' + ry.toFixed(2) + 'deg) scale(0.98)';
        } else {
          tr = '';
        }
        if (t.inner.__tr !== tr) { t.inner.__tr = tr; t.inner.style.transform = tr; }
      }
    }

    /* ---------- Main loop ---------- */

    var last = performance.now();
    function frame(now) {
      var dt = clamp((now - last) / 16.667, 0.25, 3);
      last = now;
      solveTargets();
      integrate(Math.max(1, Math.round(dt)));
      renderTiles();
      updateCam(now, dt);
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

    function onLoaded(t) {
      if (t.loaded) return;
      t.loaded = true;
      var a = t.img.naturalWidth / t.img.naturalHeight;
      if (!t.fixedAspect && a > 0 && Math.abs(a - t.aspect) > 0.01) {
        t.aspect = a;
        sizeTile(t);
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
        .forEach(function (t, i) { setTimeout(function () { loadTile(t); }, 120 + i * 70); });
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
      cam.vx = cam.vy = 0;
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

    /* ---------- Hub menu ---------- */

    var triggers = root.querySelectorAll('[data-svp-trigger]');
    var panels = root.querySelectorAll('[data-svp-panel]');

    function setOpen(key) {
      openKey = key;
      panels.forEach(function (p) {
        var on = p.getAttribute('data-svp-panel') === key;
        p.classList.toggle('is-open', on);
        p.setAttribute('aria-hidden', on ? 'false' : 'true');
        var item = p.closest('[data-svp-item]');
        if (item) item.classList.toggle('is-open', on);
      });
      triggers.forEach(function (b) {
        var on = b.getAttribute('data-svp-trigger') === key;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-expanded', on ? 'true' : 'false');
      });
      hub.classList.toggle('is-expanded', !!key);
      root.setAttribute('data-svp-open', key);
      if (key) animateCam(0, 0, 800);
      if (!key && relayoutOnClose) {
        relayoutOnClose = false;
        setTimeout(function () { measure(); layoutAll(false); }, 650);
      }
    }

    triggers.forEach(function (b) {
      b.setAttribute('aria-expanded', 'false');
      b.addEventListener('click', function (e) {
        e.preventDefault();
        var key = b.getAttribute('data-svp-trigger');
        setOpen(openKey === key ? '' : key);
      });
    });
    panels.forEach(function (p) { p.setAttribute('aria-hidden', 'true'); });

    /* ---------- Layout toggle ---------- */

    root.querySelectorAll('[data-svp-set-layout]').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.preventDefault();
        var v = b.getAttribute('data-svp-set-layout');
        if (v === layout) return;
        layout = v;
        saveLayout(v);
        layoutAll(false);
        animateCam(0, 0, 900);
      });
    });

    /* ---------- Input: drag / touch ---------- */

    function scrollableAncestor(node) {
      while (node && node !== root) {
        if (node.nodeType === 1 && node.scrollHeight > node.clientHeight + 1) {
          var oy = getComputedStyle(node).overflowY;
          if (oy === 'auto' || oy === 'scroll') return node;
        }
        node = node.parentNode;
      }
      return null;
    }

    viewport.addEventListener('pointerdown', function (e) {
      if (drag && !e.isPrimary) return;
      if (drag) { drag = null; root.classList.remove('is-dragging'); }
      if (zoom || (e.pointerType === 'mouse' && e.button !== 0)) return;
      if (e.pointerType !== 'mouse' && scrollableAncestor(e.target)) return;
      cam.anim = null;
      cam.vx = cam.vy = 0;
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, lt: performance.now(), vx: 0, vy: 0, moved: false };
    });

    viewport.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'mouse') { mouse.x = e.clientX; mouse.y = e.clientY; mouse.active = true; tiltDirty = true; }
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.moved) {
        if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return;
        drag.moved = true;
        root.classList.add('is-dragging');
        try { viewport.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
      }
      var now = performance.now(), dx = e.clientX - drag.lx, dy = e.clientY - drag.ly;
      var c = clampedCam();
      var rx = cam.x !== c.x ? 0.35 : 1, ry = cam.y !== c.y ? 0.35 : 1;
      cam.x -= dx * rx; cam.y -= dy * ry;
      var dtm = Math.max(1, now - drag.lt);
      drag.vx = drag.vx * 0.6 + (-dx / dtm * 16.667) * 0.4;
      drag.vy = drag.vy * 0.6 + (-dy / dtm * 16.667) * 0.4;
      drag.lx = e.clientX; drag.ly = e.clientY; drag.lt = now;
    });

    function endDrag(e, cancelled) {
      if (!drag || e.pointerId !== drag.id) return;
      var d = drag;
      drag = null;
      root.classList.remove('is-dragging');
      if (d.moved) {
        var idle = performance.now() - d.lt;
        if (!cancelled && idle < 80) { cam.vx = clamp(d.vx, -60, 60); cam.vy = clamp(d.vy, -60, 60); }
        root.__svpSuppressClick = true;
        setTimeout(function () { root.__svpSuppressClick = false; }, 0);
      }
      tiltDirty = true;
    }

    world.addEventListener('click', function (e) {
      var tileEl = e.target.closest && e.target.closest('[data-svp-tile]');
      if (!tileEl) return;
      var t = tiles.find(function (x) { return x.el === tileEl; });
      if (t) openZoom(t);
    });
    viewport.addEventListener('pointerup', function (e) { endDrag(e, false); });
    viewport.addEventListener('pointercancel', function (e) { endDrag(e, true); });

    root.addEventListener('click', function (e) {
      if (root.__svpSuppressClick) { e.preventDefault(); e.stopPropagation(); }
    }, true);

    viewport.addEventListener('mouseleave', function () { mouse.active = false; tiltDirty = true; });
    viewport.addEventListener('dragstart', function (e) { e.preventDefault(); });

    tiles.forEach(function (t) {
      t.el.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') { t.hover = true; t.el.classList.add('is-hover'); tiltDirty = true; } });
      t.el.addEventListener('pointerleave', function () { t.hover = false; t.el.classList.remove('is-hover'); tiltDirty = true; });
      t.el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openZoom(t); }
      });
    });

    /* ---------- Input: wheel / trackpad / keyboard ---------- */

    viewport.addEventListener('wheel', function (e) {
      if (zoom) { e.preventDefault(); return; }
      var sc = scrollableAncestor(e.target);
      if (sc && !e.ctrlKey) {
        var canUp = sc.scrollTop > 0, canDown = sc.scrollTop + sc.clientHeight < sc.scrollHeight - 1;
        if ((e.deltaY < 0 && canUp) || (e.deltaY > 0 && canDown)) return;
      }
      e.preventDefault();
      if (e.ctrlKey) return;
      var m = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vh : 1;
      var dx = e.deltaX * m, dy = e.deltaY * m;
      if (e.shiftKey && !dx) { dx = dy; dy = 0; }
      cam.anim = null;
      cam.vx = cam.vy = 0;
      cam.x = clamp(cam.x + dx, bounds.x0, bounds.x1);
      cam.y = clamp(cam.y + dy, bounds.y0, bounds.y1);
    }, { passive: false });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (zoom) closeZoom(); else if (openKey) setOpen('');
        return;
      }
      if (zoom || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '')) return;
      var s = 220, d = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] }[e.key];
      if (!d) return;
      e.preventDefault();
      var c = { x: clamp(cam.x + d[0], bounds.x0, bounds.x1), y: clamp(cam.y + d[1], bounds.y0, bounds.y1) };
      animateCam(c.x, c.y, 500);
    });

    /* ---------- Resize ---------- */

    var resizeTimer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (zoom) closeZoom();
        measure();
        if (openKey) relayoutOnClose = true;
        layoutAll(false);
      }, 150);
    });

    /* ---------- Boot ---------- */

    measure();
    layoutAll(true);
    solveTargets();
    renderTiles();
    updateCam(performance.now(), 1);
    root.classList.add('is-ready');
    scheduleLoads();
    requestAnimationFrame(frame);
  }

  function boot() {
    document.querySelectorAll('[data-svp-root]').forEach(init);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
