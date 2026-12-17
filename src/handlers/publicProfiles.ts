// =====================================================
// HANDLER PROFILS PUBLICS + LIKES + COMMENTAIRES + SIGNALEMENT
// src/handlers/publicProfiles.ts
// =====================================================

import { Request, Response } from 'express'
import { supabaseAnon, supabaseAdmin, getClientForUser } from '../config/supabase'
import { touchUserPresenceIfNeeded } from '../config/presence'

const VALID_CATEGORIES = ['business', 'love', 'friendship'] as const

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.split(' ')[1]
  }
  return typeof req.body?.access_token === 'string' ? req.body.access_token : null
}

async function authenticateRequest(req: Request): Promise<{ userId: string; token: string } | null> {
  const token = extractBearerToken(req)
  if (!token) return null

  const { data, error } = await supabaseAdmin.auth.getUser(token)
  if (error || !data?.user) return null

  await touchUserPresenceIfNeeded(data.user.id)
  return { userId: data.user.id, token }
}

export async function handlePublicProfiles(req: Request, res: Response): Promise<void> {
  const action = String(req.body?.action || req.query?.action || 'list')

  switch (action) {
    case 'list':
      await listOrderedPublicProfiles(req, res)
      return
    case 'get_by_slug':
      await getPublicProfileBySlug(req, res)
      return
    case 'report':
      await reportPublicProfile(req, res)
      return
    case 'get_interactions':
      await getProfileInteractions(req, res)
      return
    case 'toggle_like':
      await toggleProfileLike(req, res)
      return
    case 'add_comment':
      await addProfileComment(req, res)
      return
    case 'delete_comment':
      await deleteProfileComment(req, res)
      return
    default:
      res.status(400).json({ error: 'Action invalide.' })
  }
}

async function listOrderedPublicProfiles(req: Request, res: Response): Promise<void> {
  // Déconnecte automatiquement les utilisateurs inactifs depuis > 60s
  await supabaseAdmin.rpc('refresh_offline_statuses').catch(() => {})

  const category = typeof req.body?.category === 'string'
    ? req.body.category
    : typeof req.query?.category === 'string'
      ? req.query.category
      : undefined

  const limitRaw  = Number(req.body?.limit ?? req.query?.limit ?? 100)
  const offsetRaw = Number(req.body?.offset ?? req.query?.offset ?? 0)
  const limit     = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100) : 100
  const offset    = Number.isFinite(offsetRaw) ? Math.max(Math.trunc(offsetRaw), 0) : 0

  const authUser = await authenticateRequest(req)

  let query = supabaseAnon
    .from('profiles')
    .select(`
      id,
      slug,
      full_name,
      account_type,
      objective_category,
      objective_description,
      is_verified,
      is_online,
      last_seen_at,
      avatar_url,
      created_at,
      profile_display_orders ( display_number )
    `)
    .eq('account_type', 'public')
    .eq('is_hidden', false)

  if (category && (VALID_CATEGORIES as readonly string[]).includes(category)) {
    query = query.eq('objective_category', category)
  }

  const { data: rawProfiles, error } = await query

  if (error) {
    console.error('[publicProfiles] Erreur chargement profils :', error.message)
    res.status(500).json({ error: 'Impossible de charger les profils publics.' })
    return
  }

  const sorted = (rawProfiles ?? []).sort((a: any, b: any) => {
    const orderA = Array.isArray(a.profile_display_orders)
      ? a.profile_display_orders[0]?.display_number
      : a.profile_display_orders?.display_number
    const orderB = Array.isArray(b.profile_display_orders)
      ? b.profile_display_orders[0]?.display_number
      : b.profile_display_orders?.display_number

    // 1, 2, 3... sont classés en haut (ordre croissant). 0 ou null => en bas.
    const numA = typeof orderA === 'number' && orderA > 0 ? orderA : Number.MAX_SAFE_INTEGER
    const numB = typeof orderB === 'number' && orderB > 0 ? orderB : Number.MAX_SAFE_INTEGER

    if (numA !== numB) return numA - numB
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  })

  const total      = sorted.length
  const paginated  = sorted.slice(offset, offset + limit)
  const profileIds = paginated.map((p: any) => p.id)

  let likesData: Array<{ profile_id: string; user_id: string }> = []
  let commentsData: Array<{ profile_id: string }> = []

  if (profileIds.length > 0) {
    const [likesRes, commentsRes] = await Promise.all([
      supabaseAnon
        .from('profile_likes')
        .select('profile_id, user_id')
        .in('profile_id', profileIds),
      supabaseAnon
        .from('profile_comments')
        .select('profile_id')
        .in('profile_id', profileIds),
    ])

    likesData = likesRes.data ?? []
    commentsData = commentsRes.data ?? []
  }

  const likesCountMap: Record<string, number> = {}
  const likedByMeMap: Record<string, boolean> = {}
  for (const row of likesData) {
    likesCountMap[row.profile_id] = (likesCountMap[row.profile_id] ?? 0) + 1
    if (authUser && row.user_id === authUser.userId) {
      likedByMeMap[row.profile_id] = true
    }
  }

  const commentsCountMap: Record<string, number> = {}
  for (const row of commentsData) {
    commentsCountMap[row.profile_id] = (commentsCountMap[row.profile_id] ?? 0) + 1
  }

  const nowMs = Date.now()
  const sanitizedProfiles = paginated.map((p: any) => {
    const { profile_display_orders: _hiddenOrder, ...rest } = p
    const lastSeenMs = p.last_seen_at ? new Date(p.last_seen_at).getTime() : 0
    const isActuallyOnline = Boolean(p.is_online && lastSeenMs > 0 && nowMs - lastSeenMs <= 60_000)

    return {
      ...rest,
      is_online: isActuallyOnline,
      likes_count: likesCountMap[p.id] ?? 0,
      comments_count: commentsCountMap[p.id] ?? 0,
      liked_by_me: Boolean(likedByMeMap[p.id]),
    }
  })

  res.status(200).json({
    profiles: sanitizedProfiles,
    total,
    limit,
    offset,
  })
}

async function getPublicProfileBySlug(req: Request, res: Response): Promise<void> {
  const slug = String(req.body?.slug ?? req.query?.slug ?? '').trim().toLowerCase()
  if (!slug) {
    res.status(400).json({ error: 'slug requis.' })
    return
  }

  const { data, error } = await supabaseAnon
    .from('profiles')
    .select('id, slug, full_name, account_type, objective_category, objective_description, is_verified, is_online, last_seen_at, avatar_url, created_at')
    .eq('slug', slug)
    .eq('account_type', 'public')
    .eq('is_hidden', false)
    .maybeSingle()

  if (error || !data) {
    res.status(404).json({ error: 'Profil introuvable.' })
    return
  }

  res.status(200).json({ profile: data })
}

async function reportPublicProfile(req: Request, res: Response): Promise<void> {
  const profileId = String(req.body?.profile_id ?? '').trim()
  const reason    = String(req.body?.reason ?? 'Comportement inapproprié').trim().slice(0, 200)

  if (!profileId) {
    res.status(400).json({ error: 'profile_id requis.' })
    return
  }

  const authUser = await authenticateRequest(req)
  const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? 'anon')
    .split(',')[0]
    .trim()
  const reporterKey = authUser ? `user:${authUser.userId}` : `ip:${ip}`

  const { error } = await supabaseAdmin
    .from('profile_reports')
    .insert({
      reported_profile_id: profileId,
      reporter_id: authUser ? authUser.userId : null,
      reporter_key: reporterKey,
      reason,
    })

  if (error) {
    if (error.code === '23505') {
      res.status(200).json({ message: 'Vous avez déjà signalé ce profil.', already_reported: true })
      return
    }
    res.status(400).json({ error: error.message })
    return
  }

  const { data: updated } = await supabaseAdmin
    .from('profiles')
    .select('is_hidden, reports_count')
    .eq('id', profileId)
    .single()

  res.status(201).json({
    message: 'Signalement enregistré. Merci pour votre vigilance.',
    hidden: Boolean(updated?.is_hidden),
  })
}

async function getProfileInteractions(req: Request, res: Response): Promise<void> {
  const profileId = String(req.body?.profile_id ?? req.query?.profile_id ?? '').trim()
  if (!profileId) {
    res.status(400).json({ error: 'profile_id requis.' })
    return
  }

  const [likesRes, commentsRes] = await Promise.all([
    supabaseAdmin
      .from('profile_likes')
      .select(`
        id,
        created_at,
        user:profiles!profile_likes_user_id_fkey (
          id,
          full_name,
          avatar_url,
          is_verified,
          account_type
        )
      `)
      .eq('profile_id', profileId)
      .order('created_at', { ascending: false }),
    supabaseAdmin
      .from('profile_comments')
      .select(`
        id,
        content,
        created_at,
        user:profiles!profile_comments_user_id_fkey (
          id,
          full_name,
          avatar_url,
          is_verified,
          account_type
        )
      `)
      .eq('profile_id', profileId)
      .order('created_at', { ascending: true }),
  ])

  if (likesRes.error || commentsRes.error) {
    res.status(500).json({ error: 'Impossible de charger les interactions.' })
    return
  }

  res.status(200).json({
    likes: likesRes.data ?? [],
    comments: commentsRes.data ?? [],
  })
}

async function toggleProfileLike(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise pour aimer un profil.' })
    return
  }

  const profileId = String(req.body?.profile_id ?? '').trim()
  if (!profileId) {
    res.status(400).json({ error: 'profile_id requis.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { data: existing } = await userClient
    .from('profile_likes')
    .select('id')
    .eq('profile_id', profileId)
    .eq('user_id', auth.userId)
    .maybeSingle()

  if (existing?.id) {
    const { error } = await userClient
      .from('profile_likes')
      .delete()
      .eq('id', existing.id)

    if (error) {
      res.status(400).json({ error: error.message })
      return
    }

    res.status(200).json({ liked: false })
    return
  }

  const { error } = await userClient
    .from('profile_likes')
    .insert({ profile_id: profileId, user_id: auth.userId })

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(201).json({ liked: true })
}

async function addProfileComment(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise pour commenter.' })
    return
  }

  const profileId = String(req.body?.profile_id ?? '').trim()
  const content   = String(req.body?.content ?? '').trim()

  if (!profileId) {
    res.status(400).json({ error: 'profile_id requis.' })
    return
  }

  if (!content || content.length > 1000) {
    res.status(400).json({ error: 'Le commentaire doit contenir entre 1 et 1000 caractères.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { data: inserted, error } = await userClient
    .from('profile_comments')
    .insert({
      profile_id: profileId,
      user_id: auth.userId,
      content,
    })
    .select('id, content, created_at')
    .single()

  if (error || !inserted) {
    res.status(400).json({ error: error?.message ?? 'Impossible d’ajouter le commentaire.' })
    return
  }

  const { data: authorProfile } = await supabaseAdmin
    .from('profiles')
    .select('id, full_name, avatar_url, is_verified, account_type')
    .eq('id', auth.userId)
    .single()

  res.status(201).json({
    comment: {
      ...inserted,
      user: authorProfile ?? null,
    },
  })
}

async function deleteProfileComment(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise.' })
    return
  }

  const commentId = String(req.body?.comment_id ?? '').trim()
  if (!commentId) {
    res.status(400).json({ error: 'comment_id requis.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { error } = await userClient
    .from('profile_comments')
    .delete()
    .eq('id', commentId)
    .eq('user_id', auth.userId)

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({ deleted: true })
       }
