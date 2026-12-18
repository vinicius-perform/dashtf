import { supabase } from '../lib/supabase';
import {
  ClientHealthConfig,
  GoalsInvestmentSnapshot,
  PaymentModeOverride
} from '../types/meta';
import { normalizeAccountId } from './metaCore';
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
  lastGoalsDailyBundleFetchAt = 0;
  inFlightGoalsDailyBundlePromise = null;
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
    sales_synced_at: null,
    investment_health: null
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

function sanitizeInvestmentSnapshot(value?: any): GoalsInvestmentSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  if (!value.month_key || typeof value.investment_actual !== 'number') return null;
  return value as GoalsInvestmentSnapshot;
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
      sales_synced_at: cfg?.sales_synced_at || null,
      investment_health: sanitizeInvestmentSnapshot(cfg?.investment_health)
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
      let queryRes = await supabase
        .from('account_settings')
        .select(
          'account_id, display_name, bm_id, bm_name, manager_name, goals_project_name, goals_synced_at, payment_mode, meta_cpl, meta_cps, alert_days_threshold, claude_project_url, last_sale_date, days_without_sale, monthly_consultas, sales_synced_at, investment_health, updated_at'
        );

      // Se a coluna `investment_health` ainda não foi criada no Supabase, consulta as colunas base normalmente
      if (queryRes.error) {
        const msg = `${queryRes.error.code || ''} ${queryRes.error.message || ''}`;
        if (
          msg.includes('investment_health') ||
          msg.includes('42703') ||
          msg.includes('PGRST204')
        ) {
          queryRes = await supabase
            .from('account_settings')
            .select(
              'account_id, display_name, bm_id, bm_name, manager_name, goals_project_name, goals_synced_at, payment_mode, meta_cpl, meta_cps, alert_days_threshold, claude_project_url, last_sale_date, days_without_sale, monthly_consultas, sales_synced_at, updated_at'
            );
        }
      }

      const { data, error } = queryRes;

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
            investment_health:
              row.investment_health !== undefined
                ? sanitizeInvestmentSnapshot(row.investment_health)
                : base.investment_health ?? null,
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

interface GoalsDailyBundle {
  salesByAccount: Record<string, DailySaleRecord[]>;
  leadsByAccount: Record<string, Record<string, number>>;
  savedAt: number;
}

const GOALS_DAILY_STORAGE_KEY = 'dashtf_goals_daily_bundle_v1';
const GOALS_DAILY_FRESH_TTL_MS = 5 * 60 * 1000; // 5 min fresh TTL (botão Atualizar limpa imediatamente)

let inMemoryGoalsDailyBundle: GoalsDailyBundle | null = null;
let lastGoalsDailyBundleFetchAt = 0;
let inFlightGoalsDailyBundlePromise: Promise<GoalsDailyBundle> | null = null;

function readLocalGoalsDailyBundle(): GoalsDailyBundle | null {
  try {
    const raw = localStorage.getItem(GOALS_DAILY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GoalsDailyBundle;
    if (
      parsed &&
      typeof parsed.salesByAccount === 'object' &&
      typeof parsed.leadsByAccount === 'object'
    ) {
      return parsed;
    }
  } catch {}
  return null;
}

function writeLocalGoalsDailyBundle(bundle: GoalsDailyBundle): void {
  try {
    localStorage.setItem(GOALS_DAILY_STORAGE_KEY, JSON.stringify(bundle));
  } catch {}
}

/**
 * Hidratação síncrona (0ms) do histórico mensal de vendas do Goals a partir do cache local.
 */
export function getMonthlyDailySalesCacheSync(): Record<string, DailySaleRecord[]> {
  if (inMemoryGoalsDailyBundle) return inMemoryGoalsDailyBundle.salesByAccount;
  const local = readLocalGoalsDailyBundle();
  if (local) {
    inMemoryGoalsDailyBundle = local;
    return local.salesByAccount;
  }
  return {};
}

/**
 * Consulta UNIFICADA e paginada em `public.goals_daily_sales` (últimos 62 dias) que alimenta
 * simultaneamente `Vendas do Dia` (mês atual) e `Leads reais do Funil SDR` (62 dias),
 * eliminando consultas duplicadas à mesma tabela no boot da Torre de Controle.
 */
async function fetchGoalsDailyBundle(force = false): Promise<GoalsDailyBundle> {
  const now = Date.now();
  if (!force) {
    if (
      inMemoryGoalsDailyBundle &&
      now - lastGoalsDailyBundleFetchAt < GOALS_DAILY_FRESH_TTL_MS
    ) {
      return inMemoryGoalsDailyBundle;
    }
    if (!inMemoryGoalsDailyBundle) {
      const local = readLocalGoalsDailyBundle();
      if (local) {
        inMemoryGoalsDailyBundle = local;
        if (now - local.savedAt < GOALS_DAILY_FRESH_TTL_MS) {
          lastGoalsDailyBundleFetchAt = local.savedAt;
          return local;
        }
      }
    }
    if (inFlightGoalsDailyBundlePromise) {
      return inFlightGoalsDailyBundlePromise;
    }
  }

  const runFetch = async (): Promise<GoalsDailyBundle> => {
    const todayBr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
    const monthStart = `${todayBr.slice(0, 7)}-01`;

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - 62);
    const sinceIso = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(startDate);

    const salesByAccount: Record<string, DailySaleRecord[]> = {};
    const leadsByAccount: Record<string, Record<string, number>> = {};

    try {
      const pageSize = 1000;
      let offset = 0;
      let loadedAny = false;
      let selectWithoutLeads = false;

      while (offset < 15000) {
        const cols = selectWithoutLeads
          ? 'account_id, sale_date, consultas, revenue'
          : 'account_id, sale_date, consultas, revenue, leads';

        const { data, error } = await supabase
          .from('goals_daily_sales')
          .select(cols)
          .gte('sale_date', sinceIso)
          .order('sale_date', { ascending: false })
          .order('account_id', { ascending: true })
          .range(offset, offset + pageSize - 1);

        if (error) {
          const errMsg = `${error.code || ''} ${error.message || ''}`;
          if (
            !selectWithoutLeads &&
            (errMsg.includes('42703') || errMsg.includes('PGRST204') || errMsg.includes('leads'))
          ) {
            selectWithoutLeads = true;
            continue;
          }
          break;
        }

        if (!Array.isArray(data)) break;
        loadedAny = true;

        data.forEach((row: any) => {
          const normId = normalizeAccountId(row.account_id);
          const dateStr = row.sale_date ? String(row.sale_date).slice(0, 10) : '';
          if (!normId || !dateStr) return;

          if (dateStr >= monthStart) {
            if (!salesByAccount[normId]) salesByAccount[normId] = [];
            salesByAccount[normId].push({
              sale_date: dateStr,
              consultas: Number(row.consultas) || 0,
              revenue: Number(row.revenue) || 0
            });
          }

          if (row.leads !== null && row.leads !== undefined) {
            const leadsNum = Math.max(0, Math.round(Number(row.leads)));
            if (!isNaN(leadsNum)) {
              if (!leadsByAccount[normId]) leadsByAccount[normId] = {};
              leadsByAccount[normId][dateStr] = leadsNum;
            }
          }
        });

        if (data.length < pageSize) break;
        offset += pageSize;
      }

      if (loadedAny) {
        // Mantém salesByAccount ordenado cronologicamente por data para tooltips limpos
        Object.values(salesByAccount).forEach(list => {
          list.sort((a, b) => a.sale_date.localeCompare(b.sale_date));
        });

        const bundle: GoalsDailyBundle = {
          salesByAccount,
          leadsByAccount,
          savedAt: Date.now()
        };
        inMemoryGoalsDailyBundle = bundle;
        lastGoalsDailyBundleFetchAt = bundle.savedAt;
        writeLocalGoalsDailyBundle(bundle);
        return bundle;
      }
    } catch {
      // Tabela indisponível — degrada silenciosamente
    }

    return (
      inMemoryGoalsDailyBundle || {
        salesByAccount: {},
        leadsByAccount: {},
        savedAt: Date.now()
      }
    );
  };

  inFlightGoalsDailyBundlePromise = runFetch().finally(() => {
    inFlightGoalsDailyBundlePromise = null;
  });

  return inFlightGoalsDailyBundlePromise;
}

/**
 * Busca o histórico dia a dia de vendas/consultas do mês atual (`public.goals_daily_sales`),
 * reaproveitando a consulta unificada com leads (zero chamadas duplicadas).
 */
export async function fetchMonthlyDailySalesMap(
  force = false
): Promise<Record<string, DailySaleRecord[]>> {
  const bundle = await fetchGoalsDailyBundle(force);
  return bundle.salesByAccount;
}

/**
 * Busca os leads reais dia a dia vindos do Goals (`public.goals_daily_sales.leads` — Funil de Vendas por SDR)
 * para TODOS os clientes comerciais (últimos 62 dias), reaproveitando a consulta unificada.
 */
export async function fetchDailyGoalsLeadsMap(
  force = false
): Promise<Record<string, Record<string, number>>> {
  const bundle = await fetchGoalsDailyBundle(force);
  return bundle.leadsByAccount;
}
