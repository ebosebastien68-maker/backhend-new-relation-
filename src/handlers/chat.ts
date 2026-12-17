// src/handlers/chat.ts
import { Request, Response } from 'express'
import { supabaseAdmin, getClientForUser } from '../config/supabase'
import { touchUserPresenceIfNeeded } from '../config/presence'
import { emitMessageDeleted, emitNewMessage, isUserOnline } from '../config/socket'

const SUPABASE_URL = process.env.SUPABASE_URL || ''
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || ''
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
    case 'get_upload_url':
      await getChatUploadUrl(req, res)
      return
    case 'send_message':
      await sendMessage(req, res)
      return
    case 'get_or_create_conversation':
      await getOrCreateConversation(req, res)
      return
    case 'delete_message':
      await deleteMessage(req, res)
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
  const { data: convs, error } = await userClient
    .from('conversations')
    .select('id, participant_1, participant_2, last_message_at, created_at')
    .or(`participant_1.eq.${auth.userId},participant_2.eq.${auth.userId}`)
    .order('last_message_at', { ascending: false })

  if (error) {
    res.status(500).json({ error: error.message })
    return
  }

  const rows = convs ?? []
  if (rows.length === 0) {
    res.status(200).json({ conversations: [] })
    return
  }

  const otherUserIds = Array.from(
    new Set(rows.map((c: any) => (c.participant_1 === auth.userId ? c.participant_2 : c.participant_1)))
  )

  const { data: profiles } = await supabaseAdmin
    .from('profiles')
    .select('id, full_name, avatar_url, is_verified')
    .in('id', otherUserIds)

  const profileMap = new Map<string, any>()
  for (const p of profiles ?? []) {
    profileMap.set(p.id, p)
  }

  const convIds = rows.map((c: any) => c.id)
  const { data: allMessages } = await supabaseAdmin
    .from('messages')
    .select('id, conversation_id, sender_id, content, message_type, media_url, media_duration, created_at')
    .in('conversation_id', convIds)
    .order('created_at', { ascending: false })

  const lastMsgMap = new Map<string, any>()
  for (const m of allMessages ?? []) {
    if (!lastMsgMap.has(m.conversation_id)) {
      lastMsgMap.set(m.conversation_id, m)
    }
  }

  const conversations = rows.map((conv: any) => {
    const otherUserId = conv.participant_1 === auth.userId ? conv.participant_2 : conv.participant_1
    const profile = profileMap.get(otherUserId)
    return {
      id: conv.id,
      last_message_at: conv.last_message_at || conv.created_at,
      unread_count: 0,
      contact: {
        id: otherUserId,
        full_name: profile?.full_name || 'Utilisateur',
        avatar_url: profile?.avatar_url || null,
        is_verified: Boolean(profile?.is_verified),
        is_online: isUserOnline(otherUserId),
      },
      last_message: lastMsgMap.get(conv.id) || null,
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

  const recipientId = String(req.body?.recipient_id ?? req.body?.target_user_id ?? '').trim()
  if (!recipientId || recipientId === auth.userId) {
    res.status(400).json({ error: 'recipient_id invalide.' })
    return
  }

  const [p1, p2] = [auth.userId, recipientId].sort()

  const { data: existing } = await supabaseAdmin
    .from('conversations')
    .select('*')
    .eq('participant_1', p1)
    .eq('participant_2', p2)
    .maybeSingle()

  if (existing) {
    res.status(200).json({ conversation: existing })
    return
  }

  const { data: created, error } = await supabaseAdmin
    .from('conversations')
    .insert({ participant_1: p1, participant_2: p2 })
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

async function getChatUploadUrl(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise.' })
    return
  }

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    res.status(500).json({ error: 'Variables SUPABASE_URL ou SUPABASE_ANON_KEY manquantes sur Render.' })
    return
  }

  const conversationId = String(req.body?.conversation_id ?? '').trim()
  const ext = String(req.body?.ext ?? 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
  if (!conversationId) {
    res.status(400).json({ error: 'conversation_id requis.' })
    return
  }

  const timestamp = Date.now()
  const path = `${auth.userId}/chat/${conversationId}/${timestamp}.${ext}`
  const signEndpoint = `${SUPABASE_URL}/storage/v1/object/upload/sign/chat-media/${path}`

  const signRes = await fetch(signEndpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${auth.token}`,
      apikey: SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  })

  const signText = await signRes.text()
  if (!signRes.ok) {
    res.status(400).json({ error: 'Impossible de générer l’URL signée.', details: signText })
    return
  }

  const signJson = JSON.parse(signText) as { url?: string }
  if (!signJson.url) {
    res.status(500).json({ error: 'URL signée manquante.' })
    return
  }

  const signedUrl = signJson.url.startsWith('http')
    ? signJson.url
    : `${SUPABASE_URL}/storage/v1${signJson.url}`
  const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/chat-media/${path}`

  res.status(200).json({ signed_url: signedUrl, path, public_url: publicUrl })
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
  const mediaPath = typeof req.body?.media_path === 'string' ? req.body.media_path.trim() : null
  const mediaUrlRaw = typeof req.body?.media_url === 'string' ? req.body.media_url.trim() : null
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

  let finalMediaUrl: string | null = null
  if (messageType === 'image' || messageType === 'audio') {
    if (mediaPath) {
      const expectedPrefix = `${auth.userId}/chat/${conversationId}/`
      if (!mediaPath.startsWith(expectedPrefix)) {
        res.status(403).json({ error: 'Chemin média invalide.' })
        return
      }
      finalMediaUrl = `${SUPABASE_URL}/storage/v1/object/public/chat-media/${mediaPath}`
    } else if (mediaUrlRaw) {
      finalMediaUrl = mediaUrlRaw
    } else {
      res.status(400).json({ error: 'media_path ou media_url requis pour une image ou une note vocale.' })
      return
    }
  }

  const { data: conv } = await supabaseAdmin
    .from('conversations')
    .select('id, participant_1, participant_2')
    .eq('id', conversationId)
    .maybeSingle()

  if (!conv) {
    res.status(404).json({ error: 'Conversation introuvable.' })
    return
  }

  const recipientId = conv.participant_1 === auth.userId ? conv.participant_2 : conv.participant_1

  const userClient = getClientForUser(auth.token)
  const { data: message, error } = await userClient
    .from('messages')
    .insert({
      conversation_id: conversationId,
      sender_id: auth.userId,
      content: content || (messageType === 'image' ? 'Image' : 'Note vocale'),
      message_type: messageType,
      media_url: finalMediaUrl,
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
    .update({ last_message_at: new Date().toISOString() })
    .eq('id', conversationId)

  emitNewMessage(conversationId, recipientId, message)

  res.status(201).json({ message })
}

async function deleteMessage(req: Request, res: Response): Promise<void> {
  const auth = await authenticateRequest(req)
  if (!auth) {
    res.status(401).json({ error: 'Connexion requise.' })
    return
  }

  const messageId = String(req.body?.message_id ?? '').trim()
  if (!messageId) {
    res.status(400).json({ error: 'message_id requis.' })
    return
  }

  // Le filtre sur sender_id garantit qu'on ne supprime que ses propres messages
  const { data: deleted, error } = await supabaseAdmin
    .from('messages')
    .delete()
    .eq('id', messageId)
    .eq('sender_id', auth.userId)
    .select('id, conversation_id, media_url')
    .maybeSingle()

  if (error) {
    res.status(500).json({ error: error.message })
    return
  }

  if (!deleted) {
    res.status(404).json({ error: 'Message introuvable.' })
    return
  }

  // Supprimer le fichier seulement s'il est dans le dossier de l'utilisateur
  const publicPrefix = `${SUPABASE_URL}/storage/v1/object/public/chat-media/`
  const ownPrefix = `${publicPrefix}${auth.userId}/chat/${deleted.conversation_id}/`
  const mediaUrl: string = deleted.media_url ?? ''
  if (mediaUrl.startsWith(ownPrefix) && !mediaUrl.includes('..')) {
    const { error: storageError } = await supabaseAdmin.storage
      .from('chat-media')
      .remove([mediaUrl.slice(publicPrefix.length)])
    if (storageError) console.error('Suppression média :', storageError.message)
  }

  // Recalculer la date du dernier message de la conversation
  const { data: latest } = await supabaseAdmin
    .from('messages')
    .select('created_at')
    .eq('conversation_id', deleted.conversation_id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  const { data: conv } = await supabaseAdmin
    .from('conversations')
    .select('created_at, participant_1, participant_2')
    .eq('id', deleted.conversation_id)
    .maybeSingle()

  const lastMessageAt = latest?.created_at ?? conv?.created_at
  if (lastMessageAt) {
    await supabaseAdmin
      .from('conversations')
      .update({ last_message_at: lastMessageAt })
      .eq('id', deleted.conversation_id)
  }

  emitMessageDeleted(
    deleted.conversation_id,
    conv ? [conv.participant_1, conv.participant_2] : [auth.userId],
    deleted.id
  )

  res.status(200).json({ deleted_message_id: deleted.id, conversation_id: deleted.conversation_id })
}
