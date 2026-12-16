// =====================================================
// HANDLER PROFILS PUBLICS — src/handlers/publicProfiles.ts
// =====================================================

import { Request, Response } from 'express'
import { supabaseAnon } from '../config/supabase'

const VALID_CATEGORIES = ['business', 'love', 'friendship'] as const

export async function handlePublicProfiles(req: Request, res: Response): Promise<void> {
  const action = req.body?.action || req.query?.action || 'list'

  if (action !== 'list') {
    res.status(400).json({ error: 'Action invalide.' })
    return
  }

  const category = typeof req.body?.category === 'string'
    ? req.body.category
    : typeof req.query?.category === 'string'
      ? req.query.category
      : undefined

  const limitRaw = Number(req.body?.limit ?? req.query?.limit ?? 20)
  const offsetRaw = Number(req.body?.offset ?? req.query?.offset ?? 0)

  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 50) : 20
  const offset = Number.isFinite(offsetRaw) ? Math.max(Math.trunc(offsetRaw), 0) : 0

  let query = supabaseAnon
    .from('profiles')
    .select(
      'id, full_name, account_type, objective_category, objective_description, is_verified, avatar_url, display_rank, created_at',
      { count: 'exact' }
    )
    .eq('account_type', 'public')
    .order('display_rank', { ascending: true })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)

  if (category && (VALID_CATEGORIES as readonly string[]).includes(category)) {
    query = query.eq('objective_category', category)
  }

  const { data, error, count } = await query

  if (error) {
    console.error('[publicProfiles] Erreur Supabase :', error.message)
    res.status(500).json({ error: 'Impossible de charger les profils publics.' })
    return
  }

  res.status(200).json({
    profiles: data ?? [],
    total: count ?? 0,
    limit,
    offset,
  })
}
