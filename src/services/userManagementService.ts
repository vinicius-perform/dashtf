import { supabase } from '../lib/supabase';
import { MetaIntegrationRecord } from './userIntegrationService';

export type UserRole = 'admin' | 'manager';

export interface UserAccessContext {
  role: UserRole;
  isAdmin: boolean;
  isManager: boolean;
  assignedManagerName: string | null;
  email: string;
}

export interface ManagedUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  manager_name: string | null;
  role_title: string;
  avatar_url: string | null;
  avatar_initials: string | null;
  avatar_preset_id: string | null;
  is_active: boolean;
  is_primary_admin: boolean;
  email_confirmed_at: string | null;
  last_sign_in_at: string | null;
  created_at: string | null;
}

export interface ManagerPortfolioSummary {
  name: string;
  count: number;
}

export interface ListManagedUsersResponse {
  users: ManagedUser[];
  manager_portfolios: ManagerPortfolioSummary[];
  total_active_accounts: number;
}

export interface CreateManagedUserInput {
  name: string;
  email: string;
  password: string;
  role: UserRole;
  manager_name: string | null;
}

export interface UpdateManagedUserInput {
  user_id: string;
  name?: string;
  email?: string;
  password?: string;
  role?: UserRole;
  manager_name?: string | null;
  is_active?: boolean;
}

export const PRIMARY_ADMIN_EMAILS = new Set([
  'viniciusmarinhods@gmail.com',
  'antonio.neto@dottech.ai'
]);

const SUPABASE_URL =
  import.meta.env.VITE_SUPABASE_URL || 'https://aczsouypqgjlrqdmrtwq.supabase.co';
const SUPABASE_ANON_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFjenNvdXlwcWdqbHJxZG1ydHdxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODcxMDQ0MzUsImV4cCI6MjEwMjY4MDQzNX0.3SCk-WeS9T5sTPP8R9McTXq5WY43cigcUC9H5kEAf7c';

/**
 * Normaliza o nome de gestor para comparação segura (ignora maiúsculas, acentos e espaços extras).
 */
export function normalizeManagerKey(name?: string | null): string {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

export function matchesManagerName(
  accountManager?: string | null,
  assignedManager?: string | null
): boolean {
  const a = normalizeManagerKey(accountManager);
  const b = normalizeManagerKey(assignedManager);
  if (!a || !b) return false;
  return a === b;
}

/**
 * Resolve o nível de permissão do usuário autenticado.
 * Prioriza `app_metadata` (gravado exclusivamente pelo backend com service_role no Supabase),
 * impedindo escalação de privilégio pelo cliente.
 */
export function resolveUserAccess(session: any): UserAccessContext {
  const user = session?.user;
  const email = String(user?.email || '').trim().toLowerCase();

  if (PRIMARY_ADMIN_EMAILS.has(email)) {
    return {
      role: 'admin',
      isAdmin: true,
      isManager: false,
      assignedManagerName: null,
      email
    };
  }

  const appMeta = user?.app_metadata || {};
  const userMeta = user?.user_metadata || {};

  const appRole = String(appMeta.role || '').trim().toLowerCase();
  const userRole = String(userMeta.role || user?.role || '').trim().toLowerCase();

  const assignedManagerName =
    String(appMeta.manager_name || userMeta.manager_name || '').trim() || null;

  if (appRole === 'admin' || appRole === 'supervisor') {
    return {
      role: 'admin',
      isAdmin: true,
      isManager: false,
      assignedManagerName: null,
      email
    };
  }

  if (appRole === 'manager') {
    return {
      role: 'manager',
      isAdmin: false,
      isManager: true,
      assignedManagerName,
      email
    };
  }

  // Fallback para sessões locais/legadas sem app_metadata.role definido
  if (userRole === 'admin' || userRole === 'supervisor') {
    return {
      role: 'admin',
      isAdmin: true,
      isManager: false,
      assignedManagerName: null,
      email
    };
  }

  return {
    role: 'manager',
    isAdmin: false,
    isManager: true,
    assignedManagerName,
    email
  };
}

async function getValidSupabaseJwt(forceRefresh = false): Promise<string | null> {
  try {
    if (forceRefresh) {
      const { data, error } = await supabase.auth.refreshSession();
      if (!error && data?.session?.access_token && data.session.access_token !== 'system_authenticated') {
        return data.session.access_token;
      }
      return null;
    }

    const { data } = await supabase.auth.getSession();
    const session = data?.session;
    if (session?.access_token && session.access_token !== 'system_authenticated') {
      const expiresAtMs = (session.expires_at || 0) * 1000;
      // Se o token já expirou ou expira em menos de 60s, renova automaticamente antes de chamar a função
      if (expiresAtMs > 0 && expiresAtMs - Date.now() < 60_000) {
        const refreshed = await supabase.auth.refreshSession().catch(() => null);
        const nextToken = refreshed?.data?.session?.access_token;
        if (nextToken && nextToken !== 'system_authenticated') {
          return nextToken;
        }
      }
      return session.access_token;
    }
  } catch {}
  return null;
}

async function postManageUsers(jwt: string, payload: Record<string, unknown>): Promise<{
  response: Response;
  parsed: any;
}> {
  let response: Response;
  try {
    response = await fetch(`${SUPABASE_URL}/functions/v1/manage-users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${jwt}`
      },
      body: JSON.stringify(payload)
    });
  } catch {
    throw new Error(
      'Não foi possível conectar à Edge Function manage-users no Supabase. Verifique sua conexão ou se a função já foi publicada.'
    );
  }

  const rawText = await response.text();
  let parsed: any = null;
  try {
    parsed = rawText ? JSON.parse(rawText) : null;
  } catch {
    parsed = null;
  }

  return { response, parsed };
}

async function invokeManageUsers<T = any>(payload: Record<string, unknown>): Promise<T> {
  const jwt = await getValidSupabaseJwt(false);
  if (!jwt) {
    throw new Error(
      'Sessão do Supabase Auth expirada ou encerrada. Clique em "Entrar novamente" para renovar seu acesso.'
    );
  }

  let { response, parsed } = await postManageUsers(jwt, payload);

  // Se o servidor retornar 401 (JWT expirado/desatualizado), tenta renovar a sessão 1 vez silenciosamente
  if (response.status === 401) {
    const freshJwt = await getValidSupabaseJwt(true);
    if (freshJwt && freshJwt !== jwt) {
      ({ response, parsed } = await postManageUsers(freshJwt, payload));
    }
  }

  if (response.status === 404) {
    throw new Error(
      'A Edge Function "manage-users" ainda não foi publicada no Supabase. Publique-a para ativar o cadastro automático.'
    );
  }

  if (!response.ok || (parsed && parsed.ok === false)) {
    const msg =
      parsed?.error ||
      parsed?.message ||
      `Erro na operação do Supabase (HTTP ${response.status}).`;
    throw new Error(msg);
  }

  return parsed as T;
}

export async function listManagedUsers(): Promise<ListManagedUsersResponse> {
  const data = await invokeManageUsers<ListManagedUsersResponse & { ok: boolean }>({
    action: 'list'
  });
  return {
    users: Array.isArray(data?.users) ? data.users : [],
    manager_portfolios: Array.isArray(data?.manager_portfolios) ? data.manager_portfolios : [],
    total_active_accounts: Number(data?.total_active_accounts) || 0
  };
}

export async function createManagedUser(input: CreateManagedUserInput): Promise<ManagedUser> {
  const data = await invokeManageUsers<{ ok: boolean; user: ManagedUser }>({
    action: 'create',
    ...input
  });
  return data.user;
}

export async function updateManagedUser(input: UpdateManagedUserInput): Promise<ManagedUser> {
  const data = await invokeManageUsers<{ ok: boolean; user: ManagedUser }>({
    action: 'update',
    ...input
  });
  return data.user;
}

export async function deleteManagedUser(userId: string): Promise<void> {
  await invokeManageUsers<{ ok: boolean; deleted_id: string }>({
    action: 'delete',
    user_id: userId
  });
}

/**
 * Herda com segurança o token Meta OAuth ativo da agência (conectado pelo supervisor)
 * para que gestores cadastrados carreguem suas contas sem precisar conectar o Facebook.
 */
export async function fetchWorkspaceMetaIntegration(): Promise<MetaIntegrationRecord | null> {
  try {
    const jwt = await getValidSupabaseJwt();
    if (!jwt) return null;

    const response = await fetch(`${SUPABASE_URL}/functions/v1/manage-users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${jwt}`
      },
      body: JSON.stringify({ action: 'get_workspace_meta_token' })
    });

    if (!response.ok) return null;
    const data = await response.json();
    if (!data?.ok || !data?.integration?.meta_access_token) return null;

    return {
      meta_access_token: data.integration.meta_access_token,
      token_source: data.integration.token_source || 'facebook_oauth',
      token_expires_at: data.integration.token_expires_at ?? null,
      fb_user_id: null,
      fb_user_name: null,
      fb_avatar_url: null,
      updated_at: data.integration.updated_at || new Date().toISOString()
    };
  } catch {
    return null;
  }
}

export function generateSecurePassword(length = 10): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%';
  const all = upper + lower + digits + symbols;

  const chars: string[] = [
    upper[Math.floor(Math.random() * upper.length)],
    lower[Math.floor(Math.random() * lower.length)],
    digits[Math.floor(Math.random() * digits.length)],
    symbols[Math.floor(Math.random() * symbols.length)]
  ];

  while (chars.length < length) {
    chars.push(all[Math.floor(Math.random() * all.length)]);
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
