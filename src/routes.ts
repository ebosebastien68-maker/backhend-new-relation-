// =====================================================
// ROUTES - HUB CENTRAL — src/routes.ts
// =====================================================

import { Router, Request, Response } from 'express'
import rateLimit from 'express-rate-limit'
import { requireAuth } from './config/requireAuth'
import { handlePublicProfiles } from './handlers/publicProfiles'
import { handleAuth } from './handlers/auth'
import { handleProfile } from './handlers/profile'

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
  max:             40,
  standardHeaders: true,
  legacyHeaders:   false,
  message:         { error: 'Trop d’interactions, ralentissez un instant.' },
})

router.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() })
})

// Profils publics + likes + commentaires
router.get('/profiles/public', handlePublicProfiles)
router.post('/profiles/public', interactionLimiter, handlePublicProfiles)

// Authentification
router.post('/auth', authLimiter, handleAuth)

// Gestion du profil personnel & Upload photo (protégé par requireAuth)
router.post('/profile', requireAuth, handleProfile)

export default router
