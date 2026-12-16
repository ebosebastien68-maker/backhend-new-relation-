// =====================================================
// WEBSOCKET SOCKET.IO — src/config/socket.ts
// Temps réel : messages, typing, read, présence
// =====================================================

import { Server as HttpServer } from 'http'
import { Server as SocketIOServer, Socket } from 'socket.io'
import { supabaseAdmin } from './supabase'
import { touchUserPresenceIfNeeded } from './presence'

interface AuthedSocket extends Socket {
  userId?: string
}

export function initChatSocket(httpServer: HttpServer, allowedOrigins: string[]): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: allowedOrigins.length > 0 ? allowedOrigins : true,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  })

  io.use(async (socket: AuthedSocket, next) => {
    try {
      const token =
        typeof socket.handshake.auth?.token === 'string'
          ? socket.handshake.auth.token
          : typeof socket.handshake.headers?.authorization === 'string'
            ? socket.handshake.headers.authorization.replace(/^Bearer\s+/i, '')
            : ''

      if (!token) {
        return next(new Error('Token manquant'))
      }

      const { data, error } = await supabaseAdmin.auth.getUser(token)
      if (error || !data?.user) {
        return next(new Error('Token invalide'))
      }

      socket.userId = data.user.id
      next()
    } catch {
      next(new Error('Erreur authentification socket'))
    }
  })

  io.on('connection', async (socket: AuthedSocket) => {
    const userId = socket.userId
    if (!userId) {
      socket.disconnect(true)
      return
    }

    socket.join(`user:${userId}`)
    await touchUserPresenceIfNeeded(userId)

    socket.on('heartbeat', async () => {
      await touchUserPresenceIfNeeded(userId)
    })

    socket.on('join_conversation', async (conversationId: string) => {
      if (!conversationId) return
      const { data: conv } = await supabaseAdmin
        .from('conversations')
        .select('id, participant_1, participant_2')
        .eq('id', conversationId)
        .single()

      if (conv && (conv.participant_1 === userId || conv.participant_2 === userId)) {
        socket.join(`conv:${conversationId}`)
      }
    })

    socket.on('leave_conversation', (conversationId: string) => {
      if (conversationId) {
        socket.leave(`conv:${conversationId}`)
      }
    })

    socket.on('typing_start', async (payload: { conversation_id: string }) => {
      if (!payload?.conversation_id) return
      await touchUserPresenceIfNeeded(userId)
      socket.to(`conv:${payload.conversation_id}`).emit('user_typing', {
        conversation_id: payload.conversation_id,
        user_id: userId,
        typing: true,
      })
    })

    socket.on('typing_stop', (payload: { conversation_id: string }) => {
      if (!payload?.conversation_id) return
      socket.to(`conv:${payload.conversation_id}`).emit('user_typing', {
        conversation_id: payload.conversation_id,
        user_id: userId,
        typing: false,
      })
    })

    socket.on(
      'send_message',
      async (payload: {
        conversation_id: string
        type?: 'text' | 'image' | 'audio'
        content: string
        media_duration?: number | null
      }) => {
        if (!payload?.conversation_id || !payload?.content?.trim()) return
        await touchUserPresenceIfNeeded(userId)

        const { data: conv } = await supabaseAdmin
          .from('conversations')
          .select('id, participant_1, participant_2')
          .eq('id', payload.conversation_id)
          .single()

        if (!conv || (conv.participant_1 !== userId && conv.participant_2 !== userId)) {
          return
        }

        const msgType = payload.type === 'image' || payload.type === 'audio' ? payload.type : 'text'

        const { data: inserted, error } = await supabaseAdmin
          .from('messages')
          .insert({
            conversation_id: payload.conversation_id,
            sender_id: userId,
            type: msgType,
            content: payload.content.trim(),
            media_duration: payload.media_duration ?? null,
          })
          .select('*')
          .single()

        if (error || !inserted) {
          socket.emit('message_error', { error: 'Impossible d’envoyer le message.' })
          return
        }

        const recipientId = conv.participant_1 === userId ? conv.participant_2 : conv.participant_1

        io.to(`conv:${payload.conversation_id}`).emit('receive_message', inserted)
        io.to(`user:${recipientId}`).emit('unread_updated', {
          conversation_id: payload.conversation_id,
          message: inserted,
        })
      }
    )

    socket.on('mark_read', async (payload: { conversation_id: string }) => {
      if (!payload?.conversation_id) return

      const { error } = await supabaseAdmin
        .from('messages')
        .update({ is_read: true })
        .eq('conversation_id', payload.conversation_id)
        .neq('sender_id', userId)
        .eq('is_read', false)

      if (!error) {
        socket.to(`conv:${payload.conversation_id}`).emit('messages_read', {
          conversation_id: payload.conversation_id,
          reader_id: userId,
        })
      }
    })
  })

  return io
}
