// Preview or send the monthly complaints report by hand. The server already
// sends it automatically on the 1st (src/jobs/monthlyReportScheduler.js).
//
// Usage (run from the server/ directory):
//   node scripts/monthly-report.js --preview [--month 2026-10]
//       Writes report-preview/<month>/ (open index.html in a browser). Sends nothing.
//   node scripts/monthly-report.js --to you@git.edu [--month 2026-10]
//       Sends one test copy to that address. Not recorded as delivered.
//   node scripts/monthly-report.js --send [--month 2026-10] [--force]
//       Sends to every Principal now, skipping ones already sent this
//       month's report unless --force.
//
// --month defaults to last month.
import fs from 'fs/promises'
import path from 'path'
import { prisma } from '../src/config/prisma.js'
import { buildPrincipalReport, buildReportEmail, findPrincipals, previousMonthKey, sendMonthlyReports } from '../src/services/monthlyReport.js'

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  if (i === -1) return undefined
  const next = process.argv[i + 1]
  return next && !next.startsWith('--') ? next : true
}

async function preview(key) {
  const principals = await findPrincipals()
  if (!principals.length) throw new Error('No active Principal account found')
  const outDir = path.join('report-preview', key)
  await fs.mkdir(outDir, { recursive: true })

  for (const principal of principals) {
    const report = await buildPrincipalReport(principal, key)
    const slug = principal.loginId.replace(/[^a-z0-9]+/gi, '_')
    for (const chart of report.charts) await fs.writeFile(path.join(outDir, `${slug}-${chart.cid}.png`), chart.png)
    const xlsx = report.attachments.at(-1)
    await fs.writeFile(path.join(outDir, `${slug}-${xlsx.filename}`), xlsx.content)
    // Same HTML as the email, but pointing at the PNG files instead of cid: parts.
    const { html } = buildReportEmail({
      stats: report.stats,
      recipientName: report.recipientName,
      scopeName: report.scopeName,
      charts: report.charts,
      imageSrc: (cid) => `${slug}-${cid}.png`,
    })
    const file = principals.length === 1 ? 'index.html' : `${slug}.html`
    await fs.writeFile(path.join(outDir, file), html)
    console.log(`${principal.loginId}: ${report.stats.totals.raised} complaints → ${path.join(outDir, file)}`)
  }
}

async function main() {
  const month = arg('month')
  const key = typeof month === 'string' ? month : previousMonthKey()
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) throw new Error('--month must look like 2026-10')

  if (arg('preview')) return preview(key)

  const to = arg('to')
  if (typeof to === 'string' || arg('send')) {
    const results = await sendMonthlyReports(key, { to: typeof to === 'string' ? to : undefined, force: Boolean(arg('force')) })
    console.table(results)
    if (!results.length) console.log('No active Principal account found')
    return
  }

  console.log('Pass --preview, --to <email> or --send. See the top of this file for details.')
}

main()
  .catch((err) => {
    console.error(err.message || err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
