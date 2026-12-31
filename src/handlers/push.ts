// src/handlers/push.ts
import { Request, Response } from 'express'
import crypto from 'crypto'
import webpush from 'web-push'
import { supabaseAdmin } from '../config/supabase'

const VAPID_PUBLIC_KEY    = process.env.VAPID_PUBLIC_KEY || ''
const VAPID_PRIVATE_KEY   = process.env.VAPID_PRIVATE_KEY || ''
const VAPID_SUBJECT       = process.env.VAPID_SUBJECT || 'mailto:admin@contact-me-buisness.world'
const PUSH_WEBHOOK_SECRET = process.env.PUSH_WEBHOOK_SECRET || ''
const PAGE_SIZE = 500

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization
  return header?.startsWith('Bearer ') ? header.split(' ')[1] : null
}

function isValidSecret(received: string | undefined, expected: string): boolean {
  if (!received || !expected) return false
  const a = Buffer.from(received)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// ===== Traductions =====
type Lang = 'fr' | 'en' | 'es' | 'pt'
type Category =
  | 'message' | 'profile_star' | 'profile_comment' | 'profile_comment_reply'
  | 'announcement_like' | 'announcement_comment' | 'announcement_comment_reply'

interface Pack {
  someone: string
  system: string
  texts: Record<Category, [title: string, body: string]>
  liked: (actor: string, ad: string) => string
  commented: (actor: string, ad: string, excerpt: string) => string
  replied: (actor: string, excerpt: string) => string
}

const PACKS: Record<Lang, Pack> = {
  fr: {
    someone: 'Quelqu’un',
    system: 'Nouvelle notification système.',
    texts: {
      message: ['Nouveau message de {actor}', 'Vous a envoyé un message.'],
      profile_star: ['Nouvelle étoile sur votre profil', '{actor} vous a donné une étoile.'],
      profile_comment: ['Nouveau commentaire sur votre profil', '{actor} a commenté votre profil.'],
      profile_comment_reply: ['Nouvelle réponse à votre commentaire', '{actor} a répondu à votre commentaire.'],
      announcement_like: ['Nouveau like sur votre annonce', '{actor} a aimé votre annonce.'],
      announcement_comment: ['Nouveau commentaire sur votre annonce', '{actor} a commenté votre annonce.'],
      announcement_comment_reply: ['Nouvelle réponse à votre commentaire', '{actor} a répondu à votre commentaire.'],
    },
    liked: (a, ad) => `${a} a aimé « ${ad} ».`,
    commented: (a, ad, x) => `${a} a commenté « ${ad} » : ${x}`,
    replied: (a, x) => `${a} vous a répondu : ${x}`,
  },
  en: {
    someone: 'Someone',
    system: 'New system notification.',
    texts: {
      message: ['New message from {actor}', 'Sent you a message.'],
      profile_star: ['New star on your profile', '{actor} gave you a star.'],
      profile_comment: ['New comment on your profile', '{actor} commented on your profile.'],
      profile_comment_reply: ['New reply to your comment', '{actor} replied to your comment.'],
      announcement_like: ['New like on your announcement', '{actor} liked your announcement.'],
      announcement_comment: ['New comment on your announcement', '{actor} commented on your announcement.'],
      announcement_comment_reply: ['New reply to your comment', '{actor} replied to your comment.'],
    },
    liked: (a, ad) => `${a} liked “${ad}”.`,
    commented: (a, ad, x) => `${a} commented on “${ad}”: ${x}`,
    replied: (a, x) => `${a} replied to you: ${x}`,
  },
  es: {
    someone: 'Alguien',
    system: 'Nueva notificación del sistema.',
    texts: {
      message: ['Nuevo mensaje de {actor}', 'Te envió un mensaje.'],
      profile_star: ['Nueva estrella en tu perfil', '{actor} te dio una estrella.'],
      profile_comment: ['Nuevo comentario en tu perfil', '{actor} comentó tu perfil.'],
      profile_comment_reply: ['Nueva respuesta a tu comentario', '{actor} respondió a tu comentario.'],
      announcement_like: ['Nuevo me gusta en tu anuncio', 'A {actor} le gustó tu anuncio.'],
      announcement_comment: ['Nuevo comentario en tu anuncio', '{actor} comentó tu anuncio.'],
      announcement_comment_reply: ['Nueva respuesta a tu comentario', '{actor} respondió a tu comentario.'],
    },
    liked: (a, ad) => `A ${a} le gustó «${ad}».`,
    commented: (a, ad, x) => `${a} comentó «${ad}»: ${x}`,
    replied: (a, x) => `${a} te respondió: ${x}`,
  },
  pt: {
    someone: 'Alguém',
    system: 'Nova notificação do sistema.',
    texts: {
      message: ['Nova mensagem de {actor}', 'Enviou uma mensagem para você.'],
      profile_star: ['Nova estrela no seu perfil', '{actor} deu uma estrela para você.'],
      profile_comment: ['Novo comentário no seu perfil', '{actor} comentou no seu perfil.'],
      profile_comment_reply: ['Nova resposta ao seu comentário', '{actor} respondeu ao seu comentário.'],
      announcement_like: ['Nova curtida no seu anúncio', '{actor} curtiu seu anúncio.'],
      announcement_comment: ['Novo comentário no seu anúncio', '{actor} comentou no seu anúncio.'],
      announcement_comment_reply: ['Nova resposta ao seu comentário', '{actor} respondeu ao seu comentário.'],
    },
    liked: (a, ad) => `${a} curtiu “${ad}”.`,
    commented: (a, ad, x) => `${a} comentou em “${ad}”: ${x}`,
    replied: (a, x) => `${a} respondeu para você: ${x}`,
  },
}

function normalizeLanguage(value: unknown): Lang {
  const code = String(value || '').trim().toLowerCase().slice(0, 2)
  return code === 'en' || code === 'es' || code === 'pt' ? code : 'fr'
}

function formatNotification(language: unknown, row: any): { title: string; body: string } {
  const lang = normalizeLanguage(language)
  const pack = PACKS[lang]
  const category = String(row.category) as Category
  const rawTitle = String(row.title || '').trim()
  const rawBody = String(row.body || '').trim()
  const entry = pack.texts[category]

  if (!entry) {
    const fallback = String(row.category) === 'system' ? pack.system : ''
    return { title: rawTitle || 'MEET', body: rawBody || fallback }
  }

  const name = String(row.actor_full_name || '').trim()
  const actor = !name || name === PACKS.fr.someone ? pack.someone : name
  const fill = (text: string) => text.replace('{actor}', () => actor)
  const title = fill(entry[0])
  let body = fill(entry[1])

  // Reprend les détails contenus dans le texte SQL (français)
  if (category === 'message') {
    if (rawBody && !rawBody.endsWith(' vous a envoyé un message.')) body = rawBody
  } else if (lang === 'fr') {
    body = rawBody || body
  } else if (category === 'announcement_like') {
    const m = rawBody.match(/ a aimé « (.*) »\.$/s)
    if (m && m[1] !== 'votre annonce') body = pack.liked(actor, m[1])
  } else if (category === 'announcement_comment') {
    const m = rawBody.match(/ a commenté « (.*?) » : (.*)$/s)
    if (m && m[1] !== 'votre annonce') body = pack.commented(actor, m[1], m[2])
  } else if (category === 'announcement_comment_reply') {
    const m = rawBody.match(/ vous a répondu : (.*)$/s)
    if (m) body = pack.replied(actor, m[1])
  }

  return { title, body }
}

// ===== Abonnement / désabonnement =====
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
    const p256dh = subscription?.keys?.p256dh
    const auth = subscription?.keys?.auth
    if (!endpoint || !p256dh || !auth) {
      res.status(400).json({ error: 'Abonnement Web Push invalide.' })
      return
    }

    // Un appareil appartient à un seul compte à la fois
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
    res.status(500).json({ error: err?.message || 'Erreur serveur Web Push.' })
  }
}

// ===== Envoi (webhook Supabase) =====
export async function handleInternalPush(req: Request, res: Response): Promise<void> {
  const secret = req.headers['x-webhook-secret'] as string | undefined
  if (!isValidSecret(secret, PUSH_WEBHOOK_SECRET)) {
    res.status(401).json({ error: 'Clé webhook invalide.' })
    return
  }
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    res.status(500).json({ error: 'Clés VAPID non configurées.' })
    return
  }

  const event = req.body || {}
  if (event.type && event.type !== 'INSERT') {
    res.status(200).json({ ignored: true })
    return
  }
  const row = event.record ?? event
  if (!row.id || !row.category) {
    res.status(400).json({ error: 'Payload invalide.' })
    return
  }
  const { id, recipient_id, category, reference_id, recipient_language } = row
  const url = category === 'message' && reference_id ? `/chat/${reference_id}` : '/notifications'

  let sent = 0
  const expiredIds: string[] = []

  try {
    for (let from = 0; ; from += PAGE_SIZE) {
      let query = supabaseAdmin
        .from('push_subscriptions')
        .select('id, user_id, endpoint, p256dh, auth')
        .order('id')
        .range(from, from + PAGE_SIZE - 1)
      if (recipient_id) query = query.eq('user_id', recipient_id)

      const { data: subs, error } = await query
      if (error) throw error
      if (!subs?.length) break

      const langs: Record<string, string> = {}
      if (!recipient_language) {
        const { data: profiles, error: langError } = await supabaseAdmin
          .from('profiles')
          .select('id, language')
          .in('id', [...new Set(subs.map((s) => s.user_id))])
        if (langError) console.error(langError)
        profiles?.forEach((p: any) => { langs[p.id] = p.language })
      }

      await Promise.all(subs.map(async (sub) => {
        const text = formatNotification(recipient_language || langs[sub.user_id], row)
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            JSON.stringify({ id, ...text, category, reference_id: reference_id || null, url })
          )
          sent += 1
        } catch (err: any) {
          if (err?.statusCode === 404 || err?.statusCode === 410) expiredIds.push(sub.id)
        }
      }))

      if (subs.length < PAGE_SIZE) break
    }

    for (let i = 0; i < expiredIds.length; i += 100) {
      await supabaseAdmin.from('push_subscriptions').delete().in('id', expiredIds.slice(i, i + 100))
    }
    res.status(200).json({ sent, removed: expiredIds.length })
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Erreur lors de l’envoi des push.' })
  }
}
