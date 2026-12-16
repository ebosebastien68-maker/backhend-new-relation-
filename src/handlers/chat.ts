// =====================================================
// HANDLER MESSAGERIE — src/handlers/chat.ts
// Actions : list_conversations, get_or_create_conversation,
//           list_messages, mark_read, unread_count
// =====================================================

import { Request, Response } from 'express'
import { supabaseAdmin } from '../config/supabase'

export async function handleChat(req: Request, res: Response): Promise<void> {
  const action = String(req.body?.action ?? '')

  switch (action) {
    case 'list_conversations':
      await listConversations(req, res)
      return
    case 'get_or_create_conversation':
      await getOrCreateConversation(req, res)
      return
    case 'list_messages':
      await listMessages(req, res)
      return
    case 'mark_read':
      await markConversationRead(req, res)
      return
    case 'unread_count':
      await getUnreadCount(req, res)
      return
    default:
      res.status(400).json({ error: 'Action messagerie invalide.' })
  }
}

async function listConversations(req: Request, res: Response): Promise<void> {
  const userId = String(req.body?.user_id ?? '')

  const { data: convs, error } = await supabaseAdmin
    .from('conversations')
    .select(`
      id,
      participant_1,
      participant_2,
      last_message_at,
      created_at,
      p1:profiles!conversations_participant_1_fkey (id, full_name, avatar_url, is_verified, is_online, last_seen_at),
      p2:profiles!conversations_participant_2_fkey (id, full_name, avatar_url, is_verified, is_online, last_seen_at)
    `)
    .or(`participant_1.eq.${userId},participant_2.eq.${userId}`)
    .order('last_message_at', { ascending: false })

  if (error) {
    res.status(500).json({ error: 'Impossible de charger les conversations.' })
    return
  }

  const nowMs = Date.now()
  const enriched = await Promise.all(
    (convs ?? []).map(async (c: any) => {
      const other = c.participant_1 === userId ? c.p2 : c.p1
      const lastSeenMs = other?.last_seen_at ? new Date(other.last_seen_at).getTime() : 0
      const isOnline = Boolean(other?.is_online && lastSeenMs > 0 && nowMs - lastSeenMs <= 60_000)

      const [lastMsgRes, unreadRes] = await Promise.all([
        supabaseAdmin
          .from('messages')
          .select('id, type, content, sender_id, is_read, created_at')
          .eq('conversation_id', c.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabaseAdmin
          .from('messages')
          .select('id', { count: 'exact', head: true })
          .eq('conversation_id', c.id)
          .neq('sender_id', userId)
          .eq('is_read', false),
      ])

      return {
        id: c.id,
        last_message_at: c.last_message_at,
        contact: other ? { ...other, is_online: isOnline } : null,
        last_message: lastMsgRes.data ?? null,
        unread_count: unreadRes.count ?? 0,
      }
    })
  )

  res.status(200).json({ conversations: enriched })
}

async function getOrCreateConversation(req: Request, res: Response): Promise<void> {
  const userId   = String(req.body?.user_id ?? '')
  const targetId = String(req.body?.target_user_id ?? '').trim()

  if (!targetId || targetId === userId) {
    res.status(400).json({ error: 'Destinataire invalide.' })
    return
  }

  const { data: existing } = await supabaseAdmin
    .from('conversations')
    .select('id, participant_1, participant_2')
    .or(
      `and(participant_1.eq.${userId},participant_2.eq.${targetId}),and(participant_1.eq.${targetId},participant_2.eq.${userId})`
    )
    .maybeSingle()

  if (existing) {
    res.status(200).json({ conversation: existing })
    return
  }

  const [p1, p2] = [userId, targetId].sort()

  const { data: created, error } = await supabaseAdmin
    .from('conversations')
    .insert({ participant_1: p1, participant_2: p2 })
    .select('id, participant_1, participant_2')
    .single()

  if (error || !created) {
    res.status(400).json({ error: error?.message ?? 'Impossible de créer la conversation.' })
    return
  }

  res.status(201).json({ conversation: created })
}

async function listMessages(req: Request, res: Response): Promise<void> {
  const userId         = String(req.body?.user_id ?? '')
  const conversationId = String(req.body?.conversation_id ?? '').trim()

  if (!conversationId) {
    res.status(400).json({ error: 'conversation_id requis.' })
    return
  }

  const { data: conv } = await supabaseAdmin
    .from('conversations')
    .select('id, participant_1, participant_2')
    .eq('id', conversationId)
    .single()

  if (!conv || (conv.participant_1 !== userId && conv.participant_2 !== userId)) {
    res.status(403).json({ error: 'Accès refusé à cette conversation.' })
    return
  }

  const { data: messages, error } = await supabaseAdmin
    .from('messages')
    .select('id, conversation_id, sender_id, type, content, media_duration, is_read, created_at')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })

  if (error) {
    res.status(500).json({ error: 'Impossible de charger les messages.' })
    return
  }

  res.status(200).json({ messages: messages ?? [] })
}

async function markConversationRead(req: Request, res: Response): Promise<void> {
  const userId         = String(req.body?.user_id ?? '')
  const conversationId = String(req.body?.conversation_id ?? '').trim()

  if (!conversationId) {
    res.status(400).json({ error: 'conversation_id requis.' })
    return
  }

  await supabaseAdmin
    .from('messages')
    .update({ is_read: true })
    .eq('conversation_id', conversationId)
    .neq('sender_id', userId)
    .eq('is_read', false)

  res.status(200).json({ ok: true })
}

async function getUnreadCount(req: Request, res: Response): Promise<void> {
  const userId = String(req.body?.user_id ?? '')

  const { data: convs } = await supabaseAdmin
    .from('conversations')
    .select('id')
    .or(`participant_1.eq.${userId},participant_2.eq.${userId}`)

  const convIds = (convs ?? []).map((c: any) => c.id)
  if (convIds.length === 0) {
    res.status(200).json({ unread_count: 0 })
    return
  }

  const { count } = await supabaseAdmin
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .in('conversation_id', convIds)
    .neq('sender_id', userId)
    .eq('is_read', false)

  res.status(200).json({ unread_count: count ?? 0 })
}
