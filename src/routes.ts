// =====================================================
// ROUTES - HUB CENTRAL
// Chaque fichier de src/handlers/ = une route.
// Les actions se trouvent dans le handler (req.body.action).
//
// Pour ajouter une route : importer le handler, déclarer la route ici
// (avec requireAuth si elle est protégée, et un limiteur si besoin).
// Le 404 est géré par server.ts : rien à déplacer ici.
// =====================================================

import { Router, Request, Response, NextFunction } from 'express'
import rateLimit from 'express-rate-limit'
import { handleLogin } from './handlers/handleLogin'
import { handleHome }  from './handlers/handleHome'
import { handleAdmin } from './handlers/handleAdmin'
import { requireAuth } from './config/requireAuth'

const router = Router()

// =====================================================
// LIMITEURS PROPRES À CERTAINES ROUTES
// (lisent req.body.action : le body est déjà parsé par server.ts)
// =====================================================

// Connexion / inscription joueur — check_username (vérification en
// direct du pseudo) est exclu, il reste couvert par le limiteur global.
const loginLimiter = rateLimit({
  windowMs:        15 * 60 * 1000,
  max:             20,
  standardHeaders: true,
  legacyHeaders:   false,
  skip: (req) => req.body?.action === 'check_username',
  message: { error: 'Trop de tentatives, veuillez réessayer plus tard.' },
})

// Connexion administrateur — plus stricte, ne compte que l'action login
const adminLoginLimiter = rateLimit({
  windowMs:        15 * 60 * 1000,
  max:             10,
  standardHeaders: true,
  legacyHeaders:   false,
  skip: (req) => req.body?.action !== 'login',
  message: { error: 'Trop de tentatives, veuillez réessayer plus tard.' },
})

// =====================================================
// ROUTES PUBLIQUES — pas de vérification JWT
// =====================================================

router.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'EBO API', timestamp: new Date().toISOString() })
})

// /login : register, login, refresh, check_username sont publics (aucun
// token n'existe encore). logout, lui, exige un token valide →
// requireAuth s'applique à cette seule action.
router.post(
  '/login',
  loginLimiter,
  (req: Request, res: Response, next: NextFunction) => {
    if (req.body?.action === 'logout') return requireAuth(req, res, next)
    return next()
  },
  (req: Request, res: Response) => {
    console.log(`[${new Date().toISOString()}] /login → ${req.body?.action ?? '?'}`)
    return handleLogin(req, res)
  }
)

// /admin : pas de requireAuth ici volontairement. handleAdmin vérifie
// lui-même, pour chaque action protégée, le token ET le rôle administrateur
// (login et refresh sont publics). Ainsi la sécurité ne dépend pas du
// câblage de cette ligne.
router.post('/admin', adminLoginLimiter, (req: Request, res: Response) => {
  console.log(`[${new Date().toISOString()}] /admin → ${req.body?.action ?? '?'}`)
  return handleAdmin(req, res)
})

// =====================================================
// ROUTES PROTÉGÉES — JWT Supabase requis
// =====================================================

router.post('/home', requireAuth, (req: Request, res: Response) => {
  console.log(`[${new Date().toISOString()}] /home → ${req.body?.action ?? '?'}`)
  return handleHome(req, res)
})

export default router
