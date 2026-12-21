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

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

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
    case 'get_stars':
      await getProfileStars(req, res)
      return
    case 'set_star':
      await setProfileStar(req, res)
      return
    case 'delete_star':
      await deleteProfileStar(req, res)
      return
    case 'mark_seen':
      await markProfileSeen(req, res)
      return
    case 'list_comments':
      await listProfileComments(req, res)
      return
    case 'add_comment':
      await addProfileComment(req, res)
      return
    case 'delete_comment':
      await deleteProfileComment(req, res)
      return
    case 'add_reply':
      await addCommentReply(req, res)
      return
    case 'delete_reply':
      await deleteCommentReply(req, res)
      return
    case 'list_announcements':
      await listAnnouncements(req, res)
      return
    case 'toggle_announcement_like':
      await toggleAnnouncementLike(req, res)
      return
    case 'list_announcement_likes':
      await listAnnouncementLikes(req, res)
      return
    case 'list_announcement_comments':
      await listAnnouncementComments(req, res)
      return
    case 'add_announcement_comment':
      await addAnnouncementComment(req, res)
      return
    case 'delete_announcement_comment':
      await deleteAnnouncementComment(req, res)
      return
    case 'add_announcement_reply':
      await addAnnouncementReply(req, res)
      return
    case 'delete_announcement_reply':
      await deleteAnnouncementReply(req, res)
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

  const isSearching = searchTerms.length > 0
  // Sans recherche : on cache les profils déjà vus. Avec recherche : on cherche dans tous les profils.
  const useUnseenView = Boolean(authUser) && !isSearching

  const client = authUser ? getClientForUser(authUser.token) : supabaseAnon
  let query = client
    .from(useUnseenView ? 'v_public_profiles_unseen' : 'v_public_profiles')
    .select('*')

  // La vue complète ne retire pas le profil de l'utilisateur : on l'exclut ici
  if (authUser && isSearching) {
    query = query.neq('id', authUser.userId)
  }

  if (category && (VALID_CATEGORIES as readonly string[]).includes(category)) {
    query = query.eq('objective_category', category)
  }

  for (const term of searchTerms) {
    query = query.ilike('full_name', `%${term}%`)
  }

  const { data: profiles, error } = await query
    .order('rank_bucket', { ascending: true })
    .order('display_rank', { ascending: true })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(offset, offset + limit - 1)

  if (error) {
    console.error('[publicProfiles] Erreur chargement profils :', error.message)
    res.status(500).json({ error: 'Impossible de charger les profils publics.' })
    return
  }

  const profileIds = (profiles ?? []).map((p: any) => p.id)
  const myStarMap: Record<string, number> = {}
  const seenProfileIds = new Set<string>()

  if (authUser && profileIds.length > 0) {
    const starsPromise = client
      .from('profile_stars')
      .select('profile_id, stars')
      .eq('rater_type', 'user')
      .eq('user_id', authUser.userId)
      .in('profile_id', profileIds)

    const viewsPromise = isSearching
      ? client
          .from('profile_views')
          .select('profile_id')
          .eq('user_id', authUser.userId)
          .in('profile_id', profileIds)
      : Promise.resolve({ data: [], error: null })

    const [starsRes, viewsRes] = await Promise.all([starsPromise, viewsPromise])

    for (const row of starsRes?.data ?? []) {
      myStarMap[row.profile_id] = row.stars
    }

    if (isSearching) {
      for (const row of viewsRes?.data ?? []) {
        seenProfileIds.add(row.profile_id)
      }
    }
  }

  const result = (profiles ?? []).map((p: any) => ({
    ...p,
    comments_count: Number(p.comments_count ?? 0),
    my_star: myStarMap[p.id] ?? null,
    seen_by_me: isSearching ? seenProfileIds.has(p.id) : false,
  }))

  res.status(200).json({
    profiles: result,
    total: result.length,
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

  const authUser = await authenticateRequest(req)

  const { data, error } = await supabaseAnon
    .from('v_public_profiles')
    .select('*')
    .eq('slug', slug)
    .maybeSingle()

  if (error || !data) {
    res.status(404).json({ error: 'Profil introuvable.' })
    return
  }

  let myStar: number | null = null
  let seenByMe = false

  if (authUser) {
    const userClient = getClientForUser(authUser.token)

    const [starRes, viewRes] = await Promise.all([
      userClient
        .from('profile_stars')
        .select('stars')
        .eq('profile_id', data.id)
        .eq('rater_type', 'user')
        .eq('user_id', authUser.userId)
        .maybeSingle(),
      userClient
        .from('profile_views')
        .select('id')
        .eq('profile_id', data.id)
        .eq('user_id', authUser.userId)
        .maybeSingle(),
    ])

    myStar = starRes.data?.stars ?? null
    seenByMe = Boolean(viewRes.data?.id)
  }

  const { data: commentsData, error: commentsError } = await supabaseAnon
    .rpc('get_profile_comments', { p_profile_id: data.id })

  if (commentsError) {
    console.error('[publicProfiles] Erreur chargement commentaires profil :', commentsError.message)
    res.status(500).json({ error: 'Impossible de charger les commentaires du profil.' })
    return
  }

  const resolvedComments = Array.isArray(commentsData) ? commentsData : []

  res.status(200).json({
    profile: {
      ...data,
      comments: resolvedComments,
      comments_count: Number(data.comments_count ?? resolvedComments.length),
      my_star: myStar,
      seen_by_me: seenByMe,
    },
  })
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

async function getProfileStars(req: Request, res: Response): Promise<void> {
  const profileId = String(req.body?.profile_id ?? req.query?.profile_id ?? '').trim()
  if (!profileId) {
    res.status(400).json({ error: 'profile_id requis.' })
    return
  }

  const [starsRes, summaryRes] = await Promise.all([
    supabaseAnon.rpc('get_profile_stars', { p_profile_id: profileId }),
    supabaseAdmin
      .from('profiles')
      .select('stars_avg, stars_count, stars_sum, views_count, comments_count')
      .eq('id', profileId)
      .maybeSingle(),
  ])

  if (starsRes.error) {
    console.error('[publicProfiles] Erreur chargement étoiles :', starsRes.error.message)
    res.status(500).json({ error: 'Impossible de charger les notes.' })
    return
  }

  res.status(200).json({
    stars: Array.isArray(starsRes.data) ? starsRes.data : [],
    summary: {
      stars_avg: Number(summaryRes.data?.stars_avg ?? 0),
      stars_count: Number(summaryRes.data?.stars_count ?? 0),
      stars_sum: Number(summaryRes.data?.stars_sum ?? 0),
      views_count: Number(summaryRes.data?.views_count ?? 0),
      comments_count: Number(summaryRes.data?.comments_count ?? 0),
    },
  })
}

async function setProfileStar(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise pour attribuer des étoiles.' })
    return
  }

  const profileId = String(req.body?.profile_id ?? '').trim()
  const starsRaw  = Number(req.body?.stars)

  if (!profileId) {
    res.status(400).json({ error: 'profile_id requis.' })
    return
  }

  if (!Number.isInteger(starsRaw) || starsRaw < 1 || starsRaw > 5) {
    res.status(400).json({ error: 'La note doit être un entier entre 1 et 5.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { data: existing } = await userClient
    .from('profile_stars')
    .select('id')
    .eq('profile_id', profileId)
    .eq('rater_type', 'user')
    .eq('user_id', auth.userId)
    .maybeSingle()

  if (existing?.id) {
    const { data: updatedRow, error } = await userClient
      .from('profile_stars')
      .update({ stars: starsRaw })
      .eq('id', existing.id)
      .select('id, stars, created_at, updated_at')
      .single()

    if (error || !updatedRow) {
      res.status(400).json({ error: error?.message ?? 'Impossible de modifier la note.' })
      return
    }

    const { data: summary } = await supabaseAdmin
      .from('profiles')
      .select('stars_avg, stars_count, stars_sum, views_count, comments_count')
      .eq('id', profileId)
      .maybeSingle()

    res.status(200).json({
      rating: updatedRow,
      updated: true,
      summary: {
        stars_avg: Number(summary?.stars_avg ?? 0),
        stars_count: Number(summary?.stars_count ?? 0),
        stars_sum: Number(summary?.stars_sum ?? 0),
        views_count: Number(summary?.views_count ?? 0),
        comments_count: Number(summary?.comments_count ?? 0),
      },
    })
    return
  }

  const { data: insertedRow, error } = await userClient
    .from('profile_stars')
    .insert({
      profile_id: profileId,
      rater_type: 'user',
      user_id: auth.userId,
      admin_user_id: null,
      stars: starsRaw,
    })
    .select('id, stars, created_at, updated_at')
    .single()

  if (error || !insertedRow) {
    res.status(400).json({ error: error?.message ?? 'Impossible d’enregistrer la note.' })
    return
  }

  const { data: summary } = await supabaseAdmin
    .from('profiles')
    .select('stars_avg, stars_count, stars_sum, views_count, comments_count')
    .eq('id', profileId)
    .maybeSingle()

  res.status(201).json({
    rating: insertedRow,
    updated: false,
    summary: {
      stars_avg: Number(summary?.stars_avg ?? 0),
      stars_count: Number(summary?.stars_count ?? 0),
      stars_sum: Number(summary?.stars_sum ?? 0),
      views_count: Number(summary?.views_count ?? 0),
      comments_count: Number(summary?.comments_count ?? 0),
    },
  })
}

async function deleteProfileStar(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise.' })
    return
  }

  const profileId = String(req.body?.profile_id ?? '').trim()
  if (!profileId) {
    res.status(400).json({ error: 'profile_id requis.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { error } = await userClient
    .from('profile_stars')
    .delete()
    .eq('profile_id', profileId)
    .eq('rater_type', 'user')
    .eq('user_id', auth.userId)

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  const { data: summary } = await supabaseAdmin
    .from('profiles')
    .select('stars_avg, stars_count, stars_sum, views_count, comments_count')
    .eq('id', profileId)
    .maybeSingle()

  res.status(200).json({
    deleted: true,
    summary: {
      stars_avg: Number(summary?.stars_avg ?? 0),
      stars_count: Number(summary?.stars_count ?? 0),
      stars_sum: Number(summary?.stars_sum ?? 0),
      views_count: Number(summary?.views_count ?? 0),
      comments_count: Number(summary?.comments_count ?? 0),
    },
  })
}

// Accepte un seul profil (profile_id) ou plusieurs d'un coup (profile_ids)
async function markProfileSeen(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise pour marquer un profil comme vu.' })
    return
  }

  const rawIds: unknown[] = Array.isArray(req.body?.profile_ids)
    ? req.body.profile_ids
    : [req.body?.profile_id]

  const profileIds = Array.from(
    new Set(rawIds.map((id) => String(id ?? '').trim()).filter(Boolean))
  ).slice(0, 100)

  if (profileIds.length === 0) {
    res.status(400).json({ error: 'profile_id ou profile_ids requis.' })
    return
  }

  const userClient = getClientForUser(auth.token)
  const seenAt = new Date().toISOString()

  const { error } = await userClient
    .from('profile_views')
    .upsert(
      profileIds.map((id) => ({ profile_id: id, user_id: auth.userId, seen_at: seenAt })),
      { onConflict: 'profile_id,user_id', ignoreDuplicates: true }
    )

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({ seen: true, seen_by_me: true, count: profileIds.length })
}

async function listProfileComments(req: Request, res: Response): Promise<void> {
  const profileId = String(req.body?.profile_id ?? req.query?.profile_id ?? '').trim()
  if (!profileId) {
    res.status(400).json({ error: 'profile_id requis.' })
    return
  }

  const { data, error } = await supabaseAnon
    .rpc('get_profile_comments', { p_profile_id: profileId })

  if (error) {
    console.error('[publicProfiles] Erreur chargement commentaires :', error.message)
    res.status(500).json({ error: 'Impossible de charger les commentaires.' })
    return
  }

  res.status(200).json({ comments: Array.isArray(data) ? data : [] })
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
      author_type: 'user',
      user_id: auth.userId,
      admin_user_id: null,
      content,
    })
    .select('id, profile_id, author_id, content, created_at, updated_at')
    .single()

  if (error || !inserted) {
    res.status(400).json({ error: error?.message ?? 'Impossible d’ajouter le commentaire.' })
    return
  }

  const { data: author } = await supabaseAdmin
    .from('v_authors')
    .select('id, full_name, is_verified, account_type, language')
    .eq('id', auth.userId)
    .maybeSingle()

  res.status(201).json({
    comment: {
      ...inserted,
      full_name: author?.full_name ?? null,
      user: author ?? null,
      replies: [],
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
    .eq('author_type', 'user')
    .eq('user_id', auth.userId)

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({ deleted: true })
}

async function addCommentReply(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise pour répondre.' })
    return
  }

  const commentId = String(req.body?.comment_id ?? '').trim()
  const content   = String(req.body?.content ?? '').trim()

  if (!commentId) {
    res.status(400).json({ error: 'comment_id requis.' })
    return
  }

  if (!content || content.length > 1000) {
    res.status(400).json({ error: 'La réponse doit contenir entre 1 et 1000 caractères.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { data: inserted, error } = await userClient
    .from('profile_comment_replies')
    .insert({
      comment_id: commentId,
      author_type: 'user',
      user_id: auth.userId,
      admin_user_id: null,
      content,
    })
    .select('id, comment_id, author_id, content, created_at, updated_at')
    .single()

  if (error || !inserted) {
    res.status(400).json({ error: error?.message ?? 'Impossible d’ajouter la réponse.' })
    return
  }

  const { data: author } = await supabaseAdmin
    .from('v_authors')
    .select('id, full_name, is_verified, account_type, language')
    .eq('id', auth.userId)
    .maybeSingle()

  res.status(201).json({
    reply: {
      ...inserted,
      full_name: author?.full_name ?? null,
      user: author ?? null,
    },
  })
}

async function deleteCommentReply(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise.' })
    return
  }

  const replyId = String(req.body?.reply_id ?? '').trim()
  if (!replyId) {
    res.status(400).json({ error: 'reply_id requis.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { error } = await userClient
    .from('profile_comment_replies')
    .delete()
    .eq('id', replyId)
    .eq('author_type', 'user')
    .eq('user_id', auth.userId)

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({ deleted: true })
}

async function listAnnouncements(req: Request, res: Response): Promise<void> {
  const profileId = String(req.body?.profile_id ?? req.query?.profile_id ?? '').trim()
  const limitRaw  = Number(req.body?.limit ?? req.query?.limit ?? 50)
  const offsetRaw = Number(req.body?.offset ?? req.query?.offset ?? 0)
  const limit     = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100) : 50
  const offset    = Number.isFinite(offsetRaw) ? Math.max(Math.trunc(offsetRaw), 0) : 0

  const authUser = await authenticateRequest(req)
  const client   = authUser ? getClientForUser(authUser.token) : supabaseAnon

  let query = client
    .from('v_announcements')
    .select('*')

  if (profileId) {
    query = query.eq('profile_id', profileId)
  }

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)

  if (error) {
    console.error('[publicProfiles] Erreur chargement annonces :', error.message)
    res.status(500).json({ error: 'Impossible de charger les annonces.' })
    return
  }

  const announcements = (data ?? []).map((a: any) => ({
    ...a,
    likes_count: Number(a.likes_count ?? 0),
    comments_count: Number(a.comments_count ?? 0),
    liked_by_me: Boolean(a.liked_by_me ?? false),
  }))

  res.status(200).json({
    announcements,
    total: announcements.length,
    limit,
    offset,
  })
}

async function toggleAnnouncementLike(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise pour liker une annonce.' })
    return
  }

  const announcementId = String(req.body?.announcement_id ?? '').trim()
  if (!announcementId) {
    res.status(400).json({ error: 'announcement_id requis.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { data: existing } = await userClient
    .from('announcement_likes')
    .select('id')
    .eq('announcement_id', announcementId)
    .eq('author_type', 'user')
    .eq('user_id', auth.userId)
    .maybeSingle()

  let liked = false

  if (existing?.id) {
    const { error } = await userClient
      .from('announcement_likes')
      .delete()
      .eq('id', existing.id)

    if (error) {
      res.status(400).json({ error: error.message })
      return
    }
    liked = false
  } else {
    const { error } = await userClient
      .from('announcement_likes')
      .insert({
        announcement_id: announcementId,
        author_type: 'user',
        user_id: auth.userId,
        admin_user_id: null,
      })

    if (error) {
      res.status(400).json({ error: error.message })
      return
    }
    liked = true
  }

  const { data: summary } = await supabaseAdmin
    .from('announcements')
    .select('likes_count, comments_count')
    .eq('id', announcementId)
    .maybeSingle()

  res.status(200).json({
    liked,
    liked_by_me: liked,
    likes_count: Number(summary?.likes_count ?? 0),
    comments_count: Number(summary?.comments_count ?? 0),
  })
}

async function listAnnouncementLikes(req: Request, res: Response): Promise<void> {
  const announcementId = String(req.body?.announcement_id ?? req.query?.announcement_id ?? '').trim()
  if (!announcementId) {
    res.status(400).json({ error: 'announcement_id requis.' })
    return
  }

  const { data, error } = await supabaseAnon
    .rpc('get_announcement_likes', { p_announcement_id: announcementId })

  if (error) {
    console.error('[publicProfiles] Erreur chargement likes annonce :', error.message)
    res.status(500).json({ error: 'Impossible de charger les likes.' })
    return
  }

  res.status(200).json({ likes: Array.isArray(data) ? data : [] })
}

async function listAnnouncementComments(req: Request, res: Response): Promise<void> {
  const announcementId = String(req.body?.announcement_id ?? req.query?.announcement_id ?? '').trim()
  if (!announcementId) {
    res.status(400).json({ error: 'announcement_id requis.' })
    return
  }

  const { data, error } = await supabaseAnon
    .rpc('get_announcement_comments', { p_announcement_id: announcementId })

  if (error) {
    console.error('[publicProfiles] Erreur chargement commentaires annonce :', error.message)
    res.status(500).json({ error: 'Impossible de charger les commentaires.' })
    return
  }

  res.status(200).json({ comments: Array.isArray(data) ? data : [] })
}

async function addAnnouncementComment(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise pour commenter.' })
    return
  }

  const announcementId = String(req.body?.announcement_id ?? '').trim()
  const content        = String(req.body?.content ?? '').trim()

  if (!announcementId) {
    res.status(400).json({ error: 'announcement_id requis.' })
    return
  }

  if (!content || content.length > 1000) {
    res.status(400).json({ error: 'Le commentaire doit contenir entre 1 et 1000 caractères.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { data: inserted, error } = await userClient
    .from('announcement_comments')
    .insert({
      announcement_id: announcementId,
      author_type: 'user',
      user_id: auth.userId,
      admin_user_id: null,
      content,
    })
    .select('id, announcement_id, author_id, content, created_at, updated_at')
    .single()

  if (error || !inserted) {
    res.status(400).json({ error: error?.message ?? 'Impossible d’ajouter le commentaire.' })
    return
  }

  const { data: author } = await supabaseAdmin
    .from('v_authors')
    .select('id, full_name, is_verified, account_type, language')
    .eq('id', auth.userId)
    .maybeSingle()

  res.status(201).json({
    comment: {
      ...inserted,
      full_name: author?.full_name ?? null,
      user: author ?? null,
      replies: [],
    },
  })
}

async function deleteAnnouncementComment(req: Request, res: Response): Promise<void> {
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
    .from('announcement_comments')
    .delete()
    .eq('id', commentId)
    .eq('author_type', 'user')
    .eq('user_id', auth.userId)

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({ deleted: true })
}

async function addAnnouncementReply(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise pour répondre.' })
    return
  }

  const commentId = String(req.body?.comment_id ?? '').trim()
  const content   = String(req.body?.content ?? '').trim()

  if (!commentId) {
    res.status(400).json({ error: 'comment_id requis.' })
    return
  }

  if (!content || content.length > 1000) {
    res.status(400).json({ error: 'La réponse doit contenir entre 1 et 1000 caractères.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { data: inserted, error } = await userClient
    .from('announcement_comment_replies')
    .insert({
      comment_id: commentId,
      author_type: 'user',
      user_id: auth.userId,
      admin_user_id: null,
      content,
    })
    .select('id, comment_id, author_id, content, created_at, updated_at')
    .single()

  if (error || !inserted) {
    res.status(400).json({ error: error?.message ?? 'Impossible d’ajouter la réponse.' })
    return
  }

  const { data: author } = await supabaseAdmin
    .from('v_authors')
    .select('id, full_name, is_verified, account_type, language')
    .eq('id', auth.userId)
    .maybeSingle()

  res.status(201).json({
    reply: {
      ...inserted,
      full_name: author?.full_name ?? null,
      user: author ?? null,
    },
  })
}

async function deleteAnnouncementReply(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise.' })
    return
  }

  const replyId = String(req.body?.reply_id ?? '').trim()
  if (!replyId) {
    res.status(400).json({ error: 'reply_id requis.' })
    return
  }

  const userClient = getClientForUser(auth.token)

  const { error } = await userClient
    .from('announcement_comment_replies')
    .delete()
    .eq('id', replyId)
    .eq('author_type', 'user')
    .eq('user_id', auth.userId)

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({ deleted: true })
}
