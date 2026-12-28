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
    const me = b.action === 'verify' ? null : who_(b.idToken);
    if (!fn) throw new Error('Unknown request.');
    out = Object.assign({ ok: true }, fn(b, me) || {});
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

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
    mustAdmin_(me);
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
  const s = fsGet_('settings/approvers');
  Logger.log('Database OK. Approvers set up in the app: ' + ((s && s.data.list) || []).length);
}
