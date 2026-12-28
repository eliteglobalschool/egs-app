// ---------- Reports: 13 reports, one set of filters, charts, a full searchable list, Excel / PDF / WhatsApp ----------
// Pure helpers + report builders. main.js supplies the data loader and the shell (paneReports).
export const RPT_LIST = [
  ['summary', 'Weekly summary', 'Admissions'], ['leads', 'Leads & marketing', 'Admissions'], ['calls', 'Call desk', 'Admissions'], ['funnel', 'Conversion funnel', 'Admissions'], ['logins', 'Enquiries & logins', 'Admissions'],
  ['apps', 'Applications', 'Admissions'], ['slots', 'Interaction Slots', 'Admissions'], ['decisions', 'Admission decisions', 'Admissions'],
  ['students', 'Students', 'Students'], ['parents', 'Parent activity', 'Students'],
  ['fees', 'Fees & payments', 'Fees'], ['conc', 'Concessions', 'Fees'],
  ['leave', 'Staff leave', 'Staff'], ['hr', 'HR', 'Staff'], ['payroll', 'Payroll', 'Staff'], ['recruit', 'Recruitment', 'Staff'], ['staff', 'Staff app logins', 'Staff'],
];
export const RPT_STAFF = ['leave', 'hr', 'payroll'];
const NAVY = '#24336A', BLUE = '#257de0', ORANGE = '#f47230', GREEN = '#008a17', YEL = '#f2a600', RED = '#c0392b', GRID = '#E6E9F0', MUT = '#666';
const e = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const inr = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
const short = (n) => (n >= 1e5 ? '₹' + (n / 1e5).toFixed(n >= 1e6 ? 1 : 2).replace(/\.?0+$/, '') + 'L' : inr(n));
const pct = (a, b) => (b ? Math.round((100 * a) / b) + '%' : '–');
// IST calendar day of any stored date (ISO in UTC, "yyyy-mm-dd hh:mm", Firestore timestamp)
export function dayOf(v) {
  if (!v) return '';
  if (v.toDate) v = v.toDate();
  if (v instanceof Date) return new Date(v.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/.test(s)) return new Date(new Date(s).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
  return s.slice(0, 10);
}
const addD = (iso, n) => new Date(new Date(iso + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
const dmyS = (iso) => { if (!iso) return ''; const d = new Date(iso + 'T12:00:00Z'); return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }); };
const weekStart = (iso) => { const d = new Date(iso + 'T12:00:00Z'), w = (d.getUTCDay() + 6) % 7; return addD(iso, -w); };

// ---- charts (SVG): one hue for magnitude, blue / orange / aqua when two or three things are compared (colour-blind checked);
// rounded bar ends, value labels, a hover note on every mark, tap a bar to open its list ----
const TXT = '#1B2333', SEC = '#5E6782', AQUA = '#00b894';
const ttl = (t) => `<title>${e(t)}</title>`;
export function hbars(rows, o = {}) {
  rows = rows.filter((r) => r);
  if (!rows.length) return '<p class="muted small">No data for these filters.</p>';
  const w = o.w || 640, lw = o.lw || 180, RH = 30, BH = 14, maxv = Math.max(1, ...rows.map((r) => r[1])), reserve = rows.some((r) => r[2]) ? 200 : 70, h = rows.length * RH + 4, fmt = o.fmt || ((v) => Number(v).toLocaleString('en-IN')), col = o.color || BLUE;
  return `<svg class="rch" viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px" role="img">${rows.map(([l, v, sub], i) => {
    const y = i * RH + 4, bw = Math.max(v ? 3 : 0, ((w - lw - reserve) * v) / maxv), di = rows[i][3], cy = y + RH / 2;
    return `${di != null ? `<g data-dr="${di}" class="rgo"><rect x="0" y="${y}" width="${w}" height="${RH}" fill="transparent"/>` : '<g>'}${ttl(`${l}: ${fmt(v)}${sub ? ' · ' + sub : ''}`)}
      <text x="${lw - 10}" y="${cy + 4}" text-anchor="end" font-size="12.5" fill="${di != null ? '#1f4fa0' : SEC}"${di != null ? ' text-decoration="underline"' : ''}>${e(String(l).slice(0, 30))}</text>
      <rect class="rbar" x="${lw}" y="${cy - BH / 2}" width="${bw.toFixed(1)}" height="${BH}" rx="4" fill="${col}"/>
      <text x="${(lw + bw + 8).toFixed(1)}" y="${cy + 4}" font-size="12.5" font-weight="700" fill="${TXT}">${e(fmt(v))}${sub ? `<tspan font-weight="400" fill="${SEC}" dx="8">${e(sub)}</tspan>` : ''}</text></g>`;
  }).join('')}</svg>`;
}
export function cols(rows, o = {}) {
  if (!rows.length) return '<p class="muted small">No data for these filters.</p>';
  const w = o.w || 600, h = 210, T = 22, B = 34, slot = (w - 20) / rows.length, bw = Math.min(46, slot - 12), maxv = Math.max(1, ...rows.map((r) => r[1])), fmt = o.fmt || ((v) => Number(v).toLocaleString('en-IN')), col = o.color || BLUE, ph = h - T - B;
  let g = `<line x1="10" x2="${w - 10}" y1="${h - B}" y2="${h - B}" stroke="${GRID}"/>`;
  rows.forEach(([l, v, di], i) => {
    const x = 10 + i * slot + (slot - bw) / 2, bh = Math.max(v ? 3 : 0, (ph * v) / maxv), y0 = h - B, r = Math.min(4, bh);
    const path = bh ? `M${x},${y0} V${y0 - bh + r} Q${x},${y0 - bh} ${x + r},${y0 - bh} H${x + bw - r} Q${x + bw},${y0 - bh} ${x + bw},${y0 - bh + r} V${y0} Z` : '';
    g += `${di != null ? `<g data-dr="${di}" class="rgo"><rect x="${x - 6}" y="0" width="${bw + 12}" height="${h}" fill="transparent"/>` : '<g>'}${ttl(`${l}: ${fmt(v)}`)}${path ? `<path class="rbar" d="${path}" fill="${col}"/>` : ''}
      ${v ? `<text x="${(x + bw / 2).toFixed(1)}" y="${(y0 - bh - 6).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="700" fill="${TXT}">${e(fmt(v))}</text>` : ''}
      <text x="${(x + bw / 2).toFixed(1)}" y="${h - 14}" text-anchor="middle" font-size="11.5" fill="${SEC}">${e(String(l).slice(0, 10))}</text></g>`;
  });
  return `<svg class="rch" viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px" role="img">${g}</svg>`;
}
export function lines(labels, series, o = {}) {
  if (labels.length < 2) return '<p class="muted small">Choose a longer date range to see a trend.</p>';
  const w = o.w || 600, h = 230, L = 44, R = series.length > 1 ? 130 : 70, T = series.length > 1 ? 30 : 14, B = 30, fmt = o.fmt || ((v) => (v >= 1e5 ? (v / 1e5).toFixed(1).replace(/\.0$/, '') + 'L' : Number(v).toLocaleString('en-IN')));
  const mx0 = Math.max(1, ...series.flatMap((s) => s[1])), raw = mx0 / 4, mag = Math.pow(10, Math.floor(Math.log10(raw || 1))), step = Math.max(mx0 < 4 ? 1 : 0.0001, [1, 2, 5, 10].map((m) => m * mag).find((x) => x >= raw)), mx = Math.ceil(mx0 / step) * step;
  const X = (i) => L + (i * (w - L - R)) / (labels.length - 1), Y = (v) => T + (h - T - B) * (1 - v / mx);
  let g = '';
  if (series.length > 1) g += series.map(([n, , c], i) => `<g transform="translate(${L + i * 150},12)"><rect width="12" height="4" y="-3" rx="2" fill="${c}"/><text x="18" y="2" font-size="12" fill="${SEC}">${e(n)}</text></g>`).join('');
  for (let t = 0; t <= mx + 1e-9; t += step) g += `<line x1="${L}" x2="${w - R}" y1="${Y(t).toFixed(1)}" y2="${Y(t).toFixed(1)}" stroke="${GRID}" ${t ? 'stroke-dasharray="3 3"' : ''}/><text x="${L - 6}" y="${(Y(t) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="${SEC}">${e(fmt(Math.round(t * 100) / 100))}</text>`;
  const every = Math.ceil(labels.length / 7);
  labels.forEach((lb, i) => { if (i % every === 0 || i === labels.length - 1) g += `<text x="${X(i).toFixed(1)}" y="${h - 8}" text-anchor="middle" font-size="11" fill="${SEC}">${e(lb)}</text>`; });
  series.forEach(([name, v, c], si) => {
    const pts = v.map((x, i) => `${X(i).toFixed(1)},${Y(x).toFixed(1)}`).join(' ');
    if (series.length === 1) g += `<polygon points="${X(0).toFixed(1)},${Y(0)} ${pts} ${X(v.length - 1).toFixed(1)},${Y(0)}" fill="${c}" opacity=".08"/>`;
    g += `<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    v.forEach((x, i) => { g += `<g class="rpt"><circle cx="${X(i).toFixed(1)}" cy="${Y(x).toFixed(1)}" r="10" fill="transparent"/><circle class="rdot" cx="${X(i).toFixed(1)}" cy="${Y(x).toFixed(1)}" r="4" fill="${c}" stroke="#fff" stroke-width="2"/>${ttl(`${labels[i]} – ${name}: ${fmt(x)}`)}</g>`; });
    const lx = v.length - 1; g += `<circle cx="${X(lx).toFixed(1)}" cy="${Y(v[lx]).toFixed(1)}" r="4" fill="${c}" stroke="#fff" stroke-width="2"/><text x="${(X(lx) + 9).toFixed(1)}" y="${(Y(v[lx]) + 4 + si * 2).toFixed(1)}" font-size="12" font-weight="700" fill="${TXT}">${e(fmt(v[lx]))}${series.length > 1 ? `<tspan font-weight="400" fill="${SEC}"> ${e(name)}</tspan>` : ''}</text>`;
  });
  return `<svg class="rch" viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px" role="img">${g}</svg>`;
}
// filled against a limit (seats, places): one bar per row, the limit as a light track
export function meters(rows, o = {}) {
  rows = rows.filter(Boolean); if (!rows.length) return '<p class="muted small">No data for these filters.</p>';
  return `<div class="rmet">${rows.map(([l, v, max, di]) => { const p = max ? Math.min(100, Math.round((100 * v) / max)) : 0; return `<div class="rm ${di != null ? 'rgo' : ''}" ${di != null ? `data-dr="${di}"` : ''} title="${e(`${l}: ${v} of ${max}`)}"><span class="rml">${e(l)}</span><span class="rmt"><i style="width:${p}%;background:${p >= 100 ? '#008a17' : o.color || BLUE}"></i></span><span class="rmv"><b>${v}</b> / ${max} <small>${p}%</small></span></div>`; }).join('')}</div>`;
}
export function split(parts) {
  const tot = parts.reduce((a, p) => a + p[1], 0); if (!tot) return '<p class="muted small">No data for these filters.</p>';
  let x = 0; const w = 600;
  return `<svg viewBox="0 0 ${w} 30" width="100%" style="max-width:${w}px">${parts.filter((p) => p[1]).map(([l, v, c]) => { const bw = (w * v) / tot, r = `<rect x="${(x + 1).toFixed(0)}" y="4" width="${Math.max(2, bw - 2).toFixed(0)}" height="22" rx="4" fill="${c}"><title>${e(l)}: ${v}</title></rect>`; x += bw; return r; }).join('')}</svg>
    <div class="rleg">${parts.map(([l, v, c]) => `<span><i style="background:${c}"></i>${e(l)} <b>${v}</b></span>`).join('')}</div>`;
}
// what a child's status means for 2027–28: current students are not "Enrolment Confirmed" for next year until they answer
export function stTxt(s) {
  if (!s) return '';
  if (s.existing && s.status !== 'Withdrawn') { const c = (s.cont2728 || {}).choice; return c === 'continue' ? 'Current student · continuing in 2027–28' : c === 'discontinue' ? 'Current student · moving on' : c === 'talk' ? 'Current student · asked us to call' : 'Current student · 2027–28 not answered'; }
  return s.status || 'Enquiry';
}
const countBy = (arr, f) => { const m = {}; arr.forEach((x) => { const k = f(x); if (k !== undefined && k !== null && k !== '') m[k] = (m[k] || 0) + 1; }); return m; };
const sortedRows = (m, n = 12) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n);

// ---- the filters applied to every list ----
export function filtered(D, F, helpers) {
  const inR = (d) => d && (!F.from || d >= F.from) && (!F.to || d <= F.to);
  const campOf = (x) => { const c = (x.application && x.application.campus) || x.campus; return c === 'STAR' ? 'STAR' : c === 'SMART' ? 'SMART' : ''; };
  const gradeOf = (x) => (x.application && x.application.grade) || x.grade || ((x.children || [])[0] || {}).grade || '';
  const okC = (x) => !F.campus || campOf(x) === F.campus;
  const okG = (x) => !F.grade || gradeOf(x) === F.grade || (x.children || []).some((k) => k.grade === F.grade);
  const leadDay = (l) => dayOf(l.leadDate || l.created);
  const srcOf = (l) => helpers.sourceName(l.source || (l.enquiry ? 'Online form' : '') || 'Not recorded');
  const leadsAll = D.leads.filter((l) => okC(l) && okG(l) && (!F.source || srcOf(l) === F.source) && (!F.caller || l.telecaller === F.caller));
  return { inR, campOf, gradeOf, okC, okG, leadDay, srcOf, leadsAll, leads: leadsAll.filter((l) => inR(leadDay(l))), studs: D.students.filter((s) => okC(s) && okG(s)), rcpts: D.receipts.filter((r) => okC(r) && okG(r)) };
}

// Each builder returns { kpis:[[label,value,note,cls]], charts:[{title,sub,html,wide}], table:{title,cols,rows,chips?} }
export function buildReport(k, D, F, H) {
  const X = filtered(D, F, H), { inR, leads, leadsAll, studs, rcpts, campOf, gradeOf, srcOf, leadDay } = X;
  const today = H.today();
  const stIdx = (s) => H.STATUS.indexOf(s.status || 'Enquiry');
  const appIn = studs.filter((s) => inR(dayOf(s.appSubmittedAt)));
  const paidIn = studs.filter((s) => s.appFee && inR(dayOf(s.appFee.at)));
  const slotPast = (s) => s.slot && s.slot.date < today;
  const attended = studs.filter((s) => stIdx(s) >= 3 && s.slot && inR(s.slot.date));
  const nw = studs.filter((s) => !s.existing);   // new admissions only – current students carry their old status
  const offeredIn = nw.filter((s) => s.offeredAt && inR(dayOf(s.offeredAt)));
  const confirmedAll = nw.filter((s) => s.status === 'Enrolment Confirmed');
  const confirmedIn = confirmedAll.filter((s) => inR(dayOf(s.confirmedAt || s.updated || s.offeredAt)) || !F.from);
  const money = rcpts.filter((r) => !r.void && inR(dayOf(r.at)));
  const sum = (a) => a.reduce((x, r) => x + (Number(r.amount) || 0), 0);
  const famLogin = new Set(D.users.filter((u) => u.role === 'parent').map((u) => u.familyId));
  const funnelOf = (Ls) => {
    const mob = new Set(Ls.map((l) => l.mobile));
    const S2 = nw.filter((s) => mob.has(s.familyId) || mob.has(s.parentMobile));
    const st = [S2.filter((s) => s.appSubmitted), S2.filter((s) => s.appFee), S2.filter((s) => stIdx(s) >= 3), S2.filter((s) => stIdx(s) >= 6), S2.filter((s) => s.status === 'Enrolment Confirmed')];
    for (let j = st.length - 2; j >= 0; j--) st[j] = [...new Set([...st[j], ...st[j + 1]])];
    const appFam = new Set(st[0].map((s) => s.familyId || s.parentMobile));
    const ld = [Ls, Ls.filter((l) => (l.calls || []).some((c) => c && !/not answered/i.test(c.outcome || '')) || l.enquiry), Ls.filter((l) => ['Form sent', 'Enquiry', 'Applied', 'Admitted'].includes(l.stage) || l.enquiry || l.appLogin), Ls.filter((l) => l.enquiry || l.stage === 'Enquiry' || l.appLogin), Ls.filter((l) => l.appLogin || famLogin.has(l.mobile) || appFam.has(l.mobile))];
    // anyone who reached a later step also passed the earlier ones (a family that applied was certainly interested)
    for (let j = ld.length - 2; j >= 1; j--) ld[j] = [...new Set([...ld[j], ...ld[j + 1]])];
    const names = ['Leads + online enquiries', 'Reached on the phone', 'Interested', 'Enquiry form filled', 'App login given', 'Application submitted', '₹500 paid', 'Slot attended', 'Admission offered', 'Enrolment confirmed'];
    return names.map((n, i) => (i < 5 ? [n, ld[i].length, ld[i], 'lead'] : [n, st[i - 5].length, st[i - 5], 'stu']));
  };
  const funnelRows = (f) => f.map((r, i) => [r[0], r[1], i ? pct(r[1], f[i - 1][1]) + ' of previous' : '', dr(r[0], r[3], r[2])]);
  // weekly buckets over the filter range (or the last 8 weeks)
  const to = F.to || today, from = F.from && F.from <= addD(to, -21) ? F.from : addD(to, -55);   // trends: at least 8 weeks
  const wks = []; for (let w = weekStart(from); w <= to; w = addD(w, 7)) wks.push(w);
  const perWeek = (arr, dayf) => wks.map((w) => arr.filter((x) => { const d = dayf(x); return d >= w && d < addD(w, 7); }).length);
  const out = { kpis: [], charts: [], table: null, drills: [] };
  // every number opens its list; a row opens the child (k:'stu') or the lead (k:'lead')
  const tag = (row, id, kk) => { row.id = id; row.k = kk; return row; };
  const L = {
    stu: (a) => ({ cols: ['Child', 'Class', 'Campus', 'Parent', 'Mobile', 'Status'], rows: a.map((x) => tag([x.name || '', gradeOf(x), H.cshort(campOf(x)), x.parentName || '', x.parentMobile || x.familyId || '', stTxt(x)], x.id, 'stu')) }),
    lead: (a) => ({ cols: ['Lead date', 'Parent', 'Mobile', 'Class', 'Source', 'Stage', 'Caller', 'Calls', 'Next call'], rows: a.map((l) => tag([leadDay(l), l.parentName || '', l.mobile || '', ((l.children || [])[0] || {}).grade || '', srcOf(l), l.stage || '', l.telecaller || '', (l.calls || []).length, dayOf(l.nextCall)], l.id, 'lead')) }),
    call: (a) => ({ cols: ['Called on', 'Caller', 'Parent', 'Mobile', 'Result', 'Note'], rows: a.map((c) => tag([String(c.at || '').slice(0, 16).replace('T', ' '), c.by || '', c.lead.parentName || '', c.lead.mobile || '', c.outcome || '', c.note || ''], c.lead.id, 'lead')) }),
    rcpt: (a) => ({ cols: ['Receipt no.', 'Date', 'Child', 'Fee', 'Amount', 'Mode', 'Received by'], rows: a.map((r) => tag([r.rno || '', dayOf(r.at), r.name || '', r.feeName || r.kind || '', Number(r.amount) || 0, r.mode || '', r.receivedBy || r.by || ''], r.studentId, 'stu')) }),
    conc: (a) => ({ cols: ['Asked on', 'Child', 'Concession', 'Status', 'Decided by'], rows: a.map((c) => tag([dayOf(c.requestedAt), c.studentName || '', c.label || '', c.status || '', c.decidedBy || ''], c.studentId, 'stu')) }),
    raw: (x) => x,
    user: (a) => ({ cols: ['Name', 'Role', 'Post', 'Campus', 'Mobile'], rows: a.map((u) => [u.name || '', H.roleName(u.role), u.staffRole || '', H.cshort(u.campus), u.mobile || '']) }),
    cand: (a) => ({ cols: ['Name', 'Post', 'Mobile', 'Status'], rows: a.map((c) => [c.name || '', c.position || c.post || '', c.mobile || '', c.status || '']) }),
  };
  const dr = (title, kind, items) => out.drills.push({ title, ...L[kind](items) }) - 1;
  const K = (label, value, note, cls, title, kind, items) => [label, value, note || '', cls || '', kind ? dr(title || label, kind, items) : null];
  const T = (title, cols, rows, chips) => (out.table = { title, cols, rows, chips });

  if (k === 'summary') {
    out.kpis = [K('Leads', leads.length, '', '', 'Leads in this period', 'lead', leads), K('Applications', appIn.length, '', '', 'Applications submitted', 'stu', appIn), K('₹500 paid', paidIn.length, pct(paidIn.length, appIn.length) + ' of applications', '', '₹500 paid', 'stu', paidIn), K('Slots attended', attended.length, `${studs.filter((s) => s.status === 'Slot booked' && slotPast(s) && inR(s.slot.date)).length} not marked / did not come`, '', 'Slots attended', 'stu', attended), K('Confirmed', confirmedAll.length, 'new admissions, in total', '', 'Enrolment confirmed (new admissions)', 'stu', confirmedAll), K('Collected', short(sum(money)), money.length + ' receipts', '', 'Receipts in this period', 'rcpt', money)];
    const f = funnelOf(leads.length || F.from ? leads : leadsAll);
    out.charts.push({ title: 'Conversion funnel', sub: 'Each step and how many moved on to the next one', html: hbars(funnelRows(f), { w: 640, lw: 200 }) });
    out.charts.push({ title: 'Leads and applications per week', sub: 'Week starting', html: lines(wks.map(dmyS), [['leads', perWeek(leadsAll, leadDay), BLUE], ['applications', perWeek(studs, (s) => dayOf(s.appSubmittedAt)), ORANGE]]) });
    const bySrc = countBy(leads, srcOf);
    out.charts.push({ title: 'Where the leads came from', sub: 'Leads by source in this period', html: hbars(sortedRows(bySrc).map(([s, n]) => [s, n, '', dr('Leads from ' + s, 'lead', leads.filter((l) => srcOf(l) === s))]), { color: BLUE, lw: 170 }) });
    const nd = (t, kind, a, where) => tag([t, a.length, where], dr(t, kind, a), 'dr');
    const need = [nd('Enquiries with no app login yet', 'lead', D.leads.filter((l) => l.stage === 'Enquiry' && !l.appLogin && X.okC(l)), 'Follow-up → 1b'),
      nd('₹500 paid but no slot booked', 'stu', nw.filter((s) => s.appFee && s.status === 'Application submitted' && !s.slot), 'Interaction Slots'),
      nd('Slots in the past still "booked" (did not come?)', 'stu', nw.filter((s) => s.status === 'Slot booked' && slotPast(s)), 'Interaction Slots'),
      nd('Concessions waiting for approval', 'conc', D.concessions.filter((c) => c.status === 'pending' && X.okC(c)), 'Concessions'),
      nd('Balance fees overdue', 'stu', nw.filter((s) => s.status === 'Admission Offered' && H.feeInfo(s).balance > 0 && H.feeInfo(s).due < today), 'Payments')];
    T('Needs attention', ['What', 'How many', 'Where'], need);
  }
  if (k === 'leads') {
    const conf = (Ls) => { const mob = new Set(Ls.map((l) => l.mobile)); return studs.filter((s) => s.status === 'Enrolment Confirmed' && (mob.has(s.familyId) || mob.has(s.parentMobile))).length; };
    const bySrc = {}; leads.forEach((l) => { (bySrc[srcOf(l)] = bySrc[srcOf(l)] || []).push(l); });
    const srcRows = Object.entries(bySrc).sort((a, b) => b[1].length - a[1].length);
    const lInt = leads.filter((l) => ['Form sent', 'Enquiry', 'Applied', 'Admitted'].includes(l.stage) || l.appLogin), lLost = leads.filter((l) => l.stage === 'Lost'), lJunk = leads.filter((l) => l.stage === 'Junk');
    out.kpis = [K('Leads', leads.length, '', '', 'Leads in this period', 'lead', leads), K('Sources', srcRows.length, '', '', 'Sources', 'raw', { cols: ['Source', 'Leads'], rows: srcRows.map(([x, Ls]) => tag([x, Ls.length], dr('Leads from ' + x, 'lead', Ls), 'dr')) }), K('Top source', srcRows[0] ? srcRows[0][0] : '–', srcRows[0] ? srcRows[0][1].length + ' leads' : '', '', srcRows[0] ? 'Leads from ' + srcRows[0][0] : '', srcRows[0] ? 'lead' : '', srcRows[0] ? srcRows[0][1] : []), K('Interested', lInt.length, '', '', 'Interested leads', 'lead', lInt), K('Lost / not interested', lLost.length, '', '', 'Lost / not interested', 'lead', lLost), K('Wrong numbers', lJunk.length, '', '', 'Wrong numbers', 'lead', lJunk)];
    out.charts.push({ title: 'Leads by source', sub: 'with confirmed admissions and conversion', html: hbars(srcRows.map(([s, Ls]) => { const c = conf(Ls); return [s, Ls.length, `${c} confirmed · ${pct(c, Ls.length)}`, dr('Leads from ' + s, 'lead', Ls)]; }), { color: BLUE, lw: 170, w: 720 }) });
    out.charts.push({ title: 'Leads per week', sub: 'Week starting', html: lines(wks.map(dmyS), [['leads', perWeek(leadsAll, leadDay), BLUE]]) });
    out.charts.push({ title: 'Class asked for', sub: 'first child of each lead', html: cols(H.GRADES.map((g) => { const x = leads.filter((l) => ((l.children || [])[0] || {}).grade === g); return [g.replace('Grade ', 'Gr '), x.length, x.length ? dr('Leads for ' + g, 'lead', x) : null]; }).filter((r) => r[1])) });
    out.charts.push({ title: 'Top areas', sub: 'where families live (as typed)', html: (() => { const ar = (l) => String(l.area || '').trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 30); return hbars(sortedRows(countBy(leads, ar), 12).map(([x, n]) => [x, n, '', dr('Leads from ' + x, 'lead', leads.filter((l) => ar(l) === x))]), { lw: 200 }); })() });
    T('All leads in this period', ['Date', 'Lead no.', 'Parent', 'Mobile', 'Source', 'Campus', 'Class', 'Area', 'Stage', 'Caller', 'Calls'], leads.map((l) => tag([leadDay(l), l.leadNo || '', l.parentName || '', l.mobile || '', srcOf(l), H.cshort(campOf(l)), ((l.children || [])[0] || {}).grade || '', l.area || '', l.stage || '', l.telecaller || '', (l.calls || []).length], l.id, 'lead')));
  }
  if (k === 'calls') {
    const calls = []; leadsAll.forEach((l) => (l.calls || []).forEach((c) => { if (c && inR(dayOf(c.at))) calls.push({ ...c, lead: l }); }));
    const by = {}; calls.forEach((c) => { const b = (by[c.by || '?'] = by[c.by || '?'] || { n: 0, reached: 0, int: 0, lost: 0, na: 0 }); b.n++; if (/not answered/i.test(c.outcome || '')) b.na++; else b.reached++; if (/^Interested/.test(c.outcome || '')) b.int++; if (/Not interested|Out of area|another school|Fees too high/i.test(c.outcome || '')) b.lost++; });
    const resp = {}; leads.forEach((l) => { const f = (l.calls || [])[0]; if (f && f.at && (l.leadDate || l.created)) { const ms = new Date(f.at) - new Date(String(l.leadDate || '').length > 10 ? l.leadDate : l.created?.toDate ? l.created.toDate() : l.leadDate); if (ms >= 0 && ms < 60 * 864e5) (resp[f.by || '?'] = resp[f.by || '?'] || []).push(ms / 36e5); } });
    const avgH = (a) => (a && a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
    const overdue = leadsAll.filter((l) => l.nextCall && dayOf(l.nextCall) < today && !['Lost', 'Junk', 'Applied', 'Admitted'].includes(l.stage));
    const reachedC = calls.filter((c) => !/not answered/i.test(c.outcome || '')), intC = calls.filter((c) => /^Interested/.test(c.outcome || ''));
    const callsOf = (n) => calls.filter((c) => (c.by || '?') === n);
    const byRows = Object.entries(by).sort((a, b) => b[1].n - a[1].n);
    const firstRows = []; leads.forEach((l) => { const f = (l.calls || [])[0]; if (f && f.at && (l.leadDate || l.created)) { const ms = new Date(f.at) - new Date(String(l.leadDate || '').length > 10 ? l.leadDate : l.created?.toDate ? l.created.toDate() : l.leadDate); if (ms >= 0 && ms < 60 * 864e5) firstRows.push(tag([l.parentName || '', l.mobile || '', leadDay(l), String(f.at).slice(0, 16).replace('T', ' '), f.by || '', Math.round(ms / 36e5)], l.id, 'lead')); } });
    const avgAll = avgH([].concat(...Object.values(resp)));
    out.kpis = [K('Calls made', calls.length, '', '', 'All calls in this period', 'call', calls), K('Reached', reachedC.length, pct(reachedC.length, calls.length), '', 'Calls where the family answered', 'call', reachedC), K('Interested', intC.length, '', '', 'Calls that ended "Interested"', 'call', intC), K('Follow-ups overdue', overdue.length, '', overdue.length ? 'n' : '', 'Follow-up calls overdue', 'lead', overdue),
      K('Callers', byRows.length, byRows.map(([n]) => n).join(', '), '', 'Who made the calls', 'raw', { cols: ['Caller', 'Calls', 'Reached', 'Interested', 'Not answered'], rows: byRows.map(([n, b]) => tag([n, b.n, b.reached, b.int, b.na], dr('Calls by ' + n, 'call', callsOf(n)), 'dr')) }),
      K('Avg time to first call', avgAll !== null ? avgAll + ' h' : '–', '', '', 'Time from lead to first call', 'raw', { cols: ['Parent', 'Mobile', 'Lead date', 'First call', 'By', 'Hours'], rows: firstRows.sort((a, b) => b[5] - a[5]) })];
    out.charts.push({ title: 'Calls by caller', sub: 'in this period', html: hbars(byRows.map(([n, b]) => [n, b.n, `${b.int} interested · ${b.na} not answered`, dr('Calls by ' + n, 'call', callsOf(n))]), { lw: 150, w: 680 }) });
    out.charts.push({ title: 'Call results', sub: 'what the calls ended with', html: hbars(sortedRows(countBy(calls, (c) => c.outcome || 'Not recorded')).map(([o, n]) => [o, n, '', dr('Calls: ' + o, 'call', calls.filter((c) => (c.outcome || 'Not recorded') === o))]), { lw: 220 }) });
    const lostOf = (l) => ((l.calls || []).slice(-1)[0] || {}).outcome || 'Not recorded', lost = leads.filter((l) => l.stage === 'Lost');
    out.charts.push({ title: 'Why families said no', sub: 'last result of lost leads', html: hbars(sortedRows(countBy(lost, lostOf)).map(([o, n]) => [o, n, '', dr('Lost: ' + o, 'lead', lost.filter((l) => lostOf(l) === o))]), { lw: 220, color: NAVY }) });
    out.charts.push({ title: 'Calls per day', sub: 'Week starting', html: lines(wks.map(dmyS), [['calls', perWeek(calls, (c) => dayOf(c.at)), BLUE]]) });
    T('By caller', ['Caller', 'Calls', 'Reached', 'Interested', 'Not interested', 'Not answered', 'Avg hours to first call', 'Overdue follow-ups'], byRows.map(([n, b]) => tag([n, b.n, b.reached, b.int, b.lost, b.na, avgH(resp[n]) ?? '', overdue.filter((l) => l.telecaller === n).length], dr('Calls by ' + n, 'call', callsOf(n)), 'dr')));
  }
  if (k === 'funnel') {
    const f = funnelOf(leads.length || F.from ? leads : leadsAll);
    out.kpis = [K('Leads', f[0][1], '', '', f[0][0], 'lead', f[0][2]), K('Applied', f[5][1], pct(f[5][1], f[0][1]) + ' of leads', '', f[5][0], 'stu', f[5][2]), K('₹500 paid', f[6][1], '', '', f[6][0], 'stu', f[6][2]), K('Offered', f[8][1], '', '', f[8][0], 'stu', f[8][2]), K('Confirmed', f[9][1], pct(f[9][1], f[0][1]) + ' of leads', '', f[9][0], 'stu', f[9][2]), K('Target', H.target(), pct(confirmedAll.length, H.target()) + ' reached', '', 'Enrolment confirmed so far (new admissions)', 'stu', confirmedAll)];
    out.charts.push({ title: 'Funnel', sub: 'how many moved on at each step', html: hbars(funnelRows(f), { w: 680, lw: 200 }) });
    const srcs = [...new Set(leads.map(srcOf))];
    T('Funnel by source', ['Source', ...f.map((r) => r[0].replace('Leads + online enquiries', 'Leads')), 'Lead → confirmed'], srcs.map((s) => { const ff = funnelOf(leads.filter((l) => srcOf(l) === s)); return [s, ...ff.map((r) => r[1]), pct(ff[9][1], ff[0][1])]; }));
  }
  if (k === 'logins') {
    const enqs = D.enquiries.filter((x) => X.okC(x) && inR(dayOf(x.created || x.at)));
    const formSent = leadsAll.filter((l) => l.formSentAt && inR(dayOf(l.formSentAt)));
    const loginGiven = leadsAll.filter((l) => l.appLogin && inR(dayOf(l.appLogin.at || l.appLogin)));
    const fams = new Set(studs.map((s) => s.familyId));
    const signed = [...fams].filter((f) => famLogin.has(f));
    const started = studs.filter((s) => s.application && !s.appSubmitted), sub = studs.filter((s) => s.appSubmitted);
    const famRows = (fs) => fs.map((f) => { const ks = studs.filter((x) => x.familyId === f); return tag([ks[0]?.parentName || '', f, ks.map((x) => x.name).join(', '), H.cshort(campOf(ks[0] || {})), ks.map(stTxt).filter((v, i, a) => a.indexOf(v) === i).join(' / ')], ks[0]?.id, 'stu'); });
    const famCols = ['Parent', 'Mobile', 'Children', 'Campus', 'Status'], notSigned = [...fams].filter((f) => !famLogin.has(f));
    out.kpis = [K('Form links sent', formSent.length, '', '', 'Form links sent', 'lead', formSent), K('Online enquiries', enqs.length, '', '', 'Online enquiries', 'raw', { cols: ['Date', 'Parent', 'Mobile', 'Campus', 'Class'], rows: enqs.map((x) => [dayOf(x.created || x.at), x.parentName || x.name || '', x.mobile || '', H.cshort(campOf(x)), gradeOf(x)]) }), K('Logins given', loginGiven.length, '', '', 'Logins given', 'lead', loginGiven), K('Families signed in', signed.length, pct(signed.length, fams.size) + ' of families', '', 'Families signed in', 'raw', { cols: famCols, rows: famRows(signed) }), K('Forms started, not sent', started.length, '', started.length ? 'n' : '', 'Forms started, not sent', 'stu', started), K('Applications submitted', sub.length, '', '', 'Applications submitted', 'stu', sub)];
    out.charts.push({ title: 'From enquiry to application', sub: 'all families so far', html: hbars([['Families in the app', fams.size, '', dr('Families in the app', 'raw', { cols: famCols, rows: famRows([...fams]) })], ['Signed in at least once', signed.length, '', dr('Signed in at least once', 'raw', { cols: famCols, rows: famRows(signed) })], ['Application started', started.length + sub.length, '', dr('Application started', 'stu', started.concat(sub))], ['Application submitted', sub.length, '', dr('Application submitted', 'stu', sub)]], { lw: 200 }) });
    out.charts.push({ title: 'Enquiries per week', sub: 'Week starting', html: lines(wks.map(dmyS), [['online enquiries', perWeek(D.enquiries.filter(X.okC), (x) => dayOf(x.created || x.at)), BLUE], ['form links sent', perWeek(leadsAll, (l) => dayOf(l.formSentAt)), ORANGE]]) });
    T('Families not signed in yet', famCols, famRows(notSigned));
  }
  if (k === 'apps') {
    const A = nw.filter((s) => s.appSubmitted && (inR(dayOf(s.appSubmittedAt)) || !F.from));
    const miss = (s) => H.DOC_LIST.filter((d) => d.req && !d.fx && !((s.application || {}).docs || {})[d.k]).map((d) => d.l || d.k);
    const aSm = A.filter((s) => campOf(s) === 'SMART'), aSt = A.filter((s) => campOf(s) === 'STAR'), aP = A.filter((s) => s.appFee && s.appFee.paperForm), aM = A.filter((s) => miss(s).length), aAge = A.filter((s) => { const a = H.ageScore(s); return a && a <= 2; });
    out.kpis = [K('Applications', A.length, '', '', 'Applications', 'stu', A), K('Smart', aSm.length, '', '', 'Smart Campus applications', 'stu', aSm), K('Star', aSt.length, '', '', 'Star Campus applications', 'stu', aSt), K('Paper forms', aP.length, '', '', 'Paper forms (₹300)', 'stu', aP), K('Missing documents', aM.length, '', aM.length ? 'n' : '', 'Applications with missing documents', 'raw', { cols: ['Child', 'Class', 'Campus', 'Parent', 'Mobile', 'Missing'], rows: aM.map((s) => tag([s.name || '', gradeOf(s), H.cshort(campOf(s)), s.parentName || '', s.parentMobile || '', miss(s).join(', ')], s.id, 'stu')) }), K('Age outside the class', aAge.length, '', '', 'Age outside the class', 'stu', aAge)];
    out.charts.push({ title: 'Applications by class', sub: 'both campuses unless filtered', html: hbars(H.GRADES.map((g) => { const x = A.filter((s) => gradeOf(s) === g); return x.length ? [g, x.length, '', dr('Applications for ' + g, 'stu', x)] : null; }), { lw: 110 }) });
    out.charts.push({ title: 'Boys and girls', sub: 'from the application form', html: hbars(sortedRows(countBy(A, (s) => (s.application || {}).gender || 'Not given')).map(([g, n]) => [g, n, '', dr(g, 'stu', A.filter((s) => ((s.application || {}).gender || 'Not given') === g))]), { lw: 120 }) });
    out.charts.push({ title: 'Applications per week', sub: 'Week starting', html: lines(wks.map(dmyS), [['applications', perWeek(studs, (s) => dayOf(s.appSubmittedAt)), BLUE]]) });
    T('Applications', ['Submitted', 'Application No.', 'Child', 'Class', 'Campus', 'Gender', 'Parent', 'Mobile', 'Online / paper', 'Status', 'Missing documents'], A.map((s) => tag([dayOf(s.appSubmittedAt), s.appSlNo || '', s.name || '', gradeOf(s), H.cshort(campOf(s)), (s.application || {}).gender || '', s.parentName || '', s.parentMobile || '', s.appFee && s.appFee.paperForm ? 'Paper (₹300)' : 'Online', stTxt(s), miss(s).join(', ')], s.id, 'stu')));
  }
  if (k === 'slots') {
    const booked = nw.filter((s) => (s.slot && inR(s.slot.date)) || (s.slotCancelled && inR(s.slotCancelled.date)));
    const att = booked.filter((s) => s.slot && stIdx(s) >= 3), coming = booked.filter((s) => s.status === 'Slot booked' && s.slot && !slotPast(s)), noshow = booked.filter((s) => s.status === 'Slot booked' && slotPast(s)), canc = booked.filter((s) => s.slotCancelled && !s.slot);
    const cx = nw.filter((s) => s.slotCancelled && inR(dayOf(s.slotCancelled.at))), rb = cx.filter((s) => s.slot);
    out.kpis = [K('Slots booked', booked.length, '', '', 'Slots booked', 'stu', booked), K('Attended', att.length, pct(att.length, att.length + noshow.length) + ' turned up', '', 'Attended', 'stu', att), K('Still coming', coming.length, '', '', 'Booked, still coming', 'stu', coming), K('Did not come / not marked', noshow.length, '', noshow.length ? 'n' : '', 'Did not come / not marked', 'stu', noshow), K('Cancelled by parents', cx.length, '', '', 'Cancelled by parents', 'stu', cx), K('Re-booked after cancelling', rb.length, '', '', 'Re-booked after cancelling', 'stu', rb)];
    out.charts.push({ title: 'What happened to the slots', sub: 'slots dated in this period', html: split([['Attended', att.length, GREEN], ['Booked, still coming', coming.length, BLUE], ['Cancelled', canc.length, YEL], ['Did not come / not marked', noshow.length, RED]]), wide: true });
    out.charts.push({ title: 'Why parents cancelled', sub: `${cx.length} cancellations`, html: hbars(sortedRows(countBy(cx, (s) => s.slotCancelled.reason || 'Not given')).map(([r, n]) => [r, n, '', dr('Cancelled: ' + r, 'stu', cx.filter((s) => (s.slotCancelled.reason || 'Not given') === r))]), { lw: 220 }) });
    out.charts.push({ title: 'Cancellations by day of the slot', sub: 'which weekday gets cancelled most', html: cols(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => { const x = cx.filter((s) => new Date(s.slotCancelled.date + 'T12:00:00Z').getUTCDay() === i + 1); return [d, x.length, dr('Cancelled slots on ' + d, 'stu', x)]; })) });
    const reasons = [...new Set(cx.map((s) => s.slotCancelled.reason || 'Not given'))];
    T('Every cancellation', ['Cancelled on', 'Child', 'Class', 'Campus', 'Parent', 'Mobile', 'Slot cancelled', 'Reason', 'Note', 'Now'], cx.map((s) => [dayOf(s.slotCancelled.at), s.name, gradeOf(s), H.cshort(campOf(s)), s.parentName || '', s.parentMobile || '', `${s.slotCancelled.date} ${s.slotCancelled.time || ''}`, s.slotCancelled.reason || '', s.slotCancelled.note || '', s.slot ? 'Re-booked ' + s.slot.date : 'No new slot yet']).map((r, i) => tag(r, cx[i].id, 'stu')), { col: 7, values: reasons });
    out.extraTable = { title: 'Did not come / not marked', cols: ['Slot date', 'Child', 'Class', 'Campus', 'Parent', 'Mobile'], rows: noshow.map((s) => tag([s.slot.date, s.name, gradeOf(s), H.cshort(campOf(s)), s.parentName || '', s.parentMobile || ''], s.id, 'stu')) };
  }
  if (k === 'decisions') {
    const off = nw.filter((s) => stIdx(s) >= 6), notOff = nw.filter((s) => s.status === 'Admission could not be offered'), wd = nw.filter((s) => s.status === 'Withdrawn');
    // seats in 2027–28: new admissions offered/confirmed + current students who confirmed they continue (in their next class)
    const cont = studs.filter((s) => s.existing && (s.cont2728 || {}).choice === 'continue' && H.next(s));
    const cap = []; ['SMART', 'STAR'].filter((c) => !F.campus || c === F.campus).forEach((c) => H.classList(c).forEach((x) => { const a = off.filter((s) => campOf(s) === c && gradeOf(s) === x.g), b = cont.filter((s) => H.next(s).campus === c && H.next(s).next === x.g); cap.push([`${c === 'STAR' ? 'Star' : 'Smart'} ${x.g}`, a.length + b.length, (x.cap || 30) * (x.s || ['A']).length, a, b]); }));
    const seats = cap.reduce((a, r) => a + r[2], 0), filled = cap.reduce((a, r) => a + r[1], 0), offC = off.filter((s) => s.status === 'Enrolment Confirmed');
    const seatRows = { cols: ['Class', 'Filled', 'Places', 'New admissions', 'Continuing'], rows: cap.map(([l, f, c, a, b]) => tag([l, f, c, a.length, b.length], dr(l + ' – 2027–28', 'stu', a.concat(b)), 'dr')) };
    out.kpis = [K('Offered', off.length, 'new admissions', '', 'Admission offered (new)', 'stu', off), K('Confirmed', offC.length, '', '', 'Enrolment confirmed (new)', 'stu', offC), K('Could not be offered', notOff.length, '', '', 'Could not be offered', 'stu', notOff), K('Withdrawn', wd.length, '', '', 'Withdrawn', 'stu', wd), K('Seats filled', `${filled} / ${seats}`, pct(filled, seats) + ` · ${cont.length} continuing`, '', 'Seats filled by class', 'raw', seatRows), K('Seats left', seats - filled, '', '', 'Seats by class', 'raw', seatRows)];
    out.charts.push({ title: 'Seats filled by class', sub: 'new admissions offered or confirmed + current students continuing, against places', html: hbars(cap.map(([l, f, c, a, b]) => [l, f, `of ${c} · ${pct(f, c)}`, dr(l + ' – 2027–28', 'stu', a.concat(b))]), { lw: 140, w: 680 }) });
    T('Admissions offered', ['Admission No.', 'Child', 'Class', 'Campus', 'Parent', 'Mobile', 'Status', 'Balance'], off.map((s) => tag([s.admissionNo || '', s.name, gradeOf(s), H.cshort(campOf(s)), s.parentName || '', s.parentMobile || '', stTxt(s), inr(H.feeInfo(s).balance)], s.id, 'stu')));
  }
  if (k === 'fees') {
    const byL = (f, t) => { const m = {}; money.forEach((r) => { const k2 = f(r); (m[k2] = m[k2] || []).push(r); }); return Object.entries(m).sort((a, b) => sum(b[1]) - sum(a[1])).map(([n, a]) => [n, sum(a), a.length + ' receipts', dr(t + ': ' + n, 'rcpt', a)]); };
    const due = nw.filter((s) => s.status === 'Admission Offered' && H.feeInfo(s).balance > 0);
    const over = due.filter((s) => H.feeInfo(s).due < today);
    const onl = (r) => /online|cashfree/i.test(r.mode || '') || r.by === 'Cashfree', mOn = money.filter(onl), mOff = money.filter((r) => !onl(r));
    const dueL = (a) => ({ cols: ['Child', 'Class', 'Campus', 'Parent', 'Mobile', 'Balance', 'Due by'], rows: a.map((s) => { const f = H.feeInfo(s); return tag([s.name, gradeOf(s), H.cshort(campOf(s)), s.parentName || '', s.parentMobile || '', f.balance, f.due], s.id, 'stu'); }) });
    out.kpis = [K('Collected', short(sum(money)), '', '', 'Receipts in this period', 'rcpt', money), K('Receipts', money.length, '', '', 'Receipts in this period', 'rcpt', money), K('Online', short(sum(mOn)), mOn.length + ' receipts', '', 'Paid online', 'rcpt', mOn), K('At the office', short(sum(mOff)), mOff.length + ' receipts', '', 'Paid at the office', 'rcpt', mOff), K('Balance due', short(due.reduce((a, s) => a + H.feeInfo(s).balance, 0)), due.length + ' families', '', 'Balance due', 'raw', dueL(due)), K('Overdue', over.length, short(over.reduce((a, s) => a + H.feeInfo(s).balance, 0)), over.length ? 'n' : '', 'Overdue', 'raw', dueL(over))];
    const by = (f) => { const m = {}; money.forEach((r) => { const k2 = f(r); m[k2] = (m[k2] || 0) + (Number(r.amount) || 0); }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
    out.charts.push({ title: 'Collected by fee', sub: 'in this period', html: hbars(byL((r) => r.feeName || r.kind || 'Fee', 'Fee'), { fmt: inr, color: BLUE, lw: 200 }) });
    out.charts.push({ title: 'By payment mode', sub: '', html: hbars(byL((r) => String(r.mode || 'Not recorded').replace(/ \(.*\)$/, ''), 'Mode'), { fmt: inr, lw: 200 }) });
    out.charts.push({ title: 'Collected per week', sub: 'Week starting (₹)', html: lines(wks.map(dmyS), [['₹ collected', wks.map((w) => sum(money.filter((r) => dayOf(r.at) >= w && dayOf(r.at) < addD(w, 7)))), BLUE]]) });
    T('Receipts register', ['Receipt no.', 'Date', 'Child', 'Class', 'Campus', 'Fee', 'Amount', 'Mode', 'Reference', 'Received by'], money.slice().sort((a, b) => String(b.at).localeCompare(String(a.at))).map((r) => tag([r.rno || '', dayOf(r.at), r.name || '', r.grade || '', H.cshort(r.campus), r.feeName || r.kind || '', Number(r.amount) || 0, r.mode || '', r.ref || '', r.receivedBy || r.by || ''], r.studentId, 'stu')));
    out.extraTable = { title: 'Balance due', cols: ['Child', 'Class', 'Campus', 'Parent', 'Mobile', 'Balance', 'Due by', 'Overdue?'], rows: due.map((s) => { const f = H.feeInfo(s); return tag([s.name, gradeOf(s), H.cshort(campOf(s)), s.parentName || '', s.parentMobile || '', f.balance, f.due, f.due < today ? 'Overdue' : ''], s.id, 'stu'); }) };
  }
  if (k === 'conc') {
    const C = D.concessions.filter((c) => X.okC(c) && (inR(dayOf(c.requestedAt)) || !F.from));
    const ap = C.filter((c) => c.status === 'approved');
    const cw = C.filter((c) => c.status === 'pending'), cr = C.filter((c) => c.status === 'rejected');
    out.kpis = [K('Asked for', C.length, '', '', 'All concession requests', 'conc', C), K('Approved', ap.length, '', '', 'Approved', 'conc', ap), K('Waiting', cw.length, '', cw.length ? 'n' : '', 'Waiting for approval', 'conc', cw), K('Not approved', cr.length, '', '', 'Not approved', 'conc', cr), K('Value approved (about)', short(ap.reduce((a, c) => a + (Number(c.estimate) || 0), 0)), '', '', 'Approved', 'conc', ap), K('Children with a concession', new Set(ap.map((c) => c.studentId)).size, '', '', 'Approved', 'conc', ap)];
    out.charts.push({ title: 'Concessions by type', sub: 'approved', html: hbars(sortedRows(countBy(ap, (c) => c.label)).map(([l, n]) => [l, n, '', dr(l, 'conc', ap.filter((c) => c.label === l))]), { lw: 230 }) });
    out.charts.push({ title: 'Approved by', sub: '', html: hbars(sortedRows(countBy(ap, (c) => c.decidedBy)).map(([l, n]) => [l, n, '', dr('Approved by ' + l, 'conc', ap.filter((c) => c.decidedBy === l))]), { lw: 160 }) });
    T('All concessions', ['Asked on', 'Child', 'Class', 'Campus', 'Concession', 'How much', 'On', 'About ₹', 'Reason', 'Status', 'Asked by', 'Decided by'], C.map((c) => [dayOf(c.requestedAt), c.studentName, c.grade, H.cshort(c.campus), c.label, c.mode === 'pct' ? c.value + '%' : inr(c.value), c.appliesToName || '', c.estimate || '', c.reason || '', c.status, c.requestedBy?.name || '', c.decidedBy || '']).map((r, i) => tag(r, C[i].studentId, 'stu')));
  }
  if (k === 'parents') {
    const fams = [...new Set(studs.map((s) => s.familyId).filter(Boolean))];
    const P = D.users.filter((u) => u.role === 'parent' && fams.includes(u.familyId));
    const notif = P.filter((u) => (u.fcm || []).length);
    const fr = (fs) => ({ cols: ['Parent', 'Mobile', 'Children', 'Status', 'Signed in', 'Notifications'], rows: fs.map((f) => { const u = D.users.find((x) => x.role === 'parent' && x.familyId === f), ks = studs.filter((x) => x.familyId === f); return tag([ks[0]?.parentName || '', f, ks.map((x) => x.name).join(', '), ks.map(stTxt).filter((v, i, a) => a.indexOf(v) === i).join(' / '), u ? 'Yes' : 'No', u && (u.fcm || []).length ? 'On' : 'Off'], ks[0]?.id, 'stu'); }) });
    const fIn = fams.filter((f) => P.some((u) => u.familyId === f)), fNot = fams.filter((f) => !fIn.includes(f)), fN = fams.filter((f) => notif.some((u) => u.familyId === f)), onl = rcpts.filter((r) => r.by === 'Cashfree'), subA = nw.filter((s) => s.appSubmitted);
    out.kpis = [K('Families', fams.length, '', '', 'All families', 'raw', fr(fams)), K('Signed in', P.length, pct(P.length, fams.length), '', 'Families signed in', 'raw', fr(fIn)), K('Notifications on', notif.length, pct(notif.length, P.length) + ' of signed in', '', 'Notifications on', 'raw', fr(fN)), K('Never signed in', fams.length - P.length, '', fams.length - P.length ? 'n' : '', 'Never signed in', 'raw', fr(fNot)), K('Applications submitted', subA.length, '', '', 'Applications submitted', 'stu', subA), K('Paid online', onl.length, '', '', 'Paid online', 'rcpt', onl)];
    out.charts.push({ title: 'Parent app use', sub: '', html: hbars([['Families in the app', fams.length, '', dr('All families', 'raw', fr(fams))], ['Signed in at least once', P.length, '', dr('Families signed in', 'raw', fr(fIn))], ['Notifications turned on', notif.length, '', dr('Notifications on', 'raw', fr(fN))]], { lw: 200 }) });
    const all = fr(fams); T('Parents', all.cols, all.rows);
  }
  if (k === 'recruit') {
    const V = D.vacancies, Cn = D.candidates.filter((c) => inR(dayOf(c.created || c.appliedAt || c.date)) || !F.from);
    const post = (c) => c.position || c.post || 'Not given';
    const vr = (a) => ({ cols: ['Post', 'Campus', 'Status'], rows: a.map((v) => [v.title || v.post || v.position || '', H.cshort(v.campus), v.status || '']) }), cSel = Cn.filter((c) => /select|offer|join/i.test(c.status || '')), cNo = Cn.filter((c) => /reject|not selected|fail/i.test(c.status || '')), vOpen = V.filter((v) => !/filled|closed/i.test(v.status || '')), pp = D.papers.filter((p) => inR(dayOf(p.created || p.date)) || !F.from);
    out.kpis = [K('Vacancies', V.length, '', '', 'Vacancies', 'raw', vr(V)), K('Open', vOpen.length, '', '', 'Open vacancies', 'raw', vr(vOpen)), K('Candidates', Cn.length, '', '', 'Candidates', 'cand', Cn), K('Selected', cSel.length, '', '', 'Selected', 'cand', cSel), K('Not selected', cNo.length, '', '', 'Not selected', 'cand', cNo), K('Question papers made', pp.length, '', '', 'Question papers', 'raw', { cols: ['Title', 'Subject', 'Made on'], rows: pp.map((p) => [p.title || '', p.subject || '', dayOf(p.created || p.date)]) })];
    out.charts.push({ title: 'Candidates by post', sub: '', html: hbars(sortedRows(countBy(Cn, post), 15).map(([l, n]) => [l, n, '', dr('Candidates for ' + l, 'cand', Cn.filter((c) => post(c) === l))]), { lw: 230 }) });
    out.charts.push({ title: 'Candidates by status', sub: '', html: hbars(sortedRows(countBy(Cn, (c) => c.status || 'New')).map(([l, n]) => [l, n, '', dr(l, 'cand', Cn.filter((c) => (c.status || 'New') === l))]), { lw: 200 }) });
    T('Candidates', ['Name', 'Post', 'Mobile', 'Status', 'Round 1', 'Applied'], Cn.map((c) => [c.name || '', post(c), c.mobile || '', c.status || '', c.r1Score != null ? c.r1Score : '', dayOf(c.created || c.appliedAt || c.date)]));
  }
  if (k === 'staff') {
    const St = D.users.filter((u) => u.role && !['parent', 'backup', 'server'].includes(u.role));
    const ro = (r) => St.filter((u) => u.role === r), sN = St.filter((u) => (u.fcm || []).length);
    out.kpis = [K('Staff logins', St.length, '', '', 'Staff logins', 'user', St), K('Management', ro('admin').length, '', '', 'Management', 'user', ro('admin')), K('Admin office', ro('office').length, '', '', 'Admin office', 'user', ro('office')), K('Call desk', ro('calldesk').length, '', '', 'Call desk', 'user', ro('calldesk')), K('Teachers', ro('teacher').length, '', '', 'Teachers', 'user', ro('teacher')), K('Notifications on', sN.length, '', '', 'Notifications on', 'user', sN)];
    out.charts.push({ title: 'Logins by role', sub: '', html: hbars(sortedRows(countBy(St, (u) => H.roleName(u.role))).map(([l, n]) => [l, n, '', dr(l, 'user', St.filter((u) => H.roleName(u.role) === l))]), { lw: 160 }) });
    T('Staff logins', ['Name', 'Role', 'Post', 'Campus', 'Mobile', 'Notifications'], St.map((u) => [u.name || '', H.roleName(u.role), u.staffRole || '', H.cshort(u.campus), u.mobile || '', (u.fcm || []).length ? 'On' : 'Off']));
  }
  // ======== Students, Staff leave, HR, Payroll (28 Dec) ========
  const campM = (c) => { const u = String(c || '').toUpperCase(); return !F.campus || u.includes(F.campus) || u.includes('BOTH'); };
  const inRange = (from, to) => (!F.from || String(to || from || '') >= F.from) && (!F.to || String(from || '') <= F.to);
  const MON = (ym) => new Date(ym + '-01T12:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });
  const sumBy = (arr, kf, vf) => { const m = {}; arr.forEach((x) => { const k2 = kf(x); if (k2) m[k2] = (m[k2] || 0) + (vf ? Number(vf(x)) || 0 : 1); }); return m; };
  const r1 = (n) => Math.round(n * 10) / 10;
  if (k === 'students') {
    const cur = studs.filter((s) => s.existing && s.status !== 'Withdrawn'), sm = cur.filter((s) => campOf(s) === 'SMART'), stc = cur.filter((s) => campOf(s) === 'STAR');
    const ch = (s) => (s.cont2728 || {}).choice, cy = cur.filter((s) => ch(s) === 'continue'), cn = cur.filter((s) => ch(s) === 'discontinue'), ct = cur.filter((s) => ch(s) === 'talk'), cna = cur.filter((s) => !['continue', 'discontinue', 'talk'].includes(ch(s)));
    out.kpis = [K('Studying now', cur.length, '', '', 'Current students', 'stu', cur), K('Star Campus', stc.length, '', '', 'Star Campus students', 'stu', stc), K('Smart Campus', sm.length, '', '', 'Smart Campus students', 'stu', sm),
      K('Continuing in 2027–28', cy.length, pct(cy.length, cur.length), '', 'Continuing in 2027–28', 'stu', cy), K('Not continuing', cn.length, '', cn.length ? 'n' : '', 'Not continuing', 'stu', cn), K('Not answered yet', cna.length, ct.length ? ct.length + ' asked us to call' : '', '', 'Not answered yet', 'stu', cna.concat(ct)), K('New admissions confirmed', confirmedAll.length, 'for 2027–28', '', 'New admissions confirmed', 'stu', confirmedAll)];
    out.charts.push({ title: 'Students by class', sub: 'studying now · tap a class to see the list', wide: true, html: hbars(H.GRADES.map((g) => { const a = cur.filter((s) => gradeOf(s) === g); return a.length ? [g, a.length, `Star ${a.filter((s) => campOf(s) === 'STAR').length} · Smart ${a.filter((s) => campOf(s) === 'SMART').length}`, dr(g, 'stu', a)] : null; }), { lw: 110, w: 760 }) });
    out.charts.push({ title: 'Continue 2027–28 – parents\u2019 answers', sub: `${cur.length - cna.length} of ${cur.length} answered`, html: split([['Continuing', cy.length, '#008a17'], ['Asked us to call', ct.length, YEL], ['Not continuing', cn.length, RED], ['Not answered', cna.length, '#B8C0D3']]) });
    out.charts.push({ title: 'Boys and girls', sub: 'studying now', html: split(Object.entries(countBy(cur, (s) => s.gender || (s.application || {}).gender || 'Not recorded')).sort((a, b) => b[1] - a[1]).map(([g2, n], i) => [g2, n, [BLUE, ORANGE, '#B8C0D3'][Math.min(i, 2)]])) });
    const met = []; ['STAR', 'SMART'].filter((c) => !F.campus || c === F.campus).forEach((c) => H.classList(c).forEach((x) => { const a = cur.filter((s) => campOf(s) === c && gradeOf(s) === x.g); met.push([`${c === 'STAR' ? 'Star' : 'Smart'} ${x.g}`, a.length, (x.cap || 30) * (x.s || ['A']).length, dr(`${c === 'STAR' ? 'Star' : 'Smart'} ${x.g}`, 'stu', a)]); }));
    out.charts.push({ title: 'Places filled this year', sub: 'studying now against places in the class', wide: true, html: meters(met) });
    T('Current students', ['Child', 'Admission No.', 'Class', 'Section', 'Campus', 'Parent', 'Mobile', '2027–28'], cur.map((s) => tag([s.name || '', s.admissionNo || '', gradeOf(s), s.section || '', H.cshort(campOf(s)), s.parentName || '', s.parentMobile || '', stTxt(s).replace('Current student · ', '')], s.id, 'stu')));
  }
  const LV = D.lv || {};
  if (k === 'leave') {
    if (!LV.rep) { out.loading = 'Loading the leave records…'; return out; }
    const det = (LV.rep.detail || []).filter((x) => campM(x.campus) && inRange(x.from, x.to)), days = det.filter((x) => x.type !== 'Permission'), perm = det.filter((x) => x.type === 'Permission');
    const lt = (a) => ({ cols: ['Name', 'Campus', 'Department', 'Type', 'From', 'To', 'Days / hours', 'LOP', 'Reason'], rows: a.map((x) => [x.name, String(x.campus || '').replace(/ Campus$/, ''), x.department || '', x.type, x.from, x.to && x.to !== x.from ? x.to : '', x.hours ? x.hours + ' h' : x.days, x.lop ? 'LOP' : '', x.reason || '']) });
    const D2 = (t, a) => dr(t, 'raw', lt(a)), sd = (a) => r1(a.reduce((s2, x) => s2 + (Number(x.days) || 0), 0));
    const lop = days.filter((x) => x.lop), sick = days.filter((x) => x.type === 'Sick Leave'), who = [...new Set(days.map((x) => x.name))];
    out.kpis = [[`Leave days`, sd(days), days.length + ' requests', '', D2('Leave taken', days)], ['Staff who took leave', who.length, '', '', D2('Leave taken', days)], ['Loss of pay days', sd(lop), '', lop.length ? 'n' : '', D2('Loss of pay', lop)], ['Sick leave days', sd(sick), '', '', D2('Sick leave', sick)], ['Permissions', perm.length, r1(perm.reduce((s2, x) => s2 + (Number(x.hours) || 0), 0)) + ' hours', '', D2('Permissions', perm)]];
    const months = [...new Set(days.map((x) => String(x.from).slice(0, 7)))].sort().slice(-12);
    if (months.length > 1) out.charts.push({ title: 'Leave days each month', sub: 'approved leave, by the month it started', wide: true, html: lines(months.map(MON), [['leave days', months.map((m) => sd(days.filter((x) => String(x.from).startsWith(m)))), BLUE], ['loss of pay', months.map((m) => sd(lop.filter((x) => String(x.from).startsWith(m)))), ORANGE]]) });
    out.charts.push({ title: 'By type of leave', sub: 'days', html: hbars(Object.entries(sumBy(days, (x) => x.type, (x) => x.days)).sort((a, b) => b[1] - a[1]).map(([t2, n]) => [t2, r1(n), '', D2(t2, days.filter((x) => x.type === t2))]), { lw: 140 }) });
    const top = Object.entries(sumBy(days, (x) => x.name, (x) => x.days)).sort((a, b) => b[1] - a[1]).slice(0, 10);
    out.charts.push({ title: 'Most days on leave', sub: 'top 10 · tap a name to see the leaves', html: hbars(top.map(([n, v]) => [n, r1(v), '', D2(n + ' – leave', days.filter((x) => x.name === n))]), { lw: 170 }) });
    out.charts.push({ title: 'By campus', sub: 'leave days', html: hbars(Object.entries(sumBy(days, (x) => String(x.campus || 'Not set').replace(/ Campus$/, ''), (x) => x.days)).sort((a, b) => b[1] - a[1]).map(([c, n]) => [c, r1(n), '', D2('Leave – ' + c, days.filter((x) => String(x.campus || 'Not set').replace(/ Campus$/, '') === c))]), { lw: 140 }) });
    out.charts.push({ title: 'By department', sub: 'leave days', html: hbars(Object.entries(sumBy(days, (x) => x.department || 'Not set', (x) => x.days)).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([c, n]) => [c, r1(n), '', D2('Leave – ' + c, days.filter((x) => (x.department || 'Not set') === c))]), { lw: 170 }) });
    const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    out.charts.push({ title: 'Which day leave starts', sub: 'requests by weekday – Mondays and Saturdays often stand out', html: cols(WD.map((d2, i) => { const a = days.filter((x) => new Date(String(x.from) + 'T12:00:00Z').getUTCDay() === i + 1); return [d2, a.length, dr('Leave starting on ' + d2, 'raw', lt(a))]; })) });
    const L1 = lt(det); T('All approved leave and permissions', L1.cols, L1.rows);
  }
  if (k === 'hr') {
    if (!LV.dir) { out.loading = 'Loading the staff list…'; return out; }
    const all = (LV.dir.rows || []).filter((x) => campM(x.campus)), act = all.filter((x) => x.active !== 'Left'), left = all.filter((x) => x.active === 'Left');
    const pt = (a) => ({ cols: ['ID', 'Name', 'Designation', 'Campus', 'Department', 'Status', 'Joined', 'Review', 'Missing details'], rows: a.map((x) => [x.id || '', x.name || '', x.designation || '', String(x.campus || '').replace(/ Campus$/, ''), x.department || '', x.status || '', x.joined || '', x.review || '', (x.missing || []).join(', ')]) });
    const P = (t, a) => dr(t, 'raw', pt(a)), prob = act.filter((x) => x.status === 'Probation'), ov = act.filter((x) => x.review === 'overdue'), due = act.filter((x) => x.review === 'due'), miss = act.filter((x) => (x.missing || []).length);
    out.kpis = [['Working now', act.length, '', '', P('Working now', act)], ['On probation', prob.length, '', '', P('On probation', prob)], ['Probation review overdue', ov.length, '', ov.length ? 'n' : '', P('Probation review overdue', ov)], ['Review due soon', due.length, '', '', P('Probation review due', due)], ['Details missing', miss.length, '', miss.length ? 'n' : '', P('Details missing', miss)], ['Left', left.length, '', '', P('Left', left)]];
    out.charts.push({ title: 'Staff by campus', sub: 'working now', html: hbars(Object.entries(countBy(act, (x) => String(x.campus || 'Not set').replace(/ Campus$/, ''))).sort((a, b) => b[1] - a[1]).map(([c, n]) => [c, n, '', P(c, act.filter((x) => String(x.campus || 'Not set').replace(/ Campus$/, '') === c))]), { lw: 140 }) });
    out.charts.push({ title: 'Confirmed and probation', sub: 'working now', html: split(Object.entries(countBy(act, (x) => x.status || 'Not set')).sort((a, b) => b[1] - a[1]).map(([s2, n], i) => [s2, n, [BLUE, ORANGE, AQUA, '#B8C0D3'][Math.min(i, 3)]])) });
    out.charts.push({ title: 'By department', sub: 'working now', html: hbars(sortedRows(countBy(act, (x) => x.department || 'Not set'), 12).map(([c, n]) => [c, n, '', P(c, act.filter((x) => (x.department || 'Not set') === c))]), { lw: 170 }) });
    out.charts.push({ title: 'By designation', sub: 'top 12', html: hbars(sortedRows(countBy(act, (x) => x.designation || 'Not set'), 12).map(([c, n]) => [c, n, '', P(c, act.filter((x) => (x.designation || 'Not set') === c))]), { lw: 170 }) });
    const ym12 = []; { const d0 = new Date(H.today() + 'T12:00:00Z'); for (let i = 11; i >= 0; i--) { const d1 = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() - i, 1)); ym12.push(d1.toISOString().slice(0, 7)); } }
    const jm = (x) => { const j = String(x.joined || ''); const m = j.match(/^(\d{4})-(\d{2})/); if (m) return m[1] + '-' + m[2]; const d1 = new Date(j); return isNaN(d1) ? '' : d1.toISOString().slice(0, 7); };
    out.charts.push({ title: 'Joined in the last 12 months', sub: 'by month of joining', wide: true, html: cols(ym12.map((m) => { const a = all.filter((x) => jm(x) === m); return [MON(m), a.length, a.length ? P('Joined ' + MON(m), a) : null]; }), { w: 760 }) });
    if (LV.ret) { const R2 = (LV.ret.rows || []).filter((x) => campM(x.campus)); out.charts.push({ title: 'Retention form answers', sub: LV.ret.round ? (LV.ret.round.title || LV.ret.round.name || '') : '', html: split([['Willing to continue', R2.filter((x) => x.submitted && /yes/i.test(x.answer)).length, '#008a17'], ['Not continuing', R2.filter((x) => x.submitted && /no/i.test(x.answer)).length, RED], ['Not answered', R2.filter((x) => !x.submitted).length, '#B8C0D3']]) }); }
    if (LV.letters) { const lt2 = LV.letters.filter((x) => inRange(String(x['Letter Date'] || '').slice(0, 10))); out.charts.push({ title: 'Letters issued to staff', sub: 'in this period, by kind', html: hbars(sortedRows(countBy(lt2, (x) => x['Doc Type'] || x.Category || 'Letter'), 10).map(([c, n]) => [c, n, '', dr('Letters – ' + c, 'raw', { cols: ['Date', 'Ref No', 'To', 'Subject', 'Status'], rows: lt2.filter((x) => (x['Doc Type'] || x.Category || 'Letter') === c).map((x) => [x['Letter Date'] || '', x['Ref No'] || '', x.Recipient || '', x.Subject || '', x.Status || '']) })]), { lw: 170 }) }); }
    const L1 = pt(act); T('Staff working now', L1.cols, L1.rows);
  }
  if (k === 'payroll') {
    const pays = (LV.pays || []).filter((p) => p && (p.lines || []).length).sort((a, b) => a.ym.localeCompare(b.ym));
    if (!pays.length) { out.loading = LV.paysLoading ? 'Loading the payroll months…' : 'No payroll has been prepared yet.'; return out; }
    const dupM = pays.filter((p) => p.dup > 0);
    const lineOk = (l) => campM(l.Campus), last = pays[pays.length - 1], L0 = last.lines.filter(lineOk), sm2 = (a, f) => a.reduce((s2, l) => s2 + (Number(l[f]) || 0), 0);
    const plt = (a) => ({ cols: ['ID', 'Name', 'Designation', 'Campus', 'Paid days', 'LOP days', 'Earnings', 'Deductions', 'Net pay', 'Reason / remarks'], rows: a.map((l) => [l['Employee ID'], l['Employee Name'], l.Designation || '', l.Campus || '', l['Paid Days'], l['LOP Days'] || 0, Number(l['Total Earnings']) || 0, Number(l['Total Deductions']) || 0, Number(l['Net Pay']) || 0, l.Remarks || '']) });
    const PP = (t, a) => dr(t + ' · ' + last.label, 'raw', plt(a)), lopL = L0.filter((l) => Number(l['LOP Days']) > 0);
    out.kpis = [['People paid', L0.length, last.label, '', PP('Everyone', L0)], ['Net pay', short(sm2(L0, 'Net Pay')), last.label, '', PP('Net pay', L0)], ['Total earnings', short(sm2(L0, 'Total Earnings')), '', '', PP('Earnings', L0)], ['Deductions', short(sm2(L0, 'Total Deductions')), '', '', PP('Deductions', L0.filter((l) => Number(l['Total Deductions']) > 0))], ['Loss of pay days', r1(sm2(L0, 'LOP Days')), lopL.length + ' people', lopL.length ? 'n' : '', PP('Loss of pay', lopL)], ['Payslips sent', L0.filter((l) => l.emailed).length, 'of ' + L0.length, '', PP('Payslips sent', L0.filter((l) => l.emailed))]];
    if (pays.length > 1) {
      out.charts.push({ title: 'Net pay each month', sub: 'all staff in the filter', html: lines(pays.map((p) => MON(p.ym)), [['net pay', pays.map((p) => sm2(p.lines.filter(lineOk), 'Net Pay')), BLUE]]) });
      out.charts.push({ title: 'Loss of pay days each month', sub: '', html: cols(pays.map((p) => { const a = p.lines.filter(lineOk).filter((l) => Number(l['LOP Days']) > 0); return [MON(p.ym), r1(sm2(a, 'LOP Days')), dr('Loss of pay · ' + p.label, 'raw', plt(a))]; }), { color: ORANGE }) });
    }
    out.charts.push({ title: 'Net pay by campus', sub: last.label, html: hbars(Object.entries(sumBy(L0, (l) => l.Campus || 'Not set', (l) => l['Net Pay'])).sort((a, b) => b[1] - a[1]).map(([c, n]) => [c, Math.round(n), '', PP('Campus ' + c, L0.filter((l) => (l.Campus || 'Not set') === c))]), { fmt: inr, lw: 140 }) });
    const DED = [['PF', 'PF'], ['ESI', 'ESI'], ['Salary advance', 'Salary Advance'], ['Other deduction', 'Other Deduction']];
    out.charts.push({ title: 'Deductions by kind', sub: last.label, html: hbars(DED.map(([n, f]) => { const a = L0.filter((l) => Number(l[f]) > 0); return a.length ? [n, Math.round(sm2(a, f)), a.length + ' people', PP(n, a)] : null; }), { fmt: inr, lw: 140 }) });
    out.charts.push({ title: 'Most loss of pay days', sub: last.label + ' · top 10', html: hbars(lopL.sort((a, b) => b['LOP Days'] - a['LOP Days']).slice(0, 10).map((l) => [l['Employee Name'], Number(l['LOP Days']), l.Remarks ? '' : 'no reason', PP(l['Employee Name'], [l])]), { lw: 170, color: ORANGE }) });
    out.charts.push({ title: 'Staff type', sub: last.label, html: split(Object.entries(countBy(L0, (l) => l['Staff Type'] || 'Not set')).sort((a, b) => b[1] - a[1]).map(([s2, n], i) => [s2, n, [BLUE, ORANGE, AQUA, '#B8C0D3'][Math.min(i, 3)]])) });
    const L1 = plt(L0); T('Payroll · ' + last.label, L1.cols, L1.rows);
    if (dupM.length) out.charts.unshift({ title: '⚠ Repeated lines in the payroll sheet', wide: true, sub: '', html: `<p class="small" style="margin:0">${dupM.map((p) => `${e(p.label)}: ${p.dup} extra lines (each person counted once here)`).join(' · ')}. Please prepare that month again or remove the repeated rows in the payroll sheet, so the payroll screen and payslips are right.</p>` });
  }
  return out;
}
