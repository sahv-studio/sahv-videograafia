/*!
 * SÄHV Studio — Videograafia spatial canvas + reusable accordion menu
 *
 * Desktop: deterministic force-directed box-relaxation solver. All clips are
 * sized from one unified viewport-area scale factor, seeded on a fixed
 * perimeter/ring order, then relaxed (~180 iterations, synchronous, <3ms) with
 * three forces: perimeter clamping, hub repulsion barrier (resting bounds +
 * 22–28px pad), and clip-to-clip soft repulsion toward a 10–14px target gap. Same
 * seed + same viewport = same pixels, so resizing back and forth never drifts.
 *
 * Menu open: clips move radially outward from the viewport center with a
 * push-scaled near-center falloff; open-state targets are not viewport-clamped.
 *
 * ?layout=1 editor: drag/tap clips to swap solver slots (desktop) or mobile
 * order slots, wheel = proportional rescale, Alt+drag = fine post-solver nudge,
 * shift+wheel or [ / ] = z-order. Undo/redo, paste, global scale, push distance
 * and animation speed live in the toolbar. Layout persists via
 * data-svp-positions as "scale,push,dur,influence|slot,scale,z,dx,dy,mSlot;…" and remains
 * backward-compatible with older five-field and x/y formats.
 *
 * Mobile (<=767px): finite top-to-bottom flow — top clips, hub, bottom clips.
 * Each 12-clip group is packed into two independent flex columns by assigning
 * the next clip (ordered by mSlot) to the column with the smaller accumulated
 * height/width ratio, eliminating row-grid gaps beside vertical clips.
 *
 * Standalone: any [data-svp-hub] without the canvas still gets the accordion.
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
  var MAX_OVERLAP = 0.08;
  var MAX_REST_OVERLAP = 0.35;
  var MIN_VISIBLE_RATIO = 0.12;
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
  function stripIds(node) {
    if (node.nodeType !== 1) return;
    node.removeAttribute('id');
    Array.prototype.forEach.call(node.querySelectorAll('[id]'), function (n) { n.removeAttribute('id'); });
  }

  /* ---------- Accordion menu (shared by canvas + standalone pages) ----------
     Key-global: a trigger opens every panel in scope sharing its key. */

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

  function panelKey(p) { return p.getAttribute('data-svp-panel') || ''; }

  function wireMenu(scope, hub, opts) {
    opts = opts || {};
    var openKey = null;
    var mobileMq = window.matchMedia('(max-width: 767px)');
    var reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');

    function panelInner(panel) { return panel && panel.querySelector('.svp-panel__inner'); }

    function updateScroll(panel) {
      var inner = panelInner(panel);
      if (!inner) return;
      var overflows = panel.classList.contains('is-open') && inner.scrollHeight > inner.clientHeight + 1;
      inner.classList.toggle('svp-can-scroll', overflows);
    }

    // Scrolling is enabled only after the open transition has finished and only
    // when the capped inner box actually overflows; non-overflowing panels stay
    // overflow:hidden and therefore cannot display false scrollbars.
    function armScroll(panel, animation) {
      var inner = panelInner(panel);
      if (!inner) return;
      clearTimeout(inner.__svpScrollT);
      inner.classList.remove('svp-can-scroll');
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        updateScroll(panel);
      }
      if (animation && animation.finished) animation.finished.then(finish, function () {});
      var duration = cssMs(getComputedStyle(panel).getPropertyValue('--svp-hub-ms'), 500);
      inner.__svpScrollT = setTimeout(finish, duration + 90);
    }

    function cssMs(value, fallback) {
      value = String(value || '').trim();
      var n = parseFloat(value);
      if (!isFinite(n)) return fallback;
      return value.indexOf('ms') !== -1 ? n : n * 1000;
    }

    // Mobile browsers are unreliable animating grid rows/max-height in this
    // nested flex accordion. Batch measurements and use explicit pixel-height
    // WAAPI animations instead: all current visual heights are read before any
    // class mutation, then all final heights are read after mutation. Rapid
    // switches therefore start from the true intermediate heights instead of
    // jumping through several synchronous layout states.
    function cancelPanelAnimation(panel) {
      if (!panel.__svpPanelAnim) return;
      panel.__svpPanelAnim.cancel();
      panel.__svpPanelAnim = null;
    }

    function heightAnimation(panel, startHeight, endHeight) {
      if (Math.abs(endHeight - startHeight) < 1) return null;
      var cs = getComputedStyle(panel);
      var duration = cssMs(cs.getPropertyValue('--svp-hub-ms'), 500);
      var easing = (cs.getPropertyValue('--svp-menu-ease') || '').trim() || 'cubic-bezier(0.16, 1, 0.3, 1)';
      var animation = panel.animate(
        [{ height: startHeight + 'px' }, { height: endHeight + 'px' }],
        { duration: duration, easing: easing, fill: 'both' }
      );
      panel.__svpPanelAnim = animation;
      function settle() {
        if (panel.__svpPanelAnim === animation) {
          panel.__svpPanelAnim = null;
          animation.cancel();
        }
      }
      if (animation.finished) animation.finished.then(settle, function () {});
      else animation.onfinish = settle;
      return animation;
    }

    function setOpen(key) {
      if (opts.onBeforeToggle) opts.onBeforeToggle(key);
      openKey = key;
      var panels = Array.prototype.slice.call(scope.querySelectorAll(PANEL));
      var fluidMobile = mobileMq.matches && !reducedMq.matches && panels.length && typeof panels[0].animate === 'function';
      var records = panels.map(function (p) {
        return {
          panel: p,
          on: !!key && panelKey(p) === key,
          startHeight: 0,
          endHeight: 0,
          animation: null
        };
      });
      if (fluidMobile) {
        records.forEach(function (r) { r.startHeight = r.panel.getBoundingClientRect().height; });
        records.forEach(function (r) { cancelPanelAnimation(r.panel); });
      }
      records.forEach(function (r) { r.panel.classList.toggle('is-open', r.on); });
      if (fluidMobile) {
        records.forEach(function (r) { r.endHeight = r.panel.getBoundingClientRect().height; });
        records.forEach(function (r) { r.animation = heightAnimation(r.panel, r.startHeight, r.endHeight); });
      }
      records.forEach(function (r) {
        var p = r.panel, on = r.on;
        p.setAttribute('aria-hidden', on ? 'false' : 'true');
        var inner = panelInner(p);
        if (inner && !on) { inner.classList.remove('svp-can-scroll'); clearTimeout(inner.__svpScrollT); }
        var item = p.closest(ITEM);
        if (item) item.classList.toggle('is-open', on);
        if (on) armScroll(p, r.animation);
      });
      scope.querySelectorAll(TRIGGER).forEach(function (b) {
        var panel = panelFor(scope, b);
        var on = !!key && !!panel && panelKey(panel) === key;
        b.setAttribute('aria-expanded', on ? 'true' : 'false');
      });
      scope.querySelectorAll('[data-svp-hub]').forEach(function (h) { h.classList.toggle('is-expanded', !!key); });
      if (hub && !scope.querySelector('[data-svp-hub]')) hub.classList.toggle('is-expanded', !!key);
      if (opts.onToggle) opts.onToggle(key);
    }

    scope.addEventListener('click', function (e) {
      var trigger = e.target.closest && e.target.closest(TRIGGER);
      if (!trigger || !scope.contains(trigger)) return;
      var panel = panelFor(scope, trigger);
      if (!panel) return;
      e.preventDefault();
      var key = panelKey(panel);
      setOpen(openKey === key ? null : key);
    });
    scope.querySelectorAll(TRIGGER).forEach(function (b) { if (panelFor(scope, b)) b.setAttribute('aria-expanded', 'false'); });
    scope.querySelectorAll(PANEL).forEach(function (p) { p.setAttribute('aria-hidden', 'true'); });
    if (opts.esc !== false) {
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && openKey) setOpen(null); });
    }
    return {
      setOpen: setOpen,
      isOpen: function () { return openKey; },
      refreshScroll: function () {
        if (!openKey) return;
        scope.querySelectorAll(PANEL).forEach(function (p) { if (panelKey(p) === openKey) updateScroll(p); });
      },
      cancelAnimations: function () {
        scope.querySelectorAll(PANEL).forEach(function (p) {
          if (p.__svpPanelAnim) {
            p.__svpPanelAnim.cancel();
            p.__svpPanelAnim = null;
          }
        });
      }
    };
  }

  /* ---------- Full canvas ---------- */

  function init(root) {
    if (root.__svp) return;
    root.__svp = true;

    var viewport = root.querySelector('[data-svp-viewport]');
    var world = root.querySelector('[data-svp-world]');
    var realHub = root.querySelector('[data-svp-hub]');
    if (!realHub) return;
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
    var lastR = null;
    var targetGap = 14;
    var tiles = [];        // element-bound tile objects
    var visibilityRank = []; // runtime-only layering repair for heavily occluded tiles
    var templates = [];    // pristine tile templates + meta, in Navigator order
    var dragging = null;
    var hovered = null;

    /* ---------- Custom layout state (per Navigator index, survives rebuilds) ---------- */

    var custom = [];
    var settings = { scale: 1.5, push: 0.55, dur: 600, influence: 0.35 };
    function defaultCustom(n) {
      custom = [];
      for (var i = 0; i < n; i++) custom.push({ slot: i, scale: 1, z: 0, dx: 0, dy: 0, mSlot: i });
    }

    function parsePositions(str, n) {
      defaultCustom(n);
      settings = { scale: 1.5, push: 0.55, dur: 600, influence: 0.35 };
      if (!str) return;
      str = String(str).trim();
      var entries;
      var pipe = str.indexOf('|');
      var first = pipe >= 0 ? str.slice(0, pipe) : '';
      if (pipe >= 0 && first.indexOf('=') !== -1) {
        first.split(',').forEach(function (kv) {
          var parts = kv.split('='), key = (parts[0] || '').trim().toLowerCase(), val = parseFloat(parts[1]);
          if (!isFinite(val)) return;
          if (key === 'scale') settings.scale = clamp(val, 0.7, 2.5);
          else if (key === 'push') settings.push = clamp(val, 0.2, 1.5);
          else if (key === 'dur') settings.dur = Math.round(clamp(val, 200, 900));
          else if (key === 'influence') settings.influence = clamp(val, 0, 1.5);
        });
        entries = str.slice(pipe + 1).split(';');
      } else {
        entries = str.split(/[;|]/);
      }
      entries = entries.filter(function (entry) {
        return entry.trim().toLowerCase() !== 'slot,scale,z,dx,dy,mslot';
      });
      entries.forEach(function (entry, i) {
        if (i >= n) return;
        var q = entry.trim().split(',');
        if (q.length >= 5) {
          // current format: slot,scale,z,dx,dy[,mSlot]
          var slot = parseInt(q[0], 10), scale = parseFloat(q[1]), z = parseInt(q[2], 10);
          var dx = parseFloat(q[3]), dy = parseFloat(q[4]), mSlot = parseInt(q[5], 10);
          if (isFinite(slot)) custom[i].slot = clamp(slot, 0, n - 1);
          if (isFinite(scale)) custom[i].scale = clamp(scale / 100, 0.55, 1.65);
          if (isFinite(z)) custom[i].z = clamp(z, -30, 30);
          if (isFinite(dx)) custom[i].dx = clamp(dx, -50, 50);
          if (isFinite(dy)) custom[i].dy = clamp(dy, -50, 50);
          if (isFinite(mSlot)) custom[i].mSlot = clamp(mSlot, 0, n - 1);
        } else if (q.length >= 2) {
          // legacy format: x,y[,scale[,z]] — positions are solver-owned now,
          // but scale and z still carry over.
          var lscale = parseFloat(q[2]), lz = parseInt(q[3], 10);
          if (isFinite(lscale)) custom[i].scale = clamp(lscale / 100, 0.55, 1.65);
          if (isFinite(lz)) custom[i].z = clamp(lz, -30, 30);
        }
      });
      normalizeOrderField('slot');
      normalizeOrderField('mSlot');
    }

    function normalizeOrderField(field) {
      var n = custom.length, used = {}, missing = [], i, v;
      for (i = 0; i < n; i++) {
        v = Math.round(custom[i][field]);
        if (!isFinite(v) || v < 0 || v >= n || used[v]) custom[i][field] = null;
        else {
          custom[i][field] = v;
          used[v] = true;
        }
      }
      for (v = 0; v < n; v++) if (!used[v]) missing.push(v);
      for (i = 0; i < n; i++) if (custom[i][field] === null) custom[i][field] = missing.shift();
    }

    function fmtNum(v, digits) {
      return (+v.toFixed(digits)).toString();
    }
    function serializeLayout() {
      var header = 'scale=' + fmtNum(settings.scale, 2) + ',push=' + fmtNum(settings.push, 2) + ',dur=' + Math.round(settings.dur) + ',influence=' + fmtNum(settings.influence, 2);
      return header + '|' + custom.map(function (c) {
        return c.slot + ',' + Math.round(c.scale * 100) + ',' + c.z + ',' + fmtNum(c.dx, 1) + ',' + fmtNum(c.dy, 1) + ',' + c.mSlot;
      }).join(';');
    }
    function applySettings() {
      root.style.setProperty('--svp-push-dur', Math.round(settings.dur) + 'ms');
    }

    /* ---------- Templates: capture the authored tiles once ---------- */

    if (hasCanvas) {
      var authored = world.querySelectorAll('[data-svp-tile]');
      if (authored.length) {
        Array.prototype.forEach.call(authored, function (el, i) {
          templates.push({
            html: el.outerHTML,
            src: el.getAttribute('data-src') || pattern.replace('{nn}', pad2(i + 1)).replace('{n}', String(i + 1)),
            aspect: parseAspect(el.getAttribute('data-aspect')),
            title: el.getAttribute('data-title') || '',
            order: parseFloat(el.getAttribute('data-svp-order')),
            zone: ZONES[(el.getAttribute('data-svp-zone') || '').trim().toLowerCase()] || null
          });
        });
      } else {
        for (var ti = 0; ti < count; ti++) {
          templates.push({
            html: '<div class="svp-tile" data-svp-tile></div>',
            src: pattern.replace('{nn}', pad2(ti + 1)).replace('{n}', String(ti + 1)),
            aspect: aspects[ti] || 0,
            title: '',
            order: NaN,
            zone: null
          });
        }
      }
      parsePositions(ds.svpPositions, templates.length);
    }

    /* ---------- Tile construction ---------- */

    function buildTile(el, idx) {
      var tpl = templates[idx];
      el.classList.add('svp-tile');
      el.setAttribute('data-svp-tile', '');
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('aria-label', tpl.title || 'Video ' + (idx + 1));
      var inner = el.querySelector('.svp-tile__inner');
      if (!inner) { inner = document.createElement('div'); inner.className = 'svp-tile__inner'; el.appendChild(inner); }
      var img = inner.querySelector('.svp-tile__img');
      if (!img) {
        img = document.createElement('img');
        img.className = 'svp-tile__img';
        img.alt = tpl.title || '';
        img.decoding = 'async';
        img.loading = 'lazy';
        img.draggable = false;
        inner.appendChild(img);
      }
      var canvas = inner.querySelector('.svp-tile__mosaic');
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.className = 'svp-tile__mosaic';
        canvas.setAttribute('aria-hidden', 'true');
        inner.appendChild(canvas);
      }
      return {
        el: el, img: img, canvas: canvas, idx: idx,
        src: resolveSrc(tpl.src, base),
        aspect: tpl.aspect || 16 / 9, fixedAspect: !!tpl.aspect,
        jx: 0, jy: 0,
        w: 0, h: 0, hx: 0, hy: 0, tx: 0, ty: 0, ndx: 0, ndy: 0,
        loaded: false, lastT: '', badge: null
      };
    }

    /* ---------- (Re)build world content for the current mode ---------- */

    var built = false;
    function rebuild() {
      // remove previous tile elements and the prior mobile wrapper
      tiles.forEach(function (t) { t.el.remove(); });
      tiles = [];
      var oldFlow = world.querySelector('.svp-mobile-flow');
      if (oldFlow) {
        if (oldFlow.contains(realHub)) world.appendChild(realHub);
        oldFlow.remove();
      }
      var n = templates.length;
      mobileOrgKey = '';

      if (!realHub.parentNode) world.appendChild(realHub);

      var frag = document.createDocumentFragment();
      for (var i = 0; i < n; i++) {
        var wrap = document.createElement('div');
        wrap.innerHTML = templates[i].html;
        var el = wrap.firstChild;
        stripIds(el);
        var t = buildTile(el, i);
        tiles.push(t);
        frag.appendChild(el);
      }
      world.appendChild(frag);
      if (mobile) organizeMobileTiles(true);

      // deterministic per-index jitter, identical on every rebuild/resize
      var rand = rng(20210);
      var seen = {};
      tiles.forEach(function (t) {
        if (!(t.idx in seen)) {
          seen[t.idx] = { jx: (15 + rand() * 15) * (rand() < 0.5 ? -1 : 1), jy: (15 + rand() * 15) * (rand() < 0.5 ? -1 : 1) };
        }
        t.jx = seen[t.idx].jx;
        t.jy = seen[t.idx].jy;
      });
      built = true;
    }

    /* ---------- Hub measuring (predicts final size before CSS transitions run) ---------- */

    function measureHub(openKey) {
      var clone = realHub.cloneNode(true);
      clone.removeAttribute('id');
      clone.querySelectorAll('[id]').forEach(function (nd) { nd.removeAttribute('id'); });
      clone.classList.add('svp-hub--measure');
      clone.classList.toggle('is-expanded', !!openKey);
      clone.setAttribute('aria-hidden', 'true');
      Array.prototype.forEach.call(clone.querySelectorAll(PANEL), function (p) {
        p.classList.toggle('is-open', !!openKey && panelKey(p) === openKey);
      });
      (world || document.body).appendChild(clone);
      var r = { w: clone.offsetWidth, h: clone.offsetHeight };
      (world || document.body).removeChild(clone);
      return r;
    }

    /* ---------- Deterministic force-directed box relaxation (desktop) ---------- */

    function layoutRect() {
      return { w: vw - 2 * margin, h: vh - 2 * margin };
    }

    // Positions evenly spaced along a centered rectangle's perimeter,
    // clockwise from the top-left corner. Deterministic.
    function rectRing(hx, hy, count, phase) {
      var ww = 2 * hx, hh2 = 2 * hy, P = 2 * (ww + hh2);
      var pts = [];
      for (var i = 0; i < count; i++) {
        var d = (((i + (phase || 0)) / count) * P) % P, x, y;
        if (d < ww) { x = -hx + d; y = -hy; }
        else if (d < ww + hh2) { x = hx; y = -hy + (d - ww); }
        else if (d < 2 * ww + hh2) { x = hx - (d - ww - hh2); y = hy; }
        else { x = -hx; y = hy - (d - 2 * ww - hh2); }
        pts.push({ x: x, y: y });
      }
      return pts;
    }

    // Ring seeds: outer ring along the viewport perimeter, inner ring around the
    // hub barrier — counts proportional to the ring lengths. Slots are filled in
    // seed order (outer ring clockwise from the top-left corner, then inner ring).
    function ringSeeds(R, n, w0, h0, hw, hh) {
      var ox = R.w / 2 - w0 / 2, oy = R.h / 2 - h0 / 2;
      var ix = hw + w0 / 2 + targetGap, iy = hh + h0 / 2 + targetGap;
      var Pout = 4 * (ox + oy), Pin = 4 * (ix + iy);
      var innerN = clamp(Math.round(n * Pin / (Pout + Pin)), 0, n);
      var outerN = n - innerN;
      return rectRing(ox, oy, outerN, 0).concat(innerN ? rectRing(ix, iy, innerN, 0.5) : []);
    }

    function boxRelax(R, boxes, hw, hh, iterations) {
      var n = boxes.length, i, j, it;
      var x0 = -R.w / 2, x1 = R.w / 2, y0 = -R.h / 2, y1 = R.h / 2;
      for (it = 0; it < iterations; it++) {
        // clip-to-clip soft box repulsion toward the target gap
        for (i = 0; i < n; i++) {
          for (j = i + 1; j < n; j++) {
            var a = boxes[i], b = boxes[j];
            var dx = b.x - a.x, dy = b.y - a.y;
            var ox = (a.w + b.w) / 2 + targetGap - Math.abs(dx);
            var oy = (a.h + b.h) / 2 + targetGap - Math.abs(dy);
            if (ox <= 0 || oy <= 0) continue;
            // allow light overlap on tight viewports: stop pushing at MAX_OVERLAP
            var minA = Math.min(a.w * a.h, b.w * b.h);
            if (ox < oy) {
              var need = ox - (1 - MAX_OVERLAP) * Math.min(a.w, b.w) * 0;
              var s = (dx < 0 ? -1 : 1) * Math.min(ox, targetGap) * 0.28;
              a.x -= s; b.x += s;
            } else {
              var s2 = (dy < 0 ? -1 : 1) * Math.min(oy, targetGap) * 0.28;
              a.y -= s2; b.y += s2;
            }
          }
        }
        for (i = 0; i < n; i++) {
          var t = boxes[i];
          // center hub repulsion barrier (resting bounds + breathing pad)
          var px = hw + t.w / 2 - Math.abs(t.x), py = hh + t.h / 2 - Math.abs(t.y);
          if (px > 0 && py > 0) {
            if (px < py) t.x += (t.x < 0 ? -1 : 1) * px; else t.y += (t.y < 0 ? -1 : 1) * py;
          }
          // weak outward radial pressure fills the frame; perimeter clamping counters it
          var d = Math.hypot(t.x, t.y) || 1;
          t.x += (t.x / d) * 0.9;
          t.y += (t.y / d) * 0.9;
          // screen perimeter clamping, then immediate hub re-projection; iterating
          // both constraints lets overlap resolution settle without hub crashes.
          t.x = clamp(t.x, x0 + t.w / 2, x1 - t.w / 2);
          t.y = clamp(t.y, y0 + t.h / 2, y1 - t.h / 2);
          pushBoxOutHub(t, hw, hh);
        }
      }
    }

    function pushBoxOutHub(b, hw, hh) {
      var ex = hw + b.w / 2, ey = hh + b.h / 2;
      if (Math.abs(b.x) >= ex || Math.abs(b.y) >= ey) return;
      var len = Math.hypot(b.x, b.y), dx = 0, dy = -1;
      if (len > 0.001) { dx = b.x / len; dy = b.y / len; }
      var s = Math.min(dx ? ex / Math.abs(dx) : Infinity, dy ? ey / Math.abs(dy) : Infinity);
      b.x = dx * s;
      b.y = dy * s;
    }

    // Final hard guarantee after sizing, scaling, relaxation and viewport clamps:
    // perimeter containment is attempted first, but hub clearance always wins.
    function enforceHubClearance(R, boxes, hw, hh) {
      for (var pass = 0; pass < 3; pass++) {
        for (var i = 0; i < boxes.length; i++) {
          var b = boxes[i];
          b.x = clamp(b.x, -R.w / 2 + b.w / 2, R.w / 2 - b.w / 2);
          b.y = clamp(b.y, -R.h / 2 + b.h / 2, R.h / 2 - b.h / 2);
        }
        for (var j = 0; j < boxes.length; j++) pushBoxOutHub(boxes[j], hw, hh);
      }
    }

    function overlapArea(a, b) {
      var ix = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2);
      var iy = Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2);
      return ix > 0 && iy > 0 ? { ix: ix, iy: iy } : null;
    }

    function solverValid(boxes, hw, hh) {
      var n = boxes.length;
      for (var i = 0; i < n; i++) {
        var t = boxes[i];
        if (Math.abs(t.x) < hw + t.w / 2 - 0.5 && Math.abs(t.y) < hh + t.h / 2 - 0.5) return false;
        for (var j = i + 1; j < n; j++) {
          var o = overlapArea(t, boxes[j]);
          if (o && o.ix * o.iy > MAX_OVERLAP * Math.min(t.w * t.h, boxes[j].w * boxes[j].h)) return false;
        }
      }
      return true;
    }

    // Solve positions for one clip of each Navigator index (desktop).
    // Returns {x,y,w,h} keyed by idx, or null if even the smallest fill fails.
    function solveDesktop(R) {
      var n = templates.length;
      var hw = hubBase.w / 2 + hubGap, hh = hubBase.h / 2 + hubGap;
      var hubSafe = (hubBase.w + 2 * hubGap) * (hubBase.h + 2 * hubGap);
      var out = null;
      // Narrow and squarer desktop windows need a larger share of the viewport:
      // otherwise the fixed hub footprint consumes the area budget and clips collapse.
      var narrowT = clamp((1250 - vw) / (1250 - 768), 0, 1);
      var narrowBoost = 1 + 0.42 * narrowT;
      var aspectNow = vw / Math.max(1, vh);
      var squareBoost = aspectNow < 1.45 ? 1 + Math.min(0.16, (1.45 - aspectNow) * 0.14) : 1;
      var viewportBoost = Math.min(1.52, narrowBoost * squareBoost);
      var floorW = clamp(vw * 0.14, 104, 154);
      for (var fill = 0.8; fill >= 0.4 && !out; fill -= 0.06) {
        // unified viewport-area scale factor: one shared unit area per clip
        var avail = Math.max(R.w * R.h * 0.18, R.w * R.h - hubSafe);
        var unit = avail * fill * viewportBoost / n;
        unit = Math.max(unit, floorW * floorW * 9 / 16);
        var w0 = Math.sqrt(unit * 16 / 9), h0 = w0 * 9 / 16;
        var seeds = ringSeeds(R, n, w0, h0, hw, hh);
        var boxes = [];
        var bySlot = [];
        var i;
        for (i = 0; i < n; i++) bySlot[custom[i].slot] = i;
        for (i = 0; i < n; i++) {
          var aspect = templates[i].aspect || 16 / 9;
          var scale = custom[i].scale * settings.scale;
          var w = Math.sqrt(unit * aspect) * scale;
          var seed = seeds[clamp(custom[i].slot, 0, n - 1)];
          boxes.push({
            idx: i, aspect: aspect, w: w, h: w / aspect,
            x: clamp(seed.x + jitterFor(i, 'x'), -R.w / 2 + w / 2, R.w / 2 - w / 2),
            y: clamp(seed.y + jitterFor(i, 'y'), -R.h / 2 + (w / aspect) / 2, R.h / 2 - (w / aspect) / 2)
          });
        }
        boxRelax(R, boxes, hw, hh, 180);
        enforceHubClearance(R, boxes, hw, hh);
        if (solverValid(boxes, hw, hh)) out = boxes;
      }
      if (!out) {
        // last resort: accept the tightest run with light overlap
        var avail2 = Math.max(R.w * R.h * 0.18, R.w * R.h - hubSafe);
        var unit2 = Math.max(avail2 * 0.4 * viewportBoost / n, floorW * floorW * 9 / 16);
        var w02 = Math.sqrt(unit2 * 16 / 9), h02 = w02 * 9 / 16;
        var seeds2 = ringSeeds(R, n, w02, h02, hw, hh);
        out = [];
        for (var k = 0; k < n; k++) {
          var a2 = templates[k].aspect || 16 / 9;
          var w2 = Math.sqrt(unit2 * a2) * custom[k].scale * settings.scale;
          var s2 = seeds2[clamp(custom[k].slot, 0, n - 1)];
          out.push({ idx: k, w: w2, h: w2 / a2, x: s2.x, y: s2.y });
        }
        boxRelax(R, out, hw, hh, 180);
        enforceHubClearance(R, out, hw, hh);
      }
      return out;
    }

    // deterministic per-index jitter — same on every run/resize, so zero drift
    function jitterFor(idx, axis) {
      var r = rng(7700 + idx * 13 + (axis === 'x' ? 0 : 1));
      var v = r();
      return (15 + v * 15) * (r() < 0.5 ? -1 : 1) * 0.6;
    }

    /* ---------- Mobile: finite two-column flow masonry ---------- */

    var mobileOrgKey = '';
    function mobileOrder() {
      return custom.map(function (c, idx) { return { idx: idx, m: isFinite(c.mSlot) ? c.mSlot : idx }; })
        .sort(function (a, b) { return a.m - b.m || a.idx - b.idx; })
        .map(function (x) { return x.idx; });
    }

    // Build real flex columns rather than a row grid. Sequential clips go into
    // the column with the smaller accumulated height/width ratio, so mixed
    // 16:9 and 9:16 assets pack without row-height holes.
    function organizeMobileTiles(force) {
      if (!mobile || !tiles.length) return;
      var ordered = mobileOrder();
      var key = ordered.map(function (idx) { return idx + ':' + (templates[idx].aspect || 1.777).toFixed(4); }).join('|');
      var flow = world.querySelector('.svp-mobile-flow');
      if (!force && flow && key === mobileOrgKey) return;
      mobileOrgKey = key;
      if (!flow) {
        flow = document.createElement('div');
        flow.className = 'svp-mobile-flow';
        world.appendChild(flow);
      }
      while (flow.firstChild) flow.removeChild(flow.firstChild);

      var byIdx = {};
      tiles.forEach(function (t) { byIdx[t.idx] = t; });
      var half = Math.ceil(ordered.length / 2);
      var groups = [ordered.slice(0, half), ordered.slice(half)];
      var parts = [];

      groups.forEach(function (indices) {
        var group = document.createElement('div');
        group.className = 'svp-mobile-group ' + (parts.length ? 'svp-mobile-group--bottom' : 'svp-mobile-group--top');
        var cols = [];
        var acc = [0, 0];
        for (var c = 0; c < 2; c++) {
          var col = document.createElement('div');
          col.className = 'svp-mobile-col';
          cols.push(col);
          group.appendChild(col);
        }
        indices.forEach(function (idx) {
          var t = byIdx[idx];
          if (!t) return;
          var aspect = templates[idx].aspect || 16 / 9;
          var target = acc[0] <= acc[1] ? 0 : 1;
          t.el.style.aspectRatio = String(aspect);
          cols[target].appendChild(t.el);
          acc[target] += 1 / aspect;
        });
        parts.push(group);
      });

      flow.appendChild(parts[0]);
      flow.appendChild(realHub);
      flow.appendChild(parts[1]);
    }

    function layoutMasonry() {
      var ordered = mobileOrder();
      var n = ordered.length, half = Math.ceil(n / 2);
      var gap = 10;
      var colW = (vw - 2 * margin - gap) / 2;
      var pos = {}; // idx -> {x,y,w,h} in hub-centered coordinates
      var i, t;

      function stackGroup(indices, startY, dir) {
        // dir -1 = stack upwards from startY, +1 = downwards
        var colX = [-(colW + gap) / 2, (colW + gap) / 2];
        var colY = [startY, startY];
        indices.forEach(function (idx) {
          var aspect = templates[idx].aspect || 16 / 9;
          var w = colW, h = w / aspect;
          var c = dir > 0 ? (colY[0] <= colY[1] ? 0 : 1) : (colY[0] >= colY[1] ? 0 : 1);
          // staggered: pick the column that is less extended
          if (dir > 0) c = colY[0] <= colY[1] ? 0 : 1;
          else c = colY[0] >= colY[1] ? 0 : 1;
          var cy;
          if (dir > 0) { cy = colY[c] + h / 2; colY[c] += h + gap; }
          else { cy = colY[c] - h / 2; colY[c] -= h + gap; }
          pos[idx] = { x: colX[c], y: cy, w: w, h: h };
        });
        return Math.max(Math.abs(colY[0] - startY), Math.abs(colY[1] - startY));
      }

      var topIdx = ordered.slice(0, half), botIdx = ordered.slice(half);
      var hubTop = -hubBase.h / 2 - hubGap;
      var hubBot = hubBase.h / 2 + hubGap;
      stackGroup(topIdx, hubTop, -1);
      stackGroup(botIdx, hubBot, 1);
      return pos;
    }

    /* ---------- Layout application ---------- */

    function layoutAll() {
      lastR = layoutRect();
      if (mobile) {
        organizeMobileTiles();
        var pos = layoutMasonry();
        tiles.forEach(function (t) {
          var p = pos[t.idx];
          t.w = p.w; t.h = p.h;
          t.hx = p.x;
          t.hy = p.y;
          t.ndx = 0; t.ndy = 0;
        });
      } else {
        var boxes = solveDesktop(lastR);
        var map = {};
        boxes.forEach(function (b) { map[b.idx] = b; });
        tiles.forEach(function (t) {
          var b = map[t.idx];
          t.w = b.w; t.h = b.h;
          t.ndx = custom[t.idx].dx / 100 * lastR.w;
          t.ndy = custom[t.idx].dy / 100 * lastR.h;
          t.hx = b.x;
          t.hy = b.y;
        });
        enforceRestingLayout();
      }
      applyTargets();
      applyZAll();
      ensureEditBadges();
    }

    // Final resting-state guarantee after solver output, global/custom scaling,
    // saved nudges and viewport resize have all been combined. Resting clips are
    // containment-first: unlike menu-open targets (which may intentionally leave
    // the viewport), a resting clip must remain inside the visible layout rect.
    function clampRestingCenter(t, x, y) {
      var minX = -lastR.w / 2 + t.w / 2, maxX = lastR.w / 2 - t.w / 2;
      var minY = -lastR.h / 2 + t.h / 2, maxY = lastR.h / 2 - t.h / 2;
      if (minX <= maxX) x = clamp(x, minX, maxX); else x = 0;
      if (minY <= maxY) y = clamp(y, minY, maxY); else y = 0;
      return { x: x, y: y };
    }

    function restingHubOverlap(t, x, y, hw, hh) {
      return Math.abs(x) < hw + t.w / 2 - 0.4 && Math.abs(y) < hh + t.h / 2 - 0.4;
    }

    function resolveRestingPosition(t, x, y, hw, hh) {
      var p = clampRestingCenter(t, x, y);
      if (!restingHubOverlap(t, p.x, p.y, hw, hh)) return p;
      var ex = hw + t.w / 2 + 0.6, ey = hh + t.h / 2 + 0.6;
      var best = null, bestCost = Infinity;
      for (var sx = -1; sx <= 1; sx += 2) {
        var qx = clampRestingCenter(t, sx * ex, y);
        if (!restingHubOverlap(t, qx.x, qx.y, hw, hh)) {
          var cx = (qx.x - x) * (qx.x - x) + (qx.y - y) * (qx.y - y);
          if (cx < bestCost) { bestCost = cx; best = qx; }
        }
      }
      for (var sy = -1; sy <= 1; sy += 2) {
        var qy = clampRestingCenter(t, x, sy * ey);
        if (!restingHubOverlap(t, qy.x, qy.y, hw, hh)) {
          var cy = (qy.x - x) * (qy.x - x) + (qy.y - y) * (qy.y - y);
          if (cy < bestCost) { bestCost = cy; best = qy; }
        }
      }
      return best || p;
    }

    function projectRestingBox(b, hw, hh) {
      var p = resolveRestingPosition(b, b.x, b.y, hw, hh);
      b.x = p.x;
      b.y = p.y;
    }

    function commitRestingBox(b) {
      b.t.ndx = b.x - b.t.hx;
      b.t.ndy = b.y - b.t.hy;
      custom[b.t.idx].dx = clamp(b.t.ndx / lastR.w * 100, -50, 50);
      custom[b.t.idx].dy = clamp(b.t.ndy / lastR.h * 100, -50, 50);
    }

    function repairRestingOverlaps(hw, hh) {
      var boxes = tiles.map(function (t) {
        return { t: t, idx: t.idx, x: t.hx + t.ndx, y: t.hy + t.ndy, w: t.w, h: t.h };
      });
      boxes.forEach(function (b) { projectRestingBox(b, hw, hh); });
      for (var pass = 0; pass < 120; pass++) {
        var worst = 0;
        for (var i = 0; i < boxes.length; i++) {
          for (var j = i + 1; j < boxes.length; j++) {
            var a = boxes[i], b = boxes[j];
            var o = overlapArea(a, b);
            if (!o) continue;
            var minArea = Math.min(a.w * a.h, b.w * b.h);
            var ratio = o.ix * o.iy / minArea;
            worst = Math.max(worst, ratio);
            if (ratio <= MAX_REST_OVERLAP) continue;
            var maxArea = MAX_REST_OVERLAP * minArea;
            var needX = Math.max(0, o.ix - maxArea / Math.max(0.001, o.iy));
            var needY = Math.max(0, o.iy - maxArea / Math.max(0.001, o.ix));
            if (needX <= needY) {
              var dx = b.x - a.x;
              var sx = dx < 0 ? -1 : dx > 0 ? 1 : ((i + j) % 2 ? 1 : -1);
              var mx = needX / 2 + 0.2;
              a.x -= sx * mx;
              b.x += sx * mx;
            } else {
              var dy = b.y - a.y;
              var sy = dy < 0 ? -1 : dy > 0 ? 1 : ((i + j) % 2 ? 1 : -1);
              var my = needY / 2 + 0.2;
              a.y -= sy * my;
              b.y += sy * my;
            }
            projectRestingBox(a, hw, hh);
            projectRestingBox(b, hw, hh);
          }
        }
        if (worst <= MAX_REST_OVERLAP * 1.03) break;
      }
      boxes.forEach(function (b) {
        projectRestingBox(b, hw, hh);
        commitRestingBox(b);
      });
    }

    function visibilityRatios() {
      var grid = 9;
      return tiles.map(function (t) {
        var total = 0, visible = 0;
        for (var gy = 0; gy < grid; gy++) {
          for (var gx = 0; gx < grid; gx++) {
            total++;
            var x = t.hx + t.ndx - t.w / 2 + t.w * (gx + 0.5) / grid;
            var y = t.hy + t.ndy - t.h / 2 + t.h * (gy + 0.5) / grid;
            if (Math.abs(x) > lastR.w / 2 || Math.abs(y) > lastR.h / 2) continue;
            var covered = false;
            var zt = restZValue(t);
            for (var qi = 0; qi < tiles.length; qi++) {
              var q = tiles[qi];
              if (q === t) continue;
              var zq = restZValue(q);
              var above = zq > zt || (zq === zt && q.idx > t.idx);
              if (!above) continue;
              var qx = q.hx + q.ndx, qy = q.hy + q.ndy;
              if (Math.abs(x - qx) < q.w / 2 && Math.abs(y - qy) < q.h / 2) {
                covered = true;
                break;
              }
            }
            if (!covered) visible++;
          }
        }
        return { idx: t.idx, ratio: visible / total };
      });
    }

    function auditRestingVisibility() {
      visibilityRank = [];
      for (var i = 0; i < tiles.length; i++) visibilityRank[i] = 0;
      if (mobile || !tiles.length) return;
      var rank = 0, attempts = {};
      for (var pass = 0; pass < tiles.length * 2; pass++) {
        var ratios = visibilityRatios();
        var low = ratios[0];
        for (var ri = 1; ri < ratios.length; ri++) if (ratios[ri].ratio < low.ratio) low = ratios[ri];
        if (!low || low.ratio >= MIN_VISIBLE_RATIO) break;
        var count = attempts[low.idx] || 0;
        if (count >= 2) break;
        attempts[low.idx] = count + 1;
        visibilityRank[low.idx] = ++rank;
      }
    }

    function enforceRestingLayout() {
      if (!lastR || mobile) return;
      var hw = hubBase.w / 2 + hubGap, hh = hubBase.h / 2 + hubGap;
      repairRestingOverlaps(hw, hh);
      auditRestingVisibility();
    }

    /* ---------- Resting z-index layering + hover boost ---------- */

    function restZValue(t) {
      var rescued = visibilityRank[t.idx] || 0;
      if (rescued) return 40 + rescued;
      return 1 + (custom[t.idx] ? custom[t.idx].z : 0);
    }
    function restZ(t) { return String(restZValue(t)); }
    function boostZ() {
      var m = 1;
      for (var i = 0; i < tiles.length; i++) m = Math.max(m, restZValue(tiles[i]));
      return String(m + 12);
    }
    function applyZAll() {
      for (var i = 0; i < tiles.length; i++) tiles[i].el.style.zIndex = restZ(tiles[i]);
    }

    /* ---------- Center-out radial push on menu open ---------- */

    function radialProjector(openHub) {
      var dw = Math.max(0, (openHub.w - hubBase.w) / 2), dh = Math.max(0, (openHub.h - hubBase.h) / 2);
      var active = !!(dw || dh);
      var pad = clamp(28 * (0.65 + 0.65 * settings.push), 20, 42);
      var hw = openHub.w / 2 + pad, hh = openHub.h / 2 + pad;
      var growth = Math.max(dw, dh);
      var maxD = Math.hypot(vw, vh) / 2 || 1;
      var radialBase = 56 + growth * 0.95 + maxD * 0.035;
      return function (t) {
        var x = t.hx + t.ndx, y = t.hy + t.ndy;
        if (!active) return { x: x, y: y };
        var rx = x, ry = y;
        var dist = Math.hypot(rx, ry);
        if (dist < 1) { rx = 0; ry = -1; dist = 1; }
        var near = 1 - clamp(dist / maxD, 0, 1);
        var nearWeight = near * near;
        var strength = settings.push * nearWeight + settings.influence * (1 - nearWeight);
        var travel = radialBase * strength;
        x += (rx / dist) * travel;
        y += (ry / dist) * travel;
        var ex = hw + t.w / 2, ey = hh + t.h / 2;
        if (Math.abs(x) < ex && Math.abs(y) < ey) {
          var len = Math.hypot(x, y), dx = 0, dy = -1;
          if (len > 0.001) { dx = x / len; dy = y / len; }
          var s = Math.min(dx ? ex / Math.abs(dx) : Infinity, dy ? ey / Math.abs(dy) : Infinity);
          x = dx * s;
          y = dy * s;
        }
        return { x: x, y: y };
      };
    }

    function solveTargets() {
      var project = radialProjector(hubNow);
      for (var i = 0; i < tiles.length; i++) {
        var t = tiles[i];
        var target = project(t);
        t.tx = target.x;
        t.ty = target.y;
      }
    }

    function applyTargets() {
      if (mobile) {
        for (var mi = 0; mi < tiles.length; mi++) {
          var mt = tiles[mi];
          mt.el.style.width = '';
          mt.el.style.height = '';
          mt.el.style.transform = '';
          mt.el.style.aspectRatio = String(templates[mt.idx].aspect || mt.aspect || 16 / 9);
          mt.lastT = '';
        }
        drawDebugVectors();
        return;
      }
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
      drawDebugVectors();
    }

    var debugCanvas = null, debugOn = false;
    function debugOpenHub() {
      var key = menu && menu.isOpen ? menu.isOpen() : null;
      if (key) return measureHub(key);
      var best = null, bestArea = -1;
      Array.prototype.forEach.call(realHub.querySelectorAll(PANEL), function (panel) {
        var k = panelKey(panel);
        if (!k) return;
        var size = measureHub(k);
        var area = size.w * size.h;
        if (area > bestArea) { bestArea = area; best = size; }
      });
      return best || hubBase;
    }
    function drawDebugVectors() {
      if (!debugCanvas) return;
      var ctx = debugCanvas.getContext('2d');
      if (!debugOn || mobile) {
        debugCanvas.style.display = 'none';
        ctx.clearRect(0, 0, debugCanvas.width, debugCanvas.height);
        return;
      }
      debugCanvas.style.display = 'block';
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      var pw = Math.max(1, Math.round(vw * dpr)), ph = Math.max(1, Math.round(vh * dpr));
      if (debugCanvas.width !== pw) debugCanvas.width = pw;
      if (debugCanvas.height !== ph) debugCanvas.height = ph;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, vw, vh);
      var project = radialProjector(debugOpenHub());
      var cx = vw / 2, cy = vh / 2;
      ctx.font = '10px Arial, sans-serif';
      ctx.lineWidth = 1.25;
      for (var i = 0; i < tiles.length; i++) {
        var t = tiles[i];
        var sx = cx + t.hx + t.ndx, sy = cy + t.hy + t.ndy;
        var target = project(t);
        var tx = cx + target.x, ty = cy + target.y;
        var dx = tx - sx, dy = ty - sy;
        var len = Math.hypot(dx, dy);
        if (len < 3) continue;
        var ang = Math.atan2(dy, dx);
        ctx.strokeStyle = 'rgba(116, 220, 255, 0.78)';
        ctx.fillStyle = 'rgba(116, 220, 255, 0.9)';
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - 8 * Math.cos(ang - 0.45), ty - 8 * Math.sin(ang - 0.45));
        ctx.lineTo(tx - 8 * Math.cos(ang + 0.45), ty - 8 * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
        ctx.fillText(Math.round(len) + 'px', tx + 5, ty - 5);
      }
    }

    /* ---------- Mobile: finite vertical scrolling ---------- */

    function setMode() {
      root.classList.toggle('is-scroll', mobile);
      if (!mobile) {
        endMenuMotion();
        viewport.scrollTop = 0;
      }
    }

    function hubScrollTop() {
      var vr = viewport.getBoundingClientRect();
      var hr = realHub.getBoundingClientRect();
      var nowCenter = hr.top - vr.top + viewport.scrollTop + hr.height / 2;
      // measureHub() knows the final accordion height before the CSS transition,
      // so smooth scrolling can aim at the expanded center rather than its start.
      nowCenter += ((hubNow.h || hr.height) - hr.height) / 2;
      var max = Math.max(0, viewport.scrollHeight - vh);
      return clamp(nowCenter - vh / 2, 0, max);
    }

    function centerOnHub(smooth) {
      if (!mobile) return;
      var top = hubScrollTop();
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

    // During mobile menu motion, replace visible animated WebPs with one-frame
    // canvas snapshots. Animated image decode/paint work is otherwise repeated
    // for every geometry frame; a short static frame is imperceptible during a
    // 500ms accordion transition and is swapped back to the live image afterwards.
    function snapshotTile(t) {
      if (!t.loaded || !t.img.naturalWidth || !t.img.naturalHeight) return false;
      var r = t.el.getBoundingClientRect();
      if (r.bottom < -240 || r.top > vh + 240) return false;
      var W = Math.max(2, Math.round(r.width || t.w));
      var H = Math.max(2, Math.round(r.height || t.h));
      var c = t.canvas, ctx = c.getContext('2d');
      var src = coverRect(t.img.naturalWidth, t.img.naturalHeight, W, H);
      c.width = W;
      c.height = H;
      try {
        ctx.imageSmoothingEnabled = true;
        ctx.clearRect(0, 0, W, H);
        ctx.drawImage(t.img, src[0], src[1], src[2], src[3], 0, 0, W, H);
        return true;
      } catch (e) {
        return false;
      }
    }

    function freezeTiles(on) {
      if (!hasCanvas) return;
      if (on) {
        tiles.forEach(function (t) { t.el.classList.toggle('svp-has-freeze', snapshotTile(t)); });
        root.classList.add('svp-freeze-tiles');
      } else {
        root.classList.remove('svp-freeze-tiles');
        tiles.forEach(function (t) { t.el.classList.remove('svp-has-freeze'); });
      }
    }

    function rootCssMs(name, fallback) {
      var value = String(getComputedStyle(root).getPropertyValue(name) || '').trim();
      var n = parseFloat(value);
      if (!isFinite(n)) return fallback;
      return value.indexOf('ms') !== -1 ? n : n * 1000;
    }

    var menuMotionTimer = 0;
    function endMenuMotion() {
      clearTimeout(menuMotionTimer);
      root.classList.remove('svp-menu-motion');
      freezeTiles(false);
    }
    function beginMenuMotion() {
      if (!mobile || reducedMotion) return;
      freezeTiles(true);
      root.classList.add('svp-menu-motion');
      clearTimeout(menuMotionTimer);
      menuMotionTimer = setTimeout(endMenuMotion, rootCssMs('--svp-hub-ms', 500) + 140);
    }

    var relayoutTimer = 0;
    function onLoaded(t) {
      if (t.loaded) return;
      t.loaded = true;
      var a = t.img.naturalWidth / t.img.naturalHeight;
      if (!t.fixedAspect && a > 0 && Math.abs(a - t.aspect) > 0.01) {
        t.aspect = a;
        templates[t.idx].aspect = a;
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
        .forEach(function (t, i) { setTimeout(function () { loadTile(t); }, 100 + i * 40); });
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

    function tileOf(el) {
      for (var i = 0; i < tiles.length; i++) if (tiles[i].el === el) return tiles[i];
      return null;
    }

    if (hasCanvas) {
      tilesHoverBinding();
      backdrop.addEventListener('click', closeZoom);
      world.addEventListener('click', function (e) {
        if (editMode) return;
        var tileEl = e.target.closest && e.target.closest('[data-svp-tile]');
        if (!tileEl) return;
        var t = tileOf(tileEl);
        if (t) openZoom(t);
      });
      world.addEventListener('keydown', function (e) {
        if (editMode) return;
        if (e.key !== 'Enter' && e.key !== ' ') return;
        var tileEl = e.target.closest && e.target.closest('[data-svp-tile]');
        if (!tileEl) return;
        var t = tileOf(tileEl);
        if (t) { e.preventDefault(); openZoom(t); }
      });
      viewport.addEventListener('dragstart', function (e) { e.preventDefault(); });
    }

    function tilesHoverBinding() {
      world.addEventListener('mouseover', function (e) {
        var tileEl = e.target.closest && e.target.closest('[data-svp-tile]');
        if (!tileEl) return;
        var t = tileOf(tileEl);
        if (!t) return;
        tileEl.style.zIndex = boostZ();
        hovered = t;
      });
      world.addEventListener('mouseout', function (e) {
        var tileEl = e.target.closest && e.target.closest('[data-svp-tile]');
        if (!tileEl) return;
        var t = tileOf(tileEl);
        if (!t) return;
        if (dragging !== t) tileEl.style.zIndex = restZ(t);
        if (hovered === t) hovered = null;
      });
    }

    /* ---------- Terms modal delegation ---------- */

    document.addEventListener('click', function (e) {
      var trg = e.target.closest && e.target.closest('[data-svp-corner="terms"]');
      if (!trg || trg.id === 'open-terms') return;
      var real = document.getElementById('open-terms');
      if (real) { e.preventDefault(); real.click(); }
    });

    /* ---------- ?layout=1 editor: solver-integrated drag/resize/layer/nudge ---------- */

    function writeTile(t) {
      t.el.style.width = t.w.toFixed(1) + 'px';
      t.el.style.height = t.h.toFixed(1) + 'px';
      t.el.style.transform = 'translate3d(' + (t.tx - t.w / 2).toFixed(1) + 'px,' + (t.ty - t.h / 2).toFixed(1) + 'px,0)';
      t.lastT = '';
    }
    function ensureEditBadges() {
      if (!editMode) return;
      tiles.forEach(function (t) {
        if (t.badge && t.badge.parentNode !== t.el) t.badge = null;
        if (!t.badge) {
          t.badge = document.createElement('div');
          t.badge.className = 'svp-editbadge';
          t.el.appendChild(t.badge);
        }
        updateBadge(t);
      });
    }
    function updateBadge(t) {
      if (t.badge) {
        var c = custom[t.idx];
        t.badge.textContent = (mobile ? 'mSlot ' + c.mSlot : 'slot ' + c.slot) + ' · ' + Math.round(c.scale * 100) + '% · z:' + c.z;
      }
    }
    function updateAllBadges() { tiles.forEach(updateBadge); }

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

    function setupEditor() {
      if (!editMode || !hasCanvas) return;
      root.classList.add('svp-editing');
      var bar = document.createElement('div');
      bar.className = 'svp-editbar';
      var hint = document.createElement('span');
      hint.className = 'svp-editbar__hint';
      hint.textContent = mobile
        ? 'Tap clip A then clip B = swap mobile order · drag onto clip also swaps'
        : 'Drag onto clip = swap · wheel = resize · alt+drag = nudge · shift+wheel or [ ] = layer';
      bar.appendChild(hint);

      function button(label, ghost) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'svp-editbar__btn' + (ghost ? ' svp-editbar__btn--ghost' : '');
        b.textContent = label;
        return b;
      }

      var undoBtn = button('Undo', true);
      var redoBtn = button('Redo', true);
      var resetBtn = button('Reset layout', true);
      var pasteBtn = button('Paste layout', true);
      var copyBtn = button('Copy layout');
      var debugBtn = button('Debug', true);
      bar.appendChild(undoBtn);
      bar.appendChild(redoBtn);
      bar.appendChild(resetBtn);
      bar.appendChild(pasteBtn);
      bar.appendChild(copyBtn);
      bar.appendChild(debugBtn);

      function capture() {
        return {
          settings: { scale: settings.scale, push: settings.push, dur: settings.dur, influence: settings.influence },
          custom: custom.map(function (c) { return { slot: c.slot, scale: c.scale, z: c.z, dx: c.dx, dy: c.dy, mSlot: c.mSlot }; })
        };
      }
      function restore(state) {
        settings = { scale: state.settings.scale, push: state.settings.push, dur: state.settings.dur, influence: isFinite(state.settings.influence) ? state.settings.influence : 0.35 };
        custom = state.custom.map(function (c) { return { slot: c.slot, scale: c.scale, z: c.z, dx: c.dx, dy: c.dy, mSlot: c.mSlot }; });
        normalizeOrderField('slot');
        normalizeOrderField('mSlot');
        applySettings();
        syncControls();
        layoutAll();
        updateAllBadges();
      }

      var undoStack = [], redoStack = [];
      function historyButtons() {
        undoBtn.disabled = !undoStack.length;
        redoBtn.disabled = !redoStack.length;
      }
      function pushHistory(state) {
        undoStack.push(state);
        if (undoStack.length > 80) undoStack.shift();
        redoStack = [];
        historyButtons();
      }
      function record() { pushHistory(capture()); }
      function undo() {
        if (!undoStack.length) return;
        redoStack.push(capture());
        restore(undoStack.pop());
        historyButtons();
      }
      function redo() {
        if (!redoStack.length) return;
        undoStack.push(capture());
        restore(redoStack.pop());
        historyButtons();
      }
      undoBtn.addEventListener('click', undo);
      redoBtn.addEventListener('click', redo);

      var controls = {};
      function addSlider(key, label, min, max, step, format, apply) {
        var wrap = document.createElement('label');
        wrap.className = 'svp-editbar__control';
        var name = document.createElement('span');
        name.className = 'svp-editbar__label';
        name.textContent = label;
        var input = document.createElement('input');
        input.type = 'range';
        input.min = min;
        input.max = max;
        input.step = step;
        var value = document.createElement('span');
        value.className = 'svp-editbar__value';
        wrap.appendChild(name);
        wrap.appendChild(input);
        wrap.appendChild(value);
        bar.appendChild(wrap);
        controls[key] = { input: input, value: value, format: format };
        var session = null;
        function begin() { if (!session) session = capture(); }
        function end() {
          if (!session) return;
          pushHistory(session);
          session = null;
        }
        input.addEventListener('pointerdown', begin);
        input.addEventListener('keydown', function (e) {
          if (/^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown)$/.test(e.key)) begin();
        });
        input.addEventListener('input', function () {
          begin();
          apply(parseFloat(input.value));
          applySettings();
          layoutAll();
          value.textContent = format(parseFloat(input.value));
        });
        input.addEventListener('change', end);
        input.addEventListener('pointerup', end);
      }

      addSlider('scale', 'Scale', 0.7, 2.5, 0.01, function (v) { return v.toFixed(2) + 'x'; }, function (v) {
        settings.scale = clamp(v, 0.7, 2.5);
      });
      addSlider('push', 'Push', 0.2, 1.5, 0.01, function (v) { return v.toFixed(2) + 'x'; }, function (v) {
        settings.push = clamp(v, 0.2, 1.5);
      });
      addSlider('influence', 'Push Influence', 0, 1.5, 0.01, function (v) { return v.toFixed(2) + 'x'; }, function (v) {
        settings.influence = clamp(v, 0, 1.5);
      });
      addSlider('dur', 'Anim', 200, 900, 10, function (v) { return Math.round(v) + 'ms'; }, function (v) {
        settings.dur = Math.round(clamp(v, 200, 900));
      });

      function syncControls() {
        if (!controls.scale) return;
        controls.scale.input.value = settings.scale;
        controls.scale.value.textContent = controls.scale.format(settings.scale);
        controls.push.input.value = settings.push;
        controls.push.value.textContent = controls.push.format(settings.push);
        controls.influence.input.value = settings.influence;
        controls.influence.value.textContent = controls.influence.format(settings.influence);
        controls.dur.input.value = settings.dur;
        controls.dur.value.textContent = controls.dur.format(settings.dur);
      }
      syncControls();
      historyButtons();
      debugCanvas = document.createElement('canvas');
      debugCanvas.className = 'svp-debug-vectors';
      debugCanvas.style.display = 'none';
      root.appendChild(debugCanvas);
      root.appendChild(bar);
      debugBtn.setAttribute('aria-pressed', 'false');
      debugBtn.addEventListener('click', function () {
        debugOn = !debugOn;
        debugBtn.classList.toggle('is-on', debugOn);
        debugBtn.setAttribute('aria-pressed', debugOn ? 'true' : 'false');
        drawDebugVectors();
      });

      // Hover-only chrome: the transparent bar cannot intercept tile clicks, but
      // pointer proximity around its current rectangle safely reveals it again.
      var hideBarTimer = 0;
      function revealBar() {
        clearTimeout(hideBarTimer);
        bar.classList.add('is-revealed');
      }
      function queueHideBar(ms) {
        clearTimeout(hideBarTimer);
        hideBarTimer = setTimeout(function () {
          if (!bar.matches(':hover') && !bar.matches(':focus-within') && !bar.classList.contains('is-dragging-bar')) {
            bar.classList.remove('is-revealed');
          }
        }, ms || 750);
      }
      function nearBar(e, pad) {
        var r = bar.getBoundingClientRect();
        return e.clientX >= r.left - pad && e.clientX <= r.right + pad && e.clientY >= r.top - pad && e.clientY <= r.bottom + pad;
      }
      document.addEventListener('pointermove', function (e) {
        if (nearBar(e, 42)) revealBar(); else queueHideBar(650);
      }, { passive: true });
      // Touch devices have no hover: the first nearby tap reveals the bar,
      // after which its buttons and sliders receive normal pointer events.
      document.addEventListener('pointerdown', function (e) {
        if (nearBar(e, 24)) revealBar();
      }, true);
      bar.addEventListener('pointerenter', revealBar);
      bar.addEventListener('pointerleave', function () { queueHideBar(650); });
      bar.addEventListener('focusin', revealBar);
      bar.addEventListener('focusout', function () { queueHideBar(900); });
      revealBar();
      queueHideBar(2600);

      // Drag the toolbar by its hint/header strip or unused bar background.
      var barDrag = null;
      function placeBar(x, y) {
        var r = bar.getBoundingClientRect();
        var nx = clamp(x, 6, Math.max(6, vw - r.width - 6));
        var ny = clamp(y, 6, Math.max(6, vh - r.height - 6));
        bar.style.left = nx + 'px';
        bar.style.top = ny + 'px';
        bar.style.bottom = 'auto';
        bar.style.transform = 'none';
        try { localStorage.setItem('svp-editbar-pos', JSON.stringify({ x: nx, y: ny })); } catch (err) {}
      }
      try {
        var savedPos = JSON.parse(localStorage.getItem('svp-editbar-pos') || 'null');
        if (savedPos && isFinite(savedPos.x) && isFinite(savedPos.y)) {
          requestAnimationFrame(function () { placeBar(savedPos.x, savedPos.y); });
        }
      } catch (err) {}
      bar.addEventListener('pointerdown', function (e) {
        if (e.target.closest('button,input,.svp-editbar__control')) return;
        if (e.target !== bar && !e.target.closest('.svp-editbar__hint')) return;
        e.preventDefault();
        revealBar();
        var r = bar.getBoundingClientRect();
        barDrag = { x: e.clientX - r.left, y: e.clientY - r.top };
        bar.classList.add('is-dragging-bar');
      });
      window.addEventListener('pointermove', function (e) {
        if (!barDrag) return;
        e.preventDefault();
        placeBar(e.clientX - barDrag.x, e.clientY - barDrag.y);
      });
      window.addEventListener('pointerup', function () {
        if (!barDrag) return;
        barDrag = null;
        bar.classList.remove('is-dragging-bar');
        queueHideBar(1200);
      });

      ensureEditBadges();

      copyBtn.addEventListener('click', function () {
        var out = serializeLayout();
        copyText(out, function (ok) {
          copyBtn.textContent = ok ? 'Copied!' : 'Copy failed — select manually';
          if (!ok) window.prompt('data-svp-positions:', out);
          setTimeout(function () { copyBtn.textContent = 'Copy layout'; }, 1600);
        });
      });

      function applyPasted(text) {
        text = String(text || '').trim();
        // A pasted layout must at least start like a settings header or a numeric entry.
        if (!text || !/^(?:[a-z]+\s*=\s*[-\d.]+\s*(?:,|\|)|[-\d.]+\s*,)/i.test(text)) {
          pasteBtn.textContent = 'Invalid layout';
          setTimeout(function () { pasteBtn.textContent = 'Paste layout'; }, 1600);
          return;
        }
        record();
        parsePositions(text, templates.length);
        applySettings();
        syncControls();
        layoutAll();
        updateAllBadges();
        pasteBtn.textContent = 'Pasted!';
        setTimeout(function () { pasteBtn.textContent = 'Paste layout'; }, 1600);
      }
      pasteBtn.addEventListener('click', function () {
        function fallback() {
          var manual = window.prompt('Paste data-svp-positions layout:');
          if (manual !== null) applyPasted(manual);
        }
        if (navigator.clipboard && navigator.clipboard.readText) {
          navigator.clipboard.readText().then(applyPasted, fallback);
        } else fallback();
      });

      resetBtn.addEventListener('click', function () {
        record();
        defaultCustom(templates.length);
        layoutAll();
        updateAllBadges();
      });

      function rescale(t, factor) {
        record();
        var c = custom[t.idx];
        c.scale = clamp(c.scale * factor, 0.55, 1.65);
        layoutAll();
        updateAllBadges();
      }
      function rezone(t, dz) {
        record();
        var c = custom[t.idx];
        c.z = clamp(c.z + dz, -30, 30);
        if (!mobile) auditRestingVisibility();
        applyZAll();
        tiles.forEach(function (x) { if (x.idx === t.idx) updateBadge(x); });
      }

      viewport.addEventListener('wheel', function (e) {
        if (mobile) return;
        var el = e.target.closest && e.target.closest('[data-svp-tile]');
        if (!el) return;
        var t = tileOf(el);
        if (!t) return;
        e.preventDefault();
        var dir = e.deltaY < 0 ? 1 : -1;
        if (e.shiftKey) rezone(t, dir); else rescale(t, dir > 0 ? 1.06 : 1 / 1.06);
      }, { passive: false });
      document.addEventListener('keydown', function (e) {
        if (!editMode) return;
        var key = (e.key || '').toLowerCase();
        if ((e.ctrlKey || e.metaKey) && key === 'z') {
          e.preventDefault();
          if (e.shiftKey) redo(); else undo();
          return;
        }
        if ((e.ctrlKey || e.metaKey) && key === 'y') {
          e.preventDefault();
          redo();
          return;
        }
        if (!hovered) return;
        if (e.key === '[') { e.preventDefault(); rezone(hovered, -1); }
        else if (e.key === ']') { e.preventDefault(); rezone(hovered, 1); }
      });

      // Drag: desktop plain/alt = nudge and dropping onto another clip swaps
      // solver slots. Mobile positions are flow-owned; drag-drop and tap-A-then-
      // tap-B both swap independent mSlot ordering.
      var wc = null, dragStart = null, selectedMobile = null;
      function clearMobileSelection() {
        if (selectedMobile) selectedMobile.el.classList.remove('is-edit-selected');
        selectedMobile = null;
      }
      viewport.addEventListener('pointerdown', function (e) {
        var el = e.target.closest && e.target.closest('[data-svp-tile]');
        if (!el) return;
        var t = tileOf(el);
        if (!t) return;
        e.preventDefault();
        var wr = world.getBoundingClientRect();
        wc = { x: wr.left + wr.width / 2, y: wr.top + wr.height / 2 };
        dragging = t;
        dragStart = { x: e.clientX, y: e.clientY, ndx: custom[t.idx].dx, ndy: custom[t.idx].dy, moved: false, recorded: false };
        t.el.classList.add('is-dragging');
      });
      window.addEventListener('pointermove', function (e) {
        if (!dragging || !wc || !dragStart) return;
        var t = dragging, c = custom[t.idx];
        var dx = e.clientX - dragStart.x, dy = e.clientY - dragStart.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) dragStart.moved = true;
        if (mobile) {
          var dragInner = t.el.querySelector('.svp-tile__inner');
          if (dragInner) dragInner.style.transform = dragStart.moved ? 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(1.03)' : '';
          return;
        }
        if (dragStart.moved && !dragStart.recorded) {
          record();
          dragStart.recorded = true;
        }
        var fine = e.altKey ? 0.25 : 1;
        if (lastR) {
          c.dx = clamp(dragStart.ndx + dx * fine / lastR.w * 100, -50, 50);
          c.dy = clamp(dragStart.ndy + dy * fine / lastR.h * 100, -50, 50);
          t.ndx = c.dx / 100 * lastR.w;
          t.ndy = c.dy / 100 * lastR.h;
          t.tx = t.hx + t.ndx;
          t.ty = t.hy + t.ndy;
          writeTile(t);
        }
      });
      window.addEventListener('pointerup', function (e) {
        if (!dragging) return;
        var t = dragging;
        dragging = null;
        t.el.classList.remove('is-dragging');
        t.el.style.zIndex = restZ(t);
        var releaseInner = t.el.querySelector('.svp-tile__inner');
        if (releaseInner) releaseInner.style.transform = '';
        if (!dragStart) return;

        var under = null, other = null;
        if (document.elementFromPoint) {
          t.el.style.pointerEvents = 'none';
          under = document.elementFromPoint(e.clientX, e.clientY);
          t.el.style.pointerEvents = '';
          var underTile = under && under.closest ? under.closest('[data-svp-tile]') : null;
          other = underTile && underTile !== t.el ? tileOf(underTile) : null;
        }

        if (mobile) {
          if (other && other.idx !== t.idx && dragStart.moved) {
            record();
            var ms = custom[t.idx].mSlot;
            custom[t.idx].mSlot = custom[other.idx].mSlot;
            custom[other.idx].mSlot = ms;
            clearMobileSelection();
            layoutAll();
          } else if (!dragStart.moved) {
            if (selectedMobile && selectedMobile.idx !== t.idx) {
              record();
              var ms2 = custom[selectedMobile.idx].mSlot;
              custom[selectedMobile.idx].mSlot = custom[t.idx].mSlot;
              custom[t.idx].mSlot = ms2;
              clearMobileSelection();
              layoutAll();
            } else if (selectedMobile === t) {
              clearMobileSelection();
            } else {
              clearMobileSelection();
              selectedMobile = t;
              t.el.classList.add('is-edit-selected');
            }
          }
        } else if (dragStart.moved && other && other.idx !== t.idx) {
          record();
          var cs = custom[t.idx].slot;
          custom[t.idx].slot = custom[other.idx].slot;
          custom[other.idx].slot = cs;
          // a swap replaces the nudge — the solver owns positions again
          custom[t.idx].dx = 0; custom[t.idx].dy = 0;
          layoutAll();
        } else {
          layoutAll(); // settle: keep nudge, re-sync push offsets
        }
        updateAllBadges();
        dragStart = null;
      });
    }

    /* ---------- Menu wiring ---------- */

    var menu = wireMenu(hasCanvas ? root : realHub, realHub, {
      esc: false,
      onBeforeToggle: function () { if (hasCanvas) beginMenuMotion(); },
      onToggle: function (key) {
        if (hasCanvas) {
          hubNow = key ? measureHub(key) : hubBase;
          root.classList.toggle('is-open', !!key);
          applyTargets();
          if (key) centerOnHub(true);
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
      var wasMobile = mobile;
      mobile = vw <= MOBILE_MAX;
      margin = mobile ? 8 : 14;
      hubGap = mobile ? 18 : (vw < 1250 ? Math.round(22 + 6 * clamp((vw - 768) / (1250 - 768), 0, 1)) : 28);
      targetGap = mobile ? 10 : (vw < 1250 ? 10 + 4 * clamp((vw - 768) / (1250 - 768), 0, 1) : 14);
      if (mobile !== wasMobile || !built) {
        if (menu && menu.cancelAnimations) menu.cancelAnimations();
        setMode();
        rebuild();
      }
      hubBase = measureHub(null);
      hubNow = menu.isOpen() ? measureHub(menu.isOpen()) : hubBase;
      if (menu.refreshScroll) menu.refreshScroll();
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
          var wasMobile = mobile;
          measure();
          layoutAll();
          if (mobile && !wasMobile) centerOnHub(false);
          if (editMode) updateAllBadges();
        }, 150);
      });
    }

    var initialCenterScrollTop = null;
    function boot() {
      measure();
      lastW = vw; lastH = vh;
      applySettings();
      layoutAll();
      centerOnHub(false);
      if (mobile) initialCenterScrollTop = viewport.scrollTop;
      setupEditor();
      root.classList.add('is-ready');
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { root.classList.remove('svp-no-anim'); });
      });
      scheduleLoads();
    }
    if (!hasCanvas) return;
    boot();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        var priorScrollTop = viewport.scrollTop;
        measure();
        layoutAll();
        if (mobile && (initialCenterScrollTop === null || Math.abs(priorScrollTop - initialCenterScrollTop) < 4)) centerOnHub(false);
      });
    }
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
