import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useDeferredValue,
  Suspense
} from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Building2,
  CheckCircle2,
  DollarSign,
  Flame,
  PauseCircle,
  RefreshCw,
  Search,
  Users,
  Wallet,
  X,
  XCircle
} from 'lucide-react';
import {
  BmConnection,
  ClientHealthConfig,
  MetaAccountCarteiraItem,
  MetaAdAccount,
  MetaConfig
} from '../types/meta';
import { DateRange } from './DateRangePicker';
import {
  buildControlTowerSnapshotKey,
  evaluateAccountHealth,
  fetchCarteiraAccounts,
  getControlTowerSnapshotEntry,
  saveControlTowerSnapshot,
  sortByHealthPriority
} from '../services/carteiraEngine';
import { getSavedMetaConfig } from '../services/metaCore';
import {
  DEFAULT_ALERT_DAYS_THRESHOLD,
  DEFAULT_META_CPS,
  DailySaleRecord,
  fetchAllClientConfigs,
  fetchDailyGoalsLeadsMap,
  fetchMonthlyDailySalesMap,
  getClientConfigsCacheSync,
  getMonthlyDailySalesCacheSync
} from '../services/clientConfigService';
import { triggerCloudSalesAudit } from '../services/goalsSyncService';
import { formatCurrency } from '../utils/formatters';
import { getDateInAccountTimezone } from '../utils/timezone';
import { AccountHealthCard } from './AccountHealthCard';

const ClientConfigModal = React.lazy(() =>
  import('./ClientConfigModal').then(m => ({ default: m.ClientConfigModal }))
);

const SELECTED_MANAGER_STORAGE_KEY = 'dashtf_selected_manager_v1';

interface ControlTowerViewProps {
  accounts: MetaAdAccount[];
  metaConfig: MetaConfig;
  dateRange: DateRange;
  extraBms?: BmConnection[];
  accountTokenMap?: Record<string, string>;
  refreshNonce?: number;
  onSyncStateChange?: (loading: boolean, progress?: { done: number; total: number } | null) => void;
  onSyncComplete?: () => void;
  onNavigateTab?: (tab: 'gerenciador' | 'integracoes') => void;
}

type QuickFilter =
  | 'all'
  | 'criticos'
  | 'atencao'
  | 'saudaveis'
  | 'cpl_high'
  | 'prepay_low'
  | 'no_sale'
  | 'zero_today'
  | 'prepay_only';

type NoSaleMinDays = 3 | 7 | 14;

type SortOption =
  | 'priority'
  | 'days_no_sale_desc'
  | 'spend_desc'
  | 'remaining_asc'
  | 'cpl_desc'
  | 'name_asc';

function diffCalendarDaysIso(fromIso: string, toIso: string): number {
  const [fy, fm, fd] = fromIso.split('-').map(Number);
  const [ty, tm, td] = toIso.split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 0;
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000);
}

function formatSalesAuditTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) return null;
  const datePart = dt.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  const timePart = dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} às ${timePart}`;
}

export const ControlTowerView: React.FC<ControlTowerViewProps> = React.memo(({
  accounts,
  metaConfig,
  dateRange,
  extraBms = [],
  accountTokenMap,
  refreshNonce = 0,
  onSyncStateChange,
  onSyncComplete,
  onNavigateTab
}) => {
  const [items, setItems] = useState<MetaAccountCarteiraItem[]>([]);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  // Filtros rápidos, Gestor, BM, ordenação e busca
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [noSaleMinDays, setNoSaleMinDays] = useState<NoSaleMinDays>(3);
  const initialConfigsCache = useMemo(() => getClientConfigsCacheSync(), []);
  const [clientConfigsMap, setClientConfigsMap] = useState<Record<string, ClientHealthConfig>>(
    initialConfigsCache
  );
  const [isConfigsReady, setIsConfigsReady] = useState<boolean>(
    Object.keys(initialConfigsCache).length > 0
  );
  const hasExplicitManagerPrefRef = useRef<boolean>(
    (() => {
      try {
        return Boolean(localStorage.getItem(SELECTED_MANAGER_STORAGE_KEY));
      } catch {
        return false;
      }
    })()
  );
  const [selectedManager, setSelectedManager] = useState<string>(() => {
    try {
      return localStorage.getItem(SELECTED_MANAGER_STORAGE_KEY) || 'ALL';
    } catch {
      return 'ALL';
    }
  });
  const [selectedBm, setSelectedBm] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [sortBy, setSortBy] = useState<SortOption>('priority');

  // Modal de configuração rápida do projeto
  const [configModalAccount, setConfigModalAccount] = useState<MetaAccountCarteiraItem | null>(null);
  const [configModalFocus, setConfigModalFocus] = useState<'claude_url' | 'meta_cpl' | 'general'>('general');

  // Feedback de cópia de cobrança pré-paga e vistoria de vendas em nuvem
  const [copiedChargeId, setCopiedChargeId] = useState<string | null>(null);
  const [isAuditingSales, setIsAuditingSales] = useState<boolean>(false);
  const [salesAuditMessage, setSalesAuditMessage] = useState<string | null>(null);
  const [dailySalesMap, setDailySalesMap] = useState<Record<string, DailySaleRecord[]>>(() =>
    getMonthlyDailySalesCacheSync()
  );
  const salesPollTimerRef = useRef<number | null>(null);

  // Refs estáveis para evitar abortar/re-disparar sync da Meta API quando metadados secundários revalidam no Supabase
  const metaConfigRef = useRef(metaConfig);
  metaConfigRef.current = metaConfig;
  const extraBmsRef = useRef(extraBms);
  extraBmsRef.current = extraBms;
  const accountTokenMapRef = useRef(accountTokenMap);
  accountTokenMapRef.current = accountTokenMap;
  const clientConfigsMapRef = useRef(clientConfigsMap);
  clientConfigsMapRef.current = clientConfigsMap;
  const onSyncStateChangeRef = useRef(onSyncStateChange);
  onSyncStateChangeRef.current = onSyncStateChange;
  const onSyncCompleteRef = useRef(onSyncComplete);
  onSyncCompleteRef.current = onSyncComplete;

  useEffect(() => {
    return () => {
      if (salesPollTimerRef.current !== null) {
        window.clearInterval(salesPollTimerRef.current);
      }
    };
  }, []);

  const lastRefreshNonceRef = useRef<number>(refreshNonce);
  const loadSeqRef = useRef<number>(0);

  // Carrega mapa de gestores/configs do Supabase (com cache 60s + deduplicação) antes de sincronizar na Meta API
  const accountsIdsKey = useMemo(
    () => accounts.map(a => a.id).sort().join(','),
    [accounts]
  );

  useEffect(() => {
    let active = true;
    const isForced = refreshNonce > 0;
    fetchAllClientConfigs(isForced)
      .then(cfgs => {
        if (active) {
          setClientConfigsMap(prev =>
            JSON.stringify(prev) === JSON.stringify(cfgs) ? prev : cfgs
          );
          setIsConfigsReady(true);
        }
      })
      .catch(() => {
        if (active) setIsConfigsReady(true);
      });
    fetchMonthlyDailySalesMap(isForced)
      .then(dMap => {
        if (active) setDailySalesMap(dMap);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [accountsIdsKey, refreshNonce]);

  const managerOptions = useMemo(() => {
    const map = new Map<string, number>();
    let unassignedCount = 0;

    accounts.forEach(acc => {
      const mgr = clientConfigsMap[acc.id]?.manager_name?.trim();
      if (mgr) {
        map.set(mgr, (map.get(mgr) || 0) + 1);
      } else {
        unassignedCount++;
      }
    });

    const list = Array.from(map.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));

    if (list.length > 0 && unassignedCount > 0) {
      list.push({ name: 'Sem gestor', count: unassignedCount });
    }
    return list;
  }, [accounts, clientConfigsMap]);

  // Se for primeiro acesso com > 35 contas e sem preferência salva, abre direto no primeiro gestor (Vinicius) para carregamento instantâneo
  useEffect(() => {
    if (managerOptions.length === 0) {
      if (selectedManager !== 'ALL') setSelectedManager('ALL');
      return;
    }
    if (!hasExplicitManagerPrefRef.current && selectedManager === 'ALL' && accounts.length > 35) {
      const preferred =
        managerOptions.find(m => m.name.toLowerCase() === 'vinicius')?.name || managerOptions[0].name;
      setSelectedManager(preferred);
      return;
    }
    if (selectedManager !== 'ALL' && !managerOptions.some(m => m.name === selectedManager)) {
      setSelectedManager('ALL');
    }
  }, [managerOptions, selectedManager, accounts.length]);

  const handleSelectManager = useCallback((mgr: string) => {
    hasExplicitManagerPrefRef.current = true;
    setSelectedManager(mgr);
    setSelectedBm('ALL');
    try {
      localStorage.setItem(SELECTED_MANAGER_STORAGE_KEY, mgr);
    } catch {}
  }, []);

  // Sincronização inteligente: só consulta na Meta API as contas do gestor selecionado (escala 92+ contas!)
  const accountsToSync = useMemo(() => {
    if (selectedManager === 'ALL' || managerOptions.length === 0) {
      return accounts;
    }
    return accounts.filter(acc => {
      const mgr = clientConfigsMap[acc.id]?.manager_name?.trim() || 'Sem gestor';
      return mgr === selectedManager;
    });
  }, [accounts, clientConfigsMap, selectedManager, managerOptions.length]);

  const accountsToSyncRef = useRef(accountsToSync);
  accountsToSyncRef.current = accountsToSync;

  const accountsToSyncIdsKey = useMemo(
    () => accountsToSync.map(a => a.id).sort().join(','),
    [accountsToSync]
  );

  const snapshotKey = useMemo(
    () =>
      buildControlTowerSnapshotKey(
        accountsToSync.map(a => a.id),
        dateRange.startDate,
        dateRange.endDate
      ),
    [accountsToSyncIdsKey, dateRange.startDate, dateRange.endDate]
  );

  const loadControlTower = useCallback(
    async (force = false) => {
      const targetAccounts = accountsToSyncRef.current;
      if (!targetAccounts || targetAccounts.length === 0) {
        setItems([]);
        return;
      }

      // Em primeiro acesso com 35+ contas, aguarda ~200ms pelo mapa de gestores do Supabase para não disparar 68 contas antes de filtrar o gestor
      if (accounts.length > 35 && !isConfigsReady) {
        return;
      }

      const seq = ++loadSeqRef.current;

      // Hidratação instantânea SWR (0ms) via snapshot persistido em localStorage
      const snapshotEntry = !force ? getControlTowerSnapshotEntry(snapshotKey) : null;
      if (snapshotEntry && snapshotEntry.items.length > 0) {
        setItems(snapshotEntry.items);
        // Snapshot fresco (< 3 min): abertura / troca de aba ou gestor em 0ms sem nenhuma chamada de rede!
        if (snapshotEntry.isFresh) {
          setIsSyncing(false);
          setProgress(null);
          onSyncStateChangeRef.current?.(false, null);
          return;
        }
      }

      setIsSyncing(true);
      setProgress({ done: 0, total: targetAccounts.length });
      onSyncStateChangeRef.current?.(true, { done: 0, total: targetAccounts.length });
      let lastProgressEmitAt = 0;

      try {
        const activeConfig = metaConfigRef.current || getSavedMetaConfig();
        const data = await fetchCarteiraAccounts(activeConfig, targetAccounts, dateRange, {
          forceRefresh: force,
          extraBms: extraBmsRef.current,
          accountTokenMap: accountTokenMapRef.current,
          clientConfigsMap: isConfigsReady ? clientConfigsMapRef.current : undefined,
          onProgress: (done, total) => {
            if (seq !== loadSeqRef.current) return;
            const nowMs = Date.now();
            if (done === total || nowMs - lastProgressEmitAt >= 200) {
              lastProgressEmitAt = nowMs;
              setProgress({ done, total });
              onSyncStateChangeRef.current?.(true, { done, total });
            }
          },
          onPartialUpdate: partial => {
            if (seq !== loadSeqRef.current) return;
            if (!snapshotEntry || force) {
              setItems(partial);
            }
          }
        });
        if (seq !== loadSeqRef.current) return;
        setItems(data);
        saveControlTowerSnapshot(snapshotKey, data);
        onSyncCompleteRef.current?.();
      } catch (err) {
        if (seq === loadSeqRef.current) {
          console.error('Erro ao carregar Torre de Controle:', err);
        }
      } finally {
        if (seq === loadSeqRef.current) {
          setIsSyncing(false);
          setProgress(null);
          onSyncStateChangeRef.current?.(false, null);
        }
      }
    },
    [
      accountsToSyncIdsKey,
      accounts.length,
      isConfigsReady,
      snapshotKey,
      dateRange
    ]
  );

  useEffect(() => {
    const isForced = refreshNonce !== lastRefreshNonceRef.current;
    lastRefreshNonceRef.current = refreshNonce;
    loadControlTower(isForced);
  }, [loadControlTower, refreshNonce]);

  const isPrepayLow = useCallback((item: MetaAccountCarteiraItem) => {
    if (!item.is_prepay_account || item.is_hybrid_payment || item.balance_source === 'unavailable') return false;
    const threshold = item.alert_days_threshold ?? DEFAULT_ALERT_DAYS_THRESHOLD;
    const usableBal = item.net_available_balance ?? item.balance;
    if (usableBal <= 0 && ((item.active_campaigns_count ?? 0) > 0 || (item.avg_daily_spend_7d ?? 0) > 0)) {
      return true;
    }
    return item.remaining_days !== null && item.remaining_days <= threshold;
  }, []);

  const isZeroSpendToday = useCallback((item: MetaAccountCarteiraItem) => {
    return Boolean(item.health_reasons?.some(r => r.code === 'ZERO_SPEND_TODAY'));
  }, []);

  const todayBrtStr = useMemo(
    () => getDateInAccountTimezone(new Date(), 'America/Sao_Paulo').dateStr,
    []
  );

  // Calcula dinamicamente dias completos sem venda (regra oficial do Goals; null = projeto só tráfego)
  const getEffectiveDaysWithoutSale = useCallback(
    (item: MetaAccountCarteiraItem): number | null => {
      if (item.last_sale_date) {
        const diff = diffCalendarDaysIso(item.last_sale_date, todayBrtStr);
        if (diff <= 0) return 0;
        return Math.max(0, diff - 1);
      }
      if (typeof item.days_without_sale === 'number' && item.days_without_sale >= 0) {
        return item.days_without_sale;
      }
      return null;
    },
    [todayBrtStr]
  );

  const isCplHigh = useCallback((item: MetaAccountCarteiraItem) => {
    return Boolean(
      item.meta_cpl !== null &&
        item.meta_cpl > 0 &&
        item.cpl !== null &&
        item.cpl > item.meta_cpl
    );
  }, []);

  const bmOptions = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    items.forEach(item => {
      const bmLabel = item.business_name?.trim() || (item.business_id ? `BM ${item.business_id}` : 'Sem BM definida');
      const existing = map.get(bmLabel);
      if (existing) existing.count += 1;
      else map.set(bmLabel, { label: bmLabel, count: 1 });
    });
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [items]);

  const stats = useMemo(() => {
    let criticos = 0;
    let atencao = 0;
    let saudaveis = 0;
    let cplHigh = 0;
    let prepayLow = 0;
    let noSale = 0;
    let noSale7Plus = 0;
    let noSale14Plus = 0;
    let zeroToday = 0;
    let prepayOnly = 0;
    let totalSpend = 0;
    let totalSpendToday = 0;
    let latestSalesSyncedAt: string | null = null;

    items.forEach(item => {
      totalSpend += item.spend || 0;
      totalSpendToday += item.spend_today || 0;

      if (item.health_level === 'CRITICO') criticos++;
      else if (item.health_level === 'ATENCAO') atencao++;
      else saudaveis++;

      if (isCplHigh(item)) cplHigh++;
      if (item.is_prepay_account) prepayOnly++;
      if (isPrepayLow(item)) prepayLow++;
      if (isZeroSpendToday(item)) zeroToday++;

      const daysNoSale = getEffectiveDaysWithoutSale(item);
      if (daysNoSale !== null) {
        if (daysNoSale >= 3) noSale++;
        if (daysNoSale >= 7) noSale7Plus++;
        if (daysNoSale >= 14) noSale14Plus++;
      }
      if (item.sales_synced_at && (!latestSalesSyncedAt || item.sales_synced_at > latestSalesSyncedAt)) {
        latestSalesSyncedAt = item.sales_synced_at;
      }
    });

    return {
      total: items.length,
      criticos,
      atencao,
      saudaveis,
      cplHigh,
      prepayLow,
      noSale,
      noSale7Plus,
      noSale14Plus,
      zeroToday,
      prepayOnly,
      totalSpend,
      totalSpendToday,
      latestSalesSyncedAt
    };
  }, [items, isCplHigh, isPrepayLow, isZeroSpendToday, getEffectiveDaysWithoutSale]);

  const filteredItems = useMemo(() => {
    return items.filter(item => {
      if (quickFilter === 'criticos' && item.health_level !== 'CRITICO') return false;
      if (quickFilter === 'atencao' && item.health_level !== 'ATENCAO') return false;
      if (quickFilter === 'saudaveis' && item.health_level !== 'SAUDAVEL') return false;
      if (quickFilter === 'cpl_high' && !isCplHigh(item)) return false;
      if (quickFilter === 'prepay_low' && !isPrepayLow(item)) return false;
      if (quickFilter === 'no_sale') {
        const daysNoSale = getEffectiveDaysWithoutSale(item);
        if (daysNoSale === null || daysNoSale < noSaleMinDays) return false;
      }
      if (quickFilter === 'zero_today' && !isZeroSpendToday(item)) return false;
      if (quickFilter === 'prepay_only' && !item.is_prepay_account) return false;

      if (selectedBm !== 'ALL') {
        const bmLabel = item.business_name?.trim() || (item.business_id ? `BM ${item.business_id}` : 'Sem BM definida');
        if (bmLabel !== selectedBm) return false;
      }

      if (deferredSearchTerm.trim()) {
        const term = deferredSearchTerm.toLowerCase().trim();
        const matchesName = item.name.toLowerCase().includes(term);
        const matchesId = item.id.includes(term) || item.raw_id.toLowerCase().includes(term);
        const matchesBm = (item.business_name || '').toLowerCase().includes(term);
        const matchesMgr = (item.manager_name || '').toLowerCase().includes(term);
        if (!matchesName && !matchesId && !matchesBm && !matchesMgr) return false;
      }

      return true;
    });
  }, [
    items,
    quickFilter,
    noSaleMinDays,
    selectedBm,
    deferredSearchTerm,
    isCplHigh,
    isPrepayLow,
    isZeroSpendToday,
    getEffectiveDaysWithoutSale
  ]);

  const sortedItems = useMemo(() => {
    if (sortBy === 'priority') return sortByHealthPriority(filteredItems);

    return [...filteredItems].sort((a, b) => {
      switch (sortBy) {
        case 'days_no_sale_desc': {
          const dA = getEffectiveDaysWithoutSale(a) ?? -1;
          const dB = getEffectiveDaysWithoutSale(b) ?? -1;
          if (dB !== dA) return dB - dA;
          return a.name.localeCompare(b.name);
        }
        case 'spend_desc':
          return b.spend - a.spend;
        case 'remaining_asc': {
          const valA = a.is_prepay_account ? (a.remaining_days ?? 999) : 9999;
          const valB = b.is_prepay_account ? (b.remaining_days ?? 999) : 9999;
          return valA - valB;
        }
        case 'cpl_desc':
          return (b.cpl ?? -1) - (a.cpl ?? -1);
        case 'name_asc':
          return a.name.localeCompare(b.name);
        default:
          return 0;
      }
    });
  }, [filteredItems, sortBy, getEffectiveDaysWithoutSale]);

  const handleConfigSaved = useCallback((updatedCfg: ClientHealthConfig) => {
    setClientConfigsMap(prev => ({
      ...prev,
      [updatedCfg.account_id]: updatedCfg
    }));
    setItems(prev => {
      const next = prev.map(item => {
        if (item.id !== updatedCfg.account_id) return item;

        let nextIsPrepay = item.is_prepay_account;
        let nextIsHybrid = Boolean(item.is_hybrid_payment);
        let nextPaymentLabel = item.payment_label;
        let nextBalance = item.balance;
        let nextNetBalance = item.net_available_balance ?? null;
        let nextTaxReserve = item.estimated_tax_reserve ?? null;
        let nextBalanceSource = item.balance_source;

        if (updatedCfg.payment_mode === 'prepay') {
          nextIsPrepay = true;
          nextIsHybrid = false;
          if (item.detected_payment_method !== 'PREPAY') {
            nextPaymentLabel = 'Pré-pago (PIX / Boleto)';
            if (item.meta_available_balance != null) {
              nextBalance = item.meta_available_balance;
              const maxNetAfterTax = parseFloat((item.meta_available_balance * 0.8785).toFixed(2));
              nextNetBalance =
                item.spend_cap_remaining != null
                  ? Math.max(0, parseFloat(Math.min(item.spend_cap_remaining, maxNetAfterTax).toFixed(2)))
                  : maxNetAfterTax;
              nextTaxReserve = Math.max(0, parseFloat((nextBalance - nextNetBalance).toFixed(2)));
              nextBalanceSource = 'meta_display';
            } else if (item.spend_cap_remaining != null) {
              nextBalance = item.spend_cap_remaining;
              nextNetBalance = item.spend_cap_remaining;
              nextTaxReserve = parseFloat((item.spend_cap_remaining * (0.1215 / 0.8785)).toFixed(2));
              nextBalanceSource = 'meta_spend_cap';
            } else {
              nextBalance = 0;
              nextNetBalance = null;
              nextTaxReserve = null;
              nextBalanceSource = 'unavailable';
            }
          }
        } else if (updatedCfg.payment_mode === 'postpay') {
          nextIsPrepay = false;
          nextIsHybrid = false;
          if (item.detected_payment_method !== 'POSTPAY') nextPaymentLabel = 'Pós-pago (Cartão)';
        } else if (item.detected_payment_method === 'PREPAY') {
          nextIsPrepay = true;
        } else if (item.detected_payment_method === 'POSTPAY') {
          nextIsPrepay = false;
          nextIsHybrid = false;
        }

        const burnRate = item.daily_budget || item.avg_daily_spend_7d || 0;
        const usableBal = nextNetBalance ?? nextBalance;
        const nextRemainingDays =
          nextIsPrepay && nextBalanceSource !== 'unavailable'
            ? usableBal <= 0
              ? 0
              : burnRate > 0
              ? parseFloat((usableBal / burnRate).toFixed(1))
              : 99
            : null;

        const nextStatusMetaPercent =
          updatedCfg.meta_cpl && item.cpl && updatedCfg.meta_cpl > 0
            ? parseFloat((((item.cpl - updatedCfg.meta_cpl) / updatedCfg.meta_cpl) * 100).toFixed(1))
            : null;

        const nextMetaCps = updatedCfg.meta_cps ?? DEFAULT_META_CPS;
        const nextHealth = evaluateAccountHealth({
          account_status: item.account_status,
          disable_reason: item.disable_reason,
          is_prepay_account: nextIsPrepay,
          is_hybrid_payment: nextIsHybrid,
          balance: nextBalance,
          net_available_balance: nextNetBalance,
          meta_available_balance: item.meta_available_balance,
          spend_cap: item.spend_cap,
          spend_cap_remaining: item.spend_cap_remaining,
          effective_burn_rate: burnRate,
          balance_source: nextBalanceSource,
          remaining_days: nextRemainingDays,
          alert_days_threshold: updatedCfg.alert_days_threshold,
          spend_today: item.spend_today ?? 0,
          avg_daily_spend_7d: item.avg_daily_spend_7d ?? 0,
          active_campaigns_count: item.active_campaigns_count ?? 0,
          campaigns_loaded: true,
          cpl: item.cpl,
          meta_cpl: updatedCfg.meta_cpl,
          status_meta_percent: nextStatusMetaPercent,
          cps: item.cps ?? null,
          meta_cps: nextMetaCps,
          followers_from_profile_campaigns: item.followers_from_profile_campaigns,
          has_custom_meta_cps: updatedCfg.meta_cps !== null,
          spend: item.spend,
          sync_error: item.sync_error
        });

        return {
          ...item,
          name: updatedCfg.display_name || item.name,
          business_name: updatedCfg.bm_name || item.business_name,
          manager_name: updatedCfg.manager_name ?? null,
          payment_mode: updatedCfg.payment_mode,
          is_prepay_account: nextIsPrepay,
          is_hybrid_payment: nextIsHybrid,
          balance: nextBalance,
          net_available_balance: nextNetBalance,
          estimated_tax_reserve: nextTaxReserve,
          balance_source: nextBalanceSource,
          payment_label: nextPaymentLabel,
          remaining_days: nextRemainingDays,
          alert_days_threshold: updatedCfg.alert_days_threshold,
          meta_cpl: updatedCfg.meta_cpl,
          meta_cps: nextMetaCps,
          status_meta_percent: nextStatusMetaPercent,
          claude_project_url: updatedCfg.claude_project_url,
          health_level: nextHealth.health_level,
          health_score: nextHealth.health_score,
          health_reasons: nextHealth.health_reasons
        };
      });

      const sorted = sortByHealthPriority(next);
      saveControlTowerSnapshot(snapshotKey, sorted);
      return sorted;
    });
  }, [snapshotKey]);

  const handleCopyRechargeMessage = useCallback((item: MetaAccountCarteiraItem) => {
    const diasTxt =
      item.remaining_days !== null && item.remaining_days < 99
        ? `~${item.remaining_days.toFixed(1)} dia(s)`
        : 'poucos dias';
    const netBal = item.net_available_balance ?? item.balance;
    const grossNote =
      item.balance_source === 'meta_display' &&
      item.balance > 0 &&
      Math.abs(item.balance - netBal) >= 1
        ? ` (bruto ${formatCurrency(item.balance)} já descontando 12,15% de impostos da Meta)`
        : '';
    const msg =
      `Olá! Tudo bem? Passando para avisar sobre o saldo da conta de anúncios *${item.name}*:\n\n` +
      `💳 Saldo líquido disponível p/ anúncios: *${formatCurrency(netBal)}*${grossNote}\n` +
      `⏱️ Previsão real de duração: *${diasTxt}* (ritmo médio de ${formatCurrency(item.daily_budget)}/dia em mídia)\n\n` +
      `Podemos providenciar o próximo abastecimento (PIX/Boleto) para evitar que as campanhas pausem? 🚀`;

    navigator.clipboard.writeText(msg).catch(() => {});
    setCopiedChargeId(item.id);
    setTimeout(() => setCopiedChargeId(null), 2200);
  }, []);

  const openConfigModal = useCallback((
    item: MetaAccountCarteiraItem,
    focus: 'claude_url' | 'meta_cpl' | 'general' = 'general'
  ) => {
    setConfigModalFocus(focus);
    setConfigModalAccount(item);
  }, []);

  const toggleQuickFilter = (target: QuickFilter) => {
    setQuickFilter(prev => {
      const next = prev === target ? 'all' : target;
      if (next === 'no_sale') setNoSaleMinDays(3);
      return next;
    });
  };

  const handleSelectNoSaleDays = (days: NoSaleMinDays) => {
    if (quickFilter === 'no_sale' && noSaleMinDays === days) {
      setNoSaleMinDays(3);
      if (days === 3) setQuickFilter('all');
      return;
    }
    setQuickFilter('no_sale');
    setNoSaleMinDays(days);
  };

  const handleTriggerSalesAudit = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isAuditingSales) return;

    const previousSyncedAt = stats.latestSalesSyncedAt || '';
    setIsAuditingSales(true);
    setSalesAuditMessage('Iniciando vistoria...');

    const res = await triggerCloudSalesAudit();
    if (!res.ok) {
      setIsAuditingSales(false);
      setSalesAuditMessage(res.error || 'Erro ao iniciar vistoria');
      window.setTimeout(() => setSalesAuditMessage(null), 5000);
      return;
    }

    setSalesAuditMessage('Vistoriando Goals...');
    let attempts = 0;
    if (salesPollTimerRef.current !== null) {
      window.clearInterval(salesPollTimerRef.current);
    }

    salesPollTimerRef.current = window.setInterval(async () => {
      attempts++;
      try {
        const freshConfigs = await fetchAllClientConfigs(true);
        let newestTs = '';
        Object.values(freshConfigs).forEach(cfg => {
          if (cfg.sales_synced_at && cfg.sales_synced_at > newestTs) {
            newestTs = cfg.sales_synced_at;
          }
        });

        if (newestTs && newestTs !== previousSyncedAt) {
          if (salesPollTimerRef.current !== null) {
            window.clearInterval(salesPollTimerRef.current);
            salesPollTimerRef.current = null;
          }
          setClientConfigsMap(freshConfigs);
          await Promise.all([
            fetchMonthlyDailySalesMap(true)
              .then(dMap => setDailySalesMap(dMap))
              .catch(() => {}),
            fetchDailyGoalsLeadsMap(true).catch(() => {})
          ]);
          try {
            localStorage.removeItem(snapshotKey);
          } catch {}
          setItems(prev => {
            const updated = prev.map(item => {
              const cfg = freshConfigs[item.id];
              if (!cfg) return item;
              return {
                ...item,
                last_sale_date: cfg.last_sale_date ?? null,
                days_without_sale: cfg.days_without_sale ?? null,
                monthly_consultas: cfg.monthly_consultas ?? null,
                sales_synced_at: cfg.sales_synced_at ?? null
              };
            });
            return updated;
          });
          setIsAuditingSales(false);
          setSalesAuditMessage(null);
          loadControlTower(false);
          return;
        }
      } catch {}

      if (attempts >= 22) {
        if (salesPollTimerRef.current !== null) {
          window.clearInterval(salesPollTimerRef.current);
          salesPollTimerRef.current = null;
        }
        setIsAuditingSales(false);
        setSalesAuditMessage(null);
      }
    }, 8000);
  };

  return (
    <div className="p-5 sm:p-6 space-y-5 max-w-[1640px] mx-auto bg-white">
      {/* 1. FAIXA SUPERIOR DE SAÚDE (6 MINI-CARDS CLICÁVEIS) */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {/* Críticos */}
        <button
          type="button"
          onClick={() => toggleQuickFilter('criticos')}
          className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
            quickFilter === 'criticos'
              ? 'bg-red-50 border-red-400 ring-2 ring-red-100 shadow-sm'
              : stats.criticos > 0
              ? 'bg-red-50/40 border-red-200 hover:border-red-300 shadow-sm'
              : 'bg-white border-zinc-200 hover:border-zinc-300 shadow-sm'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
              Críticos
            </span>
            <Flame className={`w-4 h-4 ${stats.criticos > 0 ? 'text-red-500' : 'text-zinc-300'}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className={`text-2xl font-black ${stats.criticos > 0 ? 'text-red-600' : 'text-zinc-900'}`}>
              {stats.criticos}
            </span>
            <span className="text-[11px] text-zinc-500">ação imediata</span>
          </div>
        </button>

        {/* Atenção */}
        <button
          type="button"
          onClick={() => toggleQuickFilter('atencao')}
          className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
            quickFilter === 'atencao'
              ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-100 shadow-sm'
              : stats.atencao > 0
              ? 'bg-amber-50/40 border-amber-200 hover:border-amber-300 shadow-sm'
              : 'bg-white border-zinc-200 hover:border-zinc-300 shadow-sm'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
              Atenção
            </span>
            <AlertTriangle className={`w-4 h-4 ${stats.atencao > 0 ? 'text-amber-500' : 'text-zinc-300'}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className={`text-2xl font-black ${stats.atencao > 0 ? 'text-amber-600' : 'text-zinc-900'}`}>
              {stats.atencao}
            </span>
            <span className="text-[11px] text-zinc-500">monitorar hoje</span>
          </div>
        </button>

        {/* Saldo Pré-pago Baixo */}
        <button
          type="button"
          onClick={() => toggleQuickFilter('prepay_low')}
          className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
            quickFilter === 'prepay_low'
              ? 'bg-orange-50 border-orange-400 ring-2 ring-orange-100 shadow-sm'
              : stats.prepayLow > 0
              ? 'bg-orange-50/40 border-orange-200 hover:border-orange-300 shadow-sm'
              : 'bg-white border-zinc-200 hover:border-zinc-300 shadow-sm'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
              Pré-pago baixo
            </span>
            <Wallet className={`w-4 h-4 ${stats.prepayLow > 0 ? 'text-orange-500' : 'text-zinc-300'}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className={`text-2xl font-black ${stats.prepayLow > 0 ? 'text-orange-600' : 'text-zinc-900'}`}>
              {stats.prepayLow}
            </span>
            <span className="text-[11px] text-zinc-500">pedir recarga</span>
          </div>
        </button>

        {/* Sem entrega hoje */}
        <button
          type="button"
          onClick={() => toggleQuickFilter('zero_today')}
          className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
            quickFilter === 'zero_today'
              ? 'bg-rose-50 border-rose-400 ring-2 ring-rose-100 shadow-sm'
              : stats.zeroToday > 0
              ? 'bg-rose-50/40 border-rose-200 hover:border-rose-300 shadow-sm'
              : 'bg-white border-zinc-200 hover:border-zinc-300 shadow-sm'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
              Sem entrega hoje
            </span>
            <PauseCircle className={`w-4 h-4 ${stats.zeroToday > 0 ? 'text-rose-500' : 'text-zinc-300'}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className={`text-2xl font-black ${stats.zeroToday > 0 ? 'text-rose-600' : 'text-zinc-900'}`}>
              {stats.zeroToday}
            </span>
            <span className="text-[11px] text-zinc-500">ativas c/ R$ 0</span>
          </div>
        </button>

        {/* Sem venda (vistoria Goals com botão leve de recarregamento) */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => toggleQuickFilter('no_sale')}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleQuickFilter('no_sale');
            }
          }}
          className={`text-left p-4 rounded-2xl border transition-all cursor-pointer select-none ${
            quickFilter === 'no_sale'
              ? 'bg-orange-50 border-orange-500 ring-2 ring-orange-100 shadow-sm'
              : stats.noSale > 0
              ? 'bg-orange-50/50 border-orange-200 hover:border-orange-300 shadow-sm'
              : 'bg-white border-zinc-200 hover:border-zinc-300 shadow-sm'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-orange-700">
              Sem venda
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleTriggerSalesAudit}
                disabled={isAuditingSales}
                title={
                  isAuditingSales
                    ? 'Vistoria em andamento no Goals...'
                    : 'Executar nova vistoria de vendas no Goals agora'
                }
                className={`p-1 rounded-lg transition-colors cursor-pointer ${
                  isAuditingSales
                    ? 'text-orange-600 bg-orange-100/80'
                    : 'text-zinc-400 hover:text-orange-700 hover:bg-orange-100/70'
                }`}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isAuditingSales ? 'animate-spin' : ''}`} />
              </button>
              <XCircle className={`w-4 h-4 ${stats.noSale > 0 ? 'text-orange-600' : 'text-zinc-300'}`} />
            </div>
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className={`text-2xl font-black ${stats.noSale > 0 ? 'text-orange-700' : 'text-zinc-900'}`}>
              {stats.noSale}
            </span>
            <span className="text-[11px] text-zinc-600 truncate">operações sem venda</span>
          </div>
          <div className="mt-0.5 text-[10px] font-medium text-zinc-500 truncate">
            {salesAuditMessage ? (
              <span className="text-orange-700 font-semibold">{salesAuditMessage}</span>
            ) : stats.latestSalesSyncedAt ? (
              <>
                {stats.noSale7Plus > 0 && (
                  <span className="text-orange-700 font-semibold">{stats.noSale7Plus} há +7d · </span>
                )}
                <span>Última: {formatSalesAuditTimestamp(stats.latestSalesSyncedAt)}</span>
              </>
            ) : (
              <span>Nenhuma vistoria ainda</span>
            )}
          </div>
        </div>

        {/* Investimento total no período + Saudáveis */}
        <button
          type="button"
          onClick={() => setQuickFilter('all')}
          className="col-span-2 md:col-span-1 text-left p-4 rounded-2xl border bg-white border-zinc-200 hover:border-zinc-300 shadow-sm transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
              Investido no período
            </span>
            <DollarSign className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="mt-1.5 text-xl font-black text-zinc-950 truncate">
            {formatCurrency(stats.totalSpend)}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-zinc-500">
            <span className="text-emerald-600 font-bold">
              {stats.saudaveis}/{stats.total} saudáveis
            </span>
            <span>•</span>
            <span>Hoje: {formatCurrency(stats.totalSpendToday)}</span>
          </div>
        </button>
      </div>

      {/* 2. BARRA DE GESTORES + FILTROS RÁPIDOS + BM + ORDENAÇÃO + BUSCA */}
      <div className="bg-zinc-50/90 border border-zinc-200/90 rounded-2xl p-3.5 space-y-3">
        {managerOptions.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-zinc-200/80">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-zinc-500 uppercase tracking-wider mr-1">
                <Users className="w-3.5 h-3.5 text-zinc-700" />
                <span>Gestor:</span>
              </span>
              <button
                type="button"
                onClick={() => handleSelectManager('ALL')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  selectedManager === 'ALL'
                    ? 'bg-zinc-900 text-brand-neon shadow-sm'
                    : 'bg-white border border-zinc-200 text-zinc-700 hover:border-zinc-400 hover:text-zinc-950'
                }`}
              >
                <span>Todos os gestores</span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-bold ${
                    selectedManager === 'ALL' ? 'bg-white/15 text-brand-neon' : 'bg-zinc-100 text-zinc-500'
                  }`}
                >
                  {accounts.length}
                </span>
              </button>

              {managerOptions.map(mgr => {
                const active = selectedManager === mgr.name;
                return (
                  <button
                    key={mgr.name}
                    type="button"
                    onClick={() => handleSelectManager(mgr.name)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      active
                        ? 'bg-zinc-900 text-brand-neon shadow-sm'
                        : 'bg-white border border-zinc-200 text-zinc-700 hover:border-zinc-400 hover:text-zinc-950'
                    }`}
                  >
                    <span>{mgr.name}</span>
                    <span
                      className={`px-1.5 py-0.2 rounded text-[10px] font-bold ${
                        active ? 'bg-white/15 text-brand-neon' : 'bg-zinc-100 text-zinc-500'
                      }`}
                    >
                      {mgr.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {isSyncing && progress && progress.total > 0 && (
          <div className="bg-white border border-zinc-200 rounded-xl px-3.5 py-2 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-xs text-zinc-700 font-medium">
              <div className="w-3.5 h-3.5 border-2 border-zinc-900 border-t-transparent rounded-full animate-spin" />
              <span>
                Sincronizando saúde das contas em lote ({progress.done}/{progress.total})...
              </span>
            </div>
            <div className="w-36 h-1.5 bg-zinc-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-zinc-900 transition-all duration-300"
                style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
              />
            </div>
          </div>
        )}

        <div className="space-y-2.5">
          {/* Linha de Chips Rápidos + Inatividade de venda */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'Todos', count: stats.total },
                  { id: 'criticos', label: 'Críticos', count: stats.criticos, tone: 'red' },
                  { id: 'atencao', label: 'Atenção', count: stats.atencao, tone: 'amber' },
                  { id: 'saudaveis', label: 'Saudáveis', count: stats.saudaveis, tone: 'emerald' },
                  { id: 'cpl_high', label: 'CPL alto', count: stats.cplHigh, tone: 'amber' },
                  { id: 'prepay_low', label: 'Pré-pago baixo', count: stats.prepayLow, tone: 'orange' },
                  { id: 'no_sale', label: 'Sem venda', count: stats.noSale, tone: 'coral' },
                  { id: 'zero_today', label: 'Sem entrega hoje', count: stats.zeroToday, tone: 'rose' },
                  { id: 'prepay_only', label: 'Pré-pagas', count: stats.prepayOnly }
                ] as Array<{ id: QuickFilter; label: string; count: number; tone?: string }>
              ).map(chip => {
                const isActive = quickFilter === chip.id;
                const isNoSaleActive = chip.id === 'no_sale' && isActive;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => {
                      setQuickFilter(chip.id);
                      if (chip.id === 'no_sale') setNoSaleMinDays(3);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      isNoSaleActive
                        ? 'bg-orange-50 border border-orange-500 text-orange-800 font-bold shadow-sm'
                        : isActive
                        ? 'bg-zinc-900 text-white font-bold shadow-sm'
                        : 'bg-white border border-zinc-200 text-zinc-700 hover:text-zinc-950 hover:border-zinc-300'
                    }`}
                  >
                    <span>{chip.label}</span>
                    <span
                      className={`px-1.5 py-0.2 rounded text-[10px] font-bold ${
                        isNoSaleActive
                          ? 'bg-orange-200/80 text-orange-900'
                          : isActive
                          ? 'bg-white/20 text-brand-neon'
                          : chip.count > 0 && chip.tone === 'red'
                          ? 'bg-red-100 text-red-700'
                          : chip.count > 0 && chip.tone === 'amber'
                          ? 'bg-amber-100 text-amber-800'
                          : chip.count > 0 && chip.tone === 'orange'
                          ? 'bg-orange-100 text-orange-700'
                          : chip.count > 0 && chip.tone === 'coral'
                          ? 'bg-orange-100 text-orange-700'
                          : chip.count > 0 && chip.tone === 'rose'
                          ? 'bg-rose-100 text-rose-700'
                          : chip.count > 0 && chip.tone === 'emerald'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-zinc-100 text-zinc-500'
                      }`}
                    >
                      {chip.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Sub-filtros de Inatividade de venda (3+ / 7+ / 14+ dias) */}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-zinc-500 font-semibold mr-0.5">Inatividade de venda:</span>
              {(
                [
                  { days: 3 as NoSaleMinDays, label: '3+ dias', count: stats.noSale, tone: 'amber' },
                  { days: 7 as NoSaleMinDays, label: '7+ dias', count: stats.noSale7Plus, tone: 'orange' },
                  { days: 14 as NoSaleMinDays, label: '14+ dias', count: stats.noSale14Plus, tone: 'red' }
                ]
              ).map(opt => {
                const isSelected = quickFilter === 'no_sale' && noSaleMinDays === opt.days;
                return (
                  <button
                    key={opt.days}
                    type="button"
                    onClick={() => handleSelectNoSaleDays(opt.days)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border transition-all cursor-pointer ${
                      isSelected
                        ? opt.tone === 'red'
                          ? 'bg-red-600 text-white border-red-600 shadow-sm'
                          : opt.tone === 'orange'
                          ? 'bg-orange-600 text-white border-orange-600 shadow-sm'
                          : 'bg-amber-500 text-white border-amber-500 shadow-sm'
                        : opt.tone === 'red'
                        ? 'bg-red-50/70 border-red-200 text-red-700 hover:border-red-400'
                        : opt.tone === 'orange'
                        ? 'bg-orange-50/70 border-orange-200 text-orange-700 hover:border-orange-400'
                        : 'bg-amber-50/70 border-amber-200 text-amber-800 hover:border-amber-400'
                    }`}
                  >
                    <span>{opt.label}</span>
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[10px] font-extrabold ${
                        isSelected
                          ? 'bg-white/25 text-white'
                          : opt.tone === 'red'
                          ? 'bg-red-100 text-red-700'
                          : opt.tone === 'orange'
                          ? 'bg-orange-100 text-orange-800'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {opt.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Linha de Filtro por BM + Ordenação + Busca */}
          <div className="flex flex-wrap sm:flex-nowrap items-center justify-end gap-2">
            {/* Filtro por BM */}
            <div className="relative shrink-0">
              <Building2 className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={selectedBm}
                onChange={e => setSelectedBm(e.target.value)}
                className="bg-white border border-zinc-200 hover:border-zinc-300 focus:border-zinc-900 rounded-xl pl-8 pr-6 py-2 text-xs text-zinc-800 font-medium outline-none transition-colors cursor-pointer"
              >
                <option value="ALL">Todas as BMs ({items.length})</option>
                {bmOptions.map(bm => (
                  <option key={bm.label} value={bm.label}>
                    {bm.label} ({bm.count})
                  </option>
                ))}
              </select>
            </div>

            {/* Ordenação */}
            <div className="relative shrink-0">
              <ArrowUpDown className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={sortBy}
                onChange={e => setSortBy(e.target.value as SortOption)}
                className="bg-white border border-zinc-200 hover:border-zinc-300 focus:border-zinc-900 rounded-xl pl-8 pr-6 py-2 text-xs text-zinc-800 font-medium outline-none transition-colors cursor-pointer"
              >
                <option value="priority">Prioridade (Crítico → Saudável)</option>
                <option value="days_no_sale_desc">Mais dias sem venda</option>
                <option value="spend_desc">Maior investimento</option>
                <option value="remaining_asc">Menor saldo (dias)</option>
                <option value="cpl_desc">Maior CPL</option>
                <option value="name_asc">Nome (A–Z)</option>
              </select>
            </div>

            {/* Campo de busca */}
            <div className="relative flex-1 sm:flex-none sm:w-64">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Buscar projeto, BM ou ID..."
                className="w-full pl-8 pr-7 py-2 bg-white border border-zinc-200 focus:border-zinc-900 rounded-xl text-xs text-zinc-900 placeholder-zinc-400 outline-none transition-colors"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 3. GRID DE CARDS DE SAÚDE DAS CONTAS */}
      {isSyncing && items.length === 0 ? (
        <div className="py-20 bg-zinc-50/70 border border-zinc-200 rounded-2xl flex flex-col items-center justify-center gap-3 text-zinc-600">
          <div className="w-7 h-7 border-2 border-zinc-900 border-t-transparent rounded-full animate-spin" />
          <span className="text-xs font-semibold">
            Verificando saúde das contas na Meta API
            {progress && progress.total > 0 ? ` (${progress.done}/${progress.total})` : ''}...
          </span>
        </div>
      ) : accounts.length === 0 ? (
        <div className="py-16 bg-zinc-50/70 border border-zinc-200 rounded-2xl flex flex-col items-center justify-center text-center gap-3 px-6">
          <Building2 className="w-9 h-9 text-zinc-400" />
          <p className="text-sm font-bold text-zinc-900">
            Nenhuma conta de cliente conectada ainda.
          </p>
          <p className="text-xs text-zinc-500 max-w-md">
            Adicione suas BMs e selecione as contas de anúncios que deseja monitorar na Torre de Controle.
          </p>
          {onNavigateTab && (
            <button
              type="button"
              onClick={() => onNavigateTab('integracoes')}
              className="mt-1 px-4 py-2 rounded-xl bg-zinc-900 text-brand-neon font-bold text-xs hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              Configurar BMs & Clientes
            </button>
          )}
        </div>
      ) : sortedItems.length === 0 ? (
        <div className="py-14 bg-zinc-50/70 border border-zinc-200 rounded-2xl flex flex-col items-center justify-center gap-2 text-center">
          <CheckCircle2 className="w-7 h-7 text-emerald-500" />
          <p className="text-xs font-bold text-zinc-900">Nenhuma conta encontrada neste filtro.</p>
          <button
            type="button"
            onClick={() => {
              setQuickFilter('all');
              setSelectedBm('ALL');
              setSearchTerm('');
            }}
            className="text-xs text-zinc-700 hover:text-zinc-950 underline font-semibold cursor-pointer"
          >
            Mostrar todas as contas ({items.length})
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {sortedItems.map(item => (
            <AccountHealthCard
              key={item.id}
              item={item}
              daysWithoutSale={getEffectiveDaysWithoutSale(item)}
              zeroToday={isZeroSpendToday(item)}
              dailySalesHistory={dailySalesMap[item.id]}
              isCopiedCharge={copiedChargeId === item.id}
              onCopyRecharge={handleCopyRechargeMessage}
              onOpenConfig={openConfigModal}
            />
          ))}
        </div>
      )}

      {/* 4. RODAPÉ LEGENDA */}
      <div className="px-4 py-3 bg-zinc-50 border border-zinc-200/80 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-[11px] text-zinc-500">
        <div className="flex flex-wrap items-center gap-4">
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-red-500" />
            <span>Crítico (desativada, pendente, limite atingido, R$ 0 hoje com camp. ativa ou saldo ≤ 1,5d)</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-400" />
            <span>Atenção (saldo/limite baixo, 0 camp. ativas ou CPL acima da meta)</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            <span>Saudável</span>
          </span>
        </div>

        <div className="flex items-center gap-3">
          <span>
            Exibindo <strong className="text-zinc-900">{sortedItems.length}</strong> de{' '}
            <strong className="text-zinc-900">{items.length}</strong> contas
          </span>
        </div>
      </div>

      {/* Modal Rápido de Configuração do Projeto (lazy-loaded sob demanda) */}
      {configModalAccount && (
        <Suspense fallback={null}>
          <ClientConfigModal
            isOpen={Boolean(configModalAccount)}
            account={configModalAccount}
            focusField={configModalFocus}
            onClose={() => setConfigModalAccount(null)}
            onSaved={handleConfigSaved}
          />
        </Suspense>
      )}
    </div>
  );
});

ControlTowerView.displayName = 'ControlTowerView';
