// src/config/presence.ts
import { supabaseAdmin } from './supabase'

export async function touchUserPresenceIfNeeded(userId: string): Promise<void> {
  if (!userId) return

  try {
    await supabaseAdmin.rpc('touch_user_presence', { p_user_id: userId })
  } catch {
    // Ignorer
  }
}
