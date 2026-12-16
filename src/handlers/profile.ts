// =====================================================
// HANDLER PROFIL UTILISATEUR + SIGNED URL AVATAR — src/handlers/profile.ts
// Actions :
// - get_me : récupérer son propre profil
// - update_profile : mettre à jour nom, type de compte (public/private), objectif, description
// - get-upload-url : générer une Signed Upload URL Supabase Storage
// - confirm-upload : valider le path, enregistrer avatar_url (?t=timestamp) et supprimer l'ancien fichier
// =====================================================

import { Request, Response } from 'express'
import { getClientForUser, supabaseAdmin } from '../config/supabase'

const SUPABASE_URL      = process.env.SUPABASE_URL!
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY!
const BUCKET_NAME       = 'profile-media'

const ALLOWED_CONTEXTS    = ['avatar'] as const
const VALID_ACCOUNT_TYPES = ['public', 'private'] as const
const VALID_CATEGORIES    = ['business', 'love', 'friendship'] as const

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
    default:
      res.status(400).json({ error: 'Action profil invalide.' })
  }
}

async function getMyProfile(req: Request, res: Response): Promise<void> {
  const userId = String(req.body?.user_id ?? '')
  const token  = extractAccessToken(req)
  const userClient = getClientForUser(token)

  const { data, error } = await userClient
    .from('profiles')
    .select('id, full_name, email, account_type, objective_category, objective_description, is_verified, avatar_url, created_at, updated_at')
    .eq('id', userId)
    .single()

  if (error || !data) {
    res.status(404).json({ error: 'Profil introuvable.' })
    return
  }

  res.status(200).json({ profile: data })
}

async function updateMyProfile(req: Request, res: Response): Promise<void> {
  const userId               = String(req.body?.user_id ?? '')
  const token                = extractAccessToken(req)
  const fullName             = String(req.body?.full_name ?? '').trim()
  const accountType          = String(req.body?.account_type ?? 'private')
  const objectiveCategory    = String(req.body?.objective_category ?? '').trim()
  const objectiveDescription = String(req.body?.objective_description ?? '').trim()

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

  const userClient = getClientForUser(token)

  const payload = {
    full_name:             fullName,
    account_type:          accountType,
    objective_category:    accountType === 'public' ? objectiveCategory : null,
    objective_description: accountType === 'public' ? objectiveDescription : null,
  }

  const { data, error } = await userClient
    .from('profiles')
    .update(payload)
    .eq('id', userId)
    .select('id, full_name, email, account_type, objective_category, objective_description, is_verified, avatar_url, created_at, updated_at')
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

// =====================================================
// ÉTAPE 1 : GÉNÉRER UNE SIGNED UPLOAD URL SUPABASE
// =====================================================
async function getSignedUploadUrl(req: Request, res: Response): Promise<void> {
  const userId  = String(req.body?.user_id ?? '')
  const token   = extractAccessToken(req)
  const context = String(req.body?.context ?? 'avatar').trim()

  if (!(ALLOWED_CONTEXTS as readonly string[]).includes(context)) {
    res.status(400).json({ error: 'Contexte d’upload non autorisé.' })
    return
  }

  const timestampMs = Date.now()
  const objectPath  = `${userId}/${context}/${timestampMs}`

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

// =====================================================
// ÉTAPE 3 : VALIDER LE PATH, ENREGISTRER EN BASE & SUPPRIMER L'ANCIEN FICHIER
// =====================================================
async function confirmAvatarUpload(req: Request, res: Response): Promise<void> {
  const userId  = String(req.body?.user_id ?? '')
  const token   = extractAccessToken(req)
  const context = String(req.body?.context ?? 'avatar').trim()
  const path    = String(req.body?.path ?? '').trim()

  if (!(ALLOWED_CONTEXTS as readonly string[]).includes(context)) {
    res.status(400).json({ error: 'Contexte d’upload non autorisé.' })
    return
  }

  // Validation stricte du préfixe utilisateur/contexte + suffixe numérique (timestamp)
  const expectedPrefix = `${userId}/${context}/`
  const escapedPrefix  = expectedPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const validPathRegex = new RegExp(`^${escapedPrefix}\\d+$`)

  if (!validPathRegex.test(path)) {
    res.status(403).json({ error: 'Chemin de fichier invalide ou non autorisé.' })
    return
  }

  const userClient = getClientForUser(token)

  // Lecture de l'ancienne image avant mise à jour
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

  // Mise à jour uniquement de la colonne avatar_url
  const { data: updatedProfile, error: updateErr } = await userClient
    .from('profiles')
    .update({ avatar_url: cacheBustedPublicUrl })
    .eq('id', userId)
    .select('id, full_name, email, account_type, objective_category, objective_description, is_verified, avatar_url, created_at, updated_at')
    .single()

  if (updateErr || !updatedProfile) {
    res.status(400).json({ error: 'Impossible d’enregistrer la nouvelle photo de profil.' })
    return
  }

  // Suppression best-effort de l'ancien fichier dans Storage (uniquement si préfixé par userId/)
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
