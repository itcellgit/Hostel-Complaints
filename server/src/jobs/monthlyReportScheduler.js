import { env } from '../config/env.js'
import { isEmailConfigured } from '../services/email.js'
import { istParts, previousMonthKey, sendMonthlyReports } from '../services/monthlyReport.js'

// Emails last month's statistics to every Principal on the 1st at
// MONTHLY_REPORT_HOUR (IST). Checks hourly rather than firing once at an
// exact time, so a restart or outage on the 1st just delays the send; the
// MonthlyReportDelivery table stops it repeating. Catch-up stops after the
// 7th so nobody gets last month's report halfway through the next one.
//
// Runs inside the API process — keep pm2 at a single instance.

const CHECK_EVERY_MS = 60 * 60 * 1000
const FIRST_CHECK_AFTER_MS = 2 * 60 * 1000
const CATCH_UP_UNTIL_DAY = 7

let running = false

async function tick() {
  if (running) return
  const { day, hour } = istParts()
  if (day > CATCH_UP_UNTIL_DAY || (day === 1 && hour < env.monthlyReport.hourIst)) return

  running = true
  try {
    const key = previousMonthKey()
    const results = await sendMonthlyReports(key)
    for (const r of results.filter((r) => r.status !== 'already sent')) {
      console.log(`monthly report ${key}: ${r.principal} — ${r.status}`)
    }
  } catch (err) {
    console.error('monthly report: failed', err?.message || err)
  } finally {
    running = false
  }
}

export function startMonthlyReportScheduler() {
  if (!env.monthlyReport.enabled) {
    console.log('monthly report: disabled (MONTHLY_REPORT_ENABLED=false)')
    return
  }
  if (!isEmailConfigured()) {
    console.log('monthly report: SMTP not configured, scheduler not started')
    return
  }
  setTimeout(tick, FIRST_CHECK_AFTER_MS).unref()
  setInterval(tick, CHECK_EVERY_MS).unref()
  console.log(`monthly report: scheduled for the 1st of each month, ${env.monthlyReport.hourIst}:00 IST`)
}
