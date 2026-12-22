// src/handlers/push.ts
import { Request, Response } from 'express'
import crypto from 'crypto'
import webpush from 'web-push'
import { supabaseAdmin } from '../config/supabase'

const VAPID_PUBLIC_KEY    = process.env.VAPID_PUBLIC_KEY || ''
const VAPID_PRIVATE_KEY   = process.env.VAPID_PRIVATE_KEY || ''
const VAPID_SUBJECT       = process.env.VAPID_SUBJECT || 'mailto:admin@contact-me-buisness.world'
const PUSH_WEBHOOK_SECRET = process.env.PUSH_WEBHOOK_SECRET || ''

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.split(' ')[1]
  }
  return null
}

function isValidSecret(received: string | undefined, expected: string): boolean {
  if (!received || !expected) return false
  const bufA = Buffer.from(received)
  const bufB = Buffer.from(expected)
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

// =====================================================
// Formules de notifications par langue et par catégorie
// =====================================================
type SupportedLang = 'fr' | 'en' | 'es' | 'pt'

type NotificationTemplate = (actor: string, fallbackBody: string) => {
  title: string
  body: string
}

const NOTIFICATION_TEMPLATES: Record<SupportedLang, Record<string, NotificationTemplate>> = {
  fr: {
    message: (actor, body) => ({
      title: `Nouveau message de ${actor}`,
      body: body || 'Vous a envoyé un message.',
    }),
    profile_star: (actor, body) => ({
      title: 'Nouvelle note sur votre profil',
      body: body || `${actor} a noté votre profil.`,
    }),
    profile_comment: (actor, body) => ({
      title: 'Nouveau commentaire sur votre profil',
      body: body || `${actor} a commenté votre profil.`,
    }),
    profile_comment_reply: (actor, body) => ({
      title: 'Nouvelle réponse à votre commentaire',
      body: body || `${actor} a répondu à votre commentaire.`,
    }),
    announcement_like: (actor, body) => ({
      title: 'Nouveau like sur votre annonce',
      body: body || `${actor} a aimé votre annonce.`,
    }),
    announcement_comment: (actor, body) => ({
      title: 'Nouveau commentaire sur votre annonce',
      body: body || `${actor} a commenté votre annonce.`,
    }),
    announcement_comment_reply: (actor, body) => ({
      title: 'Nouvelle réponse sur une annonce',
      body: body || `${actor} a répondu à votre commentaire.`,
    }),
    system: (_actor, body) => ({
      title: 'MEET',
      body: body || 'Nouvelle notification système.',
    }),
  },
  en: {
    message: (actor, body) => ({
      title: `New message from ${actor}`,
      body: body || 'Sent you a message.',
    }),
    profile_star: (actor, body) => ({
      title: 'New rating on your profile',
      body: body || `${actor} rated your profile.`,
    }),
    profile_comment: (actor, body) => ({
      title: 'New comment on your profile',
      body: body || `${actor} commented on your profile.`,
    }),
    profile_comment_reply: (actor, body) => ({
      title: 'New reply to your comment',
      body: body || `${actor} replied to your comment.`,
    }),
    announcement_like: (actor, body) => ({
      title: 'New like on your announcement',
      body: body || `${actor} liked your announcement.`,
    }),
    announcement_comment: (actor, body) => ({
      title: 'New comment on your announcement',
      body: body || `${actor} commented on your announcement.`,
    }),
    announcement_comment_reply: (actor, body) => ({
      title: 'New reply on an announcement',
      body: body || `${actor} replied to your comment.`,
    }),
    system: (_actor, body) => ({
      title: 'MEET',
      body: body || 'New system notification.',
    }),
  },
  es: {
    message: (actor, body) => ({
      title: `Nuevo mensaje de ${actor}`,
      body: body || 'Te envió un mensaje.',
    }),
    profile_star: (actor, body) => ({
      title: 'Nueva calificación en tu perfil',
      body: body || `${actor} calificó tu perfil.`,
    }),
    profile_comment: (actor, body) => ({
      title: 'Nuevo comentario en tu perfil',
      body: body || `${actor} comentó tu perfil.`,
    }),
    profile_comment_reply: (actor, body) => ({
      title: 'Nueva respuesta a tu comentario',
      body: body || `${actor} respondió a tu comentario.`,
    }),
    announcement_like: (actor, body) => ({
      title: 'Nuevo me gusta en tu anuncio',
      body: body || `A ${actor} le gustó tu anuncio.`,
    }),
    announcement_comment: (actor, body) => ({
      title: 'Nuevo comentario en tu anuncio',
      body: body || `${actor} comentó tu anuncio.`,
    }),
    announcement_comment_reply: (actor, body) => ({
      title: 'Nueva respuesta en un anuncio',
      body: body || `${actor} respondió a tu comentario.`,
    }),
    system: (_actor, body) => ({
      title: 'MEET',
      body: body || 'Nueva notificación del sistema.',
    }),
  },
  pt: {
    message: (actor, body) => ({
      title: `Nova mensagem de ${actor}`,
      body: body || 'Enviou uma mensagem para você.',
    }),
    profile_star: (actor, body) => ({
      title: 'Nova avaliação no seu perfil',
      body: body || `${actor} avaliou seu perfil.`,
    }),
    profile_comment: (actor, body) => ({
      title: 'Novo comentário no seu perfil',
      body: body || `${actor} comentou no seu perfil.`,
    }),
    profile_comment_reply: (actor, body) => ({
      title: 'Nova resposta ao seu comentário',
      body: body || `${actor} respondeu ao seu comentário.`,
    }),
    announcement_like: (actor, body) => ({
      title: 'Nova curtida no seu anúncio',
      body: body || `${actor} curtiu seu anúncio.`,
    }),
    announcement_comment: (actor, body) => ({
      title: 'Novo comentário no seu anúncio',
      body: body || `${actor} comentou no seu anúncio.`,
    }),
    announcement_comment_reply: (actor, body) => ({
      title: 'Nova resposta em um anúncio',
      body: body || `${actor} respondeu ao seu comentário.`,
    }),
    system: (_actor, body) => ({
      title: 'MEET',
      body: body || 'Nova notificação do sistema.',
    }),
  },
}

function normalizeLanguage(lang: unknown): SupportedLang {
  const code = String(lang || '').trim().toLowerCase().slice(0, 2)
  if (code === 'en' || code === 'es' || code === 'pt' || code === 'fr') {
    return code
  }
  return 'fr'
}

function formatNotificationByLanguage(params: {
  language: unknown
  category: string
  actorFullName?: string
  rawTitle?: string
  rawBody?: string
}): { title: string; body: string } {
  const lang = normalizeLanguage(params.language)
  const actor = (params.actorFullName || '').trim() || 'MEET'
  const fallbackBody = (params.rawBody || '').trim()

  if (params.category === 'system') {
    return {
      title: (params.rawTitle || '').trim() || 'MEET',
      body: fallbackBody,
    }
  }

  const langTemplates = NOTIFICATION_TEMPLATES[lang] || NOTIFICATION_TEMPLATES.fr
  const tpl = langTemplates[params.category]

  if (tpl) {
    return tpl(actor, fallbackBody)
  }

  return {
    title: (params.rawTitle || '').trim() || 'MEET',
    body: fallbackBody,
  }
}

// =====================================================
// Abonnement / désabonnement d'un appareil (appelé par l'application)
// =====================================================
export async function handlePushSubscribe(req: Request, res: Response): Promise<void> {
  const { action, subscription, user_agent } = req.body || {}

  try {
    const token = extractBearerToken(req)
    if (!token) {
      res.status(401).json({ error: 'Non authentifié.' })
      return
    }

    const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !authData?.user) {
      res.status(401).json({ error: 'Non authentifié.' })
      return
    }
    const user = authData.user

    if (action === 'unsubscribe') {
      const endpoint = subscription?.endpoint || req.body?.endpoint
      if (!endpoint || typeof endpoint !== 'string') {
        res.status(400).json({ error: 'endpoint requis.' })
        return
      }

      const { error } = await supabaseAdmin
        .from('push_subscriptions')
        .delete()
        .eq('endpoint', endpoint)
        .eq('user_id', user.id)

      if (error) {
        res.status(400).json({ error: error.message })
        return
      }

      res.status(200).json({ success: true })
      return
    }

    const endpoint = subscription?.endpoint
    const p256dh   = subscription?.keys?.p256dh
    const auth     = subscription?.keys?.auth

    if (!endpoint || !p256dh || !auth) {
      res.status(400).json({ error: 'Abonnement Web Push invalide.' })
      return
    }

    // Un appareil (endpoint) appartient à un seul compte : si quelqu'un d'autre
    // se connecte sur le même navigateur, l'abonnement lui est réattribué.
    const { error } = await supabaseAdmin.from('push_subscriptions').upsert(
      {
        user_id: user.id,
        endpoint,
        p256dh,
        auth,
        user_agent: typeof user_agent === 'string' ? user_agent.slice(0, 500) : null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'endpoint' }
    )

    if (error) {
      res.status(400).json({ error: error.message })
      return
    }

    res.status(200).json({ success: true })
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || 'Erreur serveur lors de l’enregistrement Web Push.',
    })
  }
}

// =====================================================
// Envoi d'une notification push (appelé par le webhook Supabase)
// =====================================================
export async function handleInternalPush(req: Request, res: Response): Promise<void> {
  const receivedSecret = req.headers['x-webhook-secret'] as string | undefined

  if (!isValidSecret(receivedSecret, PUSH_WEBHOOK_SECRET)) {
    res.status(401).json({ error: 'Clé webhook invalide.' })
    return
  }

  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    res.status(500).json({ error: 'Clés VAPID non configurées.' })
    return
  }

  const {
    id,
    recipient_id,
    category,
    actor_full_name,
    title,
    body,
    reference_id,
    recipient_language,
  } = req.body || {}

  try {
    let query = supabaseAdmin
      .from('push_subscriptions')
      .select('id, user_id, endpoint, p256dh, auth')

    if (recipient_id) {
      query = query.eq('user_id', recipient_id)
    }

    const { data: subscriptions, error } = await query

    if (error) {
      res.status(400).json({ error: error.message })
      return
    }

    if (!subscriptions || subscriptions.length === 0) {
      res.status(200).json({ sent: 0, removed: 0 })
      return
    }

    // Résolution de la langue de chaque destinataire (si recipient_language n'est pas déjà fourni)
    const userLangMap: Record<string, string> = {}
    if (!recipient_language) {
      const userIds = Array.from(new Set(subscriptions.map((s) => s.user_id).filter(Boolean)))
      if (userIds.length > 0) {
        const { data: profiles } = await supabaseAdmin
          .from('profiles')
          .select('id, language')
          .in('id', userIds)

        if (profiles) {
          profiles.forEach((p: any) => {
            if (p.id && p.language) {
              userLangMap[p.id] = p.language
            }
          })
        }
      }
    }

    const url =
      category === 'message' && reference_id
        ? `/chat/${reference_id}`
        : '/notifications'

    let sent = 0
    const expiredIds: string[] = []

    await Promise.all(
      subscriptions.map(async (sub) => {
        const lang = recipient_language || userLangMap[sub.user_id] || 'fr'
        const formatted = formatNotificationByLanguage({
          language: lang,
          category: category || 'system',
          actorFullName: actor_full_name,
          rawTitle: title,
          rawBody: body,
        })

        const payload = JSON.stringify({
          id: id || null,
          title: formatted.title,
          body: formatted.body,
          category: category || 'system',
          reference_id: reference_id || null,
          url,
        })

        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            payload
          )
          sent += 1
        } catch (err: any) {
          if (err?.statusCode === 404 || err?.statusCode === 410) {
            expiredIds.push(sub.id)
          }
        }
      })
    )

    if (expiredIds.length > 0) {
      await supabaseAdmin.from('push_subscriptions').delete().in('id', expiredIds)
    }

    res.status(200).json({ sent, removed: expiredIds.length })
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || 'Erreur lors de l’envoi des notifications push.',
    })
  }
}
