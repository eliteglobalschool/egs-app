// ---------- Reports: 13 reports, one set of filters, charts, a full searchable list, Excel / PDF / WhatsApp ----------
// Pure helpers + report builders. main.js supplies the data loader and the shell (paneReports).
export const RPT_LIST = [
  ['summary', 'Weekly summary'], ['leads', 'Leads & marketing'], ['calls', 'Call desk'], ['funnel', 'Conversion funnel'], ['logins', 'Enquiries & logins'],
  ['apps', 'Applications'], ['slots', 'Interaction Slots'], ['decisions', 'Admission decisions'], ['fees', 'Fees & payments'], ['conc', 'Concessions'],
  ['parents', 'Parent activity'], ['recruit', 'Recruitment'], ['staff', 'Staff & logins'],
];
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

// ---- charts (static SVG, single hue for magnitude; legend + direct labels when 2 series) ----
export function hbars(rows, o = {}) {
  rows = rows.filter((r) => r);
  if (!rows.length) return '<p class="muted small">No data for these filters.</p>';
  const w = o.w || 620, lw = o.lw || 190, maxv = Math.max(1, ...rows.map((r) => r[1])), reserve = rows.some((r) => r[2]) ? 230 : 80, h = rows.length * 32 + 6, fmt = o.fmt || ((v) => String(v));
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px" role="img">${rows.map(([l, v, sub], i) => {
    const y = i * 32 + 6, bw = Math.max(v ? 4 : 0, ((w - lw - reserve) * v) / maxv);
    return `<text x="${lw - 10}" y="${y + 16}" text-anchor="end" font-size="13" fill="#191919">${e(String(l).slice(0, 34))}</text><rect x="${lw}" y="${y + 4}" width="${bw.toFixed(0)}" height="18" rx="4" fill="${o.color || NAVY}"><title>${e(l)}: ${e(fmt(v))}</title></rect><text x="${(lw + bw + 8).toFixed(0)}" y="${y + 17}" font-size="13" font-weight="700" fill="#191919">${e(fmt(v))}</text>${sub ? `<text x="${(lw + bw + 14 + fmt(v).length * 8).toFixed(0)}" y="${y + 17}" font-size="12" fill="${MUT}">${e(sub)}</text>` : ''}`;
  }).join('')}</svg>`;
}
export function cols(rows, o = {}) {
  if (!rows.length) return '<p class="muted small">No data for these filters.</p>';
  const w = o.w || 560, h = 200, bw = Math.min(54, (w - 40) / rows.length - 14), maxv = Math.max(1, ...rows.map((r) => r[1])), fmt = o.fmt || ((v) => String(v));
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px" role="img">${rows.map(([l, v], i) => {
    const x = 20 + i * ((w - 40) / rows.length) + ((w - 40) / rows.length - bw) / 2, bh = (140 * v) / maxv;
    return `<rect x="${x.toFixed(0)}" y="${(170 - bh).toFixed(0)}" width="${bw.toFixed(0)}" height="${bh.toFixed(0)}" rx="4" fill="${o.color || NAVY}"><title>${e(l)}: ${e(fmt(v))}</title></rect><text x="${(x + bw / 2).toFixed(0)}" y="${(162 - bh).toFixed(0)}" text-anchor="middle" font-size="12" font-weight="700">${e(fmt(v))}</text><text x="${(x + bw / 2).toFixed(0)}" y="188" text-anchor="middle" font-size="11.5" fill="${MUT}">${e(String(l).slice(0, 10))}</text>`;
  }).join('')}</svg>`;
}
export function lines(labels, series, o = {}) {
  if (labels.length < 2) return '<p class="muted small">Choose a longer date range to see a trend.</p>';
  const w = o.w || 560, h = 220, L = 40, R = 160, T = 14, B = 30, mx0 = Math.max(1, ...series.flatMap((s) => s[1])), raw = mx0 / 4, mag = Math.pow(10, Math.floor(Math.log10(raw || 1))), step = Math.max(1, [1, 2, 5, 10].map((m) => m * mag).find((x) => x >= raw) || 10 * mag), mx = Math.ceil(mx0 / step) * step;
  const X = (i) => L + (i * (w - L - R)) / (labels.length - 1), Y = (v) => T + (h - T - B) * (1 - v / mx);
  let g = ''; for (let t = 0; t <= mx; t += step) g += `<line x1="${L}" x2="${w - R}" y1="${Y(t).toFixed(0)}" y2="${Y(t).toFixed(0)}" stroke="${GRID}"/><text x="${L - 6}" y="${(Y(t) + 4).toFixed(0)}" text-anchor="end" font-size="11" fill="${MUT}">${t >= 1e5 ? (t / 1e5).toFixed(1).replace('.0', '') + 'L' : t >= 1000 ? t / 1000 + 'k' : t}</text>`;
  const every = Math.ceil(labels.length / 6);
  labels.forEach((lb, i) => { if (i % every === 0 || i === labels.length - 1) g += `<text x="${X(i).toFixed(0)}" y="${h - 8}" text-anchor="middle" font-size="11" fill="${MUT}">${e(lb)}</text>`; });
  series.forEach(([name, v, c]) => {
    g += `<polyline points="${v.map((x, i) => `${X(i).toFixed(1)},${Y(x).toFixed(1)}`).join(' ')}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>`;
    v.forEach((x, i) => { g += `<circle cx="${X(i).toFixed(1)}" cy="${Y(x).toFixed(1)}" r="9" fill="transparent"><title>${e(labels[i])} – ${e(name)}: ${x}</title></circle>`; });
    const lx = v.length - 1; g += `<circle cx="${X(lx).toFixed(1)}" cy="${Y(v[lx]).toFixed(1)}" r="4" fill="${c}" stroke="#fff" stroke-width="2"/><text x="${(X(lx) + 8).toFixed(0)}" y="${(Y(v[lx]) + 4).toFixed(0)}" font-size="12"><tspan font-weight="700">${v[lx]}</tspan> ${e(name)}</text>`;
  });
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px" role="img">${g}</svg>`;
}
export function split(parts) {
  const tot = parts.reduce((a, p) => a + p[1], 0); if (!tot) return '<p class="muted small">No data for these filters.</p>';
  let x = 0; const w = 600;
  return `<svg viewBox="0 0 ${w} 30" width="100%" style="max-width:${w}px">${parts.filter((p) => p[1]).map(([l, v, c]) => { const bw = (w * v) / tot, r = `<rect x="${(x + 1).toFixed(0)}" y="4" width="${Math.max(2, bw - 2).toFixed(0)}" height="22" rx="4" fill="${c}"><title>${e(l)}: ${v}</title></rect>`; x += bw; return r; }).join('')}</svg>
    <div class="rleg">${parts.map(([l, v, c]) => `<span><i style="background:${c}"></i>${e(l)} <b>${v}</b></span>`).join('')}</div>`;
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
  const offeredIn = studs.filter((s) => s.offeredAt && inR(dayOf(s.offeredAt)));
  const confirmedAll = studs.filter((s) => s.status === 'Enrolment Confirmed');
  const confirmedIn = confirmedAll.filter((s) => inR(dayOf(s.confirmedAt || s.updated || s.offeredAt)) || !F.from);
  const money = rcpts.filter((r) => !r.void && inR(dayOf(r.at)));
  const sum = (a) => a.reduce((x, r) => x + (Number(r.amount) || 0), 0);
  const famLogin = new Set(D.users.filter((u) => u.role === 'parent').map((u) => u.familyId));
  const funnelOf = (Ls) => {
    const mob = new Set(Ls.map((l) => l.mobile));
    const S2 = studs.filter((s) => mob.has(s.familyId) || mob.has(s.parentMobile));
    const reached = Ls.filter((l) => (l.calls || []).some((c) => c && !/not answered/i.test(c.outcome || '')) || l.enquiry);
    const interested = Ls.filter((l) => ['Form sent', 'Enquiry', 'Applied', 'Admitted'].includes(l.stage) || l.enquiry || l.appLogin);
    const enq = Ls.filter((l) => l.enquiry || l.stage === 'Enquiry' || l.appLogin);
    const login = Ls.filter((l) => l.appLogin || famLogin.has(l.mobile));
    const app = S2.filter((s) => s.appSubmitted), paid = S2.filter((s) => s.appFee), slot = S2.filter((s) => stIdx(s) >= 3), off = S2.filter((s) => stIdx(s) >= 6), conf = S2.filter((s) => s.status === 'Enrolment Confirmed');
    const f = [['Leads + online enquiries', Ls.length], ['Reached on the phone', reached.length], ['Interested', interested.length], ['Enquiry form filled', enq.length], ['App login given', login.length], ['Application submitted', app.length], ['₹500 paid', paid.length], ['Slot attended', slot.length], ['Admission offered', off.length], ['Enrolment confirmed', conf.length]];
    // anyone who reached a later step also passed the earlier ones (a family that applied was certainly interested)
    for (let i = f.length - 2; i >= 0; i--) f[i][1] = Math.max(f[i][1], f[i + 1][1]);
    return f;
  };
  const funnelRows = (f) => f.map((r, i) => [r[0], r[1], i ? pct(r[1], f[i - 1][1]) + ' of previous' : '']);
  // weekly buckets over the filter range (or the last 8 weeks)
  const to = F.to || today, from = F.from && F.from <= addD(to, -21) ? F.from : addD(to, -55);   // trends: at least 8 weeks
  const wks = []; for (let w = weekStart(from); w <= to; w = addD(w, 7)) wks.push(w);
  const perWeek = (arr, dayf) => wks.map((w) => arr.filter((x) => { const d = dayf(x); return d >= w && d < addD(w, 7); }).length);
  const out = { kpis: [], charts: [], table: null };
  const T = (title, cols, rows, chips) => (out.table = { title, cols, rows, chips });

  if (k === 'summary') {
    out.kpis = [['Leads', leads.length], ['Applications', appIn.length], ['₹500 paid', paidIn.length, pct(paidIn.length, appIn.length) + ' of applications'], ['Slots attended', attended.length, `${studs.filter((s) => s.status === 'Slot booked' && slotPast(s) && inR(s.slot.date)).length} not marked / did not come`], ['Confirmed', confirmedAll.length, 'in total'], ['Collected', short(sum(money))]];
    const f = funnelOf(leads.length || F.from ? leads : leadsAll);
    out.charts.push({ title: 'Conversion funnel', sub: 'Each step and how many moved on to the next one', html: hbars(funnelRows(f), { w: 640, lw: 200 }) });
    out.charts.push({ title: 'Leads and applications per week', sub: 'Week starting', html: lines(wks.map(dmyS), [['leads', perWeek(leadsAll, leadDay), BLUE], ['applications', perWeek(studs, (s) => dayOf(s.appSubmittedAt)), ORANGE]]) });
    const bySrc = countBy(leads, srcOf);
    out.charts.push({ title: 'Where the leads came from', sub: 'Leads by source in this period', html: hbars(sortedRows(bySrc).map(([s, n]) => [s, n]), { color: BLUE, lw: 170 }) });
    const need = [['Enquiries with no app login yet', D.leads.filter((l) => l.stage === 'Enquiry' && !l.appLogin && X.okC(l)).length, 'Follow-up → 1b'],
      ['₹500 paid but no slot booked', studs.filter((s) => s.appFee && s.status === 'Application submitted' && !s.slot).length, 'Interaction Slots'],
      ['Slots in the past still "booked" (did not come?)', studs.filter((s) => s.status === 'Slot booked' && slotPast(s)).length, 'Interaction Slots'],
      ['Concessions waiting for approval', D.concessions.filter((c) => c.status === 'pending' && X.okC(c)).length, 'Concessions'],
      ['Balance fees overdue', studs.filter((s) => s.status === 'Admission Offered' && H.feeInfo(s).balance > 0 && H.feeInfo(s).due < today).length, 'Payments']];
    T('Needs attention', ['What', 'How many', 'Where'], need);
  }
  if (k === 'leads') {
    const conf = (Ls) => { const mob = new Set(Ls.map((l) => l.mobile)); return studs.filter((s) => s.status === 'Enrolment Confirmed' && (mob.has(s.familyId) || mob.has(s.parentMobile))).length; };
    const bySrc = {}; leads.forEach((l) => { (bySrc[srcOf(l)] = bySrc[srcOf(l)] || []).push(l); });
    const srcRows = Object.entries(bySrc).sort((a, b) => b[1].length - a[1].length);
    out.kpis = [['Leads', leads.length], ['Sources', srcRows.length], ['Top source', srcRows[0] ? srcRows[0][0] : '–', srcRows[0] ? srcRows[0][1].length + ' leads' : ''], ['Interested', leads.filter((l) => ['Form sent', 'Enquiry', 'Applied', 'Admitted'].includes(l.stage) || l.appLogin).length], ['Lost / not interested', leads.filter((l) => l.stage === 'Lost').length], ['Wrong numbers', leads.filter((l) => l.stage === 'Junk').length]];
    out.charts.push({ title: 'Leads by source', sub: 'with confirmed admissions and conversion', html: hbars(srcRows.map(([s, L]) => { const c = conf(L); return [s, L.length, `${c} confirmed · ${pct(c, L.length)}`]; }), { color: BLUE, lw: 170, w: 720 }) });
    out.charts.push({ title: 'Leads per week', sub: 'Week starting', html: lines(wks.map(dmyS), [['leads', perWeek(leadsAll, leadDay), BLUE]]) });
    out.charts.push({ title: 'Class asked for', sub: 'first child of each lead', html: cols(H.GRADES.map((g) => [g.replace('Grade ', 'Gr '), leads.filter((l) => ((l.children || [])[0] || {}).grade === g).length]).filter((r) => r[1])) });
    out.charts.push({ title: 'Top areas', sub: 'where families live (as typed)', html: hbars(sortedRows(countBy(leads, (l) => String(l.area || '').trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 30)), 12), { lw: 200 }) });
    T('All leads in this period', ['Date', 'Lead no.', 'Parent', 'Mobile', 'Source', 'Campus', 'Class', 'Area', 'Stage', 'Caller', 'Calls'], leads.map((l) => [leadDay(l), l.leadNo || '', l.parentName || '', l.mobile || '', srcOf(l), H.cshort(campOf(l)), ((l.children || [])[0] || {}).grade || '', l.area || '', l.stage || '', l.telecaller || '', (l.calls || []).length]));
  }
  if (k === 'calls') {
    const calls = []; leadsAll.forEach((l) => (l.calls || []).forEach((c) => { if (c && inR(dayOf(c.at))) calls.push({ ...c, lead: l }); }));
    const by = {}; calls.forEach((c) => { const b = (by[c.by || '?'] = by[c.by || '?'] || { n: 0, reached: 0, int: 0, lost: 0, na: 0 }); b.n++; if (/not answered/i.test(c.outcome || '')) b.na++; else b.reached++; if (/^Interested/.test(c.outcome || '')) b.int++; if (/Not interested|Out of area|another school|Fees too high/i.test(c.outcome || '')) b.lost++; });
    const resp = {}; leads.forEach((l) => { const f = (l.calls || [])[0]; if (f && f.at && (l.leadDate || l.created)) { const ms = new Date(f.at) - new Date(String(l.leadDate || '').length > 10 ? l.leadDate : l.created?.toDate ? l.created.toDate() : l.leadDate); if (ms >= 0 && ms < 60 * 864e5) (resp[f.by || '?'] = resp[f.by || '?'] || []).push(ms / 36e5); } });
    const avgH = (a) => (a && a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
    const overdue = leadsAll.filter((l) => l.nextCall && dayOf(l.nextCall) < today && !['Lost', 'Junk', 'Applied', 'Admitted'].includes(l.stage));
    out.kpis = [['Calls made', calls.length], ['Reached', calls.filter((c) => !/not answered/i.test(c.outcome || '')).length, pct(calls.filter((c) => !/not answered/i.test(c.outcome || '')).length, calls.length)], ['Interested', calls.filter((c) => /^Interested/.test(c.outcome || '')).length], ['Follow-ups overdue', overdue.length, '', overdue.length ? 'n' : ''], ['Callers', Object.keys(by).length], ['Avg time to first call', avgH([].concat(...Object.values(resp))) !== null ? avgH([].concat(...Object.values(resp))) + ' h' : '–']];
    out.charts.push({ title: 'Calls by caller', sub: 'in this period', html: hbars(Object.entries(by).sort((a, b) => b[1].n - a[1].n).map(([n, b]) => [n, b.n, `${b.int} interested · ${b.na} not answered`]), { lw: 150, w: 680 }) });
    out.charts.push({ title: 'Call results', sub: 'what the calls ended with', html: hbars(sortedRows(countBy(calls, (c) => c.outcome || 'Not recorded')), { lw: 220 }) });
    out.charts.push({ title: 'Why families said no', sub: 'last result of lost leads', html: hbars(sortedRows(countBy(leads.filter((l) => l.stage === 'Lost'), (l) => ((l.calls || []).slice(-1)[0] || {}).outcome || 'Not recorded')), { lw: 220, color: NAVY }) });
    out.charts.push({ title: 'Calls per day', sub: 'Week starting', html: lines(wks.map(dmyS), [['calls', perWeek(calls, (c) => dayOf(c.at)), BLUE]]) });
    T('By caller', ['Caller', 'Calls', 'Reached', 'Interested', 'Not interested', 'Not answered', 'Avg hours to first call', 'Overdue follow-ups'], Object.entries(by).map(([n, b]) => [n, b.n, b.reached, b.int, b.lost, b.na, avgH(resp[n]) ?? '', overdue.filter((l) => l.telecaller === n).length]));
  }
  if (k === 'funnel') {
    const f = funnelOf(leads.length || F.from ? leads : leadsAll);
    out.kpis = [['Leads', f[0][1]], ['Applied', f[5][1], pct(f[5][1], f[0][1]) + ' of leads'], ['₹500 paid', f[6][1]], ['Offered', f[8][1]], ['Confirmed', f[9][1], pct(f[9][1], f[0][1]) + ' of leads'], ['Target', H.target(), pct(confirmedAll.length, H.target()) + ' reached']];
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
    out.kpis = [['Form links sent', formSent.length], ['Online enquiries', enqs.length], ['Logins given', loginGiven.length], ['Families signed in', signed.length, pct(signed.length, fams.size) + ' of families'], ['Forms started, not sent', started.length, '', started.length ? 'n' : ''], ['Applications submitted', sub.length]];
    out.charts.push({ title: 'From enquiry to application', sub: 'all families so far', html: hbars([['Families in the app', fams.size], ['Signed in at least once', signed.length], ['Application started', started.length + sub.length], ['Application submitted', sub.length]], { lw: 200 }) });
    out.charts.push({ title: 'Enquiries per week', sub: 'Week starting', html: lines(wks.map(dmyS), [['online enquiries', perWeek(D.enquiries.filter(X.okC), (x) => dayOf(x.created || x.at)), BLUE], ['form links sent', perWeek(leadsAll, (l) => dayOf(l.formSentAt)), ORANGE]]) });
    T('Families not signed in yet', ['Parent', 'Mobile', 'Children', 'Campus', 'Status'], [...fams].filter((f) => !famLogin.has(f)).map((f) => { const ks = studs.filter((s) => s.familyId === f); return [ks[0]?.parentName || '', f, ks.map((s) => s.name).join(', '), H.cshort(campOf(ks[0] || {})), ks[0]?.status || '']; }));
  }
  if (k === 'apps') {
    const A = studs.filter((s) => s.appSubmitted && (inR(dayOf(s.appSubmittedAt)) || !F.from));
    const miss = (s) => H.DOC_LIST.filter((d) => d.req && !d.fx && !((s.application || {}).docs || {})[d.k]).map((d) => d.l || d.k);
    out.kpis = [['Applications', A.length], ['Smart', A.filter((s) => campOf(s) === 'SMART').length], ['Star', A.filter((s) => campOf(s) === 'STAR').length], ['Paper forms', A.filter((s) => s.appFee && s.appFee.paperForm).length], ['Missing documents', A.filter((s) => miss(s).length).length, '', A.filter((s) => miss(s).length).length ? 'n' : ''], ['Age outside the class', A.filter((s) => { const a = H.ageScore(s); return a && a <= 2; }).length]];
    out.charts.push({ title: 'Applications by class', sub: 'both campuses unless filtered', html: cols(H.GRADES.map((g) => [g.replace('Grade ', 'Gr '), A.filter((s) => gradeOf(s) === g).length]).filter((r) => r[1])) });
    out.charts.push({ title: 'Boys and girls', sub: 'from the application form', html: hbars(sortedRows(countBy(A, (s) => (s.application || {}).gender || 'Not given')), { lw: 120 }) });
    out.charts.push({ title: 'Applications per week', sub: 'Week starting', html: lines(wks.map(dmyS), [['applications', perWeek(studs, (s) => dayOf(s.appSubmittedAt)), BLUE]]) });
    T('Applications', ['Submitted', 'Application No.', 'Child', 'Class', 'Campus', 'Gender', 'Parent', 'Mobile', 'Online / paper', 'Status', 'Missing documents'], A.map((s) => [dayOf(s.appSubmittedAt), s.appSlNo || '', s.name || '', gradeOf(s), H.cshort(campOf(s)), (s.application || {}).gender || '', s.parentName || '', s.parentMobile || '', s.appFee && s.appFee.paperForm ? 'Paper (₹300)' : 'Online', s.status || '', miss(s).join(', ')]));
  }
  if (k === 'slots') {
    const booked = studs.filter((s) => (s.slot && inR(s.slot.date)) || (s.slotCancelled && inR(s.slotCancelled.date)));
    const att = booked.filter((s) => s.slot && stIdx(s) >= 3), coming = booked.filter((s) => s.status === 'Slot booked' && s.slot && !slotPast(s)), noshow = booked.filter((s) => s.status === 'Slot booked' && slotPast(s)), canc = booked.filter((s) => s.slotCancelled && !s.slot);
    const cx = studs.filter((s) => s.slotCancelled && inR(dayOf(s.slotCancelled.at)));
    out.kpis = [['Slots booked', booked.length], ['Attended', att.length, pct(att.length, att.length + noshow.length) + ' turned up'], ['Still coming', coming.length], ['Did not come / not marked', noshow.length, '', noshow.length ? 'n' : ''], ['Cancelled by parents', cx.length], ['Re-booked after cancelling', cx.filter((s) => s.slot).length]];
    out.charts.push({ title: 'What happened to the slots', sub: 'slots dated in this period', html: split([['Attended', att.length, GREEN], ['Booked, still coming', coming.length, BLUE], ['Cancelled', canc.length, YEL], ['Did not come / not marked', noshow.length, RED]]), wide: true });
    out.charts.push({ title: 'Why parents cancelled', sub: `${cx.length} cancellations`, html: hbars(sortedRows(countBy(cx, (s) => s.slotCancelled.reason || 'Not given')), { lw: 220 }) });
    out.charts.push({ title: 'Cancellations by day of the slot', sub: 'which weekday gets cancelled most', html: cols(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => [d, cx.filter((s) => new Date(s.slotCancelled.date + 'T12:00:00Z').getUTCDay() === i + 1).length])) });
    const reasons = [...new Set(cx.map((s) => s.slotCancelled.reason || 'Not given'))];
    T('Every cancellation', ['Cancelled on', 'Child', 'Class', 'Campus', 'Parent', 'Mobile', 'Slot cancelled', 'Reason', 'Note', 'Now'], cx.map((s) => [dayOf(s.slotCancelled.at), s.name, gradeOf(s), H.cshort(campOf(s)), s.parentName || '', s.parentMobile || '', `${s.slotCancelled.date} ${s.slotCancelled.time || ''}`, s.slotCancelled.reason || '', s.slotCancelled.note || '', s.slot ? 'Re-booked ' + s.slot.date : 'No new slot yet']), { col: 7, values: reasons });
    out.extraTable = { title: 'Did not come / not marked', cols: ['Slot date', 'Child', 'Class', 'Campus', 'Parent', 'Mobile'], rows: noshow.map((s) => [s.slot.date, s.name, gradeOf(s), H.cshort(campOf(s)), s.parentName || '', s.parentMobile || '']) };
  }
  if (k === 'decisions') {
    const off = studs.filter((s) => stIdx(s) >= 6), notOff = studs.filter((s) => s.status === 'Admission could not be offered'), wd = studs.filter((s) => s.status === 'Withdrawn');
    const cap = []; ['SMART', 'STAR'].filter((c) => !F.campus || c === F.campus).forEach((c) => H.classList(c).forEach((x) => { const filled = studs.filter((s) => campOf(s) === c && gradeOf(s) === x.g && stIdx(s) >= 6).length; cap.push([`${c === 'STAR' ? 'Star' : 'Smart'} ${x.g}`, filled, (x.cap || 30) * (x.s || ['A']).length]); }));
    const seats = cap.reduce((a, r) => a + r[2], 0), filled = cap.reduce((a, r) => a + r[1], 0);
    out.kpis = [['Offered', off.length], ['Confirmed', confirmedAll.length], ['Could not be offered', notOff.length], ['Withdrawn', wd.length], ['Seats filled', `${filled} / ${seats}`, pct(filled, seats)], ['Seats left', seats - filled]];
    out.charts.push({ title: 'Seats filled by class', sub: 'offered or confirmed, against places', html: hbars(cap.map(([l, f, c]) => [l, f, `of ${c} · ${pct(f, c)}`]), { lw: 140, w: 680 }) });
    T('Admissions offered', ['Admission No.', 'Child', 'Class', 'Campus', 'Parent', 'Mobile', 'Status', 'Balance'], off.map((s) => [s.admissionNo || '', s.name, gradeOf(s), H.cshort(campOf(s)), s.parentName || '', s.parentMobile || '', s.status, inr(H.feeInfo(s).balance)]));
  }
  if (k === 'fees') {
    const due = studs.filter((s) => s.status === 'Admission Offered' && H.feeInfo(s).balance > 0);
    const over = due.filter((s) => H.feeInfo(s).due < today);
    out.kpis = [['Collected', short(sum(money))], ['Receipts', money.length], ['Online', short(sum(money.filter((r) => /online|cashfree/i.test(r.mode || '') || r.by === 'Cashfree')))], ['At the office', short(sum(money.filter((r) => !(/online|cashfree/i.test(r.mode || '') || r.by === 'Cashfree'))))], ['Balance due', short(due.reduce((a, s) => a + H.feeInfo(s).balance, 0)), due.length + ' families'], ['Overdue', over.length, short(over.reduce((a, s) => a + H.feeInfo(s).balance, 0)), over.length ? 'n' : '']];
    const by = (f) => { const m = {}; money.forEach((r) => { const k2 = f(r); m[k2] = (m[k2] || 0) + (Number(r.amount) || 0); }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
    out.charts.push({ title: 'Collected by fee', sub: 'in this period', html: hbars(by((r) => r.feeName || r.kind || 'Fee'), { fmt: inr, color: BLUE, lw: 200 }) });
    out.charts.push({ title: 'By payment mode', sub: '', html: hbars(by((r) => String(r.mode || 'Not recorded').replace(/ \(.*\)$/, '')), { fmt: inr, lw: 200 }) });
    out.charts.push({ title: 'Collected per week', sub: 'Week starting (₹)', html: lines(wks.map(dmyS), [['₹ collected', wks.map((w) => sum(money.filter((r) => dayOf(r.at) >= w && dayOf(r.at) < addD(w, 7)))), BLUE]]) });
    T('Receipts register', ['Receipt no.', 'Date', 'Child', 'Class', 'Campus', 'Fee', 'Amount', 'Mode', 'Reference', 'Received by'], money.slice().sort((a, b) => String(b.at).localeCompare(String(a.at))).map((r) => [r.rno || '', dayOf(r.at), r.name || '', r.grade || '', H.cshort(r.campus), r.feeName || r.kind || '', Number(r.amount) || 0, r.mode || '', r.ref || '', r.receivedBy || r.by || '']));
    out.extraTable = { title: 'Balance due', cols: ['Child', 'Class', 'Campus', 'Parent', 'Mobile', 'Balance', 'Due by', 'Overdue?'], rows: due.map((s) => { const f = H.feeInfo(s); return [s.name, gradeOf(s), H.cshort(campOf(s)), s.parentName || '', s.parentMobile || '', f.balance, f.due, f.due < today ? 'Overdue' : '']; }) };
  }
  if (k === 'conc') {
    const C = D.concessions.filter((c) => X.okC(c) && (inR(dayOf(c.requestedAt)) || !F.from));
    const ap = C.filter((c) => c.status === 'approved');
    out.kpis = [['Asked for', C.length], ['Approved', ap.length], ['Waiting', C.filter((c) => c.status === 'pending').length, '', C.some((c) => c.status === 'pending') ? 'n' : ''], ['Not approved', C.filter((c) => c.status === 'rejected').length], ['Value approved (about)', short(ap.reduce((a, c) => a + (Number(c.estimate) || 0), 0))], ['Children with a concession', new Set(ap.map((c) => c.studentId)).size]];
    out.charts.push({ title: 'Concessions by type', sub: 'approved', html: hbars(sortedRows(countBy(ap, (c) => c.label)), { lw: 230 }) });
    out.charts.push({ title: 'Approved by', sub: '', html: hbars(sortedRows(countBy(ap, (c) => c.decidedBy)), { lw: 160 }) });
    T('All concessions', ['Asked on', 'Child', 'Class', 'Campus', 'Concession', 'How much', 'On', 'About ₹', 'Reason', 'Status', 'Asked by', 'Decided by'], C.map((c) => [dayOf(c.requestedAt), c.studentName, c.grade, H.cshort(c.campus), c.label, c.mode === 'pct' ? c.value + '%' : inr(c.value), c.appliesToName || '', c.estimate || '', c.reason || '', c.status, c.requestedBy?.name || '', c.decidedBy || '']));
  }
  if (k === 'parents') {
    const fams = [...new Set(studs.map((s) => s.familyId).filter(Boolean))];
    const P = D.users.filter((u) => u.role === 'parent' && fams.includes(u.familyId));
    const notif = P.filter((u) => (u.fcm || []).length);
    out.kpis = [['Families', fams.length], ['Signed in', P.length, pct(P.length, fams.length)], ['Notifications on', notif.length, pct(notif.length, P.length) + ' of signed in'], ['Never signed in', fams.length - P.length, '', fams.length - P.length ? 'n' : ''], ['Applications submitted', studs.filter((s) => s.appSubmitted).length], ['Paid online', rcpts.filter((r) => r.by === 'Cashfree').length]];
    out.charts.push({ title: 'Parent app use', sub: '', html: hbars([['Families in the app', fams.length], ['Signed in at least once', P.length], ['Notifications turned on', notif.length]], { lw: 200 }) });
    T('Parents', ['Parent', 'Mobile', 'Children', 'Signed in', 'Notifications'], fams.map((f) => { const u = D.users.find((x) => x.role === 'parent' && x.familyId === f), ks = studs.filter((s) => s.familyId === f); return [ks[0]?.parentName || '', f, ks.map((s) => s.name).join(', '), u ? 'Yes' : 'No', u && (u.fcm || []).length ? 'On' : 'Off']; }));
  }
  if (k === 'recruit') {
    const V = D.vacancies, Cn = D.candidates.filter((c) => inR(dayOf(c.created || c.appliedAt || c.date)) || !F.from);
    const post = (c) => c.position || c.post || 'Not given';
    out.kpis = [['Vacancies', V.length], ['Open', V.filter((v) => !/filled|closed/i.test(v.status || '')).length], ['Candidates', Cn.length], ['Selected', Cn.filter((c) => /select|offer|join/i.test(c.status || '')).length], ['Not selected', Cn.filter((c) => /reject|not selected|fail/i.test(c.status || '')).length], ['Question papers made', D.papers.filter((p) => inR(dayOf(p.created || p.date)) || !F.from).length]];
    out.charts.push({ title: 'Candidates by post', sub: '', html: hbars(sortedRows(countBy(Cn, post), 15), { lw: 230 }) });
    out.charts.push({ title: 'Candidates by status', sub: '', html: hbars(sortedRows(countBy(Cn, (c) => c.status || 'New')), { lw: 200 }) });
    T('Candidates', ['Name', 'Post', 'Mobile', 'Status', 'Round 1', 'Applied'], Cn.map((c) => [c.name || '', post(c), c.mobile || '', c.status || '', c.r1Score != null ? c.r1Score : '', dayOf(c.created || c.appliedAt || c.date)]));
  }
  if (k === 'staff') {
    const St = D.users.filter((u) => u.role && !['parent', 'backup', 'server'].includes(u.role));
    out.kpis = [['Staff logins', St.length], ['Management', St.filter((u) => u.role === 'admin').length], ['Admin office', St.filter((u) => u.role === 'office').length], ['Call desk', St.filter((u) => u.role === 'calldesk').length], ['Teachers', St.filter((u) => u.role === 'teacher').length], ['Notifications on', St.filter((u) => (u.fcm || []).length).length]];
    out.charts.push({ title: 'Logins by role', sub: '', html: hbars(sortedRows(countBy(St, (u) => H.roleName(u.role))), { lw: 160 }) });
    T('Staff logins', ['Name', 'Role', 'Post', 'Campus', 'Mobile', 'Notifications'], St.map((u) => [u.name || '', H.roleName(u.role), u.staffRole || '', H.cshort(u.campus), u.mobile || '', (u.fcm || []).length ? 'On' : 'Off']));
  }
  return out;
}
