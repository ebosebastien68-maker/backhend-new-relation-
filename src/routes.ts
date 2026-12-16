// =====================================================
// ROUTES - HUB CENTRAL — src/routes.ts
// Chaque fichier de src/handlers/ = une route.
// Les actions se trouvent dans le handler (req.body.action).
//
// Pour ajouter une route : importer le handler, déclarer la route ici
// (avec requireAuth si elle est protégée, et un limiteur si besoin).
// Le 404 est géré par server.ts : rien à déplacer ici.
// =====================================================

import { Router, Request, Response } from 'express'
import rateLimit from 'express-rate-limit'
import { handlePublicProfiles } from './handlers/publicProfiles'
import { handleAuth } from './handlers/auth'

const router = Router()

// =====================================================
// LIMITEURS SPÉCIFIQUES AUX ROUTES SENSIBLES
// =====================================================

const authLimiter = rateLimit({
  windowMs:        15 * 60 * 1000,
  max:             25,
  standardHeaders: true,
  legacyHeaders:   false,
  message:         { error: 'Trop de tentatives. Veuillez réessayer dans 15 minutes.' },
})

// =====================================================
// HEALTH CHECK (Render)
// =====================================================

router.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() })
})

// =====================================================
// ROUTES PUBLIQUES
// =====================================================

router.get('/profiles/public', handlePublicProfiles)
router.post('/profiles/public', handlePublicProfiles)

router.post('/auth', authLimiter, handleAuth)

export default router
