// Approved copy of a PDF (made in the browser, the same bytes every time for the same approval):
//  • every page: a footer with "APPROVED · reference · Page n of N", the approvers and a QR code to verify it
//  • a green approval stamp (with the approver's own signature, if uploaded) just above each approver's name
//  • optional faint watermark, optional school seal
//  • a last page with the full approval record (stamps, times, emails, fingerprint, how to verify)
// Inputs: bytes (original PDF), d (the apprDocs record), libs { PDFLib, pdfjs, qrcode }, appUrl.

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Fixed India time format (not Intl, so every browser gives the same text)
export function istText(iso, withTime = true) {
  if (!iso) return '';
  const t = new Date(new Date(iso).getTime() + 330 * 60000);
  const d = `${String(t.getUTCDate()).padStart(2, '0')} ${MON[t.getUTCMonth()]} ${t.getUTCFullYear()}`;
  if (!withTime) return d;
  let h = t.getUTCHours(); const ap = h < 12 ? 'am' : 'pm'; h = h % 12 || 12;
  return `${d}, ${h}:${String(t.getUTCMinutes()).padStart(2, '0')} ${ap}`;
}
const clean = (s) => String(s || '').replace(/₹/g, 'Rs. ').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E\u00B7]/g, '');
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
// "Mohammed Shibin Y" → also try "Mohammed Shibin"; "Rahamathulla K M" → "Rahamathulla K M", then "Rahamathulla"
function nameTries(name) {
  const w = norm(name).split(' '); const out = [w.join(' ')];
  while (w.length > 1 && w[w.length - 1].length <= 2) { w.pop(); out.push(w.join(' ')); }
  return out;
}

// Where is each approver's name printed? Returns { uid: {page, x, y, w, size} } – the last place it appears.
export async function findNames(bytes, approvers, pdfjs) {
  const found = {}, lows = [];
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, disableFontFace: true, useSystemFonts: false });
  const doc = await task.promise;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p), tc = await page.getTextContent();
    let low = Infinity;
    tc.items.forEach((it) => {
      if (!it.str || !it.str.trim()) return;
      const [a, b, c, dd, e, f] = it.transform, size = Math.hypot(c, dd) || Math.hypot(a, b);
      if (f < low) low = f;
      const s = norm(it.str);
      approvers.forEach((ap) => {
        const tries = nameTries(ap.name);
        tries.forEach((t, rank) => {
          if (!(s === t || (rank === 0 && s.includes(t)))) return;
          const prev = found[ap.uid];
          if (!prev || rank < prev.rank || (rank === prev.rank && (p > prev.page || (p === prev.page && f < prev.y))))
            found[ap.uid] = { page: p - 1, x: e, y: f, w: it.width, size, rank };
        });
      });
    });
    lows.push(low);
  }
  await task.destroy();
  return { found, lows };
}

function qrPath(qrcode, text) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(); let path = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) path += `M${c} ${r}h1v1h-1z`;
  return { n, path };
}

export async function buildApprovedCopy({ bytes, d, PDFLib, pdfjs, qrcode, appUrl }) {
  const { PDFDocument, StandardFonts, rgb, degrees } = PDFLib;
  const GREEN = rgb(0.09, 0.45, 0.27), INK = rgb(0.1, 0.12, 0.2), GREY = rgb(0.38, 0.4, 0.48), WHITE = rgb(1, 1, 1);
  const approvers = d.approvers || [], dec = d.decisions || {}, STW = 158;
  const final = ['approved', 'shared'].includes(d.status);
  const AMBER = rgb(0.72, 0.43, 0);
  const waitingFor = approvers.filter((a) => (dec[a.uid] || {}).status !== 'approved').map((a) => a.name).join(', ');
  const { found, lows } = await findNames(bytes, approvers, pdfjs);
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = await PDFDocument.create({ updateMetadata: false });
  const font = await out.embedFont(StandardFonts.Helvetica), bold = await out.embedFont(StandardFonts.HelveticaBold);
  const sigImg = {};
  for (const a of approvers) { const s = (dec[a.uid] || {}).sig; if (s && /^data:image\/png;base64,/.test(s)) { try { sigImg[a.uid] = await out.embedPng(s); } catch (e) { /* skip a bad image */ } } }
  const isPng = (x) => typeof x === 'string' && /^data:image\/png;base64,/.test(x);
  const seals = [];
  if (final) for (const x of (d.seals || (d.seal ? [d.seal] : []))) { if (isPng(x)) { try { seals.push(await out.embedPng(x)); } catch (e) { /* skip */ } } }
  const dseal = {};
  for (const a of approvers) { const x = (dec[a.uid] || {}).dseal; if (isPng(x)) { try { dseal[a.uid] = await out.embedPng(x); } catch (e) { /* skip */ } } }
  const verifyUrl = `${appUrl}?verify=${encodeURIComponent(d.ref)}`;
  const qr = qrPath(qrcode, verifyUrl);
  // Approvers whose names are not printed get a signature block at the bottom of the last page (or on an extra page)
  const missing = approvers.filter((a) => !found[a.uid] && (dec[a.uid] || {}).status === 'approved');
  const lastI = src.getPageCount() - 1, lastSize = src.getPage(lastI).getSize();
  const SLOT = STW + 16, perRow = Math.max(1, Math.floor((lastSize.width - 48) / SLOT)), rowsN = Math.ceil(missing.length / perRow);
  const blockH = missing.length ? 16 + rowsN * 92 : 0;
  const lastK = lows[lastI] < 46 ? (lastSize.height - 48) / lastSize.height : 1;
  const fitsOnLast = missing.length && (lows[lastI] * lastK - 10) - 46 >= blockH;
  const extraPage = missing.length && !fitsOnLast ? 1 : 0;
  const total = src.getPageCount() + extraPage + 1;
  const names = approvers.map((a) => a.name).join(', ');
  const when = istText(d.approvedAt, false);

  const drawQR = (pg, x, y, size) => {
    pg.drawRectangle({ x: x - 2, y: y - 2, width: size + 4, height: size + 4, color: WHITE });
    pg.drawSvgPath(qr.path, { x, y: y + size, scale: size / qr.n, color: INK, borderWidth: 0 });
  };
  const footer = (pg, n) => {
    const { width } = pg.getSize(), q = 30;
    const C = final ? GREEN : AMBER;
    pg.drawLine({ start: { x: 24, y: 40 }, end: { x: width - 24, y: 40 }, thickness: 0.6, color: C });
    pg.drawText(clean(final ? `APPROVED  ·  ${d.ref}  ·  Page ${n} of ${total}` : `NOT YET APPROVED  ·  ${d.ref}  ·  Page ${n} of ${total}  ·  progress copy, not valid`), { x: 24, y: 29, size: 8, font: bold, color: C });
    pg.drawText(clean(final ? `Approved by ${names} on ${when}. This copy has ${total} pages; every page carries this line.` : `Waiting for: ${waitingFor}. Use only the final copy, made when everyone has approved.`), { x: 24, y: 19, size: 6.6, font, color: INK, maxWidth: width - 100 });
    pg.drawText(clean(`To check it, scan the QR code or open ${appUrl.replace(/^https:\/\//, '')}?verify=${d.ref}`), { x: 24, y: 10, size: 6.6, font, color: GREY, maxWidth: width - 100 });
    drawQR(pg, width - 24 - q, 6, q);
  };
  const watermark = (pg) => {
    const { width, height } = pg.getSize(), t = clean(final ? `APPROVED · ${d.ref}` : `NOT YET APPROVED · ${d.ref}`), s = Math.min(width, height) / 11;
    const tw = bold.widthOfTextAtSize(t, s), ang = Math.atan2(height, width);
    const cx = width / 2 - (tw / 2) * Math.cos(ang) + (s / 3) * Math.sin(ang), cy = height / 2 - (tw / 2) * Math.sin(ang) - (s / 3) * Math.cos(ang);
    pg.drawText(t, { x: cx, y: cy, size: s, font: bold, color: final ? GREEN : AMBER, opacity: final ? 0.07 : 0.1, rotate: degrees((ang * 180) / Math.PI) });
  };
  // One stamp. (x, y) = bottom-left corner. Returns the size.
  const stampH = (uid) => (sigImg[uid] ? 56 : 40);
  // fit text on one line: shrink a little, then shorten with "..."
  const fit = (t, f, size, w, min) => { t = clean(t); let z = size; while (z > min && f.widthOfTextAtSize(t, z) > w) z -= 0.2; if (f.widthOfTextAtSize(t, z) <= w) return [t, z]; while (t.length > 3 && f.widthOfTextAtSize(t + '...', z) > w) t = t.slice(0, -1); return [t + '...', z]; };
  const stamp = (pg, a, x, y) => {
    const x2 = dec[a.uid] || {}, h = stampH(a.uid), w = STW, r = 5;
    pg.drawSvgPath(`M${r} 0H${w - r}Q${w} 0 ${w} ${r}V${h - r}Q${w} ${h} ${w - r} ${h}H${r}Q0 ${h} 0 ${h - r}V${r}Q0 0 ${r} 0Z`,
      { x, y: y + h, color: WHITE, opacity: 0.93, borderColor: GREEN, borderWidth: 1.3 });
    // tick + APPROVED
    pg.drawSvgPath('M0 4L3 7L9 0', { x: x + 8, y: y + h - 6, borderColor: GREEN, borderWidth: 1.6 });
    pg.drawText('APPROVED', { x: x + 21, y: y + h - 13, size: 8.5, font: bold, color: GREEN });
    if (dseal[a.uid]) pg.drawText(clean(d.ref), { x: x + 24 + bold.widthOfTextAtSize('APPROVED', 8.5) + 5, y: y + h - 12.5, size: 5.2, font, color: GREY });
    else pg.drawText(clean(d.ref), { x: x + w - 8 - font.widthOfTextAtSize(clean(d.ref), 5.8), y: y + h - 12.5, size: 5.8, font, color: GREY });
    let ty = y + h - 17;
    if (sigImg[a.uid]) {
      const im = sigImg[a.uid], mh = 17, mw = w - 24, k = Math.min(mw / im.width, mh / im.height);
      pg.drawImage(im, { x: x + (w - im.width * k) / 2, y: ty - im.height * k, width: im.width * k, height: im.height * k });
      ty -= 16;
    }
    const dz = dseal[a.uid], tw = w - 16 - (dz ? 36 : 0);
    if (dz) { const s = 28, k = s / Math.max(dz.width, dz.height); pg.drawImage(dz, { x: x + w - 5 - dz.width * k, y: y + 4, width: dz.width * k, height: dz.height * k, opacity: 0.88 }); }
    const nm = clean(a.name), ds = clean(a.designation || '');
    const [n1, z1] = fit(nm, bold, 7.4, tw, 6), [d1, z2] = fit(ds, font, 6, tw, 5), [t1, z3] = fit(`${istText(x2.at)} · one-time code by email`, font, 5.7, tw, 4.6);
    pg.drawText(n1, { x: x + 8, y: ty - 6, size: z1, font: bold, color: INK });
    pg.drawText(d1, { x: x + 8, y: ty - 13.5, size: z2, font, color: INK });
    pg.drawText(t1, { x: x + 8, y: ty - 20.5, size: z3, font, color: GREY });
    return { w, h };
  };

  // Original pages (shrunk a little only if their text runs into the footer area)
  const srcPages = src.getPages(), emb = await out.embedPages(srcPages);
  const placed = {};
  srcPages.forEach((sp, i) => {
    const { width, height } = sp.getSize(), pg = out.addPage([width, height]);
    const k = lows[i] < 46 ? (height - 48) / height : 1, ox = (width - width * k) / 2, oy = height - height * k;
    pg.drawPage(emb[i], { x: ox, y: oy, xScale: k, yScale: k });
    if (d.watermark || !final) watermark(pg);
    approvers.forEach((a) => {
      const f = found[a.uid]; if (!f || f.page !== i || (dec[a.uid] || {}).status !== 'approved') return;
      const h = stampH(a.uid), by = oy + (f.y + f.size * 1.2 + 5) * k;
      const x = Math.max(6, Math.min(width - STW - 6, ox + f.x * k - 4)), y = Math.min(height - h - 6, by);
      stamp(pg, a, x, y); placed[a.uid] = { page: i, x, y, h };
    });
    // seal: just right of the right-most stamp on this page, slightly overlapping it, if there is room
    if (seals.length) {
      const here = Object.values(placed).filter((p) => p.page === i).sort((p, q) => q.x - p.x)[0];
      if (here) seals.forEach((im, j) => { const s = 52, sx = here.x + STW - 6 + j * (s + 6), k = s / Math.max(im.width, im.height); if (sx + s < width - 4) pg.drawImage(im, { x: sx, y: here.y + here.h / 2 - (im.height * k) / 2, width: im.width * k, height: im.height * k, opacity: 0.88 }); });
    }
    footer(pg, i + 1);
  });

  // Signature block for approvers whose names are not printed: stamp, line, name, designation
  const sigBlock = (pg, topY) => {
    pg.drawText('Approved by', { x: 24, y: topY - 10, size: 8.5, font: bold, color: GREEN });
    missing.forEach((a, i) => {
      const r = Math.floor(i / perRow), c = i % perRow, x = 24 + c * SLOT, base = topY - 16 - r * 92;
      const h = stampH(a.uid); stamp(pg, a, x, base - 4 - h);
      const ly = base - 62;
      pg.drawLine({ start: { x, y: ly }, end: { x: x + STW, y: ly }, thickness: 0.7, color: INK });
      pg.drawText(clean(a.name), { x, y: ly - 10, size: 8, font: bold, color: INK, maxWidth: STW });
      pg.drawText(clean(a.designation || ''), { x, y: ly - 19, size: 7, font, color: INK, maxWidth: STW });
      placed[a.uid] = { page: -1 };
    });
  };
  if (missing.length) {
    if (fitsOnLast) { const pg0 = out.getPages()[lastI]; sigBlock(pg0, 46 + blockH); }
    else { const sp = out.addPage([lastSize.width, lastSize.height]); if (d.watermark || !final) watermark(sp); sigBlock(sp, lastSize.height - 50); footer(sp, src.getPageCount() + 1); }
  }

  // Approval record page
  const pg = out.addPage([595.28, 841.89]); let y = 790;
  const line = (t, o = {}) => {
    const sz = o.size || 10, f = o.bold ? bold : font, words = clean(t).split(' '), rows = [];
    let cur = ''; words.forEach((w) => { const nx = cur ? cur + ' ' + w : w; if (f.widthOfTextAtSize(nx, sz) > 495 && cur) { rows.push(cur); cur = w; } else cur = nx; }); rows.push(cur);
    rows.forEach((r, i) => { pg.drawText(r, { x: 50, y, size: sz, font: f, color: o.color || INK }); y -= i < rows.length - 1 ? sz * 1.3 : (o.gap || 15); });
  };
  pg.drawRectangle({ x: 0, y: 812, width: 595.28, height: 30, color: final ? GREEN : AMBER });
  pg.drawText(final ? 'ELITE GLOBAL SCHOOL  ·  APPROVAL RECORD' : 'ELITE GLOBAL SCHOOL  ·  APPROVAL PROGRESS - NOT YET APPROVED', { x: 50, y: 822, size: 11, font: bold, color: WHITE });
  line(d.title, { size: 15, bold: true, gap: 20 });
  line(final ? `Reference: ${d.ref}   ·   Status: APPROVED by mutual agreement   ·   Approved on ${istText(d.approvedAt)}` : `Reference: ${d.ref}   ·   Status: WAITING FOR APPROVAL   ·   Still to approve: ${waitingFor}`, { size: 9.2, gap: 13 });
  line(`File: ${d.fileName} (${src.getPageCount()} page${src.getPageCount() > 1 ? 's' : ''} + this record = ${total} pages)`, { size: 9.2, gap: 13 });
  line(`Sent for approval by ${d.createdBy?.name || ''} on ${istText(d.createdAt)}`, { size: 9.2, gap: 26 });
  line('Approvals', { bold: true, size: 11, gap: 8 });
  let col = 0, rowTop = y, rowH = 0;
  approvers.filter((a) => (dec[a.uid] || {}).status === 'approved').forEach((a) => { const h = stampH(a.uid); if (col === 3) { col = 0; rowTop -= rowH + 10; rowH = 0; } stamp(pg, a, 50 + col * (STW + 10), rowTop - h); rowH = Math.max(rowH, h); col++; });
  y = rowTop - rowH - 22;
  line('Details', { bold: true, size: 11, gap: 16 });
  approvers.forEach((a) => {
    const x = dec[a.uid] || {};
    line(`${a.name}${a.designation ? ' - ' + a.designation : ''}`, { bold: true, size: 9.5, gap: 12 });
    if (x.status !== 'approved') { line(x.status === 'rejected' ? `Rejected on ${istText(x.at)}` : 'Not approved yet', { size: 8.6, gap: 16, color: AMBER }); return; }
    line(`Approved on ${istText(x.at)}, after entering a one-time code sent to ${x.email || a.email}${x.sig ? ' · signature on file' : ''}`, { size: 8.6, gap: 16, color: GREY });
  });
  y -= 6;
  line('Fingerprint (SHA-256) of the original PDF that was approved:', { size: 8.6, gap: 11 });
  line(d.sha256, { size: 7.8, gap: 24, color: GREY });
  line('How to check this document', { bold: true, size: 11, gap: 16 });
  const how = [
    `1. Every page must carry the green "APPROVED · ${d.ref} · Page n of ${total}" line. A page without it is not part of the approved copy.`,
    `2. Scan the QR code (or open the address below). It shows the title, who approved it, when, and the number of pages.`,
    `3. To check a PDF copy, open the same page and choose the file: it says whether it is exactly the approved copy.`,
    `4. The school keeps the original and the approval record permanently. They cannot be changed in the app.`,
  ];
  how.forEach((t) => line(t, { size: 8.8, gap: 13 }));
  y -= 8; drawQR(pg, 50, y - 74, 74);
  pg.drawText(clean(verifyUrl.replace(/^https:\/\//, '')), { x: 134, y: y - 30, size: 8.6, font: bold, color: GREEN });
  pg.drawText('Scan to verify', { x: 134, y: y - 44, size: 8.6, font, color: GREY });
  if (seals.length) { pg.drawText(seals.length > 1 ? 'School seals' : 'School seal', { x: 50, y: y - 96, size: 9, font: bold, color: INK });
    seals.forEach((im, j) => { const s = 78, k = s / Math.max(im.width, im.height); pg.drawImage(im, { x: 50 + j * (s + 14), y: y - 182, width: im.width * k, height: im.height * k, opacity: 0.9 }); }); }
  footer(pg, total);

  // Same bytes every time: fixed dates and names
  const at = new Date(d.approvedAt || d.createdAt);
  out.setTitle(clean(final ? `${d.title} - approved (${d.ref})` : `${d.title} - progress copy, NOT approved (${d.ref})`)); out.setAuthor('Elite Global School'); out.setSubject(clean(`Approved by ${names}`));
  out.setKeywords([d.ref, 'approved']); out.setProducer('Elite Global School app'); out.setCreator('Elite Global School app');
  out.setCreationDate(at); out.setModificationDate(at);
  const pdf = await out.save({ useObjectStreams: false });
  return { pdf, pages: total, unplaced: approvers.filter((a) => !placed[a.uid]).map((a) => a.name) };
}
