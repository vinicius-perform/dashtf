import { supabase } from '../lib/supabase';

export const META_OAUTH_SCOPES = ['ads_read', 'business_management'];
const GRAPH_DIALOG_VERSION = 'v19.0';
const APP_ID_STORAGE_KEY = 'dashtf_meta_oauth_app_id';
const OAUTH_STATE_KEY = 'dashtf_meta_oauth_state';
const OAUTH_RETURN_TAB_KEY = 'dashtf_meta_oauth_return_tab';

export interface MetaOAuthExchangeResult {
  access_token: string;
  token_type: string;
  expires_in: number;
  expires_at: string;
  token_source: 'facebook_oauth';
  fb_user?: {
    id: string;
    name: string;
    avatar_url?: string;
  } | null;
  granted_permissions?: string[];
}

export interface MetaOAuthServerStatus {
  reachable: boolean;
  configured: boolean;
  has_app_id: boolean;
  has_app_secret: boolean;
  app_id: string | null;
  error?: string;
}

export interface TokenExpirationInfo {
  status: 'VALID' | 'EXPIRING_SOON' | 'EXPIRED' | 'NEVER';
  daysRemaining: number | null;
  label: string;
}

/**
 * URI canônica de redirecionamento OAuth (sempre a origem atual + "/").
 * Deve estar cadastrada em "URIs de redirecionamento OAuth válidos" no App da Meta.
 */
export function getOAuthRedirectUri(): string {
  return `${window.location.origin}/`;
}

export function getSavedMetaAppId(): string {
  try {
    const local = localStorage.getItem(APP_ID_STORAGE_KEY)?.trim();
    if (local) return local;
  } catch {}
  const envId = (import.meta.env.VITE_META_APP_ID || '').trim();
  return envId;
}

export function saveMetaAppId(appId: string): void {
  try {
    const clean = appId.replace(/\D/g, '').trim();
    if (clean) {
      localStorage.setItem(APP_ID_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(APP_ID_STORAGE_KEY);
    }
  } catch {}
}

/**
 * Consulta o status da Supabase Edge Function `meta-oauth-exchange`
 * (verifica se META_APP_ID e META_APP_SECRET estão configurados no servidor).
 */
export async function checkMetaOAuthServerStatus(): Promise<MetaOAuthServerStatus> {
  try {
    const { data, error } = await supabase.functions.invoke('meta-oauth-exchange', {
      body: { action: 'status' }
    });

    if (error) {
      return {
        reachable: false,
        configured: false,
        has_app_id: false,
        has_app_secret: false,
        app_id: null,
        error: error.message
      };
    }

    if (data?.app_id && !getSavedMetaAppId()) {
      saveMetaAppId(String(data.app_id));
    }

    return {
      reachable: true,
      configured: Boolean(data?.configured),
      has_app_id: Boolean(data?.has_app_id),
      has_app_secret: Boolean(data?.has_app_secret),
      app_id: data?.app_id || null
    };
  } catch (err: any) {
    return {
      reachable: false,
      configured: false,
      has_app_id: false,
      has_app_secret: false,
      app_id: null,
      error: err?.message || 'Edge Function indisponível'
    };
  }
}

function generateRandomState(): string {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);
  return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Redireciona o usuário para o Login Oficial do Facebook solicitando acesso
 * a todas as BMs e Contas de Anúncios do perfil pessoal (`ads_read`, `business_management`).
 */
export function startFacebookOAuthLogin(appIdOverride?: string): { ok: boolean; error?: string } {
  const appId = (appIdOverride || getSavedMetaAppId()).replace(/\D/g, '').trim();
  if (!appId) {
    return {
      ok: false,
      error: 'Informe o App ID da Meta (developers.facebook.com) antes de conectar com o Facebook.'
    };
  }

  saveMetaAppId(appId);
  const state = generateRandomState();
  try {
    sessionStorage.setItem(OAUTH_STATE_KEY, state);
    sessionStorage.setItem(OAUTH_RETURN_TAB_KEY, 'integracoes');
  } catch {}

  const redirectUri = getOAuthRedirectUri();
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    state,
    scope: META_OAUTH_SCOPES.join(','),
    response_type: 'code',
    auth_type: 'rerequest'
  });

  window.location.href = `https://www.facebook.com/${GRAPH_DIALOG_VERSION}/dialog/oauth?${params.toString()}`;
  return { ok: true };
}

/**
 * Lê e limpa o callback OAuth da URL (?code=...&state=... ou ?error=...).
 */
export function consumeOAuthCallbackFromUrl():
  | { type: 'none' }
  | { type: 'code'; code: string; returnTab: string }
  | { type: 'error'; message: string; returnTab: string } {
  const searchParams = new URLSearchParams(window.location.search);
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  const errorParam = searchParams.get('error');
  const errorDesc = searchParams.get('error_description') || searchParams.get('error_message');

  if (!code && !errorParam) {
    return { type: 'none' };
  }

  let expectedState: string | null = null;
  let returnTab = 'integracoes';
  try {
    expectedState = sessionStorage.getItem(OAUTH_STATE_KEY);
    returnTab = sessionStorage.getItem(OAUTH_RETURN_TAB_KEY) || 'integracoes';
    sessionStorage.removeItem(OAUTH_STATE_KEY);
    sessionStorage.removeItem(OAUTH_RETURN_TAB_KEY);
  } catch {}

  // Limpa parâmetros OAuth sensíveis da barra de endereço imediatamente
  const cleanUrl = window.location.pathname || '/';
  window.history.replaceState({}, '', cleanUrl);

  if (errorParam) {
    const cancelled = errorParam === 'access_denied';
    return {
      type: 'error',
      message: cancelled
        ? 'Login com Facebook cancelado antes de conceder as permissões.'
        : errorDesc || `Erro retornado pelo Facebook (${errorParam}).`,
      returnTab
    };
  }

  if (expectedState && state && expectedState !== state) {
    return {
      type: 'error',
      message: 'Falha de validação de segurança (state OAuth divergente). Tente conectar novamente.',
      returnTab
    };
  }

  if (code) {
    return { type: 'code', code, returnTab };
  }

  return { type: 'none' };
}

/**
 * Envia o `code` OAuth para a Edge Function segura no Supabase, que troca por
 * um Long-Lived User Token (~60 dias) sem expor o App Secret no navegador.
 */
export async function exchangeMetaOAuthCode(
  code: string,
  appIdOverride?: string
): Promise<MetaOAuthExchangeResult> {
  const appId = (appIdOverride || getSavedMetaAppId()).replace(/\D/g, '').trim() || undefined;
  const redirectUri = getOAuthRedirectUri();

  const { data, error } = await supabase.functions.invoke('meta-oauth-exchange', {
    body: {
      code,
      redirect_uri: redirectUri,
      app_id: appId
    }
  });

  if (error) {
    let detail = error.message;
    try {
      const ctxBody = await (error as any)?.context?.json?.();
      if (ctxBody?.error) detail = ctxBody.error;
    } catch {}
    throw new Error(detail || 'Falha ao comunicar com a Edge Function meta-oauth-exchange.');
  }

  if (!data?.access_token) {
    throw new Error(data?.error || 'A Meta não retornou um token de acesso válido.');
  }

  return data as MetaOAuthExchangeResult;
}

/**
 * Calcula quantos dias faltam para o token OAuth de 60 dias vencer.
 */
export function getTokenExpirationInfo(
  expiresAt?: string | null,
  tokenSource?: 'facebook_oauth' | 'manual_token' | 'system_user'
): TokenExpirationInfo {
  if (!expiresAt) {
    return {
      status: 'NEVER',
      daysRemaining: null,
      label: tokenSource === 'facebook_oauth' ? 'Conectado via Facebook' : 'Token manual / System User'
    };
  }

  const expMs = new Date(expiresAt).getTime();
  if (isNaN(expMs)) {
    return { status: 'NEVER', daysRemaining: null, label: 'Token ativo' };
  }

  const diffMs = expMs - Date.now();
  const days = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

  if (diffMs <= 0) {
    return {
      status: 'EXPIRED',
      daysRemaining: 0,
      label: 'Token expirado — reconectar Facebook'
    };
  }

  if (days <= 7) {
    return {
      status: 'EXPIRING_SOON',
      daysRemaining: days,
      label: `Expira em ${days} dia${days === 1 ? '' : 's'}`
    };
  }

  return {
    status: 'VALID',
    daysRemaining: days,
    label: `Válido por ${days} dias`
  };
}
