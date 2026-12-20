// src/handlers/push.ts
import { Request, Response } from 'express'
import crypto from 'crypto'
import webpush from 'web-push'
import { supabaseAdmin } from '../config/supabase'

const VAPID_PUBLIC_KEY   = process.env.VAPID_PUBLIC_KEY || ''
const VAPID_PRIVATE_KEY  = process.env.VAPID_PRIVATE_KEY || ''
const VAPID_SUBJECT      = process.env.VAPID_SUBJECT || 'mailto:admin@contact-me-buisness.world'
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
    title,
    body,
    reference_id,
  } = req.body || {}

  try {
    let query = supabaseAdmin
      .from('push_subscriptions')
      .select('id, endpoint, p256dh, auth')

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

    const url =
      category === 'message' && reference_id
        ? `/chat/${reference_id}`
        : '/notifications'

    const payload = JSON.stringify({
      id: id || null,
      title: title || 'MEET',
      body: body || '',
      category: category || 'system',
      reference_id: reference_id || null,
      url,
    })

    let sent = 0
    const expiredIds: string[] = []

    await Promise.all(
      subscriptions.map(async (sub) => {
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
