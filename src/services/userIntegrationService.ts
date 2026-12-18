import { supabase } from '../lib/supabase';
import { ADMIN_META_TOKEN } from './metaCore';
import { fetchWorkspaceMetaIntegration } from './userManagementService';

export interface MetaIntegrationRecord {
  meta_access_token: string;
  token_source?: 'facebook_oauth' | 'manual_token' | 'system_user';
  token_expires_at?: string | null;
  fb_user_id?: string | null;
  fb_user_name?: string | null;
  fb_avatar_url?: string | null;
  updated_at?: string;
}

const LOCAL_INTEGRATION_PREFIX = 'dashtf_meta_integration_v2_';

const withTimeout = async <T>(promiseLike: PromiseLike<T>, timeoutMs = 5000): Promise<T> => {
  let timer: any;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Timeout de ${timeoutMs}ms excedido na operação do Supabase.`)),
      timeoutMs
    );
  });
  try {
    return await Promise.race([Promise.resolve(promiseLike), timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
};

export function maskToken(token: string): string {
  if (!token || token.trim().length < 12) return token;
  const clean = token.trim();
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

function readLocalIntegration(userId: string): MetaIntegrationRecord | null {
  try {
    const raw = localStorage.getItem(`${LOCAL_INTEGRATION_PREFIX}${userId}`);
    return raw ? (JSON.parse(raw) as MetaIntegrationRecord) : null;
  } catch {
    return null;
  }
}

export function getLocalUserMetaIntegrationSync(userId: string): MetaIntegrationRecord | null {
  if (!userId) return null;
  return readLocalIntegration(userId);
}

function writeLocalIntegration(userId: string, record: MetaIntegrationRecord): void {
  try {
    localStorage.setItem(`${LOCAL_INTEGRATION_PREFIX}${userId}`, JSON.stringify(record));
  } catch {}
}

/**
 * Carrega a integração Meta completa do usuário (token, origem OAuth, expiração 60d e perfil Facebook).
 * Possui fallback gracioso para o schema legado caso as novas colunas ainda não tenham sido migradas.
 */
export async function fetchUserMetaIntegration(
  userId: string,
  userEmail?: string
): Promise<MetaIntegrationRecord | null> {
  if (!userId) return null;

  const localRecord = readLocalIntegration(userId);

  try {
    const queryPromise = supabase
      .from('user_integrations')
      .select(
        'meta_access_token, token_source, token_expires_at, fb_user_id, fb_user_name, fb_avatar_url, updated_at'
      )
      .eq('user_id', userId)
      .maybeSingle();

    const { data, error } = await withTimeout(queryPromise, 5000);

    if (!error && data?.meta_access_token) {
      const remoteUpdatedMs = data.updated_at ? new Date(data.updated_at).getTime() : 0;
      const localUpdatedMs = localRecord?.updated_at ? new Date(localRecord.updated_at).getTime() : 0;

      // Se o token local OAuth for mais recente que o banco (ex.: falha anterior de RLS/schema), mantém o OAuth local
      if (
        localRecord?.meta_access_token &&
        localRecord.token_source === 'facebook_oauth' &&
        localRecord.meta_access_token !== data.meta_access_token &&
        localUpdatedMs > remoteUpdatedMs
      ) {
        saveUserMetaIntegration(userId, localRecord).catch(() => {});
        return localRecord;
      }

      const isSameToken = localRecord?.meta_access_token === data.meta_access_token;
      const merged: MetaIntegrationRecord = {
        meta_access_token: data.meta_access_token,
        token_source:
          (data.token_source as any) ||
          (isSameToken ? localRecord?.token_source : undefined) ||
          (data.meta_access_token === ADMIN_META_TOKEN ? 'system_user' : 'manual_token'),
        token_expires_at: data.token_expires_at ?? (isSameToken ? localRecord?.token_expires_at : null) ?? null,
        fb_user_id: data.fb_user_id ?? (isSameToken ? localRecord?.fb_user_id : null) ?? null,
        fb_user_name: data.fb_user_name ?? (isSameToken ? localRecord?.fb_user_name : null) ?? null,
        fb_avatar_url: data.fb_avatar_url ?? (isSameToken ? localRecord?.fb_avatar_url : null) ?? null,
        updated_at: data.updated_at || localRecord?.updated_at
      };
      writeLocalIntegration(userId, merged);
      return merged;
    }

    if (error) {
      const errMsg = `${error.code || ''} ${error.message || ''}`;
      if (errMsg.includes('42703') || errMsg.includes('PGRST204') || errMsg.toLowerCase().includes('column')) {
        // Fallback para tabela antiga (apenas meta_access_token)
        const legacyRes = await withTimeout(
          supabase
            .from('user_integrations')
            .select('meta_access_token, updated_at')
            .eq('user_id', userId)
            .maybeSingle(),
          5000
        );
        if (!legacyRes.error && legacyRes.data?.meta_access_token) {
          const remoteUpdatedMs = legacyRes.data.updated_at ? new Date(legacyRes.data.updated_at).getTime() : 0;
          const localUpdatedMs = localRecord?.updated_at ? new Date(localRecord.updated_at).getTime() : 0;
          if (
            localRecord?.meta_access_token &&
            localRecord.token_source === 'facebook_oauth' &&
            localRecord.meta_access_token !== legacyRes.data.meta_access_token &&
            localUpdatedMs > remoteUpdatedMs
          ) {
            return localRecord;
          }
          const isSameToken = localRecord?.meta_access_token === legacyRes.data.meta_access_token;
          return {
            ...(isSameToken ? localRecord || {} : {}),
            meta_access_token: legacyRes.data.meta_access_token,
            token_source:
              (isSameToken ? localRecord?.token_source : undefined) ||
              (legacyRes.data.meta_access_token === ADMIN_META_TOKEN ? 'system_user' : 'manual_token'),
            updated_at: legacyRes.data.updated_at
          };
        }
      } else {
        console.warn('⚠️ [SUPABASE CLOUD SYNC] Erro ao consultar user_integrations:', error.message);
      }
    }
  } catch (err: any) {
    console.error('❌ [SUPABASE CLOUD SYNC] Exceção/Timeout ao buscar integração Meta:', err?.message || err);
  }

  // Se o usuário (ex.: gestor cadastrado) não tem token próprio em user_integrations,
  // herda automaticamente o token Meta OAuth ativo da agência via Edge Function segura.
  const workspaceRecord = await fetchWorkspaceMetaIntegration();
  if (workspaceRecord?.meta_access_token) {
    writeLocalIntegration(userId, workspaceRecord);
    return workspaceRecord;
  }

  if (localRecord?.meta_access_token) {
    return localRecord;
  }

  if (userEmail === 'viniciusmarinhods@gmail.com' || userEmail === 'antonio.neto@dottech.ai') {
    const fallbackRecord: MetaIntegrationRecord = {
      meta_access_token: ADMIN_META_TOKEN,
      token_source: 'system_user',
      token_expires_at: null
    };
    saveUserMetaIntegration(userId, fallbackRecord).catch(() => {});
    return fallbackRecord;
  }

  return null;
}

/**
 * Salva a integração Meta completa (token OAuth de 60 dias ou token manual + dados do perfil Facebook).
 */
export async function saveUserMetaIntegration(
  userId: string,
  record: MetaIntegrationRecord
): Promise<boolean> {
  if (!userId || !record?.meta_access_token) return false;

  const now = new Date().toISOString();
  const cleanRecord: MetaIntegrationRecord = {
    meta_access_token: record.meta_access_token.trim(),
    token_source: record.token_source || 'manual_token',
    token_expires_at: record.token_expires_at ?? null,
    fb_user_id: record.fb_user_id ?? null,
    fb_user_name: record.fb_user_name ?? null,
    fb_avatar_url: record.fb_avatar_url ?? null,
    updated_at: now
  };

  // Salva otimisticamente no localStorage para manter metadados mesmo antes de migrar colunas no Supabase
  writeLocalIntegration(userId, cleanRecord);

  try {
    const upsertPromise = supabase.from('user_integrations').upsert(
      {
        user_id: userId,
        ...cleanRecord
      },
      { onConflict: 'user_id' }
    );

    const { error } = await withTimeout(upsertPromise, 5000);

    if (error) {
      const errMsg = `${error.code || ''} ${error.message || ''}`;
      if (errMsg.includes('42703') || errMsg.includes('PGRST204') || errMsg.toLowerCase().includes('column')) {
        // Fallback para schema legado salvando pelo menos meta_access_token na nuvem
        const legacyUpsert = await withTimeout(
          supabase.from('user_integrations').upsert(
            {
              user_id: userId,
              meta_access_token: cleanRecord.meta_access_token,
              updated_at: now
            },
            { onConflict: 'user_id' }
          ),
          5000
        );
        return !legacyUpsert.error;
      }

      console.error('❌ [SUPABASE CLOUD SYNC] Erro ao salvar user_integrations:', error.message);
      return false;
    }

    return true;
  } catch (err: any) {
    console.error('❌ [SUPABASE CLOUD SYNC] Exceção/Timeout ao salvar user_integrations:', err?.message || err);
    return false;
  }
}

// Wrappers retrocompatíveis
export async function fetchUserMetaToken(userId: string, userEmail?: string): Promise<string | null> {
  const rec = await fetchUserMetaIntegration(userId, userEmail);
  return rec?.meta_access_token || null;
}

export async function saveUserMetaToken(userId: string, token: string): Promise<boolean> {
  return saveUserMetaIntegration(userId, {
    meta_access_token: token,
    token_source: 'manual_token',
    token_expires_at: null
  });
}
