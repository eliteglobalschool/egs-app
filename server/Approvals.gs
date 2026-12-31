// =====================================================================================================
// EGS Approvals – Elite Global School app
// A separate Apps Script project. It is the only place that records an approval: the app cannot write
// approvals itself (Firestore rules block it). Every approval needs a one-time code sent to the
// approver's official @eliteglobalschools.com email.
//
// Set up once:
//   1. script.google.com → New project → name it "EGS Approvals" (signed in as vp@eliteglobalschools.com).
//   2. Paste this file as Code.gs. Project Settings → tick "Show appsscript.json" → paste appsscript.json.
//   3. Run setup() once and allow the permissions.
//   4. Deploy → New deployment → Web app → Execute as: Me · Who has access: Anyone → Deploy.
//   5. Copy the Web app URL into the app: Approvals → "Server address".
// =====================================================================================================
const PROJECT = 'elite-global-school-egs';
const API_KEY = 'AIzaSyBbIL4DwPRyGcauOfyiqk1_iqGIT4y87Jg'; // the app's public web key (also in the app itself)
const DOMAIN = '@eliteglobalschools.com';
const APP_URL = 'https://eliteglobalschool.github.io/egs-app/';
const FS = 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/(default)/documents/';
const COL = 'apprDocs';
const MAX_MB = 10;

function doGet() { return ContentService.createTextOutput('EGS Approvals is running.'); }

function doPost(e) {
  let out;
  try {
    const b = JSON.parse(e.postData.contents || '{}');
    const fn = ACTIONS[b.action];
    const me = PUBLIC_[b.action] ? null : who_(b.idToken);
    if (!fn) throw new Error('Unknown request.');
    out = Object.assign({ ok: true }, fn(b, me) || {});
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

const PUBLIC_ = { verify: 1, obget: 1, obsave: 1, obupload: 1, obdoc: 1 };   // the joining form is opened from a personal link, not a login
const ACTIONS = {
  // ---- Management sends a PDF for approval ----
  create: function (b, me) {
    mustAdmin_(me);
    const title = String(b.title || '').trim().slice(0, 150);
    const note = String(b.note || '').trim().slice(0, 1500);
    if (!title) throw new Error('Enter a title.');
    const uids = (b.approvers || []).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
    if (!uids.length) throw new Error('Choose at least one approver.');
    if (uids.length > 8) throw new Error('Up to 8 approvers.');
    const list = approverList_();
    const approvers = uids.map(function (u) {
      const a = list.filter(function (x) { return x.uid === u; })[0];
      if (!a) throw new Error('One of the chosen approvers is not in the approvers list.');
      const ds = String(((b.designations || {})[u]) || '').trim().slice(0, 80);
      return ds ? Object.assign({}, a, { designation: ds }) : a;
    });
    const bytes = Utilities.base64Decode(String(b.pdf || ''));
    if (bytes.length < 100 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== '%PDF') throw new Error('Please choose a PDF file.');
    if (bytes.length > MAX_MB * 1024 * 1024) throw new Error('The PDF is larger than ' + MAX_MB + ' MB.');
    const sha = hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes));
    const name = String(b.fileName || 'document.pdf').replace(/[^\w .()–-]/g, '').slice(0, 120) || 'document.pdf';
    const file = folder_().createFile(Utilities.newBlob(bytes, 'application/pdf', name));
    const now = new Date().toISOString();
    const ref = 'APR-' + Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyMMdd') + '-' + sha.slice(0, 6).toUpperCase();
    const docObj = {
      ref: ref, title: title, note: note, fileId: file.getId(), fileName: name, size: bytes.length, sha256: sha,
      status: 'pending', approvers: approvers, decisions: {}, watermark: !!b.watermark, campusSeal: ['STAR', 'SMART', 'BOTH'].indexOf(b.campusSeal) >= 0 ? b.campusSeal : 'NONE',
      readers: uids.concat([me.uid]).filter(function (x, i, a) { return a.indexOf(x) === i; }),
      createdBy: { uid: me.uid, name: me.name, email: me.email }, createdAt: now,
      history: [{ at: now, by: me.name, what: 'Sent for approval to ' + approvers.map(function (a) { return a.name; }).join(', ') }],
    };
    const id = fsCreate_(COL, docObj);
    approvers.forEach(function (a) {
      note_(a.uid, 'Approval needed: ' + title, 'From ' + me.name + ' · ' + ref + ' · read the PDF and approve', '?tab=appr&appr=' + id);
      mail_(a.email, 'Approval needed: ' + title, card_({
        tone: 'amber', badge: 'APPROVAL NEEDED', hello: a.name,
        lead: '<b>' + esc_(me.name) + '</b> has sent a document for your approval.',
        rows: [['Document', title], ['Reference', ref], ['Sent on', ist_(now)], ['Approvers', approvers.map(function (x) { return x.name; }).join(', ')]],
        note: note, button: ['Open and approve', APP_URL + '?appr=' + id],
        after: 'In the app: read the PDF → Approve (or Reject). A one-time code will be sent to this email to confirm.' }));
    });
    return { id: id, ref: ref };
  },

  // ---- The PDF itself (only for Management, the approvers and the people it was shared with) ----
  file: function (b, me) {
    const d = load_(b.id);
    if (!(me.role === 'admin' || d.data.readers.indexOf(me.uid) >= 0)) throw new Error('You do not have access to this document.');
    const bytes = DriveApp.getFileById(d.data.fileId).getBlob().getBytes();
    const sha = hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes));
    return { b64: Utilities.base64Encode(bytes), name: d.data.fileName, intact: sha === d.data.sha256 };
  },

  // ---- One-time code to the approver's official email ----
  otp: function (b, me) {
    const d = load_(b.id), a = myTurn_(d.data, me);
    const cache = CacheService.getScriptCache(), nKey = 'n_' + b.id + '_' + me.uid;
    const n = Number(cache.get(nKey) || 0);
    if (n >= 5) throw new Error('Too many codes asked for. Please try again in an hour.');
    cache.put(nKey, String(n + 1), 3600);
    const code = String(100000 + Math.floor(Math.random() * 900000));
    cache.put('otp_' + b.id + '_' + me.uid, JSON.stringify({ h: hash_(code + me.uid), t: 0, d: b.decision === 'reject' ? 'reject' : 'approve' }), 600);
    mail_(a.email, code + ' is your code – ' + d.data.title, card_({
      tone: 'navy', badge: 'ONE-TIME CODE',
      lead: 'Your code to <b>' + (b.decision === 'reject' ? 'reject' : 'approve') + '</b> this document:',
      code: code,
      rows: [['Document', d.data.title], ['Reference', d.data.ref]],
      after: 'The code works once, for 10 minutes. Do not share it with anyone. If you did not ask for it, please tell the Vice Principal.' }));
    return { to: mask_(a.email) };
  },

  // ---- Approve or reject, with the code ----
  decide: function (b, me) {
    const d = load_(b.id), a = myTurn_(d.data, me);
    const cache = CacheService.getScriptCache(), key = 'otp_' + b.id + '_' + me.uid;
    const s = JSON.parse(cache.get(key) || 'null');
    if (!s) throw new Error('The code has expired. Please ask for a new code.');
    if (s.t >= 3) { cache.remove(key); throw new Error('Too many wrong codes. Please ask for a new code.'); }
    if (hash_(String(b.code || '').trim() + me.uid) !== s.h) {
      s.t++; cache.put(key, JSON.stringify(s), 600);
      throw new Error('Wrong code. ' + (3 - s.t) + ' tr' + (3 - s.t === 1 ? 'y' : 'ies') + ' left.');
    }
    cache.remove(key);
    const reason = String(b.reason || '').trim().slice(0, 500);
    if (s.d === 'reject' && reason.length < 3) throw new Error('Please write the reason for rejecting.');
    const now = new Date().toISOString();
    const data = d.data;
    data.decisions[me.uid] = { status: s.d === 'reject' ? 'rejected' : 'approved', at: now, email: a.email, by: a.name, reason: reason };
    if (s.d !== 'reject') { const sg = fsGet_('sigs/' + me.uid), png = sg && String(sg.data.png || ''); if (png && /^data:image\/png;base64,/.test(png) && png.length < 300000) data.decisions[me.uid].sig = png;
      const ds = img_('settings/apprSeal_D_' + me.uid); if (ds) data.decisions[me.uid].dseal = ds; }
    data.history.push({ at: now, by: a.name, what: (s.d === 'reject' ? 'Rejected' : 'Approved') + ' (code sent to ' + mask_(a.email) + ')' + (reason ? ' – ' + reason : '') });
    const all = data.approvers.every(function (x) { return data.decisions[x.uid] && data.decisions[x.uid].status === 'approved'; });
    if (s.d === 'reject') data.status = 'rejected';
    else if (all) {
      data.status = 'approved'; data.approvedAt = now;
      const cs = data.campusSeal || 'NONE';
      data.seals = (cs === 'BOTH' ? ['STAR', 'SMART'] : cs === 'NONE' ? [] : [cs]).map(function (k) { return img_('settings/apprSeal_' + k); }).filter(Boolean);
      data.history.push({ at: now, by: 'System', what: 'Approved by all: ' + data.approvers.map(function (x) { return x.name; }).join(', ') }); }
    fsPatch_(COL + '/' + b.id, { decisions: data.decisions, history: data.history, status: data.status, approvedAt: data.approvedAt || null, seals: data.seals || [] }, d.updateTime);
    // each decision: a bell notification to the sender (no email)
    const doneN = data.approvers.filter(function (x) { return (data.decisions[x.uid] || {}).status === 'approved'; }).length;
    if (data.status === 'pending' && data.createdBy && data.createdBy.uid !== me.uid)
      note_(data.createdBy.uid, a.name + ' approved: ' + data.title, doneN + ' of ' + data.approvers.length + ' approved · waiting for ' + data.approvers.filter(function (x) { return !data.decisions[x.uid]; }).map(function (x) { return x.name; }).join(', '), '?tab=appr&appr=' + b.id);
    if (data.status !== 'pending') {
      const ok = data.status === 'approved';
      const told = {};
      [data.createdBy].concat(data.approvers).forEach(function (x) { if (!x || !x.uid || told[x.uid]) return; told[x.uid] = 1;
        note_(x.uid, (ok ? 'Approved by everyone: ' : 'Rejected: ') + data.title, ok ? data.ref + ' · the stamped copy is ready – open it to download or share' : a.name + ' rejected it' + (reason ? ' · ' + reason : ''), '?tab=appr&appr=' + b.id); });
      if (!ok) mail_(data.createdBy.email, (ok ? 'Approved by all: ' : 'Rejected: ') + data.title, card_({
        tone: ok ? 'green' : 'red', badge: ok ? 'APPROVED BY EVERYONE' : 'REJECTED',
        lead: ok ? 'Everyone has approved this document.' : 'This document was rejected.',
        rows: [['Document', data.title], ['Reference', data.ref]].concat(data.approvers.map(function (x) { const y = data.decisions[x.uid] || {}; return [x.name, (y.status === 'approved' ? '✓ Approved' : y.status === 'rejected' ? '✗ Rejected' : '–') + (y.at ? ' · ' + ist_(y.at) : '')]; }))
          .concat(ok ? [] : [['Reason', reason]]),
        button: [ok ? 'Download the approved copy and share it' : 'Open in the app', APP_URL],
        after: ok ? 'Open Approvals & documents → Download approved copy, then "Choose who receives it".' : '' }));
    }
    return { status: data.status };
  },

  // ---- Fingerprint of the approved copy (the stamped PDF is made in the app; the first one made is recorded) ----
  copy: function (b, me) {
    const d = load_(b.id), data = d.data;
    if (['approved', 'shared'].indexOf(data.status) < 0) throw new Error('This document is not approved.');
    if (!(me.role === 'admin' || data.approvers.some(function (x) { return x.uid === me.uid; }))) throw new Error('Only Management or the approvers can do this.');
    const sha = String(b.sha || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('Bad fingerprint.');
    if (data.copySha) return { match: data.copySha === sha, copySha: data.copySha };
    const now = new Date().toISOString();
    data.history.push({ at: now, by: me.name, what: 'Approved copy made (' + Number(b.pages || 0) + ' pages, fingerprint ' + sha.slice(0, 12) + '…)' });
    fsPatch_(COL + '/' + b.id, { copySha: sha, copyPages: Number(b.pages) || 0, copyAt: now, history: data.history }, d.updateTime);
    return { match: true, copySha: sha };
  },

  // ---- Anyone (no login): check a reference number or a file's fingerprint ----
  verify: function (b) {
    const cache = CacheService.getScriptCache(), k = 'v_' + Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHHmm'), n = Number(cache.get(k) || 0);
    if (n > 60) throw new Error('Too many checks just now. Please try again in a minute.');
    cache.put(k, String(n + 1), 120);
    let x = null, match = null;
    const ref = String(b.ref || '').toUpperCase().trim(), sha = String(b.sha || '').toLowerCase().trim();
    const pm = ref.match(/^(EGS-\d{4}-\d{2}-[A-Z0-9]{3,12})[.\s/]+([A-Z0-9]{8})$/);
    if (pm) {
      const p = fsGet_('payslips/' + pm[1]);
      if (!p || p.data.code !== pm[2]) return { found: false, kind: 'payslip' };
      const d = p.data;
      return { found: true, kind: 'payslip', slip: d.slip, name: d.name, empId: d.empId, designation: d.designation, month: d.month, net: d.net, gross: d.gross, paidDays: d.paidDays, issuedAt: d.issuedAt };
    }
    if (ref) { if (!/^APR-\d{6}-[0-9A-F]{6}$/.test(ref)) throw new Error('Enter the reference number as printed.'); x = fsFind_('ref', ref); }
    else if (/^[0-9a-f]{64}$/.test(sha)) { x = fsFind_('copySha', sha); if (x) match = 'copy'; else { x = fsFind_('sha256', sha); if (x) match = 'original'; } }
    else throw new Error('Enter the reference number.');
    if (!x) return { found: false };
    const dec = x.decisions || {};
    return { found: true, match: match, ref: x.ref, title: x.title, status: x.status, approvedAt: x.approvedAt || null, pages: x.copyPages || null,
      approvers: (x.approvers || []).map(function (a) { const y = dec[a.uid] || {}; return { name: a.name, designation: a.designation || '', status: y.status || '', at: y.at || null }; }) };
  },

  // ---- Management shares an approved document with chosen people ----
  share: function (b, me) {
    mustAdmin_(me);
    const d = load_(b.id), data = d.data;
    if (['approved', 'shared'].indexOf(data.status) < 0) throw new Error('Only an approved document can be shared.');
    const uids = (b.uids || []).filter(function (x) { return typeof x === 'string' && x.length > 5; }).slice(0, 1000);
    if (!uids.length) throw new Error('Choose who should receive it.');
    const readers = data.readers.concat(uids).filter(function (x, i, a) { return a.indexOf(x) === i; });
    const now = new Date().toISOString();
    const shares = (data.shares || []).concat([{ at: now, by: me.name, groups: String(b.groups || '').slice(0, 300), count: uids.length }]);
    data.history.push({ at: now, by: me.name, what: 'Shared with ' + (b.groups || uids.length + ' people') });
    fsPatch_(COL + '/' + b.id, { readers: readers, shares: shares, status: 'shared', history: data.history }, d.updateTime);
    // a bell notification for each person who receives it now (in batches)
    const fresh = uids.filter(function (u) { return data.readers.indexOf(u) < 0 && u !== me.uid; });
    for (let i = 0; i < fresh.length; i += 200) {
      try { fsReq_('post', FS.slice(0, -1) + ':commit', { writes: fresh.slice(i, i + 200).map(function (u) { return { update: { name: FS.replace('https://firestore.googleapis.com/v1/', '') + 'notes/' + Utilities.getUuid().replace(/-/g, ''),
        fields: toFields_({ uid: u, title: 'New document: ' + data.title, body: 'Approved · ' + data.ref + ' · shared by ' + me.name, link: '?tab=appr&appr=' + b.id, tag: 'appr', at: now, read: false }) } }; }) }); } catch (e) { /* the bell is a convenience */ }
    }
    return { count: uids.length };
  },

  // ---- Management removes a test document completely (record + file) ----
  // ---- Class timetables for the app (from the "EGS Timetable System" sheet). Subjects and times only – never teacher names. ----
  ttsync: function (b, me) {
    const cur = fsGet_('timetable/Smart');
    const age = cur && cur.data.syncedAt ? Date.now() - Date.parse(cur.data.syncedAt) : 1e12;
    if (age < 6 * 3600 * 1000 && !(b.force && me.role === 'admin')) return { skipped: true };
    const out = ttBuild_();
    Object.keys(out).forEach(function (c) { fsPatch_('timetable/' + c, out[c]); });
    return { campuses: Object.keys(out), classes: Object.keys(out).map(function (c) { return Object.keys(out[c].classes).length; }) };
  },
  // ---- Staff letters from the EGS Letters system (Management only; no letter text, just the record and its PDF) ----
  // ---- A payslip gets a verification code; the QR on the payslip opens the app's Verify page ----
  payslipissue: function (b, me) {
    if (['admin', 'hr', 'accounts'].indexOf(me.role) < 0) throw new Error('Only HR, accounts or Management can do this.');
    const slip = String(b.slip || '').toUpperCase();
    if (!/^EGS-\d{4}-\d{2}-[A-Z0-9]{3,12}$/.test(slip)) throw new Error('Unknown payslip.');
    const net = Math.round(Number(b.net) || 0), old = fsGet_('payslips/' + slip);
    if (old && old.data.code && Number(old.data.net) === net && old.data.name === String(b.name || '')) return { code: old.data.code, slip: slip };
    const code = Utilities.getUuid().replace(/-/g, '').slice(0, 8).toUpperCase();
    const rec = { slip: slip, code: code, name: String(b.name || '').slice(0, 80), empId: String(b.empId || '').slice(0, 20), designation: String(b.designation || '').slice(0, 80), month: String(b.month || '').slice(0, 30),
      net: net, gross: Math.round(Number(b.gross) || 0), paidDays: Number(b.paidDays) || 0, issuedAt: new Date().toISOString(), issuedBy: me.name, replaced: old ? (old.data.code || '') : '' };
    fsReq_('patch', FS + 'payslips/' + slip, { fields: toFields_(rec) });
    return { code: code, slip: slip };
  },
  // ---- A parent (their own child only) or staff opens an uploaded document inside the app – no Google Drive permission needed ----
  docview: function (b, me) {
    const x = docOf_(b, me), f = DriveApp.getFileById(x.meta.fileId), bl = f.getBlob();
    if (bl.getBytes().length > 12 * 1024 * 1024) throw new Error('This file is too large to show here.');
    return { mime: bl.getContentType(), data: Utilities.base64Encode(bl.getBytes()), name: x.label };
  },
  // ---- Before the form is submitted, the parent can take a wrong file off; the file goes to the Drive bin ----
  docremove: function (b, me) {
    const x = docOf_(b, me), st = x.student;
    if (me.role === 'parent' && st.appSubmitted && !st.appUnlocked && !st.reuploadNote) throw new Error('The form is submitted. Please ask the school office to change a document.');
    try { DriveApp.getFileById(x.meta.fileId).setTrashed(true); } catch (e) { /* already gone */ }
    return { removed: b.docKey };
  },
  letters: function (b, me) {
    mustHr_(me);
    const r = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + LETTERS_SHEET + '/export?format=csv&gid=' + LETTERS_GID,
      { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('Could not read the letters (' + r.getResponseCode() + ').');
    const rows = Utilities.parseCsv(r.getContentText('UTF-8')), h = rows.shift().map(function (x) { return String(x).trim(); });
    const col = function (n) { return h.indexOf(n); }, keep = ['ID', 'Category', 'Ref No', 'Letter Date', 'Recipient', 'Subject', 'Status', 'PDF URL', 'Doc Type', 'Campus', 'Issued On', 'Verify Code'];
    const list = rows.filter(function (v) { return v[col('Category')] === 'Staff' || b.all; }).map(function (v) {
      const o = {}; keep.forEach(function (k) { o[k] = col(k) >= 0 ? String(v[col(k)] || '') : ''; }); return o;
    });
    return { letters: list };
  },
  remove: function (b, me) {
    mustAdmin_(me);
    const d = load_(b.id);
    // Only test documents, or documents that were withdrawn or rejected – never an approved one
    if (!/^TEST\b/i.test(d.data.title) && ['withdrawn', 'rejected'].indexOf(d.data.status) < 0) throw new Error('Only a withdrawn or rejected document can be deleted.');
    try { DriveApp.getFileById(d.data.fileId).setTrashed(true); } catch (e) { /* already gone */ }
    fsReq_('delete', FS + COL + '/' + b.id);
    return {};
  },

  // ---- Management withdraws a document that is still waiting ----
  withdraw: function (b, me) {
    mustAdmin_(me);
    const d = load_(b.id), data = d.data;
    if (data.status !== 'pending') throw new Error('Only a document that is still waiting can be withdrawn.');
    const now = new Date().toISOString();
    data.history.push({ at: now, by: me.name, what: 'Withdrawn' });
    fsPatch_(COL + '/' + b.id, { status: 'withdrawn', history: data.history }, d.updateTime);
    return {};
  },
};

// =====================================================================================================
// Joining (new staff). The Employee ID is the one key everywhere: Employee Master, Joining Details,
// Staff Documents, the app's staff list, letters, leave and payroll all find a person by it.
// Google Sheets stay the backend: the app writes rows here; nothing is matched by name.
// =====================================================================================================
const EMP_SHEET = '1lc5ZM3Qqhsau6n1onKzJ3w86Uj4HAIM7vjcB2_YC7Ns', EMP_TAB = 'Employee Master', EMP_DOCS_TAB = 'Staff Documents';
const DETAILS_SHEET = '1JeXws9E6wqTuoiG-LnyNxckinVhv8mittTOvkRXvkEo', DETAILS_TAB = 'Joining Details (app)';
const OB_DOCS = { photo: 'Passport Size Photo', ration: 'Ration Card', edu: 'Highest Educational Degree Certificate', prof: 'Highest Professional Degree Certificate',
  medical: 'Medical Fitness Certificate', aadhaar: 'Aadhar Card', residence: 'Proof of Residence', pan: 'PAN Card', bank: 'Bank Passbook', service: 'Service Certificate',
  payslip: 'Pay Slip / Salary Certificate (previous employer)', relieving: 'Relieving Letter (previous employer)', other: 'Other document' };
const OB_SECRET = { 'Aadhar Number': 1, 'PAN Number': 1, 'Bank - Account Number': 1 };   // kept in the Sheet; only the last 4 stay in the app

function mustHr_(me) { if (['admin', 'hr'].indexOf(me.role) < 0) throw new Error('Only HR or Management can do this.'); }
function lock_(fn) { const l = LockService.getScriptLock(); l.waitLock(30000); try { return fn(); } finally { l.releaseLock(); } }
function empSheet_() { return SpreadsheetApp.openById(EMP_SHEET).getSheetByName(EMP_TAB); }
// Find a column by its heading (exact first, then "starts with", ignoring case and spaces)
function colOf_(h, name) {
  const n = function (x) { return String(x).toLowerCase().replace(/\s+/g, ' ').trim(); }, t = n(name);
  let i = h.map(n).indexOf(t); if (i >= 0) return i;
  for (i = 0; i < h.length; i++) if (n(h[i]).indexOf(t) === 0) return i;
  return -1;
}
function rowOfId_(sh, h, id) {
  const c = colOf_(h, 'Employee ID'); if (c < 0) throw new Error('The sheet has no "Employee ID" column.');
  const last = sh.getLastRow(); if (last < 2) return -1;
  const v = sh.getRange(2, c + 1, last - 1, 1).getDisplayValues();
  for (let i = 0; i < v.length; i++) if (String(v[i][0]).trim().toUpperCase() === id) return i + 2;
  return -1;
}
// Writes the given columns of one person's row (found by Employee ID; a new row if absent). Never adds columns to a live sheet unless allowed.
function upsertById_(sh, id, obj, addCols) {
  let h = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0];
  if (addCols) { const miss = Object.keys(obj).filter(function (k) { return colOf_(h, k) < 0; }); if (miss.length) { sh.getRange(1, h.length + 1, 1, miss.length).setValues([miss]); h = h.concat(miss); } }
  let r = rowOfId_(sh, h, id); const isNew = r < 0;
  if (isNew) r = sh.getLastRow() + 1;
  Object.keys(obj).forEach(function (k) { const c = colOf_(h, k); if (c >= 0 && obj[k] !== undefined) sh.getRange(r, c + 1).setValue(obj[k]); });
  return { row: r, isNew: isNew };
}
// A value the sheet already uses (e.g. "Smart Campus"), so new rows match the old ones exactly
const SV_MEMO = {};
function sheetValue_(sh, col, re, fallback) {
  const mk = sh.getSheetId() + '|' + col + '|' + re + '|' + fallback; if (mk in SV_MEMO) return SV_MEMO[mk];
  return (SV_MEMO[mk] = sheetValue0_(sh, col, re, fallback));
}
function sheetValue0_(sh, col, re, fallback) {
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], c = colOf_(h, col); if (c < 0 || sh.getLastRow() < 2) return fallback;
  const v = sh.getRange(2, c + 1, sh.getLastRow() - 1, 1).getDisplayValues().map(function (x) { return String(x[0]).trim(); }).filter(function (x) { return re.test(x); });
  if (!v.length) return fallback; const n = {}; v.forEach(function (x) { n[x] = (n[x] || 0) + 1; });
  return Object.keys(n).sort(function (a, b) { return n[b] - n[a]; })[0];
}
const txt_ = function (v) { v = String(v == null ? '' : v).trim(); return /^\d{7,}$/.test(v) ? "'" + v : v; };   // long numbers stay exact (Aadhaar, account numbers)
const dt_ = function (iso) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : ''; };
function campusText_(sh, c) { return c === 'STAR' ? sheetValue_(sh, 'Campus', /star/i, 'Star Campus') : c === 'BOTH' ? sheetValue_(sh, 'Campus', /both/i, 'Both Campuses') : sheetValue_(sh, 'Campus', /smart/i, 'Smart Campus'); }
function listIds_(col) {
  const out = []; let pt = '';
  do { const j = fsReq_('get', FS + col + '?pageSize=300&mask.fieldPaths=empId' + (pt ? '&pageToken=' + pt : '')) || {}; (j.documents || []).forEach(function (d) { out.push(d.name.split('/').pop()); }); pt = j.nextPageToken || ''; } while (pt);
  return out;
}
function nextEmpId_() {
  const sh = empSheet_(), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], c = colOf_(h, 'Employee ID');
  const ids = sh.getRange(2, c + 1, Math.max(1, sh.getLastRow() - 1), 1).getDisplayValues().map(function (x) { return String(x[0]).trim().toUpperCase(); })
    .concat(listIds_('empIds'), listIds_('staff').map(function (x) { return x.toUpperCase(); }));
  let max = 0; ids.forEach(function (x) { const m = /^EGS(\d+)$/.exec(x); if (m) max = Math.max(max, Number(m[1])); });
  return 'EGS' + String(max + 1).padStart(3, '0');
}

Object.assign(ACTIONS, {
  // ---- HR gives a selected candidate the next free Employee ID (reserved at once, so it can never be given twice) ----
  empid: function (b, me) {
    mustHr_(me);
    const cand = String(b.cand || ''); if (!/^[\w-]{4,40}$/.test(cand)) throw new Error('Unknown candidate.');
    const c = fsGet_('candidates/' + cand); if (!c) throw new Error('Unknown candidate.');
    if (c.data.employeeId) return { id: c.data.employeeId };
    if (['Offer', 'Onboarding'].indexOf(c.data.stage) < 0) throw new Error('The Employee ID is given after the candidate is selected.');
    const bl = fsGet_('blacklist/' + String(c.data.phone || '').replace(/\D/g, '').slice(-10));
    if (bl) throw new Error('This mobile number is on the do-not-rehire list (' + (bl.data.name || '') + ': ' + (bl.data.reason || '') + '). No Employee ID can be given.');
    // already on the staff (same mobile)? Then they keep that Employee ID – never a second one
    const mob = String(c.data.phone || '').replace(/\D/g, '').slice(-10), same = mob.length === 10 ? staffAll_().filter(function (s) { return s.mobile === mob; }) : [];
    if (same.length === 1) { fsPatch_('candidates/' + cand, { employeeId: same[0].id, empIdAt: new Date().toISOString(), empIdNote: 'already on the staff' }); return { id: same[0].id, existing: same[0].name }; }
    if (same.length > 1) throw new Error('This mobile number belongs to ' + same.map(function (s) { return s.name + ' (' + s.id + ')'; }).join(' and ') + ' on the staff. Please sort that out first.');
    return lock_(function () {
      const id = nextEmpId_();
      fsReq_('post', FS + 'empIds?documentId=' + id, { fields: toFields_({ empId: id, name: c.data.name || '', cand: cand, by: me.name, at: new Date().toISOString() }) });
      fsPatch_('candidates/' + cand, { employeeId: id, empIdAt: new Date().toISOString() });
      return { id: id };
    });
  },
  // ---- Mark joined: the person's row goes into the Employee Master (the leave portal) with the same Employee ID ----
  objoin: function (b, me) {
    mustHr_(me);
    const cand = String(b.cand || ''), c = /^[\w-]{4,40}$/.test(cand) && fsGet_('candidates/' + cand); if (!c) throw new Error('Unknown candidate.');
    const x = c.data, id = String(x.employeeId || ''); if (!/^EGS\d{3,4}$/.test(id)) throw new Error('Give the Employee ID first.');
    return lock_(function () {
      const sh = empSheet_(), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], r = rowOfId_(sh, h, id);
      if (r > 0) { const nm = String(sh.getRange(r, colOf_(h, 'Employee Name') + 1).getDisplayValue()).trim(); if (nm && nm.toLowerCase() !== String(x.name).toLowerCase()) throw new Error(id + ' is already used for ' + nm + ' in the Employee Master. Please check.'); }
      const row = { 'Employee Name': String(x.name || '').toUpperCase(), 'Designation': x.position || '', 'Campus': campusText_(sh, x.campus), 'Department': b.department || '', 'Gender': b.gender || undefined,
        'Employee ID': id, 'Employment Status': sheetValue_(sh, 'Employment Status', /probation/i, 'Probation'), 'Email': x.email || '', 'Mobile Number': txt_(x.phone),
        'Date of Joining': dt_(b.joinedOn), 'Active Status': sheetValue_(sh, 'Active Status', /^active$/i, 'Active'), 'Added On': new Date(), 'Source': 'App – recruitment ' + cand };
      const out = upsertById_(sh, id, row, false);
      return { row: out.row, isNew: out.isNew };
    });
  },
  // ---- A personal joining-form link (for a new joiner, or for existing staff whose details are missing) ----
  oblink: function (b, me) {
    mustHr_(me);
    let who;
    if (b.cand) { const c = fsGet_('candidates/' + String(b.cand)); if (!c) throw new Error('Unknown candidate.'); if (!c.data.employeeId) throw new Error('Give the Employee ID first.');
      who = { empId: c.data.employeeId, cand: String(b.cand), name: c.data.name || '', mobile: c.data.phone || '', email: c.data.email || '', position: c.data.position || '', campus: c.data.campus || '', doj: c.data.joiningDate || '' };
    } else {
      const id = String(b.empId || '').toUpperCase(); if (!/^EGS\d{3,4}A?$/.test(id)) throw new Error('Unknown Employee ID.');
      const s = fsGet_('staff/' + id); if (!s) throw new Error(id + ' is not in the staff list.');
      who = { empId: id, cand: '', name: s.data.name || '', mobile: s.data.mobile || '', email: s.data.email || '', position: s.data.designation || '', campus: s.data.campus || '', doj: s.data.doj || '' };
    }
    const old = fsGet_('onboard/' + who.empId);
    if (old && old.data.token && !b.renew) return { token: old.data.token, empId: who.empId, status: old.data.status || 'sent' };
    const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    fsPatch_('onboard/' + who.empId, Object.assign({}, who, { token: token, tokenHash: hash_(token), status: old ? old.data.status || 'sent' : 'sent', sentBy: me.name, sentAt: new Date().toISOString(),
      expires: new Date(Date.now() + 45 * 864e5).toISOString() }));
    return { token: token, empId: who.empId, status: 'sent' };
  },
  // ---- The joiner opens their link ----
  obget: function (b) { const o = obOf_(b); return { me: obPublic_(o.data) }; },
  // ---- Save a step (draft), or submit the whole form ----
  obsave: function (b) {
    const o = obOf_(b), d = o.data; if (d.status === 'submitted' && !d.reopened) throw new Error('Your form is already submitted. Please contact HR to change anything.');
    const ans = Object.assign({}, d.answers || {}), inp = b.answers || {};
    Object.keys(inp).forEach(function (k) { if (/^[\w ()\/&%.,'-]{2,80}$/.test(k)) ans[k] = String(inp[k] == null ? '' : inp[k]).slice(0, 600); });
    const ch = { answers: ans, savedAt: new Date().toISOString(), status: d.status === 'submitted' ? 'submitted' : 'draft' };
    if (b.submit) {
      const need = ['Date of Birth', 'Gender', 'Blood Group', 'Contact Number', 'Emergency Contact Number', 'Present Residential Address', 'Permanent Address', 'Aadhar Number', 'PAN Number', 'Bank - Name (as per Bank Passbook)', 'Bank - Name of the Bank', 'Bank - Account Number', 'Bank - IFSC Code'];
      const miss = need.filter(function (k) { return !String(ans[k] || '').trim(); }); if (miss.length) throw new Error('Please fill in: ' + miss.join(', ') + '.');
      if (!/^\d{12}$/.test(String(ans['Aadhar Number']).replace(/\s/g, ''))) throw new Error('The Aadhaar number must have 12 digits.');
      if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(String(ans['PAN Number']).toUpperCase())) throw new Error('Please check the PAN number (e.g. ABCDE1234F).');
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(ans['Bank - IFSC Code']).toUpperCase())) throw new Error('Please check the IFSC code (11 characters, e.g. SBIN0001234).');
      if (!(d.docs || {}).photo || !(d.docs || {}).aadhaar || !(d.docs || {}).pan || !(d.docs || {}).bank) throw new Error('Please upload at least your photo, Aadhaar card, PAN card and bank passbook.');
      if (!b.declare) throw new Error('Please tick the declaration.');
      obToSheets_(d, ans);
      ch.status = 'submitted'; ch.submittedAt = new Date().toISOString(); ch.reopened = false;
      Object.keys(OB_SECRET).forEach(function (k) { const v = String(ans[k] || '').replace(/\s/g, ''); ans[k] = v ? '••••' + v.slice(-4) : ''; });
      ch.answers = ans;
      if (d.cand) { try { const c = fsGet_('candidates/' + d.cand), ob = Object.assign({}, (c && c.data.onboarding) || {}), t = new Date().toISOString().slice(0, 10);
        ['Certificates and ID copies collected', 'Photo, bank and PAN details'].forEach(function (k) { if (!ob[k]) ob[k] = t; });
        fsPatch_('candidates/' + d.cand, { onboarding: ob, joiningForm: 'Submitted ' + t }); } catch (e) { /* the ticks are a convenience */ } }
      hrNote_('Joining form submitted', d.name + ' (' + d.empId + ') filled in the joining form and documents.', d.empId);
    }
    fsPatch_('onboard/' + d.empId, ch);
    return { me: obPublic_(Object.assign({}, d, ch)) };
  },
  // ---- One document from the joiner (a photo or a PDF; the old one goes to the Drive bin) ----
  obupload: function (b) {
    const o = obOf_(b), d = o.data, key = String(b.key || ''); if (!OB_DOCS[key]) throw new Error('Unknown document.');
    if (d.status === 'submitted' && !d.reopened) throw new Error('Your form is already submitted. Please contact HR to change anything.');
    const mime = b.mime === 'application/pdf' ? 'application/pdf' : 'image/jpeg', bytes = Utilities.base64Decode(String(b.data || ''));
    if (bytes.length < 500) throw new Error('This file is empty.'); if (bytes.length > 6 * 1024 * 1024) throw new Error('This file is larger than 6 MB.');
    const docs = Object.assign({}, d.docs || {});
    if (docs[key] && docs[key].fileId) { try { DriveApp.getFileById(docs[key].fileId).setTrashed(true); } catch (e) { /* already gone */ } }
    const name = d.empId + ' – ' + OB_DOCS[key] + (mime === 'application/pdf' ? '.pdf' : '.jpg');
    const f = staffFolder_(d).createFile(Utilities.newBlob(bytes, mime, name));
    docs[key] = { fileId: f.getId(), name: name, size: bytes.length, type: mime === 'application/pdf' ? 'PDF' : 'Photo', at: new Date().toISOString() };
    fsPatch_('onboard/' + d.empId, { docs: docs, status: d.status === 'submitted' ? 'submitted' : 'draft', savedAt: new Date().toISOString() });
    return { me: obPublic_(Object.assign({}, d, { docs: docs })) };
  },
  // ---- See or take off a joining document: the joiner (by their link) or HR / Management ----
  obdoc: function (b) {
    let d;
    if (b.token) d = obOf_(b).data; else { const me = who_(b.idToken); mustHr_(me); const x = fsGet_('onboard/' + String(b.empId || '').toUpperCase()); if (!x) throw new Error('No joining form for this Employee ID.'); d = x.data; }
    const m = (d.docs || {})[String(b.key || '')]; if (!m) throw new Error('This document is not uploaded.');
    if (b.remove) {
      if (!b.token) throw new Error('Only the joiner can take a document off.');
      if (d.status === 'submitted' && !d.reopened) throw new Error('Your form is already submitted. Please contact HR to change anything.');
      try { DriveApp.getFileById(m.fileId).setTrashed(true); } catch (e) { /* already gone */ }
      const docs = Object.assign({}, d.docs); delete docs[b.key]; fsPatch_('onboard/' + d.empId, { docs: docs });
      return { me: obPublic_(Object.assign({}, d, { docs: docs })) };
    }
    const bl = DriveApp.getFileById(m.fileId).getBlob();
    return { mime: bl.getContentType(), data: Utilities.base64Encode(bl.getBytes()), name: m.name };
  },
  // ---- HR: status of every joining form; re-open one so the person can correct it ----
  oblist: function (b, me) {
    mustHr_(me);
    const out = []; let pt = '';
    do { const j = fsReq_('get', FS + 'onboard?pageSize=300' + (pt ? '&pageToken=' + pt : '')) || {};
      (j.documents || []).forEach(function (x) { const d = fromFields_(x.fields || {}); out.push({ empId: d.empId, cand: d.cand, name: d.name, mobile: d.mobile, position: d.position, campus: d.campus, status: d.status, sentAt: d.sentAt, savedAt: d.savedAt, submittedAt: d.submittedAt, token: d.token,
        docs: Object.keys(d.docs || {}), filled: Object.keys(d.answers || {}).filter(function (k) { return String(d.answers[k] || '').trim(); }).length }); });
      pt = j.nextPageToken || ''; } while (pt);
    return { list: out };
  },
  obreopen: function (b, me) {
    mustHr_(me); const id = String(b.empId || '').toUpperCase(), x = fsGet_('onboard/' + id); if (!x) throw new Error('No joining form for this Employee ID.');
    fsPatch_('onboard/' + id, { reopened: true, status: 'draft' }); return {};
  },
});
// ---- Old Google Form answers ("EGS Staff Details.") come in once, by Employee ID, so nobody fills twice ----
// Matching: the mobile number against the staff list (Employee Master), then the name. The old form's own codes are NOT used.
const OB_FORM_DOCS = [['Passport Size Photo', 'photo'], ['Ration Card', 'ration'], ['Highest Educational', 'edu'], ['Highest Professional', 'prof'], ['Medical Fitness', 'medical'], ['Aadhar Card', 'aadhaar'],
  ['Proof of Residence', 'residence'], ['PAN Card', 'pan'], ['Bank Passbook', 'bank'], ['Service Certificate', 'service'], ['Pay Slip', 'payslip'], ['Relieving Letter', 'relieving']];
function staffAll_() {
  const out = []; let pt = '';
  do { const j = fsReq_('get', FS + 'staff?pageSize=300' + (pt ? '&pageToken=' + pt : '')) || {}; (j.documents || []).forEach(function (d) { const x = fromFields_(d.fields || {}); out.push({ id: d.name.split('/').pop().toUpperCase(), name: x.name || '', mobile: String(x.mobile || '').replace(/\D/g, '').slice(-10), active: x.active !== false }); }); pt = j.nextPageToken || ''; } while (pt);
  return out;
}
const nm_ = function (v) { return String(v || '').toUpperCase().replace(/\b(MR|MRS|MS|DR|MISS)\b\.?/g, ' ').replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(function (t) { return t.length > 1; }).sort().join(' '); };
// the old form's headings → the same names the app's joining form uses (one column each in the sheet, no near-duplicates)
function obKey_(k) {
  k = String(k).trim();
  let m = /^(Any Physical Disability|Any Serious Illness)/.exec(k); if (m) return m[1];
  m = /^(Professional \d) - Qualification/.exec(k); if (m) return m[1] + ' - Qualification (B.Ed/M.Phil/Diploma)';
  m = /^(Experience \d) - Institution/.exec(k); if (m) return m[1] + ' - Institution/Company Name & Contact';
  return k.replace(/[^\w ()\/&%.,'-]/g, '').slice(0, 80);
}
function formRows_() {
  const sh = SpreadsheetApp.openById(DETAILS_SHEET).getSheetByName('Form Responses 1'), v = sh.getDataRange().getDisplayValues(), h = v.shift().map(function (x) { return String(x).trim(); });
  return { h: h, rows: v.map(function (r, i) { return { row: i + 2, r: r }; }).filter(function (x) { return x.r.some(function (c) { return String(c).trim(); }); }) };
}
function formMatch_(F, staff) {
  const col = function (k) { return F.h.findIndex(function (x) { return x.indexOf(k) === 0; }); }, cN = col('Employee Name'), cM = col('Contact Number'), cT = col('Timestamp');
  return F.rows.map(function (x) {
    const name = String(x.r[cN] || '').trim(), mob = String(x.r[cM] || '').replace(/\D/g, '').slice(-10);
    let hit = mob.length === 10 ? staff.filter(function (s) { return s.mobile === mob; }) : [], how = 'mobile';
    if (hit.length !== 1) { const n = nm_(name); const byName = staff.filter(function (s) { return n && nm_(s.name) === n; }); if (byName.length === 1) { hit = byName; how = 'name'; } else if (!hit.length) { const tk = n.split(' '); hit = staff.filter(function (s) { const z = nm_(s.name).split(' '); return tk.length && (tk.every(function (t) { return z.indexOf(t) >= 0; }) || z.every(function (t) { return tk.indexOf(t) >= 0; })); }); how = 'name (part)'; } }
    const docs = OB_FORM_DOCS.filter(function (d) { const c = col(d[0]); return c >= 0 && /drive\.google|id=/.test(x.r[c]); }).length;
    return { row: x.row, at: x.r[cT], name: name, mob: mob ? '••' + mob.slice(-4) : '', empId: hit.length === 1 ? hit[0].id : '', staffName: hit.length === 1 ? hit[0].name : '', how: hit.length === 1 ? how : hit.length ? 'several: ' + hit.map(function (s) { return s.id; }).join(', ') : 'no match', docs: docs };
  });
}
Object.assign(ACTIONS, {
  // preview: which old answer belongs to whom (nothing is written)
  obformcheck: function (b, me) {
    mustAdmin_(me);
    const staff = staffAll_(), list = formMatch_(formRows_(), staff), have = [];
    let pt = ''; do { const j = fsReq_('get', FS + 'onboard?pageSize=300&mask.fieldPaths=status' + (pt ? '&pageToken=' + pt : '')) || {}; (j.documents || []).forEach(function (d) { if ((fromFields_(d.fields || {}).status) === 'submitted') have.push(d.name.split('/').pop().toUpperCase()); }); pt = j.nextPageToken || ''; } while (pt);   // a draft or a test is replaced
    list.forEach(function (x) { x.already = !!(x.empId && have.indexOf(x.empId) >= 0); });
    const dup = {}; list.forEach(function (x) { if (x.empId) dup[x.empId] = (dup[x.empId] || 0) + 1; }); list.forEach(function (x) { x.twice = x.empId && dup[x.empId] > 1; });
    return { list: list, staff: staff.length };
  },
  // bring in the confirmed rows: { row: empId } – a few at a time (Drive look-ups take time)
  obformimport: function (b, me) {
    mustAdmin_(me);
    const pick = b.pick || {}, F = formRows_(), staff = staffAll_(), out = [];
    const col = function (k) { return F.h.findIndex(function (x) { return x.indexOf(k) === 0; }); };
    Object.keys(pick).slice(0, 6).forEach(function (rowNo) {
      const x = F.rows.filter(function (y) { return String(y.row) === String(rowNo); })[0], id = String(pick[rowNo] || '').toUpperCase(), st = staff.filter(function (s) { return s.id === id; })[0];
      if (!x || !st) { out.push({ row: rowNo, error: 'not found' }); return; }
      const ans = {}; F.h.forEach(function (k, i) { const v = String(x.r[i] || '').trim(); if (!v || /^(Timestamp|Email Address|Employee Name|Declaration|Date of Submission)/.test(k) || OB_FORM_DOCS.some(function (d) { return k.indexOf(d[0]) === 0; }) || /Letter Link/.test(k)) return; ans[obKey_(k)] = v.slice(0, 600); });
      const docs = {}, seen = {};
      OB_FORM_DOCS.forEach(function (d) { F.h.forEach(function (k, i) { if (k.indexOf(d[0]) !== 0) return; String(x.r[i] || '').split(/[,\s]+/).forEach(function (u) {
        const m = /[?&]id=([\w-]{20,})|\/d\/([\w-]{20,})/.exec(u); if (!m) return; const fid = m[1] || m[2]; if (seen[fid]) return; seen[fid] = 1;
        let key = docs[d[1]] ? (docs.other ? null : 'other') : d[1]; if (!key) return;
        try { const f = DriveApp.getFileById(fid); docs[key] = { fileId: fid, name: f.getName(), size: f.getSize(), type: /pdf/i.test(f.getMimeType()) ? 'PDF' : 'Photo', at: new Date().toISOString() }; } catch (e) { /* file not reachable */ }
      }); }); });
      const d = { empId: id, cand: '', name: st.name, mobile: st.mobile, docs: docs };
      obToSheets_(d, ans, true);
      Object.keys(OB_SECRET).forEach(function (k) { Object.keys(ans).forEach(function (a) { if (a.indexOf(k) === 0) { const v = String(ans[a]).replace(/\s/g, ''); ans[a] = v ? '••••' + v.slice(-4) : ''; } }); });
      fsPatch_('onboard/' + id, Object.assign(d, { token: '', tokenHash: '', reopened: false, answers: ans, status: 'submitted', submittedAt: new Date().toISOString(), source: 'Google Form row ' + rowNo + ' (' + x.r[col('Timestamp')] + ')', importedBy: me.name }));
      out.push({ row: rowNo, empId: id, docs: Object.keys(docs).length });
    });
    return { done: out };
  },
});
// ---- Staff & logins → Employee Master: one person, one row, by Employee ID. Every change is logged in the HR Change Log. ----
const EMP_MAP = [['name', 'Employee Name'], ['designation', 'Designation'], ['gender', 'Gender'], ['campus', 'Campus'], ['department', 'Department'], ['mobile', 'Mobile Number'], ['email', 'Email'], ['doj', 'Date of Joining'], ['empType', 'Employment Status'], ['active', 'Active Status']];
function empWant_(sh, x) {
  const w = {};
  if (x.name !== undefined) w['Employee Name'] = String(x.name || '').trim();
  ['designation', 'gender'].forEach(function (k) { if (x[k] !== undefined) w[EMP_MAP.filter(function (m) { return m[0] === k; })[0][1]] = String(x[k] || '').trim(); });
  // the sheet allows only these departments (data validation); "Management" stays in the app only
  if (['Teaching', 'Non Teaching', 'Arabic'].indexOf(String(x.department || '')) >= 0) w['Department'] = x.department;
  // a school address (@eliteglobalschools.com) is the Official Email; any other is the personal Email
  if (x.email) { const e = String(x.email).trim(); w[e.toLowerCase().slice(-DOMAIN.length) === DOMAIN ? 'Official Email' : 'Email'] = e; }
  if (x.campus) w['Campus'] = campusText_(sh, x.campus);
  if (x.mobile) w['Mobile Number'] = String(x.mobile).replace(/\D/g, '').slice(-10);
  if (x.doj) w['Date of Joining'] = String(x.doj).slice(0, 10);
  if (x.empType) w['Employment Status'] = sheetValue_(sh, 'Employment Status', new RegExp('^' + String(x.empType).replace(/\W/g, '.') + '$', 'i'), x.empType);
  if (x.active !== undefined) w['Active Status'] = x.active === false ? sheetValue_(sh, 'Active Status', /^(left|inactive|exited|resigned)$/i, 'Left') : sheetValue_(sh, 'Active Status', /^active$/i, 'Active');
  return w;
}
const same_ = function (a, b, k) {
  a = String(a == null ? '' : a).trim(); b = String(b == null ? '' : b).trim();
  if (k === 'Mobile Number') return a.replace(/\D/g, '').slice(-10) === b.replace(/\D/g, '').slice(-10);
  if (/Date|Last Working/.test(k)) {   // the sheet may show 24-Dec-2026, 24/12/2026 or 2026-12-24 – same day, no rewrite
    const MO = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    const d = function (v) { let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v); if (m) return m[1] + m[2] + m[3];
      m = /^(\d{1,2})[\s\/-]([A-Za-z]{3})[A-Za-z]*[\s\/-](\d{4})$/.exec(v); if (m && MO[m[2].toLowerCase()]) return m[3] + ('0' + MO[m[2].toLowerCase()]).slice(-2) + ('0' + m[1]).slice(-2);
      m = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec(v); return m ? m[3] + ('0' + m[2]).slice(-2) + ('0' + m[1]).slice(-2) : v; };
    return d(a) === d(b);
  }
  return a.toLowerCase().replace(/\s+/g, ' ') === b.toLowerCase().replace(/\s+/g, ' ');
};
function empRow_(sh, h, id) { const r = rowOfId_(sh, h, id); return r < 0 ? null : { r: r, v: sh.getRange(r, 1, 1, h.length).getDisplayValues()[0] }; }
Object.assign(ACTIONS, {
  empsync: function (b, me) {
    mustHr_(me);
    const id = String(b.empId || '').toUpperCase(); if (!/^EGS\d{3,4}A?$/.test(id)) return { skipped: 'no Employee ID' };
    const x = b.staff || {};
    return lock_(function () {
      const sh = empSheet_(), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], cur = empRow_(sh, h, id);
      if (!cur) return { skipped: id + ' is not in the Employee Master' };
      const want = empWant_(sh, x), put = {}, log = [];
      Object.keys(want).forEach(function (k) { const c = colOf_(h, k); if (c < 0 || want[k] === '') return; if (!same_(cur.v[c], want[k], k)) { log.push([k, cur.v[c], want[k]]); put[k] = k === 'Date of Joining' ? dt_(want[k]) : k === 'Mobile Number' ? txt_(want[k]) : want[k]; } });
      if (x.active === false && b.left) { const L = b.left;
        [['Date of Leaving', dt_(L.date)], ['Last Working', dt_(L.date)], ['Exit Type', L.type || ''], ['Exit Reason', L.reason || '']].forEach(function (p) { const c = colOf_(h, p[0]); if (c >= 0 && !same_(cur.v[c], L[p[0] === 'Exit Type' ? 'type' : p[0] === 'Exit Reason' ? 'reason' : 'date'] || '', p[0])) { log.push([p[0], cur.v[c], p[1] instanceof Date ? L.date : p[1]]); put[p[0]] = p[1]; } }); }
      if (!log.length) return { changed: [] };
      upsertById_(sh, id, put, false);
      const lg = SpreadsheetApp.openById(EMP_SHEET).getSheetByName('HR Change Log');
      if (lg) { const lh = lg.getRange(1, 1, 1, lg.getLastColumn()).getValues()[0], nm = cur.v[colOf_(h, 'Employee Name')];
        log.forEach(function (l) { const r = {}; r[colOf_(lh, 'Changed On')] = new Date(); r[colOf_(lh, 'Changed By')] = me.name; r[colOf_(lh, 'Employee ID')] = id; r[colOf_(lh, 'Employee Name')] = nm; r[colOf_(lh, 'Field')] = l[0]; r[colOf_(lh, 'From')] = l[1]; r[colOf_(lh, 'To')] = l[2];
          r[colOf_(lh, 'Effective Date')] = (b.left && /Leaving|Active|Last|Exit/.test(l[0]) && b.left.date) || new Date().toISOString().slice(0, 10); r[colOf_(lh, 'Note')] = 'From the app (Staff & logins)' + (b.left && b.left.reason && /Active/.test(l[0]) ? ' – ' + b.left.reason : '');
          lg.appendRow(lh.map(function (x, i) { return r[i] === undefined ? '' : r[i]; })); }); }
      return { changed: log.map(function (l) { return l[0]; }) };
    });
  },
  // every person whose app record and Employee Master row disagree (nothing is written)
  empdiff: function (b, me) {
    mustHr_(me);
    const sh = empSheet_(), all = sh.getDataRange().getDisplayValues(), h = all.shift(), cI = colOf_(h, 'Employee ID'), out = [];
    const rows = {}; all.forEach(function (v) { rows[String(v[cI]).trim().toUpperCase()] = v; });
    let pt = ''; do { const j = fsReq_('get', FS + 'staff?pageSize=300' + (pt ? '&pageToken=' + pt : '')) || {};
      (j.documents || []).forEach(function (d) { const x = fromFields_(d.fields || {}), id = String(x.empId || d.name.split('/').pop()).toUpperCase();
        if (!/^EGS\d{3,4}A?$/.test(id)) return; const v = rows[id]; if (!v) { out.push({ empId: id, name: x.name, diff: [['Employee Master', '', 'not in the sheet']] }); return; }
        const want = empWant_(sh, x), diff = [];
        Object.keys(want).forEach(function (k) { const c = colOf_(h, k); if (c >= 0 && want[k] !== '' && !same_(v[c], want[k], k)) diff.push([k, v[c], want[k]]); });
        if (diff.length) out.push({ empId: id, name: x.name, appMaster: !!x.appMaster, diff: diff }); });
      pt = j.nextPageToken || ''; } while (pt);
    return { list: out };
  },
});
// =====================================================================================================
// One person's complete history (HR / Management): everything about a staff member, by Employee ID.
// Leave: the Leave Portal (all statuses) + the old Google Form log (Jul–Sep 2026). Pay: payroll master,
// every payroll line, payslips and the HR team's CTC sheet. Plus retention, HR changes and documents.
// =====================================================================================================
const OLD_LEAVE_SHEET = '1aBbXqI9Pmh6w2B66fw8H8a_-i1sv-ntON09k4vuWILs', CTC_SHEET = '1DpOFu1j56PYIDOGWCUtX8x7s1WWenLljKvNL9ejhJKQ';
function tab_(ssId, name, headerRowHint) {
  try {
    const sh = SpreadsheetApp.openById(ssId).getSheetByName(name); if (!sh || sh.getLastRow() < 2) return { h: [], rows: [] };
    const v = sh.getDataRange().getValues(); let hi = 0;
    if (headerRowHint) hi = v.findIndex(function (r) { return r.some(function (c) { return String(c).trim() === headerRowHint; }); });
    if (hi < 0) hi = 0;
    return { h: v[hi].map(function (x) { return String(x).trim(); }), rows: v.slice(hi + 1) };
  } catch (e) { return { h: [], rows: [], error: e.message }; }
}
const iso_ = function (d) { if (!d) return ''; if (Object.prototype.toString.call(d) === '[object Date]') return isNaN(d) ? '' : Utilities.formatDate(d, 'Asia/Kolkata', 'yyyy-MM-dd'); const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d)); return m ? m[0] : String(d).slice(0, 10); };
const val_ = function (v) { return Object.prototype.toString.call(v) === '[object Date]' ? iso_(v) : v; };
function pick_(T, r, keys) { const o = {}; keys.forEach(function (k) { const i = T.h.indexOf(k); if (i >= 0) o[k] = val_(r[i]); }); return o; }

Object.assign(ACTIONS, {
  staffhist: function (b, me) {
    mustHr_(me);
    const id = String(b.empId || '').toUpperCase(); if (!/^EGS\d{3,4}A?$/.test(id)) throw new Error('Unknown Employee ID.');
    const EM = SpreadsheetApp.openById(EMP_SHEET);
    const E = tab_(EMP_SHEET, EMP_TAB), ei = E.h.indexOf('Employee ID'), row = E.rows.filter(function (r) { return String(r[ei]).trim().toUpperCase() === id; })[0];
    if (!row) throw new Error(id + ' is not in the Employee Master.');
    const g = function (k) { const i = colOf_(E.h, k); return i >= 0 ? val_(row[i]) : ''; };
    const name = String(g('Employee Name')).trim(), lname = name.toLowerCase(), emails = [g('Email'), g('Official Email')].map(function (x) { return String(x || '').trim().toLowerCase(); }).filter(Boolean);
    const mask = function (v) { v = String(v || '').replace(/\s/g, ''); return v ? '••••' + v.slice(-4) : ''; };
    const person = { id: id, name: name, designation: g('Designation'), campus: g('Campus'), department: g('Department'), gender: g('Gender'), status: g('Employment Status'), active: g('Active Status') || 'Active',
      mobile: g('Mobile Number'), email: g('Email'), officialEmail: g('Official Email'), joined: g('Date of Joining'), left: g('Date of Leaving'), exitType: g('Exit Type'), exitReason: g('Exit Reason'),
      openingCl: g('Opening CL Used'), openingSl: g('Opening SL Used'), openingPerm: g('Opening Permission Hours'), aadhaar: mask(g('Aadhar No')), pan: mask(g('PAN No')), bank: g('Bank Name'), account: mask(g('Account Number')) };

    // leave – the portal (every status) …
    const L = tab_(EMP_SHEET, 'Leave Log'), li = function (k) { return L.h.indexOf(k); };
    const leave = L.rows.filter(function (r) { const eid = li('Employee ID') >= 0 ? String(r[li('Employee ID')]).trim().toUpperCase() : ''; return eid ? eid === id : String(r[li('Employee Name')]).trim().toLowerCase() === lname; })
      .map(function (r) { const o = pick_(L, r, ['Leave Type', 'Duration', 'From Date', 'To Date', 'From Time', 'To Time', 'Days Requested', 'Permission Hours', 'Reason', 'Status', 'Compliance Flag', 'Rejection Reason', 'Decided By', 'Revoke Status', 'Document Status', 'Timestamp']);
        return { src: 'Leave Portal', type: o['Leave Type'], duration: o['Duration'], from: iso_(o['From Date']), to: iso_(o['To Date']), time: o['From Time'] ? o['From Time'] + '–' + o['To Time'] : '', days: Number(o['Days Requested']) || 0, hours: Number(o['Permission Hours']) || 0,
          reason: o['Reason'], status: o['Revoke Status'] === 'Revoked' ? 'Revoked' : o['Status'], lop: /LOP/.test(String(o['Compliance Flag'] || '')), flag: o['Compliance Flag'], note: o['Rejection Reason'] || '', by: o['Decided By'], doc: o['Document Status'], sent: iso_(o['Timestamp']) }; });
    // … and the old Google Form log (before the portal)
    const O = tab_(OLD_LEAVE_SHEET, 'Form responses 1'), oi = function (k) { return O.h.findIndex(function (x) { return x.toLowerCase().indexOf(k) === 0; }); };
    O.rows.forEach(function (r) {
      const nm = String(r[oi('name')] || '').trim().toLowerCase(), em = String(r[oi('email')] || '').trim().toLowerCase();
      if (!(nm === lname || (em && emails.indexOf(em) >= 0))) return;
      const f = iso_(r[oi('from date')]), t = iso_(r[oi('to date')]) || f;
      const days = f && t ? Math.round((new Date(t) - new Date(f)) / 864e5) + 1 : 1;
      leave.push({ src: 'Old leave form', type: String(r[oi('leave type')] || ''), from: f, to: t, days: days, hours: 0, reason: String(r[oi('reason')] || ''), status: String(r[oi('status')] || '') || 'Recorded', note: String(r[oi('remarks')] || ''), by: String(r[oi('approved by')] || ''), sent: iso_(r[oi('timestamp')]) });
    });
    leave.sort(function (a, b) { return String(b.from).localeCompare(String(a.from)); });

    // pay
    const PM = tab_(EMP_SHEET, 'Payroll Master'), pmr = PM.rows.filter(function (r) { return String(r[PM.h.indexOf('Employee ID')]).trim().toUpperCase() === id; })[0];
    const master = pmr ? pick_(PM, pmr, ['Gross Salary', 'PF Applicable', 'ESI Applicable', 'Payment Mode', 'CBSE Status', 'Reduced From', 'Updated By', 'Updated On']) : null;
    const ym_ = function (v) { return Object.prototype.toString.call(v) === '[object Date]' ? Utilities.formatDate(v, 'Asia/Kolkata', 'yyyy-MM') : String(v || '').trim().slice(0, 7); };   // "2026-12" may be stored as a date
    const RU = tab_(EMP_SHEET, 'Payroll Runs'), runs = {}; RU.rows.forEach(function (r) { runs[ym_(r[0])] = pick_(RU, r, ['Month', 'Status', 'Approved By', 'Sent On']); });
    const PL = tab_(EMP_SHEET, 'Payroll Lines'), seen = {};
    const pay = PL.rows.filter(function (r) { return String(r[PL.h.indexOf('Employee ID')]).trim().toUpperCase() === id; }).map(function (r) {
      const o = pick_(PL, r, ['Run ID', 'Gross', 'Month Days', 'Paid Days', 'LOP Days', 'Late Days Deduction', 'Total Earnings', 'PF', 'ESI', 'Salary Advance', 'Other Deduction', 'Total Deductions', 'Net Pay', 'Employer PF', 'Employer ESI', 'CTC Monthly', 'Remarks']);
      const rid = ym_(PL.rows.length && r[PL.h.indexOf('Run ID')]), run = runs[rid] || {}; o['Run ID'] = rid; o.month = /^\d{4}-\d{2}$/.test(rid) ? rid : (ym_(run['Month']) || rid); o.runStatus = run['Status'] || ''; return o;
    }).filter(function (o) { const k = o.month + '|' + o['Run ID']; if (seen[k]) return false; seen[k] = 1; return true; })   // repeated lines (e.g. October) counted once
      .sort(function (a, b) { return String(b.month).localeCompare(String(a.month)); });
    const PR = tab_(EMP_SHEET, 'Payslip Register');
    const slips = PR.rows.filter(function (r) { return String(r[PR.h.indexOf('Employee ID')]).trim().toUpperCase() === id; }).map(function (r) { return pick_(PR, r, ['Slip No', 'Month', 'Net Pay', 'Paid Days', 'Issued On', 'Status']); });
    let ctc = null;
    const C = tab_(CTC_SHEET, 'CTC 2026-2027', 'EMP ID');
    if (C.h.length) { const ci = C.h.indexOf('EMP ID'), cr = C.rows.filter(function (r) { return String(r[ci]).trim().toUpperCase() === id; })[0];
      if (cr) { const at = function (k, off) { const i = C.h.indexOf(k); const v = i >= 0 ? cr[i + (off || 0)] : null; return typeof v === 'number' ? v : null; };
        ctc = { currentSalary: at('2026-2027'), grossMonthly: at('GROSS SALARY'), grossAnnual: at('GROSS SALARY', 1), takeHome: at('Take Home Salary'), employerPf: at('Employer contribution'), employerEsi: at('Employer contribution', 1),
          monthly: at('MONTHLY CTC'), annual: at('ANNUAL CTC'), designation: String(cr[C.h.indexOf('Promotion/Designation')] || '') }; } }

    // retention, HR changes, documents
    const RR = tab_(EMP_SHEET, 'Retention Responses'), RT = tab_(EMP_SHEET, 'Retention Rounds'), rt = {}; RT.rows.forEach(function (r) { rt[String(r[0])] = String(r[RT.h.indexOf('Title')] || r[0]); });
    const retention = RR.rows.filter(function (r) { return String(r[RR.h.indexOf('Employee ID')]).trim().toUpperCase() === id; }).map(function (r) { const o = pick_(RR, r, ['Round ID', 'Willing to Continue', 'Reasons', 'Other Reason', 'What Could Change Your Mind', 'Expectations', 'How Long', 'Submitted On', 'Retention Status', 'Management Decision', 'Decision Date', 'Remarks', 'Reviewed By']); o.round = rt[o['Round ID']] || o['Round ID']; return o; });
    const HC = tab_(EMP_SHEET, 'HR Change Log');
    const changes = HC.rows.filter(function (r) { return String(r[HC.h.indexOf('Employee ID')]).trim().toUpperCase() === id; }).map(function (r) { return pick_(HC, r, ['Changed On', 'Changed By', 'Field', 'From', 'To', 'Effective Date', 'Note']); }).reverse();
    const SD = tab_(EMP_SHEET, EMP_DOCS_TAB);
    const docs = SD.rows.filter(function (r) { return String(r[SD.h.indexOf('Employee ID')]).trim().toUpperCase() === id; }).map(function (r) { return pick_(SD, r, ['Doc ID', 'Type', 'File Name', 'File ID', 'Letter Date', 'Added By', 'Added On']); });

    // recruitment and joining (from the app)
    let cand = null, onboard = null;
    try { const j = fsReq_('post', FS.slice(0, -1) + ':runQuery', { structuredQuery: { from: [{ collectionId: 'candidates' }], where: { fieldFilter: { field: { fieldPath: 'employeeId' }, op: 'EQUAL', value: { stringValue: id } } }, limit: 1 } });
      const hit = (j || []).filter(function (x) { return x.document; })[0]; if (hit) { const d = fromFields_(hit.document.fields || {}); cand = { id: hit.document.name.split('/').pop(), no: d.no, position: d.position, stage: d.stage, decision: d.decision, directHire: !!d.directHire, rounds: d.rounds || [], onboarding: d.onboarding || {}, joinedOn: d.joinedOn || '', offeredSalary: d.offeredSalary || d.salary || '' }; } } catch (e) { /* none */ }
    try { const o = fsGet_('onboard/' + id); if (o) onboard = { status: o.data.status, submittedAt: o.data.submittedAt || '', source: o.data.source || 'App joining form', docs: Object.keys(o.data.docs || {}), answers: Object.keys(o.data.answers || {}).filter(function (k) { return String(o.data.answers[k] || '').trim(); }).length }; } catch (e) { /* none */ }

    return { person: person, leave: leave, pay: pay, slips: slips, master: master, ctc: ctc, retention: retention, changes: changes, docs: docs, cand: cand, onboard: onboard, sources: { oldLeave: O.error || 'ok', ctc: C.error || (C.h.length ? 'ok' : 'not found') } };
  },
});
function obOf_(b) {
  const t = String(b.token || ''); if (!/^[a-f0-9]{40}$/.test(t)) throw new Error('This link is not valid. Please ask HR for a new one.');
  const j = fsReq_('post', FS.slice(0, -1) + ':runQuery', { structuredQuery: { from: [{ collectionId: 'onboard' }], where: { fieldFilter: { field: { fieldPath: 'tokenHash' }, op: 'EQUAL', value: { stringValue: hash_(t) } } }, limit: 1 } });
  const hit = (j || []).filter(function (r) { return r.document; })[0];
  if (!hit) throw new Error('This link is not valid any more. Please ask HR for a new one.');
  const d = fromFields_(hit.document.fields || {});
  if (d.token !== t) throw new Error('This link is not valid any more. Please ask HR for a new one.');
  if (d.status !== 'submitted' && d.expires && Date.parse(d.expires) < Date.now()) throw new Error('This link has expired. Please ask HR for a new one.');
  return { data: d };
}
function obPublic_(d) {
  const docs = {}; Object.keys(d.docs || {}).forEach(function (k) { const m = d.docs[k]; docs[k] = { name: m.name, type: m.type, size: m.size, at: m.at }; });
  return { empId: d.empId, name: d.name, mobile: d.mobile, email: d.email, position: d.position, campus: d.campus, doj: d.doj, status: d.status || 'sent', submittedAt: d.submittedAt || '', reopened: !!d.reopened, answers: d.answers || {}, docs: docs };
}
// The person's own Drive folder: "EGS Staff Files / EGS114 – NAME"
function staffFolder_(d) {
  const P = PropertiesService.getScriptProperties(); let root;
  try { root = DriveApp.getFolderById(P.getProperty('STAFF_FOLDER')); } catch (e) { root = DriveApp.createFolder('EGS Staff Files (do not edit)'); P.setProperty('STAFF_FOLDER', root.getId()); }
  const name = d.empId + ' – ' + String(d.name || '').toUpperCase(), it = root.getFolders();
  while (it.hasNext()) { const f = it.next(); if (f.getName().indexOf(d.empId + ' ') === 0) { if (f.getName() !== name) f.setName(name); return f; } }
  return root.createFolder(name);
}
// On submit: one row in "Joining Details (app)", the matching Employee Master columns, and each document in Staff Documents – all by Employee ID
function obToSheets_(d, ans, onlyBlank) {
  lock_(function () {
    const ds = SpreadsheetApp.openById(DETAILS_SHEET); let tab = ds.getSheetByName(DETAILS_TAB);
    if (!tab) { tab = ds.insertSheet(DETAILS_TAB); tab.getRange(1, 1, 1, 4).setValues([['Employee ID', 'Employee Name', 'Candidate No', 'Submitted On']]); tab.setFrozenRows(1); }
    const row = { 'Employee ID': d.empId, 'Employee Name': String(d.name || '').toUpperCase(), 'Candidate No': d.cand || '', 'Submitted On': new Date() };
    Object.keys(ans).forEach(function (k) { row[k] = txt_(ans[k]); });
    Object.keys(OB_DOCS).forEach(function (k) { row['Doc – ' + OB_DOCS[k]] = (d.docs || {})[k] ? 'https://drive.google.com/file/d/' + d.docs[k].fileId + '/view' : ''; });
    upsertById_(tab, d.empId, row, true);

    const sh = empSheet_(), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const er = rowOfId_(sh, h, d.empId);
    if (er > 0) {
      const cur = sh.getRange(er, 1, 1, h.length).getDisplayValues()[0];
      const A = function (k) { const key = Object.keys(ans).filter(function (a) { return a.indexOf(k) === 0; })[0], v = String((key && ans[key]) || '').trim(); return v ? txt_(v) : undefined; };
      const put = { 'Gender': A('Gender'), 'Aadhar No': A('Aadhar Number') && txt_(String(A('Aadhar Number')).replace(/[\s']/g, '')), 'PAN No': A('PAN Number') && String(A('PAN Number')).toUpperCase(),
        'Bank Name': A('Bank - Name of the Bank'), 'Account Number': A('Bank - Account Number') && txt_(String(A('Bank - Account Number')).replace(/[\s']/g, '')), 'IFSC Code': A('Bank - IFSC Code') && String(A('Bank - IFSC Code')).toUpperCase(),
        'Name as per': A('Bank - Name (as per Bank Passbook)'), 'UAN No': A('UAN Number'), 'ESIC No': A('ESIC Number'), 'Email': A('Email ID') };
      if (onlyBlank) Object.keys(put).forEach(function (k) { const c = colOf_(h, k); if (c < 0 || String(cur[c]).trim()) delete put[k]; });
      upsertById_(sh, d.empId, put, false);
    }
    const dt = SpreadsheetApp.openById(EMP_SHEET).getSheetByName(EMP_DOCS_TAB);
    if (dt) {
      const hh = dt.getRange(1, 1, 1, dt.getLastColumn()).getValues()[0], fc = colOf_(hh, 'File ID');
      const have = dt.getLastRow() > 1 && fc >= 0 ? dt.getRange(2, fc + 1, dt.getLastRow() - 1, 1).getDisplayValues().map(function (x) { return x[0]; }) : [];
      Object.keys(d.docs || {}).forEach(function (k) {
        const m = d.docs[k]; if (have.indexOf(m.fileId) >= 0) return;
        const r = {}; r[colOf_(hh, 'Doc ID')] = 'JD-' + d.empId + '-' + k; r[colOf_(hh, 'Employee ID')] = d.empId; r[colOf_(hh, 'Employee Name')] = String(d.name || '').toUpperCase(); r[colOf_(hh, 'Type')] = OB_DOCS[k];
        r[colOf_(hh, 'File Name')] = m.name; r[fc] = m.fileId; r[colOf_(hh, 'Letter Date')] = ''; r[colOf_(hh, 'Shown to Staff')] = 'Yes'; r[colOf_(hh, 'Added By')] = 'Joining form (app)'; r[colOf_(hh, 'Added On')] = new Date();
        dt.appendRow(hh.map(function (x, i) { return r[i] === undefined ? '' : r[i]; }));
      });
    }
  });
}
// A bell note to every HR and Management login
function hrNote_(title, body, empId) {
  try { ['admin', 'hr'].forEach(function (role) {
    const j = fsReq_('post', FS.slice(0, -1) + ':runQuery', { structuredQuery: { from: [{ collectionId: 'users' }], where: { fieldFilter: { field: { fieldPath: 'role' }, op: 'EQUAL', value: { stringValue: role } } }, limit: 50 } });
    (j || []).filter(function (r) { return r.document; }).forEach(function (r) { note_(r.document.name.split('/').pop(), title, body, '?tab=rec&emp=' + empId, 'hr'); });
  }); } catch (e) { /* the bell is a convenience */ }
}

// ---------- people ----------
function who_(idToken) {
  if (!idToken) throw new Error('Please sign in again.');
  const r = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + API_KEY,
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText() || '{}');
  const u = j.users && j.users[0];
  if (!u) throw new Error('Please sign in again.');
  const p = fsGet_('users/' + u.localId);
  if (!p) throw new Error('Your login is not set up.');
  return { uid: u.localId, email: u.email || '', role: p.data.role || '', name: p.data.name || '', familyId: p.data.familyId || '' };
}
function docOf_(b, me) {
  const key = String(b.docKey || ''), sid = String(b.studentId || '');
  if (!/^[A-Za-z]{2,20}$/.test(key) || !/^[A-Za-z0-9]{6,40}$/.test(sid)) throw new Error('Unknown document.');
  const s = fsGet_('students/' + sid); if (!s) throw new Error('This child is not in the app.');
  const st = s.data, staff = me.role && me.role !== 'parent';
  if (!staff && !(me.familyId && me.familyId === st.familyId)) throw new Error('This document is not for your login.');
  const meta = ((st.application || {}).docs || {})[key];
  if (!meta || !meta.fileId) throw new Error('This document is not uploaded.');
  return { student: st, meta: meta, label: key };
}
function mustAdmin_(me) { if (me.role !== 'admin') throw new Error('Only Management can do this.'); }
function approverList_() {
  const s = fsGet_('settings/approvers');
  return ((s && s.data.list) || []).filter(function (a) {
    return a && a.uid && a.name && String(a.email || '').toLowerCase().slice(-DOMAIN.length) === DOMAIN;
  });
}
function myTurn_(data, me) {
  if (data.status !== 'pending') throw new Error('This document is no longer waiting for approval.');
  const a = data.approvers.filter(function (x) { return x.uid === me.uid; })[0];
  if (!a) throw new Error('You are not an approver of this document.');
  if (data.decisions[me.uid]) throw new Error('You have already given your answer.');
  return a;
}
function load_(id) {
  if (!/^[A-Za-z0-9]{10,40}$/.test(String(id || ''))) throw new Error('Unknown document.');
  const d = fsGet_(COL + '/' + id);
  if (!d) throw new Error('Unknown document.');
  d.data.decisions = d.data.decisions || {}; d.data.history = d.data.history || []; d.data.readers = d.data.readers || [];
  return d;
}

// ---------- Timetable ----------
const TT_SHEET = '1ofxn6cYRcrytLYkI1rlNxdYm5UvbHQdIYpyRDK-w8y8';
const TT_CAMPUSES = ['Smart', 'Star'];          // the CBSE inspection timetable is never copied
const TT_SUBJECT = { 'Q': 'Quran', 'K.B': 'Kids Bayan', 'I.S': 'Islamic Studies', 'IS': 'Islamic Studies', 'I.S / VE': 'Islamic Studies / Value Education',
  'Q / VE': 'Quran / Value Education', 'CS': 'Computer Science', 'Computer': 'Computer Science', 'PT': 'Physical Education', 'GK': 'General Knowledge',
  'EVS': 'Environmental Studies', 'Math': 'Maths', 'Social': 'Social Science' };
const LETTERS_SHEET = '1lW32GJEqw5o6dEqCh4vskrBNBPmCOYkPtsLAi6S4Jqs', LETTERS_GID = 1009225884; // EGS Letters – Data → Letters tab
const TT_GID = { Periods: 26473042, Classes: 820079382, Timetable: 1981657778 }; // tab IDs in the sheet (if a tab is re-created, update here)
function ttRows_(tab) {
  const r = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + TT_SHEET + '/export?format=csv&gid=' + TT_GID[tab],
    { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('Could not read the timetable sheet (' + r.getResponseCode() + ').');
  const rows = Utilities.parseCsv(r.getContentText('UTF-8'));
  const h = rows.shift().map(function (x) { return String(x).trim(); });
  if (h[0] !== 'Campus') throw new Error('The ' + tab + ' tab has moved – its tab ID needs updating.');
  return rows.map(function (v) { const o = {}; h.forEach(function (k, i) { if (k) o[k] = String(v[i] == null ? '' : v[i]).trim(); }); return o; });
}
function ttTime_(t) { const m = /(\d{1,2}):(\d{2})/.exec(String(t)); return m ? Number(m[1]) + ':' + m[2] : String(t); }
function ttBuild_() {
  const periods = ttRows_('Periods'), classes = ttRows_('Classes'), tt = ttRows_('Timetable'), out = {};
  TT_CAMPUSES.forEach(function (c) {
    const o = { campus: c, syncedAt: new Date().toISOString(), days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
      periods: periods.filter(function (p) { return p.Campus === c; }).map(function (p) { return { slot: p.Slot, label: p.Label, start: ttTime_(p.Start), end: ttTime_(p.End), type: p.Type }; }),
      classes: {} };
    classes.filter(function (k) { return k.Campus === c && k.Class; }).forEach(function (k) { o.classes[k.Class] = {}; });
    tt.forEach(function (r) {
      if (r.Campus !== c || !o.classes[r.Class] || !r.Day || !r.Period || !r.Subject) return;
      const d = o.classes[r.Class][r.Day] = o.classes[r.Class][r.Day] || {};
      const sub = TT_SUBJECT[r.Subject] || r.Subject;
      const have = d[r.Period] ? d[r.Period].split(' / ') : [];
      sub.split(' / ').forEach(function (x) { if (have.indexOf(x) < 0) have.push(x); });
      d[r.Period] = have.join(' / ');
    });
    out[c] = o;
  });
  return out;
}

// ---------- Firestore (REST, as the script owner) ----------
function fsReq_(method, url, body) {
  const r = UrlFetchApp.fetch(url, { method: method, contentType: 'application/json', payload: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  const code = r.getResponseCode();
  if (code === 404) return null;
  if (code === 400 && /FAILED_PRECONDITION/.test(r.getContentText())) throw new Error('Someone else answered at the same moment. Please try again.');
  if (code >= 300) throw new Error('Database error (' + code + ').');
  return JSON.parse(r.getContentText() || '{}');
}
function fsGet_(path) {
  const j = fsReq_('get', FS + path);
  return j ? { data: fromFields_(j.fields || {}), updateTime: j.updateTime } : null;
}
// A notification in the app's bell (🔔) – the same 'notes' the rest of the app uses
function note_(uid, title, body, link, tag) {
  if (!uid) return;
  try { fsCreate_('notes', { uid: uid, title: String(title).slice(0, 120), body: String(body || '').slice(0, 300), link: link || '', tag: tag || 'appr', at: new Date().toISOString(), read: false }); } catch (e) { /* the bell is a convenience */ }
}
function img_(path) { const x = fsGet_(path), p = x && String(x.data.png || ''); return p && /^data:image\/png;base64,/.test(p) && p.length < 300000 ? p : null; }
function fsFind_(field, value) {
  const j = fsReq_('post', FS.slice(0, -1) + ':runQuery', { structuredQuery: { from: [{ collectionId: COL }],
    where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } }, limit: 1 } });
  const hit = (j || []).filter(function (r) { return r.document; })[0];
  return hit ? fromFields_(hit.document.fields || {}) : null;
}
function fsCreate_(col, obj) {
  const j = fsReq_('post', FS + col, { fields: toFields_(obj) });
  return j.name.split('/').pop();
}
function fsPatch_(path, obj, updateTime) {
  const mask = Object.keys(obj).map(function (k) { return 'updateMask.fieldPaths=' + encodeURIComponent(k); }).join('&');
  return fsReq_('patch', FS + path + '?' + mask + (updateTime ? '&currentDocument.updateTime=' + encodeURIComponent(updateTime) : ''), { fields: toFields_(obj) });
}
function toV_(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toV_) } };
  return { mapValue: { fields: toFields_(v) } };
}
function toFields_(o) { const f = {}; Object.keys(o).forEach(function (k) { f[k] = toV_(o[k]); }); return f; }
function fromV_(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromV_);
  if ('mapValue' in v) return fromFields_(v.mapValue.fields || {});
  return null;
}
function fromFields_(f) { const o = {}; Object.keys(f).forEach(function (k) { o[k] = fromV_(f[k]); }); return o; }

// ---------- small helpers ----------
function folder_() {
  const P = PropertiesService.getScriptProperties();
  const id = P.getProperty('FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* make a new one */ } }
  const f = DriveApp.createFolder('EGS Approvals (do not edit)');
  P.setProperty('FOLDER_ID', f.getId());
  return f;
}
function mail_(to, subject, m) {
  if (!to) return;
  MailApp.sendEmail({ to: to, subject: subject, name: 'Elite Global School – Approvals', htmlBody: m.html, body: m.text });
}
// One school email design for every approval email: logo, coloured badge, details table, big copyable code, button
function card_(o) {
  const T = { green: ['#1f7a4d', '#E6F6EC'], amber: ['#B86E00', '#FFF4DB'], red: ['#B42318', '#FDE8E8'], navy: ['#1B2A5E', '#EEF2FB'] }[o.tone] || ['#1B2A5E', '#EEF2FB'];
  const F = 'font-family:Arial,Helvetica,sans-serif;';
  const rows = (o.rows || []).map(function (r) {
    return '<tr><td style="' + F + 'padding:8px 12px;color:#5E6782;font-size:13px;white-space:nowrap;vertical-align:top;border-bottom:1px solid #EEF0F6">' + esc_(r[0]) + '</td>' +
      '<td style="' + F + 'padding:8px 12px;color:#1A1F36;font-size:14px;font-weight:bold;border-bottom:1px solid #EEF0F6">' + esc_(r[1]) + '</td></tr>';
  }).join('');
  const html = '<div style="background:#F3F5FA;padding:24px 12px">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #E3E7F0">' +
    '<tr><td style="background:#1B2A5E;padding:16px 22px"><img src="' + APP_URL + 'logo-full.png" alt="Elite Global School" height="40" style="height:40px;background:#fff;border-radius:8px;padding:4px 8px;vertical-align:middle">' +
    '<span style="' + F + 'color:#fff;font-size:15px;font-weight:bold;margin-left:12px;vertical-align:middle">Approvals</span></td></tr>' +
    '<tr><td style="padding:22px 24px 8px">' +
    '<span style="' + F + 'display:inline-block;background:' + T[1] + ';color:' + T[0] + ';font-size:12px;font-weight:bold;letter-spacing:1px;padding:5px 12px;border-radius:99px">' + esc_(o.badge) + '</span>' +
    '<p style="' + F + 'font-size:15px;color:#1A1F36;margin:16px 0 4px">' + (o.hello ? 'Dear ' + esc_(o.hello) + ',<br>' : '') + 'Assalamu Alaikum WRWB and Warm Greetings.</p>' +
    '<p style="' + F + 'font-size:15px;color:#1A1F36;margin:0 0 14px;line-height:1.5">' + o.lead + '</p>' +
    (o.code ? '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 16px"><tr><td style="background:' + T[1] + ';border:2px dashed ' + T[0] + ';border-radius:12px;padding:14px 26px">' +
      '<span style="font-family:Consolas,Menlo,monospace;font-size:34px;font-weight:bold;letter-spacing:6px;color:' + T[0] + '">' + o.code + '</span></td></tr></table>' +
      '<p style="' + F + 'font-size:12px;color:#5E6782;margin:-8px 0 14px">Tap and hold (or double-click) the code to copy it.</p>' : '') +
    (rows ? '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #EEF0F6;border-radius:10px;border-collapse:separate;margin:0 0 14px">' + rows + '</table>' : '') +
    (o.note ? '<p style="' + F + 'font-size:14px;color:#1A1F36;background:#F8F9FC;border-left:4px solid ' + T[0] + ';padding:10px 12px;margin:0 0 14px">' + esc_(o.note) + '</p>' : '') +
    (o.button ? '<p style="margin:6px 0 16px"><a href="' + o.button[1] + '" style="' + F + 'display:inline-block;background:' + T[0] + ';color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold;padding:12px 22px;border-radius:10px">' + esc_(o.button[0]) + ' →</a></p>' : '') +
    (o.after ? '<p style="' + F + 'font-size:13px;color:#5E6782;line-height:1.5;margin:0 0 12px">' + esc_(o.after) + '</p>' : '') +
    (o.fp ? '<p style="' + F + 'font-size:11px;color:#8A90A6;margin:0 0 12px;word-break:break-all">Document fingerprint (SHA-256): ' + o.fp + '</p>' : '') +
    '</td></tr><tr><td style="' + F + 'background:#F8F9FC;padding:12px 24px;font-size:11px;color:#8A90A6;border-top:1px solid #EEF0F6">Elite Global School · Approvals in the school app · automatic message, please do not reply</td></tr></table></div>';
  const strip = function (h) { return String(h || '').replace(/<[^>]+>/g, ''); };
  const text = (o.hello ? 'Dear ' + o.hello + ',\n' : '') + 'Assalamu Alaikum WRWB and Warm Greetings.\n\n' + strip(o.lead) + '\n' + (o.code ? '\nCODE: ' + o.code + '\n' : '') +
    (o.rows || []).map(function (r) { return '\n' + r[0] + ': ' + r[1]; }).join('') + (o.note ? '\n\n' + o.note : '') + (o.button ? '\n\n' + o.button[0] + ': ' + o.button[1] : '') + (o.after ? '\n\n' + o.after : '') + '\n\nElite Global School · automatic message';
  return { html: html, text: text };
}
function hex_(bytes) { return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }
function hash_(s) { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s + PropertiesService.getScriptProperties().getProperty('SALT'))); }
function mask_(e) { const p = String(e).split('@'); return p[0].slice(0, 2) + '•••@' + (p[1] || ''); }
function esc_(s) { return String(s || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function ist_(iso) { return Utilities.formatDate(new Date(iso), 'Asia/Kolkata', 'dd MMM yyyy, h:mm a'); }

// Run once from the editor: gives permissions, makes the Drive folder and a secret salt, and checks the database.
function setup() {
  const P = PropertiesService.getScriptProperties();
  if (!P.getProperty('SALT')) P.setProperty('SALT', Utilities.getUuid() + Utilities.getUuid());
  folder_();
  SpreadsheetApp.openById(EMP_SHEET).getName(); SpreadsheetApp.openById(DETAILS_SHEET).getName();   // asks once for permission to edit the staff Sheets
  const s = fsGet_('settings/approvers');
  Logger.log('Database OK. Approvers set up in the app: ' + ((s && s.data.list) || []).length);
}

// =====================================================================================
// Admissions follow-up – daily report (new admissions only): numbers, graphs and a PDF,
// every evening to Management (Settings → Emails → "Admissions follow-up report").
// Run setupAdmReport() once from the editor to start the 8 pm schedule.
// =====================================================================================
function setupAdmReport() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'admDailyReport') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('admDailyReport').timeBased().atHour(20).nearMinute(0).everyDays(1).inTimezone('Asia/Kolkata').create();
  return 'Admissions report scheduled every day at 8 pm.';
}
function admDailyReport() { return admReportSend_(null); }

function fsAll_(col, fields) {
  const out = []; let tok = '';
  for (let i = 0; i < 60; i++) {
    let url = FS + col + '?pageSize=300' + fields.map(function (f) { return '&mask.fieldPaths=' + encodeURIComponent(f); }).join('') + (tok ? '&pageToken=' + encodeURIComponent(tok) : '');
    const j = fsReq_('get', url); if (!j) break;
    (j.documents || []).forEach(function (d) { const o = fromFields_(d.fields || {}); o.id = d.name.split('/').pop(); out.push(o); });
    tok = j.nextPageToken || ''; if (!tok) break;
  }
  return out;
}
function admRecipients_() {
  const s = fsGet_('settings/notify'), list = ((s && s.data.admDaily) || []).filter(function (x) { return /@/.test(x); });
  if (list.length) return list;
  return approverList_().map(function (a) { return a.email; }).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
}
function admDay_(v) {   // IST calendar day of a stored date
  if (!v) return '';
  const s = String(v);
  if (/T\d{2}:\d{2}/.test(s) && /Z$|[+-]\d{2}:\d{2}$/.test(s)) return Utilities.formatDate(new Date(s), 'Asia/Kolkata', 'yyyy-MM-dd');
  return s.slice(0, 10);
}
function admData_() {
  const leads = fsAll_('leads', ['year', 'stage', 'campus', 'source', 'leadDate', 'created', 'calls', 'telecaller', 'nextCall', 'reason', 'enquiry.heardFrom']);
  const studs = fsAll_('students', ['existing', 'status', 'campus', 'created', 'appFee', 'admissionNo', 'slot', 'familyId', 'name', 'grade', 'history']).filter(function (s) { return !s.existing; });
  let enq = []; try { enq = fsAll_('enquiries', ['created']); } catch (e) { /* none */ }
  return { leads: leads, studs: studs, enq: enq };
}
function admCalc_(D) {
  const tz = 'Asia/Kolkata', now = new Date(), today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const dayN = function (n) { return Utilities.formatDate(new Date(now.getTime() - n * 864e5), tz, 'yyyy-MM-dd'); };
  const yest = dayN(1), wk = dayN(7);
  const years = {}; D.leads.forEach(function (l) { if (l.year) years[l.year] = (years[l.year] || 0) + 1; });
  const year = Object.keys(years).sort().pop() || '';
  const L = D.leads.filter(function (l) { return !year || l.year === year; });
  const St = D.studs.filter(function (s) { const st = s.status || ''; return st !== '' ; });
  const INT = ['Form sent', 'Enquiry', 'Visited', 'Applied'];
  const cnt = function (arr, f) { return arr.filter(f).length; };
  const isInt = function (o) { return /^Interested/i.test(o || ''); }, isNA = function (o) { return /not answer|no answer|switched off|busy|not reachable/i.test(o || ''); };
  const appDay = function (s) { return s.appFee ? admDay_(s.appFee.at || s.appFee.paidAt || s.appFee.date || '') : ''; };
  const hDay = function (s, re) { const h = (s.history || []).filter(function (x) { return re.test(String((x && (x.what || x.text || x.t)) || x || '')); }); return h.length ? admDay_(h[h.length - 1].at || h[h.length - 1].when || '') : ''; };
  // funnel (cumulative, this admission year)
  const f = {
    leads: L.length + D.enq.length,
    reached: L.length - cnt(L, function (l) { return ['New', 'Not answered', 'Junk'].indexOf(l.stage) >= 0; }) + D.enq.length,
    interested: cnt(L, function (l) { return INT.indexOf(l.stage) >= 0; }) + D.enq.length,
    applied: cnt(St, function (s) { return !!s.appFee; }),
    slot: cnt(St, function (s) { return !!s.slot; }),
    offered: cnt(St, function (s) { return !!s.admissionNo; }),
    confirmed: cnt(St, function (s) { return s.status === 'Enrolment Confirmed'; }),
  };
  // per day for the last 14 days
  const days = []; for (let i = 13; i >= 0; i--) days.push(dayN(i));
  const per = {}; days.forEach(function (d) { per[d] = { leads: 0, calls: 0, interested: 0, applied: 0 }; });
  const callers = {}, todayAll = { calls: 0, fam: {}, int: 0, na: 0 };
  L.forEach(function (l) {
    const ld = admDay_(l.leadDate || l.created); if (per[ld]) per[ld].leads++;
    (l.calls || []).forEach(function (c) {
      const d = admDay_(c.at); if (per[d]) { per[d].calls++; if (isInt(c.outcome)) per[d].interested++; }
      if (d === today) {
        const k = c.by || 'Unknown', r = callers[k] = callers[k] || { calls: 0, fam: {}, int: 0, na: 0, due: 0, over: 0, all: 0, allInt: 0 };
        r.calls++; r.fam[l.id] = 1; if (isInt(c.outcome)) r.int++; if (isNA(c.outcome)) r.na++;
        todayAll.calls++; todayAll.fam[l.id] = 1; if (isInt(c.outcome)) todayAll.int++; if (isNA(c.outcome)) todayAll.na++;
      }
      const k2 = c.by || 'Unknown', r2 = callers[k2] = callers[k2] || { calls: 0, fam: {}, int: 0, na: 0, due: 0, over: 0, all: 0, allInt: 0 };
      r2.all++; if (isInt(c.outcome)) r2.allInt++;
    });
    if (l.nextCall && ['Lost', 'Junk', 'Applied'].indexOf(l.stage) < 0) {
      const k = l.telecaller || 'Not assigned', r = callers[k] = callers[k] || { calls: 0, fam: {}, int: 0, na: 0, due: 0, over: 0, all: 0, allInt: 0 };
      if (l.nextCall === today) r.due++; else if (l.nextCall < today) r.over++;
    }
  });
  D.enq.forEach(function (e) { const d = admDay_(e.created); if (per[d]) { per[d].leads++; per[d].interested++; } });
  St.forEach(function (s) { const d = appDay(s); if (per[d]) per[d].applied++; });
  // today's movement
  const mv = {
    applied: St.filter(function (s) { return appDay(s) === today; }),
    offered: St.filter(function (s) { return s.admissionNo && hDay(s, /offer/i) === today; }),
    confirmed: St.filter(function (s) { return s.status === 'Enrolment Confirmed' && hDay(s, /confirm/i) === today; }),
  };
  // sources, campus, lost
  const src = {}; L.forEach(function (l) { const hf = l.enquiry && l.enquiry.heardFrom, k = (l.source === 'Online form' && hf && hf !== 'Other') ? hf : (l.source || 'Not set'), r = src[k] = src[k] || { n: 0, i: 0, a: 0 }; r.n++; if (INT.indexOf(l.stage) >= 0) r.i++; if (l.stage === 'Applied') r.a++; });
  const camp = { STAR: { leads: 0, applied: 0, offered: 0, confirmed: 0, target: 100 }, SMART: { leads: 0, applied: 0, offered: 0, confirmed: 0, target: 600 } };
  L.forEach(function (l) { if (camp[l.campus]) camp[l.campus].leads++; });
  St.forEach(function (s) { const c = camp[s.campus]; if (!c) return; if (s.appFee) c.applied++; if (s.admissionNo) c.offered++; if (s.status === 'Enrolment Confirmed') c.confirmed++; });
  const lost = {}; L.filter(function (l) { return ['Lost', 'Junk'].indexOf(l.stage) >= 0; }).forEach(function (l) { const k = l.reason || l.stage; lost[k] = (lost[k] || 0) + 1; });
  // needs attention
  const open = L.filter(function (l) { return ['Lost', 'Junk', 'Applied'].indexOf(l.stage) < 0; });
  const lastCall = function (l) { const c = (l.calls || []).slice(-1)[0]; return c ? admDay_(c.at) : ''; };
  const att = {
    overdue: cnt(open, function (l) { return l.nextCall && l.nextCall < today; }),
    dueToday: cnt(open, function (l) { return l.nextCall === today; }),
    neverCalled: cnt(open, function (l) { return !(l.calls || []).length; }),
    intCold: cnt(L, function (l) { return INT.indexOf(l.stage) >= 0 && l.stage !== 'Applied' && lastCall(l) && lastCall(l) < wk; }),
    noSlot: cnt(St, function (s) { return s.appFee && !s.slot && ['Admission could not be offered', 'Withdrawn'].indexOf(s.status) < 0; }),
  };
  const yd = per[yest] || { leads: 0, calls: 0, interested: 0, applied: 0 }, td = per[today];
  return { today: today, year: year, f: f, days: days, per: per, callers: callers, todayAll: todayAll, mv: mv, src: src, camp: camp, lost: lost, att: att, yd: yd, td: td };
}
function admHtml_(R, forPdf) {
  const F = 'font-family:Arial,Helvetica,sans-serif;', NAVY = '#1B2A5E', OR = '#F47230', GR = '#1f7a4d', BL = '#257de0', GY = '#5E6782';
  const n = function (x) { return Number(x || 0).toLocaleString('en-IN'); }, pc = function (a, b) { return b ? Math.round(100 * a / b) + '%' : '–'; };
  const dd = function (iso) { return Utilities.formatDate(new Date(iso + 'T12:00:00+05:30'), 'Asia/Kolkata', 'dd MMM'); };
  const ch = function (a, b) { const d = a - b; return d === 0 ? '<span style="color:' + GY + '">same as yesterday</span>' : '<span style="color:' + (d > 0 ? GR : '#B42318') + '">' + (d > 0 ? '▲ ' : '▼ ') + Math.abs(d) + ' vs yesterday</span>'; };
  const card = function (t, inner, sub) { return '<div style="background:#fff;border:1px solid #E6E9F0;border-radius:10px;padding:14px 16px;margin:0 0 14px"><div style="' + F + 'font-size:16px;font-weight:bold;color:' + NAVY + ';margin:0 0 ' + (sub ? 2 : 10) + 'px">' + t + '</div>' + (sub ? '<div style="' + F + 'font-size:12px;color:' + GY + ';margin:0 0 10px">' + sub + '</div>' : '') + inner + '</div>'; };
  const hbar = function (rows, color) {   // [label, value, note]
    const max = Math.max.apply(null, [1].concat(rows.map(function (r) { return r[1]; })));
    return '<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse">' + rows.map(function (r) {
      return '<tr><td style="' + F + 'font-size:13px;color:#1A1F36;padding:4px 8px 4px 0;width:38%;vertical-align:middle">' + esc_(r[0]) + '</td><td style="padding:4px 0;vertical-align:middle"><div style="background:' + (r[3] || color) + ';height:16px;border-radius:3px;width:' + Math.max(1, Math.round(100 * r[1] / max)) + '%"></div></td>' +
        '<td style="' + F + 'font-size:13px;font-weight:bold;color:#1A1F36;padding:4px 0 4px 8px;white-space:nowrap;width:1%;vertical-align:middle">' + n(r[1]) + (r[2] ? ' <span style="font-weight:normal;color:' + GY + '">' + r[2] + '</span>' : '') + '</td></tr>';
    }).join('') + '</table>';
  };
  const cols = function (key, color, label) {   // 14-day column chart
    const vals = R.days.map(function (d) { return R.per[d][key]; }), max = Math.max.apply(null, [1].concat(vals)), H = 70;
    return '<div style="' + F + 'font-size:13px;font-weight:bold;color:#1A1F36;margin:6px 0 4px">' + label + ' <span style="font-weight:normal;color:' + GY + '">· 14 days: ' + n(vals.reduce(function (a, b) { return a + b; }, 0)) + '</span></div>' +
      '<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;table-layout:fixed"><tr>' + vals.map(function (v) {
        return '<td style="vertical-align:bottom;padding:0 2px;height:' + (H + 14) + 'px;text-align:center"><div style="' + F + 'font-size:10px;color:' + GY + '">' + (v || '') + '</div><div style="background:' + color + ';height:' + Math.max(v ? 3 : 1, Math.round(H * v / max)) + 'px;border-radius:2px 2px 0 0;' + (v ? '' : 'opacity:.25') + '"></div></td>';
      }).join('') + '</tr><tr>' + R.days.map(function (d, i) { return '<td style="' + F + 'font-size:9px;color:' + GY + ';text-align:center;padding-top:2px">' + (i % 2 === 1 || i === 13 ? dd(d).replace(' ', '<br>') : '') + '</td>'; }).join('') + '</tr></table>';
  };
  const kpi = function (label, v, sub) { return '<td style="padding:5px;width:25%;vertical-align:top"><div style="background:#F3F5FA;border-radius:8px;padding:10px"><div style="' + F + 'font-size:11px;color:' + GY + '">' + label + '</div><div style="' + F + 'font-size:22px;font-weight:bold;color:' + NAVY + '">' + n(v) + '</div><div style="' + F + 'font-size:11px">' + (sub || '&nbsp;') + '</div></div></td>'; };
  const f = R.f, t = R.td, y = R.yd;
  const funnel = [['Leads + online enquiries', f.leads, ''], ['Reached on the phone', f.reached, pc(f.reached, f.leads)], ['Interested', f.interested, pc(f.interested, f.leads)], ['Applied (fee paid)', f.applied, pc(f.applied, f.leads)], ['Interaction Slot booked', f.slot, pc(f.slot, f.applied) + ' of applied'], ['Admission offered', f.offered, pc(f.offered, f.applied) + ' of applied'], ['Enrolment confirmed', f.confirmed, pc(f.confirmed, f.leads) + ' of leads']];
  const cl = Object.keys(R.callers).map(function (k) { return [k, R.callers[k]]; }).filter(function (x) { return x[1].calls || x[1].due || x[1].over; }).sort(function (a, b) { return b[1].calls - a[1].calls || b[1].over - a[1].over; });
  const callerTbl = '<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;' + F + 'font-size:12px"><tr style="background:#F3F5FA;color:' + GY + '"><th align="left" style="padding:6px">Caller</th><th style="padding:6px">Calls today</th><th style="padding:6px">Families</th><th style="padding:6px">Interested</th><th style="padding:6px">Not answered</th><th style="padding:6px">Due today</th><th style="padding:6px">Overdue</th><th style="padding:6px">Interested rate (all calls)</th></tr>' +
    cl.map(function (x) { const v = x[1]; return '<tr><td style="padding:6px;border-bottom:1px solid #EEF0F6"><b>' + esc_(x[0]) + '</b></td><td align="center" style="border-bottom:1px solid #EEF0F6">' + n(v.calls) + '</td><td align="center" style="border-bottom:1px solid #EEF0F6">' + Object.keys(v.fam).length + '</td><td align="center" style="border-bottom:1px solid #EEF0F6;color:' + GR + ';font-weight:bold">' + n(v.int) + '</td><td align="center" style="border-bottom:1px solid #EEF0F6">' + n(v.na) + '</td><td align="center" style="border-bottom:1px solid #EEF0F6">' + n(v.due) + '</td><td align="center" style="border-bottom:1px solid #EEF0F6;color:' + (v.over ? '#B42318' : '#1A1F36') + ';font-weight:' + (v.over ? 'bold' : 'normal') + '">' + n(v.over) + '</td><td align="center" style="border-bottom:1px solid #EEF0F6">' + pc(v.allInt, v.all) + '</td></tr>'; }).join('') + '</table>';
  const srcRows = Object.keys(R.src).map(function (k) { return [k, R.src[k]]; }).sort(function (a, b) { return b[1].n - a[1].n; }).slice(0, 10);
  const outd = { n: 0, i: 0, a: 0 }; Object.keys(R.src).forEach(function (k) { if (/hoarding|banner|flyer|pamphlet|poster|van/i.test(k)) { outd.n += R.src[k].n; outd.i += R.src[k].i; outd.a += R.src[k].a; } });
  if (outd.n) srcRows.push(['Outdoor advertising (hoardings, flyers, van – together)', outd]);
  const campRow = function (k, name) { const c = R.camp[k]; return '<td style="padding:5px;width:50%;vertical-align:top"><div style="background:#F3F5FA;border-radius:8px;padding:10px"><div style="' + F + 'font-size:14px;font-weight:bold;color:' + NAVY + ';margin-bottom:6px">' + name + '</div>' + hbar([['Leads', c.leads], ['Applied', c.applied], ['Offered', c.offered], ['Confirmed', c.confirmed, 'of ' + c.target + ' target']], k === 'STAR' ? OR : BL) +
    '<div style="' + F + 'font-size:12px;color:' + GY + ';margin-top:6px">Target ' + c.target + ' · ' + pc(c.confirmed, c.target) + ' reached · <b>' + n(Math.max(0, c.target - c.confirmed)) + ' to go</b></div></div></td>'; };
  const lostRows = Object.keys(R.lost).map(function (k) { return [k, R.lost[k]]; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 8);
  const A = R.att, att = [['Follow-up calls overdue', A.overdue, '#B42318'], ['Calls due today not yet done', A.dueToday, OR], ['Families never called', A.neverCalled, OR], ['Interested, no call in 7 days', A.intCold, OR], ['Applied, no Interaction Slot yet', A.noSlot, OR]];
  const mvl = function (arr) { return arr.length ? arr.slice(0, 12).map(function (s) { return esc_(String(s.name || '').toUpperCase()) + (s.grade ? ' (' + esc_(s.grade) + ')' : ''); }).join(', ') + (arr.length > 12 ? ' and ' + (arr.length - 12) + ' more' : '') : '–'; };
  const body =
    '<div style="background:' + NAVY + ';border-radius:10px;padding:16px;margin:0 0 14px"><div style="' + F + 'font-size:12px;color:#C9D1EC">Elite Global School · Admissions ' + esc_(R.year) + '</div><div style="' + F + 'font-size:20px;font-weight:bold;color:#fff">Admissions follow-up – daily report</div><div style="' + F + 'font-size:13px;color:#C9D1EC">' + Utilities.formatDate(new Date(), 'Asia/Kolkata', 'EEEE, dd MMM yyyy') + ' · new admissions only</div></div>' +
    card('Today at a glance', '<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse"><tr>' + kpi('New leads today', t.leads, ch(t.leads, y.leads)) + kpi('Calls made today', t.calls, ch(t.calls, y.calls)) + kpi('Interested today', t.interested, ch(t.interested, y.interested)) + kpi('Applications today', t.applied, ch(t.applied, y.applied)) + '</tr><tr>' +
      kpi('Families reached today', Object.keys(R.todayAll.fam).length, '') + kpi('Not answered today', R.todayAll.na, '') + kpi('Offered today', R.mv.offered.length, '') + kpi('Confirmed today', R.mv.confirmed.length, '') + '</tr></table>') +
    card('Conversion funnel', hbar(funnel, NAVY), 'All of ' + esc_(R.year) + ' so far – how many families reach each step, and the % of leads') +
    card('Last 14 days', cols('leads', BL, 'New leads') + cols('calls', NAVY, 'Follow-up calls made') + cols('interested', GR, '"Interested" results') + cols('applied', OR, 'Applications (fee paid)')) +
    card('Callers', cl.length ? callerTbl : '<div style="' + F + 'font-size:13px;color:' + GY + '">No calls recorded today.</div>', 'Today, by caller. Due and overdue are counted for the caller the family is assigned to.') +
    card('Where admissions come from', hbar(srcRows.map(function (x) { return [x[0], x[1].n, x[1].i + ' interested (' + pc(x[1].i, x[1].n) + ') · ' + x[1].a + ' applied']; }), BL), 'Leads by source, with how many turn into interested families and applications') +
    card('Campus against target', '<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse"><tr>' + campRow('STAR', 'Star Campus, Villivakkam') + campRow('SMART', 'Smart Campus, Madhavaram') + '</tr></table>') +
    card('Today\'s movement', '<div style="' + F + 'font-size:13px;line-height:1.6"><b>Applied (' + R.mv.applied.length + '):</b> ' + mvl(R.mv.applied) + '<br><b>Offered (' + R.mv.offered.length + '):</b> ' + mvl(R.mv.offered) + '<br><b>Confirmed (' + R.mv.confirmed.length + '):</b> ' + mvl(R.mv.confirmed) + '</div>') +
    card('Needs attention', hbar(att.map(function (a) { return [a[0], a[1], '', a[2]]; }), OR)) +
    (lostRows.length ? card('Why families were lost', hbar(lostRows, '#B42318'), 'All of ' + esc_(R.year) + ' so far') : '') +
    '<div style="' + F + 'font-size:12px;color:' + GY + ';text-align:center;margin:10px 0">' + (forPdf ? '' : '<a href="https://eliteglobalschool.github.io/egs-app/?tab=home" style="color:' + NAVY + ';font-weight:bold">Open the full report in the app</a><br>') + 'Sent every day at 8 pm to Management. The same report is attached as a PDF.</div>';
  return '<div style="background:#F3F5FA;padding:' + (forPdf ? '0' : '18px 10px') + '"><div style="max-width:720px;margin:0 auto">' + body + '</div></div>';
}
function admReportSend_(onlyTo) {
  const R = admCalc_(admData_());
  const html = admHtml_(R, false), pdfHtml = '<html><head><meta charset="utf-8"></head><body style="margin:16px">' + admHtml_(R, true) + '</body></html>';
  const name = 'Admissions follow-up ' + R.today + '.pdf';
  const pdf = Utilities.newBlob(pdfHtml, 'text/html', 'r.html').getAs('application/pdf').setName(name);
  const to = onlyTo ? [onlyTo] : admRecipients_();
  if (!to.length) throw new Error('No recipients – add them in Settings → Emails.');
  const subj = 'Admissions follow-up – ' + Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd MMM yyyy') + ' · ' + R.td.calls + ' calls, ' + R.td.interested + ' interested, ' + R.td.applied + ' applied';
  MailApp.sendEmail({ to: to.join(','), subject: subj, name: 'Elite Global School – Admissions', htmlBody: html, body: 'Admissions follow-up – daily report. Open the attached PDF.', attachments: [pdf] });
  return { sentTo: to, calls: R.td.calls, leads: R.f.leads };
}
// The app: Management sends a test of the report to themselves, or a plain test email to check delivery
ACTIONS.admreport = function (b, me) { mustAdmin_(me); return admReportSend_(me.email); };
ACTIONS.mailtest = function (b, me) {
  mustAdmin_(me);
  const to = String(b.to || me.email || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error('Enter a valid email address.');
  MailApp.sendEmail({ to: to, subject: 'Test email from the EGS app – ' + Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd MMM yyyy, h:mm a'), name: 'Elite Global School',
    htmlBody: '<p style="font-family:Arial">This is a test from the Elite Global School app, sent by ' + esc_(me.name) + '.</p><p style="font-family:Arial">If it reached the inbox (not Spam), emails from the app are being delivered.</p>', body: 'Test email from the EGS app.' });
  return { sentTo: to, from: Session.getEffectiveUser().getEmail() };
};

// =====================================================================================
// Transport register (the EGS Transport System sheet): riders with route, stop, times and an estimated distance,
// so the app can mark who uses school transport and suggest the 2027–28 distance band.
// =====================================================================================
const TP_SHEET = '1glO9ocOxiEQoIjIOLzLA3HzZNIRSOnjv7xxeTtrtGns';
ACTIONS.tpregister = function (b, me) {
  if (['admin', 'office', 'accounts'].indexOf(me.role) < 0) throw new Error('Only Management, the office or Accounts can do this.');
  const ss = SpreadsheetApp.openById(TP_SHEET);
  const rows = function (n) { const sh = ss.getSheetByName(n); if (!sh) return []; const v = sh.getDataRange().getValues(), h = v[0].map(String); return v.slice(1).filter(function (r) { return r.join('') !== ''; }).map(function (r) { const o = {}; h.forEach(function (k, i) { o[k] = r[i]; }); return o; }); };
  const set = {}; rows('Settings').forEach(function (r) { set[r.Key] = r.Value; });
  const routes = {}; rows('Routes').forEach(function (r) { if (r.RouteID) routes[r.RouteID] = r; });
  const stops = {}; rows('Stops').forEach(function (r) { if (r.StopID) stops[r.StopID] = r; });
  const km = function (lat, lng, camp) {   // straight line × 1.3 for roads – a guide only
    const a = Number(set['lat_' + camp]), o = Number(set['lng_' + camp]), la = Number(lat), lo = Number(lng); if (!a || !la) return '';
    const R = 6371, dLa = (la - a) * Math.PI / 180, dLo = (lo - o) * Math.PI / 180, x = Math.sin(dLa / 2) * Math.sin(dLa / 2) + Math.cos(a * Math.PI / 180) * Math.cos(la * Math.PI / 180) * Math.sin(dLo / 2) * Math.sin(dLo / 2);
    return Math.round(R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x)) * 1.3 * 10) / 10;
  };
  const tm = function (v) { return v instanceof Date ? Utilities.formatDate(v, 'Asia/Kolkata', 'HH:mm') : String(v || ''); };
  const riders = rows('Riders').filter(function (r) { return r.Type === 'Student'; }).map(function (r) {
    const rt = routes[r.RouteID] || {}, st = stops[r.StopID] || {}, camp = r.Campus || rt.Campus || '';
    return { year: String(r.Year || ''), name: String(r.Name || ''), cls: String(r.Class || ''), sec: String(r.Section || ''), gender: String(r.Gender || ''), campus: String(camp).toUpperCase(),
      route: String(rt.Code || ''), vehicle: String(rt.VehicleType || ''), stop: String(st.StopName || ''), pickup: tm(st.PickupTime), drop: tm(st.DropTime),
      father: String(r.FatherName || ''), fatherMobile: String(r.FatherMobile || ''), mother: String(r.MotherName || ''), motherMobile: String(r.MotherMobile || ''), km: km(st.Lat, st.Lng, camp) };
  });
  const requests = rows('Requests').map(function (r) { const camp = String(r.Campus || ''); return { year: String(r.Year || ''), name: String(r.StudentName || ''), cls: String(r.Class || ''), campus: camp.toUpperCase(), place: String(r.Location || ''), mobile: String(r.ParentMobile || ''), km: km(r.HomeLat || r.Lat, r.HomeLng || r.Lng, camp) }; });
  return { riders: riders, requests: requests };
};
