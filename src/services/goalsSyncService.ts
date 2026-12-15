import { supabase } from '../lib/supabase';
import { GoalsAccountAssignment, GoalsSyncRun, MetaAdAccount } from '../types/meta';
import { normalizeAccountId } from './metaDataEngine';
import { syncAgencyPortfolio } from './agencyPortfolioService';
import { upsertClientConfig } from './clientConfigService';
import { clearCarteiraCache } from './carteiraEngine';

export const KNOWN_TRAFFIC_MANAGERS = ['Vinicius', 'Jhonattan', 'Maisa', 'Wilhian'] as const;
export const GOALS_SYNC_SCHEDULE_LABEL = 'Domingo e Quarta às 23:59';
export const DEFAULT_GOALS_URL = 'https://goals.dottech.ai/';

const LOCAL_SYNC_RUN_KEY = 'dashtf_goals_last_sync_run_v1';
const GOALS_URL_STORAGE_KEY = 'dashtf_goals_system_url_v1';

export function getSavedGoalsUrl(): string {
  try {
    return localStorage.getItem(GOALS_URL_STORAGE_KEY) || DEFAULT_GOALS_URL;
  } catch {
    return DEFAULT_GOALS_URL;
  }
}

export function saveGoalsUrl(url: string): void {
  try {
    const clean = url.trim();
    if (clean) localStorage.setItem(GOALS_URL_STORAGE_KEY, clean);
    else localStorage.removeItem(GOALS_URL_STORAGE_KEY);
  } catch {}
}

export function getGoalsSyncEndpointUrl(): string {
  const base =
    (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ||
    'https://aczsouypqgjlrqdmrtwq.supabase.co';
  return `${base.replace(/\/+$/, '')}/functions/v1/sync-goals-portfolio`;
}

function readLocalLastSyncRun(): GoalsSyncRun | null {
  try {
    const raw = localStorage.getItem(LOCAL_SYNC_RUN_KEY);
    return raw ? (JSON.parse(raw) as GoalsSyncRun) : null;
  } catch {
    return null;
  }
}

function writeLocalLastSyncRun(run: GoalsSyncRun): void {
  try {
    localStorage.setItem(LOCAL_SYNC_RUN_KEY, JSON.stringify(run));
  } catch {}
}

function normalizeMatchText(str?: string | null): string {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function canonicalizeManagerName(raw?: string | null): string {
  const clean = (raw || '').trim();
  if (!clean) return 'Sem gestor';
  const norm = normalizeMatchText(clean);
  for (const known of KNOWN_TRAFFIC_MANAGERS) {
    if (normalizeMatchText(known) === norm || norm.startsWith(normalizeMatchText(known))) {
      return known;
    }
  }
  return clean;
}

/**
 * Consulta a Edge Function `sync-goals-portfolio` (action: status) para verificar
 * se há uma sincronização recente do Agente do Goals no servidor e se o disparo em nuvem (GitHub Actions) está ativo.
 */
export async function checkGoalsSyncEdgeStatus(): Promise<{
  reachable: boolean;
  cloudTriggerConfigured: boolean;
  workflowUrl: string;
  latestRun: GoalsSyncRun | null;
  error?: string;
}> {
  const defaultWorkflowUrl =
    'https://github.com/vinicius-perform/dashtf/actions/workflows/sync-goals-portfolio.yml';
  try {
    const { data, error } = await supabase.functions.invoke('sync-goals-portfolio', {
      body: { action: 'status' }
    });

    if (error) {
      return {
        reachable: false,
        cloudTriggerConfigured: false,
        workflowUrl: defaultWorkflowUrl,
        latestRun: null,
        error: error.message
      };
    }

    const row = data?.latest_run;
    const cloudTriggerConfigured = Boolean(data?.cloud_trigger_configured);
    const workflowUrl = data?.workflow_url || defaultWorkflowUrl;

    if (row) {
      const parsed: GoalsSyncRun = {
        id: row.id,
        status: (row.status as GoalsSyncRun['status']) || 'SUCCESS',
        source: (row.source as GoalsSyncRun['source']) || 'goals_agent',
        total_projects: Number(row.total_projects || 0),
        matched_accounts: Number(row.matched_accounts || 0),
        unmatched_projects: Array.isArray(row.unmatched_projects) ? row.unmatched_projects : [],
        managers_summary:
          row.managers_summary && typeof row.managers_summary === 'object'
            ? (row.managers_summary as Record<string, number>)
            : {},
        schedule_label: row.schedule_label || GOALS_SYNC_SCHEDULE_LABEL,
        notes: row.notes ?? null,
        synced_at: row.synced_at
      };
      writeLocalLastSyncRun(parsed);
      return { reachable: true, cloudTriggerConfigured, workflowUrl, latestRun: parsed };
    }

    return { reachable: true, cloudTriggerConfigured, workflowUrl, latestRun: null };
  } catch (err: any) {
    return {
      reachable: false,
      cloudTriggerConfigured: false,
      workflowUrl: defaultWorkflowUrl,
      latestRun: null,
      error: err?.message || 'Função indisponível'
    };
  }
}

/**
 * Dispara o robô Playwright do Goals 100% na nuvem via GitHub Actions (não precisa do PC ligado!).
 */
export async function triggerCloudGoalsSync(options?: {
  skipCpl?: boolean;
}): Promise<{ ok: boolean; workflowUrl?: string; error?: string }> {
  try {
    const { data, error } = await supabase.functions.invoke('sync-goals-portfolio', {
      body: {
        action: 'trigger',
        skip_cpl: Boolean(options?.skipCpl)
      }
    });

    if (error) {
      let detail = error.message;
      try {
        const ctxBody = await (error as any)?.context?.json?.();
        if (ctxBody?.error) detail = ctxBody.error;
      } catch {}
      return { ok: false, error: detail || 'Falha ao acionar o robô em nuvem.' };
    }

    if (!data?.ok) {
      return {
        ok: false,
        workflowUrl: data?.workflow_url,
        error: data?.error || 'Não foi possível iniciar o robô em nuvem.'
      };
    }

    return { ok: true, workflowUrl: data.workflow_url };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Erro de rede ao acionar o robô em nuvem.' };
  }
}

/**
 * Dispara a vistoria rápida de consultas/vendas ("Sem venda") no Goals 100% em nuvem via GitHub Actions.
 */
export async function triggerCloudSalesAudit(): Promise<{
  ok: boolean;
  workflowUrl?: string;
  error?: string;
}> {
  try {
    const { data, error } = await supabase.functions.invoke('sync-goals-portfolio', {
      body: {
        action: 'trigger',
        workflow: 'sales',
        skip_cpl: true
      }
    });

    if (error) {
      let detail = error.message;
      try {
        const ctxBody = await (error as any)?.context?.json?.();
        if (ctxBody?.error) detail = ctxBody.error;
      } catch {}
      return { ok: false, error: detail || 'Falha ao iniciar vistoria de vendas em nuvem.' };
    }

    if (!data?.ok) {
      return {
        ok: false,
        workflowUrl: data?.workflow_url,
        error: data?.error || 'Não foi possível iniciar a vistoria de vendas.'
      };
    }

    return { ok: true, workflowUrl: data.workflow_url };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Erro de rede ao acionar a vistoria em nuvem.' };
  }
}

/**
 * Busca a última execução do Agente Sincronizador do Goals (Supabase + cache local).
 */
export async function fetchLatestGoalsSyncRun(): Promise<GoalsSyncRun | null> {
  const localRun = readLocalLastSyncRun();

  try {
    const { data, error } = await supabase
      .from('goals_sync_runs')
      .select(
        'id, status, source, total_projects, matched_accounts, unmatched_projects, managers_summary, schedule_label, notes, synced_at'
      )
      .order('synced_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!error && data) {
      const remoteRun: GoalsSyncRun = {
        id: data.id,
        status: (data.status as GoalsSyncRun['status']) || 'SUCCESS',
        source: (data.source as GoalsSyncRun['source']) || 'goals_agent',
        total_projects: Number(data.total_projects || 0),
        matched_accounts: Number(data.matched_accounts || 0),
        unmatched_projects: Array.isArray(data.unmatched_projects) ? data.unmatched_projects : [],
        managers_summary:
          data.managers_summary && typeof data.managers_summary === 'object'
            ? (data.managers_summary as Record<string, number>)
            : {},
        schedule_label: data.schedule_label || GOALS_SYNC_SCHEDULE_LABEL,
        notes: data.notes ?? null,
        synced_at: data.synced_at
      };
      writeLocalLastSyncRun(remoteRun);
      return remoteRun;
    }
  } catch (err) {
    console.warn('goals_sync_runs indisponível (usando cache local):', err);
  }

  return localRun;
}

/**
 * Interpreta entrada JSON ou CSV/TSV contendo a lista de contas extraída do Goals:
 * - JSON: array ou objeto `{ accounts: [...] }`
 * - CSV/TSV: `account_id; client_name; manager_name; bm_name` (aceita `,`, `;` ou Tab)
 */
export function parseGoalsImportInput(rawText: string): GoalsAccountAssignment[] {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return [];

  // 1. Tenta JSON
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    const list: any[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.accounts)
      ? parsed.accounts
      : Array.isArray(parsed?.items)
      ? parsed.items
      : [];

    return list
      .map(item => ({
        account_id: item.account_id || item.meta_account_id || item.ad_account_id || item.id || '',
        client_name: String(
          item.client_name || item.project_name || item.nome || item.name || item.ad_account_name || ''
        ).trim(),
        manager_name: canonicalizeManagerName(item.manager_name || item.gestor || item.manager || ''),
        bm_name: item.bm_name || item.business_name || item.bm || undefined,
        ad_account_name: item.ad_account_name || item.account_name || undefined,
        meta_cpl:
          typeof item.meta_cpl === 'number' && item.meta_cpl > 0
            ? parseFloat(item.meta_cpl.toFixed(2))
            : null
      }))
      .filter(a => Boolean(a.account_id || a.client_name));
  }

  // 2. Fallback CSV / TSV (colado do Goals ou planilha)
  const lines = trimmed
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  const results: GoalsAccountAssignment[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const sep = line.includes('\t') ? '\t' : line.includes(';') ? ';' : ',';
    const cols = line.split(sep).map(c => c.replace(/^"|"$/g, '').trim());

    // Pula cabeçalho se houver
    if (i === 0 && /gestor|manager|account_id|cliente|projeto/i.test(cols.join(' '))) {
      continue;
    }

    if (cols.length >= 2) {
      // Detecta qual coluna é o ID numérico da Meta (10+ dígitos ou act_...)
      const idIdx = cols.findIndex(c => /^(act_)?\d{10,}$/i.test(c));
      if (idIdx === 0) {
        results.push({
          account_id: cols[0],
          client_name: cols[1] || cols[0],
          manager_name: canonicalizeManagerName(cols[2] || ''),
          bm_name: cols[3] || undefined
        });
      } else if (idIdx > 0) {
        const otherCols = cols.filter((_, idx) => idx !== idIdx);
        results.push({
          account_id: cols[idIdx],
          client_name: otherCols[0] || cols[idIdx],
          manager_name: canonicalizeManagerName(otherCols[1] || ''),
          bm_name: otherCols[2] || undefined
        });
      } else {
        // Sem ID explícito: Cliente | Gestor | BM (tentará casar por nome nas contas do Facebook)
        results.push({
          client_name: cols[0],
          manager_name: canonicalizeManagerName(cols[1] || ''),
          bm_name: cols[2] || undefined
        });
      }
    }
  }

  return results;
}

/**
 * Aplica a lista sincronizada do Goals no DashTF:
 * 1. Faz match exato por account_id (ou fallback inteligente por nome/BM nas contas do perfil conectado)
 * 2. Marca todas as contas ativas dos gestores na carteira (agency_portfolio)
 * 3. Grava manager_name + display_name + bm_name em account_settings PRESERVANDO links do Claude e metas CPL
 * 4. Registra o histórico em goals_sync_runs
 */
export async function applyGoalsSyncAssignments(
  assignments: GoalsAccountAssignment[],
  availableMetaAccounts: MetaAdAccount[] = [],
  options?: {
    source?: 'goals_agent' | 'manual_import';
    replacePortfolio?: boolean;
    notes?: string;
  }
): Promise<GoalsSyncRun> {
  const now = new Date().toISOString();
  const metaById = new Map<string, MetaAdAccount>();
  availableMetaAccounts.forEach(acc => {
    const id = normalizeAccountId(acc.id);
    if (id) metaById.set(id, acc);
  });

  const matchedMap = new Map<
    string,
    {
      account_id: string;
      account_name: string;
      manager_name: string;
      bm_id?: string;
      bm_name?: string;
      goals_project_name: string;
      meta_cpl?: number | null;
    }
  >();
  const unmatchedProjects: string[] = [];

  for (const item of assignments) {
    const cleanId = normalizeAccountId(item.account_id || '').replace(/\D/g, '');
    let resolvedId = cleanId.length >= 8 ? cleanId : '';
    let matchedMeta = resolvedId ? metaById.get(resolvedId) : undefined;

    // Fallback por nome da conta / cliente / BM quando o ID não veio preenchido
    if (!resolvedId && availableMetaAccounts.length > 0) {
      const targetName = normalizeMatchText(item.ad_account_name || item.client_name);
      const targetBm = normalizeMatchText(item.bm_name);
      if (targetName.length >= 3) {
        matchedMeta = availableMetaAccounts.find(acc => {
          const accName = normalizeMatchText(acc.name);
          const bmName = normalizeMatchText(acc.business_name);
          if (accName === targetName) return true;
          if (targetBm && bmName === targetBm && (accName.includes(targetName) || targetName.includes(accName))) {
            return true;
          }
          return accName.includes(targetName) || targetName.includes(accName);
        });
        if (matchedMeta) {
          resolvedId = normalizeAccountId(matchedMeta.id);
        }
      }
    }

    if (!resolvedId) {
      unmatchedProjects.push(`${item.client_name || 'Sem nome'} (${item.manager_name || 'Sem gestor'})`);
      continue;
    }

    const manager = canonicalizeManagerName(item.manager_name);
    const displayName = item.client_name || matchedMeta?.name || `Conta ${resolvedId}`;
    const bmName = item.bm_name || matchedMeta?.business_name;

    matchedMap.set(resolvedId, {
      account_id: resolvedId,
      account_name: displayName,
      manager_name: manager,
      bm_id: matchedMeta?.business_id,
      bm_name: bmName,
      goals_project_name: displayName,
      meta_cpl:
        typeof item.meta_cpl === 'number' && item.meta_cpl > 0
          ? parseFloat(item.meta_cpl.toFixed(2))
          : null
    });
  }

  const matchedList = Array.from(matchedMap.values());
  const managersSummary: Record<string, number> = {};
  matchedList.forEach(m => {
    managersSummary[m.manager_name] = (managersSummary[m.manager_name] || 0) + 1;
  });

  // 1. Atualiza configurações de cada conta (preservando claude_project_url e metas manuais quando Goals não informar meta_cpl)
  for (const item of matchedList) {
    await upsertClientConfig(item.account_id, {
      display_name: item.account_name,
      bm_id: item.bm_id,
      bm_name: item.bm_name,
      manager_name: item.manager_name,
      goals_project_name: item.goals_project_name,
      goals_synced_at: now,
      ...(item.meta_cpl && item.meta_cpl > 0 ? { meta_cpl: item.meta_cpl } : {})
    });
  }

  // 2. Marca todas as contas dos gestores na Carteira de Clientes (Torre de Controle)
  if (matchedList.length > 0 && options?.replacePortfolio !== false) {
    await syncAgencyPortfolio(
      matchedList.map(m => ({
        account_id: m.account_id,
        account_name: m.account_name
      }))
    );
  }

  clearCarteiraCache();

  const syncRun: GoalsSyncRun = {
    status:
      matchedList.length === 0
        ? 'ERROR'
        : unmatchedProjects.length > 0
        ? 'PARTIAL'
        : 'SUCCESS',
    source: options?.source || 'manual_import',
    total_projects: assignments.length,
    matched_accounts: matchedList.length,
    unmatched_projects: unmatchedProjects,
    managers_summary: managersSummary,
    schedule_label: GOALS_SYNC_SCHEDULE_LABEL,
    notes: options?.notes || null,
    synced_at: now
  };

  writeLocalLastSyncRun(syncRun);

  try {
    await supabase.from('goals_sync_runs').insert({
      status: syncRun.status,
      source: syncRun.source,
      total_projects: syncRun.total_projects,
      matched_accounts: syncRun.matched_accounts,
      unmatched_projects: syncRun.unmatched_projects,
      managers_summary: syncRun.managers_summary,
      schedule_label: syncRun.schedule_label,
      notes: syncRun.notes,
      synced_at: syncRun.synced_at
    });
  } catch (err) {
    console.warn('Não foi possível registrar log em goals_sync_runs (mantido localmente):', err);
  }

  return syncRun;
}
