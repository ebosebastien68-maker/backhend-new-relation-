// =====================================================
// MIDDLEWARE AUTH — src/config/requireAuth.ts
// Vérifie JWT + met à jour la présence (<= 1 fois / 60s)
// =====================================================

import { Request, Response, NextFunction } from 'express'
import { supabaseAdmin } from './supabase'
import { touchUserPresenceIfNeeded } from './presence'

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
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

  req.body.user_id = data.user.id
  await touchUserPresenceIfNeeded(data.user.id)

  next()
}
