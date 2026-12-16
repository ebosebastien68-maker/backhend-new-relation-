// =====================================================
// EBO BACKEND - POINT D'ENTRÉE (PRODUCTION)
//
// Ce fichier est GÉNÉRIQUE : pour ajouter une route, on crée un handler
// dans src/handlers/ puis on le déclare dans src/routes.ts (avec son
// éventuel limiteur de requêtes). server.ts n'a pas à être modifié.
// =====================================================

// dotenv doit être chargé AVANT tout import qui lit process.env
// (src/config/supabase.ts lève une erreur si une variable manque)
import 'dotenv/config'

import express, { Request, Response, NextFunction } from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import { createServer } from 'http'
import routes from './src/routes'
import { initWebSocket } from './src/config/websocket'

const app  = express()
const PORT = process.env.PORT || 3000

// =====================================================
// TRUST PROXY — requis pour Render
// Doit être déclaré avant tout middleware
// =====================================================

app.set('trust proxy', 1)

// =====================================================
// VÉRIFICATION DES VARIABLES D'ENVIRONNEMENT CRITIQUES
// =====================================================

const REQUIRED_ENV = [
  'NODE_ENV',
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_KEY',
]

for (const key of REQUIRED_ENV) {
  if (!process.env[key]) {
    console.error(`❌ Variable d'environnement manquante : ${key}`)
    process.exit(1)
  }
}

if (process.env.NODE_ENV !== 'production') {
  console.error('❌ NODE_ENV doit être "production". Arrêt du serveur.')
  process.exit(1)
}

// =====================================================
// SÉCURITÉ — HEADERS HTTP (helmet)
// =====================================================

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc:  ["'self'"],
      scriptSrc:   ["'self'"],
      objectSrc:   ["'none'"],
      upgradeInsecureRequests: [],
    },
  },
  crossOriginEmbedderPolicy: true,
  crossOriginOpenerPolicy:   { policy: 'same-origin' },
  crossOriginResourcePolicy: { policy: 'same-origin' },
  dnsPrefetchControl:        { allow: false },
  frameguard:                { action: 'deny' },
  hsts: {
    maxAge:            31536000,
    includeSubDomains: true,
    preload:           true,
  },
  ieNoOpen:          true,
  noSniff:           true,
  referrerPolicy:    { policy: 'no-referrer' },
  xssFilter:         true,
}))

// =====================================================
// CORS
// ALLOWED_ORIGINS (Render) : origines séparées par des virgules,
// ex: https://monsite.com,https://www.monsite.com
// Vide = pas de restriction (utile pour une app mobile / les tests)
// =====================================================

const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean)

app.use(cors({
  origin: allowedOrigins.length > 0 ? allowedOrigins : true,
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}))

// =====================================================
// RATE LIMITING GLOBAL
// Les limiteurs propres à une route (connexion, admin...)
// sont déclarés dans src/routes.ts, à côté de la route.
// =====================================================

app.use(rateLimit({
  windowMs:         15 * 60 * 1000,
  max:              200,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Trop de requêtes, veuillez réessayer plus tard.' },
}))

// =====================================================
// BODY PARSING
// =====================================================

app.use(express.json({ limit: '1mb' }))
app.use(express.urlencoded({ limit: '1mb', extended: true }))

// =====================================================
// LOGGER
// Ne jamais logger le body : il contient mots de passe et tokens.
// Les identifiants dans les chemins sont remplacés par :id.
// =====================================================

app.use((req: Request, _res: Response, next: NextFunction) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${sanitizePath(req.path)}`)
  next()
})

function sanitizePath(path: string): string {
  return path
    .split('/')
    .map(segment =>
      /^[0-9a-f-]{8,}$/i.test(segment) || /^\d+$/.test(segment) || segment.length > 16
        ? ':id'
        : segment
    )
    .join('/')
}

// =====================================================
// ROUTES (+ /health, déclaré dans src/routes.ts)
// =====================================================

app.use('/', routes)

// =====================================================
// 404
// =====================================================

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Ressource introuvable.' })
})

// =====================================================
// GESTIONNAIRE D'ERREURS GLOBAL
// =====================================================

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(`[${new Date().toISOString()}] ERROR: ${err.message}`, err.stack)
  res.status(500).json({ error: 'Une erreur interne est survenue.' })
})

// =====================================================
// DÉMARRAGE — HTTP + WEBSOCKET (/ws)
// Les jeux temps réel sont déclarés dans src/config/websocket.ts (TAB_MODULES)
// =====================================================

const httpServer  = createServer(app)
const gameSockets = initWebSocket(httpServer)

httpServer.listen(PORT, () => {
  console.log('')
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  console.log('🚀 BACKEND EBO DÉMARRÉ — PRODUCTION')
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  console.log(`📍 Port   : ${PORT}`)
  console.log(`✅ Health : http://localhost:${PORT}/health`)
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  console.log('')
})

// =====================================================
// ARRÊT GRACIEUX
// =====================================================

function gracefulShutdown(signal: string): void {
  console.log(`⚠️  ${signal} reçu — arrêt gracieux en cours...`)

  // Ferme les connexions temps réel pour que le serveur HTTP puisse s'arrêter
  gameSockets.close()

  httpServer.close((err) => {
    if (err) {
      console.error('Erreur lors de la fermeture du serveur HTTP :', err)
      process.exit(1)
    }
    console.log('✅ Serveur arrêté proprement.')
    process.exit(0)
  })

  setTimeout(() => {
    console.error('⛔ Arrêt forcé après timeout.')
    process.exit(1)
  }, 10_000).unref()
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))
process.on('SIGINT',  () => gracefulShutdown('SIGINT'))
