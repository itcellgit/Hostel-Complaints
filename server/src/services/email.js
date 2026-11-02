import { env } from '../config/env.js'

let transporterPromise

// nodemailer is loaded lazily so the server still boots if it isn't installed.
function getTransporter() {
  if (!env.smtp.host) return null
  transporterPromise ??= import('nodemailer')
    .then(({ default: nodemailer }) =>
      nodemailer.createTransport({
        host: env.smtp.host,
        port: env.smtp.port,
        secure: env.smtp.port === 465,
        auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
      }),
    )
    .catch((err) => {
      transporterPromise = undefined
      throw err
    })
  return transporterPromise
}

export function isEmailConfigured() {
  return Boolean(env.smtp.host)
}

/**
 * Fire-and-forget email. Never throws; skips quietly when SMTP isn't configured.
 * Resolves to true only when the message was handed to the SMTP server.
 *
 * @param {{ to: string | string[], cc?: string | string[], subject: string, text: string, html: string, attachments?: object[] }} mail
 *   `attachments` uses nodemailer's format; give an image a `cid` to embed it in the HTML.
 */
export async function sendMail({ to, cc, subject, text, html, attachments }) {
  try {
    const transporter = await getTransporter()
    if (!transporter) {
      console.log(`email: SMTP not configured, skipped "${subject}"`)
      return false
    }
    await transporter.sendMail({ from: env.smtp.from, to, cc, subject, text, html, attachments })
    return true
  } catch (err) {
    console.error('email: failed to send', err?.message || err)
    return false
  }
}
