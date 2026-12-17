// src/handlers/publicProfiles.ts
import { Request, Response } from 'express'
import { supabaseAnon, supabaseAdmin, getClientForUser } from '../config/supabase'
import { touchUserPresenceIfNeeded } from '../config/presence'

const VALID_CATEGORIES = ['business', 'love', 'friendship'] as const

const SEARCH_MAX_LENGTH = 100
const SEARCH_MAX_TERMS  = 5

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

// Échappe les caractères spéciaux de LIKE/ILIKE (\, % et _) pour qu'ils soient traités comme du texte
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

// Découpe la recherche en mots (max 5) : "ebo seb" trouve "Sébastien Ebo" quel que soit l'ordre
function extractSearchTerms(req: Request): string[] {
  const raw = typeof req.body?.search === 'string'
    ? req.body.search
    : typeof req.query?.search === 'string'
      ? req.query.search
      : ''

  return raw
    .trim()
    .slice(0, SEARCH_MAX_LENGTH)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, SEARCH_MAX_TERMS)
    .map(escapeLikePattern)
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
  const category = typeof req.body?.category === 'string'
    ? req.body.category
    : typeof req.query?.category === 'string'
      ? req.query.category
      : undefined

  const searchTerms = extractSearchTerms(req)

  const limitRaw  = Number(req.body?.limit ?? req.query?.limit ?? 100)
  const offsetRaw = Number(req.body?.offset ?? req.query?.offset ?? 0)
  const limit     = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100) : 100
  const offset    = Number.isFinite(offsetRaw) ? Math.max(Math.trunc(offsetRaw), 0) : 0

  const authUser = await authenticateRequest(req)

  let query = supabaseAnon
    .from('v_public_profiles')
    .select('*', { count: 'exact' })

  if (category && (VALID_CATEGORIES as readonly string[]).includes(category)) {
    query = query.eq('objective_category', category)
  }

  // Recherche par nom complet : chaque mot doit être présent (ET), insensible à la casse
  for (const term of searchTerms) {
    query = query.ilike('full_name', `%${term}%`)
  }

  const { data: profiles, count, error } = await query.range(offset, offset + limit - 1)

  if (error) {
    console.error('[publicProfiles] Erreur chargement profils :', error.message)
    res.status(500).json({ error: 'Impossible de charger les profils publics.' })
    return
  }

  const profileIds = (profiles ?? []).map((p: any) => p.id)
  const likedByMeMap: Record<string, boolean> = {}

  if (authUser && profileIds.length > 0) {
    const { data: myLikes } = await supabaseAnon
      .from('profile_likes')
      .select('profile_id')
      .eq('user_id', authUser.userId)
      .in('profile_id', profileIds)

    for (const row of myLikes ?? []) {
      likedByMeMap[row.profile_id] = true
    }
  }

  const result = (profiles ?? []).map((p: any) => ({
    ...p,
    liked_by_me: Boolean(likedByMeMap[p.id]),
  }))

  res.status(200).json({
    profiles: result,
    total: count ?? result.length,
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
    .from('v_public_profiles')
    .select('*')
    .eq('slug', slug)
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
    .select('is_hidden')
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
