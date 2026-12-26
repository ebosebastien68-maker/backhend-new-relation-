// =====================================================
// HANDLER AUTHENTIFICATION — src/handlers/auth.ts
// Actions : register, verify_email_otp, resend_confirmation, login, forgot_password, reset_password, me
// =====================================================

import { Request, Response } from 'express'
import { createAnonClient, supabaseAdmin } from '../config/supabase'

const VALID_ACCOUNT_TYPES = ['public', 'private'] as const
const VALID_CATEGORIES    = ['business', 'love', 'friendship'] as const
const VALID_LANGUAGES     = ['fr', 'en', 'es', 'pt'] as const
const DEFAULT_LANGUAGE    = 'fr'
const EMAIL_REGEX         = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const OTP_REGEX           = /^\d{6,10}$/

// Accepte « fr », « en-US », « PT »... et retombe sur le français si la langue n'est pas gérée
function normalizeLanguage(value: unknown): string {
  const lang = String(value ?? '').trim().toLowerCase().slice(0, 2)
  return (VALID_LANGUAGES as readonly string[]).includes(lang) ? lang : DEFAULT_LANGUAGE
}

function normalizeOtp(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, '')
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.split(' ')[1]
  }
  return typeof req.body?.access_token === 'string' ? req.body.access_token : null
}

export async function handleAuth(req: Request, res: Response): Promise<void> {
  const { action } = req.body ?? {}

  switch (action) {
    case 'register':
      await registerUser(req, res)
      return
    case 'verify_email_otp':
      await verifyEmailOtp(req, res)
      return
    case 'resend_confirmation':
      await resendConfirmationEmail(req, res)
      return
    case 'login':
      await loginUser(req, res)
      return
    case 'forgot_password':
      await forgotPassword(req, res)
      return
    case 'reset_password':
      await resetPassword(req, res)
      return
    case 'me':
      await getMe(req, res)
      return
    default:
      res.status(400).json({ error: 'Action authentification invalide.' })
  }
}

async function registerUser(req: Request, res: Response): Promise<void> {
  const fullName             = String(req.body?.full_name ?? '').trim()
  const email                = String(req.body?.email ?? '').trim().toLowerCase()
  const password             = String(req.body?.password ?? '')
  const accountType          = String(req.body?.account_type ?? 'private')
  const objectiveCategory    = String(req.body?.objective_category ?? '').trim()
  const objectiveDescription = String(req.body?.objective_description ?? '').trim()
  const language             = normalizeLanguage(req.body?.language)

  if (!fullName || fullName.length < 2) {
    res.status(400).json({ error: 'Le nom complet est requis (2 caractères minimum).' })
    return
  }

  if (!EMAIL_REGEX.test(email)) {
    res.status(400).json({ error: 'Adresse email invalide.' })
    return
  }

  if (password.length < 6) {
    res.status(400).json({ error: 'Le mot de passe doit contenir au moins 6 caractères.' })
    return
  }

  if (!(VALID_ACCOUNT_TYPES as readonly string[]).includes(accountType)) {
    res.status(400).json({ error: 'Type de compte invalide (public ou private).' })
    return
  }

  if (accountType === 'public') {
    if (!(VALID_CATEGORIES as readonly string[]).includes(objectiveCategory)) {
      res.status(400).json({ error: 'Catégorie d’objectif invalide (business, love ou friendship).' })
      return
    }
    if (!objectiveDescription || objectiveDescription.length < 10) {
      res.status(400).json({ error: 'La description de l’objectif est requise (10 caractères minimum).' })
      return
    }
  }

  const supabase = createAnonClient()

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        full_name:             fullName,
        account_type:          accountType,
        objective_category:    accountType === 'public' ? objectiveCategory : '',
        objective_description: accountType === 'public' ? objectiveDescription : '',
        language,
      },
    },
  })

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    res.status(409).json({ error: 'Un compte existe déjà avec cette adresse email.' })
    return
  }

  // Enregistre la langue de départ sur le profil (le profil est créé à l'inscription).
  // Une erreur ici ne bloque pas l'inscription : la langue pourra être changée dans « Mon profil ».
  if (data.user?.id) {
    const { error: languageError } = await supabaseAdmin
      .from('profiles')
      .update({ language })
      .eq('id', data.user.id)

    if (languageError) {
      console.error('[auth] Langue du profil non enregistrée :', languageError.message)
    }
  }

  res.status(201).json({
    message: 'Un code de vérification a été envoyé à votre adresse email.',
    user_id: data.user?.id ?? null,
    email,
  })
}

async function verifyEmailOtp(req: Request, res: Response): Promise<void> {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const token = normalizeOtp(req.body?.token ?? req.body?.code)

  if (!EMAIL_REGEX.test(email)) {
    res.status(400).json({ error: 'Adresse email invalide.' })
    return
  }

  if (!OTP_REGEX.test(token)) {
    res.status(400).json({ error: 'Veuillez saisir un code de vérification valide.' })
    return
  }

  const supabase = createAnonClient()

  const { data, error } = await supabase.auth.verifyOtp({
    email,
    token,
    type: 'signup',
  })

  if (error || !data.user) {
    res.status(400).json({ error: 'Code invalide ou expiré. Veuillez vérifier ou demander un nouveau code.' })
    return
  }

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('id', data.user.id)
    .single()

  res.status(200).json({
    message: 'Adresse email confirmée avec succès.',
    access_token: data.session?.access_token ?? null,
    refresh_token: data.session?.refresh_token ?? null,
    user: data.user,
    profile: profile ?? null,
  })
}

async function resendConfirmationEmail(req: Request, res: Response): Promise<void> {
  const email = String(req.body?.email ?? '').trim().toLowerCase()

  if (!EMAIL_REGEX.test(email)) {
    res.status(400).json({ error: 'Adresse email invalide.' })
    return
  }

  const supabase = createAnonClient()

  const { error } = await supabase.auth.resend({
    type: 'signup',
    email,
  })

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({ message: 'Un nouveau code de vérification a été envoyé.' })
}

async function loginUser(req: Request, res: Response): Promise<void> {
  const email    = String(req.body?.email ?? '').trim().toLowerCase()
  const password = String(req.body?.password ?? '')

  if (!EMAIL_REGEX.test(email) || !password) {
    res.status(400).json({ error: 'Email et mot de passe requis.' })
    return
  }

  const supabase = createAnonClient()

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  })

  if (error || !data.session || !data.user) {
    const isUnconfirmed = error?.message?.toLowerCase().includes('email not confirmed')
    if (isUnconfirmed) {
      res.status(403).json({
        error: 'Votre adresse email n’est pas encore confirmée. Saisissez le code reçu par email ou demandez-en un nouveau.',
        code: 'EMAIL_NOT_CONFIRMED',
      })
      return
    }
    res.status(401).json({ error: 'Identifiants incorrects.' })
    return
  }

  // select('*') renvoie aussi la langue du compte (profile.language)
  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('id', data.user.id)
    .single()

  res.status(200).json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    user: data.user,
    profile: profile ?? null,
  })
}

async function forgotPassword(req: Request, res: Response): Promise<void> {
  const email = String(req.body?.email ?? '').trim().toLowerCase()

  if (!EMAIL_REGEX.test(email)) {
    res.status(400).json({ error: 'Adresse email invalide.' })
    return
  }

  const supabase = createAnonClient()

  const { error } = await supabase.auth.resetPasswordForEmail(email)

  if (error) {
    res.status(400).json({ error: error.message })
    return
  }

  res.status(200).json({
    message: 'Un code de réinitialisation a été envoyé à votre adresse email.',
  })
}

async function resetPassword(req: Request, res: Response): Promise<void> {
  const email       = String(req.body?.email ?? '').trim().toLowerCase()
  const token       = normalizeOtp(req.body?.token ?? req.body?.code)
  const newPassword = String(req.body?.new_password ?? req.body?.password ?? '')

  if (!EMAIL_REGEX.test(email)) {
    res.status(400).json({ error: 'Adresse email invalide.' })
    return
  }

  if (!OTP_REGEX.test(token)) {
    res.status(400).json({ error: 'Veuillez saisir un code de vérification valide.' })
    return
  }

  if (newPassword.length < 6) {
    res.status(400).json({ error: 'Le nouveau mot de passe doit contenir au moins 6 caractères.' })
    return
  }

  const supabase = createAnonClient()

  const { data, error } = await supabase.auth.verifyOtp({
    email,
    token,
    type: 'recovery',
  })

  if (error || !data.user) {
    res.status(400).json({ error: 'Code invalide ou expiré. Veuillez vérifier ou demander un nouveau code.' })
    return
  }

  const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(
    data.user.id,
    { password: newPassword }
  )

  if (updateError) {
    res.status(400).json({ error: updateError.message })
    return
  }

  res.status(200).json({
    message: 'Votre mot de passe a été réinitialisé avec succès. Vous pouvez maintenant vous connecter.',
  })
}

// Vérifie la session d'un utilisateur déjà connecté et renvoie son profil à jour
// (avec sa langue) : utilisé par l'application à l'ouverture.
async function getMe(req: Request, res: Response): Promise<void> {
  const token = extractBearerToken(req)
  if (!token) {
    res.status(401).json({ error: 'Session manquante.' })
    return
  }

  const { data, error } = await supabaseAdmin.auth.getUser(token)
  if (error || !data?.user) {
    res.status(401).json({ error: 'Session invalide ou expirée.' })
    return
  }

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('id', data.user.id)
    .single()

  res.status(200).json({
    user: data.user,
    profile: profile ?? null,
  })
}
