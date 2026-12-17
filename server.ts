// =====================================================
// SERVER.TS — DÉMARRAGE HTTP + SOCKET.IO
// =====================================================

import 'dotenv/config'

import express, { Request, Response, NextFunction } from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import { createServer } from 'http'
import routes from './src/routes'
import { initChatSocket } from './src/config/socket'
import { initSocket } from './src/config/socket'
const app  = express()
const PORT = process.env.PORT || 3000

app.set('trust proxy', 1)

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

const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean)

app.use(cors({
  origin: allowedOrigins.length > 0 ? allowedOrigins : true,
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}))

app.use(rateLimit({
  windowMs:         15 * 60 * 1000,
  max:              200,
  standardHeaders:  true,
  legacyHeaders:    false,
  message: { error: 'Trop de requêtes, veuillez réessayer plus tard.' },
}))

app.use(express.json({ limit: '1mb' }))
app.use(express.urlencoded({ limit: '1mb', extended: true }))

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

app.use('/', routes)

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Ressource introuvable.' })
})

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(`[${new Date().toISOString()}] ERROR: ${err.message}`, err.stack)
  res.status(500).json({ error: 'Une erreur interne est survenue.' })
})

const httpServer = createServer(app)
const io         = initChatSocket(httpServer, allowedOrigins)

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

function gracefulShutdown(signal: string): void {
  console.log(`⚠️  ${signal} reçu — arrêt gracieux en cours...`)

  io.close(() => {
    httpServer.close((err) => {
      if (err) {
        console.error('Erreur lors de la fermeture du serveur HTTP :', err)
        process.exit(1)
      }
      console.log('✅ Serveur arrêté proprement.')
      process.exit(0)
    })
  })

  setTimeout(() => {
    console.error('⛔ Arrêt forcé après timeout.')
    process.exit(1)
  }, 10_000).unref()
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))
process.on('SIGINT',  () => gracefulShutdown('SIGINT'))
