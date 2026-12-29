// Elite Global School app – v0.1
// Static app on GitHub Pages; data and logins in Firebase (project elite-global-school-egs).
import { RPT_LIST, RPT_STAFF, buildReport, stTxt, inr as rInr } from './reports.js';
import { initializeApp } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signOut, setPersistence, browserLocalPersistence, browserSessionPersistence,
  sendPasswordResetEmail, verifyPasswordResetCode, confirmPasswordReset, applyActionCode, checkActionCode, sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink, reauthenticateWithCredential, EmailAuthProvider, updatePassword, verifyBeforeUpdateEmail
} from 'firebase/auth';
import { deleteField,
  getFirestore, doc, getDoc, getDocs, setDoc as fsSetDoc, updateDoc as fsUpdateDoc, collection, query, where, orderBy,
  writeBatch as fsWriteBatch, runTransaction as fsRunTransaction, serverTimestamp, arrayUnion, limit,
  deleteDoc as fsDeleteDoc,
} from 'firebase/firestore';
// Free plan: 50,000 database reads a day. Big lists (leads, students, enquiries, receipts…) are read once and kept for
// 10 minutes while moving between pages; any save clears the copy, and ↻ always fetches fresh.
const LCACHE = new Map();
const cacheClear = () => LCACHE.clear();
async function cachedList(key, fn, ttl = 10 * 60e3) {
  const c = LCACHE.get(key);
  if (c && Date.now() - c.at < ttl) return c.data.map((x) => ({ ...x }));
  const data = await fn(); LCACHE.set(key, { at: Date.now(), data }); return data.map((x) => ({ ...x }));
}
// "View as" (Director looking at someone else's app): nothing is ever saved
const VA_ERR = () => Promise.reject(new Error('View as: nothing is saved while you are viewing the app as someone else.'));
const vaOn = () => typeof S !== 'undefined' && !!S.viewAs;
const setDoc = (...a) => { if (vaOn()) return VA_ERR(); cacheClear(); return fsSetDoc(...a); };
const updateDoc = (...a) => { if (vaOn()) return VA_ERR(); cacheClear(); return fsUpdateDoc(...a); };
const deleteDoc = (...a) => { if (vaOn()) return VA_ERR(); cacheClear(); return fsDeleteDoc(...a); };
const runTransaction = (...a) => { if (vaOn()) return VA_ERR(); cacheClear(); return fsRunTransaction(...a); };
const writeBatch = (...a) => { cacheClear(); const b = fsWriteBatch(...a), commit = b.commit.bind(b); b.commit = () => { if (vaOn()) return VA_ERR(); cacheClear(); return commit(); }; return b; };
import { firebaseConfig } from './config.js';
import { getMessaging, getToken, isSupported as fcmSupported, onMessage } from 'firebase/messaging';
import qrcode from 'qrcode-generator';
import { buildApprovedCopy, findNames, istText } from './apprstamp.js';

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);
// A second, separate Firebase sign-in used only to prove that a person owns an email address (email link)
const fbv = initializeApp(firebaseConfig, 'verify'), authV = getAuth(fbv), dbV = getFirestore(fbv);
const normEmail = (e) => String(e || '').trim().toLowerCase();
async function emailVerified(e) { e = normEmail(e); if (!e) return false; try { return (await getDoc(doc(db, 'emailChecks', e))).exists(); } catch (x) { return false; } }
async function sendEmailCheck(e) {
  e = normEmail(e); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error('Please enter a valid email address.');
  try { await sendSignInLinkToEmail(authV, e, { url: appLink('ve=1&em=' + encodeURIComponent(e)), handleCodeInApp: true }); }
  catch (err) { if (/operation-not-allowed/.test(String(err.code || err.message))) throw new Error('Email checking is not switched on yet. The school will switch it on soon – your email is saved.'); throw err; }
}
// Our own page for the links in Firebase emails (Templates → Customize action URL = this app's address)
// ---------- In-app pop-ups (never the browser's own "… says" boxes) ----------
// Print views (receipts, letters, forms) open inside the app with Print and Close – never a new browser tab
function inAppWin() {
  let html = '', fr = null;
  const show = () => {
    const m = document.createElement('div'); m.className = 'pvbg';
    m.innerHTML = '<div class="prbar"><button class="btn small" id="pvprint">Print / Save as PDF</button><button class="btn ghost small" id="pvclose">✕ Close</button></div><iframe class="pvfr" title="Print view"></iframe>';
    document.body.appendChild(m); fr = m.querySelector('iframe'); fr.srcdoc = html;
    m.querySelector('#pvprint').onclick = () => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { /* ignore */ } };
    m.querySelector('#pvclose').onclick = () => m.remove();
  };
  return { document: { write: (t) => { html += t; }, close: () => show() }, print: () => { try { fr && fr.contentWindow.print(); } catch (e) { /* ignore */ } }, focus: () => {}, close: () => { const x = $('.pvbg'); if (x) x.remove(); } };
}

// Names of children and parents are always written in CAPITALS (addresses, emails and notes are left as typed)
const NAME_SEL = '#c_name,#father_name,#mother_name,#pn,#sn,#kids [data-f="name"],#cpn,#fm_oname,#pfc,#pfp,.ckn';
document.addEventListener('input', (e) => {
  const t = e.target; if (!t || !t.matches || !t.matches(NAME_SEL) || t.value === t.value.toUpperCase()) return;
  const a = t.selectionStart, b = t.selectionEnd; t.value = t.value.toUpperCase(); try { t.setSelectionRange(a, b); } catch (x) { /* not a text box */ }
});
function askBox(msg, { input = false, value = '', ok = 'OK', cancel = 'Cancel', danger = false, optional = false, chips = [] } = {}) {
  return new Promise((resolve) => {
    const m = document.createElement('div'); m.className = 'askbg';
    m.innerHTML = `<div class="askbox" role="dialog" aria-modal="true"><div class="askmsg">${esc(String(msg)).replace(/\n/g, '<br>')}</div>
      ${input && chips.length ? `<div class="row" style="gap:6px;margin:8px 0 6px;flex-wrap:wrap">${chips.map((c) => `<button type="button" class="pill askchip" style="cursor:pointer;font:inherit;font-size:13px;border:1px solid #c9cfe0;background:#F3F5FA;padding:5px 10px">${esc(c)}</button>`).join('')}</div>` : ''}
      ${input ? `<textarea class="askin" rows="2">${esc(value)}</textarea><div class="err askerr"></div>` : ''}
      <div class="row" style="justify-content:flex-end;gap:8px;margin-top:14px">${cancel ? `<button class="btn ghost small askno">${esc(cancel)}</button>` : ''}<button class="btn small askok" ${danger ? 'style="background:#B3261E;border-color:#B3261E"' : ''}>${esc(ok)}</button></div></div>`;
    document.body.appendChild(m);
    const inp = m.querySelector('.askin'), done = (v) => { m.remove(); document.removeEventListener('keydown', key); resolve(v); };
    const okf = () => { if (!input) return done(true); const v = inp.value.trim(); if (!v && !optional) { m.querySelector('.askerr').textContent = 'Please type something first.'; inp.focus(); return; } done(v); };
    const key = (e) => { if (e.key === 'Escape') done(input ? null : false); if (e.key === 'Enter' && !e.shiftKey && input) { e.preventDefault(); okf(); } };
    document.addEventListener('keydown', key);
    m.querySelector('.askok').onclick = okf;
    m.querySelectorAll('.askchip').forEach((c) => (c.onclick = () => { const t = c.textContent, v = inp.value.trim(); inp.value = !v ? t : v.includes(t) ? v : v + '. ' + t; inp.focus(); }));
    if (m.querySelector('.askno')) m.querySelector('.askno').onclick = () => done(input ? null : false);
    m.onclick = (e) => { if (e.target === m) done(input ? null : false); };
    setTimeout(() => (inp || m.querySelector('.askok')).focus(), 30);
  });
}
const askConfirm = (msg, o) => askBox(msg, { ok: 'Yes', cancel: 'No', ...(/delete|cancel|withdraw|permanent|reject/i.test(msg) ? { danger: true } : {}), ...o });
const askText = (msg, value = '') => askBox(msg, { input: true, value, ok: 'OK', cancel: 'Cancel', optional: /optional/i.test(msg) });

function viewAuthAction() {
  const mode = params.get('mode'), code = params.get('oobCode');
  if (mode === 'signIn') { // email check link: the email is inside the continue address
    try { const cu = new URL(params.get('continueUrl') || ''); if (!params.get('em')) params.set('em', cu.searchParams.get('em') || ''); } catch (e) { /* ignore */ }
    return viewEmailCheck();
  }
  const done = (title, msg, ok = true) => render(loginShell(title, '', `<div class="${ok ? 'note agegood' : 'note agebad'}" style="font-size:15px">${msg}</div><a class="btn block" href="${esc(location.pathname)}" style="margin-top:14px">Open the app</a>`));
  render(loginShell('One moment…', '', '<p class="muted">Checking your link…</p>'));
  const bad = (e) => done('This link has expired', /expired|invalid/i.test(String(e.code || e)) ? 'This link has expired or has already been used. Please ask for a new one.' : esc(niceError(e)), false);
  if (mode === 'verifyEmail' || mode === 'verifyAndChangeEmail') {
    checkActionCode(auth, code).then((info) => applyActionCode(auth, code).then(() => {
      const em = (info.data || {}).email || '';
      done('✓ Email verified', `<b>${esc(em)}</b> is now verified${mode === 'verifyAndChangeEmail' ? ' and linked to your login' : ''}.${mode === 'verifyAndChangeEmail' ? '<br>From now on, sign in with <b>Administrator? Sign in with email and password</b>.' : ''}`);
    })).catch(bad);
    return;
  }
  if (mode === 'recoverEmail') { checkActionCode(auth, code).then(() => applyActionCode(auth, code)).then(() => done('Email change undone', 'Your login email has been changed back. If you did not ask for the change, please reset your password now.')).catch(bad); return; }
  if (mode === 'resetPassword') {
    verifyPasswordResetCode(auth, code).then((em) => {
      render(loginShell('Choose a new password', esc(em), `<label for="np1">New password <span class="small muted">(at least 8 characters, or a number of 6 digits or more)</span></label><input id="np1" type="password" autocomplete="new-password">
        <label for="np2">New password again</label><input id="np2" type="password" autocomplete="new-password"><button class="btn block" id="npgo" style="margin-top:12px">Save new password</button><div class="err" id="err"></div>`));
      $('#npgo').onclick = () => busy($('#npgo'), async () => {
        const a = $('#np1').value, b = $('#np2').value;
        if (!(/^\d{6,}$/.test(a) || (a.length >= 8 && !/^\d+$/.test(a)))) return ($('#err').textContent = 'Use at least 8 characters, or a number of 6 digits or more.');
        if (a !== b) return ($('#err').textContent = 'The two passwords are not the same.');
        try { await confirmPasswordReset(auth, code, a); done('✓ Password changed', 'Your new password is saved. Sign in with <b>Administrator? Sign in with email and password</b>.'); } catch (e) { bad(e); }
      });
    }).catch(bad);
    return;
  }
  done('Unknown link', 'This link is not recognised.', false);
}
async function viewEmailCheck() {
  const e = normEmail(params.get('em'));
  render(loginShell('Email check', '', '<p id="vmsg">Checking your email link…</p>'));
  try {
    if (!e || !isSignInWithEmailLink(authV, location.href)) throw new Error('This link is not valid. Please send a new one from the app.');
    const cred = await signInWithEmailLink(authV, e, location.href);
    await setDoc(doc(dbV, 'emailChecks', normEmail(cred.user.email)), { at: serverTimestamp() });
    await signOut(authV);
    $('#vmsg').innerHTML = `<b style="color:#1f7a4d">✓ Your email ${esc(e)} is verified.</b><br>Thank you. You can close this page, or <a href="${esc(location.pathname)}">open the app</a>.`;
  } catch (x) { $('#vmsg').innerHTML = `<span class="err">${esc(/expired|invalid-action/i.test(String(x.code || x)) ? 'This link has expired or was already used. Please send a new one from the app.' : (x.message || niceError(x)))}</span>`; }
}

// ---------- constants ----------
export const CAMPUSES = {
  SMART: 'Smart Campus, Madhavaram',
  STAR: 'Star Campus, Villivakkam'
};
const GRADES = ['Pre-KG', 'LKG', 'UKG', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8', 'Grade 9'];
// Classes and sections that run (Settings → Classes). 2027-28: Star Pre-KG–Grade 5, Smart Pre-KG–Grade 9.
const DEFAULT_CLASSES = {
  STAR: GRADES.slice(0, 8).map((g) => ({ g, s: ['A'], cap: 30 })),
  SMART: GRADES.map((g) => ({ g, s: g === 'Grade 9' ? ['A', 'B'] : ['A'], cap: 30 })),
};
const classList = (c) => (S.classes && S.classes[c]) || DEFAULT_CLASSES[c] || [];
const gradesFor = (c) => classList(c).map((x) => x.g);
const sectionsFor = (c, g) => (classList(c).find((x) => x.g === g) || { s: ['A'] }).s;
const GRADES_FOR = new Proxy({}, { get: (_, c) => gradesFor(c) });
// ---------- Age for each class (minimum only). Settings → Age for each class: cut-off date, the eligible (recommended) LKG age and
// the lowest LKG age accepted with a parent declaration. Pre-KG is one year less; each class above LKG one year more. ----------
const AGE_DEF = { cutoff: '2027-03-31', lkgMonths: 48, lkgMinMonths: 44 };
const ageCfg = () => { const a = S.app || {}, rec = Number(a.ageLkgMonths) || AGE_DEF.lkgMonths; return { cutoff: a.ageCutoff || AGE_DEF.cutoff, lkgMonths: rec, lkgMinMonths: Math.min(rec, a.ageLkgMinMonths != null ? Number(a.ageLkgMinMonths) : AGE_DEF.lkgMinMonths) }; };
const minMonthsFor = (grade, low) => { const i = GRADES.indexOf(grade), c = ageCfg(); return i < 0 ? null : (low ? c.lkgMinMonths : c.lkgMonths) + (i - 1) * 12; };
function monthsOn(dob, on) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob || '')) return null;
  const [y, m, d] = dob.split('-').map(Number), [Y, M, D] = on.split('-').map(Number);
  let n = (Y - y) * 12 + (M - m); if (D < d) n--; return n;
}
// age in years, months and days on a date (e.g. 4 years 3 months 20 days)
function ageYMD(dob, on) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob || '') || !/^\d{4}-\d{2}-\d{2}/.test(on || '')) return '';
  const [y, m, d] = dob.split('-').map(Number), [Y, M, D] = on.slice(0, 10).split('-').map(Number);
  let mo = (Y - y) * 12 + (M - m), dd = D - d;
  if (dd < 0) { mo--; dd += new Date(Date.UTC(Y, M - 1, 0)).getUTCDate(); }
  if (mo < 0) return '';
  const yy = Math.floor(mo / 12), mm = mo % 12, pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return [pl(yy, 'year'), mm ? pl(mm, 'month') : '', dd ? pl(dd, 'day') : ''].filter(Boolean).join(' ');
}
const ymTxt = (n) => `${Math.floor(n / 12)} year${Math.floor(n / 12) === 1 ? '' : 's'}${n % 12 ? ` ${n % 12} month${n % 12 === 1 ? '' : 's'}` : ''}`;
// ok: may apply · warn: below the eligible age but accepted with a parent declaration · fits: the highest class the child may apply for
function ageCheck(dob, grade, ageOk) {
  const c = ageCfg(), age = monthsOn(dob, c.cutoff), need = minMonthsFor(grade), low = minMonthsFor(grade, true);
  if (age === null || need === null) return null;
  const fits = [...GRADES].reverse().find((g) => age >= minMonthsFor(g, true)) || '';
  const relaxed = !!(ageOk && ageOk.grade === grade);
  return { ymd: ageYMD(dob, c.cutoff), age, need, low, ok: age >= low || relaxed, warn: !relaxed && age >= low && age < need, relaxed, fits, cutoff: c.cutoff };
}
const AGE_DECL = (name, grade) => `I request the school to consider ${name} for ${grade}. I understand that the school will decide on the admission, and that if government or board age rules require it later, or ${name} moves to a school or state that follows a different age rule, ${name} may need to repeat a class – in this school or another. I will sign this request at the campus office on the Interaction Slot day.`;
const ageLine = (r, name = 'The child', grade = 'this class', staff = false) => {
  if (!r) return '';
  const on = esc(ordDate(r.cutoff)), nm = esc(name), gr = esc(grade), age = `<b>${(r.ymd || ymTxt(r.age))}</b>`, nep = `The age for ${gr} is <b>${ymTxt(r.need)}</b>, in line with NEP 2020`;
  const fitWarn = r.fits && r.age < minMonthsFor(r.fits);
  const relax = ''; // the internal "considered from" age is for the school only – never shown to parents
  if (r.relaxed) return `${nm} will be ${age} on ${on} – <b>age relaxation approved</b> by the school.`;
  if (r.warn && staff) return `⚠️ ${nep}. ${nm} will be ${age} on ${on} – within the school's relaxation (from <b>${ymTxt(r.low)}</b>, for staff only). Undertaking letter needed.`;
  if (r.warn) return `⚠️ ${nep}. ${nm} will be ${age} on ${on}. You can apply for <b>age relaxation</b> – it will be considered with an <b>undertaking letter</b> signed by the parent. This is only a request – the school decides after the Student Interaction.`;
  if (r.ok) return staff ? `✅ ${nm} will be ${age} on ${on} – the right age for this class (${gr}: ${ymTxt(r.need)}, NEP 2020).` : `🎉 <b>Good news! ${nm} is eligible for ${gr}.</b> ${nm} will be ${age} on ${on}. ${nep}.`;
  if (staff) return `⛔ <b>Below the age for ${gr}.</b> ${nm} will be ${age} on ${on}; ${gr} needs at least <b>${ymTxt(r.low)}</b>.${r.fits ? ` Fits <b>${esc(r.fits)}</b>.` : ''}`;
  if (r.fits && fitWarn) return `${nm} will be ${age} on ${on}. ${nep}${relax}. ${nm} <b>can be considered for ${esc(r.fits)}</b> on an undertaking letter from the parent (the age for ${esc(r.fits)} is ${ymTxt(minMonthsFor(r.fits))}). Please choose <b>${esc(r.fits)}</b>, or contact the campus office for more details.`;
  if (r.fits) return `🎉 <b>Good news – ${nm} is eligible for ${esc(r.fits)}.</b> ${nm} will be ${age} on ${on}. ${nep}${relax}. Please choose <b>${esc(r.fits)}</b>, or contact the campus office for more details.`;
  return `${nm} will be ${age} on ${on}. ${nep}${relax}. ${nm} is too young for Pre-KG this year – please contact the campus office, and we will be happy to plan for next year.`;
};
// Who can do what. admin = Management (everything) · office = Admin office (admissions & students of their campus)
// accounts = fees · hr = staff list · teacher = class lists
const ROLE_LABEL = { admin: 'Management (everything)', office: 'Admin office (admissions & students)', calldesk: 'Call desk (leads & calls)', accounts: 'Accounts (fees)', hr: 'HR (staff)', teacher: 'Teacher (class lists)', none: 'No login' };
const ROLE_SHORT = { admin: 'Management', office: 'Admin office', calldesk: 'Call desk', accounts: 'Accounts', hr: 'HR', teacher: 'Teacher', none: 'No login' };
const STAFF_ROLES = ['admin', 'office', 'calldesk', 'accounts', 'hr', 'teacher'];
const myRole = () => S.profile?.role || '';
const myCampus = () => (myRole() === 'admin' ? 'BOTH' : S.profile?.campus || 'BOTH');
const campusOk = (c) => myCampus() === 'BOTH' || myCampus() === c;
const canAdm = (c) => myRole() === 'admin' || (myRole() === 'office' && campusOk(c));
function accessFor(desig) {
  const d = String(desig || '').toUpperCase();
  if (/PRINCIPAL|CORRESPONDENT|DIRECTOR/.test(d)) return 'admin';
  if (/\bHR\b/.test(d)) return 'hr';
  if (/ADMIN MANAGER|ASST\.? ?ADMIN|ADMIN INCHARGE/.test(d)) return 'office';
  if (/CALL DESK|TELE ?CALLER|CALLER|FRONT OFFICE|RECEPTION/.test(d)) return 'calldesk';
  if (/ACCOUNT/.test(d)) return 'accounts';
  if (/TEACHER|USTAD|COORDINATOR|HEAD OF DEPARTMENT|\bHOD\b|\bPET\b/.test(d)) return 'teacher';
  return 'none';
}
const campusCode = (v) => (/both/i.test(v || '') ? 'BOTH' : /smart|madhav/i.test(v || '') ? 'SMART' : /star|villi/i.test(v || '') ? 'STAR' : 'BOTH');
const campusName = (c) => (c === 'BOTH' ? 'Both' : c === 'SMART' ? 'Smart' : 'Star');
const SOURCES = ['Facebook / Instagram ad', 'YouTube', 'Google search', 'School website', 'Friend or parent referral', 'Poster / hoarding', 'Newspaper', 'Walked past the school', 'Other'];
const STATUS = ['Enquiry', 'Application submitted', 'Slot booked', 'Documents verified', 'Interaction done', 'Parents Meeting done', 'Admission Offered', 'Enrolment Confirmed'];
const DEFAULT_NAMES = {
  appFee: 'Application & Registration Fee',
  enrolFee: 'Enrolment Fee',
  advanceFee: 'Advance Enrolment Fee',
  concession: 'Early Enrolment Concession',
  waiver: 'Enrolment Fee Waiver',
  kitFee: 'Learning kit (part of Term 1 Fee)',
  tuitionFee: 'Tuition Fee',
  transport: 'Transport Charges',
  assessment: 'Student Interaction',
  slot: 'Interaction Slot',
  parentsMeeting: 'Parents Meeting',
  offered: 'Admission Offered',
  notOffered: 'Admission could not be offered',
  confirmed: 'Enrolment Confirmed',
  reservation: 'Reservation Period'
};
const NAME_LABELS = {
  appFee: '₹500 application fee', enrolFee: '₹25,000 one-time fee', advanceFee: '₹10,000 paid early',
  concession: '₹5,000 discount', waiver: 'Zero fee till 31 Jan (Smart)', kitFee: 'Books, uniform, accessories',
  tuitionFee: 'Term fees', transport: 'Bus fee', assessment: 'Student interaction (about 2 hours)',
  slot: 'Interaction date and time', parentsMeeting: 'Meeting with Principal and VP', offered: 'Selected',
  notOffered: 'Not offered', confirmed: 'Seat confirmed', reservation: '5 working days to pay early'
};
const DEFAULT_ADMISSION = {
  year: '27',
  SMART: { prefix: 'SMT', digits: 4 },
  STAR: { prefix: 'STR', digits: 4 }
};

// ---------- small helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
// Date of birth shown as DD-MM-YYYY (stored as YYYY-MM-DD)
// One date style everywhere: "Wed, 16 Dec 2026"; date of birth without the day: "01 Aug 2017"
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], WDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const toDateObj = (v) => { if (!v) return null; if (v.toDate) return v.toDate(); if (v.seconds) return new Date(v.seconds * 1000); if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(v + 'T12:00:00+05:30'); const d = new Date(v); return isNaN(d) ? null : d; };
const istParts = (d) => { const x = new Date(d.getTime() + 5.5 * 3600e3); return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), w: x.getUTCDay(), h: x.getUTCHours(), mi: x.getUTCMinutes() }; };
const dmy = (v, day = false) => { const d = toDateObj(v); if (!d) return v ? String(v) : ''; const p = istParts(d); return `${day ? WDAY[p.w] + ', ' : ''}${String(p.d).padStart(2, '0')} ${MON[p.m]} ${p.y}`; };
const dmyTime = (v) => { const d = toDateObj(v); if (!d) return v ? String(v) : ''; const p = istParts(d); const h = p.h % 12 || 12; return `${dmy(d)}, ${h}:${String(p.mi).padStart(2, '0')} ${p.h < 12 ? 'am' : 'pm'}`; };
const fmtDob = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? dmy(d, false) : d || '');
const FOLD_MEM = new Map(); // which collapsible cards the person opened or closed (kept while the app is open)
// Collapsible cards: a card with data-fold opens/closes when its heading is clicked. data-fold="open" starts open.
function foldCards(root) {
  root.querySelectorAll('.card[data-fold]').forEach((c) => {
    const h = c.querySelector(':scope > h2');
    if (!h || c.dataset.bound) return;
    c.dataset.bound = '1';
    c.classList.add('fold');
    const key = c.dataset.key;
    if (key && FOLD_MEM.has(key)) { if (!FOLD_MEM.get(key)) c.classList.add('closed'); }
    else if (c.dataset.fold !== 'open') c.classList.add('closed');
    h.setAttribute('role', 'button'); h.tabIndex = 0;
    const t = (e) => { if (e.target.closest('button,a,input,select')) return; c.classList.toggle('closed'); if (key) FOLD_MEM.set(key, !c.classList.contains('closed')); };
    h.addEventListener('click', t);
    h.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t(e); } });
  });
}
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mobile10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const emailFor = (m) => `${mobile10(m)}@users.egs-app.in`;
const pwFor = (pin) => `EGS#${pin}#pin`; // Firebase needs 6+ characters; parents type 4 digits
const randomToken = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
const appLink = (params) => `${location.origin}${location.pathname}?${params}`;
const fmtDate = (ts) => dmy(ts);

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('on'), 3200);
}
function niceError(e) {
  const c = e?.code || '';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'Mobile number or PIN is not correct.';
  if (c.includes('too-many-requests')) return 'Too many wrong tries. Please wait a few minutes and try again.';
  if (c.includes('email-already-in-use')) return 'This mobile number already has a login. Please sign in instead.';
  if (c.includes('network')) return 'No internet connection. Please check and try again.';
  if (c.includes('permission-denied')) return 'You do not have permission for this.';
  return e?.message || 'Something went wrong. Please try again.';
}
function render(html, wide = false) {
  document.body.classList.toggle('wide', wide);
  $('#app').innerHTML = html;
}
async function busy(btn, fn) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Please wait…';
  try { return await fn(); } finally { btn.disabled = false; if (btn.textContent === 'Please wait…') btn.textContent = old; }
}

// ---------- state ----------
const S = { app: {}, profile: null, names: { ...DEFAULT_NAMES }, admission: { ...DEFAULT_ADMISSION }, tab: '' };
const N = (k) => S.names[k] || DEFAULT_NAMES[k] || k;

async function loadSettings() {
  try {
    const n = await getDoc(doc(db, 'settings', 'names'));
    if (n.exists()) S.names = { ...DEFAULT_NAMES, ...n.data() };
    if (/Diagnostic/i.test(S.names.assessment || '')) S.names.assessment = DEFAULT_NAMES.assessment; // renamed 16 Dec 2026
    const a = await getDoc(doc(db, 'settings', 'admission'));
    if (a.exists()) S.admission = { ...DEFAULT_ADMISSION, ...a.data() };
    const ap = await getDoc(doc(db, 'settings', 'app'));
    if (ap.exists()) S.app = ap.data();
    const sl = await getDoc(doc(db, 'settings', 'slots'));
    if (sl.exists()) S.slots = sl.data();
    const spl = await getDoc(doc(db, 'settings', 'slotPlan'));
    if (spl.exists()) S.slotPlan = spl.data();
    const cl = await getDoc(doc(db, 'settings', 'classes'));
    if (cl.exists()) S.classes = cl.data();
  } catch (e) { /* defaults are fine */ }
}

// ---------- start ----------
const params = new URLSearchParams(location.search);

onAuthStateChanged(auth, async (user) => {
  if (params.get('mode') && params.get('oobCode')) return viewAuthAction();
  if (params.has('ve')) return viewEmailCheck();
  if (params.get('form') === 'enquiry') return viewEnquiryForm();
  if (params.get('invite')) return viewInvite(params.get('invite'));
  if (params.get('pinreset')) return viewPinReset(params.get('pinreset'));
  if (params.has('verify')) return viewVerify(params.get('verify') || '');
  if (params.has('onboard')) return viewOnboard(params.get('onboard') || '');
  if (params.has('join') && !user) return viewJoin();
  if (params.has('setup')) return viewSetup();
  if (!user) return viewLogin();
  try {
    const p = await getDoc(doc(db, 'users', user.uid));
    if (!p.exists()) {
      render(`<div class="wrap"><div class="center"><h2>Account not set up</h2><p class="muted">Please use the link the school sent you on WhatsApp.</p><button class="btn ghost" id="out">Sign out</button></div></div>`);
      $('#out').onclick = () => signOut(auth);
      return;
    }
    S.profile = { id: user.uid, ...p.data() };
    if (S.profile.role === 'left') {   // staff who have left: no access (a parent keeps the parent view – their role is 'parent')
      render(`<div class="wrap"><div class="center"><h2>Staff access has ended</h2><p class="muted">This login is no longer active. For any question, please contact the school office.</p><button class="btn ghost" id="out">Sign out</button></div></div>`);
      $('#out').onclick = () => signOut(auth); return;
    }
    await loadSettings();
    if (S.profile.role === 'admin' && S.app.uploadUrl) publishServerUrl();
    if (params.get('paid')) return afterCashfree(params.get('paid'));
    if (params.get('tab') || params.get('ntag')) {   // opened from a phone notification
      const link = location.href, x = { tag: params.get('ntag') || '' };
      history.replaceState(null, '', location.pathname);
      return openLink(link, x);
    }
    return route();
  } catch (e) {
    render(`<div class="wrap"><div class="center"><p class="err">${esc(niceError(e))}</p><button class="btn ghost" id="out">Sign out</button></div></div>`);
    $('#out').onclick = () => signOut(auth);
  }
});

// Staff who are also parents use one login and switch between views.
const isStaffRole = () => STAFF_ROLES.includes(S.profile?.role);
const canSwitch = () => isStaffRole() && !!S.profile?.familyId;
function route() {
  const mode = sessionStorage.getItem('egs_mode');
  if (params.has('apply') && S.profile?.familyId && !S.applyDone) { S.applyDone = true; history.replaceState(null, '', location.pathname); return openApplyLink(); }
  if (isStaffRole() && !(canSwitch() && mode === 'parent')) { if (!vaOn()) setTimeout(() => { if (!LV_WARM) lvWarm(); setTimeout(() => { try { lvPrefetch(); } catch (e) { /* */ } }, 2500); }, 1200); return S.profile.role === 'teacher' ? viewTeacher() : viewAdmin(); }
  return viewParent();
}
// ?apply – straight to the application form: the child whose ₹500 is paid and whose form is not sent yet
async function openApplyLink() {
  let kids = [];
  try { kids = demoFix((await getDocs(query(collection(db, 'students'), where('familyId', '==', S.profile.familyId)))).docs.map((d) => ({ id: d.id, ...d.data() }))); } catch (e) { return viewParent(); }
  const open = kids.filter((k) => (k.status || 'Enquiry') === 'Enquiry' && !k.appSubmitted);
  const ready = open.filter((k) => !payFirst(k) || appFeeIn(k));
  if (ready.length === 1) return viewApplication(ready[0]);
  if (!ready.length && open.length === 1) return payFirst(open[0]) ? viewPayFirst(open[0]) : viewAppIntro(open[0]);
  if (!open.length) toast('There is no application form waiting – your form has been sent.');
  return viewParent();
}
function switchTo(mode) { sessionStorage.setItem('egs_mode', mode); route(); }

// ---------- sign in ----------
const classRange = (c) => { const g = gradesFor(c); return g.length ? `${g[0]} to ${g[g.length - 1]}` : ''; };
const campusChips = () => `<div class="campuses"><a class="campus" href="https://www.google.com/maps/search/?api=1&query=Elite+Global+School+Kosappur+Madhavaram+Chennai+600060" target="_blank" rel="noopener"><b>Smart Campus</b><span>Madhavaram</span><em>${classRange('SMART')}</em><i>📍 See location on map</i></a><a class="campus" href="https://www.google.com/maps/search/?api=1&query=Elite+Global+Nursery+and+Primary+School+Kumaraswamy+Nagar+Villivakkam+Chennai+600049" target="_blank" rel="noopener"><b>Star Campus</b><span>Villivakkam</span><em>${classRange('STAR')}</em><i>📍 See location on map</i></a></div>`;
function heroHtml(title, sub, kicker = '', extra = '') {
  return `<div class="hero"><div class="in"><span class="logo"><img src="logo-full.png" alt="Elite Global School" width="110" height="64"></span>${kicker ? `<span class="kicker">${kicker}</span>` : '<div style="height:16px"></div>'}<h1>${title}</h1><p>${sub}</p>${extra}</div></div>`;
}
function loginShell(title, sub, inner, kicker = '', foot = '') {
  if (foot) return `<div class="wrap">${heroHtml(title, sub, kicker)}<div class="form"><div class="card">${inner}</div></div><div class="foot">${foot}</div></div>`;
  return `<div class="wrap">${heroHtml(title, sub, kicker)}<div class="form"><div class="card">${inner}</div></div>
  ${isStandalone() ? '' : `<div class="foot"><button id="inst" class="linkbtn" style="${window.__inst || isIOS() ? '' : 'display:none'}">📲 Install the Elite Global app on this phone</button></div>`}
  <div class="foot">Elite Global School is run by V.M. Yoosuf Educational &amp; Charitable Trust.<br>${POLICY_LINKS}</div></div>`;
}
const POLICY_LINKS = '<button type="button" class="linkbtn" data-pubhelp>Help &amp; FAQs</button> · <a href="terms.html" target="_blank" rel="noopener">Terms &amp; Conditions</a> · <a href="refunds.html" target="_blank" rel="noopener">Refunds &amp; Cancellations</a> · <a href="contact.html" target="_blank" rel="noopener">Contact Us</a>';
const pinField = (id, label) => `<label for="${id}">${label}</label>
  <div class="pinwrap"><input id="${id}" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="current-password" placeholder="••••"><button type="button" class="pinshow" data-pinshow="${id}" aria-label="Show PIN">Show</button></div>`;
// Show / hide a PIN so people can check what they typed
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-pinshow]'); if (!b) return;
  const i = document.getElementById(b.dataset.pinshow); if (!i) return;
  const show = i.type === 'password'; i.type = show ? 'text' : 'password'; b.textContent = show ? 'Hide' : 'Show'; b.setAttribute('aria-label', show ? 'Hide PIN' : 'Show PIN'); i.focus();
});

function viewLogin() {
  const saved = localStorage.getItem('egs_mobile') || '';
  render(loginShell('Welcome back', 'Parents and staff: sign in with your mobile number and PIN.', `
    <label for="m">Mobile number</label>
    <input id="m" type="tel" inputmode="numeric" maxlength="14" placeholder="98765 43210" value="${esc(saved)}" autocomplete="username">
    ${pinField('p', '4-digit PIN')}
    <label style="display:flex;gap:10px;align-items:center;font-weight:500"><input id="keep" type="checkbox" checked style="width:20px;min-height:20px"> Keep me signed in on this device</label>
    <button class="btn block" id="go" style="margin-top:12px">Sign in</button>
    <div class="err" id="err"></div>
    <p class="small muted">First time here? <a href="${esc(appLink('join'))}"><b>Set up your login here</b></a> with your registered mobile number.<br>Forgot your PIN? Please contact the school office.</p>
    <p class="small" style="text-align:center;margin-top:4px"><button class="linkbtn" id="admlog">Administrator? Sign in with email and password</button></p>`));
  $('#admlog').onclick = () => viewAdminLogin();
  const go = async () => {
    const m = mobile10($('#m').value), pin = $('#p').value.trim();
    if (m.length !== 10) return ($('#err').textContent = 'Please enter your 10-digit mobile number.');
    if (!/^\d{4}$/.test(pin)) return ($('#err').textContent = 'Please enter your 4-digit PIN.');
    await busy($('#go'), async () => {
      try {
        await setPersistence(auth, $('#keep').checked ? browserLocalPersistence : browserSessionPersistence);
        localStorage.setItem('egs_mobile', m);
        await signInWithEmailAndPassword(auth, emailFor(m), pwFor(pin));
      } catch (e) {
        if (/invalid-credential|wrong-password|user-not-found/.test(String(e.code))) $('#err').innerHTML = 'Mobile number or PIN is not correct. Tap <b>Show</b> to check the PIN.<br><span class="small">Management who secured their login with email: use <b>Administrator? Sign in with email and password</b> below. Forgot your PIN? The school office can send you a link to set a new one.</span>';
        else $('#err').textContent = niceError(e);
      }
    });
  };
  $('#go').onclick = go;
  $('#p').onkeydown = (e) => { if (e.key === 'Enter') go(); };
}

// ---------- Administrator: email + password, with a reset link to the email ----------
function viewAdminLogin() {
  render(loginShell('Administrator sign in', 'Sign in with your email (or mobile number) and password.', `
    <label for="ae">Email or mobile number</label><input id="ae" type="text" autocomplete="username" placeholder="your email address">
    <label for="ap">Password</label><input id="ap" type="password" autocomplete="current-password">
    <label style="display:flex;gap:10px;align-items:center;font-weight:500"><input id="keep" type="checkbox" checked style="width:20px;min-height:20px"> Keep me signed in on this device</label>
    <button class="btn block" id="go" style="margin-top:12px">Sign in</button><div class="err" id="err"></div>
    <p class="small" style="margin-top:10px"><button class="linkbtn" id="fpw">Forgot password? Send a reset link to my email</button> · <button class="linkbtn" id="back">Back</button></p>`));
  const em = () => { const v = $('#ae').value.trim(); return v.includes('@') ? v.toLowerCase() : emailFor(v); };
  const go = () => busy($('#go'), async () => {
    try { await setPersistence(auth, $('#keep').checked ? browserLocalPersistence : browserSessionPersistence); await signInWithEmailAndPassword(auth, em(), $('#ap').value); }
    catch (e) { $('#err').textContent = /invalid|wrong|not-found/i.test(String(e.code || e)) ? 'Email or password is not correct.' : niceError(e); }
  });
  $('#go').onclick = go; $('#ap').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $('#back').onclick = () => viewLogin();
  $('#fpw').onclick = () => busy($('#fpw'), async () => {
    const v = $('#ae').value.trim(); if (!v.includes('@')) return ($('#err').textContent = 'Type your email address first.');
    try { await sendPasswordResetEmail(auth, v.toLowerCase()); } catch (e) { /* same message either way */ }
    $('#err').innerHTML = '<span style="color:#1f7a4d">If this email belongs to an administrator, a reset link has been sent to it. Check the inbox (and spam).</span>';
  });
}
function secureLoginCard() {
  const u = auth.currentUser; if (!u || S.profile.role !== 'admin') return '';
  const done = !/@users\.egs-app\.in$/.test(u.email || '');
  return `<div class="card" data-fold data-key="set-secure"><h2>My login security <span class="fsum">${done ? 'email ' + esc(u.email) + ' · reset by email' : '4-digit PIN – please secure it'}</span></h2>
    ${done ? `<p class="small" style="margin:0">You sign in with <b>${esc(u.email)}</b> and your password (<i>Administrator? Sign in with email</i> on the sign-in page). Forgot it? Use <b>Forgot password</b> there – the reset link comes to this email.</p>` : `
    <p class="small" style="margin:0 0 8px">Replace your 4-digit PIN with a strong password, and link your email so you can reset it yourself. Staff and parents keep their 4-digit PIN.</p>
    <div class="grid2"><div><label for="sl_pin">Your current 4-digit PIN</label><input id="sl_pin" type="password" inputmode="numeric" maxlength="4" autocomplete="current-password"></div>
    <div><label for="sl_em">Email for reset links</label><input id="sl_em" type="email" value="${esc(S.profile.email || '')}" placeholder="your email address"></div>
    <div><label for="sl_p1">New password <span class="small muted">(at least 8 characters, or a 6-digit number or longer)</span></label><input id="sl_p1" type="password" autocomplete="new-password"></div>
    <div><label for="sl_p2">New password again</label><input id="sl_p2" type="password" autocomplete="new-password"></div></div>
    <button class="btn" id="sl_go" style="margin-top:10px">Secure my login</button><div id="sl_out" class="small" style="margin-top:8px"></div>`}</div>`;
}
function bindSecureLogin() {
  if (!$('#sl_go')) return;
  $('#sl_go').onclick = () => busy($('#sl_go'), async () => {
    const pin = $('#sl_pin').value.trim(), em = $('#sl_em').value.trim().toLowerCase(), p1 = $('#sl_p1').value, p2 = $('#sl_p2').value, out = $('#sl_out');
    if (!/^\d{4}$/.test(pin)) return (out.textContent = 'Enter your current 4-digit PIN.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return (out.textContent = 'Enter a valid email.');
    if (!(/^\d{6,}$/.test(p1) || (p1.length >= 8 && !/^\d+$/.test(p1)))) return (out.textContent = 'Use at least 8 characters, or a number of 6 digits or more.');
    if (p1 !== p2) return (out.textContent = 'The two passwords are not the same.');
    const u = auth.currentUser;
    try {
      await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, pwFor(pin)));
      await updatePassword(u, p1);
      await verifyBeforeUpdateEmail(u, em);
      out.innerHTML = `<span style="color:#1f7a4d"><b>Done.</b> Your password is changed. We have sent a link to <b>${esc(em)}</b> – open it and click it to link your email.</span><br>From now on, sign in with <b>Administrator? Sign in with email and password</b> on the sign-in page – with your mobile number until the email is linked, then with ${esc(em)}. Your 4-digit PIN no longer works.`;
    } catch (e) { out.textContent = /wrong-password|invalid-credential/.test(String(e.code)) ? 'The current PIN is not correct.' : niceError(e); }
  });
}

// ---------- common sign-up link for parents of current students: ?join ----------
async function publishServerUrl() {
  try {
    const cur = await getDoc(doc(db, 'settings', 'age')).then((d) => (d.exists() ? d.data().serverUrl : '')).catch(() => '');
    if (cur === S.app.uploadUrl) return;
    await setDoc(doc(db, 'settings', 'age'), { serverUrl: S.app.uploadUrl }, { merge: true });
    await setDoc(doc(db, 'settings', 'public'), { serverUrl: S.app.uploadUrl }, { merge: true }).catch(() => {});
  } catch (e) { /* not important */ }
}
async function joinCall(body) {
  let url = '';
  for (const id of ['public', 'age']) { try { const d = await getDoc(doc(db, 'settings', id)); if (d.exists() && d.data().serverUrl) { url = d.data().serverUrl; break; } } catch (e) { /* next */ } }
  if (!url) throw new Error('This is not switched on yet. Please contact the school office.');
  let res; const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 30000);
  try { res = await fetch(url, { method: 'POST', body: JSON.stringify(body), signal: ctl.signal }); }
  catch (e) { throw new Error(e.name === 'AbortError' ? 'The school server is taking too long. Please try again in a minute.' : 'No internet connection. Please try again.'); }
  finally { clearTimeout(tm); }
  const out = await res.json().catch(() => ({}));
  if (!out.ok) throw new Error(out.error || 'Something went wrong. Please try again.');
  return out;
}
const JOIN_OFFICES = 'Smart Campus, Madhavaram – <a href="tel:+919677792342">96777 92342</a><br>Star Campus, Villivakkam – <a href="https://wa.me/919498070404" target="_blank" rel="noopener">94980 70404 (WhatsApp)</a>';
function joinKeyFields(p) {
  return `<label for="${p}d">Your child's date of birth</label><input id="${p}d" type="date">
    <p class="small muted" style="margin:4px 0 0">or, if you know it,</p><label for="${p}a">Admission number</label><input id="${p}a" placeholder="e.g. 26517" autocomplete="off">`;
}
// ---------- Verify an approved document (public: no login needed; opened from the QR code on every page) ----------
async function verifyCall(body) {
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 45000);
  try { const r = await fetch(APPR_URL_DEFAULT, { method: 'POST', body: JSON.stringify({ ...body, action: 'verify' }), signal: ctl.signal }); const o = await r.json(); if (!o.ok) throw new Error(o.error || 'Could not check.'); return o; }
  catch (e) { throw new Error(e.name === 'AbortError' ? 'The check is taking too long. Please try again.' : e.message || 'No internet connection.'); }
  finally { clearTimeout(tm); }
}
function viewVerify(ref0) {
  const isSlip = (v) => /^EGS-\d{4}-\d{2}-[A-Z0-9]{3,12}[.\s/]+[A-Z0-9]{8}$/i.test(String(v).trim());
  render(loginShell('Verify a document or payslip', 'Elite Global School', `
    <p class="small muted" style="margin:0 0 10px">Scan the QR code on an approved document or a salary slip – it opens this page and checks it. You can also type the number: <b>APR-261226-1A2B3C</b> for a document, or the slip number and code for a payslip, e.g. <b>EGS-2026-11-EGS043.1A2B3C4D</b>.</p>
    <label for="vref">Reference number</label>
    <div class="row" style="gap:8px"><input id="vref" class="grow" placeholder="APR-… or EGS-YYYY-MM-ID.CODE" value="${esc(ref0)}" style="text-transform:uppercase"><button class="btn" id="vgo">Check</button></div>
    <label for="vfile" style="margin-top:14px">Check a PDF copy (optional)</label>
    <input id="vfile" type="file" accept="application/pdf">
    <p class="small muted" style="margin:4px 0 0">The file is checked on this device – it is not uploaded.</p>
    <div id="vout" style="margin-top:14px"></div>`, '', 'Questions about a document or payslip? Smart Campus <a href="tel:+919677792342">96777 92342</a> · Star Campus <a href="https://wa.me/919498070404" target="_blank" rel="noopener">94980 70404</a> (WhatsApp)'));
  const out = $('#vout');
  const show = (r, fileMsg) => {
    if (r.kind === 'payslip') {
      out.innerHTML = !r.found ? '<div class="note" style="border-left:4px solid #B42318;background:#FDE8E8">✗ <b>Not found.</b> The slip number and code do not match any salary slip issued by Elite Global School. Please check them, or contact the school.</div>'
        : `<div class="kid" style="border:2px solid #1f7a4d;border-radius:12px;padding:14px"><div class="small muted">${esc(r.slip)}</div><div style="font-size:17px;font-weight:700;margin:2px 0 6px">Salary slip · ${esc(r.month)}</div><div><b style="color:#1f7a4d">✓ ISSUED BY ELITE GLOBAL SCHOOL</b></div>
          <table style="margin-top:10px"><tr><td class="muted">Name</td><td><b>${esc(r.name)}</b></td></tr><tr><td class="muted">Employee ID</td><td>${esc(r.empId)}</td></tr><tr><td class="muted">Designation</td><td>${esc(r.designation)}</td></tr><tr><td class="muted">Paid days</td><td>${esc(String(r.paidDays))}</td></tr><tr><td class="muted">Gross earnings</td><td>₹${Number(r.gross).toLocaleString('en-IN')}</td></tr><tr><td class="muted">Net pay</td><td><b>₹${Number(r.net).toLocaleString('en-IN')}</b></td></tr></table>
          <p class="small muted" style="margin:10px 0 0">The figures on the slip must match these exactly. Issued ${esc(istText(r.issuedAt))}.</p></div>`;
      return;
    }
    if (!r.found) { out.innerHTML = `<div class="note" style="border-left:4px solid #B42318;background:#FDE8E8">✗ <b>Not found.</b> ${fileMsg ? 'This file does not match any approved document of Elite Global School.' : 'No document has this reference number. Please check the number on the page.'}</div>`; return; }
    const ok = ['approved', 'shared'].includes(r.status);
    const st = ok ? '<b style="color:#1f7a4d">✓ APPROVED</b>' : r.status === 'pending' ? '<b style="color:#8A5A00">Waiting for approval – NOT approved yet</b>' : r.status === 'rejected' ? '<b style="color:#B42318">✗ REJECTED – not approved</b>' : '<b style="color:#B42318">✗ WITHDRAWN – not approved</b>';
    out.innerHTML = `${fileMsg || ''}<div class="kid" style="border:2px solid ${ok ? '#1f7a4d' : '#E9A13B'};border-radius:12px;padding:14px">
      <div class="small muted">${esc(r.ref)}</div><div style="font-size:17px;font-weight:700;margin:2px 0 6px">${esc(r.title)}</div><div>${st}${ok && r.approvedAt ? ` on ${esc(istText(r.approvedAt))}` : ''}</div>
      ${r.pages ? `<div class="small" style="margin-top:6px">The approved copy has <b>${r.pages} pages</b>. Every page must show this reference number.</div>` : ''}
      <div style="margin-top:10px">${(r.approvers || []).map((a) => `<div class="small" style="margin:3px 0">${a.status === 'approved' ? '✓' : a.status === 'rejected' ? '✗' : '…'} <b>${esc(a.name)}</b>${a.designation ? ' · ' + esc(a.designation) : ''}${a.at ? ' · ' + esc(istText(a.at)) : ''}</div>`).join('')}</div>
      <p class="small muted" style="margin:10px 0 0">Each approval was given with a one-time code sent to the approver's official school email.</p></div>`;
  };
  const go = () => busy($('#vgo'), async () => {
    const ref = $('#vref').value.trim().toUpperCase(); if (!/^APR-\d{6}-[0-9A-F]{6}$/.test(ref) && !isSlip(ref)) return (out.innerHTML = '<p class="err">Enter the number as printed, e.g. APR-261226-1A2B3C, or EGS-2026-11-EGS043.1A2B3C4D for a payslip.</p>');
    try { show(await verifyCall({ ref })); } catch (e) { out.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  });
  $('#vgo').onclick = go; $('#vref').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $('#vfile').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return; out.innerHTML = '<p class="muted">Checking…</p>';
    try {
      const sha = await shaHex(await f.arrayBuffer()), r = await verifyCall({ sha });
      if (r.found) $('#vref').value = r.ref;
      const msg = !r.found ? '' : r.match === 'copy' ? '<div class="note" style="border-left:4px solid #1f7a4d;background:#E6F6EC;margin-bottom:10px">✓ <b>This file is exactly the approved copy.</b> Nothing in it has been changed.</div>'
        : '<div class="note" style="border-left:4px solid #E9A13B;background:#FFF4DB;margin-bottom:10px">This file is the <b>original sent for approval</b>, without the approval stamps. The approved copy is the one with the stamps and the reference on every page.</div>';
      show(r, msg || 'nomatch');
    } catch (er) { out.innerHTML = `<p class="err">${esc(er.message)}</p>`; }
  };
  if (ref0) go();
}
function viewJoin() {
  render(loginShell('Welcome to the Elite Parent App', 'Assalamu Alaikum WRWB and Warm Greetings.', `
    <div class="jn-intro"><b>First time here? Set up your login in three steps:</b>
      <ol><li>Enter the <b>mobile number registered with the school</b>.</li><li>Enter your child's <b>date of birth</b> (or admission number) so we can find your child.</li><li><b>Choose your own 4-digit PIN.</b> Keep it private – the school will never ask for it.</li></ol>
      <span>Next time, just sign in with your mobile number and PIN.</span></div>
    <label for="jm">Your mobile number (registered with the school)</label>
    <input id="jm" type="tel" inputmode="numeric" maxlength="14" placeholder="98765 43210" autocomplete="tel">
    ${joinKeyFields('j')}
    <button class="btn block" id="jgo" style="margin-top:14px">Continue</button>
    <div id="jout"></div>
    <p class="small muted" style="margin-top:12px">Already set your PIN? <a href="${location.pathname}">Sign in</a></p>`));
  $('#jgo').onclick = () => busy($('#jgo'), async () => {
    const m = mobile10($('#jm').value), dob = $('#jd').value, adm = $('#ja').value.trim();
    if (m.length !== 10) return ($('#jout').innerHTML = '<p class="err">Please enter your 10-digit mobile number.</p>');
    if (!dob && !adm) return ($('#jout').innerHTML = "<p class=\"err\">Please enter your child's date of birth (or admission number).</p>");
    try {
      const r = await joinCall({ action: 'join', mobile: m, dob, adm });
      if (r.found && r.invite) { location.href = appLink('invite=' + r.invite); return; }
      if (r.found && r.hasLogin) { $('#jout').innerHTML = `<div class="note" style="margin-top:12px">This number already has a login. <a href="${location.pathname}"><b>Sign in</b></a> with your mobile number and PIN. Forgot your PIN? Please call the campus office:<br>${JOIN_OFFICES}</div>`; return; }
      if (r.reason === 'other') { $('#jout').innerHTML = `<div class="note" style="margin-top:12px">We found your child, but the family login is on another number: <b>${esc(r.masked)}</b>. Please use that number. If it has changed, please call ${esc(r.office || 'the campus office')}.</div>`; return; }
      joinFindForm(r.reason === 'nomatch' ? 'This mobile number is registered, but the date of birth / admission number did not match. Please check it, or find your child below.' : 'We could not find this mobile number. Let us find your child – we will show the number registered with us.');
    } catch (e) { $('#jout').innerHTML = `<p class="err">${esc(niceError(e))}</p>`; }
  });
}
function joinFindForm(msg) {
  $('#jout').innerHTML = `<div class="note" style="margin-top:12px">${esc(msg)}</div>
    <h3 style="margin:14px 0 4px">Find my child</h3>
    <div class="grid2"><div><label for="fc">Campus</label><select id="fc"><option value="">Choose…</option><option value="STAR">Star Campus, Villivakkam</option><option value="SMART">Smart Campus, Madhavaram</option></select></div>
    <div><label for="fg">Class now (2026–27)</label><select id="fg"><option value="">Choose…</option>${GRADES.slice(0, -1).map((g) => `<option>${g}</option>`).join('')}</select></div></div>
    <label for="fn">Child's name</label><input id="fn" autocomplete="off">
    ${joinKeyFields('f')}
    <button class="btn block" id="fgo" style="margin-top:12px">Find</button><div id="fout"></div>`;
  $('#fgo').onclick = () => busy($('#fgo'), async () => {
    const body = { action: 'joinFind', campus: $('#fc').value, grade: $('#fg').value, name: $('#fn').value.trim(), dob: $('#fd').value, adm: $('#fa').value.trim() };
    if (!body.campus || !body.grade || !body.name) return ($('#fout').innerHTML = "<p class=\"err\">Please choose the campus and class, and type your child's name.</p>");
    if (!body.dob && !body.adm) return ($('#fout').innerHTML = "<p class=\"err\">Please enter your child's date of birth (or admission number).</p>");
    try {
      const r = await joinCall(body);
      $('#fout').innerHTML = r.found
        ? `<div class="note" style="margin-top:12px;border-color:#0B7A1F">The number registered with us is <b style="font-size:1.15em">${esc(r.masked)}</b>.<br>Please go back and use this number. If this number is not correct or you want to change it, please contact the office: ${esc(r.office)}.</div>`
        : `<div class="note" style="margin-top:12px">We could not find your child with these details. Please call the campus office:<br>${JOIN_OFFICES}</div>`;
    } catch (e) { $('#fout').innerHTML = `<p class="err">${esc(niceError(e))}</p>`; }
  });
}

// ---------- invite: set PIN ----------
async function viewInvite(tok) {
  let inv;
  try {
    const d = await getDoc(doc(db, 'invites', tok));
    inv = d.exists() ? d.data() : null;
  } catch (e) { inv = null; }
  if (!inv || inv.used) {
    render(loginShell('Link not valid', 'This link has already been used or has expired.', `<a class="btn block" href="${location.pathname}">Go to sign in</a>`));
    return;
  }
  const hello = inv.role === 'parent' ? 'Welcome to <span>Elite Global</span>' : 'Welcome to the <span>team</span>';
  render(loginShell(hello, `Hello ${esc(inv.name || '')}, set your 4-digit PIN to start.`, `
    <label for="m">Your mobile number</label>
    <input id="m" type="tel" inputmode="numeric" maxlength="14" placeholder="The number this link was sent to">
    ${pinField('p1', 'Choose a 4-digit PIN')}
    ${pinField('p2', 'Type the PIN again')}
    <button class="btn block" id="go" style="margin-top:14px">Set PIN and continue</button>
    <div class="err" id="err"></div>
    <p class="small muted">Keep your PIN private. Your mobile number is your login ID.</p>`));
  $('#go').onclick = () => busy($('#go'), async () => {
    const m = mobile10($('#m').value), p1 = $('#p1').value.trim(), p2 = $('#p2').value.trim();
    if (m !== inv.mobile) return ($('#err').textContent = 'This link was sent to a different mobile number.');
    if (!/^\d{4}$/.test(p1)) return ($('#err').textContent = 'The PIN must be 4 digits.');
    if (p1 !== p2) return ($('#err').textContent = 'The two PINs do not match.');
    if (/^(\d)\1{3}$/.test(p1) || p1 === '1234') return ($('#err').textContent = 'Please choose a less obvious PIN.');
    try {
      await setPersistence(auth, browserLocalPersistence);
      const cred = await createUserWithEmailAndPassword(auth, emailFor(m), pwFor(p1));
      const b = writeBatch(db);
      const prof = { mobile: m, name: inv.name || '', role: inv.role, invite: tok, created: serverTimestamp() };
      if (inv.familyId) prof.familyId = inv.familyId;
      if (inv.staffRole) prof.staffRole = inv.staffRole;
      if (inv.campus) prof.campus = inv.campus;
      if (inv.staffId) prof.staffId = inv.staffId;
      b.set(doc(db, 'users', cred.user.uid), prof);
      b.update(doc(db, 'invites', tok), { used: true, usedAt: serverTimestamp() });
      await b.commit();
      localStorage.setItem('egs_mobile', m);
      location.replace(location.pathname);
    } catch (e) { $('#err').textContent = niceError(e); }
  });
}

// ---------- first-time setup (Director) ----------
async function viewSetup() {
  let done = false;
  try { done = (await getDoc(doc(db, 'config', 'setup'))).exists(); } catch (e) { done = true; }
  if (done) {
    render(loginShell('Already set up', 'The first administrator has already been created.', `<a class="btn block" href="${location.pathname}">Go to sign in</a>`));
    return;
  }
  render(loginShell('First-time <span>setup</span>', 'Create the first administrator (Director). This page works only once.', `
    <label for="n">Your name</label><input id="n" placeholder="Full name">
    <label for="m">Your mobile number</label><input id="m" type="tel" inputmode="numeric" maxlength="14">
    ${pinField('p1', 'Choose a 4-digit PIN')}${pinField('p2', 'Type the PIN again')}
    <button class="btn block" id="go" style="margin-top:14px">Create administrator</button><div class="err" id="err"></div>`));
  $('#go').onclick = () => busy($('#go'), async () => {
    const n = $('#n').value.trim(), m = mobile10($('#m').value), p1 = $('#p1').value.trim();
    if (!n || m.length !== 10) return ($('#err').textContent = 'Please enter your name and 10-digit mobile.');
    if (!/^\d{4}$/.test(p1) || p1 !== $('#p2').value.trim()) return ($('#err').textContent = 'PINs must be 4 digits and match.');
    try {
      const cred = await createUserWithEmailAndPassword(auth, emailFor(m), pwFor(p1));
      const b = writeBatch(db);
      b.set(doc(db, 'users', cred.user.uid), { mobile: m, name: n, role: 'admin', staffRole: 'Director', created: serverTimestamp() });
      b.set(doc(db, 'config', 'setup'), { by: cred.user.uid, at: serverTimestamp() });
      b.set(doc(db, 'settings', 'names'), DEFAULT_NAMES);
      b.set(doc(db, 'settings', 'admission'), DEFAULT_ADMISSION);
      await b.commit();
      location.replace(location.pathname);
    } catch (e) { $('#err').textContent = niceError(e); }
  });
}

// ---------- shared pieces ----------
// ---------- App notifications (Firebase Cloud Messaging) ----------
const VAPID = 'BCGw6g9Qx0kNCtq2qdCpWms_jtCdRGuMTpB2W82aV2gSGu2u0PSSscmQKS551wtGQ_XQCMUSVxWlaTCPgP4EHj8';
async function pushState() {
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return isIOS() && !isStandalone() ? 'ios-install' : 'no';
  if (!(await fcmSupported().catch(() => false))) return isIOS() && !isStandalone() ? 'ios-install' : 'no';
  return Notification.permission; // 'granted' | 'denied' | 'default'
}
async function enablePush(silent) {
  try {
    if (Notification.permission !== 'granted') { const p = await Notification.requestPermission(); if (p !== 'granted') { if (!silent) toast('Notifications were not allowed. You can allow them in your browser settings.'); return false; } }
    const reg = await navigator.serviceWorker.ready;
    const token = await getToken(getMessaging(fb), { vapidKey: VAPID, serviceWorkerRegistration: reg });
    if (!token) return false;
    if ((S.profile.fcm || []).includes(token)) return true;
    const list = [...(S.profile.fcm || []).filter((t) => t !== token).slice(-4), token];   // up to 5 phones / computers per person
    await updateDoc(doc(db, 'users', auth.currentUser.uid), { fcm: list, fcmAt: serverTimestamp() });
    S.profile.fcm = list;
    if (!silent) toast('Notifications are on for this phone.');
    return true;
  } catch (e) { if (!silent) toast('Could not turn on notifications: ' + (e.message || e)); return false; }
}
// Small bar under the header: "Turn on notifications"
async function pushBar() {
  const box = $('#pushbar'); if (!box || !auth.currentUser || !S.profile) return;
  const st = await pushState();
  if (st === 'granted') { enablePush(true); box.innerHTML = ''; return; }   // keep this phone's token fresh
  if (st === 'no' || st === 'denied' || localStorage.getItem('egs_pushno') === '1') { box.innerHTML = ''; return; }
  const ios = st === 'ios-install';
  box.innerHTML = `<div class="pushbar"><span>🔔 ${ios ? 'To get school notifications on your iPhone, first <b>install the app</b> (Share → Add to Home Screen), then open it from the home screen.' : 'Get a notification on this phone for payments, slots, admission news' + (myRole() === 'parent' ? '' : ' and new enquiries') + '.'}</span>
    ${ios ? '<button class="btn small" id="inst">How to install</button>' : '<button class="btn small" id="pushon">Turn on notifications</button>'}<button class="linkbtn small" id="pushno">Not now</button></div>`;
  const on = $('#pushon'); if (on) on.onclick = () => busy(on, async () => { if (await enablePush(false)) box.innerHTML = ''; });
  $('#pushno').onclick = () => { localStorage.setItem('egs_pushno', '1'); box.innerHTML = ''; };
}
// "Install app": Android / Chrome / Edge get the real install prompt; iPhone gets the Add to Home Screen steps
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function installBtn() {
  if (isStandalone()) return '';
  return `<button id="inst" title="Install the app" style="${window.__inst || isIOS() ? '' : 'display:none'}">Install app</button>`;
}
function bindInstall() { /* handled by one click listener for every page */ }
document.addEventListener('click', (ev) => { const b = ev.target.closest && ev.target.closest('#inst'); if (b) { ev.preventDefault(); doInstall(b); } });
async function doInstall(b) {
  {
    if (window.__inst) { window.__inst.prompt(); const r = await window.__inst.userChoice.catch(() => ({})); if (r.outcome === 'accepted') b.remove(); window.__inst = null; return; }
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="mbox"><h2 style="margin:0 0 8px">Install on your iPhone</h2><ol style="margin:0 0 12px;padding-left:20px;line-height:1.7">
      <li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button at the bottom (the square with an arrow pointing up).</li><li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol>
      <p class="small muted" style="margin:0 0 12px">The Elite Global icon appears on your home screen and opens like an app.</p><button class="btn block" id="mclose">OK</button></div>`;
    document.body.appendChild(m); m.querySelector('#mclose').onclick = () => m.remove();
  }
}
function topBar(title, sub, switchLabel = '') {
  const sw = canSwitch() && switchLabel ? `<button id="sw" title="${esc(switchLabel)}">${esc(switchLabel)}</button>` : '';
  return `${vaOn() && S.profile.role === 'parent' ? vaBar() : ''}<div class="top"><div class="in"><a href="#" id="home" class="homelink" title="Home"><img class="mark" src="logo-mark.png" alt="Home"></a><div class="t"><small>${esc(sub)}${S.profile && S.profile.employeeId && document.body.dataset.view !== 'parent' ? ' · ' + esc(S.profile.employeeId) : ''}</small><h1>${esc(title)}</h1></div>${sw}${installBtn()}${S.profile && !['parent', 'teacher'].includes(S.profile.role) && document.body.dataset.view !== 'parent' ? '' : '<button id="helpb" title="Help and FAQs">Help</button>'}<button id="bell" title="Notifications" aria-label="Notifications"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg><b id="belln" class="bn" hidden></b></button><button id="rf" title="Refresh" aria-label="Refresh">↻</button><button id="out" title="Sign out" aria-label="Sign out"><span class="lbl">Sign out</span><svg class="ico" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg></button></div></div><div id="pushbar"></div>`;
}
function bindOut() {
  if ($('#vaback')) $('#vaback').onclick = endViewAs;
  $('#out').onclick = () => { if (vaOn()) return endViewAs(); sessionStorage.removeItem('egs_mode'); signOut(auth); };
  const rf = $('#rf'); if (rf) rf.onclick = () => location.reload(); // fresh data and the newest version of the app
  // Parent pages other than Home get a Back button next to Help (goes to Home)
  if (document.body.dataset.view === 'parent' && !$('#kids') && !$('#backb') && $('#helpb')) {
    const bb = document.createElement('button'); bb.id = 'backb'; bb.title = 'Back to Home'; bb.innerHTML = '← Back';
    bb.title = 'Back'; $('#helpb').before(bb); bb.onclick = () => { window.scrollTo(0, 0); if (S.preview) return viewParent(S.preview); const f = S.pBack; if (f) return f(); S.ptab = 'home'; viewParent(); };
  }
  const hb = $('#helpb'); if (hb) hb.onclick = () => { if (document.body.dataset.view === 'parent') return parentTab('help'); if (myRole() === 'teacher') return viewTeacherHelp(); S.tab = 'help'; viewAdmin(); window.scrollTo(0, 0); };
  const hm = $('#home'); if (hm) hm.onclick = (e) => { e.preventDefault(); window.scrollTo(0, 0); route(); }; // logo = home
  // keep the step bar of the form just under the fixed header
  const top = $('.top'); if (top) document.documentElement.style.setProperty('--toph', top.offsetHeight + 'px');
  const tb = $('.tabs'); document.documentElement.style.setProperty('--tabsh', (tb ? tb.offsetHeight : 0) + 'px');
  bindInstall();
  pushBar();
  bindBell();
  bottomNav();
  const sw = $('#sw');
  if (sw) sw.onclick = () => switchTo(document.body.dataset.view === 'parent' ? 'staff' : 'parent');
}
function statusPill(s) {
  const st = s.status || 'Enquiry';
  if (s.existing && !['Withdrawn'].includes(st)) { const ch = (s.cont2728 || {}).choice;
    if (ch === 'continue') return '<span class="pill g">Continuing in 2027–28</span>';
    if (ch === 'discontinue') return '<span class="pill r">Moving on from Elite</span>';
    if (ch === 'talk') return '<span class="pill y">We will call you</span>';
    return '<span class="pill g">Current student</span>'; }
  if (st === 'Enrolment Confirmed') return `<span class="pill g">${esc(N('confirmed'))}</span>`;
  if (st === 'Admission Offered') return `<span class="pill y">${esc(N('offered'))}</span>`;
  if (st === 'Withdrawn') return `<span class="pill r">Withdrawn</span>`;
  if (st === 'Admission could not be offered') return `<span class="pill r">${esc(N('notOffered'))}</span>`;
  return `<span class="pill">${esc(st)}</span>`;
}

// ---------- parent ----------
// Parent Home: welcome band with what needs attention (all screen sizes; wider on computers)
function famHero(p, kids) {
  const first = (x) => esc(String(x || '')); // children are always shown by full name
  const hr = new Date().getHours(), hi = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const todo = [];
  kids.forEach((k) => {
    const st = k.status || 'Enquiry', go = `data-goto="${k.id}"`;
    if (k.existing) return;
    let f = {}; try { f = feeInfo(k); } catch (e) { /* ignore */ }
    if (st === 'Enquiry') todo.push(`<li><span class="dot o"></span><span>Finish <b>${first(k.name)}</b>'s application form</span><button class="linkbtn" ${go}>Open</button></li>`);
    if (f.showAdvance && !(k.parentPay || {}).advance && !k.advanceFee) todo.push(`<li><span class="dot r"></span><span>Pay the ₹10,000 for <b>${first(k.name)}</b> by <b>${esc(niceDay(f.resEnd).replace(/^\w+, 0?/, ''))}</b> to save ₹5,000</span><button class="linkbtn" ${go}>View</button></li>`);
    if (st === 'Application submitted') todo.push(`<li><span class="dot o"></span><span>Choose an Interaction Slot for <b>${first(k.name)}</b></span><button class="linkbtn" ${go}>Choose</button></li>`);
    if (st === 'Admission Offered' && f.balance > 0) todo.push(`<li><span class="dot r"></span><span>Pay the balance fees for <b>${first(k.name)}</b></span><button class="linkbtn" ${go}>View</button></li>`);
  });
  const ck = kids.filter((k) => isContKid(k) && !k.cont2728 && contOpen());
  const camp = (kids.find((k) => k.campus) || {}).campus, tel = camp === 'STAR' ? '919498070404' : '919677792342';
  const names = (ks) => ks.map((k) => first(k.name)).join(' and ');
  const top = ck.length
    ? `<section class="yb"><div class="yb-art">${SKYLINE}</div><div class="yb-in"><div class="yb-k">Your next step · by ${esc(niceDay(CONT_DEADLINE()).replace(/^\w+, 0?/, ''))}</div>
        <h2>Share your 2027–28 plans</h2><p>See what's new at Elite next year, then tell us your plans for ${names(ck)}.</p>
        <button class="btn gold" data-cont="${ck[0].id}">Open →</button>
        ${todo.length ? `<div class="yb-also"><div class="hero-t">Also to do <b>${todo.length}</b></div><ul class="htodo">${todo.join('')}</ul></div>` : ''}</div></section>`
    : todo.length ? `<section class="card todo1"><div class="hero-t">Needs your attention <b>${todo.length}</b></div><ul class="htodo">${todo.join('')}</ul></section>` : '';
  return top + `<section class="hello"><div><div class="hero-k">${hi}</div><h2>${esc(p.name || 'Parent')}</h2></div>
    <div class="hero-q"><button class="btn small gold" id="hq_pay">Payments &amp; receipts</button><button class="btn small ghost" id="hq_fam">My family</button>${tel === '919498070404' ? `<a class="btn small ghost" href="https://wa.me/${tel}" target="_blank" rel="noopener">WhatsApp the campus</a>` : `<a class="btn small ghost" href="tel:+${tel}">Call the campus</a>`}<a class="btn small ghost" href="https://wa.me/${tel}" target="_blank" rel="noopener">WhatsApp</a></div></section>`;
}
// Current-student families: until a child is confirmed for 2027–28, the app shows only the welcome and the 2027–28 plans
const contGated = (k) => !!k && k.existing && isContKid(k) && (k.cont2728 || {}).choice !== 'continue';
const famGated = () => (S.famKids || []).length > 0 && S.famKids.every((k) => k.existing) && !S.famKids.some((k) => (k.cont2728 || {}).choice === 'continue');
const initials = (n) => String(n || '').trim().split(/\s+/).filter((w) => w.length > 1).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
// Demo family (for showing the parent app to Management): every phone starts fresh – the welcome shows again,
// and the 2027–28 answers are kept only on that phone, never saved for the school
const demoFix = (kids) => { kids.forEach((x) => { if (!x.demo) return; let c = null; try { c = JSON.parse(localStorage.getItem('egs_demo_cont_' + x.id) || 'null'); } catch (e) { /* none */ } if (c) x.cont2728 = c; else delete x.cont2728; }); return kids; };
async function viewParent(pv) {
  S.pBack = null;
  if (!pv && S.preview) pv = S.preview; // buttons inside the preview (Back from a page) stay in the preview
  const p = pv ? { name: pv.parentName || 'Parent', familyId: 'preview' } : S.profile;
  document.body.dataset.view = 'parent';
  render(`<div class="wrap">${pv ? pvBar() : ''}${topBar(`Hello, ${(p.name || '').split(' ')[0] || 'Parent'}`, 'Elite Global School', 'Staff view')}<div class="body" id="kids"><div class="muted">Loading…</div></div></div>`);
  bindOut();
  if (pv) bindPvBar();
  if (!p.familyId) { $('#kids').innerHTML = '<div class="card">Your children will appear here once the school links them to your account.</div>'; return; }
  try {
    const kids = pv ? pv.kids : demoFix((await getDocs(query(collection(db, 'students'), where('familyId', '==', p.familyId)))).docs.map((d) => ({ id: d.id, ...d.data() })));
    if (!pv && kids.some((x) => x.demo && x.demoUntil && Date.now() > Date.parse(x.demoUntil))) { $('#kids').innerHTML = '<div class="card"><h2>This demo has ended</h2><p class="muted" style="margin:0">Thank you for looking at the Elite Global School parent app.</p></div>'; setTimeout(() => signOut(auth), 6000); return; }
    if (!pv) { S.famKids = kids; bottomNav(); }
    if (!kids.length) { $('#kids').innerHTML = '<div class="card">No children are linked yet. Please contact the school office.</div>'; return; }
    let cur = kids.find((x) => x.id === (S.curKid || localStorage.getItem('egs_curkid'))) || kids.find((x) => !x.existing && !['Withdrawn', 'Admission could not be offered'].includes(x.status)) || kids[0];
    S.curKid = cur.id; try { localStorage.setItem('egs_curkid', cur.id); } catch (e) { /* private mode */ }
    const k = cur, first = (x) => String(x.name || ''); // full name – many children share a first name
    // header: the child's name, and a profile switcher (top right)
    const tt = $('.top .t'); if (tt) tt.innerHTML = `<small>${esc(k.grade || '')} · ${esc(CAMPUSES[k.campus] || '')}</small><h1>${esc(k.name)}</h1>`;
    const av = (x, cls = '') => `<span class="av ${cls} ${x.campus === 'STAR' ? 'star' : ''}">${esc(initials(x.name))}</span>`;
    if (!$('#kidsw') && $('#helpb')) $('#helpb').insertAdjacentHTML('beforebegin', `<div class="kswrap"><button id="kidsw" class="kidsw" aria-haspopup="true" title="Switch child">${av(k, 'sm')}<span class="kswn">${esc(first(k))}</span>${kids.length > 1 ? '<span class="kswc">▾</span>' : ''}</button>
      <div class="kswmenu" id="kswmenu" hidden><div class="kswh">${esc(p.name || 'Parent')}</div>${kids.map((x) => `<button data-kid="${x.id}" class="${x.id === k.id ? 'on' : ''}">${av(x)}<span><b>${esc(x.name)}</b><small>${esc(x.grade || '')} · ${esc(campusShort(x.campus))}</small></span>${x.id === k.id ? '<i>✓</i>' : ''}</button>`).join('')}
      <button data-kmenu="fam"><span class="av ghost">👪</span><span><b>My family</b><small>Contact details</small></span></button>
      <button data-kmenu="welcome"><span class="av ghost">ℹ️</span><span><b>About this app</b><small>How it works · install</small></span></button></div></div>`);
    const camp = k.campus, tel = camp === 'STAR' ? '919498070404' : '919677792342';
    const d = k.existing && isContKid(k) && (k.cont2728 || {}).choice === 'continue' ? feeDues(k) : null;
    const nx = contPlan(k), cc = k.cont2728 || {};
    const others = kids.filter((x) => x.id !== k.id);
    const tile = (id, ic, t, sub, attrs = '') => `<button class="kdt" id="${id}" ${attrs}><i>${ic}</i><b>${t}</b><small>${sub}</small></button>`;
    // every parent sees the welcome once, right after the first login (it can be opened again from the profile menu)
    const welcomed = !S.forceWelcome && ((!!(S.profile || {}).welcomedAt && !kids.some((x) => x.demo)) || (() => { try { return localStorage.getItem('egs_welcome2_' + p.familyId) === '1'; } catch (e) { return true; } })());
    if (!pv && (!welcomed || contGated(k))) {
      const yr = contPlan(k), cc = k.cont2728 || {}, fn = first(k), ddl = esc(niceDay(CONT_DEADLINE()).replace(/^\w+, 0?/, ''));
      const ios = isIOS();
      const ico = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
      const I = { plan: ico('<path d="M4 19V6a2 2 0 0 1 2-2h12v15H6a2 2 0 0 0-2 2z"/><path d="M8 8h6M8 12h6"/>'), fee: ico('<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19M7 15h3"/>'),
        hw: ico('<path d="M4 4h12l4 4v12H4z"/><path d="M8 12h8M8 16h5"/>'), bell: ico('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>'),
        lock: ico('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'), home: ico('<path d="M12 18h.01"/><rect x="7" y="2.5" width="10" height="19" rx="2.5"/>') };
      const photo = imgUrl(k.campus === 'STAR' ? 'campus-star.jpg' : 'campus-smart.jpg');
      $('#kids').innerHTML = !welcomed ? `
        <section class="wl2">
          <div class="wl2-hero plain"><div class="wl2-art">${SKYLINE}</div>
            <img src="logo-full.png" alt="Elite Global School" class="wl2-logo">
            <div class="wl2-k">Official app of Elite Global School</div>
            <h1>Assalamu Alaikum WRWB and Warm Greetings, ${esc(String(p.name || '').split(' ')[0] || 'dear parent')}</h1>
            <p>Welcome to the Elite Global School app. From now on, the school will communicate with you through this app – circulars, updates, fees and your child's information will all be shared here, rather than on WhatsApp or Telegram.</p></div>
          <div class="wl2-body">
            <div class="wl2-row">
              <div class="wl2-tip"><span>${I.home}</span><div><b>Please install or bookmark this app</b><small class="wl2-how"><span>🍎 <b>iPhone:</b> open in <b>Safari</b> → tap <b>Share</b> (□↑) → <b>Add to Home Screen</b> → <b>Add</b>.</span><span>🤖 <b>Android:</b> in <b>Chrome</b> → tap <b>⋮</b> → <b>Add to Home screen</b> (or <b>Install app</b>).</span><span>💻 <b>Computer:</b> bookmark this page (Ctrl + D).</span></small>${installBtn().replace('id="inst"', 'id="inst" class="btn ghost small"')}</div></div>
              <div class="wl2-tip"><span>${I.bell}</span><div><b>Allow notifications</b><small>So that important messages from the school reach your phone straight away. On iPhone, notifications work once the app is added to the Home Screen.</small></div></div></div>
            <button class="btn gold block wl2-go" id="wl_go">Continue</button></div></section>`
      : `<section class="kdhero ${k.campus === 'STAR' ? 'star' : 'smart'}"><div class="kdav">${esc(initials(k.name))}</div>
          <div class="kdid"><div class="kdk">2026–27 · ${esc(k.grade || '')} · ${esc(CAMPUSES[k.campus] || '')}</div><h2>${esc(k.name)}</h2>
            <div class="kdmeta">${k.admissionNo ? `Adm. No. <b>${esc(k.admissionNo)}</b>` : ''}</div></div>
          ${yr ? `<div class="kdyr"><span>2027–28</span><b>${esc(yr.next)}</b><small>${cc.choice === 'discontinue' ? 'Moving on' : cc.choice === 'talk' ? 'We will call you' : 'Awaiting your plans'}</small></div>` : ''}</section>
        ${cc.choice === 'talk'
          ? `<section class="wl2-next"><div class="wl2-ni" style="background-image:linear-gradient(135deg,rgba(18,26,58,.15),rgba(18,26,58,.55)),url('${imgUrl(yr && yr.campus === 'STAR' ? 'campus-star.jpg' : 'campus-smart.jpg')}')"><span>📞 We will call you</span></div><div class="wl2-nb"><div class="wl2-k dark">2027–28</div><h2>We will call you</h2><p>Thank you – our campus office will get back to you within 2 working days about ${esc(fn)}'s 2027–28 journey. You can update your choice until ${ddl}.</p>${contOpen() ? `<button class="btn ghost" data-cont="${k.id}">Review the plans or update my choice</button>` : ''}</div></section>`
          : cc.choice === 'discontinue'
          ? `<section class="wl2-next"><div class="wl2-ni" style="background-image:linear-gradient(135deg,rgba(18,26,58,.15),rgba(18,26,58,.55)),url('${imgUrl(yr && yr.campus === 'STAR' ? 'campus-star.jpg' : 'campus-smart.jpg')}')"><span>🤝 Thank you</span></div><div class="wl2-nb"><div class="wl2-k dark">2027–28</div><h2>Thank you for being part of the Elite family</h2><p>It has been a joy to have ${esc(fn)} with us. We wish ${esc(fn)} and your family every success, In Sha Allah. If your plans change, you can update your choice until ${ddl}.</p>${contOpen() ? `<button class="btn ghost" data-cont="${k.id}">Review the plans or change my answer</button>` : ''}</div></section>`
          : `<section class="wl2-next"><div class="wl2-ni" style="background-image:linear-gradient(135deg,rgba(18,26,58,.15),rgba(18,26,58,.55)),url('${imgUrl(yr && yr.campus === 'STAR' ? 'campus-star.jpg' : 'campus-smart.jpg')}')"><span>${esc(yr ? yr.next : '')} · 2027–28</span></div>
            <div class="wl2-nb"><div class="wl2-k dark">Planning for 2027–28 · reply by ${ddl}</div>
              <h2>${esc(fn)}'s place for 2027–28</h2>
              <p>We are delighted to have had ${esc(fn)} with us in ${esc(k.grade || '')} this year. The 2027–28 academic year brings new classroom spaces, new opportunities, upgraded infrastructure, after-school sports and much more to explore${yr && yr.star5 ? ` – with ${esc(fn)} moving to Smart Campus, Madhavaram` : ''}.</p>
              <p>We are pleased to share our plans for 2027–28 with you. All you need to do is share ${esc(fn)}'s 2027–28 journey with us on or before <b>${ddl}</b>.</p>
              <button class="btn gold block wl-cta" data-cont="${k.id}">Review the 2027–28 plans</button></div></section>`}
        <div class="wl2-more"><div class="wl2-mh">More in this app <span>– opens after you confirm ${esc(fn)}'s plans</span></div>
          <div class="wl2-mi"><div><span>${I.fee}</span>Fees &amp; receipts</div><div><span>${I.hw}</span>Homework &amp; updates</div><div><span>${I.plan}</span>Circulars</div><div><span>${I.bell}</span>Notifications</div><div><span>${ico('<path d="M20 12v9H4v-9"/><path d="M2 7h20v5H2z"/><path d="M12 22V7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>')}</span>Referral savings</div></div></div>
        ${others.length ? `<div class="kdothers"><span>Also in your family:</span>${others.map((x) => `<button data-kid="${x.id}">${av(x)}<b>${esc(first(x))}</b><small>${esc(x.grade || '')}${contGated(x) && !x.cont2728 ? ' · <em>plans to share</em>' : (x.cont2728 || {}).choice === 'continue' ? ' · ✓ confirmed' : ''}</small></button>`).join('')}</div>` : ''}`;
      const goK = (id) => { S.curKid = id; viewParent(pv); window.scrollTo(0, 0); };
      $$('[data-kid]').forEach((b) => (b.onclick = () => goK(b.dataset.kid)));
      if ($('#kidsw')) $('#kidsw').onclick = (e) => { e.stopPropagation(); const m = $('#kswmenu'); m.hidden = !m.hidden; };
      if ($('[data-kmenu="fam"]')) $('[data-kmenu="fam"]').onclick = () => (pv ? toast('Preview only.') : parentTab('fam'));
      if ($('[data-kmenu="welcome"]')) $('[data-kmenu="welcome"]').onclick = () => { S.forceWelcome = true; viewParent(pv); window.scrollTo(0, 0); };
      if ($('#wl_go')) $('#wl_go').onclick = () => { S.forceWelcome = false; try { localStorage.setItem('egs_welcome2_' + p.familyId, '1'); } catch (e) { /* private mode */ }
        if (!vaOn() && !(S.famKids || []).some((x) => x.demo)) updateDoc(doc(db, 'users', S.profile.id), { welcomedAt: new Date().toISOString() }).then(() => { S.profile.welcomedAt = new Date().toISOString(); }).catch(() => { /* kept on this phone */ });
        viewParent(pv); window.scrollTo(0, 0); };
      $$('[data-cont]').forEach((b) => (b.onclick = () => (pv ? toast('Preview only.') : viewPlans([kids.find((x) => x.id === b.dataset.cont), ...kids.filter((x) => x.id !== b.dataset.cont && isContKid(x))]))));
      return;
    }
    const banner = famHero(p, [k]).replace(/<section class="hello">[\s\S]*$/, '').replace('<section class="yb">', '<section class="yb kdbanner">');
    $('#kids').innerHTML = `
      <section class="kdhero ${k.campus === 'STAR' ? 'star' : 'smart'}"><div class="kdav">${esc(initials(k.name))}</div>
        <div class="kdid"><div class="kdk">${esc(k.existing ? '2026–27' : '2027–28 admission')} · ${esc(k.grade || '')} · ${esc(CAMPUSES[k.campus] || '')}</div><h2>${esc(k.name)}</h2>
          <div class="kdmeta">${k.admissionNo ? `Adm. No. <b>${esc(k.admissionNo)}</b>` : k.appSlNo ? `Application No. <b>${esc(k.appSlNo)}</b>` : ''} ${statusPill(k)}</div></div>
        ${k.existing && nx ? `<div class="kdyr"><span>2027–28</span><b>${esc(nx.next)}</b><small>${cc.choice === 'continue' ? '✓ Staying with Elite' : cc.choice === 'discontinue' ? 'Moving on' : cc.choice === 'talk' ? 'We will call you' : 'Plans to share'}</small></div>` : ''}</section>
      ${banner}
      <div class="kdtiles">
        ${tile('hq_pay', '💳', 'Fees &amp; receipts', d && d.bal ? `Next: ${rupees(d.fullChosen ? d.full : d.t1 || d.t2)}` : 'Pay and download')}
        ${k.existing && isContKid(k) ? tile('hq_plan', '🎒', '2027–28 plans', cc.choice === 'continue' ? 'Confirmed ✓' : cc.choice ? 'Answered' : 'Tell us by ' + esc(niceDay(CONT_DEADLINE()).replace(/^\w+, 0?/, '')), `data-cont="${k.id}"`) : ''}
        ${ttFor(k, !!pv || vaOn()) ? tile('hq_tt', '🗓️', 'Class timetable', 'Periods and subjects') : ''}
        ${tile('hq_fam', '👪', 'My family', 'Contact details')}
        ${tel === '919498070404' ? '' : `<a class="kdt" href="tel:+${tel}"><i>📞</i><b>Call the campus</b><small>${campusShort(camp)} office</small></a>`}
        <a class="kdt" href="https://wa.me/${tel}" target="_blank" rel="noopener"><i>💬</i><b>WhatsApp</b><small>Message the office</small></a></div>
      <div class="card kidcard" id="kid-${k.id}">${k.existing && !(contCardHtml(k) + paidListHtml(k)).trim() ? yearStripHtml(k) : kidBody(k)}</div>
      ${others.length ? `<div class="kdothers"><span>Also in your family:</span>${others.map((x) => `<button data-kid="${x.id}">${av(x)}<b>${esc(first(x))}</b><small>${esc(x.grade || '')}${isContKid(x) && !x.cont2728 && contOpen() ? ' · <em>2027–28 plans to share</em>' : ''}</small></button>`).join('')}</div>` : ''}
      <div class="soon"><b>Coming soon in this app</b><span>🗓️ Attendance</span><span>📚 Homework</span><span>⏰ Timetable</span><span>📢 Circulars</span></div>`;
    const go = (id) => { S.curKid = id; viewParent(pv); window.scrollTo(0, 0); };
    $$('[data-kid]').forEach((b) => (b.onclick = () => go(b.dataset.kid)));
    if ($('#kidsw')) $('#kidsw').onclick = (e) => { e.stopPropagation(); const m = $('#kswmenu'); m.hidden = !m.hidden; };
    document.addEventListener('click', (e) => { const m = $('#kswmenu'); if (m && !m.hidden && !e.target.closest('.kswrap')) m.hidden = true; });
    if ($('[data-kmenu="fam"]')) $('[data-kmenu="fam"]').onclick = () => (pv ? toast('Preview only.') : parentTab('fam'));
    if ($('[data-kmenu="welcome"]')) $('[data-kmenu="welcome"]').onclick = () => { S.forceWelcome = true; viewParent(pv); window.scrollTo(0, 0); };
    const showKid = (id) => go(id);
    $$('[data-goto]').forEach((b) => (b.onclick = () => { if (b.dataset.goto !== k.id) return showKid(b.dataset.goto); const el = $('#kid-' + k.id); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400); } }));
    if ($('#hq_pay')) $('#hq_pay').onclick = () => (pv ? toast('Preview only.') : parentTab('pay'));
    if ($('#hq_fam')) $('#hq_fam').onclick = () => (pv ? toast('Preview only.') : parentTab('fam'));
    if ($('#hq_tt')) $('#hq_tt').onclick = () => ttShow(k);
    if ($('#hq_help')) $('#hq_help').onclick = () => (pv ? toast('Preview only.') : parentTab('help'));
    $$('[data-app]').forEach((b) => (b.onclick = () => { const k = kids.find((x) => x.id === b.dataset.app); return k.appSubmitted && !k.appUnlocked && !k.reuploadNote && b.dataset.form !== '1' ? viewAppPreview(k, k.application || {}) : k.appSubmitted ? viewApplication(k) : payFirst(k) ? (appFeeIn(k) ? viewApplication(k) : viewPayFirst(k)) : viewAppIntro(k); }));
    $$('[data-adv]').forEach((b) => (b.onclick = () => payAdvance(kids.find((x) => x.id === b.dataset.adv))));
    $$('[data-cont]').forEach((b) => (b.onclick = () => (pv ? toast('Preview only.') : viewPlans([kids.find((x) => x.id === b.dataset.cont), ...kids.filter((x) => x.id !== b.dataset.cont && isContKid(x))]))));
    $$('[data-bal]').forEach((b) => (b.onclick = () => payBalance(kids.find((x) => x.id === b.dataset.bal))));
    $$('[data-slot]').forEach((b) => (b.onclick = () => viewSlots(kids.find((x) => x.id === b.dataset.slot))));
    $$('[data-slotx]').forEach((b) => (b.onclick = () => cancelSlot(kids.find((x) => x.id === b.dataset.slotx))));
    let rcs = [];
    if (!pv) try { rcs = (await getDocs(query(collection(db, 'receipts'), where('familyId', '==', p.familyId)))).docs.map((d) => d.data()); } catch (e) {}
    $$('[data-rc]').forEach((b) => (b.onclick = () => { const [sid, i] = b.dataset.rc.split('|'); const k = kids.find((x) => x.id === sid); openReceipts([paymentsOf(k)[Number(i)]].map((x) => receiptFor(k, x, rcs))); }));
    $$('[data-rcall]').forEach((b) => (b.onclick = () => { const k = kids.find((x) => x.id === b.dataset.rcall); openReceipts(paymentsOf(k).map((x) => receiptFor(k, x, rcs))); }));
    tickCountdowns(); const js = S.justSubmitted; S.justSubmitted = null; advancePopup(js ? [kids.find((x) => x.id === js) || {}, ...kids] : kids, !!pv || !!js);
  } catch (e) { $('#kids').innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; }
}

// ---------- Parent view preview (admin): see exactly what a parent sees, at any stage. Nothing is saved. ----------
const PV_STAGES = [
  ['enquiry', '1 · Just got the login (after the enquiry form)'],
  ['draft', '2 · Application started, not submitted'],
  ['paid', '3 · Application submitted + ₹500 paid'],
  ['slot', '4 · Interaction Slot booked'],
  ['offered', '5 · Admission offered'],
  ['confirmed', '6 · Enrolment confirmed'],
];
function pvKid(stage, campus, grade) {
  const now = new Date(), iso = now.toISOString(), inDays = (n) => isoDay(new Date(Date.now() + n * 864e5));
  const k = { id: 'preview-' + stage, name: 'Sample Child', grade, campus, familyId: 'preview', status: 'Enquiry', parentName: 'Sample Parent' };
  const app = { campus, grade, childName: 'Sample Child', dob: '2022-03-10' };
  if (stage === 'draft') k.application = app;
  if (['paid', 'slot', 'offered', 'confirmed'].includes(stage)) Object.assign(k, { application: app, appSubmitted: true, appSubmittedAt: iso, appFee: { amount: 500, at: iso, mode: 'Cashfree', ref: 'PREVIEW' }, appSlNo: (campus === 'SMART' ? 'SMT' : 'STR') + '/27/0000', status: 'Application submitted' });
  if (['slot', 'offered', 'confirmed'].includes(stage)) Object.assign(k, { status: 'Slot booked', slot: { date: inDays(3), time: '09:00 am', id: 'pv', arrive: '09:00 am' } });
  if (['offered', 'confirmed'].includes(stage)) Object.assign(k, { status: 'Admission Offered', admissionNo: (campus === 'SMART' ? 'SMT' : 'STR') + '270000', offeredAt: iso, docsVerified: true, interactionDone: true, meetingDone: true });
  if (stage === 'confirmed') Object.assign(k, { status: 'Enrolment Confirmed', advanceFee: { amount: 10000, at: iso, mode: 'UPI' }, payments: [{ amount: 10000, at: iso, mode: 'UPI' }] });
  return k;
}
function pvBar() {
  const pv = S.preview;
  return `<div class="pvbar"><b>${pv.label ? `Viewing as ${esc(pv.label)} – parent.` : 'Parent view – preview.'}</b> Buttons are shown but do nothing; no real data changes.
    ${pv.real ? '' : `<select id="pvst">${PV_STAGES.map(([v, l]) => `<option value="${v}" ${pv.stage === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
    <select id="pvc"><option value="STAR" ${pv.campus === 'STAR' ? 'selected' : ''}>Star Campus</option><option value="SMART" ${pv.campus === 'SMART' ? 'selected' : ''}>Smart Campus</option></select>`}
    <button class="btn small" id="pvback">← Back to staff view</button></div>`;
}
function bindPvBar() {
  const pv = S.preview;
  $('#pvback').onclick = () => { const b = pv.back; S.preview = null; document.removeEventListener('click', pvBlock, true); b ? b() : route(); };
  if ($('#pvst')) {
    const re = () => { pv.stage = $('#pvst').value; pv.campus = $('#pvc').value; pv.kids = [pvKid(pv.stage, pv.campus, pv.campus === 'SMART' ? 'Grade 2' : 'UKG')]; viewParent(pv); };
    $('#pvst').onchange = re; $('#pvc').onchange = re;
  }
}
function pvBlock(e) {
  if (!S.preview) return;
  const b = e.target.closest('button, a'); if (!b) return;
  if (b.closest('.pvbar')) return;
  if (b.closest('.modal') && /later|close|not now|✕|×|ok/i.test(b.textContent.trim())) return;
  if (b.id === 'back' || b.id === 'rf') return;
  e.preventDefault(); e.stopImmediatePropagation();
  toast('Preview: here the parent would ' + (b.textContent.trim().slice(0, 50) || 'continue') + '.');
}

// ---------- Notifications inbox (the bell 🔔): every app notification is also saved here; tapping one opens its page ----------
const NOTES = { list: [], at: 0, busy: null };
async function loadNotes(force) {
  if (!auth.currentUser || !S.profile?.id) return NOTES.list;
  if (!force && Date.now() - NOTES.at < 60000) return NOTES.list;
  if (NOTES.busy) return NOTES.busy;
  NOTES.busy = (async () => {
    try {
      const q = await getDocs(query(collection(db, 'notes'), where('uid', '==', S.profile.id), limit(150)));
      NOTES.list = q.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
      NOTES.at = Date.now();
    } catch (e) { /* rules not published yet, or offline */ }
    NOTES.busy = null; return NOTES.list;
  })();
  return NOTES.busy;
}
// Notifications already sitting in the phone's notification tray (these make the number on the app icon).
// We copy them into the bell (kept on this phone). They stay on the phone (and in the icon number) until read here.
const TRAY_KEY = 'egs_tray_notes';
const trayGet = () => { try { return JSON.parse(localStorage.getItem(TRAY_KEY) || '[]'); } catch (e) { return []; } };
const traySet = (a) => { try { localStorage.setItem(TRAY_KEY, JSON.stringify(a.slice(0, 60))); } catch (e) { /* storage blocked */ } };
async function pullTray() {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration(); if (!reg || !reg.getNotifications) return;
    const ns = await reg.getNotifications(); if (!ns.length) return;
    const have = trayGet();
    ns.forEach((n) => {
      const at = new Date(n.timestamp || Date.now()).toISOString(), id = 'tray_' + (n.timestamp || Date.now()) + '_' + (n.title || '').slice(0, 20);
      // the same notification may already be in the bell from the server: then skip it
      const dup = NOTES.list.some((x) => x.title === n.title && x.body === n.body) || have.some((x) => x.id === id);
      if (!dup) have.unshift({ id, title: n.title || 'Elite Global School', body: n.body || '', link: (n.data && n.data.url) || '', tag: (n.data && n.data.tag) || n.tag || '', at, read: false, local: true });
    });
    have.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    traySet(have);
  } catch (e) { /* not supported on this phone */ }
}
async function closeTray(x) {   // x: one note, or nothing = all
  try {
    const reg = await navigator.serviceWorker.getRegistration(); if (!reg || !reg.getNotifications) return;
    (await reg.getNotifications()).forEach((n) => { if (!x || (n.title === x.title && (n.body || '') === (x.body || ''))) n.close(); });
  } catch (e) { /* not supported */ }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => {
  const d = e.data || {}; if (d.type !== 'egs-open') return;
  document.querySelectorAll('.notesm,.msheet').forEach((m) => m.remove()); document.body.style.overflow = '';
  const x = { title: d.title, body: d.body, tag: d.tag };
  trayGet().length && (() => { const t = trayGet(); t.forEach((y) => { if (y.title === x.title && y.body === x.body) y.read = true; }); traySet(t); })();
  if (auth.currentUser) { openLink(d.url, x); setTimeout(paintBell, 300); }
});
// Continue 2027–28 answers from parents show in the bell for the office and Management (read state kept on this device)
const CONTN = { list: [], at: 0 };
// Read-state is kept in the person's account (noteReads/{uid}), so reading on the laptop also clears it on the phone.
const CONT_READ = { ids: new Set(), at: 0 };
const contReadLocal = () => { try { return JSON.parse(localStorage.getItem('egs_contn_read') || '[]'); } catch (e) { return []; } };
const contReadGet = () => [...new Set([...contReadLocal(), ...CONT_READ.ids])];
const contReadAdd = (ids) => {
  const r = new Set(contReadLocal()); ids.forEach((i) => { r.add(i); CONT_READ.ids.add(i); });
  try { localStorage.setItem('egs_contn_read', JSON.stringify([...r].slice(-800))); } catch (e) { /* storage blocked */ }
  if (S.profile?.id && ids.length) setDoc(doc(db, 'noteReads', S.profile.id), { cont: arrayUnion(...ids), at: serverTimestamp() }, { merge: true }).catch(() => {});
};
async function loadContRead() {
  if (!S.profile?.id) return;
  try {
    const x = (await getDoc(doc(db, 'noteReads', S.profile.id))).data() || {}, ids = x.cont || [];
    CONT_READ.ids = new Set(ids); CONT_READ.at = Date.now();
    // first time on this account: copy what this device already marked as read
    const loc = contReadLocal().filter((i) => !CONT_READ.ids.has(i));
    if (loc.length) { loc.forEach((i) => CONT_READ.ids.add(i)); setDoc(doc(db, 'noteReads', S.profile.id), { cont: arrayUnion(...loc.slice(-400)), at: serverTimestamp() }, { merge: true }).catch(() => {}); }
    // keep the list short: only answers from the last 30 days matter
    if (ids.length > 1200) { const cut = new Date(Date.now() - 30 * 864e5).toISOString(), keep = ids.filter((i) => String(i).split('_').pop() >= cut);
      setDoc(doc(db, 'noteReads', S.profile.id), { cont: keep, at: serverTimestamp() }, { merge: true }).catch(() => {}); }
  } catch (e) { /* rules not published yet, or offline */ }
}
async function loadContNotes(force) {
  if (!isStaffRole() || !['admin', 'office'].includes(myRole())) return (CONTN.list = []);
  if (!force && Date.now() - CONTN.at < 60000) return CONTN.list;
  try {
    // read-state from the account: at most every 5 minutes (or when asked)
    if (force !== 'tick' || Date.now() - CONT_READ.at > 5 * 60000) await loadContRead();
    // only answers newer than the last one we have – the first time, the last 21 days
    const since = CONTN.maxAt || new Date(Date.now() - 21 * 864e5).toISOString(), mc = myCampus(), rd = new Set(contReadGet());
    const q = await getDocs(query(collection(db, 'students'), where('cont2728.at', CONTN.maxAt ? '>' : '>=', since), limit(300)));
    const fresh = q.docs.map((d) => ({ id: d.id, ...d.data() }));
    fresh.forEach((x) => { const t = (x.cont2728 || {}).at; if (t && (!CONTN.maxAt || t > CONTN.maxAt)) CONTN.maxAt = t; });
    const keep = new Map((CONTN.raw || []).map((x) => [x.id, x])); fresh.forEach((x) => keep.set(x.id, x)); CONTN.raw = [...keep.values()];
    CONTN.list = CONTN.raw.filter((x) => !x.demo && (mc === 'BOTH' || x.campus === mc)).map((x) => {
      const c = x.cont2728 || {}, yes = c.choice === 'continue', id = `cont_${x.id}_${c.at}`;
      return { id, cont: true, sid: x.id, tag: 'cont', link: '?tab=cont', at: c.at, read: rd.has(id),
        title: yes ? 'Continue form – Continuing in 2027–28' : 'Continue form – Not continuing',
        body: `${x.name} · ${x.grade} → ${c.nextClass || ''} · ${CAMPUSES[x.campus] || ''}${yes ? ` · ${c.plan || ''}${busUse(c) === T_YES ? ' · transport' : ''}` : c.reason ? ` · ${c.reason}` : ''}` };
    });
    CONTN.at = Date.now();
  } catch (e) { /* index or rules not ready */ }
  return CONTN.list;
}
// one list: server notes first, then this phone's tray copies and Continue answers – the same message is shown once
const NOTE_GONE_MS = 2 * 60 * 1000;   // a read notification disappears 2 minutes after it was read
const readAtGet = () => { try { return JSON.parse(localStorage.getItem('egs_note_readat') || '{}'); } catch (e) { return {}; } };
const readAtSet = (ids) => { const m = readAtGet(), now = Date.now(); ids.forEach((i) => { if (!m[i]) m[i] = now; }); Object.keys(m).forEach((k) => { if (now - m[k] > 30 * 864e5) delete m[k]; }); try { localStorage.setItem('egs_note_readat', JSON.stringify(m)); } catch (e) { /* storage blocked */ } };
const noteKey = (x) => `${x.title}|${x.body}|${String(x.at || '').slice(0, 10)}`;
const allNotes = () => {
  const seen = new Map();
  [...NOTES.list, ...trayGet(), ...CONTN.list].forEach((x) => { const k = noteKey(x), y = seen.get(k);
    if (!y) seen.set(k, { ...x, same: [x] }); else { y.same.push(x); if (!x.read) y.read = false; } });
  const ra = readAtGet(), now = Date.now();
  return [...seen.values()].filter((x) => !x.read || x.same.some((y) => ra[y.id] && now - ra[y.id] < NOTE_GONE_MS))
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
};
function paintBell() {
  const n = allNotes().filter((x) => !x.read).length, b = $('#belln');
  if (b) { b.hidden = !n; b.textContent = n > 99 ? '99+' : String(n); }
  try { if (n && navigator.setAppBadge) navigator.setAppBadge(n); else if (navigator.clearAppBadge) navigator.clearAppBadge(); } catch (e) { /* not supported */ }
}
function bindBell() {
  const bell = $('#bell'); if (!bell) return;
  if (S.preview || S.viewAs) { bell.style.display = 'none'; return; }
  paintBell(); pullTray().then(() => Promise.all([loadNotes(), loadContNotes()])).then(() => { paintBell(); popNew(); });
  bell.onclick = () => openNotes();
}
setInterval(() => { if (document.visibilityState === 'visible' && auth.currentUser) Promise.all([loadNotes(true), loadContNotes('tick')]).then(() => { paintBell(); popNew(); }); }, 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && auth.currentUser) pullTray().then(() => Promise.all([loadNotes(true), loadContNotes(true)])).then(paintBell); });
const noteIcon = (t) => (/^cont|continu/i.test(t) ? '🎓' : /conc/.test(t) ? '🏷️' : /slot/.test(t) ? '📅' : /pay|paid|receipt/.test(t) ? '💳' : /offer/.test(t) ? '🎉' : /enq|lead/.test(t) ? '📝' : '🔔');
// mark one shown note (and every copy of it) as read
async function readNote(x) {
  const all = x.same || [x], b = writeBatch(db); let srv = 0;
  readAtSet([x.id, ...all.map((y) => y.id)]);
  const loc = all.filter((y) => y.local).map((y) => y.id); if (loc.length) { const t = trayGet(); t.forEach((y) => { if (loc.includes(y.id)) y.read = true; }); traySet(t); }
  const cn = all.filter((y) => y.cont).map((y) => y.id); if (cn.length) { contReadAdd(cn); CONTN.list.forEach((y) => { if (cn.includes(y.id)) y.read = true; }); }
  all.filter((y) => !y.local && !y.cont && !y.read).forEach((y) => { b.update(doc(db, 'notes', y.id), { read: true }); y.read = true; srv++; });
  x.read = true; if (srv) try { await b.commit(); } catch (e) { /* ignore */ }
}
async function openNotes() {
  await pullTray(); await Promise.all([loadNotes(true), loadContNotes(true)]);
  const m = document.createElement('div'); m.className = 'modal notesm';
  const markLocal = (ids) => { const t = trayGet(); t.forEach((x) => { if (!ids || ids.includes(x.id)) x.read = true; }); traySet(t); };
  const draw = () => {
    const l = allNotes(), unread = l.filter((x) => !x.read).length;
    const gname = (x) => (x.cont ? 'Continue form 2027–28 – parents\' answers' : x.title);
    const grp = (arr) => { const gs = []; arr.forEach((x) => { const g = gs.find((y) => y.t === gname(x)); if (g) g.items.push(x); else gs.push({ t: gname(x), items: [x] }); }); return gs; };
    // new ones on top; read ones fold away under "Earlier" (only the last 14 days are kept in view)
    const cut = new Date(Date.now() - 14 * 864e5).toISOString();
    const groups = grp(l), old = [], oldN = 0; void cut;
    const item = (x) => `<button class="nitem ${x.read ? '' : 'new'}" data-n="${esc(x.id)}"><span class="ni">${noteIcon(x.tag || x.title)}</span><span class="nt"><b>${esc(x.title)}</b><span>${esc(x.body)}</span><em>${esc(fmtDate(x.at))}${x.link && x.link.includes('?') ? ' · tap to open' : ''}</em></span></button>`;
    m.innerHTML = `<div class="mbox notesbox"><div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px"><h2 style="margin:0">Notifications</h2><button class="btn ghost small" id="nx">Close</button></div>
      ${unread ? `<button class="linkbtn small" id="nall" style="margin-bottom:6px">Mark all as read (${unread})</button>` : ''}
      <div class="nlist">${groups.length ? groups.map((g) => g.items.length === 1 ? item(g.items[0]) : `<details class="ngrp" open><summary><span class="ni">${noteIcon(g.items[0].tag || g.t)}</span><b>${esc(g.t)}</b><span class="ncount">${g.items.length}</span>${g.items.filter((x) => !x.read).length ? `<span class="nnew">${g.items.filter((x) => !x.read).length} new</span>` : ''}</summary>${g.items.map(item).join('')}</details>`).join('') : '<p class="muted" style="text-align:center;margin:18px 0">✓ You are all caught up – no new notifications.</p>'}
      ${oldN ? `<details class="ngrp nold"><summary><span class="ni">🕘</span><b>Earlier – already read</b><span class="ncount">${oldN}</span></summary>${old.map((g) => `<div class="noldh">${esc(g.t)} · ${g.items.length}</div>${g.items.map(item).join('')}`).join('')}</details>` : ''}</div></div>`;
    $('#nx', m).onclick = () => m.remove();
    m.onclick = (e) => { if (e.target === m) m.remove(); };
    if ($('#nall', m)) $('#nall', m).onclick = async () => { for (const x of l.filter((y) => !y.read)) await readNote(x); closeTray(); paintBell(); draw(); };
    $$('[data-n]', m).forEach((b) => (b.onclick = async () => {
      const x = l.find((y) => y.id === b.dataset.n);
      closeTray(x); if (!x.read) { await readNote(x); paintBell(); }
      m.remove(); openLink(x.link, x);
    }));
  };
  draw(); document.body.appendChild(m);
}
// Open the page a notification points to (…/egs-app/?tab=conc, ?tab=slots …); anything else opens Home
// what a notification is about, from its tag or title, when its link does not say which page
function noteTopic(x) {
  const t = ((x && (x.tag || '')) + ' ' + (x && x.title || '')).toLowerCase();
  if (/continue form|^cont\b/.test(t)) return 'cont';
  if (/conc/.test(t)) return 'conc';
  if (/slot|interaction/.test(t)) return 'slots';
  if (/pay|paid|receipt|fee|₹/.test(t)) return 'pay';
  if (/candidate|recruit|vacanc|resume|interview/.test(t)) return 'rec';
  if (/staff|login link/.test(t)) return 'staff';
  if (/enq|lead|form|application/.test(t)) return 'enq';
  return '';
}
function openLink(link, x) {
  let p = null; try { p = new URL(link || '', location.href).searchParams; } catch (e) { /* plain text */ }
  const topic = noteTopic(x);
  const tab = (p && p.get('tab')) || topic;
  window.scrollTo(0, 0);
  if (tab && isStaffRole() && sessionStorage.getItem('egs_mode') !== 'parent') {
    sessionStorage.setItem('egs_mode', 'staff');
    S.tab = tabsFor().some((t) => t[0] === tab) ? tab : (tabsFor()[0] || [])[0]; return viewAdmin();
  }
  // parents: open Home and show the part the notification is about
  if (topic === 'pay' || topic === 'slots') return parentTab(topic === 'pay' ? 'pay' : 'slot');
  return route();
}

// ---------- Phone menu: a fixed bottom bar + a full "Menu" page (instead of the sliding row of tabs) ----------
const BNAV_FAV = { admin: ['home', 'rounds', 'students', 'pay'], office: ['home', 'rounds', 'students', 'pay'], calldesk: ['home', 'leads', 'enq', 'students'], accounts: ['home', 'pay', 'fees', 'students'], hr: ['leave', 'rec', 'qp'] };
function bottomNav() {
  $$('.bnav').forEach((x) => x.remove());
  if (innerWidth >= 900 || S.viewAs) return;
  const view = document.body.dataset.view, nav = document.createElement('nav'); nav.className = 'bnav'; nav.setAttribute('aria-label', 'Menu');
  if (view === 'staff') {
    const tabs = tabsFor(), fav = (BNAV_FAV[myRole()] || []).filter((k) => tabs.some((t) => t[0] === k)).slice(0, 4);
    nav.innerHTML = fav.map((k) => `<button data-bt="${k}" class="${navOn(k) ? 'on' : ''}">${NAV_ICON[k] || ''}<span>${esc(navShort(k))}</span></button>`).join('') +
      `<button id="bmenu" class="${fav.includes(S.tab) ? '' : 'on'}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h16"/></svg><span>Menu</span></button>`;
    document.body.appendChild(nav);
    $$('[data-bt]', nav).forEach((b) => (b.onclick = () => { S.tab = b.dataset.bt; viewAdmin(); window.scrollTo({ top: 0 }); }));
    $('#bmenu', nav).onclick = () => openMenuSheet();
  } else if (view === 'parent' && S.profile?.role === 'parent' || view === 'parent') {
    if (S.preview) return;
    const P = [['home', 'Home', '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>'], ['pay', 'Payments', '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>'], ['slot', 'Slot', '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'], ['fam', 'Family', '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>'], ['help', 'Help', '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>']];
    const P1 = famGated() ? P.filter((x) => ['home', 'slot', 'help'].includes(x[0])) : P;
    const P2 = famNeedsAdmission() ? P1 : P1.map((x) => (x[0] === 'slot' ? ['plans', '2027–28', '<path d="M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.3 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z"/>'] : x));
    nav.innerHTML = P2.map(([k, l, d]) => `<button data-pb="${k}" class="${(S.ptab || 'home') === k ? 'on' : ''}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg><span>${l}</span></button>`).join('');
    document.body.appendChild(nav);
    $$('[data-pb]', nav).forEach((b) => (b.onclick = () => parentTab(b.dataset.pb)));
  }
}
const navShort = (k) => ({ reports: 'Reports', dash: 'Dashboard', enq: 'Follow-up', students: 'Students', pay: 'Payments', leads: 'Calls', conc: 'Concessions', rec: 'Recruitment', qp: 'Papers', staff: 'Staff' }[k] || (NAV_LABEL[k] || k));
function openMenuSheet() {
  const tabs = tabsFor(), m = document.createElement('div'); m.className = 'msheet';
  let openG = []; try { openG = JSON.parse(localStorage.getItem('egs_menu_open') || '[]'); } catch (e) { /* ignore */ }
  m.innerHTML = `<div class="mhead"><b>Menu</b><button id="mclose" aria-label="Close">✕</button></div><div class="mbody">${NAV_GROUPS.map(([g, keys]) => {
    const items = tabs.filter((t) => keys.includes(t[0]) && navKeep(t[0], tabs)); if (!items.length) return '';
    const here = items.some((t) => t[0] === S.tab);
    if (!g) return `<div class="mg">${items.map((t) => `<button data-mt="${t[0]}" class="${navOn(t[0]) ? 'on' : ''}">${NAV_ICON[t[0]] || ''}<span>${esc(t[1])}</span></button>`).join('')}</div>`;
    return `<details class="mg" data-g="${esc(g)}" ${here || openG.includes(g) ? 'open' : ''}><summary class="mgh"><span>${esc(g)}</span><em>${items.length}</em></summary>${items.map((t) => `<button data-mt="${t[0]}" class="${navOn(t[0]) ? 'on' : ''}">${NAV_ICON[t[0]] || ''}<span>${esc(t[1])}</span></button>`).join('')}</details>`;
  }).join('')}
    ${canSwitch() ? '<div class="mg"><div class="mgh" style="cursor:default">My account</div><button id="mpar"><span>My children (parent view)</span></button></div>' : ''}</div>`;
  document.body.appendChild(m); document.body.style.overflow = 'hidden';
  const close = () => { m.remove(); document.body.style.overflow = ''; };
  $('#mclose', m).onclick = close;
  $$('details.mg', m).forEach((d) => d.addEventListener('toggle', () => { try { localStorage.setItem('egs_menu_open', JSON.stringify($$('details.mg[open]', m).map((x) => x.dataset.g))); } catch (e) { /* ignore */ } }));
  $$('[data-mt]', m).forEach((b) => (b.onclick = () => { close(); S.tab = b.dataset.mt; viewAdmin(); window.scrollTo({ top: 0 }); }));
  if ($('#mpar', m)) $('#mpar', m).onclick = () => { close(); switchTo('parent'); };
}
// Parent bottom bar
function parentTab(k) {
  S.ptab = k; S.pBack = null; window.scrollTo(0, 0);
  if (k === 'home') return viewParent();
  if (k === 'help') return viewParentHelp();
  if (k === 'pay') return viewParentPay();
  if (k === 'fam') return viewFamily();
  if (k === 'plans') return viewPlans((S.famKids || []).filter((x) => isContKid(x)).length ? S.famKids.filter((x) => isContKid(x)) : S.famKids || []);
  if (k === 'slot') return viewParent().then(() => {
    const el = k === 'pay' ? $('.paid, .paylist, [data-sec=pay]') || [...$$('#kids b, #kids h3')].find((x) => /Payments & receipts/.test(x.textContent)) : $('[data-slot], [data-slotx]') || [...$$('#kids .box b')].find((x) => /Interaction Slot/.test(x.textContent));
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); else toast(k === 'pay' ? 'No payments yet.' : 'The Interaction Slot opens after the application and the ₹500 are done.');
    bottomNav();
  });
}
// ---------- FAQs (parents: Help tab · staff: Help & FAQs) ----------
const PARENT_FAQ = () => [
  ['The app and login', [
    ['What is this app?', "It is Elite Global School's official app for admissions, fees, receipts and school updates. Attendance, homework, timetable and circulars will be added soon."],
    ['How do I install it on my phone?', '<b>Android:</b> open the link in Chrome and tap <b>Install app</b> (or ⋮ → Add to Home screen). <b>iPhone:</b> open the link in Safari, tap <b>Share</b> → <b>Add to Home Screen</b>.'],
    ['I forgot my PIN.', 'Please call your campus office; they will send you a new login link on WhatsApp.'],
    ['I have more than one child in the school.', 'One login shows all your children. Each child has a separate card on the Home screen.'],
    ['Can the other parent also log in?', 'Yes. Open <b>Family</b>, add the other parent\'s name and mobile number, press Save, then <b>Give … an app login</b> and send them the link. They set their own PIN and see the same children.'],
    ["I'm not getting notifications.", 'Allow notifications when the app asks. On iPhone, add the app to the Home Screen first, then allow notifications.'],
    ['My mobile number, email or address has changed.', 'Update your email, address and the other parent\'s details under <b>Family</b> in this app. To change the login mobile number, please call the campus office.'],
  ]],
  ['New admission – steps', [
    ['What are the admission steps?', '1. ₹500 Application &amp; Registration Fee, then the application form and documents · 2. Book an Interaction Slot · 3. Bring the original documents on the slot day · 4. Student Interaction and Parents Meeting · 5. Admission Offered · 6. Pay the balance fees · 7. Enrolment Confirmed. Your child\'s card shows where you are.'],
    ['Which campus has which class?', '<b>Smart Campus, Madhavaram:</b> Pre-KG to Grade 9. <b>Star Campus, Villivakkam:</b> Pre-KG to Grade 5.'],
    ['What age does my child need?', () => `Age on ${esc(niceDay(ageCfg().cutoff))}, in line with NEP 2020: Pre-KG 3 years, LKG 4 years, UKG 5 years, Grade 1 6 years, and one year more for each class after that. If your child is a little younger, you can apply for age relaxation – it will be considered with an undertaking letter from the parent; the school decides. The form checks the date of birth and tells you.`],
    ['What documents do I need?', 'The application form lists the documents for your child\'s class. Upload them in the form, and bring the originals with one photocopy each on the Interaction Slot day.'],
    ['My child does not have Aadhaar yet.', 'Choose "does not have Aadhaar yet" in the form and upload the birth certificate and the father\'s or mother\'s Aadhaar. You can add the child\'s Aadhaar later. Admission is never refused for lack of Aadhaar.'],
    ['Can I change the Interaction Slot?', 'Yes, once, up to 24 hours before – on your child\'s card tap <b>Change the slot (once)</b> or <b>Cancel this slot</b>. After that, please call the campus office.'],
    ['How will I know the result?', 'The campus office will inform you, and your child\'s card in the app will show <b>Admission Offered</b>. You will also get a WhatsApp message.'],
  ]],
  ['New admission – fees', [
    ['Is the ₹500 refundable?', 'No. The Application &amp; Registration Fee is not refundable and not transferable.'],
    ['What is the ₹10,000 Advance Enrolment Fee?', 'After you submit the application form, you have a Reservation Period of 5 working days (Sundays not counted). Pay ₹10,000 within it and the Enrolment Fee becomes <b>₹20,000 instead of ₹25,000</b>. The countdown is on your child\'s card.'],
    ['Is there an Enrolment Fee Waiver at Smart Campus?', 'Yes. For Smart Campus applications made (₹500 paid) on or before <b>31 Jan 2027</b>, the Enrolment Fee is ₹0.'],
    ['When are the balance fees due?', 'Term 1 on or before <b>10 calendar days</b> from the day the school confirms the admission (<b>5 calendar days</b> for admissions confirmed from 06 Feb 2027). Term 2 on or before <b>10 Aug 2027</b>.'],
    ['Is the ₹10,000 refunded if admission is not offered, or if I withdraw?', 'Yes – in full, within 7 working days, if admission could not be offered, or if you withdraw in writing before paying the balance fees.'],
    ['What does the fee include?', 'The Term 1 fee is inclusive of the learning kit and accessories – books, notebooks, uniform material, school bag and stationery. They are not sold separately.'],
    ['Is there an Enrolment Fee for Pre-KG?', 'No. Pre-KG has no Enrolment Fee. The Pre-KG fee is ₹48,700 for the year: Term 1 ₹34,000 (inclusive of the learning kit) and Term 2 ₹14,700.'],
    ['If we change our mind, is the fee refunded?', 'The Enrolment Fee and the term fees are <b>not refunded once paid</b>. Only the ₹10,000 Advance Enrolment Fee is refunded, as above. See <a href="refunds.html" target="_blank" rel="noopener">Refunds &amp; Cancellations</a>.'],
    ['Can I pay in parts?', 'Yes. Each part must be at least ₹20,000, or the full balance if it is less than that.'],
  ]],
  ['Returning families – 2027–28', [
    ['What is the Journey with Elite form, and by when?', () => `On the Home screen, tap <b>Review the 2027–28 plans</b>, then <b>Start</b> with your child\'s name and choose <b>Staying with Elite</b> or <b>Moving on from Elite</b>, on or before <b>${esc(niceDay(CONT_DEADLINE()))}</b>. You can change your answer until then.`],
    ['What is the Elite family benefit?', 'A reduction on the 2027–28 term fee for every returning student – from ₹1,500 to ₹10,000 depending on the class. Your child\'s own amount is on the card.'],
    ['When are the 2027–28 fees due?', () => `Term 1 (inclusive of the learning kit and accessories) by <b>${esc(ordDate(TERM1_DUE()))}</b>, and Term 2 by <b>${esc(ordDate(TERM2_DUE()))}</b>. Paying the full year in one payment saves a further ₹2,000.`],
    ['My child is in Grade 5 at Star Campus.', 'Grade 6 onwards is at Smart Campus, Madhavaram. A Star Campus Grade 5 student moving to Smart Campus Grade 6 pays <b>no Application Fee and no Enrolment Fee</b>, and gets ₹9,000 off the tuition: the ₹7,000 Elite family benefit and a ₹2,000 campus transfer concession.'],
    ['What is Big Savings?', 'Pay the tuition fees for 3 years (Silver, 7% off), 5 years (Gold, 10% off) or 7 years (Platinum, 15% off) in advance, at the 2027–28 rate. In the form, tap <b>See the figures</b> under "How would you like to pay?" to see your child\'s amounts, then choose "Tell me about Big Savings" and Accounts will call you.'],
    ['Are after-school sports included?', '<b>Smart Campus, Madhavaram:</b> yes – one martial art and one sport are included in the fee. <b>Star Campus, Villivakkam:</b> not included – optional, ₹2,800 a term for one sport.'],
    ['What is not included in the fee?', 'School transport (by route and stop); after-school sports at Star Campus (included at Smart Campus); evening classes, extra-curricular and enrichment programmes (optional, details shared before each begins); and optional costs such as field trips, competition and Olympiad fees, event costumes, extra uniform sets and replacing lost books or ID cards.'],
    ['What if I cannot pay by the due date?', 'Fees must be paid on or before the due dates. If you have any difficulty, please speak to the campus office before the due date.'],
    ['I confirmed, but now my child will not continue.', 'Please inform the campus office in writing. Fees already paid are not refunded; a term that is not yet due is not charged.'],
    ['We will not continue next year.', 'Choose <b>Moving on from Elite</b> in the form. You can ask us to call you first, or tell us the reason and send it. The campus office will help with the Transfer Certificate.'],
    ['How does transport work for 2027–28?', 'Tell us in the Journey with Elite form if your child needs school transportation, and the stop. It is charged for 11 months, in two parts with the fee. To stop, tell the office a month ahead; a part that has begun is not refunded.'],
  ]],
  ['Payments and receipts', [
    ['How do I pay the fees?', 'Tap <b>Pay</b> on your child\'s card – UPI, card or net banking. You can also pay at the campus office by cash, UPI, card or cheque. Please do not pay any individual.'],
    ['Where is my receipt?', 'On your child\'s card under <b>Payments &amp; receipts</b>. You can print it or save it as PDF. It also comes on WhatsApp.'],
    ['Money was debited but the payment failed.', 'The bank or payment gateway reverses it to the same account, usually within 5–7 working days. If not, email <a href="mailto:accounts@eliteglobalschools.com">accounts@eliteglobalschools.com</a> with the date and reference.'],
    ['I paid twice by mistake.', 'Tell the office or Accounts. The extra amount is refunded in full within 7 working days.'],
    ['Who decides the fees?', 'All fees are as per the order of the Tamil Nadu Private Schools Fee Determination Committee. The school does not collect any capitation fee or donation.'],
  ]],
  ['General', [
    ['When does school reopen?', 'Wednesday, <b>07 Apr 2027</b>. Books and kits are handed over before that; the dates will be shared in the app.'],
    ['Will the school timings change?', 'They will be about the same as this year, may change by 5 to 10 minutes, and the final timings will be shared before reopening.'],
    ['Is my family\'s data safe?', 'It is used only for school records under the Digital Personal Data Protection Act, 2023, and not shared outside except where the law requires. You can ask the office to see or correct it.'],
    ['Who do I contact?', 'Smart Campus 96777 92342 · Star Campus 94980 70404 · Admissions <a href="mailto:info@eliteglobalschools.com">info@eliteglobalschools.com</a> · Fees <a href="mailto:accounts@eliteglobalschools.com">accounts@eliteglobalschools.com</a>.'],
  ]],
];
// roles: which staff see each group (admin sees all)
const STAFF_FAQ = () => [
  ['Leads and enquiries', ['office', 'calldesk'], [
    ['A new lead came in. What do I do?', '<b>Leads &amp; calls</b> → call the parent → <b>Record a call</b>. If they are interested, choose "Interested – send form link": the enquiry form goes to them on WhatsApp automatically.'],
    ['The parent filled the enquiry form but has no login.', 'Usually the login link goes by itself within 5 minutes. If not, open <b>Enquiries &amp; follow-up</b> and press <b>Give app login</b> (one family or all).'],
    ['Who should I call today?', '<b>Enquiries &amp; follow-up</b> lists everyone waiting: new enquiries, form not filled, no login, login not used, ₹500 not paid, ₹500 paid but form not submitted. Filter by campus, caller and days waiting.'],
    ['The age check shows ⚠️ or ⛔.', 'On the Follow-up page, the <b>Age check</b> card lists these children. Send the ready WhatsApp message or call, and explain the class that fits. 4 years for LKG is the NEP 2020 age; 3 years 8 months is only on an undertaking letter.'],
  ]],
  ['Paper forms and payments', ['office', 'accounts'], [
    ['A parent brought a paper form and the fee.', 'Enter it in <b>Paper forms (₹300)</b>. The Reservation Period counts from the day you enter it, not the day on the paper.'],
    ['A family needs more Reservation days.', 'Student page → <b>Extend</b> → choose the new date. Use it only with the Principal\'s or VP\'s OK.'],
    ['Recording a cash, UPI, card or cheque payment.', 'Student page → <b>Record ₹… received</b>, choose the mode and the reference. A numbered receipt (SMT/R/27/… or STR/R/27/…) is made and the parent gets it.'],
    ['A receipt is wrong.', 'Only Management can mark a receipt <b>Cancelled</b>, with a reason. Then record the payment again.'],
    ['The parent says they paid by UPI.', 'Check the UTR shown on the student page against the bank statement before recording it.'],
  ]],
  ['Slots, documents and interaction', ['office'], [
    ['Setting up Interaction Slots.', '<b>Interaction Slots</b> (or Settings): add dates, times, places and how many families each slot takes.'],
    ['A parent cannot book in the app.', 'Open <b>Interaction Slots</b> and book it for them; they get the WhatsApp confirmation.'],
    ['Checking documents on the slot day.', 'Compare each original with the upload in the app and tick it. If one is unclear, press <b>Ask parent to re-upload</b> with a short note.'],
    ['A child is below the required age.', 'If the parent ticked the undertaking in the form, press <b>Print request letter</b> on the student page and get it signed on the slot day. Only Management can <b>Allow … (age relaxation)</b>, and a reason is required.'],
  ]],
  ['Offer, refund and withdrawal', ['office', 'accounts'], [
    ['Offering admission.', 'Use the next-step button on the student page after the interaction and Parents Meeting. The admission number (SMT27…/STR27…) is given automatically at Admission Offered.'],
    ['Admission could not be offered, or the parent withdraws.', 'Mark it on the student page (<b>Mark withdrawn</b> needs the written request). Then <b>Record refund</b> of the ₹10,000 with the mode and reference, within 7 working days. The parent sees it in the app.'],
    ['Fees are paid but the child is not "Enrolment Confirmed".', 'Confirm the enrolment and set the class section (<b>Save class &amp; section</b>). The Follow-up page lists who is waiting.'],
  ]],
  ['Concessions', ['office', 'accounts'], [
    ['Who can give a concession?', 'Only Management approves concessions – the Correspondent, the Principal or the Vice Principal. Other staff send a request in <b>Concessions &amp; approvals</b>. Every concession is recorded with who, when and why.'],
  ]],
  ['Existing students and Continue 2027–28', ['office'], [
    ['Adding a current student.', '<b>Add existing student</b> with the current admission number (e.g. MVM260002 or 26602). The app refuses a number that already exists.'],
    ['Who has not answered the Continue form?', '<b>Continue 2027–28</b> → filter "No answer yet" → WhatsApp (ready message) or Call. Download the list as CSV if needed.'],
    ['The parent has no app login.', 'On the same page press <b>Give app login</b>, or <b>Send parent login link</b> on the student page.'],
    ['A parent asks about next year\'s fee.', 'Their card shows their own fee, benefit, Term 1 (by 5 Feb) and Term 2 dates. Use <b>See what the parent sees</b> on the student page to look at it with them.'],
  ]],
  ['Reports, data and access', ['office', 'accounts', 'calldesk', 'hr'], [
    ['Where are the reports?', '<b>All reports</b>: filters, charts, PDF and Excel. The weekly report comes by email every Monday at 8 am and the monthly one on the 1st.'],
    ['Is the data backed up?', 'Yes – every day to Google Drive, plus an emailed copy with Aadhaar masked (last 4 digits only).'],
    ['A parent says the app looks different for them.', 'Management can use <b>View as someone</b> to see exactly what that parent sees.'],
    ['Who can see what?', 'Management: everything. Admin office: admissions, students and payments of their own campus. Accounts: payments and receipts. Call desk: leads and calls. HR: staff. Teachers: class lists.'],
    ['A parent forgot their PIN.', 'Student page → Family → <b>Reset parent\'s PIN</b>, then <b>Send on WhatsApp</b>. The parent sets a new PIN themselves (the link works once, for 24 hours). Never ask for or share a PIN.'],
    ['The bell shows a number.', 'Tap the bell for the notes; tapping a note opens the right page.'],
  ]],
];
const faqA = (a) => (typeof a === 'function' ? a() : a);
function faqHtml(groups) {
  return `<input id="faqq" type="search" placeholder="Search the questions…" style="margin-bottom:10px">
    <div id="faqs">${groups.map(([g, qs]) => `<div class="faqg" data-g="${esc(g)}"><h3 style="margin:14px 0 6px">${esc(g)}</h3>${qs.map(([q, a]) => `<details class="faq"><summary>${esc(q)}</summary><p>${faqA(a)}</p></details>`).join('')}</div>`).join('')}</div>
    <div id="faqnone" class="muted small" hidden>No question matches. Please call the campus office.</div>`;
}
function bindFaq() {
  const q = $('#faqq'); if (!q) return;
  q.oninput = () => { const t = q.value.trim().toLowerCase(); let n = 0;
    $$('#faqs .faqg').forEach((g) => { let any = false; $$('details', g).forEach((d) => { const hit = !t || d.textContent.toLowerCase().includes(t); d.hidden = !hit; if (hit) any = true, n++; if (t && hit) d.open = true; if (!t) d.open = false; }); g.hidden = !any; });
    $('#faqnone').hidden = n > 0; };
}
function paneHelp() {
  const pane = $('#pane');
  const r = myRole(), groups = STAFF_FAQ().filter(([, roles]) => r === 'admin' || roles.includes(r)).map(([g, , qs]) => [g, qs]);
  pane.innerHTML = `<div class="card"><h2 style="margin:0">Help &amp; FAQs</h2><p class="muted small" style="margin:4px 0 6px">How to do the common jobs in this app. Parents see their own FAQ in the Help tab.</p>${faqHtml(groups)}</div>${STAFF_HELP_CARDS()}`;
  bindFaq();
}
// ---------- the same help for everyone: contacts, policies and the staff terms of use ----------
const HELP_CONTACTS = `<div class="helprow"><b>Smart Campus, Madhavaram</b><span>Pre-KG to Grade 9</span><div class="row" style="gap:8px;margin-top:6px"><a class="btn small" href="tel:+919677792342">Call 96777 92342</a><a class="btn ghost small" href="https://wa.me/919677792342" target="_blank" rel="noopener">WhatsApp</a></div></div>
  <div class="helprow"><b>Star Campus, Villivakkam</b><span>Pre-KG to Grade 5</span><div class="row" style="gap:8px;margin-top:6px"><a class="btn ghost small" href="https://wa.me/919498070404" target="_blank" rel="noopener">WhatsApp 94980 70404</a></div></div>
  <div class="helprow"><b>Email</b><span>Admissions: <a href="mailto:info@eliteglobalschools.com">info@eliteglobalschools.com</a><br>Fees and refunds: <a href="mailto:accounts@eliteglobalschools.com">accounts@eliteglobalschools.com</a></span></div>`;
const POLICY_CARD = '<section class="card"><h2>School policies</h2><p style="margin:0"><a href="terms.html" target="_blank" rel="noopener">Terms &amp; Conditions</a> · <a href="refunds.html" target="_blank" rel="noopener">Refunds &amp; Cancellations</a> · <a href="contact.html" target="_blank" rel="noopener">Contact Us</a></p></section>';
const STAFF_TERMS = [
  'Your login is only for you. Never share your PIN or password – the school will never ask for it.',
  'Use children\'s and parents\' details only for school work. Do not copy, forward or post them (WhatsApp groups, social media, personal files).',
  'Do not share screenshots of fees, Aadhaar numbers, documents or payslips outside the school.',
  'Tell parents only what the app and the approved Fee Details say. A concession is given only after it is approved in the app.',
  'Children\'s photos are used only with the parents\' consent.',
  'Every change in the app is saved with your name and the time.',
  'When you leave the school, your login is closed. Any misuse is handled under the school\'s staff rules.',
];
const STAFF_HELP_CARDS = () => `<section class="card"><h2>Terms of use for staff</h2><ol style="margin:6px 0 0;padding-left:20px">${STAFF_TERMS.map((t) => `<li style="margin:4px 0">${esc(t)}</li>`).join('')}</ol></section>${POLICY_CARD}`;
const TEACHER_FAQ = () => [
  ['Leave', [
    ['How do I apply for leave or a permission?', 'On your Home page, <b>My leave</b> → <b>Apply for leave</b>. Choose the type, the dates (or the time for a permission), write the reason and press <b>Send</b>. A medical certificate can be added for sick leave.'],
    ['How do I know it is approved?', 'The leave shows in <b>My leave</b> with a green dot when approved, red when not approved. If the school asks for details, reply from the same card.'],
    ['How many leaves do I have left?', 'The three boxes at the top of <b>My leave</b> show Casual, Sick and Permissions left this month.'],
    ['I want to cancel a leave.', 'Open the leave in <b>My leave</b> and press <b>Cancel this leave</b>. The school is told at once.'],
  ]],
  ['Timetable and classes', [
    ['Where is my timetable and substitution?', 'Open the timetable link the school shared and sign in once – it stays signed in on your phone for 30 days.'],
    ['Where are my class lists?', 'On your Home page, <b>Class lists</b>: choose the campus, class and section.'],
  ]],
  ['Login', [
    ['I forgot my PIN.', 'Please ask the campus office to send you a new login link. Never share your PIN with anyone.'],
    ['How do I install the app?', '<b>Android:</b> open the link in Chrome and tap <b>Install app</b>. <b>iPhone:</b> open it in Safari, tap <b>Share</b> → <b>Add to Home Screen</b>.'],
  ]],
];
function viewTeacherHelp() {
  document.body.dataset.view = 'staff';
  render(`<div class="wrap">${vaBar()}${topBar('Help', 'Elite Global School')}<div class="body">
    <div><button class="btn ghost small" id="thback">← Back</button></div>
    <section class="card"><h2>Common questions</h2>${faqHtml(TEACHER_FAQ())}</section>
    <section class="card"><h2>Talk to us</h2>${HELP_CONTACTS}</section>${STAFF_HELP_CARDS()}</div></div>`);
  bindOut(); bindFaq(); window.scrollTo(0, 0);
  $('#thback').onclick = () => viewTeacher();
}
// sign-in screens: help before signing in
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-pubhelp]'); if (!b) return;
  const login = [['Signing in', [
    ['How do I sign in?', 'Type your mobile number and your 4-digit PIN, then press <b>Sign in</b>. Management can also use <b>Administrator? Sign in with email and password</b>.'],
    ['This is my first time.', 'Use <b>Set up your login here</b> with the mobile number you gave the school. You choose your own 4-digit PIN.'],
    ['I forgot my PIN.', 'Please call or WhatsApp your campus office. They will send you a link to set a new PIN. Never share your PIN with anyone.'],
    ['It says my number is not found.', 'Your number may be saved differently at the school. Please call the campus office and they will check it.'],
  ]]];
  let par = []; try { par = PARENT_FAQ(); } catch (x) { /* shown after sign-in */ }
  const m = modalBox('Help &amp; FAQs', `<section style="margin-top:10px">${HELP_CONTACTS}</section><h2 style="margin:16px 0 0;font-size:17px">Common questions</h2>${faqHtml(login.concat(par))}<p class="small" style="margin:14px 0 0">${POLICY_LINKS.replace(/<button[^>]*data-pubhelp[^>]*>.*?<\/button> · /, '')}</p>`, true);
  bindFaq(); return m;
});

// ---------- Parent: Payments & receipts (all children) and My family ----------
async function parentKids() {
  const p = S.profile; if (!p || !p.familyId) return [];
  const kids = demoFix((await getDocs(query(collection(db, 'students'), where('familyId', '==', p.familyId)))).docs.map((d) => ({ id: d.id, ...d.data() })));
  S.famKids = kids; return kids;
}
// a family with only current students never sees the admission steps (application, ₹500, Interaction Slot)
const famNeedsAdmission = () => (S.famKids || []).some((k) => !k.existing && !['Withdrawn', 'Admission could not be offered'].includes(k.status || ''));
async function viewParentPay() {
  document.body.dataset.view = 'parent'; S.ptab = 'pay';
  render(`<div class="wrap">${topBar('Payments & receipts', 'Elite Global School')}<div class="body" id="ppay"><div class="card muted">Loading…</div></div></div>`);
  bindOut(); bottomNav();
  try {
    const kids = await parentKids(); let rcs = [];
    { const rc = await refCreditsByChild(S.profile.familyId); kids.forEach((k) => { k._ref = rc[k.id] || 0; }); }
    try { rcs = (await getDocs(query(collection(db, 'receipts'), where('familyId', '==', S.profile.familyId)))).docs.map((d) => d.data()); } catch (e) { /* receipts are optional */ }
    const all = kids.flatMap((k) => paymentsOf(k).map((x, i) => ({ k, x, i }))).sort((a, b) => String(b.x.rec.at || '').localeCompare(String(a.x.rec.at || '')));
    const total = all.reduce((t, r) => t + (Number(r.x.rec.amount) || 0), 0);
    const due = [];
    kids.forEach((k) => {
      const c = k.cont2728 || {};
      if (c.choice === 'continue' && feeDues(k)) { const d = feeDues(k); if (d.fullChosen) { if (d.t1) due.push([k, '2027–28 full year (includes the learning kit)', d.t1, ordDate(TERM1_DUE())]); } else { if (d.t1) due.push([k, '2027–28 Term 1 (includes the learning kit)', d.t1, ordDate(TERM1_DUE())]); if (d.t2) due.push([k, '2027–28 Term 2', d.t2, ordDate(TERM2_DUE())]); } }
      else if (isContKid(k) && !c.choice && contOpen()) due.push([k, 'Please confirm 2027–28 first', null, niceDay(CONT_DEADLINE()).replace(/^\w+, 0?/, '')]);
      if (!k.existing) { let f = {}; try { f = feeInfo(k); } catch (e) { /* ignore */ }
        if (f.showAdvance && !k.advanceFee) due.push([k, `${N('advanceFee')} (saves ₹5,000)`, 10000, niceDay(f.resEnd).replace(/^\w+, 0?/, '')]);
        if (k.status === 'Admission Offered' && f.balance > 0) due.push([k, N('enrolFee') + ' – balance', f.balance, 'as shown on the card']);
        const d = ['Admission Offered', 'Enrolment Confirmed'].includes(k.status) ? feeDues(k) : null;
        if (d && d.t1) due.push([k, '2027–28 Term 1 (includes the learning kit)', d.t1, k.status === 'Admission Offered' ? 'with the admission' : ordDate(TERM1_DUE())]);
        if (d && d.t2) due.push([k, '2027–28 Term 2', d.t2, ordDate(TERM2_DUE())]); }
    });
    const refBox = refEntryHtml(kids);
    // 2027–28 fee statement: every benefit, concession, referral and payment in one place – worked out by the app
    const stmt = kids.map((k) => {
      const r = feeRow(k, '2027–28'), d = feeDues(k); if (!r || !d) return '';
      const p = k.existing ? contPlan(k) : null, co = concOff2728(k), full = d.fullChosen;
      const line = (a, b, cls = '') => `<div class="ln ${cls}"><span>${a}</span><span>${b}</span></div>`;
      return `<div class="fs"><div class="fsh"><span class="av ${k.campus === 'STAR' ? 'star' : ''}">${esc(initials(k.name))}</span><div><b>${esc(k.name)}</b><small>2027–28 · ${esc(p ? p.next : (k.application || {}).grade || k.grade)} · ${esc(campShort(p ? p.campus : k.campus))} Campus</small></div></div>
        ${line('2027–28 fee (tuition + learning kit)', rupees(r.total))}
        ${p && p.benefit ? line('Elite family benefit' + (p.star5 ? ' (incl. campus transfer)' : ''), '− ' + rupees(p.benefit), 'g') : ''}
        ${(k.concessions || []).filter((c) => ['term', 'kit', 'all'].includes(c.appliesTo)).map((c) => line(esc(c.label) + ' (approved concession)', '− ' + rupees(concEstimate(k, c)), 'g')).join('')}
        ${k._ref ? line('Referral savings', '− ' + rupees(k._ref), 'g') : ''}
        ${full ? line('Full-year payment discount', '− ₹2,000', 'g') : ''}
        ${line('Your fee for 2027–28', rupees(r.total - r.disc), 't')}
        ${r.paid ? line('Paid so far', '− ' + rupees(r.paid)) : ''}
        ${line('Still to pay', rupees(r.pending), 'due')}
        ${!full && r.pending ? `<div class="fst"><span>Term 1 <b>${rupees(d.t1)}</b></span><span>Term 2 <b>${rupees(d.t2)}</b></span></div>` : ''}</div>`;
    }).join('');
    $('#ppay').innerHTML = (stmt ? `<div class="card"><h2 style="margin:0">2027–28 fee statement</h2><div class="small muted" style="margin-bottom:10px">Every benefit, concession, referral saving and payment is applied automatically.</div><div class="fsg">${stmt}</div></div>` : '') + `
      <div class="card"><div class="row" style="align-items:center"><div class="grow"><h2 style="margin:0">Coming up</h2><div class="small muted">What is due next, for each child</div></div></div>
        ${due.length ? `<div class="scroll"><table class="ptab"><tr><th>Child</th><th>For</th><th style="text-align:right">Amount</th><th>Due by</th></tr>${due.map(([k, w, a, d]) => `<tr><td><span class="av ${k.campus === 'STAR' ? 'star' : ''}">${esc(initials(k.name))}</span> ${esc(k.name)}</td><td>${esc(w)}</td><td style="text-align:right">${a ? '<b>' + rupees(a) + '</b>' : '–'}</td><td>${esc(d)}</td></tr>`).join('')}</table></div>` : '<p class="muted" style="margin:8px 0 0">Nothing is due right now.</p>'}</div>
      <div class="card"><div class="row" style="align-items:center"><div class="grow"><h2 style="margin:0">Paid</h2><div class="small muted">${all.length ? `${all.length} payment${all.length > 1 ? 's' : ''} · total <b>${rupees(total)}</b>` : 'No payments yet'}</div></div>${all.length > 1 ? '<button class="btn ghost small" id="rcall">All receipts</button>' : ''}</div>
        ${all.length ? `<div class="scroll"><table class="ptab"><tr><th>Date</th><th>Child</th><th>Fee</th><th style="text-align:right">Amount</th><th>Receipt No.</th><th></th></tr>${all.map((r, n) => `<tr><td>${esc(fmtDate(r.x.rec.at))}</td><td>${esc(r.k.name)}</td><td>${esc(KIND_NAME(r.x.kind))}</td><td style="text-align:right"><b>${rupees(r.x.rec.amount)}</b></td><td class="small">${esc(r.x.rec.rno || '')}</td><td><button class="btn ghost small" data-prc="${n}">Receipt</button></td></tr>`).join('')}</table></div>` : ''}
        <p class="small muted" style="margin:10px 0 0">Fee questions: <a href="mailto:accounts@eliteglobalschools.com">accounts@eliteglobalschools.com</a>. Only the school's receipt (here or from the office) is proof of payment.</p></div>`;
    if (refBox) { const d = document.createElement('div'); d.innerHTML = refBox; $('#ppay').insertBefore(d.firstElementChild, $('#ppay').children[1] || null); bindRef($('#ppay'), kids); }
    $$('[data-prc]').forEach((b) => (b.onclick = () => { const r = all[Number(b.dataset.prc)]; openReceipts([receiptFor(r.k, r.x, rcs)]); }));
    if ($('#rcall')) $('#rcall').onclick = () => openReceipts(all.map((r) => receiptFor(r.k, r.x, rcs)));
  } catch (e) { $('#ppay').innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; }
}
async function viewFamily() {
  document.body.dataset.view = 'parent'; S.ptab = 'fam';
  render(`<div class="wrap">${topBar('My family', 'Elite Global School')}<div class="body" id="pfam"><div class="card muted">Loading…</div></div></div>`);
  bindOut(); bottomNav();
  try {
    const fid = S.profile.familyId, kids = await parentKids();
    const f = await getDoc(doc(db, 'families', fid)).then((d) => (d.exists() ? d.data() : {})).catch(() => ({}));
    const a = (kids.find((k) => k.application) || {}).application || {};
    const rel = f.otherRelation || '';
    const isOther = !!f.otherMobile && mobile10(S.profile.mobile || '') === mobile10(f.otherMobile);
    let oInv = null; if (f.otherInvite && !isOther) oInv = await getDoc(doc(db, 'invites', f.otherInvite)).then((d) => (d.exists() ? d.data() : null)).catch(() => null);
    const oName = esc(f.otherName || 'the other parent'), oDone = oInv && oInv.used;
    $('#pfam').innerHTML = `
      <div class="card"><h2 style="margin:0 0 4px">Login</h2><p class="small muted" style="margin:0 0 10px">Your mobile number is your login. To change it, please call the campus office.</p>
        <div class="grid2"><div><label>Name</label><input value="${esc(isOther ? (f.otherName || S.profile.name || '') : (f.parentName || S.profile.name || ''))}" disabled></div><div><label>Mobile (login)</label><input value="${esc(S.profile.mobile || fid)}" disabled></div></div></div>
      <div class="card"><h2 style="margin:0 0 10px">Contact details</h2>
        <div class="grid2"><div><label for="fm_mail">Email</label><input id="fm_mail" type="email" value="${esc(f.email || a.email || '')}" placeholder="name@example.com"><div id="fm_vchk" class="small" style="margin-top:4px"></div></div>
        <div><label for="fm_area">Area</label><input id="fm_area" value="${esc(f.area || '')}" placeholder="e.g. Madhavaram"></div></div>
        <label for="fm_addr">Home address</label><textarea id="fm_addr" rows="3" placeholder="Door no., street, area, city, PIN code">${esc(f.address || a.address || '')}</textarea>
        ${isOther ? `<h3 style="margin:16px 0 6px">The other parent</h3><p class="small" style="margin:0"><b>${esc(f.parentName || '')}</b> · ${esc(fid)} – they also have a login and see the same children.</p><div style="display:none">` : ''}
        <h3 style="margin:16px 0 6px">The other parent / guardian</h3>
        <div class="grid2"><div><label for="fm_oname">Name</label><input id="fm_oname" value="${esc(f.otherName || '')}"></div>
        <div><label for="fm_omob">Mobile</label><input id="fm_omob" inputmode="numeric" maxlength="10" value="${esc(f.otherMobile || '')}" placeholder="10-digit mobile"></div></div>
        <label>Relation</label>${seg('fm_orel', ['Father', 'Mother', 'Guardian'], rel)}
        <p class="small muted" style="margin:8px 0 0">The school uses this number to reach the other parent. After saving, you can give them their own app login – they will see the same children.</p>
        ${isOther ? '' : oDone ? `<div class="note" style="margin-top:10px;background:#E6F6EC;color:#1f7a4d">✓ <b>${oName}</b> has their own app login${oInv.usedAt ? ` (set up on ${esc(fmtDate(oInv.usedAt))})` : ''}. Both parents now see the same children.</div>`
          : f.otherMobile ? `${oInv ? `<div class="small muted" style="margin-top:10px">A login link was made for ${oName}${f.otherInviteAt ? ` on ${esc(fmtDate(f.otherInviteAt))}` : ''} – waiting for them to open it and set their PIN.</div>` : ''}<button class="btn ghost block" id="fm_olog" style="margin-top:10px">${oInv ? 'Send the login link again' : `Give ${oName} an app login`}</button>` : ''}
        ${isOther ? '</div>' : ''}
        <button class="btn block" id="fm_save" style="margin-top:14px">Save changes</button><div id="fm_msg" class="small" style="margin-top:8px"></div>
        ${f.parentUpdated ? `<div class="small muted" style="margin-top:6px">Last updated by you on ${esc(fmtDate(f.parentUpdated))}.</div>` : ''}</div>
      <div class="card"><h2 style="margin:0 0 8px">Children</h2>${kids.map((k) => `<div class="prow"><span><span class="av ${k.campus === 'STAR' ? 'star' : ''}">${esc(initials(k.name))}</span> <b>${esc(k.name)}</b> · ${esc(k.grade || '')} · ${esc(CAMPUSES[k.campus] || '')}${k.admissionNo ? ` · Adm. No. ${esc(k.admissionNo)}` : ''}</span></div>`).join('') || '<p class="muted">No children linked yet.</p>'}
        <p class="small muted" style="margin:10px 0 0">A name or date of birth is wrong? Please tell the campus office – these are changed only by the school, from the documents.</p></div>`;
    const showV = async () => {
      const box = $('#fm_vchk'), e = normEmail($('#fm_mail').value); if (!box) return; if (!e) { box.innerHTML = ''; return; }
      if (await emailVerified(e)) { box.innerHTML = '<span style="color:#1f7a4d">✓ Verified</span>'; return; }
      box.innerHTML = '<span class="muted">Not verified yet.</span> <button class="linkbtn" id="fm_vgo">Verify this email</button>';
      $('#fm_vgo').onclick = () => busy($('#fm_vgo'), async () => { try { await sendEmailCheck(e); box.innerHTML = `We have sent a link to <b>${esc(e)}</b>. Open it to verify your email (check spam too).`; } catch (x) { toast(x.message || niceError(x)); } });
    };
    showV(); $('#fm_mail').onchange = showV;
    $('#fm_save').onclick = () => busy($('#fm_save'), async () => {
      const om = $('#fm_omob').value.replace(/\D/g, ''), mail = $('#fm_mail').value.trim(); setTimeout(showV, 800);
      if (om && !/^[6-9]\d{9}$/.test(om)) return ($('#fm_msg').innerHTML = '<span class="err">Please enter a 10-digit mobile number for the other parent.</span>');
      if (mail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) return ($('#fm_msg').innerHTML = '<span class="err">Please check the email address.</span>');
      await updateDoc(doc(db, 'families', fid), { email: mail, area: $('#fm_area').value.trim(), address: $('#fm_addr').value.trim(), otherName: $('#fm_oname').value.trim(), otherMobile: om, otherRelation: radio('fm_orel') || '', parentUpdated: serverTimestamp() });
      $('#fm_msg').innerHTML = '<span style="color:#0B7A1F">✓ Saved. Thank you – the school office can see the new details.</span>'; toast('Saved.');
    });
    if ($('#fm_olog')) $('#fm_olog').onclick = () => busy($('#fm_olog'), async () => {
      const om = mobile10(f.otherMobile || ''), nm = f.otherName || '';
      if (om.length !== 10) return toast('Save a 10-digit mobile number for the other parent first.');
      if (om === mobile10(S.profile.mobile || '')) return toast('This is your own number.');
      const tok = randomToken();
      try { await setDoc(doc(db, 'invites', tok), { role: 'parent', familyId: fid, mobile: om, name: nm, used: false, created: serverTimestamp(), by: S.profile.id, byParent: true }); await updateDoc(doc(db, 'families', fid), { otherInvite: tok, otherInviteAt: serverTimestamp() }).catch(() => {}); }
      catch (e) { return toast(niceError(e)); }
      const link = appLink(`invite=${tok}`);
      const msg = `Assalamu Alaikum ${nm}. Please open this link to set up your own login for the Elite Global School app, with your mobile number ${om}. You will see our children there: ${link}`;
      const m = modalBox('Login link ready', `<p>Send this link to <b>${esc(nm || om)}</b>. They open it on their phone, type <b>${esc(om)}</b> and choose their own 4-digit PIN. They will then see the same children as you.</p>
        <p><a class="btn" target="_blank" rel="noopener" href="https://wa.me/91${om}?text=${encodeURIComponent(msg)}">Send on WhatsApp</a> <button class="btn ghost" id="fm_ocp">Copy link</button></p>
        <p class="small muted">The link works once, only for ${esc(om)}. If they already have a login with this number (for example as staff), please ask the campus office to link the children.</p>`);
      $('#fm_ocp', m).onclick = () => { navigator.clipboard.writeText(link).then(() => toast('Link copied.')).catch(() => toast(link)); };
    });
  } catch (e) { $('#pfam').innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; }
}

function viewParentHelp() {
  document.body.dataset.view = 'parent';
  render(`<div class="wrap">${topBar('Help', 'Elite Global School')}<div class="body">
    <section class="card"><h2>Talk to us</h2>${HELP_CONTACTS}</section>
    <section class="card"><h2>Common questions</h2>${faqHtml(PARENT_FAQ())}</section>
    <section class="card"><h2>School policies</h2><p style="margin:0"><a href="terms.html" target="_blank" rel="noopener">Terms &amp; Conditions</a> · <a href="refunds.html" target="_blank" rel="noopener">Refunds &amp; Cancellations</a> · <a href="contact.html" target="_blank" rel="noopener">Contact Us</a></p></section>
  </div></div>`);
  bindOut(); bindFaq();
}

// ---------- teacher ----------
function viewTeacher() {
  document.body.dataset.view = 'staff';
  render(`<div class="wrap">${vaBar()}${topBar(`Hello, ${(S.profile.name || '').split(' ')[0]}`, `Elite Global School · ${esc(S.profile.staffRole || 'Teacher')}`, 'My children')}<div class="body">
    <div id="tleave" style="margin-bottom:18px"></div>
    <div class="card"><h2>Class lists</h2><div class="row"><select id="tc" style="width:auto">${(myCampus() === 'BOTH' ? ['STAR', 'SMART'] : [myCampus()]).map((c) => `<option value="${c}">${campusName(c)} Campus</option>`).join('')}</select><select id="tg" style="width:auto"></select><select id="ts" style="width:auto"></select></div>
    <div id="tl" style="margin-top:12px" class="muted">Loading…</div></div>
    <div class="card" id="tdocs" style="display:none"></div>
    </div></div>`);
  bindOut();
  if ($('#vaback')) $('#vaback').onclick = endViewAs;
  leaveCard($('#tleave'));
  let all = [];
  const fillG = () => { $('#tg').innerHTML = gradesFor($('#tc').value).map((g) => `<option>${g}</option>`).join(''); fillS(); };
  const fillS = () => { $('#ts').innerHTML = '<option value="">All sections</option>' + sectionsFor($('#tc').value, $('#tg').value).map((x) => `<option>${x}</option>`).join(''); draw(); };
  const draw = () => {
    const rows = all.filter((x) => x.campus === $('#tc').value && x.grade === $('#tg').value && (!$('#ts').value || x.section === $('#ts').value)).sort((a, b) => a.name.localeCompare(b.name));
    $('#tl').innerHTML = rows.length ? `<div class="scroll"><table><tr><th>#</th><th>Name</th><th>Section</th><th>Admission No.</th></tr>${rows.map((x, n) => `<tr><td>${n + 1}</td><td>${esc(x.name)}</td><td>${esc(x.section || '–')}</td><td>${esc(x.admissionNo || '')}</td></tr>`).join('')}</table></div>` : '<span class="muted">No students in this class yet.</span>';
  };
  $('#tc').onchange = fillG; $('#tg').onchange = fillS; $('#ts').onchange = draw;
  getDocs(query(collection(db, 'apprDocs'), where('readers', 'array-contains', S.profile.id), limit(100))).then((snap) => {
    const ds = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => ['approved', 'shared'].includes(d.status)).sort((a, b) => String(b.approvedAt).localeCompare(String(a.approvedAt))); const box = $('#tdocs'); if (!ds.length || !box) return;
    box.style.display = ''; box.innerHTML = `<h2>Documents from Management</h2>${ds.map((d) => `<div class="prow"><span class="grow"><b>${esc(d.title)}</b> <span class="small muted">· approved ${esc(dmy(d.approvedAt))}</span></span><button class="btn ghost small" data-tdv="${d.id}">View</button> <button class="btn ghost small" data-tdc="${d.id}">Approved copy</button></div>`).join('')}`;
    $$('[data-tdv]').forEach((b) => (b.onclick = () => apprOpenPdf(ds.find((d) => d.id === b.dataset.tdv)))); $$('[data-tdc]').forEach((b) => (b.onclick = () => busy(b, async () => { try { await apprApprovedCopy(ds.find((d) => d.id === b.dataset.tdc)); } catch (e) { toast(e.message || niceError(e)); } })));
  }).catch(() => {});
  getDocs(query(collection(db, 'students'), where('status', '==', 'Enrolment Confirmed'))).then((snap) => { all = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => !x.demo); fillG(); }).catch((e) => { $('#tl').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; });
}

// ---------- Approvals & documents ----------
// Management sends a PDF; the chosen approvers (any order, all must agree) approve with a one-time code sent to their
// official email. Only the separate "EGS Approvals" Apps Script writes approvals (Firestore rules block the app).
// Once approved, Management chooses who receives it; they see it here, read-only.
const APPR_PILL = { pending: ['Waiting', '#FFF4DB', '#8A5A00'], approved: ['Approved – not shared yet', '#E6F6EC', '#1f7a4d'], shared: ['Approved & shared', '#E6F6EC', '#1f7a4d'], rejected: ['Rejected', '#FDE8E8', '#B42318'], withdrawn: ['Withdrawn', '#EEF0F6', '#5E6782'] };
const apprPill = (s) => { const p = APPR_PILL[s] || [s, '#EEF0F6', '#333']; return `<span class="pill" style="background:${p[1]};color:${p[2]};padding:3px 10px;border-radius:99px;font-size:12.5px;font-weight:700">${p[0]}</span>`; };
// Uploaded documents open inside the app (the server checks it is the parent's own child, or a staff login) – no Google Drive "Request access"
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-dview]'); if (!b) return;
  e.preventDefault();
  const [sid, key] = b.dataset.dview.split('|'), lab = (DOC_LIST.find((x) => x.k === key) || {}).l || 'Document';
  const m = modalBox(esc(lab), '<p class="muted" style="margin:10px 0">Opening…</p>', true), body = m.querySelector('.mbox') || m;
  try {
    const r = await callAppr({ action: 'docview', studentId: sid, docKey: key });
    const bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)), url = URL.createObjectURL(new Blob([bytes], { type: r.mime }));
    const box = document.createElement('div'); box.style.marginTop = '10px';
    box.innerHTML = /pdf/i.test(r.mime) ? `<iframe src="${url}" style="width:100%;height:70vh;border:1px solid var(--line,#ddd);border-radius:8px"></iframe><p class="small" style="margin:6px 0 0"><a href="${url}" target="_blank" rel="noopener">Open full screen</a></p>` : `<img src="${url}" alt="${esc(lab)}" style="max-width:100%;max-height:72vh;display:block;margin:0 auto;border-radius:8px">`;
    body.querySelector('p.muted')?.remove(); body.appendChild(box);
  } catch (x) { const p = body.querySelector('p.muted'); if (p) { p.className = 'err'; p.textContent = niceError(x); } }
}, true);
async function callAppr(body) {
  if (vaOn()) throw new Error('View as: nothing is sent while you are viewing the app as someone else.');
  if (!S.app.apprUrl) throw new Error('Approvals are not switched on yet.');
  const idToken = await auth.currentUser.getIdToken();
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 60000);
  let res;
  try { res = await fetch(S.app.apprUrl, { method: 'POST', body: JSON.stringify({ ...body, idToken }), signal: ctl.signal }); }
  catch (e) { throw new Error(e.name === 'AbortError' ? 'The approvals server is taking too long. Please try again.' : 'No internet connection. Please try again.'); }
  finally { clearTimeout(tm); }
  let out = {}; try { out = await res.json(); } catch (e) { throw new Error('The approvals server did not answer. Please try again.'); }
  if (!out.ok) throw new Error(out.error || 'Something went wrong.');
  return out;
}
const b64ToBytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
const shaHex = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
async function apprFetchPdf(d) {
  const r = await callAppr({ action: 'file', id: d.id });
  const bytes = b64ToBytes(r.b64), sha = await shaHex(bytes);
  return { bytes, ok: r.intact && sha === d.sha256 };
}
async function apprOpenPdf(d) {
  const w = window.open('', '_blank');
  try { const f = await apprFetchPdf(d); if (!f.ok) toast('Warning: this file does not match the document that was sent.'); const u = URL.createObjectURL(new Blob([f.bytes], { type: 'application/pdf' })); if (w) w.location = u; else location.href = u; return f.ok; }
  catch (e) { if (w) w.close(); toast(e.message || niceError(e)); return false; }
}
// Approved copy: every page gets "APPROVED · ref · Page n of N" + QR code; a stamp (with signature) above each approver's
// name; a last page with the full record. Made in the browser – the same bytes every time, so its fingerprint can be checked.
const APPR_URL_DEFAULT = 'https://script.google.com/macros/s/AKfycbzOb4kemQae9irCOG7KOmCJTaS-yM-5mkgCmta-luC3CHhFaGQWxjaavMjuN2I19Frs0g/exec';
const APP_HOME = 'https://eliteglobalschool.github.io/egs-app/';
let PDF_LIBS = null;
async function pdfLibs() {
  if (PDF_LIBS) return PDF_LIBS;
  const [PDFLib, pdfjs] = await Promise.all([import(/* @vite-ignore */ 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm'), import(/* @vite-ignore */ 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs')]);
  pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
  return (PDF_LIBS = { PDFLib, pdfjs });
}
async function apprMakeCopy(d) {
  const f = await apprFetchPdf(d);
  if (!f.ok) throw new Error('This file does not match the approved document. Please tell the Vice Principal.');
  const { PDFLib, pdfjs } = await pdfLibs();
  const r = await buildApprovedCopy({ bytes: f.bytes, d, PDFLib, pdfjs, qrcode, appUrl: APP_HOME });
  const sha = await shaHex(r.pdf);
  const canSeal = myRole() === 'admin' || (d.approvers || []).some((a) => a.uid === S.profile.id);
  let same = d.copySha && ['approved', 'shared'].includes(d.status) ? d.copySha === sha : null;
  const final = ['approved', 'shared'].includes(d.status);
  if (final && !d.copySha && canSeal) { const x = await callAppr({ action: 'copy', id: d.id, sha, pages: r.pages }); same = x.match; d.copySha = x.copySha; }
  return { ...r, sha, same };
}
async function apprApprovedCopy(d) {
  const r = await apprMakeCopy(d);
  if (r.same === false) toast('Note: this copy does not match the first approved copy. Please tell the Vice Principal.');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.pdf], { type: 'application/pdf' }));
  const final = ['approved', 'shared'].includes(d.status);
  a.download = (d.title.replace(/[^\w –-]/g, '').trim() || 'document') + (final ? ' – approved.pdf' : ' – progress copy (NOT approved).pdf'); document.body.appendChild(a); a.click(); a.remove();
  if (!final) return toast('Progress copy downloaded. It is marked NOT YET APPROVED on every page.');
  if (r.unplaced.length) toast(`Stamps for ${r.unplaced.join(', ')} are on the record page (their names are not printed in the PDF).`);
}
// Signature / seal image: white paper becomes transparent, cropped and made small
function inkImage(src, { maxW, maxH, ink }) {
  return new Promise((ok, no) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'), sc = Math.min(1, 1400 / Math.max(img.width, img.height));
      c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
      const im = x.getImageData(0, 0, c.width, c.height), p = im.data; let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
      for (let i = 0; i < p.length; i += 4) {
        const lum = 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2], al = Math.max(0, Math.min(255, ((215 - lum) / 120) * 255)) * (p[i + 3] / 255);
        if (ink) { p[i] = ink[0]; p[i + 1] = ink[1]; p[i + 2] = ink[2]; }
        p[i + 3] = al;
        if (al > 40) { const k = i / 4, px = k % c.width, py = (k / c.width) | 0; if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py; }
      }
      if (x1 < 0) return no(new Error('No signature found in the picture. Please use a clear photo on white paper.'));
      x.putImageData(im, 0, 0);
      const w = x1 - x0 + 1, h = y1 - y0 + 1, k = Math.min(1, maxW / w, maxH / h), o = document.createElement('canvas');
      o.width = Math.max(1, Math.round(w * k)); o.height = Math.max(1, Math.round(h * k));
      o.getContext('2d').drawImage(c, x0, y0, w, h, 0, 0, o.width, o.height);
      ok(o.toDataURL('image/png'));
    };
    img.onerror = () => no(new Error('Could not open the picture.'));
    img.src = src;
  });
}
const fileToUrl = (f) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
function sigDrawPad(done) {
  const m = modalBox('Draw your signature', `<p class="small muted" style="margin-top:8px">Sign with your finger or mouse inside the box.</p>
    <canvas id="sgc" width="600" height="220" style="width:100%;max-width:600px;border:1.5px dashed #9AA3B8;border-radius:10px;touch-action:none;background:#fff"></canvas>
    <div class="row" style="gap:8px;margin-top:10px"><button class="btn ghost" id="sgclr">Clear</button><button class="btn grow" id="sgok">Use this signature</button></div>`);
  const c = $('#sgc', m), x = c.getContext('2d'); x.lineWidth = 3.2; x.lineCap = 'round'; x.lineJoin = 'round'; x.strokeStyle = '#1a2a6c';
  let on = false, drew = false; const pt = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * (c.width / r.width), (e.clientY - r.top) * (c.height / r.height)]; };
  c.onpointerdown = (e) => { on = true; c.setPointerCapture(e.pointerId); const [a, b] = pt(e); x.beginPath(); x.moveTo(a, b); };
  c.onpointermove = (e) => { if (!on) return; const [a, b] = pt(e); x.lineTo(a, b); x.stroke(); drew = true; };
  c.onpointerup = () => (on = false);
  $('#sgclr', m).onclick = () => { x.clearRect(0, 0, c.width, c.height); drew = false; };
  $('#sgok', m).onclick = () => { if (!drew) return toast('Please sign in the box first.'); const w = document.createElement('canvas'); w.width = c.width; w.height = c.height; const wx = w.getContext('2d'); wx.fillStyle = '#fff'; wx.fillRect(0, 0, w.width, w.height); wx.drawImage(c, 0, 0); m.remove(); done(w.toDataURL('image/png')); };
}
let APPR_USERS = null;
async function apprUsers() {
  if (APPR_USERS) return APPR_USERS;
  APPR_USERS = (await getDocs(query(collection(db, 'users'), where('role', 'in', STAFF_ROLES)))).docs.map((d) => ({ uid: d.id, ...d.data() }));
  return APPR_USERS;
}
async function paneApprovals() {
  const pane = $('#pane'), admin = myRole() === 'admin', me = S.profile.id;
  pane.innerHTML = '<div class="card muted">Loading…</div>';
  let docs = [], list = [];
  try {
    const q = admin ? query(collection(db, 'apprDocs'), orderBy('createdAt', 'desc'), limit(200)) : query(collection(db, 'apprDocs'), where('readers', 'array-contains', me), limit(200));
    docs = (await getDocs(q)).docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    if (admin) list = ((await getDoc(doc(db, 'settings', 'approvers'))).data() || {}).list || [];
  } catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  const mine = docs.filter((d) => d.status === 'pending' && (d.approvers || []).some((a) => a.uid === me) && !(d.decisions || {})[me]);
  const iApprove = list.some((a) => a.uid === me);
  let mySig = null; const seals = {};
  const SEAL_KEYS = [['STAR', 'Star Campus seal'], ['SMART', 'Smart Campus seal'], ...list.map((a) => ['D_' + a.uid, `${a.name} – designation seal`, a])];
  try {
    if (iApprove) mySig = ((await getDoc(doc(db, 'sigs', me))).data() || {}).png || null;
    if (admin) await Promise.all(SEAL_KEYS.map(async ([k]) => { seals[k] = ((await getDoc(doc(db, 'settings', 'apprSeal_' + k))).data() || {}).png || null; }));
  } catch (e) { /* not set up yet */ }
  const sealRow = ([k, label, a]) => `<div class="row" style="gap:12px;align-items:center;flex-wrap:wrap;margin:8px 0"><span style="min-width:230px"><b>${esc(label)}</b>${a ? `<br><span class="small muted">${esc(a.designation || '')}</span>` : ''}</span>
      ${seals[k] ? `<img src="${seals[k]}" alt="${esc(label)}" style="height:60px;background:#fff;border:1px solid #E3E7F0;border-radius:8px;padding:4px">` : '<span class="muted small">Not added</span>'}
      <label class="btn ghost small" style="cursor:pointer">${seals[k] ? 'Change' : 'Upload a photo'}<input type="file" class="slf" data-k="${k}" accept="image/*" style="display:none"></label>${seals[k] ? `<button class="linkbtn small slx" data-k="${k}">Remove</button>` : ''}</div>`;
  const visible = admin ? docs : docs.filter((d) => ['approved', 'shared'].includes(d.status) || (d.approvers || []).some((a) => a.uid === me));
  const chips = (d) => (d.approvers || []).map((a) => { const x = (d.decisions || {})[a.uid]; return `<span class="small" style="display:inline-block;margin:2px 6px 2px 0;padding:2px 8px;border-radius:99px;background:${x ? (x.status === 'approved' ? '#E6F6EC' : '#FDE8E8') : '#F3F5FA'}">${x ? (x.status === 'approved' ? '✓' : '✗') : '…'} ${esc(a.name)}</span>`; }).join('');
  const row = (d) => `<div class="kid" style="margin:10px 0"><div class="row" style="align-items:center;gap:8px;flex-wrap:wrap"><b class="grow">${esc(d.title)}</b>${apprPill(d.status)}</div>
    <div class="small muted" style="margin:4px 0">${esc(d.ref)} · sent by ${esc(d.createdBy?.name || '')} on ${esc(dmy(d.createdAt))}${d.approvedAt ? ` · approved ${esc(dmy(d.approvedAt))}` : ''}</div>
    ${d.note ? `<div class="small" style="margin:4px 0">${esc(d.note)}</div>` : ''}<div>${chips(d)}</div>
    <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap"><button class="btn ghost small" data-av="${d.id}">View PDF</button>
    ${['approved', 'shared'].includes(d.status) ? `<button class="btn ghost small" data-ac="${d.id}">Download approved copy</button>` : ''}
    ${d.status === 'pending' && Object.values(d.decisions || {}).some((x) => x.status === 'approved') ? `<button class="btn ghost small" data-ac="${d.id}" title="Shows the stamps given so far; every page is marked NOT YET APPROVED">See progress so far</button>` : ''}
    ${admin && ['approved', 'shared'].includes(d.status) ? `<button class="btn small" data-as="${d.id}">${d.status === 'shared' ? 'Share with more people' : 'Choose who receives it'}</button>` : ''}
    ${admin && d.status === 'pending' ? `<button class="btn ghost small" data-aw="${d.id}">Withdraw</button>` : ''}
    <button class="linkbtn small" data-ah="${d.id}">History</button></div></div>`;
  pane.innerHTML = `
    ${admin && !S.app.apprUrl ? `<div class="card"><h2>Switch on approvals</h2><p class="small muted">Paste the Web app address of the "EGS Approvals" Apps Script.</p><div class="row"><input id="apu" class="grow" placeholder="https://script.google.com/macros/s/…/exec"><button class="btn" id="apus">Save</button></div></div>` : ''}
    ${mine.length ? `<div class="card" style="border:2px solid #E9A13B"><h2>Waiting for your approval (${mine.length})</h2>${mine.map((d) => `<div class="kid" style="margin:10px 0"><b>${esc(d.title)}</b><div class="small muted">${esc(d.ref)} · from ${esc(d.createdBy?.name || '')} · ${esc(dmy(d.createdAt))}</div>${d.note ? `<div class="small">${esc(d.note)}</div>` : ''}<button class="btn small" data-ago="${d.id}" style="margin-top:8px">Open and decide</button></div>`).join('')}</div>` : ''}
    ${admin ? `<div class="card"><div class="row" style="align-items:center"><h2 class="grow" style="margin:0">Approvals</h2><button class="btn ghost" id="apver">Verify a document</button><button class="btn" id="apnew" ${S.app.apprUrl ? '' : 'disabled'}>Send a document for approval</button></div>
      <p class="small muted" style="margin:8px 0 0">Choose the approvers for each document. They can approve in any order; it is approved only when every chosen person agrees. Each one confirms with a one-time code sent to their official school email.</p></div>` : ''}
    ${iApprove ? `<div class="card"><h2>My signature <span class="small muted" style="font-weight:400">– for approval stamps</span></h2>
      <p class="small muted" style="margin:6px 0">When you approve a document, a green APPROVED stamp goes above your name in the PDF. If you add your signature here, it appears inside the stamp. Only you can add or change it. Add it before you approve – a document already approved keeps the stamp it got.</p>
      <div class="row" style="gap:12px;align-items:center;flex-wrap:wrap">${mySig ? `<img src="${mySig}" alt="My signature" style="max-height:60px;max-width:240px;background:#fff;border:1px solid #E3E7F0;border-radius:8px;padding:6px">` : '<span class="muted small">No signature added yet.</span>'}
      <label class="btn ghost small" style="cursor:pointer">Upload a photo<input type="file" id="sgf" accept="image/*" style="display:none"></label><button class="btn ghost small" id="sgd">Draw it</button>${mySig ? '<button class="linkbtn small" id="sgx">Remove</button>' : ''}</div>
      <p class="small muted" style="margin:6px 0 0">Photo tip: sign with a dark pen on plain white paper, take the photo in good light, close up.</p></div>` : ''}
    <div class="card"><h2>${admin ? 'All documents' : 'Documents'}</h2>${visible.length ? visible.map(row).join('') : '<p class="muted">No documents yet.</p>'}</div>
    ${admin ? `<details class="card"><summary><b>Approvers list</b> <span class="small muted">(${list.length})</span></summary>
      <p class="small muted">Only people in this list can be chosen as approvers. Each one needs an app login and an official @eliteglobalschools.com email – the one-time code goes there.</p>
      <div id="aplist">${list.map((a, i) => `<div class="row" style="gap:8px;align-items:center;margin:6px 0"><span class="grow"><b>${esc(a.name)}</b> · ${esc(a.designation || '')} · ${esc(a.email)}</span><button class="linkbtn small" data-apdel="${i}">Remove</button></div>`).join('') || '<p class="muted">No approvers yet.</p>'}</div>
      <div class="grid2" style="margin-top:10px"><div><label for="apuser">App login</label><select id="apuser"><option value="">Loading…</option></select></div>${fld('apdes', 'Designation', '')}${fld('apmail', 'Official email', '', 'type="email" placeholder="name@eliteglobalschools.com"')}</div>
      <button class="btn small" id="apadd" style="margin-top:8px">Add approver</button>
      <h3 style="margin:18px 0 4px">Seals <span class="small muted" style="font-weight:400">(optional)</span></h3>
      <p class="small muted" style="margin:0 0 6px">Photograph each seal stamped on plain white paper. <b>Campus seals:</b> when you send a document you choose Star, Smart, both or none – it is printed beside the stamps and on the record page once everyone approves. <b>Designation seals:</b> printed on that person's APPROVED stamp when they approve.</p>
      ${SEAL_KEYS.map(sealRow).join('')}</div></details>` : ''}`;
  const byId = (id) => docs.find((d) => d.id === id);
  if ($('#apus')) $('#apus').onclick = () => busy($('#apus'), async () => { const u = $('#apu').value.trim(); if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u)) return toast('Paste the full Web app address ending in /exec.'); await setDoc(doc(db, 'settings', 'app'), { apprUrl: u }, { merge: true }); S.app.apprUrl = u; toast('Saved.'); paneApprovals(); });
  $$('[data-av]').forEach((b) => (b.onclick = () => apprOpenPdf(byId(b.dataset.av))));
  $$('[data-ac]').forEach((b) => (b.onclick = () => busy(b, async () => { try { await apprApprovedCopy(byId(b.dataset.ac)); } catch (e) { toast(e.message || niceError(e)); } })));
  $$('[data-ah]').forEach((b) => (b.onclick = () => { const d = byId(b.dataset.ah); modalBox('History – ' + esc(d.title), `<div class="small muted" style="margin:8px 0">Fingerprint (SHA-256): <code style="word-break:break-all">${esc(d.sha256)}</code></div>${(d.history || []).map((h) => `<div class="prow"><span><b>${esc(dmyTime(h.at))}</b> · ${esc(h.by)} – ${esc(h.what)}</span></div>`).join('')}`); }));
  $$('[data-aw]').forEach((b) => (b.onclick = async () => { if (!await askConfirm('Withdraw this document? The approvers will no longer be able to approve it.')) return; busy(b, async () => { try { await callAppr({ action: 'withdraw', id: b.dataset.aw }); toast('Withdrawn.'); paneApprovals(); } catch (e) { toast(e.message); } }); }));
  $$('[data-ago]').forEach((b) => (b.onclick = () => apprDecide(byId(b.dataset.ago))));
  $$('[data-as]').forEach((b) => (b.onclick = () => apprShare(byId(b.dataset.as))));
  if ($('#apnew')) $('#apnew').onclick = () => apprNew(list);
  if ($('#apver')) $('#apver').onclick = () => window.open(appLink('verify='), '_blank');
  const saveSig = async (png) => { if (png.length > 250000) return toast('The picture is too large. Please crop it closer to the signature.'); await setDoc(doc(db, 'sigs', me), { png, name: S.profile.name || '', at: serverTimestamp() }); toast('Signature saved.'); paneApprovals(); };
  if ($('#sgf')) $('#sgf').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { await saveSig(await inkImage(await fileToUrl(f), { maxW: 420, maxH: 150, ink: [26, 42, 108] })); } catch (er) { toast(er.message || niceError(er)); } };
  if ($('#sgd')) $('#sgd').onclick = () => sigDrawPad(async (u) => { try { await saveSig(await inkImage(u, { maxW: 420, maxH: 150, ink: [26, 42, 108] })); } catch (er) { toast(er.message || niceError(er)); } });
  if ($('#sgx')) $('#sgx').onclick = async () => { if (!await askConfirm('Remove your signature? Stamps on documents you approve from now on will show your name only.')) return; await setDoc(doc(db, 'sigs', me), { png: '', at: serverTimestamp() }); toast('Removed.'); paneApprovals(); };
  $$('.slf').forEach((inp) => (inp.onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { const png = await inkImage(await fileToUrl(f), { maxW: 260, maxH: 260 }); if (png.length > 200000) return toast('The picture is too large. Please crop it closer to the seal.'); await setDoc(doc(db, 'settings', 'apprSeal_' + inp.dataset.k), { png, by: S.profile.name || '', at: serverTimestamp() }); toast('Seal saved.'); paneApprovals(); } catch (er) { toast(er.message || niceError(er)); } }));
  $$('.slx').forEach((b) => (b.onclick = async () => { if (!await askConfirm('Remove this seal? Documents approved from now on will not show it.')) return; await setDoc(doc(db, 'settings', 'apprSeal_' + b.dataset.k), { png: '', at: serverTimestamp() }); toast('Removed.'); paneApprovals(); }));
  if (admin) {
    apprUsers().then((us) => { const sel = $('#apuser'); if (sel) sel.innerHTML = '<option value="">Choose…</option>' + us.filter((u) => u.role === 'admin').sort((a, b) => String(a.name).localeCompare(b.name)).map((u) => `<option value="${u.uid}">${esc(u.name || u.mobile)} · ${esc(u.staffRole || ROLE_SHORT[u.role] || '')}</option>`).join(''); const o = $('#apuser'); if (o) o.onchange = () => { const u = us.find((x) => x.uid === o.value); if (u && !$('#apdes').value) $('#apdes').value = u.staffRole || ''; }; }).catch(() => {});
    const saveList = async (nl) => { await setDoc(doc(db, 'settings', 'approvers'), { list: nl, updated: serverTimestamp(), by: S.profile.name || '' }); toast('Saved.'); paneApprovals(); };
    if ($('#apadd')) $('#apadd').onclick = () => busy($('#apadd'), async () => {
      const uid = $('#apuser').value, us = await apprUsers(), u = us.find((x) => x.uid === uid), mail = $('#apmail').value.trim().toLowerCase();
      if (!u) return toast('Choose the app login.');
      if (!/^[^\s@]+@eliteglobalschools\.com$/.test(mail)) return toast('Use the official @eliteglobalschools.com email.');
      if (list.some((a) => a.uid === uid)) return toast('Already in the list.');
      await saveList([...list, { uid, name: u.name || u.mobile, designation: $('#apdes').value.trim(), email: mail }]);
    });
    $$('[data-apdel]').forEach((b) => (b.onclick = async () => { if (!await askConfirm('Remove this approver from the list?')) return; await saveList(list.filter((_, i) => i !== Number(b.dataset.apdel))); }));
  }
  const want = params.get('appr'); if (want && byId(want) && mine.some((d) => d.id === want)) { history.replaceState(null, '', location.pathname); apprDecide(byId(want)); }
}
function apprNew(list) {
  if (!list.length) return toast('First add the approvers (Approvers list, below).');
  const m = modalBox('Send a document for approval', `<div style="margin-top:10px">${fld('ant', 'Title *', '', 'maxlength="150" placeholder="e.g. Fees Details 2027–28"')}
    <label for="ann">Note for the approvers (optional)</label><textarea id="ann" rows="2" maxlength="1500"></textarea>
    <label for="anf">PDF file * (up to 10 MB)</label><input id="anf" type="file" accept="application/pdf">
    <label style="margin-top:10px">Approvers – all chosen people must approve (mutual agreement), in any order</label>
    ${list.map((a) => `<div style="display:flex;gap:8px;align-items:center;margin:6px 0;flex-wrap:wrap"><label class="chk" style="display:flex;gap:8px;align-items:center;min-width:190px"><input type="checkbox" value="${a.uid}" class="anap"> <b>${esc(a.name)}</b></label><input class="anpd grow" data-uid="${a.uid}" value="${esc(a.designation || '')}" maxlength="80" aria-label="Designation of ${esc(a.name)}" title="Designation printed with the stamp – you can change it for this document" style="min-width:180px"></div>`).join('')}
    <p class="small muted" style="margin:2px 0 0">You can change a designation for this document only.</p>
    <div id="anpv" class="small" style="margin-top:8px"></div>
    <label for="ansl" style="margin-top:12px">School seal on the approved copy</label><select id="ansl"><option value="NONE">No seal</option><option value="STAR">Star Campus seal</option><option value="SMART">Smart Campus seal</option><option value="BOTH">Both campus seals</option></select>
    <label class="chk" style="display:flex;gap:8px;align-items:center;margin:12px 0 0"><input type="checkbox" id="anwm"> <span>Add a light “APPROVED” watermark across every page of the approved copy</span></label>
    <button class="btn block" id="ango" style="margin-top:12px">Send for approval</button></div>`);
  // Preview: where each stamp will go
  let pvRun = 0;
  const preview = async () => {
    const f = $('#anf', m).files[0], ap = list.filter((a) => $$('.anap', m).some((x) => x.checked && x.value === a.uid)), box = $('#anpv', m), run = ++pvRun;
    if (!f || !ap.length) { box.innerHTML = ''; return; }
    box.innerHTML = '<span class="muted">Checking where the stamps will go…</span>';
    try {
      const { pdfjs } = await pdfLibs(), { found } = await findNames(new Uint8Array(await f.arrayBuffer()), ap, pdfjs);
      if (run !== pvRun) return;
      box.innerHTML = `<div style="background:#F3F7FF;border-radius:8px;padding:8px 10px"><b>Where the stamps will go</b>${ap.map((a) => found[a.uid] ? `<div>✓ ${esc(a.name)} – above the name printed on page ${found[a.uid].page + 1}</div>` : `<div>＋ ${esc(a.name)} – name not printed; added with the stamp at the bottom of the last page</div>`).join('')}</div>`;
    } catch (e) { if (run === pvRun) box.innerHTML = ''; }
  };
  $('#anf', m).onchange = preview; $$('.anap', m).forEach((x) => (x.onchange = preview));
  $('#ango', m).onclick = () => busy($('#ango', m), async () => {
    const title = $('#ant', m).value.trim(), f = $('#anf', m).files[0], ap = $$('.anap', m).filter((x) => x.checked).map((x) => x.value);
    if (!title) return toast('Enter a title.'); if (!f) return toast('Choose the PDF.'); if (!ap.length) return toast('Choose at least one approver.');
    if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name)) return toast('Please choose a PDF file.'); if (f.size > 10 * 1024 * 1024) return toast('The PDF is larger than 10 MB.');
    const names = list.filter((a) => ap.includes(a.uid)).map((a) => a.name).join(', ');
    if (!await askConfirm(`Send "${title}" for approval by ${names}? Once sent, the PDF cannot be changed – to change it, withdraw it and send a new one.`)) return;
    const b64 = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(f); });
    try { const r = await callAppr({ action: 'create', title, note: $('#ann', m).value.trim(), pdf: b64, fileName: f.name, approvers: ap, watermark: $('#anwm', m).checked, campusSeal: $('#ansl', m).value, designations: Object.fromEntries($$('.anpd', m).map((x) => [x.dataset.uid, x.value.trim()])) }); m.remove(); toast(`Sent (${r.ref}). The approvers have been emailed.`); paneApprovals(); }
    catch (e) { toast(e.message || niceError(e)); }
  });
}
function apprDecide(d) {
  let opened = false;
  const m = modalBox('Approve or reject', `<p style="margin-top:10px"><b>${esc(d.title)}</b><br><span class="small muted">${esc(d.ref)} · from ${esc(d.createdBy?.name || '')} · ${esc(dmy(d.createdAt))}</span></p>${d.note ? `<p class="small">${esc(d.note)}</p>` : ''}
    <p class="small muted">Other approvers: ${(d.approvers || []).filter((a) => a.uid !== S.profile.id).map((a) => esc(a.name) + ((d.decisions || {})[a.uid] ? ' ✓' : '')).join(', ') || 'none'}</p>
    <p class="small" style="background:#F3F7FF;border-radius:8px;padding:8px 10px">When everyone approves, a green <b>APPROVED</b> stamp goes above each approver's name, and every page gets the reference number and a QR code to verify it.</p>
    <button class="btn ghost block" id="adv">1. Read the PDF</button>
    <div class="row" style="gap:8px;margin-top:10px"><button class="btn grow" id="adok">2. Approve</button><button class="btn ghost grow" id="adno">Reject</button></div><div id="adstep"></div>`);
  $('#adv', m).onclick = async () => { opened = (await apprOpenPdf(d)) || opened; if (opened) $('#adv', m).textContent = '✓ PDF opened – read it again'; };
  const step = (decision) => {
    if (!opened) return toast('Please open and read the PDF first.');
    $('#adstep', m).innerHTML = `${decision === 'reject' ? `<label for="adr">Reason for rejecting *</label><textarea id="adr" rows="2" maxlength="500"></textarea>` : ''}<button class="btn small" id="adsend" style="margin-top:10px">Send the code to my email</button><div id="adcode"></div>`;
    $('#adsend', m).onclick = () => busy($('#adsend', m), async () => {
      if (decision === 'reject' && ($('#adr', m).value.trim().length < 3)) return toast('Please write the reason.');
      try {
        const r = await callAppr({ action: 'otp', id: d.id, decision });
        $('#adcode', m).innerHTML = `<p class="small" style="margin:10px 0 4px">We have sent a 6-digit code to <b>${esc(r.to)}</b>. It works for 10 minutes.</p><div class="row" style="gap:8px"><input id="adc" inputmode="numeric" maxlength="6" placeholder="6-digit code" class="grow"><button class="btn" id="adconf">${decision === 'reject' ? 'Confirm rejection' : 'Confirm approval'}</button></div>`;
        $('#adconf', m).onclick = () => busy($('#adconf', m), async () => {
          const code = $('#adc', m).value.trim(); if (!/^\d{6}$/.test(code)) return toast('Enter the 6-digit code.');
          try { const x = await callAppr({ action: 'decide', id: d.id, code, reason: decision === 'reject' ? $('#adr', m).value.trim() : '' }); m.remove(); toast(decision === 'reject' ? 'Rejected. Management has been told.' : x.status === 'approved' ? 'Approved – everyone has now agreed.' : 'Approved. The stamped copy is made when the others approve too – meanwhile, “See progress so far” shows your stamp.'); paneApprovals();
            if (x.status === 'approved') { try { const fresh = await getDoc(doc(db, 'apprDocs', d.id)); await apprMakeCopy({ id: d.id, ...fresh.data() }); } catch (er) { /* made later, when someone downloads it */ } } }
          catch (e) { toast(e.message); }
        });
      } catch (e) { toast(e.message); }
    });
  };
  $('#adok', m).onclick = () => step('approve'); $('#adno', m).onclick = () => step('reject');
}
async function apprShare(d) {
  const us = await apprUsers();
  const G = [['admin', 'Management', (u) => u.role === 'admin'], ['office', 'Admin office / Admin Managers', (u) => u.role === 'office'], ['accounts', 'Accounts', (u) => u.role === 'accounts'],
    ['coord', 'Coordinators', (u) => /coordinat/i.test(u.staffRole || '')], ['teacher', 'All teachers', (u) => u.role === 'teacher'], ['hr', 'HR', (u) => u.role === 'hr'], ['calldesk', 'Call desk', (u) => u.role === 'calldesk']];
  const m = modalBox('Who should receive it?', `<p class="small muted" style="margin-top:10px"><b>${esc(d.title)}</b> is approved by everyone. Choose who can see it in the app (read-only, with the approval record).</p>
    ${G.map(([k, l, f]) => `<label class="chk" style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" class="shg" value="${k}"> ${l} <span class="small muted">(${us.filter(f).length})</span></label>`).join('')}
    <details style="margin-top:8px"><summary class="small"><b>Or choose people one by one</b></summary><input id="shq" placeholder="Search a name" style="margin:8px 0"><div id="shp" style="max-height:220px;overflow:auto">${us.sort((a, b) => String(a.name).localeCompare(b.name)).map((u) => `<label class="chk shpr" data-n="${esc((u.name || '').toLowerCase())}" style="display:flex;gap:8px;margin:4px 0"><input type="checkbox" class="shu" value="${u.uid}"> ${esc(u.name || u.mobile)} <span class="small muted">${esc(u.staffRole || ROLE_SHORT[u.role] || '')}</span></label>`).join('')}</div></details>
    <div id="shc" class="small" style="margin-top:8px"></div><button class="btn block" id="shgo" style="margin-top:10px">Share</button>`);
  const pick = () => { const gs = $$('.shg', m).filter((x) => x.checked).map((x) => x.value), set = new Set($$('.shu', m).filter((x) => x.checked).map((x) => x.value)); G.filter((g) => gs.includes(g[0])).forEach((g) => us.filter(g[2]).forEach((u) => set.add(u.uid))); return { uids: [...set], labels: [...G.filter((g) => gs.includes(g[0])).map((g) => g[1]), ...($$('.shu', m).some((x) => x.checked) ? ['chosen people'] : [])] }; };
  const upd = () => { const p = pick(); $('#shc', m).textContent = p.uids.length ? `${p.uids.length} people will see it.` : ''; };
  $$('input[type=checkbox]', m).forEach((x) => (x.onchange = upd));
  $('#shq', m).oninput = () => { const q = $('#shq', m).value.trim().toLowerCase(); $$('.shpr', m).forEach((r) => (r.style.display = !q || r.dataset.n.includes(q) ? '' : 'none')); };
  $('#shgo', m).onclick = () => busy($('#shgo', m), async () => {
    const p = pick(); if (!p.uids.length) return toast('Choose who should receive it.');
    if (!await askConfirm(`Share "${d.title}" with ${p.uids.length} people (${p.labels.join(', ')})?`)) return;
    try { await callAppr({ action: 'share', id: d.id, uids: p.uids, groups: p.labels.join(', ') }); m.remove(); toast('Shared. They can see it under Documents.'); paneApprovals(); } catch (e) { toast(e.message); }
  });
}

// ---------- admin ----------
const ALL_TABS = [['home', 'Overview'], ['dash', 'Admissions dashboard'], ['leads', 'Enquiries & calls'], ['enq', 'Follow-up'], ['slots', 'Interaction Slots'], ['rounds', 'Admission rounds'], ['paper', 'Paper forms (₹300)'], ['fees', 'Fees'], ['pay', 'Payments'], ['conc', 'Concessions'], ['reports', 'Reports'], ['viewas', 'View as someone'], ['recr', 'Recruitment rounds'], ['rec', 'Recruitment'], ['qp', 'Question papers'], ['students', 'Students'], ['cont', 'Continue 2027–28'], ['classes', 'Classes'], ['tt', 'Timetable'], ['leave', 'Staff & HR'], ['add', 'Add family'], ['old', 'Add existing student'], ['staff', 'Staff'], ['settings', 'Settings'], ['appr', 'Approvals'], ['help', 'Help & FAQs']];
const TABS_FOR = { admin: ALL_TABS.map((t) => t[0]), office: ['home', 'dash', 'leads', 'enq', 'slots', 'rounds', 'paper', 'fees', 'pay', 'conc', 'reports', 'students', 'cont', 'classes', 'add', 'old', 'appr', 'help'], accounts: ['home', 'fees', 'pay', 'conc', 'reports', 'students', 'classes', 'appr', 'help'], calldesk: ['home', 'dash', 'leads', 'enq', 'students', 'appr', 'help'], hr: ['leave', 'rec', 'recr', 'qp', 'staff', 'appr', 'help'] };
// Side menu (computers) / scrolling bar (phones), grouped
const NAV_GROUPS = [['Overview', ['home', 'appr']], ['Admissions', ['leads', 'slots', 'rounds', 'paper']], ['Students', ['students', 'cont', 'classes', 'tt']], ['Fees', ['fees', 'pay', 'conc']], ['Staff', ['rec', 'leave']], ['More', ['reports', 'settings', 'viewas']], ['', ['help']]];
// View as sits inside Settings for Management; the office and call desk see it in the menu
const navKeep = (k, tabs) => !(k === 'viewas' && tabs.some((t) => t[0] === 'settings'));
// pages that live inside another menu item (shown as small tabs at the top of that page)
const SUBNAV = [['leads', 'enq'], ['students', 'add', 'old'], ['rec', 'recr', 'qp'], ['reports', 'dash'], ['settings', 'viewas']];
const navOn = (k) => S.tab === k || SUBNAV.some((g) => g[0] === k && g.includes(S.tab));
const NAV_LABEL = { recr: 'Recruitment rounds', home: 'Overview', leads: 'Enquiries & calls', enq: 'Follow-up', dash: 'Admissions dashboard', add: 'Add new family', old: 'Add existing student', fees: 'Fees (student-wise)', reports: 'All reports', viewas: 'View as someone', conc: 'Concessions & approvals', paper: 'Paper forms (₹300)', qp: 'Question papers', slots: 'Interaction Slots', rounds: 'Admission rounds', rec: 'Vacancies & candidates', enq: 'Follow-up', pay: 'Payments & receipts', students: 'All students', cont: 'Continue 2027–28', classes: 'Classes & sections', add: 'Add new family', old: 'Add existing student', staff: 'Staff & logins', settings: 'Settings', help: 'Help & FAQs', appr: 'Approvals' };
const ic = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const NAV_ICON = {
  tt: ic('<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4M8 13h3M13 13h3M8 17h3"/>'),
  leave: ic('<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/><path d="M9 15l2 2 4-4"/>'),
  appr: ic('<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6"/><path d="M9 15l2 2 4-4"/>'),
  home: ic('<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>'),
  rounds: ic('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/><path d="M17 3l1.5 1.5L21 2"/>'),
  help: ic('<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>'),
  cont: ic('<path d="M20 6 9 17l-5-5"/>'),
  reports: ic('<path d="M3 3v18h18"/><rect x="7" y="11" width="3" height="6"/><rect x="12" y="7" width="3" height="10"/><rect x="17" y="13" width="3" height="4"/>'),
  viewas: ic('<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>'),
  conc: ic('<path d="M20 12l-8 8-9-9V3h8z"/><circle cx="7.5" cy="7.5" r="1.5"/><path d="M10 15l5-5"/>'),
  paper: ic('<path d="M7 3h10v18l-5-3-5 3z"/><path d="M10 8h4M10 12h4"/>'),
  qp: ic('<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 13h8M9 17h6"/>'),
  slots: ic('<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4M8 13h3M8 17h6"/>'),
  rec: ic('<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2M2 13h20"/>'),
  dash: ic('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  leads: ic('<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>'),
  enq: ic('<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>'),
  fees: ic('<path d="M6 3h12M6 8h12M6 3c6 0 6 10 0 10l9 8"/>'),
  pay: ic('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>'),
  students: ic('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>'),
  classes: ic('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
  add: ic('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>'),
  old: ic('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M16 11l2 2 4-4"/>'),
  staff: ic('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="11" r="2.5"/><path d="M5.5 17a3.5 3.5 0 0 1 7 0M15 9h3M15 13h3"/>'),
  settings: ic('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
};
const tabsFor = () => ALL_TABS.filter((t) => (TABS_FOR[myRole()] || []).includes(t[0]));
function viewAdmin() {
  document.body.dataset.view = 'staff';
  if (params.get('appr') && !S._apprJump) { S._apprJump = 1; S.tab = 'appr'; }
  const tabs = tabsFor();
  if (!tabs.some((t) => t[0] === S.tab)) S.tab = tabs[0][0];
  const title = { admin: 'Admin', office: 'Admin office', calldesk: 'Call desk', accounts: 'Accounts', hr: 'HR' }[myRole()] || 'Staff';
  render(`<div class="wrap">${vaBar()}${topBar(title, `Elite Global School · ${S.profile.staffRole || ROLE_LABEL[myRole()] || ''}${myRole() !== 'admin' && S.profile.campus && S.profile.campus !== 'BOTH' ? ' · ' + campusName(S.profile.campus) + ' Campus' : ''}`, 'My children')}
    <div class="adm"><nav class="side" aria-label="Menu"><button type="button" class="navtog" id="navtog" title="Collapse or open the menu" aria-label="Collapse or open the menu"><span class="nt-i">«</span><span class="nt-l">Collapse menu</span></button>${NAV_GROUPS.map(([g, keys]) => { const items = tabs.filter((t) => keys.includes(t[0]) && navKeep(t[0], tabs)); const shut = navShut().includes(g) && !items.some((t) => t[0] === S.tab); return items.length ? `<div class="sg${shut && g && g !== 'Overview' ? ' shut' : ''}">${!g || g === 'Overview' ? '' : `<button type="button" class="sgh" data-g="${g}" aria-expanded="${!shut}">${g}<span class="sgc" aria-hidden="true"></span></button>`}${items.map(([k, l]) => `<button data-t="${k}" class="${navOn(k) ? 'on' : ''}" title="${esc(NAV_LABEL[k] || l)}">${NAV_ICON[k] || ''}<span>${NAV_LABEL[k] || l}</span></button>`).join('')}</div>` : ''; }).join('')}</nav>
    <div class="body">${(() => { const g = SUBNAV.find((x) => x.includes(S.tab)), mine = g ? g.filter((k) => tabs.some((t) => t[0] === k)) : []; return mine.length > 1 ? `<div class="subnav">${mine.map((k) => `<button data-sub="${k}" class="${S.tab === k ? 'on' : ''}">${esc(NAV_LABEL[k] || (tabs.find((t) => t[0] === k) || [])[1] || k)}</button>`).join('')}</div>` : ''; })()}<div id="pane"></div></div></div></div>`, true);
  $$('[data-sub]').forEach((b) => (b.onclick = () => { S.tab = b.dataset.sub; viewAdmin(); window.scrollTo({ top: 0 }); }));
  // laptop: the side menu can shrink to icons only for a wider page (remembered on this device)
  const mini = () => { try { return localStorage.getItem('egs_navmini') === '1'; } catch (e) { return false; } };
  document.body.classList.toggle('navmini', mini());
  if ($('#navtog')) $('#navtog').onclick = () => { const on = !document.body.classList.contains('navmini'); document.body.classList.toggle('navmini', on); try { localStorage.setItem('egs_navmini', on ? '1' : '0'); } catch (e) { /* */ } };
  bindOut();
  if ($('#vaback')) $('#vaback').onclick = endViewAs;
  const side = $('.side');
  if (innerWidth < 600) { const h = $('.top h1'); if (h) h.textContent = NAV_LABEL[S.tab] || h.textContent; }
  document.documentElement.style.setProperty('--tabsh', (innerWidth < 900 ? side.offsetHeight : 0) + 'px');
  if (innerWidth < 900) { const on = $('.side button.on'); if (on) side.scrollLeft = on.offsetLeft - 16; }
  $$('.side button[data-t]').forEach((b) => (b.onclick = () => { S.tab = b.dataset.t; viewAdmin(); window.scrollTo({ top: 0 }); }));
  $$('.side .sgh').forEach((h) => (h.onclick = () => { const g = h.closest('.sg'), shut = g.classList.toggle('shut'); h.setAttribute('aria-expanded', String(!shut)); const list = navShut().filter((x) => x !== h.dataset.g); if (shut) list.push(h.dataset.g); try { localStorage.setItem('egs_navshut', JSON.stringify(list)); } catch (e) { /* ignore */ } }));
  ({ appr: paneApprovals, reports: paneReports, viewas: paneViewAs, conc: paneConcessions, paper: panePaperForms, qp: paneQPapers, rec: paneRecruit, recr: paneRecRounds, pay: panePayments, fees: paneFees, dash: paneDashboard, leads: paneLeads, enq: paneEnquiries, slots: paneSlots, rounds: paneRounds, home: paneHome, students: paneStudents, help: paneHelp, cont: paneContinue, classes: paneClasses, tt: paneTimetable, leave: paneLeave, add: paneAddFamily, old: paneOldStudent, staff: () => { S.tab = 'leave'; S.lvTab = 'logins'; viewAdmin(); }, settings: paneSettings })[S.tab]();
}

const navShut = () => { try { return JSON.parse(localStorage.getItem('egs_navshut') || '[]'); } catch (e) { return []; } };
const STATUS_GROUPS = [['', 'All'], ['current', 'Confirmed (studying now + new for 2027–28)'], ['progress', 'Admission in progress'], ['enquiry', 'Enquiry only'], ['closed', 'Not admitted / withdrawn']];
function statusGroup(st) {
  st = st || 'Enquiry';
  if (st === 'Enrolment Confirmed') return 'current';
  if (st === 'Enquiry') return 'enquiry';
  if (['Admission could not be offered', 'Withdrawn'].includes(st)) return 'closed';
  return 'progress';
}
async function loadStudents() {
  const c = myCampus();
  const q = c === 'BOTH' ? query(collection(db, 'students'), limit(5000)) : query(collection(db, 'students'), where('campus', '==', c), limit(5000));
  // the demo family (for showing the parent app to Management) never appears in staff lists, counts or reports
  return cachedList('students-' + c, async () => (await getDocs(q)).docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => !x.demo));
}
function downloadCsv(name, rows) {
  const csv = rows.map((r) => r.map((v) => { v = String(v ?? ''); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
}
async function paneStudents() {
  const pane = $('#pane');
  const camps = myCampus() === 'BOTH' ? Object.entries(CAMPUSES) : [[myCampus(), CAMPUSES[myCampus()]]];
  pane.innerHTML = `<div class="card filters"><div class="row"><input id="q" class="grow" style="min-width:260px" placeholder="Search name, mobile or number">
    <select id="fc" style="width:auto">${camps.length > 1 ? '<option value="">Both campuses</option>' : ''}${camps.map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
    <select id="fg" style="width:auto"><option value="">All classes</option>${GRADES.map((g) => `<option>${g}</option>`).join('')}</select>
    <select id="fs" style="width:auto"><option value="">All sections</option><option value="-">No section yet</option>${['A', 'B', 'C', 'D'].map((x) => `<option>${x}</option>`).join('')}</select>
    <select id="fsort" style="width:auto">${[['class', 'Class & section'], ['name', 'Name A–Z'], ['new', 'Newest first'], ['old', 'Oldest first'], ['adm', 'Admission No.']].map(([k, l]) => `<option value="${k}">Sort: ${l}</option>`).join('')}</select>
    <select id="ft" style="width:auto">${STATUS_GROUPS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
    <div class="row pagerrow" style="margin-top:10px;align-items:center">${pagerHtml('sp')}<button class="btn ghost small" id="dl">Download (Excel / CSV)</button></div><div id="cnt" class="small muted" style="margin-top:8px"></div></div>
    <div class="card"><div class="scroll freeze"><table class="stu" id="list"><tr><td class="muted">Loading…</td></tr></table></div></div>`;
  freezeBar(pane);
  let all = [];
  try { all = await loadStudents(); } catch (e) { $('#list').innerHTML = `<tr><td class="err">${esc(niceError(e))}</td></tr>`; return; }
  all.sort((a, b) => (a.campus || '').localeCompare(b.campus || '') || GRADES.indexOf(a.grade) - GRADES.indexOf(b.grade) || (a.section || 'Z').localeCompare(b.section || 'Z') || (a.name || '').localeCompare(b.name || ''));
  let rows = [];
  const pg = pager('sp', () => drawPage());
  const draw = () => { pg.reset(); drawPage(); };
  const drawPage = () => {
    const q = $('#q').value.trim().toLowerCase(), c = $('#fc').value, g = $('#fg').value, sc = $('#fs').value, t = $('#ft').value;
    rows = all.filter((s) => (!c || s.campus === c) && (!g || s.grade === g) && (!sc || (sc === '-' ? !s.section : s.section === sc)) && (!t || statusGroup(s.status) === t)
      && (!q || [s.name, s.parentMobile, s.admissionNo, s.parentName, s.appSlNo].join(' ').toLowerCase().includes(q)));
    const cr = (x) => x.created?.seconds || Date.parse(x.created || 0) || 0;
    const SS = { class: (a, b) => (a.campus || '').localeCompare(b.campus || '') || GRADES.indexOf(a.grade) - GRADES.indexOf(b.grade) || (a.section || 'Z').localeCompare(b.section || 'Z') || (a.name || '').localeCompare(b.name || ''),
      name: (a, b) => (a.name || '').localeCompare(b.name || ''), new: (a, b) => cr(b) - cr(a), old: (a, b) => cr(a) - cr(b), adm: (a, b) => (a.admissionNo || 'zz').localeCompare(b.admissionNo || 'zz') };
    rows.sort(SS[$('#fsort').value] || SS.class);
    const by = {}; rows.forEach((s) => { const k = statusGroup(s.status); by[k] = (by[k] || 0) + 1; });
    $('#cnt').innerHTML = `<b>${rows.length}</b> shown · ${STATUS_GROUPS.slice(1).map(([k, l]) => `${l}: <b>${by[k] || 0}</b>`).join(' · ')}`;
    const dupKey = (x) => (x.familyId || '') + '|' + String(x.name || '').toUpperCase().replace(/\b[A-Z]\b\.?/g, '').replace(/[^A-Z]/g, '');
    const dupN = {}; all.forEach((x) => { const k = dupKey(x); dupN[k] = (dupN[k] || 0) + 1; });
    $('#list').innerHTML = rows.length ? `<tr><th>Adm. No.</th><th>Name</th><th>Class</th><th>Campus</th><th>Born</th><th>Parent</th><th>Mobile</th><th>Status</th></tr>` + pg.slice(rows).map((s) => `<tr data-id="${s.id}"><td>${esc(s.admissionNo || s.appSlNo || '–')}</td><td><b>${esc(s.name)}</b>${dupN[dupKey(s)] > 1 ? ' <span class="pill r" title="Same name in the same family – open it and use Merge">Possible duplicate</span>' : ''}</td><td>${esc(s.grade || '')}${s.section ? ' – ' + esc(s.section) : ''}</td><td>${campusName(s.campus)}</td><td>${esc(fmtDob(s.dob))}</td><td>${esc(s.parentName || '')}</td><td>${esc(s.parentMobile || '')}</td><td>${statusPill(s)}</td></tr>`).join('')
      : '<tr><td class="muted">No students match. Change the filters, or use "Add family" / "Add existing student".</td></tr>';
    $$('#list tr[data-id]').forEach((el) => (el.onclick = () => studentDetail(all.find((x) => x.id === el.dataset.id))));
  };
  ['#q', '#fc', '#fg', '#fs', '#ft', '#fsort'].forEach((k) => ($(k).oninput = $(k).onchange = draw));
  $('#dl').onclick = () => downloadCsv(`EGS students ${new Date().toISOString().slice(0, 10)}.csv`, [['Admission No', 'Application SL No', 'Name', 'Class', 'Section', 'Campus', 'Date of birth', 'Gender', 'Parent', 'Mobile', 'Status'],
    ...rows.map((s) => [s.admissionNo, s.appSlNo, s.name, s.grade, s.section, campusName(s.campus), fmtDob(s.dob), s.gender || s.application?.gender, s.parentName, s.parentMobile, s.status || 'Enquiry'])]);
  draw();
}

// ---------- Classes & sections ----------
const clsGroup = (g) => (/Pre-KG|LKG|UKG/.test(g) ? 'Early years' : /Grade [1-5]$/.test(g) ? 'Primary' : /Grade [6-8]$/.test(g) ? 'Middle school' : 'Secondary');
async function paneClasses() {
  const pane = $('#pane'), edit = myRole() === 'admin';
  const cls = { STAR: JSON.parse(JSON.stringify(classList('STAR'))), SMART: JSON.parse(JSON.stringify(classList('SMART'))) };
  pane.innerHTML = '<div class="card muted">Loading…</div>';
  let all = [];
  try { all = await loadStudents(); } catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  const draw = () => {
    pane.innerHTML = ['STAR', 'SMART'].filter(campusOk).map((c) => {
      let tot = 0, totCap = 0, totOff = 0; const gsum = {};
      const rows = cls[c].map((k, ki) => {
        const secs = k.s.map((x) => {
          const n = all.filter((s) => s.campus === c && s.grade === k.g && s.section === x && statusGroup(s.status) === 'current').length;
          tot += n; totCap += Number(k.cap) || 0;
          return `<span class="sec ${n >= k.cap ? 'full' : ''}">${esc(x)} <b>${n}</b>/${esc(k.cap)}${edit && k.s.length > 1 && !n ? ` <a href="#" data-rm="${c}|${ki}|${esc(x)}" title="Remove section">×</a>` : ''}</span>`;
        }).join(' ');
        const noSec = all.filter((s) => s.campus === c && s.grade === k.g && !k.s.includes(s.section) && statusGroup(s.status) === 'current').length;
        const off = all.filter((s) => s.campus === c && s.grade === k.g && ['Admission Offered', 'Parents Meeting done', 'Interaction done'].includes(s.status)).length;
        totOff += off; tot += noSec;
        const seats = k.s.length * (Number(k.cap) || 0);
        const grp = clsGroup(k.g), cur = all.filter((s) => s.campus === c && s.grade === k.g && statusGroup(s.status) === 'current').length;
        gsum[grp] = gsum[grp] || { n: 0, seats: 0, cls: 0 }; gsum[grp].n += cur; gsum[grp].seats += seats; gsum[grp].cls++;
        return `<tr data-g="${c}|${grp}"><td><b>${esc(k.g)}</b></td><td>${secs}${noSec ? ` <span class="sec warn">No section <b>${noSec}</b></span>` : ''}${edit ? ` <a href="#" class="addsec" data-add="${c}|${ki}">+ Section</a>` : ''}</td>
          <td>${edit ? `<input class="capin" data-cap="${c}|${ki}" value="${esc(k.cap)}" inputmode="numeric">` : esc(k.cap)}</td><td>${off || ''}</td><td><b>${Math.max(0, seats - (all.filter((s) => s.campus === c && s.grade === k.g && statusGroup(s.status) === 'current').length) - off)}</b></td>
          ${edit ? `<td><a href="#" data-del="${c}|${ki}" title="Stop this class">Remove</a></td>` : ''}</tr>`;
      });
      // classes in groups (Early years, Primary, Middle, Secondary): tap a group to open or close it
      const ncol = edit ? 6 : 5; let body = '', last = '';
      cls[c].forEach((k, i) => { const g = clsGroup(k.g); if (g !== last) { const x = gsum[g], open = FOLD_MEM.get(`cls-${c}-${g}`) === true; body += `<tr class="cgh${open ? ' on' : ''}" data-cg="${c}|${g}"><td colspan="${ncol}"><span class="cga">${open ? '▾' : '▸'}</span> <b>${g}</b> <span class="small muted">· ${x.cls} class${x.cls > 1 ? 'es' : ''} · ${x.n} studying · ${x.seats} places</span></td></tr>`; last = g; } body += rows[i].replace('<tr data-g=', `<tr${FOLD_MEM.get(`cls-${c}-${g}`) === true ? '' : ' hidden'} data-g=`); });
      const missing = GRADES.filter((g) => !cls[c].some((k) => k.g === g));
      return `<div class="card" data-fold="open" data-key="cls-${c}" data-tbl-own><h2>${esc(CAMPUSES[c])} <span class="fsum" style="display:inline">${tot} studying · ${totOff} in progress · ${totCap} places</span></h2>
        <div class="scroll"><table><tr><th>Class</th><th>Sections (studying / places)</th><th>Places per section</th><th>Offered, not confirmed</th><th>Seats left</th>${edit ? '<th></th>' : ''}</tr>${body}</table></div>
        ${edit && missing.length ? `<div class="row" style="margin-top:10px"><select data-newg="${c}" style="width:auto">${missing.map((g) => `<option>${g}</option>`).join('')}</select><button class="btn ghost small" data-addg="${c}">+ Add class</button></div>` : ''}</div>`;
    }).join('') + (edit ? `<div class="card"><button class="btn" id="savecl">Save classes & sections</button> <span class="small muted">Sections and places are used for admissions, class lists and seats left. Students already studying are counted under the class and section saved on their record.</span></div>` : '');
    foldCards(pane);
    $$('[data-cg]', pane).forEach((h) => (h.onclick = () => { const key = 'cls-' + h.dataset.cg.replace('|', '-'), open = !(FOLD_MEM.get(key) === true); FOLD_MEM.set(key, open); h.classList.toggle('on', open); h.querySelector('.cga').textContent = open ? '▾' : '▸'; $$(`tr[data-g="${h.dataset.cg}"]`, pane).forEach((r) => (r.hidden = !open)); }));
    if (!edit) return;
    $$('[data-add]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const [c, i] = a.dataset.add.split('|'); const k = cls[c][i]; k.s.push(String.fromCharCode(65 + k.s.length)); draw(); }));
    $$('[data-rm]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const [c, i, x] = a.dataset.rm.split('|'); cls[c][i].s = cls[c][i].s.filter((y) => y !== x); draw(); }));
    $$('[data-del]').forEach((a) => (a.onclick = async (e) => { e.preventDefault(); const [c, i] = a.dataset.del.split('|'); if (await askConfirm(`Stop ${cls[c][i].g} at ${CAMPUSES[c]}? Parents will no longer be able to apply for it.`)) { cls[c].splice(i, 1); draw(); } }));
    $$('[data-cap]').forEach((inp) => (inp.onchange = () => { const [c, i] = inp.dataset.cap.split('|'); cls[c][i].cap = Number(inp.value.replace(/\D/g, '')) || 0; }));
    $$('[data-addg]').forEach((b) => (b.onclick = () => { const c = b.dataset.addg, g = $(`[data-newg="${c}"]`).value; cls[c].push({ g, s: ['A'], cap: 30 }); cls[c].sort((x, y) => GRADES.indexOf(x.g) - GRADES.indexOf(y.g)); draw(); }));
    $('#savecl').onclick = () => busy($('#savecl'), async () => {
      try { await setDoc(doc(db, 'settings', 'classes'), cls); S.classes = cls; toast('Classes and sections saved.'); draw(); } catch (e) { toast(niceError(e)); }
    });
  };
  draw();
}

const isMoney = () => ['admin', 'office', 'accounts'].includes(S.profile?.role);
// ---------- Admission rounds: Student Interaction · Vice Principal · Principal (Parents Meeting) ----------
// Kept in rounds/{studentId} – never on the student record, so parents can never read it.
// For placement and support only: the Interaction and the Parents Meeting do not decide admission.
const ROUND_STAGES = ['Enquiry', 'Application submitted', 'Slot booked', 'Documents verified', 'Interaction done', 'Parents Meeting done', 'Admission Offered', 'Enrolment Confirmed'];
const READY = ['Settling in well', 'Needs a little time', 'Needs support'];
async function getRounds(sid, fid, sibs = []) {
  let r = {}; try { const d = await getDoc(doc(db, 'rounds', sid)); r = d.exists() ? d.data() : {}; } catch (e) { /* not yet */ }
  if (fid) { try { const f = await getDoc(doc(db, 'famRounds', fid)); if (f.exists()) r.fam = f.data(); } catch (e) { /* not yet */ } }
  if (!r.fam && !(r.vp || {}).famTags) { // not done for this child yet: take it from a brother or sister
    for (const x of sibs) { try { const d = await getDoc(doc(db, 'rounds', x.id)); const v = d.exists() ? (d.data().vp || {}) : {}; if (v.famTags) { r.fam = { tags: v.famTags, by: v.by, at: v.at, from: x.name }; break; } } catch (e) { /* skip */ } }
  }
  return r;
}
const rWho = (x) => (x && x.by ? `${esc(x.by)} · ${esc(fmtDate(x.at))}` : '');
// Vice Principal's round: guided questions. "About the family" is kept once per family (famRounds/{familyId});
// "About this child" is kept per child (rounds/{studentId}.vp). Fees are NOT discussed here – the Admin Manager does that.
const VP_FAM_Q = [
  ['work', 'Work and background', 'What you heard about work, education, native place, languages at home', ['What do both parents do, and where?', 'What did you both study?', 'Which languages do you speak at home?', 'Where is your native place?']],
  ['home', 'Where they live and travel', 'Area, time to the campus, transport', ['Which area do you live in?', 'How long does it take to reach the campus?', 'Will the child need the school bus?']],
  ['moves', 'Family changes and moves', 'Moves, who lives at home, events that affected the child', ['Have you moved city or school in the last few years?', 'Who lives at home with the child (grandparents, others)?', 'Has anything happened recently that affected the child?']],
  ['mind', 'Parents\' mindset and expectations', 'Why Elite, hopes for the child, time spent together, values', ['Why did you choose Elite?', 'What do you hope for your child in the next 5 years?', 'How much time do you spend with the child each day?', 'How do you handle studies at home?', 'What do you expect from the school, and from yourselves?']],
];
const VP_KID_Q = [
  ['school', 'Schooling so far', 'Schools, classes, gaps and why', ['Which schools and classes has the child attended?', 'Any break in schooling, and why?', 'What did the last teachers say about the child?']],
  ['acad', 'Academics', 'Enjoys, finds hard, reading and homework at home', ['Which subjects or activities does the child enjoy?', 'What does the child find hard?', 'Does the child read at home? In which language?', 'Who helps with homework, and when?']],
  ['well', 'Well-being and health', 'Health, sleep, food, feelings, worries', ['Any health condition, allergy or medicine?', 'What time does the child sleep and wake up?', 'How are the eating habits?', 'How did the child handle recent changes?', 'Any fears or worries we should know about?']],
  ['behave', 'Behaviour at home', 'Routine, play, siblings, saying no, small jobs', ['What does a normal day after school look like?', 'How does the child play with siblings and friends?', 'How does the child react when told "no"?', 'Does the child help with small jobs at home?']],
];
const VP_FAM_TAGS = [
  ['Parents\' work', ['Both working', 'Father working', 'Mother working', 'Own business', 'Professional', 'Government job', 'Working abroad']],
  ['Education', ['Both graduates or above', 'One graduate', 'School level']],
  ['Language at home', ['Tamil', 'Urdu', 'Malayalam', 'English', 'Hindi', 'Telugu']],
  ['Travel', ['School bus needed', 'Own transport', 'Walking distance']],
  ['Family', ['Nuclear family', 'Grandparents at home', 'Returning to Chennai', 'Moved recently', 'Recent loss in the family']],
  ['Mindset', ['All-round growth', 'Academics first', 'Values and faith', 'Very involved', 'Busy – limited time', 'Realistic expectations', 'Very high expectations']],
];
const VP_KID_TAGS = [
  ['Schooling', ['First school', 'Continuous schooling', 'Gap in schooling', 'Changed schools often']],
  ['Academics', ['Enjoys reading', 'Good with numbers', 'Creative / drawing', 'Needs reading support', 'Needs writing support', 'Parent helps with homework']],
  ['Well-being', ['Healthy', 'Allergy / health need', 'Sleeps on time', 'Sleeps late', 'Fussy eater', 'Settled after changes', 'Needs comfort / anxious']],
  ['Behaviour at home', ['Calm', 'Very active', 'Shy at first', 'Plays and shares well', 'Upset when told "no"', 'Helps at home']],
];
const INT_TAGS = [
  ['Settling in', ['Settled quickly', 'Shy at first', 'Needed a parent nearby', 'Upset, then settled']],
  ['Talking and language', ['Speaks clearly', 'Speaks in sentences', 'Mostly mother tongue', 'Understands English', 'Speaks English']],
  ['Listening', ['Follows instructions', 'Needs instructions repeated', 'Good attention', 'Easily distracted']],
  ['Reading', ['Knows letters', 'Reads words', 'Reads sentences', 'Not yet reading']],
  ['Written activity', ['Neat and complete', 'Completed with help', 'Partly done', 'Pencil grip needs work', 'Writes own name']],
  ['Numbers', ['Counts objects', 'Knows numbers', 'Simple adding', 'Needs support']],
  ['With others', ['Joined in happily', 'Shared and took turns', 'Preferred to be alone', 'Very active']],
];
const PRIN_TAGS = [
  ['Who attended', ['Both parents', 'Father', 'Mother', 'Guardian', 'Child joined too']],
  ['Agreed with parents', ['School values and routines', 'Home reading every day', 'Screen time limits', 'Regular attendance', 'Parent–teacher meetings']],
  ['Support for the child', ['None needed', 'Settling-in support', 'Remedial support in Term 1', 'English language support', 'Speech / counselling check', 'Health care plan']],
  ['Principal\'s view of the child', ['Confident', 'Curious', 'Quiet', 'Needs encouragement', 'Ready for the class']],
];
const RPTS = { inter: ['written'], vp: ['parent', 'engage', 'well', 'distance'], prin: ['child'], office: ['income'] };
const roundPts = (s, k) => { const m = scM(s); return `<span class="rpts" data-rp="${k}">${RPTS[k].reduce((a, x) => a + (Number(m[x]) || 0), 0)} / ${RPTS[k].length * 5}</span>`; };
const tagRow = (attr, label, opts, sel, dis) => {
  const pre = label + ': ', oth = (sel.find((x) => x.startsWith(pre)) || '').slice(pre.length);
  return `<div class="vtr"><div class="vtl">${esc(label)}</div><div><div class="rchips">${opts.map((x) => `<label class="rchip ${sel.includes(x) ? 'on' : ''}"><input type="checkbox" ${attr} value="${esc(x)}" ${sel.includes(x) ? 'checked' : ''} ${dis ? 'disabled' : ''}> ${esc(x)}</label>`).join('')}
    <label class="rchip ${oth ? 'on' : ''}"><input type="checkbox" data-othk ${oth ? 'checked' : ''} ${dis ? 'disabled' : ''}> Other</label></div>
    <input class="othin" ${attr}-other data-pre="${esc(pre)}" value="${esc(oth)}" placeholder="Type a few words" style="${oth ? '' : 'display:none'}" ${dis ? 'disabled' : ''}></div></div>`;
};
const tagPick = (attr) => [...$$('#rcard [' + attr + ']').filter((x) => x.checked).map((x) => x.value), ...$$('#rcard [' + attr + '-other]').filter((x) => x.style.display !== 'none' && x.value.trim()).map((x) => x.dataset.pre + x.value.trim())];
const VP_CHECK = ['Welcomed the parents and the child', 'Read the application details above', 'Read the Student Interaction notes', 'Explained that fees are with the Admin Manager'];
const SCR_HRS = ['Less than 1 hour a day', '1–2 hours a day', '2–3 hours a day', 'More than 3 hours a day'], SCR_DEV = ['TV', 'Mobile phone', 'Tablet', 'Laptop / computer'], SCR_WHAT = ['Cartoons', 'YouTube videos', 'Games', 'Learning apps', 'Video calls with family'];
const askList = (ask) => `<ul class="vpask">${ask.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
const OFFICE_FEE_CHECKS = ['Fee for the class explained (Term 1, Term 2, full year)', 'Payment plan agreed', 'Transport fee explained (if needed)', 'Concession questions handled by the office', 'Payments & receipts in the app shown'];
function appFacts(s) {
  const a = s.application || {}, f = a.father || {}, m = a.mother || {}, j = (x) => x.filter(Boolean).join(', ');
  const rows = [['Father', j([f.name, f.occupation, f.office, f.qualification])], ['Mother', j([m.name, m.occupation, m.office, m.qualification])],
    ['Home', a.address], ['Previous school', a.prevAttending === 'Yes' || a.prevSchool ? j([a.prevSchool, a.prevClass, a.prevBoard, a.prevLeft && 'left ' + a.prevLeft]) : 'Not attending a school'],
    ['Health', a.healthIssue === 'Yes' ? j([a.disability !== 'None' && a.disability, a.illness !== 'None' && a.illness]) : a.healthIssue ? 'None declared' : ''],
    ['Brothers / sisters', a.onlyChild === 'Yes' ? 'Only child' : a.siblings], ['Reason for choosing Elite', a.reason]].filter((r) => r[1]);
  return rows.length ? `<details class="rnd" style="background:#F9FAFD"><summary><b>From the application form</b> <span class="small muted">– already given by the parent, no need to ask again</span></summary>
    <table class="small" style="margin-top:6px">${rows.map(([k, v]) => `<tr><td class="muted" style="padding:3px 12px 3px 0;white-space:nowrap">${k}</td><td>${esc(v)}</td></tr>`).join('')}</table></details>` : '';
}
const RN_PHRASES = {
  ri_notes: ['Settled in quickly and joined the activities', 'Shy at first, warmed up with a little support', 'Follows simple instructions', 'Recognises letters and numbers', 'Good attention for the age', 'Needs help to stay focused', 'Needs support with writing / pencil grip', 'Speaks mainly the mother tongue – English support suggested', 'Enjoys drawing / stories / music'],
  rv_notes: ['Both parents attended', 'Parents are educated and articulate', "Parents' expectations discussed and aligned", 'Family returning to Chennai after a break', 'Child may need settling-in support after the move', 'Transport needed – route noted', 'Interested in Smart Campus', 'Follow-up call needed'],
  ro_notes: ['Fee for the class explained', 'Parents chose Term 1 + Term 2', 'Parents chose the full-year payment', 'Transport fee explained', 'Parents asked about a concession – office to follow up', 'Will pay Term 1 at the office'],
  rp_notes: ['Parents Meeting held – both parents present', 'Placement in the class applied for', 'Remedial support suggested in Term 1', 'English language support suggested', 'Parents agreed to support learning at home', 'Age request letter signed by the parent', 'Parents briefed on school values and routines'],
};
const phraseChips = (id) => `<div class="rchips">${(RN_PHRASES[id] || []).map((x) => `<button type="button" class="rchip" data-ph="${id}">${esc(x)}</button>`).join('')}</div>`;
const scM = (s) => ({ ...scAuto(s), ...((s.scorecard || {}).m || {}) });
function scSel(s, k) {
  const it = SC_ITEMS.find((x) => x.k === k), m = scM(s);
  return `<div><label>${esc(it.l.replace(/ \((Vice Principal|Principal)\)/, ''))} <span class="small muted">· points</span></label><select data-sc="${k}"><option value="">–</option>${it.opts.map((o, i) => `<option value="${i + 1}" ${Number(m[k]) === i + 1 ? 'selected' : ''}>${i + 1} · ${esc(o)}</option>`).join('')}</select></div>`;
}
function scLine(s) {
  const m = scM(s), n = SC_ITEMS.filter((it) => Number(m[it.k])).length, t = scTotal(m);
  return `Family profile: <b>${t} / 40</b> · ${scBand(t, n)} <span class="muted">(age ${m.age || '–'} is filled by the app; the rest in each round – 8 items × 5 points)</span>`;
}
async function saveScores(s) {
  if (S.profile.role !== 'admin' || !$('#rcard [data-sc]')) return;
  const m = { ...((s.scorecard || {}).m || {}) }; $$('#rcard [data-sc]').forEach((x) => { if (x.value) m[x.dataset.sc] = Number(x.value); else delete m[x.dataset.sc]; });
  const full = { ...scAuto(s), ...m }, n = SC_ITEMS.filter((it) => Number(full[it.k])).length, t = scTotal(full);
  const sc = { m, total: t, filled: n, band: scBand(t, n), note: (s.scorecard || {}).note || '', at: new Date().toISOString(), by: S.profile.name || S.profile.mobile };
  await setDoc(doc(db, 'profiles', s.id), { ...sc, studentId: s.id, name: s.name || '', grade: s.grade || '', campus: s.campus || '' }); s.scorecard = sc;
}
// Frozen strip on a child's page: name, class, status, and where the child stands (horizontal)
function stuStrip(s, R) {
  const st = s.status || 'Enquiry', i = STATUS.indexOf(st), f = (() => { try { return feeInfo(s); } catch (e) { return {}; } })();
  const steps = s.existing ? [] : [
    ['Application', !!(s.appSubmitted && s.appFee), 'st1'], ['Slot', !!s.slot, 'st2'], ['Documents', i >= 3, 'st3'],
    ['Interaction', !!((R.inter || {}).at) || i >= 4, 'rcard'], ['Vice Principal', !!((R.vp || {}).at), 'rcard'], ['Principal', !!s.prinSigned, 'rcard'],
    ['Fees & referral', !!((R.office || {}).at), 'rcard'], ['Offered', i >= 6, 'rcard'], ['Fees paid', i >= 6 && !f.balance, 'st9'], ['Confirmed', st === 'Enrolment Confirmed', 'st10']];
  const cur = steps.findIndex((x) => !x[1]);
  return `<div class="stustrip"><div class="row" style="align-items:center;gap:10px"><div class="grow"><b>${esc(s.name)}</b> <span class="small muted">· ${esc((s.application || {}).grade || s.grade)} · ${campShort(s.campus)}${s.admissionNo ? ' · ' + esc(s.admissionNo) : ''}</span></div>${statusPill(s)}</div>
    ${steps.length ? `<div class="hsteps">${steps.map(([l, done, go], k) => `<button class="hs ${done ? 'done' : ''} ${k === cur ? 'cur' : ''}" data-go="${go}"><i>${done ? '✓' : k + 1}</i><span>${esc(l)}</span></button>`).join('')}</div>` : ''}</div>`;
}
function roundsCard(s, R) {
  if (s.existing || !ROUND_STAGES.includes(s.status || 'Enquiry') || !['admin', 'office'].includes(S.profile.role)) return '';
  const I = R.inter || {}, V = R.vp || {}, P = R.prin || {}, O = R.office || {}, FR = R.fam || (V.famTags ? { tags: V.famTags, by: V.by, at: V.at } : {}), isMgmt = S.profile.role === 'admin', canI = isMgmt || S.profile.role === 'office';
  const gradeOpts = (v) => `<option value="">Same as applied (${esc((s.application || {}).grade || s.grade)})</option>` + GRADES.filter((g) => gradesFor(s.campus).includes(g)).map((g) => `<option ${v === g ? 'selected' : ''}>${esc(g)}</option>`).join('');
  const tick = (x) => (x && x.at ? '✓' : '–');
  const ta = (id, v, ph, dis) => `<textarea id="${id}" rows="3" placeholder="${esc(ph)}" ${dis ? 'disabled' : ''}>${esc(v || '')}</textarea>`;
  return `<div class="card" id="rcard" data-fold="open"><h2 style="margin:0 0 2px"><span class="stn">4–8</span>Admission rounds</h2>
    <p class="small muted" style="margin:0 0 10px">For placement and support only – the Interaction and the Parents Meeting do not decide admission. Visible only to Management and the admin office, never to parents.</p>
    ${isMgmt ? `<p class="small" style="margin:0 0 8px">${scLine(s)}</p>` : ''}
    
    ${appFacts(s)}
    <details class="rnd" ${I.at ? 'data-done="1"' : 'open'}><summary><b>4 · Student Interaction</b> ${isMgmt ? roundPts(s, 'inter') : ''} <span class="small muted">${rWho(I)}</span></summary>
      <div class="grid2"><div><label for="ri_by">Conducted by</label><input id="ri_by" list="ri_staff" autocomplete="off" value="${esc(I.conductedBy || '')}" placeholder="Start typing – from the Employee Master" ${canI ? '' : 'disabled'}><datalist id="ri_staff"></datalist></div>
      <div><label for="ri_place">Class placement suggestion</label><select id="ri_place" ${canI ? '' : 'disabled'}>${gradeOpts(I.place)}</select></div></div>
      ${INT_TAGS.map(([l, o]) => tagRow('data-itg', l, o, I.tags || [], !canI)).join('')}
      ${isMgmt ? `<div class="vpts" style="grid-template-columns:repeat(2,1fr)">${scSel(s, 'written')}</div>` : ''}
      <label for="ri_notes" style="margin-top:6px">One line, if needed</label><input id="ri_notes" value="${esc(I.notes || '')}" placeholder="e.g. Loves drawing; needs help holding the pencil" ${canI ? '' : 'disabled'}>
      ${canI ? '<button class="btn small" id="ri_save" style="margin-top:8px">Save Interaction notes</button>' : ''}</details>
    <details class="rnd" ${V.at ? 'data-done="1"' : ''} ${I.at && !V.at ? 'open' : ''}><summary><b>5 · Vice Principal's round</b> ${isMgmt ? roundPts(s, 'vp') : ''} <span class="small muted">${rWho(V)}</span></summary>
      <p class="small muted" style="margin:4px 0 6px">Tap what applies – no typing needed. Fees are explained by the Admin Manager in step 7.</p>
      <details class="vguide"><summary class="small"><b>Questions to ask (guide)</b></summary>${askList([...VP_FAM_Q, ...VP_KID_Q].flatMap((q) => q[3].slice(0, 2)).concat(['How long does the child use a screen each day, and on what?']))}</details>
      <h4 style="margin:8px 0 2px">The family <span class="small muted" style="font-weight:400">${FR.from ? `· copied from ${esc(FR.from)}'s round – change only what is different` : FR.at ? '· ' + rWho(FR) + ' · shared with brothers and sisters' : '· once for brothers and sisters'}</span></h4>
      ${VP_FAM_TAGS.map(([l, o]) => tagRow('data-vft', l, o, (FR.tags || []), !isMgmt)).join('')}
      <h4 style="margin:10px 0 2px">${esc(s.name)}</h4>
      ${VP_KID_TAGS.map(([l, o]) => tagRow('data-vkt', l, o, (V.tags || []), !isMgmt)).join('')}
      <div class="vtr"><div class="vtl">Screen time</div><div class="rchips">${SCR_HRS.map((x) => `<label class="rchip ${(V.screen || {}).hrs === x ? 'on' : ''}"><input type="radio" name="vs_hrs" value="${x}" ${(V.screen || {}).hrs === x ? 'checked' : ''} ${isMgmt ? '' : 'disabled'}> ${x.replace(' a day', '')}</label>`).join('')}</div></div>
      <div class="vtr"><div class="vtl">Screens</div><div class="rchips">${[...SCR_DEV, ...SCR_WHAT, 'Rules at home', 'Screen before bed'].map((x) => `<label class="rchip ${((V.screen || {}).tags || []).includes(x) ? 'on' : ''}"><input type="checkbox" data-scr value="${x}" ${((V.screen || {}).tags || []).includes(x) ? 'checked' : ''} ${isMgmt ? '' : 'disabled'}> ${x}</label>`).join('')}</div></div>
      ${isMgmt ? `<div class="vpts">${scSel(s, 'parent')}${scSel(s, 'engage')}${scSel(s, 'well')}${scSel(s, 'distance')}</div>` : ''}
      <label for="rv_notes" style="margin-top:6px">One line, if needed</label><input id="rv_notes" value="${esc(V.notes || '')}" placeholder="e.g. Grandmother passed away last year – settling-in support" ${isMgmt ? '' : 'disabled'}>
      ${isMgmt ? '<button class="btn small" id="rv_save" style="margin-top:8px">Save Vice Principal\'s round</button>' : ''}</details>
    <details class="rnd" ${P.signed ? 'data-done="1"' : ''} ${V.at && !P.signed ? 'open' : ''}><summary><b>6 · Principal's round (Parents Meeting)</b> ${isMgmt ? roundPts(s, 'prin') : ''} <span class="small muted">${P.signed ? '✓ signed off · ' : ''}${rWho(P)}</span></summary>
      <div class="grid2"><div><label for="rp_place">Class placement</label><select id="rp_place" ${isMgmt ? '' : 'disabled'}>${gradeOpts(P.place)}</select></div>
      <div><label for="rp_sec">Section (if decided)</label><input id="rp_sec" value="${esc(P.section || '')}" placeholder="e.g. A" ${isMgmt ? '' : 'disabled'}></div></div>
      ${PRIN_TAGS.map(([l, o]) => tagRow('data-ptg', l, o, P.tags || [], !isMgmt)).join('')}
      ${isMgmt ? `<div class="vpts" style="grid-template-columns:repeat(2,1fr)">${scSel(s, 'child')}</div>` : ''}
      <label for="rp_notes" style="margin-top:6px">One line, if needed</label><input id="rp_notes" value="${esc(P.notes || '')}" placeholder="e.g. Review progress after the first month" ${isMgmt ? '' : 'disabled'}>
      ${isMgmt ? `<label style="display:flex;gap:8px;align-items:center;font-weight:600;margin-top:8px"><input id="rp_sign" type="checkbox" ${P.signed ? 'checked' : ''} style="width:18px;min-height:18px"> Parents Meeting held – signed off by the Principal</label>
      <button class="btn small" id="rp_save" style="margin-top:8px">Save Principal's round</button>` : (P.signed ? '' : '<p class="small muted">Waiting for the Principal.</p>')}</details>
    <details class="rnd" ${O.at ? 'data-done="1"' : ''} ${P.signed && !O.at ? 'open' : ''}><summary><b>7–8 · Admission office – fees, referral and the offer</b> ${isMgmt ? roundPts(s, 'office') : ''} <span class="small muted">${rWho(O)}</span></summary>
      <div class="checks" style="margin-top:6px">${OFFICE_FEE_CHECKS.map((c, i) => `<label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" data-ofc="${i}" ${(O.checks || []).includes(i) ? 'checked' : ''} ${canI ? '' : 'disabled'} style="width:18px;min-height:18px"> ${esc(c)}</label>`).join('')}</div>
      ${isMgmt ? `<div class="grid2" style="margin-top:6px">${scSel(s, 'income')}</div>` : ''}
      <label for="ro_notes">Admin Manager's notes <span class="small muted">· tap a phrase to add it</span></label>${canI ? phraseChips('ro_notes') : ''}${ta('ro_notes', O.notes, 'Plan chosen, questions asked, follow-ups…', !canI)}
      ${canI ? '<button class="btn small" id="ro_save" style="margin-top:8px">Save fee explanation</button>' : ''}
      <div class="r4sub">${refStaffCard(s).replace('data-fold ', 'data-fold="open" ')}</div>
      <div class="r4sub"><h4 style="margin:0 0 4px">8 · Offer admission</h4>${(() => { const ar = ageCheck(s.dob || (s.application || {}).dob, (s.application || {}).grade || s.grade, s.ageOk); return ar && (ar.warn || (ar.relaxed && ar.age < ar.need)) && !s.undertakingSigned ? '<div class="note adv" style="margin:0 0 8px">⚠️ Below the required age: collect the <b>signed undertaking letter</b> first (Print it from the Age box at the top, then tick “Signed letter received”).</div>' : ''; })()}${s.admissionNo ? `<div class="note agegood">✓ ${esc(N('offered'))} · Admission No. <b>${esc(s.admissionNo)}</b></div>`
        : (s.status || '') === 'Parents Meeting done' ? (s.prinSigned ? `${canI ? `<div class="row"><button class="btn gold small" data-a="offer">Admission Offered + give the admission number</button><button class="btn ghost small" data-a="notoffered">${esc(N('notOffered'))}</button></div><p class="small muted" style="margin:6px 0 0">Admission is decided only on age, documents and seat availability.</p>` : ''}` : '<p class="small muted" style="margin:0">Opens once the Principal signs off the Parents Meeting (step 3).</p>')
        : `<p class="small muted" style="margin:0">Opens after Documents, Interaction and the Parents Meeting (now: ${esc(s.status || 'Enquiry')}).</p>`}</div></details>
    </div>`;
}
function bindRounds(s, R, reload) {
  if (!$('#rcard')) return;
  // a round already saved is shown locked; "Change" opens it again (the referral and the offer inside step 7–8 are not locked here)
  $$('#rcard details.rnd[data-done]').forEach((d) => {
    const own = (el) => !el.closest('.r4sub');
    const ctl = [...d.querySelectorAll('input,select,textarea')].filter(own), btn = [...d.querySelectorAll('button[id$="_save"]')].filter(own)[0], chips = [...d.querySelectorAll('[data-ph]')].filter(own);
    if (!btn) return;
    ctl.forEach((x) => { x.dataset.wasDis = x.disabled ? '1' : ''; x.disabled = true; }); chips.forEach((x) => (x.style.display = 'none'));
    btn.style.display = 'none';
    const ch = document.createElement('div'); ch.className = 'rlock'; ch.innerHTML = '<span>✓ Saved – locked</span><button class="btn ghost small" type="button">Change</button>';
    btn.after(ch);
    ch.querySelector('button').onclick = () => { ctl.forEach((x) => { if (!x.dataset.wasDis) x.disabled = false; }); chips.forEach((x) => (x.style.display = '')); btn.style.display = ''; ch.remove(); };
  });
  // the status follows the rounds already saved (e.g. the Interaction was saved before the documents were verified)
  (async () => {
    const st = s.status || 'Enquiry', rk = STATUS.indexOf(st), I = R.inter || {}, P = R.prin || {};
    if (rk < STATUS.indexOf('Documents verified') || rk >= STATUS.indexOf('Parents Meeting done')) return;
    let to = '';
    if (I.at && rk < STATUS.indexOf('Interaction done')) to = 'Interaction done';
    if (I.at && P.signed) to = 'Parents Meeting done';
    if (!to) return;
    try { if (P.signed && !s.prinSigned) await updateDoc(doc(db, 'students', s.id), { prinSigned: true }); await setStatus(s, to); toast(`Status brought up to date: ${to}.`); reload(); } catch (e) { /* not allowed for this login */ }
  })();
  // "Conducted by": staff of this campus from the Employee Master (teachers and coordinators first)
  if ($('#ri_staff')) (async () => {
    try {
      const st = (await getDocs(collection(db, 'staff'))).docs.map((d) => d.data()).filter((x) => x.name && x.active !== false && (!x.campus || x.campus === s.campus || x.campus === 'BOTH'));
      const rank = (x) => (/teach|coordinat|hod|head|ustad|mentor|principal/i.test(x.designation || '') ? 0 : 1);
      st.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
      $('#ri_staff').innerHTML = st.map((x) => `<option value="${esc(x.name)}">${esc(x.designation || '')}</option>`).join('');
    } catch (e) { /* staff list not visible to this login */ }
  })();
  $$('#rcard [data-ph]').forEach((b) => (b.onclick = () => { const t = $('#' + b.dataset.ph); if (!t) return; const v = t.value.trim(); if (v.includes(b.textContent)) return; t.value = (v ? v + '\n' : '') + '• ' + b.textContent; b.classList.add('on'); }));
  const me = S.profile.name || S.profile.mobile, now = () => new Date().toISOString();
  const save = (btn, key, val, extra) => busy(btn, async () => {
    try {
      await saveScores(s);
      await setDoc(doc(db, 'rounds', s.id), { [key]: { ...val, by: me, at: now() }, studentId: s.id, campus: s.campus, updated: serverTimestamp() }, { merge: true });
      if (extra) await updateDoc(doc(db, 'students', s.id), extra);
      const st = s.status || 'Enquiry';
      if (key === 'inter' && st === 'Documents verified') { await setStatus(s, R.prin && R.prin.signed ? 'Parents Meeting done' : 'Interaction done'); }
      if (key === 'prin' && val.signed && st === 'Interaction done') await setStatus(s, 'Parents Meeting done');
      toast('Saved.'); reload();
    } catch (e) { toast(niceError(e)); }
  });
  if ($('#ri_save')) $('#ri_save').onclick = () => save($('#ri_save'), 'inter', { conductedBy: $('#ri_by').value.trim(), tags: tagPick('data-itg'), place: $('#ri_place').value, notes: $('#ri_notes').value.trim() },
    { history: arrayUnion(historyEntry('Admission rounds: Student Interaction notes saved')) });
  $$('#rcard [data-sc]').forEach((x) => x.addEventListener('change', () => {
    const m = { ...scM(s) }; $$('#rcard [data-sc]').forEach((y) => { if (y.value) m[y.dataset.sc] = Number(y.value); else delete m[y.dataset.sc]; });
    $$('#rcard [data-rp]').forEach((e) => { const k = e.dataset.rp; e.textContent = `${RPTS[k].reduce((a, z) => a + (Number(m[z]) || 0), 0)} / ${RPTS[k].length * 5}`; });
  }));
  $$('#rcard [data-othk]').forEach((x) => x.addEventListener('change', () => { const inp = x.closest('.vtr').querySelector('.othin'); inp.style.display = x.checked ? '' : 'none'; if (x.checked) inp.focus(); }));
  $$('#rcard .rchip input').forEach((x) => (x.onchange = () => { if (x.type === 'radio') $$(`#rcard input[name="${x.name}"]`).forEach((y) => y.parentElement.classList.toggle('on', y.checked)); else x.parentElement.classList.toggle('on', x.checked); }));
  if ($('#rv_save')) $('#rv_save').onclick = () => busy($('#rv_save'), async () => {
    const pick = tagPick;
    try {
      await saveScores(s);
      let famOk = true;
      if (s.familyId) { try { await setDoc(doc(db, 'famRounds', s.familyId), { tags: pick('data-vft'), by: me, at: now(), updated: serverTimestamp() }, { merge: true }); } catch (e) { famOk = false; } }
      const hrs = ($('#rcard input[name="vs_hrs"]:checked') || {}).value || '';
      // until the newest rules are published, the family taps are kept with the child (and moved to the family later)
      await setDoc(doc(db, 'rounds', s.id), { vp: { tags: pick('data-vkt'), screen: { hrs, tags: pick('data-scr') }, notes: $('#rv_notes').value.trim(), by: me, at: now(), ...(famOk ? {} : { famTags: pick('data-vft') }) }, studentId: s.id, campus: s.campus, updated: serverTimestamp() }, { merge: true });
      await updateDoc(doc(db, 'students', s.id), { history: arrayUnion(historyEntry("Admission rounds: Vice Principal's round saved")) });
      toast('Saved.'); reload();
    } catch (e) { toast(niceError(e)); }
  });
  if ($('#ro_save')) $('#ro_save').onclick = () => save($('#ro_save'), 'office', { checks: $$('#rcard [data-ofc]').filter((x) => x.checked).map((x) => Number(x.dataset.ofc)), notes: $('#ro_notes').value.trim() },
    { history: arrayUnion(historyEntry('Admission rounds: fees explained by the Admin Manager')) });
  if ($('#rp_save')) $('#rp_save').onclick = () => {
    const signed = $('#rp_sign').checked;
    save($('#rp_save'), 'prin', { place: $('#rp_place').value, section: $('#rp_sec').value.trim(), tags: tagPick('data-ptg'), notes: $('#rp_notes').value.trim(), signed },
      { prinSigned: signed, history: arrayUnion(historyEntry(signed ? "Admission rounds: Principal signed off the Parents Meeting" : "Admission rounds: Principal's notes saved")) });
  };
}
// Management / office: everyone at the rounds stage, with what is done
async function paneRounds() {
  const pane = $('#pane'); pane.innerHTML = '<div class="card muted">Loading…</div>';
  let studs = [], rounds = {};
  try {
    studs = (await loadStudents()).filter((s) => !s.existing && ['Enquiry', 'Application submitted', 'Slot booked', 'Documents verified', 'Interaction done', 'Parents Meeting done'].includes(s.status || 'Enquiry'));
    try { (await getDocs(collection(db, 'rounds'))).docs.forEach((d) => { rounds[d.id] = d.data(); }); } catch (e) { /* rules not published yet */ }
  } catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  const camp = myCampus(); if (camp !== 'BOTH') studs = studs.filter((s) => s.campus === camp);
  const td = todayIso();
  pane.innerHTML = `<div class="card"><h2 style="margin:0">Admission rounds</h2><p class="small muted" style="margin:2px 0 10px">Children between the Interaction Slot and the offer. Open a child to record the Student Interaction, the Vice Principal's round and the Principal's sign-off.</p>
    <div class="row" style="gap:8px"><select id="rdw" style="width:auto"><option value="today">Today (slot or rounds started today)</option><option value="week">Slots in the next 7 days</option><option value="wait">Waiting for a round</option><option value="noslot">No slot yet (on request)</option><option value="all">All new children</option></select>
    <input id="rdq" class="grow" placeholder="Add any child: search name or mobile" style="min-width:200px"></div>
    <p class="small muted" style="margin:6px 0 0">A child who is not in the list? Type the name – the search covers every new child, with or without a slot.</p><div id="rdl" style="margin-top:10px"></div></div>`;
  const chip = (ok, l) => `<span class="pill" style="${ok ? 'background:#E3F5EA;color:#1f7a4d' : ''}">${ok ? '✓' : '–'} ${l}</span>`;
  const draw = () => {
    const w = $('#rdw').value, q = $('#rdq').value.trim().toLowerCase();
    const l = studs.filter((s) => { const d = (s.slot || {}).date || '', R = rounds[s.id] || {};
      const started = [R.inter, R.vp, R.prin].some((x) => x && String(x.at || '').slice(0, 10) === td);
      if (q) return `${s.name} ${s.parentName || ''} ${s.parentMobile || ''}`.toLowerCase().includes(q);
      return w === 'all' || (w === 'today' && (d === td || started)) || (w === 'week' && d >= td && d <= addDaysIso(td, 7)) || (w === 'wait' && s.slot && !(R.prin || {}).signed) || (w === 'noslot' && !s.slot); })
      .sort((a, b) => String((a.slot || {}).date || '').localeCompare(String((b.slot || {}).date || '')) || String((a.slot || {}).time || '').localeCompare(String((b.slot || {}).time || '')) || String(a.familyId).localeCompare(String(b.familyId)));
    const sibOf = (s) => studs.filter((y) => y.familyId === s.familyId && y.id !== s.id).map((y) => y.name);
    $('#rdl').innerHTML = l.length ? l.map((s) => { const R = rounds[s.id] || {}; return `<div class="item"><div class="grow"><b>${esc(s.name)}</b> <span class="small muted">· ${esc((s.application || {}).grade || s.grade)} · ${campShort(s.campus)} · ${esc(s.status)}</span><br>
      <span class="small">${s.slot ? `${esc(niceDay(s.slot.date))}, ${esc(s.slot.time || '')}` : 'No slot'} · ${esc(s.parentName || '')}${sibOf(s).length ? ` · <b>with ${esc(sibOf(s).join(', '))}</b>` : ''}</span><div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap">${chip((R.inter || {}).at, 'Interaction')}${chip((R.vp || {}).at, 'Vice Principal')}${chip((R.prin || {}).signed, 'Principal')}</div></div>
      <button class="btn small" data-rdo="${esc(s.id)}">Open</button></div>`; }).join('') : '<p class="muted">Nobody here.</p>';
    $$('[data-rdo]').forEach((b) => (b.onclick = () => { const s = studs.find((x) => x.id === b.dataset.rdo); studentDetail(s).then(() => $('#rcard') && $('#rcard').scrollIntoView({ block: 'start' })); }));
  };
  if (S.rdw) $('#rdw').value = S.rdw; if (S.rdq) $('#rdq').value = S.rdq;
  $('#rdw').onchange = () => { S.rdw = $('#rdw').value; draw(); }; $('#rdq').oninput = () => { S.rdq = $('#rdq').value; draw(); }; draw();
}
// Current students: no admission steps – just this year's and next year's fee
function curFeeCard(s) {
  const c = s.cont2728 || {}, d = feeDues(s), p = contPlan(s);
  const ans = c.choice === 'continue' ? `Continuing in 2027–28 (${esc(c.nextClass || (p ? p.next : ''))})` : c.choice === 'discontinue' ? 'Moving on from Elite in 2027–28' : c.choice === 'talk' ? 'Asked us to call before deciding' : '2027–28 plans not shared yet';
  return `<div class="card" data-fold><h2>Fees <span class="fsum">${ans}</span></h2>
    ${d ? `<div class="grid2" style="margin-top:4px"><div><div class="small muted">2027–28 Term 1 due</div><b>${rupees(d.t1)}</b></div><div><div class="small muted">2027–28 Term 2 due</div><b>${rupees(d.t2)}</b></div></div>` : `<p class="small muted" style="margin:0">${c.choice === 'discontinue' ? 'No 2027–28 fee – the parent said the child will not continue.' : 'The 2027–28 fee shows here once the parent confirms.'}</p>`}
    ${s.fees2627 ? `<p class="small" style="margin:8px 0 0">2026–27 pending: <b>${rupees((feeRow(s, '2026–27') || {}).pending || 0)}</b></p>` : ''}
    ${isMoney() && d ? '<button class="btn small" id="cf_go" style="margin-top:10px">Collect fee</button>' : ''}</div>`;
}
async function studentDetail(s) {
  try { s._ref = ((await refCreditsByChild(s.familyId)) || {})[s.id] || 0; } catch (e) { /* no referral credits */ }
  const pane = $('#pane');
  const fam = s.familyId ? (await getDoc(doc(db, 'families', s.familyId))).data() || {} : {};
  let sibs = [];
  try { sibs = (await getDocs(query(collection(db, 'students'), where('familyId', '==', s.familyId)))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.id !== s.id); } catch (e) { /* ignore */ }
  if (S.profile.role === 'admin') { try { const pr = await getDoc(doc(db, 'profiles', s.id)); s.scorecard = pr.exists() ? pr.data() : null; } catch (e) { s.scorecard = null; } }
  const R = !s.existing && ROUND_STAGES.includes(s.status || 'Enquiry') && ['admin', 'office'].includes(S.profile.role) ? await getRounds(s.id, s.familyId, sibs.filter((x) => !x.existing)) : {};
  const hist = (s.history || []).slice().reverse().map((h) => `<tr><td>${esc(fmtDate(h.at))}</td><td>${esc(h.what)}</td><td class="muted">${esc(h.by || '')}</td></tr>`).join('');
  const st = s.status || 'Enquiry';
  R.__strip = !!roundsCard(s, R);
  pane.innerHTML = `<div><button class="btn ghost small" id="back">← ${esc(S.tab === 'students' ? 'All students' : NAV_LABEL[S.tab] || 'Back')}</button></div>${stuStrip(s, R)}
  <div class="card">${R.__strip ? '' : `<div class="row"><div class="grow"><h2 style="margin:0">${esc(s.name)}</h2><div class="muted">${esc(s.grade)} · ${esc(CAMPUSES[s.campus])}${s.dob ? ` · Born ${esc(fmtDob(s.dob))}` : ''}</div></div>${statusPill(s)}</div>`}
  ${R.__strip ? '' : `${canAdm(s.campus) ? `<div class="row" style="margin-top:10px;align-items:flex-end"><div><label for="eg">Class</label><select id="eg" style="width:auto">${opt(gradesFor(s.campus).includes(s.grade) ? gradesFor(s.campus) : [s.grade, ...gradesFor(s.campus)], s.grade)}</select></div><div><label for="es">Section</label><select id="es" style="width:auto"><option value="">Not given</option>${opt(sectionsFor(s.campus, s.grade), s.section)}</select></div><button class="btn ghost small" id="savesec">Save class & section</button></div>` : `<p style="margin:10px 0 0">Section: <b>${esc(s.section || 'Not given yet')}</b></p>`}`}
  ${(() => { const dob = s.dob || (s.application || {}).dob, gr = (s.application || {}).grade || s.grade, r = ageCheck(dob, gr, s.ageOk); if (!r || s.existing) return '';
    const dc = (s.application || {}).ageDeclared, tnN = TN_AGE(gr), tnA = monthsOn(dob, '2027-07-31'), tnTxt = tnN === null || tnA === null ? '' : `<div class="small" style="margin-top:6px;color:#7A5B12;background:#FFF8E6;border-radius:8px;padding:4px 8px"><b>Tamil Nadu – for checking only:</b> ${esc(gr)} needs ${ymTxt(tnN)} on 31 Jul 2027; ${esc(s.name)} will be ${ageYMD(dob, '2027-07-31')} – ${tnA >= tnN ? 'meets it' : 'below it'}. (The school follows NEP 2020.)</div>`;
    return `<div class="${!r.ok ? 'note agebad' : r.warn ? 'note adv' : 'note agegood'}" style="margin-top:10px;font-size:13.5px"><b>Age:</b> ${ageLine(r, s.name, gr, true)}${r.warn ? (dc && dc.grade === gr ? ` <b>Undertaking ticked in the form</b> ${esc(fmtDate(dc.at))} – collect the signed request letter on the Interaction Slot day.` : ' <b>Undertaking not given yet.</b>') : ''}${r.warn || (r.relaxed && r.age < r.need) ? `<div class="row" style="margin-top:8px;gap:8px;align-items:center"><button class="btn ghost small" data-undert="${esc(s.id)}">Print undertaking letter</button>${canAdm(s.campus) ? `<label style="display:flex;gap:6px;align-items:center;font-weight:600;margin:0"><input type="checkbox" data-undsig="${esc(s.id)}" ${s.undertakingSigned ? 'checked' : ''} style="width:18px;min-height:18px"> Signed letter received${s.undertakingSigned ? ` <span class="small muted" style="font-weight:400">(${esc(s.undertakingSigned.by || '')}, ${esc(fmtDate(s.undertakingSigned.at))})</span>` : ''}</label>` : ''}
        ${s.undertakingFile ? `<button class="btn ghost small" data-undview="${esc(s.id)}">📄 View signed letter</button>` : ''}${canAdm(s.campus) ? `<label class="btn ghost small" style="margin:0;cursor:pointer">📎 ${s.undertakingFile ? 'Replace' : 'Attach'} signed letter (photo or PDF)<input type="file" accept="image/*,application/pdf" data-undup="${esc(s.id)}" hidden></label>` : ''}</div>
        ${s.undertakingFile ? `<div class="small muted" style="margin-top:4px">Signed letter on record – attached by ${esc(s.undertakingFile.by || '')}, ${esc(fmtDate(s.undertakingFile.at))}. It stays with ${esc(s.name)}'s record (for TC or any question later).</div>` : ''}${!s.undertakingSigned ? '<div class="small" style="margin-top:4px"><b>Collect the signed undertaking letter before the admission is offered.</b></div>' : ''}` : ''}${r.relaxed ? ` <span class="small muted">(${esc(s.ageOk.by || '')}${s.ageOk.note ? ': ' + esc(s.ageOk.note) : ''})</span>` : ''}
      ${S.profile.role === 'admin' && !r.ok ? `<div class="row" style="gap:6px;margin-top:8px;align-items:center"><input id="agen" placeholder="Reason (e.g. Principal approved, sibling, transfer)" style="flex:1;min-width:180px"><button class="btn small" data-ageok="${esc(s.id)}" data-g="${esc(gr)}">Allow ${esc(gr)} (age relaxation)</button></div>` : ''}
      ${S.profile.role === 'admin' && r.relaxed ? `<button class="linkbtn small" data-ageno="${esc(s.id)}">Remove the relaxation</button>` : ''}${tnTxt}</div>`; })()}
  ${(() => { const dob = s.dob || (s.application || {}).dob; if (!dob) return '<p style="margin:10px 0 0">Date of birth: <b>not given yet</b></p>'; const n = ageYMD(dob, ageCfg().cutoff); return `<p style="margin:10px 0 0">Date of birth: <b>${esc(fmtDob(dob))}</b>${n ? ` · Age on ${esc(ordDate(ageCfg().cutoff))}: <b>${n}</b>` : ''}</p>`; })()}
  <p style="margin:10px 0 0">${s.existing ? '' : `Application SL. No.: <b>${esc(s.appSlNo || (s.appFee ? '–' : 'After ₹500 is paid'))}</b> · `}Admission No.: <b>${esc(s.admissionNo || 'Not given yet')}</b></p>
  ${R.__strip ? '' : `
  <div class="row" style="margin-top:12px" id="acts">
    ${!['Withdrawn', 'Admission could not be offered'].includes(st) && canAdm(s.campus) ? '<button class="btn ghost small" data-w="withdraw">Mark withdrawn (parent withdrew)</button>' : ''}
    ${S.profile.role === 'admin' && (!s.admissionNo || s.existing || /^TR(IA|AI)L/i.test(s.admissionNo)) ? '<button class="btn ghost small" id="delstu" style="color:#B3261E;border-color:#B3261E">Delete (test / duplicate)</button>' : ''}
    ${S.profile.role === 'admin' && !s.admissionNo && sibs.length ? '<button class="btn ghost small" id="mrg">Merge this duplicate into…</button>' : ''}
    ${S.profile.role === 'admin' && !s.existing ? '<button class="btn ghost small" id="fixst">Correct the status (pressed by mistake)</button>' : ''}
  </div>
  `}</div>
  ${s.existing ? curFeeCard(s) : (() => {
    const app = adminAppCard(s), k = app.indexOf('<div class="card" data-fold><h2>Documents'), appA = k >= 0 ? app.slice(0, k) : app, appD = k >= 0 ? app.slice(k) : '';
    const P = officeSteps(s, R.__strip), i = STATUS.indexOf(st);
    const stage = (no, title, sum, inner, done) => `<div class="card stg" id="st${no}" data-fold="${!done && /<button|data-pay/.test(inner) ? 'open' : ''}"><h2><span class="stn ${done ? 'ok' : ''}">${done ? '✓' : no}</span>${esc(title)} <span class="fsum">${sum}</span></h2>${inner || '<p class="small muted" style="margin:0">Nothing here yet.</p>'}</div>`;
    const slotSum = s.slot ? `${esc(niceDay(s.slot.date))}, ${esc(s.slot.time || '')}` : 'Not booked yet';
    const nd = DOC_LIST.filter((x) => ((s.application || {}).docs || {})[x.k]).length;
    const f = (() => { try { return feeInfo(s); } catch (e) { return {}; } })();
    return stage(1, 'Application', `${s.appFee ? '₹' + esc(s.appFee.amount) + ' paid' : 'Fee not paid'} · ${s.appSubmitted ? 'form submitted' : s.application ? 'form started' : 'form not filled'}`, P.app + appA, !!(s.appFee && s.appSubmitted))
      + stage(2, 'Interaction Slot', slotSum, P.slot || (s.slot ? `<p style="margin:0">${esc(N('slot'))}: <b>${slotSum}</b></p>` : ''), !!s.slot)
      + stage(3, 'Documents', i >= 3 ? 'verified' : `${nd} of ${DOC_LIST.length} uploaded`, P.docs + appD, i >= 3)
      + roundsCard(s, R) + (P.other ? `<div class="card" data-fold="open"><h2>Next step</h2>${P.other}</div>` : '')
      + stage(9, 'Fees paid', f.waiver ? (((s.application || {}).grade || s.grade) === 'Pre-KG' ? 'No Enrolment Fee for Pre-KG' : 'Enrolment Fee ₹0 (Smart waiver)') : i >= 6 && !f.balance ? 'Enrolment Fee fully paid' : s.advanceFee ? '₹10,000 advance paid' : 'Advance not paid yet', P.fees, i >= 6 && !f.balance)
      + stage(10, 'Enrolment confirmed', st === 'Enrolment Confirmed' ? 'Confirmed' : 'Not yet', P.confirm, st === 'Enrolment Confirmed');
  })()}
  ${s.existing || (ROUND_STAGES.includes(s.status || 'Enquiry') && ['admin', 'office'].includes(S.profile.role)) ? '' : scorecardCard(s)}
  <div class="card" data-fold><h2>Family <span class="fsum">${esc(fam.parentName || s.parentName || '')} · ${esc(fam.parentMobile || s.parentMobile || '')}${sibs.length ? ` · ${sibs.length} sibling${sibs.length > 1 ? 's' : ''}` : ''}</span></h2><p style="margin:0"><b>${esc(fam.parentName || s.parentName || '')}</b> · ${esc(fam.parentMobile || s.parentMobile || '')}${fam.area ? ` · ${esc(fam.area)}` : ''}</p>
  ${fam.email || fam.address || fam.otherMobile ? `<p class="small" style="margin:6px 0 0">${fam.email ? `✉️ ${esc(fam.email)}${(await emailVerified(fam.email)) ? ' <span style="color:#1f7a4d">✓ verified</span>' : ' <span class="muted">(not verified)</span>'}` : ''}${fam.address ? `<br>🏠 ${esc(fam.address)}` : ''}${fam.otherMobile ? `<br>👤 ${esc(fam.otherRelation || 'Other parent')}: ${esc(fam.otherName || '')} · ${esc(fam.otherMobile)}` : ''}${fam.parentUpdated ? `<br><span class="muted">Updated by the parent on ${esc(fmtDate(fam.parentUpdated))}</span>` : ''}</p>` : ''}
  ${sibs.length ? `<p class="muted small">Brothers and sisters: ${sibs.map((x) => `${esc(x.name)} (${esc(x.grade)}, ${x.campus === 'SMART' ? 'Smart' : 'Star'})`).join(', ')}</p>` : ''}
  <div class="row" style="margin-top:10px"><button class="btn ghost small" id="inv">Send parent login link</button>${['admin', 'office'].includes(myRole()) && s.familyId ? ` <button class="btn ghost small" data-rpinfam="${esc(s.familyId)}">Reset parent's PIN</button>` : ''}${S.profile.role === 'admin' ? ' <button class="btn ghost small" id="pvs">See what the parent sees</button>' : ''}</div><div id="invout"></div></div>
  ${concCardHtml(s)}
  ${R.__strip ? '' : refStaffCard(s)}
  ${R.__strip ? `<div class="card" data-fold><h2>More <span class="fsum">class &amp; section · withdraw · corrections</span></h2>${canAdm(s.campus) ? `<div class="row" style="margin-top:10px;align-items:flex-end"><div><label for="eg">Class</label><select id="eg" style="width:auto">${opt(gradesFor(s.campus).includes(s.grade) ? gradesFor(s.campus) : [s.grade, ...gradesFor(s.campus)], s.grade)}</select></div><div><label for="es">Section</label><select id="es" style="width:auto"><option value="">Not given</option>${opt(sectionsFor(s.campus, s.grade), s.section)}</select></div><button class="btn ghost small" id="savesec">Save class & section</button></div>` : `<p style="margin:10px 0 0">Section: <b>${esc(s.section || 'Not given yet')}</b></p>`}
  <div class="row" style="margin-top:12px" id="acts">
    ${!['Withdrawn', 'Admission could not be offered'].includes(st) && canAdm(s.campus) ? '<button class="btn ghost small" data-w="withdraw">Mark withdrawn (parent withdrew)</button>' : ''}
    ${S.profile.role === 'admin' && (!s.admissionNo || s.existing || /^TR(IA|AI)L/i.test(s.admissionNo)) ? '<button class="btn ghost small" id="delstu" style="color:#B3261E;border-color:#B3261E">Delete (test / duplicate)</button>' : ''}
    ${S.profile.role === 'admin' && !s.admissionNo && sibs.length ? '<button class="btn ghost small" id="mrg">Merge this duplicate into…</button>' : ''}
    ${S.profile.role === 'admin' && !s.existing ? '<button class="btn ghost small" id="fixst">Correct the status (pressed by mistake)</button>' : ''}
  </div></div>` : ''}
  <div class="card" data-fold><h2>History <span class="fsum">${(s.history || []).length} entries</span></h2><div class="scroll"><table><tr><th>Date</th><th>What happened</th><th>By</th></tr>${hist || '<tr><td colspan="3" class="muted">No history yet.</td></tr>'}</table></div></div>`;
  $('#back').onclick = () => (S.tab === 'students' ? paneStudents() : viewAdmin());
  if (myRole() === 'calldesk') {
    $('#pane').insertAdjacentHTML('afterbegin', '<div class="note" style="margin:0 0 10px"><b>View only.</b> You can see the status, fees and history to answer the parent. If something needs fixing, tell the admin office.</div>');
    $$('#pane input, #pane select, #pane textarea, #pane button').forEach((x) => { if (['back', 'inv'].includes(x.id) || x.closest('.hsteps') || x.matches('[data-undert]')) return; if (x.tagName === 'BUTTON' && x.closest('h2, summary')) return; x.disabled = true; });
  }
  foldCards(pane);
  if ($('#savesec')) {
    $('#eg').onchange = () => { $('#es').innerHTML = '<option value="">Not given</option>' + opt(sectionsFor(s.campus, $('#eg').value), ''); };
    $('#savesec').onclick = () => busy($('#savesec'), async () => {
      const g = $('#eg').value, x = $('#es').value;
      try { await updateDoc(doc(db, 'students', s.id), { grade: g, section: x, updated: serverTimestamp(), history: arrayUnion(historyEntry(`Class set to ${g}${x ? ' – ' + x : ''}`)) }); Object.assign(s, { grade: g, section: x }); toast('Saved.'); } catch (e) { toast(niceError(e)); }
    });
  }
  bindAdminApp(s);
  bindScorecard(s);
  if ($('#cask')) $('#cask').onclick = () => { S.concFor = s.id; S.tab = 'conc'; viewAdmin(); window.scrollTo({ top: 0 }); };
  if ($('#pvs')) $('#pvs').onclick = () => startViewAs({ kind: 'family', id: s.familyId, name: fam.parentName || s.parentName || 'Parent', mobile: fam.parentMobile || s.parentMobile || s.familyId, role: 'parent', familyId: s.familyId });
  $('#inv').onclick = () => busy($('#inv'), () => makeInvite({ role: 'parent', name: fam.parentName || s.parentName, mobile: fam.parentMobile || s.parentMobile, familyId: s.familyId }, $('#invout'), [s.name, ...sibs.map((x) => x.name)].join(' & ')));
  const reload = async () => { const fresh = await getDoc(doc(db, 'students', s.id)); studentDetail({ id: s.id, ...fresh.data() }); };
  if (s.existing) { if ($('#cf_go')) $('#cf_go').onclick = () => collectFee(s, '2027–28', reload); } else bindOfficeSteps(s, reload);
  bindRefStaff(s, reload);
  bindRounds(s, R, reload);
  $$('.hsteps [data-go]').forEach((b) => (b.onclick = () => { const id = b.dataset.go, el = id === 'nextstep' ? [...$$('#pane .card')].find((c) => /Next step/.test((c.querySelector('h2') || {}).textContent || '')) : $('#' + id); if (!el) return; el.classList.remove('closed'); el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  { const c = $('.hs.cur'); if (c) c.scrollIntoView({ block: 'nearest', inline: 'center' }); }
  if ($('#mrg')) $('#mrg').onclick = () => mergeDialog(s, sibs);
  if ($('#fixst')) $('#fixst').onclick = () => {
    const opts = [...STATUS, 'Admission could not be offered', 'Withdrawn'].filter((x) => x !== (s.status || 'Enquiry'));
    const m = modalBox(`Correct the status – ${esc(s.name)}`, `<p class="small muted">Now: <b>${esc(s.status || 'Enquiry')}</b>. Use this only to undo a button pressed by mistake. Messages already sent to the parent cannot be taken back.</p>
      <label for="fx_to">Set the status back to</label><select id="fx_to">${opts.map((x) => `<option>${esc(x)}</option>`).join('')}</select>
      <label for="fx_why">Reason</label><input id="fx_why" placeholder="e.g. pressed by mistake">
      <button class="btn block" id="fx_go" style="margin-top:12px">Correct the status</button>`);
    const prev = (s.history || []).slice().reverse().map((h) => String(h.what || '')).find((w) => opts.some((o) => w.startsWith(o)));
    if (prev) { const o = opts.find((x) => prev.startsWith(x)); if (o) $('#fx_to', m).value = o; }
    $('#fx_go', m).onclick = () => busy($('#fx_go', m), async () => {
      const to = $('#fx_to', m).value, why = $('#fx_why', m).value.trim(); if (!why) return toast('Please give the reason.');
      try { await updateDoc(doc(db, 'students', s.id), { status: to, updated: serverTimestamp(), history: arrayUnion(historyEntry(`Status corrected: ${s.status || 'Enquiry'} → ${to} (${why})`)) }); m.remove(); toast('Status corrected.'); reload(); } catch (e) { toast(niceError(e)); }
    });
  };
  if ($('#delstu')) $('#delstu').onclick = () => busy($('#delstu'), async () => {
    if (!await askConfirm(`Delete ${s.name} permanently? Use this only for test or duplicate records. It cannot be undone.`)) return;
    try { await deleteDoc(doc(db, 'students', s.id)); toast('Deleted.'); paneStudents(); } catch (e) { toast(niceError(e)); }
  });
  $$('#acts [data-w]').forEach((b) => (b.onclick = () => busy(b, async () => {
    try { if (!await askConfirm(`Mark ${s.name} as withdrawn?${s.admissionNo ? ' The admission number will not be reused.' : ''}${s.advanceFee ? ' Then record the refund of the ₹10,000 in Next step.' : ''}`)) return; await setStatus(s, 'Withdrawn'); await reload(); } catch (e) { toast(niceError(e)); }
  })));
}

const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
// Same child, different spelling: Mohamed / Mohammed / Muhammad / Mohd, extra spaces, double letters
const nameKey = (n) => String(n || '').toLowerCase().replace(/[^a-z]/g, ' ').replace(/\b(mohamm?[ae]d|muhamm?[ae]d|mohd|md|mohamad|muhamad)\b/g, 'muhammad').replace(/\s+/g, '').replace(/(.)\1+/g, '$1');
const historyEntry = (what) => ({ what, at: new Date().toISOString(), by: S.profile.name || S.profile.mobile });

async function setStatus(s, status) {
  const label = { 'Application submitted': 'Application submitted', 'Documents verified': 'Documents verified', 'Interaction done': `${N('assessment')} done`, 'Parents Meeting done': `${N('parentsMeeting')} done`, 'Enrolment Confirmed': N('confirmed'), 'Withdrawn': 'Withdrawn', 'Admission could not be offered': N('notOffered') }[status] || status;
  await updateDoc(doc(db, 'students', s.id), { status, updated: serverTimestamp(), history: arrayUnion(historyEntry(label)) });
  if (status === 'Withdrawn' && s.admissionNo) await updateDoc(doc(db, 'admissionNos', s.admissionNo), { withdrawn: true }).catch(() => {});
}

// Unique admission number: per campus, per year; checked against every number ever saved (old and new).
// Application serial number (SL. No.): per campus, per year, e.g. SMT/27/0001 – given when the ₹500 is received
async function giveAppSlNo(s) {
  if (s.appSlNo) return s.appSlNo;
  const camp = (s.application || {}).campus || s.campus || 'SMART', year = String(S.admission.year), fmt = S.admission[camp] || { prefix: camp === 'STAR' ? 'STR' : 'SMT' };
  const ref = doc(db, 'counters', `app-${camp}-${year}`);
  return runTransaction(db, async (tx) => {
    const st = await tx.get(doc(db, 'students', s.id));
    if (st.data().appSlNo) return st.data().appSlNo;
    const c = await tx.get(ref), n = c.exists() ? c.data().n || 0 : 0;
    const no = `${fmt.prefix}/${year}/${String(n + 1).padStart(4, '0')}`;
    tx.set(ref, { n: n + 1 }, { merge: true });
    tx.update(doc(db, 'students', s.id), { appSlNo: no });
    return no;
  });
}
async function giveAdmissionNumber(s) {
  if (s.admissionNo) return s.admissionNo;
  const fmt = S.admission[s.campus];
  const year = String(S.admission.year);
  const counterRef = doc(db, 'counters', `${s.campus}-${year}`);
  return runTransaction(db, async (tx) => {
    const stu = await tx.get(doc(db, 'students', s.id));
    if (stu.data().admissionNo) return stu.data().admissionNo;
    const c = await tx.get(counterRef);
    let seq = c.exists() ? c.data().next : 1;
    let no, tries = 0;
    for (;;) {
      no = `${fmt.prefix}${year}${String(seq).padStart(Number(fmt.digits) || 4, '0')}`;
      const taken = await tx.get(doc(db, 'admissionNos', no));
      if (!taken.exists()) break;
      seq += 1;
      if (++tries > 50) throw new Error('Could not find a free admission number. Please check Settings.');
    }
    tx.set(doc(db, 'admissionNos', no), { studentId: s.id, campus: s.campus, at: serverTimestamp() });
    tx.set(counterRef, { next: seq + 1 }, { merge: true });
    tx.update(doc(db, 'students', s.id), { admissionNo: no, status: 'Admission Offered', updated: serverTimestamp(), history: arrayUnion(historyEntry(`${N('offered')} · Admission No. ${no}`)) });
    return no;
  });
}

// Keep a staff member's login (users/…) in step with the staff list: campus and access
async function syncLogin(x, u) {
  try {
    if (!x || !x.mobile) return false;
    if (u === undefined) { const q = await getDocs(query(collection(db, 'users'), where('mobile', '==', mobile10(x.mobile)), limit(1))); if (q.empty) return false; u = { ...q.docs[0].data(), _id: q.docs[0].id }; }
    if (!u || !u._id || !STAFF_ROLES.includes(u.role)) return false;
    // left the school → the staff login is switched off at once (a parent of an Elite child keeps only the parent view). Management stays as it is.
    if (x.active === false) { if (u.role === 'admin') return false; const off = { role: u.familyId ? 'parent' : 'left', formerRole: u.role, accessEnded: new Date().toISOString() }; await updateDoc(doc(db, 'users', u._id), off); Object.assign(u, off); return true; }
    const ch = {}, eid = x.empId || (/^EGS\d+$/i.test(x.id || '') ? x.id : '');
    if (eid && u.employeeId !== eid) ch.employeeId = eid;   // the login carries the Employee ID (shown under the name)
    if (u.role === 'admin') { if (!ch.employeeId) return false; await updateDoc(doc(db, 'users', u._id), ch); Object.assign(u, ch); return true; }
    if (x.campus && u.campus !== x.campus) ch.campus = x.campus;
    if (x.access && x.access !== 'none' && STAFF_ROLES.includes(x.access) && x.access !== 'admin' && u.role !== x.access) ch.role = x.access;
    if (!Object.keys(ch).length) return false;
    await updateDoc(doc(db, 'users', u._id), ch); Object.assign(u, ch); return true;
  } catch (e) { return false; }   // only Management may change logins
}
async function makeInvite(inv, out, children = '') {
  const m = mobile10(inv.mobile);
  if (m.length !== 10) { out.innerHTML = '<p class="err">No valid mobile number for this person.</p>'; return; }
  // Same person already has a login (for example a teacher who is also a parent): add to that login, no new link.
  const existing = await getDocs(query(collection(db, 'users'), where('mobile', '==', m), limit(1)));
  if (!existing.empty) {
    const u = existing.docs[0], cur = u.data(), change = {};
    if (inv.role === 'parent') change.familyId = inv.familyId;
    else {
      if (cur.role !== inv.role) change.role = inv.role;
      if (inv.staffRole) change.staffRole = inv.staffRole;
      if (inv.campus) change.campus = inv.campus;
      if (inv.staffId) change.staffId = inv.staffId;
      if (inv.name && !cur.name) change.name = inv.name;
    }
    await updateDoc(doc(db, 'users', u.id), change);
    const both = (inv.role === 'parent' && STAFF_ROLES.includes(cur.role)) || (inv.role !== 'parent' && !!cur.familyId);
    const what = inv.role === 'parent' ? 'Their children are now linked to their existing login.' : 'Staff access added to their existing login.';
    out.innerHTML = `<div class="note" style="margin-top:10px"><b>${esc(cur.name || m)} already has a login.</b> ${what} They use the same mobile number and PIN${both ? ', and switch between Staff view and My children at the top' : ''}.</div>`;
    return;
  }
  const tok = randomToken();
  await setDoc(doc(db, 'invites', tok), { ...inv, mobile: m, used: false, created: serverTimestamp(), by: S.profile.id });
  const link = appLink(`invite=${tok}`);
  if (inv.role === 'parent') notifyWA('invite', { invite: tok, children });
  else {
    // Staff: the login link goes to their EMAIL only (not WhatsApp)
    out.innerHTML = '<p class="small muted" style="margin:6px 0 0">Emailing the login link…</p>';
    try {
      const r = await callScript({ action: 'staffMail', invite: tok });
      out.innerHTML = `<div class="note" style="margin-top:8px">✓ Login link emailed to <b>${esc(r.email)}</b>. <button class="linkbtn small" id="cp">Copy link</button></div>`;
    } catch (e) {
      out.innerHTML = `<div class="note" style="margin-top:8px"><span class="err" style="margin:0">Not emailed: ${esc(e.message)}</span> You can copy the link and give it to ${esc(inv.name || m)} yourself. <button class="btn ghost small" id="cp">Copy link</button></div>`;
    }
    $('#cp', out).onclick = () => navigator.clipboard.writeText(link).then(() => toast('Link copied.'));
    return;
  }
  const msg = `Dear ${inv.name || 'Parent'},\n\nWelcome to the Elite Global School app${inv.role !== 'parent' ? ` (${ROLE_LABEL[inv.role] || 'staff'} login)` : ''}. Please tap the link below to set your 4-digit PIN. Your mobile number is your login ID.\n\n${link}\n\nPlease do not share this link.\n\n— Elite Global School`;
  out.innerHTML = `<div class="note" style="margin-top:10px"><b>Login link ready.</b> Send it to ${esc(m)} only.<div class="row" style="margin-top:8px">
    <a class="btn small" target="_blank" rel="noopener" href="https://wa.me/91${m}?text=${encodeURIComponent(msg)}">Send on WhatsApp</a>
    <button class="btn ghost small" id="cp">Copy link</button></div></div>`;
  $('#cp', out).onclick = () => navigator.clipboard.writeText(link).then(() => toast('Link copied.'));
}

function childFields(i) {
  return `<div class="kid" data-k="${i}"><b>Child ${i + 1}</b><div class="grid2">
    <div><label>Child's name</label><input data-f="name"></div>
    <div><label>Date of birth</label><input data-f="dob" type="date"></div>
    <div><label>Class applying for</label><select data-f="grade">${GRADES.map((g) => `<option>${g}</option>`).join('')}</select></div>
    <div><label>Campus</label><select data-f="campus">${Object.entries(CAMPUSES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
  </div></div>`;
}

function paneAddFamily() {
  const pane = $('#pane');
  pane.innerHTML = `<div class="card"><h2>Add a family</h2><p class="muted small" style="margin:0">One parent mobile = one family. Add each child applying.</p>
    <div class="grid2"><div><label>Parent's name</label><input id="pn"></div><div><label>Parent's WhatsApp number</label><input id="pm" type="tel" inputmode="numeric" maxlength="14"></div>
    <div><label>Email (optional)</label><input id="pe" type="email"></div><div><label>Area</label><input id="pa"></div></div>
    <div id="kids">${childFields(0)}</div>
    <div class="row" style="margin-top:12px"><button class="btn ghost small" id="more">+ Add another child</button></div>
    <button class="btn block" id="save" style="margin-top:14px">Save family</button><div class="err" id="err"></div></div>`;
  let n = 1;
  $('#more').onclick = () => { if (n < 5) $('#kids').insertAdjacentHTML('beforeend', childFields(n++)); };
  $('#save').onclick = () => busy($('#save'), async () => {
    const pm = mobile10($('#pm').value), pn = $('#pn').value.trim();
    const kids = $$('#kids .kid').map((k) => Object.fromEntries($$('[data-f]', k).map((i) => [i.dataset.f, i.value.trim()]))).filter((k) => k.name);
    if (!pn || pm.length !== 10) return ($('#err').textContent = 'Please enter the parent name and a 10-digit mobile.');
    if (!kids.length) return ($('#err').textContent = 'Please enter at least one child.');
    try {
      const famRef = doc(db, 'families', pm);
      const famSnap = await getDoc(famRef);
      const b = writeBatch(db);
      b.set(famRef, { parentName: pn, parentMobile: pm, email: $('#pe').value.trim(), area: $('#pa').value.trim(), updated: serverTimestamp(), ...(famSnap.exists() ? {} : { created: serverTimestamp() }) }, { merge: true });
      for (const k of kids) {
        const ref = doc(collection(db, 'students'));
        b.set(ref, { ...k, familyId: pm, parentName: pn, parentMobile: pm, status: 'Enquiry', created: serverTimestamp(), history: [historyEntry('Enquiry added by school')] });
      }
      await b.commit();
      toast(`Saved ${kids.length} child${kids.length > 1 ? 'ren' : ''}.`);
      S.tab = 'students'; viewAdmin();
    } catch (e) { $('#err').textContent = niceError(e); }
  });
}

function paneOldStudent() {
  const pane = $('#pane');
  pane.innerHTML = `<div class="card"><h2>Add an existing student</h2><p class="muted small" style="margin:0">For students already studying, with their current admission number (for example MVM260002 or 26602). The app refuses a number that already exists.</p>
    <div class="grid2"><div><label>Admission number</label><input id="an"></div><div><label>Child's name</label><input id="cn"></div>
    <div><label>Class now</label><select id="cg">${GRADES.map((g) => `<option>${g}</option>`).join('')}</select></div>
    <div><label>Campus</label><select id="cc">${Object.entries(CAMPUSES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
    <div><label>Date of birth</label><input id="cd" type="date"></div><div></div>
    <div><label>Parent's name</label><input id="pn"></div><div><label>Parent's WhatsApp number</label><input id="pm" type="tel" inputmode="numeric" maxlength="14"></div></div>
    <button class="btn block" id="save" style="margin-top:14px">Save student</button><div class="err" id="err"></div></div>
    ${S.profile.role === 'admin' ? `<div class="card"><h2>Import a list</h2><p class="muted small" style="margin:0">The checked Excel file (tab "All students"): one row per child. Children already in the app are matched by admission number, or by campus + name + date of birth, and updated – never added twice. Rows marked "Hold" are skipped. You see a preview first; nothing is saved until you press Import.</p>
    <input type="file" id="impf" accept=".xlsx,.xls,.csv" style="margin-top:10px"><div id="impv"></div></div>` : ''}`;
  if ($('#impf')) $('#impf').onchange = () => importExisting($('#impf').files[0], $('#impv'));
  $('#save').onclick = () => busy($('#save'), async () => {
    const an = $('#an').value.trim().toUpperCase().replace(/\s+/g, ''), pm = mobile10($('#pm').value), pn = $('#pn').value.trim(), cn = $('#cn').value.trim();
    if (!an || !cn || !pn || pm.length !== 10) return ($('#err').textContent = 'Please fill in admission number, child, parent and a 10-digit mobile.');
    if (an.includes('/')) return ($('#err').textContent = 'Admission numbers cannot contain "/".');
    try {
      await runTransaction(db, async (tx) => {
        const taken = await tx.get(doc(db, 'admissionNos', an));
        if (taken.exists()) throw new Error(`Admission number ${an} already exists.`);
        const famRef = doc(db, 'families', pm);
        const fam = await tx.get(famRef);
        const ref = doc(collection(db, 'students'));
        tx.set(famRef, { parentName: pn, parentMobile: pm, updated: serverTimestamp(), ...(fam.exists() ? {} : { created: serverTimestamp() }) }, { merge: true });
        tx.set(ref, { name: cn, grade: $('#cg').value, campus: $('#cc').value, dob: $('#cd').value, familyId: pm, parentName: pn, parentMobile: pm, admissionNo: an, status: 'Enrolment Confirmed', existing: true, created: serverTimestamp(), history: [historyEntry(`Existing student added · Admission No. ${an}`)] });
        tx.set(doc(db, 'admissionNos', an), { studentId: ref.id, campus: $('#cc').value, existing: true, at: serverTimestamp() });
      });
      toast(`Saved ${cn} (${an}).`);
      paneOldStudent();
    } catch (e) { $('#err').textContent = niceError(e); }
  });
}

// ---------- Import existing students from the checked Excel (Add existing student → Import a list) ----------
const normName = (n) => String(n || '').toLowerCase().replace(/[^a-z]/g, '');
function impDob(v) {
  v = String(v || '').trim(); if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const m = /^(\d{1,2})[ /.-](\w{3}|\d{1,2})[ /.-](\d{4})$/.exec(v); if (!m) return '';
  const mon = /^\d+$/.test(m[2]) ? Number(m[2]) : ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase()) + 1;
  return mon ? `${m[3]}-${String(mon).padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
}
async function importExisting(file, box) {
  if (!file) return;
  box.innerHTML = '<p class="muted small">Reading the file…</p>';
  let rows;
  try { rows = await readTable(file, ['All students', 'Import']); } catch (e) { box.innerHTML = `<p class="err">${esc(niceError(e))}</p>`; return; }
  const camp = (c) => (/star/i.test(c) ? 'STAR' : /smart/i.test(c) ? 'SMART' : '');
  const grade = (g) => { g = String(g || '').trim(); const n = /(\d+)/.exec(g); return /lkg/i.test(g) ? 'LKG' : /ukg/i.test(g) ? 'UKG' : /pre/i.test(g) ? 'Pre-KG' : n ? 'Grade ' + Number(n[1]) : ''; };
  const recs = [], skipped = [];
  rows.forEach((r, i) => {
    const x = {
      admissionNo: pick(r, 'admno', 'admissionno', 'admissionnumber').toUpperCase().replace(/\s+/g, ''), name: pick(r, 'childname', 'studentname', 'name'),
      gender: pick(r, 'gender'), dob: impDob(pick(r, 'dateofbirth', 'dob')), campus: camp(pick(r, 'campus')), grade: grade(pick(r, 'classnow', 'class')),
      section: pick(r, 'section').toUpperCase().slice(0, 2), parentMobile: mobile10(pick(r, 'loginmobile', 'parentmobile', 'mobile')), parentName: pick(r, 'parentname', 'fathersname'),
      otherMobile: mobile10(pick(r, 'othermobile')), otherName: pick(r, 'otherparent'), fatherName: pick(r, 'fathersname'), motherName: pick(r, 'mothersname'),
      fatherMobile: mobile10(pick(r, 'fathersmobile')), motherMobile: mobile10(pick(r, 'mothersmobile')), extraMobile: mobile10(pick(r, 'extranumber')), email: pick(r, 'email'), religion: pick(r, 'religion'),
      teacherNote: pick(r, 'teachernote'), admNoCheck: pick(r, 'admnotocheck'), checkNote: pick(r, 'problemstocheck'), hold: /hold/i.test(pick(r, 'import')), line: i + 2,
    };
    if (!x.name) return;
    const why = x.hold ? 'marked Hold' : !x.campus ? 'campus missing' : !GRADES.includes(x.grade) ? 'class not recognised' : !/^[6-9]\d{9}$/.test(x.parentMobile) ? 'no valid login mobile' : x.admissionNo.includes('/') ? 'admission no. has "/"' : '';
    if (why) skipped.push([x, why]); else recs.push(x);
  });
  box.innerHTML = '<p class="muted small">Checking against the app…</p>';
  let studs = [], nos = {};
  try {
    studs = (await getDocs(query(collection(db, 'students'), limit(5000)))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => !x.demo);
    (await getDocs(query(collection(db, 'admissionNos'), limit(5000)))).docs.forEach((d) => (nos[d.id] = d.data().studentId));
  } catch (e) { box.innerHTML = `<p class="err">${esc(niceError(e))}</p>`; return; }
  const seen = new Set(), plan = [];
  recs.forEach((x) => {
    const key = x.campus + normName(x.name) + x.dob;
    if (seen.has(key)) { skipped.push([x, 'same child twice in the file']); return; } seen.add(key);
    let cur = x.admissionNo && nos[x.admissionNo] ? studs.find((s) => s.id === nos[x.admissionNo]) : null;
    if (!cur) cur = studs.find((s) => s.campus === x.campus && normName(s.name) === normName(x.name) && (s.dob || '') === x.dob && (s.existing || s.admissionNo));
    if (x.admissionNo && nos[x.admissionNo] && cur && cur.id !== nos[x.admissionNo]) { skipped.push([x, `admission no. ${x.admissionNo} belongs to another child in the app`]); return; }
    if (cur && !cur.existing) { skipped.push([x, 'already in the app as a NEW admission – check by hand']); return; }
    plan.push({ x, cur });
  });
  const adds = plan.filter((p) => !p.cur), ups = plan.filter((p) => p.cur), fams = new Set(plan.map((p) => p.x.parentMobile));
  const by = {}; plan.forEach(({ x }) => { const k = `${campusShort(x.campus)} · ${x.grade}`; by[k] = (by[k] || 0) + 1; });
  box.innerHTML = `<div class="note" style="margin-top:10px"><b>${plan.length} children ready</b>: ${adds.length} new, ${ups.length} to update · ${fams.size} families (one login each) · ${plan.filter((p) => !p.x.admissionNo).length} without an admission number yet.
    <div class="small muted" style="margin-top:4px">${Object.entries(by).sort().map(([k, v]) => `${esc(k)} ${v}`).join(' · ')}</div>
    ${skipped.length ? `<details style="margin-top:8px"><summary><b>${skipped.length} not imported</b></summary><table style="font-size:12px">${skipped.map(([x, w]) => `<tr><td>Row ${x.line}</td><td>${esc(x.name)}</td><td>${esc(campusShort(x.campus))} ${esc(x.grade)}</td><td>${esc(w)}</td></tr>`).join('')}</table></details>` : ''}
    <div class="row" style="gap:8px;margin-top:10px"><button class="btn" id="impgo">Import ${plan.length} children</button></div><div id="impp" class="small muted" style="margin-top:6px"></div></div>`;
  $('#impgo').onclick = () => busy($('#impgo'), async () => {
    let done = 0;
    try {
      for (let k = 0; k < plan.length; k += 120) {
        const b = writeBatch(db);
        plan.slice(k, k + 120).forEach(({ x, cur }) => {
          const data = { name: x.name, grade: x.grade, section: x.section || 'A', campus: x.campus, dob: x.dob, gender: x.gender, familyId: x.parentMobile, parentName: x.parentName, parentMobile: x.parentMobile,
            otherMobile: x.otherMobile, otherName: x.otherName, fatherName: x.fatherName, motherName: x.motherName, fatherMobile: x.fatherMobile, motherMobile: x.motherMobile, extraMobile: x.extraMobile,
            email: x.email, teacherNote: x.teacherNote, admNoCheck: x.admNoCheck, checkNote: x.checkNote, existing: true, imported: serverTimestamp(), ...(x.religion ? { religion: x.religion } : {}) };
          const ref = cur ? doc(db, 'students', cur.id) : doc(collection(db, 'students'));
          if (x.admissionNo && (!cur || cur.admissionNo !== x.admissionNo)) {
            data.admissionNo = x.admissionNo;
            if (!nos[x.admissionNo]) b.set(doc(db, 'admissionNos', x.admissionNo), { studentId: ref.id, campus: x.campus, existing: true, at: serverTimestamp() });
          }
          if (cur) b.update(ref, { ...data, history: [...(cur.history || []), historyEntry('Details updated from the checked student list')] });
          else b.set(ref, { ...data, admissionNo: x.admissionNo || '', status: 'Enrolment Confirmed', created: serverTimestamp(), history: [historyEntry(`Existing student imported${x.admissionNo ? ' · Admission No. ' + x.admissionNo : ''}`)] });
          b.set(doc(db, 'families', x.parentMobile), { parentName: x.parentName, parentMobile: x.parentMobile, ...(x.otherMobile ? { otherMobile: x.otherMobile, otherName: x.otherName } : {}), ...(x.email ? { email: x.email } : {}), updated: serverTimestamp() }, { merge: true });
        });
        await b.commit(); done = Math.min(plan.length, k + 120); $('#impp').textContent = `Saved ${done} of ${plan.length}…`;
      }
      cacheClear(); $('#impp').innerHTML = `<b style="color:#0B7A1F">✓ ${done} children saved.</b> Next: Continue 2027–28 → send each family its login link, or share the common link ${esc(appLink('join'))}`;
      $('#impgo').disabled = true;
    } catch (e) { $('#impp').innerHTML = `<span class="err">Stopped after ${done}: ${esc(niceError(e))}. Run the import again – saved children are matched, not doubled.</span>`; }
  });
}

// ---------- Staff: imported from the Employee Master; each person gets a login with the right access ----------
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim()));
}
function loadScript(src) { return new Promise((ok, no) => { if ([...document.scripts].some((x) => x.src === src)) return ok(); const t = document.createElement('script'); t.src = src; t.onload = ok; t.onerror = () => no(new Error('Could not load the Excel reader. Save the file as CSV and try again.')); document.head.appendChild(t); }); }
// Reads a CSV or Excel file into a list of objects keyed by simplified header (e.g. "Employee Name" → "employeename")
async function readTable(file, sheetHint) {
  let rows;
  if (/\.xlsx?$/i.test(file.name)) {
    await loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js');
    const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
    const hints = [].concat(sheetHint || []).map((h) => h.toLowerCase());
    const name = hints.map((h) => wb.SheetNames.find((n) => n.toLowerCase() === h)).find(Boolean) || wb.SheetNames[0];
    rows = window.XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' });
  } else rows = parseCsv(await file.text());
  const hi = rows.findIndex((r) => r.filter((c) => String(c).trim()).length >= 3);
  const head = rows[hi].map((h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, ''));
  return rows.slice(hi + 1).map((r) => Object.fromEntries(head.map((h, k) => [h, String(r[k] ?? '').trim()])));
}
const pick = (o, ...keys) => { for (const k of keys) if (o[k]) return o[k]; return ''; };
// One staff member's record – the app is becoming the master staff database
const STAFF_FIELDS = [
  ['name', 'Full name', 'text', true], ['empId', 'Employee ID', 'text'], ['designation', 'Designation', 'text', true], ['department', 'Department', 'sel', false, ['Teaching', 'Non Teaching', 'Arabic', 'Management']],
  ['campus', 'Campus', 'sel', true, ['STAR', 'SMART', 'BOTH']], ['mobile', 'Mobile (login)', 'tel', true], ['email', 'Email (login link and letters)', 'email'], ['gender', 'Gender', 'sel', false, ['Female', 'Male']],
  ['doj', 'Date of joining', 'date'], ['empType', 'Employment', 'sel', false, ['Probation', 'Confirmed', 'Contract', 'Part time', 'Management']],
  ['classTeacher', 'Class teacher of (e.g. Grade 4 A)', 'text'], ['subjects', 'Subjects (comma separated)', 'text'], ['qualification', 'Qualification', 'text'], ['notes', 'Notes', 'text'],
];
let STAFF_LIST = [];
const staffDupId = (eid, selfId) => { const o = STAFF_LIST.find((y) => y.id !== selfId && String(y.empId || y.id).toUpperCase() === eid); return o ? `${o.name} (${o.id})` : ''; };
function staffEditor(x, back) {
  const isNew = !x; x = x || { campus: 'STAR', active: true, access: 'none' };
  const canEdit = ['admin', 'hr'].includes(myRole());
  const box = document.createElement('div'); box.className = 'modal';
  box.innerHTML = `<div class="mbox" style="max-width:760px;width:calc(100% - 24px);max-height:88vh;overflow:auto"><div class="row" style="align-items:center"><h2 class="grow" style="margin:0">${isNew ? 'Add a staff member' : esc(x.name)}</h2><button class="linkbtn" data-x>✕ Close</button></div>
    ${!isNew && x.source === 'Employee Master' && !x.appMaster ? '<p class="small muted" style="margin:6px 0 0">From the Employee Master. Once you save a change here, this person is kept in the app and the daily sheet sync no longer overwrites them.</p>' : ''}
    <div class="grid2" style="margin-top:10px">${STAFF_FIELDS.map(([k, l, t, req, opts]) => `<div><label>${esc(l)}${req ? ' *' : ''}</label>${t === 'sel'
      ? `<select data-k="${k}" ${canEdit ? '' : 'disabled'}><option value=""></option>${[...new Set([...opts, x[k]].filter(Boolean))].map((o) => `<option value="${o}" ${x[k] === o ? 'selected' : ''}>${k === 'campus' ? campusName(o) : o}</option>`).join('')}</select>`
      : `<input data-k="${k}" type="${t}" value="${esc(Array.isArray(x[k]) ? x[k].join(', ') : x[k] || '')}" ${canEdit ? '' : 'disabled'}>`}</div>`).join('')}
      <div><label>Status</label><select data-k="active" ${canEdit ? '' : 'disabled'}><option value="1" ${x.active !== false ? 'selected' : ''}>Working</option><option value="0" ${x.active === false ? 'selected' : ''}>Left / inactive (no login)</option></select></div></div>
    <div class="grid2" id="sleft" style="margin-top:8px;display:none"><div><label for="slw">Last working day *</label><input id="slw" type="date" value="${esc(x.leftOn || '')}"></div>
      <div><label for="slt">Exit type *</label><select id="slt"><option value=""></option>${['Resigned', 'Terminated', 'Contract ended', 'Absconded', 'Retired', 'Other'].map((o) => `<option ${x.exitType === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
      <div style="grid-column:1/-1"><label for="slr">Reason</label><input id="slr" value="${esc(x.exitReason || '')}"></div></div>
    <p class="small muted" style="margin:8px 0 0">Saved here = saved in the Employee Master too (by Employee ID), so Leave &amp; HR, payroll and the HR Change Log show the same.</p>
    ${canEdit ? '<button class="btn" data-save style="margin-top:14px">Save</button>' : ''}</div>`;
  document.body.appendChild(box);
  $('[data-x]', box).onclick = () => box.remove();
  const actSel = $('[data-k="active"]', box), showLeft = () => ($('#sleft', box).style.display = actSel.value === '0' && x.active !== false ? '' : 'none');
  actSel.onchange = showLeft; showLeft();
  const sv = $('[data-save]', box);
  if (sv) sv.onclick = () => busy(sv, async () => {
    const v = {};
    $$('[data-k]', box).forEach((el) => (v[el.dataset.k] = el.value.trim()));
    v.mobile = mobile10(v.mobile); v.active = v.active === '1';
    v.subjects = v.subjects ? v.subjects.split(',').map((t) => t.trim()).filter(Boolean) : [];
    const miss = STAFF_FIELDS.filter((f) => f[3] && !v[f[0]]).map((f) => f[1]);
    if (miss.length) return toast('Please fill: ' + miss.join(', '));
    if (v.mobile.length !== 10) return toast('Enter a 10-digit mobile number.');
    if (v.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) return toast('The email address does not look right.');
    const id = x.id || (v.empId || v.mobile).replace(/[^\w-]/g, '_');
    const ch = { ...v, appMaster: true, updated: serverTimestamp(), updatedBy: S.profile.name || '' };
    if (!v.active) ch.access = 'none';
    if (isNew) Object.assign(ch, { access: 'none', source: 'Added in the app' });
    let left = null;
    if (!v.active && x.active !== false) { left = { date: $('#slw', box).value, type: $('#slt', box).value, reason: $('#slr', box).value.trim() }; if (!left.date || !left.type) return toast('Enter the last working day and the exit type.'); Object.assign(ch, { leftOn: left.date, exitType: left.type, exitReason: left.reason }); }
    const eid = String(v.empId || x.empId || '').toUpperCase();
    if (eid && staffDupId(eid, id)) return toast(`${eid} is already used for ${staffDupId(eid, id)}. One Employee ID, one person.`);
    try {
      await setDoc(doc(db, 'staff', id), ch, { merge: true }); Object.assign(x, ch, { id }); await syncLogin(x);
      let msg = 'Saved.';
      if (/^EGS\d{3,4}A?$/.test(eid)) { try { const r = await callAppr({ action: 'empsync', empId: eid, staff: { name: v.name, designation: v.designation, gender: v.gender, campus: v.campus, department: v.department, mobile: v.mobile, email: v.email, doj: v.doj, empType: v.empType, active: v.active }, left });
        msg = r.skipped ? `Saved in the app. Not in the Employee Master: ${r.skipped}.` : r.changed.length ? `Saved – Employee Master updated (${r.changed.join(', ')}).` : 'Saved – the Employee Master already matches.'; lvForget('dir'); lvForget('file_' + eid); }
        catch (e) { msg = `Saved in the app, but the Employee Master could not be updated: ${niceError(e)}. Press Save again.`; } }
      else msg = 'Saved in the app. Add the Employee ID so the Employee Master and HR files match.';
      toast(msg); box.remove(); back && back(x, isNew);
    } catch (e) { toast(niceError(e)); }
  });
}
async function paneStaff(into) {
  const pane = into || $('#pane'), isMgmt = myRole() === 'admin';
  const grant = isMgmt ? Object.keys(ROLE_LABEL) : ['teacher', 'none'];
  let sync = null; try { const x = await getDoc(doc(db, 'settings', 'staffSync')); if (x.exists()) sync = x.data(); } catch (e) {}
  pane.innerHTML = `<div class="card"><div class="row" style="align-items:center"><div class="grow"><b>App logins for staff.</b> The people come from the Employee Master (updated every day at 7 am); a change saved here is written back to it by Employee ID.
      <div class="small muted">${sync ? `Last updated ${esc(dmyTime(sync.at))} · ${sync.total} people` : 'Not synced yet – press Sync now (needs the StaffSync file in Apps Script).'} Access you set here is kept; people marked inactive in the Employee Master lose their login access.</div></div>
      <button class="btn small" id="ssync">Sync now</button></div><div id="ssyncout" class="small"></div></div>
    <div class="card" data-fold><h2>Import from a file instead <span class="fsum">Excel or CSV – only if the sync is not set up</span></h2>
      <p class="muted small" style="margin:0">Choose the <b>Employee Master</b> file (Excel or CSV). Only names, designation, campus, mobile and email are read – never salary or bank details. Importing again updates the list and keeps the access you already set.</p>
      <input type="file" id="sf" accept=".csv,.xlsx,.xls" style="margin-top:10px"><div id="sprev"></div></div>
    <div class="card"><div class="row" style="align-items:center"><div class="grow"><b>Check against the Employee Master</b><div class="small muted">Finds anyone whose details here and in the Employee Master (Leave &amp; HR) differ, and puts them right.</div></div><button class="btn ghost small" id="sdiff">Check now</button></div><div id="sdiffout"></div></div>
    <div class="card filters"><h2>Staff</h2><div class="row"><input id="sq" class="grow" placeholder="Search name, ID, designation or mobile">
      <select id="sc" style="width:auto"><option value="">All campuses</option><option value="STAR">Star</option><option value="SMART">Smart</option><option value="BOTH">Both</option></select>
      <select id="sa" style="width:auto"><option value="">All access</option>${Object.entries(ROLE_LABEL).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
      <select id="sl" style="width:auto"><option value="">Login: all</option><option value="no">No login yet</option><option value="yes">Has login</option></select></div>
      <div class="row" style="margin-top:10px;align-items:center"><div id="scnt" class="grow small muted"></div><button class="btn small" id="bulk">Email login links to everyone shown without a login</button></div>
      <div id="bout"></div></div>
    <div class="card"><div class="scroll freeze"><table class="stu" id="stbl"><tr><td class="muted">Loading…</td></tr></table></div></div>
    <div class="card"><div class="row" style="align-items:center"><div class="grow"><b>Add a staff member</b><div class="small muted">New joiners can be added here directly – the app is the staff master list.</div></div><button class="btn small" id="newstaff">+ Add staff member</button></div></div>
    <div class="card" data-fold style="display:none"><h2>Add one person by hand <span class="fsum">not in the Employee Master</span></h2><div class="grid2">
      <div><label>Name</label><input id="mn"></div><div><label>WhatsApp number</label><input id="mm" type="tel" inputmode="numeric" maxlength="14"></div>
      <div><label>Access</label><select id="mr">${grant.filter((k) => k !== 'none').map((k) => `<option value="${k}">${ROLE_LABEL[k]}</option>`).join('')}</select></div>
      <div><label>Campus</label><select id="mc"><option value="STAR">Star</option><option value="SMART">Smart</option><option value="BOTH">Both</option></select></div>
      <div><label>Job title</label><input id="mt" placeholder="e.g. Coordinator"></div><div><label>Email (the login link is sent here)</label><input id="me" type="email"></div></div>
      <button class="btn" id="go" style="margin-top:14px">Create login link</button><div id="out"></div></div>`;
  foldCards(pane);
  freezeBar(pane);
  $('#sdiff').onclick = () => busy($('#sdiff'), async () => {
    const out = $('#sdiffout'); out.innerHTML = '<p class="small muted">Comparing…</p>';
    let L; try { L = (await callAppr({ action: 'empdiff' })).list; } catch (e) { out.innerHTML = `<p class="err">${esc(niceError(e))}</p>`; return; }
    if (!L.length) { out.innerHTML = '<p class="small" style="color:#1f7a4d">✓ Everyone matches the Employee Master.</p>'; return; }
    out.innerHTML = `<p class="small" style="margin:8px 0">${L.length} ${L.length > 1 ? 'people differ' : 'person differs'}. <b>Open</b> shows the app record: check it and press Save – that writes it to the Employee Master.</p>
      <div class="scroll"><table><tr><th>Employee ID</th><th>Name</th><th>Field</th><th>Employee Master</th><th>App</th><th></th></tr>${L.map((p) => p.diff.map((d, i) => `<tr><td>${i ? '' : `<b>${esc(p.empId)}</b>`}</td><td>${i ? '' : esc(p.name)}</td><td class="small">${esc(d[0])}</td><td class="small">${esc(d[1] || '–')}</td><td class="small"><b>${esc(d[2])}</b></td><td>${i ? '' : `<button class="linkbtn" data-sdo="${esc(p.empId)}">Open</button>`}</td></tr>`).join('')).join('')}</table></div>`;
    $$('[data-sdo]', out).forEach((b) => (b.onclick = () => { const x = staff.find((y) => String(y.empId || y.id).toUpperCase() === b.dataset.sdo); if (!x) return toast('Not in the app list.'); if (x.active === false && !x.leftOn) x.active = true, x._wasLeft = true; staffEditor(x, () => { $('#sdiff').click(); }); if (x._wasLeft) { const sel = $('.modal [data-k="active"]'); sel.value = '0'; sel.onchange(); toast('Enter the last working day and exit type, then Save.'); } }));
  });
  $('#newstaff').onclick = () => staffEditor(null, (x) => { staff.unshift(x); draw(); });
  $('#ssync').onclick = () => busy($('#ssync'), async () => {
    $('#ssyncout').textContent = 'Reading the Employee Master…';
    try { const r = await callScript({ action: 'staffSync' }); if (!r.ok) throw new Error(r.error || 'Could not sync'); toast(`Staff list updated: ${r.total} people (${r.added} new).`); paneLeave(); }
    catch (e) { $('#ssyncout').innerHTML = `<span class="err">${esc(e.message || niceError(e))}</span>`; }
  });
  $('#go').onclick = () => busy($('#go'), () => makeInvite({ role: $('#mr').value, staffRole: $('#mt').value.trim(), name: $('#mn').value.trim(), mobile: $('#mm').value, campus: $('#mc').value, email: $('#me').value.trim() }, $('#out')).catch((e) => toast(niceError(e))));
  let staff = [], users = {};
  const load = async () => {
    staff = STAFF_LIST = (await getDocs(collection(db, 'staff'))).docs.map((d) => ({ id: d.id, ...d.data() }));
    users = {};
    (await getDocs(query(collection(db, 'users'), where('role', 'in', STAFF_ROLES)))).docs.forEach((d) => { const u = d.data(); users[u.mobile] = { ...u, _id: d.id }; });
    // a login whose campus or access no longer matches the staff list is brought in line (Management only)
    if (myRole() === 'admin') { let n = 0; for (const x of staff) { if (users[x.mobile] && await syncLogin(x, users[x.mobile])) n++; } if (n) toast(`Updated ${n} login${n > 1 ? 's' : ''} to match the staff list.`); }
    staff.sort((a, b) => (a.active === false) - (b.active === false) || (a.campus || '').localeCompare(b.campus || '') || (a.name || '').localeCompare(b.name || ''));
  };
  let shown = [];
  const draw = () => {
    const q = $('#sq').value.trim().toLowerCase(), c = $('#sc').value, a = $('#sa').value, l = $('#sl').value;
    shown = staff.filter((x) => x.active !== false && (!c || x.campus === c) && (!a || (x.access || 'none') === a) && (!l || (l === 'yes') === !!users[x.mobile])
      && (!q || [x.name, x.empId, x.designation, x.mobile].join(' ').toLowerCase().includes(q)));
    const withLogin = staff.filter((x) => users[x.mobile]).length;
    $('#scnt').innerHTML = `<b>${shown.length}</b> shown · ${staff.filter((x) => x.active !== false).length} active staff · <b>${withLogin}</b> have a login`;
    $('#stbl').innerHTML = shown.length ? `<tr><th>ID</th><th>Name</th><th>Designation</th><th>Campus</th><th>Mobile</th><th>Access</th><th>Login</th></tr>` + shown.map((x) => {
      const u = users[x.mobile], acc = x.access || 'none', canSet = grant.includes(acc);
      return `<tr><td>${esc(x.empId || '')}</td><td><a href="#" data-ed="${esc(x.id)}"><b>${esc(x.name)}</b></a>${x.appMaster ? ' <span class="ref" title="Kept in the app – the Employee Master no longer changes this person">App</span>' : ''}</td><td class="small">${esc(x.designation || '')}</td><td>${campusName(x.campus)}</td><td>${x.mobile ? esc(x.mobile) : '<span class="err" style="margin:0">missing</span>'}</td>
        <td>${canSet ? `<select data-acc="${esc(x.id)}" style="width:auto;min-height:34px;padding:4px 8px">${grant.map((k) => `<option value="${k}" ${k === acc ? 'selected' : ''}>${ROLE_SHORT[k]}</option>`).join('')}</select>` : esc(ROLE_SHORT[acc])}</td>
        <td>${u ? `<span class="pill g">Has login${u.role !== acc && acc !== 'none' ? ' · update' : ''}</span>${myRole() === 'admin' ? ` <button class="linkbtn small" data-rpin="${esc(u._id || u.id || '')}">Reset PIN</button>` : ''}` : ''}${!u && x.invitedAt ? `<span class="small muted">Link emailed ${esc(dmy(x.invitedAt))}</span>` : ''}${acc !== 'none' && x.mobile && (!u || u.role !== acc) ? ` <button class="btn ghost small" data-inv="${esc(x.id)}">${u ? 'Update access' : x.invitedAt ? 'Email again' : 'Email login link'}</button>` : ''}${!x.email && !u && acc !== 'none' ? '<div class="small err" style="margin:0">no email</div>' : ''}<div data-o="${esc(x.id)}"></div></td></tr>`;
    }).join('') : '<tr><td class="muted">No staff yet. Import the Employee Master above.</td></tr>';
    $$('[data-acc]').forEach((el) => (el.onchange = async () => {
      const x = staff.find((y) => y.id === el.dataset.acc);
      try {
        await updateDoc(doc(db, 'staff', x.id), { access: el.value, updated: serverTimestamp() }); x.access = el.value; await syncLogin(x, users[x.mobile] || null); toast(`${x.name}: ${ROLE_LABEL[el.value]}`); draw();
        // new access and no login yet → the login link is emailed straight away
        if (el.value !== 'none' && x.mobile && !users[x.mobile] && !x.invitedAt && x.email) { const o = $(`[data-o="${x.id}"]`); if (o) await invStaff(x, o); }
      } catch (e) { toast(niceError(e)); }
    }));
    $$('[data-ed]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); staffEditor(staff.find((y) => y.id === a.dataset.ed), () => { draw(); }); }));
    $$('[data-inv]').forEach((b) => (b.onclick = () => busy(b, () => invStaff(staff.find((y) => y.id === b.dataset.inv), $(`[data-o="${b.dataset.inv}"]`)))));
  };
  const invStaff = async (x, out) => {
    try { await makeInvite({ role: x.access, staffRole: x.designation || '', name: x.name, mobile: x.mobile, campus: x.campus || 'BOTH', staffId: x.empId || x.id, email: x.email || '' }, out); x.invitedAt = new Date().toISOString(); }
    catch (e) { out.innerHTML = `<p class="err">${esc(niceError(e))}</p>`; }
  };
  $('#bulk').onclick = () => busy($('#bulk'), async () => {
    const todo = shown.filter((x) => (x.access || 'none') !== 'none' && x.mobile && !users[x.mobile] && !x.invitedAt);
    if (!todo.length) return toast('Everyone shown already has a login, or has "No login".');
    if (!await askConfirm(`Email login links to ${todo.length} people? (Only to their email address – not WhatsApp.)`)) return;
    $('#bout').innerHTML = `<div class="note" style="margin-top:10px"><b>Emailing login links…</b><div id="blist"></div></div>`;
    for (const x of todo) {
      const d = document.createElement('div'); d.className = 'bitem';
      d.innerHTML = `<b>${esc(x.name)}</b> · ${esc(ROLE_LABEL[x.access])} · ${esc(x.mobile)}<div></div>`;
      $('#blist').appendChild(d);
      await invStaff(x, d.lastElementChild);
    }
  });
  ['#sq', '#sc', '#sa', '#sl'].forEach((k) => ($(k).oninput = $(k).onchange = draw));
  $('#sf').onchange = async () => {
    const f = $('#sf').files[0]; if (!f) return;
    $('#sprev').innerHTML = '<p class="muted">Reading…</p>';
    try {
      const rows = (await readTable(f, 'Employee Master')).map((o) => ({
        empId: pick(o, 'employeeid', 'empid', 'id'), name: pick(o, 'employeename', 'name'), designation: pick(o, 'designation', 'jobtitle'),
        campus: campusCode(pick(o, 'campus')), department: pick(o, 'department'), mobile: mobile10(pick(o, 'mobilenumber', 'mobile', 'phone')),
        email: pick(o, 'officialemail', 'email'), active: !/inactive|left|no/i.test(pick(o, 'activestatus', 'active') || 'Active'), accessFile: pick(o, 'access'),
      })).filter((r) => r.name);
      if (!rows.length) throw new Error('No staff rows found. The first row must have headings like "Employee Name", "Designation", "Campus", "Mobile Number".');
      const bad = rows.filter((r) => r.active && r.mobile.length !== 10);
      const dup = Object.entries(rows.filter((r) => r.active && r.mobile).reduce((m, r) => ((m[r.mobile] = (m[r.mobile] || 0) + 1), m), {})).filter(([, n]) => n > 1).map(([m]) => m);
      const acc = {}; rows.filter((r) => r.active).forEach((r) => { const a = r.accessFile || accessFor(r.designation); acc[a] = (acc[a] || 0) + 1; });
      $('#sprev').innerHTML = `<div class="note" style="margin-top:10px"><b>${rows.length} people found</b> (${rows.filter((r) => r.active).length} active).<br>Suggested access: ${Object.entries(acc).map(([k, n]) => `${ROLE_LABEL[k] || k}: <b>${n}</b>`).join(' · ')}
        ${bad.length ? `<br><span class="err" style="margin:0">No valid mobile (${bad.length}): ${bad.map((r) => esc(r.name)).join(', ')} – fix in the Employee Master; they can't get a login until then.</span>` : ''}
        ${dup.length ? `<br><span class="err" style="margin:0">Same mobile for more than one person: ${dup.join(', ')}</span>` : ''}
        <div style="margin-top:10px"><button class="btn small" id="simp">Import ${rows.length} people</button></div></div>`;
      $('#simp').onclick = () => busy($('#simp'), async () => {
        const have = Object.fromEntries(staff.map((x) => [x.id, x]));
        for (let k = 0; k < rows.length; k += 400) {
          const b = writeBatch(db);
          rows.slice(k, k + 400).forEach((r) => {
            const id = (r.empId || r.mobile || r.name).replace(/[^\w-]/g, '_');
            const old = have[id], suggested = r.accessFile || accessFor(r.designation);
            const access = !r.active ? 'none' : old && old.access ? old.access : grant.includes(suggested) ? suggested : 'none';
            const { accessFile, ...rest } = r;
            b.set(doc(db, 'staff', id), { ...rest, access, updated: serverTimestamp() }, { merge: true });
          });
          await b.commit();
        }
        toast(`${rows.length} staff imported.`); $('#sprev').innerHTML = ''; $('#sf').value = '';
        await load(); draw();
      });
    } catch (e) { $('#sprev').innerHTML = `<p class="err">${esc(e.message || niceError(e))}</p>`; }
  };
  try { await load(); draw(); } catch (e) { $('#stbl').innerHTML = `<tr><td class="err">${esc(niceError(e))}</td></tr>`; }
}

const WA_KEYS = [['form', 'Enquiry form link', 'egs_enquiry_form'], ['invite', 'App login link', 'egs_app_account_ready'], ['paid', 'Payment received', 'egs_payment_received'],
  ['slot', 'Interaction Slot confirmed', 'egs_slot_confirmed'], ['offer', 'Admission offered', 'egs_admission_offered'], ['slotsOpen', 'Interaction Slots open', '(empty until approved)']];
function paneSettings() {
  const pane = $('#pane');
  const a = S.admission;
  const sample = (c) => `${a[c].prefix}${a.year}${'1'.padStart(Number(a[c].digits) || 4, '0')}`;
  pane.innerHTML = secureLoginCard() + `<div class="card" data-fold data-key="set-emails"><h2>Emails <span class="fsum">who gets the summaries and reports</span></h2>
    <p class="muted small" style="margin:0 0 8px">Single events (a parent signed in, a payment, a slot booked…) are no longer emailed one by one – they are in the bell 🔔. Urgent things (approvals) still come by email at once. Leave a box empty to use the default.</p>
    <label>Daily summary at 7 pm <span class="small muted">(default: you and both Admin Managers)</span></label><input id="nem1" placeholder="emails, separated by commas">
    <label>Weekly reports every Monday 8 am – admissions and school <span class="small muted">(default: you)</span></label><input id="nem2" placeholder="emails, separated by commas">
    <label>Monthly report on the 1st <span class="small muted">(default: you)</span></label><input id="nem3" placeholder="emails, separated by commas">
    <p class="small muted" style="margin:8px 0">The daily backup (Excel, about 9 pm) goes to you, both Admin Managers and the accountant.</p>
    <button class="btn small" id="nemsave">Save</button></div>
  <div class="card" data-fold="open"><h2>WhatsApp check</h2>
    <p class="muted small" style="margin:0 0 8px">Sends the enquiry-form WhatsApp to <b>your own</b> mobile through Gallabox and shows exactly what Gallabox answered. Use it whenever parents say they did not get a message.</p>
    <div class="row" style="gap:8px"><input id="wtm" placeholder="Your mobile (10 digits)" value="${esc(S.profile.mobile || '')}" style="width:200px"><button class="btn small" id="wtgo">Send a test to me</button></div>
    <div id="wtout" class="small" style="margin-top:8px"></div>
    <h3 style="margin:16px 0 4px;font-size:15px">WhatsApp messages – Gallabox template names</h3>
    <p class="muted small" style="margin:0 0 6px">Type the exact name of each approved template in Gallabox. Change a name here when you make a new version – no Script Properties, no code. Leave "Slots open" empty until Meta approves it.</p>
    <div class="grid2" id="wtpl">${WA_KEYS.map(([k, label, def]) => `<div><label>${esc(label)}</label><input data-wk="${k}" placeholder="${esc(def)}"></div>`).join('')}</div>
    <button class="btn small" id="wtsave" style="margin-top:8px">Save template names</button></div>
  <div class="card" data-fold><h2>Admission number format</h2>
    <p class="muted small" style="margin:0">New numbers only. Old students keep their numbers. A number is never reused.</p>
    <div class="grid2"><div><label>Year in the number</label><input id="ay" value="${esc(a.year)}" maxlength="4"></div><div></div>
    <div><label>Smart Campus short form</label><input id="sp" value="${esc(a.SMART.prefix)}"></div><div><label>Smart Campus digits</label><input id="sd" type="number" min="3" max="6" value="${esc(a.SMART.digits)}"></div>
    <div><label>Star Campus short form</label><input id="tp" value="${esc(a.STAR.prefix)}"></div><div><label>Star Campus digits</label><input id="td" type="number" min="3" max="6" value="${esc(a.STAR.digits)}"></div></div>
    <p class="small">First new numbers: <b>${esc(sample('SMART'))}</b> (Smart) · <b>${esc(sample('STAR'))}</b> (Star)</p>
    <button class="btn" id="sa">Save format</button></div>
    <div class="card" data-fold><h2>Names &amp; Terms</h2><p class="muted small" style="margin:0">Change a name here and it changes everywhere in the app.</p>
    <div class="scroll"><table><tr><th>Used for</th><th>Name shown</th></tr>${Object.keys(DEFAULT_NAMES).map((k) => `<tr><td class="muted">${esc(NAME_LABELS[k])}</td><td><input data-n="${k}" value="${esc(N(k))}"></td></tr>`).join('')}</table></div>
    <button class="btn" id="sn" style="margin-top:12px">Save names</button></div>
    <div class="card" data-fold><h2>Bring in old admissions data <span class="fsum">from the old Apps Script sheet</span></h2><p class="muted small" style="margin:0">Choose the file <b>EGS old admissions (for the app).json</b>, <b>EGS old recruitment and question bank (for the app).json</b> or <b>EGS walk-in register … (for the app).json</b> or <b>EGS old portal calls 16–17 Dec (for the app).json</b>. Leads, enquiries, every call and the old WhatsApp messages come in as one record per family (by mobile). Importing again updates the same families – nothing is doubled.</p>
    <input type="file" id="oldf" accept=".json" style="margin-top:10px"><div id="oldout"></div></div>
    <div class="card" data-fold><h2>Apps Script address (documents and payments)</h2><p class="muted small" style="margin:0">Paste the web app address of the Apps Script (it ends with <b>/exec</b>). Parents' documents are saved in your Google Drive folder "EGS Admission Documents", and online payments are checked through it.</p>
    <label for="uu">Upload address</label><input id="uu" value="${esc(S.app.uploadUrl || '')}" placeholder="https://script.google.com/macros/s/…/exec">
    <button class="btn" id="su" style="margin-top:12px">Save upload address</button></div>
    <div class="card" data-fold><h2>School details on the application form</h2><p class="muted small" style="margin:0">When the CBSE affiliation number comes, type it here. The Smart Campus application form will then show "Affiliated to CBSE, New Delhi, Affiliation No. …". Until then it shows "CBSE curriculum".</p>
    <div class="grid2"><div><label for="cbse">CBSE affiliation number</label><input id="cbse" value="${esc(S.app.cbseNo || '')}" placeholder="Leave empty until received"></div></div>
    <button class="btn" id="scb" style="margin-top:12px">Save</button></div>
    <div class="card" data-fold><h2>Age for each class</h2><p class="muted small" style="margin:0">Age on the cut-off date. Each class above LKG needs one more year; Pre-KG one year less. At the required age or above: no message. Between the two ages: can be considered – the parent sees a warning and must tick the undertaking (signed letter collected on the slot day). Below the lowest age: the parent cannot apply for that class (Management can approve a relaxation on the child's page).</p>
    <div class="grid2" style="margin-top:10px"><div><label for="agc">Cut-off date</label><input id="agc" type="date" value="${esc(ageCfg().cutoff)}"></div>
    <div><label>LKG – required age</label><div class="row" style="gap:6px"><select id="agy" style="width:auto">${[3, 4].map((y) => `<option ${Math.floor(ageCfg().lkgMonths / 12) === y ? 'selected' : ''}>${y}</option>`).join('')}</select><span class="small">years</span><select id="agm" style="width:auto">${Array.from({ length: 12 }, (_, i) => `<option ${ageCfg().lkgMonths % 12 === i ? 'selected' : ''}>${i}</option>`).join('')}</select><span class="small">months</span></div></div>
    <div><label>LKG – can be considered from (undertaking letter)</label><div class="row" style="gap:6px"><select id="aly" style="width:auto">${[3, 4].map((y) => `<option ${Math.floor(ageCfg().lkgMinMonths / 12) === y ? 'selected' : ''}>${y}</option>`).join('')}</select><span class="small">years</span><select id="alm" style="width:auto">${Array.from({ length: 12 }, (_, i) => `<option ${ageCfg().lkgMinMonths % 12 === i ? 'selected' : ''}>${i}</option>`).join('')}</select><span class="small">months</span></div></div></div>
    <label class="chk small" style="margin-top:8px"><input type="checkbox" id="agtn"> Show the Tamil Nadu ages next to it – <b>for checking only</b> (the app always follows NEP 2020)</label>
    <div class="small" id="agtab" style="margin-top:8px"></div>
    <button class="btn" id="sag" style="margin-top:12px">Save</button></div>
    <div class="card" data-fold><h2>Online payment (Cashfree)</h2><p class="muted small" style="margin:0">When on, parents pay by UPI, card or net banking on Cashfree's secure page, and the payment is recorded automatically. Needs the Apps Script address above and the Cashfree keys (box below).</p>
    <label class="chk" style="margin-top:10px"><input type="checkbox" id="cfon" ${S.app.cashfree ? 'checked' : ''}> Use Cashfree for parent payments</label>
    <label class="chk" style="margin-top:6px"><input type="checkbox" id="advoff" ${S.app.advOffline ? 'checked' : ''}> ₹10,000 Advance Enrolment Fee: pay at the campus office only (no online payment until Easy Split is ready)</label>
    <label class="chk"><input type="checkbox" id="waon" ${S.app.waAuto !== false ? 'checked' : ''}> Send WhatsApp messages automatically (login link, payment receipt, slot, admission offer)</label>
    <div class="grid2"><div><label for="mp">Minimum part payment (₹)</label><input id="mp" inputmode="numeric" value="${esc(String(S.app.minPart || 20000))}"></div></div>
    <button class="btn" id="scf" style="margin-top:12px">Save</button>
    ${S.profile.role === 'admin' ? `<div class="note" style="margin-top:16px"><b>Cashfree keys</b> <span class="muted small">– paste from Cashfree → Developers → API Keys. They go straight to the school server (not stored in the app) and are checked at once.</span>
    <div class="grid2" style="margin-top:8px"><div><label for="ckm">Mode</label><select id="ckm"><option value="production">Live (real payments)</option><option value="sandbox">Test (sandbox)</option></select></div>
    <div><label for="cki">App ID (x-client-id)</label><input id="cki" autocomplete="off" spellcheck="false" placeholder="leave empty to keep the saved one"></div>
    <div><label for="cks">Secret Key (x-client-secret)</label><input id="cks" type="password" autocomplete="new-password" spellcheck="false" placeholder="paste the Secret Key"></div><div></div>
    <div><label for="ckvs">Easy Split vendor ID – Smart Campus</label><input id="ckvs" autocomplete="off" spellcheck="false" placeholder="after Cashfree approves Easy Split"></div>
    <div><label for="ckvt">Easy Split vendor ID – Star Campus</label><input id="ckvt" autocomplete="off" spellcheck="false" placeholder="after Cashfree approves Easy Split"></div></div>
    <div class="row" style="gap:8px;margin-top:10px"><button class="btn" id="cksave">Save &amp; check keys</button><button class="btn ghost" id="ckcheck">Check saved keys</button></div><div id="ckout" style="margin-top:8px"></div></div>` : ''}</div>
    <div class="card" data-fold style="display:none"><h2>₹500 payment by UPI (backup)</h2><p class="muted small" style="margin:0">Until Cashfree is approved, parents pay the ${esc(N('appFee'))} by UPI at the end of the form and type the 12-digit reference (UTR). Leave empty to show "pay at the campus office".</p>
    <div class="grid2"><div><label for="us">Smart Campus UPI ID</label><input id="us" value="${esc(S.app.upiSmart || '')}" placeholder="e.g. egsmadhavaram@sbi"></div><div><label for="ut">Star Campus UPI ID</label><input id="ut" value="${esc(S.app.upiStar || '')}" placeholder="e.g. egsvillivakkam@sbi"></div>
    <div><label for="un">Name shown to the parent</label><input id="un" value="${esc(S.app.upiName || 'Elite Global School')}"></div></div>
    <button class="btn" id="sup" style="margin-top:12px">Save UPI details</button></div>
    <div class="card" data-fold style="display:none"><h2>${esc(N('slot'))}s</h2><p class="muted small" style="margin:0">Pick the date, the start and end time, and how many families can come. "+ Add a slot" copies the last slot to the next day (Sundays skipped). Parents see only future slots that still have places.</p>
    <div class="grid2"><div><b>Smart Campus</b><div id="slS" class="slotrows"></div><button class="btn ghost small" data-addslot="SMART">+ Add a slot</button></div>
    <div><b>Star Campus</b><div id="slT" class="slotrows"></div><button class="btn ghost small" data-addslot="STAR">+ Add a slot</button></div></div>
    <button class="btn" id="ssl" style="margin-top:12px">Save slots</button></div>
    <div class="card" data-fold><h2>Daily backup</h2><p class="muted small" style="margin:0">A copy of everything is saved in your Google Drive (folder "EGS Backups") every day by 4 pm. To switch it on, create a code, then follow the steps on the "EGS app code" page.</p>
    <button class="btn ghost" id="bk" style="margin-top:12px">Create backup code</button><div id="bkout"></div></div>`;
  getDoc(doc(db, 'settings', 'whatsapp')).then((d) => { const v = d.exists() ? d.data() : {}; $$('[data-wk]').forEach((i) => (i.value = v[i.dataset.wk] || '')); }).catch(() => {});
  $('#wtsave').onclick = () => busy($('#wtsave'), async () => {
    const v = {}; $$('[data-wk]').forEach((i) => { const t = i.value.trim(); if (t && !/^[a-z0-9_]+$/.test(t)) throw toast(`"${t}" – template names use only small letters, numbers and _`); v[i.dataset.wk] = t; });
    try { await setDoc(doc(db, 'settings', 'whatsapp'), { ...v, updated: serverTimestamp() }); toast('Saved. The server uses the new names within 5 minutes.'); } catch (e) { toast(niceError(e)); }
  });
  (async () => { try { const d = await getDoc(doc(db, 'settings', 'notify')); const v = d.exists() ? d.data() : {}; $('#nem1').value = (v.digest || []).join(', '); $('#nem2').value = (v.weekly || []).join(', '); $('#nem3').value = (v.monthly || []).join(', '); } catch (e) { /* none */ } })();
  $('#nemsave').onclick = () => busy($('#nemsave'), async () => {
    const list = (id) => $(id).value.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
    const bad = [...list('#nem1'), ...list('#nem2'), ...list('#nem3')].filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
    if (bad.length) return toast('Please check: ' + bad.join(', '));
    try { await setDoc(doc(db, 'settings', 'notify'), { digest: list('#nem1'), weekly: list('#nem2'), monthly: list('#nem3'), updated: serverTimestamp() }, { merge: true }); toast('Saved.'); } catch (e) { toast(niceError(e)); }
  });
  $('#wtgo').onclick = () => busy($('#wtgo'), async () => {
    $('#wtout').innerHTML = 'Asking Gallabox…';
    try {
      const r = await callScript({ action: 'waTest', mobile: mobile10($('#wtm').value) }, true);
      const plain = r.error ? r.error : r.gbOk ? `Gallabox <b>accepted</b> the message (code ${r.code}). If it does not arrive on your phone within a minute, the problem is inside Gallabox/Meta (account, 2FA, credits or the template) – open Gallabox → the conversation with your number to see why.`
        : `Gallabox <b>refused</b> the message (code ${r.code}).`;
      $('#wtout').innerHTML = `<div class="note">${plain}<br><span class="muted">Template: ${esc(r.template || '')} · Automatic WhatsApp: ${r.auto ? 'on' : 'OFF'} · Keys present: ${Object.entries(r.props || {}).map(([k, v]) => `${k.replace('GALLABOX_', '')} ${v ? '✓' : '✗'}`).join(', ')}</span>
        ${r.body ? `<pre style="white-space:pre-wrap;font-size:11px;background:#F6F7FB;padding:8px;border-radius:8px;margin-top:6px">${esc(r.body)}</pre>` : ''}
        ${(r.log || []).length ? `<details style="margin-top:6px"><summary>Last WhatsApp sends</summary><table style="font-size:11px">${r.log.map((x) => `<tr><td class="nowrap">${esc(dmyTime(x.at))}</td><td>…${esc(x.to)}</td><td>${esc(x.t)}</td><td>${x.ok ? '✓' : '✗'} ${esc(x.code)}</td><td>${esc(x.body)}</td></tr>`).join('')}</table></details>` : ''}</div>`;
    } catch (e) { $('#wtout').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; }
  });
  foldCards(pane); bindSecureLogin();
  $('#oldf').onchange = async () => {
    const f = $('#oldf').files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.kind === 'egs-old-recruit') {
        const parts = [['candidates', data.candidates], ['vacancies', data.vacancies], ['papers', data.papers], ['questions', data.questions]];
        $('#oldout').innerHTML = `<div class="note" style="margin-top:10px"><b>Recruitment and question bank:</b> ${parts.map(([k, v]) => `${(v || []).length} ${k}`).join(', ')}.<div style="margin-top:8px"><button class="btn small" id="oldgo">Import now</button></div><div id="oldprog" class="small muted"></div></div>`;
        $('#oldgo').onclick = () => busy($('#oldgo'), async () => {
          try {
            for (const [coll, list] of parts) {
              for (let k = 0; k < (list || []).length; k += 400) {
                const b = writeBatch(db);
                list.slice(k, k + 400).forEach(({ id, ...x }) => b.set(doc(db, coll, id), { ...x, importedAt: serverTimestamp() }, { merge: true }));
                await b.commit();
                $('#oldprog').textContent = `${coll}: ${Math.min(k + 400, list.length)} of ${list.length} saved…`;
              }
            }
            $('#oldprog').innerHTML = '<b>Done.</b> Open Recruitment → Vacancies & candidates.';
          } catch (e) { $('#oldprog').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; }
        });
        return;
      }
      if (data.kind === 'egs-old-topup' && Array.isArray(data.families)) {
        // Calls recorded in the old portal after the first copy (16–17 Dec). Adds the missing calls; updates the stage only
        // where nobody has recorded a newer call in the new app; never moves a family backwards from Enquiry / Visited / Applied.
        const fams = data.families, ADV = ['Enquiry', 'Visited', 'Applied'];
        $('#oldout').innerHTML = `<div class="note" style="margin-top:10px"><b>${fams.length} families</b> with calls or changes made in the old portal after the first copy (${fams.reduce((a, f) => a + f.newCalls.length, 0)} calls). Calls recorded in the new app are kept.<div style="margin-top:8px"><button class="btn small" id="oldgo">Bring them in now</button></div><div id="oldprog" class="small muted"></div></div>`;
        $('#oldgo').onclick = () => busy($('#oldgo'), async () => {
          let upd = 0, made = 0, calls = 0;
          try {
            for (const f of fams) {
              const ref = doc(db, 'leads', f.id), cur = await getDoc(ref);
              if (!cur.exists()) { await setDoc(ref, { ...f, newCalls: null, allCalls: null, calls: f.allCalls, callsMade: f.allCalls.length, lastOutcome: f.allCalls.length ? f.allCalls[f.allCalls.length - 1].outcome : '', imported: true, importedAt: serverTimestamp(), updated: serverTimestamp() }); made++; continue; }
              const c = cur.data(), have = new Set((c.calls || []).map((x) => `${x.at}|${x.by}|${x.outcome}`));
              const add = f.newCalls.filter((x) => !have.has(`${x.at}|${x.by}|${x.outcome}`));
              const all = [...(c.calls || []), ...add].sort((x, y) => String(x.at || '').localeCompare(String(y.at || '')));
              const appLast = (c.calls || []).reduce((m, x) => (String(x.at || '') > m ? String(x.at) : m), ''), oldLast = f.newCalls.reduce((m, x) => (x.at > m ? x.at : m), '');
              const ch = { calls: all, callsMade: all.length, updated: serverTimestamp() };
              if (all.length) ch.lastOutcome = all[all.length - 1].outcome || '';
              if (oldLast >= appLast && !(ADV.includes(c.stage) && !ADV.includes(f.stage)) && !c.appLogin) {
                ch.stage = f.stage; ch.reason = f.reason || ''; if (f.nextCall) ch.nextCall = f.nextCall; if (f.telecaller) ch.telecaller = f.telecaller;
              }
              await updateDoc(ref, ch); upd++; calls += add.length;
              $('#oldprog').textContent = `${upd + made} of ${fams.length} done…`;
            }
            $('#oldprog').innerHTML = `<b>Done.</b> ${upd} families updated, ${calls} calls added${made ? `, ${made} new families` : ''}.`;
          } catch (e) { $('#oldprog').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; }
        });
        return;
      }
      if (data.kind === 'egs-walkin-register' && Array.isArray(data.families)) {
        const fams = data.families;
        $('#oldout').innerHTML = `<div class="note" style="margin-top:10px"><b>${fams.length} walk-in families</b> from the register. New ones are added to Leads & calls as <b>Enquiry</b>; families already in the app keep their calls and get the register details added.<div style="margin-top:8px"><button class="btn small" id="oldgo">Import now</button></div><div id="oldprog" class="small muted"></div></div>`;
        $('#oldgo').onclick = () => busy($('#oldgo'), async () => {
          let added = 0, joined = 0;
          try {
            for (const f of fams) {
              const ref = doc(db, 'leads', f.mobile), cur = await getDoc(ref);
              const onlyEleven = f.children.length && f.children.every((k) => k.grade === 'Grade 11');
              if (cur.exists()) {
                const c = cur.data(), have = new Set((c.children || []).map((k) => `${k.name}|${k.grade}`));
                await updateDoc(ref, { children: [...(c.children || []), ...f.children.filter((k) => !have.has(`${k.name}|${k.grade}`))], remarks: [c.remarks, f.remarks].filter(Boolean).join(' | '),
                  walkIn: f.leadDate.slice(0, 10), parentName: c.parentName || f.parentName, area: c.area || f.area,
                  ...(['New', 'Not answered', 'Call back', 'Form sent', ''].includes(c.stage || '') && !onlyEleven ? { stage: 'Enquiry', nextCall: todayIso() } : {}), updated: serverTimestamp() });
                joined++;
              } else {
                await setDoc(ref, { ...f, leadNo: await nextNo('lead'), stage: onlyEleven ? 'Lost' : 'Enquiry', reason: onlyEleven ? 'Class not offered (Grade 11)' : '', callsMade: 0, calls: [], nextCall: todayIso(), walkIn: f.leadDate.slice(0, 10), importedAt: serverTimestamp(), updated: serverTimestamp() });
                added++;
              }
              $('#oldprog').textContent = `${added + joined} of ${fams.length} saved…`;
            }
            $('#oldprog').innerHTML = `<b>Done.</b> ${added} new, ${joined} already in the app (details added). Next: <b>Leads & calls</b> → stage <b>Enquiry</b> → <b>Give app login to all shown</b>, so each family gets the login link on WhatsApp and can start the application.`;
          } catch (e) { $('#oldprog').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; }
        });
        return;
      }
      if (data.kind !== 'egs-old-admissions' || !Array.isArray(data.families)) throw new Error('This is not one of the old-data files.');
      const fams = data.families;
      $('#oldout').innerHTML = `<div class="note" style="margin-top:10px"><b>${fams.length} families</b>, ${fams.reduce((a, x) => a + (x.calls || []).length, 0)} calls, ${fams.reduce((a, x) => a + (x.messages || []).length, 0)} messages.<div style="margin-top:8px"><button class="btn small" id="oldgo">Import now</button></div><div id="oldprog" class="small muted"></div></div>`;
      $('#oldgo').onclick = () => busy($('#oldgo'), async () => {
        try {
          for (let k = 0; k < fams.length; k += 100) {
            const b = writeBatch(db);
            fams.slice(k, k + 100).forEach(({ id, ...x }) => b.set(doc(db, 'leads', id), { ...x, importedAt: serverTimestamp() }, { merge: true }));
            await b.commit();
            $('#oldprog').textContent = `${Math.min(k + 100, fams.length)} of ${fams.length} saved…`;
          }
          $('#oldprog').innerHTML = '<b>Done.</b> Open the Dashboard and "Leads & calls" tabs.';
        } catch (e) { $('#oldprog').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; }
      });
    } catch (e) { $('#oldout').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  };
  $('#sa').onclick = () => busy($('#sa'), async () => {
    const v = { year: $('#ay').value.trim(), SMART: { prefix: $('#sp').value.trim().toUpperCase(), digits: Number($('#sd').value) }, STAR: { prefix: $('#tp').value.trim().toUpperCase(), digits: Number($('#td').value) } };
    if (!/^\d{2,4}$/.test(v.year) || !v.SMART.prefix || !v.STAR.prefix || v.SMART.prefix === v.STAR.prefix) return toast('Check the year and the two short forms (they must be different).');
    try { await setDoc(doc(db, 'settings', 'admission'), v); S.admission = v; toast('Format saved.'); paneSettings(); } catch (e) { toast(niceError(e)); }
  });
  $('#su').onclick = () => busy($('#su'), async () => {
    const u = $('#uu').value.trim();
    if (u && !/^https:\/\/script\.google\.com\/(a\/[\w.-]+\/)?macros\/s\/[\w-]+\/exec$/.test(u)) return toast('This does not look like an Apps Script web app address ending in /exec.');
    try { await setDoc(doc(db, 'settings', 'app'), { ...S.app, uploadUrl: u }); S.app.uploadUrl = u; toast('Saved.'); } catch (e) { toast(niceError(e)); }
  });
  $('#scb').onclick = () => busy($('#scb'), async () => {
    const v = { cbseNo: $('#cbse').value.trim() };
    try { await setDoc(doc(db, 'settings', 'app'), { ...S.app, ...v }); Object.assign(S.app, v); toast('Saved. Tell Claude to update the Terms page too.'); } catch (e) { toast(niceError(e)); }
  });
  const agTab = () => { const lm = Number($('#agy').value) * 12 + Number($('#agm').value), ll = Math.min(lm, Number($('#aly').value) * 12 + Number($('#alm').value)), cut = $('#agc').value || AGE_DEF.cutoff;
    const tnBorn = (m) => niceDay(new Date(Date.UTC(2027, 6 - m, 31 > new Date(Date.UTC(2027, 7 - m, 0)).getUTCDate() ? new Date(Date.UTC(2027, 7 - m, 0)).getUTCDate() : 31)).toISOString().slice(0, 10));
    const born = (m) => { const [Y, M, D] = cut.split('-').map(Number); return niceDay(new Date(Date.UTC(Y, M - 1 - m, D)).toISOString().slice(0, 10)); };
    const tn = $('#agtn') && $('#agtn').checked;
    $('#agtab').innerHTML = '<div class="scroll"><table><tr><th>Class</th><th>Required age (NEP 2020)</th><th>Born on or before</th><th>Considered with undertaking from</th><th>Born on or before</th>' + (tn ? '<th style="background:#FFF6DF">Tamil Nadu age – completed by 31 Jul 2027 (checking only)</th><th style="background:#FFF6DF">Born on or before</th>' : '') + '</tr>' + GRADES.map((g, i) => { const m = lm + (i - 1) * 12, n = ll + (i - 1) * 12; return `<tr><td>${g}</td><td>${ymTxt(m)}</td><td>${esc(born(m))}</td><td>${n < m ? ymTxt(n) : '–'}</td><td>${n < m ? esc(born(n)) : '–'}</td>${tn ? `<td style="background:#FFFBF0">${TN_AGE(g) === null ? '–' : ymTxt(TN_AGE(g))}</td><td style="background:#FFFBF0">${TN_AGE(g) === null ? '–' : esc(tnBorn(TN_AGE(g)))}</td>` : ''}</tr>`; }).join('') + '</table></div>' + (tn ? '<p class="small muted" style="margin:6px 0 0">Tamil Nadu (latest RTE admission notice): the child must have <b>completed</b> the age by <b>31 Jul</b> of the year – Pre-KG 3, LKG 4, UKG 5, Class 1 6 years. The NEP 2020 columns use your cut-off above. Shown only to compare – nothing in the app uses it.</p>' : ''); };
  if ($('#agtn')) { try { $('#agtn').checked = localStorage.getItem('egs_agtn') === '1'; } catch (e) { /* */ } $('#agtn').addEventListener('change', () => { try { localStorage.setItem('egs_agtn', $('#agtn').checked ? '1' : ''); } catch (e) { /* */ } agTab(); }); }
  if ($('#agy')) { ['agy', 'agm', 'aly', 'alm', 'agc'].forEach((id) => $('#' + id).addEventListener('change', agTab)); agTab();
    $('#sag').onclick = () => busy($('#sag'), async () => {
      const lm = Number($('#agy').value) * 12 + Number($('#agm').value); const v = { ageCutoff: $('#agc').value || AGE_DEF.cutoff, ageLkgMonths: lm, ageLkgMinMonths: Math.min(lm, Number($('#aly').value) * 12 + Number($('#alm').value)) };
      try { await setDoc(doc(db, 'settings', 'app'), { ...S.app, ...v }); await setDoc(doc(db, 'settings', 'age'), v); Object.assign(S.app, v); toast('Saved. The enquiry and application forms use it now.'); } catch (e) { toast(niceError(e)); }
    }); }
  $('#scf').onclick = () => busy($('#scf'), async () => {
    const v = { waAuto: $('#waon').checked, cashfree: $('#cfon').checked, advOffline: $('#advoff').checked, minPart: Number($('#mp').value.replace(/\D/g, '')) || 20000 };
    if (v.cashfree && !S.app.uploadUrl) return toast('First save the Apps Script address.');
    try { await setDoc(doc(db, 'settings', 'app'), { ...S.app, ...v }); Object.assign(S.app, v); toast('Saved.'); } catch (e) { toast(niceError(e)); }
  });
  const ckShow = (r) => { $('#ckout').innerHTML = `<div class="note" style="border-color:${r.accepted ? '#008a17' : '#B3261E'}"><b style="color:${r.accepted ? '#008a17' : '#B3261E'}">${r.accepted ? '✓ Keys accepted by Cashfree' : '✗ Cashfree did not accept these keys'}</b><br><span class="small">${esc(r.msg || '')}</span>${r.split ? `<br><span class="small"><b>Easy Split:</b> ${r.split.smart || r.split.star ? `Smart ${r.split.smart ? 'vendor ' + esc(r.split.smart) + ' ✓' : 'not set'} · Star ${r.split.star ? 'vendor ' + esc(r.split.star) + ' ✓' : 'not set'} – new payments are sent to each school's account` : 'not set yet – all payments settle to the main account, tagged Smart / Star in the app'}</span>` : ''}</div>`; };
  if ($('#cksave')) {
    $('#cksave').onclick = () => busy($('#cksave'), async () => {
      const clean = (v) => v.replace(/[\s\u00A0\u200B-\u200D\u2060\uFEFF"']/g, '');
      const mode = $('#ckm').value, id = clean($('#cki').value), sec = clean($('#cks').value);
      const vs = clean($('#ckvs').value), vt = clean($('#ckvt').value);
      if (!id && !sec && !vs && !vt) return toast('Paste the Secret Key (and the App ID if it changed), or the Easy Split vendor IDs.');
      if (sec && !(mode === 'production' ? /^cfsk_ma_prod_/ : /^cfsk_ma_test_/).test(sec)) return toast(mode === 'production' ? 'This is not a Live Secret Key – it should start with cfsk_ma_prod_' : 'This is not a Test Secret Key – it should start with cfsk_ma_test_');
      if (id && mode === 'sandbox' && !/^TEST/i.test(id)) return toast('A Test App ID starts with TEST.');
      if (id && mode === 'production' && /^TEST/i.test(id)) return toast('This is a Test App ID – choose Mode "Test", or paste the Live App ID.');
      $('#ckout').innerHTML = 'Saving and asking Cashfree…';
      try { const r = await callScript({ action: 'cfKeys', mode, appId: id, secret: sec, vendorSmart: vs, vendorStar: vt }); ['#cki', '#cks', '#ckvs', '#ckvt'].forEach((x) => ($(x).value = '')); ckShow(r); }
      catch (e) { $('#ckout').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; }
    });
    $('#ckcheck').onclick = () => busy($('#ckcheck'), async () => {
      $('#ckout').innerHTML = 'Asking Cashfree…';
      try { ckShow(await callScript({ action: 'cfKeys', check: true })); } catch (e) { $('#ckout').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; }
    });
  }
  $('#sup').onclick = () => busy($('#sup'), async () => {
    const ok = (u) => !u || /^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(u);
    const v = { upiSmart: $('#us').value.trim(), upiStar: $('#ut').value.trim(), upiName: $('#un').value.trim() || 'Elite Global School' };
    if (!ok(v.upiSmart) || !ok(v.upiStar)) return toast('A UPI ID looks like name@bank.');
    try { await setDoc(doc(db, 'settings', 'app'), { ...S.app, ...v }); Object.assign(S.app, v); toast('Saved.'); } catch (e) { toast(niceError(e)); }
  });
  // Interaction slots editor: date · from · to · places
  const t12 = (hm) => { if (!hm) return ''; let [h, m] = hm.split(':').map(Number); const ap = h < 12 ? 'am' : 'pm'; h = h % 12 || 12; return `${h}:${String(m).padStart(2, '0')} ${ap}`; };
  const t24 = (txt) => { const m = /(\d{1,2}):(\d{2})\s*(am|pm)/i.exec(txt || ''); if (!m) return ''; let h = Number(m[1]) % 12; if (/pm/i.test(m[3])) h += 12; return `${String(h).padStart(2, '0')}:${m[2]}`; };
  const slotRow = (x = {}) => { const [a, b] = String(x.time || '').split(/\s*[–-]\s*(?=\d)/);
    return `<div class="slotrow"><div><input type="date" class="sd" value="${esc(x.date || '')}"><div class="small muted sdw">${x.date ? esc(dmy(x.date)) : ''}</div></div>
      <input type="time" class="sa" value="${esc(t24(a) || '09:30')}" title="From"><span class="muted">to</span><input type="time" class="sb" value="${esc(t24(b) || '11:30')}" title="To">
      <input type="number" class="sc" min="1" value="${esc(x.cap || 15)}" title="Places"><span class="small muted">places</span><button class="linkbtn" data-rm title="Remove">✕</button></div>`; };
  const fillSlots = (box, list) => { box.innerHTML = list.map(slotRow).join(''); bindSlotRows(box); };
  const bindSlotRows = (box) => { $$('.slotrow', box).forEach((r) => { $('.sd', r).onchange = () => { $('.sdw', r).textContent = $('.sd', r).value ? dmy($('.sd', r).value) : ''; }; $('[data-rm]', r).onclick = () => r.remove(); }); };
  fillSlots($('#slS'), S.slots?.SMART || []); fillSlots($('#slT'), S.slots?.STAR || []);
  $$('[data-addslot]').forEach((b) => (b.onclick = () => {
    const box = b.dataset.addslot === 'STAR' ? $('#slT') : $('#slS'), rows = $$('.slotrow', box), last = rows[rows.length - 1];
    let date = todayIso(), a = '09:30', bb = '11:30', cap = 15;
    if (last) { const d = new Date(($('.sd', last).value || todayIso()) + 'T12:00:00Z'); do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() === 0); date = d.toISOString().slice(0, 10); a = $('.sa', last).value; bb = $('.sb', last).value; cap = $('.sc', last).value; }
    box.insertAdjacentHTML('beforeend', slotRow({ date, time: `${t12(a)} – ${t12(bb)}`, cap })); bindSlotRows(box);
  }));
  $('#ssl').onclick = () => busy($('#ssl'), async () => {
    const read = (box, c) => $$('.slotrow', box).map((r) => {
      const date = $('.sd', r).value, a = $('.sa', r).value, b = $('.sb', r).value, cap = Number($('.sc', r).value);
      if (!date || !a || !b || !(cap > 0)) throw new Error('Fill the date, times and places for every slot (or remove the empty one).');
      if (b <= a) throw new Error(`${dmy(date)}: the end time must be after the start time.`);
      const time = `${t12(a)} – ${t12(b)}`;
      return { id: `${c}_${date}_${time.replace(/\W+/g, '')}`, date, time, cap };
    }).sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time));
    try { const v = { SMART: read($('#slS'), 'SMART'), STAR: read($('#slT'), 'STAR') }; await setDoc(doc(db, 'settings', 'slots'), v); S.slots = v; toast('Slots saved.'); fillSlots($('#slS'), v.SMART); fillSlots($('#slT'), v.STAR); } catch (e) { toast(e.message || niceError(e)); }
  });

  $('#bk').onclick = () => busy($('#bk'), async () => {
    try {
      const tok = randomToken();
      await setDoc(doc(db, 'invites', tok), { role: 'backup', mobile: 'backup', name: 'Daily backup', used: false, created: serverTimestamp(), by: S.profile.id });
      $('#bkout').innerHTML = `<div class="note" style="margin-top:10px"><b>Backup code</b> (use once, then it stops working):<div class="row" style="margin-top:6px"><input readonly value="${tok}" id="bkc" class="grow"><button class="btn small" id="bkcp">Copy</button></div>In Apps Script: Project Settings → Script Properties → add <b>BACKUP_CODE</b> with this code → Save → run <b>setupBackup</b>.</div>`;
      $('#bkcp').onclick = () => { navigator.clipboard.writeText(tok); toast('Copied.'); };
    } catch (e) { toast(niceError(e)); }
  });
  $('#sn').onclick = () => busy($('#sn'), async () => {
    const v = Object.fromEntries($$('[data-n]').map((i) => [i.dataset.n, i.value.trim() || DEFAULT_NAMES[i.dataset.n]]));
    try { await setDoc(doc(db, 'settings', 'names'), v); S.names = { ...DEFAULT_NAMES, ...v }; toast('Names saved.'); } catch (e) { toast(niceError(e)); }
  });
}

// =====================================================================
// Admissions: public enquiry form, parent application form, office view
// =====================================================================
const COMMUNITIES = ['General', 'OBC', 'BC', 'MBC', 'SC', 'ST', 'Other'];
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Not known'];
const DOCS = ["Child's birth certificate", "Child's Aadhaar card", "Father's and mother's Aadhaar card", 'Recent passport-size photo of the child', 'Transfer Certificate from the previous school (Grade 1 and above)', 'Last report card or progress report', 'Community certificate (if applicable)', 'Address proof (EB bill or rental agreement)'];
const opt = (list, v) => list.map((o) => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('');
const fld = (id, label, v = '', extra = '') => `<div><label for="${id}">${label}</label><input id="${id}" value="${esc(v)}" ${extra}></div>`;
const sel = (id, label, list, v = '', extra = '') => `<div><label for="${id}">${label}</label><select id="${id}" ${extra}><option value="">Select</option>${opt(list, v)}</select></div>`;

// ---------- public enquiry form (no login) ----------
const seg = (name, opts, v = '') => `<div class="seg">${opts.map((o) => `<label><input type="radio" name="${name}" value="${esc(o)}" ${o === v ? 'checked' : ''}>${esc(o)}</label>`).join('')}</div>`;
const radio = (name) => (document.querySelector(`input[name="${name}"]:checked`) || {}).value || '';
const gradeOpts = (campus, v) => opt(GRADES_FOR[campus] || GRADES, v);
function enqChild(i) {
  return `<div class="kid" data-k="${i}"><b style="color:var(--navy)">Child ${i + 1}</b><div class="grid2">
    <div><label>Child's name</label><input data-f="name"></div>
    <div><label>Gender</label><select data-f="gender"><option value="">Select</option><option>Male</option><option>Female</option></select></div>
    <div><label>Date of birth</label><input data-f="dob" type="date"></div>
    <div><label>Campus</label><select data-f="campus" data-campus>${Object.entries(CAMPUSES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
    <div><label>Class for admission (2027–28)</label><select data-f="grade">${gradeOpts('SMART')}</select></div>
    <div><label>Current school (if any)</label><input data-f="currentSchool"></div>
  </div><div class="small agechk" style="margin-top:6px"></div></div>`;
}
function bindAgeNotes(root = document) {
  $$('.kid[data-k]', root).forEach((kd) => {
    const f = (n) => kd.querySelector(`[data-f="${n}"]`);
    const go = () => { const r = ageCheck(f('dob').value, f('grade').value), el = kd.querySelector('.agechk'); el.innerHTML = r ? ageLine(r, f('name').value.trim() || 'Your child', f('grade').value) + (r.ok ? '' : ' You can still send this enquiry – the school will call you.') : ''; el.style.color = r && !r.ok && !r.fits ? '#B3261E' : r && r.warn ? '#8A5300' : r ? '#0B7A1F' : ''; };
    ['dob', 'grade', 'name', 'campus'].forEach((n) => f(n) && f(n).addEventListener('change', go));
  });
}
function bindCampusGrade(root = document) {
  bindAgeNotes(root);
  $$('[data-campus]', root).forEach((c) => (c.onchange = () => { const g = c.closest('.kid').querySelector('[data-f="grade"]'); g.innerHTML = gradeOpts(c.value, g.value); }));
}
function viewEnquiryForm() {
  if (!S.app) S.app = {};
  getDoc(doc(db, 'settings', 'age')).then((d) => { if (d.exists()) Object.assign(S.app, d.data()); }).catch(() => {});
  const done = (msg) => render(loginShell('Thank <span>you</span>', 'We have received your enquiry.', `<p>${msg}</p><p class="small muted">Admissions: Smart Campus +91 96777 92342 · Star Campus +91 94980 70404 · info@eliteglobalschools.com</p>`));
  const sec = (n, t) => `<h2><span class="n">${n}</span>${t}</h2>`;
  render(`<div class="wrap">${heroHtml('Admission enquiry', 'Tell us about your child and our admissions team will call you within one working day.', 'Admissions open · 2027–28', campusChips())}<div class="body">
    <section class="card">${sec(1, 'About you')}
      <label style="margin-top:0">You are the child's</label>${seg('relation', ['Father', 'Mother', 'Guardian'])}
      <div class="grid2">${fld('pn', 'Your name')}${fld('pm', 'WhatsApp number', '', 'type="tel" inputmode="numeric" maxlength="14"')}
      ${fld('p2', 'Other mobile number <span class="muted" style="font-weight:400">(optional)</span>', '', 'type="tel" inputmode="numeric" maxlength="14"')}${fld('pe', 'Email <span class="muted" style="font-weight:400">(optional)</span>', '', 'type="email"')}</div></section>
    <section class="card">${sec(2, 'About your child')}
      <div id="kids">${enqChild(0)}</div>
      <button class="btn ghost small" id="more" style="margin-top:12px">+ Add another child applying</button>
      <label>Brother or sister already studying with us?</label>${seg('sibling', ['Yes', 'No'], 'No')}
      <div id="sibBox" class="kid" style="display:none"><b style="color:var(--navy)">Brother or sister in our school</b>
        <p class="small muted" style="margin:4px 0 0">Own brother or sister only (same parents), not cousins.</p>
        <div class="grid2">${fld('sn', 'Their name')}${sel('sg', 'Class now', GRADES)}
        <div><label for="sc">Campus</label><select id="sc">${Object.entries(CAMPUSES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>${fld('sa', 'Admission number <span class="muted" style="font-weight:400">(if known)</span>')}</div>
        <label style="display:flex;gap:10px;align-items:flex-start;font-weight:500"><input id="sown" type="checkbox" style="width:20px;height:20px;min-height:20px;margin-top:2px;flex-shrink:0"> I confirm this is the child's own brother or sister.</label></div></section>
    <section class="card">${sec(3, 'School transport')}
      <label style="margin-top:0">Do you need the school van or bus?</label>${seg('transport', ['Yes', 'No', 'Not sure'], 'Not sure')}
      <div id="busBox" style="display:none"><div class="grid2">${fld('pa', 'Your area')}${sel('tt', 'Needed for', ['Morning and evening', 'Morning only', 'Evening only'])}</div>
      ${fld('lm', 'Nearby landmark <span class="muted" style="font-weight:400">(optional)</span>')}
      <p class="small muted" style="margin:8px 0 0">The full home address is asked in the application form later.</p></div></section>
    <section class="card">${sec(4, 'Your visit')}
      <div class="grid2">${sel('src', 'How did you hear about us?', SOURCES)}${sel('vp', 'Best time to visit', ['Any day', 'Weekday morning', 'Weekday afternoon', 'Saturday'])}</div>
      <div id="refBox" style="display:none">${fld('rb', 'Referring parent – name or referral code <span class="muted" style="font-weight:400">(optional)</span>')}</div>
      <label for="msg">Message or question <span class="muted" style="font-weight:400">(optional)</span></label><textarea id="msg"></textarea></section>
    <section class="card"><label style="display:flex;gap:10px;align-items:flex-start;font-weight:500;margin:0"><input id="ok" type="checkbox" style="width:20px;height:20px;min-height:20px;margin-top:2px;flex-shrink:0"> I agree to receive admission updates from Elite Global School on WhatsApp, SMS and email.</label>
      <button class="btn block" id="go" style="margin-top:14px">Send enquiry</button><div class="err" id="err"></div>
      <p class="small muted" style="text-align:center;margin:6px 0 0">Admissions: Smart Campus +91 96777 92342 · Star Campus +91 94980 70404 · info@eliteglobalschools.com</p></section>
  </div><div class="foot">Elite Global School is run by V.M. Yoosuf Educational &amp; Charitable Trust.<br>${POLICY_LINKS}</div></div>`);
  bindCampusGrade();
  let n = 1;
  $('#more').onclick = () => { if (n < 5) { $('#kids').insertAdjacentHTML('beforeend', enqChild(n++)); bindCampusGrade(); } };
  $$('input[name="sibling"]').forEach((r) => (r.onchange = () => { $('#sibBox').style.display = radio('sibling') === 'Yes' ? 'block' : 'none'; }));
  $$('input[name="transport"]').forEach((r) => (r.onchange = () => { $('#busBox').style.display = radio('transport') === 'Yes' ? 'block' : 'none'; }));
  $('#src').onchange = () => { $('#refBox').style.display = /referral/i.test($('#src').value) ? 'block' : 'none'; };
  { const rc = params.get('ref'); if (rc) { $('#src').value = 'Friend or parent referral'; $('#refBox').style.display = 'block'; $('#rb').value = 'Code ' + rc.slice(0, 20); } }
  $('#go').onclick = () => busy($('#go'), async () => {
    const m = mobile10($('#pm').value), pn = $('#pn').value.trim();
    const kids = $$('#kids .kid').map((k) => Object.fromEntries($$('[data-f]', k).map((i) => [i.dataset.f, i.value.trim().slice(0, 80)]))).filter((k) => k.name);
    if (!pn || m.length !== 10) return ($('#err').textContent = 'Please enter your name and 10-digit WhatsApp number.');
    if (!kids.length) return ($('#err').textContent = "Please enter at least one child's name.");
    if (radio('transport') === 'Yes' && !$('#pa').value.trim()) return ($('#err').textContent = 'For school transport, please give your area.');
    if (radio('sibling') === 'Yes' && (!$('#sn').value.trim() || !$('#sg').value)) return ($('#err').textContent = "Please give the brother or sister's name and class.");
    if (radio('sibling') === 'Yes' && !$('#sown').checked) return ($('#err').textContent = 'Please confirm it is their own brother or sister.');
    if (!$('#ok').checked) return ($('#err').textContent = 'Please tick the box to receive updates.');
    const t = (id, max = 200) => ($('#' + id).value || '').trim().slice(0, max);
    try {
      await setDoc(doc(collection(db, 'enquiries')), {
        parentName: pn.slice(0, 80), relation: radio('relation'), mobile: m, phone2: mobile10($('#p2').value), email: t('pe', 100), children: kids.slice(0, 5),
        sibling: radio('sibling'), ...(radio('sibling') === 'Yes' ? { siblingName: t('sn', 80), siblingClass: t('sg', 20), siblingCampus: t('sc', 10), siblingAdmNo: t('sa', 20) } : {}),
        transport: radio('transport'), ...(radio('transport') === 'Yes' ? { transportType: t('tt', 40), area: t('pa', 100), landmark: t('lm', 100) } : {}),
        heardFrom: t('src', 60), referredBy: t('rb', 80), visitPref: t('vp', 40), message: t('msg', 500),
        source: params.get('src') || 'Online form', status: 'new', created: serverTimestamp()
      });
      done(`Dear ${esc(pn)}, thank you for your enquiry. <b>In a few minutes you will receive a WhatsApp message from Elite Global School (94980 70404) with your parent login link.</b> Open it, set a 4-digit PIN, and fill in the application form for your child. Our admissions team will also call you.`);
    } catch (e) { $('#err').textContent = niceError(e); }
  });
  try { const pm = new URLSearchParams(location.search).get('m'); if (pm && /^\d{10}$/.test(pm) && $('#pm')) $('#pm').value = pm; } catch (e) {}
}

// ---------- office: new enquiries ----------
// Frozen filter bar (with a Hide / Show filters switch) and frozen column headings under it
function freezeBar(root) {
  const f = $('.card.filters', root); if (!f) return;
  const set = () => document.documentElement.style.setProperty('--filth', f.offsetHeight + 'px');
  const t = document.createElement('button'); t.className = 'ftog'; t.type = 'button';
  const label = () => (t.innerHTML = f.classList.contains('min') ? 'Show filters ▾' : 'Hide filters ▴');
  const saved = localStorage.getItem('egs_fmin');
  if (saved === '1' || (saved === null && innerWidth < 600)) f.classList.add('min');   // phones: filters start hidden
  t.onclick = () => { f.classList.toggle('min'); localStorage.setItem('egs_fmin', f.classList.contains('min') ? '1' : '0'); label(); set(); };
  label(); f.prepend(t);
  try { new ResizeObserver(set).observe(f); } catch (e) {}
  set();
}
// Page-by-page lists: 50 or 100 rows a page, controls at the top
function pagerHtml(id) {
  return `<div class="pager" id="${id}"><select data-ps style="width:auto">${[50, 100].map((n) => `<option value="${n}">${n} rows</option>`).join('')}</select>
    <button class="btn ghost small" data-pv title="Previous page">‹</button><span data-pi class="small"></span><button class="btn ghost small" data-pn title="Next page">›</button></div>`;
}
function pager(id, redraw) {
  let page = 0, size = Number(localStorage.getItem('egs_ps') || 50), total = 0;
  const el = () => $('#' + id);
  const pages = () => Math.max(1, Math.ceil(total / size));
  const sync = () => {
    const e = el(); if (!e) return;
    $('[data-ps]', e).value = String(size);
    $('[data-pi]', e).innerHTML = `Page <b>${page + 1}</b> of ${pages()}`;
    $('[data-pv]', e).disabled = page <= 0; $('[data-pn]', e).disabled = page >= pages() - 1;
  };
  setTimeout(() => {
    const e = el(); if (!e) return;
    $('[data-ps]', e).onchange = (ev) => { size = Number(ev.target.value); localStorage.setItem('egs_ps', size); page = 0; redraw(); };
    $('[data-pv]', e).onclick = () => { if (page > 0) { page--; redraw(); } };
    $('[data-pn]', e).onclick = () => { if (page < pages() - 1) { page++; redraw(); } };
  });
  return {
    reset() { page = 0; },
    slice(rows) { total = rows.length; if (page > pages() - 1) page = pages() - 1; sync(); return rows.slice(page * size, page * size + size); },
  };
}

// ---------- Leads & calls (Meta ads, register, phone) – includes everything brought over from the old admissions sheet ----------
const OUTCOMES = [
  ['Interested – send form link', 'Form sent'], ['Interested – make enquiry now', 'Enquiry'], ['Call back later', 'Call back'], ['Not answered', 'Not answered'],
  ['Not interested', 'Lost', 'Not interested'], ['Out of area', 'Lost', 'Out of area'], ['Chose another school', 'Lost', 'Chose another school'],
  ['Fees too high', 'Lost', 'Fees too high'], ['Junk / wrong number', 'Junk', 'Wrong number / junk'],
];
const STAGES = ['New', 'Not answered', 'Call back', 'Form sent', 'Enquiry', 'Visited', 'Applied', 'Lost', 'Junk'];
const STAGE_PILL = { New: '', 'Not answered': 'y', 'Call back': 'y', 'Form sent': 'g', Enquiry: 'g', Visited: 'g', Applied: 'g', Lost: 'r', Junk: 'r' };
const todayIso = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const shortDay = (iso) => dmy(iso);
async function loadLeads() { return cachedList('leads', async () => (await getDocs(query(collection(db, 'leads'), limit(10000)))).docs.map((d) => ({ id: d.id, ...d.data() }))); }
async function paneLeads() {
  const pane = $('#pane');
  pane.innerHTML = '<div class="card muted">Loading…</div>';
  let all = [];
  await healLeadStages();
  try { all = await loadLeads(); } catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  const camp = myCampus();
  if (camp !== 'BOTH') all = all.filter((l) => !l.campus || l.campus === camp);
  const callers = [...new Set(all.map((l) => l.telecaller).filter(Boolean))].sort();
  const sources = [...new Set(all.map((l) => l.source).filter(Boolean))].sort();
  const years = [...new Set(all.map((l) => l.year).filter(Boolean))].sort().reverse();
  pane.innerHTML = `<div class="card filters"><div class="row"><input id="lq" class="grow" style="min-width:220px" placeholder="Search name, mobile, child, area or LD / ENQ no.">
    <select id="ls" style="width:auto"><option value="">All stages</option><option value="due">Due for a call today</option>${STAGES.map((x) => `<option>${x}</option>`).join('')}</select>
    <select id="lc" style="width:auto"><option value="">Any campus</option><option value="SMART">Smart</option><option value="STAR">Star</option><option value="-">Not decided</option></select>
    <select id="lt" style="width:auto"><option value="">All callers</option>${callers.map((x) => `<option>${esc(x)}</option>`).join('')}</select>
    <select id="lo" style="width:auto"><option value="">All sources</option>${sources.map((x) => `<option>${esc(x)}</option>`).join('')}</select>
    <select id="lsort" style="width:auto" title="Sort">${[['new', 'Newest first'], ['old', 'Oldest first'], ['next', 'Next call date'], ['calls', 'Most calls'], ['few', 'Fewest calls'], ['name', 'Parent name A–Z'], ['stage', 'Stage']].map(([k, l]) => `<option value="${k}">Sort: ${l}</option>`).join('')}</select>
    <select id="ly" style="width:auto">${years.length ? '' : '<option value="">All years</option>'}${years.map((y) => `<option>${y}</option>`).join('')}<option value="">All years</option></select></div>
    <div class="row pagerrow" style="margin-top:10px;align-items:center">${pagerHtml('lp')}<button class="btn ghost small" id="ladd">+ Add a lead</button><button class="btn ghost small" id="ldl">Download</button><button class="btn ghost small" id="lform" title="Copy the online enquiry form link">Enquiry form link</button>${myRole() === 'calldesk' ? '' : '<button class="btn small" id="lbulk">Give app login to Enquiry families</button>'}</div>
    <div id="lcnt" class="small muted" style="margin-top:8px"></div><div id="laddbox"></div></div>
    <div class="card"><div class="scroll freeze"><table class="stu" id="ll"></table></div></div>`;
  freezeBar(pane);
  let rows = [];
  const pg = pager('lp', () => drawPage());
  const draw = () => { pg.reset(); drawPage(); };
  const drawPage = () => {
    const q = $('#lq').value.trim().toLowerCase(), st = $('#ls').value, c = $('#lc').value, t = $('#lt').value, o = $('#lo').value, y = $('#ly').value, td = todayIso();
    rows = all.filter((l) => (!st || (st === 'due' ? l.nextCall && l.nextCall <= td && !['Lost', 'Junk', 'Applied'].includes(l.stage) : l.stage === st))
      && (!c || (c === '-' ? !l.campus : l.campus === c)) && (!t || l.telecaller === t) && (!o || l.source === o) && (!y || l.year === y)
      && (!q || [l.parentName, l.mobile, l.area, leadNoOf(l), enqNoOf(l), ...(l.children || []).map((k) => k.name)].join(' ').toLowerCase().includes(q)));
    const so = st === 'due' && $('#lsort').value === 'new' ? 'next' : $('#lsort').value;
    const SORT = { new: (a, b) => (b.leadDate || '').localeCompare(a.leadDate || ''), old: (a, b) => (a.leadDate || '').localeCompare(b.leadDate || ''),
      next: (a, b) => (a.nextCall || '9999').localeCompare(b.nextCall || '9999'), calls: (a, b) => (b.callsMade || 0) - (a.callsMade || 0), few: (a, b) => (a.callsMade || 0) - (b.callsMade || 0),
      name: (a, b) => (a.parentName || '').localeCompare(b.parentName || ''), stage: (a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || (b.leadDate || '').localeCompare(a.leadDate || '') };
    rows.sort(SORT[so] || SORT.new);
    const by = {}; rows.forEach((l) => (by[l.stage] = (by[l.stage] || 0) + 1));
    $('#lcnt').innerHTML = `<b>${rows.length}</b> families · ${STAGES.filter((x) => by[x]).map((x) => `${x}: <b>${by[x]}</b>`).join(' · ')}`;
    const shown = pg.slice(rows);
    $('#ll').innerHTML = rows.length ? `<tr><th>No.</th><th>Date</th><th>Parent</th><th>Mobile</th><th>Child · class</th><th>Area</th><th>Source</th><th>Calls</th><th>Next call</th><th>Stage</th></tr>` + shown.map((l) => `<tr data-id="${esc(l.id)}">
      <td class="small nowrap">${esc(leadNoOf(l))}${enqNoOf(l) ? `<br><span class="muted">${esc(enqNoOf(l))}</span>` : ''}</td><td class="nowrap">${esc(shortDay(l.leadDate))}</td><td><b>${esc(l.parentName || '–')}</b></td><td>${esc(l.mobile)}</td><td class="small">${(l.children || []).map((k) => `${esc(k.name || '?')} · ${esc(k.grade || '')}`).join('<br>')}</td>
      <td class="small">${esc(l.area || '')}</td><td class="small">${esc(l.source || '')}</td><td>${l.callsMade || 0}</td><td>${l.nextCall && !['Lost', 'Junk'].includes(l.stage) ? `<span class="${l.nextCall <= td ? 'err' : ''}" style="margin:0">${esc(shortDay(l.nextCall))}</span>` : ''}</td>
      <td><span class="pill ${STAGE_PILL[l.stage] || ''}">${esc(l.stage)}</span>${l.reason ? `<div class="small muted">${esc(l.reason)}</div>` : ''}</td></tr>`).join('')
      : '<tr><td class="muted">No leads match.</td></tr>';
    $$('#ll tr[data-id]').forEach((el) => (el.onclick = () => leadDetail(all.find((x) => x.id === el.dataset.id), () => { draw(); })));
    window.scrollTo({ top: 0 });
  };
  if (myRole() === 'calldesk' && callers.includes(S.profile.name)) $('#lt').value = S.profile.name;
  ['#lq', '#ls', '#lc', '#lt', '#lo', '#ly', '#lsort'].forEach((k) => ($(k).oninput = $(k).onchange = draw));
  $('#lform').onclick = () => navigator.clipboard.writeText(appLink('form=enquiry')).then(() => toast('Enquiry form link copied.'));
  if ($('#lbulk') && myRole() !== 'calldesk') $('#lbulk').onclick = () => busy($('#lbulk'), async () => {
    const todo = all.filter((l) => ['Enquiry', 'Visited'].includes(l.stage) && !l.appLogin && l.mobile);
    if (!todo.length) return toast('Every Enquiry family already has an app login.');
    if (!await askConfirm(`Create parent logins for ${todo.length} Enquiry families and send each one the login link on WhatsApp?`)) return;
    $('#laddbox').innerHTML = `<div class="note" style="margin-top:10px"><b>Giving app logins…</b> <span id="bprog"></span><div id="blist"></div></div>`;
    let n = 0;
    for (const l of todo) {
      const d = document.createElement('div'); d.className = 'bitem'; d.innerHTML = `<b>${esc(l.parentName || l.mobile)}</b> · ${esc(l.mobile)}<div></div>`;
      $('#blist').appendChild(d);
      try { await giveAppLogin(l, d.lastElementChild); n++; } catch (e) { d.lastElementChild.innerHTML = `<span class="err">${esc(niceError(e))}</span>`; }
      $('#bprog').textContent = `${n} of ${todo.length}`;
    }
    $('#bprog').innerHTML = `<b>${n} done.</b> With WhatsApp switched on, each parent gets the login link automatically; you can also press "Send on WhatsApp" next to any name.`;
    drawPage();
  });
  $('#ldl').onclick = () => downloadCsv(`EGS leads ${todayIso()}.csv`, [['Lead No.', 'Enquiry No.', 'Date', 'Parent', 'Mobile', 'Children', 'Area', 'Campus', 'Source', 'Campaign', 'Caller', 'Calls', 'Last outcome', 'Next call', 'Stage', 'Reason', 'Remarks'],
    ...rows.map((l) => [leadNoOf(l), enqNoOf(l), l.leadDate?.slice(0, 10), l.parentName, l.mobile, (l.children || []).map((k) => `${k.name} (${k.grade})`).join('; '), l.area, l.campus, l.source, l.campaign, l.telecaller, l.callsMade, l.lastOutcome, l.nextCall, l.stage, l.reason, l.remarks])]);
  $('#ladd').onclick = () => {
    $('#laddbox').innerHTML = `<div class="grid2" style="margin-top:10px">${fld('nn', 'Parent name')}${fld('nm', 'WhatsApp number', '', 'type="tel" inputmode="numeric" maxlength="14"')}${fld('nk', 'Child name')}<div><label for="ng">Class</label><select id="ng">${opt(GRADES, '')}</select></div>${fld('na', 'Area')}<div><label for="no">Source</label><select id="no">${opt(['Meta ads', 'Phone call', 'Walk-in', 'Handwritten register', 'Referral', 'Banner / flyer', 'Other'], 'Phone call')}</select></div></div><button class="btn small" id="nsave" style="margin-top:10px">Save lead</button>`;
    $('#nsave').onclick = () => busy($('#nsave'), async () => {
      const m = mobile10($('#nm').value);
      if (m.length !== 10) return toast('Enter a 10-digit mobile number.');
      if (all.some((l) => l.mobile === m)) { toast('This number is already a lead – opening it.'); return leadDetail(all.find((l) => l.mobile === m), draw); }
      const leadNo = await nextNo('lead');
      const l = { leadNo, ids: [leadNo], mobile: m, parentName: $('#nn').value.trim(), children: [{ name: $('#nk').value.trim(), grade: $('#ng').value }], area: $('#na').value.trim(), source: $('#no').value, leadDate: new Date().toISOString().slice(0, 19), year: admYear(todayIso()), stage: 'New', callsMade: 0, calls: [], telecaller: S.profile.name || '', created: serverTimestamp() };
      try { await setDoc(doc(db, 'leads', m), l); all.unshift({ id: m, ...l }); $('#laddbox').innerHTML = ''; toast('Lead saved.'); draw(); } catch (e) { toast(niceError(e)); }
    });
  };
  draw();
}
// Lead and enquiry numbers. Old sheet: LD-00001…, ENQ-0001…  New in this app: LD-50001…, ENQ-5001… (so they never clash)
const leadNoOf = (l) => l?.leadNo || (l?.ids || []).find((i) => /^LD-/.test(i)) || '';
const enqNoOf = (l) => l?.enquiry?.no || (/^ENQ-/.test(l?.enquiry?.id || '') ? l.enquiry.id : '') || (l?.ids || []).find((i) => /^ENQ-/.test(i)) || '';
async function nextNo(kind) {
  const ref = doc(db, 'counters', `${kind}-no`);
  const n = await runTransaction(db, async (tx) => { const c = await tx.get(ref); const v = (c.exists() ? c.data().n || 0 : 0) + 1; tx.set(ref, { n: v }); return v; });
  return kind === 'lead' ? `LD-${50000 + n}` : `ENQ-${5000 + n}`;
}
const refsHtml = (l) => [leadNoOf(l), enqNoOf(l)].filter(Boolean).map((x) => `<span class="ref">${esc(x)}</span>`).join(' ');
// Lead → family + children + parent login link (the link goes on WhatsApp automatically when WhatsApp is on)
async function giveAppLogin(l, out) {
  const m = mobile10(l.mobile);
  if (m.length !== 10) throw new Error('No valid mobile number.');
  const e = l.enquiry || {};
  const existing = (await getDocs(query(collection(db, 'students'), where('familyId', '==', m)))).docs.map((d) => nameKey(d.data().name));
  let kids = (l.children || []).filter((k) => k.name && k.name !== '?');
  if (!kids.length) { const gs = [...new Set((l.children || []).map((k) => k.grade).filter((g) => GRADES.includes(g)))]; kids = (gs.length ? gs : ['']).map((g, i) => ({ name: gs.length > 1 ? `Child ${i + 1} of ${l.parentName || 'parent'}` : `Child of ${l.parentName || 'parent'}`, grade: g })); }
  const seen = new Set();
  kids = kids.filter((k) => { const n = nameKey(k.name); if (seen.has(n)) return false; seen.add(n); return true; });
  const b = writeBatch(db);
  b.set(doc(db, 'families', m), { parentName: l.parentName || '', parentMobile: m, email: l.email || e.email || '', area: l.area || '', address: e.address || '', ...(e.relation ? { relation: e.relation } : {}), updated: serverTimestamp() }, { merge: true });
  let added = 0;
  kids.forEach((k) => {
    if (existing.includes(nameKey(k.name))) return;
    const grade = GRADES.includes(k.grade) ? k.grade : '';
    const campus = l.campus || 'SMART';
    b.set(doc(collection(db, 'students')), { name: k.name.trim(), grade, campus, dob: e.dob || '', gender: e.gender || '', familyId: m, parentName: l.parentName || '', parentMobile: m,
      status: 'Enquiry', source: l.source || 'Lead', fromLead: l.id, created: serverTimestamp(), history: [historyEntry('Parent login given from Leads & calls')] });
    added++;
  });
  const today = todayIso();
  b.update(doc(db, 'leads', l.id), { appLogin: today, stage: ['New', 'Not answered', 'Call back', 'Form sent', 'Lost'].includes(l.stage) ? 'Enquiry' : l.stage, updated: serverTimestamp() });
  await b.commit();
  l.appLogin = today; if (['New', 'Not answered', 'Call back', 'Form sent', 'Lost'].includes(l.stage)) l.stage = 'Enquiry';
  await makeInvite({ role: 'parent', name: l.parentName || '', mobile: m, familyId: m }, out, kids.map((k) => k.name).join(' & '));
  return added;
}
const admYear = (iso) => { const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)), s = m >= 6 ? y + 1 : y; return `${s}-${String(s + 1).slice(2)}`; };
const callKidRow = (k) => `<div class="ckid grid2" style="margin-bottom:6px"><input class="ckn" placeholder="Child's name" value="${esc(k.name && k.name !== '?' ? k.name : '')}"><select class="ckg"><option value="">Class</option>${GRADES.map((g) => `<option ${g === k.grade ? 'selected' : ''}>${g}</option>`).join('')}</select></div>`;
// WhatsApp opened on the caller's own phone with the new enquiry form link already typed (like the old portal)
const waFormLink = (l) => `https://wa.me/91${mobile10(l.mobile)}?text=${encodeURIComponent(`Assalamu Alaikum WRWB and Warm Greetings, ${l.parentName || ''},\n\nThank you for your interest in Elite Global School. Please fill in this short enquiry form and we will contact you for the next steps:\n${appLink('form=enquiry&m=' + mobile10(l.mobile))}\n\n— Elite Global School`)}`;
async function markFormSent(l, how) {
  const ch = { formSentAt: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19), formSentBy: `${S.profile.name || S.profile.mobile || ''}${how ? ' (' + how + ')' : ''}`, updated: serverTimestamp() };
  if (['New', 'Not answered', 'Call back', 'Lost', ''].includes(l.stage || '')) ch.stage = 'Form sent';
  if (!l.nextCall || l.nextCall < todayIso()) ch.nextCall = new Date(Date.now() + 5.5 * 3600e3 + 2 * 864e5).toISOString().slice(0, 10);
  try { await updateDoc(doc(db, 'leads', l.id || mobile10(l.mobile)), ch); Object.assign(l, ch); } catch (e) { console.warn(e); }
}
function showFormQr() {
  const link = appLink('form=enquiry'), qr = qrcode(0, 'M'); qr.addData(link); qr.make();
  const m = modalBox('QR code – online enquiry form', `<p class="small muted">Print it for posters, the front desk and the gate. Parents scan it with their phone camera and the new enquiry form opens.</p>
    <div id="qrbox" style="max-width:320px;margin:10px auto;background:#fff;padding:12px;border-radius:12px">${qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true })}</div>
    <p class="small" style="text-align:center;word-break:break-all">${esc(link)}</p>
    <div class="row" style="justify-content:center;gap:8px"><button class="btn small" id="qrpng">Download picture (PNG)</button><button class="btn ghost small" id="qrprint">Print</button></div>`);
  const svg = $('#qrbox svg', m).outerHTML;
  $('#qrpng', m).onclick = () => { const img = new Image(), c = document.createElement('canvas'); c.width = c.height = 1200; img.onload = () => { const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 1200, 1200); x.drawImage(img, 0, 0, 1200, 1200); const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = 'EGS enquiry form QR.png'; a.click(); }; img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200"')); };
  $('#qrprint', m).onclick = () => { const w = inAppWin(); if (!w) return toast('Please allow pop-ups.'); w.document.write(`<!doctype html><title>Enquiry QR</title><body style="font-family:Arial;text-align:center;padding:40px"><h1 style="color:#24336A">Elite Global School</h1><h2>Admission enquiry 2027–28</h2><div style="width:420px;margin:20px auto">${svg}</div><p style="font-size:18px">Scan with your phone camera to fill the enquiry form</p><p style="color:#555">${esc(link)}</p><script>setTimeout(()=>print(),300)<\/script></body>`); w.document.close(); };
}
function leadDetail(l, back) {
  const pane = $('#pane');
  const formLink = appLink('form=enquiry');
  const kids = (l.children || []).map((k) => `${esc(k.name || '?')} – ${esc(k.grade || '')}`).join(', ');
  const wa = waFormLink(l);
  pane.innerHTML = `<div><button class="btn ghost small" id="lback">← Back</button></div>
  <div class="card"><div class="row"><div class="grow"><div style="margin-bottom:4px">${refsHtml(l)}</div><h2 style="margin:0">${esc(l.parentName || 'Parent')} <span class="pill ${STAGE_PILL[l.stage] || ''}">${esc(l.stage)}</span>${l.reason ? ` <span class="small muted">${esc(l.reason)}</span>` : ''}</h2>
    <div class="muted">${esc(l.mobile)}${l.email ? ' · ' + esc(l.email) : ''}${l.area ? ' · ' + esc(l.area) : ''}${l.campus ? ' · ' + campusName(l.campus) + ' Campus' : ''}</div>
    <div style="margin-top:6px">${kids ? `Children: <b>${kids}</b>` : ''}</div>
    <div class="small muted" style="margin-top:4px">${esc(l.source || '')}${l.campaign ? ' · ' + esc(l.campaign) : ''} · ${esc(shortDay(l.leadDate))}${l.telecaller ? ' · Caller: ' + esc(l.telecaller) : ''}</div></div>
    <div class="row"><a class="btn ghost small" href="tel:+91${esc(l.mobile)}">Call</a><button class="btn small" id="lfs">Send form link (WhatsApp)</button><a class="btn ghost small" target="_blank" rel="noopener" href="${esc(wa)}" id="lwa">WhatsApp from my phone</a>${myRole() === 'calldesk' ? '' : `<button class="btn small" id="lgl">${l.appLogin ? 'Send app login again' : 'Give app login'}</button>`}</div></div>
    <div id="lglout"></div>
    ${l.formSentAt ? `<p class="small" style="margin:8px 0 0"><span class="pill">Form link sent ${esc(dmyTime(l.formSentAt + '+05:30'))}${l.formSentBy ? ' by ' + esc(l.formSentBy) : ''}</span></p>` : ''}
    ${l.appLogin ? `<p class="small" style="margin:8px 0 0"><span class="pill g">App login link sent ${esc(dmy(l.appLogin))}</span> <span id="lgs"></span></p>` : '<p class="small" style="margin:8px 0 0"><span class="pill">No app login yet</span></p>'}
    ${l.remarks || l.notes ? `<p class="small" style="margin:10px 0 0">${esc([l.remarks, l.notes].filter(Boolean).join(' · '))}</p>` : ''}</div>
  <div class="card" data-fold="open"><h2>Record a call</h2><div class="grid2">
    <div><label for="co">What happened</label><select id="co">${OUTCOMES.map((o) => `<option>${esc(o[0])}</option>`).join('')}</select></div>
    <div><label for="cn">Next call date</label><input id="cn" type="date" value=""></div></div>
    <label for="ct">Note</label><input id="ct" placeholder="What the parent said">
    <div class="grid2"><div><label for="cpn">Parent's name</label><input id="cpn" value="${esc(l.parentName || '')}"></div><div><label for="car">Area / location</label><input id="car" value="${esc(l.area || '')}"></div></div>
    <label>Children (name and class)</label><div id="ckids">${(l.children && l.children.length ? l.children : [{ name: '', grade: '' }]).map((k) => callKidRow(k)).join('')}</div>
    <button class="linkbtn small" id="ckadd" type="button">+ Add another child</button>
    <div class="grid2"><div><label for="cc">Campus</label><select id="cc"><option value="">Not decided</option>${['SMART', 'STAR'].map((c) => `<option value="${c}" ${l.campus === c ? 'selected' : ''}>${campusName(c)}</option>`).join('')}</select></div></div>
    <button class="btn small" id="csave" style="margin-top:10px">Save call</button></div>
  ${(l.answers || []).length ? `<div class="card" data-fold><h2>Answers from the first call <span class="fsum">${l.answers.length}</span></h2><div class="scroll"><table>${l.answers.map((a) => `<tr><td class="muted small">${esc(a.q)}</td><td>${esc(a.a)}</td></tr>`).join('')}</table></div></div>` : ''}
  ${l.enquiry ? `<div class="card" data-fold><h2>Enquiry details <span class="fsum">${esc(enqNoOf(l) || '')} · ${esc(dmy(l.enquiry.date))}</span></h2><div class="scroll"><table>${Object.entries(l.enquiry).filter(([k]) => !['id', 'no'].includes(k)).map(([k, v]) => `<tr><td class="muted small">${esc(k)}</td><td>${esc(/^\d{4}-\d{2}-\d{2}$/.test(v) ? dmy(v, k !== 'dob') : v)}</td></tr>`).join('')}</table></div></div>` : ''}
  <div class="card" data-fold="open"><h2>Calls <span class="fsum">${(l.calls || []).length}</span></h2>${(l.calls || []).length ? `<div class="scroll"><table><tr><th>When</th><th>By</th><th>What happened</th><th>Note</th><th>Next</th></tr>${l.calls.slice().reverse().map((c) => `<tr><td class="small nowrap">${esc(dmyTime((c.at || '').length > 10 ? c.at + '+05:30' : c.at))}</td><td>${esc(c.by || '')}</td><td>${esc(c.outcome || '')}</td><td class="small">${esc(c.note || '')}</td><td class="small nowrap">${esc(dmy(c.next))}</td></tr>`).join('')}</table></div>` : '<p class="muted" style="margin:0">No calls yet.</p>'}</div>
  ${(l.messages || []).length ? `<div class="card" data-fold><h2>WhatsApp messages (old system) <span class="fsum">${l.messages.length}</span></h2>${l.messages.slice().reverse().map((m) => `<div class="bitem"><div class="small muted">${esc(dmy((m.at || '').slice(0, 10)))} · ${esc(m.update || '')} · <b>${esc(m.status || '')}</b>${m.by ? ' · ' + esc(m.by) : ''}</div><div class="small" style="white-space:pre-wrap">${esc(m.text || '')}</div></div>`).join('')}</div>` : ''}`;
  foldCards(pane);
  $('#lback').onclick = () => (S.tab === 'enq' ? paneEnquiries() : paneLeads());
  $('#lfs').onclick = () => busy($('#lfs'), async () => { if (await sendFormLink(l)) leadDetail(l, back); });
  $('#lwa').addEventListener('click', () => markFormSent(l, 'from phone').then(() => setTimeout(() => leadDetail(l, back), 500)));
  // login status: link given, and whether the parent has signed in
  if (l.appLogin) getDocs(query(collection(db, 'users'), where('mobile', '==', mobile10(l.mobile)), limit(3))).then((q) => {
    const u = q.docs.map((d) => d.data()).find((x) => x.familyId || x.role === 'parent'), el = $('#lgs'); if (!el) return;
    el.innerHTML = u ? '<span class="pill g">Parent has signed in to the app ✓</span>' : '<span class="pill y">Parent has NOT signed in yet</span> – call them. The office can press "Send app login again" and send it from their phone with "Send on WhatsApp".';
  }).catch(() => {});
  $('#ckadd').onclick = () => $('#ckids').insertAdjacentHTML('beforeend', callKidRow({}));
  if ($('#lgl')) $('#lgl').onclick = () => busy($('#lgl'), async () => { try { await giveAppLogin(l, $('#lglout')); } catch (e) { toast(niceError(e)); } });
  $('#csave').onclick = () => busy($('#csave'), async () => {
    const o = OUTCOMES.find((x) => x[0] === $('#co').value), next = $('#cn').value;
    if (['Call back', 'Not answered'].includes(o[1]) && !next) return toast('Choose the next call date.');
    const call = { at: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19), by: S.profile.name || S.profile.mobile, outcome: o[0], note: $('#ct').value.trim(), next };
    const ch = { calls: arrayUnion(call), callsMade: (l.callsMade || 0) + 1, lastOutcome: o[0], nextCall: next, stage: l.stage === 'Applied' ? 'Applied' : o[1], reason: o[2] || '', telecaller: l.telecaller || S.profile.name || '', updated: serverTimestamp() };
    if ($('#cc').value) ch.campus = $('#cc').value;
    const pn = $('#cpn').value.trim(), ar = $('#car').value.trim();
    if (pn) ch.parentName = pn;
    ch.area = ar;
    const kids = $$('#ckids .ckid').map((r) => ({ name: $('.ckn', r).value.trim(), grade: $('.ckg', r).value })).filter((k) => k.name || k.grade);
    if (kids.length) ch.children = kids;
    try {
      await updateDoc(doc(db, 'leads', l.id), ch); Object.assign(l, ch, { calls: [...(l.calls || []), call] });
      if (o[1] === 'Form sent') {
        toast('Call saved. Sending the enquiry form link on WhatsApp…');
        callScript({ action: 'wa', event: 'form', mobile: l.mobile, name: l.parentName || 'Parent', child: (l.children || []).map((k) => k.name).filter((n) => n && n !== '?' && !/^Child( \d+)? of /.test(n)).join(' & ') || 'your child' }).then((r) => {
          if (r.sent) toast('Enquiry form link sent on WhatsApp (Gallabox accepted it).');
          else waFailBox(l, r.reason);
        }).catch((e) => waFailBox(l, e.message));
      }
      else toast('Call saved.');
      leadDetail(l, back);
    } catch (e) { toast(niceError(e)); }
  });
}

// ---------- Dashboard: funnel, conversion, lost reasons, sources, callers, year on year ----------
// Children whose fee was paid at the office and whose parent then submitted the form, but who were left at "Enquiry"
// A lead moves to "Applied" once any child of that family has applied (₹500 paid or form beyond Enquiry) – so the call desk stops calling about the form
async function healLeadStages() {
  if (!['admin', 'office'].includes(S.profile.role) || S.viewAs || Date.now() - (healLeadStages.at || 0) < 3 * 60000) return 0;
  healLeadStages.at = Date.now(); let n = 0;
  try {
    const [leads, studs] = await Promise.all([loadLeads(), loadStudents()]);
    const m10 = (x) => String(x || '').replace(/\D/g, '').slice(-10), done = {};
    studs.forEach((x) => { if (x.existing || !(x.appFee || !['Enquiry', '', undefined].includes(x.status))) return; [m10(x.familyId), m10(x.parentMobile)].forEach((k) => { if (k && !done[k]) done[k] = x; }); });
    for (const l of leads) {
      const kid = done[m10(l.mobile)]; if (!kid || l.stage === 'Applied') continue;
      const note = `Moved to Applied on ${dmy(todayIso())}: ${kid.name || 'the child'} – ${kid.status || 'Enquiry'}${kid.appSlNo ? ' (' + kid.appSlNo + ')' : ''}. Was "${l.stage || 'New'}".`;
      try { await updateDoc(doc(db, 'leads', l.id), { stage: 'Applied', nextCall: '', reason: '', remarks: [l.remarks, note].filter(Boolean).join(' | '), updated: serverTimestamp() }); n++; } catch (e) { /* not this campus */ }
    }
    if (n) cacheClear();
  } catch (e) { console.warn('lead stages', e); }
  return n;
}
async function healPaidEnquiries() {
  if (!['admin', 'office'].includes(S.profile.role) || healPaidEnquiries.done) return;
  healPaidEnquiries.done = true;
  try {
    const snap = await getDocs(query(collection(db, 'students'), where('status', '==', 'Enquiry'), where('appSubmitted', '==', true)));
    for (const d of snap.docs) {
      const x = d.data(); if (!x.appFee) continue;
      if (!campusOk(x.campus)) continue;
      try { await updateDoc(doc(db, 'students', d.id), { status: 'Application submitted', history: arrayUnion(historyEntry('Moved to Application submitted (fee paid at the office, form submitted by the parent)')) }); } catch (e) { /* not this campus */ }
    }
  } catch (e) { console.warn('heal', e); }
}
// ---------- Reset PIN: a one-time link (24 hours); the person sets a new 4-digit PIN themselves; nobody else sees it ----------
async function makePinReset(u, out) {
  if (!u || !u.id) return toast('This person has no app login yet – send the login link instead.');
  if (myRole() !== 'admin' && !(myRole() === 'office' && u.role === 'parent')) return toast('Only Management can reset a staff PIN.');
  if (!(await askConfirm(`Make a one-time “Set a new PIN” link for ${u.name || u.mobile}? Their old PIN keeps working until they set the new one.`))) return;
  const tok = randomToken();
  await setDoc(doc(db, 'pinResets', tok), { uid: u.id, mobile: u.mobile || '', name: u.name || '', role: u.role || '', by: S.profile.name || S.profile.mobile, byId: S.profile.id, at: new Date().toISOString(), exp: new Date(Date.now() + 24 * 3600e3).toISOString(), used: false });
  try { if (u.familyId) await updateDoc(doc(db, 'families', u.familyId), { history: arrayUnion(historyEntry(`PIN reset link made for ${u.name || u.mobile}`)) }); } catch (e) { /* history only */ }
  const link = appLink(`pinreset=${tok}`), m = mobile10(u.mobile || '');
  const msg = `Assalamu Alaikum WRWB and Warm Greetings from Elite Global School. Here is your link to set a new 4-digit PIN for the school app (it works once, for 24 hours): ${link}`;
  out.innerHTML = `<div class="note" style="margin-top:8px"><b>PIN reset link ready</b> for ${esc(u.name || m)} – works once, for 24 hours. Send it only to ${esc(m)}.
    <div class="row" style="gap:8px;margin-top:8px">${m ? `<a class="btn small" target="_blank" rel="noopener" href="https://wa.me/91${m}?text=${encodeURIComponent(msg)}">Send on WhatsApp</a>` : ''}<button class="btn ghost small" data-cp>Copy link</button></div></div>`;
  out.querySelector('[data-cp]').onclick = async () => { try { await navigator.clipboard.writeText(link); toast('Link copied.'); } catch (e) { await askText('Copy this link:', link); } };
}
function viewPinReset(tok) {
  render(`<div class="wrap"><div class="center" style="max-width:420px"><img src="logo-full.png" alt="Elite Global School" style="height:64px;margin:0 auto 10px;display:block">
    <h2 style="text-align:center">Set a new PIN</h2><p class="muted small" style="text-align:center">Choose a 4-digit PIN for the school app. Keep it to yourself – the school will never ask for it.</p>
    <label for="np1">New PIN</label><input id="np1" type="password" inputmode="numeric" maxlength="4" autocomplete="new-password">
    <label for="np2">Type it again</label><input id="np2" type="password" inputmode="numeric" maxlength="4" autocomplete="new-password">
    <div class="err" id="nperr" aria-live="polite"></div><button class="btn" id="npgo" style="width:100%;margin-top:12px">Save my new PIN</button></div></div>`);
  $('#npgo').onclick = () => busy($('#npgo'), async () => {
    const a = $('#np1').value.trim(), b = $('#np2').value.trim();
    if (!/^\d{4}$/.test(a)) return ($('#nperr').textContent = 'The PIN must be 4 digits.');
    if (a !== b) return ($('#nperr').textContent = 'The two PINs are not the same.');
    if (/^(\d)\1{3}$/.test(a) || ['1234', '4321', '0000'].includes(a)) return ($('#nperr').textContent = 'Please choose a PIN that is harder to guess.');
    try {
      const r = await joinCall({ action: 'pinReset', tok, pin: a });
      try { await signOut(auth); } catch (e) { /* not signed in */ }
      await signInWithEmailAndPassword(auth, emailFor(r.mobile), pwFor(a));
      history.replaceState(null, '', location.pathname); location.reload();
    } catch (e) { $('#nperr').textContent = e.message || niceError(e); }
  });
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-rpin],[data-rpinfam]'); if (!b) return;
  let out = b.parentElement.querySelector(':scope > .rpout'); if (!out) { out = document.createElement('div'); out.className = 'rpout'; b.insertAdjacentElement('afterend', out); }
  try {
    let us = [];
    if (b.dataset.rpin) { const d = await getDoc(doc(db, 'users', b.dataset.rpin)); if (d.exists()) us = [{ id: d.id, ...d.data() }]; }
    else if (b.dataset.rpinfam) us = (await getDocs(query(collection(db, 'users'), where('familyId', '==', b.dataset.rpinfam)))).docs.map((d) => ({ id: d.id, ...d.data() }));
    if (!us.length) return toast('This family has no app login yet – use Send parent login link.');
    await makePinReset(us.find((u) => u.role === 'parent') || us[0], out);
  } catch (err) { toast(niceError(err)); }
});
// ---------- New notifications pop up inside the app (top-right), not only in the bell ----------
const POPPED = new Set((() => { try { return JSON.parse(localStorage.getItem('egs_popped') || '[]'); } catch (e) { return []; } })());
let POP_READY = false;
function popNew() {
  if (S.viewAs || S.preview) return;
  const fresh = allNotes().filter((x) => !x.read && !POPPED.has(x.id));
  fresh.forEach((x) => POPPED.add(x.id)); try { localStorage.setItem('egs_popped', JSON.stringify([...POPPED].slice(-500))); } catch (e) { /* storage full */ }
  if (!POP_READY) { POP_READY = true; return; } // first load after opening the app: the bell number is enough
  let host = $('#pops'); if (!host) { host = document.createElement('div'); host.id = 'pops'; document.body.appendChild(host); }
  fresh.slice(0, 3).forEach((x) => {
    const c = document.createElement('div'); c.className = 'pop';
    c.innerHTML = `<button class="popx" aria-label="Close">✕</button><b>${esc(x.title)}</b><span>${esc(x.body || '')}</span><button class="linkbtn small popo">Open ›</button>`;
    host.appendChild(c);
    const gone = () => c.remove(); setTimeout(gone, 12000);
    c.querySelector('.popx').onclick = gone;
    c.querySelector('.popo').onclick = async () => { gone(); try { await readNote(x); paintBell(); } catch (e) { /* ignore */ } openLink(x.link, x); };
  });
}
// ---------- Overview: a few tiles and what needs attention; every tile and row opens its page ----------
async function paneHome() {
  const pane = $('#pane'); pane.innerHTML = '<div class="card muted">Loading…</div>';
  await healLeadStages();
  const can = (k) => tabsFor().some((t) => t[0] === k), td = todayIso(), camp = myCampus();
  let studs = [], rcs = [], conc = [], leads = [];
  await Promise.all([
    loadStudents().then((x) => (studs = x)).catch(() => {}),
    isMoney() ? getDocs(collection(db, 'receipts')).then((q) => (rcs = q.docs.map((d) => d.data()).filter((r) => !r.void))).catch(() => {}) : null,
    can('conc') ? getDocs(camp === 'BOTH' || myRole() !== 'office' ? collection(db, 'concessions') : query(collection(db, 'concessions'), where('campus', '==', camp))).then((q) => (conc = q.docs.map((d) => d.data()))).catch(() => {}) : null,
    can('leads') ? getDocs(collection(db, 'leads')).then((q) => (leads = q.docs.map((d) => ({ id: d.id, ...d.data() })))).catch(() => {}) : null,
  ]);
  if (camp !== 'BOTH') { studs = studs.filter((x) => x.campus === camp); rcs = rcs.filter((r) => r.campus === camp); conc = conc.filter((c) => !c.campus || c.campus === camp); }
  const neu = studs.filter((x) => !x.existing), cur = studs.filter((x) => x.existing && x.status !== 'Withdrawn');
  const L_slots = neu.filter((x) => (x.slot || {}).date === td), L_rounds = neu.filter((x) => ['Slot booked', 'Documents verified', 'Interaction done', 'Parents Meeting done'].includes(x.status));
  const L_prin = neu.filter((x) => x.status === 'Parents Meeting done' && !x.prinSigned), L_offer = neu.filter((x) => x.status === 'Parents Meeting done' && x.prinSigned);
  const L_offered = neu.filter((x) => ['Admission Offered', 'Enrolment Confirmed'].includes(x.status)), L_paidNoSlot = neu.filter((x) => x.appFee && x.status === 'Application submitted' && !x.slot);
  const L_cy = cur.filter((x) => (x.cont2728 || {}).choice === 'continue'), L_cn = cur.filter((x) => (x.cont2728 || {}).choice === 'discontinue'), L_cna = cur.filter((x) => !['continue', 'discontinue'].includes((x.cont2728 || {}).choice));
  const L_conf = neu.filter((x) => x.status === 'Enrolment Confirmed'), L_prog = neu.filter((x) => !['Enquiry', 'Withdrawn', 'Admission could not be offered', 'Enrolment Confirmed'].includes(x.status || 'Enquiry'));
  const sum = (l) => l.reduce((a, r) => a + (Number(r.amount) || 0), 0), mon = td.slice(0, 7);
  const rToday = rcs.filter((r) => String(r.at || '').slice(0, 10) === td), rMon = rcs.filter((r) => String(r.at || '').slice(0, 7) === mon);
  const L_conc = conc.filter((c) => !['approved', 'rejected', 'cancelled'].includes(String(c.status || '').toLowerCase()));
  const L_due = leads.filter((l) => { const n = String(l.nextCall || l.againOn || '').slice(0, 10); return n && n <= td && !['Applied', 'Lost', 'Junk'].includes(l.stage); });
  const wk = addDaysIso(td, -6), L_week = leads.filter((l) => String(l.leadDate || '').slice(0, 10) >= wk);
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`, rs = (a) => `₹${sum(a).toLocaleString('en-IN')}`;
  PL.length = 0;
  const tile = (go, title, big, small, f) => can(go) ? `<div class="otile" role="button" tabindex="0" data-go="${go}" ${f ? `data-f="${f}"` : ''}><span class="oth">${NAV_ICON[go] || ''}${esc(title)}</span><b>${big}</b><span class="small muted">${small}</span></div>` : '';
  const row = (go, label, a, f, kind = 'stu') => can(go) ? `<div class="orow ${a.length ? 'hot' : ''}" role="button" tabindex="0" data-go="${go}" ${f ? `data-f="${f}"` : ''}><span>${esc(label)}</span><b>${a.length ? NUM(a.length, label, kind, a) : 0}</b><i>›</i></div>` : '';
  pane.innerHTML = `<div class="card ovhead"><div class="row" style="align-items:center"><h2 class="grow" style="margin:0">Overview</h2><span class="small muted">${camp === 'BOTH' ? 'Both campuses' : esc(campusName(camp)) + ' Campus'} · ${esc(niceDay(td))}</span></div></div>
    <div class="otiles">
      ${tile('rounds', 'Admissions 2027–28', NUM(pl(L_slots.length, 'slot'), 'Interaction Slots today', 'stu', L_slots) + ' today', `${NUM(L_rounds.length, 'In the admission rounds', 'stu', L_rounds)} in the rounds · ${NUM(L_offered.length, 'Admission offered or confirmed', 'stu', L_offered)} offered`, 'today')}
      ${tile('pay', 'Fees', `${NUM(rs(rToday), 'Receipts today', 'rcpt', rToday)} today`, `${NUM(rs(rMon), 'Receipts this month', 'rcpt', rMon)} this month · ${NUM(pl(rToday.length, 'receipt'), 'Receipts today', 'rcpt', rToday)} today`)}
      ${tile('students', 'Students', `${NUM(cur.length, 'Current students', 'stu', cur)} studying now`, `${NUM(L_conf.length, 'New admissions confirmed for 2027–28', 'stu', L_conf)} new confirmed for 2027–28 · ${NUM(L_prog.length, 'New admissions in progress', 'stu', L_prog)} in progress`)}
      ${tile('cont', 'Continue 2027–28', `${NUM(L_cy.length, 'Continuing in 2027–28', 'stu', L_cy)} continuing`, `${NUM(L_cn.length, 'Not continuing', 'stu', L_cn)} not continuing · ${NUM(L_cna.length, '2027–28 not answered', 'stu', L_cna)} not answered`)}
      ${tile('leads', 'Enquiries', `${NUM(L_week.length, 'Leads this week', 'lead', L_week)} this week`, `${NUM(pl(L_due.length, 'call'), 'Calls due or overdue', 'lead', L_due)} due or overdue`)}
    </div>
    <div class="card"><h2 style="margin:0 0 6px">Needs attention</h2><div class="orows">
      ${row('rounds', 'Principal sign-off waiting', L_prin, 'wait')}
      ${row('rounds', 'Ready to offer admission', L_offer, 'wait')}
      ${row('slots', '₹500 paid but no slot booked', L_paidNoSlot)}
      ${row('conc', 'Concessions waiting for approval', L_conc, '', 'conc')}
      ${row('enq', 'Calls due or overdue', L_due, '', 'lead')}
      ${row('cont', 'Current students: 2027–28 not answered', L_cna)}
    </div></div>
    ${can('dash') ? '<p class="small" style="margin:4px 2px"><button class="linkbtn" data-go="dash">Full admissions dashboard with charts and Excel ›</button></p>' : ''}`;
  $$('[role=button][data-go]', pane).forEach((b) => (b.onkeydown = (e) => { if (e.key === 'Enter') b.click(); }));
  $$('[data-go]', pane).forEach((b) => (b.onclick = () => { if (b.dataset.f) S.rdw = b.dataset.f; S.tab = b.dataset.go; viewAdmin(); window.scrollTo({ top: 0 }); }));
}

async function paneDashboard() {
  healPaidEnquiries(); await healLeadStages();
  await paneDashboard0();
}
async function paneDashboard0() {
  const pane = $('#pane');
  pane.innerHTML = '<div class="card muted">Loading…</div>';
  let leads = [], studs = [], enqs = [];
  try { [leads, studs] = await Promise.all([loadLeads(), loadStudents()]); } catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  try { enqs = await cachedList('enquiries', async () => (await getDocs(query(collection(db, 'enquiries'), limit(5000)))).docs.map((d) => d.data())); } catch (e) { /* office may not read */ }
  const camp = myCampus();
  if (camp !== 'BOTH') leads = leads.filter((l) => !l.campus || l.campus === camp);
  const tsIso = (t) => (t?.seconds ? new Date(t.seconds * 1000).toISOString().slice(0, 10) : typeof t === 'string' ? t.slice(0, 10) : '');
  const newStuds = studs.filter((s) => !s.existing);
  const yearOfStu = (s) => admYear(tsIso(s.created) || todayIso());
  const years = [...new Set([...leads.map((l) => l.year), ...newStuds.map(yearOfStu)].filter(Boolean))].sort().reverse();
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '–');
  const calc = (y, c) => {
    const L = leads.filter((l) => (!y || l.year === y) && (!c || l.campus === c)), St = newStuds.filter((s) => (!y || yearOfStu(s) === y) && (!c || s.campus === c));
    const En = enqs.filter((e) => (!y || admYear(tsIso(e.created) || todayIso()) === y));
    const stage = (arr) => L.filter((l) => arr.includes(l.stage)).length, sl = (arr) => L.filter((l) => arr.includes(l.stage));
    const famApplied = new Set(St.filter((s) => s.appFee).map((s) => s.familyId || s.parentMobile)).size;
    const enqT = (Ls) => ({ cols: ['Date', 'Parent', 'Mobile', 'Class', 'From', 'Stage', 'Caller'], rows: [...Ls.map((l) => plTag([String(l.leadDate || '').slice(0, 10), l.parentName || '', l.mobile || '', ((l.children || [])[0] || {}).grade || '', l.source || 'Lead', l.stage || '', l.telecaller || ''], l, 'lead')), ...(c ? [] : En).map((e) => [tsIso(e.created), e.parentName || e.name || '', e.mobile || '', e.grade || ((e.children || [])[0] || {}).grade || '', 'Online enquiry form', '', ''])] });
    const lists = { top: enqT(L), reached: enqT(L.filter((l) => !['New', 'Not answered', 'Junk'].includes(l.stage))), interested: enqT(sl(['Form sent', 'Enquiry', 'Visited', 'Applied'])), enquiry: enqT(sl(['Enquiry', 'Visited', 'Applied'])),
      applied: plTable('stu', St.filter((s) => s.appFee)), offered: plTable('stu', St.filter((s) => s.admissionNo)), confirmed: plTable('stu', St.filter((s) => s.status === 'Enrolment Confirmed')), pending: plTable('lead', sl(['New', 'Not answered', 'Call back'])) };
    return { lists, L, St, leads: L.length, onlineEnq: c ? 0 : En.length, reached: L.length - stage(['New', 'Not answered', 'Junk']), interested: stage(['Form sent', 'Enquiry', 'Visited', 'Applied']), enquiry: stage(['Enquiry', 'Visited', 'Applied']),
      applied: St.filter((s) => s.appFee).length, famApplied, offered: St.filter((s) => s.admissionNo).length, confirmed: St.filter((s) => s.status === 'Enrolment Confirmed').length, lost: stage(['Lost']), junk: stage(['Junk']),
      pending: stage(['New', 'Not answered', 'Call back']) };
  };
  const draw = () => {
    const y = $('#dy')?.value ?? years[0] ?? '', c = $('#dc')?.value ?? '';
    const r = calc(y, c);
    const top = r.leads + r.onlineEnq;
    PL.length = 0; const R_ = (v, t, list) => NUM(v, t, 'raw', list);
    const steps = [['Leads + online enquiries', top, r.lists.top], ['Reached on the phone', r.reached + r.onlineEnq, r.lists.reached], ['Interested (form sent or enquiry)', r.interested + r.onlineEnq, r.lists.interested], ['Enquiry / visit', r.enquiry + r.onlineEnq, r.lists.enquiry], [`Applied (${N('appFee')} paid)`, r.applied, r.lists.applied], ['Admission offered', r.offered, r.lists.offered], ['Enrolment confirmed', r.confirmed, r.lists.confirmed]];
    const max = Math.max(1, ...steps.map((x) => x[1]));
    const lostBy = {}; r.L.filter((l) => ['Lost', 'Junk'].includes(l.stage)).forEach((l) => { const k = l.reason || l.stage; lostBy[k] = (lostBy[k] || 0) + 1; });
    const lostTot = Object.values(lostBy).reduce((a, b) => a + b, 0);
    const lostL = {}; r.L.filter((l) => ['Lost', 'Junk'].includes(l.stage)).forEach((l) => { const k = l.reason || l.stage; (lostL[k] = lostL[k] || []).push(l); });
    const group = (key) => { const g = {}; r.L.forEach((l) => { const k = l[key] || 'Not set'; g[k] = g[k] || { n: 0, i: 0, lost: 0, calls: 0, a: [], ia: [], la: [] }; g[k].n++; g[k].a.push(l); g[k].calls += l.callsMade || 0; if (['Form sent', 'Enquiry', 'Visited', 'Applied'].includes(l.stage)) { g[k].i++; g[k].ia.push(l); } if (['Lost', 'Junk'].includes(l.stage)) { g[k].lost++; g[k].la.push(l); } }); return Object.entries(g).sort((a, b) => b[1].n - a[1].n); };
    const callsBy = {}; r.L.forEach((l) => (l.calls || []).forEach((cl) => { const k = cl.by || 'Unknown'; callsBy[k] = callsBy[k] || { calls: 0, fam: new Set(), int: 0, ca: [], fa: [], iac: [] }; callsBy[k].calls++; callsBy[k].ca.push([cl, l]); if (!callsBy[k].fam.has(l.id)) callsBy[k].fa.push(l); callsBy[k].fam.add(l.id); if (/^Interested/.test(cl.outcome || '')) { callsBy[k].int++; callsBy[k].iac.push([cl, l]); } }));
    const gradeBy = {}, gradeL = {}; r.L.forEach((l) => (l.children || []).forEach((k) => { if (k.grade) { gradeBy[k.grade] = (gradeBy[k.grade] || 0) + 1; (gradeL[k.grade] = gradeL[k.grade] || []).includes(l) || gradeL[k.grade].push(l); } }));
    const yoy = years.map((yy) => { const x = calc(yy, c); return `<tr><td><b>${yy}</b></td><td>${x.leads + x.onlineEnq}</td><td>${x.interested + x.onlineEnq}</td><td>${x.applied}</td><td>${x.offered}</td><td>${x.confirmed}</td><td><b>${pct(x.confirmed, x.leads + x.onlineEnq)}</b></td><td>${pct(x.lost, x.leads)}</td></tr>`; }).join('');
    // Call desk today: calls made today per caller, interested today, due today and overdue (by assigned caller)
    const td = todayIso(), cd = {};
    const row = (k) => (cd[k] = cd[k] || { calls: 0, int: 0, notAns: 0, due: 0, over: 0, fam: new Set(), ca: [], ia: [], na: [], da: [], oa: [], fa: [] });
    leads.forEach((l) => {
      (l.calls || []).forEach((c) => { if ((c.at || '').slice(0, 10) === td) { const r = row(c.by || 'Unknown'); r.calls++; r.ca.push([c, l]); if (!r.fam.has(l.id)) r.fa.push(l); r.fam.add(l.id); if (/^Interested/.test(c.outcome || '')) { r.int++; r.ia.push([c, l]); } if (/Not answered/.test(c.outcome || '')) { r.notAns++; r.na.push([c, l]); } } });
      if (l.nextCall && !['Lost', 'Junk', 'Applied'].includes(l.stage)) { const r = row(l.telecaller || 'Not assigned'); if (l.nextCall === td) { r.due++; r.da.push(l); } else if (l.nextCall < td) { r.over++; r.oa.push(l); } }
    });
    const me = S.profile.name || '', mine = cd[me] || { calls: 0, int: 0, notAns: 0, due: 0, over: 0, fam: new Set(), ca: [], ia: [], na: [], da: [], oa: [], fa: [] };
    const NC = (v, t, a) => (v ? NUM(v, t, 'call', a) : 0), NLd = (v, t, a) => (v ? NUM(v, t, 'lead', a) : 0);
    const deskHtml = `<div class="card"><h2>Call desk – today, ${esc(dmy(td))}</h2>
      ${myRole() === 'calldesk' ? `<div class="kpis" style="margin:0 0 12px">${[['My calls today', NC(mine.calls, 'My calls today', mine.ca)], ['Interested today', NC(mine.int, 'Interested today', mine.ia)], ['Not answered', NC(mine.notAns, 'Not answered today', mine.na)], ['Due today', NLd(mine.due, 'Due today', mine.da)], ['Overdue', NLd(mine.over, 'Overdue', mine.oa)]].map(([k, v]) => `<div class="kpi"><div class="small muted">${k}</div><b>${v}</b></div>`).join('')}</div>` : ''}
      <div class="scroll"><table><tr><th>Caller</th><th>Calls today</th><th>Families called</th><th>Interested</th><th>Not answered</th><th>Due today</th><th>Overdue</th></tr>
      ${Object.entries(cd).sort((a, b) => b[1].calls - a[1].calls || b[1].due - a[1].due).map(([k, v]) => `<tr${k === me ? ' style="background:#FFF7EA"' : ''}><td><b>${esc(k)}</b></td><td>${NC(v.calls, `Calls today – ${k}`, v.ca)}</td><td>${NLd(v.fam.size, `Families called today – ${k}`, v.fa)}</td><td>${NC(v.int, `Interested today – ${k}`, v.ia)}</td><td>${NC(v.notAns, `Not answered today – ${k}`, v.na)}</td><td>${NLd(v.due, `Due today – ${k}`, v.da)}</td><td>${v.over ? `<span class="err" style="margin:0">${NLd(v.over, `Overdue – ${k}`, v.oa)}</span>` : 0}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No calls yet today.</td></tr>'}</table></div>
      <p class="small muted" style="margin:8px 0 0">"Due" and "Overdue" are counted for the caller the family is assigned to. Open <b>Leads &amp; calls</b> → "Due for a call today" to start calling.</p></div>`;
    pane.innerHTML = (myRole() === 'calldesk' ? deskHtml : '') + `<div class="card"><div class="row" style="align-items:center"><h2 class="grow" style="margin:0">Admissions dashboard</h2>
      <select id="dy" style="width:auto">${years.map((yy) => `<option ${yy === y ? 'selected' : ''}>${yy}</option>`).join('')}<option value="" ${!y ? 'selected' : ''}>All years</option></select>
      ${camp === 'BOTH' ? `<select id="dc" style="width:auto"><option value="">Both campuses</option>${['SMART', 'STAR'].map((cc) => `<option value="${cc}" ${cc === c ? 'selected' : ''}>${campusName(cc)}</option>`).join('')}</select>` : ''}</div>
      <div class="kpis">${[['Leads', R_(top, 'Leads + online enquiries', r.lists.top)], ['Still to call / follow up', R_(r.pending, 'Still to call / follow up', r.lists.pending)], ['Interested', R_(r.interested + r.onlineEnq, 'Interested', r.lists.interested)], ['Applied', R_(r.applied, 'Applied', r.lists.applied)], ['Confirmed', R_(r.confirmed, 'Enrolment confirmed', r.lists.confirmed)], ['Lead → confirmed', pct(r.confirmed, top)]].map(([k, v]) => `<div class="kpi"><div class="small muted">${k}</div><b>${v}</b></div>`).join('')}</div></div>
    <div class="card"><h2>Funnel</h2>${steps.map(([k, v, lst], i) => `<div class="fun"><div class="fl">${k}</div><div class="fb"><span style="width:${Math.max(1, (v / max) * 100)}%"></span></div><div class="fv"><b>${R_(v, k, lst)}</b> ${i ? `<span class="small muted">${pct(v, steps[i - 1][1])} of previous</span>` : ''}</div></div>`).join('')}
      <p class="small muted" style="margin:8px 0 0">Online enquiries from the new form count as interested. "Applied" counts children whose ${esc(N('appFee'))} is paid.</p></div>
    ${myRole() === 'calldesk' ? '' : deskHtml}
    <div class="cols2"><div class="card"><h2>Why families were lost <span class="fsum" style="display:inline">${lostTot} (${pct(lostTot, r.leads)} of leads)</span></h2><div class="scroll"><table><tr><th>Reason</th><th>Families</th><th>% of lost</th></tr>${Object.entries(lostBy).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${NUM(v, 'Lost: ' + k, 'lead', lostL[k] || [])}</td><td>${pct(v, lostTot)}</td></tr>`).join('') || '<tr><td class="muted" colspan="3">None</td></tr>'}</table></div></div>
      <div class="card"><h2>By source</h2><div class="scroll"><table><tr><th>Source</th><th>Leads</th><th>Interested</th><th>%</th><th>Lost</th></tr>${group('source').map(([k, v]) => `<tr><td>${esc(k)}</td><td>${NUM(v.n, 'Leads from ' + k, 'lead', v.a)}</td><td>${v.i ? NUM(v.i, 'Interested from ' + k, 'lead', v.ia) : 0}</td><td><b>${pct(v.i, v.n)}</b></td><td>${v.lost ? NUM(pct(v.lost, v.n), 'Lost from ' + k, 'lead', v.la) : '0%'}</td></tr>`).join('')}</table></div></div>
      <div class="card"><h2>Callers</h2><div class="scroll"><table><tr><th>Caller</th><th>Calls</th><th>Families</th><th>"Interested" calls</th><th>%</th></tr>${Object.entries(callsBy).sort((a, b) => b[1].calls - a[1].calls).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${NUM(v.calls, 'Calls by ' + k, 'call', v.ca)}</td><td>${NUM(v.fam.size, 'Families called by ' + k, 'lead', v.fa)}</td><td>${v.int ? NUM(v.int, '"Interested" calls by ' + k, 'call', v.iac) : 0}</td><td><b>${pct(v.int, v.calls)}</b></td></tr>`).join('') || '<tr><td class="muted" colspan="5">No calls</td></tr>'}</table></div></div>
      <div class="card"><h2>By campaign</h2><div class="scroll"><table><tr><th>Campaign / sheet</th><th>Leads</th><th>Interested</th><th>%</th></tr>${group('campaign').slice(0, 15).map(([k, v]) => `<tr><td class="small">${esc(k)}</td><td>${NUM(v.n, 'Leads: ' + k, 'lead', v.a)}</td><td>${v.i ? NUM(v.i, 'Interested: ' + k, 'lead', v.ia) : 0}</td><td><b>${pct(v.i, v.n)}</b></td></tr>`).join('')}</table></div></div>
      <div class="card"><h2>Class asked for</h2><div class="scroll"><table><tr><th>Class</th><th>Children</th></tr>${GRADES.filter((g) => gradeBy[g]).map((g) => `<tr><td>${g}</td><td>${NUM(gradeBy[g], 'Leads asking for ' + g, 'lead', gradeL[g])}</td></tr>`).join('')}</table></div></div>
      <div class="card"><h2>By campus asked</h2><div class="scroll"><table><tr><th>Campus</th><th>Leads</th><th>Interested</th><th>%</th></tr>${group('campus').map(([k, v]) => `<tr><td>${esc(k === 'Not set' ? 'Not decided' : campusName(k))}</td><td>${NUM(v.n, 'Leads: ' + (k === 'Not set' ? 'campus not decided' : campusName(k)), 'lead', v.a)}</td><td>${v.i ? NUM(v.i, 'Interested: ' + (k === 'Not set' ? 'campus not decided' : campusName(k)), 'lead', v.ia) : 0}</td><td><b>${pct(v.i, v.n)}</b></td></tr>`).join('')}</table></div></div></div>
    <div class="card"><h2>Year on year</h2><div class="scroll"><table><tr><th>Year</th><th>Leads</th><th>Interested</th><th>Applied</th><th>Offered</th><th>Confirmed</th><th>Lead → confirmed</th><th>Lost</th></tr>${yoy}</table></div>
      <p class="small muted" style="margin:8px 0 0">Earlier years appear here once their data is brought in.</p></div>`;
    $('#dy').onchange = draw; if ($('#dc')) $('#dc').onchange = draw;
  };
  draw();
}

// ---------- Enquiries & follow-up: who is stuck at which step, so the office can call them ----------
async function paneEnquiries() {
  healPaidEnquiries(); await healLeadStages();
  const pane = $('#pane');
  const formLink = appLink('form=enquiry');
  pane.innerHTML = '<div class="card muted">Loading…</div>';
  let leads = [], studs = [], users = [], fresh = [];
  try {
    [leads, studs] = await Promise.all([loadLeads(), loadStudents()]);
    fresh = (await getDocs(query(collection(db, 'enquiries'), where('status', '==', 'new'), limit(200)))).docs.map((d) => ({ id: d.id, ...d.data() }));
    fresh.sort((a, b) => (b.created?.seconds || 0) - (a.created?.seconds || 0));
    users = (await getDocs(query(collection(db, 'users'), where('role', '==', 'parent')))).docs.map((d) => d.data());
  } catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  const camp = myCampus();
  if (camp !== 'BOTH') leads = leads.filter((l) => !l.campus || l.campus === camp);
  const hasLogin = new Set(users.map((u) => u.mobile));
  const leadBy = Object.fromEntries(leads.map((l) => [l.mobile, l]));
  const td = todayIso();
  const days = (iso) => { if (!iso) return ''; const n = Math.floor((Date.parse(td) - Date.parse(String(iso).slice(0, 10))) / 864e5); return n <= 0 ? 'today' : n === 1 ? '1 day' : `${n} days`; };
  const tsIso = (t) => (t?.seconds ? new Date(t.seconds * 1000 + 5.5 * 3600e3).toISOString().slice(0, 10) : typeof t === 'string' ? t.slice(0, 10) : '');
  const lastCall = (l) => { const c = (l?.calls || []).slice(-1)[0]; return c ? `${dmy((c.at || '').slice(0, 10))} · ${c.outcome || ''}` : 'No call yet'; };
  const formSentOn = (l) => (l.formSentAt || '').slice(0, 10) || l.formSentOn || ((l.calls || []).filter((c) => /send form/i.test(c.outcome || '')).slice(-1)[0]?.at || '').slice(0, 10) || (l.leadDate || '').slice(0, 10);
  // 1. form link sent, enquiry not filled
  const g1 = leads.filter((l) => l.stage === 'Form sent').map((l) => ({ l, since: formSentOn(l), note: l.formSentAt ? `Form link sent ${esc(dmyTime(l.formSentAt + '+05:30'))}${l.formSentBy ? ' by ' + esc(l.formSentBy) : ''}` : '' }));
  // 1b. enquiry received, no app login given yet
  const g0 = leads.filter((l) => ['Enquiry', 'Visited'].includes(l.stage) && !l.appLogin && !hasLogin.has(l.mobile)).map((l) => ({ l, since: l.enquiry?.date || (l.leadDate || '').slice(0, 10) }));
  // 2. login link sent, parent has not signed in
  const g2 = leads.filter((l) => l.appLogin && !hasLogin.has(l.mobile)).map((l) => ({ l, since: l.appLogin }));
  // 3. signed in, application not finished / 4. submitted, ₹500 not paid
  const live = studs.filter((s) => !s.existing && (camp === 'BOTH' || s.campus === camp));
  // pay-first order: signed in → ₹500 → form. A child whose ₹500 is in is never shown as "not paid".
  const g3 = live.filter((s) => s.status === 'Enquiry' && !s.appSubmitted && !s.appFee && hasLogin.has(s.parentMobile)).map((s) => ({ s, l: leadBy[s.parentMobile], since: (s.appUpdated && tsIso(s.appUpdated)) || tsIso(s.created) }));
  const g3b = live.filter((s) => !s.appSubmitted && s.appFee && !['Withdrawn', 'Admission could not be offered'].includes(s.status)).map((s) => ({ s, l: leadBy[s.parentMobile], since: tsIso(s.appFee?.at) || tsIso(s.created),
    note: `${esc(N('appFee'))} paid${s.appFee?.receiptNo ? ' (' + esc(s.appFee.receiptNo) + ')' : ''} – <b>application form not submitted yet</b>` }));
  const g4 = live.filter((s) => s.appSubmitted && !s.appFee).map((s) => ({ s, l: leadBy[s.parentMobile], since: tsIso(s.appSubmittedAt) || tsIso(s.created) }));
  // After the ₹500 – follow up until the child is confirmed AND has a class section
  const paidOn = (s) => tsIso(s.appFee?.at) || tsIso(s.created);
  const plus = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const g5 = live.filter((s) => s.status === 'Application submitted' && s.appFee).map((s) => ({ s, l: leadBy[s.parentMobile], since: paidOn(s), note: `${N('appFee')} paid – <b>no ${esc(N('slot'))} booked yet</b>` }));
  const g6 = live.filter((s) => feeInfo(s).showAdvance).map((s) => { const f = feeInfo(s); return { s, l: leadBy[s.parentMobile], since: paidOn(s), note: `${esc(N('advanceFee'))} ₹10,000 not paid – ${esc(N('reservation'))} ends <b>${esc(dmy(f.resEnd))}</b>` }; });
  const g7 = live.filter((s) => s.status === 'Slot booked' && s.slot?.date && s.slot.date <= plus(td, 2)).map((s) => ({ s, l: leadBy[s.parentMobile], since: s.slot.date < td ? s.slot.date : paidOn(s),
    note: s.slot.date < td ? `<span class="err" style="margin:0">Missed the ${esc(N('slot'))} on ${esc(dmy(s.slot.date))}</span> – call to rebook` : `${esc(N('slot'))} <b>${s.slot.date === td ? 'today' : esc(dmy(s.slot.date))}</b>, ${esc(s.slot.time || '')} – remind to bring the original documents` }));
  const g8 = live.filter((s) => s.status === 'Admission Offered' && feeInfo(s).balance > 0).map((s) => { const f = feeInfo(s); return { s, l: leadBy[s.parentMobile], since: tsIso(s.offeredAt) || paidOn(s), note: `Admission offered – balance <b>${rupees(f.balance)}</b> due on or before ${esc(dmy(f.due))}${f.due < td ? ' <span class="err" style="margin:0">(overdue)</span>' : ''}` }; });
  const g9 = live.filter((s) => ['Documents verified', 'Interaction done', 'Parents Meeting done'].includes(s.status) || (s.status === 'Admission Offered' && feeInfo(s).balance <= 0)).map((s) => ({ s, l: leadBy[s.parentMobile], since: paidOn(s), note: `With the office: <b>${esc(s.status === 'Admission Offered' ? 'fees paid – confirm enrolment' : s.status)}</b>` }));
  const g10 = live.filter((s) => s.status === 'Enrolment Confirmed' && !s.section).map((s) => ({ s, l: leadBy[s.parentMobile], since: paidOn(s), note: `Enrolment confirmed – <b>class section not given yet</b> (${esc(s.grade || '')})` }));
  const old = (r) => (r.since ? Date.parse(r.since) : 0);
  const callers = [...new Set(leads.map((l) => l.telecaller).filter(Boolean))].sort();
  const F = { q: '', camp: '', caller: '', wait: '', sort: 'oldest', res: '' };
  // Result of the last call: interested / call back / not answered / not interested (lost or junk) / no call yet
  const LOST_OUT = OUTCOMES.filter((o) => o[1] === 'Lost' || o[1] === 'Junk').map((o) => o[0]);
  const lastOut = (l) => (l?.calls || []).slice(-1)[0]?.outcome || l?.lastOutcome || '';
  const resOf = (l) => { const o = lastOut(l); if (!o) return 'none'; if (/^Interested/.test(o)) return 'int'; if (LOST_OUT.includes(o) || l?.stage === 'Lost' || l?.stage === 'Junk') return 'lost'; if (/call back/i.test(o)) return 'cb'; if (/not answered/i.test(o)) return 'na'; return 'other'; };
  const ok = (r) => {
    const l = r.l, s = r.s, w = r.since ? Math.floor((Date.parse(td) - Date.parse(r.since)) / 864e5) : 0;
    const text = [l?.parentName, s?.parentName, l?.mobile, s?.parentMobile, s?.name, l?.area, leadNoOf(l), enqNoOf(l), ...(l?.children || []).map((k) => k.name)].join(' ').toLowerCase();
    const res = resOf(l);
    return (!F.q || text.includes(F.q)) && (!F.camp || (s ? s.campus : l?.campus) === F.camp) && (!F.caller || l?.telecaller === F.caller) && (!F.wait || w >= Number(F.wait))
      && (!F.res || (F.res === 'notlost' ? res !== 'lost' : res === F.res));
  };
  // ---------- Today's calls: one list in priority order, so the caller just works down it ----------
  const plus2 = plus(td, 2);
  const called = (l) => (l?.calls || []).some((c) => (c.at || '').slice(0, 10) === td);
  const naRun = (l) => { let n = 0; for (const c of (l?.calls || []).slice().reverse()) { if (/not answered/i.test(c.outcome || '')) n++; else break; } return n; };
  const TIERS = [
    ['Deadline', 'r', [...g6.filter((r) => feeInfo(r.s).resEnd && feeInfo(r.s).resEnd <= plus2), ...g7, ...g8.filter((r) => { const d = String(feeInfo(r.s).due || '').slice(0, 10); return d && d <= plus(td, 7); })], 'Remind them of the date and what they save or need to bring. Offer to help on the phone right now.'],
    ['New enquiry', 'g', g0.filter((r) => !r.since || r.since >= plus(td, -2)), 'Thank them for the enquiry, answer questions, and give the app login today.'],
    ['Paid – stuck', 'g', [...g3b, ...g5], 'They have paid ₹500. Help them submit the form or book the Interaction Slot while you are on the call.'],
    ['Promised call', 'y', leads.filter((l) => l.nextCall && l.nextCall <= td && !['Lost', 'Junk', 'Applied'].includes(l.stage)).map((l) => ({ l, s: studs.find((x) => x.parentMobile === l.mobile && !x.existing), since: l.nextCall, note: `Call back promised for <b>${esc(dmy(l.nextCall))}</b>` })), 'You promised to call back today – start with what they asked last time.'],
    ['₹500 not paid', '', [...g3, ...g6.filter((r) => !(feeInfo(r.s).resEnd && feeInfo(r.s).resEnd <= plus2))], 'Explain the ₹500 and that the form opens right after it. Offer UPI now or payment at the office.'],
    ['Login not used', '', g2, 'Ask if the link opened. Help them set the PIN on the call, or send the link again.'],
    ['Form not filled', '', [...g1, ...g0.filter((r) => r.since && r.since < plus(td, -2))], 'Ask if they still want to visit or apply. Fill the enquiry with them on the phone if they agree.'],
  ];
  const seenQ = new Set(), queue = [], waOnly = [], doneToday = [];
  TIERS.forEach(([tag, col, rows, script], ti) => {
    rows.map((r) => ({ ...r, l: r.l || leadBy[r.s?.parentMobile] })).sort((a, b) => (resOf(b.l) === 'int') - (resOf(a.l) === 'int') || ((b.s?.campus || b.l?.campus) === 'SMART') - ((a.s?.campus || a.l?.campus) === 'SMART') || old(a) - old(b)).forEach((r) => {
      const m = r.s ? r.s.parentMobile : r.l?.mobile; if (!m || seenQ.has(m)) return;
      if (r.l && ['lost'].includes(resOf(r.l))) return;
      seenQ.add(m);
      const item = { ...r, ti, note: `<span class="pill ${col}">${ti + 1} · ${esc(tag)}</span> ${r.note || ''}<div class="small muted" style="margin-top:2px">💬 ${esc(script)}</div>` };
      if (called(r.l)) doneToday.push(item); else if (naRun(r.l) >= 3) waOnly.push(item); else queue.push(item);
    });
  });
  const me = S.profile.name || S.profile.mobile;
  const allCalls = leads.flatMap((l) => (l.calls || []).map((c) => ({ ...c, m: l.mobile })));
  const myToday = allCalls.filter((c) => (c.at || '').slice(0, 10) === td && c.by === me).length;
  const teamToday = allCalls.filter((c) => (c.at || '').slice(0, 10) === td).length;
  const target = Number(S.app.callTarget) || 25;
  const weekAgo = plus(td, -6);
  const wins = (by) => { let n = 0; const first = {};
    allCalls.filter((c) => (c.at || '').slice(0, 10) >= weekAgo && (!by || c.by === by)).forEach((c) => { const d = (c.at || '').slice(0, 10); if (!first[c.m] || d < first[c.m]) first[c.m] = d; });
    Object.entries(first).forEach(([m, d]) => studs.filter((x) => x.parentMobile === m && !x.existing).forEach((x) => {
      [tsIso(x.appFee?.at), tsIso(x.appSubmittedAt), (x.slot?.at || '').slice(0, 10), tsIso(x.advanceFee?.at)].forEach((t) => { if (t && t >= d) n++; }); }));
    return n; };
  const myWins = wins(me), teamWins = wins();
  const pct = Math.min(100, Math.round((myToday / target) * 100));
  const todayCard = `<div class="card" style="border-left:4px solid var(--orange,#E8A33D)"><div class="row" style="align-items:center;gap:16px;flex-wrap:wrap">
      <div class="grow" style="min-width:220px"><h2 style="margin:0 0 4px">Today's calls</h2><div class="small muted">Work down the list from the top – it is already in the best order. Families you called today move to "Done today".</div></div>
      <div style="min-width:220px"><div class="small"><b>${myToday}</b> of ${target} calls today${myToday >= target ? ' 🎉' : ''}</div><div style="height:10px;background:#EEF0F5;border-radius:6px;overflow:hidden;margin:4px 0"><div style="width:${pct}%;height:100%;background:${pct >= 100 ? '#0B7A1F' : '#E8A33D'}"></div></div>
        <div class="small muted">Team today: ${teamToday} calls</div></div>
      <div style="min-width:170px;text-align:center"><div style="font-size:28px;font-weight:700;color:#0B7A1F">${myWins}</div><div class="small">families moved forward after your calls (7 days)</div><div class="small muted">Team: ${teamWins}</div></div></div>
    <div class="small muted" style="margin-top:8px">Order: 1 Deadline in 2 days · 2 New enquiry · 3 Paid ₹500 but stuck · 4 Promised call back · 5 ₹500 not paid · 6 Login not used · 7 Form not filled. Inside each: "Interested" first, Smart Campus first, longest waiting first.</div></div>`;
  const SORTS = { oldest: (a, b) => old(a) - old(b), newest: (a, b) => old(b) - old(a), next: (a, b) => (a.l?.nextCall || '9999').localeCompare(b.l?.nextCall || '9999'),
    name: (a, b) => ((a.s?.parentName || a.l?.parentName || '')).localeCompare(b.s?.parentName || b.l?.parentName || ''), calls: (a, b) => (a.l?.callsMade || 0) - (b.l?.callsMade || 0) };
  const shown = {};
  const row = (r, extra) => {
    const l = r.l, s = r.s, m = s ? s.parentMobile : l.mobile, name = (s && s.parentName) || (l && l.parentName) || 'Parent';
    const kids = s ? `${esc(s.name)} · ${esc(s.grade || '')}${s.appFee ? ' · <span class="pill g">₹500 paid</span>' : ' · <span class="pill">₹500 not paid</span>'}${s.appSubmitted ? ' · <span class="pill g">form submitted</span>' : s.application ? ' · <span class="pill y">form started</span>' : ' · <span class="pill">form not started</span>'}` : (l.children || []).map((k) => `${esc(k.name || '?')} · ${esc(k.grade || '')}`).join(', ');
    return `<div class="item fu" data-m="${esc(m)}" data-s="${s ? esc(s.id) : ''}"><div class="grow">${l ? refsHtml(l) + ' ' : ''}<b>${esc(name)}</b> · ${esc(m)}<div class="small muted">${kids}${l?.area ? ' · ' + esc(l.area) : ''}</div>
      ${r.note ? `<div class="small">${r.note}</div>` : ''}<div class="small">Waiting <b>${esc(days(r.since))}</b> · Last call: ${esc(lastCall(l))}${l?.nextCall ? ` · Next call: <b>${esc(shortDay(l.nextCall))}</b>` : ''}</div></div>
      <div class="row" style="gap:6px"><a class="btn ghost small" href="tel:+91${esc(m)}" onclick="event.stopPropagation()">Call</a>${extra || ''}<button class="btn small" data-open>${l ? 'Record call' : 'Open'}</button></div></div>`;
  };
  const SECS = [];
  const sec = (id, title, help, rows, extra, keep) => { SECS.push({ id, rows, extra, keep }); return `<div class="card" data-fold="${id === 'fq' ? 'open' : ''}" data-key="fu-${id}"><h2>${title} <span class="pill ${rows.length ? 'y' : ''}" id="${id}n">${rows.length}</span></h2><p class="muted small" style="margin:0 0 8px">${help}</p>
    ${id === 'f0' ? '<div class="row" style="margin:0 0 8px"><button class="btn small" id="f0bulk">Give app login on WhatsApp to everyone shown</button><span class="small muted" id="f0bulko"></span></div>' : ''}
    ${id === 'f1' ? `<div class="row" style="margin:0 0 8px"><button class="btn small" id="fbulk">Send the form link on WhatsApp to everyone shown (Not interested are skipped)</button><span class="small muted" id="fbulko"></span></div>` : ''}
    <div class="list" id="${id}"></div></div>`; };
  // Age check: families whose child's age does not fit the class they asked for (age on the cut-off date)
  const AGE_DONE = ['Enrolment Confirmed', 'Withdrawn', 'Admission could not be offered'];
  const ageRows = (() => {
    const out = [], seen = new Set();
    studs.filter((x) => !x.existing && !AGE_DONE.includes(x.status) && (camp === 'BOTH' || x.campus === camp)).forEach((x) => {
      const dob = x.dob || (x.application || {}).dob, gr = (x.application || {}).grade || x.grade, r = ageCheck(dob, gr, x.ageOk);
      seen.add(x.parentMobile + '|' + String(x.name || '').toLowerCase());
      if (r && (!r.ok || (r.warn && !((x.application || {}).ageDeclared || {}).grade))) out.push({ kind: 'students', id: x.id, child: x.name, parent: x.parentName, mobile: x.parentMobile, campus: x.campus, grade: gr, r, done: x.ageInformed, status: x.status || 'Enquiry' });
    });
    leads.forEach((l) => { const e = l.enquiry; if (!e || !e.dob) return; const ch = (l.children || [])[0] || {}, gr = e.grade || ch.grade, nm = e.childName || ch.name || '';
      if (seen.has(l.mobile + '|' + String(nm).toLowerCase()) || studs.some((x) => x.parentMobile === l.mobile)) return;
      const r = ageCheck(e.dob, gr); if (r && (!r.ok || r.warn)) out.push({ kind: 'leads', id: l.id || l.mobile, child: nm, parent: l.parentName, mobile: l.mobile, campus: l.campus || e.campus, grade: gr, r, done: l.ageInformed, status: 'Enquiry' }); });
    return out.sort((a, b) => (!!a.done - !!b.done) || (a.r.ok - b.r.ok));
  })();
  const ageMsg = (x) => { const c = x.campus === 'STAR' ? 'STAR' : 'SMART', ph = (SCHOOL_HEAD[c] || {}).ph || '', nm = x.child || 'your child', cut = niceDay(x.r.cutoff).replace(/^\w+, /, '');
    return `Assalamu Alaikum WRWB and Warm Greetings, ${x.parent || ''},\n\nThank you for choosing Elite Global School for ${nm}.\n\nFor 2027–28 the school goes by the child's age on ${cut}. ${nm} will be ${(x.r.ymd || ymTxt(x.r.age))} on that date.\n\n` +
      (x.r.ok ? `The required age for ${x.grade} is ${ymTxt(x.r.need)}. As ${nm} will be ${(x.r.ymd || ymTxt(x.r.age))}, the admission can be considered on an undertaking letter from the parent (a tick box in the application form, and the signed letter on the Interaction Slot day). Please note this is only a request for consideration – the final decision rests with the school.`
        : `The required age for ${x.grade} is ${ymTxt(x.r.need)}, so ${nm} is eligible for ${x.r.fits || 'a class next year'}${!x.r.fits ? '' : gradesFor(c).includes(x.r.fits) ? '. We will gladly take the application for ' + x.r.fits + ' – please reply YES and we will change it for you' : ', which is at our Smart Campus, Madhavaram. Please reply YES if you would like us to move the application there'}.`) +
      `\n\nFor any question please call us on ${ph}.\n\n— Admissions Office, ${c === 'STAR' ? 'Star Campus, Villivakkam' : 'Smart Campus, Madhavaram'}`; };
  const ageCard = () => !ageRows.length ? '' : `<div class="card" data-fold="${ageRows.some((x) => !x.done) ? 'open' : ''}" data-key="fu-age"><h2>Age check – class does not fit the child's age <span class="pill ${ageRows.some((x) => !x.done) ? 'y' : ''}">${ageRows.filter((x) => !x.done).length}</span></h2>
    <p class="muted small" style="margin:0 0 8px">Age on ${esc(niceDay(ageCfg().cutoff))}. ⛔ = too young for the class asked (the parent cannot submit it). ⚠️ = below the required age – can be considered on an undertaking letter. "WhatsApp" opens a ready message on this phone – you press Send. It is then marked as told.</p>
    <div class="list">${ageRows.map((x, i) => `<div class="item"><div class="grow"><b>${x.r.ok ? '⚠️' : '⛔'} ${esc(x.child || '')}</b> · ${esc(x.grade)} · ${esc(campusShort(x.campus))} · <span class="small">${(x.r.ymd || ymTxt(x.r.age))}${x.r.ok ? '' : x.r.fits ? ' → fits ' + esc(x.r.fits) : ''}</span>
      <div class="small muted">${esc(x.parent || '')} · ${esc(x.mobile || '')} · ${esc(x.status)}${x.done ? ` · <span class="ok">told ${esc(fmtDate(x.done.at))}${x.done.by ? ' by ' + esc(x.done.by) : ''}</span>` : ''}</div></div>
      <div class="row" style="gap:6px"><a class="btn ghost small" href="tel:+91${esc(x.mobile)}">Call</a><a class="btn ${x.done ? 'ghost ' : ''}small" data-agewa="${i}" target="_blank" rel="noopener" href="https://wa.me/91${esc(mobile10(x.mobile))}?text=${encodeURIComponent(ageMsg(x))}">WhatsApp</a></div></div>`).join('')}</div></div>`;
  pane.innerHTML = `<div class="card filters"><div class="row"><input id="eq" class="grow" style="min-width:220px" placeholder="Search name, mobile, child, area or LD / ENQ no.">
      <select id="ec" style="width:auto">${camp === 'BOTH' ? '<option value="">Both campuses</option>' : ''}${(camp === 'BOTH' ? ['SMART', 'STAR'] : [camp]).map((c) => `<option value="${c}">${campusName(c)}</option>`).join('')}</select>
      <select id="et" style="width:auto"><option value="">All callers</option>${callers.map((x) => `<option>${esc(x)}</option>`).join('')}</select>
      <select id="ew" style="width:auto"><option value="">Waiting: any</option><option value="2">Waiting 2+ days</option><option value="7">Waiting 7+ days</option><option value="14">Waiting 14+ days</option></select>
      <select id="eo" style="width:auto"><option value="">Last call: any result</option><option value="int">Interested</option><option value="notlost">Everyone except Not interested</option><option value="cb">Call back later</option><option value="na">Not answered</option><option value="none">No call yet</option><option value="lost">Not interested / lost / wrong number</option></select>
      <select id="es" style="width:auto"><option value="oldest">Sort: Waiting longest first</option><option value="newest">Sort: Newest first</option><option value="next">Sort: Next call date</option><option value="calls">Sort: Fewest calls</option><option value="name">Sort: Name A–Z</option></select></div></div>
    ${todayCard}
    ${sec('fq', 'Call next', 'Top of the list = call first. After the call, press Record call – the family leaves this list for today.', queue, null, true)}
    ${waOnly.length ? sec('fw', 'No answer 3 times – send WhatsApp instead', 'These families did not pick up the last 3 calls. Send a WhatsApp message (Record call → WhatsApp) instead of calling again today.', waOnly, null, true) : ''}
    ${doneToday.length ? sec('fd', 'Done today ✓', 'Already called today – well done.', doneToday, null, true) : ''}
    <div class="card"><div class="row"><div class="grow"><b>Online enquiry form</b><div class="small muted" style="word-break:break-all">${esc(formLink)}</div></div>
      <button class="btn ghost small" id="cpf">Copy link</button><button class="btn ghost small" id="qrf">QR code</button><a class="btn ghost small" href="${esc(formLink)}" target="_blank" rel="noopener">Open</a></div></div>
    <div class="card" data-fold="${fresh.length ? 'open' : ''}" data-key="fu-new"><h2>New online enquiries <span class="pill ${fresh.length ? 'y' : ''}">${fresh.length}</span></h2><p class="muted small" style="margin:0 0 8px">Just filled in on the online form. Within 5 minutes the app adds them to Leads & calls and sends the login link by itself. You can also press <b>Accept + login link</b> now.</p>
      <div class="list">${fresh.length ? fresh.map((r) => `<div class="item"><div class="grow"><b>${esc(r.parentName)}</b> · ${esc(r.mobile)}${r.area ? ' · ' + esc(r.area) : ''}
        <div class="small muted">${(r.children || []).map((c) => `${esc(c.name)} (${esc(c.grade)}, ${campusName(c.campus)})`).join(', ')} · ${esc(fmtDate(r.created))}${r.heardFrom ? ' · ' + esc(r.heardFrom) : ''}${r.transport === 'Yes' ? ' · Transport' : ''}${r.message ? ' · “' + esc(r.message) + '”' : ''}</div><div data-eo></div></div>
        <div class="row" style="gap:6px"><a class="btn ghost small" href="tel:+91${esc(r.mobile)}">Call</a>${myRole() === 'calldesk' ? '' : `<button class="btn small" data-acc="${esc(r.id)}">Accept + login link</button>`}<button class="btn ghost small" data-junk="${esc(r.id)}">Not genuine</button></div></div>`).join('') : '<div class="muted">No new online enquiries.</div>'}</div></div>
    ${ageCard()}
    ${sec('f1', '1 · Form link sent – enquiry not filled', 'The caller sent the enquiry form link, but the parent has not filled it yet. Call and help them fill it, or send the link again (older families got the old form link, so send them the new one).', g1, (r) => `<button class="btn ghost small" data-form>${r.l?.formSentAt ? 'Send form link again' : 'Send form link'}</button>${r.l ? `<a class="btn ghost small" data-wa target="_blank" rel="noopener" href="${esc(waFormLink(r.l))}">WhatsApp from my phone</a>` : ''}`)}
    ${sec('f0', '1b · Enquiry received – no app login yet', 'These families filled the enquiry form but have not been given a parent login. Press "Give app login" for one family, or the button below for everyone shown – each parent gets the login link on WhatsApp.', g0, () => '<button class="btn ghost small" data-again>Give app login</button>')}
    ${sec('f2', '2 · Login link sent – parent has not signed in', 'The parent got the login link but has not set a PIN yet. Call them, or send the link again.', g2, () => '<button class="btn ghost small" data-again>Send link again</button>')}
    ${sec('f3', '3 · Signed in – ₹500 not paid yet', 'The parent has a login but has not paid the ₹500 Application & Registration Fee. Paying comes first; the application form opens after it.', g3)}
    ${sec('f3b', '4 · ₹500 paid – application form not submitted', 'The fee is in. Help the parent finish and submit the form for each child (or fill it with them at the office).', g3b)}
    ${g4.length ? sec('f4', '4b · Form submitted – ₹500 not paid (old order)', 'Families who started before pay-first: the form is submitted but the fee has not come in.', g4) : ''}
    ${sec('f5', '5 · ₹500 paid – Interaction Slot not booked', 'Help the parent choose a date and time in the app (or book it for them from the office).', g5)}
    ${sec('f6', '6 · Reservation Period running – ₹10,000 not paid', 'Remind the parent: paying the Advance Enrolment Fee before the date saves ₹5,000.', g6)}
    ${sec('f7', '7 · Interaction Slot – today, in the next 2 days, or missed', 'Remind them to come with the original documents; call anyone who missed the slot to rebook.', g7)}
    ${sec('f8', '8 · Admission offered – balance fees not paid', 'Remind the parent of the balance and the due date.', g8)}
    ${sec('f9', '9 · With the office (no parent action needed)', 'Documents verified, Student Interaction or Parents Meeting done, or fees paid – the office takes the next step.', g9)}
    ${sec('f10', '10 · Enrolment confirmed – class section not given', 'Admission is complete only when the child has a class section. The office sets it on the student page.', g10)}`;
  foldCards(pane);
  $$('[data-agewa]', pane).forEach((a) => a.addEventListener('click', () => { const x = ageRows[+a.dataset.agewa]; const v = { at: new Date().toISOString(), by: S.profile.name || S.profile.mobile };
    updateDoc(doc(db, x.kind, x.id), { ageInformed: v }).then(() => { x.done = v; a.classList.add('ghost'); a.closest('.item').querySelector('.muted').insertAdjacentHTML('beforeend', ` · <span class="ok">told now</span>`); }).catch(() => {}); }));
  freezeBar(pane);
  const drawSecs = () => SECS.forEach((x) => {
    const rows = x.keep ? x.rows.filter(ok) : x.rows.filter(ok).sort(SORTS[F.sort]), n = shown[x.id] || (x.keep ? 15 : 20);
    $('#' + x.id + 'n').textContent = rows.length === x.rows.length ? rows.length : `${rows.length} of ${x.rows.length}`;
    $('#' + x.id).innerHTML = rows.length ? rows.slice(0, n).map((r) => row(r, x.extra && x.extra(r))).join('') + (rows.length > n ? `<div style="text-align:center;margin-top:8px"><button class="btn ghost small" data-more="${x.id}">Show ${Math.min(20, rows.length - n)} more (${rows.length - n} left)</button></div>` : '') : '<div class="muted">Nobody here.</div>';
    bindRows($('#' + x.id));
    const mb = $(`[data-more="${x.id}"]`); if (mb) mb.onclick = () => { shown[x.id] = n + 20; drawSecs(); };
  });
  [['#eq', 'q'], ['#ec', 'camp'], ['#et', 'caller'], ['#ew', 'wait'], ['#es', 'sort'], ['#eo', 'res']].forEach(([sel, k]) => ($(sel).oninput = $(sel).onchange = () => { F[k] = k === 'q' ? $(sel).value.trim().toLowerCase() : $(sel).value; Object.keys(shown).forEach((x) => delete shown[x]); drawSecs(); }));
  $('#qrf').onclick = showFormQr;
  $('#cpf').onclick = () => navigator.clipboard.writeText(formLink).then(() => toast('Form link copied.'));
  $$('[data-junk]').forEach((b) => (b.onclick = () => busy(b, async () => { try { await updateDoc(doc(db, 'enquiries', b.dataset.junk), { status: 'junk', handledBy: S.profile.name || '' }); paneEnquiries(); } catch (e) { toast(niceError(e)); } })));
  $$('[data-acc]').forEach((b) => (b.onclick = () => busy(b, async () => {
    const r = fresh.find((x) => x.id === b.dataset.acc), out = $('[data-eo]', b.closest('.item'));
    try {
      const m = mobile10(r.mobile), kids = (r.children || []).filter((c) => c.name);
      const l0 = leadBy[m] || {};
      const eno = r.no || await nextNo('enq');
      const enq = { id: r.id, no: eno, date: todayIso(), address: r.address || '', landmark: r.landmark || '', relation: r.relation || '', email: r.email || '', heardFrom: r.heardFrom || '', referredBy: r.referredBy || '',
        sibling: r.sibling || '', transport: r.transport || '', visitPref: r.visitPref || '', message: r.message || '', dob: kids[0]?.dob || '', gender: kids[0]?.gender || '', currentSchool: kids[0]?.currentSchool || '' };
      const lead = { mobile: m, parentName: r.parentName || l0.parentName || '', email: r.email || l0.email || '', area: r.area || l0.area || '', campus: kids[0]?.campus || l0.campus || '',
        children: [...(l0.children || []).filter((k) => k.name && k.name !== '?' && !kids.some((c) => c.name.toLowerCase() === k.name.toLowerCase())), ...kids.map((c) => ({ name: c.name, grade: c.grade || '' }))],
        stage: 'Enquiry', enquiry: enq, nextCall: todayIso(), ids: [...new Set([...(l0.ids || []), eno])], updated: serverTimestamp() };
      if (!leadBy[m]) Object.assign(lead, { leadNo: await nextNo('lead'), source: 'Online form', leadDate: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19), year: admYear(todayIso()), callsMade: 0, calls: [], reason: '' });
      await setDoc(doc(db, 'leads', m), lead, { merge: true });
      await updateDoc(doc(db, 'enquiries', r.id), { status: 'accepted', handledBy: S.profile.name || '', no: eno });
      await giveAppLogin({ id: m, ...l0, ...lead }, out);
      b.disabled = true; b.textContent = 'Done';
    } catch (e) { toast(niceError(e)); }
  })));
  function bindRows(root) { $$('.fu', root).forEach((el) => {
    const m = el.dataset.m, sid = el.dataset.s, l = leadBy[m];
    $('[data-open]', el).onclick = () => { if (l) leadDetail(l, () => paneEnquiries()); else studentDetail(studs.find((x) => x.id === sid)); };
    const wb = $('[data-wa]', el); if (wb) wb.addEventListener('click', () => markFormSent(l, 'from phone'));
    const fb = $('[data-form]', el);
    if (fb) fb.onclick = () => busy(fb, async () => { if (await sendFormLink(l)) { fb.textContent = 'Sent ✓'; fb.disabled = true; } });
    const again = $('[data-again]', el);
    if (again) again.onclick = () => busy(again, async () => { const box = document.createElement('div'); el.after(box); try { await giveAppLogin(l, box); } catch (e) { toast(niceError(e)); } });
  }); }
  drawSecs();
  const f0b = $('#f0bulk');
  if (f0b) f0b.onclick = async () => {
    const list = SECS.find((x) => x.id === 'f0').rows.filter(ok).map((r) => r.l).filter((l) => l && !l.appLogin);
    if (!list.length) return toast('Nobody shown here needs a login.');
    if (!await askConfirm(`Give the app login to ${list.length} famil${list.length > 1 ? 'ies' : 'y'}? Each parent gets the login link on WhatsApp.`)) return;
    f0b.disabled = true; let ok2 = 0, no = 0; const sink = document.createElement('div');
    for (let i = 0; i < list.length; i++) {
      $('#f0bulko').textContent = `Giving login ${i + 1} of ${list.length}… keep this page open.`;
      try { await giveAppLogin(list[i], sink); ok2++; } catch (e) { no++; console.warn(e); }
      await new Promise((w) => setTimeout(w, 400));
    }
    $('#f0bulko').textContent = `Done: ${ok2} famil${ok2 === 1 ? 'y' : 'ies'} got the login link${no ? `, ${no} could not be done (open them one by one)` : ''}.`;
    f0b.disabled = false; cacheClear();
  };
  const fbk = $('#fbulk');
  if (fbk) fbk.onclick = async () => {
    const shownL = SECS.find((x) => x.id === 'f1').rows.filter(ok).map((r) => r.l).filter(Boolean);
    const skipLost = shownL.filter((l) => resOf(l) === 'lost').length;
    const list = shownL.filter((l) => resOf(l) !== 'lost' && !(l.formSentAt && l.formSentAt.slice(0, 10) === todayIso()));
    if (!list.length) return toast(skipLost ? 'Nobody to send to – the families shown are Not interested or already got the link today.' : 'Everyone shown here already got the link today.');
    if (!await askConfirm(`Send the enquiry form link on WhatsApp to ${list.length} famil${list.length > 1 ? 'ies' : 'y'}?\n\nSkipped: anyone who already got it today${skipLost ? `, and ${skipLost} marked Not interested / lost / wrong number` : ''}.`)) return;
    fbk.disabled = true; let ok2 = 0, no = 0;
    for (let i = 0; i < list.length; i++) {
      $('#fbulko').textContent = `Sending ${i + 1} of ${list.length}… keep this page open.`;
      if (await sendFormLink(list[i], true)) ok2++; else no++;
    }
    $('#fbulko').textContent = `Done: ${ok2} sent${no ? `, ${no} not sent (already sent in the last 6 hours, or WhatsApp is off)` : ''}.`;
    fbk.disabled = false; drawSecs();
  };
}

// The enquiry form link on WhatsApp (approved Gallabox template egs_enquiry_form). Any staff, call desk included.
// The server sends to the same number at most once in 6 hours.
async function sendFormLink(l, quiet) {
  if (!l || mobile10(l.mobile).length !== 10) { if (!quiet) toast('No valid mobile number.'); return false; }
  try {
    const r = await callScript({ action: 'wa', event: 'form', mobile: mobile10(l.mobile), name: l.parentName || 'Parent', child: (l.children || []).map((k) => k.name).filter((n) => n && n !== '?' && !/^Child( \d+)? of /.test(n)).join(' & ') || 'your child' });
    if (!r.sent) { if (!quiet) waFailBox(l, r.reason); return false; }
    const ch = { formSentAt: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19), formSentBy: S.profile.name || S.profile.mobile || '', updated: serverTimestamp() };
    if (['New', 'Not answered', 'Call back', 'Lost', ''].includes(l.stage || '')) ch.stage = 'Form sent';
    if (!l.nextCall || l.nextCall < todayIso()) ch.nextCall = new Date(Date.now() + 5.5 * 3600e3 + 2 * 864e5).toISOString().slice(0, 10);
    if (!l.telecaller && S.profile.name) ch.telecaller = S.profile.name;
    try { await updateDoc(doc(db, 'leads', l.id || mobile10(l.mobile)), ch); Object.assign(l, ch); } catch (e) { console.warn(e); }
    if (!quiet) toast('Enquiry form link sent on WhatsApp.');
    return true;
  } catch (e) { if (!quiet) toast(niceError(e)); return false; }
}

// ---------- parent: application form ----------
// Fee offer shown to the parent BEFORE the ₹500 is paid, so they know what they save by acting early
function offerBox(k) {
  return ''; // 18 Dec 2026: the fee offer is shown only after the application fee is paid (Reservation Period pop-up)
  if (k.appFee) return '';
  const camp = (k.application || {}).campus || k.campus, today = isoDay(new Date());
  if (camp === 'SMART' && today <= FEE.waiverSmartTill)
    return `<div class="offer"><b>🎉 ${esc(N('waiver'))} – save ₹25,000</b><br>Submit the application and pay the ₹500 application fee by <b>${esc(niceDay(FEE.waiverSmartTill))}</b>, and the ₹25,000 ${esc(N('enrolFee'))} for ${esc(k.name)} becomes <b>₹0</b>.</div>`;
  if (today >= FEE.concessionFrom[camp] && today <= FEE.concessionTill)
    return `<div class="offer"><b>🎉 ${esc(N('concession'))} – save ₹5,000</b><br>After the ₹500 application fee, pay the ₹10,000 ${esc(N('advanceFee'))} within <b>5 working days</b>, and the ${esc(N('enrolFee'))} is <b>₹20,000 instead of ₹25,000</b>. Offer open till ${esc(niceDay(FEE.concessionTill))}.</div>`;
  return '';
}
function parentAppBox(k) {
  if (k.status !== 'Enquiry' && !k.appSubmitted) return '';
  if (k.appSubmitted && !k.appFee) return `<div class="note" style="margin-top:12px"><b>Application received.</b> ${k.application?.payment?.utr ? `Your ₹500 UPI payment (ref. ${esc(k.application.payment.utr)}) is being checked by the office. You'll get the receipt on WhatsApp.` : `Please pay the ${esc(N('appFee'))} of ₹500 at the campus office.`} <button class="btn ghost small" data-app="${k.id}" style="margin-left:6px">View application</button></div>`;
  if (k.appSubmitted) return `<div class="carried" style="margin-top:12px">✓ <b>Application received.</b> The office is confirming it. You can choose your ${esc(N('slot'))} as soon as it is confirmed – please refresh (↻) in a little while.</div>`;
  if (payFirst(k)) {
    const paid = appFeeIn(k), begun = !!k.appUpdated;
    return `${paid ? '' : offerBox(k)}<div class="todo"><div class="kicker" style="margin:0">What to do now</div>
    <div class="todoh">${paid ? `Fill ${esc(k.name)}'s application form` : `Apply for ${esc(k.name)}`}</div>
    <p>${paid ? `${k.appFee ? `✓ ₹500 received${k.appSlNo ? ` · Application No. <b>${esc(k.appSlNo)}</b>` : ''}.` : '✓ Your ₹500 payment is being checked by the office.'} ${begun ? 'Your answers are saved – continue from where you stopped.' : 'Now fill in the details and upload the documents.'}` : 'It takes about 15 minutes. See what to keep ready, pay the ₹500 Application &amp; Registration Fee, then fill in the details.'}</p>
    <button class="btn block todob" data-app="${k.id}">${paid ? (begun ? 'Continue the application form' : 'Fill the application form') : 'Start the application'} →</button></div>`;
  }
  const started = !!k.application;
  return `${offerBox(k)}<div class="todo"><div class="kicker" style="margin:0">What to do now</div>
    <div class="todoh">${started ? `Finish ${esc(k.name)}'s application form` : `Fill ${esc(k.name)}'s application form`}</div>
    <p>${started ? 'Your answers are saved. Continue from where you stopped.' : 'It takes about 15 minutes. Keep these ready: your child\'s photo, birth certificate and Aadhaar, and a parent\'s Aadhaar.'}</p>
    <button class="btn block todob" data-app="${k.id}">${started ? 'Continue the application form' : 'Start the application form'} →</button></div>`;
}
// Aadhaar numbers carry a Verhoeff check digit: this catches typing mistakes
const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const aadhaarOk = (n) => { const d = String(n || '').replace(/\D/g, ''); if (!/^[2-9]\d{11}$/.test(d)) return false; let c = 0; d.split('').reverse().forEach((x, i) => (c = VD[c][VP[i % 8][+x]])); return c === 0; };
const fmtAadhaar = (n) => String(n || '').replace(/\D/g, '').replace(/(\d{4})(?=\d)/g, '$1 ');
const RELIGIONS = ['Hindu', 'Muslim', 'Christian', 'Jain', 'Sikh', 'Buddhist', 'Other'];
const TONGUES = ['Tamil', 'Telugu', 'Malayalam', 'Kannada', 'Urdu', 'Hindi', 'English', 'Other'];
const INCOME = ['Below ₹25,000', '₹25,000 – ₹50,000', '₹50,000 – ₹1 lakh', 'Above ₹1 lakh', 'Prefer not to say'];
const LANGS = ['Tamil', 'Hindi', 'French', 'Arabic'];
const APP_STEPS = ['Applying to', 'Child', 'Parents', 'Home & school', 'Other details', 'Documents & payment'];
// Documents: req = must be uploaded before submitting (when upload is switched on)
const DOC_LIST = [
  { k: 'photo', l: 'Passport-size photo of the child', n: 'Recent, plain light background', req: true, photo: true },
  { k: 'birth', l: "Child's birth certificate", req: true },
  { k: 'aadhaar', l: "Child's Aadhaar card", n: 'Front side', req: true, ind: true },
  { k: 'fatherAadhaar', l: "Father's Aadhaar card", n: "Father's or mother's is needed", ind: true },
  { k: 'motherAadhaar', l: "Mother's Aadhaar card", n: "Father's or mother's is needed", ind: true },
  { k: 'passport', l: "Child's passport", n: 'Photo page and address page', req: true, fx: true },
  { k: 'visa', l: 'Visa or OCI card', n: 'Valid visa page, or the OCI card', req: true, fx: true },
  { k: 'frro', l: 'FRRO registration / Residential Permit', n: 'If staying in India more than 180 days', fx: true },
  { k: 'parentPassport', l: "Father's or mother's passport", n: 'Photo page', req: true, fx: true },
  { k: 'address', l: 'Address proof', n: 'EB bill, rental agreement or gas bill', req: true },
  { k: 'tc', l: 'Transfer Certificate (TC)', n: 'Grade 1 and above; can be uploaded later' },
  { k: 'report', l: 'Last report card', n: 'If the child went to school' },
  { k: 'community', l: 'Community certificate', n: 'If applicable', ind: true }
];
const FAMILY_KEYS = ['father', 'mother', 'address', 'email', 'livesWith', 'religion', 'community', 'caste', 'motherTongue', 'nationality', 'foreign', 'state', 'reason'];
const campusShort = (c) => (c === 'STAR' ? 'Star Campus, Villivakkam' : 'Smart Campus, Madhavaram');
const uploadOn = () => !!S.app.uploadUrl;
// UPI payment of the ₹500 (until Cashfree is approved). One UPI ID per campus, set in Admin > Settings.
const upiFor = (c) => (c === 'STAR' ? S.app.upiStar : S.app.upiSmart) || '';
const payOn = (c) => cfOn() || !!upiFor(c || 'SMART');
// The ₹10,000 Advance Enrolment Fee is paid at the campus office until Cashfree Easy Split is ready (Admin > Settings).
const advOnline = (c) => payOn(c) && !S.app.advOffline;
function advOfficeBox(k) {
  const f = feeInfo(k), m = modalBox('Please pay at the campus office', `<p style="margin:10px 0 8px">Online payment of the <b>₹10,000</b> is not available right now. Kindly pay it at the campus office – <b>cash, UPI, card or cheque</b>${f.resEnd ? ` – by <b>${esc(niceDay(f.resEnd))}</b>` : ''}, so you still save ₹5,000.</p>
    <p class="small muted" style="margin:0 0 12px">${k.campus === 'STAR' ? 'Star Campus, Villivakkam · WhatsApp 94980 70404' : 'Smart Campus, Madhavaram · 96777 92342'}</p><button class="btn block" id="aobok">OK</button>`);
  $('#aobok', m).onclick = () => m.remove();
}


// ---------- front page: read this before starting ----------
// Pay-first (from 21 Dec 2026): new applicants pay the ₹500 first, then fill the form. Parents who had already
// started the form (saved a draft) or paid / claimed the old way keep the old order: form first, then ₹500.
const payFirst = (k) => !!(k.application && k.application.payFirst) || (!k.appFee && !k.appSubmitted && !(k.application && k.application.payment) && !k.appUpdated && !(k.parentPay || {}).app);
const appFeeIn = (k) => !!k.appFee || !!(k.application && k.application.payment);
function viewPayFirst(k) {
  const a = k.application || {}, camp = a.campus || k.campus, nm = esc(k.name), parent = esc(String(S.profile?.name || '').split(' ')[0]);
  const tel = camp === 'STAR' ? '94980 70404' : '96777 92342';
  const docs = DOC_LIST.filter((d) => !d.fx).map((d) => `<li>${esc(d.l)}${d.n ? ` <span>(${esc(d.n)})</span>` : ''}</li>`).join('');
  document.body.dataset.view = 'parent';
  render(`<div class="wrap">${topBar(`Apply for ${k.name}`, 'Elite Global School')}<div class="body pf">
    <section class="pfhello"><h2>Welcome to Elite Global School${parent ? ', ' + parent : ''} 🌱</h2><p>We're glad you're considering us for <b>${nm}</b> (${esc(a.grade || k.grade)}, ${esc(campusShort(camp))}). Here is everything you need, step by step.</p><span class="pftime">⏱ About 15 minutes</span></section>
    <section class="card pfsteps">
      <div class="pfs"><div class="pfn">1</div><div><h3>Keep these ready</h3><p>Photos or scans on your phone are fine. No Aadhaar for your child yet? That's okay.</p><ul class="pfdocs">${docs}</ul></div></div>
      <div class="pfs"><div class="pfn gold">2</div><div style="flex:1"><h3>${esc(N('appFee'))}</h3><div class="pffee"><span>One-time, per child</span><b>₹500</b></div>
        <p>This registers ${nm}'s application and gives you an <b>Application No.</b> You get a receipt in the app and on WhatsApp. Not refundable.</p></div></div>
      <div class="pfs"><div class="pfn">3</div><div><h3>Fill in the details and upload</h3><p>Take your time – the form saves as you go, and you can finish later.</p></div></div>
      <div class="pfs"><div class="pfn">4</div><div><h3>Book your ${esc(N('slot'))}</h3><p>A friendly visit to the campus for you and ${nm}. Please bring the original documents that day.</p></div></div>
    </section>
    <details class="card pfhow"><summary><b>How admission works</b> <span class="small muted">– from application to the first day of school</span></summary>
      <ol class="plist">
        <li><b>${esc(N('appFee'))}</b> – ₹500; you get your Application No. and receipt.</li>
        <li><b>Application form</b> – fill in the details and upload the documents, then submit.</li>
        <li><b>${esc(N('slot'))}</b> – choose a date and time in the app after submitting the form.</li>
        <li><b>Documents verified</b> – on that day, bring the originals with one photocopy each; the office checks them against your uploads.</li>
        <li><b>${esc(N('assessment'))}</b> – about 2 hours with your child.</li>
        <li><b>${esc(N('parentsMeeting'))}</b> – with the Principal and Vice Principal, the same day or the next working day.</li>
        <li><b>${esc(N('offered'))}</b> – decided on age, documents and seats; the admission number is sent on WhatsApp.</li>
        <li><b>Term 1 fee</b> – on or before 10 calendar days from the day the admission is confirmed (5 calendar days from 06 Feb 2027).</li>
        <li><b>${esc(N('confirmed'))}</b> – books and kits by 5 April 2027; school reopens on 7 April 2027.</li>
      </ol></details>
    <div class="pfhelp">🤝 <b>Need help at any step?</b> We're happy to guide you. Smart Campus <a href="tel:+919677792342">96777 92342</a> · Star Campus <a href="https://wa.me/919498070404" target="_blank" rel="noopener">94980 70404 (WhatsApp)</a></div>
    <button class="btn block" id="go" style="margin-top:14px">I'm ready – continue to the ₹500 fee</button>
    <button class="btn ghost block" id="office" style="margin-top:8px">I'd rather pay at the campus office</button>
    <div id="offmsg"></div>
    <button class="linkbtn" id="later" style="display:block;margin:10px auto 0">I'll do it later</button>
    <p class="small muted" style="text-align:center;margin:18px 0 0">By continuing you accept the school's <a href="terms.html" target="_blank" rel="noopener">Terms &amp; Conditions</a>. Admission is given only on the basis of the child's age, documents and seat availability.</p>
  </div></div>`);
  bindOut();
  $('#later').onclick = () => viewParent();
  $('#office').onclick = () => { $('#offmsg').innerHTML = `<div class="note" style="margin-top:10px">Please pay ₹500 at the ${esc(campusShort(camp))} office (cash, UPI or card) – call <a href="tel:+91${tel.replace(/\D/g, '')}">${tel}</a> for the timings. As soon as the office records it, the application form opens here in the app and you get the receipt on WhatsApp.</div>`; };
  $('#go').onclick = () => busy($('#go'), async () => {
    try { await updateDoc(doc(db, 'students', k.id), { 'application.payFirst': true }); } catch (e) { /* the flag only fixes the order; carry on */ }
    k.application = { ...(k.application || {}), payFirst: true };
    if (cfOn()) return cfPay(k, 'app').catch((e) => toast(e.message || niceError(e)));
    viewPay(k, { amount: FEE.app, title: N('appFee'), campus: camp, back: () => viewPayFirst(k),
      onDone: async (pm) => { await updateDoc(doc(db, 'students', k.id), { 'application.payment': pm, 'application.payFirst': true, appUpdated: serverTimestamp() });
        k.application = { ...(k.application || {}), payment: pm, payFirst: true }; toast('Thank you! The office will confirm the payment. You can fill the form now.'); viewApplication(k); } });
  });
}
function viewAppIntro(k) {
  const a = k.application || {};
  const camp = a.campus || k.campus, grade = a.grade || k.grade;
  const started = !!k.application, online = payOn(camp);
  const steps = [
    k.appFee ? `<b>${N('appFee')}</b> – ₹500 received ✓${k.appSlNo ? ` (Application No. ${esc(k.appSlNo)})` : ''}. Now fill this form and upload the documents.` : `<b>Application</b> – fill this form, upload the documents and pay the ${N('appFee')} of ₹500${online ? ' online' : ' at the campus office'}. That day is Day 0.`,
    `<b>${N('slot')}</b> – choose a date and time in the app, ${k.appFee ? 'right after submitting the form' : 'right after paying the ₹500'}.`,
    `<b>Documents verified</b> – on that day, bring the originals with one photocopy each; the office checks them against your uploads.`,
    `<b>${N('assessment')}</b> – about 2 hours with your child. It is not an entrance test.`,
    `<b>${N('parentsMeeting')}</b> – with the Principal and Vice Principal, the same day or the next working day.`,
    `<b>${N('offered')}</b> – decided on age, documents and seats; admission number sent on WhatsApp.`,
    `<b>Term 1 fee</b> – on or before 10 calendar days from the day the admission is confirmed (5 calendar days from 06 Feb 2027).`,
    `<b>${N('confirmed')}</b> – books and kits by 5 April 2027; school reopens 7 April 2027.`
  ];
  const docLine = (d) => `<li>${esc(d.l)}${d.req ? ' <b class="rq">*</b>' : ''}${d.n ? ` <span class="muted">– ${esc(d.n)}</span>` : ''}</li>`;
  document.body.dataset.view = 'parent';
  render(`<div class="wrap flat">${topBar('Before you start', 'Application form · 2027–28')}<div class="body">
  <div class="panel">
    <div class="ph">Application for Admission 2027–28</div>
    <div class="pbody center-txt">
      <div class="pkid">${esc(k.name)} <span>·</span> ${esc(grade)} <span>·</span> ${esc(campusShort(camp))}</div>
      <div class="small muted">Wrong campus or class? You can change it in step 1 of the form.</div>
    </div>
    <div class="ph">How admission works</div>
    <ol class="plist">${steps.map((t) => `<li>${t}</li>`).join('')}</ol>
    <div class="ph">Keep these documents ready</div>
    <div class="pbody"><p class="small" style="margin:0 0 6px">${uploadOn() ? 'Upload a clear photo or PDF of each in the form, and bring the originals with one photocopy each to the Parents Meeting.' : 'Bring the originals with one photocopy each to the Parents Meeting.'} <b class="rq">*</b> = required</p>
      <ul class="plist two">${DOC_LIST.filter((d) => !d.fx).map(docLine).join('')}</ul>
      <p class="small" style="margin:6px 0 0"><b>Foreign nationals:</b> instead of Aadhaar – child's passport, visa or OCI card, FRRO registration (if staying more than 180 days) and a parent's passport.</p></div>
    ${uploadOn() ? `<div class="ph">Photo and file rules</div>
    <ul class="plist">
      <li><b>Files:</b> photo (JPG or PNG) or PDF, one per document, up to 5 MB. Large photos are reduced automatically.</li>
      <li><b>Documents:</b> flat on a table, in daylight, all four corners showing, at least 1000 pixels on the shorter side. No WhatsApp-forwarded photos.</li>
      <li><b>Child's photo:</b> passport style, plain light background, face clearly visible, at least 600 × 600 pixels.</li>
    </ul>` : ''}
    <div class="pbody">
      <div class="navrow"><button class="btn ghost" id="back">Back</button><button class="btn grow" id="go">${started ? 'Continue application' : 'Start application'}</button></div>
      <p class="small muted" style="text-align:center;margin:16px 0 0">By continuing you accept the school's <a href="terms.html" target="_blank" rel="noopener">Terms &amp; Conditions</a>. Admission is given only on the basis of the child's age, documents and seat availability. The ${esc(N('appFee'))} of ₹500 is not refundable.</p>
    </div>
  </div></div></div>`);
  bindOut();
  $('#back').onclick = () => viewParent();
  $('#go').onclick = () => viewApplication(k);
}

// ---------- files: check, shrink, upload to Google Drive (via Apps Script) ----------
function readAsBase64(blob) {
  return new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => bad(new Error('Could not read the file.')); r.readAsDataURL(blob); });
}
async function prepareFile(file, isPhoto) {
  const MB = 1024 * 1024;
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    if (isPhoto) throw new Error("Please upload the child's photo as a picture (JPG or PNG), not a PDF.");
    if (file.size > 5 * MB) throw new Error('This PDF is bigger than 5 MB. Please take a photo of the document instead.');
    return { blob: file, mime: 'application/pdf' };
  }
  if (!/^image\//.test(file.type)) throw new Error('Please choose a photo (JPG or PNG) or a PDF.');
  if (file.size > 25 * MB) throw new Error('This file is too big. Please choose a smaller photo.');
  let bmp;
  try { bmp = await createImageBitmap(file); } catch (e) { throw new Error('This photo could not be opened. Please take it again with the camera, or choose a JPG or PNG.'); }
  const short = Math.min(bmp.width, bmp.height), min = isPhoto ? 600 : 1000;
  if (short < min) throw new Error(`This photo is too small (${bmp.width} × ${bmp.height} pixels) and may not be readable. Please take a fresh photo with your camera – at least ${min} pixels on the shorter side.`);
  const max = isPhoto ? 1200 : 2200, sc = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
  return { blob, mime: 'image/jpeg' };
}
// ---------- Apps Script (documents + Cashfree payments) ----------
async function callScript(body, raw) {
  if (vaOn()) throw new Error('View as: nothing is sent while you are viewing the app as someone else.');
  if (!S.app.uploadUrl) throw new Error('This is not switched on yet. Please contact the school office.');
  const idToken = await auth.currentUser.getIdToken();
  let res;
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 30000);
  try { res = await fetch(S.app.uploadUrl, { method: 'POST', body: JSON.stringify({ ...body, idToken }), signal: ctl.signal }); }
  catch (e) { throw new Error(e.name === 'AbortError' ? 'The school server is taking too long. Please try again in a minute.' : 'No internet connection. Please try again.'); }
  finally { clearTimeout(tm); }
  let out = {};
  try { out = await res.json(); } catch (e) { throw new Error('The school server did not answer. Please try again.'); }
  if (!out.ok && !(raw && !out.error)) throw new Error(out.error || 'Something went wrong. Please try again.');
  return out;
}
// Automatic WhatsApp (Gallabox, via Apps Script). Never blocks the screen; quietly does nothing if not set up.
// When the automatic WhatsApp could not be sent: say so plainly and offer "WhatsApp from my phone"
function waFailBox(l, reason) {
  const why = reason === 'already sent' ? 'It was already sent to this number in the last 6 hours.' : reason === 'off' ? 'Automatic WhatsApp is switched off.' : 'Gallabox did not accept it' + (reason ? ` (${reason})` : '') + '.';
  const m = modalBox('WhatsApp not sent automatically', `<p>${esc(why)}</p><p>Please send it from your phone now – the message with the new form link is ready:</p>
    <p><a class="btn" target="_blank" rel="noopener" href="${esc(waFormLink(l))}" id="wafb">WhatsApp from my phone</a></p>`);
  $('#wafb', m).addEventListener('click', () => markFormSent(l, 'from phone'));
}
function notifyWA(event, extra = {}) {
  if (!S.app.uploadUrl || S.app.waAuto === false) return;
  callScript({ action: 'wa', event, ...extra }).then((r) => { if (r.sent) toast('WhatsApp message sent to the parent.'); else if (r.reason && /approved|Gallabox/.test(r.reason)) console.warn('WhatsApp not sent: ' + r.reason); }).catch((e) => console.warn('WhatsApp: ' + e.message));
}
const cfOn = () => !!(S.app.cashfree && S.app.uploadUrl);
function loadCashfree() {
  if (window.Cashfree) return Promise.resolve(window.Cashfree);
  return new Promise((ok, bad) => { const sc = document.createElement('script'); sc.src = 'https://sdk.cashfree.com/js/v3/cashfree.js'; sc.onload = () => ok(window.Cashfree); sc.onerror = () => bad(new Error('Could not open the payment page. Please check your internet.')); document.head.appendChild(sc); });
}
// Opens Cashfree's secure page. The amount is worked out by the school server, not by the phone.
async function cfPay(k, purpose, amount) {
  toast('Opening the secure payment page…');
  const o = await callScript({ action: 'cfCreate', studentId: k.id, purpose, amount });
  if (o.linkUrl) { location.href = o.linkUrl; return; } // Cashfree's own payment page (Payment Link) – comes back with ?paid=…
  const Cf = await loadCashfree();
  await Cf({ mode: o.mode }).checkout({ paymentSessionId: o.sessionId, redirectTarget: '_self' });
}
async function afterCashfree(orderId) {
  history.replaceState(null, '', location.pathname);
  const show = (msg) => render(`<div class="wrap"><div class="center"><h2>Checking your payment…</h2><p class="muted">${msg}</p></div></div>`);
  let r = null;
  for (let i = 1; i <= 3; i++) {
    show(`Please wait a moment. (check ${i} of 3)`);
    try { r = await callScript({ action: 'cfVerify', orderId }); if (r.status === 'PAID') break; } catch (e) { r = { error: e.message }; }
    if (i < 3) await new Promise((w) => setTimeout(w, 3000));
  }
  const paid = r && r.status === 'PAID';
  render(`<div class="wrap"><div class="center"><div style="font-size:52px">${paid ? '✅' : '⏳'}</div><h2>${paid ? `Payment received – ₹${Number(r.amount).toLocaleString('en-IN')}` : 'Payment not confirmed yet'}</h2>
    <p class="muted">${paid ? 'Thank you. The receipt is in the app under the child\'s card.' : r?.error ? esc(r.error) : `Cashfree says: ${esc(r?.status || 'pending')}. If money was taken from your account, it will show here within a few minutes.`}</p>
    <p class="small muted">Reference: ${esc(orderId)}</p>
    <div class="row" style="justify-content:center;gap:10px">${paid ? '' : '<button class="btn ghost" id="again">Check again</button>'}<button class="btn" id="go">Continue</button></div></div></div>`);
  $('#go').onclick = () => route();
  if ($('#again')) $('#again').onclick = () => afterCashfree(orderId);
}
// Balance: pay all, or a part of at least ₹20,000 (or the whole balance if it is ₹20,000 or less)
function viewPayAmount(k, balance, onPay) {
  const min = Math.min(Number(S.app.minPart) || 20000, balance);
  document.body.dataset.view = 'parent';
  render(`<div class="wrap">${topBar('Pay fees', `${k.name} · ${campusShort(k.campus)}`)}<div class="body"><section class="card paybox">
    <div class="small muted">${esc(N('enrolFee'))} – balance</div><div class="amt">₹${balance.toLocaleString('en-IN')}</div>
    <div class="pick" style="grid-template-columns:1fr;text-align:left"><label><input type="radio" name="how" value="full" checked><b>Pay full ₹${balance.toLocaleString('en-IN')}</b></label>
    ${balance > min ? `<label><input type="radio" name="how" value="part"><b>Pay part</b><span>Minimum ₹${min.toLocaleString('en-IN')}</span></label>` : ''}</div>
    <div id="partBox" style="display:none;text-align:left"><label for="amt">Amount (₹)</label><input id="amt" inputmode="numeric" placeholder="${min}"></div>
    <div class="err" id="err"></div>
    <div class="navrow"><button class="btn ghost" id="back">Back</button><button class="btn grow" id="go">Pay now</button></div></section></div></div>`);
  bindOut();
  $$('input[name=how]').forEach((r) => (r.onchange = () => ($('#partBox').style.display = radio('how') === 'part' ? '' : 'none')));
  $('#back').onclick = () => viewParent();
  $('#go').onclick = () => busy($('#go'), async () => {
    const amt = radio('how') === 'part' ? Number(($('#amt').value || '').replace(/\D/g, '')) : balance;
    if (amt > balance) return ($('#err').textContent = `That is more than the balance of ₹${balance.toLocaleString('en-IN')}.`);
    if (amt < min) return ($('#err').textContent = `Minimum part payment is ₹${min.toLocaleString('en-IN')}, or pay the full balance.`);
    try { await onPay(amt); } catch (e) { $('#err').textContent = e.message || niceError(e); }
  });
}

// Passport-size copy of the child's photo (35 × 45 shape, centre crop) for the photo box on the printed form
async function passportThumb(file) {
  const bmp = await createImageBitmap(file);
  const W = 280, H = 360, r = W / H;
  let sw = bmp.width, sh = bmp.height, sx = 0, sy = 0;
  if (sw / sh > r) { sw = sh * r; sx = (bmp.width - sw) / 2; } else { sh = sw / r; sy = Math.max(0, (bmp.height - sh) * 0.3); }
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.drawImage(bmp, sx, sy, sw, sh, 0, 0, W, H);
  return c.toDataURL('image/jpeg', 0.82);
}
async function uploadDoc(k, d, file) {
  const { blob, mime } = await prepareFile(file, !!d.photo);
  const data = await readAsBase64(blob);
  const out = await callScript({ action: 'upload', studentId: k.id, docKey: d.k, mime, data });
  const meta = { fileId: out.fileId, url: out.url, size: blob.size, type: mime === 'application/pdf' ? 'PDF' : 'Photo', at: new Date().toISOString() };
  const ch = { [`application.docs.${d.k}`]: meta, appUpdated: serverTimestamp() };
  if (d.photo && /^image\//.test(file.type)) { try { ch['application.photoThumb'] = await passportThumb(file); } catch (e) { /* the box stays empty */ } }
  await updateDoc(doc(db, 'students', k.id), ch);
  return meta;
}

// ---------- the application form (6 short steps) ----------
async function viewApplication(k) {
  const a = k.application || {};
  let fam = {};
  try { const f = await getDoc(doc(db, 'families', k.familyId || S.profile.familyId)); if (f.exists()) fam = f.data(); } catch (e) { /* prefill is optional */ }
  let sibs = [];
  try { sibs = (await getDocs(query(collection(db, 'students'), where('familyId', '==', k.familyId || S.profile.familyId)))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.id !== k.id); } catch (e) { /* optional */ }
  // Family details already given for a brother or sister are carried over, so they are not typed again
  const from = !k.application && sibs.find((x) => x.application && (x.application.father || x.application.address));
  if (from) { const b = from.application; FAMILY_KEYS.forEach((f) => { if (b[f] !== undefined && a[f] === undefined) a[f] = b[f]; }); }
  const sibText = k.siblingInSchool || sibs.map((x) => `${x.name} (${x.grade})`).join(', ');
  const docs = { ...(a.docs || {}) };
  const rel = fam.relation || '';
  const fa = a.father || (rel === 'Father' ? { name: fam.parentName, mobile: fam.parentMobile } : rel === 'Mother' ? { mobile: fam.phone2 } : {});
  const mo = a.mother || (rel === 'Mother' ? { name: fam.parentName, mobile: fam.parentMobile } : rel === 'Father' ? { mobile: fam.phone2 } : {});
  const opt2 = (t) => `<span class="muted" style="font-weight:400">${t}</span>`;
  const sec = (n, t) => `<h2><span class="n">${n}</span>${t}</h2>`;
  const R = '<b class="rq">*</b>';
  const parent = (w, o) => { const W = w === 'father' ? 'Father' : 'Mother'; return `<div class="kid"><div class="row"><b class="kidh grow">${W}</b><label class="chk small" style="margin:0"><input type="checkbox" id="${w}_na" ${o.na ? 'checked' : ''}> Not applicable</label></div>
    <div class="grid2" id="${w}_box">${fld(`${w}_name`, `${W}'s full name ${R}`, o.name, 'data-req')}${fld(`${w}_mob`, `Mobile ${R}`, o.mobile, 'type="tel" inputmode="numeric" maxlength="14" data-req')}
    ${fld(`${w}_qual`, `Education ${R}`, o.qualification, 'placeholder="e.g. B.Com" data-req')}${fld(`${w}_occ`, `Occupation ${R}`, o.occupation, 'placeholder="e.g. Business, Homemaker" data-req')}
    ${sel(`${w}_inc`, `Monthly income ${R}`, INCOME, o.income, 'data-req')}${fld(`${w}_off`, `Workplace ${opt2('(optional)')}`, o.office, 'placeholder="Company and area"')}</div></div>`; };
  const prevOn = a.prevAttending || (a.prevSchool || k.currentSchool ? 'Yes' : '');
  const onlyCh = a.onlyChild || (sibText ? 'No' : '');
  const g0 = a.gender || k.gender;
  const carried = from ? `<div class="carried">✓ Filled in from <b>${esc(from.name)}</b>'s application. Check it, and change only what is different.</div>` : '';
  const healthOn = a.healthIssue || ((a.disability && a.disability !== 'None') || (a.illness && a.illness !== 'None') ? 'Yes' : '');
  const camp0 = a.campus || k.campus || 'SMART', grade0 = a.grade || k.grade;
  const docRow = (d) => `<div class="doc" data-d="${d.k}"><div class="grow"><b>${esc(d.l)}</b>${d.req ? ' <span class="req">Required</span>' : ''}${d.n ? `<div class="small muted">${esc(d.n)}</div>` : ''}<div class="dstat small"></div></div>
    <label class="btn small ghost up">Upload<input type="file" accept="image/jpeg,image/png,application/pdf${d.photo ? '' : ''}" hidden></label></div>`;
  document.body.dataset.view = 'parent';
  render(`<div class="wrap mid">${topBar('Application form', `${k.name} · 2027–28`)}
  <div class="wiz"><div class="in"><div class="wbar">${APP_STEPS.map((_, i) => `<i data-i="${i}"></i>`).join('')}</div><div class="who"><span>Applying for</span> <b id="whoN">${esc(a.childName || k.name)}</b> · <b id="whoG">${esc(grade0 || '')}</b> · <b id="whoC">${esc(campusShort(camp0))}</b></div><div class="wlab" id="wlab"></div></div></div>
  <div class="body app">
  <section class="card step" data-s="0">${sec(1, 'Applying to')}
    <div class="pick" data-reqr="a_camp" data-name="campus">${['SMART', 'STAR'].map((c) => `<label><input type="radio" name="a_camp" value="${c}" ${c === camp0 ? 'checked' : ''}><b>${c === 'STAR' ? 'Star Campus' : 'Smart Campus'}</b><span>${c === 'STAR' ? 'Villivakkam · ' + classRange('STAR') : 'Madhavaram · ' + classRange('SMART')}</span></label>`).join('')}</div>
    <div><label for="a_grade">Class applying for (2027–28) ${R}</label><select id="a_grade" data-req></select></div>
    ${fld('c_name', `Child's full name as in Aadhaar ${R}`, a.childName || k.name, 'data-req')}
    ${fld('c_dob', `Date of birth ${R}`, a.dob || k.dob || '', 'type="date" data-req')}
    <div id="agechk" class="small" style="margin:-4px 0 8px"></div>
    <label>Boy or girl ${R}</label><div data-reqr="c_gender" data-name="boy or girl">${seg('c_gender', ['Boy', 'Girl'], g0 === 'Male' ? 'Boy' : g0 === 'Female' ? 'Girl' : g0)}</div>
    <p class="small muted" style="margin:14px 0 0">${R} = must be filled in</p>
  </section>
  <section class="card step" data-s="1">${sec(2, 'About the child')}
    <div class="grid2 keep">${sel('c_rel', `Religion ${R}`, RELIGIONS, a.religion, 'data-req')}${sel('c_mt', `Mother tongue ${R}`, TONGUES, a.motherTongue, 'data-req')}</div>
    <div class="grid2 keep">${sel('c_comm', `Community ${R}`, COMMUNITIES, a.community, 'data-req')}${fld('c_caste', `Caste ${opt2('(optional)')}`, a.caste)}</div>
    <label>Nationality ${R}</label><div data-reqr="c_natT" data-name="nationality">${seg('c_natT', ['Indian', 'Foreign national'], a.foreign ? 'Foreign national' : 'Indian')}</div>
    <div id="indBox">${fld('c_state', `State ${R}`, a.state || 'Tamil Nadu', 'data-req')}</div>
    <div id="fxBox" class="kid" style="display:none">
      <div class="grid2 keep">${fld('c_country', `Country of citizenship ${R}`, a.foreign ? a.nationality : '', 'data-req')}${fld('c_pp', `Child's passport number ${R}`, a.passportNo, 'autocomplete="off" data-req')}</div>
      <div class="grid2 keep">${sel('c_visa', `Visa / OCI ${R}`, ['OCI card', 'Student visa', 'Dependent visa (parent working in India)', 'Other visa'], a.visaType, 'data-req')}${fld('c_ppx', `Passport valid till ${opt2('(optional)')}`, a.passportExpiry, 'type="date"')}</div>
      <div class="small muted" style="margin-top:8px">Aadhaar is not needed. In the documents step, please upload the passport, visa or OCI card, and a parent's passport.</div>
    </div>
    <div class="grid2 keep">${sel('c_blood', `Blood group ${R}`, BLOOD, a.blood, 'data-req')}<div></div></div>
    <div id="aadAll"><div id="aadBox">${fld('c_aad', `Child's Aadhaar number (12 digits) ${R}`, fmtAadhaar(a.aadhaar), 'inputmode="numeric" maxlength="14" placeholder="1234 5678 9012" autocomplete="off" data-req')}</div>
    <label class="chk small" style="margin-top:8px"><input type="checkbox" id="c_noaad" ${a.noAadhaar ? 'checked' : ''}> The child does not have an Aadhaar card yet</label>
    <div id="noAadBox" class="kid" style="display:none"><div class="small">That's fine – admission is not refused for this. Please apply for the child's Aadhaar (any Aadhaar centre or post office). In the documents step you <b>must</b> upload the <b>birth certificate</b> and the <b>father's or mother's Aadhaar card</b>. You can add the child's Aadhaar number here later, when it comes.</div>
    ${fld('c_eid', `Aadhaar enrolment ID ${opt2('(if you have already applied – the number on the enrolment slip)')}`, a.aadhaarEid, 'inputmode="numeric" placeholder="e.g. 1234/12345/12345"')}
    <div id="aadLater" style="display:none">${fld('c_aad2', "Child's Aadhaar number, when it comes (12 digits)", '', 'inputmode="numeric" maxlength="14" placeholder="1234 5678 9012" autocomplete="off"')}
    <button class="btn small" id="saveAad" style="margin-top:8px">Save Aadhaar details</button><div class="small" id="aadMsg"></div></div></div></div>
    ${fld('c_emis', `EMIS number ${opt2('(if the child studied in Tamil Nadu)')}`, a.emis)}
    ${fld('c_pen', `PEN – Permanent Education Number ${opt2('(11 digits – from the previous school\'s TC or report card, if the child has one)')}`, a.pen, 'inputmode="numeric" maxlength="11" placeholder="11-digit PEN" autocomplete="off"')}
  </section>
  <section class="card step" data-s="2">${sec(3, 'Parents')}
    ${carried || '<p class="small muted" style="margin:0 0 4px">We have filled in what you gave us in the enquiry. Please check and complete. If a parent is not part of the child\'s life, tick "Not applicable".</p>'}
    ${parent('father', fa)}${parent('mother', mo)}
  </section>
  <section class="card step" data-s="3">${sec(4, 'Home')}${carried}
    <label for="h_addr">Residential address ${R}</label><textarea id="h_addr" rows="3" placeholder="Door no., street, area, city, PIN code" data-req>${esc(a.address || fam.address || '')}</textarea>
    ${fld('h_mail', `Email ${opt2('(optional)')}`, a.email || fam.email, 'type="email"')}
    <label>The child lives with ${R}</label><div data-reqr="h_live" data-name="the child lives with">${seg('h_live', ['Both parents', 'Mother', 'Father', 'Guardian'], a.livesWith)}</div>
    <h2 style="margin-top:22px"><span class="n">5</span>Previous school</h2>
    <label style="margin-top:0">Is the child going to a school or play school now? ${R}</label><div data-reqr="p_on" data-name="going to school now">${seg('p_on', ['Yes', 'No'], prevOn)}</div>
    <div id="prevBox" class="kid" style="display:none">
      ${fld('p_name', `School name ${R}`, a.prevSchool || k.currentSchool, 'data-req')}
      <label>Board ${R}</label><div data-reqr="p_board" data-name="board">${seg('p_board', ['CBSE', 'State Board', 'Matric', 'ICSE', 'Other'], a.prevBoard)}</div>
      <div class="grid2 keep">${sel('p_cls', `Class now ${R}`, GRADES, a.prevClass, 'data-req')}${fld('p_left', `Leaving date ${opt2('(if known)')}`, a.prevLeft, 'type="date"')}</div>
    </div>
  </section>
  <section class="card step" data-s="4">${sec(6, 'Languages')}
    <div class="grid2 keep">${sel('a_l2', `Second language ${R}`, LANGS, a.lang2, 'data-req')}${sel('a_l3', `Third language ${opt2('(Grade 6+)')}`, LANGS, a.lang3)}</div>
    <h2 style="margin-top:22px"><span class="n">7</span>Family and health</h2>
    <label style="margin-top:0">Is this your only child? ${R}</label><div data-reqr="a_only" data-name="only child">${seg('a_only', ['Yes', 'No'], onlyCh)}</div>
    <div id="sibWrap" style="display:none">${fld('a_sib', `Brothers / sisters: name, class, school ${R}`, a.siblings || sibText, 'data-req')}</div>
    <label>Any disability, illness or allergy we should know about? ${R}</label>${seg('a_health', ['No', 'Yes'], healthOn || 'No')}
    <div id="healthBox" class="kid" style="display:none">${fld('a_dis', 'Disability or special need', a.disability !== 'None' ? a.disability : '')}${fld('a_ill', 'Illness, allergy or medicine', a.illness !== 'None' ? a.illness : '')}</div>
    <label for="a_reason">Why did you choose our school? ${opt2('(optional)')}</label><textarea id="a_reason" rows="2">${esc(a.reason || '')}</textarea>
  </section>
  <section class="card step" data-s="5">${sec(8, 'Documents')}
    ${uploadOn() ? `<div class="note" style="margin:0 0 12px"><b>Tip:</b> tap Upload, then <b>Take photo</b>. Keep the document flat in daylight with all four corners showing. JPG, PNG or PDF, up to 5 MB.</div>
    <label class="btn block gold multi">Upload several documents at once<input type="file" id="many" accept="image/jpeg,image/png,application/pdf" multiple></label>
    <div id="batch"></div>
    <p class="small muted" style="text-align:center;margin:12px 0">or one by one:</p>
    <div class="doclist">${DOC_LIST.map(docRow).join('')}</div>`
    : `<p class="muted" style="margin:0 0 10px">Online upload opens soon. For now, please bring the originals with one photocopy each when you come for the Parents Meeting:</p><ul class="docs dots">${DOC_LIST.filter((d) => !d.fx).map((d) => `<li><b>${esc(d.l)}</b>${d.n ? `<span>${esc(d.n)}</span>` : ''}</li>`).join('')}</ul><p class="small">Foreign nationals: the passport, visa or OCI card, FRRO registration and a parent's passport instead of Aadhaar.</p>`}
  </section>
  <section class="card step" data-s="5">${sec(9, 'Check and submit')}
    <div id="summary"></div>
    <h3 class="h3">What happens next</h3>
    <ol class="tl small-tl">
      <li class="now"><b>Check, submit and pay ₹500</b><span>${payOn(radio('a_camp') || camp0) ? (cfOn() ? 'Online on the next screen – UPI, card or net banking.' : 'Online by UPI, on the next screen.') : 'At the campus office.'} That day is Day 0.</span></li>
      <li><b>${esc(N('slot'))}</b><span>Choose a date and time in the app straight away. Bring the original documents on that day.</span></li>
      <li><b>${esc(N('assessment'))} and ${esc(N('parentsMeeting'))}</b><span>Then ${esc(N('offered'))}, balance fees and ${esc(N('confirmed'))}.</span></li>
    </ol>
    <div class="note"><b>Please bring</b> the originals of the documents you uploaded, with one photocopy each, when you come for the ${esc(N('parentsMeeting'))}.</div>
    <label class="decl"><input id="decl" type="checkbox" ${a.declared ? 'checked' : ''}><span>I declare that the information given is true, and I agree to the school's <a href="terms.html" target="_blank" rel="noopener">Terms &amp; Conditions</a>.</span></label>
  </section>
  <div class="err" id="err"></div>
  <div class="navrow"><button class="btn ghost" id="prev">Back</button><button class="btn grow" id="next">Next</button></div>
  <button class="linkbtn" id="later">Save and close – finish later</button>
  </div></div>`);
  bindOut();
  const v = (id) => ($('#' + id)?.value || '').trim();
  const show = (el, on) => el && (el.style.display = on ? '' : 'none');
  const fillGrades = () => { const c = radio('a_camp') || 'SMART', cur = $('#a_grade').value || grade0; $('#a_grade').innerHTML = `<option value="">Select</option>${gradeOpts(c, cur)}`; };
  ['father', 'mother'].forEach((w) => $(`#${w}_na`).addEventListener('change', () => togg()));
  $('#c_noaad').addEventListener('change', () => togg());
  const togg = () => { const fx = radio('c_natT') === 'Foreign national'; show($('#fxBox'), fx); show($('#indBox'), !fx); show($('#aadAll'), !fx);
    $$('.doc[data-d]').forEach((row) => { const d = DOC_LIST.find((x) => x.k === row.dataset.d); show(row, fx ? !d.ind : !d.fx); });
    show($('#aadBox'), !$('#c_noaad').checked); show($('#noAadBox'), $('#c_noaad').checked); show($('#father_box'), !$('#father_na').checked); show($('#mother_box'), !$('#mother_na').checked); show($('#prevBox'), radio('p_on') === 'Yes'); show($('#sibWrap'), radio('a_only') === 'No'); show($('#healthBox'), radio('a_health') === 'Yes'); };
  $$('input[type=radio]').forEach((r) => r.addEventListener('change', togg)); togg();
  $$('input[name=a_camp]').forEach((r) => r.addEventListener('change', fillGrades)); fillGrades();
  const who = () => { $('#whoN').textContent = v('c_name') || k.name; $('#whoG').textContent = v('a_grade') || '–'; $('#whoC').textContent = campusShort(radio('a_camp') || camp0); };
  ['c_name', 'a_grade'].forEach((id) => $('#' + id).addEventListener('input', who)); $('#a_grade').addEventListener('change', who);
  $$('input[name=a_camp]').forEach((r) => r.addEventListener('change', who)); who();
  $$('input[name=a_camp]').forEach((r) => r.addEventListener('change', () => setTimeout(() => typeof ageNote === 'function' && ageNote(), 50)));
  let ageTick = !!(a.ageDeclared && a.ageDeclared.grade === grade0);
  const ageNote = () => { const nm = v('c_name') || k.name, gr = v('a_grade'), r = ageCheck(v('c_dob'), gr, k.ageOk), el = $('#agechk'); if (!el) return;
    const cp = radio('a_camp') || camp0, far = r && !r.ok && r.fits && !gradesFor(cp).includes(r.fits);
    el.innerHTML = !r ? '' : ageLine(r, nm, gr) + (far ? ` ${esc(r.fits)} is at Smart Campus, Madhavaram – you can choose Smart Campus above.` : '') + (r.warn ? `<label class="chk" style="margin-top:8px;align-items:flex-start;color:#18203A"><input type="checkbox" id="agedecl" ${ageTick ? 'checked' : ''}> <span>${esc(AGE_DECL(nm, gr))}</span></label>` : r.ok || r.fits ? '' : '');
    const bad = r && !r.ok && !r.fits; el.style.color = bad ? '#B3261E' : r && r.warn ? '#8A5300' : r ? '#0B7A1F' : ''; el.className = 'small' + (r && r.warn ? ' note adv' : bad ? ' note agebad' : r ? ' note agegood' : '');
    if ($('#agedecl')) $('#agedecl').onchange = (e) => { ageTick = e.target.checked; }; };
  ['c_dob', 'a_grade', 'c_name'].forEach((id) => { $('#' + id).addEventListener('change', ageNote); $('#' + id).addEventListener('input', ageNote); }); ageNote();
  const kb = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const drawDoc = (key) => { const row = $(`.doc[data-d="${key}"]`); if (!row) return; const m = docs[key];
    row.classList.toggle('done', !!m);
    row.querySelector('.dstat').innerHTML = m ? `<span class="ok">✓ Uploaded</span> · ${esc(m.type || '')} ${m.size ? '· ' + kb(m.size) : ''}${m.fileId ? ` · <button type="button" class="linkbtn" data-dview="${esc(k.id)}|${esc(key)}">View</button>${!k.appSubmitted || k.appUnlocked ? ` · <button type="button" class="linkbtn" data-drm="${esc(key)}" style="color:#B3261E">Remove</button>` : ''}` : ''}` : '';
    const rb = row.querySelector('[data-drm]'); if (rb) rb.onclick = async () => {
      if (!(await askConfirm(`Remove the uploaded file for “${DOC_LIST.find((x) => x.k === key).l}”? You can upload the right one after this.`))) return;
      rb.disabled = true; rb.textContent = 'Removing…';
      try { await callAppr({ action: 'docremove', studentId: k.id, docKey: key }); await updateDoc(doc(db, 'students', k.id), { [`application.docs.${key}`]: deleteField(), appUpdated: serverTimestamp() }); delete docs[key]; drawDoc(key); toast('Removed.'); }
      catch (e) { toast(niceError(e)); drawDoc(key); }
    };
    row.querySelector('.up').firstChild.textContent = m ? 'Change' : 'Upload'; };
  DOC_LIST.forEach((d) => drawDoc(d.k));
  $$('.doc input[type=file]').forEach((inp) => inp.addEventListener('change', async () => {
    const row = inp.closest('.doc'), d = DOC_LIST.find((x) => x.k === row.dataset.d), f = inp.files[0]; inp.value = '';
    if (!f) return;
    const st = row.querySelector('.dstat'), lab = row.querySelector('.up');
    lab.classList.add('busy'); st.innerHTML = '<span class="muted">Uploading… please keep this page open</span>';
    try { docs[d.k] = await uploadDoc(k, d, f); drawDoc(d.k); toast('Uploaded.'); }
    catch (e) { drawDoc(d.k); st.innerHTML = `<span class="err">${esc(e.message || niceError(e))}</span>`; }
    finally { lab.classList.remove('busy'); }
  }));
  // Several files at once: the parent says which document each one is, then uploads them together
  if ($('#many')) $('#many').addEventListener('change', () => {
    const files = [...$('#many').files].slice(0, 12); $('#many').value = '';
    if (!files.length) return;
    const open = DOC_LIST.filter((d) => !docs[d.k]).map((d) => d.k);
    $('#batch').innerHTML = `<div class="kid"><b class="kidh">Which document is each file?</b>${files.map((f, i) => `<div class="bitem" data-i="${i}">
      ${/^image\//.test(f.type) ? `<img src="${URL.createObjectURL(f)}" alt="">` : '<span class="pdf">PDF</span>'}
      <div class="grow"><select>${DOC_LIST.map((d) => `<option value="${d.k}" ${d.k === open[i] ? 'selected' : ''}>${esc(d.l)}</option>`).join('')}</select><div class="bst small"></div></div></div>`).join('')}
      <button class="btn block" id="upall" style="margin-top:10px">Upload all ${files.length}</button></div>`;
    $('#upall').onclick = () => busy($('#upall'), async () => {
      let ok = 0;
      for (const row of $$('.bitem')) {
        const f = files[+row.dataset.i], d = DOC_LIST.find((x) => x.k === row.querySelector('select').value), st = row.querySelector('.bst');
        st.innerHTML = '<span class="muted">Uploading…</span>';
        try { docs[d.k] = await uploadDoc(k, d, f); drawDoc(d.k); st.innerHTML = '<span class="ok">✓ Uploaded</span>'; ok++; }
        catch (e) { st.innerHTML = `<span class="err">${esc(e.message || niceError(e))}</span>`; }
      }
      toast(`${ok} of ${files.length} uploaded.`);
      if (ok === files.length) setTimeout(() => ($('#batch').innerHTML = ''), 1500);
    });
  });
  const collect = () => {
    const prev = radio('p_on') === 'Yes', health = radio('a_health') === 'Yes', g = radio('c_gender');
    return {
      campus: radio('a_camp'), grade: v('a_grade'), ageDeclared: (() => { const r = ageCheck(v('c_dob'), v('a_grade'), k.ageOk); return r && r.warn && ageTick ? { grade: v('a_grade'), age: (r.ymd || ymTxt(r.age)), at: new Date().toISOString() } : null; })(),
      childName: v('c_name').toUpperCase(), dob: v('c_dob'), gender: g === 'Boy' ? 'Male' : g === 'Girl' ? 'Female' : g, foreign: radio('c_natT') === 'Foreign national', nationality: radio('c_natT') === 'Foreign national' ? v('c_country') : 'Indian', state: radio('c_natT') === 'Foreign national' ? '' : v('c_state'), passportNo: radio('c_natT') === 'Foreign national' ? v('c_pp').toUpperCase() : '', visaType: radio('c_natT') === 'Foreign national' ? v('c_visa') : '', passportExpiry: radio('c_natT') === 'Foreign national' ? v('c_ppx') : '', religion: v('c_rel'), community: v('c_comm'), caste: v('c_caste'), motherTongue: v('c_mt'), blood: v('c_blood'), noAadhaar: $('#c_noaad').checked, aadhaar: $('#c_noaad').checked || radio('c_natT') === 'Foreign national' ? '' : v('c_aad').replace(/\D/g, ''), aadhaar4: $('#c_noaad').checked ? '' : v('c_aad').replace(/\D/g, '').slice(-4), aadhaarEid: $('#c_noaad').checked ? v('c_eid') : '', emis: v('c_emis'), pen: v('c_pen').replace(/\D/g, ''),
      father: { na: $('#father_na').checked, name: v('father_name').toUpperCase(), mobile: mobile10(v('father_mob')), qualification: v('father_qual'), occupation: v('father_occ'), income: v('father_inc'), office: v('father_off') },
      mother: { na: $('#mother_na').checked, name: v('mother_name').toUpperCase(), mobile: mobile10(v('mother_mob')), qualification: v('mother_qual'), occupation: v('mother_occ'), income: v('mother_inc'), office: v('mother_off') },
      address: v('h_addr'), email: v('h_mail'), livesWith: radio('h_live'),
      prevAttending: radio('p_on'), prevSchool: prev ? v('p_name') : '', prevBoard: prev ? radio('p_board') : '', prevClass: prev ? v('p_cls') : '', prevLeft: prev ? v('p_left') : '',
      reason: v('a_reason'), lang2: v('a_l2'), lang3: v('a_l3'), onlyChild: radio('a_only'), siblings: radio('a_only') === 'No' ? v('a_sib') : '',
      healthIssue: radio('a_health'), disability: health ? v('a_dis') || 'None' : 'None', illness: health ? v('a_ill') || 'None' : 'None', declared: $('#decl').checked
    };
  };
  // Required fields: every visible field marked data-req (or radio group marked data-reqr) in that step must be filled
  const missing = (i, app, mark = false) => {
    const need = [], step = $(`.step[data-s="${i}"]`);
    const visible = (el) => { for (let e = el; e && e !== step; e = e.parentElement) if (e.style.display === 'none') return false; return true; };
    const nameOf = (el) => ((step.querySelector(`label[for="${el.id}"]`) || {}).textContent || el.id).replace('*', '').trim();
    const bad = (el, txt) => { need.push(txt); if (mark) el.classList.add('miss'); };
    step.querySelectorAll('.miss').forEach((el) => el.classList.remove('miss'));
    step.querySelectorAll('[data-req]').forEach((el) => { if (visible(el) && !String(el.value || '').trim()) bad(el, nameOf(el)); });
    step.querySelectorAll('[data-reqr]').forEach((el) => { if (visible(el) && !radio(el.dataset.reqr)) bad(el, el.dataset.name); });
    if (i === 0 && app.dob && app.grade) { const r = ageCheck(app.dob, app.grade, k.ageOk); if (r && r.warn && !ageTick) bad($('#c_dob'), 'the undertaking for the child\'s age (please read it and tick the box below the date of birth)'); if (r && !r.ok) bad($('#c_dob'), `the right class for the child's age (${(r.ymd || ymTxt(r.age))} on ${niceDay(r.cutoff)} – ${app.grade} needs at least ${ymTxt(r.low)}${r.fits ? '; ' + r.fits + ' fits' : ''})`); }
    if ($('#c_pen') && $('#c_pen').closest('.step') === step && app.pen && app.pen.length !== 11) bad($('#c_pen'), 'a correct 11-digit PEN (or leave it empty)');
    if (i === 1 && !app.foreign && !app.noAadhaar && app.aadhaar && !aadhaarOk(app.aadhaar)) bad($('#c_aad'), 'a correct 12-digit Aadhaar number (please check it again)');
    if (i === 1 && app.noAadhaar && app.aadhaarEid && ![14, 28].includes(app.aadhaarEid.replace(/\D/g, '').length)) bad($('#c_eid'), 'the enrolment ID as on the slip (14 digits, or 28 with the date and time)');
    if (i === 2) {
      if (app.father.na && app.mother.na) need.push("at least one parent's details");
      ['father', 'mother'].forEach((w) => { const raw = v(`${w}_mob`); if (!app[w].na && raw && raw.replace(/\D/g, '').length < 10) bad($(`#${w}_mob`), `${w === 'father' ? "father's" : "mother's"} mobile (10 digits)`); });
    }
    if (i === 3 && app.address && app.address.length < 15) bad($('#h_addr'), 'full residential address with PIN code');
    if (i === 5 && uploadOn()) {
      DOC_LIST.filter((d) => d.req && !docs[d.k] && (app.foreign ? !d.ind : !d.fx) && !(d.k === 'aadhaar' && app.noAadhaar)).forEach((d) => need.push(d.l));
      if (!app.foreign && !docs.fatherAadhaar && !docs.motherAadhaar) need.push("father's or mother's Aadhaar card");
    }
    return need;
  };
  // write the form fields without touching the uploaded documents (they are saved separately)
  const write = (app, submit, moveOn) => {
    const ch = { appUpdated: serverTimestamp() };
    if (moveOn) ch.status = 'Application submitted'; // fee already paid at the office (₹300 paper form): go straight to the Interaction Slot
    Object.entries(app).forEach(([key, val]) => (ch[`application.${key}`] = val));
    if (submit) { ch.appSubmitted = true; ch.appSubmittedAt = serverTimestamp(); if (k.appUnlocked) ch.appUnlocked = false; }
    return updateDoc(doc(db, 'students', k.id), ch);
  };
  const summary = () => {
    const app = collect(), up = DOC_LIST.filter((d) => docs[d.k]).length;
    $('#summary').innerHTML = `<div class="sum"><div><span>Child</span><b>${esc(app.childName)}</b></div><div><span>Campus</span><b>${esc(campusShort(app.campus))}</b></div><div><span>Class</span><b>${esc(app.grade)}</b></div><div><span>Date of birth</span><b>${esc(fmtDob(app.dob))}</b></div><div><span>Parent</span><b>${esc(app.father.name || app.mother.name)}</b></div>${uploadOn() ? `<div><span>Documents</span><b>${up} uploaded</b></div>` : ''}</div>`;
  };
  // Saves automatically a moment after every change, so nothing is lost if they stop half-way
  let timer = 0;
  const mark = (t) => { const el = $('#saved'); if (el) el.textContent = t; };
  const autosave = () => { if (k.appSubmitted && !k.appUnlocked) return; clearTimeout(timer); mark(' · Saving…'); timer = setTimeout(() => write(collect(), false).then(() => mark(' · Saved ✓')).catch(() => mark(' · Not saved – check internet')), 1200); };
  $('.body.app').addEventListener('input', (e) => { if (e.target.type !== 'file') autosave(); });
  $('.body.app').addEventListener('change', (e) => { if (e.target.type !== 'file' && e.target.id !== 'decl') autosave(); });
  let step = 0;
  const go = (i) => {
    step = i; $('#err').textContent = '';
    $$('.step').forEach((el) => show(el, +el.dataset.s === i));
    $$('.wbar i').forEach((el) => el.classList.toggle('on', +el.dataset.i <= i));
    $('#wlab').innerHTML = `Step ${i + 1} of ${APP_STEPS.length} · <b>${APP_STEPS[i]}</b><span id="saved"></span>`;
    $('#next').textContent = i === APP_STEPS.length - 1 ? 'Check my application' : 'Next';
    if (i === APP_STEPS.length - 1) summary();
    window.scrollTo(0, 0);
  };
  $('#prev').onclick = () => (step ? go(step - 1) : viewAppIntro(k));
  $('#next').onclick = () => busy($('#next'), async () => {
    const app = collect(), need = missing(step, app, true);
    if (need.length) { const f = $('.step .miss'); if (f) f.scrollIntoView({ block: 'center' }); return ($('#err').textContent = 'Please fill in: ' + need.join(', ') + '.'); }
    try {
      if (step < APP_STEPS.length - 1) { clearTimeout(timer); write(app, false).then(() => mark(' · Saved ✓')).catch(() => {}); return go(step + 1); }
      for (let i = 0; i < APP_STEPS.length - 1; i++) { const n = missing(i, app); if (n.length) { go(i); missing(i, app, true); return ($('#err').textContent = 'Please fill in: ' + n.join(', ') + '.'); } }
      if (!app.declared) return ($('#err').textContent = 'Please tick the declaration to submit.');
      clearTimeout(timer);
      await write(app, false);
      return viewAppPreview({ ...k, application: { ...(k.application || {}), ...app, docs } }, app, { onSubmit: async () => {
        if (payOn(app.campus) && !k.appFee && !k.application?.payment) return viewAppPay(k, app);
        try { await write(app, true, (k.status || 'Enquiry') === 'Enquiry' && !!k.appFee); }
        catch (e) { if (!/permission|insufficient/i.test(String(e?.code || e))) throw e; await write(app, true); }
        toast('Application submitted. Thank you!'); S.justSubmitted = k.id; viewParent();
      } });
    } catch (e) { $('#err').textContent = niceError(e); }
  });
  $('#later').onclick = async () => { clearTimeout(timer); try { await write(collect(), false); toast('Saved. You can finish it any time.'); viewParent(); } catch (e) { $('#err').textContent = niceError(e); } };
  // After submitting, the form is locked. The office can unlock it ("Let parent edit") if something must be corrected.
  if (k.appSubmitted && !k.appUnlocked) {
    $$('.body.app input, .body.app select, .body.app textarea').forEach((el) => { if (!(el.type === 'file' && k.reuploadNote)) el.disabled = true; });
    $$('.body.app .up, .body.app .multi').forEach((el) => { if (!k.reuploadNote) el.style.display = 'none'; });
    $('.body.app').insertAdjacentHTML('afterbegin', `<div class="carried" style="margin-bottom:10px">🔒 <b>Submitted${k.appSubmittedAt ? ' on ' + esc(fmtDate(k.appSubmittedAt)) : ''}.</b> The form is locked. To correct anything, please contact the school office.${k.reuploadNote ? ' You can upload the document the office asked for in the last step.' : ''}</div>`);
    clearTimeout(timer);
    $('#later').style.display = 'none';
    // Child had no Aadhaar when applying: the parent can add the enrolment ID or the Aadhaar number later
    if (a.noAadhaar) {
      ['c_eid', 'c_aad2'].forEach((id) => ($('#' + id).disabled = false));
      $('#aadLater').style.display = '';
      $('#saveAad').onclick = () => busy($('#saveAad'), async () => {
        const n = $('#c_aad2').value.replace(/\D/g, ''), eid = $('#c_eid').value.trim();
        if (n && !aadhaarOk(n)) return ($('#aadMsg').innerHTML = '<span class="err">Please check the Aadhaar number – it is not correct.</span>');
        if (!n && eid && ![14, 28].includes(eid.replace(/\D/g, '').length)) return ($('#aadMsg').innerHTML = '<span class="err">Please type the enrolment ID as on the slip.</span>');
        const ch = n ? { 'application.aadhaar': n, 'application.aadhaar4': n.slice(8), 'application.noAadhaar': false, 'application.aadhaarEid': eid } : { 'application.aadhaarEid': eid };
        try { await updateDoc(doc(db, 'students', k.id), { ...ch, appUpdated: serverTimestamp() }); toast('Saved. Thank you.'); viewParent(); } catch (e) { $('#aadMsg').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; }
      });
    }
    $('#next').onclick = () => (step < APP_STEPS.length - 1 ? go(step + 1) : viewParent());
    const relabel = () => ($('#next').textContent = step < APP_STEPS.length - 1 ? 'Next' : 'Close');
    $('#next').addEventListener('click', relabel); $('#prev').addEventListener('click', relabel);
  }
  go(0);
  if (k.appSubmitted && !k.appUnlocked) $('#next').textContent = 'Next';
}

// =====================================================================
// Admission process 2027–28 (in this order):
// 1 Application (form + documents + ₹500) → 2 Reservation Period (₹10,000 Advance Enrolment Fee, 5 working days)
// → 3 Interaction Slot (straight after the ₹500) → 4 Documents verified (originals, on the interaction day) → 5 Student Interaction → 6 Parents Meeting
// → 7 Admission Offered (+ admission number) → 8 Balance fees → 9 Enrolment Confirmed
// =====================================================================
const FEE = {
  app: 500, enrol: 25000, advance: 10000, concession: 5000,
  waiverSmartTill: '2027-01-31',                                       // Smart: Enrolment Fee ₹0 if ₹500 paid by this date
  concessionFrom: { SMART: '2027-02-01', STAR: '2000-01-01' }, concessionTill: '2027-02-28',
  tenDaysTill: '2027-02-05'
};
const isoDay = (d) => { const x = d?.toDate ? d.toDate() : new Date(d); return isNaN(x) ? '' : new Date(x.getTime() + 330 * 60000).toISOString().slice(0, 10); };
// Day 0 = day the ₹500 is paid; then 5 working days, Sundays not counted. Ends 11:59 pm.
function addWorkingDays(day0, n) {
  const d = new Date(day0 + 'T00:00:00Z');
  let left = n;
  while (left > 0) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() !== 0) left--; }
  return d.toISOString().slice(0, 10);
}
const niceDay = (iso) => dmy(iso);
// Management: extend one child's Reservation Period (e.g. when online payment was not available)
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-resx]'); if (!b) return;
  const v = ($('#resu') || {}).value || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return toast('Choose the last day first.');
  try { await updateDoc(doc(db, 'students', b.dataset.resx), { resUntil: v, history: arrayUnion(historyEntry(`Reservation Period extended till ${niceDay(v)}`)) }); toast('Extended till ' + niceDay(v) + '. The parent sees the new date.'); }
  catch (err) { toast(niceError(err)); }
});
// Management: age relaxation for one child and one class
document.addEventListener('click', async (e) => {
  const a = e.target.closest && e.target.closest('[data-ageok],[data-ageno]'); if (!a) return;
  try {
    if (a.dataset.ageok) {
      const note = (($('#agen') || {}).value || '').trim();
      if (!note) return toast('Please write the reason first.');
      await updateDoc(doc(db, 'students', a.dataset.ageok), { ageOk: { grade: a.dataset.g, by: S.profile.name || S.profile.mobile, at: new Date().toISOString(), note }, history: arrayUnion(historyEntry(`Age relaxation approved for ${a.dataset.g}: ${note}`)) });
      toast('Age relaxation saved. Print the undertaking letter for the parent to sign.');
      try { const d = await getDoc(doc(db, 'students', a.dataset.ageok)); if (d.exists() && $('#pane')) { await studentDetail({ id: d.id, ...d.data() }); const pb = document.querySelector(`[data-undert="${a.dataset.ageok}"]`); if (pb) { pb.scrollIntoView({ block: 'center' }); pb.click(); } } } catch (x) { /* page will show it next time */ }
    } else {
      await updateDoc(doc(db, 'students', a.dataset.ageno), { ageOk: deleteField(), history: arrayUnion(historyEntry('Age relaxation removed')) });
      toast('Relaxation removed.');
      try { const d = await getDoc(doc(db, 'students', a.dataset.ageno)); if (d.exists() && $('#pane')) await studentDetail({ id: d.id, ...d.data() }); } catch (x) { /* */ }
    }
  } catch (err) { toast(niceError(err)); }
});
// Tamil Nadu State Board ages (Class 1 at 5 years) – shown in Settings for checking only, never used by the app
// Tamil Nadu (latest RTE notice): completed 4 years by 31 July for LKG – Pre-KG 3, UKG 5, Class 1 6
const TN_AGE = (g) => { const i = GRADES.indexOf(g); return i < 0 ? null : 48 + (i - 1) * 12; };
// The signed undertaking letter is kept against the child (undertakings/{studentId}), so it can be shared at TC time or if any question comes up
async function undFileData(file) {
  if (file.type === 'application/pdf') { if (file.size > 700 * 1024) throw new Error('The PDF is too big (over 700 KB). Please take a clear photo of the signed letter instead.'); return { mime: 'application/pdf', data: await readAsBase64(file) }; }
  const bmp = await createImageBitmap(file), sc = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc); const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
  let q = 0.72, url = c.toDataURL('image/jpeg', q); while (url.length > 900000 && q > 0.35) { q -= 0.1; url = c.toDataURL('image/jpeg', q); }
  return { mime: 'image/jpeg', data: url.split(',')[1] };
}
document.addEventListener('change', async (e) => {
  const inp = e.target.closest && e.target.closest('[data-undup]'); if (!inp || !inp.files || !inp.files[0]) return;
  const sid = inp.dataset.undup, f = inp.files[0]; inp.value = '';
  try {
    toast('Saving the signed letter…');
    const { mime, data } = await undFileData(f), by = S.profile.name || S.profile.mobile, at = new Date().toISOString();
    await setDoc(doc(db, 'undertakings', sid), { studentId: sid, mime, data, name: f.name || '', by, at });
    const cur = (await getDoc(doc(db, 'students', sid))).data() || {};
    await updateDoc(doc(db, 'students', sid), { undertakingFile: { by, at, mime }, ...(cur.undertakingSigned ? {} : { undertakingSigned: { by, at } }), history: arrayUnion(historyEntry('Signed age undertaking letter attached to the record')) });
    toast('Signed letter saved with the child\'s record.');
    const d = await getDoc(doc(db, 'students', sid)); if (d.exists() && $('#pane')) await studentDetail({ id: d.id, ...d.data() });
  } catch (err) { toast(err.message && !err.code ? err.message : niceError(err)); }
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-undview]'); if (!b) return;
  try {
    const d = await getDoc(doc(db, 'undertakings', b.dataset.undview)); if (!d.exists()) return toast('The signed letter was not found.');
    const u = d.data(), src = `data:${u.mime};base64,${u.data}`, w = inAppWin(); if (!w) return;
    w.document.write(`<html><head><title>Signed undertaking letter</title><style>body{margin:0;background:#f3f4f8;font-family:Arial,sans-serif}img{display:block;max-width:100%;margin:0 auto;background:#fff}iframe{width:100%;height:92vh;border:0}.m{padding:8px 12px;font-size:12px;color:#555}</style></head><body><div class="m">Attached by ${esc(u.by || '')} on ${esc(fmtDate(u.at))}</div>${u.mime === 'application/pdf' ? `<iframe src="${src}"></iframe>` : `<img src="${src}" alt="Signed undertaking letter">`}</body></html>`);
    w.document.close();
  } catch (err) { toast(niceError(err)); }
});
// Printable undertaking letter for a child below the required age (signed by the parent on the Interaction Slot day)
document.addEventListener('change', async (e) => {
  const c = e.target.closest && e.target.closest('[data-undsig]'); if (!c) return;
  try { await updateDoc(doc(db, 'students', c.dataset.undsig), { undertakingSigned: c.checked ? { by: S.profile.name || S.profile.mobile, at: new Date().toISOString() } : null, history: arrayUnion(historyEntry(c.checked ? 'Signed age undertaking letter received' : 'Signed age undertaking letter un-ticked')) }); toast(c.checked ? 'Marked as received.' : 'Un-ticked.'); }
  catch (err) { c.checked = !c.checked; toast(niceError(err)); }
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-undert]'); if (!b) return;
  let st = null; try { const d = await getDoc(doc(db, 'students', b.dataset.undert)); st = d.exists() ? { id: d.id, ...d.data() } : null; } catch (err) { return toast(niceError(err)); }
  if (!st) return;
  const a = st.application || {}, gr = a.grade || st.grade, dob = st.dob || a.dob, r = ageCheck(dob, gr, st.ageOk); if (!r) return toast('Date of birth missing.');
  const c = (a.campus || st.campus) === 'STAR' ? 'STAR' : 'SMART', h = SCHOOL_HEAD[c] || SCHOOL_HEAD.SMART, par = (a.father || {}).name || (a.mother || {}).name || st.parentName || '';
  const w = inAppWin(); if (!w) return toast('Please allow pop-ups to print.');
  const kids = a.father || {}, mom = a.mother || {}, base = location.origin + location.pathname.replace(/[^/]*$/, '');
  const rel = kids.name ? 'Father' : mom.name ? 'Mother' : 'Parent / Guardian', mob = mobile10(kids.mobile || mom.mobile || st.parentMobile || '');
  const addr = String(a.address || '').trim(), cutTxt = niceDay(r.cutoff).replace(/^\w+, /, ''), today = niceDay(isoDay(new Date())).replace(/^\w+, /, '');
  const line = (t) => t ? esc(t) : '<span class="blank"></span>';
  w.document.write(`<html><head><title>Request letter – ${esc(st.name)}</title><style>
    @page{size:A4;margin:16mm 18mm}*{box-sizing:border-box}body{font-family:"Times New Roman",Georgia,serif;font-size:13.5px;color:#111;max-width:740px;margin:0 auto;padding:18px;line-height:1.55}
    .lh{display:flex;align-items:center;gap:16px;border-bottom:3px double #24336A;padding-bottom:10px}.lh img{height:64px}.lh .t{flex:1;text-align:center}
    .lh b{font-size:18px;color:#24336A;letter-spacing:.5px}.lh .s{font-size:11.5px;color:#333}.ph{font-size:11.5px}
    .ft{display:flex;justify-content:space-between;gap:30px;margin:16px 0 6px}.ft div{width:50%}.lbl{font-size:11px;text-transform:uppercase;letter-spacing:1px;color:#555;font-family:Arial,sans-serif}
    .sub{margin:14px 0;font-weight:bold}.ref{font-size:12.5px}table.d{border-collapse:collapse;width:100%;margin:8px 0 10px;font-size:13px}table.d td{border:1px solid #888;padding:5px 8px}table.d td:first-child{width:38%;background:#F3F5FA}
    ol{margin:6px 0 6px 18px;padding-left:12px}li{margin:3px 0}.blank{display:inline-block;min-width:200px;border-bottom:1px solid #333;height:14px}
    .sig{display:flex;justify-content:space-between;margin-top:46px;gap:40px}.sig div{width:45%}.sig .l{border-top:1px solid #333;padding-top:4px}
    .off{margin-top:26px;border:1px dashed #666;padding:8px 12px;font-size:12px;font-family:Arial,sans-serif}.off b{font-size:12px}.off td{padding:3px 12px 3px 0}
    .stamp{font-size:10.5px;color:#666;font-family:Arial,sans-serif;text-align:center;margin-top:14px}</style></head><body>
    <div class="lh"><img src="${base}logo-full.png" alt=""><div class="t"><b>${esc(h.name)}</b><div class="s">${esc(h.sub ? h.sub() : '')}</div><div class="s">${esc(h.addr)}</div><div class="ph">Phone: ${esc(h.ph)} · ${c === 'STAR' ? 'adminmanager.star@eliteglobalschools.com' : 'adminmanager.smart@eliteglobalschools.com'}</div><div class="s">Run by V.M. Yoosuf Educational &amp; Charitable Trust</div></div></div>
    <div class="ft"><div><div class="lbl">From</div>${line(par)}<br>${rel} of ${esc(a.childName || st.name)}<br>${addr ? esc(addr).replace(/\n/g, '<br>') : '<span class="blank"></span><br><span class="blank"></span>'}<br>Mobile: ${mob ? esc(mob) : '<span class="blank" style="min-width:120px"></span>'}</div>
      <div><div class="lbl">To</div>The Principal,<br>${esc(h.name)},<br>${esc(h.addr)}</div></div>
    <div class="ref">Date: ${esc(today)}${st.appSlNo ? ` &nbsp;·&nbsp; Ref.: Application No. <b>${esc(st.appSlNo)}</b>` : ''}</div>
    <div class="sub">Sub: Request for admission of ${esc(a.childName || st.name)} to ${esc(gr)} (2027–28)</div>
    <p>Respected Sir / Madam,</p>
    <p>I have applied for admission of my child, <b>${esc(a.childName || st.name)}</b> (date of birth ${esc(fmtDob(dob))}), to <b>${esc(gr)}</b> at your ${esc(c === 'STAR' ? 'Star Campus, Villivakkam' : 'Smart Campus, Madhavaram')} for the academic year 2027–28.</p>
    <p>I understand that the age for ${esc(gr)} is ${ymTxt(r.need)} as on ${esc(cutTxt)}, and that my child will be ${(r.ymd || ymTxt(r.age))} on that date. I kindly request the school to consider my child for ${esc(gr)}.</p>
    <p>I understand that:</p>
    <ol><li>The school will consider my request, and the admission will be confirmed by the school.</li>
      <li>If government or board age rules require it later, or if my child moves to a school or state that follows a different age rule, my child may need to repeat a class – in this school or in another school.</li></ol>
    <p>Thank you for considering my request.</p>
    <p>Yours sincerely,</p>
    <div class="sig"><div><div class="l">Signature</div>${line(par)}<br>${rel} of ${esc(a.childName || st.name)}<br>Date: ${esc(today)}</div><div></div></div>
    <div class="off"><b>For office use</b> &nbsp; Received by: <span class="blank" style="min-width:150px"></span> &nbsp; Date: <span class="blank" style="min-width:90px"></span> &nbsp; Principal: <span class="blank" style="min-width:120px"></span></div>
    <div class="stamp">Printed from the Elite Global School app on ${esc(today)}</div>
    </body></html>`);
  w.document.close();
});

// ---------- 2027–28 Continue / Discontinue (existing students) ----------
// Returning benefit by the class the child moves INTO (fee file "Fees and Admissions 2027-28", page 2). Star Grade 5 → Smart Grade 6: 7,000 + 2,000 transfer.
const RET_BENEFIT_2728 = { LKG: 0, UKG: 1500, 'Grade 1': 5000, 'Grade 2': 5000, 'Grade 3': 5000, 'Grade 4': 6000, 'Grade 5': 6000, 'Grade 6': 7000, 'Grade 7': 7000, 'Grade 8': 10000, 'Grade 9': 10000 };
const TERM2_DUE = () => (S.app && S.app.term2Due) || '2027-08-10';
// "06 Jan 2027" – the style used in parent messages about 2027–28
const ordDate = (iso) => dmy(String(iso).slice(0, 10)); // dates everywhere: DD Mon YYYY
const ordDateOld = (iso) => { const d = new Date(String(iso).slice(0, 10) + 'T00:00:00'); if (isNaN(d)) return String(iso || ''); const n = d.getDate(), sfx = n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th';
  return `${n}${sfx} ${d.toLocaleString('en-GB', { month: 'long' })} ${d.getFullYear()}`; };
const TERM1_DUE = () => (S.app && S.app.term1Due) || '2027-02-05';
// School transport 2027–28 (school's fee sheet): per month; 11 months in two parts – 6 months with Term 1, 5 months with Term 2
// Transport 2027–28 per month. Existing students (the 2027–28 page and form) pay ₹1,850 for the shuttle; new admissions ₹2,000.
const BUS_FEES = [['Shuttle service', 1850], ['Up to 5 km', 2750], ['5 – 10 km', 3250], ['Above 10 km', 3750]];
const BUS_FEES_NEW = [['Shuttle service', 2000], ['Up to 5 km', 2750], ['5 – 10 km', 3250], ['Above 10 km', 3750]];
const T_YES = 'Yes, we need school transport', T_NO = 'No school transport';
// older answers said "bus"
const busUse = (c) => { const u = ((c || {}).bus || {}).use || ''; return u === 'Yes, we need the bus' ? T_YES : u === 'No bus' ? T_NO : u; };
const GOOD_TO_KNOW = () => [
  { ic: '🎟️', c: 'gold', t: "Your child's seat", tag: 'Confirm by ' + ordDate(CONT_DEADLINE()),
    d: `Confirming by <b>${esc(ordDate(CONT_DEADLINE()))}</b> blocks your child's seat for 2027–28. If we do not hear from you by then, the seat will be treated as unconfirmed and may be offered to a new family.` },
  { ic: '🏫', c: 'blue', t: 'Start of the year', tag: 'School begins 07 Apr 2027',
    d: 'The 2027–28 academic year begins on <b>07 Apr 2027</b>, as per CBSE norms. Books and learning kits will be handed out on <b>05 and 06 Apr 2027</b>.' },
  { ic: '💳', c: 'green', t: 'Payments', tag: 'Two terms',
    d: `The <b>Term 1 fee</b> should be paid on or before <b>${esc(ordDate(TERM1_DUE()))}</b>.<br>The <b>Term 2 fee</b> should be paid on or before <b>${esc(ordDate(TERM2_DUE()))}</b>.` },
  { ic: '📱', c: 'plum', t: 'Contact details', tag: 'Keep them up to date',
    d: 'If your mobile number, email or address has changed, please update it under <b>My family</b> in this app.' }];
const CONT_DEADLINE = () => (S.app && S.app.contDeadline) || '2027-01-06';
const contOpen = () => !(S.app && S.app.contClosed) && todayIso() <= CONT_DEADLINE();
const CONT_REASONS = ['Moving to another city / area', 'Fees', 'Transport / distance', 'Joining another school', "My child's needs", 'Other'];
function contPlan(k) {
  const i = GRADES.indexOf(k.grade); if (i < 0 || i >= GRADES.length - 1) return null;
  const next = GRADES[i + 1];
  const star5 = k.campus === 'STAR' && k.grade === 'Grade 5';
  const campus = star5 ? 'SMART' : k.campus;
  const term0 = TERM_FEE_2728[next]; if (!term0) return null;
  const benefit = (RET_BENEFIT_2728[next] || 0) + (star5 ? 2000 : 0);
  const term = term0 - benefit, kit = KIT_FEE_2728;
  const newYear = term0 + kit, youPay = term + kit, newFirst = newYear + 500 + FEE.enrol;
  return { next, campus, star5, term0, benefit, term, kit, newYear, youPay, t1: Math.round(term * 0.6) + kit, t2: term - Math.round(term * 0.6), full: youPay - 2000, newFirst, saving: newFirst - youPay };
}
const isContKid = (k) => !!k.existing && !!contPlan(k);
// Big Savings 2027–28 (frozen 26 Dec 2026): Silver 3 years 7%, Gold 5 years 10%, Platinum 7 years 15% off the tuition fee,
// at the 2027–28 rate, paid in advance. The learning kit and accessories are paid every year (amount not shown to parents).
const BIG_SAVINGS = [['Silver', 3, 7], ['Gold', 5, 10], ['Platinum', 7, 15]];
function bigSavingsBox(k) {
  const p = contPlan(k); if (!p) return;
  const t = p.term;
  const rows = BIG_SAVINGS.map(([n, y, pc]) => { const usual = t * y, pay = Math.round(usual * (100 - pc) / 100); return `<tr><td><b>${n}</b><div class="small muted">${y} years · ${pc}% off</div></td><td>${rupees(usual)}</td><td><b>${rupees(pay)}</b></td><td style="color:#0B7A1F"><b>${rupees(usual - pay)}</b></td></tr>`; }).join('');
  modalBox('Big Savings plans', `<p style="margin-top:10px">Pay ${esc(k.name)}'s tuition fees for several years in advance, at the 2027–28 rate (${esc(p.next)}: <b>${rupees(t)}</b> a year${p.benefit ? ', after the Elite family benefit' : ''}), and save.</p>
    <div class="scroll"><table><tr><th>Plan</th><th>Usual tuition</th><th>You pay in advance</th><th>You save</th></tr>${rows}</table></div>
    <p class="small muted">The learning kit and accessories, transport and optional programmes are paid every year as usual. These figures are a guide – Accounts will call you to explain and confirm the exact amount before you pay.</p>
    <p class="small">Interested? Choose <b>Tell me about Big Savings</b> under "How would you like to pay?" and submit the form.</p>`);
}
function contCardHtml(k) {
  if (!isContKid(k)) return '';
  const c = k.cont2728, p = contPlan(k), cls = `${p.next}${p.star5 ? ' at Smart Campus, Madhavaram' : ''}`;
  if (c && c.choice === 'continue') return `<div class="note agegood" style="margin-top:12px">✅ <b>${esc(k.name)} is confirmed for ${esc(c.nextClass || cls)}, 2027–28.</b> ${(() => { const d = feeDues(k); return d && d.fullChosen ? `Full year: <b>${rupees(d.full)}</b> due` : `Term 1: <b>${rupees(d ? d.t1 : p.t1)}</b> by ${esc(ordDate(TERM1_DUE()))} (includes the learning kit) · Term 2: <b>${rupees(d ? d.t2 : p.t2)}</b>`; })()} by ${esc(ordDate(TERM2_DUE()))}.${contOpen() ? ` <button class="linkbtn small" data-cont="${k.id}">Change my answer</button>` : ''}</div>`;
  if (c && c.choice === 'talk') return `<div class="note" style="margin-top:12px">You asked us to call you about ${esc(k.name)}'s 2027–28 journey. Our campus office will get back to you within 2 working days. ${contOpen() ? `<button class="linkbtn small" data-cont="${k.id}">Update my choice</button>` : ''}</div>`;
  if (c && c.choice === 'discontinue') return `<div class="note" style="margin-top:12px">Thank you for being part of the Elite family. You told us ${esc(k.name)} is moving on from Elite in 2027–28. ${contOpen() ? `<button class="linkbtn small" data-cont="${k.id}">Change my answer</button>` : ''}</div>`;
  return '';
  return `<div class="note adv" style="margin-top:12px"><b>2027–28 is coming!</b> See what's new at Elite next year and tell us your plans for ${esc(k.name)}.
    <button class="btn block" data-cont="${k.id}" style="margin-top:10px">See 2027–28 at Elite</button></div>`;
}
async function viewContinue(k) {
  const p = contPlan(k); if (!p) return viewParent();
  S.pBack = () => viewPlans(S.planKids || [k]); // Back from the form goes to the 2027–28 page
  const c = k.cont2728 || {}, fam = await getDoc(doc(db, 'families', k.familyId)).then((d) => (d.exists() ? d.data() : {})).catch(() => ({}));
  document.body.dataset.view = 'parent'; window.scrollTo(0, 0);
  const cls = `${p.next}${p.star5 ? ' – Smart Campus, Madhavaram' : ''}`;
  const refC = (await refCreditsByChild(k.familyId))[k.id] || 0;
  const ln = (a, b, cls2 = '') => `<div class="ln ${cls2}"><span>${a}</span><span>${b}</span></div>`;
  const fk = (S.planKids || [k]).filter((x) => isContKid(x));
  const co = concOff2728(k), c1 = Math.round(co * 0.6), concs = (k.concessions || []).filter((c) => ['term', 'kit', 'all'].includes(c.appliesTo));
  const pay = Math.max(0, p.youPay - co - refC), T1 = Math.max(0, p.t1 - c1 - refC), T2 = Math.max(0, p.t2 - (co - c1)), FY = Math.max(0, p.full - co - refC);
  const ddl = esc(niceDay(CONT_DEADLINE()).replace(/^\w+, 0?/, '')), t2d = esc(ordDate(TERM2_DUE()));
  const inc = ['Tuition for the full year', 'Learning kit – books, notebooks, uniform material, school bag and stationery', 'Remedial classes for children who need extra help', ...(p.campus === 'SMART' ? [`After-school sports – one martial art and one sport (worth ${rupees(SMART_SPORTS_FREE)} a term)`] : [])];
  const exc = [`School transport – ${rupees(BUS_FEES[0][1])} to ${rupees(BUS_FEES[BUS_FEES.length - 1][1])} a month by distance (see the 2027–28 page)`, ...(p.campus === 'STAR' ? [`After-school sports at Star Campus – optional, ${rupees(SPORTS_FEE)} a term for one sport`] : []), ...(p.next === 'Grade 9' ? ['JEE / NEET foundation (Grade 9) – optional; details before it begins'] : []), 'Abaaya (girls, optional) – on additional payment', 'Field trips, competition and Olympiad fees, event costumes', 'Extra uniform sets, and replacing lost books or ID cards'];
  render(`<div class="wrap mid">${topBar('2027–28', k.name)}<div class="body cform">
  ${fk.length > 1 ? `<div class="ktabs">${fk.map((x) => `<button class="ktab ${x.id === k.id ? 'on' : ''}" data-kgo="${x.id}"><span class="av ${x.campus === 'STAR' ? 'star' : ''}">${esc(initials(x.name))}</span><span><b>${esc(x.name)}</b><small>${x.cont2728 ? '✓ Answered' : 'To answer'}</small></span></button>`).join('')}</div>` : ''}
  <section class="cf-hero ${p.campus === 'STAR' ? 'star' : 'smart'}"><div class="kdav">${esc(initials(k.name))}</div>
    <div class="kdid"><div class="kdk">2027–28 plans · please answer on or before ${esc(ordDate(CONT_DEADLINE()))}</div><h2>${esc(k.name)}</h2>
      <div class="cf-move"><span>${esc(k.grade)}<small>2026–27</small></span><i>→</i><span class="nx">${esc(p.next)}<small>2027–28 · ${esc(campShort(p.campus))} Campus${p.star5 ? ' (moves from Star)' : ''}</small></span></div></div></section>
  <div class="steps3 cf-steps"><span class="on" id="st1"><i>1</i>See the fee</span><span id="st2"><i>2</i>Your choice</span><span id="st3"><i>3</i>Details &amp; send</span></div>
  <div class="card contcard cf-fee" id="cp_fee"><div class="kicker" style="margin:0 0 6px"><span class="stepn">1</span> ${esc(k.name)}'s 2027–28 fee</div>
    <div class="feecard">
      <div class="ln"><span>2027–28 fee for ${esc(p.next)} (tuition + learning kit)</span><span>${rupees(p.newYear)}</span></div>
      ${p.benefit ? `<div class="ln g"><span>Elite family benefit${p.star5 ? ' (includes the campus transfer ₹2,000)' : ''}</span><span>− ${rupees(p.benefit)}</span></div>` : ''}
      ${concs.map((c) => `<div class="ln g"><span>${esc(c.label)} (approved concession)</span><span>− ${rupees(concEstimate(k, c))}</span></div>`).join('')}
      ${refC ? `<div class="ln g"><span>Referral savings</span><span>− ${rupees(refC)}</span></div>` : ''}
      <div class="ln t"><b>You pay for 2027–28</b><span class="big">${rupees(pay)}</span></div>
      <div class="ln m"><span>Term 1 – on or before ${esc(ordDate(TERM1_DUE()))} (includes the learning kit)</span><span>${rupees(T1)}</span></div>
      <div class="ln m"><span>Term 2 – on or before ${esc(ordDate(TERM2_DUE()))}</span><span>${rupees(T2)}</span></div>
      <div class="ln m"><span>Or the full year in one payment (₹2,000 more off)</span><span>${rupees(FY)}</span></div>
      <div class="save">A new family joining ${esc(p.next)} pays ${rupees(p.newFirst)} in the first year. <b>Staying with Elite saves you ${rupees(p.saving + co + refC)}.</b></div></div>
    <div class="cf-inex" style="margin-top:12px"><div class="cf-in"><h4>✓ Included in the fee above</h4>${inc.map((x) => `<div><i>✓</i>${esc(x)}</div>`).join('')}</div>
      <div class="cf-ex"><h4>Not included – charged separately</h4>${exc.map((x) => `<div><i>+</i>${esc(x)}</div>`).join('')}</div></div></div>
  ${refCardHtml([k]).replace('<details class="pl-rules">', '<div class="pl-rules open">').replace('<summary>Referral Benefit 2027–28 Rules</summary>', '<b class="pl-rh">Referral Benefit 2027–28 Rules</b>').replace('</ol></details>', '</ol></div>')}
  <div class="card cf-choice" id="cp_choice"><div class="kicker" style="margin:0"><span class="stepn">2</span> Your choice</div>
    <h2 style="margin:6px 0 12px">Your 2027–28 Journey with Elite</h2>
    <div class="cf-opts"><button class="cf-opt yes" id="cp_pickyes"><i>🎓</i><b>Staying with Elite</b><small>${esc(k.name)} steps up to ${esc(p.next)}</small></button>
      <button class="cf-opt no" id="cp_no"><i>🤝</i><b>Moving on from Elite</b><small>${esc(k.name)} will not be travelling with Elite in 2027–28</small></button></div></div>
  <div id="cp_yesbox" style="display:none">

  <div class="card"><div class="kicker" style="margin:0 0 6px"><span class="stepn">3</span> A few details</div><h3 class="cf-q" style="margin:0 0 8px"><i>💳</i>How would you like to pay? <span class="cf-qn">(select now, pay later)</span></h3>
    ${seg('cp_plan', ['Term 1 + Term 2', 'Full year (₹2,000 off)', 'Tell me about Big Savings'], c.plan || 'Term 1 + Term 2')}
    <div class="small muted" style="margin-top:6px">Big Savings: pay the tuition fees for 3, 5 or 7 years at the 2027–28 rate and save 7%, 10% or 15%. <button type="button" class="linkbtn small" id="cp_bsv">See the figures for ${esc(k.name)}</button></div>
    <h3 class="cf-q" style="margin:18px 0 8px"><i>🚌</i>School transport in 2027–28</h3>
    ${seg('cp_bus', [T_YES, T_NO], busUse(c))}
    <div id="cp_stopw" style="margin-top:8px;${busUse(c) === T_YES ? '' : 'display:none'}"><label for="cp_stop">Pick-up area / landmark</label><input id="cp_stop" value="${esc((c.bus || {}).stop || '')}" placeholder="e.g. Kolathur, near the post office">
      <label for="cp_map" style="margin-top:10px">Home location on Google Maps <span class="small muted" style="font-weight:400">· helps us plan the route</span></label>
      <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn ghost small" type="button" id="cp_loc">📍 Use my current location</button><input id="cp_map" class="grow" style="min-width:220px" value="${esc((c.bus || {}).map || '')}" placeholder="or paste a Google Maps link"></div>
      <div id="cp_mapv" class="small" style="margin-top:4px"></div><div class="small muted">Tap the button when you are at home, or share the location from Google Maps and paste the link here.</div></div>
    <h3 class="cf-q" style="margin:18px 0 8px"><i>🏠</i>Please check your details</h3>
    <div class="grid2"><div><label>Mobile (login)</label><input value="${esc(k.parentMobile || k.familyId || '')}" disabled></div>
      <div><label for="cp_mail">Email</label><input id="cp_mail" type="email" value="${esc(c.email || fam.email || ((S.famKids || []).map((x) => x.cont2728 || {}).find((x) => x.email) || {}).email || (k.application || {}).email || '')}"></div></div>
    <label for="cp_addr">Home address</label><textarea id="cp_addr" rows="2">${esc(c.address || fam.address || ((S.famKids || []).map((x) => x.cont2728 || {}).find((x) => x.address) || {}).address || (k.application || {}).address || '')}</textarea></div>
  <div class="card"><label class="chk" style="align-items:flex-start;margin:0 0 12px"><input type="checkbox" id="cp_ack" ${c.ack ? 'checked' : ''}> <span>I have read ${esc(k.name)}'s 2027–28 fee above. I understand that Term 1 is due by ${esc(ordDate(TERM1_DUE()))} and Term 2 by ${esc(ordDate(TERM2_DUE()))}, and that transport and optional after-school programmes (evening classes, sports, extra-curricular activities) are charged separately.</span></label>
    <button class="btn block" id="cp_yes">Confirm – ${esc(k.name)} stays with Elite for 2027–28</button></div></div>
  <div class="card" id="cp_nocard" style="display:none"><div class="kicker" style="margin:0 0 6px"><span class="stepn">3</span> A few details</div><div id="cp_talk" class="cf-talk" ${c.choice === 'discontinue' ? 'style="display:none"' : ''}><b>Would you like to talk to us before you decide?</b>
        <p>If anything has made it difficult to continue – apart from your own personal reasons – we would be glad to talk it through with you.</p>
        <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn small" type="button" id="cp_talkyes">Yes, please call me</button><button class="btn ghost small" type="button" id="cp_talkno">No, continue</button></div></div>
      <div id="cp_nobox" style="margin-top:4px;${c.choice === 'discontinue' ? '' : 'display:none'}"><label>Please tell us the main reason</label>${seg('cp_why', CONT_REASONS, c.reason || '')}
      <label for="cp_note" style="margin-top:8px">Anything you would like us to know (optional)</label><textarea id="cp_note" rows="2">${esc(c.note || '')}</textarea>
      <label class="chk" style="margin-top:8px"><input type="checkbox" id="cp_tc" ${c.tc ? 'checked' : ''}> I will need the Transfer Certificate</label>
      <button class="btn block" id="cp_nogo" style="margin-top:10px;background:#5A6380">Send my answer</button></div></div>
    <div class="small muted" style="margin:10px 0">Please answer on or before ${esc(ordDate(CONT_DEADLINE()))}. You can change your answer until then. Questions: Smart Campus 96777 92342 · Star Campus 94980 70404.</div>
  <button class="linkbtn" id="cp_back">← Back to 2027–28 at Elite</button></div></div>`);
  bindOut(); bottomNav();
  $$('input[name=cp_bus]').forEach((r) => r.addEventListener('change', () => { $('#cp_stopw').style.display = radio('cp_bus') === T_YES ? '' : 'none'; }));
  const bsv = () => bigSavingsBox(k); if ($('#cp_bsv')) $('#cp_bsv').onclick = bsv;
  $$('input[name=cp_plan]').forEach((r) => r.addEventListener('change', () => { if (radio('cp_plan') === 'Tell me about Big Savings') bsv(); }));
  if ($('#cp_loc')) $('#cp_loc').onclick = () => {
    if (!navigator.geolocation) return toast('This phone cannot share its location here. Please paste a Google Maps link instead.');
    const b = $('#cp_loc'), t = b.textContent; b.textContent = 'Finding your location…'; b.disabled = true;
    navigator.geolocation.getCurrentPosition((pos) => {
      $('#cp_map').value = `https://maps.google.com/?q=${pos.coords.latitude.toFixed(6)},${pos.coords.longitude.toFixed(6)}`; b.textContent = '✓ Location added'; b.disabled = false; mapShow();
    }, () => { b.textContent = t; b.disabled = false; toast('Location was not shared. Please allow location, or paste a Google Maps link.'); }, { enableHighAccuracy: true, timeout: 15000 });
  };
  const mapShow = () => { const v = ($('#cp_map') || {}).value || '', ok = /^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|(www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)/i.test(v.trim()); if ($('#cp_mapv')) $('#cp_mapv').innerHTML = ok ? `<a href="${esc(v.trim())}" target="_blank" rel="noopener">Check it on Google Maps ↗</a>` : v.trim() ? '<span style="color:#B3261E">Please paste a Google Maps link.</span>' : ''; };
  if ($('#cp_map')) { $('#cp_map').oninput = mapShow; mapShow(); }
  $('#cp_back').onclick = () => (S.planKids ? viewPlans(S.planKids) : viewParent());
  $$('[data-kgo]').forEach((b) => (b.onclick = () => viewContinue(fk.find((x) => x.id === b.dataset.kgo))));
  let feeSeen = true; const stp = (n) => [1, 2, 3].forEach((i) => $('#st' + i).classList.toggle('on', i <= n));
  $('#cp_fee').addEventListener('toggle', () => { if ($('#cp_fee').open) { feeSeen = true; stp(Math.max(2, $('#cp_yesbox').style.display === '' || $('#cp_nocard').style.display === '' ? 3 : 2)); } });
  const pick = (yes) => { if (!feeSeen) { $('#cp_fee').open = true; $('#cp_fee').scrollIntoView({ behavior: 'smooth', block: 'start' }); return toast('Please look at the 2027–28 fee first (step 1).'); } stp(3); $('#cp_yesbox').style.display = yes ? '' : 'none'; $('#cp_nocard').style.display = yes ? 'none' : ''; $('#cp_pickyes').classList.toggle('sel', yes); $('#cp_no').classList.toggle('sel', !yes);
    (yes ? $('#cp_yesbox') : $('#cp_nocard')).scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  $('#cp_pickyes').onclick = () => pick(true);
  $('#cp_no').onclick = () => pick(false);
  if (c.choice === 'continue') { $('#cp_yesbox').style.display = ''; $('#cp_pickyes').classList.add('sel'); }
  else if (c.choice === 'discontinue' || c.choice === 'talk') { $('#cp_nocard').style.display = ''; $('#cp_no').classList.add('sel'); }
  if (c.choice) stp(3);
  const save = async (choice, btn) => {
    if (vaOn && vaOn()) return toast('View-as mode: nothing is saved.');
    const bus = radio('cp_bus');
    if (choice === 'continue' && !feeSeen) { $('#cp_fee').open = true; $('#cp_fee').scrollIntoView({ behavior: 'smooth', block: 'start' }); return toast('Please look at the 2027–28 fee first (Step 1).'); }
    if (choice === 'continue' && !bus) return toast('Please answer the school transport question.');
    if (choice === 'continue' && !$('#cp_ack').checked) { $('#cp_ack').closest('label').scrollIntoView({ behavior: 'smooth', block: 'center' }); return toast('Please read and tick the fee confirmation above the button.'); }
    if (choice === 'discontinue' && !radio('cp_why')) return toast('Please choose the main reason.');
    const v = { choice, at: new Date().toISOString(), by: S.profile?.mobile || '', nextClass: p.next, nextCampus: p.campus, fee: { newYear: p.newYear, benefit: p.benefit, youPay: p.youPay, t1: p.t1, t2: p.t2, full: p.full },
      ack: choice === 'continue', ...(choice === 'talk' ? { talk: true } : {}), plan: radio('cp_plan'), bus: { use: bus, stop: ($('#cp_stop') || {}).value?.trim() || '', map: bus === T_YES ? (($('#cp_map') || {}).value || '').trim().slice(0, 300) : '' }, email: $('#cp_mail').value.trim(), address: $('#cp_addr').value.trim(),
      ...(choice === 'discontinue' ? { reason: radio('cp_why'), note: $('#cp_note').value.trim(), tc: $('#cp_tc').checked } : {}) };
    await busy(btn, async () => {
      try { if (k.demo) { try { localStorage.setItem('egs_demo_cont_' + k.id, JSON.stringify(v)); } catch (e) { /* private mode */ } } else { await updateDoc(doc(db, 'students', k.id), { cont2728: v, appUpdated: serverTimestamp() }); const fu = {}; if (v.address && !fam.address) fu.address = fam.address = v.address; if (v.email && !fam.email) fu.email = fam.email = v.email; if (Object.keys(fu).length && S.profile.familyId) updateDoc(doc(db, 'families', S.profile.familyId), fu).catch(() => {}); } k.cont2728 = v; }
      catch (e) { return toast(niceError(e)); }
      const nx2 = nextPlanKid(S.planKids, k.id);
      render(`<div class="wrap mid">${topBar('2027–28', k.name)}<div class="body"><div class="card" style="text-align:center">${choice === 'continue'
        ? `<div style="font-size:44px">🎉</div><h2>Thank you! ${esc(k.name)} is confirmed for ${esc(cls)}, 2027–28.</h2><p>Term 1: <b>${rupees(Math.max(0, p.t1 - Math.round(concOff2728(k) * 0.6) - refC))}</b> by ${esc(ordDate(TERM1_DUE()))} (includes the learning kit) · Term 2: <b>${rupees(Math.max(0, p.t2 - (concOff2728(k) - Math.round(concOff2728(k) * 0.6))))}</b> by ${esc(ordDate(TERM2_DUE()))}${v.plan === 'Full year (₹2,000 off)' ? `, or the full year <b>${rupees(Math.max(0, p.full - concOff2728(k) - refC))}</b>` : ''}. You can pay in this app or at the campus office.</p>${v.plan === 'Tell me about Big Savings' ? '<p class="small">Accounts will call you about Big Savings.</p>' : ''}`
        : choice === 'talk' ? `<div style="font-size:40px">📞</div><h2>Thank you – we will call you.</h2><p>Our campus office will get back to you within 2 working days. You can come back and update ${esc(k.name)}'s choice any time until ${esc(ordDate(CONT_DEADLINE()))}.</p>`
        : `<div style="font-size:40px">🤝</div><h2>Thank you for being part of the Elite family.</h2><p>It has been a joy to have ${esc(k.name)} with us. We wish ${esc(k.name)} and your family every success, In Sha Allah.</p><p class="muted">If your plans change, you can update your choice here until ${esc(ordDate(CONT_DEADLINE()))}.</p>`}
        ${nx2 ? `<button class="btn gold" id="cp_next" style="margin-top:8px">Next: ${esc(nx2.name)}'s plans →</button><br>` : ''}<button class="${nx2 ? 'linkbtn' : 'btn'}" id="cp_home" style="margin-top:8px">Back to home</button></div></div></div>`);
      bindOut(); bottomNav(); $('#cp_home').onclick = () => viewParent(); if (nx2) $('#cp_next').onclick = () => viewContinue(nx2);
    });
  };
  $('#cp_yes').onclick = (e) => save('continue', e.target);
  $('#cp_nogo').onclick = (e) => save('discontinue', e.target);
  $('#cp_talkyes').onclick = (e) => save('talk', e.target);
  $('#cp_talkno').onclick = () => { $('#cp_talk').style.display = 'none'; $('#cp_nobox').style.display = ''; $('#cp_nobox').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
}
// Staff: who has answered
async function paneContinue() {
  const pane = $('#pane'); pane.innerHTML = '<div class="card muted">Loading…</div>';
  let studs = [], users = [];
  try { studs = (await loadStudents()).filter(isContKid); users = (await getDocs(collection(db, 'users'))).docs.map((d) => d.data()); }
  catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  const camp = myCampus(); if (camp !== 'BOTH') studs = studs.filter((s) => s.campus === camp);
  const hasLogin = new Set(users.map((u) => u.familyId || u.mobile));
  const st = (s) => (s.cont2728 ? s.cont2728.choice : 'none');
  const cnt = (f) => studs.filter(f).length;
  const msg = (s) => { const p = contPlan(s); return `Assalamu Alaikum WRWB and Warm Greetings, ${s.parentName || ''},\n\n${s.name}'s place in ${p.next}${p.star5 ? ' (Smart Campus, Madhavaram)' : ''} for 2027–28 is ready.\nAs part of the Elite family, ${s.name} gets a benefit of ₹${p.benefit.toLocaleString('en-IN')} on the 2027–28 fee – a saving of ₹${p.saving.toLocaleString('en-IN')} compared with a new admission.\n\nPlease open the Elite Global School app and confirm by ${niceDay(CONT_DEADLINE())}:\n${appLink('').replace(/\?$/, '')}\n\n— ${s.campus === 'STAR' ? 'Star Campus, Villivakkam' : 'Smart Campus, Madhavaram'}`; };
  const byClass = {}; studs.forEach((s) => { const k = `${campusShort(s.campus)} · ${s.grade}|${s.campus}|${s.grade}`; const b = (byClass[k] = byClass[k] || { c: 0, d: 0, n: 0 }); b[st(s) === 'continue' ? 'c' : st(s) === 'discontinue' ? 'd' : 'n']++; });
  pane.innerHTML = `<div class="card"><h2 style="margin:0">Continue 2027–28</h2><p class="muted small" style="margin:4px 0 10px">Existing students only (added with "Add existing student"). Parents answer in the app until ${esc(niceDay(CONT_DEADLINE()))}.</p>
    <div class="rkpis"><div><span>Students</span><b>${studs.length}</b></div><div><span>Staying</span><b style="color:#0B7A1F">${cnt((s) => st(s) === 'continue')}</b></div><div><span>Wants a call</span><b style="color:#9A6A00">${cnt((s) => st(s) === 'talk')}</b></div><div><span>Moving on</span><b style="color:#B3261E">${cnt((s) => st(s) === 'discontinue')}</b></div><div><span>No answer yet</span><b>${cnt((s) => st(s) === 'none')}</b></div><div><span>Parent has no app login</span><b>${cnt((s) => !hasLogin.has(s.familyId))}</b></div></div></div>
  <div class="card" data-fold><h2>By class</h2><div class="scroll"><table><tr><th>Class now (tap to see names)</th><th>Staying</th><th>Moving on</th><th>No answer / call</th></tr>${Object.entries(byClass).sort((a, b) => GRADES.indexOf(a[0].split('|')[2]) - GRADES.indexOf(b[0].split('|')[2]) || a[0].localeCompare(b[0])).map(([k, b]) => `<tr data-bc="${esc(k.split('|').slice(1).join('|'))}" style="cursor:pointer" title="Show these children"><td><span class="linkbtn">${esc(k.split('|')[0])}</span></td><td>${b.c}</td><td>${b.d}</td><td>${b.n}</td></tr>`).join('')}</table></div></div>
  <div class="card"><div class="row" style="gap:8px"><input id="cq" class="grow" placeholder="Search child, parent, mobile, Adm. No."><select id="cf" style="width:auto"><option value="">Everyone</option><option value="none">No answer yet</option><option value="continue">Staying</option><option value="talk">Wants a call</option><option value="discontinue">Moving on</option><option value="nologin">No app login</option></select><button class="btn ghost small" id="ccsv">Excel (CSV)</button></div>
    <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">${camp === 'BOTH' ? `<select id="ccamp" style="width:auto"><option value="">Both campuses</option><option value="STAR">Star Campus</option><option value="SMART">Smart Campus</option></select>` : ''}<select id="cgr" style="width:auto"><option value="">All classes</option>${GRADES.filter((g) => studs.some((x) => x.grade === g)).map((g) => `<option>${esc(g)}</option>`).join('')}</select><select id="csec" style="width:auto"><option value="">All sections</option></select><button class="btn ghost small" id="ccopy">Copy names</button></div>
    <div class="small muted" id="ccnt" style="margin-top:8px"></div>
  <div class="list" id="cl" style="margin-top:10px"></div></div>`;
  foldCards(pane);
  const fv = (id) => ($('#' + id) ? $('#' + id).value : '');
  const shown = () => { const q = $('#cq').value.trim().toLowerCase(), f = $('#cf').value, fc = fv('ccamp'), fg = fv('cgr'), fs = fv('csec'); return studs.filter((s) => (!f || (f === 'nologin' ? !hasLogin.has(s.familyId) : st(s) === f)) && (!fc || s.campus === fc) && (!fg || s.grade === fg) && (!fs || (s.section || '–') === fs) && (!q || [s.name, s.parentName, s.parentMobile, s.admissionNo].join(' ').toLowerCase().includes(q))); };
  const ST_L = { none: 'Not answered yet', continue: 'Staying', talk: 'Wants a call', discontinue: 'Moving on' };
  const fillSec = () => { const fc = fv('ccamp'), fg = fv('cgr'), cur = fv('csec'); const secs = [...new Set(studs.filter((s) => (!fc || s.campus === fc) && (!fg || s.grade === fg)).map((s) => s.section || '–'))].sort(); $('#csec').innerHTML = '<option value="">All sections</option>' + secs.map((x) => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join(''); };
  const draw = () => { const L = shown(); const by = (k) => L.filter((s) => st(s) === k).length; $('#ccnt').innerHTML = `Showing <b>${L.length}</b> · Staying ${by('continue')} · Wants a call ${by('talk')} · Moving on ${by('discontinue')} · Not answered ${by('none')}`; $('#cl').innerHTML = L.length ? L.map((s) => { const c = s.cont2728 || {}, p = contPlan(s); return `<div class="item"><div class="grow"><b>${esc(s.name)}</b> · ${esc(s.grade)} → ${esc(p.next)} · ${esc(campusShort(s.campus))}${s.admissionNo ? ' · ' + esc(s.admissionNo) : ''}
      <div class="small muted">${esc(s.parentName || '')} · ${esc(s.parentMobile || '')}${hasLogin.has(s.familyId) ? '' : ' · <span style="color:#B3261E">no app login</span>'} · ${st(s) === 'continue'  ? `<span class="ok">Staying</span> · ${esc(c.plan || '')}${busUse(c) ? ' · ' + esc(busUse(c)) + (c.bus.stop ? ' (' + esc(c.bus.stop) + ')' : '') + (c.bus.map && /^https:\/\//.test(c.bus.map) ? ` · <a href="${esc(c.bus.map)}" target="_blank" rel="noopener">📍 Map</a>` : '') : ''}` : st(s) === 'discontinue' ? `<span style="color:#B3261E">Moving on</span> · ${esc(c.reason || '')}${c.tc ? ' · TC' : ''}${c.note ? ' · ' + esc(c.note) : ''}` : st(s) === 'talk' ? '<span style="color:#9A6A00;font-weight:600">📞 Wants a call before deciding</span>' : 'No answer yet'}</div></div>
      <div class="row" style="gap:6px"><a class="btn ghost small" href="tel:+91${esc(mobile10(s.parentMobile))}">Call</a>${hasLogin.has(s.familyId) ? `<a class="btn small" target="_blank" rel="noopener" href="https://wa.me/91${esc(mobile10(s.parentMobile))}?text=${encodeURIComponent(msg(s))}">WhatsApp</a>` : `<button class="btn small" data-clog="${esc(s.id)}">Give app login</button>`}</div></div>`; }).join('') : '<p class="muted">Nobody here.</p>';
    $$('[data-clog]').forEach((b) => (b.onclick = () => busy(b, async () => { const s = studs.find((x) => x.id === b.dataset.clog), out = document.createElement('div'); b.closest('.item').appendChild(out);
      await makeInvite({ role: 'parent', name: s.parentName || '', mobile: s.parentMobile, familyId: s.familyId }, out, s.name); hasLogin.add(s.familyId); }))); };
  $('#cq').oninput = draw; $('#cf').onchange = draw; $('#csec').onchange = draw;
  if ($('#ccamp')) $('#ccamp').onchange = () => { fillSec(); draw(); }; $('#cgr').onchange = () => { fillSec(); draw(); }; fillSec(); draw();
  $$('[data-bc]').forEach((r) => (r.onclick = () => { const [c, g] = r.dataset.bc.split('|'); if ($('#ccamp')) $('#ccamp').value = c; $('#cgr').value = g; fillSec(); draw(); $('#cl').scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  $('#ccopy').onclick = () => { const L = shown(); if (!L.length) return toast('Nobody in this list.'); const head = [fv('ccamp') ? campusShort(fv('ccamp')) : '', fv('cgr'), fv('csec') ? 'Section ' + fv('csec') : ''].filter(Boolean).join(' · ') || 'All classes';
    const txt = `Journey with Elite 2027–28 – ${head}\n` + ['none', 'talk', 'discontinue', 'continue'].map((k) => { const g = L.filter((s) => st(s) === k); return g.length ? `\n${ST_L[k]} (${g.length}):\n` + g.map((s, i) => `${i + 1}. ${s.name}${fv('csec') ? '' : s.section ? ' (' + s.section + ')' : ''}`).join('\n') : ''; }).join('');
    navigator.clipboard.writeText(txt).then(() => toast('Names copied – paste them in WhatsApp.')).catch(() => modalBox('Names', `<textarea rows="14" style="width:100%">${esc(txt)}</textarea>`)); };
  $('#ccsv').onclick = () => downloadCsv('continue-2027-28.csv', [['Adm. No.', 'Child', 'Class now', 'Campus', 'Next class', 'Parent', 'Mobile', 'Answer', 'Payment', 'Transport', 'Pick-up area', 'Map link', 'Reason', 'TC', 'Note', 'Answered on', 'App login'],
    ...shown().map((s) => { const c = s.cont2728 || {}, p = contPlan(s); return [s.admissionNo || '', s.name, s.grade, campusShort(s.campus), p.next, s.parentName || '', s.parentMobile || '', st(s) === 'none' ? 'No answer' : st(s), c.plan || '', busUse(c), (c.bus || {}).stop || '', (c.bus || {}).map || '', c.reason || '', c.tc ? 'Yes' : '', c.note || '', c.at ? fmtDate(c.at) : '', hasLogin.has(s.familyId) ? 'Yes' : 'No']; })]);
}

function paperEnteredDay(s) {
  const f = s.appFee; if (!f || !f.paperForm) return '';
  if (f.enteredAt) return isoDay(f.enteredAt);
  const h = (s.history || []).find((x) => x && /paper form/i.test(x.what || '') && /received/i.test(x.what || ''));
  return h && h.at ? isoDay(h.at) : '';
}
function feeInfo(s) {
  const a = s.application || {}, camp = a.campus || s.campus;
  const day0 = s.appFee ? isoDay(s.appFee.at) : '';
  // Paper forms: the 5 working days start when the office entered the form in the app (the day the parent could first see
  // the offer), if that is later than the day the ₹300 was paid. The office can also extend it for a child (resUntil).
  const pf = !!(a.payFirst), subDay = s.appSubmitted && s.appSubmittedAt ? isoDay(s.appSubmittedAt.seconds ? new Date(s.appSubmittedAt.seconds * 1000) : s.appSubmittedAt.toDate ? s.appSubmittedAt.toDate() : s.appSubmittedAt) : '';
  const resStart = pf && !subDay ? '' : [day0, paperEnteredDay(s), pf ? subDay : ''].filter(Boolean).sort().pop() || '';
  const resEnd = resStart ? [addWorkingDays(resStart, 5), s.resUntil || ''].sort().pop() : '';
  const today = isoDay(new Date());
  const preKG = ((a || {}).grade || s.grade) === 'Pre-KG';
  const waiver = preKG || (camp === 'SMART' && day0 && day0 <= FEE.waiverSmartTill);
  const canConcession = !waiver && day0 && day0 >= FEE.concessionFrom[camp] && day0 <= FEE.concessionTill;
  const advPaid = s.advanceFee ? s.advanceFee.amount : 0;
  const advOnTime = s.advanceFee && isoDay(s.advanceFee.at) <= resEnd;
  const enrol = waiver ? 0 : Math.max(0, (canConcession && advOnTime ? FEE.enrol - FEE.concession : FEE.enrol) - concOffEnrol(s));
  const paidAfter = (s.payments || []).reduce((t, p) => t + (Number(p.amount) || 0), 0);
  const balance = Math.max(0, enrol - advPaid - paidAfter);
  const offerDay = s.offeredAt ? isoDay(s.offeredAt) : '';
  // Term 1: on or before 10 calendar days from the day the school confirms the admission (5 calendar days for admissions confirmed from 06 Feb 2027)
  const due = offerDay ? isoDay(new Date(new Date(offerDay + 'T12:00:00+05:30').getTime() + (offerDay <= FEE.tenDaysTill ? 10 : 5) * 864e5)) : '';
  return { day0, resEnd, today, waiver, canConcession, inReservation: !!resEnd && today <= resEnd, advOnTime, advPaid, enrol, balance, due,
    showAdvance: !!canConcession && !s.advanceFee && !!resEnd && today <= resEnd && STATUS.indexOf(s.status || 'Enquiry') < STATUS.indexOf('Admission Offered') };
}
const STEP_KEYS = [
  ['Application submitted', () => 'Application, documents and ₹500 paid'],
  ['Slot booked', () => N('slot')],
  ['Documents verified', () => 'Documents verified (originals)'],
  ['Interaction done', () => N('assessment')],
  ['Parents Meeting done', () => N('parentsMeeting')],
  ['Admission Offered', () => N('offered')],
  ['Enrolment Confirmed', () => `Balance fees · ${N('confirmed')}`]
];
// Progress tracker – shows where the family is; it is not a menu (nothing here is tapped)
function kidBody(k) {
  return `<div class="kidgrid"><div class="kidmain">
      ${k.existing || ['Withdrawn', 'Admission could not be offered', 'Enquiry', 'Enrolment Confirmed'].includes(k.status) ? '' : '<div class="kicker nextk">Your next step</div>'}
      ${k.reuploadNote && ['Application submitted', 'Slot booked'].includes(k.status) ? `<div class="note" style="margin-top:12px"><b>Please upload again:</b> ${esc(k.reuploadNote)} <button class="btn ghost small" data-app="${k.id}" data-form="1">Open form</button></div>` : ''}
      ${contCardHtml(k)}${k.existing ? '' : parentNext(k)}${paidListHtml(k)}</div>
      ${['Withdrawn', 'Admission could not be offered'].includes(k.status) ? '' : `<aside class="kidside">${k.existing ? yearBoxHtml(k) : stepsHtml(k)}</aside>`}</div></div>`;
}
// Current student with nothing to do: this year and next year side by side
function yearStripHtml(k) {
  const c = k.cont2728 || {}, p = contPlan(k), nx = p ? `${p.next}${p.campus !== k.campus ? ' · ' + (CAMPUSES[p.campus] || '') : ''}` : '';
  const st = c.choice === 'continue' ? ['ok', 'Staying with Elite'] : c.choice === 'discontinue' ? ['no', 'Moving on'] : c.choice === 'talk' ? ['wait', 'We will call you'] : ['wait', 'Plans to share'];
  return `<div class="ystrip"><div class="yt now"><span class="ytk">2026–27 · now</span><b>${esc(k.grade)}</b><small>${esc(CAMPUSES[k.campus] || '')}</small></div>
    <div class="yarrow">→</div><div class="yt next ${st[0]}"><span class="ytk">2027–28</span><b>${esc(nx || '–')}</b><small>${st[1]}</small></div></div>`;
}
function yearBoxHtml(k) {
  const c = k.cont2728 || {}, p = contPlan(k), nx = p ? `${p.next}${p.campus !== k.campus ? ' · ' + (CAMPUSES[p.campus] || '') : ''}` : '';
  const row = (a, b, cls = '') => `<li class="${cls}"><span class="jd">${cls === 'done' ? '✓' : '•'}</span><span class="jl"><b>${a}</b><br>${b}</span></li>`;
  return `<div class="journey" aria-label="This year and next year">
    <div class="jh"><span>At Elite Global School</span></div>
    <ol class="jsteps">${row('2026–27', `Studying in ${esc(k.grade)} · ${esc(CAMPUSES[k.campus] || '')}`, 'done')}
    ${p ? row('2027–28', c.choice === 'continue' ? `Confirmed for ${esc(nx)}` : c.choice === 'discontinue' ? 'You told us you are moving on from Elite' : c.choice === 'talk' ? 'We will call you before you decide' : `${esc(nx)} – please confirm by ${esc(niceDay(CONT_DEADLINE()).replace(/^\w+, 0?/, ''))}`, c.choice === 'continue' ? 'done' : c.choice ? '' : 'now') : ''}</ol>
    <div class="jnote">No admission steps needed – ${esc(k.name)} is already part of the Elite family.</div></div>`;
}
function stepsHtml(s) {
  const idx = STATUS.indexOf(s.status || 'Enquiry'); // 0 = Enquiry
  const rows = STEP_KEYS.map(([k, l]) => { const si = STATUS.indexOf(k); return { l: l(), done: idx >= si }; });
  const nDone = rows.filter((r) => r.done).length, n = rows.length, all = nDone === n;
  const nowI = all ? -1 : rows.findIndex((r) => !r.done);
  return `<div class="journey" aria-label="Admission progress">
    <div class="jh"><span>Your admission journey</span><b>${all ? 'Complete' : `Step ${nowI + 1} of ${n}`}</b></div>
    <div class="jbar"><i style="width:${Math.round((nDone / n) * 100)}%"></i></div>
    <ol class="jsteps">${rows.map((r, i) => `<li class="${r.done ? 'done' : i === nowI ? 'now' : ''}"><span class="jd">${r.done ? '✓' : i + 1}</span><span class="jl">${esc(r.l)}${i === nowI ? ' <em>You are here</em>' : ''}</span></li>`).join('')}</ol>
    <div class="jnote">This shows your progress and updates by itself.</div></div>`;
}

// ---------- one payment screen for every fee (UPI + reference number; Cashfree later) ----------
function viewPay(k, { amount, title, campus, onDone, back }) {
  const upi = upiFor(campus || k.campus);
  const note = `${title} ${k.name}`.slice(0, 40);
  const link = `upi://pay?pa=${encodeURIComponent(upi)}&pn=${encodeURIComponent(S.app.upiName || 'Elite Global School')}&am=${amount}.00&cu=INR&tn=${encodeURIComponent(note)}`;
  const qr = qrcode(0, 'M'); qr.addData(link); qr.make();
  document.body.dataset.view = 'parent';
  render(`<div class="wrap">${topBar(`Pay ₹${amount.toLocaleString('en-IN')}`, `${k.name} · ${campusShort(campus || k.campus)}`)}<div class="body">
  <section class="card paybox"><div class="small muted">${esc(title)}</div><div class="amt">₹${amount.toLocaleString('en-IN')}</div>
    <a class="btn block" href="${esc(link)}">Pay with GPay, PhonePe, Paytm or any UPI app</a>
    <p class="small muted" style="text-align:center;margin:12px 0 6px">Filling this on a computer? Scan this with your phone's UPI app:</p>
    <div class="qr">${qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })}</div>
    <p class="small" style="text-align:center;margin:6px 0 0">UPI ID: <b>${esc(upi)}</b></p></section>
  <section class="card"><h2><span class="n">✓</span>After paying</h2>
    <label for="utr" style="margin-top:0">12-digit UPI reference number (UTR)</label>
    <input id="utr" inputmode="numeric" maxlength="12" placeholder="e.g. 434512345678">
    <p class="small muted" style="margin:6px 0 0">You'll find it in your UPI app under the payment details ("UPI Ref. No." or "UTR"). The office checks it and sends you the receipt.</p>
    <div class="err" id="err"></div>
    <div class="navrow"><button class="btn ghost" id="back">Back</button><button class="btn grow" id="done">Done – I have paid</button></div></section>
  </div></div>`);
  bindOut();
  $('#back').onclick = back || (() => viewParent());
  $('#done').onclick = () => busy($('#done'), async () => {
    const utr = $('#utr').value.replace(/\D/g, '');
    if (utr.length !== 12) return ($('#err').textContent = 'Please enter the 12-digit UPI reference number from your payment.');
    try { await onDone({ mode: 'UPI', utr, amount, upi, at: new Date().toISOString() }); } catch (e) { $('#err').textContent = niceError(e); }
  });
}
function viewAppPay(k, app) {
  if (cfOn()) return cfPay(k, 'app').catch((e) => { toast(e.message || niceError(e)); viewApplication({ ...k, application: { ...(k.application || {}), ...app } }); });
  viewPay(k, { amount: FEE.app, title: N('appFee'), campus: app.campus, back: () => viewApplication({ ...k, application: { ...(k.application || {}), ...app } }),
    onDone: async (p) => { await updateDoc(doc(db, 'students', k.id), { 'application.payment': p, appSubmitted: true, appSubmittedAt: serverTimestamp(), appUpdated: serverTimestamp() }); toast('Application submitted. Thank you!'); viewParent(); } });
}
const claimPay = (k, key, p) => updateDoc(doc(db, 'students', k.id), { [`parentPay.${key}`]: p, appUpdated: serverTimestamp() });

// ---------- parent: what to do next for this child ----------
function parentNext(k) {
  const st = k.status || 'Enquiry', f = feeInfo(k), pp = k.parentPay || {};
  const refundTxt = k.refund ? `<br>✓ Refund of <b>${rupees(k.refund.amount)}</b> made on ${esc(niceDay(isoDay(k.refund.at)))} (${esc(k.refund.mode)}${k.refund.ref ? ', ref. ' + esc(k.refund.ref) : ''}).` : '';
  if (st === 'Admission could not be offered') return `<div class="note" style="margin-top:12px">We are sorry – the school could not offer admission to ${esc(k.name)} this time.${k.advanceFee ? ` The ${esc(N('advanceFee'))} of <b>${rupees(k.advanceFee.amount)}</b> is refunded in full within 7 working days.` : ''}${refundTxt}</div>`;
  if (st === 'Withdrawn') return `<div class="note" style="margin-top:12px">${esc(k.name)}'s admission has been withdrawn.${k.advanceFee ? ` The ${esc(N('advanceFee'))} of <b>${rupees(k.advanceFee.amount)}</b> is refunded in full.` : ''}${refundTxt}</div>`;
  if (st === 'Enquiry') return parentAppBox(k);
  const viewLink = k.appSubmitted ? `<div style="margin-top:10px;display:flex;gap:16px;flex-wrap:wrap"><button class="linkbtn" style="margin:0" data-app="${k.id}">${k.appUnlocked ? 'Correct the application form' : 'View / download application'}</button>${k.application?.noAadhaar && !k.appUnlocked ? `<button class="linkbtn" style="margin:0" data-app="${k.id}" data-form="1">Add child's Aadhaar details</button>` : ''}</div>` : '';
  const box = (html, cls = 'note') => `<div class="${cls}" style="margin-top:12px">${html}</div>`;
  let out = '';
  // Reservation Period: ₹10,000 Advance Enrolment Fee
  if (f.waiver) out += box(`<b>${esc(N('waiver'))}:</b> the ${esc(N('enrolFee'))} for this child is <b>₹0</b>.`, 'carried');
  else if (f.showAdvance && !pp.advance) out += box(`<b>${esc(N('reservation'))} – ${esc(N('concession'))}</b><br>Pay the ${esc(N('advanceFee'))} of <b>₹10,000</b> by <b>${esc(niceDay(f.resEnd))}, 11:59 pm</b> and the ${esc(N('enrolFee'))} becomes <b>₹20,000</b> instead of ₹25,000. <span class="cd" data-end="${f.resEnd}"></span>
    ${payOn(k.campus) ? `<button class="btn block gold" data-adv="${k.id}" style="margin-top:10px">Pay ₹10,000 now</button><div class="small" style="margin-top:6px;text-align:center">or pay at the campus office (cash, UPI, card or cheque)</div>` : '<div class="small" style="margin-top:6px">Please pay at the campus office (cash, UPI, card or cheque). Online payment is coming soon.</div>'}`, 'note adv');
  else if (f.canConcession && !k.advanceFee && !pp.advance && f.day0 && f.today > f.resEnd && STATUS.indexOf(st) < STATUS.indexOf('Admission Offered')) out += box(`The ${esc(N('reservation'))} ended on ${esc(niceDay(f.resEnd))}, so the ${esc(N('concession'))} no longer applies. The ${esc(N('enrolFee'))} is ${rupees(FEE.enrol)}, payable after admission is offered.`);
  else if (pp.advance && !k.advanceFee) out += box(`Your ₹10,000 payment (ref. ${esc(pp.advance.utr)}) is being checked by the office.`);
  else if (k.advanceFee) out += box(`✓ ${esc(N('advanceFee'))} ${rupees(k.advanceFee.amount)} received.${f.advOnTime && f.canConcession ? ` ${esc(N('concession'))} applied.` : ''}`, 'carried');
  // next step
  if (st === 'Application submitted') out += box(`<b>Next: choose your ${esc(N('slot'))}</b> for the ${esc(N('assessment'))} and the ${esc(N('parentsMeeting'))}. Please bring the original documents with one photocopy each on that day. <span class="small muted">The ${esc(N('assessment'))} is not an entrance test and does not decide admission.</span><button class="btn block" data-slot="${k.id}" style="margin-top:10px">Choose a date and time</button>`);
  if (['Slot booked', 'Documents verified', 'Interaction done'].includes(st) && k.slot) out += box(`<b>${esc(N('slot'))}:</b> ${esc(niceDay(k.slot.date))}, ${esc(k.slot.time)} at ${esc(campusShort(k.campus))}. Please bring the original documents with one photocopy each.${st === 'Slot booked' && !(k.slotChanges > 0) ? `<div class="row" style="gap:8px;margin-top:8px"><button class="btn ghost small" data-slot="${k.id}">Change the slot (once)</button>${slotCancelOpen(k) ? `<button class="btn ghost small" data-slotx="${k.id}" style="color:#B3261E;border-color:#E3B6B2">Cancel this slot</button>` : ''}</div>` : ''}${st === 'Slot booked' && !slotCancelOpen(k) ? `<div class="small muted" style="margin-top:8px">To cancel ${k.slotChanges > 0 ? 'or change ' : ''}now, please call the campus office: ${k.campus === 'STAR' ? '94980 70404' : '96777 92342'}.</div>` : ''}`);
  if (st === 'Parents Meeting done') out += box('Thank you for meeting us. The school will send you the admission decision on WhatsApp.');
  if (st === 'Admission Offered') {
    out += box(`<b>${esc(N('offered'))}.</b> Admission No. <b>${esc(k.admissionNo || '')}</b>.<br>${esc(N('enrolFee'))}: ₹${f.enrol.toLocaleString('en-IN')}${f.advPaid ? ` · paid ₹${f.advPaid.toLocaleString('en-IN')}` : ''} · <b>balance ₹${f.balance.toLocaleString('en-IN')}</b>, due on or before <b>${esc(niceDay(f.due))}</b>. Term 1 Fee (inclusive of the learning kit), Term 2 Fee and transport charges as per the fee schedule.
      ${pp.balance && !(k.payments || []).some((p) => p.ref === pp.balance.utr) ? `<div class="small" style="margin-top:6px">Your payment (ref. ${esc(pp.balance.utr)}) is being checked.</div>` : f.balance && payOn(k.campus) ? `<button class="btn block" data-bal="${k.id}" style="margin-top:10px">Pay balance ₹${f.balance.toLocaleString('en-IN')}</button>` : ''}`, 'carried');
  }
  if (k.appUnlocked) out += box('<b>The office has opened your application form for corrections.</b> Please correct it and submit again.', 'note adv');
  if (['Admission Offered', 'Enrolment Confirmed'].includes(st) && (k.referral || {}).answer === 'yes') out += box(`<b>Referred by ${esc(k.referral.name || '')}</b> – as you told our admissions office. After the Term 1 fee is paid, we will send you a referral code on WhatsApp to pass on to them. If this is not right, please tell the office.`);
  if (st === 'Enrolment Confirmed') out += box(`<b>${esc(N('confirmed'))}.</b> Welcome to Elite Global School! Books and kits are given by 5 April 2027. School reopens on 7 April 2027.`, 'carried');
  out += viewLink;
  return out;
}
// ---------- 2027–28 at Elite: welcome → what's coming → your plans → fee → confirm ----------
const SPORTS_FEE = 2800, SPORTS_SESSIONS = 32;
const imgUrl = (f) => location.origin + location.pathname.replace(/[^/]*$/, '') + f;
// Each family's own referral code – the same every time, from the family's login number

// Line drawing of a school front (gold lines on navy) – used in the 2027–28 headers instead of a photo
const SKYLINE = (() => {
  const r = [];
  const bld = (x, w, h, cols, rows) => {
    const y = 200 - h; r.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2"/>`);
    const cw = (w - 12) / cols, rh = (h - 24) / rows;
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) r.push(`<rect x="${(x + 6 + i * cw + 2).toFixed(1)}" y="${(y + 10 + j * rh + 2).toFixed(1)}" width="${(cw - 4).toFixed(1)}" height="${(rh - 5).toFixed(1)}" rx="1" class="w"/>`);
  };
  bld(20, 90, 120, 3, 4); bld(118, 150, 165, 5, 6); bld(276, 70, 95, 2, 3); bld(352, 120, 140, 4, 5);
  r.push('<path d="M150 35 L193 12 L236 35" /><line x1="0" y1="200" x2="500" y2="200"/>');
  r.push('<circle cx="430" cy="38" r="14" class="w"/>');
  return `<svg class="skyline" viewBox="0 0 500 202" preserveAspectRatio="xMaxYMax meet" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.4">${r.join('')}</g></svg>`;
})();
const SILAMBAM_SVG = '<svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true"><g stroke-linecap="round"><line x1="5" y1="27" x2="27" y2="5" stroke="#8B5A2B" stroke-width="3"/><line x1="5" y1="5" x2="27" y2="27" stroke="#A86B32" stroke-width="3"/><g stroke="#E0A83A" stroke-width="3.6"><line x1="6.5" y1="25.5" x2="8.5" y2="23.5"/><line x1="23.5" y1="8.5" x2="25.5" y2="6.5"/><line x1="6.5" y1="6.5" x2="8.5" y2="8.5"/><line x1="23.5" y1="23.5" x2="25.5" y2="25.5"/></g></g></svg>';
const STAR_SPORTS = ['Silambam', 'Karate', 'Football'];
const SPORT_ICON = { Karate: '🥋', Silambam: SILAMBAM_SVG, Basketball: '🏀', Cricket: '🏏', Football: '⚽', 'Table tennis': '🏓', Throwball: '🤾', Volleyball: '🏐', 'Basic fitness': '💪' };
// One family banner on Home (instead of a card under every child)
// ---------- Elite Family Referral 2027–28 (one code per new FAMILY, locked to the referring family) ----------
const REF_AMOUNT = 5000, REF_CAP = 3, REF_YEAR = '2027-28';
const REF_RULES = [
  'This referral benefit is for the <b>2027–28 academic year</b> only.',
  'It is for bringing a <b>completely new family</b> to Elite. A family that already has a child studying at Elite is not a new family. A child of your own household does not count, even if a different parent\'s mobile number, name or address is used.',
  'These also do not count: a family that had already enquired or applied before you referred them, a former Elite student rejoining, and children of school staff. A staff member cannot refer a family for this benefit.',
  'The new family must give <b>your name and your registered mobile number</b> (the number you use with the school) at the admissions office <b>at the time the admission is confirmed</b>. It cannot be added later.',
  'After the new child\'s <b>Term 1 fee is paid</b>, the school sends the new family a <b>referral code</b> on WhatsApp, and they pass it on to you. No code is issued if the family joins on their own without naming a referring parent.',
  'Enter the code on the <b>Payments</b> page of the app and choose your child. <b>₹5,000 comes off that child\'s tuition fee.</b> You can redeem it against the Term 1 or Term 2 fee.',
  'One code is made for each <b>new family</b> who joins – a new family with two or more children still gives one code. A family can use up to <b>3 codes (₹15,000)</b> in 2027–28, all on one child or spread across your children, as you wish.',
  'Each code works only for the family it was made for, and only once. It is not paid in cash and cannot be transferred to a bank account or to a student outside your family. It can be carried over to the next year only if the full year\'s fee has already been paid.',
  'If the new family\'s child leaves and the fee is refunded, the referral benefit is cancelled. If your own child does not continue, the unused benefit lapses.',
  'Each new family can be referred by one family only. The school checks every referral, and its decision is final. A false referral cancels the benefit.'];
const REF_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newRefCode = () => { const a = new Uint32Array(8); crypto.getRandomValues(a); return 'ELITE-R-' + [...a].map((x) => REF_ALPHA[x % REF_ALPHA.length]).join(''); };
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^ELITER/, '');
async function myRefCodes() {
  try { return (await getDocs(query(collection(db, 'refcodes'), where('referrerFamilyId', '==', S.profile.familyId)))).docs.map((d) => ({ id: d.id, ...d.data() })); } catch (e) { return []; }
}
// Parent: "Ready to save more on your child's tuition fee?" + enter a code
function refCardHtml(kids) {
  const own = kids.filter((k) => k.existing || ['Admission Offered', 'Enrolment Confirmed'].includes(k.status));
  const step = (n, ic, t, d) => `<li><span class="rs-n">${n}</span><i>${ic}</i><b>${t}</b><small>${d}</small></li>`;
  return `<section class="pl-ref"><div class="pl-reftop"><div class="pl-refl"><div class="pl-refamt"><span class="pl-gift">🎁</span><span>₹5,000 off</span></div><div class="pl-refsub">your child's tuition fee</div></div>
    <div class="pl-refr"><div class="pl-k">Elite Family Referral · 2027–28</div><h3>Would you like to gain more discount on your child's tuition fee?</h3>
      <p>Bring a family you trust to Elite. For every new family who joins, you get ₹5,000 off your child's 2027–28 tuition fee – up to ₹15,000.</p>
      <ol class="rsteps">${step(1, '🤝', 'Refer a family', 'They give your name and registered mobile at the admissions office')}${step(2, '✅', 'Their child joins', 'They pay the Term 1 fee')}${step(3, '📲', 'They get a code', 'Sent to them on WhatsApp – they pass it to you')}${step(4, '🎁', 'Enter it here', '₹5,000 off your child\'s tuition fee')}</ol>
      ${own.length ? `<div class="row" style="gap:8px;align-items:center;flex-wrap:wrap"><button class="btn" id="rc_topay">Received a code? Enter it on the Payments page →</button></div>` : ''}
      </div></div>
      <details class="pl-rules"><summary>Referral Benefit 2027–28 Rules</summary><ol>${REF_RULES.map((r) => `<li>${r}</li>`).join('')}</ol></details></section>`;
}
function refEntryHtml(kids) {
  const own = kids.filter((k) => k.existing || ['Admission Offered', 'Enrolment Confirmed'].includes(k.status)); if (!own.length) return '';
  return `<div class="card"><h2 style="margin:0">Referral codes · 2027–28</h2><div class="small muted" style="margin-bottom:8px">A family you referred joined Elite and sent you a code? Enter it here – ₹5,000 comes off your child's 2027–28 tuition fee (up to 3 codes).</div>
    <div class="row" style="gap:8px;flex-wrap:wrap"><input id="rc_code" placeholder="ELITE-R-XXXXXXXX" autocomplete="off" spellcheck="false" style="flex:1;min-width:180px;text-transform:uppercase">
    ${own.length > 1 ? `<select id="rc_kid" style="width:auto">${own.map((k) => `<option value="${esc(k.id)}">${esc(k.name)}</option>`).join('')}</select>` : `<input type="hidden" id="rc_kid" value="${esc(own[0].id)}">`}
    <button class="btn" id="rc_go">Use code</button></div><div id="rc_list" class="small" style="margin-top:8px"></div></div>`;
}
async function bindRef(root, kids) {
  if ($('#rc_topay', root)) $('#rc_topay', root).onclick = () => parentTab('pay');
  const list = $('#rc_list', root); if (!list) return;
  const show = async () => {
    const used = (await myRefCodes()).filter((c) => c.status === 'redeemed');
    list.innerHTML = used.length ? `<b>Your referral benefit (2027–28): ${rupees(used.length * REF_AMOUNT)}</b> · ${used.length} of ${REF_CAP} codes used<br>${used.map((c) => `✓ ${esc(c.id)} – ${rupees(c.amount)} off ${esc(c.childName || '')}'s tuition fee`).join('<br>')}` : `You can use up to ${REF_CAP} codes in 2027–28.`;
  };
  show();
  $('#rc_go', root).onclick = () => busy($('#rc_go', root), async () => {
    const code = 'ELITE-R-' + normCode($('#rc_code', root).value), kid = kids.find((k) => k.id === $('#rc_kid', root).value);
    if (code.length < 16) return toast('Please type the full code, e.g. ELITE-R-AB12CD34.');
    try {
      const ref = doc(db, 'refcodes', code), snap = await getDoc(ref);
      if (!snap.exists()) return toast('This code is not for your family, or it is not correct. Please check it with the family who gave it to you.');
      const c = snap.data();
      if (c.status === 'redeemed') return toast('This code has already been used.');
      if (c.status !== 'ready') return toast('This code cannot be used.');
      const famRef = doc(db, 'families', S.profile.familyId), fam = (await getDoc(famRef)).data() || {}, usedN = Number(fam.refUsed2728 || 0);
      if (usedN >= REF_CAP) return toast(`Your family has already used ${REF_CAP} codes – the most allowed for 2027–28.`);
      const b = writeBatch(db);
      b.update(ref, { status: 'redeemed', childId: kid.id, childName: kid.name, redeemedAt: serverTimestamp() });
      b.update(famRef, { refUsed2728: usedN + 1, refLast: code });
      await b.commit();
      $('#rc_code', root).value = ''; toast(`₹5,000 will come off ${kid.name}'s 2027–28 tuition fee.`); show();
    } catch (e) { toast(/permission/i.test(String(e)) ? 'This code is not for your family, or it is not correct.' : niceError(e)); }
  });
}
// Loophole checks: same family / household, siblings, staff (the school checks; a match blocks the referral)
const refNm = (x) => String(x || '').toLowerCase().replace(/\b(mr|mrs|ms|dr|md|mohd)\b\.?/g, '').replace(/[^a-z]/g, '');
const refAd = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 30);
async function refBlockers(s, refFam) {
  const issues = [];
  const kidsOf = async (fid) => { try { return (await getDocs(query(collection(db, 'students'), where('familyId', '==', fid)))).docs.map((d) => ({ id: d.id, ...d.data() })); } catch (e) { return []; } };
  const famOf2 = async (fid) => { try { return (await getDoc(doc(db, 'families', fid))).data() || {}; } catch (e) { return {}; } };
  const [nk, rk, nf, rf] = await Promise.all([kidsOf(s.familyId), kidsOf(refFam), famOf2(s.familyId), famOf2(refFam)]);
  if (nk.some((k) => k.id !== s.id && (k.existing || k.status === 'Enrolment Confirmed'))) issues.push('This child already has a brother or sister at Elite – the sibling concession applies, not a referral.');
  const prints = (fam, kids, fid) => {
    const ph = new Set(), nm = new Set(), ad = new Set(), add = (set, v, f) => { const x = f(v); if (x) set.add(x); };
    [fid, fam.parentMobile, fam.otherMobile].forEach((v) => add(ph, v, (y) => (mobile10(y).length === 10 ? mobile10(y) : '')));
    [fam.parentName, fam.otherName].forEach((v) => add(nm, v, (y) => (refNm(y).length >= 5 ? refNm(y) : '')));
    add(ad, fam.address, (y) => (refAd(y).length >= 15 ? refAd(y) : ''));
    kids.forEach((k) => { const a = k.application || {};
      [k.parentMobile, k.otherMobile, (a.father || {}).mobile, (a.mother || {}).mobile, (a.guardian || {}).mobile].forEach((v) => add(ph, v, (y) => (mobile10(y).length === 10 ? mobile10(y) : '')));
      [k.parentName, (a.father || {}).name, (a.mother || {}).name, (a.guardian || {}).name].forEach((v) => add(nm, v, (y) => (refNm(y).length >= 5 ? refNm(y) : '')));
      add(ad, a.address, (y) => (refAd(y).length >= 15 ? refAd(y) : '')); });
    return { ph, nm, ad };
  };
  const A = prints(nf, nk, s.familyId), B = prints(rf, rk, refFam);
  const both = (x, y) => [...x].filter((v) => y.has(v));
  if (both(A.ph, B.ph).length) issues.push(`The same mobile number (ending ${both(A.ph, B.ph)[0].slice(-4)}) is in both families – this looks like one family.`);
  if (both(A.nm, B.nm).length) issues.push('A parent\'s name is the same in both families – this looks like one family.');
  if (both(A.ad, B.ad).length) issues.push('The home address is the same in both families – this looks like one household.');
  try {
    const staffPh = new Set((await getDocs(collection(db, 'staff'))).docs.map((d) => mobile10(d.data().mobile)).filter((x) => x.length === 10));
    if ([...B.ph].some((x) => staffPh.has(x))) issues.push('The referring parent is on the school\'s staff list – staff referrals do not count.');
    if ([...A.ph].some((x) => staffPh.has(x))) issues.push('The new family is on the school\'s staff list – children of staff do not count.');
  } catch (e) { /* staff list not visible to this login */ }
  return issues;
}
// Office: the referral question on a new student's page, and the code after Term 1
function refStaffCard(s) {
  if (s.existing || ['Withdrawn', 'Admission could not be offered'].includes(s.status || '')) return '';
  const r = s.referral || {};
  return `<div class="card" data-fold id="refcard"><h2>Referral (2027–28) <span class="fsum">${r.answer === 'yes' ? esc(r.name || r.mobile) : r.answer === 'no' ? 'Not referred' : 'Ask the parent'}</span></h2>
    <p class="small" style="margin:0 0 8px">Ask politely, before mentioning any benefit: <i>"Dear Sir / Madam, did any of our existing parents refer you to Elite? If yes, may we have their name and registered mobile number?"</i></p>
    ${canAdm(s.campus) ? `<div id="rf_edit" ${r.answer ? 'style="display:none"' : ''}><div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
      <div><label for="rf_m">Referring parent's registered mobile</label><input id="rf_m" inputmode="numeric" maxlength="10" value="${esc(r.mobile || '')}" style="width:170px"></div>
      <button class="btn small" id="rf_save">Find and save</button><button class="btn ghost small" id="rf_no">Not referred</button></div>
      <label style="display:flex;gap:8px;align-items:flex-start;font-weight:500;margin-top:8px"><input id="rf_dec" type="checkbox" style="width:18px;min-height:18px;margin-top:2px"> I asked the parent: this child has not studied at Elite before, and the family had not enquired or applied before this referral.</label>
      <label for="rf_q" style="margin-top:10px">Not sure of the number? Search by the child's name, the parent's name or the class</label>
      <input id="rf_q" placeholder="e.g. Ayaan Grade 3, or the father's name" autocomplete="off"><div id="rf_res" class="small"></div></div>` : ''}
    <div id="rf_out" class="small" style="margin-top:8px">${r.answer === 'yes' ? `✓ Referred by <b>${esc(r.name || '')}</b> (${esc(r.mobile)}).` : r.answer === 'no' ? '✓ Not referred.' : ''}${r.answer && canAdm(s.campus) ? ' <button class="linkbtn small" id="rf_chg" type="button">Change</button>' : ''}</div>
    <div id="rf_code" style="margin-top:8px"></div></div>`;
}
async function bindRefStaff(s, reload) {
  if (!$('#refcard')) return;
  const r = s.referral || {}, out = $('#rf_code');
  if ($('#rf_chg')) $('#rf_chg').onclick = () => { $('#rf_edit').style.display = ''; $('#rf_chg').remove(); };
  const famOf = async (m) => {
    const f = await getDoc(doc(db, 'families', m)); if (!f.exists()) return null;
    const ks = (await getDocs(query(collection(db, 'students'), where('familyId', '==', m)))).docs.map((d) => d.data()).filter((k) => k.existing || k.status === 'Enrolment Confirmed');
    return ks.length ? { id: m, name: f.data().parentName || ks[0].parentName || '', kids: ks.map((k) => k.name) } : null;
  };
  const saveRef = async (m, f, how) => {
    if (m === s.familyId) return toast('That is this family\'s own number.');
    if (!$('#rf_dec').checked) return toast('Please ask the two questions and tick the box first.');
    const iss = await refBlockers(s, m);
    if (iss.length) { $('#rf_out').innerHTML = `<div class="note agebad"><b>This referral cannot be accepted:</b><ul style="margin:6px 0 0 18px;padding:0">${iss.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`; return; }
    try { await updateDoc(doc(db, 'students', s.id), { referral: { answer: 'yes', mobile: m, familyId: m, name: f.name, kids: f.kids, how, by: S.profile.name || '', at: new Date().toISOString() }, history: arrayUnion(historyEntry(`Referral: referred by ${f.name} (${m}), found by ${how}`)) }); toast('Saved.'); reload(); } catch (e) { toast(niceError(e)); }
  };
  if ($('#rf_save')) $('#rf_save').onclick = () => busy($('#rf_save'), async () => {
    const m = mobile10($('#rf_m').value); if (!/^\d{10}$/.test(m)) return toast('Enter the 10-digit mobile number.');
    const f = await famOf(m);
    if (!f) { $('#rf_out').innerHTML = '<span class="err">No current Elite family has this registered number. Try the search below by the child\'s or parent\'s name.</span>'; return; }
    await saveRef(m, f, 'registered mobile');
  });
  if ($('#rf_q')) {
    let all = null, t = 0;
    $('#rf_q').oninput = () => { clearTimeout(t); t = setTimeout(async () => {
      const q = $('#rf_q').value.toLowerCase().trim(), res = $('#rf_res'); if (q.length < 3) { res.innerHTML = ''; return; }
      if (!all) { try { all = (await loadStudents()).filter((k) => (k.existing || k.status === 'Enrolment Confirmed') && k.familyId && k.familyId !== s.familyId); } catch (e) { all = []; } }
      const toks = q.split(/\s+/), hit = all.filter((k) => { const h = `${k.name} ${k.parentName || ''} ${k.grade} ${k.section || ''} ${k.campus === 'STAR' ? 'star' : 'smart'}`.toLowerCase(); return toks.every((x) => h.includes(x)); }).slice(0, 8);
      res.innerHTML = hit.length ? hit.map((k) => `<div class="row" style="justify-content:space-between;border-bottom:1px solid #EEF0F6;padding:6px 0;gap:8px"><span><b>${esc(k.name)}</b> – ${esc(k.grade)}${k.section ? '-' + esc(k.section) : ''}, ${k.campus === 'STAR' ? 'Star' : 'Smart'} · parent ${esc(k.parentName || '–')} · mobile ending ${esc(String(k.familyId).slice(-4))}</span><button class="btn ghost small" data-rfpick="${esc(k.familyId)}">This family</button></div>`).join('') : '<span class="muted">No current student matches. Try fewer words.</span>';
      $$('[data-rfpick]', res).forEach((b) => (b.onclick = () => busy(b, async () => { const m = b.dataset.rfpick, f = await famOf(m); if (!f) return toast('This family could not be found.'); if (!await askConfirm(`Referred by ${f.name} (children: ${f.kids.join(', ')})?`)) return; await saveRef(m, f, 'name search'); })));
    }, 300); };
  }
  if ($('#rf_no')) $('#rf_no').onclick = () => busy($('#rf_no'), async () => {
    try { await updateDoc(doc(db, 'students', s.id), { referral: { answer: 'no', by: S.profile.name || '', at: new Date().toISOString() } }); toast('Saved.'); reload(); } catch (e) { toast(niceError(e)); }
  });
  if (r.answer !== 'yes') return;
  let codes = [];
  try { codes = (await getDocs(query(collection(db, 'refcodes'), where('newStudentId', '==', s.id)))).docs.map((d) => ({ id: d.id, ...d.data() })); } catch (e) { /* ignore */ }
  const fr = feeRow(s, '2027–28'), t1Paid = fr && fr.paid >= Math.max(0, fr.t1 - fr.disc);
  const fam = await getDoc(doc(db, 'families', s.familyId)), pm = mobile10((fam.data() || {}).parentMobile || s.parentMobile || s.familyId), pn = (fam.data() || {}).parentName || s.parentName || '';
  const wa = (c) => `https://wa.me/91${pm}?text=${encodeURIComponent(`Assalamu Alaikum WRWB and Warm Greetings, ${pn},\n\nThank you for joining the Elite family! You were referred to us by ${r.name}.\n\nPlease share this referral code with them, so they can receive their referral benefit for 2027–28:\n\n*${c}*\n\nElite Global School`)}`;
  const c = codes[0];
  if (c) {
    out.innerHTML = `<div class="note ${c.status === 'cancelled' ? 'agebad' : 'agegood'}">Referral code <b>${esc(c.id)}</b> – ${c.status === 'redeemed' ? `✓ used by ${esc(c.referrerName || '')} for ${esc(c.childName || '')}` : c.status === 'cancelled' ? 'cancelled' : 'not used yet'}.
      ${c.status !== 'cancelled' ? `<a class="btn small" target="_blank" rel="noopener" href="${wa(c.id)}" style="margin-left:6px">Send on WhatsApp again</a>` : ''}
      ${S.profile.role === 'admin' && c.status !== 'cancelled' ? '<button class="btn ghost small" id="rf_cancel" style="margin-left:6px">Cancel this code</button>' : ''}</div>`;
    if ($('#rf_cancel')) $('#rf_cancel').onclick = () => busy($('#rf_cancel'), async () => {
      if (!await askConfirm('Cancel this referral code? If it was already used, the ₹5,000 comes off the referring family\'s fee again.')) return;
      try { await updateDoc(doc(db, 'refcodes', c.id), { status: 'cancelled', cancelledAt: serverTimestamp(), cancelledBy: S.profile.name || '' }); toast('Cancelled.'); reload(); } catch (e) { toast(niceError(e)); }
    });
  }
  else if (!t1Paid) out.innerHTML = '<div class="note">The referral code is made after this child\'s Term 1 fee is paid.</div>';
  else if (isMoney()) {
    out.innerHTML = `<button class="btn gold small" id="rf_make">Make the referral code and send it on WhatsApp</button>`;
    $('#rf_make').onclick = () => busy($('#rf_make'), async () => {
      const iss = await refBlockers(s, r.familyId);
      // one code per new family: a brother or sister already gave a code
      try { const sib = (await getDocs(query(collection(db, 'refcodes'), where('newFamilyId', '==', s.familyId)))).docs.map((d) => d.data()).filter((x) => x.status !== 'cancelled' && x.newStudentId !== s.id); if (sib.length) iss.push(`A referral code was already made for this family (for ${sib[0].newStudentName || 'a brother or sister'}). The benefit is one code per new family.`); } catch (e) { /* checked again by the office */ }
      if (iss.length) { out.innerHTML = `<div class="note agebad"><b>No code – this referral cannot be accepted:</b><ul style="margin:6px 0 0 18px;padding:0">${iss.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`; return; }
      const code = newRefCode();
      try {
        await setDoc(doc(db, 'refcodes', code), { amount: REF_AMOUNT, year: REF_YEAR, status: 'ready', newStudentId: s.id, newStudentName: s.name, newFamilyId: s.familyId,
          referrerFamilyId: r.familyId, referrerName: r.name || '', referrerMobile: r.mobile, createdAt: serverTimestamp(), createdBy: S.profile.name || '' });
        window.open(wa(code), '_blank'); toast('Code made. Send the WhatsApp message to the new parent.'); reload();
      } catch (e) { toast(niceError(e)); }
    });
  }
}
// referral credits per child (staff Fees page and the parent's fee box)
async function refCreditsByChild(fam) {
  try {
    const q = fam ? query(collection(db, 'refcodes'), where('referrerFamilyId', '==', fam)) : query(collection(db, 'refcodes'), where('status', '==', 'redeemed'));
    const m = {}; (await getDocs(q)).docs.forEach((d) => { const c = d.data(); if (c.status === 'redeemed' && c.childId) m[c.childId] = (m[c.childId] || 0) + (Number(c.amount) || 0); }); return m;
  } catch (e) { return {}; }
}
const MARTIAL = ['Karate', 'Silambam'], GAMES = ['Basketball', 'Cricket', 'Football', 'Table tennis', 'Throwball', 'Volleyball', 'Basic fitness'];
const SMART_SPORTS_FREE = 2 * SPORTS_FEE; // two sports a term at Smart Campus
const isMuslim = (k) => /muslim|islam/i.test(k.religion || (k.application || {}).religion || '');
const nextPlanKid = (kids, notId) => (kids || []).find((x) => isContKid(x) && !x.cont2728 && x.id !== notId);
function viewPlans(kids) {
  kids = [].concat(kids).filter(Boolean); const k0 = kids[0]; if (!k0) return viewParent();
  S.pBack = null; // Back from the 2027–28 page goes to Home
  S.planKids = kids; document.body.dataset.view = 'parent'; window.scrollTo(0, 0);
  const toAnswer = kids.filter((k) => isContKid(k));
  const tile = (ic, t) => `<div class="pl-ic"><i>${ic}</i><span>${t}</span></div>`;
  const sp = (x) => `<div class="pl-sp"><i>${SPORT_ICON[x] || '🏅'}</i><span>${esc(x)}</span></div>`;
  // the campus each child will be at in 2027–28 (Star Grade 5 moves to Smart)
  const myCamps = new Set(kids.map((k) => (k.existing && contPlan(k) ? contPlan(k).campus : (k.application || {}).campus || k.campus)));
  const mine = (c) => (myCamps.has(c) ? `<span class="pl-mine">${kids.length > 1 ? 'Your children\'s campus' : 'Your child\'s campus'}</span>` : '');
  const camp = (img, name, place, tag, tiles) => `<article class="pl-camp ${myCamps.has(name.startsWith('Star') ? 'STAR' : 'SMART') ? 'mine' : ''}">
    <div class="pl-img" style="background-image:url('${imgUrl(img)}')">${mine(name.startsWith('Star') ? 'STAR' : 'SMART')}</div>
    <div class="pl-cb"><div class="pl-tag">${tag}</div><h3>${name} <span class="pl-place">· ${place}</span></h3><div class="pl-icons">${tiles.join('')}</div></div></article>`;
  const first = nextPlanKid(toAnswer) || toAnswer[0];
  const hifz = kids.some(isMuslim), hz = hifz ? [tile('📖', 'Pre-Hifz programme')] : [];
  render(`<div class="wrap">${topBar('2027–28 at Elite', '')}<div class="body plpage">
    <section class="pl-hero"><div class="yb-art">${SKYLINE}</div><div class="yb-in">
      <div class="yb-k">Academic year 2027–28</div><h1>Growing together</h1>
      <p>Two campuses, one Elite family. Here is what is coming next year – then tell us your plans.</p>
      </div></section>

    <div class="pl-h" id="pl-camps"><span class="pl-hi">🏫</span><div><h2>Two campuses, one Elite family</h2><p>From the first day of school to Grade 9.</p></div></div>
    <div class="pl-camps">
      ${camp('campus-star.jpg', 'Star Campus', 'Villivakkam', 'Pre-KG – Grade 5', [tile('⚽', 'After-school sports'), tile('🤖', 'Robotics &amp; AI lab'), tile('🗣️', 'English language lab'), tile('🤝', 'Remedial classes'), ...hz, tile('🏅', 'Olympiads'), tile('🐝', 'Spell Bee'), tile('🚌', 'School transport')])}
      ${camp('campus-smart.jpg', 'Smart Campus', 'Madhavaram', 'Pre-KG – Grade 9', [tile('🧲', 'Physics lab'), tile('⚗️', 'Chemistry lab'), tile('🧬', 'Biology lab'), tile('🔬', 'Composite lab'), tile('💻', 'Computer science lab'), tile('🌳', 'Big campus &amp; bigger playgrounds'), tile('🤖', 'Robotics &amp; AI lab'), tile('🗣️', 'English language lab'), tile('⚽', 'After-school sports'), tile('🤝', 'Remedial classes'), ...hz, tile('🎯', 'JEE / NEET foundation · Grade 9'), tile('🍽️', 'Breakfast &amp; lunch'), tile('🏅', 'Olympiads'), tile('🐝', 'Spell Bee'), tile('🚌', 'School transport')])}
    </div>
    ${(() => { const mv = kids.filter((k) => k.existing && k.campus === 'STAR' && ['Grade 1', 'Grade 2', 'Grade 3', 'Grade 4'].includes(k.grade)); return mv.length ? `<div class="pl-visit">🏫 <span>Smart Campus, Madhavaram is built to deliver world-class education with excellent infrastructure. If you would like ${esc(mv.map((k) => k.name).join(' and '))} to move to Smart Campus in 2027–28, <b>please talk to us.</b></span></div>` : ''; })()}

    <div class="pl-h" id="pl-know"><span class="pl-hi">💡</span><div><h2>Good to know <em class="pl-both">Both campuses</em></h2><p>Before you confirm your plans for 2027–28.</p></div></div>
    <section class="gk-grid">${GOOD_TO_KNOW().map((x) => `<div class="gk gk-${x.c}"><div class="gk-top"><span class="gk-ic">${x.ic}</span><div><h3>${x.t}</h3><em>${esc(x.tag)}</em></div></div><div class="gk-d">${x.d}</div></div>`).join('')}</section>

    <div class="pl-h" id="pl-bus"><span class="pl-hi">🚌</span><div><h2>School transport, 2027–28 <em class="pl-both">Both campuses</em></h2><p>Paid together with the school fee, in the same two parts.</p></div></div>
    <section class="pl-bus">
      <div class="bus-hero"><span class="bus-big">🚌</span><div><b>Pay for 11 months, not 12</b><span>The bus fee is collected in two parts, together with the school fee – 6 months with Term 1 and 5 months with Term 2.</span></div></div>
      <div class="bus-rows"><div class="bus-r bus-hd"><span>Option</span><span>Term 1</span><span>Term 2</span></div>
      ${BUS_FEES.map(([n, m]) => `<div class="bus-r"><span><b>${n}</b></span><span>${rupees(m)} × 6</span><span>${rupees(m)} × 5</span></div>`).join('')}</div>
      <div class="bus-n"><div><span>To stop using the bus, please tell the office <b>one month ahead</b>. It stops from the next part, and a part that has already begun is not refunded.</span></div>
        <div><span>Pick-up and drop times depend on the route. Travel time is usually <b>45 minutes to 1 hour 30 minutes</b>, and may vary a little. Routes and timings may change, with notice.</span></div></div></section>

    <div class="pl-h" id="pl-uni"><span class="pl-hi">👔</span><div><h2>School uniform from 2027–28 <em class="pl-both">Both campuses</em></h2><p>The new uniform for all students from the 2027–28 academic year.</p></div></div>
    <section class="pl-uni"><figure class="pl-uf"><div class="pl-ui" style="background-image:url('${imgUrl('uniform-boy.jpg')}')"></div><figcaption><b>Boys</b><span>Shirt + trouser + tie + waistcoat</span></figcaption></figure><figure class="pl-uf"><div class="pl-ui" style="background-image:url('${imgUrl('uniform-girl.jpg')}')"></div><figcaption><b>Girls</b><span>Churidar + waistcoat</span></figcaption></figure><figure class="pl-uf"><div class="pl-ui" style="background-image:url('${imgUrl('uniform-girl-hs.jpg')}')"></div><figcaption><b>Girls</b><span>Churidar + headscarf + waistcoat<br><em>Abaaya available on additional payment</em></span></figcaption></figure></section>
    <div class="pl-soon"><b>Before school reopens on 07 Apr 2027, we will share:</b><span>⏰ School timings</span><span>🗓️ Academic calendar</span><span>📚 Book and kit dates</span></div>

    ${toAnswer.length && contOpen() ? `<section class="pl-cta" id="pl-cta"><div class="yb-k" style="color:#C9A24B">Next step</div><h2>Tell us your plans for 2027–28</h2>
      <p class="muted" style="margin:4px 0 12px">${toAnswer.length > 1 ? `One short form for each child – ${toAnswer.map((k) => `${esc(k.name)}${k.cont2728 ? ' ✓' : ''}`).join(', ')}.` : 'One short form – about 2 minutes.'}</p>
      ${first ? `<button class="btn gold block" data-plan="${esc(first.id)}">${first.cont2728 ? 'See or change my answers' : `Start with ${esc(first.name)} →`}</button>` : ''}</section>` : ''}
    <button class="linkbtn" id="pl_back" style="display:block;margin:14px auto">← Back to home</button></div>
</div>`);
  bindOut(); bottomNav(); bindRef(document, kids);
  $$('.pl-jump a').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const el = $(a.getAttribute('href')); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  $('#pl_back').onclick = () => viewParent();
  $$('[data-plan]').forEach((b) => (b.onclick = () => viewContinue(kids.find((x) => x.id === b.dataset.plan))));
}
function SMART_SPORTS_FEE_TXT() { return SMART_SPORTS_FREE; }
// pop-up once a day during the Reservation Period
// Once a day until answered: the 2027–28 place and the family benefit, shown as a gift
function advancePopup(kids, force) {
  const k = kids.find((x) => feeInfo(x).showAdvance && !(x.parentPay || {}).advance);
  if (!k) return;
  // shown right after the form is submitted, on every fresh open of the app, and every 4 hours while it stays open
  if (!force) try {
    const lk = `egs_adv_last_${k.id}`, sk = `egs_adv_seen_${k.id}`, last = Number(localStorage.getItem(lk) || 0);
    if (sessionStorage.getItem(sk) && Date.now() - last < 4 * 36e5) return;
    localStorage.setItem(lk, String(Date.now())); sessionStorage.setItem(sk, '1');
  } catch (e) { /* ignore */ }
  const f = feeInfo(k);
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="mbox"><div class="kicker" style="margin:0;color:#B7791F">${esc(N('reservation'))}</div><h2 style="margin:6px 0">Save ₹5,000 on ${esc(k.name)}'s ${esc(N('enrolFee'))}</h2>
    <p style="margin:0 0 6px">Pay the ${esc(N('advanceFee'))} of <b>₹10,000</b> by <b>${esc(niceDay(f.resEnd))}, 11:59 pm</b>. The ${esc(N('enrolFee'))} then becomes <b>₹20,000</b> instead of ₹25,000.</p>
    <p class="small muted" style="margin:0 0 12px">The ₹10,000 is part of the ${esc(N('enrolFee'))}, not an extra charge, and is refunded in full if admission could not be offered. <span class="cd" data-end="${f.resEnd}"></span></p>
    ${payOn(k.campus) ? `<button class="btn block gold" id="mpay">Pay ₹10,000 now</button>` : ''}<button class="btn block ghost" id="mlater" style="margin-top:8px">Later</button></div>`;
  document.body.appendChild(m);
  tickCountdowns();
  m.querySelector('#mlater').onclick = () => m.remove();
  const mp = m.querySelector('#mpay'); if (mp) mp.onclick = () => { m.remove(); payAdvance(k); };
}
function tickCountdowns() {
  const run = () => $$('.cd').forEach((el) => {
    const end = new Date(el.dataset.end + 'T23:59:59+05:30').getTime(), ms = end - Date.now();
    if (ms <= 0) { el.textContent = ''; return; }
    const d = Math.floor(ms / 864e5), h = Math.floor((ms % 864e5) / 36e5), mi = Math.floor((ms % 36e5) / 6e4);
    el.innerHTML = `<b class="cdt">${d ? d + ' day' + (d > 1 ? 's ' : ' ') : ''}${h} hr ${mi} min left</b>`;
  });
  run(); clearInterval(window.__cd); window.__cd = setInterval(run, 30000);
}
const payAdvance = (k) => !advOnline(k.campus) ? advOfficeBox(k) : cfOn() ? cfPay(k, 'advance').catch((e) => toast(e.message || niceError(e))) : viewPay(k, { amount: FEE.advance, title: N('advanceFee'), onDone: async (p) => { await claimPay(k, 'advance', p); toast('Thank you. The office will check and send the receipt.'); viewParent(); } });
const payBalance = (k) => { const f = feeInfo(k); if (cfOn()) return viewPayAmount(k, f.balance, (amt) => cfPay(k, 'balance', amt)); viewPay(k, { amount: f.balance, title: `${N('enrolFee')} – balance`, onDone: async (p) => { await claimPay(k, 'balance', p); toast('Thank you. The office will check and send the receipt.'); viewParent(); } }); };

// ---------- Paper application forms (₹300 bought at the school before the app) – 18 Dec 2026 ----------
// One screen for the Admin Manager: family + child + the ₹300 (who received it, form number, date) → receipt, application number,
// lead (stage Applied) and – if wanted – the parent's app login by WhatsApp. Nothing more is due from these families for the application.
async function panePaperForms() {
  healPaidEnquiries();
  const pane = $('#pane'); pane.innerHTML = '<p class="muted">Loading…</p>';
  let studs = [], staff = [];
  try { [studs, staff] = await Promise.all([loadStudents(), getDocs(collection(db, 'users')).then((s) => s.docs.map((d) => d.data()).filter((u) => u.role && u.role !== 'parent')).catch(() => [])]); } catch (e) { pane.innerHTML = `<p class="err">${esc(niceError(e))}</p>`; return; }
  const done = studs.filter((s) => s.appFee && s.appFee.paperForm).sort((a, b) => String(b.appFee.at || '').localeCompare(String(a.appFee.at || '')));
  const names = [...new Set([S.profile.name, ...staff.map((u) => u.name)].filter(Boolean))].sort();
  pane.innerHTML = `<div class="card" data-fold="open" data-key="pf-new"><h2>Enter a paper application form</h2>
    <p class="muted small" style="margin:0 0 8px">For families who bought the printed application form at the school (₹300) before the app. Each one gets a receipt and an application number; nothing more is due for the application. Fill one form at a time.</p>
    <div class="grid2">
      <div><label>Parent's name *</label><input id="pfp"></div><div><label>Parent's mobile (WhatsApp) *</label><input id="pfm" inputmode="numeric" maxlength="10"></div>
      <div><label>Child's name *</label><input id="pfc"><div id="pfkw" style="display:none;margin-top:6px"><div id="pfkcur" class="small" style="margin:0 0 6px"></div><label for="pfk" style="margin:0">Is this form for a child already in the app (an enquiry)? *</label><select id="pfk"></select></div></div><div><label>Class applied for *</label><select id="pfg"><option value="">Choose</option>${GRADES.map((g) => `<option>${g}</option>`).join('')}</select></div>
      <div><label>Campus *</label><select id="pfx"><option value="">Choose</option><option value="SMART">Smart Campus, Madhavaram</option><option value="STAR">Star Campus, Villivakkam</option></select></div><div><label>Area</label><input id="pfa"></div>
      <div><label>Paper form number *</label><input id="pfn" placeholder="Printed number on the form"></div><div><label>Date the money was received *</label><input type="date" id="pfd" value="${todayIso()}"></div>
      <div><label>Amount received (₹) *</label><input type="number" id="pfr" value="300" min="0"></div><div><label>Paid by</label><select id="pfy"><option>Cash</option><option>UPI</option><option>Card</option><option>Cheque</option></select></div>
      <div><label>Money received by (name) *</label><input id="pfb" list="pfstaff" placeholder="Who took the cash"><datalist id="pfstaff">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist></div>
      <div><label>Form status</label><select id="pfs"><option value="taken">Form taken – not returned yet</option><option value="returned">Filled form returned to the school</option></select></div>
    </div>
    <label>Notes</label><input id="pfo" placeholder="Anything else (sibling, previous school…)">
    <label style="margin-top:8px"><input type="checkbox" id="pfl" checked> Send the parent the app login link on WhatsApp now (they finish the form and upload documents in the app – no payment step)</label>
    <div class="row" style="margin-top:10px;gap:8px"><button class="btn" id="pfgo">Save, give receipt and application number</button></div>
    <div id="pfout"></div></div>
  <div class="card" data-fold="${done.length ? 'open' : ''}" data-key="pf-list"><h2>Paper forms entered <span class="pill">${done.length}</span></h2>
    ${done.length ? `<div class="scroll"><table><tr><th>App. No.</th><th>Child</th><th>Class</th><th>Campus</th><th>Parent · mobile</th><th>Form no.</th><th>₹</th><th>Received by</th><th>Date</th><th>Entered by</th><th>Form</th></tr>
      ${done.map((s) => `<tr data-id="${esc(s.id)}" style="cursor:pointer"><td>${esc(s.appSlNo || '')}</td><td><b>${esc(s.name)}</b></td><td>${esc(s.grade || '')}</td><td>${campusShort(s.campus)}</td><td>${esc(s.parentName || '')}<br>${esc(s.parentMobile || '')}</td><td>${esc(s.appFee.ref || '')}</td><td>${esc(String(s.appFee.amount))}</td><td>${esc(s.appFee.receivedBy || '')}</td><td class="nowrap">${esc(dmy(String(s.appFee.at || '').slice(0, 10)))}</td><td>${esc(s.appFee.by || '')}</td><td>${s.paperFormReturned ? '<span class="pill g">Returned</span>' : '<span class="pill y">Not returned</span>'}</td></tr>`).join('')}</table></div>` : '<p class="muted">None entered yet.</p>'}</div>`;
  foldCards(pane);
  $$('tr[data-id]', pane).forEach((tr) => (tr.onclick = () => { const s = done.find((x) => x.id === tr.dataset.id); if (s) studentDetail(s, panePaperForms); }));
  // When the mobile is typed: show the family's children so a different spelling never makes a second child
  let famKids = [];
  const showKids = async () => {
    const m = mobile10($('#pfm').value); famKids = [];
    let fam = [];
    if (m.length === 10) { try { fam = (await getDocs(query(collection(db, 'students'), where('familyId', '==', m)))).docs.map((d) => ({ id: d.id, ...d.data() })); } catch (e) { /* none */ } }
    // current students and children already paid can never take a new form – only enquiries without the fee
    const cur = fam.filter((k) => k.existing || k.admissionNo || k.appFee);
    famKids = fam.filter((k) => !cur.includes(k));
    $('#pfkw').style.display = fam.length ? '' : 'none';
    $('#pfkcur').innerHTML = cur.length ? `Brother / sister already with us: <b>${cur.map((k) => esc(k.name) + ' (' + esc(k.grade || '') + ')').join(', ')}</b>. This form is for a <b>new</b> child.` : '';
    const guess = famKids.find((k) => nameKey(k.name) === nameKey($('#pfc').value));
    $('#pfk').innerHTML = '<option value="new">No – a new child (the name typed above)</option>' + famKids.map((k) => `<option value="${esc(k.id)}" ${guess && guess.id === k.id ? 'selected' : ''}>${esc(k.name)} · ${esc(k.grade || '')} · ${esc(campusShort(k.campus))}${k.appFee ? ' (fee already paid)' : ''}</option>`).join('') + '<option value="new">A new child (not in this list)</option>';
  };
  $('#pfm').addEventListener('change', showKids); $('#pfm').addEventListener('input', () => { if (mobile10($('#pfm').value).length === 10) showKids(); });
  $('#pfc').addEventListener('change', () => famKids.length && showKids());
  $('#pfk').onchange = () => { const k = famKids.find((x) => x.id === $('#pfk').value); if (k) { if (!$('#pfc').value.trim()) $('#pfc').value = k.name; if (k.grade && !$('#pfg').value) $('#pfg').value = k.grade; if (k.campus && !$('#pfx').value) $('#pfx').value = k.campus; } };
  $('#pfgo').onclick = () => busy($('#pfgo'), async () => {
    const pick = famKids.find((x) => x.id === $('#pfk').value);
    if (pick && $('#pfc').value.trim() && nameKey(pick.name) !== nameKey($('#pfc').value) && !await askConfirm(`The name typed is “${$('#pfc').value.trim()}” but you chose the enquiry “${pick.name}”. Use the enquiry record (OK) or go back (Cancel)?`)) return;
    const v = { p: $('#pfp').value.trim(), m: mobile10($('#pfm').value), c: $('#pfc').value.trim(), g: $('#pfg').value, x: $('#pfx').value, a: $('#pfa').value.trim(), n: $('#pfn').value.trim(), d: $('#pfd').value, r: Number($('#pfr').value), y: $('#pfy').value, b: $('#pfb').value.trim(), s: $('#pfs').value, o: $('#pfo').value.trim() };
    const miss = [['Parent\'s name', v.p], ['Mobile', v.m.length === 10], ['Child\'s name', v.c], ['Class', v.g], ['Campus', v.x], ['Form number', v.n], ['Date', v.d], ['Amount', v.r > 0], ['Received by', v.b]].filter((x) => !x[1]).map((x) => x[0]);
    if (miss.length) return toast('Please fill: ' + miss.join(', '));
    try {
      // 1. the family's lead (kept with all its calls if it already exists)
      const lref = doc(db, 'leads', v.m), lcur = await getDoc(lref);
      const l = lcur.exists() ? { id: v.m, ...lcur.data() } : { id: v.m, mobile: v.m, parentName: v.p, area: v.a, campus: v.x, children: [], calls: [], callsMade: 0, source: 'Paper form', leadDate: v.d + 'T10:00:00', year: '2027-28', leadNo: await nextNo('lead') };
      if (pick) v.c = pick.name;
      const kids = [...(l.children || []).filter((k) => k.name && nameKey(k.name) !== nameKey(v.c) && !/^Child( \d+)? of /.test(k.name)), { name: v.c, grade: v.g }];
      Object.assign(l, { parentName: l.parentName || v.p, area: l.area || v.a, campus: v.x, children: kids });
      const { id: _lid, ...lsave } = l;
      await setDoc(lref, { ...lsave, stage: 'Applied', paperForm: { no: v.n, at: v.d, by: S.profile.name || '' }, remarks: [l.remarks, `Paper form ${v.n} (₹${v.r}, ${v.d}, received by ${v.b})${v.o ? ' – ' + v.o : ''}`].filter(Boolean).join(' | '), updated: serverTimestamp() }, { merge: true });
      // 2. family + child (+ login link)
      const out = $('#pfout'); out.innerHTML = '';
      if ($('#pfl').checked) await giveAppLogin(l, out);
      else {
        const b = writeBatch(db);
        b.set(doc(db, 'families', v.m), { parentName: v.p, parentMobile: v.m, area: v.a, updated: serverTimestamp() }, { merge: true });
        const ex = (await getDocs(query(collection(db, 'students'), where('familyId', '==', v.m)))).docs.some((d) => nameKey(d.data().name) === nameKey(v.c));
        if (!ex) b.set(doc(collection(db, 'students')), { name: v.c, grade: v.g, campus: v.x, familyId: v.m, parentName: v.p, parentMobile: v.m, status: 'Enquiry', source: 'Paper form', created: serverTimestamp(), history: [historyEntry('Added from a paper application form')] });
        await b.commit();
      }
      // 3. the child's record → ₹ payment, receipt and application number
      const all = (await getDocs(query(collection(db, 'students'), where('familyId', '==', v.m)))).docs.map((d) => ({ id: d.id, ...d.data() }));
      const sd = (pick && all.find((s) => s.id === pick.id)) || all.find((s) => nameKey(s.name) === nameKey(v.c));
      if (!sd) throw new Error('The child could not be created. Please try again.');
      if (sd.existing || sd.admissionNo) throw new Error(`${sd.name} is already a student – the form must be for a new child. Nothing was saved for the fee.`);
      if (sd.appFee) { out.insertAdjacentHTML('afterbegin', `<div class="note" style="margin-top:10px">${esc(v.c)} already has the application fee recorded (${esc(sd.appFee.rno || '')}). Nothing was charged twice.</div>`); return; }
      await updateDoc(doc(db, 'students', sd.id), { grade: v.g, campus: v.x, paperFormNo: v.n, paperFormReturned: v.s === 'returned', ...(v.o ? { notes: v.o } : {}) });
      Object.assign(sd, { grade: v.g, campus: v.x });
      const fee = { amount: v.r, mode: v.y + ' (paper form)', ref: v.n, at: new Date(v.d + 'T10:00:00+05:30').toISOString(), by: S.profile.name || S.profile.mobile, receivedBy: v.b, paperForm: true, enteredAt: new Date().toISOString(), note: `Paper application form ${v.n} bought for ₹${v.r} – nothing more is due for the application` };
      await recordPayment(sd, 'app', fee, {});
      const sl = await giveAppSlNo(sd);
      out.insertAdjacentHTML('afterbegin', `<div class="note" style="margin-top:10px"><b>Saved.</b> ${esc(v.c)} · ${esc(v.g)} · Application No. <b>${esc(sl)}</b> · receipt given for ₹${v.r} (received by ${esc(v.b)}).${$('#pfl').checked ? ' The login link was sent to the parent.' : ''} <button class="btn ghost small" id="pfnext">Enter the next form</button></div>`);
      $('#pfnext').onclick = () => panePaperForms();
    } catch (e) { toast(niceError(e)); }
  });
}

// ---------- Question bank & question papers (18 Dec 2026) – same rules as the old portal's generator ----------
const QP_TYPE_ORDER = { MCQ: 1, Fill: 2, Short: 3, Long: 4, Activity: 5, Oral: 6, Prompt: 7, Rubric: 8 };
const QP_TYPE_NAME = { MCQ: 'Multiple choice', Fill: 'Fill in the blanks', Short: 'Short answer', Long: 'Long answer', Activity: 'Activity', Oral: 'Oral', Prompt: 'Prompt', Rubric: 'Rubric' };
const QP_POSITIONS = (() => {
  const P = {};
  P['NTT – Pre-Primary Teacher'] = { minutes: 60, sections: [['Early Years Pedagogy', 16], ['English Communication', 8], ['Pre-Primary', 16]] };
  ['English', 'Maths', 'EVS', 'Tamil', 'Hindi', 'Arabic', 'Computer'].forEach((s) => {
    P['PRT – ' + s] = { minutes: 60, sections: s === 'English' ? [['Pedagogy', 10], ['PRT English', 30]] : [['Pedagogy', 10], ['English Communication', 6], ['PRT ' + s, 24]] };
  });
  ['English', 'Maths', 'Science', 'Biology', 'Social Science', 'Tamil', 'Hindi', 'Arabic', 'Computer'].forEach((s) => {
    const bank = s === 'Biology' ? 'TGT Science' : 'TGT ' + s;      // no separate TGT Biology bank yet – uses TGT Science
    P['TGT – ' + s] = { minutes: 60, sections: s === 'English' ? [['Pedagogy', 8], ['TGT English', 32]] : [['Pedagogy', 8], ['English Communication', 6], [bank, 26]] };
  });
  P['TGT – Physical Education'] = { minutes: 45, sections: [['Pedagogy', 15], ['English Communication', 15]] };
  ['English', 'Maths', 'Physics', 'Chemistry', 'Biology', 'Computer Science', 'Accountancy', 'Business Studies', 'Economics'].forEach((s) => {
    P['PGT – ' + s] = { minutes: 75, sections: [['Pedagogy', 6], ['PGT ' + s + ' (XI–XII)', 20], ['PGT ' + s + ' (Graduate)', 14]] };
  });
  P['Admin / Front Office'] = { minutes: 45, sections: [['English Communication', 12], ['Admin and Front Office', 18]] };
  P['Accountant'] = { minutes: 45, sections: [['English Communication', 8], ['Accounts', 22]] };
  P['Office Assistant'] = { minutes: 30, sections: [['Office Assistant', 14], ['English Communication', 6]] };
  P['Librarian / Lab Assistant / Media / Marketing / HR'] = { minutes: 30, sections: [['English Communication', 15], ['Admin and Front Office', 15]] };
  return P;
})();
const QP_ENTRY = { 'Grade 1': 'UKG', 'Grade 2': 'G1', 'Grade 3': 'G2', 'Grade 4': 'G3', 'Grade 5': 'G4', 'Grade 6': 'G5', 'Grade 7': 'G6', 'Grade 8': 'G7', 'Grade 9': 'G8' };
const QP_LEVEL_PLAN = { UKG: [40, 60], G1: [40, 60], G2: [50, 75], G3: [50, 75], G4: [50, 75], G5: [60, 90], G6: [60, 90], G7: [60, 90], G8: [60, 90] };
const qpSort = (l) => l.slice().sort((a, b) => (QP_TYPE_ORDER[a.type] || 9) - (QP_TYPE_ORDER[b.type] || 9) || a.marks - b.marks || String(a.id).localeCompare(String(b.id)));
// Fill `target` marks: some long answers, ~40% short, ~35% objective; less-used questions first, with randomness so papers differ
function qpPick(pool, target, avoid = new Set()) {
  const ranked = pool.filter((q) => !avoid.has(q.id)).map((q) => ({ q, r: (q.used || 0) * 2 + Math.random() * 3 })).sort((a, b) => a.r - b.r).map((x) => x.q);
  const group = (q) => (q.type === 'MCQ' || q.type === 'Fill' ? 'obj' : q.type === 'Short' ? 'short' : q.type === 'Long' ? 'long' : 'other');
  const share = { short: 0.4, obj: 0.35, other: 1 }, picked = [], used = new Set();
  let total = 0;
  const longCap = target < 20 ? Math.floor(target * 0.45) : Math.round(target * 0.3), longMax = target < 20 ? 1 : 99;
  ['long', 'short', 'obj', 'other'].forEach((g) => {
    const cap = g === 'long' ? longCap : Math.round(target * share[g]); let m = 0, n = 0;
    ranked.forEach((q) => { if (used.has(q.id) || group(q) !== g || (g === 'long' && n >= longMax)) return; if (m + q.marks <= cap && total + q.marks <= target) { picked.push(q); used.add(q.id); m += q.marks; n++; total += q.marks; } });
  });
  ranked.forEach((q) => { if (!used.has(q.id) && total + q.marks <= target) { picked.push(q); used.add(q.id); total += q.marks; } });
  return qpSort(picked);
}
async function qpLoad(force) {
  if (S.qbank && !force) return S.qbank;
  const snap = await getDocs(collection(db, 'questions'));
  S.qbank = snap.docs.map((d) => { const q = d.data(); return { ...q, id: d.id, marks: Number(q.marks) || 1, options: Array.isArray(q.options) ? q.options : String(q.options || '').split(';').map((o) => o.trim()).filter(Boolean) }; }).filter((q) => q.active !== false && q.active !== 'No');
  return S.qbank;
}
const qpSum = (l) => l.reduce((a, q) => a + q.marks, 0);

async function paneQPapers() {
  const pane = $('#pane'); pane.innerHTML = '<p class="muted">Loading the question bank…</p>';
  let bank, papers = [], cands = [];
  try {
    [bank, papers, cands] = await Promise.all([qpLoad(), getDocs(collection(db, 'papers')).then((s) => s.docs.map((d) => ({ ...d.data(), id: d.id }))), getDocs(collection(db, 'candidates')).then((s) => s.docs.map((d) => ({ ...d.data(), id: d.id })))]);
  } catch (e) { pane.innerHTML = `<p class="err">${esc(niceError(e))}</p>`; return; }
  papers.sort((a, b) => String(b.id).localeCompare(String(a.id)));
  const active = cands.filter((c) => !['Rejected', 'Joined', 'Withdrawn'].includes(c.status)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  pane.innerHTML = `
  <div class="card" data-fold="open" data-key="qp-make"><h2>Make a question paper</h2>
    <div class="grid2">
      <div><label>Paper for</label><select id="qk"><option value="Staff">Staff written test (Round 1)</option><option value="Student">Student written activity (admission)</option></select></div>
      <div id="qposw"><label>Post</label><select id="qpos">${Object.keys(QP_POSITIONS).map((p) => `<option>${esc(p)}</option>`).join('')}</select></div>
      <div id="qclsw" style="display:none"><label>Class applied for</label><select id="qcls">${Object.keys(QP_ENTRY).map((c) => `<option>${c}</option>`).join('')}</select></div>
      <div><label>Candidate</label><select id="qcand"><option value="">— type a name instead —</option>${active.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.position ? ' · ' + esc(c.position) : ''}</option>`).join('')}</select><input id="qname" placeholder="Name (if not in the list)" style="margin-top:6px"></div>
      <div><label>Date</label><input type="date" id="qdate" value="${todayIso()}"></div>
      <div><label>Campus</label><select id="qcamp"><option value="SMART">Smart Campus, Madhavaram</option><option value="STAR">Star Campus, Villivakkam</option></select></div>
      <div><label>Time (minutes)</label><input type="number" id="qmin" min="10" value="60"></div>
    </div>
    <p class="small muted" id="qplan" style="margin:8px 0 0"></p>
    <button class="btn" id="qgo" style="margin-top:10px">Pick the questions</button>
    <div id="qdraft"></div></div>
  <div class="card" data-fold data-key="qp-list"><h2>Papers made <span class="pill">${papers.length}</span></h2><div class="list">${papers.slice(0, 60).map((p) => `<div class="item"><div class="grow"><b>${esc(p.id)}</b> · ${esc(p.for || '')}${p.candidate ? ' · ' + esc(p.candidate) : ''}<div class="small muted">${esc(dmy(p.date || p.created || ''))} · ${esc(String(p.total || ''))} marks · ${esc(String(p.minutes || ''))} min · ${esc(p.by || '')}</div></div>
      <div class="row" style="gap:6px">${p.questionIds ? `<button class="btn ghost small" data-pp="${esc(p.id)}">Paper</button><button class="btn ghost small" data-pk="${esc(p.id)}">Answer key</button>` : ''}${p.paperUrl ? `<a class="btn ghost small" target="_blank" rel="noopener" href="${esc(p.paperUrl)}">Old PDF</a>` : ''}</div></div>`).join('') || '<p class="muted">No papers yet.</p>'}</div></div>
  <div class="card" data-fold data-key="qp-bank"><h2>Question bank <span class="pill">${bank.length}</span></h2>
    <div class="row" style="gap:8px;flex-wrap:wrap"><select id="bl" style="width:auto"><option value="">All levels</option>${[...new Set(bank.map((q) => q.level))].sort().map((l) => `<option>${esc(l)}</option>`).join('')}</select>
      <select id="bs" style="width:auto"><option value="">All subjects</option>${[...new Set(bank.map((q) => q.subject))].sort().map((s) => `<option>${esc(s)}</option>`).join('')}</select>
      <select id="bt" style="width:auto"><option value="">All types</option>${Object.keys(QP_TYPE_NAME).map((t) => `<option value="${t}">${QP_TYPE_NAME[t]}</option>`).join('')}</select>
      <input id="bq" placeholder="Search words" style="width:200px"><button class="btn ghost small" id="badd">+ Add a question</button></div>
    <div id="bout" style="margin-top:10px"></div></div>`;
  foldCards(pane);
  const kindSel = () => {
    const staff = $('#qk').value === 'Staff';
    $('#qposw').style.display = staff ? '' : 'none'; $('#qclsw').style.display = staff ? 'none' : '';
    const sec = qpSections();
    $('#qmin').value = staff ? QP_POSITIONS[$('#qpos').value].minutes : QP_LEVEL_PLAN[QP_ENTRY[$('#qcls').value]][1];
    $('#qplan').innerHTML = sec.map(([s, m]) => { const have = bank.filter((q) => q.level === qpLevel() && q.subject === s); return `${esc(s)}: <b>${m}</b> marks <span class="muted">(${have.length} questions in the bank)</span>`; }).join(' · ') +
      (staff ? '' : '<br>This is the written part of the Student Interaction – it is not an entrance test and does not decide admission.');
  };
  const qpLevel = () => ($('#qk').value === 'Staff' ? 'STAFF' : QP_ENTRY[$('#qcls').value]);
  const qpSections = () => {
    if ($('#qk').value === 'Staff') return QP_POSITIONS[$('#qpos').value].sections;
    const lv = qpLevel(), subs = [...new Set(bank.filter((q) => q.level === lv).map((q) => q.subject))], total = QP_LEVEL_PLAN[lv][0];
    const per = Math.floor(total / Math.max(1, subs.length));
    return subs.map((s, i) => [s, i === subs.length - 1 ? total - per * (subs.length - 1) : per]);
  };
  ['#qk', '#qpos', '#qcls'].forEach((s) => ($(s).onchange = kindSel));
  $('#qcand').onchange = () => { const c = cands.find((x) => x.id === $('#qcand').value); if (c && c.position) { const p = Object.keys(QP_POSITIONS).find((k) => k.toLowerCase() === String(c.position).toLowerCase()); if (p) { $('#qpos').value = p; kindSel(); } } };
  kindSel();
  // ---- draft ----
  let draft = null;
  const drawDraft = () => {
    const tot = draft.sections.reduce((a, s) => a + qpSum(s.items), 0);
    $('#qdraft').innerHTML = `<div class="note" style="margin-top:12px"><b>${esc(draft.forWhat)}</b>${draft.candidate ? ' · ' + esc(draft.candidate) : ''} · <b>${tot}</b> marks · ${draft.minutes} min
      <div class="small muted">Change any question with ↻ (another from the same section) or ✕ (remove). Then save – the paper and its answer key open ready to print or save as PDF.</div></div>
      <div style="margin-top:10px" class="small"><button class="linkbtn small" id="qopen" style="display:inline-block;width:auto">Open all sections</button> &nbsp;·&nbsp; <button class="linkbtn small" id="qshut" style="display:inline-block;width:auto">Close all</button></div>
      ${draft.sections.map((s, si) => `<details class="qsec" data-si="${si}" ${draft.open.has(si) ? 'open' : ''}><summary>Section ${'ABCDEFG'[si]} · ${esc(s.subject)} <span class="small muted">${s.items.length} question${s.items.length === 1 ? '' : 's'} · ${qpSum(s.items)} of ${s.target} marks</span>${qpSum(s.items) !== s.target ? ' <span class="pill y">check marks</span>' : ''}</summary>
        ${s.items.map((q, qi) => `<div class="qrow"><div class="small" style="flex:1;min-width:0"><b>${qi + 1}.</b> ${esc(q.question)} <span class="muted">· ${esc(QP_TYPE_NAME[q.type] || q.type)} · ${q.marks} mark${q.marks === 1 ? '' : 's'} · ${esc(q.difficulty || '')}</span></div>
          <div style="display:flex;gap:4px;flex:none"><button class="btn ghost small" data-sw="${si}:${qi}" title="Another question">↻</button><button class="btn ghost small" data-rm="${si}:${qi}" title="Remove">✕</button></div></div>`).join('') || '<p class="muted small">No questions in the bank for this section yet.</p>'}
        <button class="linkbtn small" data-more="${si}">+ Add one more question here</button></details>`).join('')}
      <div class="row" style="margin-top:14px;gap:8px"><button class="btn" id="qsave">Save paper and open it</button><button class="btn ghost" id="qagain">Pick again</button></div>`;
    $$('#qdraft details.qsec').forEach((d) => d.addEventListener('toggle', () => { const i = Number(d.dataset.si); d.open ? draft.open.add(i) : draft.open.delete(i); }));
    $('#qopen').onclick = () => $$('#qdraft details.qsec').forEach((d) => (d.open = true));
    $('#qshut').onclick = () => $$('#qdraft details.qsec').forEach((d) => (d.open = false));
    $$('[data-sw]').forEach((b) => (b.onclick = () => { const [si, qi] = b.dataset.sw.split(':').map(Number), s = draft.sections[si], old = s.items[qi];
      const inUse = new Set(draft.sections.flatMap((x) => x.items.map((q) => q.id)));
      const alt = s.pool.filter((q) => !inUse.has(q.id) && q.type === old.type && q.marks === old.marks); const alt2 = alt.length ? alt : s.pool.filter((q) => !inUse.has(q.id) && q.marks <= old.marks);
      if (!alt2.length) return toast('No other question of this kind in the bank.'); s.items[qi] = alt2[Math.floor(Math.random() * alt2.length)]; s.items = qpSort(s.items); drawDraft(); }));
    $$('[data-rm]').forEach((b) => (b.onclick = () => { const [si, qi] = b.dataset.rm.split(':').map(Number); draft.sections[si].items.splice(qi, 1); drawDraft(); }));
    $$('[data-more]').forEach((b) => (b.onclick = () => { const s = draft.sections[Number(b.dataset.more)], inUse = new Set(draft.sections.flatMap((x) => x.items.map((q) => q.id)));
      const left = s.pool.filter((q) => !inUse.has(q.id)); if (!left.length) return toast('No more questions in this section.'); s.items = qpSort([...s.items, left[Math.floor(Math.random() * left.length)]]); drawDraft(); }));
    $('#qagain').onclick = () => $('#qgo').click();
    $('#qsave').onclick = () => busy($('#qsave'), async () => {
      try {
        const n = papers.reduce((m, p) => Math.max(m, Number((/QP-(\d+)/.exec(p.id) || [])[1] || 0)), 0) + 1, id = 'QP-' + String(n).padStart(4, '0');
        const all = draft.sections.flatMap((s) => s.items), cand = cands.find((c) => c.id === draft.candId);
        const rec = { created: todayIso(), date: draft.date, by: S.profile.name || '', kind: draft.kind, for: draft.forWhat, candidate: draft.candidate, candidateId: draft.candId || '', campus: draft.campus,
          subjects: draft.sections.map((s) => s.subject).join(', '), sections: draft.sections.map((s) => ({ subject: s.subject, ids: s.items.map((q) => q.id) })), questionIds: all.map((q) => q.id),
          total: qpSum(all), minutes: draft.minutes, status: 'Active', at: serverTimestamp() };
        await setDoc(doc(db, 'papers', id), rec);
        const b = writeBatch(db); all.forEach((q) => b.update(doc(db, 'questions', q.id), { used: (q.used || 0) + 1 })); await b.commit(); all.forEach((q) => (q.used = (q.used || 0) + 1));
        if (cand && draft.kind === 'Staff') { try { await updateDoc(doc(db, 'candidates', cand.id), { r1Paper: id, updated: serverTimestamp() }); } catch (e) { /* ignore */ } }
        papers.unshift({ id, ...rec });
        qpPrint({ id, ...rec }, draft.sections, false);
        toast(`${id} saved. Use "Answer key" below for the marking key.`);
        $('#qdraft').innerHTML = `<div class="note" style="margin-top:12px"><b>${id} saved.</b> <button class="btn small" id="qp1">Print paper</button> <button class="btn ghost small" id="qk1">Print answer key</button></div>`;
        $('#qp1').onclick = () => qpPrint({ id, ...rec }, draft.sections, false); $('#qk1').onclick = () => qpPrint({ id, ...rec }, draft.sections, true);
      } catch (e) { toast(niceError(e)); }
    });
  };
  $('#qgo').onclick = () => {
    const lv = qpLevel(), cand = cands.find((c) => c.id === $('#qcand').value);
    const name = (cand ? cand.name : $('#qname').value.trim());
    const seen = new Set(cand ? papers.filter((p) => p.candidateId === cand.id || (p.candidate && p.candidate === cand.name)).flatMap((p) => p.questionIds || []) : []);
    draft = { open: new Set(), kind: $('#qk').value, forWhat: $('#qk').value === 'Staff' ? $('#qpos').value : $('#qcls').value, candidate: name, candId: cand ? cand.id : '', date: $('#qdate').value || todayIso(), campus: $('#qcamp').value, minutes: Number($('#qmin').value) || 60,
      sections: qpSections().map(([subject, target]) => { const pool = bank.filter((q) => q.level === lv && q.subject === subject && !['Rubric', 'Prompt'].includes(q.type)); return { subject, target, pool, items: qpPick(pool, target, seen) }; }) };
    drawDraft();
  };
  // ---- reprint saved papers ----
  const reprint = (id, key) => { const p = papers.find((x) => x.id === id), byId = Object.fromEntries(bank.map((q) => [q.id, q]));
    const secs = p.sections ? p.sections.map((s) => ({ subject: s.subject, items: qpSort(s.ids.map((i) => byId[i]).filter(Boolean)) }))
      : Object.values((p.questionIds || []).map((i) => byId[i]).filter(Boolean).reduce((m, q) => ((m[q.subject] = m[q.subject] || { subject: q.subject, items: [] }).items.push(q), m), {})).map((s) => ({ ...s, items: qpSort(s.items) }));
    qpPrint(p, secs, key); };
  $$('[data-pp]').forEach((b) => (b.onclick = () => reprint(b.dataset.pp, false)));
  $$('[data-pk]').forEach((b) => (b.onclick = () => reprint(b.dataset.pk, true)));
  // ---- bank browser ----
  const drawBank = () => {
    const l = $('#bl').value, s = $('#bs').value, t = $('#bt').value, w = $('#bq').value.trim().toLowerCase();
    const list = bank.filter((q) => (!l || q.level === l) && (!s || q.subject === s) && (!t || q.type === t) && (!w || (q.question + ' ' + (q.topic || '')).toLowerCase().includes(w)));
    $('#bout').innerHTML = `<p class="small muted">${list.length} questions${list.length > 100 ? ' – showing the first 100; narrow it with the filters' : ''}</p>` + list.slice(0, 100).map((q) => `<div class="item" style="align-items:flex-start"><div class="grow small"><b>${esc(q.id)}</b> · ${esc(q.level)} · ${esc(q.subject)}${q.topic ? ' · ' + esc(q.topic) : ''} · ${esc(QP_TYPE_NAME[q.type] || q.type)} · ${q.marks} m · ${esc(q.difficulty || '')} · used ${q.used || 0}<div style="margin-top:3px">${esc(q.question)}</div>${q.options.length ? `<div class="muted">${q.options.map((o, i) => '(' + 'abcd'[i] + ') ' + esc(o)).join('  ')}</div>` : ''}<div class="muted">Answer: ${esc(q.answer || '')}</div></div><button class="btn ghost small" data-qe="${esc(q.id)}">Edit</button></div>`).join('');
    $$('[data-qe]').forEach((b) => (b.onclick = () => qpEdit(bank.find((q) => q.id === b.dataset.qe), drawBank)));
  };
  ['#bl', '#bs', '#bt'].forEach((x) => ($(x).onchange = drawBank)); $('#bq').oninput = drawBank;
  $('#badd').onclick = () => qpEdit({ level: $('#bl').value || 'STAFF', subject: $('#bs').value || '', type: $('#bt').value || 'MCQ', marks: 1, difficulty: 'Medium', options: [], question: '', answer: '', topic: '' }, drawBank);
  drawBank();
}

function qpEdit(q, redraw) {
  const isNew = !q.id;
  const m = modalBox(isNew ? 'Add a question' : 'Edit ' + q.id, `<div class="grid2">
    <div><label>Level</label><input id="ql" value="${esc(q.level)}" placeholder="STAFF, G5, UKG…"></div><div><label>Subject / bank section</label><input id="qs" value="${esc(q.subject)}"></div>
    <div><label>Topic</label><input id="qt" value="${esc(q.topic || '')}"></div><div><label>Type</label><select id="qy">${Object.keys(QP_TYPE_NAME).map((t) => `<option value="${t}" ${t === q.type ? 'selected' : ''}>${QP_TYPE_NAME[t]}</option>`).join('')}</select></div>
    <div><label>Marks</label><input id="qm" type="number" min="0.5" step="0.5" value="${esc(q.marks)}"></div><div><label>Difficulty</label><select id="qd">${['Easy', 'Medium', 'Hard'].map((d) => `<option ${d === q.difficulty ? 'selected' : ''}>${d}</option>`).join('')}</select></div></div>
    <label>Question</label><textarea id="qq" rows="3">${esc(q.question)}</textarea>
    <label>Options (multiple choice only – one per line)</label><textarea id="qo" rows="3">${esc((q.options || []).join('\n'))}</textarea>
    <label>Answer / points to look for</label><textarea id="qa" rows="2">${esc(q.answer || '')}</textarea>
    <div class="row" style="margin-top:10px;gap:8px"><button class="btn" id="qsv">Save</button>${isNew ? '' : '<button class="btn ghost" id="qoff">Stop using this question</button>'}</div>`);
  $('#qsv', m).onclick = () => busy($('#qsv', m), async () => {
    const v = { level: $('#ql', m).value.trim(), subject: $('#qs', m).value.trim(), topic: $('#qt', m).value.trim(), type: $('#qy', m).value, marks: Number($('#qm', m).value) || 1, difficulty: $('#qd', m).value,
      question: $('#qq', m).value.trim(), options: $('#qo', m).value.split('\n').map((o) => o.trim()).filter(Boolean), answer: $('#qa', m).value.trim(), active: true, updated: serverTimestamp(), updatedBy: S.profile.name || '' };
    if (!v.level || !v.subject || !v.question) return toast('Level, subject and question are needed.');
    if (v.type === 'MCQ' && v.options.length < 2) return toast('Add at least two options.');
    try {
      let id = q.id;
      if (isNew) { const n = S.qbank.reduce((mx, x) => Math.max(mx, Number((/Q(\d+)/.exec(x.id) || [])[1] || 0)), 0) + 1; id = 'Q' + String(n).padStart(4, '0'); v.used = 0; v.addedBy = S.profile.name || ''; }
      await setDoc(doc(db, 'questions', id), v, { merge: true });
      if (isNew) S.qbank.push({ ...v, id }); else Object.assign(q, v);
      m.remove(); toast('Saved.'); redraw();
    } catch (e) { toast(niceError(e)); }
  });
  if ($('#qoff', m)) $('#qoff', m).onclick = () => busy($('#qoff', m), async () => { try { await updateDoc(doc(db, 'questions', q.id), { active: false }); S.qbank = S.qbank.filter((x) => x.id !== q.id); m.remove(); toast('That question will not be used again.'); redraw(); } catch (e) { toast(niceError(e)); } });
}

// Printable A4 paper (or answer key). The browser's Print → "Save as PDF" makes the PDF.
function qpPrint(p, sections, key) {
  const w = inAppWin(); if (!w) return toast('Please allow pop-ups for this site.');
  const staff = p.kind === 'Staff', camp = p.campus === 'STAR' ? 'Star Campus, Villivakkam' : 'Smart Campus, Madhavaram';
  const title = staff ? 'Staff Recruitment · Written Test (Round 1)' : 'Student Interaction · Written activity';
  const total = sections.reduce((a, s) => a + qpSum(s.items), 0); let n = 0;
  const space = (q) => q.type === 'MCQ' ? '' : q.type === 'Fill' ? '' : q.type === 'Short' ? '<div class="ln"></div>'.repeat(q.marks <= 1 ? 1 : q.marks === 2 ? 3 : Math.min(8, q.marks + 2)) : q.type === 'Long' ? '<div class="ln"></div>'.repeat(Math.min(14, Math.max(6, Math.round(q.marks * 1.8)))) : q.type === 'Activity' ? '<div class="box"></div>' : '';
  const body = sections.map((s, si) => `<div class="sec">Section ${'ABCDEFG'[si]} – ${esc(s.subject)} <span>(${qpSum(s.items)} marks)</span></div>` + s.items.map((q) => { n++;
    const opts = q.type === 'MCQ' ? `<div class="opts">${q.options.map((o, i) => `<span>(${'abcd'[i]}) ${esc(o)}</span>`).join('')}</div>` : '';
    return `<div class="q"><div class="qh"><b>${n}.</b><div class="qt">${esc(q.question)}${opts}${key ? `<div class="ans">Answer: ${esc(q.answer || '—')}</div>` : space(q)}</div><div class="mk">[${q.marks}]</div></div></div>`; }).join('')).join('');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(p.id)}${key ? ' answer key' : ''} – ${esc(p.for || '')}</title><style>
    @page{size:A4;margin:14mm}body{font-family:Arial,sans-serif;color:#1c2333;font-size:12.5px;margin:0}
    .bar{position:sticky;top:0;background:#fff;padding:8px 0;border-bottom:1px solid #ddd;margin-bottom:10px}.bar button{background:#24336A;color:#fff;border:0;border-radius:8px;padding:9px 14px;cursor:pointer;font-weight:bold}
    .hd{text-align:center;border-bottom:2px solid #24336A;padding-bottom:6px}.hd h1{margin:0;color:#24336A;font-size:20px}.hd .s{font-size:11px;color:#555}.hd h2{margin:6px 0 0;font-size:15px}
    table.info{width:100%;border-collapse:collapse;margin:10px 0}table.info td{border:1px solid #c9cfdb;padding:5px 8px;font-size:12px}
    .ins{border:1px solid #c9cfdb;padding:6px 10px;margin-bottom:8px;font-size:11.5px}.ins b{color:#24336A}
    .sec{background:#EEF1F7;font-weight:bold;color:#24336A;padding:6px 8px;margin:14px 0 6px}.sec span{font-weight:normal;color:#555}
    .q{break-inside:avoid;margin:8px 0}.qh{display:flex;gap:8px}.qt{flex:1}.mk{white-space:nowrap;color:#555}
    .opts{display:flex;flex-wrap:wrap;gap:6px 22px;margin-top:4px}.ln{border-bottom:1px solid #9aa1b6;height:22px}.box{border:1px solid #9aa1b6;height:110px;margin-top:6px}
    .ans{margin-top:4px;color:#1F7A45;font-weight:bold}.ft{margin-top:20px;border-top:1px solid #ddd;padding-top:6px;font-size:10px;color:#777;text-align:center}
    @media print{.bar{display:none}}</style></head><body>
    <div class="bar"><button onclick="window.print()">Print / Save as PDF</button></div>
    <div class="hd"><h1>ELITE GLOBAL SCHOOL</h1><div class="s">${esc(camp)}${p.campus === 'STAR' ? ' · Recognised by the Govt. of Tamil Nadu : 1753/A4/2012' : ' · CBSE curriculum'}</div><h2>${esc(title)}${key ? ' – ANSWER KEY' : ''}</h2></div>
    <table class="info"><tr><td><b>${staff ? 'Post' : 'Class applied for'}:</b> ${esc(p.for || '')}</td><td><b>Paper No.:</b> ${esc(p.id)}</td></tr>
      <tr><td><b>Name:</b> ${esc(p.candidate || '')}</td><td><b>Date:</b> ${esc(dmy(p.date || p.created || todayIso()))}</td></tr>
      <tr><td><b>Time:</b> ${esc(String(p.minutes || ''))} minutes</td><td><b>Maximum marks:</b> ${total}</td></tr></table>
    <div class="ins"><b>${key ? 'Notes for the examiner' : 'Instructions'}</b><br>${key ? '1. Award the marks shown against each question; give part marks for partly correct answers.<br>2. For short and long answers, accept any correct wording or method.'
      : staff ? `1. This paper has ${n} questions in ${sections.length} sections. All questions are compulsory.<br>2. Marks for each question are shown on the right.<br>3. Write your answers in the space given. Show working for numerical questions.<br>4. Mobile phones are not allowed in the examination room.`
      : `1. Read every question carefully. For multiple-choice questions, tick (✓) the correct answer.<br>2. Write neatly in the space given.<br>3. This activity helps us know your child better – it is not an entrance test and does not decide admission.`}</div>
    ${body}
    ${key ? '' : `<table class="info" style="margin-top:18px"><tr><td><b>For office use – marks obtained:</b> ______ / ${total}</td><td><b>Checked by:</b></td></tr></table>`}
    <div class="ft">Elite Global School · ${esc(p.id)} · ${esc(p.for || '')}</div></body></html>`);
  w.document.close();
}

// ---------- Interaction Slot plan (17 Dec 2026) ----------
// Mon Smart · Tue Star · Wed Smart · Thu Star · Fri Smart · Sat Star (only when opened). No Sundays, no TN public holidays, no closed periods.
// Each day has a level: Normal (3 families), Busy (8), Very busy (children write together; families meet one after another).
// Heavier levels open only when the approvers (Vice Principal and Principal) approve. The server asks them by email 2 days ahead at 6 pm.
const TN_HOLIDAYS = ['2026-12-25', '2027-01-01', '2027-01-15', '2027-01-16', '2027-01-17', '2027-01-22', '2027-01-26', '2027-03-10', '2027-03-26', '2027-04-07', '2027-04-14', '2027-04-19', '2027-05-01', '2027-05-17', '2027-06-15', '2027-08-15', '2027-08-25', '2027-09-04', '2027-10-02', '2027-10-08', '2027-10-09', '2027-10-28', '2027-12-25'];
const SLOT_LEVELS = ['normal', 'busy', 'group'];
const SLOT_PLAN_DEFAULT = {
  start: '2026-12-21',
  days: { 1: 'SMART', 2: 'STAR', 3: 'SMART', 4: 'STAR', 5: 'SMART', 6: 'STAR' },
  satOnRequest: true,                                  // Saturdays open only when approved
  closed: [{ from: '2026-12-25', to: '2027-01-03', why: 'Break – Vice Principal away' }],
  holidays: TN_HOLIDAYS,
  levels: {
    normal: { name: 'Normal', times: ['09:00', '09:30', '10:00'], cap: 1 },
    busy: { name: 'Busy', times: ['09:00', '09:20', '09:40', '10:00', '10:20', '10:40', '13:00', '13:20'], cap: 1 },
    group: { name: 'Very busy – children write together', times: ['09:00'], cap: 12 },
  },
  steps: [['Written activity', 45], ['Paper checked by the teacher', 15], ['Vice Principal', 20], ['Principal', 20], ['Admission office', 20]],
  dayLevel: {},                                        // 'yyyy-mm-dd' → 'normal' | 'busy' | 'group' | 'off'
  approvers: [],                                       // [{ uid, name, email }]
  waitLimit: 10,                                       // families waiting to book before asking for more slots
  daysAhead: 21,                                       // how far ahead parents can book
};
const slotPlan = () => { const p = { ...SLOT_PLAN_DEFAULT, ...(S.slotPlan || {}) }; p.levels = { ...SLOT_PLAN_DEFAULT.levels, ...(p.levels || {}) }; return p; };
const addDaysIso = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const wdayOf = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay();
const hm2min = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const min2t12 = (n) => { let h = Math.floor(n / 60), m = n % 60; const ap = h < 12 ? 'am' : 'pm'; h = h % 12 || 12; return `${h}:${String(m).padStart(2, '0')} ${ap}`; };
const stayMins = (p) => p.steps.reduce((a, s) => a + Number(s[1] || 0), 0);
// Which campus (if any) holds slots on this date, and why not
function slotDay(iso, p = slotPlan()) {
  if (iso < p.start) return { campus: '', why: 'Before the start date' };
  const w = wdayOf(iso);
  if (w === 0) return { campus: '', why: 'Sunday' };
  if ((p.holidays || []).includes(iso)) return { campus: '', why: 'Public holiday' };
  const cl = (p.closed || []).find((c) => iso >= c.from && iso <= c.to);
  if (cl) return { campus: '', why: cl.why || 'Closed' };
  const campus = p.days[w] || '';
  if (!campus) return { campus: '', why: 'No slots this weekday' };
  let level = p.dayLevel[iso] || (w === 6 && p.satOnRequest ? 'off' : 'normal');
  if (level === 'off') return { campus, level: 'off', why: w === 6 ? 'Saturday – opens only when approved' : 'Closed for this day' };
  return { campus, level };
}
// Slots made from the plan for one campus between two dates
function planSlots(campus, from, to, p = slotPlan()) {
  const out = [];
  for (let d = from; d <= to; d = addDaysIso(d, 1)) {
    const day = slotDay(d, p);
    if (day.campus !== campus || !day.level || day.level === 'off') continue;
    const L = p.levels[day.level]; if (!L) continue;
    L.times.forEach((t) => {
      const a = hm2min(t);
      out.push({ id: `${campus}_${d}_${t.replace(':', '')}`, date: d, arrive: t, level: day.level, cap: Number(L.cap) || 1,
        time: `Arrive ${min2t12(a)} · until about ${min2t12(a + stayMins(p) + (day.level === 'group' ? 40 : 0))}` });
    });
  }
  return out;
}
// Everything a parent can book: the plan's slots plus any one-off slots added by hand in Settings
function allSlots(campus, from, to) {
  const extra = ((S.slots || {})[campus] || []).filter((x) => x.date >= from && x.date <= to);
  const ids = new Set(extra.map((x) => x.id));
  return [...planSlots(campus, from, to).filter((x) => !ids.has(x.id)), ...extra].sort((a, b) => (a.date + (a.arrive || a.time)).localeCompare(b.date + (b.arrive || b.time)));
}
// Each family's timetable for the day: written activity, then the Vice Principal, Principal and office one family after another
function daySchedule(list, p = slotPlan()) {
  const st = p.steps, write = Number(st[0][1]) + Number(st[1][1]);
  let free = 0;
  return list.slice().sort((a, b) => (a.slot.arrive || '').localeCompare(b.slot.arrive || '') || String(a.slot.at || '').localeCompare(String(b.slot.at || ''))).map((s) => {
    const arrive = hm2min(s.slot.arrive || (/(\d{1,2}):(\d{2})\s*(am|pm)/i.exec(s.slot.time || '') ? (() => { const m = /(\d{1,2}):(\d{2})\s*(am|pm)/i.exec(s.slot.time); let h = Number(m[1]) % 12; if (/pm/i.test(m[3])) h += 12; return `${h}:${m[2]}`; })() : '09:00'));
    const meet = Math.max(arrive + write, free);
    const vp = [meet, meet + Number(st[2][1])], pr = [vp[1], vp[1] + Number(st[3][1])], of = [pr[1], pr[1] + Number(st[4][1])];
    free = vp[1];
    return { s, arrive, write: [arrive, arrive + Number(st[0][1])], vp, pr, of };
  });
}

async function loadSlotPlan() { try { const d = await getDoc(doc(db, 'settings', 'slotPlan')); S.slotPlan = d.exists() ? d.data() : {}; } catch (e) { S.slotPlan = S.slotPlan || {}; } }

// ---------- Staff page: Interaction Slots ----------
async function paneSlots() {
  const pane = $('#pane'); pane.innerHTML = '<p class="muted">Loading…</p>';
  await loadSlotPlan();
  const p = slotPlan(), isAdm = myRole() === 'admin', me = auth.currentUser?.uid;
  const [studs, cntSnap, reqSnap] = await Promise.all([loadStudents(), getDocs(collection(db, 'slotCounts')).catch(() => ({ docs: [] })), getDocs(collection(db, 'slotRequests')).catch(() => ({ docs: [] }))]);
  const counts = {}; cntSnap.docs.forEach((d) => (counts[d.id] = d.data().n || 0));
  const reqs = reqSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.status === 'pending' && r.date >= todayIso()).sort((a, b) => a.date.localeCompare(b.date));
  const td = todayIso(), to = addDaysIso(td, p.daysAhead);
  const camps = myCampus() === 'BOTH' ? ['SMART', 'STAR'] : [myCampus()];
  const live = studs.filter((s) => !s.existing && !['Withdrawn', 'Not offered'].includes(s.status));
  const demand = camps.map((c) => {
    const waiting = live.filter((s) => s.campus === c && s.status === 'Application submitted' && s.appFee).length;
    const sl = allSlots(c, addDaysIso(td, 1), to), free = sl.reduce((a, x) => a + Math.max(0, x.cap - (counts[x.id] || 0)), 0);
    const nf = sl.find((x) => (counts[x.id] || 0) < x.cap);
    const days = nf ? Math.round((Date.parse(nf.date) - Date.parse(td)) / 864e5) : null;
    const hot = waiting > free || waiting >= p.waitLimit || (days !== null && days > 5);
    return { c, waiting, free, nf, days, hot };
  });
  const lvlName = (l) => (l === 'off' ? 'Closed' : p.levels[l]?.name || l);
  // calendar of the coming days
  const cal = [];
  for (let d = td; d <= to; d = addDaysIso(d, 1)) {
    const day = slotDay(d, p);
    if (!day.campus || !camps.includes(day.campus)) { if (day.why && !['Sunday', 'Before the start date', 'No slots this weekday'].includes(day.why) && wdayOf(d) !== 0) cal.push({ d, day }); continue; }
    const sl = allSlots(day.campus, d, d), booked = live.filter((s) => s.slot?.date === d && s.campus === day.campus && s.status !== 'Application submitted').length;
    cal.push({ d, day, places: sl.reduce((a, x) => a + x.cap, 0), booked });
  }
  pane.innerHTML = `
  <div class="card"><h2>${esc(N('slot'))}s – demand</h2><div class="kpis">${demand.map((x) => `<div class="kpi ${x.hot ? 'hot' : ''}" style="${x.hot ? 'border-color:#E0A0A0;background:#FDF0EF' : ''}"><div class="small muted">${campusName(x.c)}</div>
    <b style="font-size:26px">${x.waiting}</b><div class="small">waiting to book (₹500 paid)</div><div class="small">${x.free} places free in the next ${p.daysAhead} days</div>
    <div class="small">${x.nf ? `Next free: <span style="font-weight:700">${esc(dmy(x.nf.date))}</span>${x.days !== null ? ` (${x.days} day${x.days === 1 ? '' : 's'} away)` : ''}` : '<b>No free places</b>'}</div>
    ${x.hot ? `<div class="small" style="color:#B3261E;margin-top:4px"><span style="font-weight:700">More slots needed</span> – the app will ask ${p.approvers.length ? esc(p.approvers.map((a) => a.name).join(' and ')) : 'the approvers'} to approve a busier day.</div>` : '<div class="small" style="color:#1F7A45;margin-top:4px">Enough slots</div>'}</div>`).join('')}</div></div>
  ${reqs.length ? `<div class="card" data-fold="open"><h2>Waiting for approval <span class="pill y">${reqs.length}</span></h2><div class="list">${reqs.map((r) => { const done = r.approvals || {}; return `<div class="item"><div class="grow"><b>${esc(dmy(r.date))}</b> · ${campusName(r.campus)} → <b>${esc(lvlName(r.level))}</b>
      <div class="small muted">${esc(r.reason || '')}</div><div class="small">Approved by: ${Object.values(done).length ? esc(Object.values(done).join(', ')) : 'nobody yet'}${p.approvers.length ? ` · needs ${esc(p.approvers.map((a) => a.name).join(' and '))}` : ''}</div></div>
      ${isAdm && (!p.approvers.length || p.approvers.some((a) => a.uid === me)) && !done[me] ? `<div class="row" style="gap:6px"><select data-rl="${esc(r.id)}" style="width:auto">${SLOT_LEVELS.map((l) => `<option value="${l}" ${l === r.level ? 'selected' : ''}>${esc(lvlName(l))}</option>`).join('')}</select><button class="btn small" data-ok="${esc(r.id)}">Approve</button><button class="btn ghost small" data-no="${esc(r.id)}">Not this day</button></div>` : ''}</div>`; }).join('')}</div></div>` : ''}
  <div class="card" data-fold="open"><h2>Coming days</h2><div class="scroll"><table><tr><th>Date</th><th>Campus</th><th>Level</th><th>Booked</th><th></th></tr>
    ${cal.map(({ d, day, places, booked }) => `<tr><td class="nowrap">${esc(dmy(d))}</td><td>${day.campus ? campusShort(day.campus) : ''}</td>
      <td>${day.level && day.level !== 'off' ? (isAdm ? `<select data-dl="${d}" style="width:auto">${[...SLOT_LEVELS, 'off'].map((l) => `<option value="${l}" ${l === day.level ? 'selected' : ''}>${esc(lvlName(l))}</option>`).join('')}</select>` : esc(lvlName(day.level))) : `<span class="muted">${esc(day.why || 'Closed')}</span>${isAdm && day.campus ? ` <button class="linkbtn" data-open1="${d}">Open this day</button>` : ''}`}</td>
      <td>${places ? `${booked} of ${places}` : ''}</td><td>${booked ? `<button class="btn ghost small" data-sheet="${d}|${day.campus}">Day sheet</button>` : ''}</td></tr>`).join('')}</table></div>
    <p class="small muted" style="margin:8px 0 0">${isAdm ? 'Changing a level here opens it straight away (you are approving it yourself). ' : ''}A day already booked keeps its booked families even if the level is lowered.</p></div>
  ${(() => { const cx = studs.filter((x) => x.slotCancelled && campusOk(x.campus)).sort((a, b) => String(b.slotCancelled.at).localeCompare(String(a.slotCancelled.at)));
    if (!cx.length) return '';
    const tally = {}; cx.forEach((x) => { const r = x.slotCancelled.reason || 'Not given'; tally[r] = (tally[r] || 0) + 1; });
    return `<div class="card" data-fold data-key="slot-cx"><h2>Cancelled by parents <span class="pill">${cx.length}</span></h2>
      <p class="small" style="margin:0 0 8px">${Object.entries(tally).sort((a, b) => b[1] - a[1]).map(([r, n]) => `<span class="pill" style="margin:0 6px 6px 0">${esc(r)} · ${n}</span>`).join('')}</p>
      <div class="scroll"><table><tr><th>Cancelled on</th><th>Child</th><th>Parent</th><th>Slot that was cancelled</th><th>Reason</th><th>Now</th></tr>
      ${cx.map((x) => `<tr><td class="nowrap">${esc(fmtDate(x.slotCancelled.at))}</td><td><b>${esc(x.name)}</b><br><span class="small muted">${esc(x.grade || '')} · ${esc(campusShort(x.campus))}</span></td><td>${esc(x.parentName || '')}<br><span class="small">${esc(x.parentMobile || '')}</span></td>
        <td class="nowrap">${esc(dmy(x.slotCancelled.date))}, ${esc(x.slotCancelled.time || '')}</td><td>${esc(x.slotCancelled.reason || '')}${x.slotCancelled.note ? `<br><span class="small muted">“${esc(x.slotCancelled.note)}”</span>` : ''}</td>
        <td>${x.slot ? `Re-booked ${esc(dmy(x.slot.date))}` : '<span class="pill y">No new slot yet</span>'}</td></tr>`).join('')}</table></div></div>`; })()}
  ${isAdm ? planSettingsHtml(p) : ''}`;
  foldCards(pane);
  const savePlan = async (ch) => { const v = { ...(S.slotPlan || {}), ...ch }; await setDoc(doc(db, 'settings', 'slotPlan'), v); S.slotPlan = v; };
  const openDay = async (date, campus, level) => {
    await savePlan({ dayLevel: { ...(p.dayLevel || {}), [date]: level } });
    if (level !== 'off') callScript({ action: 'slotsOpen', campus, date }).then((r) => r.sent && toast(`${r.sent} waiting famil${r.sent === 1 ? 'y' : 'ies'} told that slots are open.`)).catch(() => {});
  };
  $$('[data-dl]').forEach((s) => (s.onchange = () => busy(s, async () => { try { await openDay(s.dataset.dl, slotDay(s.dataset.dl, p).campus, s.value); toast('Saved.'); paneSlots(); } catch (e) { toast(niceError(e)); } })));
  $$('[data-open1]').forEach((b) => (b.onclick = () => busy(b, async () => { try { await openDay(b.dataset.open1, slotDay(b.dataset.open1, p).campus, 'normal'); toast('Day opened.'); paneSlots(); } catch (e) { toast(niceError(e)); } })));
  $$('[data-sheet]').forEach((b) => (b.onclick = () => { const [d, c] = b.dataset.sheet.split('|'); printDaySheet(d, c, live.filter((s) => s.slot?.date === d && s.campus === c && s.status !== 'Application submitted'), p); }));
  $$('[data-no]').forEach((b) => (b.onclick = () => busy(b, async () => { try { await updateDoc(doc(db, 'slotRequests', b.dataset.no), { status: 'declined', by: S.profile.name || '', at: serverTimestamp() }); toast('Noted – that day stays as it is.'); paneSlots(); } catch (e) { toast(niceError(e)); } })));
  $$('[data-ok]').forEach((b) => (b.onclick = () => busy(b, async () => {
    const r = reqs.find((x) => x.id === b.dataset.ok), level = $(`[data-rl="${r.id}"]`).value;
    try {
      const approvals = { ...(r.approvals || {}), [me]: S.profile.name || 'Approver' };
      const all = !p.approvers.length || p.approvers.every((a) => approvals[a.uid]);
      await updateDoc(doc(db, 'slotRequests', r.id), { approvals, level, ...(all ? { status: 'approved', at: serverTimestamp() } : {}) });
      if (all) { await openDay(r.date, r.campus, level); toast('Approved – the slots are open and waiting parents are told.'); }
      else toast('Approved. The slots open when the other approver approves too.');
      paneSlots();
    } catch (e) { toast(niceError(e)); }
  })));
  if (isAdm) bindPlanSettings(p, savePlan);
}

function planSettingsHtml(p) {
  const lv = (k) => `<div><label>${esc(p.levels[k].name)} – arrival times (comma separated, 24-hour)</label><input data-lt="${k}" value="${esc(p.levels[k].times.join(', '))}"><label>Families per time</label><input data-lc="${k}" type="number" min="1" value="${esc(p.levels[k].cap)}"></div>`;
  return `<div class="card" data-fold><h2>Slot plan settings <span class="fsum">days, levels, holidays, approvers</span></h2>
    <div class="grid2"><div><label>Start date</label><input type="date" id="pps" value="${esc(p.start)}"></div><div><label>Ask for more slots when this many families are waiting</label><input type="number" id="ppw" min="1" value="${esc(p.waitLimit)}"></div></div>
    <label>Campus by weekday</label><div class="row">${[1, 2, 3, 4, 5, 6].map((w) => `<div><div class="small muted">${WDAY[w]}</div><select data-wd="${w}" style="width:auto">${['', 'SMART', 'STAR'].map((c) => `<option value="${c}" ${p.days[w] === c ? 'selected' : ''}>${c ? campusShort(c) : 'None'}</option>`).join('')}</select></div>`).join('')}</div>
    <label style="margin-top:8px"><input type="checkbox" id="ppsat" ${p.satOnRequest ? 'checked' : ''}> Saturdays open only when approved</label>
    <div class="grid2">${SLOT_LEVELS.map(lv).join('')}</div>
    <label>Closed periods (one per line: from, to, reason – e.g. 2026-12-25, 2027-01-03, Break)</label><textarea id="ppc" rows="3">${esc((p.closed || []).map((c) => `${c.from}, ${c.to}, ${c.why || ''}`).join('\n'))}</textarea>
    <label>Holidays (dates, comma separated)</label><textarea id="pph" rows="3">${esc((p.holidays || []).join(', '))}</textarea>
    <label>Approvers (both must approve a busier day) – choose up to 2</label><div class="row" id="ppa"></div>
    <button class="btn small" id="ppsave" style="margin-top:12px">Save the slot plan</button></div>`;
}
async function bindPlanSettings(p, savePlan) {
  let admins = [];
  try { admins = (await getDocs(query(collection(db, 'users'), where('role', '==', 'admin')))).docs.map((d) => ({ uid: d.id, ...d.data() })); } catch (e) { /* ignore */ }
  const box = $('#ppa'); if (!box) return;
  box.innerHTML = [0, 1].map((i) => `<select data-ap="${i}" style="width:auto"><option value="">—</option>${admins.map((a) => `<option value="${esc(a.uid)}" ${p.approvers[i]?.uid === a.uid ? 'selected' : ''}>${esc(a.name || a.mobile)}</option>`).join('')}</select><input data-ape="${i}" placeholder="Email" style="width:220px" value="${esc(p.approvers[i]?.email || '')}">`).join('');
  $('#ppsave').onclick = () => busy($('#ppsave'), async () => {
    try {
      const days = {}; $$('[data-wd]').forEach((s) => (days[s.dataset.wd] = s.value));
      const levels = {}; SLOT_LEVELS.forEach((k) => { const times = $(`[data-lt="${k}"]`).value.split(/[,\s]+/).filter(Boolean).map((t) => t.padStart(5, '0'));
        if (!times.length || times.some((t) => !/^\d\d:\d\d$/.test(t))) throw new Error(`Check the times for ${p.levels[k].name} (like 09:00, 09:30).`); levels[k] = { ...p.levels[k], times: times.sort(), cap: Number($(`[data-lc="${k}"]`).value) || 1 }; });
      const closed = $('#ppc').value.split('\n').map((l) => l.split(',').map((x) => x.trim())).filter((x) => /^\d{4}-\d\d-\d\d$/.test(x[0]) && /^\d{4}-\d\d-\d\d$/.test(x[1])).map((x) => ({ from: x[0], to: x[1], why: x.slice(2).join(', ') }));
      const holidays = $('#pph').value.split(/[,\s]+/).filter((x) => /^\d{4}-\d\d-\d\d$/.test(x));
      const approvers = [0, 1].map((i) => { const u = $(`[data-ap="${i}"]`).value, a = admins.find((x) => x.uid === u); return a ? { uid: u, name: a.name || a.mobile, email: $(`[data-ape="${i}"]`).value.trim() } : null; }).filter(Boolean);
      await savePlan({ start: $('#pps').value || p.start, waitLimit: Number($('#ppw').value) || 10, days, satOnRequest: $('#ppsat').checked, levels, closed, holidays, approvers });
      toast('Slot plan saved.'); paneSlots();
    } catch (e) { toast(e.message || niceError(e)); }
  });
}

function printDaySheet(date, campus, list, p) {
  const rows = daySchedule(list, p), fm = (r) => `${min2t12(r[0])} – ${min2t12(r[1])}`;
  const w = inAppWin(); if (!w) return toast('Please allow pop-ups for this site.');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Day sheet ${esc(dmy(date))}</title><style>body{font-family:Arial,sans-serif;margin:20px;color:#1c2333}h1{font-size:20px;margin:0}table{border-collapse:collapse;width:100%;margin-top:12px;font-size:13px}th,td{border:1px solid #c9cfdb;padding:6px 8px;text-align:left;vertical-align:top}th{background:#eef1f7}.bar button{background:#24336A;color:#fff;border:0;border-radius:8px;padding:9px 14px;cursor:pointer}@media print{.bar{display:none}}</style></head><body>
    <div class="bar"><button onclick="window.print()">Print</button></div>
    <h1>${esc(N('slot'))}s – ${esc(dmy(date))} · ${esc(campusName(campus))}</h1><p style="margin:4px 0 0;color:#555">${rows.length} famil${rows.length === 1 ? 'y' : 'ies'}. Times worked out by the app; the meeting times follow the order of arrival.</p>
    <table><tr><th>#</th><th>Child · class</th><th>Parent · mobile</th><th>Arrive</th><th>${esc(p.steps[0][0])}</th><th>${esc(p.steps[2][0])}</th><th>${esc(p.steps[3][0])}</th><th>${esc(p.steps[4][0])}</th><th>Notes</th></tr>
    ${rows.map((r, i) => `<tr><td>${i + 1}</td><td><b>${esc(r.s.name)}</b><br>${esc((r.s.application || {}).grade || r.s.grade || '')}${r.s.appSlNo ? `<br><small>${esc(r.s.appSlNo)}</small>` : ''}</td><td>${esc(r.s.parentName || '')}<br>${esc(r.s.parentMobile || '')}</td>
      <td>${min2t12(r.arrive)}</td><td>${fm(r.write)}</td><td>${fm(r.vp)}</td><td>${fm(r.pr)}</td><td>${fm(r.of)}</td><td style="width:140px"></td></tr>`).join('')}</table></body></html>`);
  w.document.close();
}

// ---------- Parent cancels the Interaction Slot: allowed until 24 hours before the slot, once (cancel + book again = the one change) ----------
const SLOT_CANCEL_HOURS = 24;
function slotStart(k) {
  const sl = k.slot || {}; if (!sl.date) return null;
  let hm = sl.arrive || '';
  if (!/^\d{1,2}:\d{2}$/.test(hm)) { const m = /(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(sl.time || ''); if (!m) return new Date(sl.date + 'T09:00:00+05:30'); let h = Number(m[1]) % 12; if (/pm/i.test(m[3] || '')) h += 12; hm = `${h}:${m[2]}`; }
  const [h, mi] = hm.split(':').map(Number);
  return new Date(`${sl.date}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:00+05:30`);
}
function slotCancelOpen(k) { const t = slotStart(k); return !!t && !(k.slotChanges > 0) && t.getTime() - Date.now() >= SLOT_CANCEL_HOURS * 3600e3; }
async function bookSlot(k, x) {
  const id = x.id;
  await runTransaction(db, async (tx) => {
    const cRef = doc(db, 'slotCounts', id), c = await tx.get(cRef), n = c.exists() ? c.data().n || 0 : 0;
    if (n >= x.cap) throw new Error('Sorry, this slot just got full. Please choose another.');
    const oldRef = k.slot?.id ? doc(db, 'slotCounts', k.slot.id) : null, old = oldRef ? await tx.get(oldRef) : null;
    tx.set(cRef, { n: n + 1 }, { merge: true });
    if (old && old.exists()) tx.set(oldRef, { n: Math.max(0, (old.data().n || 1) - 1) }, { merge: true });
    tx.update(doc(db, 'students', k.id), { slot: { id, date: x.date, time: x.time, ...(x.arrive ? { arrive: x.arrive } : {}), at: new Date().toISOString() }, slotChanges: k.slot ? (k.slotChanges || 0) + 1 : (k.slotChanges || 0), status: 'Slot booked', appUpdated: serverTimestamp() });
  });
  notifyWA('slot', { studentId: k.id });
}
const CANCEL_REASONS = ['Not available on this date', 'Child is unwell', 'Travelling / out of town', 'Work or family commitment', 'Want to visit the school first', 'Decided not to continue with the admission'];
// In-app page: offer other dates first (one tap to move), then ask the reason, then cancel
async function cancelSlot(k) {
  if (!slotCancelOpen(k)) return toast(`A slot can be cancelled in the app only up to ${SLOT_CANCEL_HOURS} hours before. Please call the campus office.`);
  window.scrollTo(0, 0);
  render(`<div class="wrap">${topBar(N('slot'), `${k.name} · ${campusShort(k.campus)}`)}<div class="body"><p class="muted">Loading…</p></div></div>`);
  bindOut();
  let counts = {}, alt = [];
  try {
    await loadSlotPlan();
    (await getDocs(collection(db, 'slotCounts'))).docs.forEach((d) => (counts[d.id] = d.data().n || 0));
    const today = isoDay(new Date());
    alt = allSlots(k.campus, addDaysIso(today, 1), addDaysIso(today, slotPlan().daysAhead))
      .filter((x) => x.date > today && x.date !== k.slot.date && (counts[x.id] || 0) < x.cap && slotStart({ slot: x }).getTime() - Date.now() > 12 * 3600e3);
  } catch (e) { /* show the reason part anyway */ }
  // nearest dates first, one time per day, up to 4
  const seen = new Set(), sugg = alt.filter((x) => (seen.has(x.date) ? false : seen.add(x.date))).slice(0, 4);
  const f = feeInfo(k), resNote = k.appFee && !k.advanceFee && f.inReservation;
  render(`<div class="wrap">${topBar(N('slot'), `${k.name} · ${campusShort(k.campus)}`)}<div class="body">
    <section class="card"><h2>Your ${esc(N('slot'))}</h2>
      <p style="margin:0"><b>${esc(niceDay(k.slot.date))}</b>, ${esc(k.slot.time)} at ${esc(campusShort(k.campus))}</p></section>
    ${sugg.length ? `<section class="card sugg"><h2>Before you cancel – would another day suit you better?</h2>
      <p class="small muted" style="margin:0 0 10px">These dates still have places. Tap one to move your slot there straight away (this uses your one change).</p>
      <div class="sgrid">${sugg.map((x) => `<button class="sopt" data-mv="${esc(x.id)}"><b>${esc(niceDay(x.date))}</b><span>${esc(x.time)}${x.cap > 1 ? ` · ${Math.max(0, x.cap - (counts[x.id] || 0))} places left` : ''}</span><em>Move here →</em></button>`).join('')}</div>
      <button class="linkbtn small" id="alld" style="margin-top:10px">See all available dates</button></section>` : ''}
    <section class="card"><h2>Still want to cancel?</h2>
      <label>Please tell us why <span class="small muted">(it helps us plan better)</span></label>
      <div class="chips" id="rs">${CANCEL_REASONS.map((r) => `<button class="chip" data-r="${esc(r)}">${esc(r)}</button>`).join('')}<button class="chip" data-r="Other">Other</button></div>
      <textarea id="ro" rows="2" placeholder="Anything else you would like to tell us (optional)" style="margin-top:8px"></textarea>
      <ul class="small" style="margin:10px 0 0;padding-left:18px;color:var(--muted)">
        <li>Your application and the ₹${(k.appFee?.amount || 500).toLocaleString('en-IN')} fee stay as they are.</li>
        <li>You can choose a new date in the app whenever you are ready. This uses your one change – any later change is made through the campus office.</li>
        ${resNote ? `<li>The ${esc(N('reservation'))} for the ${esc(N('concession'))} keeps running (ends <b>${esc(niceDay(f.resEnd))}</b>) – cancelling the slot does not extend it.</li>` : ''}</ul>
      <div class="err" id="err"></div>
      <div class="navrow" style="margin-top:14px"><button class="btn grow" id="keep">Keep my slot</button><button class="btn ghost" id="cx" style="color:#B3261E;border-color:#E3B6B2">Cancel the slot</button></div></section>
  </div></div>`);
  bindOut();
  $('#keep').onclick = () => viewParent();
  if ($('#alld')) $('#alld').onclick = () => viewSlots(k);
  let reason = '';
  $$('#rs .chip').forEach((b) => (b.onclick = () => { reason = b.dataset.r; $$('#rs .chip').forEach((x) => x.classList.toggle('on', x === b)); if (reason === 'Other') $('#ro').focus(); }));
  $$('[data-mv]').forEach((b) => (b.onclick = () => busy(b, async () => {
    const x = sugg.find((y) => y.id === b.dataset.mv);
    try { await bookSlot(k, x); toast(`Moved to ${niceDay(x.date)}, ${x.time}.`); viewParent(); } catch (e) { $('#err').textContent = e.message || niceError(e); }
  })));
  $('#cx').onclick = () => busy($('#cx'), async () => {
    const other = $('#ro').value.trim();
    if (!reason) return ($('#err').textContent = 'Please choose a reason (or “Other”).');
    if (reason === 'Other' && other.length < 3) return ($('#err').textContent = 'Please write the reason.');
    try {
      await runTransaction(db, async (tx) => {
        const ref = doc(db, 'slotCounts', k.slot.id), c = await tx.get(ref);
        if (c.exists()) tx.set(ref, { n: Math.max(0, (c.data().n || 1) - 1) }, { merge: true });
        tx.update(doc(db, 'students', k.id), { slot: deleteField(), slotChanges: (k.slotChanges || 0) + 1, status: 'Application submitted',
          slotCancelled: { date: k.slot.date, time: k.slot.time, at: new Date().toISOString(), reason, note: other }, appUpdated: serverTimestamp() });
      });
      toast('Slot cancelled. Choose a new date whenever you are ready.'); viewParent();
    } catch (e) { $('#err').textContent = niceError(e); }
  });
}

// ---------- Interaction Slot: parent picks a date and time ----------
async function viewSlots(k) {
  let slots = [], counts = {};
  try { const d = await getDoc(doc(db, 'settings', 'slots')); if (d.exists()) S.slots = d.data(); } catch (e) { /* none */ }
  await loadSlotPlan();
  slots = allSlots(k.campus, addDaysIso(isoDay(new Date()), 1), addDaysIso(isoDay(new Date()), slotPlan().daysAhead));
  try { (await getDocs(collection(db, 'slotCounts'))).docs.forEach((d) => (counts[d.id] = d.data().n || 0)); } catch (e) { /* ignore */ }
  const today = isoDay(new Date());
  const open = slots.filter((x) => x.date > today);
  let sibsWaiting = [];
  try { sibsWaiting = (await getDocs(query(collection(db, 'students'), where('familyId', '==', k.familyId)))).docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((x) => x.id !== k.id && !x.existing && x.campus === k.campus && ['Application submitted', 'Slot booked'].includes(x.status || '') && (!x.slot || x.slot.id !== k.slot?.id)); } catch (e) { /* none */ }
  document.body.dataset.view = 'parent';
  render(`<div class="wrap">${topBar(N('slot'), `${k.name} · ${campusShort(k.campus)}`)}<div class="body">
    <section class="card"><h2><span class="n">1</span>Choose a date and time</h2>
    <p class="small muted" style="margin:0 0 10px">Please come at your arrival time and plan to stay about ${esc(String(Math.round(stayMins(slotPlan()) / 30) / 2).replace('.5', '½'))} hours: the ${esc(N('assessment'))} (it is not an entrance test and does not decide admission), then the ${esc(N('parentsMeeting'))} with the Vice Principal and the Principal, and the admission office. You can change the slot once.</p>
    ${open.length ? `<div class="slots">${open.map((x) => { const full = (counts[x.id] || 0) >= x.cap; return `<label class="${full ? 'full' : ''}"><input type="radio" name="sl" value="${x.id}" ${full ? 'disabled' : ''} ${k.slot?.id === x.id ? 'checked' : ''}><b>${esc(niceDay(x.date))}</b><span>${esc(x.time)}${full ? ' · Full' : x.cap > 1 ? ` · ${Math.max(0, x.cap - (counts[x.id] || 0))} places left` : ''}</span></label>`; }).join('')}</div>`
      : '<p class="muted">The school has not opened slots yet. You will get a WhatsApp message when they open.</p>'}
    ${sibsWaiting.length ? `<div class="note agegood" style="margin-top:12px"><b>Brothers and sisters can come together.</b> Book the same time for:${sibsWaiting.map((x) => `<label style="display:flex;gap:8px;align-items:center;font-weight:600;margin-top:6px"><input type="checkbox" data-sib="${esc(x.id)}" checked style="width:18px;min-height:18px"> ${esc(x.name)} <span class="small muted" style="font-weight:400">(${esc((x.application || {}).grade || x.grade)})</span></label>`).join('')}<div class="small muted" style="margin-top:4px">Each child takes one place in the slot.</div></div>` : ''}
    <p class="small" style="margin:12px 0 0">Please bring the originals of the documents you uploaded, with one photocopy each.</p>
    <div class="err" id="err"></div>
    <div class="navrow"><button class="btn ghost" id="back">Back</button>${open.length ? '<button class="btn grow" id="book">Book this slot</button>' : ''}</div></section></div></div>`);
  bindOut();
  $('#back').onclick = () => viewParent();
  if (!$('#book')) return;
  $('#book').onclick = () => busy($('#book'), async () => {
    const id = radio('sl'); const x = open.find((s) => s.id === id);
    if (!x) return ($('#err').textContent = 'Please choose a slot.');
    const also = $$('[data-sib]').filter((c) => c.checked).map((c) => sibsWaiting.find((y) => y.id === c.dataset.sib)).filter(Boolean);
    if ((counts[id] || 0) + 1 + also.length > x.cap) return ($('#err').textContent = `This slot has room for ${Math.max(0, x.cap - (counts[id] || 0))} more ${x.cap - (counts[id] || 0) === 1 ? 'child' : 'children'}. Please choose another time for everyone to come together.`);
    try {
      if (k.slot?.id !== id) await bookSlot(k, x);
      for (const y of also) await bookSlot(y, x);
      toast(also.length ? `Slot booked for ${[k, ...also].map((y) => y.name).join(' and ')}.` : 'Slot booked.'); viewParent();
    } catch (e) { $('#err').textContent = e.message || niceError(e); }
  });
}

// ---------- office: the steps for one child ----------
function officeSteps(s, inRounds) {
  const st = s.status || 'Enquiry', f = feeInfo(s), pp = s.parentPay || {};
  const rec = (key, label, amt, claim) => `<div class="kid"><b class="kidh">${esc(label)} – ₹${amt.toLocaleString('en-IN')}</b>
    ${claim ? `<div class="small">Parent says paid by UPI: <b>${esc(claim.utr)}</b> on ${esc(fmtDate(claim.at))}. Check the bank statement first.</div>` : ''}
    <div class="grid2"><div><label>Paid by</label><select id="m_${key}">${['UPI', 'Cash', 'Cheque', 'Card', 'Bank transfer'].map((m) => `<option ${claim && m === 'UPI' ? 'selected' : ''}>${m}</option>`).join('')}</select></div>${fld(`r_${key}`, 'Receipt / UTR / cheque no.', claim?.utr || '')}
    ${key === 'bal' ? fld('a_bal', 'Amount (₹)', String(f.balance), 'inputmode="numeric"') : ''}</div>
    <button class="btn small" data-pay="${key}" style="margin-top:8px">Record ₹${amt.toLocaleString('en-IN')} received</button></div>`;
  const P = { app: '', slot: '', docs: '', fees: '', confirm: '', other: '' };
  if (s.appFee && !s.advanceFee && !f.waiver && st !== 'Admission could not be offered') {
    P.fees += `<p class="small" style="margin:0 0 6px">${esc(N('reservation'))}: Day 0 = ${esc(niceDay(f.day0))} · ends <b>${esc(niceDay(f.resEnd))}</b>${f.inReservation ? ' (running)' : ' (over – no concession now; a ₹10,000 paid now still counts towards the Enrolment Fee)'}${f.canConcession ? '' : ' · no concession for this date'}</p>`;
    if (f.canConcession && S.profile.role === 'admin') P.fees += `<div class="row small" style="gap:6px;align-items:center;margin:0 0 8px"><span>Give this family more time:</span><input type="date" id="resu" value="${esc(s.resUntil || '')}" min="${esc(f.today)}" style="width:auto;padding:4px 8px"><button class="btn ghost small" data-resx="${esc(s.id)}">Extend</button>${s.resUntil ? `<span class="muted">extended till ${esc(niceDay(s.resUntil))}</span>` : ''}</div>`;
    P.fees += rec('adv', N('advanceFee'), FEE.advance, pp.advance);
  }
  if (s.advanceFee && !['Admission could not be offered', 'Withdrawn'].includes(st)) { const a = s.advanceFee, enrol = f.advOnTime && f.canConcession ? FEE.enrol - 5000 : FEE.enrol;
    P.fees += `<p style="margin:0 0 6px">✓ <b>${esc(N('advanceFee'))} ${rupees(a.amount)}</b> received on ${esc(niceDay(isoDay(a.at)))}${a.mode ? ` · ${esc(prettyMode(a.mode))}` : ''}${a.ref || a.utr ? ` · ref. ${esc(a.ref || a.utr)}` : ''}${a.by ? ` · by ${esc(a.by)}` : ''}.</p>
      <p class="small muted" style="margin:0 0 6px">${f.advOnTime && f.canConcession ? `Paid within the ${esc(N('reservation'))}, so the ${esc(N('enrolFee'))} is <b>${rupees(enrol)}</b> instead of ${rupees(FEE.enrol)}.` : `The ${esc(N('enrolFee'))} is ${rupees(enrol)}.`} Balance after the admission is offered: <b>${rupees(Math.max(0, enrol - a.amount))}</b>. If admission is not offered or the family withdraws, the ${rupees(a.amount)} is refunded in full.</p>`; }
  if (f.waiver && s.appFee) P.fees += `<p class="small" style="margin:0 0 6px"><b>${esc(N('waiver'))}</b>: ${esc(N('enrolFee'))} ₹0 (₹500 paid ${esc(niceDay(f.day0))}).</p>`;
  if (st === 'Enquiry') P.app += `<p style="margin:0">${s.application ? 'The parent has <b>started</b> the application form but not submitted it yet.' : 'The parent has <b>not started</b> the application form yet.'} Call them if it takes long (see <b>Enquiries &amp; follow-up</b>).${s.appFee ? '' : ` If they pay the ${esc(N('appFee'))} at the office, record it in the ${esc(N('appFee'))} box.`}</p>`;
  if (st === 'Application submitted') P.slot += `<p class="small muted" style="margin:0 0 6px">Waiting for the parent to choose an ${esc(N('slot'))}.</p>${canAdm(s.campus) ? '<button class="btn ghost small" data-a="walkin">Seen today without a slot (on request) – go to the document check</button>' : ''}`;
  if (['Admission could not be offered', 'Withdrawn'].includes(st) && s.advanceFee) {
    P.fees += s.refund ? `<p style="margin:0">✓ Refund of <b>${rupees(s.refund.amount)}</b> made on ${esc(niceDay(isoDay(s.refund.at)))} (${esc(s.refund.mode)}${s.refund.ref ? ', ' + esc(s.refund.ref) : ''}) by ${esc(s.refund.by || '')}.</p>`
      : `<div class="kid"><b class="kidh">Refund the ${esc(N('advanceFee'))} – ${rupees(s.advanceFee.amount)}</b><div class="small muted">${st === 'Withdrawn' ? 'Refunded in full on written withdrawal.' : 'Refund in full within 7 working days.'}${s.advanceFee.mode === 'Cashfree' ? ' Paid online: refund it from the Cashfree dashboard (Transactions → the payment → Refund), then record it here.' : ''}</div>
        <div class="grid2"><div><label>Refunded by</label><select id="m_ref">${['Bank transfer', 'UPI', 'Cashfree refund', 'Cheque', 'Cash'].map((m) => `<option ${s.advanceFee.mode === 'Cashfree' && m === 'Cashfree refund' ? 'selected' : ''}>${m}</option>`).join('')}</select></div>${fld('r_ref', 'Reference / UTR / cheque no.')}</div>
        <button class="btn small" data-a="refund" style="margin-top:8px">Record refund of ${rupees(s.advanceFee.amount)}</button></div>`;
  }
  if (st === 'Slot booked') {
    P.slot += `<p style="margin:0 0 8px">${esc(N('slot'))}: <b>${esc(niceDay(s.slot?.date))}, ${esc(s.slot?.time || '')}</b>. On that day, check the originals against the uploads.</p>`;
    const d = (s.application || {}).docs || {};
    P.docs += `<div class="kid"><b class="kidh">Document verification</b><div class="small muted">Compare each original the parent brought with the uploaded copy and the form, then tick.</div>${DOC_LIST.filter((x) => d[x.k]).map((x) => `<label class="chk"><input type="checkbox" data-dv="${x.k}" ${(s.docCheck || {})[x.k] ? 'checked' : ''}> ${esc(x.l)} <a href="${esc(d[x.k].url)}" data-dview="${esc(s.id)}|${esc(x.k)}" target="_blank" rel="noopener">View</a></label>`).join('') || '<div class="small">No documents uploaded.</div>'}
      <div class="row" style="margin-top:8px"><button class="btn small" data-a="docsok">Documents verified</button><button class="btn ghost small" data-a="docsredo">Ask parent to re-upload</button></div></div>`;
  }
  if (inRounds && ['Documents verified', 'Interaction done', 'Parents Meeting done'].includes(st)) { /* done in the rounds card: saving each round moves the status */ }
  else if (st === 'Documents verified') P.other += `<p style="margin:0 0 8px">${esc(N('slot'))}: <b>${esc(niceDay(s.slot?.date))}, ${esc(s.slot?.time || '')}</b></p><button class="btn small" data-a="interdone">${esc(N('assessment'))} done</button>`;
  else if (st === 'Interaction done') P.other += `<button class="btn small" data-a="meetdone">${esc(N('parentsMeeting'))} done</button>`;
  if (!inRounds && st === 'Parents Meeting done' && !s.prinSigned) P.other += `<div class="note" style="margin:0 0 8px">Waiting for the Principal to sign off the Parents Meeting (Admission rounds card above).</div>`;
  if (!inRounds && st === 'Parents Meeting done') P.other += `<div class="row"><button class="btn small" data-a="offer" ${s.prinSigned ? '' : 'disabled title="Waiting for the Principal\'s sign-off"'}>${esc(N('offered'))} + give number</button><button class="btn ghost small" data-a="notoffered">${esc(N('notOffered'))}</button></div><p class="small muted">Admission is decided only on age, documents and seat availability.</p>`;
  if (st === 'Admission Offered') {
    P.fees += `<p style="margin:0 0 6px">${esc(N('enrolFee'))} ₹${f.enrol.toLocaleString('en-IN')} · paid ₹${(f.enrol - f.balance).toLocaleString('en-IN')} · <b>balance ₹${f.balance.toLocaleString('en-IN')}</b> due on or before ${esc(niceDay(f.due))}</p>`;
    if (f.balance) P.fees += rec('bal', 'Balance', f.balance, pp.balance);
    P.confirm += `<button class="btn small" data-a="confirm" ${f.balance ? 'disabled title="Balance not paid yet"' : ''}>${esc(N('confirmed'))}</button>`;
  }
  return P;
}
async function bindOfficeSteps(s, reload) {
  const go = (b, fn) => (b.onclick = () => busy(b, async () => { try { await fn(); await reload(); } catch (e) { toast(e.message || niceError(e)); } }));
  $$('[data-pay]').forEach((b) => go(b, async () => {
    const key = b.dataset.pay, ref = $(`#r_${key}`).value.trim(), mode = $(`#m_${key}`).value;
    if (!ref && mode !== 'Cash') throw new Error('Enter the receipt / UTR / cheque number.');
    const by = S.profile.name || S.profile.mobile, at = new Date().toISOString();
    if (key === 'adv') await recordPayment(s, 'advance', { amount: FEE.advance, mode, ref, at, by });
    else { const amt = Number($('#a_bal').value.replace(/\D/g, '')); if (!amt) throw new Error('Enter the amount.'); await recordPayment(s, 'balance', { amount: amt, mode, ref, at, by }); }
    notifyWA('paid', { studentId: s.id, kind: key === 'adv' ? 'advance' : 'balance' });
    toast('Payment recorded.');
  }));
  $$('[data-dv]').forEach((c) => (c.onchange = () => updateDoc(doc(db, 'students', s.id), { [`docCheck.${c.dataset.dv}`]: c.checked }).catch((e) => toast(niceError(e)))));
  $$('[data-a]').forEach((b) => go(b, async () => {
    const a = b.dataset.a;
    if (a === 'docsok') await setStatus(s, 'Documents verified');
    if (a === 'walkin') {
      if (!await askConfirm(`${s.name} came without an ${N('slot')} (on request). Record today as the visit and go to the document check?`)) return;
      await updateDoc(doc(db, 'students', s.id), { slot: { date: todayIso(), time: 'On request (no slot)', id: 'walkin', at: new Date().toISOString(), by: S.profile.name || S.profile.mobile }, history: arrayUnion(historyEntry('Seen without an Interaction Slot (on request)')) });
      await setStatus(s, 'Slot booked');
    }
    if (a === 'refund') {
      const mode = $('#m_ref').value, ref = $('#r_ref').value.trim();
      if (!ref && mode !== 'Cash') throw new Error('Enter the reference / UTR / cheque number.');
      await updateDoc(doc(db, 'students', s.id), { refund: { amount: s.advanceFee.amount, mode, ref, at: new Date().toISOString(), by: S.profile.name || S.profile.mobile }, history: arrayUnion(historyEntry(`Refund ${rupees(s.advanceFee.amount)} (${mode}${ref ? ', ' + ref : ''})`)) });
      toast('Refund recorded.');
    }
    if (a === 'docsredo') { const why = await askText('Which document should the parent upload again, and why?'); if (!why) return; await updateDoc(doc(db, 'students', s.id), { reuploadNote: why, history: arrayUnion(historyEntry(`Asked to re-upload: ${why}`)) }); }
    if (a === 'interdone') await setStatus(s, 'Interaction done');
    if (a === 'meetdone') await setStatus(s, 'Parents Meeting done');
    if (a === 'offer') { const no = await giveAdmissionNumber(s); await updateDoc(doc(db, 'students', s.id), { offeredAt: new Date().toISOString() }); toast(`Admission number ${no} given.`); notifyWA('offer', { studentId: s.id }); }
    if (a === 'notoffered') { if (!await askConfirm(`Mark as "${N('notOffered')}"? ${s.advanceFee ? 'The ₹10,000 must be refunded within 7 working days.' : ''}`)) return; await setStatus(s, 'Admission could not be offered'); }
    if (a === 'confirm') await setStatus(s, 'Enrolment Confirmed');
  }));
}

// =====================================================================
// The filled application, laid out like the school's printed form (2 pages, A4).
// Used for: the parent's "check before you submit" page, Download/Print, and the office print.
// =====================================================================
const SCHOOL_HEAD = {
  SMART: { name: 'ELITE GLOBAL SCHOOL', sub: () => (S.app.cbseNo ? `(Affiliated to CBSE, New Delhi, Affiliation No. : ${S.app.cbseNo})` : '(CBSE curriculum)'),
    addr: 'No. 20, Elite Avenue, I Street, Kosappur, Madhavaram, Chennai – 600 060.', ph: '9677792342' },
  STAR: { name: 'ELITE GLOBAL NURSERY AND PRIMARY SCHOOL', sub: () => '(Recognised by The Govt. of Tamil Nadu : 1753/A4/2012)',
    addr: 'No. 48 & 49, Kumaraswamy Nagar, Villivakkam, Chennai – 600 049.', ph: '+91-9498070404' }
};
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const ORD = { One: 'First', Two: 'Second', Three: 'Third', Five: 'Fifth', Eight: 'Eighth', Nine: 'Ninth', Twelve: 'Twelfth' };
const words = (n) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : ''));
const ordinal = (n) => { const w = words(n).split(' '); const last = w.pop(); return [...w, ORD[last] || (last.endsWith('y') ? last.slice(0, -1) + 'ieth' : last + 'th')].join(' '); };
function dobInWords(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); if (!m) return '';
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const y = +m[1], yw = y >= 2000 ? 'Two Thousand' + (y % 100 ? ' ' + words(y % 100) : '') : words(Math.floor(y / 100)) + ' Hundred ' + words(y % 100);
  return `${ordinal(+m[3])} ${months[+m[2] - 1]} ${yw}`;
}
function applicationHtml(s, a, opts = {}) {
  a = a || {};
  const camp = a.campus || s.campus || 'SMART', H = SCHOOL_HEAD[camp] || SCHOOL_HEAD.SMART;
  const f = a.father || {}, m = a.mother || {}, d = a.docs || {};
  const v = (x) => (x ? esc(x) : '<span class="blank"></span>');
  const box = (on, label) => `<span class="cb">${on ? '☑' : '☐'}</span> ${label}`;
  const row = (no, label, val) => `<tr><td class="no">${no}</td><td class="lb">${label}</td><td class="cl">:</td><td class="vl">${val}</td></tr>`;
  const sub = (label, val) => `<tr><td class="no"></td><td class="lb sub">• ${label}</td><td class="cl">:</td><td class="vl">${val}</td></tr>`;
  const dob = a.dob ? a.dob.split('-').reverse().join(' / ') : '';
  const aad = a.foreign ? `Foreign national – Passport ${esc(a.passportNo || '')}${a.visaType ? ' · ' + esc(a.visaType) : ''}` : a.aadhaar ? fmtAadhaar(a.aadhaar) : a.noAadhaar ? 'Not yet available' + (a.aadhaarEid ? ' (Enrolment ID ' + esc(a.aadhaarEid) + ')' : '') : '';
  const parent = (no, who, p) => p.na ? row(no, `Name of the ${who}`, 'Not applicable') :
    row(no, `Name of the ${who}`, v(p.name)) + sub('Qualification', v(p.qualification)) + sub('Contact Number', v(p.mobile)) + sub('Official Address', v(p.office)) + sub('Occupation', v(p.occupation)) + sub('Monthly Income', v(p.income));
  const uploaded = (k) => !!d[k];
  const photoBox = /^data:image\/jpeg;base64,/.test(a.photoThumb || '') ? `<img src="${a.photoThumb}" alt="Photo">` : uploaded('photo') ? '<small>Photo uploaded</small>' : '<small>Paste a passport-size photo here</small>';
  const page1 = `<div class="sheet">
    <div class="head"><img src="${location.origin}${location.pathname.replace(/[^/]*$/, '')}logo-full.png" alt="Elite Global School">
      <div><div class="sn">${H.name}</div><div>${esc(H.sub())}</div><div>(Managed by V.M. YOOSUF EDUCATIONAL &amp; CHARITABLE TRUST)</div>
      <div>${esc(H.addr)}</div><div>Ph. : ${H.ph}, Email ID : info@eliteglobalschools.com, www.eliteglobalschools.com</div></div></div>
    <div class="tline"><span>SL. No. <b>${esc(s.appSlNo || opts.slNo || '')}</b></span><span class="tt">APPLICATION FORM 2027–28</span><span>Admission No. <b>${esc(s.admissionNo || '')}</b></span></div>
    <div class="photo">${photoBox}</div>
    <table class="ft">
      ${row('1.', 'Name of the Student (Block Letters)<br><small>(as per Aadhaar)</small>', `<b>${v((a.childName || s.name || '').toUpperCase())}</b>`)}
      ${row('2.', 'Date of Birth', `(In Figures) : ${v(dob)}<br>(In Words) : ${v(dobInWords(a.dob))}`)}
      ${row('3.', 'Gender', `${box(a.gender === 'Male', 'Male')} &nbsp; ${box(a.gender === 'Female', 'Female')}`)}
      ${row('4.', 'Nationality', `${v(a.nationality)} &nbsp; State : ${v(a.state)}`)}
      ${row('5.', 'Religion', `${v(a.religion)} &nbsp; Caste : ${v(a.caste)}`)}
      ${row('6.', 'Community', ['SC', 'ST', 'OBC', 'BC', 'MBC', 'General'].map((c) => box(a.community === c, c)).join(' &nbsp; ') + (a.community && !['SC', 'ST', 'OBC', 'BC', 'MBC', 'General'].includes(a.community) ? ' &nbsp; ' + esc(a.community) : ''))}
      ${row('7.', 'Mother Tongue', `${v(a.motherTongue)} &nbsp; Blood Group : ${v(a.blood)}`)}
      ${parent('8.', 'Father', f)}
      ${parent('9.', 'Mother', m)}
      ${row('10.', 'Residential Address', v(a.address))}
      ${sub('Mobile Number for SMS/WhatsApp', v(s.parentMobile || f.mobile || m.mobile))}
      ${sub('E-mail ID', v(a.email))}
      ${row('11.', 'Whether living with Parents/Guardian', v(a.livesWith))}
    </table></div>`;
  const page2 = `<div class="sheet">
    <table class="ft">
      ${row('12.', '(a) Name of the Previous School', v(a.prevSchool || (a.prevAttending === 'No' ? 'Not going to school yet' : '')))}
      ${sub('(b) Board', ['State Board', 'CBSE', 'ICSE', 'Matric', 'Other'].map((b) => box(a.prevBoard === b, b)).join(' &nbsp; '))}
      ${sub('(c) Class Studied', v(a.prevClass))}
      ${sub('(d) Date of Leaving the school', v(a.prevLeft ? a.prevLeft.split('-').reverse().join(' / ') : ''))}
      ${row('13.', '(a) Class into which admission is sought', `<b>${v(a.grade || s.grade)}</b> · ${esc(campusShort(camp))}`)}
      ${sub('(b) Reasons for seeking admission', v(a.reason))}
      ${sub('(c) Language Chosen', `Second : ${v(a.lang2)} &nbsp; Third : ${v(a.lang3)}`)}
      ${row('14.', 'Only Child', v(a.onlyChild))}
      ${row('15.', 'Siblings studying / brothers and sisters<br><small>(not cousins / nieces / nephews)</small>', v(a.siblings))}
      ${row('16.', '(a) Any Physical Disability', v(a.disability))}
      ${sub('(b) Any Serious Illness / Allergy', v(a.illness))}
      ${row('17.', a.foreign ? 'Passport / Visa' : 'Aadhaar Card No.', `${aad || '<span class="blank"></span>'} &nbsp; EMIS No. : ${v(a.emis)} &nbsp; PEN : ${v(a.pen)}`)}
    </table>
    <div class="decl2"><b>Declaration by the Parent</b>
      <p>I declare that the above information is complete and true to my knowledge. I also declare that no alteration in the Name, Date of Birth and Community will be demanded in future. I agree to abide by the rules &amp; regulations of the school and its Terms &amp; Conditions.</p>
      <div class="sg"><span>Date : ${esc(fmtDate(s.appSubmittedAt) || '')}</span><span>${a.declared ? '☑ Accepted online' : ''}</span></div>
      <div class="sg"><span>Signature of the Father/Guardian : ……………………</span><span>Signature of the Mother : ……………………</span></div></div>
    <div class="dl"><b>Documents</b> (☑ = uploaded online; originals to be shown at the Parents Meeting)
      <div class="dg">${DOC_LIST.filter((x) => (a.foreign ? !x.ind : !x.fx)).map((x) => `<span>${box(uploaded(x.k), esc(x.l))}</span>`).join('')}</div></div>
    <div class="off"><div class="oh">For Office use only</div><div class="og">
      <div>Selected for Admission ☐ Yes ☐ No<br>Admission in ………… Std<br>Date of Admission …………………<br>Remarks : …………………………<div class="sig">Principal</div></div>
      <div>Allotted Class ……………………<br>Remarks ……………………………<br><br><div class="sig">Correspondent</div></div></div></div>
    <div class="paid">${esc(N('appFee'))}: ${s.appFee ? `₹${s.appFee.amount} paid · ${esc(s.appFee.mode || '')} · ${esc(s.appFee.ref || '')}` : a.payment?.utr ? 'UPI ref. ' + esc(a.payment.utr) + ' (being checked)' : 'not paid yet'}</div>
  </div>`;
  return `<div class="appdoc">${page1}${page2}</div>`;
}
const APPDOC_CSS = `
.appdoc{font-family:'Times New Roman',Georgia,serif;color:#111;font-size:13.5px}
.appdoc .sheet{background:#fff;border:1px solid #cfd5e3;max-width:794px;margin:0 auto 16px;padding:28px 34px;position:relative;box-sizing:border-box}
.appdoc .head{display:flex;gap:14px;align-items:flex-start;text-align:center;font-family:Arial,sans-serif;font-size:11.5px;line-height:1.45}
.appdoc .head img{width:120px;height:auto;max-height:70px;object-fit:contain}.appdoc .head>div{flex:1}.appdoc .sn{font-size:22px;font-weight:800;letter-spacing:.3px}
.appdoc .tline{display:flex;justify-content:space-between;align-items:center;margin:14px 0 10px;font-weight:700}
.appdoc .tt{border:1.5px solid #111;border-radius:6px;padding:3px 12px;font-size:16px}
.appdoc .photo{position:absolute;right:34px;top:196px;width:96px;height:123px;border:1px solid #111;background:#fff;z-index:1;display:flex;align-items:center;justify-content:center;overflow:hidden}
.appdoc .photo img{width:100%;height:100%;object-fit:cover}.appdoc .photo small{font-size:10px;color:#555;text-align:center}
.appdoc .ft{width:100%;border-collapse:collapse}.appdoc .ft td{padding:5px 3px;vertical-align:top}
.appdoc .ft tr:nth-child(-n+4) .vl{padding-right:112px}
.appdoc .no{width:26px}.appdoc .lb{width:36%}.appdoc .lb.sub{padding-left:14px}.appdoc .cl{width:10px}
.appdoc .vl{border-bottom:1px dotted #888;font-family:Arial,sans-serif;font-size:13px;color:#1a2a6c}
.appdoc .blank{display:inline-block;min-width:60px}.appdoc .cb{font-family:Arial,sans-serif}
.appdoc .decl2{border:1px solid #111;padding:8px 12px;margin-top:12px}.appdoc .decl2 b{display:block;text-align:center}.appdoc .decl2 p{margin:6px 0}
.appdoc .sg{display:flex;justify-content:space-between;margin-top:10px;gap:10px;flex-wrap:wrap}
.appdoc .dl{margin-top:12px;font-family:Arial,sans-serif;font-size:12px}.appdoc .dg{display:grid;grid-template-columns:1fr 1fr;gap:4px 16px;margin-top:6px}
.appdoc .off{border:1px solid #111;margin-top:12px;font-family:Arial,sans-serif;font-size:12px}.appdoc .oh{text-align:center;font-weight:700;border-bottom:1px solid #111;padding:3px}
.appdoc .og{display:grid;grid-template-columns:1fr 1fr}.appdoc .og>div{padding:8px 10px;line-height:1.9}.appdoc .og>div+div{border-left:1px solid #111}.appdoc .sig{text-align:right;margin-top:14px}
.appdoc .paid{margin-top:10px;font-family:Arial,sans-serif;font-size:11.5px;color:#444}
@media screen and (max-width:640px){.appdoc .sheet{padding:16px 14px}.appdoc .photo{position:static;margin:0 0 8px auto}.appdoc .ft tr:nth-child(-n+3) .vl{padding-right:3px}.appdoc .lb{width:42%}.appdoc .dg,.appdoc .og{grid-template-columns:1fr}.appdoc .og>div+div{border-left:0;border-top:1px solid #111}.appdoc .sn{font-size:17px}}
@media print{body{background:#fff}.appdoc{font-size:12px}.appdoc .sheet{border:0;margin:0;padding:0;width:auto;max-width:none;break-after:page;page-break-after:always}.appdoc .sheet:last-child{break-after:auto;page-break-after:auto}.appdoc .photo{right:0;top:150px}.appdoc .ft td{padding:3px 3px}.appdoc .head img{width:110px!important;height:auto!important;max-height:64px!important}}
`;
// Opens the filled form in a new window, ready to print or "Save as PDF"
function downloadApplication(s, a) {
  const w = inAppWin();
  if (!w) return toast('Please allow pop-ups for this site to download.');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Application – ${esc((a || {}).childName || s.name)}</title>
    <style>body{margin:0;background:#eef1f7;padding:16px}@page{size:A4;margin:12mm 14mm}${APPDOC_CSS}.bar{max-width:794px;margin:0 auto 12px;font-family:Arial,sans-serif;display:flex;gap:10px;align-items:center}.bar button{background:#24336A;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer}@media print{.bar{display:none}body{padding:0}}</style></head>
    <body><div class="bar"><button onclick="window.print()">Download / Print (choose "Save as PDF")</button></div>${applicationHtml(s, a)}<script>window.addEventListener('load',function(){setTimeout(function(){window.print()},300)})<\/script></body></html>`);
  w.document.close();
}

// ---------- Receipts: one per payment, numbered per campus per year (SMT/R/27/0001, STR/R/27/0001) ----------
const prettyMode = (m) => String(m || '').replace(/–\s*(\w+)/, (x, g) => '– ' + (g.length <= 4 ? g.toUpperCase() : g[0].toUpperCase() + g.slice(1).replace(/_/g, ' ')));
const KIND_NAME = (k) => ({ app: N('appFee'), advance: N('advanceFee'), balance: N('enrolFee') })[k] || 'Fee';
function inWords(n) {
  n = Math.round(Number(n) || 0);
  if (!n) return 'Zero';
  const two = (x) => (x < 20 ? ONES[x] : TENS[Math.floor(x / 10)] + (x % 10 ? ' ' + ONES[x % 10] : ''));
  const three = (x) => (x >= 100 ? ONES[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' + two(x % 100) : '') : two(x));
  const parts = [];
  const cr = Math.floor(n / 1e7), lk = Math.floor((n % 1e7) / 1e5), th = Math.floor((n % 1e5) / 1e3), rest = n % 1000;
  if (cr) parts.push(three(cr) + ' Crore'); if (lk) parts.push(two(lk) + ' Lakh'); if (th) parts.push(two(th) + ' Thousand'); if (rest) parts.push(three(rest));
  return parts.join(' ');
}
async function newReceiptNo(campus) {
  const camp = campus === 'STAR' ? 'STAR' : 'SMART', yr = String(S.admission.year), pre = (S.admission[camp] || {}).prefix || (camp === 'STAR' ? 'STR' : 'SMT');
  const ref = doc(db, 'counters', `rcpt-${camp}-${yr}`);
  const n = await runTransaction(db, async (tx) => { const c = await tx.get(ref); const v = (c.exists() ? c.data().n || 0 : 0) + 1; tx.set(ref, { n: v }); return v; });
  return `${pre}/R/${yr}/${String(n).padStart(4, '0')}`;
}
// ---------- Fees: student-wise dues and collection (Accounts, Admin office, Management) ----------
const FEE_YEARS = ['2026–27', '2027–28'];
const feeKey = (y) => y.replace('–', '-');
const campShort = (c) => (c === 'STAR' ? 'Star' : 'Smart');
// What a child owes for a year: 2026–27 comes from the SchoolBridge import; 2027–28 from the approved fee structure
function feeRow(s, y) {
  const pays = (s.feePays || []).filter((p) => p.year === y && !p.void);
  const inApp = pays.reduce((t, p) => t + (Number(p.amount) || 0), 0);
  if (y === '2026–27') {
    const f = s.fees2627; if (!f) return null;
    const total = Number(f.total) || 0, disc = Number(f.discount) || 0, paid = (Number(f.paid) || 0) + inApp, overdue = Number(f.overdue) || 0;
    const base = f.pending !== undefined && f.pending !== '' ? Number(f.pending) : total - disc - (Number(f.paid) || 0);
    return { total, disc, paid, pending: Math.max(0, base - inApp), overdue, t1: 0, nodues: !!f.nodues };
  }
  let total = 0, disc = 0, t1 = 0;
  if (s.existing) {
    const p = contPlan(s); if (!p || (s.cont2728 || {}).choice === 'discontinue') return null;
    total = p.newYear; disc = p.benefit + ((s.cont2728 || {}).plan === 'Full year (₹2,000 off)' ? 2000 : 0); t1 = p.t1;
  } else {
    if (!['Admission Offered', 'Enrolment Confirmed'].includes(s.status)) return null;
    const g = (s.application || {}).grade || s.grade, t = TERM_FEE_2728[g] ?? (g === 'Pre-KG' ? PREKG_2728.term : 0); if (!t) return null;
    if (g === 'Pre-KG') { total = PREKG_2728.term + PREKG_2728.kit; t1 = PREKG_2728.t1; } else { total = t + KIT_FEE_2728; t1 = Math.round(t * 0.6) + KIT_FEE_2728; }
  }
  const fullPaid = y === '2027–28' && pays.some((p) => /^Full year/.test(p.for || p.feeFor || ''));
  if (fullPaid && !(s.existing && (s.cont2728 || {}).plan === 'Full year (₹2,000 off)')) disc += 2000;
  disc += Number((s.feeConc || {})[feeKey(y)] || 0) + Number(s._ref || 0) + (y === '2027–28' ? concOff2728(s) : 0);
  return { total, disc, paid: inApp, pending: Math.max(0, total - disc - inApp), overdue: 0, t1 };
}
function feeDues(s, y = '2027–28') {
  const r = feeRow(s, y); if (!r) return null;
  if (y !== '2027–28') return { r, t1: 0, t2: 0, full: 0, bal: r.pending };
  let t1n, t2n, fulln;
  if (s.existing) { const p = contPlan(s); if (!p) return null; t1n = p.t1; t2n = p.t2; fulln = p.full; }
  else { const g = (s.application || {}).grade || s.grade, t = TERM_FEE_2728[g] ?? (g === 'Pre-KG' ? PREKG_2728.term : 0); if (!t) return null; if (g === 'Pre-KG') { const tot = PREKG_2728.term + PREKG_2728.kit; t1n = PREKG_2728.t1; t2n = tot - PREKG_2728.t1; fulln = tot - 2000; } else { t1n = Math.round(t * 0.6) + KIT_FEE_2728; t2n = t - Math.round(t * 0.6); fulln = t + KIT_FEE_2728 - 2000; } }
  const co = concOff2728(s), coT1 = Math.round(co * 0.6); t1n -= coT1; t2n -= co - coT1; // an approved concession is shared 60 : 40 between the two terms
  const extra = Number((s.feeConc || {})[feeKey(y)] || 0) + Number(s._ref || 0), paid = r.paid; fulln -= co;
  const fullChosen = ((s.cont2728 || {}).plan || '').startsWith('Full year') || (s.feePays || []).some((p) => p.year === y && !p.void && /^Full year/.test(p.for || p.feeFor || ''));
  if (fullChosen) { const d = Math.max(0, fulln - extra - paid); return { r, t1: d, t2: 0, full: d, bal: d, fullChosen }; }
  const t1 = Math.max(0, t1n - extra - paid), t2 = Math.max(0, t2n - Math.max(0, paid + extra - t1n));
  return { r, t1, t2, full: paid > 0 ? t1 + t2 : Math.max(0, fulln - extra), bal: t1 + t2 };
}
function feeStatus(r, y) {
  if (r.nodues) return ['No dues', 'g'];
  if (r.pending <= 0) return ['Paid', 'g'];
  if (y === '2026–27') return r.paid > 0 ? ['Part paid', 'y'] : ['Pending', 'r'];
  if (todayIso() > '2027-02-05' && r.paid < r.t1) return ['Overdue', 'r'];
  return r.paid > 0 ? ['Part paid', 'y'] : ['Pending', ''];
}
async function paneFees() {
  const pane = $('#pane'); pane.innerHTML = '<div class="card muted">Loading…</div>';
  let studs = [];
  try { studs = await loadStudents(); } catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  { const rc = await refCreditsByChild(); studs.forEach((x) => { x._ref = rc[x.id] || 0; }); }
  const camp = myCampus();
  // 2026–27 pending is a TEST RUN: only the five on settings/feeTest can read it (the database refuses everyone else)
  let tester = false, unmatched = [];
  try { const ft = await getDoc(doc(db, 'settings', 'feeTest')); tester = ft.exists() && (ft.data().uids || []).includes(auth.currentUser.uid); } catch (e) { tester = false; }
  if (tester) { try { const P = (await getDocs(collection(db, 'pending2627'))).docs.map((d) => ({ id: d.id, ...d.data() })); const by = {}; P.forEach((p) => { if (p.studentId) by[p.studentId] = p; else unmatched.push(p); });
    // children in the pending report have dues; every other 2026–27 student is not in it, so has no dues
    studs.forEach((x) => { const p = by[x.id]; if (p) x.fees2627 = { total: p.total, paid: p.paid, discount: 0, pending: p.pending, overdue: 0, _test: true }; else if (x.existing && P.length) x.fees2627 = { nodues: true, pending: 0, _test: true }; else delete x.fees2627; }); } catch (e) { tester = false; } }
  else studs.forEach((x) => delete x.fees2627);
  const canImport = tester;
  const F = { y: S.feeYear || '2027–28', q: '', c: '', g: '', sec: '', st: '', n: 50 };
  // a child who has left (TC) still shows while 2026–27 dues are pending, so the money is not lost from the list
  const all = () => studs.filter((s) => (s.status !== 'Withdrawn' || (F.y === '2026–27' && s.fees2627 && !s.fees2627.nodues)) && (camp === 'BOTH' || s.campus === camp)).map((s) => ({ s, r: feeRow(s, F.y) })).filter((x) => x.r);
  const cls = (s) => `${s.grade || ''}${s.section ? ' – ' + s.section : ''}${F.y === '2027–28' && s.existing && contPlan(s) ? ' → ' + contPlan(s).next : ''}${s.status === 'Withdrawn' ? ' · Left (TC)' : ''}`;
  pane.innerHTML = `<div class="card"><div class="row" style="align-items:center"><h2 class="grow" style="margin:0">Fees</h2>
      <label for="fy" class="small muted" style="margin:0">Academic year</label><select id="fy" style="width:auto">${FEE_YEARS.map((y) => `<option ${y === F.y ? 'selected' : ''}>${y}</option>`).join('')}</select></div>
      <div id="ftot" class="row" style="gap:12px;margin-top:12px"></div></div>
    <div id="fnote"></div>
    <div class="card filters"><div class="row"><input id="fq" class="grow" style="min-width:200px" placeholder="Search name, adm. no., father, mobile">
      ${camp === 'BOTH' ? `<select id="fc" style="width:auto"><option value="">Both campuses</option><option value="SMART">Smart</option><option value="STAR">Star</option></select>` : ''}
      <select id="fg" style="width:auto"><option value="">All classes</option>${GRADES.map((g) => `<option>${g}</option>`).join('')}</select>
      <select id="fs" style="width:auto"><option value="">All sections</option>${['A', 'B', 'C', 'D'].map((x) => `<option>${x}</option>`).join('')}</select>
      <select id="fst" style="width:auto"><option value="">All status</option><option>Pending</option><option>Part paid</option><option>Overdue</option><option>Paid</option><option>No dues</option></select>
      <button class="btn ghost small" id="fdl">Download (Excel / CSV)</button></div>
      <div class="row pagerrow" style="margin-top:10px;align-items:center">${pagerHtml('fpg')}<span id="fcnt" class="small muted"></span></div></div>
    <div class="card"><div id="flist" class="scroll freeze"></div></div>
    ${canImport ? `<div class="card" data-fold data-key="fees-imp"><h2>Load the 2026–27 pending report <span class="fsum">🔒 test run</span></h2>
      <p class="muted small" style="margin:0 0 8px">SchoolBridge pending report for each campus (file name with “mvm” = Smart, “vil” = Star). One figure per child: <b>Total Due</b>. Children are matched by mobile number and name; anything not matched is listed. Only the VP, both Admin Managers and both accounts logins can see it.</p>
      <input type="file" id="fimp" accept=".xlsx,.xls,.csv"><div id="fimpv"></div></div>` : ''}`;
  const fpg = pager('fpg', () => draw());
  const draw = () => {
    let rows = all().filter(({ s }) => !F.c || s.campus === F.c);
    const tot = rows.reduce((t, x) => ({ total: t.total + x.r.total, paid: t.paid + x.r.paid, disc: t.disc + x.r.disc, pending: t.pending + x.r.pending, overdue: t.overdue + x.r.overdue }), { total: 0, paid: 0, disc: 0, pending: 0, overdue: 0 });
    rows = rows.filter(({ s, r }) => {
      const t = [s.name, s.admissionNo, s.fatherName, s.parentName, s.parentMobile].join(' ').toLowerCase();
      return (!F.q || t.includes(F.q)) && (!F.g || s.grade === F.g) && (!F.sec || s.section === F.sec) && (!F.st || feeStatus(r, F.y)[0] === F.st);
    }).sort((a, b) => GRADES.indexOf(a.s.grade) - GRADES.indexOf(b.s.grade) || String(a.s.section || '').localeCompare(String(b.s.section || '')) || String(a.s.name).localeCompare(String(b.s.name)));
    const box = (l, v, c) => `<div class="note" style="flex:1;min-width:150px;margin:0"><div class="small muted">${l}</div><div style="font-size:20px;font-weight:700;${c ? 'color:' + c : ''}">${rupees(v)}</div></div>`;
    const um = F.y === '2026–27' ? unmatched.filter((u) => !F.c || u.campus === F.c) : [];
    $('#ftot').innerHTML = F.y === '2026–27'
      ? box(`Year's fee – ${rows.filter((x) => !x.r.nodues).length} children with dues`, tot.total) + box('Collected', tot.paid, '#0B7A1F') + box('Pending', tot.pending, '#B3261E') + (um.length ? box(`Not matched (${um.length})`, um.reduce((t, u) => t + (Number(u.pending) || 0), 0), '#B86E00') : '')
      : box('Total fee', tot.total) + box('Collected', tot.paid, '#0B7A1F') + box('Concessions / benefit', tot.disc) + box('Pending', tot.pending, '#B3261E');
    const none = F.y === '2026–27' && !studs.some((s) => s.fees2627), test = F.y === '2026–27';
    $('#fnote').innerHTML = test && !none ? `<div class="card" style="border-left:4px solid #E9A13B;padding:12px 16px">🔒 <b>Test run</b> – only the VP, both Admin Managers and both accounts logins see these figures. Parents see nothing; reminders and fee collection are off until it is published. Children not in the pending report show <b>No dues</b>.
      ${um.length ? `<details style="margin-top:8px"><summary><b>${um.length} children in the report not matched</b> · ${rupees(um.reduce((t, u) => t + (Number(u.pending) || 0), 0))} – check these, not counted in the list</summary><div class="scroll"><table data-tbl-own style="font-size:13px;margin-top:6px"><tr><th>Campus</th><th>Name in the report</th><th>Class</th><th>Mobile</th><th>Pending</th><th>Why</th></tr>${um.map((u) => `<tr><td>${esc(campShort(u.campus))}</td><td><b>${esc(String(u.nameInFile || '').toUpperCase())}</b></td><td>${esc(u.classInFile || '')}</td><td>${esc(u.mobile || '')}</td><td>${rupees(u.pending)}</td><td class="small muted">${esc(u.why || '')}</td></tr>`).join('')}</table></div></details>` : ''}</div>` : '';
    $('#fcnt').innerHTML = none ? '' : `<b>${rows.length}</b> children`;
    $('#flist').innerHTML = none ? `<p class="muted">${tester ? 'No 2026–27 pending loaded yet – load the pending report below.' : '2026–27 pending is not published yet.'}</p>` : `
      <table class="stu" data-tbl-own><tr><th>Adm. No.</th><th>Name</th><th>Father</th><th>Class</th>${F.c || camp !== 'BOTH' ? '' : '<th>Campus</th>'}<th>${test ? 'Year\'s fee' : 'Fee (after concession)'}</th><th>Paid</th><th>Pending</th><th>Status</th><th></th></tr>
      ${fpg.slice(rows).map(({ s, r }) => { const st = feeStatus(r, F.y); return `<tr><td>${esc(s.admissionNo || '–')}</td><td><a href="#" class="nlink" data-vw="${esc(s.id)}"><b>${esc(s.name)}</b></a></td><td class="small">${esc(s.fatherName || s.parentName || '')}</td><td>${esc(cls(s))}</td>${F.c || camp !== 'BOTH' ? '' : `<td class="small">${campShort(s.campus)}</td>`}
        <td>${r.nodues ? '<span class="muted">–</span>' : rupees(r.total - r.disc)}</td><td>${r.nodues ? '<span class="muted">–</span>' : rupees(r.paid)}</td><td><b>${rupees(r.pending)}</b></td><td><span class="pill ${st[1]}">${st[0]}</span></td>
        <td>${r.pending > 0 && !test ? `<div class="row" style="gap:6px;flex-wrap:nowrap"><button class="btn small" data-col="${esc(s.id)}">Collect</button><a class="btn ghost small" target="_blank" rel="noopener" href="https://wa.me/91${esc(mobile10(s.parentMobile))}?text=${encodeURIComponent(feeReminder(s, r, F.y))}">Remind</a></div>` : ''}</td></tr>`; }).join('')}</table>
`;
    $$('[data-col]').forEach((b) => (b.onclick = () => collectFee(studs.find((x) => x.id === b.dataset.col), F.y, () => paneFees())));
    $$('[data-vw]').forEach((b) => (b.onclick = (e) => { e.preventDefault(); studentDetail(studs.find((x) => x.id === b.dataset.vw)); }));
    $('#fdl').onclick = () => downloadCsv(`Fees ${F.y}${test ? ' (test run)' : ''} ${todayIso()}.csv`, test
      ? [['Adm No', 'Name', 'Father', 'Class', 'Section', 'Campus', 'Mobile', "Year's fee", 'Paid', 'Pending', 'Status'], ...rows.map(({ s, r }) => [s.admissionNo, s.name, s.fatherName || s.parentName, s.grade, s.section, campShort(s.campus), s.parentMobile, r.total, r.paid, r.pending, feeStatus(r, F.y)[0]]),
        ...um.map((u) => ['', String(u.nameInFile || '').toUpperCase() + ' (not matched)', '', u.classInFile, '', campShort(u.campus), u.mobile, u.total, u.paid, u.pending, 'Not matched'])]
      : [['Adm No', 'Name', 'Father', 'Class', 'Section', 'Campus', 'Mobile', 'Total', 'Concession / benefit', 'Paid', 'Pending', 'Status'], ...rows.map(({ s, r }) => [s.admissionNo, s.name, s.fatherName || s.parentName, s.grade, s.section, campShort(s.campus), s.parentMobile, r.total, r.disc, r.paid, r.pending, feeStatus(r, F.y)[0]])]);
  };
  $('#fy').onchange = () => { F.y = S.feeYear = $('#fy').value; fpg.reset(); draw(); };
  [['#fq', 'q'], ['#fc', 'c'], ['#fg', 'g'], ['#fs', 'sec'], ['#fst', 'st']].forEach(([id, k]) => { const el = $(id); if (el) el.oninput = el.onchange = () => { F[k] = k === 'q' ? el.value.trim().toLowerCase() : el.value; fpg.reset(); draw(); }; });
  if ($('#fimp')) $('#fimp').onchange = () => importFees2627($('#fimp').files[0], $('#fimpv'), studs, () => { S.feeYear = '2026–27'; paneFees(); });
  foldCards(pane); freezeBar(pane); draw();
}
function feeReminder(s, r, y) {
  const c = s.campus === 'STAR' ? 'Star Campus, Villivakkam – 94980 70404' : 'Smart Campus, Madhavaram – 96777 92342';
  return `Assalamu Alaikum WRWB and Warm Greetings, ${s.parentName || ''},\n\nThis is a gentle reminder from Elite Global School. The ${y} fee balance for ${s.name} (${s.grade}) is ${rupees(r.pending)}.` +
    (y === '2027–28' ? ' Term 1 is due by 5 February 2027.' : ' Please clear it at the earliest, and in any case by 5 February 2027.') +
    `\n\nYou can pay at the campus office. If already paid, please ignore this message.\n\n— Accounts, ${c}`;
}
function collectFee(s, y, done) {
  const r = feeRow(s, y) || { pending: 0 }, du = feeDues(s, y) || {};
  const FOR = y === '2027–28' ? ['Term 1 fee (with learning kit)', 'Term 2 fee', 'Full year fee', 'Transport', 'Other'] : ['2026–27 fee balance', 'Transport', 'Other'];
  const m = modalBox(`Collect fee – ${esc(s.name)}`, `<p class="small muted">${esc(s.grade || '')} · ${campShort(s.campus)} Campus · Adm. No. ${esc(s.admissionNo || '–')} · ${y} pending <b>${rupees(r.pending)}</b></p>
    <div class="grid2"><div><label for="cfor">For</label><select id="cfor">${FOR.map((x) => `<option>${x}</option>`).join('')}</select></div>
    <div><label for="camt">Amount (₹)</label><input id="camt" type="number" min="1" value=""><div class="small muted" id="camtw"></div></div>
    <div><label for="cmode">Mode</label><select id="cmode">${['Cash', 'UPI', 'Card', 'Cheque', 'Bank transfer'].map((x) => `<option>${x}</option>`).join('')}</select></div>
    <div><label for="cref">Reference (UPI / cheque no.)</label><input id="cref"></div>
    <div><label for="cday">Date received</label><input id="cday" type="date" value="${todayIso()}"></div></div>
    <button class="btn block" id="csave2" style="margin-top:12px">Save and make receipt</button>`);
  const amtFor = (f) => (/^Term 1/.test(f) ? du.t1 : /^Term 2/.test(f) ? du.t2 : /^Full year/.test(f) ? du.full : /2026–27/.test(f) ? r.pending : 0);
  const fill = () => { const f = $('#cfor', m).value, a = amtFor(f); $('#camt', m).value = a || ''; $('#camtw', m).textContent = a ? 'Filled in from the fee – change it for a part payment.' : /Transport|Other/.test(f) ? 'Type the amount.' : 'Nothing due for this.'; };
  if (y === '2027–28') $('#cfor', m).value = du.t1 ? FOR[0] : du.t2 ? FOR[1] : FOR[0];
  $('#cfor', m).onchange = fill; fill();
  $('#csave2', m).onclick = () => busy($('#csave2', m), async () => {
    const amount = Number($('#camt', m).value);
    if (!(amount > 0)) return toast('Enter the amount.');
    if (['Cheque', 'Bank transfer', 'UPI'].includes($('#cmode', m).value) && !$('#cref', m).value.trim()) return toast('Enter the reference number.');
    try {
      const txnTotal = await dupPayCheck(s, 'fee', $('#cref', m).value.trim(), amount);
      const rno = await newReceiptNo(s.campus);
      const rec = { amount, txnTotal, mode: $('#cmode', m).value, ref: $('#cref', m).value.trim(), at: $('#cday', m).value + 'T' + new Date().toTimeString().slice(0, 8), by: S.profile.name || S.profile.mobile, for: $('#cfor', m).value, year: y, rno };
      const b = writeBatch(db);
      b.update(doc(db, 'students', s.id), { feePays: arrayUnion(rec), updated: serverTimestamp(), history: arrayUnion(historyEntry(`${rec.for} (${y}) ${rupees(amount)} received (${rec.mode}${rec.ref ? ', ' + rec.ref : ''}) – receipt ${rno}`)) });
      b.set(doc(db, 'receipts', rno.replace(/\//g, '-')), receiptDoc(s, 'fee', rec));
      await b.commit(); cacheClear(); m.remove(); toast(`Saved – receipt ${rno}`); done && done();
    } catch (e) { toast(niceError(e)); }
  });
}
// 2026–27 pending report (SchoolBridge "Pending report", one row per unpaid instalment) → the locked store pending2627/{studentId}
// TEST RUN: never written on the child's record, so parents and other staff cannot see it. One figure per child: Total Due
// (after special concessions the instalment rows may not add up – Total Due is what is pending; VP, 29 Dec 2026).
async function importFees2627(file, box, studs, done) {
  if (!file) return;
  box.innerHTML = '<p class="muted small">Reading the file…</p>';
  let rows; try { rows = await readTable(file); } catch (e) { box.innerHTML = `<p class="err">${esc(niceError(e))}</p>`; return; }
  const num = (v) => Number(String(v ?? '').replace(/[^0-9.-]/g, '')) || 0;
  const nk = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, '');   // readTable gives headings as "totaldue", "insno" …
  const get = (r, k) => { const h = Object.keys(r).find((x) => nk(x) === nk(k)); return h ? String(r[h] ?? '').trim() : ''; };
  const H = rows.length ? Object.keys(rows[0]).map(nk) : [];
  if (!['name', 'number', 'class', 'totaldue'].every((k) => H.includes(k))) { box.innerHTML = '<p class="err">This is not the pending report (columns Name, Number, Class, Total Fee, Total Paid, Total Due, Ins No …).</p>'; return; }
  const camp = /mvm|madhav|smart/i.test(file.name) ? 'SMART' : /vil|star/i.test(file.name) ? 'STAR' : '';
  if (!camp) { box.innerHTML = '<p class="err">Which campus is this file? Its name should contain “mvm” (Smart) or “vil” (Star), as SchoolBridge names it.</p>'; return; }
  const ROM = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
  const grade = (g) => { g = String(g || '').trim().toLowerCase(); if (/pre/.test(g)) return 'Pre-KG'; if (/lkg/.test(g)) return 'LKG'; if (/ukg/.test(g)) return 'UKG'; const n = ROM[g] || Number((g.match(/\d+/) || [])[0]); return n ? 'Grade ' + n : ''; };
  const words = (x) => String(x || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter((w) => w.length > 1);
  const like = (a, b) => { const A = words(a).filter((w) => w.length > 2), B = words(b).filter((w) => w.length > 2); return A.length > 0 && B.length > 0 && A.filter((w) => B.some((v) => v.startsWith(w.slice(0, 4)) || w.startsWith(v.slice(0, 4)))).length / Math.min(A.length, B.length) >= 0.5; };
  // one child = one (mobile, name, class); the instalment rows are kept for reference only
  const kids = new Map();
  rows.forEach((r) => {
    const name = get(r, 'name').replace(/\s+/g, ' ').trim(), mob = mobile10(get(r, 'number')), cl = get(r, 'class'); if (!name) return;
    const k = `${mob}|${name.toUpperCase()}|${cl}`;
    if (!kids.has(k)) kids.set(k, { name, mob, cl, g: grade(cl), sec: get(r, 'section'), total: num(get(r, 'total fee')), paid: num(get(r, 'total paid')), pending: num(get(r, 'total due')), inst: [] });
    kids.get(k).inst.push({ no: get(r, 'ins no'), due: get(r, 'due date'), amount: num(get(r, 'installment amount')), discount: num(get(r, 'discount')), paid: num(get(r, 'paid amount')), left: num(get(r, 'due amount')) });
  });
  const pool = studs.filter((k) => k.existing && k.status !== 'Withdrawn' && (k.campus === camp || !k.campus));
  const mobs = (k) => [k.parentMobile, k.fatherMobile, k.motherMobile, k.otherMobile, k.mobile].map(mobile10).filter((m) => m.length === 10);
  const plan = [], miss = [], used = new Set();
  [...kids.values()].forEach((x) => {
    let c = pool.filter((k) => !used.has(k.id) && mobs(k).includes(x.mob));
    // brothers and sisters share a mobile: same class first, then the closest name
    const score = (k) => { const A = words(x.name).filter((w) => w.length > 2), B = words(k.name).filter((w) => w.length > 2); return A.filter((w) => B.some((v) => v === w || v.startsWith(w.slice(0, 5)) || w.startsWith(v.slice(0, 5)))).length; };
    const best = (L) => { if (L.length < 2) return L; const g = L.filter((k) => x.g && k.grade === x.g); if (g.length === 1) return g; const M = g.length ? g : L, top = Math.max(...M.map(score)); const T = M.filter((k) => score(k) === top); return top > 0 && T.length === 1 ? T : M; };
    if (c.length > 1) c = best(c.filter((k) => like(k.name, x.name)));
    if (c.length === 1 && !like(c[0].name, x.name) && !(x.g && c[0].grade === x.g)) c = [];   // same number but a different child
    if (!c.length) { c = best(pool.filter((k) => !used.has(k.id) && like(k.name, x.name) && (!x.g || k.grade === x.g))); }
    if (c.length !== 1) { miss.push({ ...x, why: c.length ? 'more than one child matches' : 'no child found with this mobile or name' }); return; }
    used.add(c[0].id); plan.push({ s: c[0], x });
  });
  const sum = (a) => a.reduce((t, p) => t + (p.x || p).pending, 0);
  box.innerHTML = `<div class="note" style="margin-top:10px"><b>${campusName(camp)} Campus · ${kids.size} children in the file · ${rupees(sum([...kids.values()]))} pending</b><br>
    ${plan.length} matched (${rupees(sum(plan))})${miss.length ? ` · <b style="color:#B3261E">${miss.length} not matched (${rupees(sum(miss))})</b> – kept and listed, not lost` : ''}
    ${miss.length ? `<table style="font-size:12.5px;margin-top:6px">${miss.map((m) => `<tr><td><b>${esc(m.name)}</b></td><td>${esc(m.cl)}</td><td>${esc(m.mob)}</td><td>${rupees(m.pending)}</td><td class="small muted">${esc(m.why)}</td></tr>`).join('')}</table>` : ''}
    <details style="margin-top:6px"><summary>Check the matches</summary><table style="font-size:12.5px">${plan.map(({ s, x }) => `<tr><td>${esc(x.name)} <span class="muted">${esc(x.cl)}</span></td><td>→ <b>${esc(s.name)}</b> ${esc(s.grade || '')}${s.section ? ' ' + esc(s.section) : ''}</td><td>${rupees(x.pending)}</td></tr>`).join('')}</table></details>
    <p class="small muted" style="margin:6px 0 0">🔒 Saved only where the five testers can see it. Importing a newer file for ${campusName(camp)} Campus replaces these figures.</p>
    <div class="row" style="margin-top:10px"><button class="btn" id="fgo">Save ${kids.size} children (test run)</button></div><div id="fgop" class="small muted"></div></div>`;
  $('#fgo').onclick = () => busy($('#fgo'), async () => {
    try {
      const at = new Date().toISOString(), by = S.profile.name || '', keep = new Set();
      const docs = [...plan.map(({ s, x }) => [s.id, { studentId: s.id, name: s.name, campus: camp, grade: s.grade || '', nameInFile: x.name, classInFile: x.cl, mobile: x.mob, total: x.total, paid: x.paid, pending: x.pending, inst: x.inst }]),
        ...miss.map((x) => [`U-${camp}-${x.mob}-${x.name.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 30)}`, { studentId: '', name: '', campus: camp, nameInFile: x.name, classInFile: x.cl, mobile: x.mob, total: x.total, paid: x.paid, pending: x.pending, inst: x.inst, why: x.why }])];
      for (let k = 0; k < docs.length; k += 200) { const b = writeBatch(db); docs.slice(k, k + 200).forEach(([id, d]) => { keep.add(id); b.set(doc(db, 'pending2627', id), { ...d, file: file.name, at, by }); }); await b.commit(); $('#fgop').textContent = `Saved ${Math.min(docs.length, k + 200)} of ${docs.length}…`; }
      // children of this campus who are no longer in the report (paid since) come off
      const old = (await getDocs(query(collection(db, 'pending2627'), where('campus', '==', camp)))).docs.filter((d) => !keep.has(d.id));
      for (let k = 0; k < old.length; k += 200) { const b = writeBatch(db); old.slice(k, k + 200).forEach((d) => b.delete(d.ref)); await b.commit(); }
      toast(`${campusName(camp)} Campus: ${docs.length} children saved (test run)${old.length ? `, ${old.length} no longer pending taken off` : ''}.`); done && done();
    } catch (e) { $('#fgop').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; }
  });
}

// ---------- Payments & receipts (Accounts, Admin office, Management) ----------
async function panePayments() {
  const pane = $('#pane');
  pane.innerHTML = '<div class="card muted">Loading…</div>';
  let rcs = [], studs = [];
  try {
    [rcs, studs] = await Promise.all([cachedList('receipts', async () => (await getDocs(query(collection(db, 'receipts'), limit(10000)))).docs.map((d) => ({ _id: d.id, ...d.data() }))), loadStudents()]);
  } catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  const camp = myCampus();
  if (camp !== 'BOTH') rcs = rcs.filter((r) => r.campus === camp);
  // payments on children's records that have no receipt yet (older payments, or an online one being finished)
  const have = new Set(rcs.flatMap((r) => [r.key, r.rno]));
  const missing = [];
  studs.forEach((k) => paymentsOf(k).forEach((x) => { const key = `${k.id}|${x.kind}|${x.rec.ref || x.rec.at}`; if (!have.has(key) && !(x.rec.rno && have.has(x.rec.rno))) missing.push({ k, x, key }); }));
  const td = todayIso(), first = td.slice(0, 8) + '01';
  const modes = [...new Set(rcs.map((r) => (r.mode || '').replace(/^Online.*/, 'Online')).filter(Boolean))].sort();
  pane.innerHTML = `<div class="card filters"><div class="row"><input id="pq" class="grow" style="min-width:200px" placeholder="Search name, mobile, receipt or ref. no.">
      <label class="small muted" style="align-self:center">From</label><input id="pf" type="date" value="${first}" style="width:auto"><label class="small muted" style="align-self:center">To</label><input id="pt" type="date" value="${td}" style="width:auto">
      ${camp === 'BOTH' ? '<select id="pc" style="width:auto"><option value="">Both campuses</option><option value="SMART">Smart</option><option value="STAR">Star</option></select>' : '<select id="pc" style="display:none"><option value=""></option></select>'}
      <select id="pk" style="width:auto"><option value="">All fees</option>${['app', 'advance', 'balance'].map((k) => `<option value="${k}">${esc(KIND_NAME(k))}</option>`).join('')}</select>
      <select id="pm" style="width:auto"><option value="">All modes</option>${modes.map((m) => `<option>${esc(m)}</option>`).join('')}</select>
      <select id="ps" style="width:auto"><option value="new">Sort: Newest first</option><option value="old">Sort: Oldest first</option><option value="amt">Sort: Amount (high–low)</option><option value="rno">Sort: Receipt No.</option></select></div>
    <div class="row pagerrow" style="margin-top:10px;align-items:center">${pagerHtml('pp')}<button class="btn ghost small" id="pdl">Download (Excel / CSV)</button><button class="btn ghost small" id="pprint">Print shown receipts</button></div>
    <div id="ptot" class="small" style="margin-top:8px"></div></div>
    ${missing.length && ['admin', 'accounts', 'office'].includes(myRole()) ? `<div class="card" style="border-color:#EBAD65"><b>${missing.length} payment(s) have no receipt number yet</b> (paid before receipts started, or just paid online). <button class="btn small" id="pfix" style="margin-left:8px">Give them receipt numbers now</button><div id="pfixout" class="small muted"></div></div>` : ''}
    <div class="card"><div class="scroll freeze"><table class="stu" id="pl"></table></div></div>`;
  freezeBar(pane);
  let rows = [];
  const pg = pager('pp', () => drawPage());
  const draw = () => { pg.reset(); drawPage(); };
  const day = (r) => new Date(new Date(r.at).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const drawPage = () => {
    const q = $('#pq').value.trim().toLowerCase(), f = $('#pf').value, t = $('#pt').value, c = $('#pc').value, k = $('#pk').value, m = $('#pm').value;
    rows = rcs.filter((r) => (!f || day(r) >= f) && (!t || day(r) <= t) && (!c || r.campus === c) && (!k || r.kind === k) && (!m || (r.mode || '').replace(/^Online.*/, 'Online') === m)
      && (!q || [r.name, r.parentName, r.mobile, r.rno, r.ref, r.cfTxn, r.cfOrder, r.admissionNo, r.appSlNo].join(' ').toLowerCase().includes(q)));
    // receipts that share one UPI / bank reference: show the split, and flag more receipted than was paid
    REFG = {}; rcs.filter((x) => !x.void && x.ref && String(x.ref).trim().length >= 4).forEach((x) => { const g = (REFG[x.ref] = REFG[x.ref] || { n: 0, sum: 0, total: 0 }); g.n++; g.sum += Number(x.amount || 0); g.total = Math.max(g.total, Number(x.txnTotal) || 0); });
    const SO = { new: (a, b) => String(b.at).localeCompare(String(a.at)), old: (a, b) => String(a.at).localeCompare(String(b.at)), amt: (a, b) => b.amount - a.amount, rno: (a, b) => a.rno.localeCompare(b.rno) };
    rows.sort(SO[$('#ps').value]);
    const live = rows.filter((r) => !r.void), tot = live.reduce((a, r) => a + r.amount, 0);
    const byK = {}, byM = {}; live.forEach((r) => { byK[r.feeName] = (byK[r.feeName] || 0) + r.amount; const mm = (r.mode || '').replace(/^Online.*/, 'Online'); byM[mm] = (byM[mm] || 0) + r.amount; });
    $('#ptot').innerHTML = `<b>${live.length}</b> receipts · Total <b>${rupees(tot)}</b> · ${Object.entries(byK).map(([a, v]) => `${esc(a)}: ${rupees(v)}`).join(' · ')} <span class="muted">| ${Object.entries(byM).map(([a, v]) => `${esc(a)}: ${rupees(v)}`).join(' · ')}</span>`;
    $('#pl').innerHTML = rows.length ? `<tr><th>Receipt No.</th><th>Date</th><th>Student</th><th>Class</th><th>Campus</th><th>Fee</th><th style="text-align:right">Amount</th><th>Mode · Ref.</th><th></th></tr>` + pg.slice(rows).map((r) => `<tr>
      <td><b class="nowrap">${esc(r.rno)}</b>${r.void ? '<div><span class="pill r">Cancelled</span></div>' : ''}</td><td class="nowrap">${esc(fmtDate(r.at))}</td><td><b>${esc(r.name)}</b><div class="small muted">${esc(r.parentName)} · ${esc(r.mobile)}</div></td><td>${esc(r.grade)}</td><td>${campShort(r.campus)}</td>
      <td class="small">${esc(r.feeName)}</td><td style="text-align:right"><b>${Number(r.amount).toLocaleString('en-IN')}</b></td><td class="small" style="max-width:220px;overflow-wrap:anywhere">${esc(prettyMode(r.mode))}${r.cfTxn ? '<br>Cashfree txn <b>' + esc(r.cfTxn) + '</b>' : ''}${r.ref ? '<br><span class="muted">' + esc(r.ref) + '</span>' + refNote(r) : ''}</td>
      <td class="nowrap"><button class="btn ghost small" data-rp="${esc(r._id)}">Receipt</button>${myRole() === 'admin' && !r.void ? ` <button class="linkbtn small" data-rv="${esc(r._id)}">Cancel</button>` : ''}</td></tr>`).join('') : '<tr><td class="muted">No receipts for these filters.</td></tr>';
    $$('[data-rp]').forEach((b) => (b.onclick = () => openReceipts([rcs.find((r) => r._id === b.dataset.rp)])));
    $$('[data-rv]').forEach((b) => (b.onclick = () => busy(b, async () => {
      const r = rcs.find((x) => x._id === b.dataset.rv), why = await askText(`Cancel receipt ${r.rno}? Type the reason (the number is kept, marked Cancelled):`);
      if (!why) return;
      try { await updateDoc(doc(db, 'receipts', r._id), { void: true, voidWhy: why, voidBy: S.profile.name || '', voidAt: new Date().toISOString() }); r.void = true; drawPage(); toast('Receipt cancelled.'); } catch (e) { toast(niceError(e)); }
    })));
  };
  ['#pq', '#pf', '#pt', '#pc', '#pk', '#pm', '#ps'].forEach((k) => ($(k).oninput = $(k).onchange = draw));
  $('#pdl').onclick = () => downloadCsv(`EGS receipts ${$('#pf').value} to ${$('#pt').value}.csv`, [['Receipt No.', 'Date', 'Student', 'Class', 'Campus', 'Admission / Application No.', 'Parent', 'Mobile', 'Fee', 'Amount', 'Mode', 'Reference', 'Cashfree transaction ID', 'Cashfree order ID', 'Received by', 'Cancelled'],
    ...rows.map((r) => [r.rno, day(r), r.name, r.grade, campusName(r.campus), r.admissionNo || r.appSlNo, r.parentName, r.mobile, r.feeName, r.amount, r.mode, r.ref, r.cfTxn || '', r.cfOrder || '', r.by, r.void ? 'Yes – ' + (r.voidWhy || '') : ''])]);
  $('#pprint').onclick = () => (rows.length > 200 ? toast('Please narrow the filters to 200 receipts or fewer.') : openReceipts(rows));
  const fx = $('#pfix');
  if (fx) fx.onclick = () => busy(fx, async () => {
    let n = 0;
    for (const { k, x } of missing) {
      try {
        if (x.rec.rno) { await setDoc(doc(db, 'receipts', x.rec.rno.replace(/\//g, '-')), receiptDoc(k, x.kind, x.rec)); }
        else {
          const rno = await newReceiptNo((k.application || {}).campus || k.campus), r = { ...x.rec, rno }, b = writeBatch(db);
          if (x.kind === 'app') b.update(doc(db, 'students', k.id), { appFee: r });
          else if (x.kind === 'advance') b.update(doc(db, 'students', k.id), { advanceFee: r });
          else { k.payments = (k.payments || []).map((p) => (p === x.rec ? r : p)); b.update(doc(db, 'students', k.id), { payments: k.payments }); }
          b.set(doc(db, 'receipts', rno.replace(/\//g, '-')), receiptDoc(k, x.kind, r));
          await b.commit();
        }
        n++; $('#pfixout').textContent = `${n} of ${missing.length} done…`;
      } catch (e) { $('#pfixout').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; return; }
    }
    toast(`${n} receipts made.`); panePayments();
  });
  draw();
}

// ---------- Recruitment: vacancies → candidates → HR screening → R1 written → R2 interview → R3 demo → decision → offer → onboarding → joined ----------
const REC_STAGES = ['Applied', 'HR screening', 'R1 Written test', 'R2 Interview', 'R3 Demo class', 'Decision', 'Offer', 'Onboarding', 'Joined'];
const HR_CHECKS = ['Qualification and eligibility (B.Ed / D.El.Ed / TET as needed)', 'Experience verified', 'HR screening call', 'Salary within band', 'Notice period and joining date', 'Documents and ID', 'References checked'];
const ONBOARD = ['Offer letter issued', 'Offer accepted and signed', 'Certificates and ID copies collected', 'Photo, bank and PAN details', 'Added to the staff list (Employee ID)', 'App login given', 'Staff handbook and induction', 'Joined on the joining date'];
const ROUNDS = [['R1 Written test', 'r1'], ['R2 Interview', 'r2'], ['R3 Demo class', 'r3']];
const REC_SOURCES = ['Walk-in', 'Naukri', 'Indeed', 'LinkedIn', 'Referral', 'WhatsApp', 'Newspaper', 'Website', 'Other'];
const recPill = (c) => c.status === 'Rejected' ? '<span class="pill r">Rejected</span>' : c.status === 'On hold' ? '<span class="pill y">On hold</span>' : c.status === 'Withdrawn' ? '<span class="pill">Withdrawn</span>' : `<span class="pill ${c.stage === 'Joined' ? 'g' : ''}">${esc(c.stage || 'Applied')}</span>`;
async function canNo() {
  const ref = doc(db, 'counters', 'can-no');
  const n = await runTransaction(db, async (tx) => { const c = await tx.get(ref); const v = (c.exists() ? c.data().n || 0 : 1) + 1; tx.set(ref, { n: v }); return v; });   // CAN-0001 came from the old portal
  return 'CAN-' + String(n).padStart(4, '0');
}
// The school's vacancy list for 2027–28 (VP, 18 Dec 2026). Hindi and Biology are priorities.
const VACANCY_LIST = [
  ...['English', 'Biology', 'Hindi', 'Social Science', 'Physical Education'].map((x) => ['TGT', x, 'SMART', 1, x === 'Physical Education' ? 'Male candidate' : x === 'Hindi' || x === 'Biology' ? 'Priority' : '']),
  ...['English', 'Mathematics', 'EVS / Science', 'Social Studies', 'Hindi', 'Tamil', 'Arabic', 'Computer Science', 'Art & Craft', 'Music', 'Physical Education'].map((x) => ['PRT', x, 'BOTH', x === 'Hindi' ? 2 : 1]),
  ['Lab Assistant', 'Science labs', 'SMART', 1], ['Librarian', 'Library', 'BOTH', 1], ['Senior HR', 'Human resources', 'BOTH', 1],
  ['Head of Marketing', 'Marketing, admissions and media', 'BOTH', 1], ['Media Executive', 'Photos, video, social media', 'BOTH', 1],
  ['Admission Counsellor', 'Admissions', 'BOTH', 1], ['Driver', 'Transport', 'BOTH', 2], ['Attender', 'Support staff', 'BOTH', 2],
];
async function paneRecruit() {
  const pane = $('#pane');
  pane.innerHTML = '<div class="card muted">Loading…</div>';
  let vac = [], cans = [];
  try {
    [vac, cans] = await Promise.all([getDocs(collection(db, 'vacancies')).then((x) => x.docs.map((d) => ({ id: d.id, ...d.data() }))), getDocs(collection(db, 'candidates')).then((x) => x.docs.map((d) => ({ id: d.id, ...d.data() })))]);
  } catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  const active = cans.filter((c) => !['Rejected', 'Withdrawn'].includes(c.status) && c.stage !== 'Joined');
  const byStage = {}; active.forEach((c) => (byStage[c.stage || 'Applied'] = (byStage[c.stage || 'Applied'] || 0) + 1));
  const month = todayIso().slice(0, 7);
  pane.innerHTML = `<div class="card"><div class="kpis" style="margin-top:0">${[['Open vacancies', vac.filter((v) => v.status !== 'Closed').reduce((a, v) => a + (Number(v.openings) || 1) - cans.filter((c) => c.vacancyId === v.id && c.stage === 'Joined').length, 0)], ['Candidates in process', active.length], ['In interviews', (byStage['R1 Written test'] || 0) + (byStage['R2 Interview'] || 0) + (byStage['R3 Demo class'] || 0)], ['Offers out', (byStage.Offer || 0) + (byStage.Onboarding || 0)], ['Joined this month', cans.filter((c) => c.stage === 'Joined' && (c.joinedOn || '').slice(0, 7) === month).length]].map(([k, v]) => `<div class="kpi"><div class="small muted">${k}</div><b>${v}</b></div>`).join('')}</div>
      <div class="stagebar">${REC_STAGES.map((st) => `<span>${esc(st)} <b>${st === 'Joined' ? cans.filter((c) => c.stage === 'Joined').length : byStage[st] || 0}</b></span>`).join('')}</div></div>
    <div class="card" data-fold="${vac.length ? '' : 'open'}"><h2>Vacancies <span class="fsum" style="display:inline">${vac.filter((v) => v.status !== 'Closed').length} open</span></h2>
      <div class="scroll"><table class="stu"><tr><th>Position</th><th>Campus</th><th>Subject / area</th><th>Openings</th><th>Candidates</th><th>Fill by</th><th>Status</th><th></th></tr>
      ${vac.sort((a, b) => (a.status === 'Closed') - (b.status === 'Closed') || (a.fillBy || '').localeCompare(b.fillBy || '')).map((v) => `<tr><td><b>${esc(v.position)}</b></td><td>${campusName(v.campus)}</td><td>${esc(v.subject || '')}</td><td>${esc(v.openings || 1)}</td><td>${cans.filter((c) => c.vacancyId === v.id && !['Rejected', 'Withdrawn'].includes(c.status)).length}</td><td class="nowrap">${esc(dmy(v.fillBy))}</td><td>${v.status === 'Closed' ? '<span class="pill">Closed</span>' : '<span class="pill g">Open</span>'}</td><td><button class="linkbtn small" data-ev="${esc(v.id)}">Edit</button></td></tr>`).join('') || '<tr><td colspan="8" class="muted">No vacancies yet.</td></tr>'}</table></div>
      <div class="row" style="margin-top:10px;gap:8px"><button class="btn ghost small" id="addvac">+ Add vacancy</button>${vac.length < 10 ? '<button class="btn small" id="seedvac">Add our 2027–28 vacancy list</button>' : ''}</div></div>
    <div><div class="card filters"><div class="row"><input id="rq" class="grow" style="min-width:200px" placeholder="Search name, phone, CAN no., qualification">
      <select id="rv" style="width:auto"><option value="">All positions</option>${[...new Set(cans.map((c) => c.position).filter(Boolean))].sort().map((x) => `<option>${esc(x)}</option>`).join('')}</select>
      <select id="rs" style="width:auto"><option value="">All stages</option>${REC_STAGES.map((x) => `<option>${esc(x)}</option>`).join('')}</select>
      <select id="rt" style="width:auto"><option value="">Everyone (all candidates)</option><option value="active">In process</option><option value="On hold">On hold</option><option value="Rejected">Not selected (kept in the database)</option><option value="Withdrawn">Withdrawn</option><option value="Joined">Joined</option></select>
      <select id="rc" style="width:auto"><option value="">Any campus</option><option value="SMART">Smart</option><option value="STAR">Star</option><option value="BOTH">Both</option></select>
      <select id="ro" style="width:auto"><option value="new">Sort: Newest first</option><option value="old">Sort: Oldest first</option><option value="stage">Sort: Stage</option><option value="name">Sort: Name A–Z</option><option value="score">Sort: Best scores</option></select></div>
      <div class="row pagerrow" style="margin-top:10px;align-items:center">${pagerHtml('rp')}<button class="btn small" id="addcan">+ Add candidate</button><button class="btn ghost small" id="rdl">Download</button></div><div id="rcnt" class="small muted" style="margin-top:6px"></div></div>
    <div class="card"><div class="scroll freeze"><table class="stu" id="rl"></table></div></div></div><div id="obbox"></div>`;
  foldCards(pane); freezeBar(pane);
  const avg = (c) => { const xs = ROUNDS.map(([, k]) => c[k + 'Pct']).filter((x) => x !== undefined && x !== ''); return xs.length ? Math.round(xs.reduce((a, b) => a + Number(b), 0) / xs.length) : -1; };
  let rows = [];
  const pg = pager('rp', () => drawPage());
  const draw = () => { pg.reset(); drawPage(); };
  const drawPage = () => {
    const q = $('#rq').value.trim().toLowerCase(), v = $('#rv').value, st = $('#rs').value, t = $('#rt').value, c = $('#rc').value;
    rows = cans.filter((x) => (!v || x.position === v) && (!st || x.stage === st) && (!c || x.campus === c)
      && (t === '' || (t === 'active' ? !['Rejected', 'Withdrawn', 'On hold'].includes(x.status) && x.stage !== 'Joined' : t === 'Joined' ? x.stage === 'Joined' : x.status === t))
      && (!q || [x.name, x.phone, x.no, x.qualification, x.email].join(' ').toLowerCase().includes(q)));
    const SO = { new: (a, b) => String(b.applied || '').localeCompare(String(a.applied || '')), old: (a, b) => String(a.applied || '').localeCompare(String(b.applied || '')), stage: (a, b) => REC_STAGES.indexOf(b.stage) - REC_STAGES.indexOf(a.stage), name: (a, b) => (a.name || '').localeCompare(b.name || ''), score: (a, b) => avg(b) - avg(a) };
    rows.sort(SO[$('#ro').value]);
    $('#rcnt').innerHTML = `<b>${rows.length}</b> candidates`;
    $('#rl').innerHTML = rows.length ? `<tr><th>No.</th><th>Applied</th><th>Name</th><th>Position</th><th>Campus</th><th>Qualification · exp.</th><th>R1</th><th>R2</th><th>R3</th><th>Stage</th></tr>` + pg.slice(rows).map((x) => `<tr data-id="${esc(x.id)}">
      <td class="small nowrap">${esc(x.no || '')}</td><td class="nowrap">${esc(dmy(x.applied))}</td><td><b>${esc(x.name)}</b><div class="small muted">${esc(x.phone || '')}</div></td><td>${esc(x.position || '')}</td><td>${campusName(x.campus)}</td>
      <td class="small">${esc(x.qualification || '')}${x.experience !== undefined && x.experience !== '' ? ` · ${esc(x.experience)} yr` : ''}</td>${ROUNDS.map(([, k]) => `<td>${x[k + 'Pct'] !== undefined && x[k + 'Pct'] !== '' ? `<b>${esc(x[k + 'Pct'])}%</b>` : '–'}</td>`).join('')}<td>${recPill(x)}</td></tr>`).join('') : '<tr><td class="muted">No candidates match.</td></tr>';
    $$('#rl tr[data-id]').forEach((el) => (el.onclick = () => candidateView(cans.find((x) => x.id === el.dataset.id), () => paneRecruit())));
  };
  ['#rq', '#rv', '#rs', '#rt', '#rc', '#ro'].forEach((k) => ($(k).oninput = $(k).onchange = draw));
  $('#addcan').onclick = () => candidateForm(null, vac, () => paneRecruit());
  obListCard($('#obbox'));
  $('#addvac').onclick = () => vacancyForm(null, () => paneRecruit());
  if ($('#seedvac')) $('#seedvac').onclick = () => busy($('#seedvac'), async () => {
    const have = new Set(vac.map((v) => `${v.position}|${v.subject || ''}`.toLowerCase()));
    const todo = VACANCY_LIST.filter(([pos, sub]) => !have.has(`${pos}|${sub}`.toLowerCase()));
    if (!todo.length) return toast('These vacancies are already in the list.');
    if (!await askConfirm(`Add ${todo.length} vacancies (TGT English, Biology, Hindi, Social Science and PE; PRT for every subject; Lab Assistant, Librarian, Senior HR, Head of Marketing, Media Executive, Admission Counsellor, Drivers, Attenders)? You can edit or close any of them afterwards.`)) return;
    try {
      const b = writeBatch(db);
      todo.forEach(([position, subject, campus, openings, notes]) => b.set(doc(collection(db, 'vacancies')), { position, subject, campus, openings, status: 'Open', notes: notes || '', created: serverTimestamp(), updated: serverTimestamp() }));
      await b.commit(); toast(`${todo.length} vacancies added.`); paneRecruit();
    } catch (e) { toast(niceError(e)); }
  });
  $$('[data-ev]').forEach((b) => (b.onclick = () => vacancyForm(vac.find((v) => v.id === b.dataset.ev), () => paneRecruit())));
  $('#rdl').onclick = () => downloadCsv(`EGS candidates ${todayIso()}.csv`, [['No.', 'Applied', 'Name', 'Phone', 'Email', 'Position', 'Campus', 'Qualification', 'Experience', 'Current salary', 'Expected salary', 'Notice', 'Source', 'Stage', 'Status', 'R1 %', 'R2 %', 'R3 %', 'Decision', 'Offered salary', 'Joining date', 'Employee ID'],
    ...rows.map((x) => [x.no, x.applied, x.name, x.phone, x.email, x.position, campusName(x.campus), x.qualification, x.experience, x.currentSalary, x.expectedSalary, x.notice, x.source, x.stage, x.status, x.r1Pct, x.r2Pct, x.r3Pct, x.decision, x.offeredSalary, x.joiningDate, x.employeeId])]);
  draw();
}
// ---------- Class timetable (from the EGS Timetable System; subjects and times only – never teacher names) ----------
const TT_LIVE = { SMART: Date.UTC(2027, 0, 9, 18, 30) }; // Smart Campus: parents from 10 Jan 2027 (IST). Star Campus: not yet.
const ttFor = (k, staff) => !!k && !!k.existing && k.campus in TT_LIVE && (staff || Date.now() >= TT_LIVE[k.campus]);
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
function ttClass(tt, k) {
  const g = String(k.grade || ''), n = /(\d+)/.exec(g);
  const base = /pre/i.test(g) ? 'Pre KG' : /lkg/i.test(g) ? 'LKG' : /ukg/i.test(g) ? 'UKG' : n ? ROMAN[Number(n[1])] : '';
  const all = Object.keys((tt && tt.classes) || {});
  const cand = all.filter((c) => c === base || new RegExp('^' + base.replace(' ', '\\s*') + '[\\s-]+[A-Z]$', 'i').test(c));
  const sec = String(k.section || '').trim().toUpperCase();
  const hit = cand.find((c) => sec && c.toUpperCase().replace(/^.*[\s-]/, '') === sec && c !== base) || (cand.length === 1 ? cand[0] : '');
  return { hit, cand };
}
async function ttLoad(campus) {
  const id = campus === 'STAR' ? 'Star' : 'Smart';
  let x = null; try { const d = await getDoc(doc(db, 'timetable', id)); x = d.exists() ? d.data() : null; } catch (e) { x = null; }
  const old = !x || !x.syncedAt || Date.now() - Date.parse(x.syncedAt) > 6 * 3600e3;
  if (old) { const p = callAppr({ action: 'ttsync' }).catch(() => null); if (!x) { await p; try { const d = await getDoc(doc(db, 'timetable', id)); x = d.exists() ? d.data() : null; } catch (e) { x = null; } } }
  return x;
}
async function ttShow(k) {
  const m = modalBox(`Class timetable · ${esc(k.name)}`, '<div class="muted" id="ttb">Loading…</div>');
  const tt = await ttLoad(k.campus);
  const box = $('#ttb', m); if (!box) return;
  if (!tt) { box.textContent = 'The timetable is not available yet. Please try again later.'; return; }
  const { hit, cand } = ttClass(tt, k);
  let cls = hit || cand[0];
  if (!cls) { box.textContent = 'The timetable for this class is not available yet.'; return; }
  ttRender(box, tt, cls, !hit && cand.length > 1 ? cand : [], `${esc(k.grade || '')}${k.section ? ' – ' + esc(k.section) : ''} · ${esc(CAMPUSES[k.campus] || '')}`);
}
function ttRender(box, tt, cls, choices, sub) {
  const days = tt.days || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  const wd = new Date().toLocaleDateString('en-US', { weekday: 'long', timeZone: 'Asia/Kolkata' });
  let day = days.includes(wd) ? wd : days[0];
  const draw = () => {
    const rows = (tt.classes[cls] || {})[day] || {};
    const used = Object.keys(rows).map(Number), last = used.length ? Math.max(...used) : 0;
    const list = (tt.periods || []).filter((p) => p.type !== 'Period' || Number(String(p.slot).replace(/\D/g, '')) <= last)
      .filter((p, i, a) => p.type === 'Period' || p.type === 'Assembly' || a.slice(i + 1).some((q) => q.type === 'Period'));
    box.innerHTML = `${choices.length ? `<div class="row" style="gap:6px;flex-wrap:wrap;margin:6px 0">${choices.map((c) => `<button class="btn sm ${c === cls ? '' : 'ghost'}" data-tc="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
      ${sub ? `<div class="muted" style="margin:4px 0 8px">${sub}</div>` : ''}
      <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:10px">${days.map((d) => `<button class="btn sm ${d === day ? '' : 'ghost'}" data-td="${d}">${d.slice(0, 3)}</button>`).join('')}</div>
      <table class="tttab" style="width:100%;border-collapse:collapse">${list.map((p) => {
        const n = String(p.slot).replace(/\D/g, ''), dim = p.type !== 'Period', s2 = dim ? p.label : rows[n] || '–';
        return `<tr style="border-top:1px solid var(--line,#e5e7eb);${dim ? 'background:#f6f7fb;color:#64748b' : ''}"><td style="padding:8px 6px;white-space:nowrap;width:1%">${esc(p.start)}–${esc(p.end)}</td><td style="padding:8px 6px">${dim ? esc(s2) : `<small class="muted">${esc(p.label)}</small><br><b>${esc(s2)}</b>`}</td></tr>`;
      }).join('')}</table>
      <p class="muted" style="font-size:12px;margin:10px 0 0">Saturday plans and special days are shared separately by the school.</p>`;
    $$('[data-td]', box).forEach((b) => (b.onclick = () => { day = b.dataset.td; draw(); }));
    $$('[data-tc]', box).forEach((b) => (b.onclick = () => { cls = b.dataset.tc; draw(); }));
  };
  draw();
}
const TT_ORDER = ['Pre KG', 'LKG', 'UKG', ...ROMAN.slice(1)];
const ttSort = (a, b) => { const k = (c) => { const m = /^(Pre KG|LKG|UKG|[IVX]+)[\s-]*([A-Z]?)$/.exec(c) || [, c, '']; return [TT_ORDER.indexOf(m[1]), m[2]]; }; const x = k(a), y = k(b); return x[0] - y[0] || x[1].localeCompare(y[1]); };
// Management: see the class timetables exactly as parents will (subjects only)
async function paneTimetable() {
  const pane = $('#pane');
  pane.innerHTML = `<div class="card"><h2 style="margin-top:0">Class timetables</h2>
    <p class="muted" style="margin:0 0 10px">Exactly what parents see – subjects and times only, no teacher names. Copied from the <b>EGS Timetable System</b> sheet; changes there appear here within a few hours.</p>
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:6px"><span class="pill">Smart Campus: parents see it from <b>10 Jan 2027</b></span><span class="pill">Star Campus: <b>hidden from parents</b></span></div>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:end"><div><label for="ttc">Campus</label><select id="ttc"><option value="SMART">Smart Campus</option><option value="STAR">Star Campus</option></select></div>
      <div><label for="ttk">Class</label><select id="ttk"></select></div><button class="btn ghost" id="ttr">Copy from sheet now</button><span class="muted" id="ttw"></span></div>
    <div id="ttb" style="margin-top:12px" class="muted">Loading…</div></div>`;
  let tt = null;
  const load = async () => {
    $('#ttb').textContent = 'Loading…';
    tt = await ttLoad($('#ttc').value);
    if (!tt) { $('#ttb').textContent = 'Not copied yet – press “Copy from sheet now”.'; $('#ttk').innerHTML = ''; return; }
    const ks = Object.keys(tt.classes || {}).sort(ttSort);
    $('#ttk').innerHTML = ks.map((c) => `<option>${esc(c)}</option>`).join('');
    $('#ttw').textContent = tt.syncedAt ? 'Last copied ' + new Date(tt.syncedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '';
    show();
  };
  const show = () => { const c = $('#ttk').value; if (c) ttRender($('#ttb'), tt, c, [], ''); };
  $('#ttc').onchange = load; $('#ttk').onchange = show;
  $('#ttr').onclick = () => busy($('#ttr'), async () => { try { await callAppr({ action: 'ttsync', force: true }); toast('Copied from the timetable sheet.'); await load(); } catch (e) { toast(niceError(e)); } });
  load();
}
// ---------- Leave (uses the Leave portal's own rules, balances and approvals through its app connection) ----------
const LEAVE_URL = 'https://script.google.com/macros/s/AKfycbyIp9tQPUPbX1GnWbvv7fwaRM9pYBsQblIvBknObPE0cNdtOZ9AnaZg8ykO5e02sFGEVA/exec';
const LEAVE_TYPES = ['Casual Leave', 'Sick Leave', 'Emergency', 'Planned Leave', 'Permission', 'On Duty', 'Other'];
async function leaveCall(fn, ...args) {
  if (vaOn()) throw new Error('View as: leave is not shown while you are viewing the app as someone else.');
  const idToken = await auth.currentUser.getIdToken();
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 90000);
  let o;
  try { o = await (await fetch(LEAVE_URL, { method: 'POST', body: JSON.stringify({ fn, args, idToken }), signal: ctl.signal })).json(); }
  catch (e) { throw new Error(e.name === 'AbortError' ? 'The leave system is taking too long. Please try again.' : 'Could not reach the leave system. Check your internet and try again.'); }
  finally { clearTimeout(tm); }
  if (!o || o.success === false) throw new Error((o && o.message) || 'Something went wrong.');
  return o;
}
const LV_PILL = { Approved: ['#E6F6EC', '#1f7a4d'], Rejected: ['#FDE8E8', '#B42318'], Pending: ['#FFF4DB', '#8A5A00'], Revoked: ['#EEF0F6', '#475467'] };
const lvPill = (st) => { const c = LV_PILL[st] || ['#EEF0F6', '#333']; return `<span class="pill" style="background:${c[0]};color:${c[1]};font-weight:700">${esc(st || '')}</span>`; };
const lvWhen = (r) => r.duration === 'Hourly Permission' ? `${esc(dmy(r.fromDate))} · ${esc(r.fromTime || '')}–${esc(r.toTime || '')}` : r.fromDate === r.toDate || !r.toDate ? esc(dmy(r.fromDate)) : `${esc(dmy(r.fromDate))} – ${esc(dmy(r.toDate))}`;
const lvLen = (r) => r.duration === 'Hourly Permission' ? `${r.hours || 0} h` : `${r.days || 0} day${r.days === 1 ? '' : 's'}`;
// "My leave": balance, apply, history – for every staff member. Opens at once from the last copy, then refreshes.
const LV_CSS = `<style id="lvcss">
.lv{background:#fff;border:1px solid #E7EAF1;border-radius:18px;padding:18px 20px}
.lvtop{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}.lvtop h2{margin:0;font-size:20px;color:#14213d;flex:1}
.lvsync{font-size:12px;color:#94a3b8}
.lvnums{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px}
.lvnum{border-radius:14px;padding:12px 14px}.lvnum b{display:block;font-size:30px;line-height:1.05;font-weight:800}.lvnum b small{font-size:14px;font-weight:600;opacity:.7}.lvnum span{font-size:13px;font-weight:600}
.lvnum.cl{background:#EEF6FF;color:#1E4E8C}.lvnum.sl{background:#ECFDF3;color:#1f7a4d}.lvnum.pm{background:#FFF7E8;color:#8A5A00}
.lvlop{background:#FDECEC;color:#B42318;border-radius:10px;padding:8px 12px;font-size:14px;margin:-4px 0 12px}
.lvapply{width:100%;border:0;border-radius:14px;background:#2156A8;color:#fff;font-size:17px;font-weight:700;padding:15px;cursor:pointer}
.lvrow{display:flex;gap:10px;align-items:flex-start;border-top:1px solid #EEF0F5;padding:11px 0}
.lvdot{width:10px;height:10px;border-radius:50%;margin-top:7px;flex:none}
.lvrow .t{flex:1;min-width:0}.lvrow .t b{color:#14213d}.lvrow .t div{color:#64748b;font-size:13.5px}
.lvst{font-size:12.5px;font-weight:700;border-radius:99px;padding:3px 10px;white-space:nowrap}
.lvq{background:#FFF4DB;border-radius:10px;padding:8px 10px;margin-top:6px;font-size:13.5px;color:#333}
.lvtypes{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 4px}.lvtypes button{border:1.5px solid #D9DEE8;background:#fff;border-radius:99px;padding:8px 14px;font-weight:600;cursor:pointer;color:#14213d}
.lvtypes button.on{background:#14213d;border-color:#14213d;color:#fff}
.lvsum{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px}.lvsum span{background:#EEF2FB;color:#14213d;border-radius:99px;padding:6px 14px;font-weight:700;font-size:14px}.lvsum span.hot{background:#14213d;color:#F5B940}
.lvfil{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px}.lvfil select{width:auto;min-width:160px;padding:8px 10px;font-size:14px}
.lvreq{border-top:1px solid #EEF0F5;padding:12px 0;display:flex;gap:12px;align-items:flex-start;transition:opacity .2s}
.lvreq.busy{opacity:.45;pointer-events:none}
.lvav{width:40px;height:40px;border-radius:50%;background:#EEF2FB;color:#24408E;font-weight:800;display:flex;align-items:center;justify-content:center;flex:none;font-size:14px}
.lvreq .t{flex:1;min-width:0}.lvreq .t .h{display:flex;gap:6px;flex-wrap:wrap;align-items:baseline}.lvreq .t .h b{color:#14213d;font-size:15.5px}
.lvreq .t .h small{color:#64748b}.lvreq .t .w{font-size:14px;margin-top:2px}.lvreq .t .w b{color:#14213d}
.lvreq .t .r{color:#475467;font-size:13.5px;margin-top:3px}.lvwarn{display:inline-block;background:#FDECEC;color:#B42318;border-radius:8px;padding:3px 8px;font-size:12.5px;margin-top:5px}
.lvact{display:flex;gap:6px;flex:none}.lvact button{border-radius:10px;padding:8px 12px;font-weight:700;font-size:14px;cursor:pointer;background:#fff;border:1.5px solid #D9DEE8;color:#14213d}
.lvact .ok{background:#1f7a4d;border-color:#1f7a4d;color:#fff}.lvact .no{color:#B42318;border-color:#F2B8B5}
@media(max-width:640px){.lvreq{flex-wrap:wrap}.lvact{width:100%;padding-left:52px}.lvact button{flex:1}.lvnum b{font-size:24px}}
</style>`;
const lvCss = () => { if (!document.getElementById('lvcss')) document.head.insertAdjacentHTML('beforeend', LV_CSS); };
const LV_PC = { Approved: ['#E6F6EC', '#1f7a4d'], Rejected: ['#FDE8E8', '#B42318'], Pending: ['#FFF4DB', '#8A5A00'], Revoked: ['#EEF0F6', '#475467'] };
const lvPill2 = (st) => { const c = LV_PC[st] || ['#EEF0F6', '#475467']; return `<span class="lvst" style="background:${c[0]};color:${c[1]}">${esc(st || '')}</span>`; };
const lvClean = (r) => { Object.keys(r).forEach((k) => { if (typeof r[k] === 'string' && /^\s*[-–]?\s*$/.test(r[k])) r[k] = ''; }); return r; };
const lvKey = (k) => 'egs_lv_' + k + '_' + ((S.profile || {}).id || '');
const lvGet = (k) => { try { return JSON.parse(localStorage.getItem(lvKey(k)) || 'null'); } catch (e) { return null; } };
const lvPut = (k, v) => { try { localStorage.setItem(lvKey(k), JSON.stringify(v)); } catch (e) { /* storage full or off */ } };
// warm up the leave system once per session for staff (its first answer is the slowest)
let LV_WARM = null;
const lvWarm = () => LV_WARM || (LV_WARM = leaveCall('getMyDashboardData').then((d) => { lvPut('me', d); return d; }).catch(() => null));
async function leaveCard(box, opts = {}) {
  if (!box) return;
  lvCss();
  box.classList.remove('card');
  let d = lvGet('me'), all = false;
  const draw = (syncing, err) => {
    if (!d) { box.innerHTML = `<div class="lv"><div class="lvtop"><h2>My leave</h2></div><p class="muted" style="margin:0">${err ? esc(err) : 'Loading your leave…'}</p></div>`; return; }
    const b = d.balance || {}, h = (d.history || []).map(lvClean), rows = all ? h : h.slice(0, 4);
    const permLeft = Math.max(0, 2 - (b.permCount || 0));
    const dot = (r) => ({ Approved: '#1f7a4d', Rejected: '#B42318', Pending: '#E0A100' })[r.status] || '#94a3b8';
    box.innerHTML = `<div class="lv">
      <div class="lvtop"><h2>My leave</h2><span class="lvsync">${syncing ? 'Updating…' : err ? '⚠ ' + esc(err) : ''}</span></div>
      <div class="lvnums"><div class="lvnum cl"><b>${b.clRemaining ?? 0}<small> / ${b.clTotal || 5}</small></b><span>Casual leave left</span></div><div class="lvnum sl"><b>${b.slRemaining ?? 0}<small> / ${b.slTotal || 6}</small></b><span>Sick leave left</span></div><div class="lvnum pm"><b>${permLeft}<small> / 2</small></b><span>Permissions left this month</span></div></div>
      ${b.lopDays ? `<div class="lvlop">Loss of pay this year: <b>${b.lopDays} day${b.lopDays === 1 ? '' : 's'}</b></div>` : ''}
      <button class="lvapply" id="lvnew">＋ Apply for leave or permission</button>
      <div style="margin-top:10px">${rows.length ? rows.map((r) => `<div class="lvrow"><span class="lvdot" style="background:${dot(r)}"></span><div class="t"><b>${esc(r.leaveType)}</b> · ${lvWhen(r)} <span class="small muted">(${lvLen(r)})</span>
          ${r.rejectionReason ? `<div style="color:#B42318">Reason: ${esc(r.rejectionReason)}</div>` : ''}
          ${r.awaitingReply ? `<div class="lvq"><b>The school asked:</b> ${esc(r.adminComment)}<div class="row" style="gap:6px;margin-top:6px"><input id="lvr_${esc(r.requestId)}" placeholder="Your reply"><button class="btn small" data-lvreply="${esc(r.requestId)}">Send</button></div></div>` : ''}
          ${r.canRevoke ? `<a href="#" class="small" data-lvrev="${esc(r.requestId)}">Cancel this leave</a>` : ''}</div>${lvPill2(r.revokeStatus ? 'Cancel ' + r.revokeStatus.toLowerCase() : r.status)}</div>`).join('') : '<p class="muted" style="margin:6px 0 0">No leave requests yet.</p>'}
        ${h.length > 4 && !all ? `<a href="#" class="small" id="lvall">See all ${h.length} requests</a>` : ''}</div></div>`;
    $('#lvnew', box).onclick = () => leaveForm(d, () => { LV_WARM = null; refresh(); });
    if ($('#lvall', box)) $('#lvall', box).onclick = (e) => { e.preventDefault(); all = true; draw(); };
    $$('[data-lvreply]', box).forEach((x) => (x.onclick = () => busy(x, async () => { const t = ($('#lvr_' + CSS.escape(x.dataset.lvreply), box) || {}).value || ''; if (!t.trim()) return toast('Type your reply.'); try { await leaveCall('submitEmployeeReply', x.dataset.lvreply, t.trim()); toast('Reply sent.'); refresh(); } catch (e) { toast(niceError(e)); } })));
    $$('[data-lvrev]', box).forEach((x) => (x.onclick = (e) => { e.preventDefault(); lvAsk('Cancel this leave', 'Why are you cancelling it?', 'Send to the school', async (why) => { await leaveCall('requestRevoke', x.dataset.lvrev, why); toast('Sent. The school will confirm the cancellation.'); refresh(); }); }));
  };
  const refresh = async () => {
    draw(true);
    try { d = await (LV_WARM && !opts.fresh ? LV_WARM.then((x) => x || leaveCall('getMyDashboardData')) : leaveCall('getMyDashboardData')); LV_WARM = null; lvPut('me', d); draw(false); }
    catch (e) { draw(false, niceError(e)); }
  };
  refresh();
}
// small pop-up asking for one line of text
function lvAsk(title, label, btn, fn, optional, picks) {
  lvCss();
  const m = modalBox(esc(title), `${picks ? `<div class="lvtypes" style="margin-top:10px">${picks.map((x) => `<button type="button" data-pk="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : ''}<div style="margin-top:10px"><label for="lva">${esc(label)}</label><textarea id="lva" rows="3"></textarea></div><button class="btn block" id="lvaok" style="margin-top:10px">${esc(btn)}</button>`);
  $$('[data-pk]', m).forEach((x) => (x.onclick = () => { $('#lva', m).value = x.dataset.pk; $$('[data-pk]', m).forEach((y) => y.classList.toggle('on', y === x)); }));
  $('#lvaok', m).onclick = () => busy($('#lvaok', m), async () => { const t = $('#lva', m).value.trim(); if (!t && !optional) return toast('Please type or pick a reason.'); try { await fn(t); m.remove(); } catch (e) { toast(niceError(e)); } });
}
const LV_PICK = {
  ok: ['Approved. Please hand over your classes.', 'Approved. Take care.', 'Approved as a special case.'],
  no: ['Leave balance is not enough.', 'Too many staff are on leave that day.', 'Important school event / exams on that day.', 'Please apply in advance.', 'The document needed is missing.'],
  ask: ['Please upload the medical certificate.', 'Please share your substitution arrangement.', 'Please explain the reason in more detail.', 'Please confirm the dates and timing.']
};
// Ask a colleague's opinion on a request (they get a link from the portal)
async function lvOpinion(id) {
  const m = modalBox('Ask an opinion', '<div class="muted" id="lvopb" style="margin-top:10px">Loading…</div>');
  let o; try { o = await leaveCall('opinionAdvisors', id); } catch (e) { $('#lvopb', m).textContent = niceError(e); return; }
  const list = o.advisors || o.people || o.list || [];
  $('#lvopb', m).innerHTML = list.length ? `<label for="lvopw">Ask</label><select id="lvopw">${list.map((x) => `<option value="${esc(x.id || x.key || x.name)}">${esc(x.name || x.id)}${x.role || x.designation ? ' – ' + esc(x.role || x.designation) : ''}</option>`).join('')}</select>
    <label for="lvopn" style="margin-top:8px">Note (optional)</label><textarea id="lvopn" rows="2"></textarea><button class="btn block" id="lvopgo" style="margin-top:10px">Send</button>` : `<p>${esc(o.message || 'No one is set up to give opinions.')}</p>`;
  if ($('#lvopgo', m)) $('#lvopgo', m).onclick = () => busy($('#lvopgo', m), async () => { try { const x = await leaveCall('opinionAsk', id, $('#lvopw', m).value, $('#lvopn', m).value.trim()); toast(x.message || 'Sent.'); m.remove(); } catch (e) { toast(niceError(e)); } });
}
function leaveForm(d, done) {
  lvCss();
  const t0 = todayIso();
  const m = modalBox('Apply for leave', `<div class="grid2" style="margin-top:10px">
      <div style="grid-column:1/-1"><label>Type of leave</label><div class="lvtypes" id="lvtb">${LEAVE_TYPES.map((x, i) => `<button type="button" class="${i ? '' : 'on'}" data-lt="${x}">${x}</button>`).join('')}</div><input type="hidden" id="lvt" value="${LEAVE_TYPES[0]}"></div>
      <div id="lvdw"><label for="lvd">Duration</label><select id="lvd"><option>Full Day</option><option>Half Day - Forenoon</option><option>Half Day - Afternoon</option></select></div>
      ${fld('lvf', 'From', t0, 'type="date"')}<div id="lvtow">${fld('lvto', 'To', t0, 'type="date"')}</div>
      <div id="lvtm" style="display:none">${fld('lvft', 'From time', '', 'type="time"')}</div><div id="lvtm2" style="display:none">${fld('lvtt', 'To time', '', 'type="time"')}</div></div>
    <div id="lvhalf" style="display:none;margin-top:8px"><label style="display:inline-flex;gap:6px;align-items:center;margin-right:14px"><input type="checkbox" id="lvh1" style="width:auto"> First day is a half day</label><label style="display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="lvh2" style="width:auto"> Last day is a half day</label></div>
    <div id="lvod" class="grid2" style="display:none;margin-top:8px">${fld('lvov', 'Venue', '')}${fld('lvoe', 'Event / purpose', '')}</div>
    <div style="margin-top:8px"><label for="lvrs">Reason</label><textarea id="lvrs" rows="2"></textarea></div>
    <div style="margin-top:8px"><label for="lvn">Notes for the school (optional)</label><input id="lvn"></div>
    <div id="lvcw" style="margin-top:8px"><label for="lvc" id="lvcl">Medical certificate / document</label><input type="file" id="lvc" accept="image/*,application/pdf"></div>
    <p class="small muted" id="lvhint" style="margin:10px 0 0"></p>
    <button class="btn block" id="lvsend" style="margin-top:10px">Send for approval</button>`);
  const show = (id, on) => { $(id, m).style.display = on ? '' : 'none'; };
  const sync = () => {
    const t = $('#lvt', m).value, perm = t === 'Permission', od = t === 'On Duty';
    show('#lvdw', !perm); show('#lvtow', !perm); show('#lvtm', perm); show('#lvtm2', perm); show('#lvod', od);
    show('#lvhalf', !perm && $('#lvd', m).value === 'Full Day' && $('#lvto', m).value > $('#lvf', m).value);
    show('#lvcw', ['Sick Leave', 'Planned Leave', 'Other', 'On Duty'].includes(t));
    $('#lvcl', m).textContent = t === 'Sick Leave' ? 'Medical certificate (needed for more than 1 day)' : t === 'Planned Leave' ? 'Supporting document (needed for planned leave)' : 'Supporting document (optional)';
    $('#lvhint', m).textContent = t === 'Casual Leave' ? 'Casual leave: 1 a month, a single day.' : t === 'Permission' ? 'Permission: up to 1 hour, at most 2 a month. More than that is loss of pay.' : t === 'Planned Leave' ? 'Planned leave needs every period covered by a substitute who has accepted.' : t === 'Sick Leave' ? 'Sick leave next to a holiday needs a document within 2 working days.' : '';
  };
  $$('[data-lt]', m).forEach((x) => (x.onclick = () => { $$('[data-lt]', m).forEach((y) => y.classList.toggle('on', y === x)); $('#lvt', m).value = x.dataset.lt; sync(); }));
  ['#lvd', '#lvf', '#lvto'].forEach((x) => ($(x, m).onchange = () => { if (x === '#lvf' && $('#lvto', m).value < $('#lvf', m).value) $('#lvto', m).value = $('#lvf', m).value; sync(); }));
  sync();
  $('#lvsend', m).onclick = () => busy($('#lvsend', m), async () => {
    const t = $('#lvt', m).value, perm = t === 'Permission';
    const p = { leaveType: t, duration: perm ? 'Hourly Permission' : $('#lvd', m).value, fromDate: $('#lvf', m).value, toDate: perm ? $('#lvf', m).value : $('#lvto', m).value,
      fromTime: perm ? $('#lvft', m).value : '', toTime: perm ? $('#lvtt', m).value : '', firstDayHalf: $('#lvh1', m).checked, lastDayHalf: $('#lvh2', m).checked,
      reason: $('#lvrs', m).value.trim(), notes: $('#lvn', m).value.trim(), odVenue: $('#lvov', m).value.trim(), odEvent: $('#lvoe', m).value.trim(),
      campus: (d.profile || {}).campus || '', department: (d.profile || {}).department || '' };
    if (!p.fromDate) return toast('Choose the date.');
    if (perm && (!p.fromTime || !p.toTime)) return toast('Choose the from and to time.');
    if (!p.reason) return toast('Please write the reason.');
    const f = $('#lvc', m).files[0];
    if (f && $('#lvcw', m).style.display !== 'none') {
      if (f.size > 8 * 1024 * 1024) return toast('The document is larger than 8 MB.');
      p.certBase64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(f); });
      p.certFileName = f.name; p.certMimeType = f.type || 'application/octet-stream';
    }
    try {
      const o = await leaveCall('submitLeaveRequest', p);
      m.remove();
      const mm = modalBox('Sent for approval', `<p style="margin-top:10px">${esc(o.message || 'Your request has been sent to the Principal / Vice Principal.')}</p><button class="btn block" data-x2>OK</button>`);
      $('[data-x2]', mm).onclick = () => mm.remove();
      done && done();
    } catch (e) { toast(niceError(e)); }
  });
}
// Management: pending requests – opens at once from the last copy; Approve is one tap and saves in the background
async function lvRequests(pane) {
  pane.innerHTML = `<div class="lv" style="margin-bottom:18px"><div class="lvtop"><h2>Leave requests</h2><span class="lvsync" id="lvsy"></span><button class="btn ghost small" id="lvrf">↻ Refresh</button></div>
      <div class="lvsum"><span class="hot" id="lvn1">… waiting</span><span id="lvn2">… out today</span></div>
      <div class="lvfil">${['All campuses', 'All departments', 'All staff', 'All types'].map((x, i) => `<select id="lvf${i}" aria-label="${x}"></select>`).join('')}<select id="lvf4" aria-label="Order"><option value="new">Newest first</option><option value="old">Oldest first</option><option value="date">By leave date</option></select></div>
      <div id="lvp"></div><div id="lvrv"></div></div>
    <div id="lvme"></div>`;
  leaveCard($('#lvme'));
  const absShow = (o) => { const ab = ((o || {}).campuses || []).flatMap((c) => c.absent || []); if ($('#lvn2')) $('#lvn2').textContent = `${ab.length} out today`; };
  if (lvGet('abs')) absShow(lvGet('abs'));
  lvFresh('abs', () => leaveCall('getAbsenceBoard', todayIso())).then(absShow).catch(() => { $('#lvn2').textContent = 'out today: –'; });
  const cache = lvGet('pend') || {};
  let rq = (cache.requests || []).map(lvClean), rv = (cache.revokes || []).map(lvClean);
  const gone = new Set(), working = new Set();
  let loaded = !!cache.requests;
  const KEYS = ['campus', 'department', 'name', 'leaveType'], LBL = ['All campuses', 'All departments', 'All staff', 'All types'];
  const fill = () => KEYS.forEach((k, i) => { const el = $('#lvf' + i), v = el.value, o = [...new Set(rq.map((r) => r[k]).filter(Boolean))].sort(); el.innerHTML = `<option value="">${LBL[i]}</option>` + o.map((x) => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join(''); });
  const ini = (n) => String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase();
  const decide = (id, fn, msg, bell) => {
    working.add(id); draw();
    const req = rq.find((r) => r.requestId === id) || rv.find((r) => r.requestId === id);
    fn().then((x) => { working.delete(id); gone.add(id); lvForget('pend'); lvForget('rep'); toast(msg || x.message || 'Done.'); draw(); if (bell && req) lvBell(req, bell[0], bell[1]); lvPut('pend', { requests: rq.filter((r) => !gone.has(r.requestId)), revokes: rv.filter((r) => !gone.has(r.requestId)) }); })
      .catch((e) => { working.delete(id); draw(); toast(niceError(e)); });
  };
  const draw = () => {
    const live = rq.filter((r) => !gone.has(r.requestId));
    let list = live.filter((r) => KEYS.every((k, i) => !$('#lvf' + i).value || r[k] === $('#lvf' + i).value));
    const o = $('#lvf4').value;
    list.sort((a, b) => o === 'date' ? String(a.fromDate).localeCompare(String(b.fromDate)) : (o === 'old' ? 1 : -1) * String(a.submittedAt).localeCompare(String(b.submittedAt)));
    $('#lvn1').textContent = loaded ? `${live.length} waiting` : '… waiting';
    $('#lvp').innerHTML = list.length ? list.map((r) => { const id = r.requestId; return `<div class="lvreq ${working.has(id) ? 'busy' : ''}"><span class="lvav">${esc(ini(r.name))}</span>
      <div class="t"><div class="h"><a href="#" class="nlink" data-lvf="${esc(r.name)}"><b>${esc(r.name)}</b></a><small>${esc(String(r.campus || '').replace(/ Campus$/, ''))}${r.department ? ' · ' + esc(r.department) : ''} · sent ${esc(dmy(r.submittedAt))}</small></div>
        <div class="w"><b>${esc(r.leaveType)}</b> · ${lvWhen(r)} · ${lvLen(r)}${r.duration && !['Full Day', 'Hourly Permission'].includes(r.duration) ? ' · ' + esc(r.duration) : ''}</div>
        ${r.reason ? `<div class="r">${esc(r.reason)}</div>` : ''}
        ${r.complianceFlag ? `<span class="lvwarn">⚠ ${esc(r.complianceFlag)}</span>` : ''}
        ${r.substitutionPlan ? `<div class="r" style="white-space:pre-line">Cover: ${esc(r.substitutionPlan)}</div>` : ''}
        ${/^https?:/.test(r.certLink || '') ? `<div class="r"><a href="${esc(r.certLink)}" target="_blank" rel="noopener">📎 Document</a></div>` : ''}
        ${(r.opinions || []).map((x) => `<div class="lvq" style="background:#EEF2FB">Opinion – ${esc(x.who || '')}: ${esc(x.opinion || x.comment || x.status || 'waiting')}</div>`).join('')}
        ${r.adminComment ? `<div class="lvq">You asked: ${esc(r.adminComment)}${r.employeeReply ? `<br><b>Reply:</b> ${esc(r.employeeReply)}` : r.awaitingReply ? ' · <i>waiting for reply</i>' : ''}</div>` : ''}
        ${working.has(id) ? '<div class="r"><b>Saving…</b></div>' : ''}</div>
      <div class="lvact"><button class="ok" data-lvok="${esc(id)}" title="Approve">✓ Approve</button><button class="no" data-lvno="${esc(id)}" title="Reject">✕</button><button data-lvq="${esc(id)}" title="Ask for info">?</button><button data-lvop="${esc(id)}" title="Ask someone's opinion">💬</button></div></div>`; }).join('') : `<p class="muted" style="margin:6px 0 0">${!loaded ? 'Loading requests…' : live.length ? 'Nothing matches these filters.' : 'No requests waiting. ✓'}</p>`;
    const rvl = rv.filter((r) => !gone.has(r.requestId));
    $('#lvrv').innerHTML = rvl.length ? `<h3 style="margin:16px 0 4px;font-size:16px">Cancellation requests</h3>${rvl.map((r) => `<div class="lvreq ${working.has(r.requestId) ? 'busy' : ''}"><span class="lvav">${esc(ini(r.name))}</span><div class="t"><div class="h"><b>${esc(r.name || '')}</b></div><div class="w">${esc(r.leaveType || '')} · ${lvWhen(r)}</div>${r.revokeReason || r.reason ? `<div class="r">${esc(r.revokeReason || r.reason)}</div>` : ''}</div><div class="lvact"><button class="ok" data-rvok="${esc(r.requestId)}">Allow</button><button data-rvno="${esc(r.requestId)}">Keep</button></div></div>`).join('')}` : '';
    $$('#lvp [data-lvf]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const d = ((lvGet('dir') || {}).rows || []).find((x) => String(x.name).trim().toLowerCase() === String(a.dataset.lvf).trim().toLowerCase()); lvStaffFile(d ? d.id : a.dataset.lvf); }));
    $$('[data-lvok]').forEach((b) => (b.onclick = () => { lvAsk('Approve', 'Message to the staff member (optional)', '✓ Approve', async (t) => decide(b.dataset.lvok, () => leaveCall('decideLinked', b.dataset.lvok, 'Approved', '', '', '', t), 'Approved ✓', ['Leave approved ✓', t]), true, LV_PICK.ok); }));
    $$('[data-lvno]').forEach((b) => (b.onclick = () => lvAsk('Reject', 'Reason for rejecting', 'Reject', async (t) => decide(b.dataset.lvno, () => leaveCall('decideLinked', b.dataset.lvno, 'Rejected', t, '', '', ''), 'Rejected.', ['Leave not approved', t]), false, LV_PICK.no)));
    $$('[data-lvop]').forEach((b) => (b.onclick = () => lvOpinion(b.dataset.lvop)));
    $$('[data-lvq]').forEach((b) => (b.onclick = () => lvAsk('Ask for info', 'Your question', 'Send', async (t) => { working.add(b.dataset.lvq); draw(); leaveCall('requestMoreInfoSimple', b.dataset.lvq, t, '').then(() => { const rq0 = rq.find((r) => r.requestId === b.dataset.lvq); if (rq0) lvBell(rq0, 'The school asked about your leave', t + ' – please reply in My leave.'); working.delete(b.dataset.lvq); toast('Question sent.'); load(); }).catch((e) => { working.delete(b.dataset.lvq); draw(); toast(niceError(e)); }); }, false, LV_PICK.ask)));
    $$('[data-rvok]').forEach((b) => (b.onclick = () => decide(b.dataset.rvok, () => leaveCall('decideRevoke', b.dataset.rvok, 'Approved', ''), 'Cancellation allowed.')));
    $$('[data-rvno]').forEach((b) => (b.onclick = () => decide(b.dataset.rvno, () => leaveCall('decideRevoke', b.dataset.rvno, 'Rejected', ''), 'Leave kept.')));
  };
  const load = async () => {
    $('#lvsy').textContent = 'Updating…';
    try { const o = await lvFresh('pend', () => leaveCall('getPendingRequests'), loaded ? 15000 : 120000); rq = (o.requests || []).map(lvClean); rv = (o.revokes || []).map(lvClean); gone.clear(); lvPut('pend', { requests: o.requests || [], revokes: o.revokes || [] }); loaded = true; $('#lvsy').textContent = ''; }
    catch (e) { $('#lvsy').textContent = '⚠ ' + niceError(e); }
    fill(); draw();
  };
  [0, 1, 2, 3, 4].forEach((i) => ($('#lvf' + i).onchange = draw));
  $('#lvrf').onclick = load;
  fill(); draw(); load();
}
// Leave & HR (Management): tabs over the Leave portal's own data
async function paneLeave() {
  lvCss();
  const tabs = [['staff', 'Staff files'], ['logins', 'App logins'], ['req', 'Leave requests'], ['rep', 'Leave reports'], ['letters', 'Letters'], ['pay', 'Payroll & payslips'], ['ret', 'Retention']];
  const cur = S.lvTab || 'staff';
  $('#pane').innerHTML = `<div class="lvtypes" style="margin:0 0 14px">${tabs.map(([k, l]) => `<button type="button" class="${k === cur ? 'on' : ''}" data-lvt="${k}">${l}</button>`).join('')}</div><div id="lvbox"></div>`;
  $$('[data-lvt]').forEach((b) => (b.onclick = () => { S.lvTab = b.dataset.lvt; paneLeave(); }));
  const box = $('#lvbox');
  lvPrefetch();
  ({ req: lvRequests, rep: lvReports, staff: lvStaff, logins: paneStaff, letters: lvLetters, pay: lvPayroll, ret: lvRetention })[cur](box);
}
const lvTable = (cols, rows) => `<div class="scroll"><table class="srt"><tr>${cols.map((c) => `<th${c[2] ? ` data-sort="${c[0]}" style="cursor:pointer"` : ''}>${c[1]}</th>`).join('')}</tr>${rows}</table></div>`;
const lvTableOwn = (cols, rows) => `<div class="scroll tfz" data-tbl-own><table class="srt"><tr>${cols.map((c) => `<th${c[2] ? ` data-sort="${c[0]}" style="cursor:pointer"` : ''}>${c[1]}</th>`).join('')}</tr>${rows}</table></div>`;
// ---------- One table behaviour for the whole app (28 Dec): frozen header row, tap a title to sort,
// search + 25 / 50 / All pages on long lists. Tables that already manage this themselves (reports, payroll, students list) keep their own.
const TBL_OWN = (t) => t.id === 'list' || t.classList.contains('rtab') || t.closest('.lvpay') || t.closest('#sfb') || t.closest('[data-tbl-own]');
function tblRows(t) { const hr = t.querySelector('tr'); return [...t.querySelectorAll('tr')].filter((r) => r !== hr && r.children.length === hr.children.length && !r.classList.contains('cgh')); }
function tblEnhance(t) {
  if (t.dataset.tbl || !t.querySelector('tr > th') || t.ownerDocument !== document) return; t.dataset.tbl = '1';
  let box = t.parentElement; if (!box.classList.contains('scroll')) { const w = document.createElement('div'); w.className = 'scroll'; t.parentNode.insertBefore(w, t); w.appendChild(t); box = w; }
  if (!box.classList.contains('freeze')) box.classList.add('tfz');
  if (TBL_OWN(t)) return;
  t.classList.add('srt');
  const rows = tblRows(t); if (rows.length <= 25) return;
  const bar = document.createElement('div'); bar.className = 'tbar';
  bar.innerHTML = `<input type="search" placeholder="🔍 Search this list" aria-label="Search this list"><select aria-label="Rows per page"><option value="25">25 per page</option><option value="50">50 per page</option><option value="all">All</option></select><button type="button" class="btn ghost small" data-p="-1" aria-label="Previous page">‹</button><span class="small tpg"></span><button type="button" class="btn ghost small" data-p="1" aria-label="Next page">›</button>`;
  box.parentNode.insertBefore(bar, box);
  const st = { q: '', per: 25, pg: 0 }, q = bar.querySelector('input'), sel = bar.querySelector('select');
  const apply = () => { const all = tblRows(t), hit = all.filter((r) => !st.q || r.innerText.toLowerCase().includes(st.q)), per = st.per === 'all' ? hit.length || 1 : st.per, pages = Math.max(1, Math.ceil(hit.length / per)); st.pg = Math.min(st.pg, pages - 1);
    all.forEach((r) => (r.style.display = 'none')); hit.slice(st.pg * per, st.pg * per + per).forEach((r) => (r.style.display = ''));
    bar.querySelector('.tpg').textContent = `${hit.length} ${hit.length === 1 ? 'row' : 'rows'}${pages > 1 ? ` · page ${st.pg + 1} of ${pages}` : ''}`;
    bar.querySelectorAll('[data-p]').forEach((b) => { b.disabled = b.dataset.p === '-1' ? st.pg === 0 : st.pg >= pages - 1; b.style.display = pages < 2 ? 'none' : ''; }); };
  q.oninput = () => { st.q = q.value.trim().toLowerCase(); st.pg = 0; apply(); };
  sel.onchange = () => { st.per = sel.value === 'all' ? 'all' : Number(sel.value); st.pg = 0; apply(); };
  bar.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => { st.pg += Number(b.dataset.p); apply(); }));
  t.addEventListener('tsort', apply); apply();
}
new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) { if (n.nodeType !== 1) continue; if (n.tagName === 'TABLE') tblEnhance(n); else if (n.querySelectorAll) n.querySelectorAll('table').forEach(tblEnhance); } }).observe(document.documentElement, { childList: true, subtree: true });
// tap any column title of a Leave & HR table to sort by it (again to reverse); numbers, ₹ amounts and dates sort as such
document.addEventListener('click', (e) => {
  const th = e.target.closest && e.target.closest('table.srt th'); if (!th || th.dataset.sort !== undefined || th.dataset.s !== undefined || !th.textContent.trim() || th.querySelector('input') || th.closest('.lvpay')) return;
  const tb = th.closest('table'), hr = th.parentElement, col = [...hr.children].indexOf(th), rows = tblRows(tb);
  if (rows.length < 2) return;
  const key = (r) => { const t = (r.children[col]?.innerText || '').trim().split('\n')[0]; const d = t.match(/^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -](\d{4})/); if (d) return new Date(`${d[2]} ${d[1]} ${d[3]}`).getTime() || t;
    const n = t.replace(/[₹,\s]/g, '').match(/^-?\d+(\.\d+)?/); return n && /^[-₹\d.,\s]+(h|%|days?|LOP)?\b/i.test(t) ? Number(n[0]) : t.toLowerCase(); };
  const dir = th.dataset.dir === '1' ? -1 : 1; [...hr.children].forEach((x) => { delete x.dataset.dir; x.classList.remove('s-up', 's-dn'); });
  th.dataset.dir = dir === 1 ? '1' : '-1'; th.classList.add(dir === 1 ? 's-up' : 's-dn');
  rows.sort((a, b) => { const x = key(a), y = key(b); return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true })); }).forEach((r) => r.parentElement.appendChild(r));
  tb.dispatchEvent(new Event('tsort'));
});
// one call at a time per kind of data: a tab opened while the background load is running waits for that same call (no second 5–10 s call)
const LV_FLY = {};
function lvFresh(key, fn, keep = 120000) { const f = LV_FLY[key]; if (f && Date.now() - f.at < keep) return f.p; const p = fn().then((x) => { lvPut(key, x); return x; }); p.catch(() => { delete LV_FLY[key]; }); LV_FLY[key] = { p, at: Date.now() }; return p; }
const lvForget = (key) => { delete LV_FLY[key]; };
// Leave & HR opens: load every tab's data together in the background (3 calls at once take about as long as one)
function lvPrefetch() {
  if (Date.now() - (lvPrefetch.at || 0) < 120000 || !['admin', 'hr', 'accounts'].includes(myRole())) return; lvPrefetch.at = Date.now();
  const lastMonth = (() => { const d = new Date(Date.now() + 5.5 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
  [['pend', () => leaveCall('getPendingRequests')], ['rep', () => leaveCall('getLeaveReport', {})], ['dir', () => leaveCall('getStaffDirectory')], ['ret', () => leaveCall('getRetentionAdmin')], ['abs', () => leaveCall('getAbsenceBoard', todayIso())], ['payraw_' + (S.payYm || lastMonth), () => leaveCall('getPayroll', S.payYm || lastMonth)]]
    .forEach(([k, fn]) => lvFresh(k, fn).catch(() => {}));
  lvLettersAll().catch(() => {});
}
async function lvCached(key, fn) { const c = lvGet(key); const p = lvFresh(key, fn); return { cached: c, fresh: p }; }
// Leave & HR: every number opens the people behind it; a row opens that person's HR file or payslip
// a note in the staff member's bell (🔔) when their leave is decided – only if they have an app login (matched by mobile from the staff list)
async function lvBell(req, title, msg) {
  try {
    const row = ((lvGet('dir') || {}).rows || []).find((x) => x.name === req.name || (req.employeeId && x.id === req.employeeId)); const m = row && mobile10(row.mobile); if (!m) return;
    const q = await getDocs(query(collection(db, 'users'), where('mobile', '==', m), limit(1))); if (q.empty) return;
    const what = `${req.leaveType || 'Leave'} · ${lvWhen(req)}`;
    await setDoc(doc(collection(db, 'notes')), { uid: q.docs[0].id, title, body: [what, msg].filter(Boolean).join(' – ').slice(0, 300), link: '', tag: 'leave', at: new Date().toISOString(), read: false });
  } catch (e) { /* the bell is a convenience */ }
}
const lvOpenF = (key) => ({ _open: () => lvStaffFile(key) });
const lvLeaveT = (a) => ({ cols: ['Name', 'Campus', 'Type', 'From', 'To', 'Days / hours', 'LOP', 'Reason'], rows: a.map((x) => plTag([x.name, String(x.campus || '').replace(/ Campus$/, ''), x.type, x.from ? dmy(x.from) : '', x.to && x.to !== x.from ? dmy(x.to) : '', x.hours ? x.hours + ' h' : x.days, x.lop ? 'LOP' : '', x.reason || ''], lvOpenF(x.name), 'x')) });
const lvPeopleT = (a) => ({ cols: ['ID', 'Name', 'Designation', 'Campus', 'Status', 'Review', 'Mobile'], rows: a.map((x) => plTag([x.id || '', x.name || '', x.designation || '', String(x.campus || '').replace(/ Campus$/, ''), x.status || '', x.review || (x.missing || []).join(', '), x.mobile || ''], lvOpenF(x.id || x.name), 'x')) });
const lvPendT = (a) => ({ cols: ['Name', 'Campus', 'Type', 'From', 'To', 'Days / hours', 'Reason', 'Sent'], rows: a.map((x) => plTag([x.name || '', String(x.campus || '').replace(/ Campus$/, ''), x.leaveType || '', x.fromDate ? dmy(x.fromDate) : '', x.toDate && x.toDate !== x.fromDate ? dmy(x.toDate) : '', x.hours ? x.hours + ' h' : x.days || '', x.reason || '', String(x.submittedAt || '').slice(0, 16)], { _open: () => { S.lvTab = 'req'; paneLeave(); } }, 'x')) });
// Everyone working, with their approved leave this year – not only the top leave takers. One row per Employee ID.
function lvEveryone(r) {
  const det = r.detail || [], top = {}; (r.takers || []).forEach((t) => (top[String(t.name).trim().toLowerCase()] = t));
  const dir = ((lvGet('dir') || {}).rows || []).filter((x) => x.active !== 'Left');
  const people = dir.length ? dir.map((x) => ({ id: x.id, name: x.name, campus: x.campus, department: x.department })) : (r.takers || []).map((t) => ({ name: t.name, campus: t.campus, department: t.department }));
  return people.map((p) => {
    const k = String(p.name).trim().toLowerCase(), mine = det.filter((d) => String(d.name).trim().toLowerCase() === k), t = top[k];
    if (t) return { ...t, ...p };
    const sum = (f) => mine.filter(f).reduce((a, d) => a + (Number(d.days) || 0), 0), perms = mine.filter((d) => d.type === 'Permission');
    return { ...p, days: sum((d) => d.type !== 'Permission'), cl: sum((d) => d.type === 'Casual Leave'), sl: sum((d) => d.type === 'Sick Leave'), planned: sum((d) => d.type === 'Planned Leave'),
      emergency: sum((d) => d.type === 'Emergency'), other: sum((d) => d.type === 'Other'), lop: sum((d) => d.lop), perms: perms.length, permHours: perms.reduce((a, d) => a + (Number(d.hours) || 0), 0),
      last: mine.map((d) => d.from).sort().pop() || '' };
  });
}
async function lvReports(box) {
  box.innerHTML = '<div class="lv"><div class="lvtop"><h2>Leave reports</h2><span class="lvsync" id="rpsy">Updating…</span></div><div id="rpb" class="muted">Loading…</div></div>';
  const { cached, fresh } = await lvCached('rep', () => leaveCall('getLeaveReport', {}));
  if (!lvGet('dir')) lvFresh('dir', () => leaveCall('getStaffDirectory')).then(() => draw()).catch(() => {});
  let r = cached, sortK = 'days', tab = 'takers';
  const draw = () => {
    if (!r) return;
    const t = r.totals || {};
    const camp = $('#rpc') ? $('#rpc').value : '', dep = $('#rpd') ? $('#rpd').value : '', q = $('#rpq') ? $('#rpq').value.trim().toLowerCase() : '';
    const keep = (x) => (!camp || x.campus === camp) && (!dep || x.department === dep) && (!q || String(x.name).toLowerCase().includes(q) || String(x.id || '').toLowerCase().includes(q));
    const uniq = (k) => [...new Set((r.takers || []).map((x) => x[k]).filter(Boolean))].sort();
    PL.length = 0;
    const det = (r.detail || []).filter(keep), nonP = det.filter((x) => x.type !== 'Permission'), pend = (lvGet('pend') || {}).requests || [];
    const tile = (n, l, hot, list) => `<div class="lvnum ${hot ? 'pm' : 'cl'}"><b>${list && (n ?? 0) ? NUM(n, l, 'raw', list) : n ?? 0}</b><span>${l}</span></div>`;
    const pp = (x, f, t) => { const a = (r.detail || []).filter((d) => d.name === x.name && f(d)); return a.length ? NUM(t, `${x.name} – ${'' + t}`, 'raw', lvLeaveT(a)) : t; };
    let body = '';
    if (tab === 'takers') { const rows = lvEveryone(r).filter(keep).filter((x) => !q || String(x.id || '').toLowerCase().includes(q) || String(x.name).toLowerCase().includes(q)).sort((a, b) => (b[sortK] || 0) - (a[sortK] || 0) || String(a.name).localeCompare(String(b.name))); body = lvTableOwn([['id', 'ID'], ['name', 'Name'], ['campus', 'Campus'], ['days', 'Days', 1], ['cl', 'CL', 1], ['sl', 'SL', 1], ['planned', 'Planned', 1], ['emergency', 'Emergency', 1], ['other', 'Other', 1], ['lop', 'LOP', 1], ['perms', 'Permissions', 1], ['last', 'Last leave']], rows.map((x) => `<tr><td class="small">${esc(x.id || '')}</td><td><a href="#" class="nlink" data-lvf="${esc(x.id || x.name)}"><b>${esc(x.name)}</b></a><div class="small muted">${esc(x.department || '')}</div></td><td>${esc(String(x.campus || '').replace(/ Campus$/, ''))}</td><td><b>${x.days ? pp(x, (d) => d.type !== 'Permission', x.days) : 0}</b></td><td>${x.cl ? pp(x, (d) => d.type === 'Casual Leave', x.cl) : 0}</td><td>${x.sl ? pp(x, (d) => d.type === 'Sick Leave', x.sl) : 0}</td><td>${x.planned ? pp(x, (d) => d.type === 'Planned Leave', x.planned) : 0}</td><td>${x.emergency ? pp(x, (d) => d.type === 'Emergency', x.emergency) : 0}</td><td>${x.other ? pp(x, (d) => d.type === 'Other', x.other) : 0}</td><td>${x.lop ? `<b style="color:#B42318">${pp(x, (d) => d.lop, x.lop)}</b>` : 0}</td><td>${x.perms ? pp(x, (d) => d.type === 'Permission', x.perms) : 0} <span class="small muted">(${Math.round((x.permHours || 0) * 10) / 10} h)</span></td><td>${esc(x.last ? dmy(x.last) : '')}</td></tr>`).join('')); }
    if (tab === 'sick') body = lvTableOwn([['n', 'Name'], ['c', 'Campus'], ['t', 'Times'], ['d', 'Days'], ['l', 'Last']], (r.sick || []).filter(keep).map((x) => `<tr><td><b>${esc(x.name)}</b></td><td>${esc(x.campus)}</td><td>${pp(x, (d) => d.type === 'Sick Leave', x.times)}</td><td>${x.days}</td><td>${esc(x.last ? dmy(x.last) : '')}</td></tr>`).join(''));
    if (tab === 'perms') body = lvTableOwn([['n', 'Name'], ['c', 'Campus'], ['k', 'Permissions'], ['h', 'Hours']], (r.perms || []).filter(keep).map((x) => `<tr><td><b>${esc(x.name)}</b></td><td>${esc(x.campus)}</td><td>${pp(x, (d) => d.type === 'Permission', x.count)}</td><td>${x.hours}</td></tr>`).join(''));
    if (tab === 'more') body = `<div class="lvwrap" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px">
      <div>${lvTableOwn([['t', 'Leave type'], ['d', 'Days'], ['r', 'Requests']], (r.types || []).map((x) => `<tr><td>${esc(x.type)}</td><td>${NUM(x.days, x.type, 'raw', lvLeaveT(det.filter((d) => d.type === x.type)))}</td><td>${x.requests}</td></tr>`).join(''))}</div>
      <div>${lvTableOwn([['m', 'Month'], ['d', 'Days'], ['p', 'Permissions']], (r.months || []).map((x) => `<tr><td>${esc(x.month)}</td><td>${NUM(x.days, 'Leave in ' + x.month, 'raw', lvLeaveT(det.filter((d) => new Date(String(d.from) + 'T12:00:00').toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) === x.month || String(d.from).slice(0, 7) === x.month || dmy(d.from).includes(x.month))))}</td><td>${x.perms}</td></tr>`).join(''))}</div>
      <div>${lvTableOwn([['c', 'Campus / department'], ['d', 'Days'], ['p', 'Permissions']], [...(r.campuses || []), ...(r.departments || [])].map((x) => `<tr><td>${esc(x.name)}</td><td>${NUM(x.days, 'Leave – ' + x.name, 'raw', lvLeaveT(det.filter((d) => d.campus === x.name || d.department === x.name)))}</td><td>${x.perms}</td></tr>`).join(''))}</div>
      <div>${lvTableOwn([['r', 'Common reasons'], ['k', 'Times'], ['d', 'Days']], (r.reasons || []).map((x) => `<tr><td>${esc(x.reason)}</td><td>${x.count}</td><td>${x.days}</td></tr>`).join(''))}</div></div>`;
    $('#rpb').innerHTML = `<div class="lvnums" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr))">${tile(t.approvedDays, 'Leave days approved', 0, lvLeaveT(nonP))}${tile(t.approvedRequests, 'Requests approved', 0, lvLeaveT(det))}${tile(pend.length || t.pending, 'Waiting for a decision', 1, pend.length ? lvPendT(pend) : null)}${tile(t.rejected, 'Rejected')}${tile(t.lopDays, 'Loss of pay days', 1, lvLeaveT(det.filter((d) => d.lop)))}${tile(t.permCount, `Permissions (${Math.round((t.permHours || 0) * 10) / 10} h)`, 0, lvLeaveT(det.filter((d) => d.type === 'Permission')))}</div>
      <div class="lvtypes">${[['takers', 'Leave by person'], ['sick', 'Sick leave'], ['perms', 'Permissions'], ['more', 'By type, month, campus']].map(([k, l]) => `<button type="button" class="${k === tab ? 'on' : ''}" data-rpt="${k}">${l}</button>`).join('')}</div>
      <div class="lvfil" style="margin:10px 0"><input id="rpq" placeholder="Search name or Employee ID" style="width:auto;min-width:180px" value="${esc(q)}"><select id="rpc"><option value="">All campuses</option>${uniq('campus').map((x) => `<option ${x === camp ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select><select id="rpd"><option value="">All departments</option>${uniq('department').map((x) => `<option ${x === dep ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>${body}`;
    $$('[data-rpt]').forEach((b) => (b.onclick = () => { tab = b.dataset.rpt; draw(); }));
    $$('[data-lvf]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); lvStaffFile(a.dataset.lvf); }));
    $$('[data-sort]').forEach((th) => (th.onclick = () => { sortK = th.dataset.sort; draw(); }));
    ['#rpc', '#rpd'].forEach((x) => ($(x).onchange = draw)); $('#rpq').oninput = () => { clearTimeout(draw._t); draw._t = setTimeout(() => { draw(); $('#rpq').focus(); $('#rpq').setSelectionRange(99, 99); }, 300); };
  };
  draw();
  fresh.then((x) => { r = x; $('#rpsy').textContent = ''; draw(); }).catch((e) => { $('#rpsy').textContent = '⚠ ' + niceError(e); if (!r) $('#rpb').textContent = niceError(e); });
}
async function lvStaff(box) {
  box.innerHTML = '<div class="lv"><div class="lvtop"><h2>Staff & HR files</h2><span class="lvsync" id="sfsy">Updating…</span></div><div id="sfb" class="muted">Loading…</div></div>';
  const { cached, fresh } = await lvCached('dir', () => leaveCall('getStaffDirectory'));
  let r = cached, pg = 0, per = (() => { try { const v = localStorage.getItem('egs_sf_per'); return v === null ? 50 : Number(v); } catch (e) { return 50; } })();
  const draw = () => {
    if (!r) return;
    const c = r.counts || {}, camp = $('#sfc') ? $('#sfc').value : '', st = $('#sfs') ? $('#sfs').value : 'active', q = $('#sfq') ? $('#sfq').value.trim().toLowerCase() : '';
    const rows = (r.rows || []).filter((x) => (!camp || x.campus === camp) && (st === 'all' || (st === 'active' ? x.active !== 'Left' : st === 'left' ? x.active === 'Left' : x.status === st)) && (!q || [x.name, x.id, x.designation, x.mobile].join(' ').toLowerCase().includes(q)));
    const uniq = (k) => [...new Set((r.rows || []).map((x) => x[k]).filter(Boolean))].sort();
    PL.length = 0; const all = (r.rows || []).filter((x) => !camp || x.campus === camp), act = all.filter((x) => x.active !== 'Left'), pn = (n, l, a) => (n ? NUM(n, l, 'raw', lvPeopleT(a)) : 0);
    $('#sfb').innerHTML = `<div class="lvsum"><span class="hot">${pn(c.active ?? 0, 'Working now', act)} active</span><span>${pn(c.probation ?? 0, 'On probation', act.filter((x) => x.status === 'Probation'))} on probation</span><span>${pn(c.overdue ?? 0, 'Probation review overdue', act.filter((x) => x.review === 'overdue'))} probation review overdue</span><span>${pn(c.due ?? 0, 'Probation review due', act.filter((x) => x.review === 'due'))} review due</span><span>${pn(c.notice ?? 0, 'On notice', act.filter((x) => x.notice))} on notice</span>${c.missing ? `<span style="background:#FDECEC;color:#B42318">${pn(c.missing, 'Details missing', act.filter((x) => (x.missing || []).length))} with details missing</span>` : ''}</div>
      <div class="lvfil" style="margin:10px 0"><input id="sfq" placeholder="Search name, ID, mobile" style="width:auto;min-width:200px" value="${esc(q)}"><select id="sfc"><option value="">All campuses</option>${uniq('campus').map((x) => `<option ${x === camp ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
        <select id="sfs">${[['active', 'Working now'], ['all', 'Everyone'], ['left', 'Left'], ...uniq('status').map((x) => [x, x])].map(([v, l]) => `<option value="${esc(v)}" ${v === st ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <select id="sfn" aria-label="Rows per page">${[25, 50, 100, 0].map((n) => `<option value="${n}" ${n === per ? 'selected' : ''}>${n ? n + ' per page' : 'All on one page'}</option>`).join('')}</select><span class="small muted" style="align-self:center">${rows.length} people${per && rows.length > per ? ` · page ${pg + 1} of ${Math.ceil(rows.length / per)}` : ''}</span></div>
      ${lvTable([['id', 'ID'], ['n', 'Name'], ['c', 'Campus'], ['s', 'Status'], ['j', 'Joined'], ['l', 'Leave days'], ['sk', 'Sick'], ['p', 'Permissions'], ['lp', 'LOP requests']], (per ? rows.slice(pg * per, pg * per + per) : rows).map((x) => `<tr data-sf="${esc(x.id || x.name)}" style="cursor:pointer"><td>${esc(x.id)}</td><td><b>${esc(x.name)}</b><div class="small muted">${esc(x.designation || '')}</div>${(x.missing || []).length ? `<div class="small" style="color:#B42318">Missing: ${esc(x.missing.join(', '))}</div>` : ''}</td><td>${esc(String(x.campus || '').replace(/ Campus$/, ''))}</td><td>${esc(x.status || '')}${x.active === 'Left' ? ' <span class="small muted">(left)</span>' : ''}${x.review ? `<div class="small muted">${esc(x.review)}</div>` : ''}</td><td>${esc(x.joined ? dmy(x.joined) : '')}</td><td>${x.leaveDays ?? ''}</td><td>${x.sickDays ?? ''}</td><td>${x.perms ?? ''}</td><td>${x.lopRequests || ''}</td></tr>`).join(''))}
      ${per && rows.length > per ? `<div class="row" style="gap:8px;margin-top:10px"><button class="btn ghost small" id="sfpv" ${pg ? '' : 'disabled'}>‹ Previous</button><button class="btn ghost small" id="sfnx" ${(pg + 1) * per < rows.length ? '' : 'disabled'}>Next ›</button></div>` : ''}`;
    ['#sfc', '#sfs'].forEach((x) => ($(x).onchange = () => { pg = 0; draw(); }));
    $('#sfn').onchange = () => { per = Number($('#sfn').value); pg = 0; try { localStorage.setItem('egs_sf_per', per); } catch (e) { /* */ } draw(); };
    if ($('#sfpv')) { $('#sfpv').onclick = () => { pg--; draw(); }; $('#sfnx').onclick = () => { pg++; draw(); }; } $('#sfq').oninput = () => { clearTimeout(draw._t); draw._t = setTimeout(() => { draw(); $('#sfq').focus(); $('#sfq').setSelectionRange(99, 99); }, 300); };
    $$('[data-sf]').forEach((tr) => (tr.onclick = () => lvStaffFile(tr.dataset.sf)));
  };
  draw();
  fresh.then((x) => { r = x; $('#sfsy').textContent = ''; draw(); }).catch((e) => { $('#sfsy').textContent = '⚠ ' + niceError(e); if (!r) $('#sfb').textContent = niceError(e); });
}
async function lvStaffFile(key) {
  // One person's complete file: details, leave and permissions (all years, every status), pay and CTC, letters and documents,
  // recruitment and joining, retention, HR changes. Opens at once from the last copy; fresh data fills in quietly.
  const m = modalBox('Staff file', '<div class="muted" id="sffb" style="margin-top:10px">Loading…</div>', true);
  const dirRow = ((lvGet('dir') || {}).rows || []).find((x) => x.id === key || x.name === key);
  const id = String((dirRow && dirRow.id) || (/^EGS\d{3,4}A?$/i.test(key) ? key : '')).toUpperCase();
  const ck = 'file_' + key, hk = 'hist_' + id;
  let f = lvGet(ck) || (dirRow ? { person: dirRow, docs: [], history: [], _partial: 1 } : null), h = id ? lvGet(hk) : null, hErr = '', letters = null, sec = S.sfSec || 'sum', yr = '', ty = '';
  const R = (n) => (n || n === 0) && n !== '' ? '₹' + Number(n).toLocaleString('en-IN') : '–';
  const ay = (d) => { const t = new Date(String(d) + 'T12:00:00'); if (isNaN(t)) return ''; const y = t.getMonth() >= 5 ? t.getFullYear() : t.getFullYear() - 1; return `${y}–${String(y + 1).slice(2)}`; };   // June–March
  const pill = (st) => { const c = /approved|recorded/i.test(st) ? 'g' : /pending/i.test(st) ? 'y' : /reject|revok/i.test(st) ? 'r' : ''; return `<span class="pill ${c}">${esc(st || '–')}</span>`; };
  const row = (l, v) => (v || v === 0) && v !== '' ? `<tr><td class="muted" style="width:42%">${l}</td><td><b>${esc(String(v))}</b></td></tr>` : '';
  const paint = () => {
    const box = $('#sffb', m); if (!box) return; if (!f && !h) return;
    const p = { ...((f && f.person) || {}), ...((h && h.person) || {}) }, L = (h && h.leave) || [], pay = (h && h.pay) || [];
    const docs = (f && f.docs) || [], hdocs = (h && h.docs) || [], chg = (h && h.changes && h.changes.length ? h.changes : ((f && f.history) || []));
    const appr = L.filter((x) => /approved|recorded/i.test(x.status)), yrs = [...new Set(L.map((x) => ay(x.from)).filter(Boolean))].sort().reverse();
    const curY = ay(todayIso()), inY = (x, y) => ay(x.from) === y, tot = (a, f2) => a.filter(f2).reduce((t, x) => t + (Number(x.days) || 0), 0);
    const thisY = appr.filter((x) => inY(x, curY)), perm = (a) => a.filter((x) => /permission/i.test(x.type) || x.hours > 0);
    const tabs = [['sum', 'Summary'], ['leave', `Leave & permissions${L.length ? ' (' + L.length + ')' : ''}`], ['pay', 'Pay & CTC'], ['letters', 'Letters & documents'], ['join', 'Recruitment & joining'], ['ret', `Retention${h && h.retention && h.retention.length ? ' (' + h.retention.length + ')' : ''}`], ['chg', 'HR changes']];
    let body = '';
    if (sec === 'sum') {
      const last = pay[0], ctc = h && h.ctc;
      body = `<div class="lvwrap" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px"><div><table>${row('Designation', p.designation)}${row('Campus', p.campus)}${row('Department', p.department)}${row('Status', p.status)}${row('Joined', p.joined ? dmy(p.joined) : '')}${row('Months of service', p.months)}${row('Probation review', p.reviewDate ? dmy(p.reviewDate) : '')}${row('Mobile', p.mobile)}${row('Official email', p.officialEmail)}${row('Personal email', p.email || p.emailPersonal)}${row('Gender', p.gender)}${row('Aadhaar', p.aadhaar)}${row('PAN', p.pan)}${row('Bank', [p.bank, p.account].filter(Boolean).join(' · '))}${String(p.active).toLowerCase() === 'left' ? row('Left on', p.left || p.leaving ? dmy(p.left || p.leaving) : '') + row('Exit', [p.exitType, p.exitReason].filter(Boolean).join(' – ')) : ''}</table></div>
        <div><div class="lvnums" style="grid-template-columns:repeat(2,1fr)">
          <div class="lvnum cl"><b>${tot(thisY, (x) => !/permission/i.test(x.type))}</b><span>Leave days ${curY}</span></div><div class="lvnum cl"><b>${tot(thisY, (x) => /sick/i.test(x.type))}</b><span>Sick days ${curY}</span></div>
          <div class="lvnum pm"><b>${tot(thisY, (x) => x.lop)}</b><span>Loss of pay days ${curY}</span></div><div class="lvnum cl"><b>${perm(thisY).length}</b><span>Permissions ${curY}</span></div>
          <div class="lvnum cl"><b>${ctc && ctc.monthly ? R(ctc.monthly) : last && last['CTC Monthly'] ? R(last['CTC Monthly']) : '–'}</b><span>CTC per month</span></div><div class="lvnum cl"><b>${last ? R(last['Net Pay']) : '–'}</b><span>Last net pay${last ? ' (' + esc(last.month) + ')' : ''}</span></div></div>
          <table style="margin-top:8px">${row('Opening CL used (before the portal)', p.openingCl)}${row('Opening SL used', p.openingSl)}${row('Opening permission hours', p.openingPerm)}${row('Letters', letters ? letters.length : '…')}${row('Retention (latest)', h && h.retention && h.retention.length ? [h.retention[h.retention.length - 1]['Willing to Continue'], h.retention[h.retention.length - 1]['Management Decision']].filter(Boolean).join(' · ') : '')}</table></div></div>`;
    }
    if (sec === 'leave') {
      const list = L.filter((x) => (!yr || ay(x.from) === yr) && (!ty || (ty === 'Permission' ? /permission/i.test(x.type) || x.hours > 0 : x.type === ty)));
      const types = [...new Set(L.map((x) => x.type).filter(Boolean))].sort(), ap = list.filter((x) => /approved|recorded/i.test(x.status));
      body = `<div class="lvfil" style="margin:4px 0 8px"><select id="sfy"><option value="">All years</option>${yrs.map((y) => `<option ${y === yr ? 'selected' : ''}>${y}</option>`).join('')}</select><select id="sft"><option value="">All types</option>${types.map((t) => `<option ${t === ty ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
        <div class="small" style="margin:0 0 8px"><b>Approved:</b> ${tot(ap, (x) => !/permission/i.test(x.type))} days · CL ${tot(ap, (x) => /casual/i.test(x.type))} · SL ${tot(ap, (x) => /sick/i.test(x.type))} · Planned ${tot(ap, (x) => /planned/i.test(x.type))} · Emergency ${tot(ap, (x) => /emergency/i.test(x.type))} · Other ${tot(ap, (x) => /^other/i.test(x.type))} · <b style="color:#B42318">Loss of pay ${tot(ap, (x) => x.lop)}</b> · Permissions ${perm(ap).length} (${Math.round(perm(ap).reduce((t, x) => t + (Number(x.hours) || 0), 0) * 10) / 10} h)
          ${p.openingCl || p.openingSl ? `<br><span class="muted">Before 27 Aug 2026 the portal also carries ${p.openingCl || 0} CL and ${p.openingSl || 0} SL as an opening balance; dated entries from the old leave form are listed below.</span>` : ''}</div>
        ${list.length ? lvTableOwn([['d', 'Dates'], ['t', 'Type'], ['n', 'Days / hours'], ['s', 'Status'], ['r', 'Reason'], ['o', 'Source']], list.map((x) => `<tr><td class="nowrap">${esc(dmy(x.from))}${x.to && x.to !== x.from ? ' – ' + esc(dmy(x.to)) : ''}${x.time ? `<div class="small muted">${esc(x.time)}</div>` : ''}</td><td>${esc(x.type)}${x.lop ? ' <span class="lvwarn" style="margin:0">LOP</span>' : ''}</td><td>${x.hours ? x.hours + ' h' : x.days}</td><td>${pill(x.status)}${x.note ? `<div class="small muted">${esc(x.note)}</div>` : ''}</td><td class="small">${esc(x.reason || '')}</td><td class="small muted">${esc(x.src)}${x.by ? ' · ' + esc(x.by) : ''}</td></tr>`).join('')) : `<p class="muted small">${h ? 'No leave or permission recorded.' : hErr ? esc(hErr) : 'Loading the full history…'}</p>`}`;
    }
    if (sec === 'pay') {
      const ms = h && h.master, ctc = h && h.ctc;
      body = !h ? `<p class="muted small">${hErr ? esc(hErr) : 'Loading…'}</p>` : `<div class="lvwrap" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px"><div><b>Salary (payroll master)</b><table>${row('Gross per month', ms ? R(ms['Gross Salary']) : '')}${row('PF', ms && ms['PF Applicable'])}${row('ESI', ms && ms['ESI Applicable'])}${row('Paid by', ms && ms['Payment Mode'])}${row('Changed', ms && ms['Updated On'] ? dmy(ms['Updated On']) + (ms['Updated By'] ? ' · ' + ms['Updated By'] : '') : '')}</table></div>
        <div><b>CTC (HR's CTC sheet 2026–27)</b>${ctc ? `<table>${row('Gross per month', R(ctc.grossMonthly))}${row('Gross per year', R(ctc.grossAnnual))}${row('Take-home per month', R(ctc.takeHome))}${row('Employer PF / ESI', [ctc.employerPf, ctc.employerEsi].map(R).join(' / '))}${row('CTC per month', R(ctc.monthly))}${row('CTC per year', R(ctc.annual))}</table>${ms && ctc.grossMonthly && Number(ms['Gross Salary']) !== Number(ctc.grossMonthly) ? '<div class="lvwarn">The CTC sheet and the payroll master show different gross salaries – please check.</div>' : ''}` : '<p class="muted small">Not in the CTC sheet.</p>'}</div></div>
        <b style="display:block;margin-top:12px">Every month paid</b>${pay.length ? lvTableOwn([['m', 'Month'], ['g', 'Gross'], ['d', 'Paid days'], ['l', 'Loss of pay'], ['e', 'Earnings'], ['x', 'Deductions'], ['n', 'Net pay'], ['c', 'CTC'], ['s', 'Payroll']], pay.map((x) => `<tr><td class="nowrap">${esc(x.month || x['Run ID'] || '')}</td><td>${R(x.Gross)}</td><td>${x['Paid Days'] ?? ''}${x['Month Days'] ? ' / ' + x['Month Days'] : ''}</td><td>${Number(x['LOP Days']) ? `<b style="color:#B42318">${x['LOP Days']}</b>` : 0}</td><td>${R(x['Total Earnings'])}</td><td>${R(x['Total Deductions'])}${Number(x['Salary Advance']) ? `<div class="small muted">advance ${R(x['Salary Advance'])}</div>` : ''}</td><td><b>${R(x['Net Pay'])}</b></td><td>${R(x['CTC Monthly'])}</td><td class="small">${esc(x.runStatus || '')}${x.Remarks ? `<div class="muted">${esc(x.Remarks)}</div>` : ''}</td></tr>`).join('')) : '<p class="muted small">No payroll lines yet.</p>'}
        ${(h.slips || []).length ? `<b style="display:block;margin-top:12px">Payslips issued</b>${lvTableOwn([['s', 'Slip no.'], ['m', 'Month'], ['n', 'Net pay'], ['d', 'Issued'], ['t', 'Status']], h.slips.map((x) => `<tr><td>${esc(x['Slip No'] || '')}</td><td>${esc(String(x.Month || '').slice(0, 7))}</td><td>${R(x['Net Pay'])}</td><td>${esc(x['Issued On'] ? dmy(x['Issued On']) : '')}</td><td>${esc(x.Status || '')}</td></tr>`).join(''))}` : ''}`;
    }
    if (sec === 'letters') {
      body = `<b>Letters (from the letter system)</b><div id="sffl" class="small muted">${letters ? '' : 'Loading…'}</div>
        <b style="display:block;margin-top:12px">Documents in the HR file</b>${docs.length ? docs.map((d) => `<div class="lvrow"><div class="t"><b>${esc(d.type || d.name || 'Document')}</b><div>${esc(d.fileName || '')}${d.letterDate ? ' · ' + esc(dmy(d.letterDate)) : ''}${d.shown ? ' · shown to staff' : ''}</div></div><button class="btn ghost small" data-doc="${esc(d.id || d.docId || '')}">Open</button></div>`).join('')
          : hdocs.length ? hdocs.map((d) => `<div class="lvrow"><div class="t"><b>${esc(d.Type || 'Document')}</b><div>${esc(d['File Name'] || '')}${d['Letter Date'] ? ' · ' + esc(dmy(d['Letter Date'])) : ''}</div></div>${d['File ID'] ? `<a class="btn ghost small" target="_blank" rel="noopener" href="https://drive.google.com/file/d/${esc(d['File ID'])}/view">Open</a>` : ''}</div>`).join('') : `<p class="muted small">${f && f._partial ? 'Loading…' : 'No documents yet.'}</p>`}`;
    }
    if (sec === 'join') {
      const c = h && h.cand, ob = h && h.onboard;
      body = !h ? `<p class="muted small">${hErr ? esc(hErr) : 'Loading…'}</p>` : `<div class="lvwrap" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px"><div><b>Recruitment</b>${c ? `<table>${row('Candidate no.', c.no || c.id)}${row('Position', c.position)}${row('Way in', c.directHire ? 'Direct hire' : 'Full rounds')}${row('Decision', c.decision)}${row('Joined on', c.joinedOn ? dmy(c.joinedOn) : '')}</table>
          ${(c.rounds || []).length ? lvTableOwn([['r', 'Round'], ['d', 'Date'], ['s', 'Result'], ['p', 'Score']], c.rounds.map((x) => `<tr><td>${esc(x.round || '')}</td><td>${esc(x.date ? dmy(x.date) : '')}</td><td>${esc(x.result || '')}</td><td>${esc(x.score ?? x.pct ?? '')}</td></tr>`).join('')) : ''}
          ${Object.keys(c.onboarding || {}).length ? `<div class="small" style="margin-top:6px">${Object.entries(c.onboarding).map(([k, v]) => `✓ ${esc(k)} <span class="muted">${esc(dmy(String(v).slice(0, 10)))}</span>`).join('<br>')}</div>` : ''}` : '<p class="muted small">Joined before recruitment was in the app.</p>'}</div>
          <div><b>Joining form</b>${ob ? `<table>${row('Status', ob.status === 'submitted' ? 'Submitted' : ob.status === 'draft' ? 'Filling in' : 'Link sent')}${row('Submitted', ob.submittedAt ? dmy(ob.submittedAt.slice(0, 10)) : '')}${row('From', ob.source)}${row('Answers', ob.answers)}${row('Documents', ob.docs.length + ' of 13')}</table>` : '<p class="muted small">Not filled yet – send the joining form from Vacancies & candidates → Joining forms.</p>'}</div></div>`;
    }
    if (sec === 'ret') {
      const rr = (h && h.retention) || [];
      body = !h ? `<p class="muted small">${hErr ? esc(hErr) : 'Loading…'}</p>` : rr.length ? rr.slice().reverse().map((x) => `<div class="kid"><b class="kidh">${esc(x.round || '')}</b> ${x['Submitted On'] ? `<span class="small muted">answered ${esc(dmy(x['Submitted On']))}</span>` : '<span class="small muted">not answered</span>'}
        <table>${row('Willing to continue', x['Willing to Continue'])}${row('Reasons', [x.Reasons, x['Other Reason']].filter(Boolean).join(' · '))}${row('What could change their mind', x['What Could Change Your Mind'])}${row('Expectations', x.Expectations)}${row('How long', x['How Long'])}${row('Status', x['Retention Status'])}${row('Management decision', [x['Management Decision'], x['Decision Date'] ? dmy(x['Decision Date']) : '', x['Reviewed By']].filter(Boolean).join(' · '))}${row('Remarks', x.Remarks)}</table></div>`).join('') : '<p class="muted small">No retention rounds for this person.</p>';
    }
    if (sec === 'chg') body = chg.length ? lvTableOwn([['w', 'When'], ['f', 'What'], ['c', 'Change'], ['b', 'By']], chg.map((x) => `<tr><td class="nowrap">${esc(dmy(String(x['Effective Date'] || x['Changed On'] || x.on || x.when || x.date || '').slice(0, 10)))}</td><td>${esc(x.Field || x.field || x.what || '')}</td><td>${esc([x.From ?? x.from, x.To ?? x.to].filter((v) => v !== undefined && v !== '').join(' → ') || x.Note || x.note || '')}${x.Note && (x.From || x.To) ? `<div class="small muted">${esc(x.Note)}</div>` : ''}</td><td class="small muted">${esc(x['Changed By'] || '')}</td></tr>`).join('')) : '<p class="muted small">No changes recorded.</p>';
    box.innerHTML = `<div class="row" style="align-items:center;margin:0 0 6px"><h3 class="grow" style="margin:0">${esc(p.name || key)} <span class="small muted">${esc(p.id || id)} · ${esc(p.designation || '')}${p.campus ? ' · ' + esc(String(p.campus).replace(/ Campus$/, '')) : ''}</span>${String(p.active).toLowerCase() === 'left' ? ' <span class="pill r">Left</span>' : ''}</h3>${['admin', 'hr'].includes(myRole()) && (p.id || id) ? '<button class="btn ghost small" id="sfed">Edit details</button>' : ''}</div>
      <div class="lvtypes" style="margin:4px 0 12px">${tabs.map(([k, l]) => `<button type="button" class="${k === sec ? 'on' : ''}" data-sfs="${k}">${l}</button>`).join('')}</div>${body}
      ${!h && id && !hErr ? '<div class="small muted" style="margin-top:8px">Loading the full history…</div>' : ''}`;
    $$('[data-sfs]', m).forEach((b) => (b.onclick = () => { sec = S.sfSec = b.dataset.sfs; paint(); }));
    if ($('#sfy', m)) $('#sfy', m).onchange = () => { yr = $('#sfy', m).value; paint(); };
    if ($('#sft', m)) $('#sft', m).onchange = () => { ty = $('#sft', m).value; paint(); };
    const el = $('#sffl', m); if (el && letters) el.innerHTML = letters.length ? letters.map((x) => `<div class="lvrow"><div class="t"><b>${esc(x.Subject || x['Doc Type'] || 'Letter')}</b><div>${esc(x['Ref No'] || '')}${x['Letter Date'] ? ' · ' + esc(dmy(x['Letter Date'])) : ''} · ${esc(x.Status || '')}</div></div>${/^https?:/.test(x['PDF URL']) ? `<a class="btn ghost small" href="${esc(x['PDF URL'])}" target="_blank" rel="noopener">Open PDF</a>` : ''}</div>`).join('') : 'No letters for this person in the letter system.';
    if ($('#sfed', m)) $('#sfed', m).onclick = () => busy($('#sfed', m), async () => { try { const d = await getDoc(doc(db, 'staff', p.id || id)); if (!d.exists()) return toast(`${p.id || id} is not in the app's staff list yet – press Sync now in App logins.`); STAFF_LIST = STAFF_LIST.length ? STAFF_LIST : (await getDocs(collection(db, 'staff'))).docs.map((z) => ({ id: z.id, ...z.data() })); staffEditor({ id: d.id, ...d.data() }, () => { lvForget(ck); lvForget(hk); lvForget('dir'); m.remove(); lvStaffFile(key); }); } catch (e) { toast(niceError(e)); } });
    $$('[data-doc]', m).forEach((b) => (b.onclick = () => busy(b, async () => { try { const x = await leaveCall('getStaffDocFile', b.dataset.doc); const u = x.url || x.link || (x.base64 ? `data:${x.mimeType || 'application/pdf'};base64,${x.base64}` : ''); if (!u) return toast(x.message || 'Could not open the file.'); const w = window.open(); if (w) { if (/^data:/.test(u)) w.document.write(`<iframe src="${u}" style="border:0;width:100%;height:100vh"></iframe>`); else w.location = u; } } catch (e) { toast(niceError(e)); } })));
  };
  paint();
  Promise.all([lvLettersAll(), ltLinks(), ltCans()]).then(([Ls, lk]) => { const p = (f && f.person) || dirRow || { id, name: key }, dir0 = (lvGet('dir') || {}).rows || [p];
    letters = Ls.filter((x) => { const o = ltOwner(x, dir0, lk); return o.p ? String(o.p.id || '').toUpperCase() === String(p.id || id).toUpperCase() || (!o.p.id && o.p.name === p.name) : false; }); paint(); }).catch(() => { letters = []; paint(); });
  if (id) lvFresh(hk, () => callAppr({ action: 'staffhist', empId: id }), 60000).then((x) => { h = x; paint(); }).catch((e) => { hErr = niceError(e); paint(); });
  try { f = await lvFresh(ck, () => leaveCall('getStaffFile', key), 60000); paint(); } catch (e) { if (!f && !h) $('#sffb', m).textContent = niceError(e); }
}

async function lvRetention(box) {
  box.innerHTML = '<div class="lv"><div class="lvtop"><h2>Retention</h2><span class="lvsync" id="rtsy">Updating…</span></div><div id="rtb" class="muted">Loading…</div></div>';
  const { cached, fresh } = await lvCached('ret', () => leaveCall('getRetentionAdmin'));
  let r = cached;
  const draw = () => {
    if (!r) return;
    const rd = r.round || {}, c = r.counts || {}, f = $('#rtf') ? $('#rtf').value : '';
    PL.length = 0; const R = r.rows || [];
    const rn = (n, l, a) => (n ? NUM(n, l, 'raw', { cols: ['Name', 'Designation', 'Campus', 'Answer', 'Decision', 'Answered on'], rows: a.map((x) => plTag([x.name, x.designation || '', String(x.campus || '').replace(/ Campus$/, ''), x.submitted ? x.answer || '' : '–', x.decision || '', x.submittedOn ? dmy(x.submittedOn) : ''], lvOpenF(x.id || x.name), 'x')) }) : n ?? 0);
    const rows = (r.rows || []).filter((x) => !f || (f === 'pending' ? !x.submitted : f === 'yes' ? /yes/i.test(x.answer) : f === 'no' ? /no/i.test(x.answer) : f === 'decided' ? !!x.decision : true));
    $('#rtb').innerHTML = `<p style="margin:0 0 8px"><b>${esc(rd.title || 'No round open')}</b>${rd.opens ? ` · ${esc(dmy(rd.opens))} – ${esc(dmy(rd.closes))}` : ''}${rd.status ? ` · ${esc(rd.status)}` : ''}${rd.audience ? ` · ${esc(rd.audience)}` : ''}</p>
      <div class="lvsum"><span class="hot">${rn(c.submitted, 'Answered', R.filter((x) => x.submitted))} of ${rn(c.total, 'Everyone in this round', R)} answered</span><span>${rn(c.pending, 'Not answered yet', R.filter((x) => !x.submitted))} not yet</span><span style="background:#ECFDF3;color:#1f7a4d">${rn(c.yes, 'Willing to continue', R.filter((x) => /yes/i.test(x.answer)))} willing to continue</span><span style="background:#FDECEC;color:#B42318">${rn(c.no, 'Not continuing', R.filter((x) => /no/i.test(x.answer)))} not continuing</span><span>${rn(c.decided, 'Decided', R.filter((x) => x.decision))} decided</span></div>
      <div class="lvfil" style="margin:10px 0"><select id="rtf">${[['', 'Everyone'], ['pending', 'Not answered'], ['yes', 'Willing to continue'], ['no', 'Not continuing'], ['decided', 'Decided']].map(([v, l]) => `<option value="${v}" ${v === f ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${lvTable([['n', 'Name'], ['c', 'Campus'], ['s', 'Status'], ['a', 'Answer'], ['r', 'Retention'], ['d', 'Decision'], ['o', 'Answered on']], rows.map((x) => `<tr data-rt="${esc(x.key)}" style="cursor:pointer"><td><b>${esc(x.name)}</b><div class="small muted">${esc(x.designation || '')}</div></td><td>${esc(String(x.campus || '').replace(/ Campus$/, ''))}</td><td>${esc(x.status || '')}</td><td>${x.submitted ? esc(x.answer || '') : '<span class="muted">–</span>'}</td><td>${esc(x.retention || '')}</td><td>${esc(x.decision || '')}</td><td>${esc(x.submittedOn ? dmy(x.submittedOn) : '')}</td></tr>`).join(''))}`;
    $('#rtf').onchange = draw;
    $$('[data-rt]').forEach((tr) => (tr.onclick = async () => { const m = modalBox('Retention answer', '<div class="muted" id="rtab" style="margin-top:10px">Loading…</div>', true); try { const x = await leaveCall('getRetentionResponse', tr.dataset.rt); const a = x.response || x.answers || x.row || x; $('#rtab', m).innerHTML = `<table>${Object.entries(a).filter(([k, v]) => !['success', '_ms', 'key', 'row'].includes(k) && v !== '' && v !== null && typeof v !== 'object').map(([k, v]) => `<tr><td class="muted" style="width:38%">${esc(k)}</td><td>${esc(String(v))}</td></tr>`).join('')}</table>`; } catch (e) { $('#rtab', m).textContent = niceError(e); } }));
  };
  draw();
  fresh.then((x) => { r = x; $('#rtsy').textContent = ''; draw(); }).catch((e) => { $('#rtsy').textContent = '⚠ ' + niceError(e); if (!r) $('#rtb').textContent = niceError(e); });
}
// Letters from the EGS Letters system (appointment, confirmation …) – read through the EGS Approvals server
let LV_LET = null;
const lvLettersAll = () => LV_LET || (LV_LET = callAppr({ action: 'letters' }).then((o) => { lvPut('let', o.letters || []); return o.letters || []; }).catch((e) => { LV_LET = null; const c = lvGet('let'); if (c) return c; throw e; }));
const lvNorm = (n) => String(n || '').toLowerCase().replace(/\b(mr|mrs|ms|miss|dr|janab|moulana|moulavi)\b\.?/g, '').replace(/[^a-z]/g, '');
const lvSameName = (a, b, id) => { if (id && new RegExp('\\b' + String(id).replace(/[^\w]/g, '') + '\\b', 'i').test(String(a))) return true; const x = lvNorm(String(a || '').split(/\s*[-–]\s+|\s+[-–]\s*|\(/)[0]), y = lvNorm(b); return !!x && !!y && (x === y || (x.length > 5 && y.length > 5 && (x.includes(y) || y.includes(x)))); };
// ---------- whose letter is it? A saved link wins; then the Employee ID; then the name (both sides of the dash, spelling within 2 letters, initials ignored) ----------
let LT_LINKS = null;
const ltLinks = async (force) => { if (LT_LINKS && !force) return LT_LINKS; try { const d = await getDoc(doc(db, 'hrLinks', 'letters')); LT_LINKS = (d.exists() && d.data()) || {}; } catch (e) { LT_LINKS = LT_LINKS || {}; } return LT_LINKS; };
const ltNorm = (v) => String(v || '').toUpperCase().replace(/\b(MR|MRS|MS|DR|MISS)\b\.?/g, ' ').replace(/[^A-Z ]/g, ' ').split(/\s+/).filter((t) => t.length > 1).sort().join(' ');
const ltDist = (a, b) => { if (Math.abs(a.length - b.length) > 2) return 9; const m = a.length, n = b.length, d = [...Array(m + 1)].map((_, i) => [i, ...Array(n).fill(0)]); for (let j = 1; j <= n; j++) d[0][j] = j; for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[m][n]; };
// Candidates with an offer (not yet staff) count as people for letters: an offer letter comes before the Employee ID.
// A letter linked to a candidate follows them: once they have an Employee ID, it is theirs in the staff file too.
let LT_CANS = null;
const ltCans = async (force) => { if (LT_CANS && !force) return LT_CANS; try { LT_CANS = (await getDocs(collection(db, 'candidates'))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((c) => !['Rejected', 'Withdrawn'].includes(c.status) && REC_STAGES.indexOf(c.stage || 'Applied') >= 5); } catch (e) { LT_CANS = LT_CANS || []; } return LT_CANS; };
const ltPeople = (dir) => { const have = new Set(dir.map((d) => String(d.id).toUpperCase())); return dir.concat((LT_CANS || []).filter((c) => !c.employeeId || !have.has(String(c.employeeId).toUpperCase())).map((c) => ({ id: c.employeeId || c.id, name: c.name, designation: `${c.position || ''} · candidate ${c.no || c.id}`, cand: c.id }))); };
async function canLetters(c) {
  if (!['admin', 'hr'].includes(myRole())) return null;
  const [L, links] = await Promise.all([lvLettersAll(), ltLinks(), ltCans()]); const dir = (lvGet('dir') || {}).rows || [];
  return L.filter((x) => { const o = ltOwner(x, dir, links); return o.p && (o.p.cand === c.id || (c.employeeId && String(o.p.id).toUpperCase() === String(c.employeeId).toUpperCase())); });
}
function ltOwner(x, dir, links) {
  dir = ltPeople(dir);
  const lk = links && links[x.ID]; if (lk) { const cn = lk.cand && (LT_CANS || []).find((c) => c.id === lk.cand), id = (cn && cn.employeeId) || lk.id; const p = dir.find((d) => d.id === id) || (cn && dir.find((d) => d.cand === cn.id)); return { p: p || { id, name: lk.name, cand: lk.cand }, how: 'link' }; }
  const txt = `${x.Recipient || ''} ${x.Subject || ''}`, idm = txt.match(/\bEGS\d{3}[A-Z]?\b/i);
  if (idm) { const p = dir.find((d) => String(d.id).toUpperCase() === idm[0].toUpperCase()); if (p) return { p, how: 'id' }; }
  const parts = String(x.Recipient || '').split(/\s*[-–]\s*|\(/).map(ltNorm).filter((t) => t && !/LETTER|APPOINTMENT|CONFIRMATION|OFFER|RELIEVING|EXPERIENCE|WARNING|INCREMENT/.test(t));
  const people = dir.map((d) => ({ d, n: ltNorm(d.name) })).filter((z) => z.n);
  for (const pt of parts) { const ex = people.filter((z) => z.n === pt); if (ex.length === 1) return { p: ex[0].d, how: 'name' }; if (ex.length > 1) return { cands: ex.map((z) => z.d) }; }
  for (const pt of parts) { const cl = people.filter((z) => ltDist(z.n, pt) <= 2); if (cl.length === 1) return { p: cl[0].d, how: 'close' }; }
  for (const pt of parts) { const tk = pt.split(' '), ov = people.filter((z) => { const zt = z.n.split(' '); return tk.every((t) => zt.includes(t)) || zt.every((t) => tk.includes(t)); }); if (ov.length === 1) return { p: ov[0].d, how: 'name' }; if (ov.length > 1) return { cands: ov.map((z) => z.d) }; }
  return { cands: [] };
}
// choose the employee a letter belongs to (saved for everyone; Management or HR)
function ltLinkPick(x, dir, done) {
  if (!x) return; const o = ltOwner(x, dir, {}), first = (o.cands || []).map((d) => d.id); dir = ltPeople(dir);
  const people = dir.slice().sort((a, b) => (first.includes(b.id) - first.includes(a.id)) || String(a.name).localeCompare(String(b.name)));
  const m = modalBox('Link this letter to an employee', `<p class="small" style="margin:8px 0"><b>${esc(x.Recipient || '')}</b><br><span class="muted">${esc(x.Subject || x['Doc Type'] || '')} · ${esc(x['Ref No'] || '')}${x['Letter Date'] ? ' · ' + esc(dmy(x['Letter Date'])) : ''}</span></p>
    <input id="ltlq" placeholder="🔍 Type a name or Employee ID" style="margin-bottom:8px"><div id="ltll" style="max-height:50vh;overflow:auto"></div>`);
  const list = () => { const q = $('#ltlq', m).value.trim().toLowerCase(); $('#ltll', m).innerHTML = people.filter((d) => !q || `${d.id} ${d.name} ${d.designation}`.toLowerCase().includes(q)).slice(0, 60).map((d) => `<button class="lvrow" data-ltp="${esc(d.id)}" style="width:100%;text-align:left;border:1px solid #EEF0F5;border-radius:10px;padding:8px 10px;margin:0 0 6px;background:${first.includes(d.id) ? '#F1F6FF' : '#fff'};cursor:pointer;font:inherit"><b>${esc(d.id || '')}</b> ${esc(d.name || '')} <span class="small muted">· ${esc(d.designation || '')} · ${esc(String(d.campus || '').replace(/ Campus$/, ''))}${d.active === 'Left' ? ' · left' : ''}${first.includes(d.id) ? ' · possible match' : ''}</span></button>`).join('') || '<p class="muted small">Nobody found.</p>';
    $$('[data-ltp]', m).forEach((bt) => (bt.onclick = async () => { const d = dir.find((z) => z.id === bt.dataset.ltp); try { await setDoc(doc(db, 'hrLinks', 'letters'), { [x.ID]: { id: d.id, name: d.name, ...(d.cand ? { cand: d.cand } : {}), by: S.profile.name || '', at: new Date().toISOString() } }, { merge: true }); (LT_LINKS = LT_LINKS || {})[x.ID] = { id: d.id, name: d.name, ...(d.cand ? { cand: d.cand } : {}) }; m.remove(); toast(`Linked to ${d.name}.`); done(); } catch (e) { toast(niceError(e)); } })); };
  $('#ltlq', m).oninput = list; list(); setTimeout(() => $('#ltlq', m).focus(), 50);
}
async function lvLetters(box) {
  box.innerHTML = '<div class="lv"><div class="lvtop"><h2>Staff letters</h2><span class="lvsync" id="ltsy">Updating…</span></div><div id="ltb" class="muted">Loading…</div></div>';
  let L = lvGet('let');
  const draw = () => {
    if (!L) return;
    const q = $('#ltq') ? $('#ltq').value.trim().toLowerCase() : '', st = $('#lts') ? $('#lts').value : '';
    const dir = ((lvGet('dir') || {}).rows || []), own = (x) => ltOwner(x, dir, LT_LINKS || {}), lf = $('#ltl') ? $('#ltl').value : '';
    const rows = L.filter((x) => (!st || x.Status === st) && (!q || [x.Recipient, x.Subject, x['Ref No'], (own(x).p || {}).id].join(' ').toLowerCase().includes(q)) && (!lf || (lf === 'no' ? !own(x).p : !!own(x).p))).sort((a, b) => String(b['Letter Date']).localeCompare(String(a['Letter Date'])));
    const nNo = L.filter((x) => !own(x).p).length, canLink = ['admin', 'hr'].includes(myRole());
    $('#ltb').innerHTML = `<div class="lvfil" style="margin:0 0 10px"><input id="ltq" placeholder="Search name, subject, ref no" style="width:auto;min-width:220px" value="${esc(q)}"><select id="lts"><option value="">All</option>${[...new Set(L.map((x) => x.Status).filter(Boolean))].map((x) => `<option ${x === st ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select><select id="ltl"><option value="">Linked or not</option><option value="no" ${lf === 'no' ? 'selected' : ''}>Not linked (${nNo})</option><option value="yes" ${lf === 'yes' ? 'selected' : ''}>Linked</option></select><span class="small muted" style="align-self:center">${rows.length} letters</span></div>
      ${nNo ? `<div class="lvlop" style="margin:0 0 10px">⚠ ${nNo} letter${nNo > 1 ? 's are' : ' is'} not linked to an employee yet – choose “Not linked” below and press <b>Link</b>.</div>` : ''}
      ${lvTable([['d', 'Date'], ['r', 'Ref No'], ['e', 'Employee'], ['n', 'To'], ['s', 'Subject'], ['t', 'Status'], ['p', '']], rows.map((x) => { const o = own(x); return `<tr><td>${esc(x['Letter Date'] ? dmy(x['Letter Date']) : '')}</td><td class="small">${esc(x['Ref No'] || '')}</td><td>${o.p ? `<button class="linkbtn" data-ltf="${esc(o.p.id || o.p.name)}"><b>${esc(o.p.id || '')}</b> ${esc(o.p.name || '')}</button>${canLink ? ` <button class="linkbtn small muted" data-ltk="${esc(x.ID)}" title="Link to another employee">change</button>` : ''}` : `<span class="pill r">${o.cands && o.cands.length ? o.cands.length + ' possible' : 'not linked'}</span>${canLink ? ` <button class="btn ghost small" data-ltk="${esc(x.ID)}">Link</button>` : ''}`}</td><td><b>${esc(x.Recipient || '')}</b></td><td>${esc(x.Subject || x['Doc Type'] || '')}</td><td>${esc(x.Status || '')}</td><td>${/^https?:/.test(x['PDF URL']) ? `<a href="${esc(x['PDF URL'])}" target="_blank" rel="noopener">PDF</a>` : ''}</td></tr>`; }).join(''))}
      <p class="small muted" style="margin:8px 0 0">New letters are still made in the letter system; they appear here and in each person's file by themselves.</p>`;
    $('#lts').onchange = draw; $('#ltl').onchange = draw;
    $$('[data-ltf]', box).forEach((x) => (x.onclick = () => { const cn = (LT_CANS || []).find((c) => c.id === x.dataset.ltf || (c.employeeId === x.dataset.ltf && !dir.some((d) => d.id === c.employeeId))); if (cn) return candidateView(cn, () => {}); lvStaffFile(x.dataset.ltf); }));
    $$('[data-ltk]', box).forEach((x) => (x.onclick = () => ltLinkPick(L.find((y) => y.ID === x.dataset.ltk), dir, draw))); $('#ltq').oninput = () => { clearTimeout(draw._t); draw._t = setTimeout(() => { draw(); $('#ltq').focus(); $('#ltq').setSelectionRange(99, 99); }, 300); };
  };
  Promise.all([ltLinks(), ltCans()]).then(draw); if (!lvGet('dir')) lvFresh('dir', () => leaveCall('getStaffDirectory')).then(draw).catch(() => {});
  draw();
  LV_LET = null;
  lvLettersAll().then((x) => { L = x; $('#ltsy').textContent = ''; draw(); }).catch((e) => { $('#ltsy').textContent = '⚠ ' + niceError(e); if (!L) $('#ltb').textContent = niceError(e); });
}
// Payroll & payslips – the Leave portal's own payroll engine (prepare → check → approve → send)
async function lvPayroll(box) {
  const lastMonth = (() => { const d = new Date(Date.now() + 5.5 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
  let ym = S.payYm || lastMonth, r = null;
  box.innerHTML = `<div class="lv"><div class="lvtop"><h2>Payroll & payslips</h2><span class="lvsync" id="pysy"></span></div>
    <div class="lvfil"><input type="month" id="pym" value="${ym}" style="width:auto"><button class="btn ghost small" id="pyld">Show</button></div><div id="pyb" class="muted">Loading…</div></div>`;
  const rupee = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
  const load = async () => {
    ym = S.payYm = $('#pym').value; $('#pysy').textContent = 'Updating…';
    const c0 = lvGet('pay_' + ym); if (c0 && c0.lines) { r = c0; draw(); $('#pysy').textContent = 'Updating…'; }
    try { const [x, ck] = await Promise.all([lvFresh('payraw_' + ym, () => leaveCall('getPayroll', ym), 60000), getDoc(doc(db, 'payrollChecks', ym)).catch(() => null)]); r = x; r.checks = (ck && ck.exists() && ck.data()) || {}; lvPut('pay_' + ym, r); $('#pysy').textContent = ''; } catch (e) { $('#pysy').textContent = ''; $('#pyb').innerHTML = `<span class="err">${esc(niceError(e))}</span>`; return; }
    draw();
  };
  const act = (b, fn, ok) => busy(b, async () => { try { const x = await fn(); lvForget('payraw_' + ym); toast(x.message || ok); await load(); } catch (e) { toast(niceError(e)); } });
  const draw = () => {
    const run = r.run, t = r.totals || {}, lines = r.lines || [], q = $('#pyq') ? $('#pyq').value.trim().toLowerCase() : '';
    const st = run ? run.status : 'Not prepared';
    // HR checks only what is special: leave taken, LOP, late days, advance / other deduction, special allowance, LOP changed by hand. The rest is "nothing special".
    const special = (l) => Number(l['CL SL Days']) > 0 || Number(l['LOP Days']) > 0 || Number(l['Late Days Deduction']) > 0 || Number(l['Salary Advance']) > 0 || Number(l['Other Deduction']) > 0 || Number(l['Special Allowance']) > 0 || (l['LOP Override'] !== '' && l['LOP Override'] != null) || (l.warnings || []).some((w) => /LOP|leave|deduct|changed/i.test(w));
    const ck = r.checks || {}, F = S.payF || 'tocheck', per = S.payPer || 25;
    const VIEWS = { tocheck: ['To check', (l) => special(l)], open: ['Not checked yet', (l) => special(l) && !ck[l['Employee ID']]], done: ['Checked', (l) => special(l) && ck[l['Employee ID']]], plain: ['Nothing special', (l) => !special(l)], all: ['All', () => true] };
    const PF = S.payFl || (S.payFl = {}), uniq = (k) => [...new Set(lines.map((l) => String(l[k] || '').trim()).filter(Boolean))].sort();
    const fOk = (l) => (!PF.campus || String(l.Campus || '') === PF.campus) && (!PF.type || String(l['Staff Type'] || '') === PF.type) && (!PF.sent || (PF.sent === 'yes' ? !!l.emailed : !l.emailed)) && (!PF.warn || (l.warnings || []).length > 0);
    const found = lines.filter((l) => !q || [l['Employee Name'], l['Employee ID'], l.Designation].join(' ').toLowerCase().includes(q)).filter(q ? () => true : VIEWS[F][1]).filter(fOk)
      .sort((a, b) => (special(b) && !ck[b['Employee ID']]) - (special(a) && !ck[a['Employee ID']]));
    const SK = { n: 'Employee Name', i: 'Employee ID', g: 'Gross', p: 'Paid Days', l: 'LOP Days', e: 'Total Earnings', d: 'Total Deductions', t: 'Net Pay' }, so = S.paySort;
    if (so && SK[so.k]) { const f = SK[so.k], num = !['n', 'i'].includes(so.k); found.sort((a, b) => so.d * (num ? (Number(a[f]) || 0) - (Number(b[f]) || 0) : String(a[f] || '').localeCompare(String(b[f] || ''), 'en', { numeric: true }))); }
    const arrow = (k) => (so && so.k === k ? (so.d > 0 ? ' ▲' : ' ▼') : ' ↕');
    const sel = S.paySel || (S.paySel = new Set()); [...sel].forEach((x) => { if (!lines.some((l) => String(l['Employee ID']) === x)) sel.delete(x); });
    const pages = per === 'all' ? 1 : Math.max(1, Math.ceil(found.length / per)), pg = Math.min(S.payPg || 0, pages - 1), rows = per === 'all' ? found : found.slice(pg * per, pg * per + per);
    PL.length = 0;
    const dedCols = ['Late Days Deduction', 'Salary Advance', 'Other Deduction'], money = (v) => (Number(v) ? rupee(v) : '');
    const PN = (v, title, a, why) => (a.length ? NUM(v, `${title} · ${r.label || ym}`, 'raw', { cols: why ? ['Name', 'ID', 'LOP days', 'Late days', 'Advance', 'Other', 'Total deductions', 'Net pay', 'Remarks / reason'] : ['Name', 'ID', 'Designation', 'Paid days', 'Earnings', 'Deductions', 'Net pay'], rows: a.map((l) => plTag(why ? [l['Employee Name'], l['Employee ID'], l['LOP Days'] || '', l['Late Days Deduction'] || '', money(l['Salary Advance']), money(l['Other Deduction']), rupee(l['Total Deductions']), rupee(l['Net Pay']), l.Remarks || (l.warnings || []).join(' · ') || ''] : [l['Employee Name'], l['Employee ID'], l.Designation || '', l['Paid Days'] ?? '', rupee(l['Total Earnings']), rupee(l['Total Deductions']), rupee(l['Net Pay'])], { _open: () => lvPayslip(ym, String(l['Employee ID']), st === 'Draft', load, l, ['Approved', 'Sent'].includes(st)) }, 'x')) }) : v);
    const spec = lines.filter(special), nCk = spec.filter((l) => ck[l['Employee ID']]).length, nPlain = lines.length - spec.length;
    const hrDed = (l) => Number(l['LOP Days']) > 0 || Number(l['Late Days Deduction']) > 0 || Number(l['Salary Advance']) > 0 || Number(l['Other Deduction']) > 0, needWhy = (l) => hrDed(l) && !String(l.Remarks || '').trim(), noWhy = lines.filter(needWhy);
    $('#pyb').innerHTML = `<div class="lvsum"><span class="hot">${esc(r.label || ym)} · ${esc(st)}</span>${run ? `<span style="${nCk === spec.length ? 'background:#ECFDF3;color:#1f7a4d' : ''}">${PN(nCk, 'Checked by HR', spec.filter((l) => ck[l['Employee ID']]))} of ${PN(spec.length, 'To check (leave, LOP or a change)', spec)} checked</span><span>${PN(nPlain, 'Nothing special (no leave, no change)', lines.filter((l) => !special(l)))} nothing special</span>${noWhy.length ? `<span style="background:#FDECEC;color:#B42318">${PN(noWhy.length, 'LOP or deduction with no reason', noWhy, 1)} without a reason</span>` : ''}` : ''}${run && run.approvedBy ? `<span>Approved by ${esc(run.approvedBy)}</span>` : ''}${run && run.sentOn ? `<span>Sent ${esc(run.sentOn)}</span>` : ''}</div>
      ${run ? `<div class="lvnums" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr))"><div class="lvnum cl"><b>${PN(t.people || 0, 'Everyone on this payroll', lines)}</b><span>People</span></div><div class="lvnum cl"><b>${PN(rupee(t.earnings), 'Earnings', lines)}</b><span>Total earnings</span></div><div class="lvnum pm"><b>${PN(rupee(t.deductions), 'Deductions – who and why', lines.filter((l) => Number(l['Total Deductions']) > 0), 1)}</b><span>Deductions</span></div><div class="lvnum sl"><b>${PN(rupee(t.net), 'Net pay', lines)}</b><span>Net pay</span></div><div class="lvnum pm"><b>${PN(t.lop || 0, 'Loss of pay – who and why', lines.filter((l) => Number(l['LOP Days']) > 0), 1)}</b><span>LOP days</span></div><div class="lvnum cl"><b>${PN(t.sent || 0, 'Payslips sent', lines.filter((l) => l.emailed))}</b><span>Payslips sent</span></div></div>` : '<p class="muted">This month has not been prepared yet.</p>'}
      <div class="row" style="gap:8px;flex-wrap:wrap;margin:6px 0 12px">
        ${!run || st === 'Draft' ? `<button class="btn" id="pyprep">${run ? 'Prepare again (refresh from leave)' : 'Prepare this month'}</button>` : ''}
        ${run && st === 'Draft' && r.canApprove ? '<button class="btn gold" id="pyok">✓ Approve the payroll</button>' : ''}
        ${run && st === 'Approved' && r.canApprove ? '<button class="btn ghost" id="pyre">Reopen for changes</button>' : ''}
        ${run && st !== 'Draft' ? '<button class="btn" id="pysend">Email payslips (20 at a time)</button>' : ''}</div>
      ${run && st !== 'Draft' ? '<div class="lvlop" style="margin:0 0 12px">⚠ Emails to Gmail addresses are being blocked until the school email domain is set up (SPF / DKIM). Check one test payslip first.</div>' : ''}
      ${run ? `<div class="lvtypes" style="margin:0 0 8px">${Object.entries(VIEWS).map(([k, v]) => `<button type="button" data-pyf="${k}" class="${F === k ? 'on' : ''}">${v[0]} · ${lines.filter(v[1]).length}</button>`).join('')}</div>
      <div class="lvfil">${[['campus', 'All campuses', uniq('Campus')], ['type', 'All staff types', uniq('Staff Type')], ['sent', 'Sent or not', [['yes', 'Payslip sent'], ['no', 'Not sent']]], ['warn', 'Any warnings', [['1', 'With a warning']]]].map(([k, all0, opts]) => `<select data-pyfl="${k}" style="width:auto"><option value="">${all0}</option>${opts.map((o) => { const [v, t2] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${PF[k] === v ? 'selected' : ''}>${esc(t2)}</option>`; }).join('')}</select>`).join('')}${Object.values(PF).some(Boolean) ? '<button class="linkbtn" id="pyflx">Clear filters</button>' : ''}</div>
      ${sel.size ? `<div class="pybulk"><b>${sel.size} selected</b>${sel.size < found.length ? ` · <button class="linkbtn" id="pyselall">Select all ${found.length} in this view</button>` : ''}<span class="grow"></span>${['admin', 'hr', 'accounts'].includes(myRole()) ? '<button class="btn small" id="pybck">✓ Mark as checked</button>' : ''}<button class="btn ghost small" id="pybxl">⬇ Excel</button><button class="btn ghost small" id="pybclr">Clear</button></div>` : ''}
      <div class="lvfil"><input id="pyq" placeholder="Search name or ID" style="width:auto;min-width:200px" value="${esc(q)}"><select id="pyper" style="width:auto">${[25, 50, 'all'].map((n) => `<option value="${n}" ${String(per) === String(n) ? 'selected' : ''}>${n === 'all' ? 'All' : n + ' per page'}</option>`).join('')}</select>${pages > 1 ? `<button class="btn ghost small" id="pyprev" ${pg ? '' : 'disabled'}>‹</button><span class="small" style="align-self:center">Page ${pg + 1} of ${pages}</span><button class="btn ghost small" id="pynext" ${pg < pages - 1 ? '' : 'disabled'}>›</button>` : ''}<span class="small muted" style="align-self:center">${found.length} people · tap a row to see the payslip${st === 'Draft' ? ' or change LOP / late days / advance' : ''}</span></div>
        <div class="lvpay">${lvTable([['x', `<input type="checkbox" id="pyall" title="Select all on this page" ${rows.length && rows.every((l) => sel.has(String(l['Employee ID']))) ? 'checked' : ''}>`], ['i', 'Emp. ID' + arrow('i'), 1], ['n', 'Name' + arrow('n'), 1], ['g', 'Gross' + arrow('g'), 1], ['p', 'Paid days' + arrow('p'), 1], ['l', 'LOP' + arrow('l'), 1], ['e', 'Earnings' + arrow('e'), 1], ['d', 'Deductions' + arrow('d'), 1], ['t', 'Net pay' + arrow('t'), 1], ['w', 'Check']], rows.map((l) => `<tr data-py="${esc(l['Employee ID'])}" style="cursor:pointer"><td data-nox><input type="checkbox" data-pysel="${esc(l['Employee ID'])}" ${sel.has(String(l['Employee ID'])) ? 'checked' : ''}></td><td class="small">${esc(l['Employee ID'])}</td><td><b class="pyname">${esc(l['Employee Name'])}</b>${special(l) && !ck[l['Employee ID']] ? ' <span class="pill r" style="font-size:11px">to check</span>' : ''}<div class="small muted"><span class="pyid-m">${esc(l['Employee ID'])} · </span>${esc(l.Designation || '')}</div></td><td>${rupee(l.Gross)}</td><td>${l['Paid Days'] ?? ''}</td><td>${l['LOP Days'] ? `<b style="color:#B42318">${l['LOP Days']}</b>` : 0}</td><td>${rupee(l['Total Earnings'])}</td><td>${rupee(l['Total Deductions'])}</td><td><b>${rupee(l['Net Pay'])}</b></td><td class="small">${ck[l['Employee ID']] ? `<span style="color:#1f7a4d">✓ checked · ${esc(ck[l['Employee ID']].by || '')}</span><br>` : ''}${needWhy(l) ? '<span class="lvwarn" style="margin:0 4px 2px 0;background:#FDECEC;color:#B42318">reason missing</span>' : l.Remarks && hrDed(l) ? `<span class="muted">${esc(String(l.Remarks).slice(0, 60))}</span><br>` : ''}${(l.warnings || []).map((w) => `<span class="lvwarn" style="margin:0 4px 2px 0">${esc(w)}</span>`).join('')}${l.emailed ? '<span class="small" style="color:#1f7a4d">sent</span>' : ''}</td></tr>`).join(''))}</div>` : ''}`;
    if ($('#pyprep')) $('#pyprep').onclick = () => { $('#pysy').textContent = 'Preparing the payroll from the leave records – this takes about a minute. Please keep this page open.'; act($('#pyprep'), () => leaveCall('payrollPrepare', ym), 'Prepared.'); };
    if ($('#pyok')) $('#pyok').onclick = async () => { if (await askConfirm(`Approve the payroll for ${r.label || ym}? Net pay ${rupee(t.net)} for ${t.people} people.${nCk < spec.length ? ` Only ${nCk} of the ${spec.length} payslips with leave or a change are checked.` : ''}${noWhy.length ? ` ${noWhy.length} have LOP or a deduction with no reason.` : ''} After this, HR can email the payslips.`)) act($('#pyok'), () => leaveCall('payrollApprove', ym), 'Approved.'); };
    if ($('#pyre')) $('#pyre').onclick = () => act($('#pyre'), () => leaveCall('payrollReopen', ym), 'Reopened.');
    if ($('#pysend')) $('#pysend').onclick = async () => { if (await askConfirm('Email the payslips that are not sent yet (20 at a time)?')) act($('#pysend'), () => leaveCall('payrollSend', ym, ''), 'Sent.'); };
    $$('[data-pyf]').forEach((b) => (b.onclick = () => { S.payF = b.dataset.pyf; S.payPg = 0; draw(); }));
    $$('.lvpay th[data-sort]').forEach((h) => (h.onclick = () => { const k = h.dataset.sort; S.paySort = so && so.k === k ? { k, d: -so.d } : { k, d: ['n', 'i'].includes(k) ? 1 : -1 }; S.payPg = 0; draw(); }));
    if ($('#pyper')) $('#pyper').onchange = () => { const v = $('#pyper').value; S.payPer = v === 'all' ? 'all' : Number(v); S.payPg = 0; draw(); };
    if ($('#pyprev')) $('#pyprev').onclick = () => { S.payPg = pg - 1; draw(); };
    if ($('#pynext')) $('#pynext').onclick = () => { S.payPg = pg + 1; draw(); };
    if ($('#pyq')) $('#pyq').oninput = () => { clearTimeout(draw._t); draw._t = setTimeout(() => { draw(); $('#pyq').focus(); $('#pyq').setSelectionRange(99, 99); }, 300); };
    $$('[data-pyfl]').forEach((el) => (el.onchange = () => { PF[el.dataset.pyfl] = el.value; S.payPg = 0; draw(); }));
    if ($('#pyflx')) $('#pyflx').onclick = () => { S.payFl = {}; S.payPg = 0; draw(); };
    $$('[data-pysel]').forEach((cb) => (cb.onclick = (e) => { e.stopPropagation(); cb.checked ? sel.add(cb.dataset.pysel) : sel.delete(cb.dataset.pysel); draw(); }));
    $$('#pyb td[data-nox]').forEach((td) => td.addEventListener('click', (e) => e.stopPropagation()));
    if ($('#pyall')) $('#pyall').onclick = (e) => { e.stopPropagation(); const on = $('#pyall').checked; rows.forEach((l) => (on ? sel.add(String(l['Employee ID'])) : sel.delete(String(l['Employee ID'])))); draw(); };
    if ($('#pyselall')) $('#pyselall').onclick = () => { found.forEach((l) => sel.add(String(l['Employee ID']))); draw(); };
    if ($('#pybclr')) $('#pybclr').onclick = () => { sel.clear(); draw(); };
    if ($('#pybxl')) $('#pybxl').onclick = () => { const L2 = lines.filter((l) => sel.has(String(l['Employee ID']))); downloadCsv(`Payroll ${r.label || ym} – selected.csv`, [['Employee ID', 'Name', 'Designation', 'Campus', 'Gross', 'Paid days', 'LOP days', 'Late days', 'Advance', 'Other', 'Earnings', 'Deductions', 'Net pay', 'Reason / remarks', 'Checked by'], ...L2.map((l) => [l['Employee ID'], l['Employee Name'], l.Designation, l.Campus, l.Gross, l['Paid Days'], l['LOP Days'], l['Late Days Deduction'], l['Salary Advance'], l['Other Deduction'], l['Total Earnings'], l['Total Deductions'], l['Net Pay'], l.Remarks, (ck[l['Employee ID']] || {}).by || ''])]); };
    if ($('#pybck')) $('#pybck').onclick = () => busy($('#pybck'), async () => {
      const L2 = lines.filter((l) => sel.has(String(l['Employee ID']))), skip = L2.filter(needWhy), go = L2.filter((l) => !needWhy(l));
      if (!go.length) return toast('Write the reason for the LOP or deduction first – none of these can be marked yet.');
      if (!(await askConfirm(`Mark ${go.length} payslip${go.length > 1 ? 's' : ''} as checked?${skip.length ? `\n\n${skip.length} will be skipped because the LOP or deduction has no reason yet: ${skip.slice(0, 8).map((l) => l['Employee Name']).join(', ')}${skip.length > 8 ? '…' : ''}.` : ''}`))) return;
      const at = new Date().toISOString(), by = S.profile.name || '', upd = {}; go.forEach((l) => (upd[l['Employee ID']] = { by, at }));
      try { await setDoc(doc(db, 'payrollChecks', ym), upd, { merge: true }); Object.assign(ck, upd); r.checks = ck; lvPut('pay_' + ym, r); go.forEach((l) => sel.delete(String(l['Employee ID']))); toast(`${go.length} marked as checked${skip.length ? ` · ${skip.length} skipped (no reason)` : ''}.`); draw(); } catch (e) { toast(niceError(e)); }
    });
    $$('[data-py]').forEach((tr) => (tr.onclick = () => lvPayslip(ym, tr.dataset.py, st === 'Draft', load, lines.find((l) => String(l['Employee ID']) === tr.dataset.py), ['Approved', 'Sent'].includes(st))));
  };
  $('#pyld').onclick = load; $('#pym').onchange = load;
  load();
}
const PS_MEM = new Map();
// the payslip's "Digitally verifiable salary slip" box: real code + QR to the app's own Verify page (instead of the old Google Sites page)
async function psVerifyBox(fr, ym, id, line, issued) {
  try {
    const d = fr.contentDocument; if (!d || !issued || !line) return;
    const box = [...d.querySelectorAll('div,section,td,table')].filter((e) => /Digitally verifiable salary slip/i.test(e.textContent) && /Verification Code/i.test(e.textContent)).sort((a, b) => a.textContent.length - b.textContent.length)[0]; if (!box) return;
    const slip = `EGS-${ym}-${id}`.toUpperCase(), key = 'egs_psv_' + slip + '_' + Math.round(Number(line['Net Pay']) || 0);
    let code = ''; try { code = localStorage.getItem(key) || ''; } catch (e) { /* */ }
    if (!code) { const r = await callAppr({ action: 'payslipissue', slip, name: line['Employee Name'], empId: id, designation: line.Designation || '', month: new Date(ym + '-01T12:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }), net: line['Net Pay'], gross: line['Total Earnings'], paidDays: line['Paid Days'] }); code = r.code; try { localStorage.setItem(key, code); } catch (e) { /* */ } }
    const url = appLink('verify=' + slip + '.' + code), shown = appLink('verify=').replace(/^https?:\/\//, '').replace(/\?.*$/, '') + ' → Verify';
    const w = d.createTreeWalker(box, NodeFilter.SHOW_TEXT); const ns = []; while (w.nextNode()) ns.push(w.currentNode);
    ns.forEach((n) => { n.nodeValue = n.nodeValue.replace(/issued when the payslip is sent/i, code).replace(/sites\.google\.com\/\S*payslip-verify\S*/i, shown); });
    const q = qrcode(0, 'M'); q.addData(url); q.make();
    const img = d.createElement('img'); img.src = q.createDataURL(3, 2); img.alt = 'Scan to verify'; img.style.cssText = 'position:absolute;right:12px;top:50%;transform:translateY(-50%);width:88px;height:88px';
    box.style.position = 'relative'; box.style.paddingRight = '112px'; box.appendChild(img);
  } catch (e) { /* the payslip still shows without the QR */ }
}
async function lvPayslip(ym, id, canEdit, reload, line, issued) {
  const m = modalBox('Payslip', `<div id="psb" class="muted" style="margin-top:10px">Loading…</div>${canEdit ? `<div style="border-top:1px solid #EEF0F5;margin-top:12px;padding-top:10px"><b>Change for this month</b><div class="grid2" style="margin-top:6px">${fld('pslop', 'LOP days (leave blank to use the leave record)', line && line['LOP Override'] !== '' && line['LOP Override'] !== null ? line['LOP Override'] : '', 'type="number" min="0" step="0.5"')}${fld('pslate', 'Late days deduction', line ? line['Late Days Deduction'] || 0 : 0, 'type="number" min="0" step="0.5"')}${fld('psadv', 'Salary advance (₹)', line ? line['Salary Advance'] || 0 : 0, 'type="number" min="0"')}${fld('psoth', 'Other deduction (₹)', line ? line['Other Deduction'] || 0 : 0, 'type="number" min="0"')}${fld('psspl', 'Special allowance (₹)', line ? line['Special Allowance'] || 0 : 0, 'type="number" min="0"')}${fld('psrem', 'Reason (HR note) – why LOP, late or a deduction', line ? line.Remarks || '' : '')}</div><button class="btn block" id="pssave" style="margin-top:10px">Save</button></div>` : ''}
    ${['admin', 'hr', 'accounts'].includes(myRole()) ? `<div class="row" style="justify-content:flex-end;gap:8px;margin-top:10px"><span class="small muted grow" id="psck"></span><button class="btn ${canEdit ? 'ghost' : ''}" id="pschk">✓ Payslip checked</button></div>` : ''}`, true);
  const ckRef = doc(db, 'payrollChecks', ym);
  getDoc(ckRef).then((d) => { const c = d.exists() && d.data()[id]; if (c && $('#psck', m)) { $('#psck', m).textContent = `Checked by ${c.by} on ${dmy(c.at.slice(0, 10))}`; $('#pschk', m).textContent = 'Check again'; } }).catch(() => {});
  if ($('#pschk', m)) $('#pschk', m).onclick = () => busy($('#pschk', m), async () => {
    const l = line || {}; if ((Number(l['LOP Days']) > 0 || Number(l['Late Days Deduction']) > 0 || Number(l['Salary Advance']) > 0 || Number(l['Other Deduction']) > 0) && !String(l.Remarks || '').trim()) return toast('Write the reason for the LOP or deduction first, then press Save.');
    try { await setDoc(ckRef, { [id]: { by: S.profile.name || '', at: new Date().toISOString() } }, { merge: true }); toast('Marked as checked.'); m.remove(); reload(); } catch (e) { toast(niceError(e)); }
  });
  const ck0 = $('#pschk', m); if (ck0) { ck0.disabled = true; ck0.title = 'Opens once the payslip has loaded'; }
  const ckey = `egs_ps_${ym}_${id}_${line ? Math.round(Number(line['Net Pay']) || 0) : ''}`;
  let html = PS_MEM.get(ckey); if (!html) { try { html = localStorage.getItem(ckey) || ''; } catch (e) { html = ''; } }
  const show = (hh) => { $('#psb', m).innerHTML = `<iframe title="Payslip" style="width:100%;height:520px;border:1px solid #E7EAF1;border-radius:12px;background:#fff"></iframe><div class="row" style="justify-content:flex-end;margin-top:6px"><button class="btn ghost small" id="psprint">Print / save as PDF</button></div>`; const fr = $('iframe', m); fr.srcdoc = hh; fr.onload = () => psVerifyBox(fr, ym, id, line, issued); $('#psprint', m).onclick = () => fr.contentWindow.print(); if (ck0) { ck0.disabled = false; ck0.title = ''; } };
  if (html) show(html);
  else { const t0 = Date.now(), tick = setInterval(() => { const el = $('#psb', m); if (!el || !el.isConnected) return clearInterval(tick); el.textContent = `Loading the payslip from the leave system… ${Math.round((Date.now() - t0) / 1000)} s`; }, 1000);
    try { const x = await leaveCall('payrollPayslipView', ym, id); clearInterval(tick); html = x.html || ''; PS_MEM.set(ckey, html); try { localStorage.setItem(ckey, html); } catch (e) { /* storage full */ } show(html); } catch (e) { clearInterval(tick); $('#psb', m).textContent = niceError(e); } }
  if ($('#pssave', m)) $('#pssave', m).onclick = () => busy($('#pssave', m), async () => { if ((Number($('#pslop', m).value) > 0 || Number($('#pslate', m).value) > 0 || Number($('#psadv', m).value) > 0 || Number($('#psoth', m).value) > 0) && !$('#psrem', m).value.trim()) return toast('Please write the reason for the LOP, late days or deduction.'); try { const x = await leaveCall('payrollEditLine', ym, id, { lop: $('#pslop', m).value, late: $('#pslate', m).value, advance: $('#psadv', m).value, other: $('#psoth', m).value, special: $('#psspl', m).value, remarks: $('#psrem', m).value }); toast(x.message || 'Saved.'); m.remove(); lvForget('payraw_' + ym); reload(); } catch (e) { toast(niceError(e)); } });
}
function modalBox(title, inner, wide) {
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="mbox" style="max-width:${wide ? 860 : 640}px;width:calc(100% - 24px);max-height:90vh;overflow:auto"><div class="row" style="align-items:center"><h2 class="grow" style="margin:0">${title}</h2><button class="linkbtn" data-x>✕ Close</button></div>${inner}</div>`;
  document.body.appendChild(m); $('[data-x]', m).onclick = () => m.remove(); return m;
}
function vacancyForm(v, done) {
  v = v || { status: 'Open', openings: 1, campus: 'SMART' };
  const m = modalBox(v.id ? 'Edit vacancy' : 'Add vacancy', `<div class="grid2" style="margin-top:10px">${fld('vp', 'Position * (e.g. TGT – Science)', v.position || '')}<div><label for="vc">Campus</label><select id="vc">${['SMART', 'STAR', 'BOTH'].map((c) => `<option value="${c}" ${v.campus === c ? 'selected' : ''}>${campusName(c)}</option>`).join('')}</select></div>
    ${fld('vs', 'Subject / area', v.subject || '')}${fld('vo', 'Openings', v.openings || 1, 'type="number" min="1"')}${fld('vf', 'Fill by', v.fillBy || '', 'type="date"')}${fld('vpan', 'Demo / interview panel', v.panel || '')}
    <div><label for="vst">Status</label><select id="vst">${['Open', 'Closed'].map((x) => `<option ${v.status === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>${fld('vn', 'Notes', v.notes || '')}</div><button class="btn" id="vsave" style="margin-top:12px">Save</button>`);
  $('#vsave', m).onclick = () => busy($('#vsave', m), async () => {
    const x = { position: $('#vp', m).value.trim(), campus: $('#vc', m).value, subject: $('#vs', m).value.trim(), openings: Number($('#vo', m).value) || 1, fillBy: $('#vf', m).value, panel: $('#vpan', m).value.trim(), status: $('#vst', m).value, notes: $('#vn', m).value.trim(), updated: serverTimestamp() };
    if (!x.position) return toast('Enter the position.');
    try { if (v.id) await updateDoc(doc(db, 'vacancies', v.id), x); else await setDoc(doc(collection(db, 'vacancies')), { ...x, opened: todayIso(), created: serverTimestamp() }); m.remove(); toast('Saved.'); done(); } catch (e) { toast(niceError(e)); }
  });
}
function candidateForm(c, vac, done) {
  c = c || { campus: 'SMART', applied: todayIso(), source: 'Walk-in' };
  const m = modalBox(c.id ? 'Edit candidate' : 'Add candidate', `<div class="grid2" style="margin-top:10px">${fld('cn', 'Full name *', c.name || '')}${fld('cp', 'Mobile *', c.phone || '', 'type="tel" inputmode="numeric" maxlength="14"')}${fld('ce', 'Email', c.email || '', 'type="email"')}
    <div><label for="cv">Vacancy</label><select id="cv"><option value="">Not for a listed vacancy</option>${vac.filter((v) => v.status !== 'Closed' || v.id === c.vacancyId).map((v) => `<option value="${esc(v.id)}" ${c.vacancyId === v.id ? 'selected' : ''}>${esc(v.position)} – ${campusName(v.campus)}</option>`).join('')}</select></div>
    ${fld('cpo', 'Position * (filled from the vacancy)', c.position || '')}<div><label for="cc">Campus</label><select id="cc">${['SMART', 'STAR', 'BOTH'].map((x) => `<option value="${x}" ${c.campus === x ? 'selected' : ''}>${campusName(x)}</option>`).join('')}</select></div>
    ${fld('cq', 'Qualification', c.qualification || '')}${fld('cx', 'Experience (years)', c.experience ?? '', 'type="number" step="0.5" min="0"')}${fld('ccs', 'Current salary (₹/month)', c.currentSalary || '', 'inputmode="numeric"')}${fld('ces', 'Expected salary (₹/month)', c.expectedSalary || '', 'inputmode="numeric"')}
    ${fld('cnp', 'Notice period', c.notice || '')}<div><label for="cs">Source</label><select id="cs">${REC_SOURCES.map((x) => `<option ${c.source === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
    ${fld('cr', 'Resume link (Google Drive)', c.resume || '')}${fld('ca', 'Applied on', c.applied || todayIso(), 'type="date"')}${fld('cno', 'Notes', c.notes || '')}</div>
    ${c.id ? '' : '<label style="display:flex;gap:10px;align-items:flex-start;font-weight:500;margin-top:10px"><input id="cdh" type="checkbox" style="width:20px;height:20px;min-height:20px;margin-top:2px;flex-shrink:0"> <span><b>Direct hire</b> – no written test, interview or demo (service staff, drivers, attenders). Goes straight to Offer; then give the Employee ID.</span></label>'}
    <button class="btn" id="csave" style="margin-top:12px">Save</button>`, true);
  $('#cv', m).onchange = () => { const v = vac.find((x) => x.id === $('#cv', m).value); if (v) { $('#cpo', m).value = v.position; $('#cc', m).value = v.campus; } };
  $('#csave', m).onclick = () => busy($('#csave', m), async () => {
    const x = { name: $('#cn', m).value.trim(), phone: mobile10($('#cp', m).value), email: $('#ce', m).value.trim(), vacancyId: $('#cv', m).value, position: $('#cpo', m).value.trim(), campus: $('#cc', m).value, qualification: $('#cq', m).value.trim(),
      experience: $('#cx', m).value, currentSalary: $('#ccs', m).value.trim(), expectedSalary: $('#ces', m).value.trim(), notice: $('#cnp', m).value.trim(), source: $('#cs', m).value, resume: $('#cr', m).value.trim(), applied: $('#ca', m).value, notes: $('#cno', m).value.trim(), updated: serverTimestamp() };
    if (!x.name || !x.position) return toast('Enter the name and the position.');
    if (x.phone.length !== 10) return toast('Enter a 10-digit mobile number.');
    try {
      // one person, one record: the same mobile is never added twice, and staff already working are not re-recruited
      const bl = await getDoc(doc(db, 'blacklist', mobile10(x.phone))).catch(() => null);
      if (bl && bl.exists() && !await askConfirm(`⚠ DO NOT REHIRE: ${bl.data().name} – ${bl.data().reason} (added ${dmy(String(bl.data().at || '').slice(0, 10))} by ${bl.data().by}). Save this candidate anyway? An Employee ID cannot be given.`)) return;
      const [dc, ds] = await Promise.all([getDocs(query(collection(db, 'candidates'), where('phone', '==', x.phone))), getDocs(query(collection(db, 'staff'), where('mobile', '==', x.phone)))]);
      const twin = dc.docs.find((d) => d.id !== c.id), st = ds.docs.find((d) => d.data().active !== false);
      if (twin && !await askConfirm(`${twin.data().name} (${twin.id}, ${twin.data().stage || 'Applied'}) already has this mobile number. Add another record anyway?`)) return;
      if (st && !c.id && !await askConfirm(`This mobile belongs to ${st.data().name} (${st.id}), who is already on the staff. Continue?`)) return;
      const dh = !c.id && $('#cdh', m)?.checked;
      if (c.id) await updateDoc(doc(db, 'candidates', c.id), x);
      else { const no = await canNo(); await setDoc(doc(db, 'candidates', no), { ...x, no, stage: dh ? 'Offer' : 'Applied', status: 'Active', ...(dh ? { decision: 'Selected', directHire: true } : {}), hr: {}, onboarding: {}, rounds: [], created: serverTimestamp(), history: [historyEntry(dh ? 'Direct hire – no tests → Offer' : 'Candidate added')] }); }
      m.remove(); toast('Saved.'); done();
    } catch (e) { toast(niceError(e)); }
  });
}
// ---------- Recruitment rounds: the day's working list, like Admission rounds ----------
async function paneRecRounds() {
  const pane = $('#pane'); pane.innerHTML = '<div class="card muted">Loading…</div>';
  let cans = [];
  try { cans = (await getDocs(collection(db, 'candidates'))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((c) => !['Rejected', 'Withdrawn'].includes(c.status)); }
  catch (e) { pane.innerHTML = `<div class="card err">${esc(niceError(e))}</div>`; return; }
  const camp = myCampus(); if (camp !== 'BOTH') cans = cans.filter((c) => c.campus === camp || c.campus === 'BOTH');
  const td = todayIso(), ix = (c) => REC_STAGES.indexOf(c.stage || 'Applied');
  let lets = null;
  pane.innerHTML = `<div class="card"><h2 style="margin:0">Recruitment rounds</h2><p class="small muted" style="margin:2px 0 10px">Candidates from HR screening to joining. Open a candidate to record a round, schedule the next one, give the Employee ID or send the joining form.</p>
    <div class="row" style="gap:8px"><select id="rrw" style="width:auto"><option value="today">Today (scheduled, or a round recorded today)</option><option value="week">Scheduled in the next 7 days</option><option value="wait">In rounds – not scheduled yet</option><option value="offer">Offer & joining</option><option value="all">Everyone in process</option></select>
    <input id="rrq" class="grow" placeholder="Search name, mobile or CAN number" style="min-width:200px"></div><div id="rrl" style="margin-top:10px"></div></div>`;
  const chip = (ok, l) => `<span class="pill" style="${ok ? 'background:#E3F5EA;color:#1f7a4d' : ''}">${ok ? '✓' : '–'} ${l}</span>`;
  const draw = () => {
    const w = $('#rrw').value, q = $('#rrq').value.trim().toLowerCase();
    const l = cans.filter((c) => { const nd = (c.next || {}).date || '', today = (c.rounds || []).some((r) => r.date === td);
      if (q) return `${c.name} ${c.phone} ${c.no || c.id} ${c.employeeId || ''}`.toLowerCase().includes(q);
      if (c.stage === 'Joined') return w === 'all' && false;
      return w === 'all' || (w === 'today' && (nd === td || today)) || (w === 'week' && nd >= td && nd <= addDaysIso(td, 7)) || (w === 'wait' && ix(c) <= 4 && !(nd >= td)) || (w === 'offer' && ix(c) >= 5); })
      .sort((a, b) => String((a.next || {}).date || '9').localeCompare(String((b.next || {}).date || '9')) || String((a.next || {}).time || '').localeCompare(String((b.next || {}).time || '')) || ix(b) - ix(a));
    const offerOf = (c) => lets && lets.some((x) => x.cand === c.id && /offer/i.test(x.k));
    $('#rrl').innerHTML = l.length ? l.map((c) => { const R = (k) => (c.rounds || []).some((r) => r.round === k && r.result === 'Pass'), ob = c.onboarding || {};
      return `<div class="item"><div class="grow"><b>${esc(c.name)}</b> <span class="small muted">· ${esc(c.no || c.id)} · ${esc(c.position || '')} · ${campShort(c.campus)} · ${esc(c.stage || 'Applied')}${c.directHire ? ' · direct hire' : ''}</span><br>
        <span class="small">${(c.next || {}).date ? `Next: <b>${esc(c.next.round)}</b> · ${esc(niceDay(c.next.date))}${c.next.time ? ', ' + esc(c.next.time) : ''}${c.next.panel ? ' · ' + esc(c.next.panel) : ''}` : ix(c) <= 4 ? '<span class="muted">Next round not scheduled</span>' : ''} · ${esc(c.phone || '')}</span>
        <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap">${c.directHire ? chip(true, 'Direct hire') : chip(ix(c) >= 2, 'HR screening') + chip(R('R1 Written test'), 'Written') + chip(R('R2 Interview'), 'Interview') + chip(R('R3 Demo class'), 'Demo')}${chip(c.decision === 'Selected', 'Selected')}${chip(ob['Offer letter issued'] || offerOf(c), 'Offer letter')}${chip(c.employeeId, c.employeeId || 'Employee ID')}${chip(/Submitted/.test(c.joiningForm || ''), 'Joining form')}${chip(c.stage === 'Joined', 'Joined')}</div></div>
        <button class="btn small" data-rro="${esc(c.id)}">Open</button></div>`; }).join('') : '<p class="muted">Nobody here.</p>';
    $$('[data-rro]').forEach((b) => (b.onclick = () => candidateView(cans.find((x) => x.id === b.dataset.rro), () => paneRecRounds())));
  };
  if (S.rrw) $('#rrw').value = S.rrw; if (S.rrq) $('#rrq').value = S.rrq;
  $('#rrw').onchange = () => { S.rrw = $('#rrw').value; draw(); }; $('#rrq').oninput = () => { S.rrq = $('#rrq').value; draw(); }; draw();
  // offer letters, so the chip is right even before anyone opens the candidate
  Promise.all([lvLettersAll(), ltLinks(), ltCans()]).then(([L, links]) => { const dir = (lvGet('dir') || {}).rows || [];
    lets = L.map((x) => { const o = ltOwner(x, dir, links); return { cand: o.p && o.p.cand, k: `${x['Doc Type']} ${x.Subject}` }; }).filter((x) => x.cand); draw(); }).catch(() => {});
}
// ---------- Joining form for new staff (public: opened from a personal link HR sends; no login needed) ----------
// The Employee ID is the key: answers go to "Joining Details (app)" and the Employee Master, documents to the HR file – all by Employee ID.
const OB_ROWS = (pre, n, cols) => Array.from({ length: n }, (_, i) => cols.map((c) => `${pre} ${i + 1} - ${c}`));
const OB_STEPS = [
  ['About you', [['Date of Birth', 'date', 1], ['Gender', ['Male', 'Female'], 1], ['Blood Group', ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'], 1], ['Nationality', 'text', 0, 'Indian'], ['State'], ['Religion'], ['Caste'], ['Community', ['OC', 'BC', 'BCM', 'MBC', 'SC', 'ST', 'Other']],
    ['Mother Tongue'], ['Languages Known'], ['Contact Number', 'tel', 1], ['Email ID', 'email'], ['Emergency Contact Number', 'tel', 1], ['Present Residential Address', 'area', 1], ['Permanent Address', 'area', 1],
    ['Any Physical Disability', 'text', 0, 'None'], ['Any Serious Illness', 'text', 0, 'None'], ['Interested In']]],
  ['ID numbers', [['Aadhar Number', 'num', 1, '', '12 digits'], ['PAN Number', 'up', 1, '', 'e.g. ABCDE1234F'], ['OASIS Number (if worked in CBSE school)'], ['EMIS Number (if applicable)'], ['PEN Number (if applicable)'], ['UAN Number (if applicable)'], ['ESIC Number (if applicable)']]],
  ['Education', [{ group: 'School and college', rows: OB_ROWS('Education', 3, ['Level', 'School/College/University', 'Main Subject', 'Class or % Obtained', 'Year of Passing', 'Medium']) },
    { group: 'Professional (B.Ed, M.Phil, Diploma…)', rows: OB_ROWS('Professional', 3, ['Qualification (B.Ed/M.Phil/Diploma)', 'College/University', 'Major Subject', 'Class or % Obtained', 'Year of Passing', 'Medium']) }]],
  ['Bank', [['Bank - Name (as per Bank Passbook)', 'up', 1], ['Bank - Name of the Bank', 'text', 1], ['Bank - Account Number', 'num', 1], ['Bank - IFSC Code', 'up', 1, '', '11 characters, e.g. SBIN0001234']]],
  ['Experience', [{ group: 'Previous jobs (latest first)', rows: OB_ROWS('Experience', 3, ['Designation', 'From - To', 'Total Years', 'Institution/Company Name & Contact', 'Reason for Leaving']) },
    { group: 'Awards and achievements', rows: OB_ROWS('Achievement', 3, ['Title of Award/Achievement', 'Category', 'Year']) }]],
  ['Family', [{ group: 'Family members', rows: OB_ROWS('Family', 5, ['Name', 'Age', 'Relationship', 'Details About Them', 'Contact Number']) }]],
  ['Documents', 'docs'],
  ['Submit', 'submit'],
];
const OB_DOCS = [['photo', 'Passport size photo', 1], ['aadhaar', 'Aadhaar card', 1], ['pan', 'PAN card', 1], ['bank', 'Bank passbook (first page)', 1], ['edu', 'Highest educational degree certificate'], ['prof', 'Highest professional degree certificate'],
  ['ration', 'Ration card'], ['medical', 'Medical fitness certificate'], ['residence', 'Proof of residence (if Aadhaar address is different)'], ['service', 'Service certificate'], ['payslip', 'Pay slip / salary certificate (previous employer)'], ['relieving', 'Relieving letter (previous employer)'], ['other', 'Any other document']];
async function obCall(body) {
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 90000);
  try { const r = await fetch(APPR_URL_DEFAULT, { method: 'POST', body: JSON.stringify(body), signal: ctl.signal }); const o = await r.json(); if (!o.ok) throw new Error(o.error || 'Something went wrong.'); return o; }
  catch (e) { throw new Error(e.name === 'AbortError' ? 'This is taking too long. Please try again.' : e.message || 'No internet connection.'); }
  finally { clearTimeout(tm); }
}
function showFile(title, r) {
  const bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)), url = URL.createObjectURL(new Blob([bytes], { type: r.mime }));
  modalBox(esc(title), /pdf/i.test(r.mime) ? `<iframe src="${url}" style="width:100%;height:70vh;border:1px solid #ddd;border-radius:8px;margin-top:10px"></iframe>` : `<img src="${url}" alt="" style="max-width:100%;border-radius:8px;margin-top:10px">`, true);
}
function viewOnboard(token) {
  let me = null, step = 0;
  const ans = () => me.answers || {};
  const input = ([k, t = 'text', req, def = '', hint = '']) => {
    const v = ans()[k] ?? (k === 'Contact Number' ? me.mobile : k === 'Email ID' ? me.email : def) ?? '', id = 'ob_' + k.replace(/\W+/g, '_'), lab = `${esc(k.replace(/^Bank - /, ''))}${req ? ' *' : ''}`;
    if (Array.isArray(t)) return `<div><label for="${id}">${lab}</label><select id="${id}" data-ob="${esc(k)}"><option value="">Choose</option>${t.map((o) => `<option ${v === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>`;
    if (t === 'area') return `<div style="grid-column:1/-1"><label for="${id}">${lab}</label><textarea id="${id}" data-ob="${esc(k)}" rows="2">${esc(v)}</textarea></div>`;
    const ty = t === 'date' ? 'date' : t === 'email' ? 'email' : t === 'tel' ? 'tel' : 'text', im = t === 'num' || t === 'tel' ? 'inputmode="numeric"' : '';
    const masked = /^••••/.test(v);
    return `<div><label for="${id}">${lab}</label><input id="${id}" type="${ty}" ${im} data-ob="${esc(k)}" value="${masked ? '' : esc(v)}" placeholder="${masked ? 'Saved (' + esc(v) + ')' : esc(hint)}" ${t === 'up' ? 'style="text-transform:uppercase"' : ''}></div>`;
  };
  const group = (g) => `<div class="kid"><b class="kidh">${esc(g.group)}</b>${g.rows.map((r, i) => `<div class="small muted" style="margin:8px 0 2px">${i + 1}.</div><div class="grid2">${r.map((k) => input([k, /Year|Age|Total Years/.test(k) ? 'num' : 'text'])).join('')}</div>`).join('')}</div>`;
  const locked = () => me.status === 'submitted' && !me.reopened;
  const paint = () => {
    const [title, body] = OB_STEPS[step], docs = me.docs || {};
    const pills = `<div class="stepper" style="margin:0 0 12px">${OB_STEPS.map(([t], i) => `<span class="${i < step ? 'done' : i === step ? 'now' : ''}" data-obgo="${i}" style="cursor:pointer">${esc(t)}</span>`).join('')}</div>`;
    let inner;
    if (body === 'docs') inner = `<p class="small muted" style="margin:0 0 8px">A clear photo or a PDF (up to 5 MB) for each. The four marked * are needed to submit.</p>${OB_DOCS.map(([k, l, req]) => `<div class="kid" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><div class="grow"><b>${esc(l)}${req ? ' *' : ''}</b><div class="small">${docs[k] ? `<span class="ok">✓ Uploaded</span> · ${esc(docs[k].type || '')} · <button class="linkbtn" data-obv="${k}">View</button>${locked() ? '' : ` · <button class="linkbtn" data-obrm="${k}" style="color:#B3261E">Remove</button>`}` : '<span class="muted">Not uploaded</span>'}</div></div>${locked() ? '' : `<label class="btn ghost small" style="margin:0">${docs[k] ? 'Replace' : 'Upload'}<input type="file" accept="image/*,application/pdf" data-obup="${k}" style="display:none"></label>`}</div>`).join('')}`;
    else if (body === 'submit') {
      const need = OB_DOCS.filter((d) => d[2] && !docs[d[0]]).map((d) => d[1]);
      inner = me.status === 'submitted' && !me.reopened ? `<div class="note" style="border-left:4px solid #1f7a4d;background:#E6F6EC">✓ <b>Submitted</b> on ${esc(istText(me.submittedAt))}. Thank you. HR will check your details and documents. To change anything, please contact HR.</div>`
        : `${need.length ? `<div class="note" style="border-left:4px solid #E9A13B">Still to upload: <b>${esc(need.join(', '))}</b>.</div>` : ''}
        <label style="display:flex;gap:10px;align-items:flex-start;font-weight:500;margin-top:10px"><input id="obdec" type="checkbox" style="width:20px;height:20px;min-height:20px;margin-top:2px;flex-shrink:0"> I declare that the details and documents I have given are true and complete. I understand that wrong information can lead to my appointment being cancelled.</label>
        <button class="btn block" id="obsub" style="margin-top:12px">Submit my joining form</button>`;
    } else inner = body.map((x) => (x.group ? group(x) : '')).join('') + (body.some((x) => !x.group) ? `<div class="grid2">${body.filter((x) => !x.group).map(input).join('')}</div>` : '');
    render(loginShell('Joining form', `${esc(me.name)} · ${esc(me.empId)}`, `${pills}<p class="small muted" style="margin:0 0 10px">${esc(me.position || '')}${me.campus ? ' · ' + (me.campus === 'BOTH' ? 'Both campuses' : campusName(me.campus) + ' Campus') : ''}${me.doj ? ' · joining ' + esc(dmy(me.doj)) : ''}. Your answers are saved at every step, so you can stop and continue later with the same link.</p>
      <h2 style="margin:4px 0 10px">${esc(title)}</h2>${inner}<div class="err" id="oberr"></div>
      <div class="navrow" style="margin-top:12px">${step ? '<button class="btn ghost" id="obback">Back</button>' : ''}${step < OB_STEPS.length - 1 ? `<button class="btn grow" id="obnext">${locked() ? 'Next' : 'Save and continue'}</button>` : ''}</div>`, '',
      'Questions? Smart Campus <a href="tel:+919677792342">96777 92342</a> · Star Campus <a href="https://wa.me/919498070404" target="_blank" rel="noopener">94980 70404</a> (WhatsApp)'));
    if (locked()) $$('[data-ob]').forEach((x) => (x.disabled = true));
    const collect = () => { const o = {}; $$('[data-ob]').forEach((x) => { let v = x.value.trim(); if (x.style.textTransform === 'uppercase') v = v.toUpperCase(); if (v || !/^••••/.test(ans()[x.dataset.ob] || '')) o[x.dataset.ob] = v; }); return o; };
    const save = async (go) => { if (!locked() && $$('[data-ob]').length) { const r = await obCall({ action: 'obsave', token, answers: collect() }); me = r.me; } step = go; paint(); scrollTo(0, 0); };
    if ($('#obnext')) $('#obnext').onclick = () => busy($('#obnext'), () => save(step + 1).catch((e) => ($('#oberr').textContent = e.message)));
    if ($('#obback')) $('#obback').onclick = () => busy($('#obback'), () => save(step - 1).catch((e) => ($('#oberr').textContent = e.message)));
    $$('[data-obgo]').forEach((b) => (b.onclick = () => save(Number(b.dataset.obgo)).catch((e) => ($('#oberr').textContent = e.message))));
    $$('[data-obup]').forEach((inp) => (inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return; const k = inp.dataset.obup; $('#oberr').textContent = ''; toast('Uploading…');
      try { const { blob, mime } = await prepareFile(f, k === 'photo'); const r = await obCall({ action: 'obupload', token, key: k, mime, data: await readAsBase64(blob) }); me = r.me; toast('Uploaded.'); paint(); }
      catch (e) { $('#oberr').textContent = String(e.message || e).replace("the child's photo", 'your photo'); }
    }));
    $$('[data-obv]').forEach((b) => (b.onclick = () => busy(b, async () => { try { showFile(OB_DOCS.find((d) => d[0] === b.dataset.obv)[1], await obCall({ action: 'obdoc', token, key: b.dataset.obv })); } catch (e) { toast(e.message); } })));
    $$('[data-obrm]').forEach((b) => (b.onclick = () => busy(b, async () => { try { me = (await obCall({ action: 'obdoc', token, key: b.dataset.obrm, remove: true })).me; paint(); } catch (e) { toast(e.message); } })));
    if ($('#obsub')) $('#obsub').onclick = () => busy($('#obsub'), async () => {
      try { me = (await obCall({ action: 'obsave', token, answers: {}, submit: true, declare: $('#obdec').checked })).me; paint(); }
      catch (e) { $('#oberr').textContent = e.message; }
    });
  };
  render(loginShell('Joining form', 'Elite Global School', '<p class="muted">Opening your form…</p>'));
  obCall({ action: 'obget', token }).then((r) => { me = r.me; if (me.status === 'submitted' && !me.reopened) step = OB_STEPS.length - 1; paint(); })
    .catch((e) => render(loginShell('Joining form', 'Elite Global School', `<p class="err">${esc(e.message)}</p><p class="small muted">Please ask HR to send you a new link.</p>`)));
}
// HR: the WhatsApp message with a person's joining-form link
const obWa = (x, token) => `https://wa.me/91${mobile10(x.mobile || x.phone)}?text=${encodeURIComponent(`Assalamu Alaikum WRWB and Warm Greetings, ${x.name},\n\nWelcome to Elite Global School. Your Employee ID is *${x.empId || x.employeeId}*.\n\nPlease fill in your joining form and upload your documents here (keep your Aadhaar, PAN and bank passbook ready):\n${appLink('onboard=' + token)}\n\nYou can save and continue later with the same link.\n\n— HR, Elite Global School`)}`;
async function obLinkBox(body, x) {
  const r = await callAppr({ action: 'oblink', ...body });
  const url = appLink('onboard=' + r.token);
  const m = modalBox('Joining form link', `<p class="small">For <b>${esc(x.name)}</b> · ${esc(r.empId)}. The link opens their own form; they can save and continue later. Status: <b>${esc(r.status)}</b>.</p>
    <div class="row" style="gap:8px;margin-top:8px"><a class="btn small" target="_blank" rel="noopener" href="${esc(obWa({ ...x, empId: r.empId }, r.token))}">Send on WhatsApp</a><button class="btn ghost small" id="obcp">Copy link</button></div>`);
  $('#obcp', m).onclick = () => { navigator.clipboard?.writeText(url); toast('Link copied.'); };
}
// HR: every joining form and where it stands
async function obListCard(box) {
  box.innerHTML = '<div class="card"><h2>Joining forms</h2><p class="muted small">Loading…</p></div>';
  let list = [];
  try { list = (await callAppr({ action: 'oblist' })).list; } catch (e) { box.innerHTML = `<div class="card"><h2>Joining forms</h2><p class="err">${esc(niceError(e))}</p></div>`; return; }
  try { const des = {}; (await getDocs(collection(db, 'staff'))).docs.forEach((d) => (des[d.id] = d.data().designation || '')); list.forEach((x) => { if (!x.position) x.position = des[x.empId] || ''; }); } catch (e) { /* position stays as given */ }
  const st = (x) => x.status === 'submitted' ? '<span class="pill g">Submitted</span>' : x.status === 'draft' ? '<span class="pill y">Filling in</span>' : '<span class="pill">Link sent</span>';
  const nSt = (k) => list.filter((x) => x.status === k).length;
  box.innerHTML = `<div class="card" data-fold data-key="ob-list2"><h2>Joining forms <span class="pill">${list.length}</span> <span class="fsum">${[[nSt('submitted'), 'submitted'], [nSt('draft'), 'filling in'], [list.length - nSt('submitted') - nSt('draft'), 'link sent']].filter((a) => a[0]).map((a) => a.join(' ')).join(' · ')}</span></h2>
    <div class="scroll"><table class="srt"><tr><th>Employee ID</th><th>Name</th><th>Position</th><th>Status</th><th>Answers</th><th>Documents</th><th>Submitted</th><th></th></tr>
    ${list.sort((a, b) => String(a.empId).localeCompare(String(b.empId))).map((x) => `<tr><td><b>${esc(x.empId)}</b></td><td>${esc(x.name)}</td><td class="small">${esc(x.position || '')}</td><td>${st(x)}</td><td>${x.filled || 0}</td>
      <td class="nowrap">${x.docs.length ? `<button class="linkbtn" data-obdl="${esc(x.empId)}">${x.docs.length} of ${OB_DOCS.length}</button>` : `<span class="muted">0 of ${OB_DOCS.length}</span>`}</td>
      <td class="nowrap small">${esc(x.submittedAt ? dmy(x.submittedAt.slice(0, 10)) : '–')}</td>
      <td class="nowrap"><div class="row" style="gap:12px;flex-wrap:nowrap"><button class="linkbtn" data-oblk="${esc(x.empId)}">Link</button>${x.status === 'submitted' ? `<button class="linkbtn" data-obro="${esc(x.empId)}">Re-open</button>` : ''}</div></td></tr>`).join('') || '<tr><td colspan="8" class="muted">No joining forms yet. Give a selected candidate an Employee ID, then send the link.</td></tr>'}</table></div>
    ${myRole() === 'admin' ? '<p class="small" style="margin:10px 0 0"><button class="btn ghost small" id="obimp">Bring in the old Google Form answers</button> <span class="muted">staff who already filled “EGS Staff Details” keep their answers and files – nobody fills twice</span></p>' : ''}
    <div class="row" style="gap:8px;margin-top:10px;align-items:end"><div><label for="obeid">Existing staff with details missing</label><input id="obeid" placeholder="Employee ID, e.g. EGS045" style="text-transform:uppercase"></div><button class="btn ghost small" id="obeg">Send joining form</button></div></div>
    <div class="card" data-fold data-key="ob-bl"><h2>Do not rehire <span class="fsum">absconded or dismissed – flagged if they apply again</span></h2><div id="blbox" class="small muted">Loading…</div>
      <div class="row" style="gap:8px;margin-top:8px;align-items:end"><div><label for="bln">Name</label><input id="bln" style="text-transform:uppercase"></div><div><label for="blm">Mobile</label><input id="blm" inputmode="numeric"></div><div class="grow"><label for="blr">Reason</label><input id="blr" placeholder="e.g. Absconded after 1 day"></div><button class="btn ghost small" id="bladd">Add</button></div></div>`;
  foldCards(box);
  const obView = (b) => busy(b, async () => { const [id, k] = b.dataset.obhv.split('|'); try { showFile(`${id} · ${(OB_DOCS.find((d) => d[0] === k) || [, k])[1]}`, await callAppr({ action: 'obdoc', empId: id, key: k })); } catch (e) { toast(niceError(e)); } });
  $$('[data-obdl]', box).forEach((b) => (b.onclick = () => { const x = list.find((y) => y.empId === b.dataset.obdl); if (!x) return;
    const m = modalBox(`Documents – ${esc(x.name)} (${esc(x.empId)})`, `<p class="small muted" style="margin:6px 0 10px">${x.docs.length} of ${OB_DOCS.length} uploaded. Tap a document to open it.</p>
      <table data-tbl-own>${OB_DOCS.map(([k, n, req]) => `<tr><td>${esc(n)}${req ? ' <span class="small muted">(needed)</span>' : ''}</td><td style="text-align:right" class="nowrap">${x.docs.includes(k) ? `<button class="linkbtn" data-obhv="${esc(x.empId)}|${esc(k)}">Open</button>` : '<span class="muted">Not uploaded</span>'}</td></tr>`).join('')}</table>`);
    $$('[data-obhv]', m).forEach((v) => (v.onclick = () => obView(v))); }));
  $$('[data-obhv]', box).forEach((b) => (b.onclick = () => busy(b, async () => { const [id, k] = b.dataset.obhv.split('|'); try { showFile(`${id} · ${(OB_DOCS.find((d) => d[0] === k) || [, k])[1]}`, await callAppr({ action: 'obdoc', empId: id, key: k })); } catch (e) { toast(niceError(e)); } })));
  $$('[data-oblk]', box).forEach((b) => (b.onclick = () => busy(b, async () => { const x = list.find((y) => y.empId === b.dataset.oblk); try { await obLinkBox(x.cand ? { cand: x.cand } : { empId: x.empId }, x); } catch (e) { toast(niceError(e)); } })));
  $$('[data-obro]', box).forEach((b) => (b.onclick = () => busy(b, async () => { if (!await askConfirm('Re-open this form so the person can correct it? They submit it again afterwards.')) return; try { await callAppr({ action: 'obreopen', empId: b.dataset.obro }); toast('Re-opened.'); obListCard(box); } catch (e) { toast(niceError(e)); } })));
  const blDraw = async () => { try { const L = (await getDocs(collection(db, 'blacklist'))).docs.map((d) => d.data());
    $('#blbox', box).innerHTML = L.length ? `<table data-tbl-own style="font-size:13px;margin-top:6px"><tr><th>Name</th><th>Mobile</th><th>Reason</th><th>Added</th></tr>${L.map((b) => `<tr><td><b>${esc(b.name)}</b></td><td>${esc(b.mobile)}</td><td>${esc(b.reason)}</td><td class="small">${esc(dmy(String(b.at || '').slice(0, 10)))} · ${esc(b.by || '')}</td></tr>`).join('')}</table>` : 'Nobody on the list.'; } catch (e) { $('#blbox', box).textContent = niceError(e); } };
  blDraw();
  $('#bladd', box).onclick = () => busy($('#bladd', box), async () => {
    const name = $('#bln', box).value.trim().toUpperCase(), mob = mobile10($('#blm', box).value), reason = $('#blr', box).value.trim();
    if (!name || mob.length !== 10 || !reason) return toast('Enter the name, a 10-digit mobile and the reason.');
    if (!await askConfirm(`Add ${name} (${mob}) to the do-not-rehire list? They will be flagged if they apply again, and no Employee ID can be given.`)) return;
    try { await setDoc(doc(db, 'blacklist', mob), { name, mobile: mob, reason, by: S.profile.name || '', at: new Date().toISOString() }); toast('Added.'); ['#bln', '#blm', '#blr'].forEach((k) => ($(k, box).value = '')); blDraw(); } catch (e) { toast(niceError(e)); }
  });
  if ($('#obimp', box)) $('#obimp', box).onclick = () => busy($('#obimp', box), async () => {
    let r; try { r = await callAppr({ action: 'obformcheck' }); } catch (e) { return toast(niceError(e)); }
    const L = r.list, ok = (x) => x.empId && !x.already && !x.twice && /^(mobile|name)$/.test(x.how);
    const m = modalBox('Old Google Form answers', `<p class="small" style="margin:8px 0">${L.length} answers in “EGS Staff Details”. Each is matched to the staff list by <b>mobile number</b>, then by name – never by the old form's codes. Check the Employee ID, change it if needed, tick, and bring them in. Their files are linked, not copied; what HR already typed in the Employee Master is never overwritten.</p>
      <div class="scroll"><table><tr><th></th><th>Filled on</th><th>Name in the form</th><th>Mobile</th><th>Employee ID</th><th>Matched by</th><th>Files</th></tr>
      ${L.map((x) => `<tr><td><input type="checkbox" data-oir="${x.row}" ${ok(x) ? 'checked' : ''} ${x.already ? 'disabled' : ''} style="width:auto;min-height:0"></td><td class="small nowrap">${esc(String(x.at).split(' ')[0])}</td><td><b>${esc(x.name)}</b>${x.staffName && x.staffName.toUpperCase() !== x.name.toUpperCase() ? `<div class="small muted">staff list: ${esc(x.staffName)}</div>` : ''}</td><td class="small">${esc(x.mob)}</td>
        <td><input data-oid="${x.row}" value="${esc(x.empId)}" placeholder="EGS…" style="width:90px;text-transform:uppercase;min-height:32px"></td><td class="small">${x.already ? '<span class="pill g">already in</span>' : x.twice ? '<span class="pill y">same ID twice – check</span>' : esc(x.how)}</td><td>${x.docs}</td></tr>`).join('')}</table></div>
      <div class="row" style="gap:8px;margin-top:10px"><button class="btn" id="oigo">Bring in the ticked answers</button><span class="small muted" id="oist"></span></div>`, true);
    $('#oigo', m).onclick = () => busy($('#oigo', m), async () => {
      const pick = {}; $$('[data-oir]:checked', m).forEach((c) => { const v = $(`[data-oid="${c.dataset.oir}"]`, m).value.trim().toUpperCase(); if (v) pick[c.dataset.oir] = v; });
      const ids = Object.values(pick), dup = ids.filter((v, i) => ids.indexOf(v) !== i);
      if (!ids.length) return toast('Tick at least one.'); if (dup.length) return toast(`${dup[0]} is ticked twice. One Employee ID, one person.`); if (ids.some((v) => !/^EGS\d{3,4}A?$/.test(v))) return toast('Check the Employee IDs (e.g. EGS045).');
      if (!await askConfirm(`Bring in ${ids.length} answers? They are written to the Joining Details tab and the HR files under these Employee IDs.`)) return;
      const keys = Object.keys(pick); let n = 0, bad = [];
      for (let i = 0; i < keys.length; i += 6) { const part = {}; keys.slice(i, i + 6).forEach((k) => (part[k] = pick[k])); $('#oist', m).textContent = `Bringing in ${Math.min(i + 6, keys.length)} of ${keys.length}…`;
        try { const o = await callAppr({ action: 'obformimport', pick: part }); o.done.forEach((d) => (d.error ? bad.push(d.row) : n++)); } catch (e) { bad.push(...Object.keys(part)); toast(niceError(e)); } }
      $('#oist', m).textContent = `${n} brought in${bad.length ? `, ${bad.length} not (rows ${bad.join(', ')})` : ''}.`; obListCard(box);
    });
  });
  $('#obeg', box).onclick = () => busy($('#obeg', box), async () => {
    const id = $('#obeid', box).value.trim().toUpperCase(); if (!/^EGS\d{3,4}A?$/.test(id)) return toast('Enter the Employee ID, e.g. EGS045.');
    try { const s = await getDoc(doc(db, 'staff', id)); if (!s.exists()) return toast(id + ' is not in the staff list.'); await obLinkBox({ empId: id }, { name: s.data().name, mobile: s.data().mobile }); obListCard(box); } catch (e) { toast(niceError(e)); }
  });
}
function candidateView(c, done) {
  const idx = REC_STAGES.indexOf(c.stage || 'Applied'), hr = c.hr || {}, ob = c.onboarding || {}, closed = ['Rejected', 'Withdrawn'].includes(c.status);
  const roundBox = ([name, k], i) => {
    const reached = idx >= 2 + i, r = (c.rounds || []).filter((x) => x.round === name).slice(-1)[0];
    return `<div class="kid"><b class="kidh">${esc(name)}</b>${r ? ` <span class="pill ${r.result === 'Pass' ? 'g' : r.result === 'Fail' ? 'r' : 'y'}">${esc(r.score)}/${esc(r.max)} · ${esc(r.pct)}% · ${esc(r.result)}</span><div class="small muted">${esc(dmy(r.date))}${r.panel ? ' · ' + esc(r.panel) : ''}${r.notes ? ' · ' + esc(r.notes) : ''}</div>` : ''}
      ${name === 'R1 Written test' && c.r1Paper ? `<div class="small">Paper: <b>${esc(c.r1Paper)}</b>${c.r1PaperUrl ? ` · <a href="${esc(c.r1PaperUrl)}" target="_blank" rel="noopener">Open paper</a>` : ''}</div>` : ''}
      ${reached && !closed && (!r || c.stage === name) ? `<div class="grid2" style="margin-top:6px">${fld('s' + k, 'Marks', '', 'type="number" step="0.5"')}${fld('m' + k, 'Out of', name === 'R1 Written test' ? 40 : 100, 'type="number"')}${fld('p' + k, 'Panel', '')}<div><label>Result</label><select id="x${k}"><option value="">Choose</option><option>Pass</option><option>Hold</option><option>Fail</option></select></div></div>${fld('n' + k, 'Notes', '')}<button class="btn small" data-round="${esc(name)}|${k}" style="margin-top:6px">Save ${esc(name)}</button>` : !reached ? '<div class="small muted">Opens after the earlier step.</div>' : ''}</div>`;
  };
  const m = modalBox(`${esc(c.name)} <span class="small muted" style="font-weight:400">${esc(c.no || '')}</span> ${recPill(c)}`, `
    <div class="small muted" style="margin:4px 0 8px">${esc(c.position || '')} · ${campusName(c.campus)} · ${esc(c.phone || '')}${c.email ? ' · ' + esc(c.email) : ''} · applied ${esc(dmy(c.applied))} · ${esc(c.source || '')}</div>
    <div class="small">${esc(c.qualification || '')}${c.experience !== undefined && c.experience !== '' ? ` · ${esc(c.experience)} years` : ''}${c.currentSalary ? ` · now ₹${esc(c.currentSalary)}` : ''}${c.expectedSalary ? ` · expects ₹${esc(c.expectedSalary)}` : ''}${c.notice ? ` · notice ${esc(c.notice)}` : ''}${c.resume ? ` · <a href="${esc(c.resume)}" target="_blank" rel="noopener">Resume</a>` : ''}</div>
    <div class="stepper">${REC_STAGES.map((st, i) => `<span class="${i < idx ? 'done' : i === idx ? 'now' : ''}">${esc(st)}</span>`).join('')}</div>
    ${!closed && idx <= 4 ? `<div class="kid"><b class="kidh">Next round</b> ${c.next && c.next.date ? `<span class="pill y">${esc(c.next.round)} · ${esc(niceDay(c.next.date))}${c.next.time ? ', ' + esc(c.next.time) : ''}</span>` : '<span class="small muted">not scheduled</span>'}
      <div class="grid2" style="margin-top:6px"><div><label for="nxr">Round</label><select id="nxr">${['HR screening', ...ROUNDS.map((r) => r[0])].map((o) => `<option ${o === ((c.next || {}).round || (idx <= 1 ? 'HR screening' : REC_STAGES[idx])) ? 'selected' : ''}>${o}</option>`).join('')}</select></div>${fld('nxd', 'Date', (c.next || {}).date || '', 'type="date"')}${fld('nxt', 'Time', (c.next || {}).time || '', 'type="time"')}${fld('nxp', 'Panel', (c.next || {}).panel || '')}</div>
      <button class="btn small" id="nxs" style="margin-top:6px">Save schedule</button></div>` : ''}
    <div id="cltr"></div>
    <div class="kid"><b class="kidh">HR screening</b> <span class="small muted">all must pass before Round 1</span>
      ${HR_CHECKS.map((k) => `<div class="row" style="justify-content:space-between;align-items:center;margin:4px 0"><span class="small">${esc(k)}</span><select data-hr="${esc(k)}" style="width:auto;min-height:34px" ${closed ? 'disabled' : ''}>${['Pending', 'Pass', 'Fail'].map((o) => `<option ${(hr[k] || 'Pending') === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>`).join('')}
      ${idx <= 1 && !closed ? '<button class="btn small" id="clearhr" style="margin-top:6px">Clear HR screening → Round 1</button>' : ''}</div>
    ${ROUNDS.map(roundBox).join('')}
    ${idx >= 5 ? `<div class="kid"><b class="kidh">Decision</b>${c.decision ? ` <span class="pill ${c.decision === 'Selected' ? 'g' : 'y'}">${esc(c.decision)}</span>` : ''}
      ${!closed && idx <= 6 ? `<div class="grid2" style="margin-top:6px"><div><label>Decision</label><select id="dd"><option value="">Choose</option>${['Selected', 'On hold', 'Rejected'].map((o) => `<option ${c.decision === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>${fld('dsal', 'Offered salary (₹/month)', c.offeredSalary || '')}${fld('dj', 'Joining date', c.joiningDate || '', 'type="date"')}${fld('dr', 'Reason (if on hold / rejected)', '')}</div><button class="btn small" id="dsave" style="margin-top:6px">Save decision</button>` : ''}</div>` : ''}
    ${idx >= 6 ? `<div class="kid"><b class="kidh">Offer &amp; onboarding</b>${c.joiningDate ? ` <span class="small muted">joining ${esc(dmy(c.joiningDate))}</span>` : ''}
      ${ONBOARD.map((k) => `<label class="row" style="gap:8px;align-items:center;margin:4px 0;font-size:14px"><input type="checkbox" data-ob="${esc(k)}" ${ob[k] ? 'checked' : ''} ${closed ? 'disabled' : ''} style="width:auto;min-height:0">${esc(k)}${ob[k] ? ` <span class="small muted">${esc(dmy(ob[k]))}</span>` : ''}</label>`).join('')}
      <div class="note" style="margin-top:8px">${c.employeeId ? `Employee ID <b>${esc(c.employeeId)}</b>${c.joiningForm ? ` · joining form: <b>${esc(c.joiningForm)}</b>` : ''}${c.stage === 'Joined' ? ` · joined ${esc(dmy(c.joinedOn))}` : ''} <button class="btn ghost small" id="cobl" style="margin-left:6px">Joining form link</button>`
        : !closed ? '<button class="btn small" id="cgid">Give Employee ID</button> <span class="small muted">the next free number, checked against the Employee Master – never given twice</span>' : ''}</div>
      ${c.stage !== 'Joined' && !closed && c.employeeId ? `<div class="grid2" style="margin-top:6px"><div><label for="jdp">Department</label><select id="jdp">${['Teaching', 'Non Teaching', 'Arabic'].map((o) => `<option ${o === (c.department || (/TGT|PRT|PGT|teacher|PET|PE\b|coach/i.test(c.position || '') ? 'Teaching' : /arabic|quran|ustad|hifz/i.test(c.position || '') ? 'Arabic' : 'Non Teaching')) ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
        <div><label for="jgn">Gender</label><select id="jgn"><option value="">Choose</option>${['Male', 'Female'].map((o) => `<option ${c.gender === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>${fld('jd', 'Joined on', c.joiningDate || todayIso(), 'type="date"')}</div>
        <button class="btn small" id="joined" style="margin-top:6px">Mark joined → Employee Master, leave and payroll</button>` : ''}</div>` : ''}
    <div class="row" style="margin-top:10px;gap:8px">${!closed ? '<button class="btn ghost small" id="cedit">Edit details</button><button class="btn ghost small" id="crej" style="color:#B3261E;border-color:#B3261E">Reject</button><button class="btn ghost small" id="cwd">Withdrawn</button>' + (c.status === 'On hold' ? '<button class="btn ghost small" id="cact">Back to active</button>' : '') : '<button class="btn ghost small" id="cact">Re-open</button>'}</div>
    <div class="kid"><b class="kidh">History</b>${(c.history || []).slice().reverse().map((h) => `<div class="small">${esc(dmy(h.at))} · ${esc(h.what)}${h.by ? ' · ' + esc(h.by) : ''}</div>`).join('') || '<div class="small muted">–</div>'}</div>`, true);
  const save = async (ch, what) => { await updateDoc(doc(db, 'candidates', c.id), { ...ch, updated: serverTimestamp(), history: arrayUnion(historyEntry(what)) }); Object.assign(c, ch); m.remove(); toast('Saved.'); done(); };
  $$('[data-hr]', m).forEach((sel) => (sel.onchange = async () => { try { const hr2 = { ...(c.hr || {}), [sel.dataset.hr]: sel.value }; await updateDoc(doc(db, 'candidates', c.id), { hr: hr2, stage: idx === 0 ? 'HR screening' : c.stage, updated: serverTimestamp() }); c.hr = hr2; if (idx === 0) c.stage = 'HR screening'; toast('Saved.'); } catch (e) { toast(niceError(e)); } }));
  if ($('#clearhr', m)) $('#clearhr', m).onclick = () => busy($('#clearhr', m), async () => {
    const hr2 = c.hr || {}; const notPass = HR_CHECKS.filter((k) => hr2[k] !== 'Pass');
    if (notPass.length && !await askConfirm(`${notPass.length} check(s) are not "Pass" yet. Move to Round 1 anyway?`)) return;
    try { await save({ stage: 'R1 Written test' }, 'HR screening cleared → Round 1'); } catch (e) { toast(niceError(e)); }
  });
  $$('[data-round]', m).forEach((b) => (b.onclick = () => busy(b, async () => {
    const [name, k] = b.dataset.round.split('|'), sc = Number($('#s' + k, m).value), mx = Number($('#m' + k, m).value), res = $('#x' + k, m).value;
    if (!mx || $('#s' + k, m).value === '' || !res) return toast('Enter marks, out of, and the result.');
    const pct = Math.round((sc / mx) * 100), r = { round: name, score: sc, max: mx, pct, result: res, panel: $('#p' + k, m).value.trim(), notes: $('#n' + k, m).value.trim(), date: todayIso(), by: S.profile.name || '' };
    const i = REC_STAGES.indexOf(name), next = res === 'Pass' ? REC_STAGES[i + 1] : c.stage;
    const ch = { rounds: [...(c.rounds || []), r], [k + 'Pct']: pct, stage: REC_STAGES.indexOf(next) > idx ? next : c.stage, next: {} };
    if (res === 'Fail') { ch.status = 'Rejected'; ch.statusReason = `${name}: ${pct}%`; }
    try { await save(ch, `${name}: ${sc}/${mx} (${pct}%) – ${res}`); } catch (e) { toast(niceError(e)); }
  })));
  if ($('#dsave', m)) $('#dsave', m).onclick = () => busy($('#dsave', m), async () => {
    const d = $('#dd', m).value; if (!d) return toast('Choose the decision.');
    const ch = { decision: d, offeredSalary: $('#dsal', m).value.trim(), joiningDate: $('#dj', m).value };
    if (d === 'Selected') { ch.stage = 'Offer'; ch.status = 'Active'; } else if (d === 'On hold') { ch.status = 'On hold'; ch.statusReason = $('#dr', m).value.trim(); } else { ch.status = 'Rejected'; ch.statusReason = $('#dr', m).value.trim(); }
    try { await save(ch, `Decision: ${d}${ch.statusReason ? ' – ' + ch.statusReason : ''}`); } catch (e) { toast(niceError(e)); }
  });
  $$('[data-ob]', m).forEach((cb) => (cb.onchange = async () => { const ob2 = { ...(c.onboarding || {}), [cb.dataset.ob]: cb.checked ? todayIso() : '' }; try { await updateDoc(doc(db, 'candidates', c.id), { onboarding: ob2, stage: c.stage === 'Offer' ? 'Onboarding' : c.stage, updated: serverTimestamp() }); c.onboarding = ob2; toast('Saved.'); } catch (e) { toast(niceError(e)); } }));
  if ($('#nxs', m)) $('#nxs', m).onclick = () => busy($('#nxs', m), async () => {
    const nx = { round: $('#nxr', m).value, date: $('#nxd', m).value, time: $('#nxt', m).value, panel: $('#nxp', m).value.trim() }; if (!nx.date) return toast('Choose the date.');
    try { await save({ next: nx }, `${nx.round} scheduled for ${dmy(nx.date)}${nx.time ? ' ' + nx.time : ''}`); } catch (e) { toast(niceError(e)); }
  });
  canLetters(c).then((ls) => {
    const box = $('#cltr', m); if (!box || !ls) return;
    box.innerHTML = `<div class="kid"><b class="kidh">Letters</b>${ls.length ? ls.map((x) => `<div class="small" style="margin:3px 0">${esc(x['Letter Date'] ? dmy(x['Letter Date']) : '')} · <b>${esc(x['Doc Type'] || x.Subject || 'Letter')}</b> · ${esc(x['Ref No'] || '')} · ${esc(x.Status || '')}${x['PDF URL'] ? ` · <a href="${esc(x['PDF URL'])}" target="_blank" rel="noopener">PDF</a>` : ''}</div>`).join('') : '<div class="small muted">No letter for this candidate yet. Make the offer letter in the letter system; it appears here by itself (or link it in Staff & HR → Letters).</div>'}</div>`;
    const offer = ls.find((x) => /offer/i.test(`${x['Doc Type']} ${x.Subject}`));
    if (offer && !(c.onboarding || {})['Offer letter issued']) { const ob2 = { ...(c.onboarding || {}), 'Offer letter issued': String(offer['Letter Date'] || todayIso()).slice(0, 10) }; updateDoc(doc(db, 'candidates', c.id), { onboarding: ob2 }).then(() => { c.onboarding = ob2; }).catch(() => {}); }
  }).catch(() => {});
  if ($('#cgid', m)) $('#cgid', m).onclick = () => busy($('#cgid', m), async () => {
    if (!await askConfirm(`Give ${c.name} the next free Employee ID? It is reserved for them and cannot be given to anyone else.`)) return;
    try { const r = await callAppr({ action: 'empid', cand: c.id }); await save({ employeeId: r.id, stage: c.stage === 'Offer' ? 'Onboarding' : c.stage }, r.existing ? `Already on the staff as ${r.id} – same Employee ID kept` : `Employee ID ${r.id} given`); toast(r.existing ? `${c.name} is already on the staff as ${r.id}. The same ID is kept – no new number.` : `Employee ID ${r.id}. Now send the joining form link.`); } catch (e) { toast(niceError(e)); }
  });
  if ($('#cobl', m)) $('#cobl', m).onclick = () => busy($('#cobl', m), async () => { try { await obLinkBox({ cand: c.id }, { name: c.name, mobile: c.phone }); } catch (e) { toast(niceError(e)); } });
  if ($('#joined', m)) $('#joined', m).onclick = () => busy($('#joined', m), async () => {
    const eid = c.employeeId, jd = $('#jd', m).value, dep = $('#jdp', m).value, gen = $('#jgn', m).value;
    if (!eid) return toast('Give the Employee ID first.'); if (!jd) return toast('Enter the joining date.'); if (!gen) return toast('Choose the gender.');
    try {
      const r = await callAppr({ action: 'objoin', cand: c.id, joinedOn: jd, department: dep, gender: gen });
      await setDoc(doc(db, 'staff', eid), { empId: eid, name: String(c.name || '').toUpperCase(), designation: c.position, department: dep, gender: gen, campus: c.campus, mobile: c.phone, email: c.email || '', doj: jd, qualification: c.qualification || '', empType: 'Probation', active: true, access: 'none', appMaster: true, source: 'Recruitment ' + (c.no || c.id), updated: serverTimestamp() }, { merge: true });
      await save({ stage: 'Joined', joinedOn: jd, department: dep, gender: gen, status: 'Joined', onboarding: { ...(c.onboarding || {}), 'Added to the staff list (Employee ID)': todayIso(), 'Joined on the joining date': todayIso() } }, `Joined – ${eid} ${r.isNew ? 'added to' : 'updated in'} the Employee Master`);
      toast(`${c.name} (${eid}) is in the Employee Master and Staff & HR. Give app access in Staff & HR → App logins.`);
    } catch (e) { toast(niceError(e)); }
  });
  if ($('#cedit', m)) $('#cedit', m).onclick = () => { m.remove(); getDocs(collection(db, 'vacancies')).then((x) => candidateForm(c, x.docs.map((d) => ({ id: d.id, ...d.data() })), done)); };
  if ($('#crej', m)) $('#crej', m).onclick = async () => { const why = await askText('Reason for rejecting:'); if (why === null) return; try { await save({ status: 'Rejected', statusReason: why }, 'Rejected – ' + why); } catch (e) { toast(niceError(e)); } };
  if ($('#cwd', m)) $('#cwd', m).onclick = async () => { const why = await askText('Reason (candidate withdrew):'); if (why === null) return; try { await save({ status: 'Withdrawn', statusReason: why }, 'Withdrawn – ' + why); } catch (e) { toast(niceError(e)); } };
  if ($('#cact', m)) $('#cact', m).onclick = async () => { try { await save({ status: 'Active', statusReason: '' }, 'Back to active'); } catch (e) { toast(niceError(e)); } };
}

// Every payment on a child's record, oldest first: { kind, rec }
function paymentsOf(k) {
  const out = [];
  if (k.appFee?.amount) out.push({ kind: 'app', rec: k.appFee });
  if (k.advanceFee?.amount) out.push({ kind: 'advance', rec: k.advanceFee });
  (k.payments || []).forEach((p) => p?.amount && out.push({ kind: 'balance', rec: p }));
  return out.sort((a, b) => String(a.rec.at || '').localeCompare(String(b.rec.at || '')));
}
function receiptFor(k, x, rcs) {
  const key = `${k.id}|${x.kind}|${x.rec.ref || x.rec.at}`;
  const found = (rcs || []).find((r) => r.key === key || (x.rec.rno && r.rno === x.rec.rno));
  if (found) return found;
  return { ...receiptDoc(k, x.kind, x.rec), rno: x.rec.rno || 'Being numbered – please check again shortly' };
}
function paidListHtml(k) {
  const list = paymentsOf(k);
  if (!list.length) return '';
  return `<div class="paid"><div class="row" style="align-items:center"><b class="grow">Payments &amp; receipts <span class="small muted" style="font-weight:400">· fee questions: <a href="mailto:accounts@eliteglobalschools.com">accounts@eliteglobalschools.com</a></span></b>${list.length > 1 ? `<button class="linkbtn small" data-rcall="${k.id}">All receipts</button>` : ''}</div>
    ${list.map((x, i) => `<div class="prow"><span>✓ ${esc(KIND_NAME(x.kind))} <b>${rupees(x.rec.amount)}</b> · ${esc(fmtDate(x.rec.at))}${x.rec.rno ? ` · <span class="small muted">${esc(x.rec.rno)}</span>` : ''}</span><button class="btn ghost small" data-rc="${k.id}|${i}">Receipt</button></div>`).join('')}</div>`;
}
// Office / accounts: write the payment on the child's record AND its receipt (the receipt number goes on both)
// One UPI / bank / cheque payment can be split over several receipts, but never more than the payment itself.
// The first receipt with a reference records the transaction total; later receipts can only use what is left.
// The application fee and the Advance Enrolment Fee can be received only once per child.
async function dupPayCheck(s, kind, ref, amount) {
  const cur = (await getDoc(doc(db, 'students', s.id))).data() || {};
  if (kind === 'app' && cur.appFee) throw new Error(`The application fee for ${s.name} is already recorded${cur.appFee.rno ? ' – receipt ' + cur.appFee.rno : ''}.`);
  if (kind === 'advance' && cur.advanceFee) throw new Error(`The ${N('advanceFee')} for ${s.name} is already recorded${cur.advanceFee.rno ? ' – receipt ' + cur.advanceFee.rno : ''}.`);
  const r = String(ref || '').trim(), amt = Number(amount) || 0;
  if (r.length < 4) return amt;
  const used = (await getDocs(query(collection(db, 'receipts'), where('ref', '==', r)))).docs.map((d) => d.data()).filter((x) => !x.void);
  if (used.length) {
    const total = Math.max(...used.map((x) => Number(x.txnTotal) || 0), 0) || used.reduce((t, x) => t + Number(x.amount || 0), 0);
    const done = used.reduce((t, x) => t + Number(x.amount || 0), 0), left = total - done;
    const list = used.map((x) => `${x.rno} – ${x.name}, ${rupees(x.amount)}`).join('; ');
    if (amt > left) throw new Error(`Reference ${r} is a ${rupees(total)} payment and ${rupees(done)} of it is already receipted (${list}). ${left > 0 ? `Only ${rupees(left)} is left for this receipt.` : 'Nothing is left – this looks like the same payment entered again.'}`);
    if (!(await askConfirm(`Reference ${r} is a ${rupees(total)} payment, already used on: ${list}.\n${rupees(left)} is left. Use ${rupees(amt)} of it for this receipt?`))) throw new Error('Not saved.');
    return total;
  }
  const only = await askBox(`Reference ${r}: was the whole payment ${rupees(amt)}, for this receipt only?`, { ok: `Yes – ${rupees(amt)} only`, cancel: 'No – it was a bigger payment' });
  if (only) return amt;
  const v = await askText(`What was the total amount of this payment (reference ${r})? It will be shared over the receipts that use it.`, '');
  if (v === null) throw new Error('Not saved.');
  const total = Number(String(v).replace(/[^\d.]/g, ''));
  if (!(total >= amt)) throw new Error(`The total of the payment cannot be less than this receipt (${rupees(amt)}).`);
  return total;
}
async function recordPayment(s, kind, rec, extra = {}) {
  rec = { ...rec, txnTotal: await dupPayCheck(s, kind, rec.ref, rec.amount) };
  const campus = (s.application || {}).campus || s.campus;
  const rno = await newReceiptNo(campus);
  const r = { ...rec, rno };
  const b = writeBatch(db);
  const ch = { ...extra, updated: serverTimestamp(), history: arrayUnion(historyEntry(`${KIND_NAME(kind)} ${rupees(rec.amount)} received (${rec.mode}${rec.ref ? ', ' + rec.ref : ''}) – receipt ${rno}`)) };
  if (kind === 'app') ch.appFee = r; else if (kind === 'advance') ch.advanceFee = r; else ch.payments = arrayUnion({ ...r, for: N('enrolFee') });
  b.update(doc(db, 'students', s.id), ch);
  b.set(doc(db, 'receipts', rno.replace(/\//g, '-')), receiptDoc(s, kind, r));
  await b.commit();
  return rno;
}
let REFG = {};
const refNote = (r) => { const g = REFG[r.ref]; if (!g || r.void) return ''; const total = g.total || g.sum; if (g.sum > total || (g.n > 1 && !g.total)) return `<br><span style="color:#B3261E;font-weight:600">⚠ ${g.n} receipts, ${rupees(g.sum)}${g.total ? ` – payment was ${rupees(total)}` : ' – same reference twice'}</span>`; return g.n > 1 ? `<br><span class="muted">Part of a ${rupees(total)} payment · ${g.n} receipts</span>` : ''; };
function receiptDoc(s, kind, r) {
  const a = s.application || {};
  return { rno: r.rno, key: `${s.id}|${kind}|${r.ref || r.at}`, studentId: s.id, familyId: s.familyId || '', name: a.childName || s.name, grade: a.grade || s.grade || '', campus: a.campus || s.campus,
    parentName: s.parentName || '', mobile: s.parentMobile || '', admissionNo: s.admissionNo || '', appSlNo: s.appSlNo || '', kind, feeName: r.for || KIND_NAME(kind), year: r.year || '2027–28',
    amount: Number(r.amount), txnTotal: Number(r.txnTotal) || Number(r.amount), mode: r.mode || '', ref: r.ref || '', at: r.at || new Date().toISOString(), by: r.by || '', created: serverTimestamp() };
}
function receiptHtml(r) {
  const h = SCHOOL_HEAD[r.campus] || SCHOOL_HEAD.SMART;
  const day = dmy(r.at);
  return `<div class="rc"><div class="rch"><img src="${location.origin + location.pathname.replace(/[^/]*$/, '')}logo-full.png" alt=""><div><b>${esc(h.name)}</b><div class="s">${esc(h.sub())}</div><div class="s">${esc(h.addr)} · Ph: ${esc(h.ph)}</div><div class="s">Run by V.M. Yoosuf Educational &amp; Charitable Trust</div></div></div>
    <div class="rct">FEE RECEIPT${r.void ? ' – CANCELLED' : ''}</div>
    <table class="rcm"><tr><td>Receipt No.</td><td><b>${esc(r.rno)}</b></td><td>Date</td><td><b>${esc(day)}</b></td></tr>
      <tr><td>Student</td><td colspan="3"><b>${esc(r.name)}</b></td></tr>
      <tr><td>Class</td><td>${esc(r.grade)}</td><td>${r.admissionNo ? 'Admission No.' : 'Application No.'}</td><td>${esc(r.admissionNo || r.appSlNo || '–')}</td></tr>
      <tr><td>Parent</td><td>${esc(r.parentName)}</td><td>Mobile</td><td>${esc(r.mobile)}</td></tr></table>
    <table class="rcf"><tr><th>Particulars</th><th style="text-align:right">Amount (₹)</th></tr><tr><td>${esc(r.feeName)} – Academic year ${esc(r.year || '2027–28')}</td><td style="text-align:right">${Number(r.amount).toLocaleString('en-IN')}.00</td></tr>
      <tr><td><b>Total</b></td><td style="text-align:right"><b>${Number(r.amount).toLocaleString('en-IN')}.00</b></td></tr></table>
    <p>Rupees <b>${esc(inWords(r.amount))} Only</b></p>
    <p>Paid by: <b>${esc(prettyMode(r.mode))}</b>${r.cfTxn ? ` · Cashfree Transaction ID: <b>${esc(r.cfTxn)}</b>` : ''}${r.by && r.by !== 'Cashfree' ? ` · Received by: ${esc(r.by)}` : ''}</p>
    ${r.cfOrder || r.bankRef ? `<p style="margin-top:-6px">${r.cfOrder ? `Cashfree Order ID: ${esc(r.cfOrder)}` : ''}${r.bankRef ? `${r.cfOrder ? '<br>' : ''}Bank ref. (UTR): ${esc(r.bankRef)}` : ''}</p>` : ''}
    ${r.ref ? `<p style="margin-top:-6px">${r.cfTxn ? 'Payment link' : 'Ref.'}: ${esc(r.ref)}</p>` : ''}
    <p class="s">This is a computer-generated receipt and does not need a signature. For any question about fees, write to accounts@eliteglobalschools.com or contact the school office.</p></div>`;
}
const RECEIPT_CSS = `body{font-family:Arial,sans-serif;color:#111;margin:0;padding:16px;background:#eef1f7}.rc{max-width:720px;margin:0 auto;background:#fff;padding:28px 32px;border:1px solid #ccc}
.rch{display:flex;gap:16px;align-items:center;border-bottom:2px solid #24336A;padding-bottom:12px}.rch img{width:110px}.rch b{font-size:17px;color:#24336A}.s{font-size:12px;color:#444;margin-top:2px}
.rct{text-align:center;font-weight:700;letter-spacing:2px;margin:14px 0;color:#24336A}table{width:100%;border-collapse:collapse;margin:8px 0;font-size:14px}.rcm td{padding:5px 6px;border:1px solid #ddd}.rcm td:nth-child(odd){color:#555;width:18%}
.rcf th,.rcf td{border:1px solid #999;padding:8px}.rcf th{background:#f1f3f8;text-align:left}p{font-size:14px}.bar{max-width:720px;margin:0 auto 12px;display:flex;gap:10px}
.bar button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid #24336A;background:#24336A;color:#fff;cursor:pointer}@page{size:A5 landscape;margin:8mm}
@media print{body{background:#fff;padding:0}.bar{display:none}.rc{border:0;padding:0;max-width:none}}`;
function openReceipts(list) {
  const w = inAppWin();
  if (!w) return toast('Please allow pop-ups for this site to download.');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Receipt ${esc(list.map((r) => r.rno).join(', '))}</title><style>${RECEIPT_CSS}.rc+.rc{margin-top:16px;page-break-before:always}</style></head>
    <body><div class="bar"><button onclick="window.print()">Download / Print (choose "Save as PDF")</button></div>${list.map(receiptHtml).join('')}</body></html>`);
  w.document.close();
}

// Parent: check the whole filled application, then Submit → payment
function viewAppPreview(k, app, opts = {}) {
  const s = { ...k, application: { ...(k.application || {}), ...app } };
  const done = !!k.appSubmitted;
  document.body.dataset.view = 'parent';
  if (!document.getElementById('appdoc-css')) { const st = document.createElement('style'); st.id = 'appdoc-css'; st.textContent = APPDOC_CSS; document.head.appendChild(st); }
  render(`<div class="wrap flat">${topBar(done ? 'Your application' : 'Check your application', `${s.application.childName || k.name} · 2027–28`)}<div class="body">
    <div class="${done ? 'carried' : 'note adv'}" style="margin:14px 0">${done ? `✓ <b>Application submitted${k.appSubmittedAt ? ' on ' + esc(fmtDate(k.appSubmittedAt)) : ''}.</b> You can download or print it.` : '✓ <b>Your application is filled in.</b> Please check every detail below. If something is wrong, tap <b>Edit</b>. When everything is correct, tap <b>Submit and pay ₹500</b>.'}</div>
    <div class="row" style="justify-content:flex-end;margin-bottom:12px;gap:8px"><button class="btn ghost small" id="dl">Download / Print</button></div>
    ${applicationHtml(s, s.application)}
    <div class="err" id="err"></div>
    <div class="navrow" style="max-width:794px;margin:12px auto 30px">${done ? '<button class="btn grow" id="back">Back</button>' : `<button class="btn ghost" id="edit">Edit</button><button class="btn grow" id="submit">${payOn(s.application.campus) && !k.appFee ? 'Submit and pay ₹500' : 'Submit application'}</button>`}</div>
  </div></div>`);
  bindOut();
  $('#dl').onclick = () => downloadApplication(s, s.application);
  if (done) { $('#back').onclick = () => viewParent(); return; }
  $('#edit').onclick = () => viewApplication(s);
  $('#submit').onclick = () => busy($('#submit'), async () => { try { await opts.onSubmit(); } catch (e) { $('#err').textContent = niceError(e); } });
}

function printApplication(s) { downloadApplication(s, s.application); }

// ---------- office: application + ₹500 on a student ----------
// ---------- Merge a duplicate child into the right one (same family). Moves payments, receipt, numbers; then deletes the duplicate. ----------
function mergeDialog(src, sibs) {
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="mbox" style="max-width:520px"><h2 style="margin-top:0">Merge “${esc(src.name)}” into…</h2>
    <p class="small muted">Use this when the same child was entered twice (for example a different spelling). Everything recorded on “${esc(src.name)}” – payments, receipt, Application No., paper form no., slot and notes – moves to the child you pick. Then “${esc(src.name)}” is deleted.</p>
    ${sibs.map((x) => `<label style="display:flex;gap:8px;align-items:flex-start;margin:8px 0"><input type="radio" name="mt" value="${esc(x.id)}" style="width:auto;margin-top:4px"><span><b>${esc(x.name)}</b> · ${esc(x.grade || '')} · ${esc(campusShort(x.campus))} · ${esc(x.status || 'Enquiry')}<br><span class="small muted">${x.application ? (x.appSubmitted ? 'Form submitted' : 'Form started') : 'No form yet'}${x.appFee ? ' · fee paid ' + esc(x.appFee.rno || '') : ''}${x.appSlNo ? ' · ' + esc(x.appSlNo) : ''}</span></span></label>`).join('')}
    <div class="err" id="mterr"></div>
    <div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px"><button class="btn ghost" id="mtno">Cancel</button><button class="btn" id="mtgo">Merge</button></div></div>`;
  document.body.appendChild(m);
  $('#mtno', m).onclick = () => m.remove();
  $('#mtgo', m).onclick = () => busy($('#mtgo', m), async () => {
    const id = (m.querySelector('input[name=mt]:checked') || {}).value;
    if (!id) return ($('#mterr', m).textContent = 'Please pick the child to keep.');
    try { const dst = await mergeStudents(src, sibs.find((x) => x.id === id)); m.remove(); toast('Merged. The duplicate was removed.'); cacheClear(); studentDetail(dst); }
    catch (e) { $('#mterr', m).textContent = niceError(e); }
  });
}
async function mergeStudents(src, dst) {
  const fresh = async (x) => { const d = await getDoc(doc(db, 'students', x.id)); return { id: x.id, ...d.data() }; };
  src = await fresh(src); dst = await fresh(dst);
  if (src.familyId !== dst.familyId) throw new Error('These two children are not in the same family.');
  for (const k of ['appFee', 'advanceFee', 'appSlNo', 'admissionNo']) if (src[k] && dst[k]) throw new Error(`Both children already have ${k === 'appFee' ? 'the application fee' : k === 'advanceFee' ? 'the advance fee' : k === 'appSlNo' ? 'an Application No.' : 'an admission number'} – please ask Claude / the Director before merging.`);
  const ch = { updated: serverTimestamp() };
  for (const k of ['appFee', 'advanceFee', 'appSlNo', 'paperFormNo', 'paperFormReturned', 'slot', 'slotChanges', 'parentPay', 'refund']) if (src[k] != null && dst[k] == null) ch[k] = src[k];
  // details from the enquiry (date of birth, gender, current school, referral …) fill any that are empty on the child we keep
  for (const k of ['dob', 'gender', 'currentSchool', 'referredBy', 'source', 'fromEnquiry', 'fromLead', 'email', 'area']) if (src[k] && !dst[k]) ch[k] = src[k];
  const nm = String((dst.application || src.application || {}).childName || dst.name || src.name || '').trim().toUpperCase(); if (nm && nm !== dst.name) ch.name = nm;
  if (!dst.application && src.application) { ch.application = src.application; for (const k of ['appSubmitted', 'appSubmittedAt', 'appUpdated']) if (src[k] != null) ch[k] = src[k]; }
  if ((src.payments || []).length) ch.payments = [...(dst.payments || []), ...src.payments];
  if (src.notes) ch.notes = [dst.notes, src.notes].filter(Boolean).join(' | ');
  const rank = (x) => STATUS.indexOf(x || 'Enquiry');
  let st = rank(src.status) > rank(dst.status) ? src.status : dst.status || 'Enquiry';
  const submitted = ch.appSubmitted ?? dst.appSubmitted;
  if (st === 'Enquiry' && submitted && (ch.appFee || dst.appFee)) st = 'Application submitted';
  if (st !== (dst.status || 'Enquiry')) ch.status = st;
  ch.history = [...(dst.history || []), ...(src.history || []).map((h) => ({ ...h, what: `[from “${src.name}”] ${h.what}` })), historyEntry(`Merged the duplicate “${src.name}” into this child (payments, receipt and numbers moved)`)];
  const b = writeBatch(db);
  b.update(doc(db, 'students', dst.id), ch);
  b.delete(doc(db, 'students', src.id));
  await b.commit();
  // receipts: point them at the child we kept (needs the 19 Dec rules)
  try {
    const rs = (await getDocs(query(collection(db, 'receipts'), where('studentId', '==', src.id)))).docs;
    for (const r of rs) await updateDoc(doc(db, 'receipts', r.id), { studentId: dst.id, name: (dst.application || ch.application || {}).childName || dst.name, mergedFrom: src.name });
  } catch (e) { toast('Merged. The receipt still shows the old spelling until the new Firestore rules are published.'); }
  return { ...dst, ...ch, history: ch.history };
}

// ---------- Concessions: asked for by the accountant / office, approved by Management (Correspondent, Principal, VP) ----------
// Approved concessions are saved on the child (students.concessions) and used by the fees screens.
const TERM_FEE_2728 = { LKG: 58200, UKG: 59700, 'Grade 1': 65200, 'Grade 2': 65200, 'Grade 3': 65200, 'Grade 4': 67200, 'Grade 5': 67200, 'Grade 6': 69700, 'Grade 7': 69700, 'Grade 8': 72700, 'Grade 9': 72700 };
const KIT_FEE_2728 = 9800;
// Pre-KG (both campuses): tuition 42,700 + kit 6,000 = 48,700; Term 1 is one payment of 34,000, Term 2 the balance; no Enrolment Fee
const PREKG_2728 = { term: 42700, kit: 6000, t1: 34000 };
const CONC_TYPES = [
  ['staff', "EGS Staff's child", 'pct', 25], ['vp', "Principal's / Vice Principal's / EGS Coordinator's / Arabic HOD's child", 'pct', 50], ['tiger', "Tiger Staff's / Sensorisch Staff's child", 'pct', 20],
  ['referral', "Referral (for the referring parent's child)", 'amt', 5000], ['transfer', 'Campus transfer: Star Grade 5 → Smart Grade 6', 'amt', 2000],
  ['sibling', 'Sibling', 'pct', 0], ['returning', 'Returning student benefit', 'amt', 0], ['special', 'Special concession', 'amt', 0],
];
const CONC_HEADS = [['term', 'Term (tuition) fee'], ['enrol', 'Enrolment Fee'], ['kit', 'Kit fee'], ['all', 'Term fee + kit']];
const concHeadName = (h) => (CONC_HEADS.find((x) => x[0] === h) || [h, h])[1];
function concBase(s, head) {
  const g = s.existing ? ((contPlan(s) || {}).next || s.grade) : (s.application?.grade || s.grade), t = TERM_FEE_2728[g] || 0; // 2027–28 class
  return head === 'term' ? t : head === 'enrol' ? FEE.enrol : head === 'kit' ? KIT_FEE_2728 : head === 'all' ? (t ? t + KIT_FEE_2728 : 0) : 0;
}
// Approved concessions for 2027–28 fees (term / kit; the Enrolment Fee is handled in the admission steps)
const concOff2728 = (s) => (s.concessions || []).filter((c) => ['term', 'kit', 'all'].includes(c.appliesTo) && !(c.type === 'transfer' && (contPlan(s) || {}).star5)).reduce((a, c) => a + concEstimate(s, c), 0);
// Approved concessions on the Enrolment Fee (new admissions)
const concOffEnrol = (s) => (s.concessions || []).filter((c) => c.appliesTo === 'enrol').reduce((a, c) => a + (c.mode === 'amt' ? Number(c.value) || 0 : Math.round((FEE.enrol * (Number(c.value) || 0)) / 100)), 0);
function concEstimate(s, c) { if (c.mode === 'amt') return Number(c.value) || 0; const b = concBase(s, c.appliesTo); return b ? Math.round((b * (Number(c.value) || 0)) / 100) : 0; }
const concText = (c) => `${esc(c.label)} – ${c.mode === 'pct' ? `${esc(String(c.value))}%` : rupees(c.value)} on the ${esc(concHeadName(c.appliesTo).toLowerCase())}`;
const canAskConc = () => ['admin', 'office', 'accounts'].includes(myRole());
const concPill = (st) => st === 'withdrawn' ? '<span class="pill">Withdrawn</span>' : `<span class="pill ${st === 'approved' ? 'g' : st === 'pending' ? 'y' : 'r'}">${st === 'approved' ? 'Approved' : st === 'pending' ? 'Waiting for approval' : st === 'cancelled' ? 'Cancelled' : 'Not approved'}</span>`;
// Change or withdraw a request before it is decided (the person who asked, or Management)
async function concEdit(c, studs, done) {
  const st = studs.find((x) => x.id === c.studentId) || (await getDoc(doc(db, 'students', c.studentId)).then((d) => (d.exists() ? { id: d.id, ...d.data() } : null)));
  if (!st) return toast('Child not found.');
  const m = modalBox(`Change the request – ${esc(c.studentName)}`, `<p class="small muted" style="margin:6px 0 4px">Now: ${esc(concText(c))}${c.estimate ? ` (about ${rupees(c.estimate)})` : ''}. It stays waiting for approval with the new details.</p>${concFormHtml()}
    <div class="row" style="gap:8px;margin-top:12px;justify-content:space-between"><button class="btn ghost small" id="cewd" style="color:#B3261E;border-color:#E3B3AE">Withdraw the request</button><button class="btn small" id="cesv">Save the change</button></div><div id="ceout"></div>`);
  const read = bindConcForm(() => st, m), q = (x) => m.querySelector(x);
  q('#ct2').value = c.type; q('#ct2').dispatchEvent(new Event('change')); q('#ch2').value = c.appliesTo; q('#cm2').value = c.mode; q('#cv2').value = c.value; q('#cr2').value = c.reason || ''; q('#cv2').dispatchEvent(new Event('input'));
  const by = S.profile.name || S.profile.mobile, at = new Date().toISOString();
  q('#cesv').onclick = () => busy(q('#cesv'), async () => {
    try { const { c: n } = read();
      if (n.type === c.type && n.mode === c.mode && n.value === c.value && n.appliesTo === c.appliesTo && n.reason === (c.reason || '')) return toast('Nothing changed.');
      await updateDoc(doc(db, 'concessions', c.id), { ...n, appliesToName: concHeadName(n.appliesTo), estimate: concEstimate(st, n), editedAt: at, editedBy: by, edits: arrayUnion({ at, by, was: `${concText(c)}${c.estimate ? ` (about ${rupees(c.estimate)})` : ''}` }) });
      m.remove(); toast('Changed – still waiting for approval.'); done(); } catch (e) { q('#ceout').innerHTML = `<p class="err">${esc(niceError(e))}</p>`; }
  });
  q('#cewd').onclick = () => busy(q('#cewd'), async () => {
    const note = await askBox('Withdraw this request? It will not go for approval.', { input: true, ok: 'Withdraw', danger: true, chips: ['Asked by mistake', 'Wrong child', 'Wrong concession – asking again', 'Parent no longer needs it'] }); if (note === null) return;
    try { await updateDoc(doc(db, 'concessions', c.id), { status: 'withdrawn', withdrawnBy: by, withdrawnAt: at, withdrawNote: note.trim() }); m.remove(); toast('Withdrawn.'); done(); } catch (e) { toast(niceError(e)); }
  });
}

function concFormHtml(s) {
  return `<div class="grid2">
    <div><label>Concession *</label><select id="ct2">${CONC_TYPES.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></div>
    <div><label>On which fee *</label><select id="ch2">${CONC_HEADS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></div>
    <div><label>How much *</label><div class="row" style="gap:6px;flex-wrap:nowrap"><input id="cv2" type="number" min="0" style="flex:1"><select id="cm2" style="width:auto"><option value="pct">%</option><option value="amt">₹</option></select></div></div>
    <div><label>Works out to</label><div id="ce2" class="muted" style="padding:10px 0">–</div></div></div>
    <label>Reason / details * <span class="small muted">(for example: staff name and post, referring family, sibling's name)</span></label><textarea id="cr2" rows="2"></textarea>`;
}
function bindConcForm(getStudent, root = document) {
  const $ = (q) => root.querySelector(q);
  const typeSet = () => { const t = CONC_TYPES.find((x) => x[0] === $('#ct2').value); $('#cm2').value = t[2]; $('#cv2').value = t[3] || ''; est(); };
  const est = () => { const st = getStudent(); const c = { mode: $('#cm2').value, value: Number($('#cv2').value), appliesTo: $('#ch2').value }; const e = st ? concEstimate(st, c) : 0;
    $('#ce2').textContent = !st ? 'Choose the child first' : e ? `about ${rupees(e)}${c.mode === 'pct' ? ` (${c.value}% of ${rupees(concBase(st, c.appliesTo))})` : ''}` : c.mode === 'pct' ? 'The fee for this class is not set yet' : '–'; };
  $('#ct2').onchange = typeSet; ['#cv2', '#cm2', '#ch2'].forEach((x) => ($(x).oninput = $(x).onchange = est));
  typeSet();
  return () => {
    const st = getStudent(), t = CONC_TYPES.find((x) => x[0] === $('#ct2').value);
    const c = { type: t[0], label: t[1], mode: $('#cm2').value, value: Number($('#cv2').value), appliesTo: $('#ch2').value, reason: $('#cr2').value.trim() };
    if (!st) throw new Error('Please choose the child.');
    if (!(c.value > 0)) throw new Error('Please enter how much.');
    if (c.mode === 'pct' && c.value > 100) throw new Error('A percentage cannot be more than 100.');
    if (c.reason.length < 3) throw new Error('Please write the reason.');
    return { st, c };
  };
}
async function askConcession(st, c) {
  const ref = doc(collection(db, 'concessions'));
  const data = { ...c, appliesToName: concHeadName(c.appliesTo), studentId: st.id, studentName: st.name, grade: st.grade || '', campus: st.campus || '', familyId: st.familyId || '', parentMobile: st.parentMobile || '',
    estimate: concEstimate(st, c), status: 'pending', requestedBy: { uid: S.profile.id, name: S.profile.name || '', mobile: S.profile.mobile || '', role: myRole() }, requestedAt: new Date().toISOString(), created: serverTimestamp() };
  await setDoc(ref, data);
  try { await callScript({ action: 'concNotify', id: ref.id }); } catch (e) { console.warn('concNotify', e); }
  return { id: ref.id, ...data };
}
async function decideConcession(c, approve, note) {
  const now = new Date().toISOString(), by = S.profile.name || S.profile.mobile;
  const b = writeBatch(db);
  b.update(doc(db, 'concessions', c.id), { status: approve ? 'approved' : 'rejected', decidedBy: by, decidedByUid: S.profile.id, decidedAt: now, decisionNote: note || '' });
  const hist = historyEntry(`Concession ${approve ? 'approved' : 'not approved'}: ${c.label} – ${c.mode === 'pct' ? c.value + '%' : '₹' + c.value} on the ${concHeadName(c.appliesTo).toLowerCase()} (asked by ${c.requestedBy?.name || ''})${note ? ' – ' + note : ''}`);
  if (approve) b.update(doc(db, 'students', c.studentId), { concessions: arrayUnion({ id: c.id, type: c.type, label: c.label, mode: c.mode, value: c.value, appliesTo: c.appliesTo, reason: c.reason, approvedBy: by, approvedAt: now, askedBy: c.requestedBy?.name || '' }), history: arrayUnion(hist), updated: serverTimestamp() });
  else b.update(doc(db, 'students', c.studentId), { history: arrayUnion(hist), updated: serverTimestamp() });
  await b.commit();
  try { await callScript({ action: 'concNotify', id: c.id, event: 'decided' }); } catch (e) { /* notification only */ }
}

// The fee breakup behind a concession: every fee head, the Elite family benefit, the concession worked out, and Term 1 / Term 2
// before and after – so it can be checked before approving. (Staff only; the kit amount is never shown to parents.)
function concBreakdown(s, c) {
  const R = rupees, p = s.existing ? contPlan(s) : null;
  const g = p ? p.next : ((s.application || {}).grade || s.grade), pre = g === 'Pre-KG';
  const term0 = pre ? PREKG_2728.term : TERM_FEE_2728[g] || 0, benefit = p ? p.benefit : 0, term = term0 - benefit, kit = pre ? PREKG_2728.kit : KIT_FEE_2728;
  if (!term0) return modalBox('Fee breakup', `<p class="muted" style="margin-top:10px">No 2027–28 fee is set for ${esc(g || 'this class')}.</p>`);
  const base = concBase(s, c.appliesTo), est = concEstimate(s, c), had = concOff2728(s);
  const others = (s.concessions || []).filter((x) => ['term', 'kit', 'all'].includes(x.appliesTo));
  const split = (off) => { const t1 = (pre ? PREKG_2728.t1 : Math.round(term * 0.6) + kit), t2 = term + kit - t1, o1 = Math.round(off * 0.6); return { t1: t1 - o1, t2: t2 - (off - o1), year: term + kit - off, full: term + kit - 2000 - off, o1, o2: off - o1 }; };
  const A = split(had), B = split(had + (['term', 'kit', 'all'].includes(c.appliesTo) ? est : 0));
  const onAfter = c.mode === 'pct' && benefit && c.appliesTo !== 'kit' ? Math.round(((term + (c.appliesTo === 'all' ? kit : 0)) * (Number(c.value) || 0)) / 100) : 0;
  const ln = (a, b, st = '') => `<tr><td>${a}</td><td style="text-align:right;${st}">${b}</td></tr>`;
  modalBox(`Fee breakup – ${esc(s.name)}`, `<p class="small muted" style="margin:8px 0">${esc(s.name)} · now ${esc(s.grade || '')} · <b>${esc(g)} in 2027–28</b>${p && p.star5 ? ' at Smart Campus' : ''} · ${esc(campusShort((p && p.campus) || s.campus))}</p>
    <div class="lvwrap" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px">
      <div><b>2027–28 fee</b><table>${ln(`Term (tuition) fee – ${esc(g)}`, R(term0))}${benefit ? ln(`Elite family benefit${p && p.star5 ? ' (incl. ₹2,000 Star → Smart)' : ''}`, '− ' + R(benefit), 'color:#0B7A1F') + ln('Tuition after the benefit', R(term)) : ''}${ln('Learning kit (part of Term 1)', R(kit))}${ln('<b>Year total</b>', `<b>${R(term + kit)}</b>`)}${!s.existing && !pre ? ln('Enrolment Fee (new admission, once)', R(FEE.enrol)) : ''}</table></div>
      <div><b>This concession</b><table>${ln('Type', esc(c.label || ''))}${ln('On', esc(concHeadName(c.appliesTo)))}${c.mode === 'pct' ? ln(`${esc(String(c.value))}% of`, R(base)) : ''}${ln('<b>Concession</b>', `<b>− ${R(est)}</b>`, 'color:#0B7A1F')}${had ? ln('Already approved before', '− ' + R(had)) : ''}</table>
        ${onAfter && onAfter !== est ? `<div class="lvwarn" style="margin-top:6px">Worked out on ${R(base)} – the fee <b>before</b> the Elite family benefit. On the fee after the benefit (${R(term + (c.appliesTo === 'all' ? kit : 0))}) it would be ${R(onAfter)}.</div>` : ''}
        ${others.length ? `<div class="small muted" style="margin-top:6px">Approved before: ${others.map((x) => esc(concText(x))).join('; ')}</div>` : ''}</div></div>
    <b style="display:block;margin-top:12px">Term 1 and Term 2 (the concession is shared 60 : 40)</b>
    <div class="scroll"><table><tr><th></th><th>Term 1</th><th>Term 2</th><th>Year</th><th>Full year paid at once</th></tr>
      <tr><td>Before this concession</td><td>${R(A.t1)}</td><td>${R(A.t2)}</td><td>${R(A.year)}</td><td>${R(A.full)}</td></tr>
      <tr><td>Concession in each term</td><td style="color:#0B7A1F">− ${R(B.o1 - A.o1)}</td><td style="color:#0B7A1F">− ${R(B.o2 - A.o2)}</td><td style="color:#0B7A1F">− ${R(B.year === A.year ? 0 : A.year - B.year)}</td><td style="color:#0B7A1F">− ${R(A.full - B.full)}</td></tr>
      <tr><td><b>After approval</b></td><td><b>${R(B.t1)}</b></td><td><b>${R(B.t2)}</b></td><td><b>${R(B.year)}</b></td><td><b>${R(B.full)}</b></td></tr></table></div>
    <p class="small muted" style="margin:8px 0 0">Term 1 includes the learning kit. Full year at once = year total − ₹2,000. Referral credits, transport and optional programmes are not included here.</p>`, true);
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-cbk]'); if (!b) return; e.preventDefault();
  try { const c = await getDoc(doc(db, 'concessions', b.dataset.cbk)); if (!c.exists()) return toast('Not found.'); const cd = c.data(); const st = await getDoc(doc(db, 'students', cd.studentId)); if (!st.exists()) return toast('Child not found.'); concBreakdown({ id: st.id, ...st.data() }, { id: c.id, ...cd }); }
  catch (err) { toast(niceError(err)); }
});
async function paneConcessions() {
  const pane = $('#pane'); pane.innerHTML = '<p class="muted">Loading…</p>';
  let list = [], studs = [], cfg = {}, admins = [];
  try {
    const cq = myCampus() === 'BOTH' ? collection(db, 'concessions') : query(collection(db, 'concessions'), where('campus', '==', myCampus()));
    [list, studs] = await Promise.all([getDocs(cq).then((q) => q.docs.map((d) => ({ id: d.id, ...d.data() }))), loadStudents()]);
    if (myRole() === 'admin') {
      try { const d = await getDoc(doc(db, 'settings', 'concession')); cfg = d.exists() ? d.data() : {}; } catch (e) { /* none */ }
      try { admins = (await getDocs(query(collection(db, 'users'), where('role', '==', 'admin')))).docs.map((d) => ({ uid: d.id, ...d.data() })); } catch (e) { /* none */ }
    }
  } catch (e) { pane.innerHTML = `<p class="err">${esc(niceError(e))}</p>`; return; }
  list = list.filter((c) => campusOk(c.campus)).sort((a, b) => String(b.requestedAt || '').localeCompare(String(a.requestedAt || '')));
  const pending = list.filter((c) => c.status === 'pending'), isAdm = myRole() === 'admin';
  const studTxt = (x) => `${x.name} · ${x.grade || ''} · ${campusShort(x.campus)} · ${x.parentName || ''} ${x.parentMobile || ''}${x.appSlNo ? ' · ' + x.appSlNo : ''}${x.admissionNo ? ' · ' + x.admissionNo : ''}`;
  const pre = S.concFor ? studs.find((x) => x.id === S.concFor) : null; S.concFor = null;
  const corr = admins.find((a) => a.employeeId === 'EGS001A');
  const row = (c) => `<div class="item" data-c="${esc(c.id)}" style="align-items:flex-start"><div class="grow">
      <a href="#" class="nlink" data-cbk="${esc(c.id)}"><b>${esc(c.studentName)}</b></a> <span class="small muted">· ${esc(c.grade)} · ${esc(campusShort(c.campus))}</span> ${concPill(c.status)}
      <div>${concText(c)}${c.estimate ? ` <span class="muted">(about ${rupees(c.estimate)})</span>` : ''}</div>
      <div class="small muted">Reason: ${esc(c.reason || '')}</div>
      ${c.editedAt ? `<div class="small muted">Changed by ${esc(c.editedBy || '')} on ${esc(fmtDate(c.editedAt))}${(c.edits || []).length ? ` · was ${esc(c.edits[c.edits.length - 1].was)}` : ''}</div>` : ''}
      ${c.status === 'withdrawn' ? `<div class="small muted">Withdrawn by ${esc(c.withdrawnBy || '')} on ${esc(fmtDate(c.withdrawnAt))}${c.withdrawNote ? ` · “${esc(c.withdrawNote)}”` : ''}</div>` : ''}
      ${c.escalatedTo && c.status === 'pending' ? `<div class="small" style="margin-top:4px"><span class="pill gold">Sent to ${esc(c.escalatedTo.name)}</span> by ${esc(c.escalatedBy?.name || '')} on ${esc(fmtDate(c.escalatedAt))}${c.escalateNote ? ` · “${esc(c.escalateNote)}”` : ''}</div>` : ''}
      <div class="small muted">Asked by ${esc(c.requestedBy?.name || '')} on ${esc(fmtDate(c.requestedAt))}${c.decidedBy ? ` · ${c.status === 'approved' ? 'Approved' : 'Not approved'} by ${esc(c.decidedBy)} on ${esc(fmtDate(c.decidedAt))}` : ''}${c.decisionNote ? ` · “${esc(c.decisionNote)}”` : ''}</div>
      ${c.status === 'cancelled' ? `<div class="small muted">Cancelled by ${esc(c.cancelledBy || '')} on ${esc(fmtDate(c.cancelledAt))}${c.cancelNote ? ` · “${esc(c.cancelNote)}”` : ''}</div>` : ''}</div>
      ${c.status === 'pending' && !isAdm && c.requestedBy?.uid === S.profile.id ? `<div class="row" style="gap:6px;flex:none"><button class="btn ghost small" data-cedit="${esc(c.id)}">Edit or withdraw</button></div>` : ''}
      ${c.status === 'pending' && isAdm ? (c.escalatedTo && c.escalatedTo.uid !== S.profile.id
        ? `<div style="flex:none;text-align:right"><div class="small muted" style="margin-bottom:6px">Waiting for ${esc(c.escalatedTo.name)}</div>${c.escalatedBy?.uid === S.profile.id ? `<button class="btn ghost small" data-cback="${esc(c.id)}">Take it back</button>` : ''}</div>`
        : `<div class="row" style="gap:6px;flex:none"><button class="btn small" data-ok="${esc(c.id)}">Approve</button><button class="btn ghost small" data-no="${esc(c.id)}">Reject</button><button class="btn ghost small" data-cedit="${esc(c.id)}">Edit</button>${!c.escalatedTo && corr && corr.uid !== S.profile.id ? `<button class="btn ghost small" data-cesc="${esc(c.id)}">Ask the Correspondent</button>` : ''}</div>`) : ''}${c.status === 'approved' && isAdm ? `<button class="btn ghost small" data-ccan="${esc(c.id)}" style="flex:none">Cancel concession</button>` : ''}</div>`;
  pane.innerHTML = `<div class="card" data-fold="open" data-key="conc-wait"><h2>Waiting for approval <span class="pill ${pending.length ? 'y' : ''}">${pending.length}</span></h2>
      <p class="muted small" style="margin:0 0 8px">${isAdm ? 'Approve or reject. An approved concession is applied to the child straight away and recorded with your name.' : 'The Correspondent, Principal or Vice Principal approves these. You will get a notification when it is decided.'}</p>
      <div class="list">${pending.length ? pending.map(row).join('') : '<p class="muted">Nothing waiting.</p>'}</div></div>
    ${canAskConc() ? `<div class="card" data-fold="${pre ? 'open' : ''}" data-key="conc-new"><h2>Ask for a concession</h2>
      <label>Child *</label><input id="cs2" list="cs2l" placeholder="Type the child's or parent's name, mobile or application no." value="${pre ? esc(studTxt(pre)) : ''}" autocomplete="off">
      <datalist id="cs2l">${studs.filter((x) => campusOk(x.campus) && !['Withdrawn', 'Admission could not be offered'].includes(x.status)).map((x) => `<option value="${esc(studTxt(x))}">`).join('')}</datalist>
      ${concFormHtml()}
      <div class="row" style="margin-top:10px"><button class="btn" id="cgo2">Send for approval</button></div><div id="cout2"></div></div>` : ''}
    <div class="card" data-fold data-key="conc-all"><h2>All concessions <span class="pill">${list.length}</span></h2>
      <div class="row" style="margin-bottom:8px"><select id="cf2" style="width:auto"><option value="">All</option><option value="approved">Approved</option><option value="pending">Waiting</option><option value="rejected">Not approved</option><option value="cancelled">Cancelled</option><option value="withdrawn">Withdrawn</option></select>
      <button class="btn ghost small" id="cdl2">Download (CSV)</button></div><div class="list" id="call2"></div></div>
    ${isAdm ? `<div class="card" data-fold data-key="conc-who"><h2>Who approves <span class="fsum">${(cfg.approvers || []).length ? esc((cfg.approvers || []).map((a) => a.name).join(', ')) : 'All Management logins'}</span></h2>
      <p class="muted small" style="margin:0 0 8px">These people get the email and app notification for every new request. Any Management login can approve in the app.</p>
      <div id="capp">${admins.map((u) => { const a = (cfg.approvers || []).find((x) => x.mobile === u.mobile); return `<div class="row" style="gap:8px;margin:6px 0;align-items:center"><label style="margin:0;display:flex;gap:6px;align-items:center;min-width:220px"><input type="checkbox" data-am="${esc(u.mobile)}" data-an="${esc(u.name || '')}" ${a ? 'checked' : ''} style="width:auto"> ${esc(u.name || u.mobile)}</label><input type="email" placeholder="Email" data-ae="${esc(u.mobile)}" value="${esc(a?.email || '')}" style="max-width:280px"></div>`; }).join('') || '<p class="muted">No Management logins found.</p>'}</div>
      <button class="btn small" id="capps">Save approvers</button></div>` : ''}`;
  foldCards(pane);
  const drawAll = () => { const f = $('#cf2').value, l = list.filter((c) => !f || c.status === f); $('#call2').innerHTML = l.length ? l.map(row).join('') : '<p class="muted">None.</p>'; bindDecide($('#call2')); };
  const bindDecide = (root) => {
    $$('[data-ccan]', root).forEach((b) => (b.onclick = () => busy(b, async () => { const c = list.find((x) => x.id === b.dataset.ccan); const note = await askText(`Cancel the concession for ${c.studentName}? The fee goes back to the full amount. Reason:`, ''); if (note === null) return; if (!note.trim()) return toast('Please write the reason.');
      try { const now = new Date().toISOString(), by = S.profile.name || S.profile.mobile; const bt = writeBatch(db); bt.update(doc(db, 'concessions', c.id), { status: 'cancelled', cancelledBy: by, cancelledAt: now, cancelNote: note.trim() }); if (c.studentId) { const sd = (await getDoc(doc(db, 'students', c.studentId))).data() || {}; bt.update(doc(db, 'students', c.studentId), { concessions: (sd.concessions || []).filter((x) => x.id !== c.id), history: arrayUnion(historyEntry(`Concession cancelled: ${c.label} – ${note.trim()}`)) }); } await bt.commit(); Object.assign(c, { status: 'cancelled', cancelledBy: by, cancelledAt: now, cancelNote: note.trim() }); cacheClear(); toast('Concession cancelled.'); drawAll(); } catch (e) { toast(niceError(e)); } })));
    $$('[data-ok]', root).forEach((b) => (b.onclick = () => busy(b, async () => { const c = list.find((x) => x.id === b.dataset.ok); const note = await askBox('Note (optional):', { input: true, optional: true, ok: 'Approve', chips: c.escalatedTo ? ['Approved by the Correspondent', 'Approved as a special case'] : ['As per the agreed staff benefit', 'As per the agreed concessions', 'Fee breakup checked', 'Approved as a special case'] }); if (note === null) return; try { await decideConcession(c, true, note.trim()); toast('Approved and applied to the child.'); paneConcessions(); } catch (e) { toast(niceError(e)); } })));
    $$('[data-cedit]', root).forEach((b) => (b.onclick = () => concEdit(list.find((x) => x.id === b.dataset.cedit), studs, paneConcessions)));
    $$('[data-cesc]', root).forEach((b) => (b.onclick = () => busy(b, async () => { const c = list.find((x) => x.id === b.dataset.cesc);
      const note = await askBox(`Send to ${corr.name} to decide? It stays waiting until he approves or rejects it.`, { input: true, ok: 'Send', chips: ['Not in our agreed concessions – please decide', 'More than the agreed %', 'Please check and approve'] }); if (note === null) return;
      try { const at = new Date().toISOString();
        await updateDoc(doc(db, 'concessions', c.id), { escalatedTo: { uid: corr.uid, name: corr.name }, escalatedBy: { uid: S.profile.id, name: S.profile.name || '' }, escalatedAt: at, escalateNote: note.trim() });
        try { await setDoc(doc(collection(db, 'notes')), { uid: corr.uid, title: `Concession for your decision: ${c.studentName}`, body: `${concText(c)} – sent by ${S.profile.name || ''}${note.trim() ? ' – ' + note.trim() : ''}`.slice(0, 300), link: '?tab=conc', tag: 'fees', at, read: false }); } catch (e) { /* bell only */ }
        toast(`Sent to ${corr.name}.`); paneConcessions(); } catch (e) { toast(niceError(e)); } })));
    $$('[data-cback]', root).forEach((b) => (b.onclick = () => busy(b, async () => { try { await updateDoc(doc(db, 'concessions', b.dataset.cback), { escalatedTo: null, escalatedBy: null, escalatedAt: '', escalateNote: '' }); toast('Taken back – you can decide it now.'); paneConcessions(); } catch (e) { toast(niceError(e)); } })));
    $$('[data-no]', root).forEach((b) => (b.onclick = () => busy(b, async () => { const c = list.find((x) => x.id === b.dataset.no); const note = await askBox('Why is it not approved? (the person who asked will see this)', { input: true, ok: 'Reject', danger: true, chips: ['Not in the agreed concessions', 'The % is more than agreed', 'Already has a concession', 'Please send again with the correct details'] }); if (note === null) return; if (!note.trim()) return toast('Please write a short reason.'); try { await decideConcession(c, false, note.trim()); toast('Marked as not approved.'); paneConcessions(); } catch (e) { toast(niceError(e)); } })));
  };
  bindDecide(pane.querySelector('[data-key=conc-wait]'));
  $('#cf2').onchange = drawAll; drawAll();
  $('#cdl2').onclick = () => downloadCsv('concessions.csv', [['Child', 'Class', 'Campus', 'Concession', 'Mode', 'Value', 'On', 'About (₹)', 'Reason', 'Status', 'Asked by', 'Asked on', 'Decided by', 'Decided on', 'Note'],
    ...list.map((c) => [c.studentName, c.grade, campusShort(c.campus), c.label, c.mode === 'pct' ? '%' : '₹', c.value, concHeadName(c.appliesTo), c.estimate || '', c.reason, c.status, c.requestedBy?.name || '', fmtDate(c.requestedAt), c.decidedBy || '', c.decidedAt ? fmtDate(c.decidedAt) : '', c.decisionNote || ''])]);
  if ($('#cgo2')) {
    const pick = () => studs.find((x) => studTxt(x) === $('#cs2').value);
    const read = bindConcForm(pick);
    $('#cs2').onchange = () => $('#ch2').dispatchEvent(new Event('change'));
    $('#cgo2').onclick = () => busy($('#cgo2'), async () => {
      try { const { st, c } = read(); const dup = list.find((x) => x.studentId === st.id && x.type === c.type && x.status !== 'rejected'); if (dup && !await askConfirm(`${st.name} already has “${c.label}” (${dup.status === 'approved' ? 'approved' : 'waiting'}). Ask again anyway?`)) return;
        await askConcession(st, c); toast('Sent for approval.'); paneConcessions(); } catch (e) { $('#cout2').innerHTML = `<p class="err">${esc(niceError(e))}</p>`; }
    });
  }
  if ($('#capps')) $('#capps').onclick = () => busy($('#capps'), async () => {
    const approvers = $$('[data-am]').filter((x) => x.checked).map((x) => ({ name: x.dataset.an, mobile: x.dataset.am, email: ($(`[data-ae="${x.dataset.am}"]`).value || '').trim() }));
    try { await setDoc(doc(db, 'settings', 'concession'), { approvers, updated: serverTimestamp() }, { merge: true }); toast('Saved.'); } catch (e) { toast(niceError(e)); }
  });
}
// On the student page
function concCardHtml(s) {
  const cs = s.concessions || [];
  if (!cs.length && !canAskConc()) return '';
  return `<div class="card" data-fold><h2>Concessions <span class="fsum">${cs.length ? cs.map((c) => esc(c.label)).join(', ') : 'None'}</span></h2>
    ${cs.length ? cs.map((c) => `<div class="small" style="margin:4px 0">✓ ${concText(c)}${concEstimate(s, c) ? ` <span class="muted">(about ${rupees(concEstimate(s, c))})</span>` : ''} <span class="muted">· approved by ${esc(c.approvedBy || '')} on ${esc(fmtDate(c.approvedAt))}${c.askedBy ? ' · asked by ' + esc(c.askedBy) : ''}</span></div>`).join('') : '<p class="muted small">No concession on this child.</p>'}
    ${canAskConc() ? '<button class="btn ghost small" id="cask" style="margin-top:8px">Ask for a concession for this child</button>' : ''}</div>`;
}

// ---------- View as someone (Director): see the app exactly as a parent or a staff member sees it. Nothing is saved. ----------
const ROLE_NAME = { admin: 'Management', office: 'Admin office', calldesk: 'Call desk', accounts: 'Accounts', hr: 'HR', teacher: 'Teacher', parent: 'Parent' };
async function paneViewAs() {
  const pane = $('#pane'); pane.innerHTML = '<p class="muted">Loading…</p>';
  let users = [], fams = [], staff = [];
  try {
    if (myRole() === 'admin') staff = (await getDocs(collection(db, 'staff'))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.name && x.active !== false);
    users = (await getDocs(query(collection(db, 'users'), limit(3000)))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((u) => u.role && !['backup', 'server'].includes(u.role));
    fams = await cachedList('families-all', async () => (await getDocs(query(collection(db, 'families'), limit(5000)))).docs.map((d) => ({ id: d.id, ...d.data() })));
  } catch (e) { pane.innerHTML = `<p class="err">${esc(niceError(e))}</p>`; return; }
  let studs = []; try { studs = await loadStudents(); } catch (e) { /* search by child is extra */ }
  // parents without a login yet still have a family – include them so you can see their screen too
  const withLogin = new Set(users.map((u) => u.familyId).filter(Boolean));
  const people = [...users.map((u) => ({ kind: 'user', id: u.id, name: u.name || '', mobile: u.mobile || '', role: u.role, campus: u.campus || '', familyId: u.familyId || '', staffRole: u.staffRole || '' })),
    // staff from the staff list who have no login yet (teachers and others) – see the screen they will get
    ...(() => { const ph = new Set(users.map((u) => mobile10(u.mobile)).filter(Boolean)); return staff.filter((x) => !ph.has(mobile10(x.mobile))).map((x) => ({ kind: 'staff', id: x.id, name: x.name || '', mobile: mobile10(x.mobile) || '', role: x.access && x.access !== 'none' ? x.access : 'teacher', campus: x.campus || 'BOTH', familyId: '', staffRole: x.designation || '', nologin: true })); })(),
    ...fams.filter((f) => !withLogin.has(f.id)).map((f) => ({ kind: 'family', id: f.id, name: f.parentName || '', mobile: f.parentMobile || f.id, role: 'parent', campus: '', familyId: f.id, nologin: true }))];
  if (myRole() !== 'admin') people.splice(0, people.length, ...people.filter((p) => p.role === 'parent'));
  // one search text per person: login name, staff name, Employee ID, designation, the family's parents, children and admission numbers
  const norm = (v) => String(v || '').toLowerCase().replace(/[.\s]+/g, ' ').trim();
  const sByMob = {}, sById = {}; staff.forEach((x) => { sById[x.id] = x; if (mobile10(x.mobile)) sByMob[mobile10(x.mobile)] = x; });
  const famById = {}; fams.forEach((f) => (famById[f.id] = f));
  const kidsOf = {}; studs.filter((k) => k.familyId && k.status !== 'Withdrawn').forEach((k) => (kidsOf[k.familyId] = kidsOf[k.familyId] || []).push(k));
  people.forEach((p) => {
    const st = p.kind === 'staff' ? sById[p.id] : sByMob[mobile10(p.mobile)], f = famById[p.familyId] || {}, kids = kidsOf[p.familyId] || [];
    if (!p.name && st) p.name = st.name || '';
    if (!p.name && p.role === 'parent') p.name = f.parentName || f.fatherName || f.motherName || '';
    p.empId = st ? st.id : ''; p.desig = st ? st.designation || '' : ''; p.kids = kids.map((k) => k.name).filter(Boolean);
    p.hay = norm([p.name, st && st.name, p.empId, p.desig, f.parentName, f.fatherName, f.motherName, ...kids.flatMap((k) => [k.name, k.admissionNo])].join(' '));
  });
  const roles = [...new Set(people.map((p) => p.role))];
  pane.innerHTML = `<div class="card"><h2>${myRole() === 'admin' ? 'View the app as someone' : 'See what a parent sees'}</h2>
    <p class="muted small" style="margin:0 0 10px">Search a parent or a staff member and open the app exactly as they see it – their children and steps, or their menu, lists and campus. <b>Nothing you do there is saved or sent.</b></p>
    <div class="row" style="gap:8px"><input id="vq" class="grow" placeholder="Search name, mobile, child, admission no. or Employee ID" style="min-width:240px" autocomplete="off">
      <select id="vr" style="width:auto"><option value="">Everyone</option>${roles.map((r) => `<option value="${r}">${esc(ROLE_NAME[r] || r)}</option>`).join('')}</select></div>
    <div id="vcnt" class="small muted" style="margin:8px 0"></div><div class="list" id="vlist"></div></div>`;
  const draw = () => {
    const q = norm($('#vq').value), r = $('#vr').value, dq = q.replace(/\D/g, ''), words = q.split(' ').filter(Boolean);
    const hit = (p) => !q || words.every((w) => p.hay.includes(w)) || (dq.length >= 3 && dq.length === q.replace(/\s/g, '').length && String(p.mobile).includes(dq));
    const l = people.filter((p) => (!r || p.role === r) && hit(p)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 60);
    $('#vcnt').textContent = `${l.length}${l.length === 60 ? '+' : ''} shown – type to search`;
    $('#vlist').innerHTML = l.map((p) => `<div class="item"><div class="grow"><b>${esc(p.name || '(no name)')}</b> <span class="small muted">· ${esc(p.mobile)}</span><br><span class="small"><span class="pill">${esc(p.staffRole || ROLE_NAME[p.role] || p.role)}</span>${p.campus && p.campus !== 'BOTH' ? ` ${esc(campusShort(p.campus))}` : ''}${p.empId ? ` <span class="small muted">· ${esc(p.empId)}${p.desig ? ' · ' + esc(p.desig) : ''}</span>` : ''}${p.kids.length ? ` <span class="small muted">· ${esc(p.kids.join(', '))}</span>` : ''}${p.nologin ? ' <span class="small muted">no login yet</span>' : ''}${p.role !== 'parent' && p.familyId ? ' <span class="small muted">· also a parent</span>' : ''}</span></div>
      <button class="btn small" data-va="${esc(p.kind)}|${esc(p.id)}">View as</button></div>`).join('') || '<p class="muted">Nobody found.</p>';
    $$('[data-va]').forEach((b) => (b.onclick = () => { const [k, id] = b.dataset.va.split('|'); startViewAs(people.find((p) => p.kind === k && p.id === id)); }));
  };
  $('#vq').oninput = draw; $('#vr').onchange = draw; draw();
}
// View as needs the administrator's password again (valid 30 minutes)
function askAdminPassword() {
  if ((S.vaOk || 0) > Date.now()) return Promise.resolve(true);
  return new Promise((done) => {
    const u = auth.currentUser, isPin = /@users\.egs-app\.in$/.test(u.email || '');
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="mbox"><h3 style="margin:0 0 6px">Confirm it's you</h3><p class="small muted" style="margin:0 0 10px">View as shows another person's app. Enter your ${isPin ? '4-digit PIN' : 'admin password'} to continue.</p>
      <input id="vapw" type="password" ${isPin ? 'inputmode="numeric" maxlength="4"' : ''} autocomplete="current-password"><div class="err" id="vaerr"></div>
      <div class="row" style="gap:8px;margin-top:10px"><button class="btn" id="vaok">Continue</button><button class="btn ghost" id="vano">Cancel</button></div></div>`;
    document.body.appendChild(m); setTimeout(() => $('#vapw', m).focus(), 50);
    const close = (r) => { m.remove(); done(r); };
    $('#vano', m).onclick = () => close(false);
    const ok = () => busy($('#vaok', m), async () => {
      const v = $('#vapw', m).value;
      try { await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, isPin ? pwFor(v) : v)); S.vaOk = Date.now() + 30 * 60000; close(true); }
      catch (e) { $('#vaerr', m).textContent = 'That is not correct.'; }
    });
    $('#vaok', m).onclick = ok; $('#vapw', m).onkeydown = (e) => { if (e.key === 'Enter') ok(); };
  });
}
async function startViewAs(p) {
  if (!p) return;
  if (myRole() !== 'admin' && p.role !== 'parent') return toast('You can view the app as a parent only.');
  if (myRole() === 'admin' && !(await askAdminPassword())) return;
  if (p.role === 'parent') {
    if (!p.familyId) return toast('This parent is not linked to a family yet.');
    S.realProfile = S.realProfile || S.profile; S.realTab = 'viewas';
    S.viewAs = { ...p, role: 'parent' }; cacheClear(); S.preview = null;
    S.profile = { ...S.realProfile, id: p.id, name: p.name, mobile: p.mobile, role: 'parent', campus: '', staffRole: '', familyId: p.familyId };
    S.ptab = 'home'; window.scrollTo(0, 0); sessionStorage.setItem('egs_mode', 'parent');
    return viewParent();
  }
  S.realProfile = S.realProfile || S.profile; S.realTab = 'viewas';
  S.viewAs = p; cacheClear();
  S.profile = { ...S.realProfile, id: p.id, name: p.name, mobile: p.mobile, role: p.role, campus: p.campus || 'BOTH', staffRole: p.staffRole, familyId: '' };
  S.tab = ''; window.scrollTo(0, 0);
  p.role === 'teacher' ? viewTeacher() : viewAdmin();
}
function endViewAs() {
  if (!S.viewAs) return;
  sessionStorage.removeItem('egs_mode'); S.planKids = null;
  S.profile = S.realProfile; S.realProfile = null; S.viewAs = null; cacheClear();
  S.tab = S.vaBack || 'viewas'; S.vaBack = null; window.scrollTo(0, 0); viewAdmin();
}
function vaBar() {
  const p = S.viewAs; if (!p) return '';
  return `<div class="pvbar"><b>Viewing as ${esc(p.name)} – ${esc(p.staffRole || ROLE_NAME[p.role] || p.role)}${p.campus && p.campus !== 'BOTH' ? ', ' + esc(campusShort(p.campus)) : ''}.</b> You can open every page as they would; nothing you do here is saved or sent. <button class="btn small" id="vaback">← Back to my view</button></div>`;
}

// ---------- Reports page (shell) – the 13 reports themselves are in reports.js ----------
const RPT = { data: null, at: 0, k: 'summary', F: null, tbl: {} };
async function rptLoad(force) {
  if (RPT.data && !force && Date.now() - RPT.at < 5 * 60000) return RPT.data;
  const all = async (c, q) => { try { return (await getDocs(q || query(collection(db, c), limit(10000)))).docs.map((d) => ({ id: d.id, ...d.data() })); } catch (e) { return []; } };
  const c = myCampus(), byC = (col) => (c === 'BOTH' ? null : query(collection(db, col), where('campus', '==', c), limit(10000)));
  const [leads, students, enquiries, receipts, concessions, users, candidates, vacancies, papers] = await Promise.all([
    all('leads', byC('leads')), loadStudents(), myRole() === 'admin' ? all('enquiries') : Promise.resolve([]), all('receipts', byC('receipts')), all('concessions', byC('concessions')),
    all('users'), myRole() === 'admin' || myRole() === 'hr' ? all('candidates') : [], myRole() === 'admin' ? all('vacancies') : [], myRole() === 'admin' ? all('papers') : []]);
  RPT.data = { leads, students, enquiries, receipts, concessions, users, candidates, vacancies, papers }; RPT.at = Date.now();
  return RPT.data;
}
const RPT_ROLE = { admin: null, office: ['summary', 'leads', 'calls', 'funnel', 'logins', 'apps', 'slots', 'decisions', 'students', 'parents', 'fees', 'conc'], accounts: ['fees', 'conc', 'decisions', 'students', 'payroll'], calldesk: ['calls', 'leads'], hr: ['leave', 'hr', 'payroll', 'recruit', 'staff'] };
// staff reports read the leave system: from the copies Leave & HR keeps, refreshed in the background (redraws when they arrive)
function rptStaffData(k, redraw) {
  const lv = { rep: lvGet('rep'), dir: lvGet('dir'), ret: lvGet('ret'), letters: lvGet('let') };
  const need = { leave: ['rep'], hr: ['dir', 'ret'], payroll: [] }[k] || [];
  const calls = { rep: () => leaveCall('getLeaveReport', {}), dir: () => leaveCall('getStaffDirectory'), ret: () => leaveCall('getRetentionAdmin') };
  need.forEach((n) => lvFresh(n, calls[n]).then((x) => { if (RPT.k === k && JSON.stringify(x).length !== JSON.stringify(lv[n] || {}).length) redraw(); }).catch(() => {}));
  if (k === 'hr' && !lv.letters) lvLettersAll().then(() => RPT.k === k && redraw()).catch(() => {});
  if (k === 'payroll') {
    const now = new Date(Date.now() + 5.5 * 3600e3), yms = []; for (let i = 6; i >= 0; i--) yms.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
    lv.pays = yms.map((ym) => { const c = lvGet('payraw_' + ym) || lvGet('pay_' + ym); if (!c) return null; const u = new Map(); (c.lines || []).forEach((l) => u.set(String(l['Employee ID'] || l['Employee Name']), l)); const st = (c.run || {}).status; return { ym, label: (c.label || ym) + (st && st !== 'Sent' ? ` (${st})` : ''), lines: [...u.values()], dup: (c.lines || []).length - u.size }; });
    const miss = yms.filter((ym, i) => !lv.pays[i]); lv.paysLoading = miss.length > 0;
    if (miss.length && !rptStaffData.busy) { rptStaffData.busy = 1; Promise.allSettled(miss.map((ym) => lvFresh('payraw_' + ym, () => leaveCall('getPayroll', ym)))).then(() => { rptStaffData.busy = 0; if (RPT.k === 'payroll') redraw(); }); }
  }
  return lv;
}
const rptHelpers = () => ({ today: todayIso, STATUS, GRADES, DOC_LIST, feeInfo, classList, ageScore: (st) => scAgeScore(st), cshort: (c) => (c === 'STAR' ? 'Star' : c === 'SMART' ? 'Smart' : ''), target: () => 700, next: (st) => contPlan(st), roleName: (r) => ROLE_NAME[r] || r,
  sourceName: (x) => { const t = String(x || '').trim(); return /meta|facebook|insta|fb/i.test(t) ? 'Meta / Instagram ads' : /you ?tube/i.test(t) ? 'YouTube ads' : /walk/i.test(t) ? 'Walk-in' : /refer/i.test(t) ? 'Referral' : /paper/i.test(t) ? 'Paper form (₹300)' : /online|website|form/i.test(t) ? 'Online enquiry form' : /phone|call/i.test(t) ? 'Phone call' : t || 'Not recorded'; } });
async function paneReports() {
  const pane = $('#pane'); pane.innerHTML = '<p class="muted">Loading the reports…</p>';
  let D; try { D = await rptLoad(); } catch (e) { pane.innerHTML = `<p class="err">${esc(niceError(e))}</p>`; return; }
  const allowed = RPT_LIST.filter(([k]) => !RPT_ROLE[myRole()] || RPT_ROLE[myRole()].includes(k));
  if (!allowed.some(([k]) => k === RPT.k)) RPT.k = allowed[0][0];
  const t = todayIso();
  RPT.F = RPT.F || { from: addDaysIso(t, -6), to: t, campus: '', grade: '', source: '', caller: '', preset: '7' };
  const F = RPT.F, H = rptHelpers();
  const sources = [...new Set(D.leads.map((l) => H.sourceName(l.source || (l.enquiry ? 'Online form' : ''))))].sort();
  const callers = [...new Set(D.leads.map((l) => l.telecaller).filter(Boolean))].sort();
  const presets = [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['month', 'This month'], ['season', 'This season (from 1 Nov)'], ['all', 'Everything'], ['custom', 'Choose dates']];
  pane.innerHTML = `<div class="card rfil"><div class="row" style="gap:8px;align-items:center">
      <select id="rk" class="rkphone" style="width:auto">${[...new Set(allowed.map((x) => x[2]))].map((g) => `<optgroup label="${esc(g)}">${allowed.filter((x) => x[2] === g).map(([k, l]) => `<option value="${k}" ${k === RPT.k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</optgroup>`).join('')}</select>
      <select id="rp" style="width:auto">${presets.map(([k, l]) => `<option value="${k}" ${F.preset === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <span id="rdates" style="display:${F.preset === 'custom' ? 'inline-flex' : 'none'};gap:6px;align-items:center"><input type="date" id="rf" value="${F.from}" style="width:auto"> – <input type="date" id="rt" value="${F.to}" style="width:auto"></span>
      ${myCampus() === 'BOTH' ? `<select id="rc" style="width:auto"><option value="">Both campuses</option><option value="SMART" ${F.campus === 'SMART' ? 'selected' : ''}>Smart</option><option value="STAR" ${F.campus === 'STAR' ? 'selected' : ''}>Star</option></select>` : ''}
      <select id="rg" style="width:auto"><option value="">All classes</option>${GRADES.map((g) => `<option ${F.grade === g ? 'selected' : ''}>${g}</option>`).join('')}</select>
      <select id="rs" style="width:auto"><option value="">All sources</option>${sources.map((x) => `<option ${F.source === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <select id="rcl" style="width:auto"><option value="">All callers</option>${callers.map((x) => `<option ${F.caller === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <span class="grow"></span><button class="btn ghost small" id="rxl">⬇ Excel</button><button class="btn small" id="rpdf">⬇ PDF report</button><button class="btn ghost small" id="rsh">Share on WhatsApp</button><button class="btn ghost small" id="rre" title="Load the newest data">↻</button></div>
      <div class="small muted" id="rrange" style="margin-top:6px"></div></div>
    <div class="rlay"><nav class="rside">${[...new Set(allowed.map((x) => x[2]))].map((g) => `<div class="rsg">${esc(g)}</div>${allowed.filter((x) => x[2] === g).map(([k, l]) => `<button data-rk="${k}" class="${k === RPT.k ? 'on' : ''}">${esc(l)}</button>`).join('')}`).join('')}</nav><div id="rbody"></div></div>`;
  const setPreset = (p) => {
    F.preset = p; const now = todayIso();
    if (p === '7') { F.from = addDaysIso(now, -6); F.to = now; } else if (p === '30') { F.from = addDaysIso(now, -29); F.to = now; } else if (p === 'month') { F.from = now.slice(0, 8) + '01'; F.to = now; }
    else if (p === 'season') { const y = Number(now.slice(0, 4)) - (Number(now.slice(5, 7)) < 6 ? 1 : 0); F.from = `${y}-11-01`; F.to = now; } else if (p === 'all') { F.from = ''; F.to = ''; }
    $('#rdates').style.display = p === 'custom' ? 'inline-flex' : 'none';
  };
  $('#rp').onchange = () => { setPreset($('#rp').value); draw(); };
  if ($('#rf')) { $('#rf').onchange = () => { F.from = $('#rf').value; draw(); }; $('#rt').onchange = () => { F.to = $('#rt').value; draw(); }; }
  [['#rc', 'campus'], ['#rg', 'grade'], ['#rs', 'source'], ['#rcl', 'caller']].forEach(([id, key]) => { if ($(id)) $(id).onchange = () => { F[key] = $(id).value; draw(); }; });
  const pick = (k) => { RPT.k = k; RPT.tbl = {}; $$('[data-rk]').forEach((b) => b.classList.toggle('on', b.dataset.rk === k)); $('#rk').value = k; draw(); };
  $$('[data-rk]').forEach((b) => (b.onclick = () => pick(b.dataset.rk)));
  $('#rk').onchange = () => pick($('#rk').value);
  $('#rre').onclick = () => busy($('#rre'), async () => { D = await rptLoad(true); draw(); toast('Up to date.'); });
  let R = null;
  const label = () => (RPT_LIST.find((x) => x[0] === RPT.k) || [, ''])[1];
  const rangeTxt = () => (F.from || F.to ? `${F.from ? niceDay(F.from) : 'the start'} – ${F.to ? niceDay(F.to) : 'today'}` : 'All dates') + (F.campus ? ` · ${F.campus === 'STAR' ? 'Star' : 'Smart'} Campus` : myCampus() !== 'BOTH' ? ` · ${campusShort(myCampus())}` : ' · Both campuses') + (F.grade ? ` · ${F.grade}` : '') + (F.source ? ` · ${F.source}` : '') + (F.caller ? ` · caller ${F.caller}` : '');
  const draw = () => {
    const grp = (RPT_LIST.find((x) => x[0] === RPT.k) || [])[2], adm = grp === 'Admissions';
    [['#rs', adm], ['#rcl', adm], ['#rg', adm || RPT.k === 'students' || grp === 'Fees']].forEach(([id, on]) => { if ($(id)) $(id).style.display = on ? '' : 'none'; });
    if ($('#rp')) $('#rp').style.display = ['students', 'payroll', 'hr'].includes(RPT.k) ? 'none' : '';
    D.lv = RPT_STAFF.includes(RPT.k) ? rptStaffData(RPT.k, () => draw()) : null;
    R = buildReport(RPT.k, D, F, H);
    if (R.loading) { $('#rrange').textContent = label(); $('#rbody').innerHTML = `<div class="card"><p class="muted" style="margin:0">${esc(R.loading)} The leave system takes a few seconds; this page fills in by itself.</p></div>`; return; }
    $('#rrange').textContent = `${label()} · ${rangeTxt()} · data loaded ${new Date(RPT.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
    $('#rbody').innerHTML = `${R.kpis.length ? `<div class="card"><div class="rkpis">${R.kpis.map(([l, v, n, c, di]) => `<${di != null ? `button class="kpi kgo" data-dr="${di}" title="Tap to see the list"` : 'div class="kpi"'}><div class="l">${esc(l)}</div><div class="v">${di != null ? `<span class="nlink">${esc(String(v))}</span>` : esc(String(v))}</div>${n ? `<div class="d ${c === 'n' ? 'n' : ''}">${esc(String(n))}</div>` : ''}</${di != null ? 'button' : 'div'}>`).join('')}</div></div>` : ''}
      <div class="rgrid">${R.charts.map((c) => `<div class="card ${c.wide ? 'rwide' : ''}"><h2>${esc(c.title)}</h2>${c.sub ? `<p class="small muted" style="margin:0 0 8px">${esc(c.sub)}</p>` : ''}${c.html}</div>`).join('')}</div>
      ${R.table ? rptTableHtml('t1', R.table) : ''}${R.extraTable ? rptTableHtml('t2', R.extraTable) : ''}`;
    if (R.table) rptTableBind('t1', R.table, R);
    if (R.extraTable) rptTableBind('t2', R.extraTable, R);
    $$('#rbody [data-dr]').forEach((g) => (g.onclick = () => rptDrill(R, Number(g.dataset.dr))));
  };
  $('#rxl').onclick = () => { if (!R || !R.table) return toast('Nothing to download.'); const tb = [R.table, R.extraTable].filter(Boolean); downloadCsv(`EGS ${label()} ${F.from || 'all'} to ${F.to || todayIso()}.csv`, [[label(), rangeTxt()], [], ...R.kpis.map((k) => [k[0], k[1], k[2] || '']), [], ...tb.flatMap((x) => [[x.title], x.cols, ...x.rows, []])]); };
  $('#rpdf').onclick = () => rptPrint(label(), rangeTxt(), R);
  $('#rsh').onclick = () => {
    const txt = `*Elite Global School – ${label()}*\n${rangeTxt()}\n\n${R.kpis.map((k) => `• ${k[0]}: *${k[1]}*${k[2] ? ` (${k[2]})` : ''}`).join('\n')}\n\nFull report: ${appLink('tab=reports')}`;
    if (navigator.share) navigator.share({ title: label(), text: txt }).catch(() => {}); else window.open('https://wa.me/?text=' + encodeURIComponent(txt), '_blank');
  };
  draw();
}
// Full list with search, sort by any column, filter chips, pages of 50
function rptTableHtml(id, t) {
  return `<div class="card" data-key="rt-${id}"><div class="row" style="justify-content:space-between;align-items:center"><h2 style="margin:0">${esc(t.title)} <span class="pill">${t.rows.length}</span></h2><button class="btn ghost small" data-rxl="${id}">⬇ Excel</button></div>
    <div class="row" style="gap:8px;margin:8px 0;align-items:center"><input id="${id}q" placeholder="🔍 Search this list" style="max-width:280px">
    ${t.chips ? `<span class="chips" id="${id}c"><button class="chip on" data-ch="">All</button>${t.chips.values.map((v) => `<button class="chip" data-ch="${esc(v)}">${esc(v)}</button>`).join('')}</span>` : ''}</div>
    <div class="scroll"><table class="rtab" id="${id}t"></table></div><div class="row small muted" id="${id}p" style="margin-top:8px;gap:8px;align-items:center"></div></div>`;
}
// ---------- any number in the app can open the list behind it: NUM(value, title, kind, items) ----------
const PL = [];
const plTag = (row, o, k) => { row.o = o; row.k = k; row.id = o ? o.id || 'o' : ''; return row; };
function plTable(kind, a) {
  const g = (x) => (x.application || {}).grade || x.grade || ((x.children || [])[0] || {}).grade || '';
  const cs = (c) => (c === 'STAR' ? 'Star' : c === 'SMART' ? 'Smart' : '');
  if (kind === 'stu') return { cols: ['Child', 'Class', 'Campus', 'Parent', 'Mobile', 'Status'], rows: a.map((x) => plTag([x.name || '', g(x), cs((x.application || {}).campus || x.campus), x.parentName || '', x.parentMobile || x.familyId || '', stTxt(x)], x, 'stu')) };
  if (kind === 'lead') return { cols: ['Lead date', 'Parent', 'Mobile', 'Class', 'Source', 'Stage', 'Caller', 'Next call'], rows: a.map((l) => plTag([String(l.leadDate || '').slice(0, 10), l.parentName || '', l.mobile || '', g(l), l.source || '', l.stage || '', l.telecaller || '', String(l.nextCall || '').slice(0, 10)], l, 'lead')) };
  if (kind === 'call') return { cols: ['Called on', 'Caller', 'Parent', 'Mobile', 'Result'], rows: a.map(([c, l]) => plTag([String(c.at || '').slice(0, 16).replace('T', ' '), c.by || '', l.parentName || '', l.mobile || '', c.outcome || ''], l, 'lead')) };
  if (kind === 'rcpt') return { cols: ['Receipt no.', 'Date', 'Child', 'Fee', 'Amount', 'Mode'], rows: a.map((r) => [r.rno || '', String(r.at || '').slice(0, 10), r.name || '', r.feeName || r.kind || '', Number(r.amount) || 0, r.mode || '']) };
  if (kind === 'conc') return { cols: ['Child', 'Concession', 'Status', 'Asked by'], rows: a.map((c) => [c.studentName || '', c.label || '', c.status || '', (c.requestedBy || {}).name || '']) };
  return a; // already { cols, rows }
}
const NUM = (v, title, kind, items) => `<button type="button" class="nlink" data-pl="${PL.push({ title, kind, items }) - 1}" title="Tap to see the list">${v}</button>`;
function popList(title, t) {
  $$('.modal').forEach((m) => m.remove()); delete RPT.tbl.dq;
  modalBox(esc(title), `<p class="small muted" style="margin:4px 0 0">${t.rows.length} in this list${t.rows.some((r) => r.o) ? ' · tap a row to open it' : ''}</p>${rptTableHtml('dq', { title, ...t })}`, true);
  rptTableBind('dq', { title, ...t }, { drills: [] });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-pl]'); if (!b) return;
  e.preventDefault(); e.stopPropagation();
  const d = PL[Number(b.dataset.pl)]; if (d) popList(d.title, d.kind === 'raw' ? d.items : plTable(d.kind, d.items));
}, true);
// open what a report row stands for: a child, a lead, or another list
function rptOpen(R, row) {
  if (row && row.o && row.o._open) { $$('.modal').forEach((m) => m.remove()); return row.o._open(); }
  if (row && row.o) { $$('.modal').forEach((m) => m.remove()); return row.k === 'lead' ? leadDetail(row.o, () => viewAdmin()) : studentDetail(row.o); }
  if (!row || row.id == null || row.id === '') return;
  if (row.k === 'dr') return rptDrill(R, row.id);
  $$('.modal').forEach((m) => m.remove());
  if (row.k === 'stu') { const st = (RPT.data.students || []).find((x) => x.id === row.id); return st ? studentDetail(st) : toast('This child is not in the list any more.'); }
  if (row.k === 'lead') { const l = (RPT.data.leads || []).find((x) => x.id === row.id); return l ? leadDetail(l, () => paneReports()) : toast('This lead is not in the list any more.'); }
}
function rptDrill(R, i) {
  const d = R.drills[i]; if (!d) return;
  $$('.modal').forEach((m) => m.remove()); delete RPT.tbl.dq;
  const t = { title: d.title, cols: d.cols, rows: d.rows }, m = modalBox(esc(d.title), `<p class="small muted" style="margin:4px 0 0">${d.rows.length} in this list${d.rows.some((r) => r.id) ? ' · tap a row to open it' : ''}</p>${rptTableHtml('dq', t)}`, true);
  m.querySelector('.mbox > .card') && (m.querySelector('.mbox > .card').style.border = '0');
  rptTableBind('dq', t, R);
}
function rptTableBind(id, t, R) {
  const st = (RPT.tbl[id] = RPT.tbl[id] || { q: '', sort: -1, dir: 1, page: 0, chip: '' });
  const draw = () => {
    const q = st.q.toLowerCase();
    let rows = t.rows.filter((r) => (!q || r.some((c) => String(c ?? '').toLowerCase().includes(q))) && (!st.chip || String(r[t.chips.col]) === st.chip));
    if (st.sort >= 0) rows = rows.slice().sort((a, b) => { const x = a[st.sort], y = b[st.sort]; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), 'en', { numeric: true })) * st.dir; });
    const pages = Math.max(1, Math.ceil(rows.length / 50)); st.page = Math.min(st.page, pages - 1);
    const view = rows.slice(st.page * 50, st.page * 50 + 50);
    $(`#${id}t`).innerHTML = `<tr>${t.cols.map((c, i) => `<th data-s="${i}" style="cursor:pointer">${esc(c)}${st.sort === i ? (st.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr>${view.map((r, vi) => `<tr ${r.id != null && r.id !== '' ? `data-ri="${vi}" class="rgo"` : ''}>${r.map((c) => `<td>${esc(typeof c === 'number' && /amount|balance|about|₹/i.test(t.cols[r.indexOf(c)] || '') ? rInr(c) : c ?? '')}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${t.cols.length}" class="muted">Nothing matches.</td></tr>`}`;
    $(`#${id}p`).innerHTML = `Showing ${view.length} of ${rows.length}${pages > 1 ? ` · page ${st.page + 1} of ${pages} <button class="btn ghost small" data-pg="-1" ${st.page ? '' : 'disabled'}>‹</button><button class="btn ghost small" data-pg="1" ${st.page < pages - 1 ? '' : 'disabled'}>›</button>` : ''}`;
    $$(`#${id}t th`).forEach((h) => (h.onclick = () => { const i = Number(h.dataset.s); st.dir = st.sort === i ? -st.dir : 1; st.sort = i; draw(); }));
    $$(`#${id}p [data-pg]`).forEach((b) => (b.onclick = () => { st.page += Number(b.dataset.pg); draw(); }));
    if (R) $$(`#${id}t tr[data-ri]`).forEach((tr) => (tr.onclick = () => rptOpen(R, view[Number(tr.dataset.ri)])));
  };
  $(`#${id}q`).value = st.q; $(`#${id}q`).oninput = () => { st.q = $(`#${id}q`).value; st.page = 0; draw(); };
  $$(`#${id}c .chip`).forEach((c) => { c.classList.toggle('on', c.dataset.ch === st.chip); c.onclick = () => { st.chip = c.dataset.ch; st.page = 0; $$(`#${id}c .chip`).forEach((x) => x.classList.toggle('on', x === c)); draw(); }; });
  $(`[data-rxl="${id}"]`).onclick = () => downloadCsv(`EGS ${t.title}.csv`, [t.cols, ...t.rows]);
  draw();
}
function rptPrint(title, range, R) {
  const w = inAppWin(); if (!w) return toast('Please allow pop-ups for this site.');
  const tb = (t) => `<h2>${esc(t.title)} (${t.rows.length})</h2><table><tr>${t.cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>${t.rows.slice(0, 400).map((r) => `<tr>${r.map((c) => `<td>${esc(c ?? '')}</td>`).join('')}</tr>`).join('')}</table>${t.rows.length > 400 ? `<p class="m">First 400 of ${t.rows.length} rows – download Excel for all.</p>` : ''}`;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} – Elite Global School</title><style>
    body{font-family:Arial,sans-serif;color:#18203A;margin:24px;font-size:12.5px}.hd{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #24336A;padding-bottom:8px;margin-bottom:12px}
    h1{margin:0;font-size:20px;color:#24336A}h2{font-size:14.5px;color:#24336A;margin:16px 0 6px}.k{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.k div{border:1px solid #DDE2EE;border-radius:8px;padding:8px 10px}.k b{display:block;font-size:20px;color:#24336A}
    .c{display:grid;grid-template-columns:1fr 1fr;gap:10px}.c>div{border:1px solid #DDE2EE;border-radius:8px;padding:8px 10px;break-inside:avoid}.c>div.w{grid-column:1/-1}table{border-collapse:collapse;width:100%;font-size:11px}th,td{border:1px solid #DDE2EE;padding:4px 6px;text-align:left}th{background:#F1F4FA}
    .m{color:#666;font-size:11px}.bar{position:fixed;top:8px;right:8px}@media print{.bar{display:none}}.rleg span{margin-right:12px}.rleg i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:4px}</style></head><body>
    <div class="bar"><button onclick="print()">Save as PDF / Print</button></div>
    <div class="hd"><div><div class="m">Elite Global School · V.M. Yoosuf Educational &amp; Charitable Trust</div><h1>${esc(title)}</h1></div><div class="m" style="text-align:right">${esc(range)}<br>Made ${esc(fmtDate(new Date().toISOString()))}</div></div>
    <div class="k">${R.kpis.map((k) => `<div>${esc(k[0])}<b>${esc(String(k[1]))}</b><span class="m">${esc(String(k[2] || ''))}</span></div>`).join('')}</div>
    <div class="c">${R.charts.map((c) => `<div class="${c.wide ? 'w' : ''}"><h2>${esc(c.title)}</h2>${c.html}</div>`).join('')}</div>
    ${R.table ? tb(R.table) : ''}${R.extraTable ? tb(R.extraTable) : ''}</body></html>`);
  w.document.close();
}

// ---------- VP family profile (scorecard): 8 items, each 1–5. A planning aid only – never an admission test (RTE). ----------
const SC_ITEMS = [
  { k: 'distance', l: 'Distance and travel (Vice Principal)', opts: ['More than 12 km', '8–12 km', '5–8 km', '2–5 km', 'Within 2 km'] },
  { k: 'written', l: 'Written activity (child)', opts: ['Needs a lot of support', 'Needs support', 'On track', 'Good', 'Very good'] },
  { k: 'parent', l: "Parents' mindset and expectations (Vice Principal)", opts: ['Not aligned', 'Some concerns', 'Fine', 'Good', 'Very good'] },
  { k: 'well', l: "Child's well-being and behaviour at home (Vice Principal)", opts: ['Needs a lot of support', 'Needs support', 'Settled', 'Good', 'Very good'] },
  { k: 'child', l: 'Child interaction (Principal)', opts: ['Needs a lot of support', 'Needs support', 'On track', 'Good', 'Very good'] },
  { k: 'age', l: 'Age fits the class', auto: true, opts: ['Far outside', 'Outside', 'Borderline', 'Nearly', 'Fits'] },
  { k: 'income', l: 'Fee comfort (Vice Principal)', opts: ['Will struggle', 'May need a plan', 'Comfortable with a plan', 'Comfortable', 'Very comfortable'] },
  { k: 'engage', l: 'Parent engagement (Vice Principal)', opts: ['Very low', 'Low', 'Fair', 'Good', 'Very good'] },
];
// expected age (completed years on 31 May of the year the class starts)
const SC_AGE = { 'Pre-KG': 2.5, LKG: 3.5, UKG: 4.5 };
function scAgeScore(s) {
  const dob = s.dob || s.application?.dob; if (!dob) return 0;
  const g = String(s.application?.grade || s.grade || '');
  let want = SC_AGE[g]; if (want == null) { const n = parseInt(g.replace(/\D/g, ''), 10); if (!n) return 0; want = n + 5; }
  const ref = new Date('2027-05-31'), d = new Date(dob); if (isNaN(d)) return 0;
  const age = (ref - d) / (365.25 * 864e5), off = Math.abs(age - (want + 0.5));
  return off <= 0.6 ? 5 : off <= 1 ? 4 : off <= 1.5 ? 3 : off <= 2.5 ? 2 : 1;
}
function scDocsScore(s) {
  const d = s.application?.docs; if (!d) return 1;
  const req = DOC_LIST.filter((x) => x.req && !x.fx), got = req.filter((x) => d[x.k]).length;
  return Math.max(1, Math.round((got / (req.length || 1)) * 4) + 1);
}
function scAuto(s) { return { age: scAgeScore(s), docs: scDocsScore(s) }; }
function scTotal(m) { return SC_ITEMS.reduce((a, it) => a + (Number(m[it.k]) || 0), 0); }
function scBand(t, n) { if (n < SC_ITEMS.length) return 'Not finished'; return t >= 32 ? 'Strong fit' : t >= 24 ? 'Good fit' : t >= 16 ? 'Needs support' : 'Talk again'; }
function scorecardCard(s) {
  if (!['admin'].includes(S.profile.role)) return '';
  const sc = s.scorecard || {}, m = { ...scAuto(s), ...(sc.m || {}) };
  const done = SC_ITEMS.filter((it) => Number(m[it.k])).length, t = scTotal(m);
  const rows = SC_ITEMS.map((it) => `<tr><td>${esc(it.l)}${it.auto ? ' <span class="small muted">(filled by the app – change if wrong)</span>' : ''}</td><td><select data-sc="${it.k}" style="width:auto"><option value="">–</option>${it.opts.map((o, i) => `<option value="${i + 1}" ${Number(m[it.k]) === i + 1 ? 'selected' : ''}>${i + 1} · ${esc(o)}</option>`).join('')}</select></td></tr>`).join('');
  return `<div class="card" data-fold><h2>Family profile (Vice Principal) <span class="fsum">${done ? `${t} / 40 · ${scBand(t, done)}` : 'Not filled'}</span></h2>
  <p class="small muted" style="margin-top:0">For planning support and seats only. It is <b>not</b> an entrance test and does not decide admission. Only the Director/admin sees it.</p>
  <div class="scroll"><table>${rows}<tr><td><b>Total</b></td><td><b id="sctot">${t} / 40</b> <span id="scband" class="pill">${scBand(t, done)}</span></td></tr></table></div>
  <label for="scn">Notes</label><textarea id="scn" rows="2">${esc(sc.note || '')}</textarea>
  <div class="row" style="margin-top:8px"><button class="btn small" id="scsave">Save profile</button>${sc.at ? `<span class="small muted">Saved ${esc(fmtDate(sc.at))} by ${esc(sc.by || '')}</span>` : ''}</div></div>`;
}
function bindScorecard(s) {
  if (!$('#scsave')) return;
  const read = () => { const m = {}; $$('[data-sc]').forEach((x) => { if (x.value) m[x.dataset.sc] = Number(x.value); }); return m; };
  $$('[data-sc]').forEach((x) => (x.onchange = () => { const m = read(), n = Object.keys(m).length, t = scTotal(m); $('#sctot').textContent = `${t} / 40`; $('#scband').textContent = scBand(t, n); }));
  $('#scsave').onclick = () => busy($('#scsave'), async () => {
    const m = read(), t = scTotal(m), sc = { m, total: t, filled: Object.keys(m).length, band: scBand(t, Object.keys(m).length), note: $('#scn').value.trim(), at: new Date().toISOString(), by: S.profile.name || S.profile.mobile };
    try { await setDoc(doc(db, 'profiles', s.id), { ...sc, studentId: s.id, name: s.name || '', grade: s.grade || '', campus: s.campus || '' }); s.scorecard = sc; toast('Profile saved.'); $('#scsave').closest('.card').querySelector('.fsum').textContent = `${t} / 40 · ${sc.band}`; } catch (e) { toast(niceError(e)); }
  });
}
function adminAppCard(s) {
  const a = s.application;
  const fee = s.appFee;
  const line = (l, v) => (v ? `<tr><td class="muted">${l}</td><td>${esc(v)}</td></tr>` : '');
  const appHtml = a ? `<div class="scroll"><table>
    ${a.campus && (a.campus !== s.campus || (a.grade && a.grade !== s.grade)) ? `<tr><td class="muted">Applying to</td><td><b class="err" style="margin:0">${esc(campusShort(a.campus))} · ${esc(a.grade || '')}</b> (changed by parent)</td></tr>` : ''}
    ${line('Name as per Aadhaar', a.childName)}${line('Date of birth', fmtDob(a.dob))}${line('Gender', a.gender)}${line('Community', a.community)}${line('Mother tongue', a.motherTongue)}${line('Blood group', a.blood)}${a.foreign ? line('Nationality', `${a.nationality} · Passport ${a.passportNo || ''} · ${a.visaType || ''}${a.passportExpiry ? ' · valid till ' + a.passportExpiry : ''}`) : ''}${line('Aadhaar', a.foreign ? 'Foreign national – not needed' : a.aadhaar ? fmtAadhaar(a.aadhaar) : a.noAadhaar ? 'Not yet available' + (a.aadhaarEid ? ' · Enrolment ID ' + a.aadhaarEid : '') : a.aadhaar4 ? 'XXXX XXXX ' + a.aadhaar4 : '')}${line('EMIS', a.emis)}${line('PEN', a.pen)}
    ${line('Father', [a.father?.name, a.father?.mobile, a.father?.occupation].filter(Boolean).join(' · '))}${line('Mother', [a.mother?.name, a.mother?.mobile, a.mother?.occupation].filter(Boolean).join(' · '))}
    ${line('Address', a.address)}${line('Previous school', [a.prevSchool, a.prevBoard, a.prevClass].filter(Boolean).join(' · '))}${line('Languages', [a.lang2, a.lang3].filter(Boolean).join(' / '))}${line('Siblings', a.siblings)}${line('Health', [a.disability, a.illness].filter(Boolean).join(' · '))}
  </table></div>` : '<p class="muted" style="margin:0">Parent has not filled the application form yet.</p>';
  const nDocs = a && a.docs ? DOC_LIST.filter((d) => a.docs[d.k]).length : 0;
  const docsHtml = a && a.docs ? `<div class="list">${DOC_LIST.map((d) => { const m = a.docs[d.k]; return `<div class="item"><div class="grow">${esc(d.l)}</div>${m ? `<a class="btn small ghost" href="${esc(m.url)}" data-dview="${esc(s.id)}|${esc(d.k)}" target="_blank" rel="noopener">View ${esc(m.type || '')}</a>` : `<span class="pill ${d.req ? 'r' : ''}">Not uploaded</span>`}</div>`; }).join('')}</div>` : '';
  const feeHtml = fee ? `<p style="margin:8px 0 0"><span class="pill g">₹${esc(fee.amount)} paid</span> ${esc(fee.mode)} · Receipt ${esc(fee.ref || '-')} · ${esc(fmtDate(fee.at))} · by ${esc(fee.by || '')}</p>`
    : `${a?.payment?.utr ? `<div class="note" style="margin:6px 0"><b>Parent says paid by UPI:</b> UTR ${esc(a.payment.utr)} to ${esc(a.payment.upi || '')} on ${esc(fmtDate(a.payment.at))}. Check it in the bank / UPI statement, then record it below.</div>` : ''}<div class="grid2" style="margin-top:6px"><div><label for="fa">Amount</label><select id="fa"><option value="500">₹500</option><option value="300">₹300 – paper form bought earlier (nothing more due)</option></select></div><div><label for="fm">${esc(N('appFee'))} – paid by</label><select id="fm">${['Cash', 'Cheque', 'UPI', 'Card', 'Bank transfer'].map((m) => `<option ${a?.payment?.utr && m === 'UPI' ? 'selected' : ''}>${m}</option>`).join('')}</select></div>${fld('fr', 'Receipt / cheque / UTR / paper form no.', a?.payment?.utr || '')}</div><button class="btn small" id="fpay" style="margin-top:10px">${a?.payment?.utr ? 'UTR checked – record the payment' : 'Record the payment'}</button>`;
  return `<div class="card" data-fold="${fee ? '' : 'open'}"><h2>${esc(N('appFee'))} <span class="fsum">${fee ? `₹${esc(fee.amount)} paid · ${esc(fee.mode)}` : 'Not paid yet'}</span></h2>${feeHtml}</div>
  <div class="card" data-fold><h2>Application details <span class="fsum">${a && s.appSubmitted ? 'Submitted' : a ? 'Draft' : 'Not filled'}</span></h2>
    ${a ? `<div class="row" style="margin:0 0 10px"><button class="btn ghost small" id="pprint">Print application</button>${s.appSubmitted ? ` <button class="btn ghost small" id="unlock">${s.appUnlocked ? 'Lock again' : 'Let parent edit'}</button>` : ''}</div>` : ''}${appHtml}</div>
  ${a && a.docs ? `<div class="card" data-fold><h2>Documents <span class="fsum">${nDocs} of ${DOC_LIST.length} uploaded</span></h2>${docsHtml}</div>` : ''}`;
}
function bindAdminApp(s) {
  if ($('#pprint')) $('#pprint').onclick = () => printApplication(s);
  if ($('#unlock')) $('#unlock').onclick = () => busy($('#unlock'), async () => {
    const on = !s.appUnlocked;
    try { await updateDoc(doc(db, 'students', s.id), { appUnlocked: on, history: arrayUnion(historyEntry(on ? 'Application form opened for the parent to correct' : 'Application form locked again')) }); toast(on ? 'The parent can now correct the form.' : 'Locked.'); const f = await getDoc(doc(db, 'students', s.id)); studentDetail({ id: s.id, ...f.data() }); } catch (e) { toast(niceError(e)); }
  });
  const b = $('#fpay');
  if (!b) return;
  b.onclick = () => busy(b, async () => {
    try {
      const amt = Number($('#fa')?.value || 500);
      const fee = { amount: amt, mode: $('#fm').value, ref: $('#fr').value.trim(), at: new Date().toISOString(), by: S.profile.name || S.profile.mobile, ...(amt === 300 ? { paperForm: true, note: 'Paper application form bought for ₹300 (old fee) – nothing more due' } : {}) };
      // the status moves on only when the application form itself is submitted; a parent who paid first still fills the form (no payment step)
      await recordPayment(s, 'app', fee, s.status === 'Enquiry' && s.appSubmitted ? { status: 'Application submitted' } : {});
      try { await giveAppSlNo(s); } catch (e) { console.warn('SL. No.: ' + e.message); }
      toast('Payment recorded.'); notifyWA('paid', { studentId: s.id, kind: 'app' });
      const fresh = await getDoc(doc(db, 'students', s.id));
      studentDetail({ id: s.id, ...fresh.data() });
    } catch (e) { toast(niceError(e)); }
  });
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); window.__inst = e; $$('#inst').forEach((b) => (b.style.display = '')); });
window.addEventListener('appinstalled', () => { window.__inst = null; $$('#inst').forEach((b) => b.remove()); toast('Installed. Open "Elite Global" from your home screen.'); });
try { fcmSupported().then((ok) => ok && onMessage(getMessaging(fb), (m) => { const d = m.data || {}; toast(`${d.title || 'Elite Global School'}: ${d.body || ''}`); })).catch(() => {}); } catch (e) {}
window.addEventListener('offline', () => toast('You are offline. Changes need the internet.'));

// ---------- Long dropdowns: a "Type to find…" box above any list with 15 or more choices ----------
const SS_MIN = 15;
function ssEnhance(sel) {
  if (sel.dataset.nosearch != null || sel.multiple) return;
  const n = sel.options.length;
  let box = sel.__ss;
  if (box) { box.inp.style.display = n < SS_MIN ? 'none' : ''; return; }
  if (n < SS_MIN) return;
  const wrap = document.createElement('div'); wrap.className = 'ssw';
  const inp = document.createElement('input'); inp.type = 'search'; inp.className = 'ssq'; inp.placeholder = 'Type to find…'; inp.autocomplete = 'off'; inp.setAttribute('aria-label', 'Search the list');
  const list = document.createElement('div'); list.className = 'ssl'; list.setAttribute('role', 'listbox');
  if (sel.style.width === 'auto' || getComputedStyle(sel.parentNode).display.includes('flex')) wrap.classList.add('ssin');
  sel.parentNode.insertBefore(wrap, sel); wrap.append(inp, list, sel);
  sel.__ss = { wrap, inp };
  let hits = [], cur = 0;
  const pick = (o) => { sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); sel.dispatchEvent(new Event('input', { bubbles: true })); inp.value = ''; list.style.display = 'none'; inp.blur(); };
  const draw = () => {
    const words = inp.value.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) { list.style.display = 'none'; return; }
    hits = [...sel.options].filter((o) => !o.disabled && words.every((w) => (o.text + ' ' + (o.parentNode.label || '')).toLowerCase().includes(w))).slice(0, 60);
    cur = 0;
    list.innerHTML = hits.length ? hits.map((o, i) => `<div class="ssi${i === 0 ? ' on' : ''}" data-i="${i}">${esc(o.text)}${o.parentNode.label ? ` <span class="muted small">${esc(o.parentNode.label)}</span>` : ''}</div>`).join('') : '<div class="ssi muted">Nothing matches</div>';
    list.style.display = 'block';
  };
  inp.addEventListener('input', draw);
  inp.addEventListener('focus', draw);
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!hits.length) return; cur = (cur + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; list.querySelectorAll('.ssi').forEach((d, i) => d.classList.toggle('on', i === cur)); list.children[cur]?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter') { e.preventDefault(); if (hits[cur]) pick(hits[cur]); }
    else if (e.key === 'Escape') { inp.value = ''; list.style.display = 'none'; }
  });
  list.addEventListener('mousedown', (e) => { const d = e.target.closest('[data-i]'); if (d) { e.preventDefault(); pick(hits[Number(d.dataset.i)]); } });
  inp.addEventListener('blur', () => setTimeout(() => (list.style.display = 'none'), 150));
}
let ssQueued = false;
function ssScan() { ssQueued = false; document.querySelectorAll('select').forEach(ssEnhance); }
new MutationObserver(() => { if (!ssQueued) { ssQueued = true; requestAnimationFrame(ssScan); } }).observe(document.body, { childList: true, subtree: true });
ssScan();

// ---------- New version check: when the app comes back to the screen (and every 15 min), compare with the server ----------
(() => {
  const mine = (document.querySelector('script[src*="app.js"]')?.getAttribute('src') || '').split('v=')[1] || '';
  if (!mine) return;
  let shown = false, last = 0;
  const check = async () => {
    if (shown || Date.now() - last < 60000) return; last = Date.now();
    try {
      const html = await (await fetch('index.html?chk=' + Date.now(), { cache: 'no-store' })).text();
      const now = (/app\.js\?v=(\d+)/.exec(html) || [])[1];
      if (!now || now === mine) return;
      shown = true;
      const bar = document.createElement('div'); bar.className = 'newver';
      bar.innerHTML = '<span>A newer version of the app is ready.</span><button class="btn small" id="nvgo">Refresh now</button>';
      document.body.appendChild(bar);
      bar.querySelector('#nvgo').onclick = () => location.reload();
    } catch (e) { /* offline – try later */ }
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  window.addEventListener('focus', check);
  setInterval(check, 15 * 60000);
})();
