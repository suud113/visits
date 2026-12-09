/* DigitReader — قارئ أرقام من الصور (OCR) مأخوذ من تطبيق «زياراتي»
 * شبكة CRNN صغيرة بتقرأ الأرقام 0-9 والفاصلة "," والشرطة "/" — بالأرقام العربية (٠١٢٣) أو الإنجليزية (0123)
 * بيشتغل كامل على الجهاز (متصفح أو Node) بدون إنترنت وبدون أي مكتبة. */
(function (root) {
  "use strict";

  // ---------- image helpers (gray Uint8/Float arrays, row-major) ----------
  function boxBlurReflect(src, W, H, k) {           // cv2.blur with BORDER_REFLECT_101
    const r = k >> 1, out = new Float32Array(W * H), tmp = new Float32Array(W * H);
    const refl = (i, n) => (i < 0 ? -i : i >= n ? 2 * n - 2 - i : i);
    for (let y = 0; y < H; y++) {
      const row = y * W; let s = 0;
      for (let i = -r; i <= r; i++) s += src[row + refl(i, W)];
      for (let x = 0; x < W; x++) {
        tmp[row + x] = s;
        s += src[row + refl(x + r + 1, W)] - src[row + refl(x - r, W)];
      }
    }
    const inv = 1 / (k * k);
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += tmp[refl(i, H) * W + x];
      for (let y = 0; y < H; y++) {
        out[y * W + x] = s * inv;
        s += tmp[refl(y + r + 1, H) * W + x] - tmp[refl(y - r, H) * W + x];
      }
    }
    return out;
  }
  // separable min/max filter over offsets [a0..a1] (out-of-image samples ignored, like OpenCV's default border)
  function morph1D(src, W, H, a0, a1, horiz, isMax) {
    const out = new (src.constructor)(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let v = isMax ? -Infinity : Infinity;
      for (let o = a0; o <= a1; o++) {
        const xx = horiz ? x + o : x, yy = horiz ? y : y + o;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const s = src[yy * W + xx]; if (isMax ? s > v : s < v) v = s;
      }
      out[y * W + x] = v;
    }
    return out;
  }
  const kOff = k => [-(k >> 1), (k - 1) - (k >> 1)];   // OpenCV default anchor
  function dilateRect(src, W, H, kw, kh) { let [a, b] = kOff(kw); let t = morph1D(src, W, H, a, b, true, true); [a, b] = kOff(kh); return morph1D(t, W, H, a, b, false, true); }
  function erodeRect(src, W, H, kw, kh) { let [a, b] = kOff(kw); let t = morph1D(src, W, H, a, b, true, false); [a, b] = kOff(kh); return morph1D(t, W, H, a, b, false, false); }
  // fast binary opening with an odd-length 1-D line (run-length based). Matches OpenCV exactly,
  // including its border rule (outside counts as ink while eroding): a run touching one image edge
  // survives from half the length, a run spanning the whole row/column always survives.
  function openLine(m, W, H, len, horiz) {
    const out = new Uint8Array(W * H), half = (len + 1) >> 1;
    const keep = (s, e, n) => (s === 0 && e === n) || e - s >= ((s === 0 || e === n) ? half : len);
    if (horiz) {
      for (let y = 0; y < H; y++) { let x = 0; const row = y * W;
        while (x < W) { if (!m[row + x]) { x++; continue; } let e = x; while (e < W && m[row + e]) e++;
          if (keep(x, e, W)) for (let i = x; i < e; i++) out[row + i] = 1; x = e; } }
    } else {
      for (let x = 0; x < W; x++) { let y = 0;
        while (y < H) { if (!m[y * W + x]) { y++; continue; } let e = y; while (e < H && m[e * W + x]) e++;
          if (keep(y, e, H)) for (let i = y; i < e; i++) out[i * W + x] = 1; y = e; } }
    }
    return out;
  }

  function binarize(g, W, H, opt) {
    opt = Object.assign({ block: 41, offset: 60, darkMax: 80 }, opt || {});
    const bgBlur = boxBlurReflect(g, W, H, opt.block);
    const dil = dilateRect(g, W, H, 9, 9);
    let m = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
      const bg = Math.max(bgBlur[i], dil[i] * 0.9);
      m[i] = (bg - g[i] > opt.offset && g[i] < opt.darkMax) ? 1 : 0;
    }
    const hl = openLine(m, W, H, 31, true), vl = openLine(m, W, H, 31, false);
    for (let i = 0; i < W * H; i++) if (hl[i] || vl[i]) m[i] = 0;
    // opening with a 2x2 square (same anchor as OpenCV)
    m = dilateRect(erodeRect(m, W, H, 2, 2), W, H, 2, 2);
    return m;
  }

  function components(m, W, H, minArea) {
    minArea = minArea || 6;
    const lab = new Int32Array(W * H), comps = [], stack = new Int32Array(W * H);
    let n = 0;
    for (let p = 0; p < W * H; p++) {
      if (!m[p] || lab[p]) continue;
      n++; let sp = 0; stack[sp++] = p; lab[p] = n;
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, a = 0, sx = 0, sy = 0;
      while (sp) {
        const q = stack[--sp], qx = q % W, qy = (q / W) | 0;
        a++; sx += qx; sy += qy;
        if (qx < x0) x0 = qx; if (qx > x1) x1 = qx; if (qy < y0) y0 = qy; if (qy > y1) y1 = qy;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = qx + dx, ny = qy + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const r = ny * W + nx; if (m[r] && !lab[r]) { lab[r] = n; stack[sp++] = r; }
        }
      }
      if (a >= minArea) comps.push({ i: n, x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, a, cx: sx / a, cy: sy / a });
    }
    return { comps, lab };
  }

  function estimateH(comps) {
    const ok = comps.filter(c => c.a > 25 && c.h / Math.max(c.w, 1) < 5 && c.h < 120).sort((a, b) => a.h - b.h);
    if (!ok.length) return comps.length ? median(comps.map(c => c.h)) : 10;
    const tot = ok.reduce((s, c) => s + c.a, 0); let acc = 0;
    for (let i = 0; i < ok.length; i++) { acc += ok[i].a; if (acc >= tot / 2) return ok[i].h; }
    return ok[ok.length - 1].h;
  }
  // remove leftover grid-line pieces: tall-thin / long-flat components and specks forming a vertical dotted line
  function dropLines(m, W, H, th) {
    const { comps, lab } = components(m, W, H, 1);
    if (!comps.length) return m;
    const n = comps.length ? comps[comps.length - 1].i + 1 : 1, line = new Uint8Array(n), small = new Uint8Array(n);
    for (const c of comps) {
      if ((c.h > 2 * th && c.w < 0.5 * th) || (c.w > 0.8 * th && c.h < 0.25 * th) || (c.w > 4 * th && c.h < 0.3 * th)) line[c.i] = 1;
      if (c.a < 0.025 * th * th && c.w <= 0.2 * th + 2) small[c.i] = 1;
    }
    const sm = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++) if (lab[p] && small[lab[p]]) sm[p] = 1;
    const kc = Math.max(2, Math.round(0.4 * th)), ko = 2 * Math.round(th) + 1;
    const col = openLine(dilateRect(sm, W, H, 5, kc), W, H, ko, false);
    const bad = line.slice();
    for (let p = 0; p < W * H; p++) if (col[p] && sm[p]) bad[lab[p]] = 1;
    const out = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++) out[p] = m[p] && !bad[lab[p]] ? 1 : 0;
    return out;
  }
  function wordBoxes(m, W, H, th, hmax) {
    hmax = hmax || 1.8;
    const kw = Math.max(3, Math.round(0.8 * th)), kh = Math.max(1, Math.round(0.2 * th));
    m = dropLines(m, W, H, th);
    const d = dilateRect(m, W, H, kw, kh);
    const { comps } = components(d, W, H, 1);
    const out = [];
    for (const c of comps) {
      if (c.h < 0.55 * th || c.h > hmax * th || c.w < 2 * th) continue;
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, n = 0;
      for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) if (m[y * W + x]) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (n >= 10) out.push([x0, y0, x1 - x0 + 1, y1 - y0 + 1]);
    }
    return out;
  }
  const median = arr => { const s = arr.slice().sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };

  // ---------- CNN + CTC line reader ----------
  // two readers: "ar" = Arabic-Indic digits (old screen), "en" = Latin digits (new screen)
  let NET = null; const NETS = {}; let PREF = "ar";
  function setNet(d, name) {
    const dec = b64 => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Float32Array(u.buffer); };
    const n = { ch: d.ch, ht: d.ht, L: {} };
    for (const k in d.layers) { const s = d.layers[k].shape; n.L[k] = { w: dec(d.layers[k].w), b: dec(d.layers[k].b), s: s.length === 3 ? [s[0], s[1], 1, s[2]] : s }; }
    NETS[name || "ar"] = n; if (!NET || (name || "ar") === PREF) NET = n;
  }
  // conv2d, stride 1, zero padding (ph, pw); x: [C][H][W] flat
  function conv2d(x, C, H, W, L, ph, pw) {
    const [O, , KH, KW] = L.s, Ho = H + 2 * ph - KH + 1, Wo = W + 2 * pw - KW + 1, y = new Float32Array(O * Ho * Wo);
    if (KW === 3 && pw === 1 && KH === 3 && ph === 1 && W >= 2) {   // fast path: whole 3x3 window per output in one pass
      const W2 = W + 2, P = new Float32Array(C * (H + 2) * W2);   // zero-padded copy of the input
      for (let c = 0; c < C; c++) for (let yy = 0; yy < H; yy++) P.set(x.subarray((c * H + yy) * W, (c * H + yy + 1) * W), (c * (H + 2) + yy + 1) * W2 + 1);
      for (let o = 0; o < O; o++) {
        const yo = o * Ho * Wo; y.fill(L.b[o], yo, yo + Ho * Wo);
        for (let c = 0; c < C; c++) {
          const wb = (o * C + c) * 9, w = L.w;
          const a0 = w[wb], a1 = w[wb + 1], a2 = w[wb + 2], b0 = w[wb + 3], b1 = w[wb + 4], b2 = w[wb + 5], c0 = w[wb + 6], c1 = w[wb + 7], c2 = w[wb + 8];
          const base = c * (H + 2) * W2;
          for (let i = 0; i < Ho; i++) {
            const r0 = base + i * W2, r1 = r0 + W2, r2 = r1 + W2, yr = yo + i * Wo;
            for (let j = 0; j < Wo; j++)
              y[yr + j] += a0 * P[r0 + j] + a1 * P[r0 + j + 1] + a2 * P[r0 + j + 2]
                         + b0 * P[r1 + j] + b1 * P[r1 + j + 1] + b2 * P[r1 + j + 2]
                         + c0 * P[r2 + j] + c1 * P[r2 + j + 1] + c2 * P[r2 + j + 2];
          }
        }
      }
      return { y, C: O, H: Ho, W: Wo };
    }
    if (KW === 3 && pw === 1 && W >= 2) {   // 1x3 (conv1d) path
      for (let o = 0; o < O; o++) {
        const yo = o * Ho * Wo; y.fill(L.b[o], yo, yo + Ho * Wo);
        for (let c = 0; c < C; c++) for (let ky = 0; ky < KH; ky++) {
          const wb = ((o * C + c) * KH + ky) * 3, w0 = L.w[wb], w1 = L.w[wb + 1], w2 = L.w[wb + 2];
          for (let i = 0; i < Ho; i++) {
            const yy = i + ky - ph; if (yy < 0 || yy >= H) continue;
            const xr = (c * H + yy) * W, yr = yo + i * Wo;
            y[yr] += w1 * x[xr] + w2 * x[xr + 1];
            for (let j = 1; j < W - 1; j++) y[yr + j] += w0 * x[xr + j - 1] + w1 * x[xr + j] + w2 * x[xr + j + 1];
            y[yr + W - 1] += w0 * x[xr + W - 2] + w1 * x[xr + W - 1];
          }
        }
      }
      return { y, C: O, H: Ho, W: Wo };
    }
    for (let o = 0; o < O; o++) {
      const yo = o * Ho * Wo; y.fill(L.b[o], yo, yo + Ho * Wo);
      for (let c = 0; c < C; c++) for (let ky = 0; ky < KH; ky++) for (let kx = 0; kx < KW; kx++) {
        const wv = L.w[((o * C + c) * KH + ky) * KW + kx]; if (!wv) continue;
        for (let i = 0; i < Ho; i++) {
          const yy = i + ky - ph; if (yy < 0 || yy >= H) continue;
          const xr = (c * H + yy) * W, yr = yo + i * Wo;
          const j0 = Math.max(0, pw - kx), j1 = Math.min(Wo, W + pw - kx);
          for (let j = j0; j < j1; j++) y[yr + j] += wv * x[xr + j + kx - pw];
        }
      }
    }
    return { y, C: O, H: Ho, W: Wo };
  }
  const relu = a => { for (let i = 0; i < a.length; i++) if (a[i] < 0) a[i] = 0; return a; };
  function pool(t, ph, pw) {
    const Ho = Math.floor(t.H / ph), Wo = Math.floor(t.W / pw), y = new Float32Array(t.C * Ho * Wo);
    for (let c = 0; c < t.C; c++) for (let i = 0; i < Ho; i++) for (let j = 0; j < Wo; j++) {
      let m = -Infinity;
      for (let a = 0; a < ph; a++) for (let b = 0; b < pw; b++) { const v = t.y[(c * t.H + i * ph + a) * t.W + j * pw + b]; if (v > m) m = v; }
      y[(c * Ho + i) * Wo + j] = m;
    }
    return { y, C: t.C, H: Ho, W: Wo };
  }
  function netRead(img, W) {            // img: Float32Array ht*W (already normalized)
    let t = { y: img, C: 1, H: NET.ht, W };
    const cv = (n, ph, pw) => { const r = conv2d(t.y, t.C, t.H, t.W, NET.L[n], ph, pw); relu(r.y); return r; };
    t = pool(cv("c1", 1, 1), 2, 2); t = pool(cv("c2", 1, 1), 2, 2); t = pool(cv("c3", 1, 1), 2, 1); t = pool(cv("c4", 1, 1), 2, 1);
    t = cv("c5", 0, 0);                   // H=1
    t = cv("c6", 0, 1);                   // conv1d as 1xK conv (weights shaped [O,C,K] -> treat as KH=1)
    const L = NET.L.fc, O = L.s[0], T = t.W, C = t.C, z = new Float32Array(O); let out = "", prev = -1; const conf = [];
    for (let j = 0; j < T; j++) {
      let bi = 0, bv = -Infinity;
      for (let o = 0; o < O; o++) { let s = L.b[o]; for (let c = 0; c < C; c++) s += L.w[o * C + c] * t.y[c * T + j]; z[o] = s; if (s > bv) { bv = s; bi = o; } }
      if (bi !== O - 1) {
        let den = 0; for (let o = 0; o < O; o++) den += Math.exp(z[o] - bv);
        const pr = 1 / den;
        if (bi !== prev) { out += NET.ch[bi]; conf.push(pr); } else conf[conf.length - 1] = Math.max(conf[conf.length - 1], pr);
      }
      prev = bi;
    }
    return { s: out, conf: conf.length ? Math.min(...conf) : 0 };
  }
  function cropNorm(g, W, H, box) {       // mirrors crnn.norm_resize(area_resize)
    const [x0, y0, x1, y1] = box, w = x1 - x0, h = y1 - y0, HT = NET.ht;
    const Wt = Math.max(8, Math.min(320, Math.round(w * HT / h))), r = new Float32Array(HT * Wt);
    for (let i = 0; i < HT; i++) for (let j = 0; j < Wt; j++) {
      let s = 0;
      for (let a = 0; a < 3; a++) { const yy = Math.min(h - 1, Math.trunc((i + (a + 0.5) / 3) * h / HT));
        for (let b = 0; b < 3; b++) { const xx = Math.min(w - 1, Math.trunc((j + (b + 0.5) / 3) * w / Wt)); s += g[(y0 + yy) * W + x0 + xx]; } }
      r[i * Wt + j] = s / 9;
    }
    const sorted = Array.from(r).sort((a, b) => a - b), q = p => { const k = (sorted.length - 1) * p, f = Math.floor(k), c = Math.min(sorted.length - 1, f + 1); return sorted[f] + (sorted[c] - sorted[f]) * (k - f); };
    const lo = q(0.05), hi = q(0.95), den = Math.max(hi - lo, 1);
    for (let i = 0; i < r.length; i++) r[i] = Math.min(1.5, Math.max(-0.5, (hi - r[i]) / den));
    return { img: r, W: Wt };
  }

  // ---------- reading ----------
  const roundEven = x => { const f = Math.floor(x), d = x - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : (f % 2 === 0 ? f : f + 1); };  // = Python round()
  const parseCoord = s => { const m = s.match(/^(3[1-6]),(\d{2,8})$/); return m ? parseFloat(m[1] + "." + m[2]) : null; };
  const parsePhone = s => (/^07[789]\d{7}$/.test(s) ? s : null);

  function prep(g, W, H) { const m = binarize(g, W, H); const { comps } = components(m, W, H); return { m, th0: estimateH(comps) }; }
  // opt.mult scales the expected digit height, opt.hmax lets taller boxes through (close-up photos)
  function readGray(g, W, H, opt, pre) {
    opt = opt || {}; pre = pre || prep(g, W, H);
    const m = pre.m, th = pre.th0 * (opt.mult || 1);
    const lats = [], lngs = [], pad = roundEven(0.25 * th);
    let phones = [], nb = 0;
    for (const [x, y, w, h] of wordBoxes(m, W, H, th, opt.hmax)) {
      nb++;
      const box = [Math.max(0, x - pad), Math.max(0, y - pad), Math.min(W, x + w + pad), Math.min(H, y + h + pad)];
      const { img, W: Wt } = cropNorm(g, W, H, box);
      const { s, conf } = netRead(img, Wt), cy = y + h / 2;
      const v = parseCoord(s);
      if (v !== null) { (v < 34 ? lats : lngs).push([v, cy, x + w / 2]); continue; }
      const p = parsePhone(s); if (p) phones.push([p, cy, conf]);
    }
    // subscriber screen (many fields, no coordinate table): only the approved mobile (top-most) counts;
    // the other numbers there belong to staff (meter reader etc.)
    if (nb >= 50 && lats.length + lngs.length < 5 && phones.length) phones = [phones.reduce((a, b) => (b[1] < a[1] ? b : a))];
    // a table row whose X or Y lies outside Jordan (e.g. 33.8183 / 35.4908 placeholder) is dropped as a whole
    const badY = lats.filter(([v]) => !(v > 29 && v < 33.45)).concat(lngs.filter(([v]) => !(v > 34.8 && v < 39.4))).map(x => x[1]);
    // two "latitudes" on one row (e.g. 30,0842 | 31,3516) is not a real row either
    lats.forEach(a => { if (lats.some(b => b !== a && Math.abs(b[1] - a[1]) < 0.7 * th && Math.abs(b[2] - a[2]) > 2 * th)) badY.push(a[1]); });
    lngs.forEach(a => { if (lngs.some(b => b !== a && Math.abs(b[1] - a[1]) < 0.7 * th && Math.abs(b[2] - a[2]) > 2 * th)) badY.push(a[1]); });
    const okRow = ([, y]) => !badY.some(b => Math.abs(b - y) < 0.7 * th);
    // a value sitting in the other column (a misread Y that looks like an X) is dropped
    const colX = a => median(a.map(p => p[2]));
    const lx = lats.length >= 2 ? colX(lats) : null, gx = lngs.length >= 2 ? colX(lngs) : null;
    const okLat = p => gx === null || Math.abs(p[2] - gx) >= 2 * th, okLng = p => lx === null || Math.abs(p[2] - lx) >= 2 * th;
    return { lats: lats.filter(p => okRow(p) && okLat(p)), lngs: lngs.filter(p => okRow(p) && okLng(p)), phones, screen: nb >= 50 && lats.length + lngs.length < 5, th };
  }
  // close-ups (big digits) are missed at the normal size: when a photo gives nothing, or only X or only Y,
  // read it again letting taller numbers through, and at a larger size, and merge what is found
  function readBest(g, W, H) {
    const pre = prep(g, W, H);
    let r = readGray(g, W, H, null, pre);
    const weak = x => hits(x) === 0 || (x.lats.length === 0) !== (x.lngs.length === 0);
    if (!weak(r)) return r;
    const tol = pre.th0, add = (A, B) => A.concat(B.filter(q => !A.some(p => p[0] === q[0] && Math.abs(p[1] - q[1]) < tol)));
    for (const opt of [{ mult: 1, hmax: 2.4 }, { mult: 1.6, hmax: 2.4 }]) {
      const b = readGray(g, W, H, opt, pre);
      r = { lats: add(r.lats, b.lats), lngs: add(r.lngs, b.lngs), phones: add(r.phones, b.phones), screen: r.screen || b.screen, th: r.th };
    }
    if (r.screen && r.phones.length > 1) r.phones = [r.phones.reduce((a, b) => (b[1] < a[1] ? b : a))];
    return r;
  }
  // read with the digit style that worked last; if nothing is found, try the other style and keep it if it finds more
  const hits = r => r.lats.length + r.lngs.length + r.phones.length;
  function readAuto(g, W, H) {
    const names = Object.keys(NETS); if (!names.includes(PREF)) PREF = names[0];
    // a weak result (nothing, or only X or only Y — what the wrong digit style gives) is checked with the other style;
    // the better one wins, and the preferred style changes only on a clean result
    const weak = x => hits(x) === 0 || (x.lats.length === 0) !== (x.lngs.length === 0);
    const score = x => hits(x) + (x.lats.length && x.lngs.length ? 5 : 0);
    NET = NETS[PREF]; let r = readBest(g, W, H); r.script = PREF;
    if (weak(r)) for (const n of names) {
      if (n === PREF) continue;
      NET = NETS[n]; const r2 = readBest(g, W, H); r2.script = n;
      if (score(r2) > score(r)) { r = r2; if (!weak(r2)) PREF = n; }
    }
    NET = NETS[PREF]; return r;
  }
  const resetScript = () => { PREF = "ar"; if (NETS.ar) NET = NETS.ar; };

  async function grayFromBlob(blob, maxSide) {
    maxSide = maxSide || 1600;
    const bmp = await createImageBitmap(blob);
    const sc = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const W = Math.round(bmp.width * sc), H = Math.round(bmp.height * sc);
    const cv = (typeof OffscreenCanvas !== "undefined") ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H });
    const ctx = cv.getContext("2d"); ctx.drawImage(bmp, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data, g = new Float32Array(W * H);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = Math.round(0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]);
    return { g, W, H };
  }

  const FAKE = /^07(\d)\1{7}$/;
  function pick(vals) {
    if (!vals.length) return null;
    const r = vals.map(([v, y]) => [Math.round(v * 1e4) / 1e4, y]), cnt = new Map();
    r.forEach(([v]) => cnt.set(v, (cnt.get(v) || 0) + 1));
    const top = Math.max(...cnt.values()), cands = [...cnt.keys()].filter(v => cnt.get(v) === top);
    // every row different (GPS noise between visits): take the middle value
    if (top === 1 && r.length >= 3) { const s = r.map(x => x[0]).sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }
    return cands.reduce((best, v) => { const yv = Math.max(...r.filter(x => x[0] === v).map(x => x[1])); return (best === null || yv > best[1]) ? [v, yv] : best; }, null)[0];
  }
  // phones: fold 1-digit variants (misreads of the same number) into the stronger reading
  function mergePhones(reads) {
    const cnt = new Map(), cs = new Map();
    reads.forEach(([p, c]) => { cnt.set(p, (cnt.get(p) || 0) + 1); cs.set(p, (cs.get(p) || 0) + c); });
    const order = [...cnt.keys()].sort((a, b) => (cnt.get(b) - cnt.get(a)) || (cs.get(b) - cs.get(a)));
    const out = new Map();
    const ham1 = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++; return d === 1; };
    for (const p of order) {
      const t = [...out.keys()].find(q => ham1(p, q));
      if (t) { const o = out.get(t); o.n += cnt.get(p); o.alt.push(p); } else out.set(p, { n: cnt.get(p), alt: [] });
    }
    return [...out.entries()].sort((a, b) => b[1].n - a[1].n).map(([p, o]) => ({ p, n: o.n, alt: o.alt }));
  }
  function combine(results) {
    const la = [], ln = [], ph = [];
    results.forEach(r => { la.push(...r.lats); ln.push(...r.lngs); r.phones.forEach(([p, , c]) => { if (!FAKE.test(p)) ph.push([p, c]); }); });
    // keep Jordan only (drops the placeholder 33.8183 / 35.4908 rows some bills carry)
    let lat = pick(la.filter(([v]) => v > 29 && v < 33.45)), lng = pick(ln.filter(([v]) => v > 34.8 && v < 39.4));
    const spread = a => { const c = new Map(); a.forEach(([v]) => { v = Math.round(v * 1e4); c.set(v, (c.get(v) || 0) + 1); }); return a.length >= 3 && Math.max(...c.values()) === 1; };
    return { lat, lng, phones: mergePhones(ph), nLat: la.length, nLng: ln.length, unsure: lat !== null && (spread(la) || spread(ln)) };
  }

  // every number-like box in the image, top-to-bottom: [{text, conf, box:[x, y, w, h]}]
  // style: "ar" | "en" | undefined (the last style that worked)
  function readAll(g, W, H, opt) {
    opt = opt || {};
    const names = Object.keys(NETS); if (!names.length) throw new Error("load a model first (setNet / DigitReader.load)");
    NET = NETS[opt.style] || NETS[PREF] || NETS[names[0]];
    const pre = prep(g, W, H), th = pre.th0 * (opt.mult || 1), pad = roundEven(0.25 * th), out = [];
    for (const [x, y, w, h] of wordBoxes(pre.m, W, H, th, opt.hmax)) {
      const box = [Math.max(0, x - pad), Math.max(0, y - pad), Math.min(W, x + w + pad), Math.min(H, y + h + pad)];
      const { img, W: Wt } = cropNorm(g, W, H, box);
      const { s, conf } = netRead(img, Wt);
      if (s) out.push({ text: s, conf: Math.round(conf * 1000) / 1000, box: [x, y, w, h] });
    }
    NET = NETS[PREF] || NET;
    return out.sort((a, b) => (Math.abs(a.box[1] - b.box[1]) < th * 0.6 ? b.box[0] - a.box[0] : a.box[1] - b.box[1]));
  }
  // browser helpers: load both models, then read a File/Blob in one call
  async function load(arUrl, enUrl) {
    setNet(await (await fetch(arUrl || "model-ar.json")).json(), "ar");
    try { setNet(await (await fetch(enUrl || "model-en.json")).json(), "en"); } catch (e) { /* the Arabic-digit model alone still works */ }
  }
  async function readImage(blob) {
    const { g, W, H } = await grayFromBlob(blob);
    const r = readAuto(g, W, H), c = combine([r]);
    return { lat: c.lat, lng: c.lng, phones: c.phones.map(p => p.p), style: r.script, numbers: readAll(g, W, H, { style: r.script }) };
  }

  // printed list on paper: table lines run slanted through the digits' feet, so horizontal runs longer
  // than ~1.5 digit-heights are cut out before the word boxes are built
  function readPaper(g, W, H, opt) {
    opt = opt || {};
    NET = NETS[opt.style || "en"] || NET;
    // paper photos: ink is often lighter than on a screen (grey print, dim light), so the darkness limit
    // follows the page: a bit above its darkest tenth
    let dark = 80;
    if (opt.adapt !== false) { const smp = []; for (let i = 0; i < g.length; i += 97) smp.push(g[i]); smp.sort((a, b) => a - b);
      dark = Math.max(80, Math.min(150, smp[Math.floor(smp.length * 0.04)] + 55)); }
    let m = binarize(g, W, H, { darkMax: dark });
    const th0 = estimateH(components(m, W, H).comps), th = th0 * (opt.mult || 1);
    const L = Math.max(9, Math.round((opt.runK || 1.5) * th0)), hl = openLine(m, W, H, L, true);
    for (let i = 0; i < W * H; i++) if (hl[i]) m[i] = 0;
    if (opt.vert){ const vl = openLine(m, W, H, Math.round(2.2 * th0), false); for (let i = 0; i < W * H; i++) if (vl[i]) m[i] = 0; }
    const pad = roundEven(0.25 * th), out = [];
    for (const [x, y, w, h] of wordBoxes(m, W, H, th, opt.hmax)) {
      const box = [Math.max(0, x - pad), Math.max(0, y - pad), Math.min(W, x + w + pad), Math.min(H, y + h + pad)];
      const { img, W: Wt } = cropNorm(g, W, H, box);
      const { s, conf } = netRead(img, Wt);
      if (s) out.push({ text: s, conf, box: [x, y, w, h] });
    }
    return out;
  }
  // a photographed list page: finds the page's orientation (a landscape list is often shot sideways), then reads
  // it at several sizes; returns every number box (0..1 of the turned page) for the caller to vote on
  function turnedGray(bmp, rot, maxSide, up) {
    const sw = bmp.width, sh = bmp.height, side = rot % 180 !== 0;
    const rw = side ? sh : sw, rh = side ? sw : sh, sc = Math.min(up ? 1.6 : 1, maxSide / Math.max(rw, rh));
    const W = Math.round(rw * sc), H = Math.round(rh * sc);
    const cv = (typeof OffscreenCanvas !== "undefined") ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H });
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    ctx.translate(W / 2, H / 2); ctx.rotate(rot * Math.PI / 180); ctx.drawImage(bmp, -sw * sc / 2, -sh * sc / 2, sw * sc, sh * sc);
    const d = ctx.getImageData(0, 0, W, H).data, g = new Float32Array(W * H);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = Math.round(0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]);
    return { g, W, H, native: sc >= 1 };
  }
  const METER_RX = /^20[0-3]\d{7}$/;
  async function scanList(bmp, opt, onProg) {
    opt = opt || {}; const style = opt.style || "paper", tick = () => new Promise(r => setTimeout(r, 0));
    let rot = opt.rot;
    if (rot === undefined || rot === null) {
      let best = -1;
      // the right way up gives real numbers (meters, mobiles, subscriber numbers); a page read upside down
      // also gives long digit strings, but reversed ones that are none of these — so only real ones count
      const real = d => METER_RX.test(d) || /^07[789]\d{7}$/.test(d) || /^(00\d|0[1-6]\d|[1-3]\d\d)\d{7}$/.test(d);
      for (const t of [0, 270, 90, 180]) {
        const { g, W, H } = turnedGray(bmp, t, 1800);
        const n = readPaper(g, W, H, { style }).filter(x => x.conf > 0.8 && real(x.text.replace(/[^\d]/g, ""))).length;
        if (n > best) { best = n; rot = t; }
        onProg && onProg(0.04); await tick();
        if (n >= 15) break;
      }
    }
    // a small photo of a wide page (tiny digits) is also read enlarged
    const passes = opt.passes || [[1600, {}], [1600, { hmax: 2.4 }], [2200, {}], [2200, { hmax: 2.4 }], [2800, { hmax: 2.4 }], [1300, { hmax: 2.4 }], [3200, { hmax: 2.4, up: true }]];
    const cands = [], done = new Set();
    for (let k = 0; k < passes.length; k++) {
      const [ms, o] = passes[k];
      if (o.up && Math.max(bmp.width, bmp.height) >= 2600) { onProg && onProg((k + 1) / passes.length); continue; }   // a big photo needs no enlarging
      const { g, W, H } = turnedGray(bmp, rot, ms, o.up);
      const key = W + "x" + H + ":" + (o.hmax || 0) + ":" + (o.mult || 1);
      if (done.has(key)) { onProg && onProg((k + 1) / passes.length); continue; }   // small photo: same pixels as a pass already done
      done.add(key);
      for (const x of readPaper(g, W, H, Object.assign({ style }, o)))
        cands.push({ t: x.text, conf: x.conf, x: x.box[0] / W, y: x.box[1] / H, w: x.box[2] / W, h: x.box[3] / H });
      onProg && onProg((k + 1) / passes.length); await tick();
    }
    return { rot, cands };
  }
  root.DigitReader = { scanList, turnedGray, readPaper, load, readImage, readAll, readAuto, combine, grayFromBlob, setNet, resetScript, style: () => PREF };
  root.VisitReader = { readAll, binarize, components, estimateH, dropLines, wordBoxes, setNet, netRead, cropNorm, readGray, readBest, readAuto, resetScript, script: () => PREF, grayFromBlob, combine, pick, mergePhones, roundEven };
})(typeof window !== "undefined" ? window : globalThis);
