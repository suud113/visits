/* زياراتي — قراءة ملف تصدير محادثة واتساب (zip) بدون مكتبات خارجية */
(function (root) {
  "use strict";
  const AR = "٠١٢٣٤٥٦٧٨٩", FA = "۰۱۲۳۴۵۶۷۸۹";
  const toLatin = s => String(s).replace(/[٠-٩]/g, d => AR.indexOf(d)).replace(/[۰-۹]/g, d => FA.indexOf(d));

  // ---------- minimal ZIP reader (stored + deflate) ----------
  async function inflateRaw(u8) {
    const ds = new DecompressionStream("deflate-raw");
    const buf = await new Response(new Blob([u8]).stream().pipeThrough(ds)).arrayBuffer();
    return new Uint8Array(buf);
  }
  // A File/Blob is read lazily: only the end of the zip (its index) is loaded, and each file's bytes are
  // read when asked for. A 300 MB chat export then costs a few hundred KB of memory instead of 300 MB.
  async function readZip(src) {
    if (!(typeof Blob !== "undefined" && src instanceof Blob)) return readZipBuffer(src);
    const size = src.size, tailLen = Math.min(size, 65557 + 22);
    const tail = new Uint8Array(await src.slice(size - tailLen).arrayBuffer()), tdv = new DataView(tail.buffer);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tdv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error("ليس ملف zip صالحاً");
    let count = tdv.getUint16(e + 10, true), cdSize = tdv.getUint32(e + 12, true), cdOff = tdv.getUint32(e + 16, true);
    if ((count === 0xFFFF || cdOff === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) && e >= 20 && tdv.getUint32(e - 20, true) === 0x07064b50) {
      const z64 = Number(tdv.getBigUint64(e - 12, true));                       // zip64 end record
      const r = new DataView(await src.slice(z64, z64 + 56).arrayBuffer());
      count = Number(r.getBigUint64(32, true)); cdSize = Number(r.getBigUint64(40, true)); cdOff = Number(r.getBigUint64(48, true));
    }
    const cd = new Uint8Array(await src.slice(cdOff, cdOff + cdSize).arrayBuffer()), dv = new DataView(cd.buffer);
    const dec = new TextDecoder("utf-8"), files = {};
    let p = 0;
    for (let n = 0; n < count && p + 46 <= cd.length; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      let csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true), lho = dv.getUint32(p + 42, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const name = dec.decode(cd.subarray(p + 46, p + 46 + nlen));
      // zip64 sizes / offset live in the extra field (id 0x0001), in this order, only for the 0xFFFFFFFF ones
      for (let q = p + 46 + nlen, qe = q + xlen; q + 4 <= qe; ) {
        const id = dv.getUint16(q, true), ln = dv.getUint16(q + 2, true);
        if (id === 1) { let o = q + 4;
          if (usize === 0xFFFFFFFF) { usize = Number(dv.getBigUint64(o, true)); o += 8; }
          if (csize === 0xFFFFFFFF) { csize = Number(dv.getBigUint64(o, true)); o += 8; }
          if (lho === 0xFFFFFFFF) { lho = Number(dv.getBigUint64(o, true)); } }
        q += 4 + ln;
      }
      p += 46 + nlen + xlen + clen;
      if (name.endsWith("/")) continue;
      const at = lho, len = csize, m = method;
      files[name.split("/").pop()] = { method: m, size: usize,
        get: async () => {
          const lh = new DataView(await src.slice(at, at + 30).arrayBuffer());
          const start = at + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
          const raw = new Uint8Array(await src.slice(start, start + len).arrayBuffer());
          return m === 0 ? raw : inflateRaw(raw);
        } };
    }
    return files;
  }
  async function readZipBuffer(buffer) {
    const u8 = new Uint8Array(buffer), dv = new DataView(buffer);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("ليس ملف zip صالحاً");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder("utf-8"), files = {};
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const lho = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + xlen + clen;
      const lnl = dv.getUint16(lho + 26, true), lxl = dv.getUint16(lho + 28, true);
      const start = lho + 30 + lnl + lxl;
      const raw = u8.subarray(start, start + csize);
      files[name.split("/").pop()] = { method, raw, get: async () => (method === 0 ? raw : inflateRaw(raw)) };
    }
    return files;
  }

  // ---------- chat text parser ----------
  const LINE = /^‎?\[?(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4})[,،]?\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm]|ص|م)?\]?\s*[-–]?\s*([^:]+?):\s(.*)$/;
  function parseChat(text) {
    const msgs = [];
    for (let raw of text.split(/\r?\n/)) {
      // a phone set to Arabic exports "٣/١٢/٢٠٢٦، ٨:٠٩ ص - …" (Arabic digits and comma)
      raw = toLatin(raw).replace(/[‎‏‪-‮؜]/g, "").replace(/\s*<[^<>]*(?:edited|تعديل|معدّلة|معدلة)[^<>]*>\s*$/i, "");
      const m = raw.match(LINE);
      if (m) {
        let [, d, mo, y, h, mi, ap, who, body] = m;
        if (y.length === 2) y = "20" + y;
        h = +h; if (/p|م/i.test(ap || "") && h < 12) h += 12; if (/a|ص/i.test(ap || "") && h === 12) h = 0;
        msgs.push({ date: `${d.padStart(2, "0")}/${mo.padStart(2, "0")}/${y}`, t: h * 60 + +mi, who: who.trim(), text: body });
      } else if (msgs.length) msgs[msgs.length - 1].text += "\n" + raw;
    }
    return msgs;
  }
  const imgName = s => { const m = s.match(/([\w-]+\.(?:jpe?g|png|webp))/i); return m ? m[1] : null; };

  /** A clerk message that names one subscriber:
   *  "85486" · "95" · "0700000353" (10 digits) · "الخريبة-353" · "سمر 944" · "353 الخريبة" */
  const AR_WORDS = "[\u0600-\u06FF][\u0600-\u06FF\\s.]*?";
  const SEP = "\\s*[-–—_:/،,]?\\s*";
  const RX_TOWN_NUM = new RegExp("^(" + AR_WORDS + ")" + SEP + "(\\d{1,7}|\\d{10})$");
  const RX_NUM_TOWN = new RegExp("^(\\d{1,7})" + SEP + "(" + AR_WORDS + ")$");
  function parseLabel(tx) {
    const t = tx.replace(/\s+/g, " ").trim();
    let m = t.match(/^(\d{2,7}|\d{10})$/), town = "", id;
    if (m) id = m[1];
    else if ((m = t.match(RX_TOWN_NUM))) { town = m[1].trim(); id = m[2]; }
    else if ((m = t.match(RX_NUM_TOWN))) { id = m[1]; town = m[2].trim(); }
    else return null;
    let townCode = "";
    if (id.length === 10) { townCode = id.slice(0, 3); id = String(parseInt(id.slice(3), 10) || ""); }
    if (!id || !+id) return null;
    return { id, town, townCode, named: !!town };
  }

  /** Build the subscriber list for one day.
   *  clerk = the person who sends the images; me = the other person (the technician). */
  function buildDay(msgs, date) {
    if (!msgs.length) return { date: null, subs: [] };
    const imgCount = {};
    msgs.forEach(m => { if (imgName(m.text)) imgCount[m.who] = (imgCount[m.who] || 0) + 1; });
    const clerk = Object.keys(imgCount).sort((a, b) => imgCount[b] - imgCount[a])[0];
    const dates = [...new Set(msgs.filter(m => m.who === clerk && imgName(m.text)).map(m => m.date))];
    date = date || dates[dates.length - 1] || msgs[msgs.length - 1].date;
    // task notes: consecutive messages of the technician (same day, <60 min apart)
    const tasks = {}, extraPhones = {};
    let batch = null; const batches = [];
    for (const m of msgs) {
      if (m.who === clerk || /end-to-end|مشفرة/i.test(m.text)) { batch = null; continue; }
      if (!batch || batch.date !== m.date || m.t - batch.last > 60) { batch = { date: m.date, last: m.t, msgs: [] }; batches.push(batch); }
      batch.msgs.push(m); batch.last = m.t;
    }
    for (const b of batches) {
      const nums = [], notes = [];
      for (const m of b.msgs) {
        const tx = toLatin(m.text);
        const found = [...tx.matchAll(/^\s*(\d{4,7})\b/gm)].map(x => x[1]);
        nums.push(...found);
        const ph = tx.match(/\b07[789]\d{7}\b/g) || [];
        if (found.length === 1 && ph.length) (extraPhones[found[0]] = extraPhones[found[0]] || []).push(...ph);
        for (let l of tx.split("\n")) { l = l.trim(); if (!l || /^\d/.test(l) || /^(اربد|إربد|جرش|عجلون|المفرق)$/.test(l)) continue; notes.push(l); }
      }
      const note = [...new Set(notes)].join(" · ");
      if (note) nums.forEach(n => (tasks[n] = note));
    }
    // the clerk's messages of that day: images and subscriber labels, in order
    const seq = [];
    for (const m of msgs) {
      if (m.date !== date || m.who !== clerk) continue;
      const tx = toLatin(m.text).trim(), img = imgName(tx);
      if (img) seq.push({ img });
      else { const lb = parseLabel(tx); if (lb) seq.push({ lb }); else if (tx) seq.push({ note: tx }); }
    }
    // the town of a bare number ("606") comes from the request that named it ("حاتم 606"), sent by anyone before
    const townOf = {};
    const lastIdx = msgs.reduce((a, m, i) => (m.date === date ? i : a), msgs.length - 1);
    msgs.slice(0, lastIdx + 1).forEach(m => {
      toLatin(m.text).split("\n").forEach(l => { const lb = parseLabel(l); if (lb && (lb.town || lb.townCode)) townOf[lb.id] = { town: lb.town, townCode: lb.townCode }; });
    });
    const newSub = lb => { const t = (!lb.town && !lb.townCode && townOf[lb.id]) || lb;
      return { id: lb.id, town: t.town, townCode: t.townCode, images: [], task: tasks[lb.id] || "", extraPhones: extraPhones[lb.id] || [], named: lb.named, notes: [] }; };
    // a clerk's remark next to a subscriber's images (e.g. "لا يوجد احداثيات ولا اراضي") stays with that subscriber
    const isNote = tx => /[\u0600-\u06FF]/.test(tx) && tx.split(/\s+/).length >= 2;
    // two ways clerks work: the number first then its images, or the images first then the number under them
    const firstImg = seq.findIndex(x => x.img), firstLb = seq.findIndex(x => x.lb);
    const labelAfter = firstImg >= 0 && firstLb > firstImg;
    let subs = [];
    if (labelAfter) {
      let pending = [], pnotes = [];
      for (const x of seq) {
        if (x.img) pending.push(x.img);
        else if (x.note) { if (pending.length && isNote(x.note)) pnotes.push(x.note); }
        else { const s = newSub(x.lb); s.images = pending; s.notes = pnotes; pending = []; pnotes = []; subs.push(s); }
      }
    } else {
      let cur = null;
      for (const x of seq) {
        if (x.img) { if (cur) cur.images.push(x.img); }
        else if (x.note) { if (cur && cur.images.length && isNote(x.note)) cur.notes.push(x.note); }
        else { cur = newSub(x.lb); subs.push(cur); }
      }
    }
    subs = subs.filter(s => s.images.length || !s.named);   // a "town-number" line without images is just text
    return { date, clerk, dates, subs, labelAfter };
  }

  root.WAImport = { readZip, parseChat, buildDay, toLatin, parseLabel };
})(typeof window !== "undefined" ? window : globalThis);
