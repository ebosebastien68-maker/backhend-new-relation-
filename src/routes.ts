// =====================================================
// ROUTES - HUB CENTRAL — src/routes.ts
// =====================================================

import { Router, Request, Response } from 'express'
import rateLimit from 'express-rate-limit'
import { requireAuth } from './config/requireAuth'
import { handlePublicProfiles } from './handlers/publicProfiles'
import { handleAuth } from './handlers/auth'
import { handleProfile } from './handlers/profile'
import { handleChat } from './handlers/chat'
import { handleNotifications } from './handlers/notifications'
import { handlePushSubscribe, handleInternalPush } from './handlers/push'
import { handleAdmin } from './handlers/admin'

const router = Router()

const authLimiter = rateLimit({
  windowMs:        15 * 60 * 1000,
  max:             25,
  standardHeaders: true,
  legacyHeaders:   false,
  message:         { error: 'Trop de tentatives. Veuillez réessayer dans 15 minutes.' },
})

const interactionLimiter = rateLimit({
  windowMs:        1 * 60 * 1000,
  max:             50,
  standardHeaders: true,
  legacyHeaders:   false,
  message:         { error: 'Trop d’interactions, ralentissez un instant.' },
})

router.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() })
})

router.get('/profiles/public', handlePublicProfiles)
router.post('/profiles/public', interactionLimiter, handlePublicProfiles)

router.post('/auth', authLimiter, handleAuth)

router.post('/profile', requireAuth, handleProfile)

router.post('/chat', requireAuth, handleChat)

router.post('/notifications', requireAuth, interactionLimiter, handleNotifications)

router.post('/push/subscribe', requireAuth, interactionLimiter, handlePushSubscribe)

router.post('/internal/push', handleInternalPush)

router.post('/admin', handleAdmin)

export default router
