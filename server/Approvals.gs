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
      status: 'pending', approvers: approvers, decisions: {}, watermark: !!b.watermark,
      readers: uids.concat([me.uid]).filter(function (x, i, a) { return a.indexOf(x) === i; }),
      createdBy: { uid: me.uid, name: me.name, email: me.email }, createdAt: now,
      history: [{ at: now, by: me.name, what: 'Sent for approval to ' + approvers.map(function (a) { return a.name; }).join(', ') }],
    };
    const id = fsCreate_(COL, docObj);
    approvers.forEach(function (a) {
      mail_(a.email, 'Approval needed: ' + title,
        '<p>Assalamu Alaikum ' + esc_(a.name) + ',</p><p><b>' + esc_(me.name) + '</b> has sent <b>' + esc_(title) + '</b> (' + ref + ') for your approval.</p>' +
        (note ? '<p>' + esc_(note) + '</p>' : '') +
        '<p><a href="' + APP_URL + '?appr=' + id + '">Open it in the Elite Global School app</a> → read the PDF → Approve or Reject. A one-time code will be sent to this email to confirm.</p>');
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
    mail_(a.email, 'Your code: ' + code + ' – ' + d.data.title,
      '<p>Your one-time code to <b>' + (b.decision === 'reject' ? 'reject' : 'approve') + '</b> <b>' + esc_(d.data.title) + '</b> (' + d.data.ref + ') is:</p>' +
      '<p style="font-size:28px;font-weight:bold;letter-spacing:4px">' + code + '</p><p>It works once, for 10 minutes. Do not share it with anyone. If you did not ask for it, please tell the Vice Principal.</p>');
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
    if (s.d !== 'reject') { const sg = fsGet_('sigs/' + me.uid), png = sg && String(sg.data.png || ''); if (png && /^data:image\/png;base64,/.test(png) && png.length < 300000) data.decisions[me.uid].sig = png; }
    data.history.push({ at: now, by: a.name, what: (s.d === 'reject' ? 'Rejected' : 'Approved') + ' (code sent to ' + mask_(a.email) + ')' + (reason ? ' – ' + reason : '') });
    const all = data.approvers.every(function (x) { return data.decisions[x.uid] && data.decisions[x.uid].status === 'approved'; });
    if (s.d === 'reject') data.status = 'rejected';
    else if (all) {
      data.status = 'approved'; data.approvedAt = now;
      const se = fsGet_('settings/apprSeal'), sp = se && String(se.data.png || ''); data.seal = (sp && /^data:image\/png;base64,/.test(sp) && sp.length < 300000) ? sp : null;
      data.history.push({ at: now, by: 'System', what: 'Approved by all: ' + data.approvers.map(function (x) { return x.name; }).join(', ') }); }
    fsPatch_(COL + '/' + b.id, { decisions: data.decisions, history: data.history, status: data.status, approvedAt: data.approvedAt || null, seal: data.seal || null }, d.updateTime);
    mail_(a.email, 'You ' + (s.d === 'reject' ? 'rejected' : 'approved') + ': ' + data.title,
      '<p>This confirms that you <b>' + (s.d === 'reject' ? 'rejected' : 'approved') + '</b> <b>' + esc_(data.title) + '</b> (' + data.ref + ') on ' + ist_(now) + '.</p>' +
      '<p>Document fingerprint (SHA-256): <code>' + data.sha256 + '</code></p><p>If this was not you, please tell the Vice Principal at once.</p>');
    if (data.status !== 'pending') {
      mail_(data.createdBy.email, (data.status === 'approved' ? 'Approved by all: ' : 'Rejected: ') + data.title,
        '<p><b>' + esc_(data.title) + '</b> (' + data.ref + ') is now <b>' + data.status.toUpperCase() + '</b>.</p>' +
        (data.status === 'approved' ? '<p>Open the app → Approvals to choose who should receive it.</p>' : '<p>Reason: ' + esc_(reason) + '</p>'));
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
    return { count: uids.length };
  },

  // ---- Management removes a test document completely (record + file) ----
  remove: function (b, me) {
    mustAdmin_(me);
    const d = load_(b.id);
    if (!/^TEST\b/i.test(d.data.title)) throw new Error('Only documents whose title starts with TEST can be removed.');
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
  return { uid: u.localId, email: u.email || '', role: p.data.role || '', name: p.data.name || '' };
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
function mail_(to, subject, html) {
  if (!to) return;
  MailApp.sendEmail({ to: to, subject: subject, name: 'Elite Global School – Approvals', htmlBody: html + '<p style="color:#888;font-size:12px">Elite Global School app · automatic message</p>' });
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
