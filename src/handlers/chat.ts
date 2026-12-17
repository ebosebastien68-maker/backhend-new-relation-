// src/handlers/chat.ts
import { Request, Response } from 'express'
import { supabaseAdmin, getClientForUser } from '../config/supabase'
import { touchUserPresenceIfNeeded } from '../config/presence'
import { emitNewMessage, isUserOnline } from '../config/socket'

const VALID_MESSAGE_TYPES = ['text', 'image', 'audio'] as const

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

export async function handleChat(req: Request, res: Response): Promise<void> {
  const action = String(req.body?.action || req.query?.action || '')

  switch (action) {
    case 'list_conversations':
      await listConversations(req, res)
      return
    case 'get_messages':
      await getMessages(req, res)
      return
    case 'send_message':
      await sendMessage(req, res)
      return
    case 'get_or_create_conversation':
      await getOrCreateConversation(req, res)
      return
    default:
      res.status(400).json({ error: 'Action invalide.' })
  }
}

async function listConversations(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise.' })
    return
  }

  const userClient = getClientForUser(auth.token)
  const { data, error } = await userClient
    .from('conversations')
    .select('*')
    .or(`user1_id.eq.${auth.userId},user2_id.eq.${auth.userId}`)
    .order('updated_at', { ascending: false })

  if (error) {
    res.status(500).json({ error: error.message })
    return
  }

  const conversations = (data ?? []).map((conv: any) => {
    const otherUserId = conv.user1_id === auth.userId ? conv.user2_id : conv.user1_id
    return {
      ...conv,
      other_user_id: otherUserId,
      other_user_online: isUserOnline(otherUserId),
    }
  })

  res.status(200).json({ conversations })
}

async function getOrCreateConversation(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise.' })
    return
  }

  const recipientId = String(req.body?.recipient_id ?? '').trim()
  if (!recipientId || recipientId === auth.userId) {
    res.status(400).json({ error: 'recipient_id invalide.' })
    return
  }

  const [u1, u2] = [auth.userId, recipientId].sort()

  const { data: existing } = await supabaseAdmin
    .from('conversations')
    .select('*')
    .eq('user1_id', u1)
    .eq('user2_id', u2)
    .maybeSingle()

  if (existing) {
    res.status(200).json({ conversation: existing })
    return
  }

  const { data: created, error } = await supabaseAdmin
    .from('conversations')
    .insert({ user1_id: u1, user2_id: u2 })
    .select('*')
    .single()

  if (error || !created) {
    res.status(400).json({ error: error?.message ?? 'Impossible de créer la conversation.' })
    return
  }

  res.status(201).json({ conversation: created })
}

async function getMessages(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise.' })
    return
  }

  const conversationId = String(req.body?.conversation_id ?? req.query?.conversation_id ?? '').trim()
  if (!conversationId) {
    res.status(400).json({ error: 'conversation_id requis.' })
    return
  }

  const userClient = getClientForUser(auth.token)
  const { data, error } = await userClient
    .from('messages')
    .select('id, conversation_id, sender_id, content, message_type, media_url, media_duration, created_at')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })

  if (error) {
    res.status(500).json({ error: error.message })
    return
  }

  res.status(200).json({ messages: data ?? [] })
}

async function sendMessage(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise.' })
    return
  }

  const conversationId = String(req.body?.conversation_id ?? '').trim()
  const content = String(req.body?.content ?? '').trim()
  const rawType = String(req.body?.message_type ?? 'text').trim()
  const messageType = (VALID_MESSAGE_TYPES as readonly string[]).includes(rawType) ? rawType : 'text'
  const mediaUrl = typeof req.body?.media_url === 'string' ? req.body.media_url.trim() : null
  const mediaDuration = Number.isFinite(Number(req.body?.media_duration))
    ? Math.max(0, Math.round(Number(req.body.media_duration)))
    : null

  if (!conversationId) {
    res.status(400).json({ error: 'conversation_id requis.' })
    return
  }

  if (messageType === 'text' && !content) {
    res.status(400).json({ error: 'Le message ne peut pas être vide.' })
    return
  }

  if ((messageType === 'image' || messageType === 'audio') && !mediaUrl) {
    res.status(400).json({ error: 'media_url requis pour une image ou une note vocale.' })
    return
  }

  const { data: conv } = await supabaseAdmin
    .from('conversations')
    .select('id, user1_id, user2_id')
    .eq('id', conversationId)
    .maybeSingle()

  if (!conv) {
    res.status(404).json({ error: 'Conversation introuvable.' })
    return
  }

  const recipientId = conv.user1_id === auth.userId ? conv.user2_id : conv.user1_id

  const userClient = getClientForUser(auth.token)
  const { data: message, error } = await userClient
    .from('messages')
    .insert({
      conversation_id: conversationId,
      sender_id: auth.userId,
      content: content || (messageType === 'image' ? 'Image' : 'Note vocale'),
      message_type: messageType,
      media_url: mediaUrl,
      media_duration: mediaDuration,
    })
    .select('id, conversation_id, sender_id, content, message_type, media_url, media_duration, created_at')
    .single()

  if (error || !message) {
    res.status(400).json({ error: error?.message ?? 'Impossible d’envoyer le message.' })
    return
  }

  await supabaseAdmin
    .from('conversations')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', conversationId)

  emitNewMessage(conversationId, recipientId, message)

  res.status(201).json({ message })
}
