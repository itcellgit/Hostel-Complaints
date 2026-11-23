// Puts a new Android APK behind the portal's permanent download link
// (/api/app/android, used by the login page QR).
//
// Usage (run from the server/ directory):
//   node scripts/update-android-apk.js <APK URL or local .apk path>
//
// The URL is the build's "Application Archive URL" from EAS — copy it soon
// after the build finishes, EAS expires it after a few weeks. The file is
// fully downloaded and checked before it replaces the current one, so
// students never get a half-written APK.
import fs from 'fs/promises'
import path from 'path'
import { ANDROID_APK_PATH } from '../src/routes/app.routes.js'

async function main() {
  const source = process.argv[2]
  if (!source) throw new Error('Usage: node scripts/update-android-apk.js <APK URL or local .apk path>')

  let data
  if (/^https?:\/\//.test(source)) {
    console.log('Downloading…')
    const res = await fetch(source)
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status} (has the EAS link expired?)`)
    data = Buffer.from(await res.arrayBuffer())
  } else {
    data = await fs.readFile(source)
  }

  // An APK is a ZIP file, which always starts with "PK".
  if (data.length < 1024 * 1024 || data.subarray(0, 2).toString() !== 'PK') {
    throw new Error('That does not look like an APK file — nothing was changed')
  }

  await fs.mkdir(path.dirname(ANDROID_APK_PATH), { recursive: true })
  const temp = `${ANDROID_APK_PATH}.tmp`
  await fs.writeFile(temp, data)
  await fs.rename(temp, ANDROID_APK_PATH)
  console.log(`Done: ${(data.length / 1024 / 1024).toFixed(1)} MB → ${ANDROID_APK_PATH}`)
  console.log('Students can download it from the login page now (no restart needed).')
}

main().catch((err) => {
  console.error(err.message || err)
  process.exitCode = 1
})
