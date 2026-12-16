// =====================================================
// PRÉSENCE UTILISATEUR (> 60s) — src/config/presence.ts
// =====================================================

import { supabaseAdmin } from './supabase'

const lastPresenceUpdateCache = new Map<string, number>()
const PRESENCE_INTERVAL_MS = 60_000

export async function touchUserPresenceIfNeeded(userId: string): Promise<void> {
  if (!userId) return

  const now = Date.now()
  const cached = lastPresenceUpdateCache.get(userId)

  if (cached && now - cached < PRESENCE_INTERVAL_MS) {
    return
  }

  lastPresenceUpdateCache.set(userId, now)

  await supabaseAdmin
    .rpc('touch_user_presence', { p_user_id: userId })
    .catch(() => {})
}
