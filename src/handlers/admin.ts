// src/handlers/admin.ts
import { Request, Response } from 'express';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY!;
const ADMIN_SECRET_KEY = process.env.ADMIN_SECRET_KEY || '';

const supabaseAdmin: SupabaseClient = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

function isAdminAuthorized(req: Request): boolean {
  if (!ADMIN_SECRET_KEY) return false;
  const headerKey = req.headers['x-admin-key'];
  if (typeof headerKey === 'string' && headerKey === ADMIN_SECRET_KEY) {
    return true;
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader === `Bearer ${ADMIN_SECRET_KEY}`) {
    return true;
  }
  return false;
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

async function fetchAllAdminUserIds(): Promise<string[]> {
  const allIds: string[] = [];
  const pageSize = 1000;
  let offset = 0;

  while (true) {
    const { data, error } = await supabaseAdmin
      .from('admin_users')
      .select('id')
      .range(offset, offset + pageSize - 1);

    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;

    for (const row of data) {
      if (row?.id) allIds.push(String(row.id));
    }

    if (data.length < pageSize) break;
    offset += pageSize;
  }

  return allIds;
}

async function fetchExistingAdminIds(
  table: string,
  targetColumn: string,
  targetId: string
): Promise<Set<string>> {
  const existing = new Set<string>();
  const pageSize = 1000;
  let offset = 0;

  while (true) {
    const { data, error } = await supabaseAdmin
      .from(table)
      .select('admin_user_id')
      .eq(targetColumn, targetId)
      .not('admin_user_id', 'is', null)
      .range(offset, offset + pageSize - 1);

    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;

    for (const row of data) {
      if (row?.admin_user_id) existing.add(String(row.admin_user_id));
    }

    if (data.length < pageSize) break;
    offset += pageSize;
  }

  return existing;
}

async function resolveAdminAuthorIds(
  body: any,
  table: string,
  targetColumn: string,
  targetId: string
): Promise<{
  selectedIds: string[];
  availableBefore: number;
  alreadyActed: number;
}> {
  const mode = String(body.mode || '').trim();

  // 1. Mode Manuel (admin_ids explicites ou full_names)
  if (mode === 'manual' || (Array.isArray(body.admin_ids) && body.admin_ids.length > 0)) {
    const filteredIds: string[] = Array.isArray(body.admin_ids)
      ? body.admin_ids
          .filter((id: any): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id: string) => id.trim())
      : [];

    const manualIds: string[] = Array.from(new Set<string>(filteredIds));

    if (manualIds.length > 0) {
      return {
        selectedIds: manualIds,
        availableBefore: manualIds.length,
        alreadyActed: 0,
      };
    }
  }

  if (Array.isArray(body.full_names) && body.full_names.length > 0) {
    const cleanNames = body.full_names
      .map((n: any) => String(n || '').trim())
      .filter(Boolean);

    if (cleanNames.length === 0) {
      return { selectedIds: [], availableBefore: 0, alreadyActed: 0 };
    }

    const { data, error } = await supabaseAdmin
      .from('admin_users')
      .select('id, full_name')
      .in('full_name', cleanNames);

    if (error) throw new Error(error.message);
    const ids: string[] = (data || []).map((r: any) => String(r.id));
    return {
      selectedIds: ids,
      availableBefore: ids.length,
      alreadyActed: 0,
    };
  }

  const requestedCount = Math.max(0, Math.floor(Number(body.count) || 0));
  if (requestedCount === 0) {
    return { selectedIds: [], availableBefore: 0, alreadyActed: 0 };
  }

  // 2. Mode Auto simple (premiers admin_users jusqu'au nombre demandé)
  if (mode === 'auto') {
    const allIds = await fetchAllAdminUserIds();
    const selectedIds = allIds.slice(0, requestedCount);
    return {
      selectedIds,
      availableBefore: allIds.length,
      alreadyActed: 0,
    };
  }

  // 3. Mode Auto aléatoire sans doublons (par défaut si mode === 'random' ou non spécifié)
  const [allIds, existingIds] = await Promise.all([
    fetchAllAdminUserIds(),
    fetchExistingAdminIds(table, targetColumn, targetId),
  ]);

  const unusedIds = allIds.filter((id) => !existingIds.has(id));
  const shuffled = shuffleArray(unusedIds);
  const selectedIds = shuffled.slice(0, requestedCount);

  return {
    selectedIds,
    availableBefore: unusedIds.length,
    alreadyActed: existingIds.size,
  };
}

async function insertInChunks(
  table: string,
  rows: Record<string, any>[],
  chunkSize = 500,
  selectColumns?: string
): Promise<any[]> {
  const results: any[] = [];
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const query = supabaseAdmin.from(table).insert(chunk as any);
    if (selectColumns) {
      const { data, error } = await query.select(selectColumns);
      if (error) throw new Error(error.message);
      if (data) results.push(...data);
    } else {
      const { error } = await query;
      if (error) throw new Error(error.message);
    }
  }
  return results;
}

export async function handleAdmin(req: Request, res: Response) {
  console.log('[ADMIN] Requête reçue:', {
    method: req.method,
    path: req.originalUrl,
    action: req.body?.action,
  });

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  if (!isAdminAuthorized(req)) {
    console.warn('[ADMIN] Accès refusé (clé invalide ou ADMIN_SECRET_KEY manquante)');
    return res.status(401).json({ error: 'Accès administrateur non autorisé.' });
  }

  const body = req.body || {};
  const action = String(body.action || '').trim();

  try {
    // ============================================================
    // 1. GESTION DES COMPTES FICTIFS / ADMIN (admin_users)
    // ============================================================
    if (action === 'create_admin_accounts') {
      const rawNames: string[] = Array.isArray(body.full_names)
        ? body.full_names
        : typeof body.full_name === 'string'
        ? [body.full_name]
        : [];

      const names = Array.from(
        new Set(rawNames.map((n) => String(n || '').trim()).filter(Boolean))
      );

      if (names.length === 0) {
        return res.status(400).json({ error: 'Aucun nom complet fourni.' });
      }

      const language = String(body.language || 'fr').trim() || 'fr';
      const is_verified = Boolean(body.is_verified);

      const rows = names.map((full_name) => ({
        full_name,
        language,
        is_verified,
      }));

      const created = await insertInChunks(
        'admin_users',
        rows,
        500,
        'id, full_name, language, is_verified, created_at'
      );

      return res.status(201).json({ created, count: created.length });
    }

    if (action === 'list_admin_accounts') {
      const search = String(body.search || '').trim();
      const limit = Math.min(Math.max(Number(body.limit) || 100, 1), 1000);
      const offset = Math.max(Number(body.offset) || 0, 0);

      let query = supabaseAdmin
        .from('admin_users')
        .select('id, full_name, language, is_verified, created_at', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

      if (search) {
        query = query.ilike('full_name', `%${search}%`);
      }

      const { data, error, count } = await query;
      if (error) {
        console.error('[ADMIN] list_admin_accounts error:', error);
        return res.status(400).json({ error: error.message });
      }
      return res.status(200).json({ accounts: data || [], total: count ?? 0 });
    }

    // ============================================================
    // 2. RECHERCHE DES ID (Profils, Annonces, Commentaires, Réponses)
    // ============================================================
    if (action === 'search_profiles') {
      const search = String(body.search || '').trim();
      const limit = Math.min(Math.max(Number(body.limit) || 30, 1), 100);

      let query = supabaseAdmin
        .from('profiles')
        .select('id, full_name, slug, is_verified, account_type, created_at')
        .order('created_at', { ascending: false })
        .limit(limit);

      if (search) {
        query = query.ilike('full_name', `%${search}%`);
      }

      const { data, error } = await query;
      if (error) {
        console.error('[ADMIN] search_profiles error:', error);
        return res.status(400).json({ error: error.message });
      }
      return res.status(200).json({ profiles: data || [] });
    }

    if (action === 'get_profile_comments') {
      const profileId = String(body.profile_id || '').trim();
      if (!profileId) {
        return res.status(400).json({ error: 'profile_id requis.' });
      }

      const { data: comments, error: cErr } = await supabaseAdmin
        .from('profile_comments')
        .select('id, profile_id, author_id, content, created_at')
        .eq('profile_id', profileId)
        .order('created_at', { ascending: true });

      if (cErr) {
        console.error('[ADMIN] get_profile_comments error:', cErr);
        return res.status(400).json({ error: cErr.message });
      }

      const commentIds = (comments || []).map((c: any) => c.id);
      let replies: any[] = [];
      if (commentIds.length > 0) {
        const { data: rData, error: rErr } = await supabaseAdmin
          .from('profile_comment_replies')
          .select('id, comment_id, author_id, content, created_at')
          .in('comment_id', commentIds)
          .order('created_at', { ascending: true });

        if (rErr) {
          console.error('[ADMIN] get_profile_comments replies error:', rErr);
          return res.status(400).json({ error: rErr.message });
        }
        replies = rData || [];
      }

      const repliesByComment: Record<string, any[]> = {};
      replies.forEach((r) => {
        if (!repliesByComment[r.comment_id]) repliesByComment[r.comment_id] = [];
        repliesByComment[r.comment_id].push(r);
      });

      const merged = (comments || []).map((c: any) => ({
        ...c,
        replies: repliesByComment[c.id] || [],
      }));

      return res.status(200).json({ comments: merged });
    }

    if (action === 'search_announcements') {
      const search = String(body.search || '').trim();
      const limit = Math.min(Math.max(Number(body.limit) || 30, 1), 100);

      let query = supabaseAdmin
        .from('announcements')
        .select('id, profile_id, title, content, likes_count, comments_count, created_at')
        .order('created_at', { ascending: false })
        .limit(limit);

      if (search) {
        query = query.ilike('title', `%${search}%`);
      }

      const { data, error } = await query;
      if (error) {
        console.error('[ADMIN] search_announcements error:', error);
        return res.status(400).json({ error: error.message });
      }
      return res.status(200).json({ announcements: data || [] });
    }

    if (action === 'get_announcement_comments') {
      const announcementId = String(body.announcement_id || '').trim();
      if (!announcementId) {
        return res.status(400).json({ error: 'announcement_id requis.' });
      }

      const { data: comments, error: cErr } = await supabaseAdmin
        .from('announcement_comments')
        .select('id, announcement_id, author_id, content, created_at')
        .eq('announcement_id', announcementId)
        .order('created_at', { ascending: true });

      if (cErr) {
        console.error('[ADMIN] get_announcement_comments error:', cErr);
        return res.status(400).json({ error: cErr.message });
      }

      const commentIds = (comments || []).map((c: any) => c.id);
      let replies: any[] = [];
      if (commentIds.length > 0) {
        const { data: rData, error: rErr } = await supabaseAdmin
          .from('announcement_comment_replies')
          .select('id, comment_id, author_id, content, created_at')
          .in('comment_id', commentIds)
          .order('created_at', { ascending: true });

        if (rErr) {
          console.error('[ADMIN] get_announcement_comments replies error:', rErr);
          return res.status(400).json({ error: rErr.message });
        }
        replies = rData || [];
      }

      const repliesByComment: Record<string, any[]> = {};
      replies.forEach((r) => {
        if (!repliesByComment[r.comment_id]) repliesByComment[r.comment_id] = [];
        repliesByComment[r.comment_id].push(r);
      });

      const merged = (comments || []).map((c: any) => ({
        ...c,
        replies: repliesByComment[c.id] || [],
      }));

      return res.status(200).json({ comments: merged });
    }

    // ============================================================
    // 3. ACTIONS EN MASSE SUR LES PROFILS (Étoiles, Commentaires, Réponses)
    // ============================================================
    if (action === 'bulk_star_profile') {
      const profileId = String(body.profile_id || '').trim();
      const stars = Number(body.stars);

      if (!profileId || !Number.isInteger(stars) || stars < 1 || stars > 5) {
        return res.status(400).json({ error: 'profile_id et stars (1 à 5) requis.' });
      }

      const { selectedIds, availableBefore, alreadyActed } = await resolveAdminAuthorIds(
        body,
        'profile_stars',
        'profile_id',
        profileId
      );

      if (selectedIds.length === 0) {
        return res.status(400).json({
          error:
            body.mode === 'manual'
              ? 'Aucun admin_user_id sélectionné.'
              : 'Aucun admin_user disponible (tous ont déjà étoilé ce profil ou aucun trouvé).',
          available_before: availableBefore,
          already_acted: alreadyActed,
        });
      }

      const rows = selectedIds.map((admin_user_id) => ({
        profile_id: profileId,
        rater_type: 'admin',
        admin_user_id,
        stars,
      }));

      if (body.mode === 'manual' || body.mode === 'auto') {
        const chunkSize = 500;
        for (let i = 0; i < rows.length; i += chunkSize) {
          const { error } = await supabaseAdmin
            .from('profile_stars')
            .upsert(rows.slice(i, i + chunkSize), { onConflict: 'profile_id,admin_user_id' });
          if (error) {
            console.error('[ADMIN] bulk_star_profile error:', error);
            return res.status(400).json({ error: error.message });
          }
        }
      } else {
        await insertInChunks('profile_stars', rows, 500);
      }

      return res.status(200).json({
        ok: true,
        count: rows.length,
        remaining_available: Math.max(0, availableBefore - rows.length),
      });
    }

    if (action === 'bulk_comment_profile') {
      const profileId = String(body.profile_id || '').trim();
      const contents: string[] = Array.isArray(body.contents)
        ? body.contents.map((c: any) => String(c || '').trim()).filter(Boolean)
        : typeof body.content === 'string' && body.content.trim()
        ? [body.content.trim()]
        : [];

      if (!profileId || contents.length === 0) {
        return res.status(400).json({ error: 'profile_id et content(s) requis.' });
      }

      const { selectedIds, availableBefore, alreadyActed } = await resolveAdminAuthorIds(
        body,
        'profile_comments',
        'profile_id',
        profileId
      );

      if (selectedIds.length === 0) {
        return res.status(400).json({
          error:
            body.mode === 'manual'
              ? 'Aucun admin_user_id sélectionné.'
              : 'Aucun admin_user disponible (tous ont déjà commenté ce profil ou aucun trouvé).',
          available_before: availableBefore,
          already_acted: alreadyActed,
        });
      }

      const pool = body.mode === 'random' || !body.mode ? shuffleArray(contents) : contents;
      const rows = selectedIds.map((admin_user_id, idx) => ({
        profile_id: profileId,
        author_type: 'admin',
        admin_user_id,
        content: pool[idx % pool.length],
      }));

      const data = await insertInChunks(
        'profile_comments',
        rows,
        500,
        'id, profile_id, admin_user_id, author_id, content, created_at'
      );

      return res.status(201).json({
        ok: true,
        count: data.length,
        remaining_available: Math.max(0, availableBefore - data.length),
        comments: data,
      });
    }

    if (action === 'bulk_reply_profile_comment') {
      const commentId = String(body.comment_id || '').trim();
      const contents: string[] = Array.isArray(body.contents)
        ? body.contents.map((c: any) => String(c || '').trim()).filter(Boolean)
        : typeof body.content === 'string' && body.content.trim()
        ? [body.content.trim()]
        : [];

      if (!commentId || contents.length === 0) {
        return res.status(400).json({ error: 'comment_id et content(s) requis.' });
      }

      const { selectedIds, availableBefore, alreadyActed } = await resolveAdminAuthorIds(
        body,
        'profile_comment_replies',
        'comment_id',
        commentId
      );

      if (selectedIds.length === 0) {
        return res.status(400).json({
          error:
            body.mode === 'manual'
              ? 'Aucun admin_user_id sélectionné.'
              : 'Aucun admin_user disponible (tous ont déjà répondu à ce commentaire ou aucun trouvé).',
          available_before: availableBefore,
          already_acted: alreadyActed,
        });
      }

      const pool = body.mode === 'random' || !body.mode ? shuffleArray(contents) : contents;
      const rows = selectedIds.map((admin_user_id, idx) => ({
        comment_id: commentId,
        author_type: 'admin',
        admin_user_id,
        content: pool[idx % pool.length],
      }));

      const data = await insertInChunks(
        'profile_comment_replies',
        rows,
        500,
        'id, comment_id, admin_user_id, author_id, content, created_at'
      );

      return res.status(201).json({
        ok: true,
        count: data.length,
        remaining_available: Math.max(0, availableBefore - data.length),
        replies: data,
      });
    }

    // ============================================================
    // 4. ACTIONS EN MASSE SUR LES ANNONCES (Likes, Commentaires, Réponses)
    // ============================================================
    if (action === 'bulk_like_announcement') {
      const announcementId = String(body.announcement_id || '').trim();
      if (!announcementId) {
        return res.status(400).json({ error: 'announcement_id requis.' });
      }

      const { selectedIds, availableBefore, alreadyActed } = await resolveAdminAuthorIds(
        body,
        'announcement_likes',
        'announcement_id',
        announcementId
      );

      if (selectedIds.length === 0) {
        return res.status(400).json({
          error:
            body.mode === 'manual'
              ? 'Aucun admin_user_id sélectionné.'
              : 'Aucun admin_user disponible (tous ont déjà liké cette annonce ou aucun trouvé).',
          available_before: availableBefore,
          already_acted: alreadyActed,
        });
      }

      const rows = selectedIds.map((admin_user_id) => ({
        announcement_id: announcementId,
        author_type: 'admin',
        admin_user_id,
      }));

      if (body.mode === 'manual' || body.mode === 'auto') {
        const chunkSize = 500;
        for (let i = 0; i < rows.length; i += chunkSize) {
          const { error } = await supabaseAdmin
            .from('announcement_likes')
            .upsert(rows.slice(i, i + chunkSize), {
              onConflict: 'announcement_id,admin_user_id',
              ignoreDuplicates: true,
            });
          if (error) {
            console.error('[ADMIN] bulk_like_announcement error:', error);
            return res.status(400).json({ error: error.message });
          }
        }
      } else {
        await insertInChunks('announcement_likes', rows, 500);
      }

      return res.status(200).json({
        ok: true,
        count: rows.length,
        remaining_available: Math.max(0, availableBefore - rows.length),
      });
    }

    if (action === 'bulk_comment_announcement') {
      const announcementId = String(body.announcement_id || '').trim();
      const contents: string[] = Array.isArray(body.contents)
        ? body.contents.map((c: any) => String(c || '').trim()).filter(Boolean)
        : typeof body.content === 'string' && body.content.trim()
        ? [body.content.trim()]
        : [];

      if (!announcementId || contents.length === 0) {
        return res.status(400).json({ error: 'announcement_id et content(s) requis.' });
      }

      const { selectedIds, availableBefore, alreadyActed } = await resolveAdminAuthorIds(
        body,
        'announcement_comments',
        'announcement_id',
        announcementId
      );

      if (selectedIds.length === 0) {
        return res.status(400).json({
          error:
            body.mode === 'manual'
              ? 'Aucun admin_user_id sélectionné.'
              : 'Aucun admin_user disponible (tous ont déjà commenté cette annonce ou aucun trouvé).',
          available_before: availableBefore,
          already_acted: alreadyActed,
        });
      }

      const pool = body.mode === 'random' || !body.mode ? shuffleArray(contents) : contents;
      const rows = selectedIds.map((admin_user_id, idx) => ({
        announcement_id: announcementId,
        author_type: 'admin',
        admin_user_id,
        content: pool[idx % pool.length],
      }));

      const data = await insertInChunks(
        'announcement_comments',
        rows,
        500,
        'id, announcement_id, admin_user_id, author_id, content, created_at'
      );

      return res.status(201).json({
        ok: true,
        count: data.length,
        remaining_available: Math.max(0, availableBefore - data.length),
        comments: data,
      });
    }

    if (action === 'bulk_reply_announcement_comment') {
      const commentId = String(body.comment_id || '').trim();
      const contents: string[] = Array.isArray(body.contents)
        ? body.contents.map((c: any) => String(c || '').trim()).filter(Boolean)
        : typeof body.content === 'string' && body.content.trim()
        ? [body.content.trim()]
        : [];

      if (!commentId || contents.length === 0) {
        return res.status(400).json({ error: 'comment_id et content(s) requis.' });
      }

      const { selectedIds, availableBefore, alreadyActed } = await resolveAdminAuthorIds(
        body,
        'announcement_comment_replies',
        'comment_id',
        commentId
      );

      if (selectedIds.length === 0) {
        return res.status(400).json({
          error:
            body.mode === 'manual'
              ? 'Aucun admin_user_id sélectionné.'
              : 'Aucun admin_user disponible (tous ont déjà répondu à ce commentaire ou aucun trouvé).',
          available_before: availableBefore,
          already_acted: alreadyActed,
        });
      }

      const pool = body.mode === 'random' || !body.mode ? shuffleArray(contents) : contents;
      const rows = selectedIds.map((admin_user_id, idx) => ({
        comment_id: commentId,
        author_type: 'admin',
        admin_user_id,
        content: pool[idx % pool.length],
      }));

      const data = await insertInChunks(
        'announcement_comment_replies',
        rows,
        500,
        'id, comment_id, admin_user_id, author_id, content, created_at'
      );

      return res.status(201).json({
        ok: true,
        count: data.length,
        remaining_available: Math.max(0, availableBefore - data.length),
        replies: data,
      });
    }

    // ============================================================
    // 5. ANNONCES PROVISOIRES (créées par les utilisateurs authentifiés)
    // ============================================================
    if (action === 'list_pending_announcements') {
      const profileId =
        typeof body.profile_id === 'string' && body.profile_id.trim()
          ? body.profile_id.trim()
          : null;
      const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 200);
      const offset = Math.max(Number(body.offset) || 0, 0);

      let query = supabaseAdmin
        .from('announcements_pending')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

      if (profileId) {
        query = query.eq('profile_id', profileId);
      }

      const { data, error, count } = await query;
      if (error) {
        console.error('[ADMIN] list_pending_announcements error:', error);
        return res.status(400).json({ error: error.message });
      }
      return res.status(200).json({ pending_announcements: data || [], total: count ?? 0 });
    }

    if (action === 'approve_pending_announcement') {
      const pendingId = String(body.pending_id || '').trim();
      if (!pendingId) {
        return res.status(400).json({ error: 'pending_id requis.' });
      }

      const { data, error } = await supabaseAdmin.rpc('approve_pending_announcement', {
        p_pending_id: pendingId,
      });

      if (error) {
        console.error('[ADMIN] approve_pending_announcement error:', error);
        return res.status(400).json({ error: error.message });
      }
      return res.status(200).json({ ok: true, announcement_id: data });
    }

    if (action === 'delete_pending_announcement') {
      const pendingId = String(body.pending_id || '').trim();
      if (!pendingId) {
        return res.status(400).json({ error: 'pending_id requis.' });
      }

      const { error } = await supabaseAdmin
        .from('announcements_pending')
        .delete()
        .eq('id', pendingId);

      if (error) {
        console.error('[ADMIN] delete_pending_announcement error:', error);
        return res.status(400).json({ error: error.message });
      }
      return res.status(200).json({ ok: true });
    }

    // ============================================================
    // 6. NOTIFICATIONS SYSTÈME (Ciblée ou Diffusion globale)
    // ============================================================
    if (action === 'send_system_notification') {
      const targetScope = String(body.target_scope || (body.recipient_id ? 'single' : 'all')).trim();
      const recipientId =
        targetScope === 'single' && typeof body.recipient_id === 'string' && body.recipient_id.trim()
          ? body.recipient_id.trim()
          : null;

      if (targetScope === 'single' && !recipientId) {
        return res.status(400).json({ error: 'recipient_id requis pour un envoi ciblé.' });
      }

      const title = String(body.title || '').trim();
      const content = String(body.body || '').trim();
      const actorFullName = String(body.actor_full_name || 'MEET').trim() || 'MEET';
      const recipientLanguage =
        typeof body.recipient_language === 'string' && body.recipient_language.trim()
          ? body.recipient_language.trim()
          : null;

      if (!title) {
        return res.status(400).json({ error: 'Le titre de la notification est requis.' });
      }

      const { data, error } = await supabaseAdmin
        .from('notifications')
        .insert({
          recipient_id: recipientId,
          category: 'system',
          actor_id: null,
          actor_full_name: actorFullName,
          title,
          body: content || null,
          reference_id: null,
          is_read: false,
          recipient_language: recipientLanguage,
        })
        .select('*')
        .single();

      if (error) {
        console.error('[ADMIN] send_system_notification error:', error);
        return res.status(400).json({ error: error.message });
      }
      return res.status(201).json({ ok: true, notification: data });
    }

    if (action === 'list_system_notifications') {
      const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 200);
      const offset = Math.max(Number(body.offset) || 0, 0);

      const { data, error, count } = await supabaseAdmin
        .from('notifications')
        .select('*', { count: 'exact' })
        .eq('category', 'system')
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

      if (error) {
        console.error('[ADMIN] list_system_notifications error:', error);
        return res.status(400).json({ error: error.message });
      }
      return res.status(200).json({ notifications: data || [], total: count ?? 0 });
    }

    if (action === 'delete_system_notification') {
      const notificationId = String(body.notification_id || '').trim();
      if (!notificationId) {
        return res.status(400).json({ error: 'notification_id requis.' });
      }

      const { error } = await supabaseAdmin
        .from('notifications')
        .delete()
        .eq('id', notificationId)
        .eq('category', 'system');

      if (error) {
        console.error('[ADMIN] delete_system_notification error:', error);
        return res.status(400).json({ error: error.message });
      }
      return res.status(200).json({ ok: true });
    }

    // ============================================================
    // 7. PROFILS SIGNALÉS & MASQUÉS (is_hidden = true / profile_reports)
    // ============================================================
    if (action === 'list_hidden_reported_profiles') {
      const { data: profiles, error: pErr } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, slug, is_verified, account_type, is_hidden, created_at')
        .eq('is_hidden', true)
        .order('created_at', { ascending: false });

      if (pErr) {
        console.error('[ADMIN] list_hidden_reported_profiles error:', pErr);
        return res.status(400).json({ error: pErr.message });
      }

      const profileIds = (profiles || []).map((p: any) => p.id);
      let reports: any[] = [];
      if (profileIds.length > 0) {
        const { data: rData, error: rErr } = await supabaseAdmin
          .from('profile_reports')
          .select('id, reported_profile_id, reporter_id, reporter_key, reason, created_at')
          .in('reported_profile_id', profileIds)
          .order('created_at', { ascending: false });

        if (rErr) {
          console.error('[ADMIN] list_hidden_reported_profiles reports error:', rErr);
          return res.status(400).json({ error: rErr.message });
        }
        reports = rData || [];
      }

      const reportsByProfile: Record<string, any[]> = {};
      reports.forEach((r) => {
        if (!reportsByProfile[r.reported_profile_id]) {
          reportsByProfile[r.reported_profile_id] = [];
        }
        reportsByProfile[r.reported_profile_id].push(r);
      });

      const merged = (profiles || []).map((p: any) => ({
        ...p,
        reports_count: (reportsByProfile[p.id] || []).length,
        reports: reportsByProfile[p.id] || [],
      }));

      return res.status(200).json({ profiles: merged, total: merged.length });
    }

    if (action === 'restore_hidden_profile') {
      const profileId = String(body.profile_id || '').trim();
      const clearReports = body.clear_reports !== false;

      if (!profileId) {
        return res.status(400).json({ error: 'profile_id requis.' });
      }

      const { error: uErr } = await supabaseAdmin
        .from('profiles')
        .update({ is_hidden: false })
        .eq('id', profileId);

      if (uErr) {
        console.error('[ADMIN] restore_hidden_profile update error:', uErr);
        return res.status(400).json({ error: uErr.message });
      }

      if (clearReports) {
        const { error: dErr } = await supabaseAdmin
          .from('profile_reports')
          .delete()
          .eq('reported_profile_id', profileId);

        if (dErr) {
          console.error('[ADMIN] restore_hidden_profile clear reports error:', dErr);
          return res.status(400).json({ error: dErr.message });
        }
      }

      return res.status(200).json({ ok: true, profile_id: profileId });
    }

    console.warn('[ADMIN] Action inconnue:', action);
    return res.status(400).json({ error: `Action inconnue : ${action}` });
  } catch (err: any) {
    console.error('[ADMIN] Erreur interne:', err);
    return res.status(500).json({ error: err?.message || 'Erreur interne du serveur.' });
  }
}
