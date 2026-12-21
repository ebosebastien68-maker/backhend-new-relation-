// src/handlers/profile.ts
import { Request, Response } from 'express'
import { getClientForUser, supabaseAdmin } from '../config/supabase'

const SUPABASE_URL      = process.env.SUPABASE_URL!
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY!
const BUCKET_NAME       = 'profile-media'

const ALLOWED_CONTEXTS          = ['avatar', 'announcement_image', 'announcement_video'] as const
const VALID_ACCOUNT_TYPES       = ['public', 'private'] as const
const VALID_CATEGORIES          = ['business', 'love', 'friendship'] as const
const MAX_PENDING_ANNOUNCEMENTS = 5

const PROFILE_SELECT_FIELDS =
  'id, full_name, email, account_type, objective_category, objective_description, language, is_verified, avatar_url, slug, stars_avg, stars_count, stars_sum, views_count, comments_count, created_at, updated_at'

function extractAccessToken(req: Request): string {
  const authHeader = req.headers.authorization
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.split(' ')[1]
  }
  return String(req.body?.access_token ?? '')
}

function extractStoragePathFromPublicUrl(publicUrl: string | null): string | null {
  if (!publicUrl) return null
  const cleanUrl = publicUrl.split('?')[0]
  const marker = `/storage/v1/object/public/${BUCKET_NAME}/`
  const idx = cleanUrl.indexOf(marker)
  if (idx === -1) return null
  return decodeURIComponent(cleanUrl.slice(idx + marker.length))
}

export async function handleProfile(req: Request, res: Response): Promise<void> {
  const action = String(req.body?.action ?? '')

  switch (action) {
    case 'get_me':
      await getMyProfile(req, res)
      return
    case 'update_profile':
      await updateMyProfile(req, res)
      return
    case 'get-upload-url':
      await getSignedUploadUrl(req, res)
      return
    case 'confirm-upload':
      await confirmAvatarUpload(req, res)
      return
    case 'create_pending_announcement':
      await createPendingAnnouncement(req, res)
      return
    case 'list_my_pending_announcements':
      await listMyPendingAnnouncements(req, res)
      return
    case 'delete_my_pending_announcement':
      await deleteMyPendingAnnouncement(req, res)
      return
    case 'list_my_announcements':
      await listMyAnnouncements(req, res)
      return
    case 'get_my_comments':
      await getMyComments(req, res)
      return
    case 'get_my_stars':
      await getMyStars(req, res)
      return
    default:
      res.status(400).json({ error: 'Action profil invalide.' })
  }
}

async function getMyProfile(req: Request, res: Response): Promise<void> {
  const userId = String(req.body?.user_id ?? '').trim()
  const token  = extractAccessToken(req)
  const userClient = getClientForUser(token)

  const { data, error } = await userClient
    .from('profiles')
    .select(PROFILE_SELECT_FIELDS)
    .eq('id', userId)
    .single()

  if (error || !data) {
    res.status(404).json({ error: 'Profil introuvable.' })
    return
  }

  res.status(200).json({ profile: data })
}

async function updateMyProfile(req: Request, res: Response): Promise<void> {
  const userId               = String(req.body?.user_id ?? '').trim()
  const token                = extractAccessToken(req)
  const fullName             = String(req.body?.full_name ?? '').trim()
  const accountType          = String(req.body?.account_type ?? 'private')
  const objectiveCategory    = String(req.body?.objective_category ?? '').trim()
  const objectiveDescription = String(req.body?.objective_description ?? '').trim()
  const rawLanguage          = req.body?.language !== undefined ? String(req.body.language).trim() : undefined

  if (!fullName || fullName.length < 2) {
    res.status(400).json({ error: 'Le nom complet doit contenir au moins 2 caractères.' })
    return
  }

  if (!(VALID_ACCOUNT_TYPES as readonly string[]).includes(accountType)) {
    res.status(400).json({ error: 'Type de compte invalide (public ou private).' })
    return
  }

  if (accountType === 'public') {
    if (!(VALID_CATEGORIES as readonly string[]).includes(objectiveCategory)) {
      res.status(400).json({ error: 'Choisissez une catégorie d’objectif (business, love ou friendship).' })
      return
    }
    if (!objectiveDescription || objectiveDescription.length < 10) {
      res.status(400).json({ error: 'La description de l’objectif doit contenir au moins 10 caractères.' })
      return
    }
  }

  if (rawLanguage !== undefined && (rawLanguage.length < 2 || rawLanguage.length > 10)) {
    res.status(400).json({ error: 'La langue doit contenir entre 2 et 10 caractères (ex: fr, en, fr-FR).' })
    return
  }

  const userClient = getClientForUser(token)

  const payload: Record<string, any> = {
    full_name:             fullName,
    account_type:          accountType,
    objective_category:    accountType === 'public' ? objectiveCategory : null,
    objective_description: accountType === 'public' ? objectiveDescription : null,
  }

  if (rawLanguage !== undefined) {
    payload.language = rawLanguage
  }

  const { data, error } = await userClient
    .from('profiles')
    .update(payload)
    .eq('id', userId)
    .select(PROFILE_SELECT_FIELDS)
    .single()

  if (error || !data) {
    res.status(400).json({ error: error?.message ?? 'Échec de la mise à jour du profil.' })
    return
  }

  res.status(200).json({
    message: 'Profil mis à jour avec succès.',
    profile: data,
  })
}

async function getSignedUploadUrl(req: Request, res: Response): Promise<void> {
  const userId  = String(req.body?.user_id ?? '').trim()
  const token   = extractAccessToken(req)
  const context = String(req.body?.context ?? 'avatar').trim()

  if (!(ALLOWED_CONTEXTS as readonly string[]).includes(context)) {
    res.status(400).json({ error: 'Contexte d’upload non autorisé.' })
    return
  }

  const timestampMs = Date.now()
  const randomSuffix = Math.floor(Math.random() * 10000)
  const objectPath  =
    context === 'avatar'
      ? `${userId}/${context}/${timestampMs}`
      : `${userId}/${context}/${timestampMs}_${randomSuffix}`

  const signEndpoint = `${SUPABASE_URL}/storage/v1/object/upload/sign/${BUCKET_NAME}/${objectPath}`

  const storageResponse = await fetch(signEndpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  })

  const signJson: any = await storageResponse.json().catch(() => ({}))

  if (!storageResponse.ok || !signJson?.url) {
    console.error('[profile:get-upload-url] Erreur Storage :', signJson)
    res.status(502).json({ error: 'Impossible de générer l’URL d’upload signée.' })
    return
  }

  const signedUrl = signJson.url.startsWith('http')
    ? signJson.url
    : `${SUPABASE_URL}/storage/v1${signJson.url}`

  const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET_NAME}/${objectPath}`

  res.status(200).json({
    signed_url: signedUrl,
    path: objectPath,
    public_url: publicUrl,
  })
}

async function confirmAvatarUpload(req: Request, res: Response): Promise<void> {
  const userId  = String(req.body?.user_id ?? '').trim()
  const token   = extractAccessToken(req)
  const context = String(req.body?.context ?? 'avatar').trim()
  const path    = String(req.body?.path ?? '').trim()

  if (context !== 'avatar') {
    res.status(400).json({ error: 'Contexte de confirmation non autorisé.' })
    return
  }

  const expectedPrefix = `${userId}/${context}/`
  const escapedPrefix  = expectedPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const validPathRegex = new RegExp(`^${escapedPrefix}\\d+$`)

  if (!validPathRegex.test(path)) {
    res.status(403).json({ error: 'Chemin de fichier invalide ou non autorisé.' })
    return
  }

  const userClient = getClientForUser(token)

  const { data: currentProfile, error: readErr } = await userClient
    .from('profiles')
    .select('avatar_url')
    .eq('id', userId)
    .single()

  if (readErr) {
    res.status(404).json({ error: 'Profil introuvable.' })
    return
  }

  const oldObjectPath = extractStoragePathFromPublicUrl(currentProfile?.avatar_url ?? null)
  const cacheBustedPublicUrl = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET_NAME}/${path}?t=${Date.now()}`

  const { data: updatedProfile, error: updateErr } = await userClient
    .from('profiles')
    .update({ avatar_url: cacheBustedPublicUrl })
    .eq('id', userId)
    .select(PROFILE_SELECT_FIELDS)
    .single()

  if (updateErr || !updatedProfile) {
    res.status(400).json({ error: 'Impossible d’enregistrer la nouvelle photo de profil.' })
    return
  }

  if (oldObjectPath && oldObjectPath !== path && oldObjectPath.startsWith(`${userId}/`)) {
    await supabaseAdmin.storage
      .from(BUCKET_NAME)
      .remove([oldObjectPath])
      .catch((err) => console.warn('[profile:confirm-upload] Suppression ancien avatar ignorée :', err))
  }

  res.status(200).json({
    public_url: cacheBustedPublicUrl,
    profile: updatedProfile,
  })
}

async function createPendingAnnouncement(req: Request, res: Response): Promise<void> {
  const userId  = String(req.body?.user_id ?? '').trim()
  const token   = extractAccessToken(req)
  const title   = String(req.body?.title ?? '').trim()
  const content = String(req.body?.content ?? '').trim()

  if (!userId) {
    res.status(401).json({ error: 'Utilisateur non authentifié.' })
    return
  }

  if (!title || title.length < 3) {
    res.status(400).json({ error: 'Le titre doit contenir au moins 3 caractères.' })
    return
  }

  if (!content || content.length < 5) {
    res.status(400).json({ error: 'Le contenu doit contenir au moins 5 caractères.' })
    return
  }

  const userClient = getClientForUser(token)

  const { count, error: countErr } = await userClient
    .from('announcements_pending')
    .select('id', { count: 'exact', head: true })
    .eq('profile_id', userId)

  if (countErr) {
    res.status(400).json({ error: countErr.message })
    return
  }

  if ((count ?? 0) >= MAX_PENDING_ANNOUNCEMENTS) {
    res.status(400).json({
      error: `Vous avez déjà atteint la limite de ${MAX_PENDING_ANNOUNCEMENTS} annonces provisoires en attente.`,
    })
    return
  }

  const image_urls = Array.isArray(req.body?.image_urls)
    ? req.body.image_urls.filter((u: any) => typeof u === 'string' && u.trim()).map((u: string) => u.trim())
    : []
  const video_urls = Array.isArray(req.body?.video_urls)
    ? req.body.video_urls.filter((u: any) => typeof u === 'string' && u.trim()).map((u: string) => u.trim())
    : []
  const link_url =
    typeof req.body?.link_url === 'string' && req.body.link_url.trim()
      ? req.body.link_url.trim()
      : null
  const link_title =
    typeof req.body?.link_title === 'string' && req.body.link_title.trim()
      ? req.body.link_title.trim()
      : null

  const { data, error } = await userClient
    .from('announcements_pending')
    .insert({
      profile_id: userId,
      title,
      content,
      image_urls,
      video_urls,
      link_url,
      link_title,
    })
    .select('*')
    .single()

  if (error || !data) {
    res.status(400).json({ error: error?.message ?? 'Impossible de créer l’annonce provisoire.' })
    return
  }

  res.status(201).json({
    message: 'Annonce provisoire créée avec succès.',
    pending_announcement: data,
  })
}

async function listMyPendingAnnouncements(req: Request, res: Response): Promise<void> {
  const userId = String(req.body?.user_id ?? '').trim()
  const token  = extractAccessToken(req)

  if (!userId) {
    res.status(401).json({ error: 'Utilisateur non authentifié.' })
    return
  }

  const userClient = getClientForUser(token)

  const { data, error } = await userClient
    .from('announcements_pending')
    .select('*')
    .eq('profile_id', userId)
    .order('created_at', { ascending: false })

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({
    pending_announcements: data || [],
    count: (data || []).length,
    max: MAX_PENDING_ANNOUNCEMENTS,
  })
}

async function deleteMyPendingAnnouncement(req: Request, res: Response): Promise<void> {
  const userId    = String(req.body?.user_id ?? '').trim()
  const token     = extractAccessToken(req)
  const pendingId = String(req.body?.pending_id ?? '').trim()

  if (!userId || !pendingId) {
    res.status(400).json({ error: 'user_id et pending_id requis.' })
    return
  }

  const userClient = getClientForUser(token)

  const { error } = await userClient
    .from('announcements_pending')
    .delete()
    .eq('id', pendingId)
    .eq('profile_id', userId)

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({ ok: true })
}

async function listMyAnnouncements(req: Request, res: Response): Promise<void> {
  const userId = String(req.body?.user_id ?? '').trim()
  const token  = extractAccessToken(req)

  if (!userId) {
    res.status(401).json({ error: 'Utilisateur non authentifié.' })
    return
  }

  const userClient = getClientForUser(token)

  const { data, error } = await userClient
    .from('v_announcements')
    .select('*')
    .eq('profile_id', userId)
    .order('created_at', { ascending: false })

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  const announcements = (data ?? []).map((a: any) => ({
    ...a,
    likes_count: Number(a.likes_count ?? 0),
    comments_count: Number(a.comments_count ?? 0),
    liked_by_me: Boolean(a.liked_by_me ?? false),
  }))

  res.status(200).json({ announcements, total: announcements.length })
}

async function getMyComments(req: Request, res: Response): Promise<void> {
  const userId = String(req.body?.user_id ?? '').trim()
  const token  = extractAccessToken(req)

  if (!userId) {
    res.status(401).json({ error: 'Utilisateur non authentifié.' })
    return
  }

  const userClient = getClientForUser(token)

  const { data, error } = await userClient
    .rpc('get_profile_comments', { p_profile_id: userId })

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({ comments: Array.isArray(data) ? data : [] })
}

async function getMyStars(req: Request, res: Response): Promise<void> {
  const userId = String(req.body?.user_id ?? '').trim()
  const token  = extractAccessToken(req)

  if (!userId) {
    res.status(401).json({ error: 'Utilisateur non authentifié.' })
    return
  }

  const userClient = getClientForUser(token)

  const [starsRes, summaryRes] = await Promise.all([
    userClient.rpc('get_profile_stars', { p_profile_id: userId }),
    userClient
      .from('profiles')
      .select('stars_avg, stars_count, stars_sum, views_count, comments_count')
      .eq('id', userId)
      .maybeSingle(),
  ])

  if (starsRes.error) {
    res.status(400).json({ error: starsRes.error.message })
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
