// src/config/socket.ts (ajout de l'événement recording / enregistrement vocal en cours)
import { Server as HttpServer } from 'http'
import { Server, Socket } from 'socket.io'
import { supabaseAdmin } from './supabase'
import { touchUserPresenceIfNeeded } from './presence'

export interface AuthedSocket extends Socket {
  userId?: string
}

let io: Server | null = null
const onlineUsers = new Map<string, Set<string>>()

export function getIO(): Server | null {
  return io
}

export function isUserOnline(userId: string): boolean {
  const sockets = onlineUsers.get(userId)
  return Boolean(sockets && sockets.size > 0)
}

export function getOnlineUserIds(): string[] {
  return Array.from(onlineUsers.keys())
}

export function emitNewMessage(conversationId: string, recipientId: string | null, message: any): void {
  if (!io) return
  io.to(`conversation:${conversationId}`).emit('message:new', message)
  if (recipientId) {
    io.to(`user:${recipientId}`).emit('message:new', message)
    io.to(`user:${recipientId}`).emit('conversation:updated', {
      conversation_id: conversationId,
      last_message: message,
    })
  }
}

export function initSocket(httpServer: HttpServer): Server {
  io = new Server(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
  })

  io.use(async (socket: AuthedSocket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        (typeof socket.handshake.headers?.authorization === 'string'
          ? socket.handshake.headers.authorization.replace(/^Bearer\s+/i, '')
          : '')

      if (!token) {
        return next(new Error('Token requis'))
      }

      const { data, error } = await supabaseAdmin.auth.getUser(token)
      if (error || !data?.user) {
        return next(new Error('Token invalide'))
      }

      socket.userId = data.user.id
      next()
    } catch {
      next(new Error('Authentification échouée'))
    }
  })

  io.on('connection', async (socket: AuthedSocket) => {
    const userId = socket.userId
    if (!userId) {
      socket.disconnect(true)
      return
    }

    socket.join(`user:${userId}`)

    let userSockets = onlineUsers.get(userId)
    const wasOffline = !userSockets || userSockets.size === 0
    if (!userSockets) {
      userSockets = new Set()
      onlineUsers.set(userId, userSockets)
    }
    userSockets.add(socket.id)

    await touchUserPresenceIfNeeded(userId)

    if (wasOffline) {
      io?.emit('presence:update', { user_id: userId, is_online: true, last_seen_at: new Date().toISOString() })
    }

    socket.emit('presence:list', { online_user_ids: getOnlineUserIds() })

    socket.on('conversation:join', (conversationId: string) => {
      if (typeof conversationId === 'string' && conversationId.trim()) {
        socket.join(`conversation:${conversationId.trim()}`)
      }
    })

    socket.on('conversation:leave', (conversationId: string) => {
      if (typeof conversationId === 'string' && conversationId.trim()) {
        socket.leave(`conversation:${conversationId.trim()}`)
      }
    })

    socket.on('typing', (payload: { conversation_id?: string; is_typing?: boolean }) => {
      if (!payload?.conversation_id) return
      socket.to(`conversation:${payload.conversation_id}`).emit('typing', {
        conversation_id: payload.conversation_id,
        user_id: userId,
        is_typing: Boolean(payload.is_typing),
      })
    })

    socket.on('recording', (payload: { conversation_id?: string; is_recording?: boolean }) => {
      if (!payload?.conversation_id) return
      socket.to(`conversation:${payload.conversation_id}`).emit('recording', {
        conversation_id: payload.conversation_id,
        user_id: userId,
        is_recording: Boolean(payload.is_recording),
      })
    })

    socket.on('heartbeat', async () => {
      await touchUserPresenceIfNeeded(userId)
    })

    socket.on('disconnect', async () => {
      const sockets = onlineUsers.get(userId)
      if (!sockets) return

      sockets.delete(socket.id)
      if (sockets.size === 0) {
        onlineUsers.delete(userId)
        try {
          await supabaseAdmin
            .from('profiles')
            .update({ last_seen_at: new Date().toISOString() })
            .eq('id', userId)
        } catch {
          // Ignorer
        }
        io?.emit('presence:update', { user_id: userId, is_online: false, last_seen_at: new Date().toISOString() })
      }
    })
  })

  return io
}

// Alias ajouté : server.ts importe initChatSocket. initSocket reste inchangé.
export const initChatSocket = initSocket
