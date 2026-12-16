// =====================================================
// CONFIGURATION SUPABASE — QUATRE CLIENTS
//
// 1. supabaseAdmin (SERVICE_ROLE)
//    → Disponible pour les autres fichiers du backend
//    → game.ts ne l'utilise PAS — tout passe par RPC ou ANON+JWT
//
// 2. getClientForUser(accessToken)
//    → Clé ANON + JWT de l'utilisateur
//    → auth.uid() fonctionne → RLS Supabase actif
//    → Utilisé dans game.ts pour toutes les opérations
//
// 3. supabaseAnon (ANON, sans JWT)
//    → Clé ANON seule, aucun token utilisateur injecté
//    → Postgres traite ce client comme le rôle anon/public — exactement
//      ce qu'attendent les policies RLS *_public_read (ex:
//      market_shops_public_read, market_products_public_read : roles=public)
//    → Utilisé pour les lectures publiques accessibles aux visiteurs non
//      connectés, sans token ni session (ex: handleUrlPublicMarket.ts).
//      Contrairement à getClientForUser, pas besoin de le recréer à
//      chaque requête (aucun token dynamique à injecter) — une seule
//      instance suffit, créée une fois au chargement du module.
//
// 4. createAnonClient() (ANON, sans JWT, NOUVELLE instance à chaque appel)
//    → À utiliser pour signUp / signInWithPassword / refreshSession
//    → Ces méthodes enregistrent la session en mémoire dans le client.
//      Sur l'instance partagée supabaseAnon, la session du dernier
//      utilisateur connecté serait ensuite utilisée pour les lectures
//      "publiques" suivantes. Une instance jetable évite ce mélange.
//
// =====================================================

import { createClient, SupabaseClient } from '@supabase/supabase-js'

const SUPABASE_URL         = process.env.SUPABASE_URL
const SUPABASE_ANON_KEY    = process.env.SUPABASE_ANON_KEY
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY

if (!SUPABASE_URL)         throw new Error('❌ SUPABASE_URL manquante dans Render')
if (!SUPABASE_ANON_KEY)    throw new Error('❌ SUPABASE_ANON_KEY manquante dans Render')
if (!SUPABASE_SERVICE_KEY) throw new Error('❌ SUPABASE_SERVICE_KEY manquante dans Render')

// ── Client Admin (SERVICE_ROLE) ───────────────────────────────
// Pour les autres fichiers backend qui en ont besoin
// game.ts n'utilise PAS ce client
export const supabaseAdmin: SupabaseClient = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_KEY,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

// ── Client utilisateur (ANON + JWT) ──────────────────────────
// auth.uid() fonctionne → RLS actif
// game.ts utilise UNIQUEMENT ce client
export function getClientForUser(accessToken: string): SupabaseClient {
  return createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth:   { autoRefreshToken: false, persistSession: false }
  })
}

// ── Client anonyme (ANON, sans JWT) ──────────────────────────
// Aucun token injecté : auth.uid() renvoie NULL côté Postgres, ce client
// est donc vu comme le rôle anon/public par RLS. À utiliser uniquement
// pour des lectures couvertes par une policy roles=public (jamais pour
// des opérations qui supposent un utilisateur identifié — dans ce cas,
// utiliser getClientForUser).
export const supabaseAnon: SupabaseClient = createClient(
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

// ── Client anonyme jetable (ANON, sans JWT) ──────────────────
// Une nouvelle instance par appel : la session créée par signUp/signIn
// reste dans cette instance et disparaît avec elle.
export function createAnonClient(): SupabaseClient {
  return createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false }
  })
}

if (process.env.NODE_ENV === 'development') {
  console.log('✅ Supabase initialisé — SERVICE_ROLE (autres fichiers) + ANON+JWT (game.ts) + ANON seul (lectures publiques) + ANON jetable (auth)')
}

// Export default = supabaseAdmin pour compatibilité avec les fichiers existants
// qui font : import supabase from '../config/supabase'
export default supabaseAdmin
