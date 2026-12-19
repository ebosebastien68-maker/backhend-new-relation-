// =====================================================
// HANDLER NOTIFICATIONS — src/handlers/notifications.ts
// =====================================================

import { Request, Response } from 'express'
import { createClient } from '@supabase/supabase-js'

function getUserClient(req: Request) {
  const authHeader = req.headers.authorization || ''
  return createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY!,
    {
      global: {
        headers: {
          Authorization: authHeader,
        },
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    }
  )
}

export async function handleNotifications(req: Request, res: Response) {
  const { action, notification_id, limit } = req.body || {}
  const supabase = getUserClient(req)

  try {
    switch (action) {
      case 'list': {
        const maxLimit = Math.min(Math.max(Number(limit) || 50, 1), 100)

        const { data, error } = await supabase
          .from('notifications')
          .select(
            'id, recipient_id, recipient_language, category, actor_id, actor_full_name, title, body, reference_id, is_read, created_at'
          )
          .order('created_at', { ascending: false })
          .limit(maxLimit)

        if (error) {
          return res.status(400).json({ error: error.message })
        }

        return res.status(200).json({
          notifications: data || [],
          count: (data || []).length,
        })
      }

      case 'mark_read': {
        if (!notification_id || typeof notification_id !== 'string') {
          return res.status(400).json({ error: 'notification_id requis.' })
        }

        const { error } = await supabase.rpc('mark_notification_read', {
          p_notification_id: notification_id,
        })

        if (error) {
          return res.status(400).json({ error: error.message })
        }

        return res.status(200).json({ success: true })
      }

      case 'mark_all_read': {
        const { error } = await supabase.rpc('mark_all_notifications_read')

        if (error) {
          return res.status(400).json({ error: error.message })
        }

        return res.status(200).json({ success: true })
      }

      default:
        return res.status(400).json({ error: 'Action invalide.' })
    }
  } catch (err: any) {
    return res.status(500).json({
      error: err?.message || 'Erreur serveur lors du traitement des notifications.',
    })
  }
}
