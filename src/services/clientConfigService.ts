import { supabase } from '../lib/supabase';
import { ClientHealthConfig, PaymentModeOverride } from '../types/meta';
import { normalizeAccountId } from './metaDataEngine';
import {
  clearPrepayOverride,
  getPrepayOverrides,
  setPrepayOverride
} from './financeiroService';

export const DEFAULT_ALERT_DAYS_THRESHOLD = 3;
export const DEFAULT_META_CPS = 5; // CPS base padrão de R$ 5,00 por seguidor

const CLIENT_CONFIGS_STORAGE_KEY = 'dashtf_client_health_configs_v1';
const LEGACY_CPL_STORAGE_KEY = 'dashtf_account_settings_cache';
const CLIENT_CONFIGS_FRESH_TTL_MS = 60 * 1000; // 60s em memória + deduplicação de chamadas concorrentes

let inMemoryConfigsCache: Record<string, ClientHealthConfig> | null = null;
let lastSupabaseConfigsFetchAt = 0;
let inFlightConfigsPromise: Promise<Record<string, ClientHealthConfig>> | null = null;

export function invalidateClientConfigsFreshness(): void {
  lastSupabaseConfigsFetchAt = 0;
  inFlightConfigsPromise = null;
  lastDailySalesFetchAt = 0;
  lastDailyGoalsLeadsFetchAt = 0;
  inFlightGoalsLeadsPromise = null;
}

/**
 * Normaliza e valida URLs de Projetos/Chats no Claude (ou links externos válidos).
 */
export function normalizeClaudeProjectUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProtocol);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function createDefaultClientConfig(accountId: string): ClientHealthConfig {
  const normId = normalizeAccountId(accountId);
  return {
    account_id: normId,
    manager_name: null,
    goals_project_name: null,
    goals_synced_at: null,
    payment_mode: 'auto',
    meta_cpl: null,
    meta_cps: null,
    alert_days_threshold: DEFAULT_ALERT_DAYS_THRESHOLD,
    claude_project_url: null,
    last_sale_date: null,
    days_without_sale: null,
    monthly_consultas: null,
    sales_synced_at: null
  };
}

function readLocalConfigsMap(): Record<string, ClientHealthConfig> {
  try {
    const raw = localStorage.getItem(CLIENT_CONFIGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalConfigsMap(map: Record<string, ClientHealthConfig>): void {
  try {
    localStorage.setItem(CLIENT_CONFIGS_STORAGE_KEY, JSON.stringify(map));
  } catch (err) {
    console.warn('Falha ao salvar cache local de client_health_configs:', err);
  }
}

function readLegacyCplCache(): Record<string, number> {
  try {
    const raw = localStorage.getItem(LEGACY_CPL_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function syncLegacyCplCache(accountId: string, metaCpl: number | null): void {
  try {
    const legacy = readLegacyCplCache();
    if (metaCpl !== null && metaCpl > 0) {
      legacy[accountId] = metaCpl;
    } else {
      delete legacy[accountId];
    }
    localStorage.setItem(LEGACY_CPL_STORAGE_KEY, JSON.stringify(legacy));
  } catch {}
}

function sanitizePaymentMode(value?: string | null): PaymentModeOverride {
  if (value === 'prepay' || value === 'postpay' || value === 'auto') {
    return value;
  }
  return 'auto';
}

function sanitizeAlertDays(value?: number | string | null): number {
  const num = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  if (isNaN(num) || num <= 0) return DEFAULT_ALERT_DAYS_THRESHOLD;
  return Math.min(30, Math.max(1, parseFloat(num.toFixed(1))));
}

function sanitizePositiveNumber(value?: number | string | null): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : parseFloat(String(value).replace(',', '.'));
  if (isNaN(num) || num <= 0) return null;
  return parseFloat(num.toFixed(2));
}

function sanitizeNonNegativeInt(value?: number | string | null): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : parseInt(String(value), 10);
  if (isNaN(num) || num < 0) return null;
  return Math.floor(num);
}

function sanitizeIsoDate(value?: string | null): string | null {
  if (!value || typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

/**
 * Lê todas as configurações de clientes do cache local combinadas com overrides legados.
 */
export function getClientConfigsCacheSync(): Record<string, ClientHealthConfig> {
  const localMap = readLocalConfigsMap();
  const legacyCpl = readLegacyCplCache();
  const legacyPrepay = getPrepayOverrides();

  const merged: Record<string, ClientHealthConfig> = {};

  // 1. Copia configs já salvas no formato novo
  Object.entries(localMap).forEach(([rawKey, cfg]) => {
    const normId = normalizeAccountId(cfg?.account_id || rawKey);
    if (!normId) return;
    merged[normId] = {
      ...createDefaultClientConfig(normId),
      ...cfg,
      account_id: normId,
      payment_mode: sanitizePaymentMode(cfg?.payment_mode),
      meta_cpl: sanitizePositiveNumber(cfg?.meta_cpl),
      meta_cps: sanitizePositiveNumber(cfg?.meta_cps),
      alert_days_threshold: sanitizeAlertDays(cfg?.alert_days_threshold),
      claude_project_url: normalizeClaudeProjectUrl(cfg?.claude_project_url),
      last_sale_date: sanitizeIsoDate(cfg?.last_sale_date),
      days_without_sale: sanitizeNonNegativeInt(cfg?.days_without_sale),
      monthly_consultas: sanitizeNonNegativeInt(cfg?.monthly_consultas),
      sales_synced_at: cfg?.sales_synced_at || null
    };
  });

  // 2. Mescla metas de CPL legadas que ainda não estavam no formato novo
  Object.entries(legacyCpl).forEach(([rawKey, cplVal]) => {
    const normId = normalizeAccountId(rawKey);
    if (!normId) return;
    if (!merged[normId]) {
      merged[normId] = createDefaultClientConfig(normId);
    }
    if (merged[normId].meta_cpl === null && typeof cplVal === 'number' && cplVal > 0) {
      merged[normId].meta_cpl = cplVal;
    }
  });

  // 3. Mescla overrides manuais legados de pré-pago/pós-pago se ainda em 'auto'
  Object.entries(legacyPrepay).forEach(([rawKey, isPrepay]) => {
    const normId = normalizeAccountId(rawKey);
    if (!normId) return;
    if (!merged[normId]) {
      merged[normId] = createDefaultClientConfig(normId);
    }
    if (merged[normId].payment_mode === 'auto' && typeof isPrepay === 'boolean') {
      merged[normId].payment_mode = isPrepay ? 'prepay' : 'postpay';
    }
  });

  return merged;
}

/**
 * Busca síncrona rápida da configuração de uma conta específica.
 */
export function getClientConfigSync(accountId: string): ClientHealthConfig {
  const normId = normalizeAccountId(accountId);
  const all = getClientConfigsCacheSync();
  return all[normId] || createDefaultClientConfig(normId);
}

/**
 * Busca todas as configurações de saúde/projeto dos clientes no Supabase (`account_settings`),
 * com deduplicação de requisições concorrentes, cache em memória (60s) e degradação graciosa.
 */
export async function fetchAllClientConfigs(
  force = false
): Promise<Record<string, ClientHealthConfig>> {
  const now = Date.now();
  if (!force && inMemoryConfigsCache && now - lastSupabaseConfigsFetchAt < CLIENT_CONFIGS_FRESH_TTL_MS) {
    return inMemoryConfigsCache;
  }

  if (!force && inFlightConfigsPromise) {
    return inFlightConfigsPromise;
  }

  const runFetch = async (): Promise<Record<string, ClientHealthConfig>> => {
    const merged = getClientConfigsCacheSync();

    try {
      const { data, error } = await supabase
        .from('account_settings')
        .select(
          'account_id, display_name, bm_id, bm_name, manager_name, goals_project_name, goals_synced_at, payment_mode, meta_cpl, meta_cps, alert_days_threshold, claude_project_url, last_sale_date, days_without_sale, monthly_consultas, sales_synced_at, updated_at'
        );

      if (!error && Array.isArray(data)) {
        data.forEach((row: any) => {
          const normId = normalizeAccountId(row.account_id);
          if (!normId) return;
          const base = merged[normId] || createDefaultClientConfig(normId);
          merged[normId] = {
            ...base,
            account_id: normId,
            display_name: row.display_name || base.display_name,
            bm_id: row.bm_id || base.bm_id,
            bm_name: row.bm_name || base.bm_name,
            manager_name:
              row.manager_name !== undefined ? row.manager_name?.trim() || null : base.manager_name ?? null,
            goals_project_name:
              row.goals_project_name !== undefined
                ? row.goals_project_name?.trim() || null
                : base.goals_project_name ?? null,
            goals_synced_at: row.goals_synced_at || base.goals_synced_at || null,
            payment_mode: row.payment_mode ? sanitizePaymentMode(row.payment_mode) : base.payment_mode,
            meta_cpl: row.meta_cpl !== null && row.meta_cpl !== undefined ? sanitizePositiveNumber(row.meta_cpl) : base.meta_cpl,
            meta_cps: row.meta_cps !== null && row.meta_cps !== undefined ? sanitizePositiveNumber(row.meta_cps) : base.meta_cps,
            alert_days_threshold:
              row.alert_days_threshold !== null && row.alert_days_threshold !== undefined
                ? sanitizeAlertDays(row.alert_days_threshold)
                : base.alert_days_threshold,
            claude_project_url:
              row.claude_project_url !== undefined
                ? normalizeClaudeProjectUrl(row.claude_project_url)
                : base.claude_project_url,
            last_sale_date:
              row.last_sale_date !== undefined ? sanitizeIsoDate(row.last_sale_date) : base.last_sale_date ?? null,
            days_without_sale:
              row.days_without_sale !== undefined
                ? sanitizeNonNegativeInt(row.days_without_sale)
                : base.days_without_sale ?? null,
            monthly_consultas:
              row.monthly_consultas !== undefined
                ? sanitizeNonNegativeInt(row.monthly_consultas)
                : base.monthly_consultas ?? null,
            sales_synced_at:
              row.sales_synced_at !== undefined ? row.sales_synced_at || null : base.sales_synced_at ?? null,
            updated_at: row.updated_at || base.updated_at
          };
        });
        writeLocalConfigsMap(merged);
        inMemoryConfigsCache = merged;
        lastSupabaseConfigsFetchAt = Date.now();
        return merged;
      }

      // Fallback se a tabela ainda não tiver as colunas novas (last_sale_date / days_without_sale / manager_name)
      if (error) {
        const errMsg = `${error.code || ''} ${error.message || ''}`;
        if (errMsg.includes('42703') || errMsg.includes('PGRST204') || errMsg.toLowerCase().includes('column')) {
          const prevWithMgrRes = await supabase
            .from('account_settings')
            .select(
              'account_id, display_name, bm_id, bm_name, manager_name, goals_project_name, goals_synced_at, payment_mode, meta_cpl, meta_cps, alert_days_threshold, claude_project_url, updated_at'
            );

          if (!prevWithMgrRes.error && Array.isArray(prevWithMgrRes.data)) {
            prevWithMgrRes.data.forEach((row: any) => {
              const normId = normalizeAccountId(row.account_id);
              if (!normId) return;
              const base = merged[normId] || createDefaultClientConfig(normId);
              merged[normId] = {
                ...base,
                account_id: normId,
                display_name: row.display_name || base.display_name,
                bm_id: row.bm_id || base.bm_id,
                bm_name: row.bm_name || base.bm_name,
                manager_name:
                  row.manager_name !== undefined ? row.manager_name?.trim() || null : base.manager_name ?? null,
                goals_project_name:
                  row.goals_project_name !== undefined
                    ? row.goals_project_name?.trim() || null
                    : base.goals_project_name ?? null,
                goals_synced_at: row.goals_synced_at || base.goals_synced_at || null,
                payment_mode: row.payment_mode ? sanitizePaymentMode(row.payment_mode) : base.payment_mode,
                meta_cpl: row.meta_cpl !== null && row.meta_cpl !== undefined ? sanitizePositiveNumber(row.meta_cpl) : base.meta_cpl,
                meta_cps: row.meta_cps !== null && row.meta_cps !== undefined ? sanitizePositiveNumber(row.meta_cps) : base.meta_cps,
                alert_days_threshold:
                  row.alert_days_threshold !== null && row.alert_days_threshold !== undefined
                    ? sanitizeAlertDays(row.alert_days_threshold)
                    : base.alert_days_threshold,
                claude_project_url:
                  row.claude_project_url !== undefined
                    ? normalizeClaudeProjectUrl(row.claude_project_url)
                    : base.claude_project_url,
                updated_at: row.updated_at || base.updated_at
              };
            });
            writeLocalConfigsMap(merged);
            inMemoryConfigsCache = merged;
            lastSupabaseConfigsFetchAt = Date.now();
            return merged;
          }

          const prevSchemaRes = await supabase
            .from('account_settings')
            .select(
              'account_id, display_name, bm_id, bm_name, payment_mode, meta_cpl, meta_cps, alert_days_threshold, claude_project_url, updated_at'
            );

          if (!prevSchemaRes.error && Array.isArray(prevSchemaRes.data)) {
            prevSchemaRes.data.forEach((row: any) => {
              const normId = normalizeAccountId(row.account_id);
              if (!normId) return;
              const base = merged[normId] || createDefaultClientConfig(normId);
              merged[normId] = {
                ...base,
                account_id: normId,
                display_name: row.display_name || base.display_name,
                bm_id: row.bm_id || base.bm_id,
                bm_name: row.bm_name || base.bm_name,
                payment_mode: row.payment_mode ? sanitizePaymentMode(row.payment_mode) : base.payment_mode,
                meta_cpl: row.meta_cpl !== null && row.meta_cpl !== undefined ? sanitizePositiveNumber(row.meta_cpl) : base.meta_cpl,
                meta_cps: row.meta_cps !== null && row.meta_cps !== undefined ? sanitizePositiveNumber(row.meta_cps) : base.meta_cps,
                alert_days_threshold:
                  row.alert_days_threshold !== null && row.alert_days_threshold !== undefined
                    ? sanitizeAlertDays(row.alert_days_threshold)
                    : base.alert_days_threshold,
                claude_project_url:
                  row.claude_project_url !== undefined
                    ? normalizeClaudeProjectUrl(row.claude_project_url)
                    : base.claude_project_url,
                updated_at: row.updated_at || base.updated_at
              };
            });
            writeLocalConfigsMap(merged);
            inMemoryConfigsCache = merged;
            lastSupabaseConfigsFetchAt = Date.now();
            return merged;
          }

          const legacyRes = await supabase
            .from('account_settings')
            .select('account_id, meta_cpl, updated_at');

          if (!legacyRes.error && Array.isArray(legacyRes.data)) {
            legacyRes.data.forEach((row: any) => {
              const normId = normalizeAccountId(row.account_id);
              if (!normId) return;
              const base = merged[normId] || createDefaultClientConfig(normId);
              const cpl = sanitizePositiveNumber(row.meta_cpl);
              merged[normId] = {
                ...base,
                meta_cpl: cpl !== null ? cpl : base.meta_cpl,
                updated_at: row.updated_at || base.updated_at
              };
            });
            writeLocalConfigsMap(merged);
            inMemoryConfigsCache = merged;
            lastSupabaseConfigsFetchAt = Date.now();
          }
        } else {
          console.warn('Supabase account_settings indisponível (usando cache local):', error.message);
        }
      }
    } catch (err: any) {
      console.warn('Exceção ao carregar client_health_configs (usando cache local):', err?.message || err);
    }

    inMemoryConfigsCache = merged;
    lastSupabaseConfigsFetchAt = Date.now();
    return merged;
  };

  inFlightConfigsPromise = runFetch().finally(() => {
    inFlightConfigsPromise = null;
  });

  return inFlightConfigsPromise;
}

/**
 * Salva/atualiza a configuração de um projeto/cliente (apelido, BM, pagamento, metas, alerta e URL do Claude).
 * Atualiza otimisticamente o cache local e sincroniza com Supabase + módulos legados.
 */
export async function upsertClientConfig(
  accountId: string,
  partial: Partial<ClientHealthConfig>
): Promise<ClientHealthConfig> {
  const normId = normalizeAccountId(accountId);
  const all = getClientConfigsCacheSync();
  const current = all[normId] || createDefaultClientConfig(normId);
  const now = new Date().toISOString();

  const nextPaymentMode =
    partial.payment_mode !== undefined
      ? sanitizePaymentMode(partial.payment_mode)
      : current.payment_mode;

  const updated: ClientHealthConfig = {
    ...current,
    ...partial,
    account_id: normId,
    display_name:
      partial.display_name !== undefined
        ? partial.display_name?.trim() || undefined
        : current.display_name,
    bm_id: partial.bm_id !== undefined ? partial.bm_id?.trim() || undefined : current.bm_id,
    bm_name: partial.bm_name !== undefined ? partial.bm_name?.trim() || undefined : current.bm_name,
    manager_name:
      partial.manager_name !== undefined
        ? partial.manager_name?.trim() || null
        : current.manager_name ?? null,
    goals_project_name:
      partial.goals_project_name !== undefined
        ? partial.goals_project_name?.trim() || null
        : current.goals_project_name ?? null,
    goals_synced_at:
      partial.goals_synced_at !== undefined
        ? partial.goals_synced_at || null
        : current.goals_synced_at ?? null,
    payment_mode: nextPaymentMode,
    meta_cpl:
      partial.meta_cpl !== undefined ? sanitizePositiveNumber(partial.meta_cpl) : current.meta_cpl,
    meta_cps:
      partial.meta_cps !== undefined ? sanitizePositiveNumber(partial.meta_cps) : current.meta_cps,
    alert_days_threshold:
      partial.alert_days_threshold !== undefined
        ? sanitizeAlertDays(partial.alert_days_threshold)
        : current.alert_days_threshold,
    claude_project_url:
      partial.claude_project_url !== undefined
        ? normalizeClaudeProjectUrl(partial.claude_project_url)
        : current.claude_project_url,
    updated_at: now
  };

  // 1. Atualização otimista no cache local e em memória
  all[normId] = updated;
  writeLocalConfigsMap(all);
  inMemoryConfigsCache = all;
  lastSupabaseConfigsFetchAt = Date.now();

  // 2. Mantém retrocompatibilidade com caches legados de CPL e overrides Pré-pago/Pós-pago
  if (partial.meta_cpl !== undefined) {
    syncLegacyCplCache(normId, updated.meta_cpl);
  }
  if (partial.payment_mode !== undefined) {
    if (nextPaymentMode === 'prepay') {
      setPrepayOverride(normId, true);
    } else if (nextPaymentMode === 'postpay') {
      setPrepayOverride(normId, false);
    } else {
      clearPrepayOverride(normId);
    }
  }

  // 3. Upsert resiliente no Supabase (com fallback para schema legado se colunas novas ainda não existirem)
  try {
    const fullPayload = {
      account_id: normId,
      display_name: updated.display_name ?? null,
      bm_id: updated.bm_id ?? null,
      bm_name: updated.bm_name ?? null,
      manager_name: updated.manager_name ?? null,
      goals_project_name: updated.goals_project_name ?? null,
      goals_synced_at: updated.goals_synced_at ?? null,
      payment_mode: updated.payment_mode,
      meta_cpl: updated.meta_cpl,
      meta_cps: updated.meta_cps,
      alert_days_threshold: updated.alert_days_threshold,
      claude_project_url: updated.claude_project_url,
      updated_at: now
    };

    const { error } = await supabase
      .from('account_settings')
      .upsert(fullPayload, { onConflict: 'account_id' });

    if (error) {
      const errMsg = `${error.code || ''} ${error.message || ''}`;
      if (errMsg.includes('42703') || errMsg.includes('PGRST204') || errMsg.toLowerCase().includes('column')) {
        // Fallback 1: tabela com colunas da etapa 1 (sem manager_name/goals_*)
        const prevSchemaRes = await supabase
          .from('account_settings')
          .upsert(
            {
              account_id: normId,
              display_name: updated.display_name ?? null,
              bm_id: updated.bm_id ?? null,
              bm_name: updated.bm_name ?? null,
              payment_mode: updated.payment_mode,
              meta_cpl: updated.meta_cpl,
              meta_cps: updated.meta_cps,
              alert_days_threshold: updated.alert_days_threshold,
              claude_project_url: updated.claude_project_url,
              updated_at: now
            },
            { onConflict: 'account_id' }
          );

        if (prevSchemaRes.error && updated.meta_cpl !== null) {
          await supabase
            .from('account_settings')
            .upsert(
              {
                account_id: normId,
                meta_cpl: updated.meta_cpl,
                updated_at: now
              },
              { onConflict: 'account_id' }
            );
        }
      } else {
        console.warn(`Aviso ao salvar config do cliente ${normId} no Supabase (mantido localmente):`, error.message);
      }
    }
  } catch (err: any) {
    console.warn(`Erro de rede ao salvar config do cliente ${normId} no Supabase:`, err?.message || err);
  }

  return updated;
}

/**
 * Atualização em lote de múltiplos clientes (útil na importação ou configuração rápida).
 */
export async function bulkUpsertClientConfigs(
  items: Array<Partial<ClientHealthConfig> & { account_id: string }>
): Promise<void> {
  for (const item of items) {
    if (!item.account_id) continue;
    await upsertClientConfig(item.account_id, item);
  }
}

export interface DailySaleRecord {
  sale_date: string;
  consultas: number;
  revenue: number;
  leads?: number | null;
}

/**
 * Baseline auditado dia a dia no Goals (Dashboard > Visão Geral > Funil de Vendas por SDR → TOTAL Leads).
 * Sobrescrito automaticamente por valores mais recentes vindos de `public.goals_daily_sales.leads` no Supabase.
 */
const VERIFIED_GOALS_LEADS_BASELINE: Record<string, Record<string, number>> = {
  // Dra. Samara Pighinelli (SDR: Brena Kelly) — auditado dia a dia em 15/12/2026
  '7836217066507712': {
    '2026-11-16': 42,
    '2026-11-17': 21,
    '2026-11-18': 30,
    '2026-11-19': 25,
    '2026-11-20': 24,
    '2026-11-21': 34,
    '2026-11-22': 31,
    '2026-11-23': 37,
    '2026-11-24': 32,
    '2026-11-25': 27,
    '2026-11-26': 35,
    '2026-11-27': 42,
    '2026-11-28': 25,
    '2026-11-29': 18,
    '2026-11-30': 30,
    '2026-12-01': 76,
    '2026-12-02': 52,
    '2026-12-03': 66,
    '2026-12-04': 51,
    '2026-12-05': 52,
    '2026-12-06': 45,
    '2026-12-07': 27,
    '2026-12-08': 40,
    '2026-12-09': 24,
    '2026-12-10': 23,
    '2026-12-11': 17,
    '2026-12-12': 25,
    '2026-12-13': 21,
    '2026-12-14': 23,
    '2026-12-15': 0
  }
};

function cloneVerifiedGoalsLeadsBaseline(): Record<string, Record<string, number>> {
  const copy: Record<string, Record<string, number>> = {};
  Object.entries(VERIFIED_GOALS_LEADS_BASELINE).forEach(([accId, days]) => {
    copy[accId] = { ...days };
  });
  return copy;
}

let inMemoryDailySalesMap: Record<string, DailySaleRecord[]> | null = null;
let lastDailySalesFetchAt = 0;

let inMemoryDailyGoalsLeadsMap: Record<string, Record<string, number>> | null = null;
let lastDailyGoalsLeadsFetchAt = 0;
let inFlightGoalsLeadsPromise: Promise<Record<string, Record<string, number>>> | null = null;

/**
 * Busca o histórico dia a dia de vendas/consultas do mês atual (`public.goals_daily_sales`)
 * extraído exclusivamente da aba Vendas do Dia do Goals (degrada graciosamente se a tabela ainda não existir).
 */
export async function fetchMonthlyDailySalesMap(
  force = false
): Promise<Record<string, DailySaleRecord[]>> {
  const now = Date.now();
  if (!force && inMemoryDailySalesMap && now - lastDailySalesFetchAt < CLIENT_CONFIGS_FRESH_TTL_MS) {
    return inMemoryDailySalesMap;
  }

  const todayBr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
  const monthStart = `${todayBr.slice(0, 7)}-01`;

  try {
    const { data, error } = await supabase
      .from('goals_daily_sales')
      .select('account_id, sale_date, consultas, revenue')
      .gte('sale_date', monthStart)
      .order('sale_date', { ascending: true });

    if (!error && Array.isArray(data)) {
      const grouped: Record<string, DailySaleRecord[]> = {};
      data.forEach((row: any) => {
        const normId = normalizeAccountId(row.account_id);
        if (!normId || !row.sale_date) return;
        if (!grouped[normId]) grouped[normId] = [];
        grouped[normId].push({
          sale_date: String(row.sale_date).slice(0, 10),
          consultas: Number(row.consultas) || 0,
          revenue: Number(row.revenue) || 0
        });
      });
      inMemoryDailySalesMap = grouped;
      lastDailySalesFetchAt = Date.now();
      return grouped;
    }
  } catch {
    // Tabela ainda não criada no Supabase — degrada silenciosamente
  }

  return inMemoryDailySalesMap || {};
}

/**
 * Busca os leads reais dia a dia vindos do Goals (`public.goals_daily_sales.leads`),
 * cobrindo os últimos 60 dias e mesclando com os dados auditados como fallback resiliente.
 * Retorna `{ [normalizedAccountId]: { 'YYYY-MM-DD': leadsCount } }`.
 */
export async function fetchDailyGoalsLeadsMap(
  force = false
): Promise<Record<string, Record<string, number>>> {
  const now = Date.now();
  if (
    !force &&
    inMemoryDailyGoalsLeadsMap &&
    now - lastDailyGoalsLeadsFetchAt < CLIENT_CONFIGS_FRESH_TTL_MS
  ) {
    return inMemoryDailyGoalsLeadsMap;
  }

  if (!force && inFlightGoalsLeadsPromise) {
    return inFlightGoalsLeadsPromise;
  }

  const runFetch = async (): Promise<Record<string, Record<string, number>>> => {
    const merged = cloneVerifiedGoalsLeadsBaseline();

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - 62);
    const sinceIso = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(startDate);

    try {
      const { data, error } = await supabase
        .from('goals_daily_sales')
        .select('account_id, sale_date, leads')
        .gte('sale_date', sinceIso)
        .not('leads', 'is', null)
        .order('sale_date', { ascending: true })
        .limit(5000);

      if (!error && Array.isArray(data)) {
        data.forEach((row: any) => {
          const normId = normalizeAccountId(row.account_id);
          const dateStr = row.sale_date ? String(row.sale_date).slice(0, 10) : '';
          const leadsNum =
            row.leads !== null && row.leads !== undefined ? Math.max(0, Math.round(Number(row.leads))) : NaN;
          if (!normId || !dateStr || isNaN(leadsNum)) return;
          if (!merged[normId]) merged[normId] = {};
          merged[normId][dateStr] = leadsNum;
        });
      }
    } catch {
      // Coluna `leads` ou tabela ainda não migrada no Supabase — mantém baseline verificado
    }

    inMemoryDailyGoalsLeadsMap = merged;
    lastDailyGoalsLeadsFetchAt = Date.now();
    return merged;
  };

  inFlightGoalsLeadsPromise = runFetch().finally(() => {
    inFlightGoalsLeadsPromise = null;
  });

  return inFlightGoalsLeadsPromise;
}
