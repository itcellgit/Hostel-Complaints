import path from 'path'
import fs from 'fs/promises'
import { fileURLToPath } from 'url'
import { Router } from 'express'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { notFound } from '../utils/httpError.js'

// Public, permanent download link for the Android app — the login page QR
// points here. EAS deletes build downloads after a few weeks, so the APK is
// copied onto this server instead (server/downloads/, kept out of git); a
// new release just replaces the file and the link and QR never change.

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const ANDROID_APK_PATH = path.join(__dirname, '..', '..', 'downloads', 'kls-hostel-complaints.apk')

export const appRouter = Router()

appRouter.get(
  '/android',
  asyncHandler(async (req, res, next) => {
    try {
      await fs.access(ANDROID_APK_PATH)
    } catch {
      return next(notFound('The Android app is not available for download yet. Please try again later.'))
    }
    res.type('application/vnd.android.package-archive')
    res.set('Cache-Control', 'no-cache')
    res.download(ANDROID_APK_PATH, 'KLS-Hostel-Complaints.apk')
  }),
)
