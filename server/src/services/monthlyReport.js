import ExcelJS from 'exceljs'
import { prisma } from '../config/prisma.js'
import { env } from '../config/env.js'
import { sendMail } from './email.js'
import { CHART_WIDTH, INK, columnChart, horizontalBarChart, renderPng } from './reportCharts.js'
import { complaintWhereForUser } from '../utils/scope.js'
import { CELL_ROLES, DEPARTMENT_BY_CELL_ROLE } from '../utils/cellRoles.js'

// Monthly complaint statistics for a Principal: the previous calendar month
// (IST), scoped exactly like the Principal's dashboard, emailed with inline
// chart images and an Excel sheet of every complaint raised in the month.

const IST_OFFSET_MS = 330 * 60 * 1000 // India has no DST, so a fixed offset is exact.
const DAY_MS = 24 * 60 * 60 * 1000
const TREND_MONTHS = 6

// Kept in step with client/src/lib/colors.js so the email matches the dashboard.
const STATUS_ORDER = ['OPEN', 'IN_PROGRESS', 'ASSIGNED_TO_MAINTAINER', 'MAINTAINER_COMPLETED', 'RESOLVED', 'CLOSED', 'REJECTED']
const STATUS_LABEL = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  ASSIGNED_TO_MAINTAINER: 'Assigned to maintainer',
  MAINTAINER_COMPLETED: 'Maintainer completed',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
  REJECTED: 'Rejected',
}
const STATUS_COLOR = {
  OPEN: '#fab219',
  IN_PROGRESS: '#2a78d6',
  ASSIGNED_TO_MAINTAINER: '#8b5cf6',
  MAINTAINER_COMPLETED: '#1baf7a',
  RESOLVED: '#0ca30c',
  CLOSED: '#52514e',
  REJECTED: '#d03b3b',
}
const CATEGORY_ORDER = ['INFRASTRUCTURE', 'FACILITIES', 'CLEANLINESS', 'FOOD', 'DISCIPLINE', 'OTHERS']
const CATEGORY_LABEL = {
  INFRASTRUCTURE: 'Infrastructure',
  FACILITIES: 'Facilities',
  CLEANLINESS: 'Cleanliness',
  FOOD: 'Food',
  DISCIPLINE: 'Discipline',
  OTHERS: 'Others',
}
const CATEGORY_COLOR = {
  INFRASTRUCTURE: '#2a78d6',
  FACILITIES: '#eb6834',
  CLEANLINESS: '#1baf7a',
  FOOD: '#eda100',
  DISCIPLINE: '#e87ba4',
  OTHERS: '#4a3aa7',
}
// One hue for one metric over time: the report month in full strength,
// earlier months a lighter step of the same blue.
const TREND_COLOR = '#2a78d6'
const TREND_COLOR_SOFT = '#a9c9f0'

// Work is finished (or will never happen) in these states.
const DONE_STATUSES = ['RESOLVED', 'CLOSED', 'REJECTED']

// ---------- month arithmetic (IST) ----------

export function monthKey(year, monthIndex) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`
}

export function istParts(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS)
  return { year: ist.getUTCFullYear(), month: ist.getUTCMonth(), day: ist.getUTCDate(), hour: ist.getUTCHours() }
}

/** "YYYY-MM" of the month before the IST calendar month containing `now`. */
export function previousMonthKey(now = new Date()) {
  const { year, month } = istParts(now)
  const d = new Date(Date.UTC(year, month - 1, 1)) // Date.UTC rolls month -1 back into December.
  return monthKey(d.getUTCFullYear(), d.getUTCMonth())
}

/** UTC instants bounding an IST calendar month; `shift` moves by whole months. */
function monthRange(key, shift = 0) {
  const [y, m] = key.split('-').map(Number)
  const start = new Date(Date.UTC(y, m - 1 + shift, 1) - IST_OFFSET_MS)
  const end = new Date(Date.UTC(y, m + shift, 1) - IST_OFFSET_MS)
  const d = new Date(Date.UTC(y, m - 1 + shift, 1))
  return {
    key: monthKey(d.getUTCFullYear(), d.getUTCMonth()),
    start,
    end,
    days: Math.round((end - start) / DAY_MS),
    label: d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    shortLabel: d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' }),
  }
}

function istDayOfMonth(date) {
  return new Date(date.getTime() + IST_OFFSET_MS).getUTCDate()
}

function formatDate(date) {
  return date ? date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : ''
}

function formatDuration(ms) {
  if (ms == null) return '—'
  const hours = ms / (60 * 60 * 1000)
  if (hours < 24) return `${Math.max(1, Math.round(hours))} hr`
  const days = hours / 24
  return `${days.toFixed(days < 10 ? 1 : 0)} days`
}

function departmentFor(role) {
  if (CELL_ROLES.includes(role)) return DEPARTMENT_BY_CELL_ROLE[role]
  if (role === 'FACULTY') return 'Faculty Incharge'
  return 'Dean Infra'
}

// ---------- data ----------

/**
 * Gathers every number the report shows. `scopeWhere` is a Prisma complaint
 * filter — for a Principal, complaintWhereForUser() so it matches the dashboard.
 */
export async function collectMonthlyStats(key, scopeWhere, now = new Date()) {
  const month = monthRange(key)
  const previous = monthRange(key, -1)
  const trendStart = monthRange(key, -(TREND_MONTHS - 1)).start
  const inMonth = { gte: month.start, lt: month.end }

  const [raised, previousCount, resolvedInMonth, closedInMonth, trendRows, pendingNow] = await Promise.all([
    prisma.complaint.findMany({
      where: { ...scopeWhere, createdAt: inMonth },
      orderBy: { createdAt: 'asc' },
      include: {
        hostel: { select: { name: true } },
        student: { select: { usn: true, firstName: true, lastName: true } },
        assignedTo: { select: { role: true } },
        maintainer: { select: { loginId: true, name: true } },
      },
    }),
    prisma.complaint.count({ where: { ...scopeWhere, createdAt: { gte: previous.start, lt: previous.end } } }),
    prisma.complaint.findMany({ where: { ...scopeWhere, resolvedAt: inMonth }, select: { createdAt: true, resolvedAt: true } }),
    prisma.complaint.count({ where: { ...scopeWhere, closedAt: inMonth } }),
    prisma.complaint.findMany({ where: { ...scopeWhere, createdAt: { gte: trendStart, lt: month.end } }, select: { createdAt: true } }),
    prisma.complaint.findMany({
      where: { ...scopeWhere, status: { notIn: DONE_STATUSES } },
      orderBy: { createdAt: 'asc' },
      select: { complaintNo: true, category: true, status: true, createdAt: true, statusChangedAt: true, hostel: { select: { name: true } } },
    }),
  ])

  const count = (list, keyOf) => list.reduce((acc, item) => acc.set(keyOf(item), (acc.get(keyOf(item)) ?? 0) + 1), new Map())

  const byStatus = count(raised, (c) => c.status)
  const byCategory = count(raised, (c) => c.category)
  const byDay = count(raised, (c) => istDayOfMonth(c.createdAt))

  const hostels = new Map()
  const departments = new Map()
  for (const c of raised) {
    for (const [map, name] of [[hostels, c.hostel.name], [departments, departmentFor(c.assignedTo.role)]]) {
      const row = map.get(name) ?? { name, raised: 0, resolved: 0, rejected: 0, pending: 0 }
      row.raised += 1
      if (c.status === 'REJECTED') row.rejected += 1
      else if (DONE_STATUSES.includes(c.status)) row.resolved += 1
      else row.pending += 1
      map.set(name, row)
    }
  }

  const trendCounts = count(trendRows, (c) => {
    const ist = new Date(c.createdAt.getTime() + IST_OFFSET_MS)
    return monthKey(ist.getUTCFullYear(), ist.getUTCMonth())
  })
  const trend = Array.from({ length: TREND_MONTHS }, (_, i) => {
    const m = monthRange(key, i - (TREND_MONTHS - 1))
    return { key: m.key, label: m.shortLabel, value: trendCounts.get(m.key) ?? 0 }
  })

  const resolutionMs = resolvedInMonth.map((c) => c.resolvedAt - c.createdAt)
  const overdueCutoff = now.getTime() - 7 * DAY_MS

  return {
    month,
    previous: { label: previous.label, count: previousCount },
    generatedAt: now,
    complaints: raised,
    totals: {
      raised: raised.length,
      resolvedInMonth: resolvedInMonth.length,
      closedInMonth,
      rejected: byStatus.get('REJECTED') ?? 0,
      pendingFromMonth: raised.filter((c) => !DONE_STATUSES.includes(c.status)).length,
      avgResolutionMs: resolutionMs.length ? resolutionMs.reduce((a, b) => a + b, 0) / resolutionMs.length : null,
      pendingNow: pendingNow.length,
      overdueNow: pendingNow.filter((c) => c.statusChangedAt.getTime() <= overdueCutoff).length,
    },
    byStatus: STATUS_ORDER.map((s) => ({ key: s, label: STATUS_LABEL[s], value: byStatus.get(s) ?? 0, color: STATUS_COLOR[s] })).filter((r) => r.value > 0),
    byCategory: CATEGORY_ORDER.map((c) => ({ key: c, label: CATEGORY_LABEL[c], value: byCategory.get(c) ?? 0, color: CATEGORY_COLOR[c] })),
    byHostel: [...hostels.values()].sort((a, b) => b.raised - a.raised || a.name.localeCompare(b.name)),
    byDepartment: [...departments.values()].sort((a, b) => b.raised - a.raised || a.name.localeCompare(b.name)),
    daily: Array.from({ length: month.days }, (_, i) => ({ day: i + 1, value: byDay.get(i + 1) ?? 0 })),
    trend,
    oldestPending: pendingNow.slice(0, 5),
  }
}

// ---------- charts ----------

function buildCharts(stats) {
  const charts = []
  const add = (cid, title, svg) => charts.push({ cid, title, png: renderPng(svg) })

  const peak = Math.max(...stats.daily.map((d) => d.value))
  add(
    'daily',
    `Complaints raised per day — ${stats.month.label}`,
    columnChart(
      stats.daily.map((d) => ({ label: String(d.day), value: d.value, color: TREND_COLOR })),
      { labelEvery: 3, valueLabels: (col) => col.value === peak },
    ),
  )
  add('category', 'Complaints by category', horizontalBarChart(stats.byCategory))
  if (stats.byHostel.length) {
    add('hostel', 'Complaints by hostel', horizontalBarChart(stats.byHostel.map((h) => ({ label: h.name, value: h.raised, color: TREND_COLOR }))))
  }
  if (stats.byStatus.length) {
    add('status', `Current status of ${stats.month.label} complaints`, horizontalBarChart(stats.byStatus))
  }
  add(
    'trend',
    `Monthly trend — last ${TREND_MONTHS} months`,
    columnChart(
      stats.trend.map((t) => ({ label: t.label, value: t.value, color: t.key === stats.month.key ? TREND_COLOR : TREND_COLOR_SOFT })),
      { height: 220 },
    ),
  )
  return charts
}

// ---------- email ----------

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function changeText(current, previous) {
  if (!previous) return current ? 'no complaints the month before' : 'same as the month before'
  const pct = Math.round(((current - previous) / previous) * 100)
  if (pct === 0) return 'same as the month before'
  return `${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}% vs ${previous} the month before`
}

function tile(label, value, note) {
  return `<td width="25%" valign="top" style="padding:6px">
  <div style="border:1px solid #e1e0d9;border-radius:8px;padding:12px;background:#ffffff">
    <div style="font-size:12px;color:${INK.secondary}">${esc(label)}</div>
    <div style="font-size:24px;font-weight:bold;color:${INK.primary};margin-top:4px">${esc(value)}</div>
    <div style="font-size:11px;color:${INK.muted};margin-top:4px">${esc(note)}</div>
  </div>
</td>`
}

function table(headers, rows) {
  // Numbers right-aligned so digits line up; text stays left.
  const align = (i) => (typeof rows[0]?.[i] === 'number' ? 'right' : 'left')
  const th = headers
    .map((h, i) => `<th style="text-align:${align(i)};padding:8px;border-bottom:1px solid ${INK.baseline};font-size:12px;color:${INK.secondary}">${esc(h)}</th>`)
    .join('')
  const body = rows
    .map(
      (row) =>
        `<tr>${row
          .map((cell, i) => `<td style="text-align:${align(i)};padding:8px;border-bottom:1px solid ${INK.grid};font-size:13px;color:${INK.primary}">${esc(cell)}</td>`)
          .join('')}</tr>`,
    )
    .join('')
  return `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:8px 0 24px">${`<tr>${th}</tr>`}${body}</table>`
}

function sectionTitle(text) {
  return `<h3 style="font-size:15px;color:${INK.primary};margin:28px 0 8px">${esc(text)}</h3>`
}

export function buildReportEmail({ stats, recipientName, scopeName, charts, imageSrc = (cid) => `cid:${cid}` }) {
  const t = stats.totals
  const asOn = formatDate(stats.generatedAt)
  const portal = env.clientOrigin[0]

  const intro = t.raised
    ? `${t.raised} complaint${t.raised === 1 ? ' was' : 's were'} raised in ${stats.month.label} (${changeText(t.raised, stats.previous.count)}). ${t.resolvedInMonth} complaint${t.resolvedInMonth === 1 ? ' was' : 's were'} resolved during the month, and ${t.pendingFromMonth} of this month's complaints ${t.pendingFromMonth === 1 ? 'is' : 'are'} still being worked on.`
    : `No complaints were raised in ${stats.month.label}.`

  const chartHtml = charts
    .map(
      (c) => `${sectionTitle(c.title)}
<img src="${imageSrc(c.cid)}" width="${CHART_WIDTH}" alt="${esc(c.title)}" style="display:block;width:100%;max-width:${CHART_WIDTH}px;height:auto;border:1px solid ${INK.grid};border-radius:8px" />`,
    )
    .join('\n')

  const html = `<div style="background:#f9f9f7;padding:16px 0">
<div style="font-family:Arial,Helvetica,sans-serif;max-width:${CHART_WIDTH + 40}px;margin:0 auto;padding:20px;background:${INK.surface};color:${INK.primary}">
  <h2 style="color:#4338ca;margin:0 0 4px">Hostel complaints report — ${esc(stats.month.label)}</h2>
  <div style="font-size:13px;color:${INK.secondary}">${esc(scopeName)}</div>
  <p style="line-height:1.55;margin-top:20px">Dear ${esc(recipientName)},</p>
  <p style="line-height:1.55">Please find below the hostel complaint statistics for ${esc(stats.month.label)}. ${esc(intro)}</p>

  <table width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0"><tr>
    ${tile('Complaints raised', t.raised, changeText(t.raised, stats.previous.count))}
    ${tile('Resolved during month', t.resolvedInMonth, `${t.closedInMonth} closed by students`)}
    ${tile('Avg. resolution time', formatDuration(t.avgResolutionMs), 'raised → resolved')}
    ${tile('Pending now', t.pendingNow, `${t.overdueNow} stuck for 7+ days, as on ${asOn}`)}
  </tr></table>

  ${chartHtml}

  ${stats.byHostel.length ? sectionTitle('Hostel-wise summary') + table(['Hostel', 'Raised', 'Resolved / closed', 'Rejected', 'Pending'], stats.byHostel.map((h) => [h.name, h.raised, h.resolved, h.rejected, h.pending])) : ''}
  ${stats.byDepartment.length ? sectionTitle('Department-wise summary') + table(['Handled by', 'Raised', 'Resolved / closed', 'Rejected', 'Pending'], stats.byDepartment.map((d) => [d.name, d.raised, d.resolved, d.rejected, d.pending])) : ''}
  ${stats.oldestPending.length ? sectionTitle(`Oldest pending complaints (as on ${asOn})`) + table(['Complaint No.', 'Hostel', 'Status', 'Raised on'], stats.oldestPending.map((c) => [c.complaintNo, c.hostel.name, STATUS_LABEL[c.status], formatDate(c.createdAt)])) : ''}

  <p style="line-height:1.55">The attached Excel file lists every complaint raised in ${esc(stats.month.label)}. For live figures, sign in to the <a href="${esc(portal)}">KLS Hostel Portal</a>.</p>
  <p style="margin-top:24px;line-height:1.55">Regards,<br />KLS Hostel Portal<br />Karnataka Law Society</p>
  <hr style="border:none;border-top:1px solid ${INK.grid};margin:24px 0" />
  <p style="font-size:12px;color:${INK.muted}">This is an automated monthly report sent on the 1st of every month. Please do not reply to this email.</p>
</div>
</div>`

  const text = [
    `Hostel complaints report — ${stats.month.label}`,
    scopeName,
    '',
    `Dear ${recipientName},`,
    '',
    intro,
    '',
    `Complaints raised: ${t.raised} (${changeText(t.raised, stats.previous.count)})`,
    `Resolved in month: ${t.resolvedInMonth} (${t.closedInMonth} closed by students)`,
    `Average resolution time: ${formatDuration(t.avgResolutionMs)}`,
    `Pending now: ${t.pendingNow} (${t.overdueNow} stuck for 7+ days, as on ${asOn})`,
    '',
    'By category:',
    ...stats.byCategory.map((c) => `  ${c.label}: ${c.value}`),
    '',
    'By hostel (raised / resolved / rejected / pending):',
    ...stats.byHostel.map((h) => `  ${h.name}: ${h.raised} / ${h.resolved} / ${h.rejected} / ${h.pending}`),
    '',
    `Charts are shown in the HTML version of this email; the attached Excel file lists every complaint. Portal: ${portal}`,
    '',
    'Regards,',
    'KLS Hostel Portal',
    'Karnataka Law Society',
  ].join('\n')

  return { html, text }
}

// ---------- Excel attachment ----------

export async function buildReportWorkbook(stats, scopeName) {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'KLS Hostel Portal'

  const summary = workbook.addWorksheet('Summary')
  summary.columns = [{ width: 32 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }]
  const t = stats.totals
  summary.addRows([
    [`Hostel complaints report — ${stats.month.label}`],
    [scopeName],
    [],
    ['Complaints raised', t.raised],
    [`Complaints raised in ${stats.previous.label}`, stats.previous.count],
    ['Resolved during the month', t.resolvedInMonth],
    ['Closed by students during the month', t.closedInMonth],
    ['Rejected', t.rejected],
    ['Still pending (from this month)', t.pendingFromMonth],
    ['Average resolution time', formatDuration(t.avgResolutionMs)],
    [`Pending now (as on ${formatDate(stats.generatedAt)})`, t.pendingNow],
    ['Pending 7+ days in current status', t.overdueNow],
    [],
    ['Category', 'Raised'],
    ...stats.byCategory.map((c) => [c.label, c.value]),
    [],
    ['Hostel', 'Raised', 'Resolved / closed', 'Rejected', 'Pending'],
    ...stats.byHostel.map((h) => [h.name, h.raised, h.resolved, h.rejected, h.pending]),
    [],
    ['Handled by', 'Raised', 'Resolved / closed', 'Rejected', 'Pending'],
    ...stats.byDepartment.map((d) => [d.name, d.raised, d.resolved, d.rejected, d.pending]),
  ])
  summary.getRow(1).font = { bold: true, size: 14 }
  summary.eachRow((row) => {
    if (['Category', 'Hostel', 'Handled by'].includes(row.getCell(1).value)) row.font = { bold: true }
  })

  const sheet = workbook.addWorksheet('Complaints')
  sheet.columns = [
    { header: 'Complaint No.', key: 'no', width: 18 },
    { header: 'Raised on', key: 'raised', width: 14 },
    { header: 'Hostel', key: 'hostel', width: 24 },
    { header: 'Room', key: 'room', width: 8 },
    { header: 'Category', key: 'category', width: 15 },
    { header: 'Description', key: 'description', width: 50 },
    { header: 'Raised by', key: 'by', width: 24 },
    { header: 'USN', key: 'usn', width: 14 },
    { header: 'Handled by', key: 'dept', width: 18 },
    { header: 'Maintainer', key: 'maintainer', width: 22 },
    { header: 'Status', key: 'status', width: 22 },
    { header: 'Resolved on', key: 'resolved', width: 14 },
    { header: 'Closed on', key: 'closed', width: 14 },
    { header: 'Remarks', key: 'remarks', width: 40 },
  ]
  sheet.getRow(1).font = { bold: true }
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  for (const c of stats.complaints) {
    sheet.addRow({
      no: c.complaintNo,
      raised: formatDate(c.createdAt),
      hostel: c.hostel.name,
      room: c.roomNo ?? '',
      category: CATEGORY_LABEL[c.category] ?? c.category,
      description: c.description,
      by: c.complainerName,
      usn: c.student?.usn ?? '',
      dept: departmentFor(c.assignedTo.role),
      maintainer: c.maintainer ? c.maintainer.name || c.maintainer.loginId : '',
      status: STATUS_LABEL[c.status] ?? c.status,
      resolved: formatDate(c.resolvedAt),
      closed: formatDate(c.closedAt),
      remarks: c.resolutionRemarks ?? '',
    })
  }
  sheet.autoFilter = { from: 'A1', to: 'N1' }

  return Buffer.from(await workbook.xlsx.writeBuffer())
}

// ---------- assembling and sending ----------

/** Everything needed to send (or preview) one Principal's report. */
export async function buildPrincipalReport(principal, key, now = new Date()) {
  const scopeWhere = complaintWhereForUser({ role: 'PRINCIPAL', principalCollegeId: principal.principalCollegeId })
  const scopeName = principal.principalCollege?.name ?? 'All hostels'
  const stats = await collectMonthlyStats(key, scopeWhere, now)
  const charts = buildCharts(stats)
  const recipientName = principal.name?.trim() || 'Principal'
  const { html, text } = buildReportEmail({ stats, recipientName, scopeName, charts })
  const workbook = await buildReportWorkbook(stats, scopeName)
  const fileMonth = stats.month.label.replace(' ', '-')

  return {
    stats,
    charts,
    scopeName,
    recipientName,
    subject: `Hostel complaints report — ${stats.month.label} (${scopeName})`,
    html,
    text,
    attachments: [
      ...charts.map((c) => ({ filename: `${c.cid}.png`, content: c.png, cid: c.cid, contentType: 'image/png' })),
      {
        filename: `Hostel-complaints-${fileMonth}.xlsx`,
        content: workbook,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
    ],
  }
}

export function findPrincipals() {
  return prisma.user.findMany({
    where: { role: 'PRINCIPAL', isActive: true },
    include: { principalCollege: { select: { name: true } } },
    orderBy: { loginId: 'asc' },
  })
}

/**
 * Emails `key`'s report to every active Principal not yet sent it.
 * `to` overrides the recipient (test sends) and is never recorded; `force`
 * resends even if already delivered.
 */
export async function sendMonthlyReports(key, { to, force = false, now = new Date() } = {}) {
  const principals = await findPrincipals()
  const results = []
  for (const principal of principals) {
    if (!to && !principal.loginId.includes('@')) {
      results.push({ principal: principal.loginId, status: 'skipped — login ID is not an email address' })
      continue
    }
    if (!to && !force) {
      const already = await prisma.monthlyReportDelivery.findUnique({ where: { month_userId: { month: key, userId: principal.id } } })
      if (already) {
        results.push({ principal: principal.loginId, status: 'already sent' })
        continue
      }
    }

    const report = await buildPrincipalReport(principal, key, now)
    const sent = await sendMail({
      to: to ?? principal.loginId,
      cc: to ? undefined : env.monthlyReport.cc,
      subject: report.subject,
      text: report.text,
      html: report.html,
      attachments: report.attachments,
    })
    if (sent && !to) {
      await prisma.monthlyReportDelivery.upsert({
        where: { month_userId: { month: key, userId: principal.id } },
        create: { month: key, userId: principal.id },
        update: { sentAt: new Date() },
      })
    }
    results.push({ principal: principal.loginId, to: to ?? principal.loginId, status: sent ? 'sent' : 'not sent' })
    // A test send only needs one copy.
    if (to) break
  }
  return results
}
