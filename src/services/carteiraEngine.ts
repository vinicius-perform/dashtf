import {
  MetaConfig,
  MetaAdAccount,
  MetaAccountCarteiraItem,
  BmConnection,
  ClientHealthConfig,
  HealthAlertReason,
  HealthLevel
} from '../types/meta';
import {
  GRAPH_API_BASE,
  toActAccountId,
  normalizeAccountId,
  buildDateParams,
  ADMIN_META_TOKEN,
  detectPaymentMethod,
  getAccountStatusInfo,
  metaFetchJson,
  metaBatchPost,
  MetaBatchSubRequest
} from './metaCore';
import {
  fetchAllClientConfigs,
  fetchDailyGoalsLeadsMap,
  invalidateClientConfigsFreshness,
  DEFAULT_ALERT_DAYS_THRESHOLD,
  DEFAULT_META_CPS
} from './clientConfigService';
import {
  getBmConnectionsSync,
  resolveTokenForAccount
} from './bmRegistryService';
import {
  getFinanceiroAccounts,
  saveFinanceiroAccounts,
  DEFAULT_META_TAX_PERCENT
} from './financeiroService';
import { getDateInAccountTimezone } from '../utils/timezone';
import {
  evaluateInvestmentHealth,
  getAccountMtdMetaSnapshot,
  getCurrentBrtMonthInfo,
  getGoalsInvestmentSnapshot,
  isFullCurrentMonthRange,
  saveAccountMtdMetaSnapshot
} from './investmentHealthEngine';

// ============================================================================
// CONSTANTES DE ESCALA, META BATCH API E CACHE SWR (20–90+ CONTAS ULTRA-RÁPIDO)
// ============================================================================
const BATCH_CONCURRENCY = 6; // Concorrência do fallback individual por conta
const META_BATCH_MAX_SUBREQUESTS = 12; // Até 6 contas cold (12 sub-req) ou 12 contas warm (12 sub-req) por POST
const META_BATCH_PARALLEL_WAVES = 3; // 3 Batch POSTs simultâneos (~18–36 contas por onda)
const WORKER_PACE_MS = 20;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 min para insights de período
const BASELINE_TTL_MS = 3 * 60 * 1000; // 3 min para saldo/metadados (recargas PIX aparecem rapidamente!)
const SNAPSHOT_FRESH_TTL_MS = 60 * 1000; // 60s: troca rápida de aba sem chamadas extras, mas sem congelar recargas
const SNAPSHOT_STALE_TTL_MS = 60 * 60 * 1000; // 60 min: hidratação SWR instantânea ao reabrir o site

const SPEND_CACHE_KEY = 'dashtf_carteira_spend_cache';
const PERIOD_SESSION_KEY = 'dashtf_carteira_period_cache_v10';
const BASELINE_STORAGE_KEY = 'dashtf_carteira_baseline_cache_v10';
const SNAPSHOT_STORAGE_PREFIX = 'dashtf_ct_snapshot_v10_';

const SPEND_POSITIVE_FILTER = JSON.stringify([
  { field: 'spend', operator: 'GREATER_THAN', value: 0 }
]);

// Alíquota oficial de impostos da Meta no Brasil (ISS 2,9% + PIS/COFINS 9,25% = 12,15% sobre o total / 13,83% sobre a mídia)
export const META_BR_TAX_RATE_ON_GROSS = DEFAULT_META_TAX_PERCENT / 100; // 0.1215
export const META_BR_NET_FACTOR = 1 - META_BR_TAX_RATE_ON_GROSS; // 0.8785
export const META_BR_TAX_RATE_ON_NET = META_BR_TAX_RATE_ON_GROSS / META_BR_NET_FACTOR; // ~0.138304

const CAMPAIGN_EFFECTIVE_STATUSES = [
  'ACTIVE',
  'PAUSED',
  'IN_PROCESS',
  'WITH_ISSUES',
  'PENDING_REVIEW',
  'CAMPAIGN_PAUSED'
];

const PERIOD_INSIGHTS_FIELDS =
  'campaign_id,campaign_name,objective,spend,impressions,clicks,inline_link_clicks,instagram_profile_follow,instagram_profile_visits,actions,conversions,cost_per_action_type';

function buildNestedBaselineFields(since: string, until: string): string {
  const tr = JSON.stringify({ since, until });
  return [
    'account_status,disable_reason,currency,timezone_name,balance,amount_spent,spend_cap,is_prepay_account,funding_source,funding_source_details{id,display_string,type},business{id,name}',
    `campaigns.limit(120).effective_status(${JSON.stringify(CAMPAIGN_EFFECTIVE_STATUSES)}){id,status,effective_status,objective,daily_budget,adsets.limit(10){effective_status,daily_budget,optimization_goal,destination_type}}`,
    `insights.time_range(${tr}).time_increment(1){spend}`
  ].join(',');
}

export interface FetchCarteiraOptions {
  forceRefresh?: boolean;
  extraBms?: BmConnection[];
  accountTokenMap?: Record<string, string>;
  clientConfigsMap?: Record<string, ClientHealthConfig>;
  onProgress?: (done: number, total: number, currentAccountName?: string) => void;
  onPartialUpdate?: (items: MetaAccountCarteiraItem[]) => void;
}

interface CampaignInsightRow {
  campaign_id: string;
  campaign_name?: string;
  objective?: string;
  spend: number;
  impressions: number;
  clicks: number;
  instagram_profile_follow?: number;
  instagram_profile_visits?: number;
  actions: any[];
  conversions?: any[];
  cost_per_action_type: any[];
}

interface CampaignMetaInfo {
  objective?: string;
  optimizationGoals: string[];
  destinationTypes: string[];
}

interface PeriodInsightCached {
  spend: number;
  campaignRows: CampaignInsightRow[];
  fetchedAt: number;
}

interface AccountBaselineCached {
  spendToday: number;
  avgDailySpend7d: number;
  activeDaysSpend7d: number;
  daysWithSpend7d: number;
  activeCampaignsCount: number;
  activeDailyBudget: number;
  campaignsLoaded: boolean;
  campaignMetaMap: Record<string, CampaignMetaInfo>;
  freshAccountMeta?: Partial<MetaAdAccount>;
  fetchedAt: number;
}

// Caches em memória (espelhados em sessionStorage/localStorage para sobreviver a troca de aba e reabertura)
const periodInsightCache = new Map<string, PeriodInsightCached>();
const baselineCache = new Map<string, AccountBaselineCached>();

function hydrateSessionCaches(): void {
  const now = Date.now();
  if (periodInsightCache.size === 0) {
    try {
      const raw = sessionStorage.getItem(PERIOD_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, PeriodInsightCached>;
        Object.entries(parsed).forEach(([k, v]) => {
          if (v && now - v.fetchedAt < CACHE_TTL_MS) {
            periodInsightCache.set(k, v);
          }
        });
      }
    } catch {}
  }

  if (baselineCache.size === 0) {
    try {
      const raw = localStorage.getItem(BASELINE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, AccountBaselineCached>;
        Object.entries(parsed).forEach(([k, v]) => {
          if (v && now - v.fetchedAt < BASELINE_TTL_MS) {
            baselineCache.set(k, v);
          }
        });
      }
    } catch {}
  }
}

function persistSessionCaches(): void {
  const now = Date.now();
  try {
    const periodObj: Record<string, PeriodInsightCached> = {};
    periodInsightCache.forEach((v, k) => {
      if (now - v.fetchedAt < CACHE_TTL_MS) periodObj[k] = v;
    });
    sessionStorage.setItem(PERIOD_SESSION_KEY, JSON.stringify(periodObj));
  } catch {}

  try {
    const baseObj: Record<string, AccountBaselineCached> = {};
    baselineCache.forEach((v, k) => {
      if (now - v.fetchedAt < BASELINE_TTL_MS) baseObj[k] = v;
    });
    localStorage.setItem(BASELINE_STORAGE_KEY, JSON.stringify(baseObj));
  } catch {}
}

/**
 * Limpa todo o cache da Torre de Controle (usado no botão "Atualizar agora").
 */
export function clearCarteiraCache(): void {
  periodInsightCache.clear();
  baselineCache.clear();
  invalidateClientConfigsFreshness();
  try {
    sessionStorage.removeItem(PERIOD_SESSION_KEY);
  } catch {}
  try {
    localStorage.removeItem(BASELINE_STORAGE_KEY);
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SNAPSHOT_STORAGE_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  } catch {}
}

/**
 * Limpa o cache apenas de UMA conta específica (usado no botão ↻ individual do card).
 */
export function clearAccountCarteiraCache(accountId: string): void {
  const normId = normalizeAccountId(accountId);
  if (!normId) return;
  hydrateSessionCaches();
  for (const k of Array.from(periodInsightCache.keys())) {
    if (k.startsWith(`${normId}::`)) periodInsightCache.delete(k);
  }
  for (const k of Array.from(baselineCache.keys())) {
    if (k.startsWith(`${normId}::`)) baselineCache.delete(k);
  }
  persistSessionCaches();
}

/**
 * Snapshot instantâneo SWR (0ms) da Torre de Controle em localStorage por seleção de contas + período.
 */
export function buildControlTowerSnapshotKey(
  accountIds: string[],
  startDate: string,
  endDate: string
): string {
  const sortedIds = [...accountIds].map(normalizeAccountId).sort();
  let hash = 5381;
  const joined = sortedIds.join(',');
  for (let i = 0; i < joined.length; i++) {
    hash = ((hash << 5) + hash) ^ joined.charCodeAt(i);
  }
  return `${SNAPSHOT_STORAGE_PREFIX}${sortedIds.length}_${(hash >>> 0).toString(36)}_${startDate}_${endDate}`;
}

export interface ControlTowerSnapshotEntry {
  items: MetaAccountCarteiraItem[];
  savedAt: number;
  isFresh: boolean;
}

export function getControlTowerSnapshotEntry(key: string): ControlTowerSnapshotEntry | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt: number; items: MetaAccountCarteiraItem[] };
    if (!parsed || !Array.isArray(parsed.items)) return null;
    const age = Date.now() - parsed.savedAt;
    if (age >= SNAPSHOT_STALE_TTL_MS) {
      localStorage.removeItem(key);
      return null;
    }
    // Nunca pula revalidação em background se alguma conta estava com erro de sync ou saldo pré-pago zerado
    const hasNeedsImmediateCheck = parsed.items.some(
      it =>
        Boolean(it.sync_error) ||
        (it.is_prepay_account &&
          !it.is_hybrid_payment &&
          it.balance_source !== 'unavailable' &&
          (it.net_available_balance ?? it.balance) <= 0)
    );
    return {
      items: parsed.items,
      savedAt: parsed.savedAt,
      isFresh: age < SNAPSHOT_FRESH_TTL_MS && !hasNeedsImmediateCheck
    };
  } catch {
    return null;
  }
}

export function getControlTowerSnapshot(key: string): MetaAccountCarteiraItem[] | null {
  return getControlTowerSnapshotEntry(key)?.items ?? null;
}

export function saveControlTowerSnapshot(key: string, items: MetaAccountCarteiraItem[]): void {
  try {
    // Limita a no máximo 6 snapshots recentes em localStorage para evitar estourar quota
    const snapshotKeys: Array<{ key: string; savedAt: number }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SNAPSHOT_STORAGE_PREFIX) && k !== key) {
        try {
          const parsed = JSON.parse(localStorage.getItem(k) || '{}');
          snapshotKeys.push({ key: k, savedAt: Number(parsed?.savedAt) || 0 });
        } catch {
          snapshotKeys.push({ key: k, savedAt: 0 });
        }
      }
    }
    if (snapshotKeys.length >= 6) {
      snapshotKeys.sort((a, b) => a.savedAt - b.savedAt);
      snapshotKeys.slice(0, snapshotKeys.length - 5).forEach(entry => {
        localStorage.removeItem(entry.key);
      });
    }
    localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), items }));
  } catch {}
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isMetaTransientRetryableError(err: any): boolean {
  const status = err?.response?.status;
  const code = err?.response?.data?.error?.code;
  const subcode = err?.response?.data?.error?.error_subcode;
  return (
    err?.code === 'ECONNABORTED' ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    code === 1 ||
    code === 2 ||
    code === 4 ||
    code === 17 ||
    code === 32 ||
    code === 613 ||
    code === 80004 ||
    subcode === 2446079
  );
}

/**
 * Formata erros da Meta Graph API em uma descrição curta e acionável em Português.
 */
function formatReadableSyncError(err: any): string {
  const metaErr = err?.response?.data?.error;
  const code = metaErr?.code;
  const rawMsg = String(metaErr?.message || err?.message || 'Erro ao consultar Meta API');

  if (code === 200 || code === 10 || /has NOT grant ads_management or ads_read|permission/i.test(rawMsg)) {
    return 'Sem permissão na Meta (#200) — conceda acesso ao seu perfil do Facebook nesta conta/BM';
  }
  if (code === 190 || /Error validating access token|Session has expired/i.test(rawMsg)) {
    return 'Token do Facebook expirado (#190) — reconecte em BMs & Clientes';
  }
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80004) {
    return `Limite temporário da Meta (#${code}) — clique em ↻ para tentar novamente`;
  }
  if (code === 1 || /reduce the amount of data/i.test(rawMsg)) {
    return 'Volume alto de campanhas na Meta (#1) — clique em ↻ ou reduza o período';
  }
  if (err?.code === 'ECONNABORTED' || /tempo limite/i.test(rawMsg)) {
    return 'Tempo limite excedido na Meta API — clique em ↻ para tentar novamente';
  }
  return rawMsg.length > 140 ? `${rawMsg.slice(0, 137)}...` : rawMsg;
}

/**
 * Chamada GET resiliente à Meta Graph API via fetch nativo com retry automático e backoff em erros transitórios.
 */
async function metaGetWithRetry(
  url: string,
  params: Record<string, any>,
  timeoutMs = 13000,
  maxRetries = 2
): Promise<any> {
  let attempt = 0;
  while (true) {
    try {
      return await metaFetchJson(url, params, timeoutMs);
    } catch (err: any) {
      if (attempt < maxRetries && isMetaTransientRetryableError(err)) {
        attempt++;
        const backoffMs = 900 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
        console.warn(`⏳ [META RETRY] Tentativa #${attempt} em ${backoffMs}ms para ${url}`);
        await sleep(backoffMs);
        continue;
      }
      throw err;
    }
  }
}

/**
 * Executa tarefas em pool de concorrência controlada para evitar rajadas na Meta API.
 * Cache hits executam instantaneamente sem espera artificial.
 */
async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  const runner = async () => {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  };

  const workersCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workersCount }, () => runner()));
  return results;
}

// ============================================================================
// VÍNCULO INTELIGENTE E CACHE DE SPEND (RETROCOMPATÍVEL COM MÓDULO FINANCEIRO)
// ============================================================================
export function isMatchingAccount(
  fin: { id: string; nome: string; metaAccountId?: string },
  acc: { id: string; name: string }
): boolean {
  const normFId = normalizeAccountId(fin.id);
  const normFMetaId = fin.metaAccountId ? normalizeAccountId(fin.metaAccountId) : '';
  const normAccId = normalizeAccountId(acc.id);

  if (normFId && normFId === normAccId) return true;
  if (normFMetaId && normFMetaId === normAccId) return true;

  const cleanFin = (fin.nome || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const cleanAcc = (acc.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  if (cleanFin && cleanAcc) {
    if (cleanFin.includes(cleanAcc) || cleanAcc.includes(cleanFin)) return true;
  }

  const tokensF = (fin.nome || '').toLowerCase().split(/[\s\-_\(\)]+/).filter(t => t.length >= 4);
  const tokensA = (acc.name || '').toLowerCase().split(/[\s\-_\(\)]+/).filter(t => t.length >= 4);
  for (const tf of tokensF) {
    if (tokensA.includes(tf)) return true;
  }

  return false;
}

export interface AccountSpendInfo {
  id: string;
  name: string;
  spend: number;
  daily_budget: number;
  avg_daily_spend_7d?: number;
  spend_today?: number;
}

export function getCarteiraSpendCache(): Record<string, AccountSpendInfo> {
  try {
    const raw = localStorage.getItem(SPEND_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveCarteiraSpendCache(cache: Record<string, AccountSpendInfo>): void {
  try {
    localStorage.setItem(SPEND_CACHE_KEY, JSON.stringify(cache));
  } catch {}
}

export function getSpendForAccount(acc: {
  id: string;
  nome?: string;
  name?: string;
  metaAccountId?: string;
}): { spend: number; daily_budget: number; avg_daily_spend_7d?: number; spend_today?: number } | null {
  const cache = getCarteiraSpendCache();
  const normId = normalizeAccountId(acc.id);
  const normMetaId = acc.metaAccountId ? normalizeAccountId(acc.metaAccountId) : '';

  if (normId && cache[normId]) return cache[normId];
  if (normMetaId && cache[normMetaId]) return cache[normMetaId];

  const targetName = acc.nome || acc.name || '';
  for (const item of Object.values(cache)) {
    if (
      isMatchingAccount(
        { id: acc.id, nome: targetName, metaAccountId: acc.metaAccountId },
        { id: item.id, name: item.name }
      )
    ) {
      return item;
    }
  }

  return null;
}

// ============================================================================
// EXTRAÇÃO DE MÉTRICAS CONSOLIDADAS (LEADS, CONVERSAS, VISITAS, SEGUIDORES/CPS)
// ============================================================================
export interface ConsolidatedAccountResults {
  resultsType: 'leads' | 'conversas' | 'visitas' | 'nenhum';
  resultsCount: number;
  cpl: number | null;
  totalLeads: number;
  totalConversas: number;
  totalVisitas: number;
  followersGained: number;
  cps: number | null;
}

function getActionMap(actions: any[] = []): Map<string, number> {
  const map = new Map<string, number>();
  if (!Array.isArray(actions)) return map;
  for (const a of actions) {
    if (!a || !a.action_type) continue;
    const type = String(a.action_type).trim();
    const val = parseFloat(a.value) || 0;
    if (val > 0) {
      map.set(type, (map.get(type) || 0) + val);
    }
  }
  return map;
}

const LEAD_CUSTOM_EVENT_REGEX =
  /lead|contato|contact|whats|wpp|form|cadastr|agend|reuni|or[çc]ament|solicita|capt|diagnost/i;

/**
 * Extrai Leads (site, formulário e Meta), Contatos no site (`conversions.contact_total` / `contact_website`),
 * Conversas iniciadas, Visitas e Seguidores sem dupla contagem de eventos agregadores (rollups) da Meta.
 */
export function extractConsolidatedMetrics(
  actions: any[] = [],
  conversions: any[] = []
): {
  totalLeads: number;
  totalStandardLeads: number;
  totalContacts: number;
  totalConversas: number;
  totalVisitas: number;
  followersGained: number;
  followerActionType: string | null;
} {
  const map = getActionMap(actions);
  const convMap = getActionMap(conversions);

  const getMetric = (key: string): number =>
    Math.round(Math.max(map.get(key) || 0, convMap.get(key) || 0));

  // 1A. Leads padrão (Leads do site / Pixel + Leads da Meta / Formulário Instantâneo) sem dupla contagem do rollup 'lead'
  let totalStandardLeads = 0;
  const rollupLead = Math.max(getMetric('lead'), getMetric('omni_lead'));
  const pixelSiteLeads = getMetric('offsite_conversion.fb_pixel_lead');
  const formMetaLeads = Math.max(
    getMetric('onsite_conversion.lead_grouped'),
    getMetric('leadgen_grouped'),
    getMetric('onsite_conversion.lead')
  );

  if (rollupLead > 0) {
    totalStandardLeads = Math.max(rollupLead, pixelSiteLeads);
  } else if (pixelSiteLeads > 0 || formMetaLeads > 0) {
    totalStandardLeads = pixelSiteLeads + formMetaLeads;
  } else {
    totalStandardLeads = getMetric('onsite_web_lead');
  }

  // 1B. Contatos no site / Contatos totais (Meta retorna `contact_total` e `contact_website` dentro do campo `conversions`!)
  let totalContacts = 0;
  const contactRollup = Math.max(
    getMetric('contact_total'),
    getMetric('contact'),
    getMetric('omni_contact')
  );
  if (contactRollup > 0) {
    totalContacts = contactRollup;
  } else {
    const contactSite = Math.max(
      getMetric('contact_website'),
      getMetric('offsite_conversion.fb_pixel_contact'),
      getMetric('onsite_web_contact')
    );
    const contactApp = getMetric('contact_mobile_app');
    const contactOffline = getMetric('contact_offline');
    totalContacts = contactSite + contactApp + contactOffline;
  }

  // 1C. Eventos complementares de captação no site (Agendamentos, Solicitações, Cadastros e Conversões Personalizadas de Lead)
  // Usados apenas quando a campanha não disparou `lead` nem `contact`, evitando dupla contagem no mesmo funil.
  let totalFallbackLeadEvents = 0;
  if (totalStandardLeads === 0 && totalContacts === 0) {
    const scheduleCount =
      getMetric('schedule_total') ||
      Math.max(getMetric('schedule_website'), getMetric('offsite_conversion.fb_pixel_schedule'));
    const submitAppCount =
      getMetric('submit_application_total') ||
      Math.max(
        getMetric('submit_application_website'),
        getMetric('offsite_conversion.fb_pixel_submit_application')
      );
    const registrationCount = Math.max(
      getMetric('complete_registration'),
      getMetric('omni_complete_registration'),
      getMetric('offsite_conversion.fb_pixel_complete_registration')
    );

    totalFallbackLeadEvents = scheduleCount + submitAppCount + registrationCount;

    if (totalFallbackLeadEvents === 0) {
      // Custom conversions configuradas no Gerenciador (offsite_conversion.custom.<id>)
      let customIdLeads = 0;
      map.forEach((val, key) => {
        if (key.startsWith('offsite_conversion.custom.')) {
          customIdLeads += Math.round(val);
        }
      });

      if (customIdLeads > 0) {
        totalFallbackLeadEvents = customIdLeads;
      } else {
        // Eventos personalizados de pixel nomeados em `conversions` com intenção explícita de lead/contato/agendamento
        convMap.forEach((val, key) => {
          if (key.startsWith('offsite_conversion.fb_pixel_custom.')) {
            const eventLabel = key.slice('offsite_conversion.fb_pixel_custom.'.length);
            if (LEAD_CUSTOM_EVENT_REGEX.test(eventLabel)) {
              totalFallbackLeadEvents += Math.round(val);
            }
          }
        });
      }
    }
  }

  const totalLeads = totalStandardLeads + totalContacts + totalFallbackLeadEvents;

  // 2. Conversas por Mensagem iniciadas: prioriza o evento padrão do Gerenciador sem somar sobreposições
  let totalConversas = 0;
  if (map.has('onsite_conversion.messaging_conversation_started_7d')) {
    totalConversas = Math.round(map.get('onsite_conversion.messaging_conversation_started_7d') || 0);
  } else if (map.has('onsite_conversion.total_messaging_connection')) {
    totalConversas = Math.round(map.get('onsite_conversion.total_messaging_connection') || 0);
  } else if (map.has('onsite_conversion.messaging_first_reply')) {
    totalConversas = Math.round(map.get('onsite_conversion.messaging_first_reply') || 0);
  }

  // 3. Visitas ao Perfil / Cliques de saída
  let totalVisitas = 0;
  const igVisitKeys = ['instagram_profile_visit', 'ig_profile_visits', 'profile_visit'];
  for (const k of igVisitKeys) {
    if (map.has(k)) {
      totalVisitas = Math.round(map.get(k) || 0);
      break;
    }
  }
  if (totalVisitas === 0) {
    const clickVisitKeys = ['outbound_clicks', 'outbound_click', 'link_click'];
    for (const k of clickVisitKeys) {
      if (map.has(k)) {
        totalVisitas = Math.round(map.get(k) || 0);
        break;
      }
    }
  }

  // 4. Seguidores no Instagram / Página (evita dupla contagem entre aliases)
  let followersGained = 0;
  let followerActionType: string | null = null;
  const followerKeys = [
    'profile_follow',
    'instagram_profile_follow',
    'onsite_conversion.profile_follow',
    'follow'
  ];
  for (const k of followerKeys) {
    const v = Math.round(map.get(k) || 0);
    if (v > followersGained) {
      followersGained = v;
      followerActionType = k;
    }
  }

  return {
    totalLeads,
    totalStandardLeads,
    totalContacts,
    totalConversas,
    totalVisitas,
    followersGained,
    followerActionType
  };
}

export function computeConsolidatedAccountResults(
  spend: number,
  actions: any[] = [],
  costPerActionType: any[] = [],
  conversions: any[] = []
): ConsolidatedAccountResults {
  const {
    totalLeads,
    totalConversas,
    totalVisitas,
    followersGained,
    followerActionType
  } = extractConsolidatedMetrics(actions, conversions);

  let resultsType: 'leads' | 'conversas' | 'visitas' | 'nenhum' = 'nenhum';
  let resultsCount = 0;
  let cpl: number | null = null;

  // Soma unificada de tudo que engloba Lead (Leads, Leads do site, Contatos no site + Conversas iniciadas)
  const combinedLeads = totalLeads + totalConversas;
  if (combinedLeads > 0) {
    resultsCount = combinedLeads;
    resultsType =
      totalConversas > 0 && (totalLeads === 0 || totalConversas > totalLeads * 3)
        ? 'conversas'
        : 'leads';
    cpl = spend > 0 ? parseFloat((spend / combinedLeads).toFixed(2)) : null;
  } else if (totalVisitas > 0) {
    resultsType = 'visitas';
    resultsCount = totalVisitas;
    cpl = spend > 0 ? parseFloat((spend / totalVisitas).toFixed(2)) : null;
  }

  // CPS (Custo por Seguidor): prioriza cost_per_action_type da Meta, com fallback para spend / seguidores
  let cps: number | null = null;
  if (followersGained > 0) {
    if (followerActionType && Array.isArray(costPerActionType)) {
      const matched = costPerActionType.find(c => c && c.action_type === followerActionType);
      const apiVal = matched?.value ? parseFloat(matched.value) : NaN;
      if (!isNaN(apiVal) && apiVal > 0) {
        cps = parseFloat(apiVal.toFixed(2));
      }
    }
    if (cps === null && spend > 0) {
      cps = parseFloat((spend / followersGained).toFixed(2));
    }
  }

  return {
    resultsType,
    resultsCount,
    cpl,
    totalLeads,
    totalConversas,
    totalVisitas,
    followersGained,
    cps
  };
}

// Wrapper retrocompatível
export function extractConversasAndVisitas(
  actions: any[] = [],
  costPerAction: any[] = [],
  totalSpend: number = 0
) {
  const res = computeConsolidatedAccountResults(totalSpend, actions, costPerAction);
  return {
    leads: res.totalLeads,
    costPerLead: res.resultsType === 'leads' ? res.cpl : null,
    conversas: res.totalConversas,
    cpl: res.resultsType === 'conversas' ? res.cpl : null,
    visitas: res.totalVisitas,
    costPerVisita: res.resultsType === 'visitas' ? res.cpl : null,
    followers: res.followersGained,
    cps: res.cps
  };
}

// ============================================================================
// CLASSIFICAÇÃO POR CAMPANHA: CPL EXCLUSIVO DE CAMPANHAS DE CONVERSÃO
// (Exclui campanhas de Visita ao Perfil, Tráfego, Alcance e Reconhecimento)
// ============================================================================
const CONVERSION_OPT_GOALS = new Set([
  'OFFSITE_CONVERSIONS',
  'LEAD_GENERATION',
  'QUALITY_LEAD',
  'CONVERSATIONS',
  'REPLIES',
  'QUALITY_CALL',
  'MESSAGING_PURCHASE_CONVERSION',
  'MESSAGING_APPOINTMENT_CONVERSION',
  'VALUE',
  'IN_APP_VALUE'
]);

const MESSAGING_OPT_GOALS = new Set([
  'CONVERSATIONS',
  'REPLIES',
  'MESSAGING_PURCHASE_CONVERSION',
  'MESSAGING_APPOINTMENT_CONVERSION'
]);

const PROFILE_TRAFFIC_OPT_GOALS = new Set([
  'PROFILE_VISIT',
  'VISIT_INSTAGRAM_PROFILE',
  'PROFILE_AND_PAGE_ENGAGEMENT',
  'LINK_CLICKS',
  'LANDING_PAGE_VIEWS'
]);

const NON_CONVERSION_OPT_GOALS = new Set([
  ...PROFILE_TRAFFIC_OPT_GOALS,
  'REACH',
  'IMPRESSIONS',
  'THRUPLAY',
  'POST_ENGAGEMENT',
  'PAGE_LIKES',
  'ENGAGED_USERS',
  'TWO_SECOND_CONTINUOUS_VIDEO_VIEWS',
  'AD_RECALL_LIFT'
]);

const CONVERSION_DESTINATIONS = new Set([
  'WHATSAPP',
  'MESSENGER',
  'INSTAGRAM_DIRECT',
  'MESSAGING_INSTAGRAM_DIRECT_MESSENGER',
  'MESSAGING_INSTAGRAM_DIRECT_WHATSAPP',
  'MESSAGING_MESSENGER_WHATSAPP',
  'MESSAGING_INSTAGRAM_DIRECT_MESSENGER_WHATSAPP',
  'ON_AD'
]);

const MESSAGING_DESTINATIONS = new Set([
  'WHATSAPP',
  'MESSENGER',
  'INSTAGRAM_DIRECT',
  'MESSAGING_INSTAGRAM_DIRECT_MESSENGER',
  'MESSAGING_INSTAGRAM_DIRECT_WHATSAPP',
  'MESSAGING_MESSENGER_WHATSAPP',
  'MESSAGING_INSTAGRAM_DIRECT_MESSENGER_WHATSAPP'
]);

const CONVERSION_OBJECTIVES = new Set([
  'OUTCOME_LEADS',
  'OUTCOME_SALES',
  'CONVERSIONS',
  'LEAD_GENERATION',
  'MESSAGES',
  'PRODUCT_CATALOG_SALES'
]);

const PROFILE_TRAFFIC_OBJECTIVES = new Set([
  'OUTCOME_TRAFFIC',
  'LINK_CLICKS'
]);

const NON_CONVERSION_OBJECTIVES = new Set([
  'OUTCOME_TRAFFIC',
  'OUTCOME_AWARENESS',
  'LINK_CLICKS',
  'REACH',
  'BRAND_AWARENESS',
  'VIDEO_VIEWS',
  'POST_ENGAGEMENT',
  'PAGE_LIKES'
]);

export function classifyCampaignForCpl(
  row: CampaignInsightRow,
  meta?: CampaignMetaInfo
): { category: 'CONVERSION' | 'PROFILE_TRAFFIC' | 'OTHER'; subtype?: 'LEAD' | 'MESSAGING' } {
  const objective = String(row.objective || meta?.objective || '').toUpperCase().trim();
  const goals = (meta?.optimizationGoals || []).map(g => String(g).toUpperCase().trim());
  const destinations = (meta?.destinationTypes || []).map(d => String(d).toUpperCase().trim());
  const campName = (row.campaign_name || '').toLowerCase();

  // 1. Prioridade máxima: optimization_goal e destination_type reais dos conjuntos na Meta
  const hasConversionGoal = goals.some(g => CONVERSION_OPT_GOALS.has(g));
  const hasConversionDest = destinations.some(d => CONVERSION_DESTINATIONS.has(d));
  const isMessaging =
    goals.some(g => MESSAGING_OPT_GOALS.has(g)) ||
    destinations.some(d => MESSAGING_DESTINATIONS.has(d)) ||
    objective === 'MESSAGES';

  const hasIgProfileDest = destinations.some(d => d === 'INSTAGRAM_PROFILE');
  const hasProfileVisitGoal = goals.some(
    g => g === 'PROFILE_VISIT' || g === 'VISIT_INSTAGRAM_PROFILE'
  );

  // Se o destino/otimização for explicitamente Visita ao Perfil do Instagram (sem conversão), exclui do CPL
  if ((hasIgProfileDest || hasProfileVisitGoal) && !hasConversionGoal) {
    return { category: 'PROFILE_TRAFFIC' };
  }

  // Se otimiza explicitamente para Conversão, Lead ou Conversa/Mensagem → É CONVERSÃO
  if (hasConversionGoal || hasConversionDest) {
    return { category: 'CONVERSION', subtype: isMessaging ? 'MESSAGING' : 'LEAD' };
  }

  // Se todos os conjuntos carregados otimizam para tráfego/perfil/alcance/vídeo/engajamento → NÃO É CONVERSÃO
  if (goals.length > 0 && goals.every(g => NON_CONVERSION_OPT_GOALS.has(g))) {
    const isProfileTraffic = goals.some(g => PROFILE_TRAFFIC_OPT_GOALS.has(g));
    return { category: isProfileTraffic ? 'PROFILE_TRAFFIC' : 'OTHER' };
  }

  // 2. Fallback pelo Objective da Campanha na Meta
  if (CONVERSION_OBJECTIVES.has(objective)) {
    return {
      category: 'CONVERSION',
      subtype: objective === 'MESSAGES' ? 'MESSAGING' : 'LEAD'
    };
  }

  if (NON_CONVERSION_OBJECTIVES.has(objective)) {
    return {
      category: PROFILE_TRAFFIC_OBJECTIVES.has(objective) ? 'PROFILE_TRAFFIC' : 'OTHER'
    };
  }

  // 3. Caso especial: OUTCOME_ENGAGEMENT (na Meta ODAX pode ser Mensagens/WhatsApp/Direct OU Engajamento/Vídeo/Seguidores)
  if (objective === 'OUTCOME_ENGAGEMENT' || !objective) {
    const metrics = extractConsolidatedMetrics(row.actions || [], row.conversions || []);
    const looksLikeProfileOrAwareness =
      /visita|perfil|seguidor|crescimento|engajamento|distribui|aquecimento|autoridade|branding|turbinar|impulsionar|alcance|reconhecimento|reels|curtida|tf\/ig|traf\/ig|tr[aá]fego|video\s*view|\bvv\b/i.test(
        campName
      ) &&
      !/lead|mensag|wpp|whats|direct|convers[aã]o|\bconv\b|rmkt|capt|agend|contato|site/i.test(campName);

    if (looksLikeProfileOrAwareness) {
      return { category: 'PROFILE_TRAFFIC' };
    }

    if (metrics.totalLeads > 0) {
      return { category: 'CONVERSION', subtype: 'LEAD' };
    }
    if (metrics.totalConversas > 0) {
      return { category: 'CONVERSION', subtype: 'MESSAGING' };
    }
    if (/lead|mensag|wpp|whats|direct|convers[aã]o|rmkt|capt|agend|contato/i.test(campName)) {
      return { category: 'CONVERSION', subtype: 'MESSAGING' };
    }
    // Fallback em nível de conta (quando insights por campanha falharam e caiu no nível da conta):
    // contabiliza o gasto no CPL para não zerar o cálculo de clientes com leads do Goals.
    if (!row.campaign_id && !objective && (row.spend || 0) > 0) {
      return {
        category: 'CONVERSION',
        subtype: metrics.totalConversas > metrics.totalLeads ? 'MESSAGING' : 'LEAD'
      };
    }
  }

  return { category: 'OTHER' };
}

interface CampaignAggregatedMetrics {
  totalSpend: number;
  conversionSpend: number;
  conversionCampaignsCount: number;
  profileTrafficSpend: number;
  resultsType: 'leads' | 'conversas' | 'visitas' | 'nenhum';
  resultsCount: number;
  cpl: number | null;
  totalLeads: number;
  totalConversas: number;
  totalVisitas: number;
  followersGained: number;
  followersTotalAll: number;
  followersFromProfileCampaigns: boolean;
  cps: number | null;
}

/**
 * Consolida métricas a partir dos insights em nível de campanha:
 * - Investimento total: soma TODAS as campanhas da conta
 * - CPL: considera SOMENTE gasto e resultados das campanhas de conversão (Leads / Mensagens / Vendas)
 * - Seguidores & CPS: lê o campo oficial `instagram_profile_follow` do Gerenciador de Anúncios;
 *   prioriza campanhas de Perfil/Seguidores (para não distorcer com gasto de Leads), com fallback para todas as campanhas.
 */
function computeCampaignLevelAggregation(
  campaignRows: CampaignInsightRow[],
  campaignMetaMap: Record<string, CampaignMetaInfo>
): CampaignAggregatedMetrics {
  let totalSpend = 0;
  let conversionSpend = 0;
  let conversionCampaignsCount = 0;
  let profileTrafficSpend = 0;
  let profileTrafficFollowers = 0;

  let conversionLeads = 0;
  let conversionConversas = 0;
  let totalVisitasAll = 0;

  let totalFollowersAll = 0;

  for (const row of campaignRows) {
    const rowSpend = row.spend || 0;
    totalSpend += rowSpend;

    const metrics = extractConsolidatedMetrics(row.actions || [], row.conversions || []);
    const rowVisits =
      row.instagram_profile_visits && row.instagram_profile_visits > 0
        ? row.instagram_profile_visits
        : metrics.totalVisitas;
    totalVisitasAll += rowVisits;

    // Prioriza o campo oficial `instagram_profile_follow` da Meta Ads Insights API
    const rowFollowers =
      row.instagram_profile_follow && row.instagram_profile_follow > 0
        ? row.instagram_profile_follow
        : metrics.followersGained;

    if (rowFollowers > 0) {
      totalFollowersAll += rowFollowers;
    }

    const meta = campaignMetaMap[row.campaign_id];
    const classification = classifyCampaignForCpl(row, meta);

    if (classification.category === 'CONVERSION') {
      conversionSpend += rowSpend;
      conversionCampaignsCount += 1;

      // Soma TUDO que engloba lead nas campanhas de conversão:
      // Leads + Leads do site + Contatos no site (`conversions.contact_total`) + Conversas iniciadas
      if (metrics.totalLeads > 0) {
        conversionLeads += metrics.totalLeads;
      }
      if (metrics.totalConversas > 0) {
        conversionConversas += metrics.totalConversas;
      }
    } else if (classification.category === 'PROFILE_TRAFFIC') {
      profileTrafficSpend += rowSpend;
      profileTrafficFollowers += rowFollowers;
    }
  }

  totalSpend = parseFloat(totalSpend.toFixed(2));
  conversionSpend = parseFloat(conversionSpend.toFixed(2));
  profileTrafficSpend = parseFloat(profileTrafficSpend.toFixed(2));

  const totalConversionResults = conversionLeads + conversionConversas;
  let resultsType: 'leads' | 'conversas' | 'visitas' | 'nenhum' = 'nenhum';
  if (totalConversionResults > 0) {
    resultsType =
      conversionConversas > 0 && (conversionLeads === 0 || conversionConversas > conversionLeads * 3)
        ? 'conversas'
        : 'leads';
  }

  const cpl =
    totalConversionResults > 0 && conversionSpend > 0
      ? parseFloat((conversionSpend / totalConversionResults).toFixed(2))
      : null;

  // Seguidores + CPS: calcula CPS SOMENTE sobre campanhas de Perfil/Seguidores (nunca divide gasto de Leads/Conversão pelos seguidores bônus!).
  const followersFromProfileCampaigns = profileTrafficSpend > 0 && profileTrafficFollowers > 0;
  const followersGained = followersFromProfileCampaigns ? profileTrafficFollowers : totalFollowersAll;
  const cps = followersFromProfileCampaigns
    ? parseFloat((profileTrafficSpend / profileTrafficFollowers).toFixed(2))
    : null;

  return {
    totalSpend,
    conversionSpend,
    conversionCampaignsCount,
    profileTrafficSpend,
    resultsType,
    resultsCount: totalConversionResults,
    cpl,
    totalLeads: conversionLeads,
    totalConversas: conversionConversas,
    totalVisitas: totalVisitasAll,
    followersGained,
    followersTotalAll: totalFollowersAll,
    followersFromProfileCampaigns,
    cps
  };
}

// ============================================================================
// SEMÁFORO AUTOMÁTICO DE SAÚDE (CRÍTICO → ATENÇÃO → SAUDÁVEL)
// ============================================================================
export function evaluateAccountHealth(item: {
  account_status: number;
  disable_reason?: number;
  is_prepay_account: boolean;
  is_hybrid_payment?: boolean;
  balance: number;
  net_available_balance?: number | null;
  meta_available_balance?: number | null;
  spend_cap?: number;
  spend_cap_remaining?: number | null;
  effective_burn_rate?: number;
  balance_source?: 'meta_display' | 'meta_spend_cap' | 'financeiro' | 'unavailable';
  remaining_days: number | null;
  alert_days_threshold: number;
  spend_today: number;
  avg_daily_spend_7d: number;
  active_campaigns_count: number;
  campaigns_loaded?: boolean;
  cpl: number | null;
  meta_cpl: number | null;
  status_meta_percent: number | null;
  cps: number | null;
  meta_cps: number | null;
  followers_from_profile_campaigns?: boolean;
  has_custom_meta_cps?: boolean;
  spend: number;
  sync_error?: string | null;
}): {
  health_level: HealthLevel;
  health_score: number;
  health_reasons: HealthAlertReason[];
} {
  const reasons: HealthAlertReason[] = [];
  const statusInfo = getAccountStatusInfo(item.account_status, item.disable_reason);
  const threshold = item.alert_days_threshold || DEFAULT_ALERT_DAYS_THRESHOLD;
  const burnRate = item.effective_burn_rate ?? item.avg_daily_spend_7d ?? 0;

  // 1. Status real da conta na Meta (Desativada / Pagamento Pendente / Revisão)
  if ([2, 100, 101, 202].includes(item.account_status)) {
    reasons.push({
      code: 'ACCOUNT_DISABLED',
      level: 'CRITICO',
      label: statusInfo.label,
      detail: statusInfo.disableReasonLabel
    });
  } else if (item.account_status === 3) {
    reasons.push({
      code: 'PAYMENT_UNSETTLED',
      level: 'CRITICO',
      label: 'Pagamento pendente',
      detail: 'Conta em liquidação/cobrança pendente na Meta (Unsettled).'
    });
  } else if (item.account_status !== 1) {
    reasons.push({
      code: 'ACCOUNT_INACTIVE',
      level: 'ATENCAO',
      label: statusInfo.label,
      detail: statusInfo.disableReasonLabel
    });
  }

  // 2. Limite de Gastos da Conta (spend_cap) atingido ou acabando (Pós-pago Cartão ou Pré-pago travado no cap)
  if (
    item.account_status === 1 &&
    (item.spend_cap ?? 0) > 0 &&
    item.spend_cap_remaining !== null &&
    item.spend_cap_remaining !== undefined
  ) {
    const isPrepayCapBlockedWithFunds =
      item.is_prepay_account &&
      item.spend_cap_remaining <= 1 &&
      (item.meta_available_balance ?? 0) > 10;

    if (!item.is_prepay_account) {
      if (
        item.spend_cap_remaining <= 1 &&
        (item.active_campaigns_count > 0 || item.avg_daily_spend_7d > 0)
      ) {
        reasons.push({
          code: 'SPEND_CAP_REACHED',
          level: 'CRITICO',
          label: 'Limite da conta atingido',
          detail: 'Limite de gastos da conta (spend_cap) atingido na Meta. Aumentar ou remover o limite para retomar entrega.'
        });
      } else if (burnRate > 0 && item.spend_cap_remaining / burnRate <= threshold) {
        const capDays = item.spend_cap_remaining / burnRate;
        reasons.push({
          code: 'SPEND_CAP_LOW',
          level: 'ATENCAO',
          label: `Limite acabando (~${capDays.toFixed(1)}d)`,
          detail: `Restam R$ ${item.spend_cap_remaining.toFixed(2)} no limite de gastos da conta.`
        });
      }
    } else if (isPrepayCapBlockedWithFunds) {
      reasons.push({
        code: 'SPEND_CAP_REACHED',
        level: 'CRITICO',
        label: 'Limite da conta atingido',
        detail: `Há saldo bruto (R$ ${(item.meta_available_balance ?? 0).toFixed(2)}), mas o limite de gastos (spend_cap) zerou o saldo utilizável.`
      });
    }
  }

  // 3. Saldo Pré-pago Crítico ou Baixo (ignora contas Híbridas com cartão de backup e contas sem permissão financeira)
  const effectivePrepayBalance = item.net_available_balance ?? item.balance;
  if (
    item.is_prepay_account &&
    !item.is_hybrid_payment &&
    item.account_status === 1 &&
    item.balance_source !== 'unavailable' &&
    !reasons.some(r => r.code === 'SPEND_CAP_REACHED')
  ) {
    if (effectivePrepayBalance <= 0 && (item.active_campaigns_count > 0 || item.avg_daily_spend_7d > 0)) {
      reasons.push({
        code: 'PREPAY_CRITICAL',
        level: 'CRITICO',
        label: 'Saldo pré-pago zerado',
        detail: 'Solicitar recarga imediata ao cliente para não pausar veiculação.'
      });
    } else if (item.remaining_days !== null && item.remaining_days <= 1.5) {
      reasons.push({
        code: 'PREPAY_CRITICAL',
        level: 'CRITICO',
        label: `Saldo crítico (~${item.remaining_days.toFixed(1)}d)`,
        detail: `Restam R$ ${effectivePrepayBalance.toFixed(2)} líquidos para anúncios no ritmo atual.`
      });
    } else if (item.remaining_days !== null && item.remaining_days <= threshold) {
      reasons.push({
        code: 'PREPAY_LOW',
        level: 'ATENCAO',
        label: `Saldo baixo (~${item.remaining_days.toFixed(1)}d)`,
        detail: `Restam R$ ${effectivePrepayBalance.toFixed(2)} líquidos (abaixo do limite de ${threshold} dias).`
      });
    }
  }

  // 4. Conta ativa com gasto R$ 0 hoje:
  // - CRÍTICO se há campanha(s) ATIVA(s) sem veicular hoje
  // - ATENÇÃO se todas as campanhas estão PAUSADAS (0 ativas), mas houve gasto nos últimos 7d
  if (item.account_status === 1 && item.spend_today <= 0 && !item.sync_error) {
    if (item.active_campaigns_count > 0) {
      reasons.push({
        code: 'ZERO_SPEND_TODAY',
        level: 'CRITICO',
        label: 'Sem entrega hoje (R$ 0)',
        detail: `${item.active_campaigns_count} campanha(s) ativa(s) sem gasto registrado hoje.`
      });
    } else if (item.campaigns_loaded && item.avg_daily_spend_7d > 0) {
      reasons.push({
        code: 'NO_ACTIVE_CAMPAIGNS',
        level: 'ATENCAO',
        label: '0 campanhas ativas',
        detail: `Todas as campanhas estão pausadas no momento (média de R$ ${item.avg_daily_spend_7d.toFixed(2)}/dia nos últimos 7d).`
      });
    } else if (!item.campaigns_loaded && item.avg_daily_spend_7d > 0) {
      reasons.push({
        code: 'ZERO_SPEND_TODAY',
        level: 'CRITICO',
        label: 'Sem entrega hoje (R$ 0)',
        detail: 'Conta com gasto nos últimos 7 dias está zerada hoje.'
      });
    }
  }

  // 5. CPL acima da meta cadastrada
  if (
    item.meta_cpl !== null &&
    item.meta_cpl > 0 &&
    item.cpl !== null &&
    item.cpl > item.meta_cpl
  ) {
    const pct = item.status_meta_percent ?? parseFloat((((item.cpl - item.meta_cpl) / item.meta_cpl) * 100).toFixed(1));
    reasons.push({
      code: 'CPL_ABOVE_TARGET',
      level: 'ATENCAO',
      label: `CPL +${pct.toFixed(0)}% acima da meta`,
      detail: `Atual R$ ${item.cpl.toFixed(2)} vs. meta R$ ${item.meta_cpl.toFixed(2)}.`
    });
  }

  // 6. CPS (Custo por Seguidor) é apenas informativo — não altera o semáforo de saúde (Atenção/Crítico) nem o score de prioridade.

  // 7. Erro de permissão/sincronização
  if (item.sync_error) {
    reasons.push({
      code: 'SYNC_ERROR',
      level: 'ATENCAO',
      label: 'Falha ao sincronizar',
      detail: item.sync_error
    });
  }

  // Classificação final + score de prioridade para ordenação automática
  const hasCritical = reasons.some(r => r.level === 'CRITICO');
  const hasWarning = reasons.some(r => r.level === 'ATENCAO');

  let health_level: HealthLevel = 'SAUDAVEL';
  let health_score = 0;

  if (hasCritical) {
    health_level = 'CRITICO';
    health_score = 1000;
    if (reasons.some(r => r.code === 'ACCOUNT_DISABLED' || r.code === 'PAYMENT_UNSETTLED')) {
      health_score += 400;
    }
    if (reasons.some(r => r.code === 'SPEND_CAP_REACHED')) {
      health_score += 350;
    }
    if (reasons.some(r => r.code === 'PREPAY_CRITICAL')) {
      health_score += 300 + Math.max(0, 20 - (item.remaining_days ?? 0) * 10);
    }
    if (reasons.some(r => r.code === 'ZERO_SPEND_TODAY')) {
      health_score += 200;
    }
    if (reasons.some(r => r.code === 'CPL_ABOVE_TARGET')) {
      health_score += 50;
    }
  } else if (hasWarning) {
    health_level = 'ATENCAO';
    health_score = 500;
    if (reasons.some(r => r.code === 'PREPAY_LOW' || r.code === 'SPEND_CAP_LOW')) {
      health_score += 200 + Math.max(0, 50 - (item.remaining_days ?? 5) * 10);
    }
    if (reasons.some(r => r.code === 'ACCOUNT_INACTIVE' || r.code === 'NO_ACTIVE_CAMPAIGNS')) {
      health_score += 150;
    }
    if (reasons.some(r => r.code === 'CPL_ABOVE_TARGET')) {
      health_score += 100 + Math.min(99, Math.max(0, item.status_meta_percent ?? 0));
    }
    if (reasons.some(r => r.code === 'SYNC_ERROR')) {
      health_score += 40;
    }
  } else {
    health_level = 'SAUDAVEL';
    // Entre contas saudáveis, ordena sutilmente pelo investimento no período
    health_score = Math.min(99, Math.log10(Math.max(1, item.spend + 1)) * 15);
  }

  // Ordena motivos: críticos primeiro
  reasons.sort((a, b) => (a.level === b.level ? 0 : a.level === 'CRITICO' ? -1 : 1));

  return {
    health_level,
    health_score: parseFloat(health_score.toFixed(2)),
    health_reasons: reasons
  };
}

/**
 * Ordenação padrão da Torre de Controle: Crítico → Atenção → Saudável.
 */
export function sortByHealthPriority(items: MetaAccountCarteiraItem[]): MetaAccountCarteiraItem[] {
  return [...items].sort((a, b) => {
    const scoreA = a.health_score ?? 0;
    const scoreB = b.health_score ?? 0;
    if (scoreB !== scoreA) return scoreB - scoreA;
    return a.name.localeCompare(b.name);
  });
}

// ============================================================================
// AUXILIARES DE DATAS PARA BASELINE DIÁRIO (HOJE + ÚLTIMOS 7 DIAS)
// ============================================================================
function getLast7DaysPlusTodayWindow(timezone = 'America/Sao_Paulo'): {
  since: string;
  until: string;
  todayStr: string;
} {
  const now = new Date();
  const todayInfo = getDateInAccountTimezone(now, timezone);
  const startDateObj = new Date(now);
  startDateObj.setDate(startDateObj.getDate() - 7); // 7 dias completos anteriores + hoje
  const startInfo = getDateInAccountTimezone(startDateObj, timezone);

  return {
    since: startInfo.dateStr,
    until: todayInfo.dateStr,
    todayStr: todayInfo.dateStr
  };
}

function countCalendarDaysInclusive(sinceIso: string, untilIso: string): number {
  const [sy, sm, sd] = sinceIso.split('-').map(Number);
  const [uy, um, ud] = untilIso.split('-').map(Number);
  if (!sy || !sm || !sd || !uy || !um || !ud) return 0;
  const diff = Math.round((Date.UTC(uy, um - 1, ud) - Date.UTC(sy, sm - 1, sd)) / 86400000);
  return diff >= 0 ? diff + 1 : 0;
}

// ============================================================================
// PARSERS COMPARTILHADOS (META BATCH API + FALLBACK INDIVIDUAL)
// ============================================================================
function parsePeriodCampaignRows(rawRows: any[]): { spend: number; campaignRows: CampaignInsightRow[] } {
  const campaignRows: CampaignInsightRow[] = (Array.isArray(rawRows) ? rawRows : []).map((r: any) => ({
    campaign_id: String(r.campaign_id || ''),
    campaign_name: r.campaign_name || undefined,
    objective: r.objective || undefined,
    spend: parseFloat(r.spend || '0') || 0,
    impressions: parseInt(r.impressions || '0', 10) || 0,
    clicks: parseInt(r.clicks || '0', 10) || 0,
    instagram_profile_follow: parseInt(r.instagram_profile_follow || '0', 10) || 0,
    instagram_profile_visits: parseInt(r.instagram_profile_visits || '0', 10) || 0,
    actions: Array.isArray(r.actions) ? r.actions : [],
    conversions: Array.isArray(r.conversions) ? r.conversions : [],
    cost_per_action_type: Array.isArray(r.cost_per_action_type) ? r.cost_per_action_type : []
  }));

  const spend = parseFloat(campaignRows.reduce((sum, r) => sum + (r.spend || 0), 0).toFixed(2));
  return { spend, campaignRows };
}

function parseFreshAccountMetaPatch(rawMeta: any, acc: MetaAdAccount): Partial<MetaAdAccount> {
  const payment = detectPaymentMethod(rawMeta);
  return {
    account_status: rawMeta.account_status ?? acc.account_status,
    disable_reason:
      typeof rawMeta.disable_reason === 'number' ? rawMeta.disable_reason : acc.disable_reason,
    currency: rawMeta.currency || acc.currency || 'BRL',
    timezone_name: rawMeta.timezone_name || acc.timezone_name || 'America/Sao_Paulo',
    balance: rawMeta.balance !== undefined ? parseFloat(rawMeta.balance) / 100 : acc.balance,
    amount_spent:
      rawMeta.amount_spent !== undefined ? parseFloat(rawMeta.amount_spent) / 100 : acc.amount_spent,
    spend_cap:
      rawMeta.spend_cap !== undefined ? parseFloat(rawMeta.spend_cap) / 100 : acc.spend_cap,
    is_prepay_account: payment.is_prepay_account,
    is_hybrid_payment: payment.is_hybrid_payment,
    funding_source: rawMeta.funding_source || acc.funding_source,
    funding_source_details: rawMeta.funding_source_details || acc.funding_source_details,
    detected_payment_method: payment.detected_payment_method,
    payment_label: payment.payment_label,
    meta_available_balance: payment.meta_available_balance,
    business_id: rawMeta.business?.id || acc.business_id,
    business_name: rawMeta.business?.name || acc.business_name
  };
}

function parseDailyBaselineStats(
  dailyRows: any[],
  effectiveTodayStr: string,
  todayStr: string
): {
  spendToday: number;
  avgDailySpend7d: number;
  activeDaysSpend7d: number;
  daysWithSpend7d: number;
} {
  let sumPast7Days = 0;
  let pastDaysWithSpend = 0;
  let foundToday = 0;

  for (const row of Array.isArray(dailyRows) ? dailyRows : []) {
    const rowSpend = parseFloat(row.spend || '0') || 0;
    if (row.date_start === effectiveTodayStr || row.date_start === todayStr) {
      foundToday += rowSpend;
    } else {
      sumPast7Days += rowSpend;
      if (rowSpend > 0) pastDaysWithSpend++;
    }
  }

  const spendToday = parseFloat(foundToday.toFixed(2));
  const daysWithSpend7d = pastDaysWithSpend;
  let avgDailySpend7d = 0;
  let activeDaysSpend7d = 0;

  if (sumPast7Days > 0) {
    avgDailySpend7d = parseFloat((sumPast7Days / 7).toFixed(2));
    activeDaysSpend7d = parseFloat((sumPast7Days / Math.max(1, pastDaysWithSpend)).toFixed(2));
  } else if (spendToday > 0) {
    avgDailySpend7d = spendToday;
    activeDaysSpend7d = spendToday;
  }

  return { spendToday, avgDailySpend7d, activeDaysSpend7d, daysWithSpend7d };
}

function parseCampaignsBaseline(campList: any[]): {
  activeCampaignsCount: number;
  activeDailyBudget: number;
  campaignMetaMap: Record<string, CampaignMetaInfo>;
} {
  let activeCount = 0;
  let activeCents = 0;
  const nextMetaMap: Record<string, CampaignMetaInfo> = {};

  (Array.isArray(campList) ? campList : []).forEach((c: any) => {
    const isActive =
      c.effective_status === 'ACTIVE' || (!c.effective_status && c.status === 'ACTIVE');
    const adsetRows: any[] = Array.isArray(c.adsets?.data) ? c.adsets.data : [];

    if (isActive) {
      activeCount++;
      const campBudget = c.daily_budget ? parseInt(c.daily_budget, 10) || 0 : 0;
      if (campBudget > 0) {
        activeCents += campBudget;
      } else {
        adsetRows.forEach((as: any) => {
          if (as?.effective_status === 'ACTIVE' && as?.daily_budget) {
            activeCents += parseInt(as.daily_budget, 10) || 0;
          }
        });
      }
    }

    const optimizationGoals = Array.from(
      new Set(
        adsetRows
          .map((as: any) => as?.optimization_goal)
          .filter((v: any): v is string => Boolean(v))
      )
    );
    const destinationTypes = Array.from(
      new Set(
        adsetRows
          .map((as: any) => as?.destination_type)
          .filter((v: any): v is string => Boolean(v))
      )
    );

    if (c.id) {
      nextMetaMap[String(c.id)] = {
        objective: c.objective || undefined,
        optimizationGoals,
        destinationTypes
      };
    }
  });

  return {
    activeCampaignsCount: activeCount,
    activeDailyBudget: activeCents > 0 ? parseFloat((activeCents / 100).toFixed(2)) : 0,
    campaignMetaMap: nextMetaMap
  };
}

// ============================================================================
// MOTOR PRINCIPAL DA TORRE DE CONTROLE (META BATCH API + FIELD EXPANSION + SWR)
// ============================================================================
export async function fetchCarteiraAccounts(
  config: MetaConfig,
  accounts: MetaAdAccount[],
  dateRange?: any,
  options?: FetchCarteiraOptions
): Promise<MetaAccountCarteiraItem[]> {
  if (!accounts || accounts.length === 0) {
    return [];
  }

  if (options?.forceRefresh) {
    clearCarteiraCache();
  } else {
    hydrateSessionCaches();
  }

  const mainToken = config?.accessToken?.trim() || ADMIN_META_TOKEN;
  const extraBms = options?.extraBms ?? getBmConnectionsSync();

  // 1. Reaproveita configs já carregadas pela tela + carrega leads reais diários do Goals em paralelo
  const [clientConfigsMap, dailyGoalsLeadsMap] = await Promise.all([
    !options?.forceRefresh && options?.clientConfigsMap && Object.keys(options.clientConfigsMap).length > 0
      ? Promise.resolve(options.clientConfigsMap)
      : fetchAllClientConfigs(Boolean(options?.forceRefresh)),
    fetchDailyGoalsLeadsMap(Boolean(options?.forceRefresh))
  ]);
  const financeiroAccounts = getFinanceiroAccounts();
  let hasFinanceiroUpdates = false;

  const dateParams = buildDateParams(dateRange);
  const parsedRange = JSON.parse(dateParams.time_range) as { since: string; until: string };
  const totalAccounts = accounts.length;
  let completedCount = 0;
  let anyNetworkCall = false;
  const streamedItems: MetaAccountCarteiraItem[] = [];
  let lastStreamEmitAt = 0;

  // 1B. Pré-busca em lote via Meta Graph Batch API + Field Expansion (reduz 272 GETs -> ~9 POSTs!)
  // Qualquer conta que falhar no lote (ex.: BM restrita ou conta gigante) cai automaticamente no fallback individual abaixo.
  const nowBatch = Date.now();
  interface PendingBatchAccount {
    acc: MetaAdAccount;
    normId: string;
    actId: string;
    token: string;
    accountTz: string;
    baseSince: string;
    baseUntil: string;
    todayStr: string;
    periodCacheKey: string;
    baselineCacheKey: string;
    needsPeriod: boolean;
    needsBase: boolean;
  }

  const pendingByToken = new Map<string, PendingBatchAccount[]>();
  for (const acc of accounts) {
    const normId = normalizeAccountId(acc.id);
    const clientCfg = clientConfigsMap[normId];
    const accountTz = acc.timezone_name || 'America/Sao_Paulo';
    const { since: baseSince, until: baseUntil, todayStr } = getLast7DaysPlusTodayWindow(accountTz);
    const token = resolveTokenForAccount(
      {
        id: normId,
        business_id: clientCfg?.bm_id || acc.business_id,
        token_source_bm_id: acc.token_source_bm_id
      },
      mainToken,
      extraBms,
      options?.accountTokenMap
    );
    if (!token) continue;

    const periodCacheKey = `${normId}::${parsedRange.since}::${parsedRange.until}`;
    const baselineCacheKey = `${normId}::${todayStr}`;

    const pCached = !options?.forceRefresh ? periodInsightCache.get(periodCacheKey) : undefined;
    const bCached = !options?.forceRefresh ? baselineCache.get(baselineCacheKey) : undefined;
    const cachedIsZeroPrepay = Boolean(
      bCached?.freshAccountMeta?.is_prepay_account &&
        !bCached?.freshAccountMeta?.is_hybrid_payment &&
        (bCached.freshAccountMeta.meta_available_balance ?? 0) <= 0
    );
    const needsPeriod = !pCached || nowBatch - pCached.fetchedAt >= CACHE_TTL_MS;
    const needsBase =
      !bCached ||
      !bCached.freshAccountMeta ||
      nowBatch - bCached.fetchedAt >= BASELINE_TTL_MS ||
      (cachedIsZeroPrepay && nowBatch - bCached.fetchedAt >= 30 * 1000);

    if (needsPeriod || needsBase) {
      const list = pendingByToken.get(token) || [];
      list.push({
        acc,
        normId,
        actId: toActAccountId(normId),
        token,
        accountTz,
        baseSince,
        baseUntil,
        todayStr,
        periodCacheKey,
        baselineCacheKey,
        needsPeriod,
        needsBase
      });
      pendingByToken.set(token, list);
    }
  }

  if (pendingByToken.size > 0) {
    anyNetworkCall = true;
    const encodedTimeRange = encodeURIComponent(dateParams.time_range);
    const encodedPeriodFields = encodeURIComponent(PERIOD_INSIGHTS_FIELDS);
    const encodedSpendFilter = encodeURIComponent(SPEND_POSITIVE_FILTER);

    interface BatchChunkJob {
      token: string;
      entries: PendingBatchAccount[];
      subRequests: MetaBatchSubRequest[];
      mapping: Array<{ entry: PendingBatchAccount; kind: 'period' | 'baseline' }>;
    }

    const chunkJobs: BatchChunkJob[] = [];
    for (const [token, list] of pendingByToken.entries()) {
      let currentEntries: PendingBatchAccount[] = [];
      let currentReqs: MetaBatchSubRequest[] = [];
      let currentMap: Array<{ entry: PendingBatchAccount; kind: 'period' | 'baseline' }> = [];

      for (const entry of list) {
        const neededCalls = (entry.needsPeriod ? 1 : 0) + (entry.needsBase ? 1 : 0);
        if (currentReqs.length > 0 && currentReqs.length + neededCalls > META_BATCH_MAX_SUBREQUESTS) {
          chunkJobs.push({ token, entries: currentEntries, subRequests: currentReqs, mapping: currentMap });
          currentEntries = [];
          currentReqs = [];
          currentMap = [];
        }

        currentEntries.push(entry);
        if (entry.needsPeriod) {
          currentReqs.push({
            method: 'GET',
            relative_url: `${entry.actId}/insights?level=campaign&limit=200&filtering=${encodedSpendFilter}&fields=${encodedPeriodFields}&time_range=${encodedTimeRange}`
          });
          currentMap.push({ entry, kind: 'period' });
        }
        if (entry.needsBase) {
          const nestedFields = encodeURIComponent(
            buildNestedBaselineFields(entry.baseSince, entry.baseUntil)
          );
          currentReqs.push({
            method: 'GET',
            relative_url: `${entry.actId}?fields=${nestedFields}`
          });
          currentMap.push({ entry, kind: 'baseline' });
        }
      }

      if (currentReqs.length > 0) {
        chunkJobs.push({ token, entries: currentEntries, subRequests: currentReqs, mapping: currentMap });
      }
    }

    let batchDoneAccounts = 0;
    const preCachedCount = totalAccounts - Array.from(pendingByToken.values()).reduce((s, l) => s + l.length, 0);

    await runWithConcurrency(chunkJobs, META_BATCH_PARALLEL_WAVES, async job => {
      try {
        const responses = await metaBatchPost(job.token, job.subRequests, 20000);
        const fetchedAt = Date.now();
        const periodSpendByAcc = new Map<string, number>();

        // 1º passo: grava todos os period insights com code 200
        responses.forEach((resp, idx) => {
          const mapItem = job.mapping[idx];
          if (!mapItem || mapItem.kind !== 'period' || resp.code !== 200 || !resp.body) return;
          const parsed = parsePeriodCampaignRows(resp.body?.data);
          periodInsightCache.set(mapItem.entry.periodCacheKey, {
            spend: parsed.spend,
            campaignRows: parsed.campaignRows,
            fetchedAt
          });
          periodSpendByAcc.set(mapItem.entry.normId, parsed.spend);
        });

        // 2º passo: grava todos os baselines (Field Expansion: Meta + Campaigns + 7d Daily) com code 200
        responses.forEach((resp, idx) => {
          const mapItem = job.mapping[idx];
          if (!mapItem || mapItem.kind !== 'baseline' || resp.code !== 200 || !resp.body) return;
          const rawMeta = resp.body;
          const entry = mapItem.entry;
          const freshMetaPatch = parseFreshAccountMetaPatch(rawMeta, entry.acc);
          const effectiveTz = freshMetaPatch.timezone_name || entry.accountTz;
          const effectiveTodayStr = getDateInAccountTimezone(new Date(), effectiveTz).dateStr;

          const dailyStats = parseDailyBaselineStats(
            rawMeta.insights?.data,
            effectiveTodayStr,
            entry.todayStr
          );
          let spendToday = dailyStats.spendToday;
          const isPeriodTodayOnly =
            parsedRange.since === entry.todayStr && parsedRange.until === entry.todayStr;
          const periodSpend = periodSpendByAcc.get(entry.normId) ?? 0;
          if (isPeriodTodayOnly && periodSpend > spendToday) {
            spendToday = periodSpend;
          }

          const hasCampaignsField = Array.isArray(rawMeta.campaigns?.data);
          const campStats = hasCampaignsField
            ? parseCampaignsBaseline(rawMeta.campaigns.data)
            : { activeCampaignsCount: 0, activeDailyBudget: 0, campaignMetaMap: {} };

          baselineCache.set(entry.baselineCacheKey, {
            spendToday,
            avgDailySpend7d: dailyStats.avgDailySpend7d,
            activeDaysSpend7d: dailyStats.activeDaysSpend7d,
            daysWithSpend7d: dailyStats.daysWithSpend7d,
            activeCampaignsCount: campStats.activeCampaignsCount,
            activeDailyBudget: campStats.activeDailyBudget,
            campaignsLoaded: hasCampaignsField,
            campaignMetaMap: campStats.campaignMetaMap,
            freshAccountMeta: freshMetaPatch,
            fetchedAt
          });
        });

        batchDoneAccounts += job.entries.length;
        if (options?.onProgress) {
          options.onProgress(
            Math.min(totalAccounts, preCachedCount + batchDoneAccounts),
            totalAccounts,
            job.entries[job.entries.length - 1]?.acc?.name
          );
        }
      } catch (batchErr) {
        // Se o batch falhar (ex.: timeout/rede), todas as contas desse chunk caem no fallback individual resiliente abaixo
        console.warn('⚠️ Meta Batch POST falhou, usando fallback individual resiliente:', batchErr);
      }
    });
  }

  // 2. Consolida todas as contas (cache hit instantâneo para quem passou no Batch; fallback individual apenas para exceções)
  const carteiraItems = await runWithConcurrency(
    accounts,
    BATCH_CONCURRENCY,
    async (acc): Promise<MetaAccountCarteiraItem> => {
      const normId = normalizeAccountId(acc.id);
      const actId = toActAccountId(normId);
      const clientCfg: ClientHealthConfig | undefined = clientConfigsMap[normId];
      const accountTz = acc.timezone_name || 'America/Sao_Paulo';
      const { since: baseSince, until: baseUntil, todayStr } = getLast7DaysPlusTodayWindow(accountTz);

      const token = resolveTokenForAccount(
        {
          id: normId,
          business_id: clientCfg?.bm_id || acc.business_id,
          token_source_bm_id: acc.token_source_bm_id
        },
        mainToken,
        extraBms,
        options?.accountTokenMap
      );

      const periodCacheKey = `${normId}::${parsedRange.since}::${parsedRange.until}`;
      const baselineCacheKey = `${normId}::${todayStr}`;
      const now = Date.now();

      let periodCached = periodInsightCache.get(periodCacheKey);
      if (periodCached && now - periodCached.fetchedAt >= CACHE_TTL_MS) {
        periodCached = undefined;
      }

      let baseCached = baselineCache.get(baselineCacheKey);
      const cachedZeroPrepayStale = Boolean(
        baseCached?.freshAccountMeta?.is_prepay_account &&
          !baseCached?.freshAccountMeta?.is_hybrid_payment &&
          (baseCached.freshAccountMeta.meta_available_balance ?? 0) <= 0 &&
          now - baseCached.fetchedAt >= 30 * 1000
      );
      if (
        baseCached &&
        (!baseCached.freshAccountMeta ||
          now - baseCached.fetchedAt >= BASELINE_TTL_MS ||
          cachedZeroPrepayStale)
      ) {
        baseCached = undefined;
      }

      let syncError: string | null = null;
      let spend = periodCached?.spend ?? 0;
      let campaignRows: CampaignInsightRow[] = periodCached?.campaignRows ?? [];

      let spendToday = baseCached?.spendToday ?? 0;
      let avgDailySpend7d = baseCached?.avgDailySpend7d ?? 0;
      let activeDaysSpend7d = baseCached?.activeDaysSpend7d ?? 0;
      let daysWithSpend7d = baseCached?.daysWithSpend7d ?? 0;
      let activeCampaignsCount = baseCached?.activeCampaignsCount ?? 0;
      let activeDailyBudget = baseCached?.activeDailyBudget ?? 0;
      let campaignsLoaded = baseCached?.campaignsLoaded ?? false;
      let campaignMetaMap: Record<string, CampaignMetaInfo> = baseCached?.campaignMetaMap ?? {};
      let effectiveAccount: MetaAdAccount = baseCached?.freshAccountMeta
        ? { ...acc, ...baseCached.freshAccountMeta }
        : acc;

      let didNetworkFetch = false;
      if (token && (!periodCached || !baseCached)) {
        didNetworkFetch = true;
        anyNetworkCall = true;
        try {
          const isPeriodTodayOnly =
            parsedRange.since === todayStr && parsedRange.until === todayStr;

          const promises: Array<Promise<any>> = [];

          // (A) Insights em NÍVEL DE CAMPANHA (com filtro spend > 0 para evitar erro #1) + 4º fallback no nível da conta
          const periodPromiseIdx = !periodCached
            ? promises.push(
                metaGetWithRetry(`${GRAPH_API_BASE}/${actId}/insights`, {
                  access_token: token,
                  level: 'campaign',
                  filtering: SPEND_POSITIVE_FILTER,
                  fields:
                    'campaign_id,campaign_name,objective,spend,impressions,clicks,inline_link_clicks,instagram_profile_follow,instagram_profile_visits,actions,conversions,cost_per_action_type',
                  limit: 200,
                  ...dateParams
                }).catch(() =>
                  metaGetWithRetry(`${GRAPH_API_BASE}/${actId}/insights`, {
                    access_token: token,
                    level: 'campaign',
                    filtering: SPEND_POSITIVE_FILTER,
                    fields:
                      'campaign_id,campaign_name,objective,spend,impressions,clicks,inline_link_clicks,actions,conversions,cost_per_action_type',
                    limit: 200,
                    ...dateParams
                  }).catch(() =>
                    metaGetWithRetry(`${GRAPH_API_BASE}/${actId}/insights`, {
                      access_token: token,
                      level: 'campaign',
                      fields:
                        'campaign_id,campaign_name,objective,spend,impressions,clicks,actions',
                      limit: 100,
                      ...dateParams
                    }).catch(() =>
                      metaGetWithRetry(
                        `${GRAPH_API_BASE}/${actId}/insights`,
                        {
                          access_token: token,
                          fields: 'spend,impressions,clicks,actions,conversions',
                          ...dateParams
                        },
                        15000
                      )
                    )
                  )
                )
              ) - 1
            : -1;

          // (B) Baseline diário (7 dias completos + hoje) em 1 única chamada (se não estiver em cache)
          const baselineDailyPromiseIdx = !baseCached
            ? promises.push(
                metaGetWithRetry(`${GRAPH_API_BASE}/${actId}/insights`, {
                  access_token: token,
                  fields: 'spend',
                  time_increment: 1,
                  time_range: JSON.stringify({ since: baseSince, until: baseUntil })
                })
              ) - 1
            : -1;

          // (C) Campanhas ativas/pausadas com adsets (inclui daily_budget para ABO + CBO e otimização)
          const campaignsPromiseIdx = !baseCached
            ? promises.push(
                metaGetWithRetry(`${GRAPH_API_BASE}/${actId}/campaigns`, {
                  access_token: token,
                  effective_status: JSON.stringify([
                    'ACTIVE',
                    'PAUSED',
                    'IN_PROCESS',
                    'WITH_ISSUES',
                    'PENDING_REVIEW',
                    'CAMPAIGN_PAUSED'
                  ]),
                  fields:
                    'id,status,effective_status,objective,daily_budget,adsets.limit(10){effective_status,daily_budget,optimization_goal,destination_type}',
                  limit: 120
                }).catch(() =>
                  metaGetWithRetry(`${GRAPH_API_BASE}/${actId}/campaigns`, {
                    access_token: token,
                    fields: 'id,status,effective_status,objective,daily_budget',
                    limit: 120
                  }).catch(() => ({ data: [] }))
                )
              ) - 1
            : -1;

          // (D) Metadados atualizados da conta (status, timezone, funding_source, funding_source_details, spend_cap, amount_spent, balance, business)
          const needsFreshMeta = !baseCached;

          const freshMetaPromiseIdx = needsFreshMeta
            ? promises.push(
                metaGetWithRetry(`${GRAPH_API_BASE}/${actId}`, {
                  access_token: token,
                  fields:
                    'account_status,disable_reason,currency,timezone_name,balance,amount_spent,spend_cap,is_prepay_account,funding_source,funding_source_details{id,display_string,type},business{id,name}'
                }).catch(() =>
                  metaGetWithRetry(`${GRAPH_API_BASE}/${actId}`, {
                    access_token: token,
                    fields:
                      'account_status,currency,timezone_name,balance,amount_spent,spend_cap,is_prepay_account,funding_source,funding_source_details{id,display_string,type}'
                  }).catch(() =>
                    metaGetWithRetry(`${GRAPH_API_BASE}/${actId}`, {
                      access_token: token,
                      fields: 'account_status,timezone_name,balance,amount_spent,spend_cap,is_prepay_account'
                    })
                  )
                )
              ) - 1
            : -1;

          const settled = await Promise.allSettled(promises);

          // Processa (A) Insights em nível de campanha do período
          if (periodPromiseIdx >= 0) {
            const resA = settled[periodPromiseIdx];
            if (resA.status === 'fulfilled') {
              const rawRows: any[] = Array.isArray(resA.value?.data) ? resA.value.data : [];
              campaignRows = rawRows.map((r: any) => ({
                campaign_id: String(r.campaign_id || ''),
                campaign_name: r.campaign_name || undefined,
                objective: r.objective || undefined,
                spend: parseFloat(r.spend || '0') || 0,
                impressions: parseInt(r.impressions || '0', 10) || 0,
                clicks: parseInt(r.clicks || '0', 10) || 0,
                instagram_profile_follow: parseInt(r.instagram_profile_follow || '0', 10) || 0,
                instagram_profile_visits: parseInt(r.instagram_profile_visits || '0', 10) || 0,
                actions: Array.isArray(r.actions) ? r.actions : [],
                conversions: Array.isArray(r.conversions) ? r.conversions : [],
                cost_per_action_type: Array.isArray(r.cost_per_action_type)
                  ? r.cost_per_action_type
                  : []
              }));

              spend = parseFloat(
                campaignRows.reduce((sum, r) => sum + (r.spend || 0), 0).toFixed(2)
              );

              periodInsightCache.set(periodCacheKey, {
                spend,
                campaignRows,
                fetchedAt: now
              });
            } else {
              syncError = formatReadableSyncError(resA.reason);
            }
          }

          // Processa (D) Fresh Meta primeiro para usar timezone real da conta no cálculo de Hoje/7d
          if (!baseCached) {
            let freshMetaPatch: Partial<MetaAdAccount> | undefined;

            if (freshMetaPromiseIdx >= 0) {
              const resD = settled[freshMetaPromiseIdx];
              if (resD.status === 'fulfilled' && resD.value) {
                const rawMeta = resD.value;
                const payment = detectPaymentMethod(rawMeta);
                freshMetaPatch = {
                  account_status: rawMeta.account_status ?? acc.account_status,
                  disable_reason:
                    typeof rawMeta.disable_reason === 'number'
                      ? rawMeta.disable_reason
                      : acc.disable_reason,
                  currency: rawMeta.currency || acc.currency || 'BRL',
                  timezone_name: rawMeta.timezone_name || acc.timezone_name || 'America/Sao_Paulo',
                  balance:
                    rawMeta.balance !== undefined
                      ? parseFloat(rawMeta.balance) / 100
                      : acc.balance,
                  amount_spent:
                    rawMeta.amount_spent !== undefined
                      ? parseFloat(rawMeta.amount_spent) / 100
                      : acc.amount_spent,
                  spend_cap:
                    rawMeta.spend_cap !== undefined
                      ? parseFloat(rawMeta.spend_cap) / 100
                      : acc.spend_cap,
                  is_prepay_account: payment.is_prepay_account,
                  is_hybrid_payment: payment.is_hybrid_payment,
                  funding_source: rawMeta.funding_source || acc.funding_source,
                  funding_source_details: rawMeta.funding_source_details || acc.funding_source_details,
                  detected_payment_method: payment.detected_payment_method,
                  payment_label: payment.payment_label,
                  meta_available_balance: payment.meta_available_balance,
                  business_id: rawMeta.business?.id || acc.business_id,
                  business_name: rawMeta.business?.name || acc.business_name
                };
                effectiveAccount = { ...acc, ...freshMetaPatch };
              } else if (resD.status === 'rejected' && !syncError) {
                syncError = formatReadableSyncError(resD.reason);
              }
            }

            const effectiveTodayStr = getDateInAccountTimezone(
              new Date(),
              effectiveAccount.timezone_name || accountTz
            ).dateStr;

            if (baselineDailyPromiseIdx >= 0) {
              const resB = settled[baselineDailyPromiseIdx];
              if (resB.status === 'fulfilled') {
                const dailyRows: any[] = Array.isArray(resB.value?.data) ? resB.value.data : [];
                let sumPast7Days = 0;
                let pastDaysWithSpend = 0;
                let foundToday = 0;

                for (const row of dailyRows) {
                  const rowSpend = parseFloat(row.spend || '0') || 0;
                  if (row.date_start === effectiveTodayStr || row.date_start === todayStr) {
                    foundToday += rowSpend;
                  } else {
                    sumPast7Days += rowSpend;
                    if (rowSpend > 0) pastDaysWithSpend++;
                  }
                }

                spendToday = parseFloat(foundToday.toFixed(2));
                daysWithSpend7d = pastDaysWithSpend;
                if (sumPast7Days > 0) {
                  avgDailySpend7d = parseFloat((sumPast7Days / 7).toFixed(2));
                  activeDaysSpend7d = parseFloat(
                    (sumPast7Days / Math.max(1, pastDaysWithSpend)).toFixed(2)
                  );
                } else if (spendToday > 0) {
                  avgDailySpend7d = spendToday;
                  activeDaysSpend7d = spendToday;
                } else {
                  avgDailySpend7d = 0;
                  activeDaysSpend7d = 0;
                }
              } else if (isPeriodTodayOnly) {
                spendToday = spend;
              }
            }

            if (isPeriodTodayOnly && spend > spendToday) {
              spendToday = spend;
            }

            if (campaignsPromiseIdx >= 0) {
              const resC = settled[campaignsPromiseIdx];
              if (resC.status === 'fulfilled' && Array.isArray(resC.value?.data)) {
                campaignsLoaded = true;
                const campList: any[] = resC.value.data;
                let activeCount = 0;
                let activeCents = 0;
                const nextMetaMap: Record<string, CampaignMetaInfo> = {};

                campList.forEach((c: any) => {
                  const isActive =
                    c.effective_status === 'ACTIVE' ||
                    (!c.effective_status && c.status === 'ACTIVE');
                  const adsetRows: any[] = Array.isArray(c.adsets?.data) ? c.adsets.data : [];

                  if (isActive) {
                    activeCount++;
                    const campBudget = c.daily_budget ? parseInt(c.daily_budget, 10) || 0 : 0;
                    if (campBudget > 0) {
                      activeCents += campBudget;
                    } else {
                      // Campanhas ABO: soma daily_budget dos conjuntos ativos
                      adsetRows.forEach((as: any) => {
                        if (as?.effective_status === 'ACTIVE' && as?.daily_budget) {
                          activeCents += parseInt(as.daily_budget, 10) || 0;
                        }
                      });
                    }
                  }

                  const optimizationGoals = Array.from(
                    new Set(
                      adsetRows
                        .map((as: any) => as?.optimization_goal)
                        .filter((v: any): v is string => Boolean(v))
                    )
                  );
                  const destinationTypes = Array.from(
                    new Set(
                      adsetRows
                        .map((as: any) => as?.destination_type)
                        .filter((v: any): v is string => Boolean(v))
                    )
                  );

                  if (c.id) {
                    nextMetaMap[String(c.id)] = {
                      objective: c.objective || undefined,
                      optimizationGoals,
                      destinationTypes
                    };
                  }
                });

                activeCampaignsCount = activeCount;
                activeDailyBudget = activeCents > 0 ? parseFloat((activeCents / 100).toFixed(2)) : 0;
                campaignMetaMap = nextMetaMap;
              }
            }

            // Só grava em baselineCache se conseguimos carregar metadados reais da conta (evita envenenar cache com falha!)
            if (freshMetaPatch) {
              baselineCache.set(baselineCacheKey, {
                spendToday,
                avgDailySpend7d,
                activeDaysSpend7d,
                daysWithSpend7d,
                activeCampaignsCount,
                activeDailyBudget,
                campaignsLoaded,
                campaignMetaMap,
                freshAccountMeta: freshMetaPatch,
                fetchedAt: now
              });
            }
          }
        } catch (err: any) {
          syncError = formatReadableSyncError(err);
          console.warn(`Erro ao consultar dados da conta ${normId}:`, syncError);
        }
      }

      // 3. Consolidação por Campanha: CPL EXCLUSIVO de campanhas de conversão (exclui Visitas ao Perfil / Tráfego / Alcance)
      const consolidated = computeCampaignLevelAggregation(campaignRows, campaignMetaMap);
      spend = consolidated.totalSpend;

      // 3B. Sobreposição fiel de Leads via Goals (Dashboard > Visão Geral > Funil de Vendas por SDR → TOTAL Leads)
      const accountGoalsLeadsByDate = dailyGoalsLeadsMap[normId];
      const goalsLeadsDaily: Array<{ date: string; leads: number }> = [];
      let goalsLeadsTotal = 0;

      if (accountGoalsLeadsByDate) {
        Object.entries(accountGoalsLeadsByDate).forEach(([dateKey, leadsVal]) => {
          if (dateKey >= parsedRange.since && dateKey <= parsedRange.until) {
            goalsLeadsDaily.push({ date: dateKey, leads: leadsVal });
            goalsLeadsTotal += leadsVal;
          }
        });
        goalsLeadsDaily.sort((a, b) => a.date.localeCompare(b.date));
      }

      const isRangeTodayOnly = parsedRange.since === todayStr && parsedRange.until === todayStr;
      const expectedRangeDays = countCalendarDaysInclusive(parsedRange.since, parsedRange.until);
      const hasFullGoalsCoverageForPastRange =
        !isRangeTodayOnly && expectedRangeDays > 0 && goalsLeadsDaily.length >= expectedRangeDays;
      const useGoalsLeads = goalsLeadsTotal > 0 || hasFullGoalsCoverageForPastRange;

      const effectiveLeadsSource: 'goals' | 'meta' = useGoalsLeads ? 'goals' : 'meta';
      const effectiveResultsType: 'leads' | 'conversas' | 'visitas' | 'nenhum' = useGoalsLeads
        ? goalsLeadsTotal > 0
          ? 'leads'
          : 'nenhum'
        : consolidated.resultsType;
      const effectiveResultsCount = useGoalsLeads ? goalsLeadsTotal : consolidated.resultsCount;
      const effectiveLeadsCount = useGoalsLeads ? goalsLeadsTotal : consolidated.totalLeads;
      const effectiveCpl: number | null = useGoalsLeads
        ? goalsLeadsTotal > 0 && consolidated.conversionSpend > 0
          ? parseFloat((consolidated.conversionSpend / goalsLeadsTotal).toFixed(2))
          : null
        : consolidated.cpl;

      // 4. Resolução de Forma de Pagamento (Override do Cliente > Detecção Automática Meta > Fallback exato por ID)
      // Vincula finAcc somente por ID exato (elimina colisões por palavras de 4 letras)
      const finAcc = financeiroAccounts.find(f => {
        const fId = normalizeAccountId(f.id);
        const fMetaId = f.metaAccountId ? normalizeAccountId(f.metaAccountId) : '';
        return (fId && fId === normId) || (fMetaId && fMetaId === normId);
      });
      const paymentMode = clientCfg?.payment_mode || 'auto';

      let isPrepay: boolean;
      let isHybridPayment = false;
      if (paymentMode === 'prepay') {
        isPrepay = true;
      } else if (paymentMode === 'postpay') {
        isPrepay = false;
      } else if (effectiveAccount.detected_payment_method === 'PREPAY') {
        isPrepay = true;
        isHybridPayment = Boolean(effectiveAccount.is_hybrid_payment);
      } else if (effectiveAccount.detected_payment_method === 'POSTPAY') {
        isPrepay = false;
      } else {
        isPrepay = Boolean(effectiveAccount.is_prepay_account);
      }

      let paymentLabel = effectiveAccount.payment_label;
      if (paymentMode === 'prepay' && effectiveAccount.detected_payment_method !== 'PREPAY') {
        paymentLabel = 'Pré-pago (PIX / Boleto)';
      } else if (paymentMode === 'postpay' && effectiveAccount.detected_payment_method !== 'POSTPAY') {
        paymentLabel = 'Pós-pago (Cartão)';
      } else if (!paymentLabel || paymentLabel === 'Não identificado') {
        paymentLabel = isPrepay ? 'Pré-pago (PIX / Boleto)' : 'Pós-pago (Cartão)';
      }

      // 5. Cálculo de Saldo Restante (Bruto vs Líquido real descontando ISS 2,9% + PIS/COFINS 9,25% = 12,15%),
      //    imposto pendente de ciclo não liquidado, Limite de Gastos (spend_cap) e Dias Restantes
      let balance = 0;
      let netAvailableBalance: number | null = null;
      let estimatedTaxReserve: number | null = null;
      let pendingCycleTax: number | null = null;
      let postpayUnpaidBalance: number | null = null;
      let balanceSource: 'meta_display' | 'meta_spend_cap' | 'financeiro' | 'unavailable' = 'unavailable';

      const numericSpendCap =
        typeof effectiveAccount.spend_cap === 'number'
          ? effectiveAccount.spend_cap
          : parseFloat((effectiveAccount.spend_cap as string) || '0') || 0;
      const numericAmountSpent =
        typeof effectiveAccount.amount_spent === 'number'
          ? effectiveAccount.amount_spent
          : parseFloat((effectiveAccount.amount_spent as string) || '0') || 0;
      const rawApiBalance =
        typeof effectiveAccount.balance === 'number'
          ? effectiveAccount.balance
          : parseFloat((effectiveAccount.balance as string) || '0') || 0;
      const spendCapRemaining =
        numericSpendCap > 0
          ? Math.max(0, parseFloat((numericSpendCap - numericAmountSpent).toFixed(2)))
          : null;

      if (isPrepay) {
        // Prioridade 1: Saldo bruto informado pela Meta em funding_source_details.display_string
        // Regra tributária Brasil (ISS 2,9% + PIS/COFINS 9,25% = 12,15% sobre bruto / 13,83% sobre mídia):
        // - O valor útil máximo para anúncios NUNCA ultrapassa `display_string × 0,8785` (mesmo com spend_cap manual maior!).
        // - Quando a Meta acompanha o líquido no `spend_cap` (`spendCapRemaining / gross <= 0,895`), usamos o menor entre
        //   `spendCapRemaining` e `gross × 0,8785` (captura também contas onde `spend_cap` já descontou o imposto integral da recarga).
        // - Quando a Meta NÃO desconta via `spend_cap` e há gasto pendente multi-dia em `balance`, reservamos também
        //   os 13,83% de imposto em aberto sobre esse ciclo pendente antes de calcular o saldo líquido final.
        if (
          effectiveAccount.meta_available_balance !== null &&
          effectiveAccount.meta_available_balance !== undefined
        ) {
          balance = effectiveAccount.meta_available_balance;
          balanceSource = 'meta_display';

          const isMetaTrackingNetOnCap =
            spendCapRemaining !== null &&
            balance > 0 &&
            spendCapRemaining / balance <= 0.895;

          const hasUnsettledMultiDayCycle =
            !isMetaTrackingNetOnCap &&
            (avgDailySpend7d > 0 || spendToday > 0) &&
            rawApiBalance > Math.max(spendToday * 1.25, 25);

          const accruedCycleTax = hasUnsettledMultiDayCycle
            ? parseFloat((rawApiBalance * META_BR_TAX_RATE_ON_NET).toFixed(2))
            : 0;

          pendingCycleTax = accruedCycleTax > 0 ? accruedCycleTax : null;
          const grossAfterPendingTax = Math.max(0, balance - accruedCycleTax);
          const maxNetFromDisplay = parseFloat((grossAfterPendingTax * META_BR_NET_FACTOR).toFixed(2));

          // IMPORTANTE: Se a Meta informa saldo PIX positivo em `display_string` (> R$ 0), mas o `spend_cap`
          // manual/antigo está zerado (<= R$ 1) ou atrasado pós-recarga, NÃO zeramos o saldo líquido exibido!
          // O alerta de `Limite de gastos atingido` (SPEND_CAP_REACHED) avisa separadamente sobre o spend_cap.
          const spendCapTracksPositiveBalance =
            spendCapRemaining !== null && (balance <= 0 || spendCapRemaining > 1);

          netAvailableBalance = spendCapTracksPositiveBalance
            ? Math.max(0, parseFloat(Math.min(spendCapRemaining, maxNetFromDisplay).toFixed(2)))
            : maxNetFromDisplay;

          estimatedTaxReserve = Math.max(
            0,
            parseFloat((balance - netAvailableBalance).toFixed(2))
          );
        }
        // Prioridade 2: Saldo líquido restante direto da Meta (spend_cap - amount_spent) quando a BM oculta display_string
        else if (spendCapRemaining !== null) {
          balance = spendCapRemaining;
          netAvailableBalance = spendCapRemaining;
          estimatedTaxReserve = parseFloat((spendCapRemaining * META_BR_TAX_RATE_ON_NET).toFixed(2));
          balanceSource = 'meta_spend_cap';
        }
        // Prioridade 3: Meta não liberou funding_source_details nem spend_cap (NUNCA usar saldo legado hardcoded!)
        else {
          balance = 0;
          netAvailableBalance = null;
          estimatedTaxReserve = null;
          balanceSource = 'unavailable';
        }

        if (finAcc && balanceSource !== 'unavailable' && finAcc.saldoAtualEmConta !== (netAvailableBalance ?? balance)) {
          finAcc.saldoAtualEmConta = netAvailableBalance ?? balance;
          hasFinanceiroUpdates = true;
        }
      } else {
        postpayUnpaidBalance = !isNaN(rawApiBalance) && rawApiBalance >= 0 ? parseFloat(rawApiBalance.toFixed(2)) : 0;
        balance = postpayUnpaidBalance;
        balanceSource = 'meta_display';
      }

      // Ritmo diário efetivo (líquido de mídia):
      // Se houve dias pausados (R$ 0) nos últimos 7d (ex.: pausou por falta de saldo), usa a média dos dias ATIVOS
      // para não diluir o consumo diário e superestimar os dias restantes!
      const recentDailyRunRate =
        daysWithSpend7d >= 1 && daysWithSpend7d < 7 && activeDaysSpend7d > 0
          ? activeDaysSpend7d
          : avgDailySpend7d;

      const effectiveBurnRate =
        recentDailyRunRate > 0
          ? Math.max(recentDailyRunRate, spendToday > 0 ? spendToday : 0)
          : activeDailyBudget > 0
          ? activeDailyBudget
          : spendToday > 0
          ? spendToday
          : 0;

      const grossDailyBurnRate =
        effectiveBurnRate > 0
          ? parseFloat((effectiveBurnRate / META_BR_NET_FACTOR).toFixed(2))
          : null;

      if (finAcc && avgDailySpend7d > 0 && Math.abs(finAcc.gastoMedioDiario - avgDailySpend7d) >= 1) {
        finAcc.gastoMedioDiario = avgDailySpend7d;
        hasFinanceiroUpdates = true;
      }

      // Dias restantes calculados SEMPRE sobre o SALDO LÍQUIDO REAL (já descontando 12,15% de ISS + PIS/COFINS)
      let remainingDays: number | null = null;
      if (isPrepay && balanceSource !== 'unavailable') {
        const usableBalance = netAvailableBalance ?? 0;
        if (usableBalance <= 0) {
          remainingDays = 0;
        } else if (effectiveBurnRate > 0) {
          remainingDays = parseFloat((usableBalance / effectiveBurnRate).toFixed(1));
        } else {
          remainingDays = 99; // Saldo positivo sem ritmo de gasto ativo
        }
      }

      // 6. Metas de CPL e CPS (base padrão R$ 5,00/seguidor) + Alerta configurável por cliente
      const metaCpl = clientCfg?.meta_cpl ?? null;
      const customMetaCps = clientCfg?.meta_cps ?? null;
      const metaCps = customMetaCps ?? DEFAULT_META_CPS;
      const alertDaysThreshold =
        clientCfg?.alert_days_threshold ?? DEFAULT_ALERT_DAYS_THRESHOLD;

      let statusMetaPercent: number | null = null;
      let excessoPago: number | null = null;

      if (metaCpl && effectiveCpl && metaCpl > 0) {
        statusMetaPercent = parseFloat((((effectiveCpl - metaCpl) / metaCpl) * 100).toFixed(1));
        if (effectiveCpl > metaCpl) {
          excessoPago = parseFloat(
            ((effectiveCpl - metaCpl) * (effectiveResultsCount > 0 ? effectiveResultsCount : 1)).toFixed(2)
          );
        } else {
          excessoPago = 0;
        }
      }

      // 7. Semáforo Automático de Saúde
      const health = evaluateAccountHealth({
        account_status: effectiveAccount.account_status ?? 1,
        disable_reason: effectiveAccount.disable_reason,
        is_prepay_account: isPrepay,
        is_hybrid_payment: isHybridPayment,
        balance,
        net_available_balance: netAvailableBalance,
        meta_available_balance: effectiveAccount.meta_available_balance,
        spend_cap: numericSpendCap,
        spend_cap_remaining: spendCapRemaining,
        effective_burn_rate: effectiveBurnRate,
        balance_source: balanceSource,
        remaining_days: remainingDays,
        alert_days_threshold: alertDaysThreshold,
        spend_today: spendToday,
        avg_daily_spend_7d: avgDailySpend7d,
        active_campaigns_count: activeCampaignsCount,
        campaigns_loaded: campaignsLoaded,
        cpl: effectiveCpl,
        meta_cpl: metaCpl,
        status_meta_percent: statusMetaPercent,
        cps: consolidated.cps,
        meta_cps: metaCps,
        followers_from_profile_campaigns: consolidated.followersFromProfileCampaigns,
        has_custom_meta_cps: customMetaCps !== null,
        spend,
        sync_error: syncError
      });

      // 7B. Saúde do Investimento (SEMPRE "Este mês" / MTD — independente do filtro de data do topo)
      const currentMonthInfo = getCurrentBrtMonthInfo();
      const isCurrentMonthSelected = isFullCurrentMonthRange(parsedRange.since, parsedRange.until);

      if (isCurrentMonthSelected && !syncError) {
        saveAccountMtdMetaSnapshot({
          account_id: normId,
          month_key: currentMonthInfo.monthKey,
          spend,
          conversion_spend: consolidated.conversionSpend,
          profile_traffic_spend: consolidated.profileTrafficSpend,
          leads: effectiveLeadsCount,
          cpl: effectiveCpl,
          followers_gained: consolidated.followersGained,
          cps: consolidated.cps,
          avg_daily_spend_7d: avgDailySpend7d,
          updated_at: new Date().toISOString()
        });
      }

      const goalsInvSnapshot = getGoalsInvestmentSnapshot(normId, clientCfg?.investment_health);
      let investmentHealth = null;
      if (goalsInvSnapshot) {
        let mtdGoalsLeadsTotal = 0;
        if (accountGoalsLeadsByDate) {
          Object.entries(accountGoalsLeadsByDate).forEach(([dateKey, leadsVal]) => {
            if (
              dateKey >= currentMonthInfo.monthStartIso &&
              dateKey <= currentMonthInfo.todayIso
            ) {
              mtdGoalsLeadsTotal += leadsVal;
            }
          });
        }
        const mtdMeta = isCurrentMonthSelected && !syncError
          ? {
              account_id: normId,
              month_key: currentMonthInfo.monthKey,
              spend,
              conversion_spend: consolidated.conversionSpend,
              profile_traffic_spend: consolidated.profileTrafficSpend,
              leads: effectiveLeadsCount,
              cpl: effectiveCpl,
              followers_gained: consolidated.followersGained,
              cps: consolidated.cps,
              avg_daily_spend_7d: avgDailySpend7d,
              updated_at: new Date().toISOString()
            }
          : getAccountMtdMetaSnapshot(normId, goalsInvSnapshot.month_key);

        investmentHealth = evaluateInvestmentHealth({
          snapshot: goalsInvSnapshot,
          mtdMeta,
          mtdGoalsLeads: mtdGoalsLeadsTotal > 0 ? mtdGoalsLeadsTotal : null,
          metaCpl,
          avgDailySpend7d
        });
      }

      completedCount++;
      if (options?.onProgress && (didNetworkFetch || completedCount === totalAccounts)) {
        options.onProgress(completedCount, totalAccounts, clientCfg?.display_name || effectiveAccount.name);
      }

      const builtItem: MetaAccountCarteiraItem = {
        id: normId,
        raw_id: toActAccountId(normId),
        name: clientCfg?.display_name || effectiveAccount.name || `Conta ${normId}`,
        account_status: effectiveAccount.account_status ?? 1,
        disable_reason: effectiveAccount.disable_reason,
        currency: effectiveAccount.currency || 'BRL',
        timezone_name: effectiveAccount.timezone_name || accountTz,
        business_id: clientCfg?.bm_id || effectiveAccount.business_id,
        business_name: clientCfg?.bm_name || effectiveAccount.business_name,
        manager_name: clientCfg?.manager_name ?? null,
        is_prepay_account: isPrepay,
        is_hybrid_payment: isHybridPayment,
        funding_source: effectiveAccount.funding_source,
        funding_source_details: effectiveAccount.funding_source_details,
        detected_payment_method: effectiveAccount.detected_payment_method,
        payment_mode: paymentMode,
        payment_label: paymentLabel,
        meta_available_balance: effectiveAccount.meta_available_balance,
        net_available_balance: netAvailableBalance,
        estimated_tax_reserve: estimatedTaxReserve,
        pending_cycle_tax: pendingCycleTax,
        gross_daily_burn_rate: grossDailyBurnRate,
        spend_cap_remaining: spendCapRemaining,
        postpay_unpaid_balance: postpayUnpaidBalance,
        balance_source: balanceSource,
        balance,
        amount_spent: numericAmountSpent,
        spend_cap: numericSpendCap,
        daily_budget: effectiveBurnRate,
        spend,
        conversion_spend: consolidated.conversionSpend,
        conversion_campaigns_count: consolidated.conversionCampaignsCount,
        profile_traffic_spend: consolidated.profileTrafficSpend,
        spend_today: spendToday,
        avg_daily_spend_7d: avgDailySpend7d,
        active_campaigns_count: activeCampaignsCount,
        conversas: consolidated.totalConversas,
        profile_visits: consolidated.totalVisitas,
        leads: effectiveLeadsCount,
        followers_gained: consolidated.followersGained,
        followers_total_all: consolidated.followersTotalAll,
        followers_from_profile_campaigns: consolidated.followersFromProfileCampaigns,
        cps: consolidated.cps,
        meta_cps: metaCps,
        resultsType: effectiveResultsType,
        resultsCount: effectiveResultsCount,
        leads_source: effectiveLeadsSource,
        meta_results_count: consolidated.resultsCount,
        goals_leads_daily: useGoalsLeads && goalsLeadsDaily.length > 0 ? goalsLeadsDaily : undefined,
        cpl: effectiveCpl,
        meta_cpl: metaCpl,
        remaining_days: remainingDays,
        alert_days_threshold: alertDaysThreshold,
        status_meta_percent: statusMetaPercent,
        excesso_pago: excessoPago,
        claude_project_url: clientCfg?.claude_project_url ?? null,
        last_sale_date: clientCfg?.last_sale_date ?? null,
        days_without_sale: clientCfg?.days_without_sale ?? null,
        monthly_consultas: clientCfg?.monthly_consultas ?? null,
        sales_synced_at: clientCfg?.sales_synced_at ?? null,
        health_level: health.health_level,
        health_score: health.health_score,
        health_reasons: health.health_reasons,
        investment_health: investmentHealth,
        sync_error: syncError
      };

      // Streaming progressivo apenas para contas em fallback de rede (evita re-renders redundantes pós-Batch)
      streamedItems.push(builtItem);
      if (options?.onPartialUpdate && didNetworkFetch) {
        const nowEmit = Date.now();
        if (nowEmit - lastStreamEmitAt >= 260 || completedCount === totalAccounts) {
          lastStreamEmitAt = nowEmit;
          options.onPartialUpdate(sortByHealthPriority(streamedItems));
        }
      }

      if (didNetworkFetch && WORKER_PACE_MS > 0 && completedCount < totalAccounts) {
        await sleep(WORKER_PACE_MS);
      }

      return builtItem;
    }
  );

  if (anyNetworkCall) {
    persistSessionCaches();
  }

  // Salva no cache de gastos para o módulo Financeiro
  const spendCache = getCarteiraSpendCache();
  carteiraItems.forEach(item => {
    spendCache[item.id] = {
      id: item.id,
      name: item.name,
      spend: item.spend,
      daily_budget: item.daily_budget,
      avg_daily_spend_7d: item.avg_daily_spend_7d,
      spend_today: item.spend_today
    };
  });
  saveCarteiraSpendCache(spendCache);

  if (hasFinanceiroUpdates) {
    saveFinanceiroAccounts(financeiroAccounts);
  }

  // Retorna já ordenado automaticamente por prioridade de saúde (Crítico → Atenção → Saudável)
  return sortByHealthPriority(carteiraItems);
}
