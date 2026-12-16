// =====================================================
// MIDDLEWARE AUTH — src/config/requireAuth.ts
// =====================================================

import { Request, Response, NextFunction } from 'express'
import { supabaseAdmin } from './supabase'

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  // 1. Cherche dans les headers (Nouvelle méthode), sinon dans le body (Ancienne méthode)
  const authHeader = req.headers.authorization
  let token = req.body?.access_token

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1]
  }

  if (!token) {
    res.status(401).json({ error: 'Token manquant' })
    return
  }

  const { data, error } = await supabaseAdmin.auth.getUser(token)

  if (error || !data?.user) {
    console.warn(`[requireAuth] Token invalide — ${error?.message ?? 'user null'}`)
    res.status(401).json({ error: 'Token invalide ou expiré — reconnectez-vous' })
    return
  }

  // Injecte le user_id vérifié dans le body pour tes routes
  req.body.user_id = data.user.id

  next()
}
