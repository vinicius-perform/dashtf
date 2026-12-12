import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  BmConnection,
  ClientHealthConfig,
  GoalsSyncRun,
  MetaAccountCarteiraItem,
  MetaAdAccount,
  MetaConfig,
  MetaSyncDiagnostics
} from '../types/meta';
import {
  saveMetaConfig,
  fetchAllMultiBmAccounts,
  getAccountStatusInfo,
  ADMIN_META_TOKEN
} from '../services/metaDataEngine';
import {
  saveUserMetaIntegration,
  maskToken
} from '../services/userIntegrationService';
import {
  checkMetaOAuthServerStatus,
  getOAuthRedirectUri,
  getSavedMetaAppId,
  getTokenExpirationInfo,
  MetaOAuthServerStatus,
  saveMetaAppId,
  startFacebookOAuthLogin
} from '../services/metaOAuthService';
import {
  fetchAgencyPortfolio,
  syncAgencyPortfolio,
  AgencyPortfolioItem
} from '../services/agencyPortfolioService';
import {
  fetchAllClientConfigs,
  DEFAULT_ALERT_DAYS_THRESHOLD
} from '../services/clientConfigService';
import {
  applyGoalsSyncAssignments,
  checkGoalsSyncEdgeStatus,
  DEFAULT_GOALS_URL,
  fetchLatestGoalsSyncRun,
  getSavedGoalsUrl,
  GOALS_SYNC_SCHEDULE_LABEL,
  parseGoalsImportInput,
  saveGoalsUrl,
  triggerCloudGoalsSync
} from '../services/goalsSyncService';
import { clearCarteiraCache } from '../services/carteiraEngine';
import { ClientConfigModal } from './ClientConfigModal';
import {
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Lock,
  CreditCard,
  Wallet,
  Check,
  Search,
  Sparkles,
  Copy,
  Trash2,
  Eye,
  EyeOff,
  ShieldCheck,
  Building2,
  Info,
  Settings2,
  ExternalLink,
  Link2,
  ChevronDown,
  Clock,
  X,
  Bot,
  CalendarClock,
  User,
  Users,
  Upload
} from 'lucide-react';

export interface IntegrationsViewProps {
  session?: any;
  metaConfig: MetaConfig;
  setMetaConfig: React.Dispatch<React.SetStateAction<MetaConfig>>;
  accounts: MetaAdAccount[];
  setAccounts: React.Dispatch<React.SetStateAction<MetaAdAccount[]>>;
  extraBms?: BmConnection[];
  syncDiagnostics?: MetaSyncDiagnostics | null;
  isAccountsSyncing?: boolean;
  onMultiBmSynced?: (
    accounts: MetaAdAccount[],
    tokenMap: Record<string, string>,
    diagnostics?: MetaSyncDiagnostics | null
  ) => void;
  onRefreshData: () => void;
  onPortfolioUpdated?: (portfolio: AgencyPortfolioItem[]) => void;
  oauthNotice?: { type: 'loading' | 'success' | 'error'; text: string } | null;
  onClearOAuthNotice?: () => void;
}

export const IntegrationsView: React.FC<IntegrationsViewProps> = ({
  session,
  metaConfig,
  setMetaConfig,
  accounts,
  setAccounts,
  extraBms = [],
  syncDiagnostics = null,
  isAccountsSyncing = false,
  onMultiBmSynced,
  onRefreshData,
  onPortfolioUpdated,
  oauthNotice,
  onClearOAuthNotice
}) => {
  const [tokenInput, setTokenInput] = useState(metaConfig.accessToken || '');
  const [showToken, setShowToken] = useState(false);

  // Estado do Login com Facebook (OAuth 60 dias)
  const [metaAppIdInput, setMetaAppIdInput] = useState(() => getSavedMetaAppId());
  const [oauthServerStatus, setOauthServerStatus] = useState<MetaOAuthServerStatus | null>(null);
  const [isCheckingOAuth, setIsCheckingOAuth] = useState(false);
  const [isAdvancedAuthOpen, setIsAdvancedAuthOpen] = useState(false);
  const [copiedRedirectUri, setCopiedRedirectUri] = useState(false);
  const [syncBmProgress, setSyncBmProgress] = useState<{ done: number; total: number } | null>(null);
  const [discoveredBms, setDiscoveredBms] = useState<Array<{ id: string; name: string; source: 'main' | 'extra' }>>([]);
  const [localDiagnostics, setLocalDiagnostics] = useState<MetaSyncDiagnostics | null>(null);

  // Carteira e configurações por cliente
  const [savedPortfolio, setSavedPortfolio] = useState<AgencyPortfolioItem[]>([]);
  const [clientConfigsMap, setClientConfigsMap] = useState<Record<string, ClientHealthConfig>>({});
  const [selectedAccountIds, setSelectedAccountIds] = useState<Set<string>>(new Set());

  const [availableAccounts, setAvailableAccounts] = useState<MetaAdAccount[]>(() => accounts || []);

  const [isLoadingAccounts, setIsLoadingAccounts] = useState(false);
  const [accountSearch, setAccountSearch] = useState('');
  const [filterTab, setFilterTab] = useState<'all' | 'selected' | 'unselected'>('all');
  const [selectedBmFilter, setSelectedBmFilter] = useState<string>('ALL');
  const [selectedManagerFilter, setSelectedManagerFilter] = useState<string>('ALL');

  // Estado do Agente Sincronizador do Goals (Domingo e Quarta 23:59)
  const [latestGoalsRun, setLatestGoalsRun] = useState<GoalsSyncRun | null>(null);
  const [isRefreshingGoals, setIsRefreshingGoals] = useState(false);
  const [isCloudRunning, setIsCloudRunning] = useState(false);
  const [goalsEdgeOnline, setGoalsEdgeOnline] = useState<boolean | null>(null);
  const [cloudTriggerReady, setCloudTriggerReady] = useState<boolean>(false);
  const [goalsWorkflowUrl, setGoalsWorkflowUrl] = useState<string>(
    'https://github.com/vinicius-perform/dashtf/actions/workflows/sync-goals-portfolio.yml'
  );
  const [goalsUrlInput, setGoalsUrlInput] = useState(() => getSavedGoalsUrl());
  const [isGoalsImportOpen, setIsGoalsImportOpen] = useState(false);
  const [goalsImportText, setGoalsImportText] = useState('');
  const [isApplyingGoals, setIsApplyingGoals] = useState(false);
  const [copiedAgentCommand, setCopiedAgentCommand] = useState(false);

  const [editingModalAccount, setEditingModalAccount] = useState<MetaAccountCarteiraItem | null>(null);
  const [editingModalFocus, setEditingModalFocus] = useState<'claude_url' | 'meta_cpl' | 'general'>('general');

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [toastMessage, setToastMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const getEffectiveToken = useCallback(() => {
    if (tokenInput.includes('...') && metaConfig.accessToken) {
      return metaConfig.accessToken;
    }
    return tokenInput.trim() || ADMIN_META_TOKEN;
  }, [tokenInput, metaConfig.accessToken]);

  useEffect(() => {
    if (metaConfig.accessToken) {
      setTokenInput(metaConfig.accessToken);
    }
  }, [metaConfig.accessToken]);

  useEffect(() => {
    setIsCheckingOAuth(true);
    checkMetaOAuthServerStatus()
      .then(status => {
        setOauthServerStatus(status);
        if (status.app_id && !metaAppIdInput) {
          setMetaAppIdInput(status.app_id);
        }
      })
      .finally(() => setIsCheckingOAuth(false));
  }, []);

  const buildUnifiedAccountsList = useCallback(
    (
      apiAccounts: MetaAdAccount[],
      portfolio: AgencyPortfolioItem[],
      cfgs: Record<string, ClientHealthConfig>
    ): MetaAdAccount[] => {
      const map = new Map<string, MetaAdAccount>();
      (apiAccounts || []).forEach(a => {
        if (a?.id) map.set(a.id, a);
      });
      (portfolio || []).forEach(p => {
        if (p?.account_id && !map.has(p.account_id)) {
          const cfg = cfgs[p.account_id];
          map.set(p.account_id, {
            id: p.account_id,
            raw_id: `act_${p.account_id}`,
            name: cfg?.display_name || p.account_name,
            account_status: 1,
            currency: 'BRL',
            timezone_name: 'America/Sao_Paulo',
            business_id: cfg?.bm_id,
            business_name: cfg?.bm_name
          });
        }
      });
      return Array.from(map.values());
    },
    []
  );

  // Mantém a lista exatamente sincronizada com o perfil/token conectado (+ itens já salvos na carteira)
  useEffect(() => {
    setAvailableAccounts(buildUnifiedAccountsList(accounts, savedPortfolio, clientConfigsMap));
  }, [accounts, savedPortfolio, clientConfigsMap, buildUnifiedAccountsList]);

  useEffect(() => {
    Promise.all([
      fetchAgencyPortfolio(),
      fetchAllClientConfigs(),
      fetchLatestGoalsSyncRun(),
      checkGoalsSyncEdgeStatus()
    ]).then(([items, cfgs, latestRun, edgeStatus]) => {
      setSavedPortfolio(items);
      setClientConfigsMap(cfgs);
      setLatestGoalsRun(edgeStatus.latestRun || latestRun);
      setGoalsEdgeOnline(edgeStatus.reachable);
      setCloudTriggerReady(edgeStatus.cloudTriggerConfigured);
      if (edgeStatus.workflowUrl) setGoalsWorkflowUrl(edgeStatus.workflowUrl);
      const ids = new Set(items.map(i => i.account_id));
      setSelectedAccountIds(ids);
    });
  }, []);

  const handleRefreshGoalsState = useCallback(async () => {
    setIsRefreshingGoals(true);
    try {
      const [items, cfgs, latestRun, edgeStatus] = await Promise.all([
        fetchAgencyPortfolio(),
        fetchAllClientConfigs(),
        fetchLatestGoalsSyncRun(),
        checkGoalsSyncEdgeStatus()
      ]);
      const effectiveRun = edgeStatus.latestRun || latestRun;
      setSavedPortfolio(items);
      setClientConfigsMap(cfgs);
      setLatestGoalsRun(effectiveRun);
      setGoalsEdgeOnline(edgeStatus.reachable);
      setCloudTriggerReady(edgeStatus.cloudTriggerConfigured);
      if (edgeStatus.workflowUrl) setGoalsWorkflowUrl(edgeStatus.workflowUrl);
      setSelectedAccountIds(new Set(items.map(i => i.account_id)));
      onPortfolioUpdated?.(items);
      clearCarteiraCache();
      onRefreshData();

      if (effectiveRun) {
        setToastMessage({
          type: 'success',
          text: `Status atualizado! ${effectiveRun.matched_accounts} conta(s) sincronizadas em ${new Date(effectiveRun.synced_at).toLocaleString('pt-BR')}.`
        });
      } else {
        setToastMessage({
          type: 'success',
          text: edgeStatus.reachable
            ? 'Conexão com sync-goals-portfolio OK ✓. Clique em "Executar Agente na Nuvem" para rodar a sincronização.'
            : 'Carteira e gestores recarregados. Verifique se o Verify JWT de sync-goals-portfolio está desativado no Supabase.'
        });
      }
    } finally {
      setIsRefreshingGoals(false);
    }
  }, [onPortfolioUpdated, onRefreshData]);

  const handleTriggerCloudGoals = useCallback(async () => {
    if (isCloudRunning) return;
    setIsCloudRunning(true);
    setToastMessage(null);
    const previousSyncedAt = latestGoalsRun?.synced_at || '';

    const res = await triggerCloudGoalsSync();
    if (!res.ok) {
      setIsCloudRunning(false);
      setToastMessage({
        type: 'error',
        text: res.error || 'Não foi possível acionar o robô em nuvem.'
      });
      return;
    }

    setToastMessage({
      type: 'success',
      text: 'Robô do Goals iniciado na nuvem (GitHub Actions)! Aguardando conclusão automática (~2–4 min)...'
    });

    // Polling leve a cada 12s (até 10 min) para atualizar a tela assim que o robô concluir na nuvem
    let attempts = 0;
    const maxAttempts = 50;
    const poll = async () => {
      attempts++;
      try {
        const edgeStatus = await checkGoalsSyncEdgeStatus();
        const freshRun = edgeStatus.latestRun;
        if (freshRun?.synced_at && freshRun.synced_at !== previousSyncedAt) {
          const [items, cfgs] = await Promise.all([
            fetchAgencyPortfolio(),
            fetchAllClientConfigs()
          ]);
          setSavedPortfolio(items);
          setClientConfigsMap(cfgs);
          setLatestGoalsRun(freshRun);
          setSelectedAccountIds(new Set(items.map(i => i.account_id)));
          onPortfolioUpdated?.(items);
          clearCarteiraCache();
          onRefreshData();
          setIsCloudRunning(false);
          setToastMessage({
            type: 'success',
            text: `Sincronização em nuvem concluída! ${freshRun.matched_accounts} conta(s) atualizadas do Goals.`
          });
          return;
        }
      } catch {}

      if (attempts < maxAttempts) {
        setTimeout(poll, 12000);
      } else {
        setIsCloudRunning(false);
        setToastMessage({
          type: 'success',
          text: 'O robô continua rodando em segundo plano no GitHub Actions. Clique em "Recarregar" em instantes para ver o resultado.'
        });
      }
    };

    setTimeout(poll, 15000);
  }, [isCloudRunning, latestGoalsRun?.synced_at, onPortfolioUpdated, onRefreshData]);

  const handleApplyGoalsImport = useCallback(async () => {
    const raw = goalsImportText.trim();
    if (!raw) {
      setToastMessage({
        type: 'error',
        text: 'Cole a lista (JSON ou CSV/planilha) extraída do Goals antes de aplicar.'
      });
      return;
    }

    setIsApplyingGoals(true);
    setToastMessage(null);
    try {
      const parsed = parseGoalsImportInput(raw);
      if (parsed.length === 0) {
        setToastMessage({
          type: 'error',
          text: 'Nenhuma conta válida encontrada no texto colado. Formato esperado: ID da conta, Nome do Cliente, Gestor, BM.'
        });
        return;
      }

      const run = await applyGoalsSyncAssignments(parsed, availableAccounts, {
        source: 'manual_import',
        replacePortfolio: true,
        notes: 'Aplicado manualmente via aba BMs & Clientes'
      });
      setLatestGoalsRun(run);

      const [freshPortfolio, freshCfgs] = await Promise.all([
        fetchAgencyPortfolio(),
        fetchAllClientConfigs()
      ]);
      setSavedPortfolio(freshPortfolio);
      setClientConfigsMap(freshCfgs);
      setSelectedAccountIds(new Set(freshPortfolio.map(i => i.account_id)));
      onPortfolioUpdated?.(freshPortfolio);
      onRefreshData();

      setGoalsImportText('');
      setIsGoalsImportOpen(false);
      setToastMessage({
        type: run.matched_accounts > 0 ? 'success' : 'error',
        text:
          run.matched_accounts > 0
            ? `Sincronização do Goals aplicada! ${run.matched_accounts} conta(s) marcadas na carteira e separadas por gestor.`
            : 'Nenhuma conta pôde ser associada a um ID Meta válido.'
      });
    } catch (err: any) {
      setToastMessage({
        type: 'error',
        text: err?.message || 'Erro ao interpretar os dados colados do Goals.'
      });
    } finally {
      setIsApplyingGoals(false);
    }
  }, [goalsImportText, availableAccounts, onPortfolioUpdated, onRefreshData]);

  const handleSyncAllBms = useCallback(async () => {
    const token = getEffectiveToken();
    if (!token || token.length < 10) {
      setToastMessage({
        type: 'error',
        text: 'Conecte sua conta do Facebook ou informe um Token de Acesso válido para sincronizar.'
      });
      return;
    }

    setIsLoadingAccounts(true);
    setSyncBmProgress(null);
    setToastMessage(null);

    try {
      const result = await fetchAllMultiBmAccounts(token, extraBms, (done, total) => {
        setSyncBmProgress({ done, total });
      });
      setDiscoveredBms(result.businesses || []);
      setLocalDiagnostics(result.diagnostics || null);

      const freshList = buildUnifiedAccountsList(result.accounts || [], savedPortfolio, clientConfigsMap);
      setAvailableAccounts(freshList);
      setAccounts(result.accounts || []);
      onMultiBmSynced?.(result.accounts || [], result.accountTokenMap || {}, result.diagnostics || null);

      const warnings = result.diagnostics?.warnings || [];
      if (result.accounts && result.accounts.length > 0) {
        setToastMessage({
          type: 'success',
          text:
            warnings.length > 0
              ? `${result.accounts.length} conta(s) em ${Math.max(1, result.businesses.length)} BM(s) carregadas. Aviso: ${warnings[0]}`
              : `Sincronização concluída! ${result.accounts.length} conta(s) em ${Math.max(1, result.businesses.length)} BM(s) identificadas.`
        });
      } else {
        setToastMessage({
          type: 'error',
          text:
            warnings[0] ||
            'Nenhuma conta foi retornada para este perfil/token. Verifique as permissões ao conectar o Facebook.'
        });
      }
    } catch (err: any) {
      console.warn('Erro ao sincronizar BMs com a Meta:', err);
      setToastMessage({
        type: 'error',
        text: 'Não foi possível buscar as contas via Meta Graph API. Tente reconectar com o Facebook.'
      });
    } finally {
      setIsLoadingAccounts(false);
      setSyncBmProgress(null);
    }
  }, [
    getEffectiveToken,
    extraBms,
    buildUnifiedAccountsList,
    savedPortfolio,
    clientConfigsMap,
    setAccounts,
    onMultiBmSynced
  ]);

  const handleToggleAccount = (accountId: string) => {
    setSelectedAccountIds(prev => {
      const next = new Set(prev);
      if (next.has(accountId)) next.delete(accountId);
      else next.add(accountId);
      return next;
    });
  };

  const handleRemoveAccount = (accountId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setAvailableAccounts(prev => prev.filter(a => a.id !== accountId));
    setSelectedAccountIds(prev => {
      const next = new Set(prev);
      next.delete(accountId);
      return next;
    });
  };

  const handleCopyId = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(id);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const openAccountConfig = (
    acc: MetaAdAccount,
    focus: 'claude_url' | 'meta_cpl' | 'general' = 'general',
    e?: React.MouseEvent
  ) => {
    e?.stopPropagation();
    const cfg = clientConfigsMap[acc.id];
    const modalItem: MetaAccountCarteiraItem = {
      id: acc.id,
      raw_id: acc.raw_id || `act_${acc.id}`,
      name: cfg?.display_name || acc.name,
      account_status: acc.account_status ?? 1,
      disable_reason: acc.disable_reason,
      currency: acc.currency || 'BRL',
      timezone_name: acc.timezone_name || 'America/Sao_Paulo',
      business_id: cfg?.bm_id || acc.business_id,
      business_name: cfg?.bm_name || acc.business_name,
      manager_name: cfg?.manager_name ?? null,
      is_prepay_account:
        cfg?.payment_mode === 'prepay'
          ? true
          : cfg?.payment_mode === 'postpay'
          ? false
          : Boolean(acc.is_prepay_account),
      detected_payment_method: acc.detected_payment_method,
      payment_mode: cfg?.payment_mode || 'auto',
      payment_label: acc.payment_label,
      balance: typeof acc.balance === 'number' ? acc.balance : 0,
      amount_spent: typeof acc.amount_spent === 'number' ? acc.amount_spent : 0,
      daily_budget: 0,
      spend: 0,
      conversas: 0,
      profile_visits: 0,
      resultsType: 'nenhum',
      resultsCount: 0,
      cpl: null,
      meta_cpl: cfg?.meta_cpl ?? null,
      meta_cps: cfg?.meta_cps ?? null,
      remaining_days: null,
      alert_days_threshold: cfg?.alert_days_threshold ?? DEFAULT_ALERT_DAYS_THRESHOLD,
      status_meta_percent: null,
      excesso_pago: null,
      claude_project_url: cfg?.claude_project_url ?? null
    };
    setEditingModalFocus(focus);
    setEditingModalAccount(modalItem);
  };

  const allBmOptions = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    availableAccounts.forEach(acc => {
      const cfg = clientConfigsMap[acc.id];
      const label = cfg?.bm_name || acc.business_name || (acc.business_id ? `BM ${acc.business_id}` : 'Sem BM');
      const existing = map.get(label);
      if (existing) existing.count++;
      else map.set(label, { label, count: 1 });
    });
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [availableAccounts, clientConfigsMap]);

  const allManagerOptions = useMemo(() => {
    const map = new Map<string, number>();
    availableAccounts.forEach(acc => {
      const mgr = clientConfigsMap[acc.id]?.manager_name?.trim();
      if (mgr) {
        map.set(mgr, (map.get(mgr) || 0) + 1);
      }
    });
    return Array.from(map.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [availableAccounts, clientConfigsMap]);

  const filteredAccounts = useMemo(() => {
    return availableAccounts.filter(acc => {
      const cfg = clientConfigsMap[acc.id];
      const displayName = cfg?.display_name || acc.name;
      const bmLabel = cfg?.bm_name || acc.business_name || (acc.business_id ? `BM ${acc.business_id}` : 'Sem BM');
      const mgrLabel = cfg?.manager_name?.trim() || 'Sem gestor';

      if (selectedBmFilter !== 'ALL' && bmLabel !== selectedBmFilter) {
        return false;
      }

      if (selectedManagerFilter !== 'ALL' && mgrLabel !== selectedManagerFilter) {
        return false;
      }

      if (accountSearch.trim()) {
        const term = accountSearch.toLowerCase().trim();
        const match =
          displayName.toLowerCase().includes(term) ||
          acc.name.toLowerCase().includes(term) ||
          acc.id.includes(term) ||
          bmLabel.toLowerCase().includes(term) ||
          mgrLabel.toLowerCase().includes(term);
        if (!match) return false;
      }

      const isSelected = selectedAccountIds.has(acc.id);
      if (filterTab === 'selected') return isSelected;
      if (filterTab === 'unselected') return !isSelected;
      return true;
    });
  }, [
    availableAccounts,
    clientConfigsMap,
    accountSearch,
    filterTab,
    selectedBmFilter,
    selectedManagerFilter,
    selectedAccountIds
  ]);

  const handleSelectAllVisible = () => {
    setSelectedAccountIds(prev => {
      const next = new Set(prev);
      filteredAccounts.forEach(acc => next.add(acc.id));
      return next;
    });
  };

  const handleDeselectAllVisible = () => {
    setSelectedAccountIds(prev => {
      const next = new Set(prev);
      filteredAccounts.forEach(acc => next.delete(acc.id));
      return next;
    });
  };

  const selectedCountTotal = selectedAccountIds.size;
  const unselectedCountTotal = availableAccounts.filter(a => !selectedAccountIds.has(a.id)).length;
  const claudeLinkedCount = useMemo(() => {
    let count = 0;
    selectedAccountIds.forEach(id => {
      if (clientConfigsMap[id]?.claude_project_url) count++;
    });
    return count;
  }, [selectedAccountIds, clientConfigsMap]);

  const totalBmsCount = useMemo(() => {
    const ids = new Set<string>();
    discoveredBms.forEach(b => ids.add(b.id));
    availableAccounts.forEach(a => {
      if (a.business_id) ids.add(a.business_id);
    });
    return Math.max(ids.size, allBmOptions.filter(o => o.label !== 'Sem BM').length);
  }, [discoveredBms, availableAccounts, allBmOptions]);

  const handleSavePortfolio = async () => {
    if (selectedAccountIds.size === 0) {
      setToastMessage({
        type: 'error',
        text: 'Selecione ao menos 1 conta de anúncios para monitorar na Torre de Controle.'
      });
      return;
    }

    setIsSaving(true);
    setToastMessage(null);

    const selectedList: Array<{ account_id: string; account_name: string }> = [];

    availableAccounts.forEach(acc => {
      if (selectedAccountIds.has(acc.id)) {
        const cfg = clientConfigsMap[acc.id];
        selectedList.push({
          account_id: acc.id,
          account_name: cfg?.display_name || acc.name
        });
      }
    });

    savedPortfolio.forEach(p => {
      if (selectedAccountIds.has(p.account_id) && !selectedList.some(s => s.account_id === p.account_id)) {
        selectedList.push({ account_id: p.account_id, account_name: p.account_name });
      }
    });

    const finalToken = getEffectiveToken();
    const isSameAsCurrentToken = finalToken === metaConfig.accessToken;
    if (session?.user?.id) {
      await saveUserMetaIntegration(session.user.id, {
        meta_access_token: finalToken,
        token_source: isSameAsCurrentToken ? metaConfig.tokenSource || 'manual_token' : 'manual_token',
        token_expires_at: isSameAsCurrentToken ? metaConfig.tokenExpiresAt ?? null : null,
        fb_user_id: isSameAsCurrentToken ? metaConfig.fbUserId ?? null : null,
        fb_user_name: isSameAsCurrentToken ? metaConfig.fbUserName ?? null : null,
        fb_avatar_url: isSameAsCurrentToken ? metaConfig.fbAvatarUrl ?? null : null
      });
    }

    await syncAgencyPortfolio(selectedList);
    clearCarteiraCache();

    const nowStr = new Date().toLocaleDateString('pt-BR') + ' ' + new Date().toLocaleTimeString('pt-BR');
    const primaryAccount = selectedList[0];

    const updatedConfig: MetaConfig = {
      ...metaConfig,
      accessToken: finalToken,
      selectedAccountId: primaryAccount?.account_id || metaConfig.selectedAccountId,
      accountName: primaryAccount?.account_name || metaConfig.accountName,
      currency: 'BRL',
      isConnected: true,
      lastSyncedAt: nowStr,
      lastValidationAt: nowStr
    };

    setMetaConfig(updatedConfig);
    saveMetaConfig(updatedConfig);

    const freshPortfolio = await fetchAgencyPortfolio();
    setSavedPortfolio(freshPortfolio);

    if (onPortfolioUpdated) {
      onPortfolioUpdated(freshPortfolio);
    }

    setIsSaving(false);
    setToastMessage({
      type: 'success',
      text: `Carteira salva! ${selectedList.length} conta(s) agora são monitoradas na Torre de Controle.`
    });

    onRefreshData();
  };

  const tokenExp = getTokenExpirationInfo(metaConfig.tokenExpiresAt, metaConfig.tokenSource);
  const isOAuthConnected = metaConfig.tokenSource === 'facebook_oauth';
  const activeDiagnostics = localDiagnostics || syncDiagnostics;
  const effectivePermissions =
    activeDiagnostics?.grantedPermissions?.length
      ? activeDiagnostics.grantedPermissions
      : metaConfig.grantedPermissions || [];
  const hasAdsRead = effectivePermissions.includes('ads_read');
  const hasBizMgmt = effectivePermissions.includes('business_management');
  const isSyncBusy = isLoadingAccounts || isAccountsSyncing;
  const redirectUri = getOAuthRedirectUri();
  const effectiveAppId = (metaAppIdInput || oauthServerStatus?.app_id || '').trim();

  const handleConnectFacebook = () => {
    if (!effectiveAppId) {
      setIsAdvancedAuthOpen(true);
      setToastMessage({
        type: 'error',
        text: 'Informe o App ID do seu aplicativo no Meta for Developers abaixo para iniciar o login com Facebook.'
      });
      return;
    }
    const res = startFacebookOAuthLogin(effectiveAppId);
    if (!res.ok && res.error) {
      setIsAdvancedAuthOpen(true);
      setToastMessage({ type: 'error', text: res.error });
    }
  };

  return (
    <div className="p-5 sm:p-6 max-w-[1640px] mx-auto space-y-5 bg-white">
      {/* 1. FAIXA DE RESUMO */}
      <div className="bg-zinc-50 border border-zinc-200 rounded-2xl p-5 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="p-2.5 rounded-xl bg-zinc-900 text-brand-neon shadow-sm">
            <Building2 className="w-5 h-5" />
          </span>
          <div>
            <h2 className="text-base font-extrabold text-zinc-950 tracking-tight">
              Conexão Facebook & Carteira de Projetos
            </h2>
            <p className="text-xs text-zinc-500">
              Conecte seu perfil do Facebook para puxar todas as BMs automaticamente, selecione os clientes e vincule os chats do Claude.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="bg-white border border-zinc-200 px-3.5 py-2 rounded-xl shadow-sm">
            <div className="text-[10px] text-zinc-400 font-bold uppercase">Monitoradas</div>
            <div className="text-base font-black text-zinc-950">{selectedCountTotal} contas</div>
          </div>
          <div className="bg-white border border-zinc-200 px-3.5 py-2 rounded-xl shadow-sm">
            <div className="text-[10px] text-zinc-400 font-bold uppercase">BMs Conectadas</div>
            <div className="text-base font-black text-zinc-950">{totalBmsCount}</div>
          </div>
          <div className="bg-white border border-zinc-200 px-3.5 py-2 rounded-xl shadow-sm">
            <div className="text-[10px] text-zinc-400 font-bold uppercase">Links Claude</div>
            <div className="text-base font-black text-emerald-600">
              {claudeLinkedCount}/{selectedCountTotal}
            </div>
          </div>
        </div>
      </div>

      {/* BANNER DO RETORNO DO LOGIN COM FACEBOOK */}
      {oauthNotice && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between shadow-sm ${
            oauthNotice.type === 'loading'
              ? 'bg-sky-50 border-sky-200 text-sky-900'
              : oauthNotice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {oauthNotice.type === 'loading' ? (
              <RefreshCw className="w-4 h-4 animate-spin text-sky-600 shrink-0" />
            ) : oauthNotice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span className="font-semibold">{oauthNotice.text}</span>
          </div>
          {oauthNotice.type !== 'loading' && onClearOAuthNotice && (
            <button
              type="button"
              onClick={onClearOAuthNotice}
              className="text-zinc-500 hover:text-zinc-900 p-1 rounded-lg hover:bg-black/5 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* TOAST DE FEEDBACK */}
      {toastMessage && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between shadow-sm ${
            toastMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {toastMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span className="font-semibold">{toastMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="text-zinc-500 hover:text-zinc-900 p-1 rounded-lg hover:bg-black/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 2. LAYOUT ENXUTO: CONEXÃO FACEBOOK (4 COLS) + SELETOR DE CONTAS (8 COLS) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* COLUNA ESQUERDA: CONEXÃO FACEBOOK / META ADS */}
        <div className="lg:col-span-4 space-y-5">
          <div className="bg-white border border-zinc-200 rounded-2xl p-5 space-y-4 shadow-sm">
            <div className="flex items-center justify-between border-b border-zinc-100 pb-3">
              <div>
                <h3 className="text-xs font-extrabold text-zinc-900 uppercase tracking-wider flex items-center gap-2">
                  <Lock className="w-4 h-4 text-[#1877F2]" />
                  <span>Conexão Facebook / Meta Ads</span>
                </h3>
                <p className="text-[11px] text-zinc-500 mt-0.5">
                  Puxa todas as BMs em que seu perfil é administrador
                </p>
              </div>

              <button
                type="button"
                onClick={handleSyncAllBms}
                disabled={isSyncBusy}
                className="text-[11px] bg-zinc-900 hover:bg-zinc-800 text-brand-neon px-2.5 py-1.5 rounded-lg font-bold flex items-center gap-1.5 transition-colors disabled:opacity-40 cursor-pointer shrink-0"
              >
                <RefreshCw className={`w-3 h-3 ${isSyncBusy ? 'animate-spin' : ''}`} />
                <span>
                  {isLoadingAccounts && syncBmProgress && syncBmProgress.total > 0
                    ? `BMs ${syncBmProgress.done}/${syncBmProgress.total}`
                    : isSyncBusy
                    ? 'Sincronizando...'
                    : 'Sincronizar'}
                </span>
              </button>
            </div>

            {isOAuthConnected ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-zinc-50 border border-zinc-200">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {metaConfig.fbAvatarUrl ? (
                      <img
                        src={metaConfig.fbAvatarUrl}
                        alt={metaConfig.fbUserName || 'Facebook'}
                        className="w-8 h-8 rounded-full border border-zinc-200 object-cover shrink-0"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-[#1877F2] text-white font-black text-xs flex items-center justify-center shrink-0">
                        f
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold text-zinc-900 truncate">
                        {metaConfig.fbUserName || activeDiagnostics?.tokenOwnerName || 'Perfil Facebook Conectado'}
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {activeDiagnostics
                          ? `${activeDiagnostics.totalAccountsCount} conta(s) • ${activeDiagnostics.businessesCount} BM(s)`
                          : 'Perfil pessoal conectado via OAuth'}
                      </div>
                    </div>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border shrink-0 ${
                      tokenExp.status === 'EXPIRED'
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : tokenExp.status === 'EXPIRING_SOON'
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    }`}
                  >
                    <Clock className="w-3 h-3" />
                    <span>{tokenExp.label}</span>
                  </span>
                </div>

                {effectivePermissions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold border ${
                        hasAdsRead
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border-rose-200'
                      }`}
                    >
                      {hasAdsRead ? '✓' : '✕'} ads_read
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold border ${
                        hasBizMgmt
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {hasBizMgmt ? '✓' : '✕'} business_management
                    </span>
                  </div>
                )}

                {activeDiagnostics?.warnings && activeDiagnostics.warnings.length > 0 && (
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 space-y-1">
                    <div className="font-extrabold flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>Aviso da API da Meta</span>
                    </div>
                    {activeDiagnostics.warnings.map((w, idx) => (
                      <p key={idx} className="text-[10px] text-amber-800 leading-relaxed">
                        • {w}
                      </p>
                    ))}
                  </div>
                )}

                {activeDiagnostics &&
                  activeDiagnostics.warnings.length === 0 &&
                  activeDiagnostics.businessesCount <= 1 && (
                    <div className="p-2.5 rounded-xl bg-sky-50 border border-sky-200 text-[10px] text-sky-900 leading-relaxed">
                      <strong>Faltando alguma BM?</strong> Clique em <strong>Reconectar com Facebook</strong> abaixo, selecione <em>"Editar configurações anteriores"</em> na janela da Meta e marque <strong>"Optar por todas as empresas atuais e futuras"</strong>.
                    </div>
                  )}
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-950 space-y-1">
                <div className="font-extrabold flex items-center gap-1.5 text-amber-900">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span>Perfil pessoal ainda não conectado</span>
                </div>
                <p className="text-[10px] text-amber-800 leading-relaxed">
                  Você está visualizando apenas as contas do <strong>token padrão (FazendoAcontecer)</strong>. Clique no botão azul abaixo para conectar seu Facebook e carregar todas as suas BMs e contas.
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={handleConnectFacebook}
              className="w-full flex items-center justify-center gap-2.5 py-2.5 px-4 rounded-xl text-xs font-extrabold bg-[#1877F2] hover:bg-[#166FE5] text-white transition-all shadow-sm cursor-pointer"
            >
              <svg className="w-4 h-4 fill-current shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.1 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047V9.41c0-3.025 1.792-4.697 4.533-4.697 1.312 0 2.686.235 2.686.235v2.971H15.83c-1.491 0-1.956.93-1.956 1.886v2.267h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.1 24 12.073z" />
              </svg>
              <span>
                {isOAuthConnected
                  ? 'Reconectar com Facebook (renovar 60 dias)'
                  : 'Conectar com Facebook (todas as minhas BMs)'}
              </span>
            </button>

            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="flex items-center gap-1.5 text-zinc-500">
                {isCheckingOAuth ? (
                  <>
                    <RefreshCw className="w-3 h-3 animate-spin text-zinc-400" />
                    <span>Verificando OAuth...</span>
                  </>
                ) : oauthServerStatus?.configured ? (
                  <>
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700 font-semibold">
                      Troca automática de 60 dias pronta ✓
                    </span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                    <span className="text-amber-700 font-medium">
                      Secrets pendentes no Supabase
                    </span>
                  </>
                )}
              </span>

              <button
                type="button"
                onClick={() => setIsAdvancedAuthOpen(prev => !prev)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-zinc-600 hover:text-zinc-950 cursor-pointer shrink-0"
              >
                <span>Avançado</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${isAdvancedAuthOpen ? 'rotate-180' : ''}`}
                />
              </button>
            </div>

            {isAdvancedAuthOpen && (
              <div className="pt-3 border-t border-zinc-100 space-y-3">
                <div>
                  <label className="block text-[10px] font-bold text-zinc-600 uppercase mb-1">
                    Meta App ID
                  </label>
                  <input
                    type="text"
                    value={metaAppIdInput}
                    onChange={e => {
                      setMetaAppIdInput(e.target.value);
                      saveMetaAppId(e.target.value);
                    }}
                    placeholder="Ex: 1409694911075950"
                    className="w-full bg-zinc-50 border border-zinc-300 focus:border-zinc-900 focus:bg-white rounded-xl px-3 py-2 text-xs text-zinc-900 font-mono outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-zinc-600 uppercase mb-1">
                    URI de Redirecionamento OAuth
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      readOnly
                      value={redirectUri}
                      className="flex-1 bg-zinc-50 border border-zinc-200 rounded-xl px-3 py-2 text-[11px] text-zinc-700 font-mono outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(redirectUri).catch(() => {});
                        setCopiedRedirectUri(true);
                        setTimeout(() => setCopiedRedirectUri(false), 1800);
                      }}
                      className="px-2.5 py-2 rounded-xl bg-zinc-100 hover:bg-zinc-200 border border-zinc-200 text-zinc-700 text-xs font-bold cursor-pointer"
                      title="Copiar URI"
                    >
                      {copiedRedirectUri ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="pt-2 border-t border-zinc-100">
                  <label className="block text-[10px] font-bold text-zinc-600 uppercase mb-1">
                    Token Manual (Fallback opcional)
                  </label>
                  <div className="relative">
                    <input
                      type={showToken ? 'text' : 'password'}
                      value={showToken ? maskToken(tokenInput) : tokenInput}
                      onChange={e => setTokenInput(e.target.value)}
                      placeholder="Cole um token da Meta (EAAB...)"
                      className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-3 py-2 pr-9 text-xs text-zinc-900 placeholder-zinc-400 font-mono outline-none focus:border-zinc-900 focus:bg-white transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => setShowToken(!showToken)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-900 cursor-pointer"
                      title={showToken ? 'Ocultar' : 'Exibir token mascarado'}
                    >
                      {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* CARD 2: AGENTE SINCRONIZADOR DO GOALS (DOMINGO E QUARTA 23:59) */}
          <div className="bg-white border border-zinc-200 rounded-2xl p-5 space-y-4 shadow-sm">
            <div className="flex items-start justify-between border-b border-zinc-100 pb-3 gap-2">
              <div className="min-w-0">
                <h3 className="text-xs font-extrabold text-zinc-900 uppercase tracking-wider flex items-center gap-2">
                  <Bot className="w-4 h-4 text-zinc-900 shrink-0" />
                  <span>Agente do Goals</span>
                </h3>
                <p className="text-[11px] text-zinc-500 mt-0.5 flex items-center gap-1">
                  <CalendarClock className="w-3 h-3 text-zinc-400 shrink-0" />
                  <span>{latestGoalsRun?.schedule_label || GOALS_SYNC_SCHEDULE_LABEL}</span>
                </p>
                <p className="text-[10px] text-zinc-400 mt-1 flex items-center gap-1">
                  <Clock className="w-3 h-3 shrink-0" />
                  <span>
                    {latestGoalsRun
                      ? `Última atualização: ${new Date(latestGoalsRun.synced_at).toLocaleString('pt-BR', {
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit'
                        })}`
                      : 'Última atualização: ainda não verificado'}
                  </span>
                </p>
              </div>

              {goalsEdgeOnline !== null && (
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold border shrink-0 ${
                    cloudTriggerReady
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : goalsEdgeOnline
                      ? 'bg-sky-50 text-sky-700 border-sky-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  {cloudTriggerReady ? 'Nuvem 24/7 ✓' : goalsEdgeOnline ? 'Edge pronta ✓' : 'Edge pendente'}
                </span>
              )}
            </div>

            {latestGoalsRun ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-[11px] bg-zinc-50 border border-zinc-200 rounded-xl px-3 py-2.5">
                  <div>
                    <div className="font-extrabold text-zinc-900">
                      {latestGoalsRun.matched_accounts} conta(s) vinculadas
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      Origem: {latestGoalsRun.source === 'goals_agent' ? 'Agente automático' : 'Sincronização manual'}
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                      latestGoalsRun.status === 'SUCCESS'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : latestGoalsRun.status === 'PARTIAL'
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : 'bg-rose-50 text-rose-700 border-rose-200'
                    }`}
                  >
                    {latestGoalsRun.status === 'SUCCESS'
                      ? 'Sincronizado ✓'
                      : latestGoalsRun.status === 'PARTIAL'
                      ? 'Parcial'
                      : 'Erro'}
                  </span>
                </div>

                {Object.keys(latestGoalsRun.managers_summary || {}).length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-bold text-zinc-500 uppercase">
                      Distribuição por Gestor (clique para filtrar)
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(latestGoalsRun.managers_summary)
                        .sort((a, b) => a[0].localeCompare(b[0]))
                        .map(([mgr, count]) => {
                          const active = selectedManagerFilter === mgr;
                          return (
                            <button
                              key={mgr}
                              type="button"
                              onClick={() => setSelectedManagerFilter(prev => (prev === mgr ? 'ALL' : mgr))}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                                active
                                  ? 'bg-zinc-900 text-brand-neon border-zinc-900'
                                  : 'bg-white text-zinc-700 border-zinc-200 hover:border-zinc-400 hover:text-zinc-950'
                              }`}
                            >
                              <User className="w-3 h-3" />
                              <span>{mgr}</span>
                              <span
                                className={`px-1 rounded text-[10px] ${
                                  active ? 'bg-white/20 text-brand-neon' : 'bg-zinc-100 text-zinc-500'
                                }`}
                              >
                                {count}
                              </span>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}

                {latestGoalsRun.unmatched_projects.length > 0 && (
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[10px] text-amber-900 space-y-1">
                    <div className="font-bold">
                      {latestGoalsRun.unmatched_projects.length} cliente(s) do Goals sem ID Meta pareado:
                    </div>
                    <div className="text-amber-800 max-h-20 overflow-y-auto">
                      {latestGoalsRun.unmatched_projects.slice(0, 8).join(', ')}
                      {latestGoalsRun.unmatched_projects.length > 8 ? '...' : ''}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-zinc-50 border border-zinc-200 text-[11px] text-zinc-600 leading-relaxed space-y-1">
                <div className="font-bold text-zinc-900">Aguardando primeira conferência</div>
                <p className="text-[10px] text-zinc-500">
                  O agente lê <strong>Gestores de Tráfego &gt; Contas</strong> e{' '}
                  <strong>Contas do Meta Ads</strong> em{' '}
                  <span className="font-mono text-zinc-700">{goalsUrlInput || DEFAULT_GOALS_URL}</span> todo{' '}
                  <strong>Domingo e Quarta às 23:59</strong>, marca as contas dos gestores na carteira e separa cada cliente pelo gestor.
                </p>
              </div>
            )}

            {/* BOTÃO PRINCIPAL DE VERIFICAÇÃO MANUAL EM NUVEM */}
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={cloudTriggerReady ? handleTriggerCloudGoals : handleRefreshGoalsState}
                  disabled={isRefreshingGoals || isCloudRunning}
                  className="flex-1 flex items-center justify-center gap-2 py-2.5 px-3.5 rounded-xl text-xs font-extrabold bg-zinc-900 hover:bg-zinc-800 text-brand-neon transition-all shadow-sm disabled:opacity-40 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingGoals || isCloudRunning ? 'animate-spin' : ''}`} />
                  <span>
                    {isCloudRunning
                      ? 'Rodando na nuvem (~2–4 min)...'
                      : isRefreshingGoals
                      ? 'Verificando...'
                      : cloudTriggerReady
                      ? 'Executar Agente na Nuvem agora'
                      : 'Verificar atualização do Goals'}
                  </span>
                </button>

                {cloudTriggerReady && (
                  <button
                    type="button"
                    onClick={handleRefreshGoalsState}
                    disabled={isRefreshingGoals}
                    title="Recarregar status salvo no Supabase"
                    className="p-2.5 rounded-xl bg-zinc-100 hover:bg-zinc-200 border border-zinc-200 text-zinc-700 hover:text-zinc-950 transition-colors disabled:opacity-40 cursor-pointer shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingGoals ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-3">
                  <a
                    href={goalsUrlInput || DEFAULT_GOALS_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-500 hover:text-zinc-900 transition-colors"
                  >
                    <span>Abrir Goals</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <a
                    href={goalsWorkflowUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-500 hover:text-zinc-900 transition-colors"
                  >
                    <span>Logs Nuvem</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>

                <button
                  type="button"
                  onClick={() => setIsGoalsImportOpen(prev => !prev)}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-zinc-600 hover:text-zinc-950 cursor-pointer"
                >
                  <span>Manual</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform ${isGoalsImportOpen ? 'rotate-180' : ''}`}
                  />
                </button>
              </div>
            </div>

            {isGoalsImportOpen && (
              <div className="pt-3 border-t border-zinc-100 space-y-3">
                <div className="p-2.5 rounded-xl bg-zinc-50 border border-zinc-200 space-y-2">
                  <div className="text-[10px] font-bold text-zinc-700 uppercase">
                    Ativar agente manualmente agora
                  </div>
                  <p className="text-[10px] text-zinc-500 leading-relaxed">
                    Para disparar o robô navegador fora do horário agendado (Dom/Qua 23:59), abra o Painel de Automações do Antigravity ou copie e envie o comando abaixo no chat:
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard
                        .writeText('Rode agora a verificação manual do Agente do Goals para atualizar a carteira e os gestores no DashTF.')
                        .catch(() => {});
                      setCopiedAgentCommand(true);
                      setTimeout(() => setCopiedAgentCommand(false), 2000);
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-white hover:bg-zinc-100 border border-zinc-300 text-[11px] font-bold text-zinc-800 cursor-pointer"
                  >
                    {copiedAgentCommand ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Comando copiado! Cole no chat do Antigravity</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-zinc-500" />
                        <span>Copiar comando para disparar o Agente agora</span>
                      </>
                    )}
                  </button>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-zinc-600 uppercase mb-1">
                    URL do Sistema Goals
                  </label>
                  <input
                    type="text"
                    value={goalsUrlInput}
                    onChange={e => {
                      setGoalsUrlInput(e.target.value);
                      saveGoalsUrl(e.target.value);
                    }}
                    placeholder="https://goals.dottech.ai/"
                    className="w-full bg-zinc-50 border border-zinc-300 focus:border-zinc-900 focus:bg-white rounded-xl px-3 py-2 text-xs text-zinc-900 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-zinc-600 uppercase mb-1">
                    Colar lista do Goals (JSON ou CSV)
                  </label>
                  <textarea
                    rows={3}
                    value={goalsImportText}
                    onChange={e => setGoalsImportText(e.target.value)}
                    placeholder={'Ex (CSV ou JSON):\n710677320427417; Dra. Marianna Magri; Vinicius; Dra. Marianna Magri'}
                    className="w-full bg-zinc-50 border border-zinc-300 focus:border-zinc-900 focus:bg-white rounded-xl p-2.5 text-[11px] font-mono text-zinc-900 placeholder-zinc-400 outline-none resize-none"
                  />
                </div>

                <button
                  type="button"
                  onClick={handleApplyGoalsImport}
                  disabled={isApplyingGoals || !goalsImportText.trim()}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-extrabold bg-zinc-900 hover:bg-zinc-800 text-brand-neon transition-colors disabled:opacity-40 cursor-pointer"
                >
                  {isApplyingGoals ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Aplicando contas e gestores...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5" />
                      <span>Aplicar Carteira &amp; Gestores</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* COLUNA DIREITA: SELETOR DE CONTAS DA CARTEIRA (8 COLS) */}
        <div className="lg:col-span-8">
          <div className="bg-white border border-zinc-200 rounded-2xl p-5 space-y-4 shadow-sm">
            {/* TOOLBAR */}
            <div className="space-y-3 border-b border-zinc-100 pb-4">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-1 bg-zinc-100 p-1 rounded-xl border border-zinc-200/80">
                  <button
                    type="button"
                    onClick={() => setFilterTab('all')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      filterTab === 'all'
                        ? 'bg-zinc-900 text-white shadow-sm'
                        : 'text-zinc-600 hover:text-zinc-950'
                    }`}
                  >
                    Todas ({availableAccounts.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilterTab('selected')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      filterTab === 'selected'
                        ? 'bg-zinc-900 text-white shadow-sm'
                        : 'text-zinc-600 hover:text-zinc-950'
                    }`}
                  >
                    Na Carteira ({selectedCountTotal})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilterTab('unselected')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      filterTab === 'unselected'
                        ? 'bg-zinc-900 text-white shadow-sm'
                        : 'text-zinc-600 hover:text-zinc-950'
                    }`}
                  >
                    Disponíveis ({unselectedCountTotal})
                  </button>
                </div>

                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={handleSelectAllVisible}
                    className="text-[11px] text-zinc-900 hover:underline font-bold cursor-pointer"
                  >
                    ✓ Marcar visíveis
                  </button>
                  <span className="text-zinc-300">•</span>
                  <button
                    type="button"
                    onClick={handleDeselectAllVisible}
                    className="text-[11px] text-zinc-500 hover:text-zinc-900 cursor-pointer"
                  >
                    ✕ Desmarcar
                  </button>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                {allManagerOptions.length > 0 && (
                  <div className="relative sm:w-48 shrink-0">
                    <Users className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      value={selectedManagerFilter}
                      onChange={e => setSelectedManagerFilter(e.target.value)}
                      className="w-full bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl pl-8 pr-3 py-2 text-xs text-zinc-800 font-semibold outline-none cursor-pointer"
                    >
                      <option value="ALL">Todos os gestores</option>
                      {allManagerOptions.map(mgr => (
                        <option key={mgr.name} value={mgr.name}>
                          {mgr.name} ({mgr.count})
                        </option>
                      ))}
                      <option value="Sem gestor">Sem gestor</option>
                    </select>
                  </div>
                )}

                <div className="relative sm:w-56 shrink-0">
                  <Building2 className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <select
                    value={selectedBmFilter}
                    onChange={e => setSelectedBmFilter(e.target.value)}
                    className="w-full bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl pl-8 pr-3 py-2 text-xs text-zinc-800 outline-none cursor-pointer"
                  >
                    <option value="ALL">Todas as BMs ({availableAccounts.length})</option>
                    {allBmOptions.map(bm => (
                      <option key={bm.label} value={bm.label}>
                        {bm.label} ({bm.count})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="text"
                    placeholder="Buscar por cliente, gestor, BM ou ID..."
                    value={accountSearch}
                    onChange={e => setAccountSearch(e.target.value)}
                    className="w-full bg-zinc-50 border border-zinc-200 rounded-xl pl-9 pr-4 py-2 text-xs text-zinc-900 placeholder-zinc-400 outline-none focus:border-zinc-900 focus:bg-white"
                  />
                </div>
              </div>
            </div>

            {/* LISTA DE CONTAS */}
            <div className="space-y-2 max-h-[580px] overflow-y-auto pr-1">
              {isSyncBusy ? (
                <div className="py-12 text-center text-xs text-zinc-500 flex flex-col items-center gap-2.5">
                  <RefreshCw className="w-5 h-5 animate-spin text-zinc-900" />
                  <span>
                    Sincronizando todas as contas do perfil na Meta Graph API
                    {syncBmProgress && syncBmProgress.total > 0
                      ? ` (${syncBmProgress.done}/${syncBmProgress.total} BMs)`
                      : ''}
                    ...
                  </span>
                </div>
              ) : filteredAccounts.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500 space-y-2">
                  <Info className="w-6 h-6 text-zinc-400 mx-auto" />
                  <p>Nenhuma conta encontrada com o filtro atual.</p>
                </div>
              ) : (
                filteredAccounts.map(acc => {
                  const isSelected = selectedAccountIds.has(acc.id);
                  const isCopied = copiedId === acc.id;
                  const cfg = clientConfigsMap[acc.id];
                  const displayName = cfg?.display_name || acc.name;
                  const bmName = cfg?.bm_name || acc.business_name;
                  const statusInfo = getAccountStatusInfo(acc.account_status, acc.disable_reason);
                  const isPrepay =
                    cfg?.payment_mode === 'prepay'
                      ? true
                      : cfg?.payment_mode === 'postpay'
                      ? false
                      : Boolean(acc.is_prepay_account);

                  return (
                    <div
                      key={acc.id}
                      onClick={() => handleToggleAccount(acc.id)}
                      className={`flex items-center justify-between gap-3 p-3.5 rounded-xl border transition-all cursor-pointer select-none group ${
                        isSelected
                          ? 'bg-lime-50/70 border-lime-400/80 text-zinc-950 shadow-sm'
                          : 'bg-white border-zinc-200 text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50/70'
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <div
                          className={`mt-0.5 w-5 h-5 rounded-md flex items-center justify-center border transition-all shrink-0 ${
                            isSelected
                              ? 'bg-zinc-900 border-zinc-900 text-brand-neon shadow-sm'
                              : 'bg-white border-zinc-300 text-transparent group-hover:border-zinc-500'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-extrabold text-sm text-zinc-950 truncate max-w-[280px]">
                              {displayName}
                            </span>

                            {cfg?.manager_name && (
                              <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-zinc-100 text-zinc-800 border border-zinc-200">
                                <User className="w-2.5 h-2.5 text-zinc-500" />
                                <span>{cfg.manager_name}</span>
                              </span>
                            )}

                            <span
                              className={`text-[9px] font-bold px-1.5 py-0.5 rounded-md border ${
                                acc.account_status === 1
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : statusInfo.severity === 'CRITICO'
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                              }`}
                            >
                              {statusInfo.label}
                            </span>

                            <span
                              className={`inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded-md border ${
                                isPrepay
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-sky-50 text-sky-800 border-sky-200'
                              }`}
                            >
                              {isPrepay ? <Wallet className="w-2.5 h-2.5" /> : <CreditCard className="w-2.5 h-2.5" />}
                              <span>{isPrepay ? 'Pré-pago' : 'Pós-pago'}</span>
                            </span>

                            {cfg?.claude_project_url && (
                              <a
                                href={cfg.claude_project_url}
                                target="_blank"
                                rel="noreferrer"
                                onClick={e => e.stopPropagation()}
                                className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-zinc-900 text-brand-neon hover:bg-zinc-800 transition-colors"
                                title="Abrir projeto vinculado no Claude"
                              >
                                <Sparkles className="w-2.5 h-2.5" />
                                <span>Claude ✓</span>
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            )}
                          </div>

                          <div className="text-[11px] text-zinc-500 mt-1 flex flex-wrap items-center gap-2">
                            <span className="font-mono text-zinc-400">ID: {acc.id}</span>
                            <button
                              type="button"
                              onClick={e => handleCopyId(acc.id, e)}
                              className="text-zinc-400 hover:text-zinc-900 transition-colors cursor-pointer"
                              title="Copiar ID"
                            >
                              {isCopied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                            </button>
                            {bmName && (
                              <>
                                <span className="text-zinc-300">•</span>
                                <span className="text-zinc-600 font-medium truncate max-w-[180px]">{bmName}</span>
                              </>
                            )}
                            {cfg?.meta_cpl && (
                              <>
                                <span className="text-zinc-300">•</span>
                                <span className="text-zinc-600">Meta CPL: R$ {cfg.meta_cpl.toFixed(2)}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={e => openAccountConfig(acc, cfg?.claude_project_url ? 'general' : 'claude_url', e)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-white border border-zinc-200 hover:border-zinc-900 text-zinc-700 hover:text-zinc-950 transition-colors cursor-pointer"
                          title="Configurar link do Claude, pagamento, meta CPL e dias de alerta"
                        >
                          {cfg?.claude_project_url ? (
                            <>
                              <Settings2 className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Config</span>
                            </>
                          ) : (
                            <>
                              <Link2 className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">+ Claude</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={e => handleRemoveAccount(acc.id, e)}
                          className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-colors opacity-0 group-hover:opacity-100 cursor-pointer"
                          title="Remover conta da lista"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* BARRA FIXA DE SALVAR CARTEIRA */}
            <div className="pt-4 border-t border-zinc-200 flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="text-xs text-zinc-600">
                <span>Monitorando na Torre de Controle: </span>
                <strong className="text-zinc-950 font-black">{selectedCountTotal} conta(s)</strong>
              </div>

              <button
                type="button"
                onClick={handleSavePortfolio}
                disabled={isSaving || selectedCountTotal === 0}
                className="w-full sm:w-auto flex items-center justify-center gap-2 bg-brand-neon hover:bg-brand-neonHover text-zinc-950 font-extrabold text-xs px-6 py-2.5 rounded-xl border border-lime-400/70 transition-all shadow-sm disabled:opacity-40 cursor-pointer"
              >
                {isSaving ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin text-zinc-950" />
                    <span>Salvando Carteira...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4 stroke-[3]" />
                    <span>SALVAR CARTEIRA DE CLIENTES</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Modal Rápido de Configuração do Projeto */}
      <ClientConfigModal
        isOpen={Boolean(editingModalAccount)}
        account={editingModalAccount}
        focusField={editingModalFocus}
        onClose={() => setEditingModalAccount(null)}
        onSaved={updatedCfg => {
          setClientConfigsMap(prev => ({
            ...prev,
            [updatedCfg.account_id]: updatedCfg
          }));
          clearCarteiraCache();
          setToastMessage({
            type: 'success',
            text: `Configurações de "${updatedCfg.display_name || updatedCfg.account_id}" salvas com sucesso!`
          });
        }}
      />
    </div>
  );
};
