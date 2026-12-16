// =====================================================
// HANDLER AUTHENTIFICATION — src/handlers/auth.ts
// Actions : register, verify_otp, resend_otp, login, forgot_password, reset_password
// =====================================================

import { Request, Response } from 'express'
import { createAnonClient, supabaseAdmin } from '../config/supabase'

const VALID_ACCOUNT_TYPES = ['public', 'private'] as const
const VALID_CATEGORIES    = ['business', 'love', 'friendship'] as const
const EMAIL_REGEX         = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function handleAuth(req: Request, res: Response): Promise<void> {
  const { action } = req.body ?? {}

  switch (action) {
    case 'register':
      await registerUser(req, res)
      return
    case 'verify_otp':
      await verifyOtpCode(req, res)
      return
    case 'resend_otp':
      await resendOtpCode(req, res)
      return
    case 'login':
      await loginUser(req, res)
      return
    case 'forgot_password':
      await forgotPassword(req, res)
      return
    case 'reset_password':
      await resetPasswordWithOtp(req, res)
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

  res.status(201).json({
    message: 'Compte créé. Un code OTP de vérification a été envoyé à votre email.',
    user_id: data.user?.id ?? null,
    email,
  })
}

async function verifyOtpCode(req: Request, res: Response): Promise<void> {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const token = String(req.body?.token ?? '').trim()

  if (!EMAIL_REGEX.test(email) || !token) {
    res.status(400).json({ error: 'Email et code OTP requis.' })
    return
  }

  const supabase = createAnonClient()

  const { data, error } = await supabase.auth.verifyOtp({
    email,
    token,
    type: 'signup',
  })

  if (error || !data.session || !data.user) {
    res.status(400).json({ error: 'Code OTP invalide ou expiré.' })
    return
  }

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('id', data.user.id)
    .single()

  res.status(200).json({
    message: 'Email vérifié avec succès.',
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    user: data.user,
    profile: profile ?? null,
  })
}

async function resendOtpCode(req: Request, res: Response): Promise<void> {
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

  res.status(200).json({ message: 'Nouveau code OTP envoyé par email.' })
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
    res.status(401).json({ error: 'Identifiants incorrects ou email non vérifié.' })
    return
  }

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
    message: 'Si cette adresse existe, un code OTP de réinitialisation a été envoyé.',
  })
}

async function resetPasswordWithOtp(req: Request, res: Response): Promise<void> {
  const email       = String(req.body?.email ?? '').trim().toLowerCase()
  const token       = String(req.body?.token ?? '').trim()
  const newPassword = String(req.body?.new_password ?? '')

  if (!EMAIL_REGEX.test(email) || !token) {
    res.status(400).json({ error: 'Email et code OTP requis.' })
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
    res.status(400).json({ error: 'Code OTP invalide ou expiré.' })
    return
  }

  const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(
    data.user.id,
    { password: newPassword }
  )

  if (updateError) {
    res.status(500).json({ error: 'Impossible de mettre à jour le mot de passe.' })
    return
  }

  res.status(200).json({ message: 'Mot de passe réinitialisé avec succès.' })
}
